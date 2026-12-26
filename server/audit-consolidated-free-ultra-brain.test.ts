import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  ALL_EFFORTS,
  assembleUnifiedBrainPrompt,
  buildSafeProviderParams,
  createCustomBrainProfileDraft,
  createDefaultBrainConfig,
  deriveBrainBehaviorPolicy,
  detectModelCapabilities,
  exportBrainProfileManifest,
  getBuiltInBrainProfiles,
  importBrainProfileManifest,
  mapReasoningEffortForProvider,
  validateBrainProfileManifest,
} from '../src/lib/brain/index.js';
import { updateBrainConfigInRuntime, getUnifiedRuntimeSnapshot } from '../src/lib/extensions/unifiedRuntime.js';
import { estimateCostUsd } from '../src/lib/terminalTools.js';
import { isModelAllowedUnderFreeLock, isZeroPriceValue } from '../src/lib/freeCatalogEngine.js';
import { buildUnifiedModelRegistry, canExecuteModelUnderFreePolicy } from '../src/lib/localAi/freeOnlyPolicy.js';
import { parseModelCatalogWithMeta } from '../src/lib/toolFallback.js';
import { diagnoseProviderError } from '../src/lib/urlUtils.js';
import { streamOpenAI } from './providers/openai.js';
import type { LLMStreamEvent } from '../src/shared/types.js';

test('1. Strict Free-Only Policy: freellmapi is not falsely guaranteed free and ambiguous auto aliases fail closed', () => {
  // Cost estimator must not guarantee $0 for FreeLLMAPI gateway
  const freeLlmCost = estimateCostUsd('freellmapi', 5000, 2000);
  assert.equal(freeLlmCost.isFree, false);
  assert.equal(freeLlmCost.label, 'Gateway-dependent');

  // Local Ollama remains strictly free
  const ollamaCost = estimateCostUsd('ollama', 5000, 2000);
  assert.equal(ollamaCost.isFree, true);
  assert.equal(ollamaCost.label, '$0.00 Free');

  // Unknown pricing fails closed
  assert.equal(isZeroPriceValue(undefined), false);
  assert.equal(isZeroPriceValue(null), false);
  assert.equal(isZeroPriceValue(''), false);
  assert.equal(isZeroPriceValue('-1'), false);
  assert.equal(isZeroPriceValue(0.0001), false);
  assert.equal(isZeroPriceValue(0), true);
  assert.equal(isZeroPriceValue('0'), true);

  // Ambiguous auto-routing aliases fail closed under Free-Only Lock
  assert.equal(isModelAllowedUnderFreeLock('openrouter', 'auto').allowed, false);
  assert.equal(isModelAllowedUnderFreeLock('openrouter', 'openrouter/auto').allowed, false);
  assert.equal(isModelAllowedUnderFreeLock('kilo', 'kilo-auto').allowed, false);
  assert.equal(isModelAllowedUnderFreeLock('openrouter', 'openrouter/free').allowed, true);
  assert.equal(isModelAllowedUnderFreeLock('kilo', 'kilo-auto/free').allowed, true);

  // FreeOnlyPolicy classifies freellmapi as unknown_not_verified and blocks it by default
  const registry = buildUnifiedModelRegistry({
    magpieModels: [],
    providers: [
      {
        id: 'freellmapi',
        label: 'FreeLLMAPI',
        enabled: true,
        protocol: 'openai',
        baseUrl: 'http://127.0.0.1:31415/v1',
        models: ['auto'],
        defaultModel: 'auto',
        requiresKey: false,
        transport: 'bridge',
      },
    ],
    statuses: { freellmapi: { id: 'freellmapi', configured: true, healthy: true, latencyMs: 10, checkedAt: Date.now() } },
  });
  const entry = registry.find((m) => m.provider === 'freellmapi');
  assert.ok(entry);
  assert.equal(entry!.pricingCategory, 'unknown_not_verified');
  assert.equal(canExecuteModelUnderFreePolicy(entry!.pricingCategory).allowed, false);
});

