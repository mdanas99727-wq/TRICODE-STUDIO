import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bindFoundationModelToBrainStyle,
  buildUnifiedModelRegistry,
  canExecuteModelUnderFreePolicy,
  discoverMagpieModels,
  evaluateModelHardwareFit,
  filterCatalogByCategory,
  formatCostCategoryLabel,
  isCostCategoryAllowedByDefault,
  MAGPIE_DEFAULT_LOCAL_URL,
  MAGPIE_LICENSE,
  MAGPIE_REPO_URL,
  OPEN_SOURCE_MODEL_CATALOG,
  planSafeLocalConcurrency,
  probeMagpieHello,
  routeModelForRole,
  validateGatewayUrl,
  type HardwareProfile,
  type MagpieDiscoveredModel,
} from '../src/lib/localAi/index.js';
import { probeLocalRuntime } from './localAiRoutes.js';
import { getFinalVerificationRegistry } from '../src/lib/operator/verificationRegistry.js';
import type { ProviderConfig, ProviderStatus } from '../src/shared/types.js';

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('Magpie handshake accepts genuine { name: "magpie", version } and rejects non-Magpie servers', async () => {
  assert.equal(MAGPIE_DEFAULT_LOCAL_URL, 'http://127.0.0.1:3425');
  assert.equal(MAGPIE_LICENSE, 'MIT');
  assert.match(MAGPIE_REPO_URL, /yetone\/magpie/);

  const okHello = await probeMagpieHello('http://127.0.0.1:3425', {
    fetchImpl: (async (url: string | URL | Request) => {
      assert.equal(String(url), 'http://127.0.0.1:3425/api/hello');
      return jsonRes({ name: 'magpie', version: '0.4.2' });
    }) as typeof fetch,
  });
  assert.equal(okHello.ok, true);
  assert.equal(okHello.isMagpie, true);
  assert.equal(okHello.version, '0.4.2');

  const fakeHello = await probeMagpieHello('http://127.0.0.1:3425', {
    fetchImpl: (async () => jsonRes({ name: 'some-other-proxy', version: '1.0' })) as typeof fetch,
  });
  assert.equal(fakeHello.ok, false);
  assert.equal(fakeHello.isMagpie, false);
  assert.match(fakeHello.error || '', /did not identify itself as "magpie"/i);

  const notFound = await probeMagpieHello('http://127.0.0.1:1234', {
    fetchImpl: (async () => jsonRes({ error: 'not found' }, 404)) as typeof fetch,
  });
  assert.equal(notFound.ok, false);
  assert.equal(notFound.isMagpie, false);
  assert.match(notFound.error || '', /not a compatible Magpie gateway/i);
});

test('Magpie /v1/models discovery classifies pricing honestly and never labels unknown pricing as free', async () => {
  const result = await discoverMagpieModels('http://127.0.0.1:3425', {
    fetchImpl: (async () =>
      jsonRes({
        data: [
          {
            id: 'ollama/qwen2.5-coder:7b',
            owned_by: 'ollama',
            context_window: 32768,
            tool_call: true,
            modalities: ['text'],
          },
          {
            id: 'openrouter/example:free',
            owned_by: 'openrouter',
            pricing: { prompt: '0', completion: '0' },
            context_length: 131072,
          },
          {
            id: 'proxy/limited-model',
            owned_by: 'magpie',
            magpie_price: 'Free tier (daily limit)',
          },
          {
            id: 'anthropic/claude-3-7-sonnet',
            owned_by: 'anthropic',
            pricing: { prompt: '0.000003', completion: '0.000015' },
          },
          {
            id: 'mystery-corp/mystery-model-x',
            owned_by: 'mystery-corp',
          },
          {
            id: 'gpt-4o',
            owned_by: 'custom',
          },
        ],
      })) as typeof fetch,
  });

  assert.equal(result.ok, true);
  assert.equal(result.count, 6);

  const byId = new Map(result.models.map((m) => [m.id, m]));
  assert.equal(byId.get('ollama/qwen2.5-coder:7b')?.pricingCategory, 'local_free');
  assert.equal(byId.get('ollama/qwen2.5-coder:7b')?.supportsToolCalling, true);
  assert.equal(byId.get('openrouter/example:free')?.pricingCategory, 'free_remote_tier');
  assert.equal(byId.get('proxy/limited-model')?.pricingCategory, 'limited_free_tier');
  assert.equal(byId.get('anthropic/claude-3-7-sonnet')?.pricingCategory, 'paid_disabled');
  assert.equal(byId.get('anthropic/claude-3-7-sonnet')?.connectionStatus, 'disabled_paid');
  assert.equal(byId.get('gpt-4o')?.pricingCategory, 'paid_disabled');

  // Critical invariant: unknown pricing is NEVER labeled free
  const unknown = byId.get('mystery-corp/mystery-model-x');
  assert.equal(unknown?.pricingCategory, 'unknown_not_verified');
  assert.equal(isCostCategoryAllowedByDefault('unknown_not_verified'), false);
  assert.equal(canExecuteModelUnderFreePolicy('unknown_not_verified').allowed, false);
  assert.doesNotMatch(formatCostCategoryLabel('unknown_not_verified'), /^free/i);
});