test('2. Ultra Reasoning Effort: supported in both modes, honest native clamping, orchestration rigor, persistence, and no invented CLI flag', () => {
  assert.deepEqual(ALL_EFFORTS, ['minimal', 'low', 'medium', 'high', 'max', 'ultra']);

  // Claude extended-thinking clamps native effort to max and marks orchestration Ultra
  const claudeUltra = mapReasoningEffortForProvider('claude', 'claude-sonnet-4', 'ultra');
  assert.equal(claudeUltra.supported, false);
  assert.equal(claudeUltra.sentLevel, 'max');
  assert.equal(claudeUltra.orchestrationLevel, 'ultra');
  assert.ok(claudeUltra.warning?.includes('no invented --effort ultra'));

  // Gemini clamps native thinking_level to high (never falsely sends ultra)
  const gemUltra = mapReasoningEffortForProvider('gemini', 'gemini-helium', 'ultra');
  assert.equal(gemUltra.supported, false);
  assert.equal(gemUltra.sentLevel, 'high');
  assert.equal(gemUltra.orchestrationLevel, 'ultra');

  // OpenAI reasoning model clamps native reasoning_effort to high
  const oaiUltra = mapReasoningEffortForProvider('openai', 'o3-mini', 'ultra');
  assert.equal(oaiUltra.supported, false);
  assert.equal(oaiUltra.sentLevel, 'high');
  assert.equal(oaiUltra.orchestrationLevel, 'ultra');

  // buildSafeProviderParams never emits unsupported 'ultra' as native API param
  const safeClaude = buildSafeProviderParams({
    providerId: 'claude',
    model: 'claude-sonnet-4',
    requestedEffort: 'ultra',
  });
  assert.equal(safeClaude.effort, 'max');
  const safeFree = buildSafeProviderParams({
    providerId: 'freellmapi',
    model: 'auto',
    requestedEffort: 'ultra',
  });
  assert.equal(safeFree.effort, undefined);

  // Ultra orchestration upgrades policy concretely without hidden parallel provider calls
  const normalPolicy = deriveBrainBehaviorPolicy({
    profileId: 'gemini_inspired',
    goal: 'Update parser helper',
    config: createDefaultBrainConfig({ reasoningEffort: 'medium' }),
  });
  const ultraPolicy = deriveBrainBehaviorPolicy({
    profileId: 'gemini_inspired',
    goal: 'Update parser helper',
    config: createDefaultBrainConfig({ reasoningEffort: 'ultra' }),
  });
  assert.equal(ultraPolicy.orchestrationEffort, 'ultra');
  assert.equal(ultraPolicy.verification.depth, 'adversarial');
  assert.equal(ultraPolicy.delegation.requireIndependentReview, true);
  assert.equal(ultraPolicy.recovery.maxRetriesBeforePivot, 1);
  assert.ok(ultraPolicy.verification.requiredChecks.includes('evidence_backed_acceptance_check'));
  assert.notEqual(normalPolicy.verification.depth, ultraPolicy.verification.depth);

  // Persistence: switching provider/model/profile does NOT silently reset 'ultra'
  const orig = getUnifiedRuntimeSnapshot().brainConfig;
  try {
    updateBrainConfigInRuntime({ reasoningEffort: 'ultra', selectedProvider: 'freellmapi', selectedModel: 'auto' }, { persist: false });
    assert.equal(getUnifiedRuntimeSnapshot().brainConfig.reasoningEffort, 'ultra');
    updateBrainConfigInRuntime({ selectedProvider: 'gemini', selectedModel: 'gemini-helium' }, { persist: false });
    assert.equal(getUnifiedRuntimeSnapshot().brainConfig.reasoningEffort, 'ultra');
    updateBrainConfigInRuntime({ behaviorProfileId: 'claude_inspired' }, { persist: false });
    assert.equal(getUnifiedRuntimeSnapshot().brainConfig.reasoningEffort, 'ultra');
  } finally {
    updateBrainConfigInRuntime(orig, { persist: false });
  }

  // Companion bridge CLI runner maps ultra -> --effort max and never invents --effort ultra
  const companionSrc = fs.readFileSync('src/lib/companionTemplate.ts', 'utf8');
  assert.ok(companionSrc.includes("if (rawEffort === 'ultra')"));
  assert.ok(companionSrc.includes("cliArgs.push('--effort', 'max')"));
  assert.equal(companionSrc.includes("'--effort', 'ultra'"), false);
});

test('3. All Four Brain Thinking Styles differentiate runtime execution and YAML/JSON export/import round-trips losslessly', () => {
  const builtIns = getBuiltInBrainProfiles();
  assert.equal(builtIns.length, 4);
  assert.deepEqual(
    builtIns.map((p) => p.id),
    ['gpt_inspired', 'gemini_inspired', 'claude_inspired', 'tricode_hybrid']
  );

  const goal = 'Refactor billing webhook validator and add regression tests';
  const policies = builtIns.map((p) =>
    deriveBrainBehaviorPolicy({
      profileId: p.id,
      goal,
      config: {
        ...createDefaultBrainConfig({ behaviorProfileId: p.id }),
        contextStrategy: undefined,
        verificationDepth: undefined,
        agentCoordinationMode: undefined,
        communicationPreference: undefined,
      },
    })
  );

  assert.equal(new Set(policies.map((p) => p.planningStructure.style)).size, 4);
  assert.equal(new Set(policies.map((p) => p.codeModification.method)).size, 4);
  assert.equal(new Set(policies.map((p) => p.contextRetrieval.maxFilesPerDiscoveryPass)).size, 4);

  // Confirm all 4 prompts include their unique methodology and concrete policy
  const prompts = builtIns.map((p) =>
    assembleUnifiedBrainPrompt({
      goal,
      origin: 'auto-cli',
      config: createDefaultBrainConfig({ behaviorProfileId: p.id }),
    }).systemInstruction
  );
  assert.equal(new Set(prompts).size, 4);
  assert.ok(prompts[0].includes('GPT-Inspired'));
  assert.ok(prompts[1].includes('Gemini-Inspired'));
  assert.ok(prompts[2].includes('Claude-Inspired'));
  assert.ok(prompts[3].includes('TriCode Hybrid'));

  // Lossless YAML and JSON round-trip of ALL strategy fields
  const customInput = {
    ...createCustomBrainProfileDraft({
      id: 'roundtrip_ultra_auditor',
      name: 'Roundtrip Auditor',
      description: 'Tests lossless YAML/JSON strategy round-trip.',
      methodologyPromptTemplate: 'Inspect first, verify adversarially.',
      defaultEffort: 'ultra',
    }).manifest!,
    planningStrategy: {
      approach: 'Milestone DAG strictly before code edits.',
      decompositionStyle: 'outcome_milestones' as const,
      requireAcceptanceChecksBeforeWrite: true,
      maxInitialPlanSteps: 9,
    },
    contextStrategy: {
      defaultMode: 'evidence_ledger' as const,
      discoveryOrder: ['constraints', 'tests', 'source'],
      compactionMustPreserve: ['constraints', 'modified_files', 'evidence_links'],
      fenceUntrustedContent: true,
    },
    verificationRequirements: {
      defaultDepth: 'adversarial' as const,
      requireRealEvidenceBeforeDone: true,
      blockFalseCompletionClaims: true,
      requireIndependentVerificationForT3: true,
    },
    recoveryPreferences: {
      maxRetriesBeforePivot: 1,
      adjustStrategyOnRepeatFailure: true,
      preserveCompletedArtifacts: true,
      escalateAfterConsecutiveErrors: 3,
    },
  };

  assert.equal(validateBrainProfileManifest(customInput).valid, true);

  const yamlText = exportBrainProfileManifest(customInput, 'yaml');
  const yamlReimported = importBrainProfileManifest(yamlText, 'yaml');
  assert.equal(yamlReimported.valid, true);
  assert.equal(yamlReimported.manifest?.planningStrategy.decompositionStyle, 'outcome_milestones');
  assert.equal(yamlReimported.manifest?.planningStrategy.maxInitialPlanSteps, 9);
  assert.equal(yamlReimported.manifest?.contextStrategy.defaultMode, 'evidence_ledger');
  assert.equal(yamlReimported.manifest?.verificationRequirements.defaultDepth, 'adversarial');
  assert.equal(yamlReimported.manifest?.recoveryPreferences.maxRetriesBeforePivot, 1);
  assert.equal(yamlReimported.manifest?.recoveryPreferences.escalateAfterConsecutiveErrors, 3);
  assert.equal(yamlReimported.manifest?.configLimits.defaultEffort, 'ultra');

  const jsonText = exportBrainProfileManifest(customInput, 'json');
  const jsonReimported = importBrainProfileManifest(jsonText, 'json');
  assert.equal(jsonReimported.valid, true);
  assert.deepEqual(
    jsonReimported.manifest?.planningStrategy,
    yamlReimported.manifest?.planningStrategy
  );
  assert.deepEqual(
    jsonReimported.manifest?.contextStrategy,
    yamlReimported.manifest?.contextStrategy
  );
  assert.equal(jsonReimported.manifest?.configLimits.defaultEffort, 'ultra');
});