test('Magpie forwards Bearer auth token and redacts secrets from thrown error messages', async () => {
  const secretToken = 'mgp_super_secret_token_xyz_987';
  let seenAuth: string | undefined;

  const res = await probeMagpieHello('https://magpie.example.com', {
    gatewayToken: secretToken,
    fetchImpl: (async (_url: string | URL | Request, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string> | undefined;
      seenAuth = headers?.Authorization;
      throw new Error(`network failure with ${secretToken}`);
    }) as typeof fetch,
  });

  assert.equal(seenAuth, `Bearer ${secretToken}`);
  assert.equal(res.ok, false);
  assert.equal(res.error?.includes(secretToken), false);
  assert.match(res.error || '', /\[REDACTED\]/);
});

test('validateGatewayUrl blocks metadata, unsafe schemes, embedded credentials, plain remote HTTP, and unapproved LAN', () => {
  assert.equal(validateGatewayUrl('http://127.0.0.1:3425').ok, true);
  assert.equal(validateGatewayUrl('http://localhost:11434').ok, true);
  assert.equal(validateGatewayUrl('https://magpie.example.com').ok, true);

  assert.equal(validateGatewayUrl('http://169.254.169.254/latest/meta-data/').ok, false);
  assert.equal(validateGatewayUrl('http://metadata.google.internal/computeMetadata/v1/').ok, false);
  assert.equal(validateGatewayUrl('file:///etc/passwd').ok, false);
  assert.equal(validateGatewayUrl('https://user:pass@magpie.example.com').ok, false);
  assert.equal(validateGatewayUrl('http://magpie.example.com').ok, false);
  assert.equal(validateGatewayUrl('http://192.168.1.50:3425').ok, false);
  assert.equal(validateGatewayUrl('http://192.168.1.50:3425', { allowAuthorizedLan: true }).ok, true);
});

test('probeLocalRuntime handles Ollama /api/tags, LM Studio /v1/models, and honest offline failures', async () => {
  const ollama = await probeLocalRuntime({
    runtime: 'ollama',
    fetchImpl: (async (url: string | URL | Request) => {
      assert.equal(String(url), 'http://127.0.0.1:11434/api/tags');
      return jsonRes({
        models: [
          {
            name: 'qwen2.5-coder:7b',
            size: 4_700_000_000,
            details: { quantization_level: 'Q4_K_M', family: 'qwen2' },
          },
        ],
      });
    }) as typeof fetch,
  });
  assert.equal(ollama.ok, true);
  assert.equal(ollama.reachable, true);
  assert.equal(ollama.models[0]?.id, 'qwen2.5-coder:7b');
  assert.equal(ollama.models[0]?.quantization, 'Q4_K_M');

  const lmStudio = await probeLocalRuntime({
    runtime: 'lm_studio',
    fetchImpl: (async (url: string | URL | Request) => {
      assert.equal(String(url), 'http://127.0.0.1:1234/v1/models');
      return jsonRes({ data: [{ id: 'deepseek-r1-distill-llama-8b', owned_by: 'local' }] });
    }) as typeof fetch,
  });
  assert.equal(lmStudio.ok, true);
  assert.equal(lmStudio.reachable, true);
  assert.equal(lmStudio.models[0]?.id, 'deepseek-r1-distill-llama-8b');

  const offline = await probeLocalRuntime({
    runtime: 'ollama',
    fetchImpl: (async () => {
      throw new Error('ECONNREFUSED');
    }) as typeof fetch,
  });
  assert.equal(offline.ok, false);
  assert.equal(offline.reachable, false);
  assert.equal(offline.models.length, 0);
  assert.match(offline.error || '', /not reachable/i);
});

test('evaluateModelHardwareFit and planSafeLocalConcurrency cover all hardware tiers without CUDA assumptions', () => {
  const byId = new Map(OPEN_SOURCE_MODEL_CATALOG.map((m) => [m.id, m]));
  const coder7b = byId.get('qwen2.5-coder:7b')!;
  const coder14b = byId.get('qwen2.5-coder:14b')!;
  const coder32b = byId.get('qwen2.5-coder:32b')!;

  const laptop8gb: HardwareProfile = {
    source: 'server_host',
    platform: 'win32',
    arch: 'x64',
    cpuModel: 'Intel Core i5',
    cpuCores: 8,
    totalRamGb: 8,
    freeRamGb: 5,
    diskFreeGb: 40,
    supportedBackends: ['cpu'],
    recommendedMaxConcurrentLargeModels: 1,
    capturedAt: Date.now(),
  };
  assert.equal(planSafeLocalConcurrency(laptop8gb), 1);
  assert.equal(evaluateModelHardwareFit(coder7b, laptop8gb).fit, 'insufficient_memory');
  assert.equal(evaluateModelHardwareFit(byId.get('llama3.2:3b')!, laptop8gb).fit, 'fits_tight');

  const laptop16gbNoGpu: HardwareProfile = { ...laptop8gb, totalRamGb: 16, freeRamGb: 11 };
  assert.equal(evaluateModelHardwareFit(coder7b, laptop16gbNoGpu).fit, 'recommended');
  assert.equal(evaluateModelHardwareFit(coder14b, laptop16gbNoGpu).fit, 'fits_tight');
  assert.equal(evaluateModelHardwareFit(coder32b, laptop16gbNoGpu).fit, 'insufficient_memory');
  assert.equal(planSafeLocalConcurrency(laptop16gbNoGpu), 1);

  const lowDisk: HardwareProfile = { ...laptop16gbNoGpu, diskFreeGb: 3 };
  assert.equal(evaluateModelHardwareFit(coder7b, lowDisk).fit, 'insufficient_disk');

  const offloadGpu: HardwareProfile = { ...laptop16gbNoGpu, totalRamGb: 24, vramGb: 6 };
  assert.equal(evaluateModelHardwareFit(coder14b, offloadGpu).fit, 'cpu_offload_slow');

  const workstation: HardwareProfile = { ...laptop16gbNoGpu, totalRamGb: 64, vramGb: 24, diskFreeGb: 200 };
  assert.equal(evaluateModelHardwareFit(coder32b, workstation).fit, 'recommended');
  assert.equal(planSafeLocalConcurrency(workstation), 2);

  // Real license diversity verified (Gemma is NOT falsely marked Apache-2.0)
  assert.equal(byId.get('gemma3:4b')?.licenseId, 'Gemma-Terms-of-Use');
  assert.equal(byId.get('llama3.2:3b')?.licenseId, 'Llama-3.2-Community');
  assert.ok(filterCatalogByCategory('vision').length >= 2);
  assert.ok(filterCatalogByCategory('embeddings').length >= 1);
});