test('4 & 5. FreeLLMAPI Auto Router: honest effort omission warning, no arbitrary 200k cap, single-request streaming, and clear diagnostics', async () => {
  // Warning is accurate and reassures independent orchestration effort remains active
  const highMap = mapReasoningEffortForProvider('freellmapi', 'auto', 'high');
  assert.equal(highMap.supported, false);
  assert.equal(highMap.sentLevel, undefined);
  assert.ok(highMap.warning?.includes('freellmapi:auto'));
  assert.ok(highMap.warning?.includes('orchestration effort'));

  // Never impose synthetic 200k cap on auto, while keeping real concrete model limits
  const caps = detectModelCapabilities('freellmapi', 'auto', {
    id: 'auto',
    contextWindow: 200_000,
    available: true,
  });
  assert.equal(caps.contextWindow, null);

  const parsed = parseModelCatalogWithMeta(
    {
      data: [
        { id: 'auto', context_window: 200000 },
        { id: 'llama-3.3-70b-free', context_window: 131072 },
      ],
    },
    true
  );
  assert.equal(parsed.catalog[0].id, 'auto');
  assert.equal(parsed.catalog[0].contextWindow, undefined);
  assert.equal(parsed.catalog[1].id, 'llama-3.3-70b-free');
  assert.equal(parsed.catalog[1].contextWindow, 131072);

  // Prompt mentions provider-managed Auto Router instead of 200k
  const prompt = assembleUnifiedBrainPrompt({
    goal: 'Check status',
    origin: 'terminal',
    config: createDefaultBrainConfig({
      selectedProvider: 'freellmapi',
      selectedModel: 'auto',
      reasoningEffort: 'ultra',
    }),
  });
  assert.ok(prompt.systemInstruction.includes('provider-managed (Auto Router — not capped at 200k)'));

  // Single normal POST request to /v1/chat/completions with model: 'auto' (no broadcast/comparison)
  const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const sseBody = new ReadableStream({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(
          'data: {"choices":[{"delta":{"content":"Hello from auto"}}]}\n\ndata: [DONE]\n\n'
        )
      );
      controller.close();
    },
  });

  const events: LLMStreamEvent[] = [];
  const result = await streamOpenAI(
    {
      provider: 'freellmapi',
      protocol: 'openai',
      baseUrl: 'http://127.0.0.1:31415',
      model: 'auto',
      effort: 'ultra',
      messages: [
        { role: 'user', content: 'First' },
        { role: 'assistant', content: 'Reply' },
        { role: 'user', content: 'Second' },
      ],
    },
    (ev) => events.push(ev),
    new AbortController().signal,
    {
      allowLocal: true,
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({
          url: String(url),
          body: JSON.parse(String(init?.body || '{}')),
        });
        return new Response(sseBody, {
          status: 200,
          headers: {
            'Content-Type': 'text/event-stream',
            'x-model': 'backend-free-model',
          },
        });
      }) as typeof fetch,
    }
  );

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:31415/v1/chat/completions');
  assert.equal(calls[0].body.model, 'auto');
  assert.equal(calls[0].body.stream, true);
  assert.equal('reasoning_effort' in calls[0].body, false);
  assert.equal('max_tokens' in calls[0].body, false);
  assert.equal((calls[0].body.messages as unknown[]).length, 3);
  assert.equal(result.outputText, 'Hello from auto');
  assert.ok(events.some((e) => e.type === 'meta' && e.model === 'backend-free-model'));

  // Clear secret-free error diagnosis for FreeLLMAPI
  const proxyDiag = diagnoseProviderError({
    provider: 'freellmapi',
    protocol: 'openai',
    transport: 'proxy',
    baseUrl: 'http://127.0.0.1:31415/v1',
    message: 'fetch failed',
  });
  assert.ok(proxyDiag.includes('Cloud preview server cannot reach'));
  assert.ok(proxyDiag.includes('Local Companion Bridge'));

  const authDiag = diagnoseProviderError({
    provider: 'freellmapi',
    protocol: 'openai',
    transport: 'bridge',
    baseUrl: 'http://127.0.0.1:31415/v1',
    status: 401,
    message: 'Invalid API key freellmapi-super-secret',
  });
  assert.ok(authDiag.includes('API key is missing or rejected'));
  assert.equal(authDiag.includes('super-secret'), false);

  const notFoundDiag = diagnoseProviderError({
    provider: 'freellmapi',
    protocol: 'openai',
    transport: 'bridge',
    baseUrl: 'http://127.0.0.1:31415/v1',
    status: 404,
    message: 'Not Found',
  });
  assert.ok(notFoundDiag.includes('404'));
});