test('buildUnifiedModelRegistry deduplicates across runtimes, preserves provenance, and enforces zero silent paid fallback', () => {
  const providers: ProviderConfig[] = [
    {
      id: 'openai',
      label: 'OpenAI',
      protocol: 'openai',
      transport: 'proxy',
      requiresKey: true,
      baseUrl: 'https://api.openai.com/v1',
      apiKey: '',
      authMode: 'api-key',
      defaultModel: 'gpt-4o',
      models: ['gpt-4o'],
      enabled: true,
    },
    {
      id: 'ollama',
      label: 'Ollama',
      protocol: 'openai',
      transport: 'bridge',
      requiresKey: false,
      baseUrl: 'http://127.0.0.1:11434',
      apiKey: '',
      authMode: 'ollama',
      defaultModel: 'qwen2.5-coder:7b',
      models: ['qwen2.5-coder:7b'],
      enabled: true,
    },
  ];
  const statuses: Record<string, ProviderStatus> = {
    openai: { id: 'openai', configured: true, healthy: true, latencyMs: 50, checkedAt: Date.now() },
    ollama: { id: 'ollama', configured: true, healthy: false, checkedAt: Date.now() },
  };
  const magpieModels: MagpieDiscoveredModel[] = [
    {
      id: 'ollama/qwen2.5-coder:7b',
      displayName: 'Qwen 2.5 Coder 7B',
      provider: 'ollama',
      modelFamily: 'qwen',
      contextWindow: 32768,
      modalities: ['text'],
      outputModalities: ['text'],
      supportsToolCalling: true,
      supportsStructuredOutput: true,
      supportsReasoning: false,
      executionLocation: 'local',
      pricingCategory: 'local_free',
      pricingNote: 'Local runtime',
      connectionStatus: 'available',
    },
    {
      id: 'ollama/qwen2.5-vl:7b',
      displayName: 'Qwen 2.5 VL 7B',
      provider: 'ollama',
      modelFamily: 'qwen',
      contextWindow: 32768,
      modalities: ['text', 'image'],
      outputModalities: ['text'],
      supportsToolCalling: false,
      supportsStructuredOutput: false,
      supportsReasoning: false,
      executionLocation: 'local',
      pricingCategory: 'local_free',
      pricingNote: 'Local runtime',
      connectionStatus: 'available',
    },
    {
      id: 'ollama/nomic-embed-text:latest',
      displayName: 'Nomic Embed Text',
      provider: 'ollama',
      modelFamily: 'nomic',
      contextWindow: 8192,
      modalities: ['embedding', 'text'],
      outputModalities: ['embedding'],
      supportsToolCalling: false,
      supportsStructuredOutput: false,
      supportsReasoning: false,
      executionLocation: 'local',
      pricingCategory: 'local_free',
      pricingNote: 'Local runtime',
      connectionStatus: 'available',
    },
  ];

  const registry = buildUnifiedModelRegistry({ providers, statuses, magpieModels });

  // Deduplicated qwen2.5-coder:7b across magpie & ollama
  const coderEntries = registry.filter((m) => m.canonicalKey === 'qwen2.5-coder:7b');
  assert.equal(coderEntries.length, 1);
  assert.ok(coderEntries[0].availableVia.includes('magpie'));
  assert.ok(coderEntries[0].availableVia.includes('ollama'));
  assert.equal(coderEntries[0].available, true);

  // Paid OpenAI is NEVER silently selected even when marked healthy!
  const coderRoute = routeModelForRole(registry, 'coder');
  assert.equal(coderRoute.selected?.id, 'ollama/qwen2.5-coder:7b');
  assert.equal(coderRoute.blockedPaidCount, 1);

  const visionRoute = routeModelForRole(registry, 'vision');
  assert.equal(visionRoute.selected?.id, 'ollama/qwen2.5-vl:7b');

  const embedRoute = routeModelForRole(registry, 'embeddings');
  assert.equal(embedRoute.selected?.id, 'ollama/nomic-embed-text:latest');

  // When only paid model is healthy, router returns NO model instead of silently picking paid
  const paidOnlyRegistry = buildUnifiedModelRegistry({
    providers: [providers[0]],
    statuses: { openai: { id: 'openai', configured: true, healthy: true, latencyMs: 40, checkedAt: Date.now() } },
  });
  const blockedRoute = routeModelForRole(paidOnlyRegistry, 'coder');
  assert.equal(blockedRoute.selected, undefined);
  assert.equal(blockedRoute.blockedPaidCount, 1);

  // Single-model fallback keeps single local text model working for router/planner while never forcing vision/embeddings
  const singleLocal = buildUnifiedModelRegistry({
    providers: [],
    statuses: {},
    magpieModels: [magpieModels[0]],
  });
  assert.equal(routeModelForRole(singleLocal, 'router').selected?.id, 'ollama/qwen2.5-coder:7b');
  assert.equal(routeModelForRole(singleLocal, 'vision').selected, undefined);
  assert.equal(routeModelForRole(singleLocal, 'embeddings').selected, undefined);
});

test('bindFoundationModelToBrainStyle keeps local model identity distinct from Claude/GPT/Gemini style', () => {
  const binding = bindFoundationModelToBrainStyle(
    {
      id: 'ollama/qwen2.5-coder:7b',
      displayName: 'Qwen 2.5 Coder 7B',
      provider: 'ollama',
      runtime: 'magpie',
      pricingCategory: 'local_free',
    },
    'claude'
  );
  assert.equal(binding.foundationModelId, 'ollama/qwen2.5-coder:7b');
  assert.equal(binding.provider, 'ollama');
  assert.equal(binding.runtime, 'magpie');
  assert.equal(binding.brainStyleId, 'claude');
  assert.equal(binding.brainStyleLabel, 'Claude-Inspired');
  assert.equal(binding.displayLabel, 'Qwen 2.5 Coder 7B via magpie · Style: Claude-Inspired');
});

test('Final Verification Registry preserves Phase 9-20 items and appends 9 Phase 21 pending items (46 total / 45 pending)', () => {
  const reg = getFinalVerificationRegistry();
  assert.ok(reg.length >= 46, `expected at least 46 items, got ${reg.length}`);
  assert.ok(reg.filter((r) => r.status === 'pending').length >= 45, 'expected at least 45 pending items');
  assert.equal(reg.filter((r) => r.status === 'reported_passed').length, 1);
  assert.equal(reg.find((r) => r.id === 'ver_p10_windows_tools')?.status, 'reported_passed');

  const p21 = reg.filter((r) => r.phase === 'Phase 21');
  assert.equal(p21.length, 9);
  assert.ok(p21.every((r) => r.status === 'pending'));
});
