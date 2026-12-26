import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildAuthHeaders,
  diagnoseProviderError,
  normalizeProviderUrl,
  sanitizeApiKey,
} from '../src/lib/urlUtils';
import { dispatchProviderRequest } from '../src/lib/llmClient';
import { generateCompanionBridgeScript } from '../src/lib/companionTemplate';
import { extractFallbackToolCalls, parseModelCatalogWithMeta } from '../src/lib/toolFallback';
import { DEFAULT_BRIDGE_CONFIG, DEFAULT_PROVIDERS, SEEDED_PROMPTS } from '../src/lib/defaults';
import {
  buildChatGptWebUrl,
  buildClaudeWebUrl,
  isColumnAnswered,
  isFreeWebProvider,
  MAX_WEB_PROMPT_URL_CHARS,
  pickDefaultFreeProvider,
} from '../src/lib/webLauncher';
import { isProviderReady } from '../src/lib/urlUtils';
import { ModelSwitcherPanel } from '../src/components/ModelSwitcher';
import { CompareArena } from '../src/components/CompareArena';
import { PromptLibrary } from '../src/components/PromptLibrary';
import {
  buildSafeClaudeCliArgs,
  isBlockedSystemRoot,
  isLoopbackProxyTarget,
  isPathInsideApprovedRoots,
  isPathInsideRoot,
  isSafePluginArg,
  resolveSafeWorkspacePath,
  timingSafeTokenEqual,
} from './bridgeGuards';
import {
  fetchWithSafeRedirects,
  validateEndpointUrl,
} from './providers/utils';
import {
  formatHttpStatusMessage,
  isSafeExternalUrl,
  isUncPath,
  isValidLoopbackHost,
  isWindowsReservedName,
  redactSecrets,
  safeParseJson,
  safeReadJson,
  sanitizeFilename,
  safeStorageSet,
} from '../src/lib/security';
import {
  clearDiagnostics,
  formatDiagnosticsText,
  getDiagnostics,
  isHarmlessBrowserNoise,
  MAX_DIAGNOSTIC_EVENTS,
  recordDiagnostic,
} from '../src/lib/diagnostics';
import { MarkdownRenderer } from '../src/components/MarkdownRenderer';
import {
  buildClaudeCliArgs,
  evaluatePermission,
  getNextPermissionMode,
  getPermissionCycleOrder,
  parsePermissionDenialsFromCliEvent,
  redactSecretsInSettingsJson,
} from '../src/lib/permissions';
import { buildChatGptPkceAuthUrl, OPENAI_DYNAMIC_CLIENT_ID } from '../src/lib/pkce';
import {
  createGeminiClient,
  extractGeminiApiKeyHeader,
  GEMINI_BYOK_REQUIRED_CODE,
  isGetClientReceiverError,
  resolveBoundInteractions,
  streamGemini,
  testGeminiConnection,
} from './providers/gemini';
import { computeClampedPopoverPosition } from '../src/components/PortalPopover';
import {
  buildGeminiInputSteps,
  hasCrossModelToolHistory,
  normalizeBashArgs,
} from '../src/lib/geminiHistory';
import { buildFileTreeFromPaths } from '../src/components/FileTree';
import {
  mergeIncomingChats,
  patchChatThreadById,
  sanitizeChatForFirestore,
} from '../src/lib/chatState';
import {
  buildBrainUserPrompt,
  buildExecutionReportFromEntries,
  buildWorkspaceContextSummary,
  classifyFatalExecutorError,
  evaluateLoopTransition,
  getClaudeBackendDisplay,
  isDuplicatePrompt,
  isHarmlessClaudeCliNotice,
  isStreamStalled,
  parseBrainDecision,
  preflightAutoCliCheck,
  sanitizeStaleAutoCliRuns,
  STALL_TIMEOUT_MS,
} from '../src/lib/autoCliEngine';
import {
  bulkParseGeminiKeys,
  classifyGeminiKeyError,
  createGeminiKeyEntry,
  detectDuplicateProjectTags,
  formatGeminiExhaustedMessage,
  getAvailableAlternateGeminiModels,
  getEarliestModelCooldown,
  getNextMidnightPacificMs,
  getPoolSummary,
  markKeyFailure,
  markKeySuccess,
  maskGeminiKey,
  migrateLegacyGeminiKey,
  parseRetryAfterMs,
  scrubPoolSecrets,
  selectCandidateKeys,
} from '../src/lib/geminiKeyPool';
import {
  ArenaColumnResult,
  AutoCliRunLog,
  ChatThread,
  GeminiFailoverEvent,
  GeminiKeyPoolConfig,
  LLMStreamEvent,
  NormalizedMessage,
  ProviderConfig,
} from '../src/shared/types';

test('normalizeProviderUrl prevents /v1/v1 and strips /v1 for Anthropic', () => {
  assert.equal(normalizeProviderUrl('http://127.0.0.1:31415', 'openai', 'freellmapi'), 'http://127.0.0.1:31415/v1');
  assert.equal(normalizeProviderUrl('http://127.0.0.1:31415/v1', 'openai', 'freellmapi'), 'http://127.0.0.1:31415/v1');
  assert.equal(normalizeProviderUrl('http://127.0.0.1:31415/v1/v1', 'openai', 'freellmapi'), 'http://127.0.0.1:31415/v1');
  assert.equal(normalizeProviderUrl('http://127.0.0.1:31415/v1/chat/completions', 'openai', 'freellmapi'), 'http://127.0.0.1:31415/v1');
  assert.equal(normalizeProviderUrl('http://127.0.0.1:31415/v1/', 'anthropic', 'freellmapi'), 'http://127.0.0.1:31415');
  assert.equal(normalizeProviderUrl('http://127.0.0.1:31415/v1/messages', 'anthropic', 'freellmapi'), 'http://127.0.0.1:31415');
});

test('sanitizeApiKey and buildAuthHeaders handle FreeLLMAPI keys safely', () => {
  assert.equal(sanitizeApiKey('  "freellmapi-abc123"  '), 'freellmapi-abc123');
  assert.equal(sanitizeApiKey('<freellmapi-abc123>'), 'freellmapi-abc123');

  const h = buildAuthHeaders('freellmapi', 'openai', '<freellmapi-test>');
  assert.equal(h['Authorization'], 'Bearer freellmapi-test');
  assert.equal(h['x-api-key'], 'freellmapi-test');
});

test('diagnoseProviderError returns exact actionable messages', () => {
  const auth = diagnoseProviderError({
    provider: 'freellmapi',
    protocol: 'openai',
    transport: 'bridge',
    baseUrl: 'http://127.0.0.1:31415/v1',
    status: 401,
    message: 'Invalid API key',
  });
  assert.match(auth, /Reached FreeLLMAPI at 127\.0\.0\.1:31415/);
  assert.match(auth, /open-loopback/);

  const cors = diagnoseProviderError({
    provider: 'freellmapi',
    protocol: 'openai',
    transport: 'direct',
    baseUrl: 'http://127.0.0.1:31415/v1',
    message: 'Failed to fetch',
  });
  assert.match(cors, /Local Companion Bridge/);

  const proxy = diagnoseProviderError({
    provider: 'freellmapi',
    protocol: 'openai',
    transport: 'proxy',
    baseUrl: 'http://127.0.0.1:31415/v1',
    message: 'ECONNREFUSED',
  });
  assert.match(proxy, /Cloud preview server cannot reach/);
});

test('Gemini adapter regression: enforces strict BYOK (ignores process.env.GEMINI_API_KEY) and never throws getClient error', async () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const fakeOwnerKey = 'AIzaOwnerSecretKey_MUST_NEVER_BE_USED_99999';
  process.env.GEMINI_API_KEY = fakeOwnerKey;
  try {
    const res = await testGeminiConnection();
    assert.equal(res.ok, false);
    assert.equal(res.code, GEMINI_BYOK_REQUIRED_CODE);
    assert.ok(!String(res.error || '').includes('getClient'));
    assert.ok(!String(res.error || '').includes(fakeOwnerKey));

    const events: string[] = [];
    await assert.rejects(
      () =>
        streamGemini(
          {
            provider: 'gemini',
            protocol: 'gemini-interactions',
            model: 'gemini-helium',
            messages: [{ role: 'user', content: 'hi' }],
          },
          (ev) => events.push(ev.type),
          new AbortController().signal
        ),
      (err: Error & { status?: number; code?: string }) =>
        err.status === 401 &&
        err.code === GEMINI_BYOK_REQUIRED_CODE &&
        !err.message.includes('getClient') &&
        !err.message.includes(fakeOwnerKey)
    );
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});

test('dispatchProviderRequest honors transport strictly (direct vs bridge vs proxy)', async () => {
  const calls: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    calls.push(String(input));
    return new Response(JSON.stringify({ data: [{ id: 'model-a' }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const baseProvider: ProviderConfig = {
    id: 'freellmapi',
    label: 'FreeLLMAPI',
    enabled: true,
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:31415',
    apiKey: 'freellmapi-demo',
    defaultModel: 'auto',
    models: ['auto'],
    transport: 'direct',
    requiresKey: false,
  };

  // Direct must NEVER call /api/*
  const directRes = await dispatchProviderRequest('test', baseProvider, undefined, { fetchImpl: fakeFetch });
  assert.equal(directRes.ok, true);
  assert.equal(directRes.transportUsed, 'direct');
  assert.equal(calls[0], 'http://127.0.0.1:31415/v1/models');

  // Bridge must call /proxy on Companion Bridge
  calls.length = 0;
  const bridgeRes = await dispatchProviderRequest(
    'test',
    { ...baseProvider, transport: 'bridge' },
    undefined,
    {
      fetchImpl: fakeFetch,
      bridge: { enabled: true, connected: true, url: 'http://127.0.0.1:4321', token: 'tok', cwd: '/tmp' },
    }
  );
  assert.equal(bridgeRes.ok, true);
  assert.equal(bridgeRes.transportUsed, 'bridge');
  assert.equal(calls[0], 'http://127.0.0.1:4321/proxy');

  // Proxy must call /api/llm/test
  calls.length = 0;
  const proxyFetch: typeof fetch = async (input) => {
    calls.push(String(input));
    return new Response(JSON.stringify({ ok: true, latencyMs: 12, modelCount: 1 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  const proxyRes = await dispatchProviderRequest(
    'test',
    { ...baseProvider, transport: 'proxy' },
    undefined,
    { fetchImpl: proxyFetch }
  );
  assert.equal(proxyRes.ok, true);
  assert.equal(proxyRes.transportUsed, 'proxy');
  assert.equal(calls[0], '/api/llm/test');
});

test('bridgeGuards enforce workspace jail, loopback-only proxy, and safe CLI args', () => {
  const root = path.resolve('/tmp/tricode-ws');
  assert.equal(isPathInsideRoot(root, 'src/app.ts'), true);
  assert.equal(isPathInsideRoot(root, '../../etc/passwd'), false);
  assert.throws(() => resolveSafeWorkspacePath(root, '../secret.env'));

  assert.equal(isLoopbackProxyTarget('http://127.0.0.1:31415/v1/models').allowed, true);
  assert.equal(isLoopbackProxyTarget('http://localhost:11434/v1/models').allowed, true);
  assert.equal(isLoopbackProxyTarget('https://example.com/v1/models').allowed, false);
  assert.equal(isLoopbackProxyTarget('http://169.254.169.254/latest/meta-data').allowed, false);

  const args = buildSafeClaudeCliArgs('hello; rm -rf /', 'claude-sonnet');
  assert.deepEqual(args, ['-p', 'hello; rm -rf /', '--output-format', 'stream-json', '--verbose', '--model', 'claude-sonnet']);
});

test('generated companion-bridge.mjs passes node --check and hardens Windows claude/powershell spawning', () => {
  const script = generateCompanionBridgeScript('http://localhost:3000');
  assert.ok(!script.trimStart().startsWith('<'));
  assert.ok(!/<!doctype/i.test(script));

  // Verify Windows resolution & safe spawning patterns
  assert.match(script, /execFile\('where\.exe',\s*\['claude'\]/);
  assert.match(script, /function selectPreferredClaudeCandidate/);
  assert.match(script, /const useShell = Boolean\(isWin && \(target\.useShell \|\| target\.isShim \|\| target\.bin === 'claude'\)\)/);
  assert.match(script, /child\.stdin\.write\(prompt,\s*'utf8'\)/);
  assert.ok(!/const cliArgs = \['-p',\s*prompt/.test(script), 'prompt must not be passed in cliArgs');
  assert.match(script, /signal:\s*ac\.signal/);
  assert.match(script, /powershell\.exe/);
  assert.match(script, /Access-Control-Allow-Private-Network/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-bridge-check-'));
  const scriptPath = path.join(tmpDir, 'companion-bridge.mjs');
  try {
    fs.writeFileSync(scriptPath, script, 'utf8');
    execFileSync(process.execPath, ['--check', scriptPath], { stdio: 'pipe' });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('generated companion-bridge.mjs /health returns HTTP 200 without spawn EINVAL when claude is missing', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-bridge-health-'));
  const scriptPath = path.join(tmpDir, 'companion-bridge.mjs');
  const workspaceDir = path.join(tmpDir, 'new-workspace');
  const port = 4390 + Math.floor(Math.random() * 500);
  const token = 'test-bridge-token';
  fs.writeFileSync(scriptPath, generateCompanionBridgeScript('http://localhost:3000'), 'utf8');

  const child = spawn(
    process.execPath,
    [scriptPath, '--port', String(port), '--cwd', workspaceDir, '--token', token, '--allowed-origin', 'http://localhost:3000'],
    {
      env: { ...process.env, PATH: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  );

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Bridge did not start in time')), 5000);
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += chunk.toString('utf8');
        if (out.includes('Companion Bridge ready')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.stderr.on('data', (chunk) => {
        out += chunk.toString('utf8');
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Bridge exited early (${code}): ${out}`));
      });
    });

    // Verify auth enforcement
    const unauth = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(unauth.status, 401);

    // Verify /health returns 200 even with missing claude CLI (no 500 / no spawn EINVAL)
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Origin: 'http://localhost:3000',
      },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('access-control-allow-private-network'), 'true');
    assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:3000');

    const body = (await res.json()) as {
      ok: boolean;
      cwd: string;
      claudeCliAvailable: boolean;
      claudeError?: string;
    };
    assert.equal(body.ok, true);
    assert.equal(body.cwd, path.resolve(workspaceDir));
    assert.equal(body.claudeCliAvailable, false);
    assert.equal(typeof body.claudeError, 'string');
    assert.ok(!String(body.claudeError || '').includes('EINVAL'));
    assert.equal(fs.existsSync(workspaceDir), true);
  } finally {
    child.kill();
    await new Promise((resolve) => child.once('exit', resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('selectPreferredClaudeCandidate prefers .exe over .cmd/.bat shims and bare names', () => {
  const script = generateCompanionBridgeScript('http://localhost:3000');
  const match = script.match(
    /function isCmdOrBatShim[\s\S]*?function selectPreferredClaudeCandidate\([\s\S]*?\n\}/
  );
  assert.ok(match, 'Helper functions should exist in generated script');
  const selectFn = new Function(`${match[0]}; return selectPreferredClaudeCandidate;`)() as (
    lines: string[]
  ) => { bin: string; isShim: boolean; useShell: boolean; resolved: boolean } | null;

  assert.deepEqual(
    selectFn([
      'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude',
      'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd',
      'C:\\Users\\dev\\.local\\bin\\claude.exe',
    ]),
    { bin: 'C:\\Users\\dev\\.local\\bin\\claude.exe', isShim: false, useShell: false, resolved: true }
  );

  assert.deepEqual(
    selectFn([
      'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude',
      'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd',
    ]),
    { bin: 'C:\\Users\\dev\\AppData\\Roaming\\npm\\claude.cmd', isShim: true, useShell: true, resolved: true }
  );

  assert.deepEqual(selectFn(['C:\\tools\\claude.BAT']), {
    bin: 'C:\\tools\\claude.BAT',
    isShim: true,
    useShell: true,
    resolved: true,
  });

  assert.equal(selectFn(['   ', '']), null);
});

test('parseModelCatalogWithMeta preserves FreeLLMAPI availability, context window, and tool support', () => {
  const parsed = parseModelCatalogWithMeta(
    {
      data: [
        {
          id: 'qwen-3-coder',
          available: true,
          context_window: 131072,
          supports_tools: true,
        },
        {
          id: 'llama-needs-key',
          available: false,
          unavailable_reason: 'no_key',
          execution_status: 'needsKey',
        },
      ],
    },
    true
  );
  assert.deepEqual(parsed.models, ['auto', 'qwen-3-coder', 'llama-needs-key']);
  assert.equal(parsed.catalog[0].id, 'auto');
  assert.equal(parsed.catalog[0].available, true);
  assert.equal(parsed.catalog[1].contextWindow, 131072);
  assert.equal(parsed.catalog[1].supportsTools, true);
  assert.equal(parsed.catalog[2].available, false);
  assert.equal(parsed.catalog[2].unavailableReason, 'no_key');
});

test('ModelSwitcherPanel renders all 5 providers with FreeLLMAPI auto and unavailable/needsKey filter chip', () => {
  const providers: ProviderConfig[] = DEFAULT_PROVIDERS.map((p) =>
    p.id === 'freellmapi'
      ? {
          ...p,
          models: ['auto', 'qwen-3-coder', 'blocked-model'],
          modelsSynced: true,
          modelCatalog: [
            { id: 'auto', label: 'Auto Router', available: true },
            { id: 'qwen-3-coder', available: true, contextWindow: 131072, supportsTools: true },
            { id: 'blocked-model', available: false, unavailableReason: 'no_key' },
          ],
        }
      : p.id === 'ollama'
      ? { ...p, models: ['qwen3:8b'], modelsSynced: true }
      : p
  );

  // Default (unavailable hidden)
  const htmlHidden = renderToStaticMarkup(
    React.createElement(ModelSwitcherPanel, {
      providers,
      statuses: {},
      bridge: { ...DEFAULT_BRIDGE_CONFIG, connected: true, claudeCliAvailable: true },
      activeProviderId: 'freellmapi',
      activeModel: 'auto',
      onSelect: () => {},
      onSyncProvider: () => {},
      onOpenSettings: () => {},
    })
  );

  // All 5 providers visible; default Claude/OpenAI show Free Web badges
  assert.match(htmlHidden, /data-provider-section="gemini"/);
  assert.match(htmlHidden, /data-provider-section="freellmapi"/);
  assert.match(htmlHidden, /data-provider-section="ollama"/);
  assert.match(htmlHidden, /data-provider-section="claude"/);
  assert.match(htmlHidden, /data-provider-section="openai"/);
  assert.match(htmlHidden, /Free Web/);
  assert.match(htmlHidden, /claude-free-web/);
  assert.match(htmlHidden, /chatgpt-free-web/);
  assert.match(htmlHidden, /Show unavailable \/ needsKey models/);
  assert.match(htmlHidden, /qwen-3-coder/);
  assert.match(htmlHidden, /128k/);
  assert.match(htmlHidden, /tools/);
  assert.match(htmlHidden, /qwen3:8b/);
  assert.ok(!htmlHidden.includes('blocked-model'), 'unavailable model should be hidden by default');

  // Verify Official Local Claude CLI badge still renders when claude-cli mode is selected
  const cliProviders = providers.map((p) =>
    p.id === 'claude' ? { ...p, authMode: 'claude-cli' as const, defaultModel: '' } : p
  );
  const htmlCli = renderToStaticMarkup(
    React.createElement(ModelSwitcherPanel, {
      providers: cliProviders,
      statuses: {},
      bridge: { ...DEFAULT_BRIDGE_CONFIG, connected: true, claudeCliAvailable: true },
      activeProviderId: 'claude',
      activeModel: 'claude-cli',
      onSelect: () => {},
      onSyncProvider: () => {},
      onOpenSettings: () => {},
    })
  );
  assert.match(htmlCli, /Paid CLI/);
  assert.match(htmlHidden, /Not Connected/);

  // Toggle enabled (unavailable visible)
  const htmlShown = renderToStaticMarkup(
    React.createElement(ModelSwitcherPanel, {
      providers,
      statuses: {},
      bridge: { ...DEFAULT_BRIDGE_CONFIG, connected: true, claudeCliAvailable: true },
      activeProviderId: 'freellmapi',
      activeModel: 'auto',
      initialShowUnavailable: true,
      onSelect: () => {},
      onSyncProvider: () => {},
      onOpenSettings: () => {},
    })
  );
  assert.match(htmlShown, /blocked-model/);
  assert.match(htmlShown, /no_key/);
});

test('dispatchProviderRequest routes FreeLLMAPI streams via bridge with native + fallback tool calls and never silently falls back to Gemini', async () => {
  const sentUrls: string[] = [];
  const events: LLMStreamEvent[] = [];

  const encoder = new TextEncoder();
  const bridgeStreamFetch: typeof fetch = async (input, init) => {
    sentUrls.push(String(input));
    const body = JSON.parse(String(init?.body || '{}')) as { url?: string };
    assert.equal(body.url, 'http://127.0.0.1:31415/v1/chat/completions');
    const sse =
      'data: ' +
      JSON.stringify({ choices: [{ delta: { content: 'Checking file.' } }] }) +
      '\n\n' +
      'data: ' +
      JSON.stringify({
        choices: [
          {
            delta: {
              tool_calls: [{ index: 0, id: 'tc_1', function: { name: 'Read', arguments: '{"path":"app.js"}' } }],
            },
          },
        ],
      }) +
      '\n\ndata: [DONE]\n\n';
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(sse));
        controller.close();
      },
    });
    return new Response(stream, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  };

  const freeProv = DEFAULT_PROVIDERS.find((p) => p.id === 'freellmapi')!;
  await dispatchProviderRequest(
    'stream',
    freeProv,
    {
      req: {
        model: 'auto',
        messages: [{ role: 'user', content: 'read app.js' }],
        tools: [{ name: 'Read', description: 'Read file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }],
      },
      onEvent: (ev) => events.push(ev),
    },
    {
      bridge: { enabled: true, connected: true, url: 'http://127.0.0.1:4321', token: 'tok', cwd: 'C:\\TriCodeWorkspace' },
      fetchImpl: bridgeStreamFetch,
    }
  );

  assert.deepEqual(sentUrls, ['http://127.0.0.1:4321/proxy']);
  assert.ok(events.some((e) => e.type === 'text' && e.delta.includes('Checking file.')));
  const tc = events.find((e) => e.type === 'tool_call');
  assert.ok(tc && tc.type === 'tool_call');
  assert.equal(tc.call.name, 'Read');
  assert.deepEqual(tc.call.arguments, { path: 'app.js' });

  // Verify proxy mode NEVER attaches a silent fallbackChain to Gemini
  let capturedBody: Record<string, unknown> = {};
  const proxyErrFetch: typeof fetch = async (input, init) => {
    sentUrls.push(String(input));
    capturedBody = JSON.parse(String(init?.body || '{}'));
    return new Response(JSON.stringify({ error: 'Upstream 503' }), {
      status: 503,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  const errEvents: LLMStreamEvent[] = [];
  await dispatchProviderRequest(
    'stream',
    { ...freeProv, transport: 'proxy' },
    { req: { model: 'auto', messages: [{ role: 'user', content: 'hi' }] }, onEvent: (e) => errEvents.push(e) },
    { allProviders: DEFAULT_PROVIDERS, fetchImpl: proxyErrFetch }
  );
  assert.equal(capturedBody.fallbackChain, undefined);
  assert.ok(errEvents.some((e) => e.type === 'error' && e.message.includes('Upstream 503')));

  // Verify XML/JSON fallback parser handles <tool_call> and <function=...>
  const extracted = extractFallbackToolCalls(
    'Let me inspect.\n<function=Read>{"path":"utils.js"}</function>',
    ['Read', 'Write']
  );
  assert.equal(extracted.calls.length, 1);
  assert.equal(extracted.calls[0].name, 'Read');
  assert.deepEqual(extracted.calls[0].arguments, { path: 'utils.js' });
});

test('Free Web URL builders encode prompts, default Claude ?q= OFF, and drop ?q= over 4,500 chars', () => {
  const shortPrompt = 'Compare React & Vue for dashboards?';
  const gptShort = buildChatGptWebUrl(shortPrompt);
  assert.equal(gptShort.prefilled, true);
  assert.equal(gptShort.truncated, false);
  assert.equal(gptShort.url, `https://chatgpt.com/?q=${encodeURIComponent(shortPrompt)}`);

  // Claude defaults to clean /new without ?q=
  const claudeDefault = buildClaudeWebUrl(shortPrompt);
  assert.equal(claudeDefault.url, 'https://claude.ai/new');
  assert.equal(claudeDefault.prefilled, false);
  assert.equal(claudeDefault.truncated, false);

  // Claude adds ?q= only when opt-in tryPrefill is true
  const claudePrefill = buildClaudeWebUrl(shortPrompt, true);
  assert.equal(claudePrefill.url, `https://claude.ai/new?q=${encodeURIComponent(shortPrompt)}`);
  assert.equal(claudePrefill.prefilled, true);

  // Over MAX_WEB_PROMPT_URL_CHARS drops ?q= safely for both
  const hugePrompt = 'x'.repeat(MAX_WEB_PROMPT_URL_CHARS + 50);
  const gptHuge = buildChatGptWebUrl(hugePrompt);
  assert.equal(gptHuge.url, 'https://chatgpt.com/');
  assert.equal(gptHuge.prefilled, false);
  assert.equal(gptHuge.truncated, true);

  const claudeHuge = buildClaudeWebUrl(hugePrompt, true);
  assert.equal(claudeHuge.url, 'https://claude.ai/new');
  assert.equal(claudeHuge.prefilled, false);
  assert.equal(claudeHuge.truncated, true);
});

test('pickDefaultFreeProvider skips unconfigured Gemini and paid Claude/OpenAI, and isColumnAnswered counts streamed + pasted replies', () => {
  const pickedBlank = pickDefaultFreeProvider(DEFAULT_PROVIDERS);
  assert.equal(pickedBlank.provider.id, 'freellmapi');
  assert.equal(pickedBlank.badge, 'Free · Local');

  const withOwnGeminiKey = DEFAULT_PROVIDERS.map((p) =>
    p.id === 'gemini' ? { ...p, apiKey: 'AIzaUserOwnKey123456' } : p
  );
  const pickedWithKey = pickDefaultFreeProvider(withOwnGeminiKey);
  assert.equal(pickedWithKey.provider.id, 'gemini');
  assert.equal(pickedWithKey.badge, 'Free · Own Key');

  const pickedPaidAttempt = pickDefaultFreeProvider(withOwnGeminiKey, 'openai', 'gpt-5');
  assert.equal(pickedPaidAttempt.provider.id, 'gemini');

  const pickedFreeLlm = pickDefaultFreeProvider(DEFAULT_PROVIDERS, 'freellmapi', 'auto');
  assert.equal(pickedFreeLlm.provider.id, 'freellmapi');
  assert.equal(pickedFreeLlm.model, 'auto');
  assert.equal(pickedFreeLlm.badge, 'Free · Local');

  // Default Claude and OpenAI are free-web ready without API keys
  const claude = DEFAULT_PROVIDERS.find((p) => p.id === 'claude')!;
  const openai = DEFAULT_PROVIDERS.find((p) => p.id === 'openai')!;
  const geminiBlank = DEFAULT_PROVIDERS.find((p) => p.id === 'gemini')!;
  assert.equal(isFreeWebProvider(claude), true);
  assert.equal(isFreeWebProvider(openai), true);
  assert.equal(isProviderReady(claude, false), true);
  assert.equal(isProviderReady(openai, false), true);
  assert.equal(isProviderReady(geminiBlank, false), false);

  // Mixed streamed + pasted columns count as answered
  const mixed: ArenaColumnResult[] = [
    { id: 'col_gemini', provider: 'gemini', model: 'gemini-helium', status: 'done', content: 'Gemini answer' },
    { id: 'col_openai', provider: 'openai', model: 'chatgpt-free-web', status: 'web_sync', content: 'ChatGPT pasted reply', webLabel: 'ChatGPT Free' },
    { id: 'col_claude', provider: 'claude', model: 'claude-free-web', status: 'web_sync', content: '   ' },
  ];
  assert.equal(mixed.filter(isColumnAnswered).length, 2);
});

test('CompareArena and PromptLibrary show honest BYOK CTA on blank session and keep FreeLLMAPI ready', () => {
  const arenaHtml = renderToStaticMarkup(
    React.createElement(CompareArena, {
      providers: DEFAULT_PROVIDERS,
      statuses: {},
      runs: [],
      onSaveRun: () => {},
      onOpenSettings: () => {},
      onContinueInChat: () => {},
      onApplyToWorkspace: () => {},
      bridge: DEFAULT_BRIDGE_CONFIG,
      onToast: () => {},
    })
  );
  assert.match(arenaHtml, /Compare Live/);
  assert.match(arenaHtml, /Add Column/);
  assert.match(arenaHtml, /Diff Highlight/);
  assert.match(arenaHtml, /Free · Local/);
  assert.match(arenaHtml, /Get Free Gemini API Key/);
  assert.ok(!arenaHtml.includes('Launch All Free Web Tabs'), 'Default arena must not show free-web launch bar');
  assert.ok(!arenaHtml.includes('Paste Reply'), 'Default arena must not render copy-paste reply boxes');
  assert.ok(!arenaHtml.includes('(setup)'), 'Default live-first arena must not show blocking setup label');

  const libHtml = renderToStaticMarkup(
    React.createElement(PromptLibrary, {
      prompts: SEEDED_PROMPTS,
      onUpdatePrompts: () => {},
      onRunInArena: () => {},
      onRunInChat: () => {},
      onRunInTerminal: () => {},
      providers: DEFAULT_PROVIDERS,
      statuses: {},
      bridge: DEFAULT_BRIDGE_CONFIG,
      onToast: () => {},
    })
  );
  assert.match(libHtml, /Free · Local/);
  assert.match(libHtml, /ChatGPT Web/);
  assert.match(libHtml, /Claude Web/);
  assert.match(libHtml, /Run in Compare Arena/);
  assert.match(libHtml, /Send to Terminal/);
});

test('all 6 permission modes, Shift+Tab cycle, compound Bash rules, and protected paths', () => {
  // Safe cycle excludes auto and bypassPermissions
  assert.deepEqual(getPermissionCycleOrder(false), ['default', 'acceptEdits', 'plan', 'dontAsk']);
  assert.deepEqual(getPermissionCycleOrder(true), [
    'default',
    'acceptEdits',
    'plan',
    'auto',
    'dontAsk',
    'bypassPermissions',
  ]);
  assert.equal(getNextPermissionMode('dontAsk', false), 'default');
  assert.equal(getNextPermissionMode('plan', true), 'auto');
  assert.equal(getNextPermissionMode('bypassPermissions', true), 'default');

  // Deny > Ask > Allow precedence
  assert.equal(
    evaluatePermission({
      toolName: 'Bash',
      args: { command: 'git status' },
      mode: 'auto',
      allowRules: ['Bash(git status *)'],
      askRules: ['Bash(git status *)'],
      denyRules: ['Bash(git status *)'],
    }).decision,
    'deny'
  );
  assert.equal(
    evaluatePermission({
      toolName: 'Bash',
      args: { command: 'git status' },
      mode: 'auto',
      allowRules: ['Bash(git status *)'],
      askRules: ['Bash(git status *)'],
      denyRules: [],
    }).decision,
    'ask'
  );

  // Trailing " *" matches bare command and with args, compound commands require ALL subcommands allowed
  assert.equal(
    evaluatePermission({
      toolName: 'Bash',
      args: { command: 'git status' },
      mode: 'dontAsk',
      allowRules: ['Bash(git status *)'],
      denyRules: [],
    }).decision,
    'allow'
  );
  assert.equal(
    evaluatePermission({
      toolName: 'Bash',
      args: { command: 'git status && rm -rf /tmp/x' },
      mode: 'dontAsk',
      allowRules: ['Bash(git status *)'],
      denyRules: [],
    }).decision,
    'deny'
  );

  // acceptEdits allows Write on normal files, asks on protected .git/.claude paths and Bash
  assert.equal(
    evaluatePermission({
      toolName: 'Write',
      args: { path: 'src/index.ts' },
      mode: 'acceptEdits',
      allowRules: [],
      denyRules: [],
    }).decision,
    'allow'
  );
  assert.equal(
    evaluatePermission({
      toolName: 'Write',
      args: { path: '.claude/settings.json' },
      mode: 'acceptEdits',
      allowRules: [],
      denyRules: [],
    }).decision,
    'ask'
  );
  assert.equal(
    evaluatePermission({
      toolName: 'Bash',
      args: { command: 'npm test' },
      mode: 'acceptEdits',
      allowRules: [],
      denyRules: [],
    }).decision,
    'ask'
  );

  // dontAsk auto-denies unapproved writes without hanging
  assert.equal(
    evaluatePermission({
      toolName: 'Write',
      args: { path: 'src/foo.ts' },
      mode: 'dontAsk',
      allowRules: [],
      denyRules: [],
    }).decision,
    'deny'
  );

  // bypassPermissions skips prompts including protected paths when no explicit deny rule matches,
  // while explicit Deny rules ALWAYS win (Deny > Ask > Allow).
  assert.equal(
    evaluatePermission({
      toolName: 'Write',
      args: { path: '.git/config' },
      mode: 'bypassPermissions',
      allowRules: [],
      denyRules: [],
    }).decision,
    'allow'
  );
  assert.equal(
    evaluatePermission({
      toolName: 'Write',
      args: { path: '.git/config' },
      mode: 'bypassPermissions',
      allowRules: [],
      denyRules: ['Write'],
    }).decision,
    'deny'
  );
});

test('isBlockedSystemRoot and isPathInsideApprovedRoots block OS roots and traversal', () => {
  assert.equal(isBlockedSystemRoot('C:\\'), true);
  assert.equal(isBlockedSystemRoot('C:\\Windows'), true);
  assert.equal(isBlockedSystemRoot('C:\\Windows\\System32'), true);
  assert.equal(isBlockedSystemRoot('C:\\Program Files\\Node'), true);
  assert.equal(isBlockedSystemRoot('C:\\Program Files (x86)\\Foo'), true);
  assert.equal(isBlockedSystemRoot('C:\\System Volume Information'), true);
  assert.equal(isBlockedSystemRoot('/etc'), true);
  assert.equal(isBlockedSystemRoot('/etc/ssh'), true);
  assert.equal(isBlockedSystemRoot('C:\\TriCodeWorkspace'), false);
  assert.equal(isBlockedSystemRoot('/tmp/my-project'), false);

  const root = path.resolve('/tmp/approved-proj');
  assert.equal(isPathInsideApprovedRoots(path.join(root, 'src/a.ts'), [root]), true);
  assert.equal(isPathInsideApprovedRoots(path.resolve('/tmp/other/a.ts'), [root]), false);
});

test('buildSafeClaudeCliArgs options form, buildClaudeCliArgs, denial parser, and secret redaction', () => {
  const args = buildSafeClaudeCliArgs({
    permissionMode: 'acceptEdits',
    addDirs: ['C:\\Shared'],
    allowedTools: ['Bash(git status *)'],
    disallowedTools: ['Read(secrets/**)'],
    model: 'claude-sonnet-4-5',
    effort: 'high',
    resumeSessionId: 'sess_123',
    includePartialMessages: true,
    permissionPromptsNone: true,
  });
  assert.ok(args.includes('--include-partial-messages'));
  assert.ok(args.includes('--permission-mode'));
  assert.ok(args.includes('acceptEdits'));
  assert.ok(args.includes('--add-dir'));
  assert.ok(args.includes('C:\\Shared'));
  assert.ok(args.includes('--allowedTools'));
  assert.ok(args.includes('--disallowedTools'));
  assert.ok(args.includes('--resume'));
  assert.ok(args.includes('sess_123'));
  assert.ok(args.includes('--effort'));
  assert.ok(args.includes('high'));
  assert.ok(args.includes('--permission-prompts'));
  assert.ok(args.includes('none'));

  const clientArgs = buildClaudeCliArgs({
    permissionMode: 'dontAsk',
    addDirs: ['/tmp/extra'],
    allowedTools: ['Bash(npm test *)'],
  });
  assert.deepEqual(clientArgs, [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-mode',
    'dontAsk',
    '--add-dir',
    '/tmp/extra',
    '--allowedTools',
    'Bash(npm test *)',
  ]);

  const denials = parsePermissionDenialsFromCliEvent({
    type: 'result',
    is_error: false,
    permission_denials: [
      {
        tool_name: 'Bash',
        tool_input: { command: 'git status --short' },
        reason: 'Requires confirmation',
      },
    ],
  });
  assert.equal(denials.length, 1);
  assert.equal(denials[0].toolName, 'Bash');
  assert.equal(denials[0].suggestedRule, 'Bash(git status *)');

  const redacted = JSON.parse(
    redactSecretsInSettingsJson(
      JSON.stringify({
        env: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:31415', ANTHROPIC_AUTH_TOKEN: 'secret-tok' },
        permissions: { allow: ['Bash(git status *)'] },
      })
    )
  ) as { env: Record<string, string>; permissions: { allow: string[] } };
  assert.equal(redacted.env.ANTHROPIC_BASE_URL, 'http://127.0.0.1:31415');
  assert.match(redacted.env.ANTHROPIC_AUTH_TOKEN, /redacted/);
  assert.deepEqual(redacted.permissions.allow, ['Bash(git status *)']);
});

test('buildChatGptPkceAuthUrl defaults to dynamic_agent_client with agent_name_hint', async () => {
  const res = await buildChatGptPkceAuthUrl({
    clientId: '',
    issuer: 'https://auth.openai.com',
    callbackPort: 1455,
    scopes: 'openid profile email offline_access',
    extAgentHostId: 'host_abc',
    connected: false,
  });
  assert.equal(res.clientId, OPENAI_DYNAMIC_CLIENT_ID);
  const parsed = new URL(res.url);
  assert.equal(parsed.searchParams.get('client_id'), 'dynamic_agent_client');
  assert.equal(parsed.searchParams.get('agent_name_hint'), 'TriCode Studio');
  assert.equal(parsed.searchParams.get('ext_agent_host_id'), 'host_abc');
  assert.equal(parsed.searchParams.get('code_challenge_method'), 'S256');
});

test('companion-bridge.mjs v2 serves /fs/browse-dirs, /fs/mkdir, blocks /etc on /roots/add, and blocks unapproved roots', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-bridge-v2-'));
  const scriptPath = path.join(tmpDir, 'companion-bridge.mjs');
  const workspaceDir = path.join(tmpDir, 'ws');
  const port = 4920 + Math.floor(Math.random() * 400);
  const token = 'v2-tok';
  fs.writeFileSync(scriptPath, generateCompanionBridgeScript('http://localhost:3000'), 'utf8');

  const child = spawn(
    process.execPath,
    [scriptPath, '--port', String(port), '--cwd', workspaceDir, '--token', token, '--allowed-origin', 'http://localhost:3000'],
    { env: { ...process.env, PATH: '' }, stdio: ['ignore', 'pipe', 'pipe'] }
  );

  const authHeaders = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
    Origin: 'http://localhost:3000',
  };

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Bridge v2 did not start')), 5000);
      let out = '';
      child.stdout.on('data', (c) => {
        out += c.toString('utf8');
        if (out.includes('Companion Bridge ready')) {
          clearTimeout(timer);
          resolve();
        }
      });
      child.stderr.on('data', (c) => (out += c.toString('utf8')));
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`Bridge exited (${code}): ${out}`));
      });
    });

    // Block OS system root on /roots/add
    const blockedRes = await fetch(`http://127.0.0.1:${port}/roots/add`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ path: '/etc' }),
    });
    assert.equal(blockedRes.status, 403);

    // Block unapproved root on /fs/list
    const unapprovedRes = await fetch(
      `http://127.0.0.1:${port}/fs/list?root=${encodeURIComponent(os.tmpdir())}`,
      { headers: authHeaders }
    );
    assert.equal(unapprovedRes.status, 403);

    // Create subfolder inside approved workspace root via /fs/mkdir
    const mkdirRes = await fetch(`http://127.0.0.1:${port}/fs/mkdir`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ path: 'sub/nested', root: workspaceDir }),
    });
    assert.equal(mkdirRes.status, 200);
    assert.equal(fs.existsSync(path.join(workspaceDir, 'sub', 'nested')), true);

    // Browse directories inside approved workspace root
    const browseRes = await fetch(
      `http://127.0.0.1:${port}/fs/browse-dirs?path=${encodeURIComponent(workspaceDir)}`,
      { headers: authHeaders }
    );
    assert.equal(browseRes.status, 200);
    const browseJson = (await browseRes.json()) as { entries: Array<{ name: string }> };
    assert.ok(browseJson.entries.some((e) => e.name === 'sub'));

    // Approved root persisted next to script
    assert.equal(fs.existsSync(path.join(tmpDir, 'approved-roots.json')), true);

    // /fs/list returns hierarchical nodes alongside flat files array
    fs.writeFileSync(path.join(workspaceDir, 'README.md'), '# hello', 'utf8');
    fs.mkdirSync(path.join(workspaceDir, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'node_modules', 'pkg', 'index.js'), 'module.exports = {};', 'utf8');
    const listRes = await fetch(
      `http://127.0.0.1:${port}/fs/list?root=${encodeURIComponent(workspaceDir)}`,
      { headers: authHeaders }
    );
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      files: string[];
      nodes?: Array<{ name: string; type: string; children?: unknown[] }>;
    };
    assert.ok(Array.isArray(listJson.files) && listJson.files.includes('README.md'));
    assert.ok(Array.isArray(listJson.nodes) && listJson.nodes.some((n) => n.name === 'README.md'));

    // /claude-ext/scan returns metadata and strictly redacts env secret values
    const claudeDir = path.join(workspaceDir, '.claude');
    const skillDir = path.join(claudeDir, 'skills', 'hello-skill');
    const agentDir = path.join(claudeDir, 'agents');
    fs.mkdirSync(skillDir, { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      '---\nname: hello-skill\ndescription: Greets the user\n---\nSay hello!\n',
      'utf8'
    );
    fs.writeFileSync(
      path.join(agentDir, 'reviewer.md'),
      '---\nname: reviewer\ndescription: Reviews diffs\n---\nReview carefully.\n',
      'utf8'
    );
    const secretValue = 'sk-super-secret-value-DO-NOT-LEAK-98765';
    fs.writeFileSync(
      path.join(claudeDir, 'settings.json'),
      JSON.stringify({
        env: { ANTHROPIC_AUTH_TOKEN: secretValue, CUSTOM_API_KEY: secretValue },
        hooks: {
          PreToolUse: [
            { matcher: 'Bash', hooks: [{ type: 'command', command: 'echo check' }] },
          ],
        },
      }),
      'utf8'
    );

    const scanRes = await fetch(
      `http://127.0.0.1:${port}/claude-ext/scan?root=${encodeURIComponent(workspaceDir)}&claudeConfigDir=${encodeURIComponent(path.join(tmpDir, 'empty-user-claude'))}`,
      { headers: authHeaders }
    );
    assert.equal(scanRes.status, 200);
    const scanText = await scanRes.text();
    assert.ok(!scanText.includes(secretValue), 'Secret env value must NEVER appear in /claude-ext/scan response');
    const scanJson = JSON.parse(scanText) as {
      skills: Array<{ name: string }>;
      agents: Array<{ name: string }>;
      hooks: Array<{ event: string }>;
      redactedEnvKeys: string[];
    };
    assert.ok(scanJson.skills.some((s) => s.name === 'hello-skill'));
    assert.ok(scanJson.agents.some((a) => a.name === 'reviewer'));
    assert.ok(scanJson.hooks.some((h) => h.event === 'PreToolUse'));
    assert.ok(scanJson.redactedEnvKeys.includes('ANTHROPIC_AUTH_TOKEN'));
    assert.ok(scanJson.redactedEnvKeys.includes('CUSTOM_API_KEY'));
  } finally {
    child.kill();
    await new Promise((resolve) => child.once('exit', resolve));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('buildGeminiInputSteps replays rawSteps verbatim and orders function_call before function_result', () => {
  const messages: NormalizedMessage[] = [
    { role: 'user', content: 'List files and read README' },
    {
      role: 'assistant',
      content: 'Checking now',
      sourceProvider: 'gemini',
      sourceModel: 'gemini-helium',
      rawSteps: [
        { type: 'thought', signature: 'sig_thought_1', summary: [{ type: 'text', text: 'Plan' }] },
        { type: 'function_call', id: 'fc_1', name: 'Glob', arguments: { pattern: '*' }, thoughtSignature: 'sig_fc_1' },
        { type: 'function_call', id: 'fc_2', name: 'Read', arguments: { path: 'README.md' } },
      ],
      toolCalls: [
        { id: 'fc_1', name: 'Glob', arguments: { pattern: '*' }, thoughtSignature: 'sig_fc_1' },
        { id: 'fc_2', name: 'Read', arguments: { path: 'README.md' } },
      ],
    },
    // Intentionally out-of-order tool results to verify reordering
    { role: 'tool', toolCallId: 'fc_2', toolName: 'Read', content: '# README' },
    { role: 'tool', toolCallId: 'fc_1', toolName: 'Glob', content: 'README.md' },
  ];

  const steps = buildGeminiInputSteps(messages, 'gemini-helium');
  assert.equal(steps[0].type, 'user_input');
  assert.equal(steps[1].type, 'thought');
  assert.equal(steps[1].signature, 'sig_thought_1');
  assert.equal(steps[2].type, 'function_call');
  assert.equal(steps[2].id, 'fc_1');
  assert.equal(steps[2].thoughtSignature, 'sig_fc_1');
  assert.equal(steps[3].type, 'function_call');
  assert.equal(steps[3].id, 'fc_2');
  assert.equal(steps[4].type, 'function_result');
  assert.equal(steps[4].call_id, 'fc_1');
  assert.equal(steps[5].type, 'function_result');
  assert.equal(steps[5].call_id, 'fc_2');
});

test('buildGeminiInputSteps strips foreign signatures on cross-model switch and supports fallback flag', () => {
  const crossGemini: NormalizedMessage[] = [
    { role: 'user', content: 'Run check' },
    {
      role: 'assistant',
      content: '',
      sourceProvider: 'gemini',
      sourceModel: 'gemini-helium',
      rawSteps: [
        { type: 'function_call', id: 'fc_a', name: 'Read', arguments: { path: 'a.ts' }, signature: 'helium_sig' },
      ],
      toolCalls: [
        { id: 'fc_a', name: 'Read', arguments: { path: 'a.ts' }, thoughtSignature: 'helium_sig' },
      ],
    },
    { role: 'tool', toolCallId: 'fc_a', toolName: 'Read', content: 'export const a = 1;' },
  ];

  assert.equal(hasCrossModelToolHistory(crossGemini, 'gemini-3.5-flash-lite'), true);
  assert.equal(hasCrossModelToolHistory(crossGemini, 'gemini-helium'), false);

  const stripped = buildGeminiInputSteps(crossGemini, 'gemini-3.5-flash-lite');
  const fcStripped = stripped.find((s) => s.type === 'function_call')!;
  assert.equal(fcStripped.signature, undefined);
  assert.equal(fcStripped.thoughtSignature, undefined);
  assert.equal(fcStripped.thought_signature, undefined);

  const fromFreeLlm: NormalizedMessage[] = [
    { role: 'user', content: 'Inspect' },
    {
      role: 'assistant',
      content: '',
      sourceProvider: 'freellmapi',
      sourceModel: 'auto',
      toolCalls: [{ id: 'fc_b', name: 'Glob', arguments: { pattern: '*' }, thoughtSignature: 'foreign_sig' }],
    },
    { role: 'tool', toolCallId: 'fc_b', toolName: 'Glob', content: 'index.ts' },
  ];
  assert.equal(hasCrossModelToolHistory(fromFreeLlm, 'gemini-helium'), true);
  const withFallback = buildGeminiInputSteps(fromFreeLlm, 'gemini-helium', { allowSkipValidatorFallback: true });
  const fcFallback = withFallback.find((s) => s.type === 'function_call')!;
  assert.equal(fcFallback.thought_signature, 'skip_thought_signature_validator');
});

test('normalizeBashArgs accepts command/cmd/script and rejects empty or whitespace values', () => {
  assert.deepEqual(normalizeBashArgs({ command: '  ls -la  ' }), {
    ok: true,
    command: 'ls -la',
    sourceKey: 'command',
  });
  assert.deepEqual(normalizeBashArgs({ cmd: 'git status' }), {
    ok: true,
    command: 'git status',
    sourceKey: 'cmd',
  });
  assert.deepEqual(normalizeBashArgs({ script: 'echo hi' }), {
    ok: true,
    command: 'echo hi',
    sourceKey: 'script',
  });
  assert.equal(normalizeBashArgs({}).ok, false);
  assert.equal(normalizeBashArgs({ command: '' }).ok, false);
  assert.equal(normalizeBashArgs({ command: '   ' }).ok, false);
  assert.match(normalizeBashArgs({ command: '   ' }).error || '', /non-empty string/);
});

test('buildFileTreeFromPaths sorts folders first and collapses heavy dirs by default', () => {
  const paths = [
    'README.md',
    'src/index.ts',
    'src/app.ts',
    'node_modules/react/index.js',
    '.venv/Lib/site-packages/pkg.py',
    '__pycache__/mod.pyc',
  ];

  const collapsed = buildFileTreeFromPaths(paths, false);
  // Folders come before files at root
  const fileIdx = collapsed.findIndex((n) => n.name === 'README.md');
  const srcNode = collapsed.find((n) => n.name === 'src')!;
  assert.ok(fileIdx > collapsed.findIndex((n) => n.name === 'src'));
  assert.deepEqual(srcNode.children?.map((c) => c.name), ['app.ts', 'index.ts']);

  const nmCollapsed = collapsed.find((n) => n.name === 'node_modules');
  const pycCollapsed = collapsed.find((n) => n.name === '__pycache__');
  const venvCollapsed = collapsed.find((n) => n.name === '.venv');
  assert.ok(nmCollapsed && (nmCollapsed.children || []).length === 0, 'node_modules must stay collapsed');
  assert.ok(pycCollapsed && (pycCollapsed.children || []).length === 0, '__pycache__ must stay collapsed');
  assert.ok(venvCollapsed && (venvCollapsed.children || []).length === 0, '.venv must stay collapsed by default');

  const expanded = buildFileTreeFromPaths(paths, true);
  const nmExpanded = expanded.find((n) => n.name === 'node_modules')!;
  const venvExpanded = expanded.find((n) => n.name === '.venv')!;
  assert.equal(nmExpanded.children?.[0]?.name, 'react');
  assert.equal(venvExpanded.children?.[0]?.name, 'Lib');
});

test('extractGeminiApiKeyHeader sanitizes values and rejects placeholders/empty input', () => {
  assert.equal(extractGeminiApiKeyHeader(undefined), '');
  assert.equal(extractGeminiApiKeyHeader('   '), '');
  assert.equal(extractGeminiApiKeyHeader('MY_GEMINI_API_KEY'), '');
  assert.equal(extractGeminiApiKeyHeader('  "AIzaTestKey123"  '), 'AIzaTestKey123');
  assert.equal(extractGeminiApiKeyHeader('<AIzaBracketedKey>'), 'AIzaBracketedKey');
  assert.equal(extractGeminiApiKeyHeader(['AIzaFirstKey', 'AIzaSecondKey']), 'AIzaFirstKey');
});

test('dispatchProviderRequest sends x-gemini-api-key header only (never body.apiKey) and blocks blank Gemini requests', async () => {
  const geminiBlank = DEFAULT_PROVIDERS.find((p) => p.id === 'gemini')!;
  let fetchCalled = false;
  const noCallFetch: typeof fetch = async () => {
    fetchCalled = true;
    throw new Error('Should not call server when BYOK Gemini key is missing');
  };

  const blankTest = await dispatchProviderRequest('test', geminiBlank, undefined, { fetchImpl: noCallFetch });
  assert.equal(blankTest.ok, false);
  assert.equal(fetchCalled, false);
  assert.match(String(blankTest.error || ''), /Gemini API key/i);

  let capturedHeaders: Record<string, string> = {};
  let capturedBody: Record<string, unknown> = {};
  const userKey = 'AIzaCallerOwnSecretKey_12345';
  const okFetch: typeof fetch = async (_input, init) => {
    const hdrs = new Headers(init?.headers as HeadersInit | undefined);
    capturedHeaders = Object.fromEntries(hdrs.entries());
    capturedBody = JSON.parse(String(init?.body || '{}')) as Record<string, unknown>;
    return new Response(JSON.stringify({ ok: true, latencyMs: 10, modelCount: 3, models: ['gemini-helium'] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const res = await dispatchProviderRequest(
    'test',
    { ...geminiBlank, apiKey: userKey },
    undefined,
    { fetchImpl: okFetch }
  );
  assert.equal(res.ok, true);
  assert.equal(capturedHeaders['x-gemini-api-key'], userKey);
  assert.equal(capturedBody.apiKey, undefined, 'Gemini key must NOT be duplicated in JSON body');
});

test('App shell renders collapsible StudioSidebar with all 8 modes and workspace switcher constraints', () => {
  const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  const sidebarSrc = fs.readFileSync(path.resolve('src/components/shell/StudioSidebar.tsx'), 'utf8');
  assert.match(appSrc, /<StudioSidebar/);
  assert.match(sidebarSrc, /label:\s*'Projects'/);
  assert.match(sidebarSrc, /label:\s*'Terminal'/);
  assert.match(sidebarSrc, /label:\s*'Auto CLI'/);
  assert.match(sidebarSrc, /label:\s*'Anime'/);
  assert.match(sidebarSrc, /label:\s*'Chat'/);
  assert.match(sidebarSrc, /label:\s*'Arena'/);
  assert.match(sidebarSrc, /label:\s*'Prompts'/);
  assert.match(sidebarSrc, /label:\s*'Settings'/);
  assert.match(sidebarSrc, /max-w-\[145px\]\s+shrink-0/);
  assert.match(sidebarSrc, /min-w-0\s+flex-1\s+truncate\s+bg-transparent\s+font-mono/);
  assert.match(sidebarSrc, /aria-label="Studio modes"/);
});

test('Multi-AI Chat state helpers prevent vanishing messages on stale snapshots and sanitize Firestore payloads', () => {
  const streamingThread: ChatThread = {
    id: 'chat_1',
    title: 'hello',
    provider: 'gemini',
    model: 'gemini-helium',
    systemPrompt: 'Be concise',
    messages: [
      { id: 'u1', role: 'user', content: 'hello', timestamp: 100 },
      { id: 'a1', role: 'assistant', content: 'Hi there', timestamp: 101, error: undefined, thinking: undefined },
    ],
    updatedAt: 200,
  };
  const brandNewLocal: ChatThread = {
    id: 'chat_new',
    title: 'Brand new local chat',
    provider: 'freellmapi',
    model: 'auto',
    systemPrompt: '',
    messages: [{ id: 'u2', role: 'user', content: 'test', timestamp: 150 }],
    updatedAt: 250,
  };

  // Stale Firestore snapshot has chat_1 empty & titled "New Chat", and lacks chat_new
  const staleSnapshot: ChatThread[] = [
    {
      id: 'chat_1',
      title: 'New Chat',
      provider: 'gemini',
      model: 'gemini-helium',
      systemPrompt: '',
      messages: [],
      updatedAt: 500, // even if remote timestamp looks newer!
    },
    {
      id: 'chat_remote_only',
      title: 'Older cloud chat',
      provider: 'freellmapi',
      model: 'auto',
      systemPrompt: '',
      messages: [{ id: 'rm1', role: 'user', content: 'old', timestamp: 10 }],
      updatedAt: 50,
    },
  ];

  const mergedStreaming = mergeIncomingChats([streamingThread, brandNewLocal], staleSnapshot, 'chat_1');
  const m1 = mergedStreaming.find((t) => t.id === 'chat_1')!;
  assert.equal(m1.messages.length, 2, 'Streaming thread messages must NEVER vanish');
  assert.equal(m1.title, 'hello', 'Streaming thread title must NOT reset to New Chat');
  assert.ok(mergedStreaming.some((t) => t.id === 'chat_new'), 'Newly created local thread must survive');
  assert.ok(mergedStreaming.some((t) => t.id === 'chat_remote_only'), 'Other cloud threads should still merge in');

  // Even after streaming ends, shorter stale snapshot must not wipe optimistic messages
  const mergedAfter = mergeIncomingChats([streamingThread], staleSnapshot, null);
  assert.equal(mergedAfter.find((t) => t.id === 'chat_1')!.messages.length, 2);

  // Functional patch avoids stale closure overwriting
  let state = [streamingThread];
  state = patchChatThreadById(state, 'chat_1', (t) => ({
    ...t,
    messages: t.messages.map((m) => (m.id === 'a1' ? { ...m, content: 'Hi there!' } : m)),
  }));
  state = patchChatThreadById(state, 'chat_1', (t) => ({
    ...t,
    messages: t.messages.map((m) => (m.id === 'a1' ? { ...m, durationMs: 420 } : m)),
  }));
  assert.equal(state[0].messages[1].content, 'Hi there!');
  assert.equal(state[0].messages[1].durationMs, 420);

  // Firestore sanitizer strips undefined values completely
  const docPayload = sanitizeChatForFirestore(streamingThread, 'uid_abc');
  assert.equal(docPayload.ownerId, 'uid_abc');
  const parsedMsgs = JSON.parse(String(docPayload.messagesJson)) as Array<Record<string, unknown>>;
  assert.equal('error' in parsedMsgs[1], false);
  assert.equal('thinking' in parsedMsgs[1], false);

  // Verify MultiAIChat source uses catch + finally + Own Key placeholder
  const chatSrc = fs.readFileSync(path.resolve('src/components/MultiAIChat.tsx'), 'utf8');
  assert.match(chatSrc, /catch\s*\(err\)/);
  assert.match(chatSrc, /finally\s*\{\s*setIsStreaming\(false\);/);
  assert.match(chatSrc, /Gemini \(Own Key\)/);
  assert.ok(!chatSrc.includes('Built-in'), 'MultiAIChat must not contain stale Built-in wording');
});

test('Automatic CLI engine: parses Brain JSON, builds Execution Report, runs full CONTINUE -> correction -> DONE loop and enforces guards', () => {
  // 1. Parse fenced JSON decision
  const fenced = parseBrainDecision(
    'Here is my plan:\n```json\n{"status":"CONTINUE","summary":"Create app.js","issues_found":[],"next_prompt":"Create app.js with hello world","verification_hint":"node app.js"}\n```'
  );
  assert.equal(fenced.ok, true);
  assert.equal(fenced.decision?.status, 'CONTINUE');
  assert.equal(fenced.decision?.next_prompt, 'Create app.js with hello world');
  assert.equal(fenced.decision?.verification_hint, 'node app.js');

  // Reject CONTINUE without next_prompt
  const missingPrompt = parseBrainDecision('{"status":"CONTINUE","summary":"Missing","next_prompt":""}');
  assert.equal(missingPrompt.ok, false);

  // 2. Context summary filters heavy dirs
  const wsCtx = buildWorkspaceContextSummary({
    workspace: {
      id: 'w1',
      name: 'demo',
      description: '',
      source: 'local',
      localPath: 'C:\\TriCodeWorkspace',
      files: {},
      gitCommits: [],
      gitStaged: [],
      updatedAt: 1,
    },
    fileList: ['src/index.ts', 'node_modules/pkg/index.js', '.git/HEAD', '.venv/Lib/site-packages/a.py', 'CLAUDE.md'],
    claudeMdContent: 'Run npm test after edits.',
  });
  assert.match(wsCtx, /src\/index\.ts/);
  assert.match(wsCtx, /CLAUDE\.md excerpt/);
  assert.ok(!wsCtx.includes('node_modules'));
  assert.ok(!wsCtx.includes('.venv'));

  // 3. Cycle 1: CONTINUE -> dispatch CLI
  const c1 = evaluateLoopTransition({
    decision: fenced.decision,
    mode: 'full-auto',
    currentCycle: 1,
    maxCycles: 5,
    consecutiveErrors: 0,
    pauseRequested: false,
    stopRequested: false,
  });
  assert.equal(c1.nextStatus, 'running_cli');
  assert.equal(c1.shouldDispatchCli, true);

  // 4. Build Execution Report with modified files, diff stats, command exit code, and error
  const report = buildExecutionReportFromEntries({
    cycleNumber: 1,
    prompt: 'Create app.js',
    engine: 'tricode',
    provider: 'freellmapi',
    model: 'auto',
    durationMs: 1400,
    entries: [
      {
        id: 't1',
        kind: 'tool',
        content: '',
        timestamp: 1,
        tool: {
          id: 'tc1',
          name: 'Write',
          args: { path: 'app.js' },
          status: 'completed',
          diff: '+console.log("hi");\n-console.log("bye");',
          startedAt: 1,
        },
      },
      {
        id: 't2',
        kind: 'tool',
        content: '',
        timestamp: 2,
        tool: {
          id: 'tc2',
          name: 'Bash',
          args: { command: 'node app.js' },
          status: 'error',
          output: 'SyntaxError: Unexpected token',
          startedAt: 2,
        },
      },
      {
        id: 'a1',
        kind: 'assistant',
        content: 'Wrote app.js, test hit syntax error.',
        timestamp: 3,
      },
    ],
  });
  assert.deepEqual(report.modifiedFiles, ['app.js']);
  assert.equal(report.diffStats.additions, 1);
  assert.equal(report.commandsRun[0].exitCode, 1);
  assert.match(report.summaryText, /SyntaxError/);

  // Feed report into Cycle 2 Brain prompt
  const c2Prompt = buildBrainUserPrompt({
    goal: 'Build working hello world script',
    workspaceContext: wsCtx,
    cycleNumber: 2,
    maxCycles: 5,
    priorCycles: [],
    latestReport: report,
    steeringNote: 'Use strict ES module syntax',
  });
  assert.match(c2Prompt, /Latest CLI Execution Report/);
  assert.match(c2Prompt, /Use strict ES module syntax/);

  // 5. Correction CONTINUE (distinct prompt) -> dispatch CLI
  const c2Decision = parseBrainDecision(
    '{"status":"CONTINUE","summary":"Fix syntax error","issues_found":["SyntaxError in app.js"],"next_prompt":"Fix the SyntaxError in app.js and re-run node app.js to confirm exit code 0"}'
  ).decision!;
  const c2 = evaluateLoopTransition({
    decision: c2Decision,
    mode: 'full-auto',
    currentCycle: 2,
    maxCycles: 5,
    previousPrompt: fenced.decision!.next_prompt,
    consecutiveErrors: 0,
    pauseRequested: false,
    stopRequested: false,
  });
  assert.equal(c2.nextStatus, 'running_cli');
  assert.equal(c2.shouldDispatchCli, true);

  // 6. Final DONE -> completed
  const doneDecision = parseBrainDecision(
    '{"status":"DONE","summary":"app.js runs cleanly with exit code 0","issues_found":[],"next_prompt":""}'
  ).decision!;
  const c3 = evaluateLoopTransition({
    decision: doneDecision,
    mode: 'full-auto',
    currentCycle: 3,
    maxCycles: 5,
    previousPrompt: c2Decision.next_prompt,
    consecutiveErrors: 0,
    pauseRequested: false,
    stopRequested: false,
  });
  assert.equal(c3.nextStatus, 'completed');
  assert.equal(c3.shouldDispatchCli, false);

  // 7. Guards: duplicate prompt, maxCycles cap, consecutive errors, confirm-prompt, pause, stop
  assert.equal(
    isDuplicatePrompt('Fix the syntax error in app.js and re-run tests now', 'Fix the syntax error in app.js and re-run tests now!'),
    true
  );
  const dupGuard = evaluateLoopTransition({
    decision: c2Decision,
    mode: 'full-auto',
    currentCycle: 3,
    maxCycles: 5,
    previousPrompt: c2Decision.next_prompt,
    consecutiveErrors: 0,
    pauseRequested: false,
    stopRequested: false,
  });
  assert.equal(dupGuard.nextStatus, 'paused');
  assert.equal(dupGuard.pauseReason, 'duplicate_prompt');

  const maxGuard = evaluateLoopTransition({
    decision: c2Decision,
    mode: 'full-auto',
    currentCycle: 6,
    maxCycles: 5,
    previousPrompt: 'different',
    consecutiveErrors: 0,
    pauseRequested: false,
    stopRequested: false,
  });
  assert.equal(maxGuard.nextStatus, 'paused');
  assert.equal(maxGuard.pauseReason, 'max_cycles');

  const errGuard = evaluateLoopTransition({
    mode: 'full-auto',
    currentCycle: 2,
    maxCycles: 5,
    consecutiveErrors: 2,
    pauseRequested: false,
    stopRequested: false,
    fatalError: 'Bridge offline',
  });
  assert.equal(errGuard.nextStatus, 'paused');
  assert.equal(errGuard.pauseReason, 'consecutive_errors');

  const confirmGuard = evaluateLoopTransition({
    decision: c2Decision,
    mode: 'confirm-prompt',
    currentCycle: 2,
    maxCycles: 5,
    previousPrompt: 'different',
    consecutiveErrors: 0,
    pauseRequested: false,
    stopRequested: false,
  });
  assert.equal(confirmGuard.nextStatus, 'awaiting_confirm');

  const pauseGuard = evaluateLoopTransition({
    decision: c2Decision,
    mode: 'full-auto',
    currentCycle: 2,
    maxCycles: 5,
    previousPrompt: 'different',
    consecutiveErrors: 0,
    pauseRequested: true,
    stopRequested: false,
  });
  assert.equal(pauseGuard.nextStatus, 'paused');
  assert.equal(pauseGuard.pauseReason, 'user_paused');

  const stopGuard = evaluateLoopTransition({
    decision: c2Decision,
    mode: 'full-auto',
    currentCycle: 2,
    maxCycles: 5,
    previousPrompt: 'different',
    consecutiveErrors: 0,
    pauseRequested: false,
    stopRequested: true,
  });
  assert.equal(stopGuard.nextStatus, 'stopped');
});

test('Gemini Key Pool migrates legacy key, parses bulk non-AIza keys, detects duplicate project tags, and masks safely', () => {
  const migrated = migrateLegacyGeminiKey('legacy_single_key_xyz9');
  assert.equal(migrated.keys.length, 1);
  assert.equal(migrated.keys[0].label, 'Primary — Key #1');
  assert.equal(migrated.keys[0].apiKey, 'legacy_single_key_xyz9');
  assert.equal(maskGeminiKey('legacy_single_key_xyz9'), '••••xyz9');

  // Re-migrating same key does not duplicate
  const migratedAgain = migrateLegacyGeminiKey('legacy_single_key_xyz9', migrated);
  assert.equal(migratedAgain.keys.length, 1);

  // Bulk parse accepts non-AIza formats, deduplicates existing and in-batch entries
  const parsed = bulkParseGeminiKeys(
    'legacy_single_key_xyz9\ncustom-token-alpha-1111\ncustom-token-alpha-1111\nAQ.AbCdEfGh12345678\nshort',
    migrated.keys
  );
  assert.equal(parsed.added.length, 2);
  assert.equal(parsed.duplicates, 2);
  assert.equal(parsed.ignored, 1);

  const dupSet = detectDuplicateProjectTags([
    createGeminiKeyEntry('key_one_11111111', { projectTag: 'Proj-A', priorityOrder: 0 }),
    createGeminiKeyEntry('key_two_22222222', { projectTag: 'proj-a', priorityOrder: 1 }),
    createGeminiKeyEntry('key_three_333333', { projectTag: 'Proj-B', priorityOrder: 2 }),
  ]);
  assert.deepEqual(Array.from(dupSet), ['proj-a']);
});

test('Gemini Key Pool parses Retry-After/RetryInfo, computes midnight PT reset, and classifies errors accurately', () => {
  const fixedNow = Date.parse('2026-06-15T20:00:00Z'); // 13:00 PDT
  const midnightPt = getNextMidnightPacificMs(fixedNow);
  assert.ok(midnightPt > fixedNow);
  // 2026-06-16T07:00:00Z is midnight PDT
  const deltaHours = (midnightPt - fixedNow) / (60 * 60 * 1000);
  assert.ok(deltaHours > 10.9 && deltaHours < 11.1, `Expected ~11h to midnight PDT, got ${deltaHours}`);

  assert.equal(parseRetryAfterMs('{"retryDelay": "42s"}'), 42000);
  assert.equal(parseRetryAfterMs('Please retry in 1m 15s.'), 75000);
  assert.equal(parseRetryAfterMs('', '30'), 30000);

  // Daily quota -> midnight PT
  const daily = classifyGeminiKeyError({
    status: 429,
    message: 'Quota exceeded for metric requestsPerDay / free_tier_requests per day',
    nowMs: fixedNow,
  });
  assert.equal(daily.rotate, true);
  assert.equal(daily.kind, 'daily_quota');
  assert.equal(daily.scope, 'model');
  assert.equal(daily.health, undefined);
  assert.equal(daily.cooldownUntil, midnightPt);

  // Non-key 400 (thought_signature, invalid schema, safety) MUST NOT rotate
  assert.equal(
    classifyGeminiKeyError({ status: 400, message: 'Function call is missing a thought_signature' }).rotate,
    false
  );
  assert.equal(
    classifyGeminiKeyError({ status: 400, message: 'INVALID_ARGUMENT: bad schema' }).rotate,
    false
  );
  // Special Google case: 400 with API_KEY_INVALID MUST rotate
  assert.equal(
    classifyGeminiKeyError({ status: 400, message: 'API_KEY_INVALID: API key not valid' }).rotate,
    true
  );
  // Abort / 499 MUST NOT rotate
  assert.equal(classifyGeminiKeyError({ aborted: true, message: 'AbortError' }).rotate, false);
  assert.equal(classifyGeminiKeyError({ status: 499, message: 'Cancelled' }).rotate, false);
});

test('dispatchProviderRequest seamlessly fails over across Gemini Key Pool (429/401/402/403/503) sending ONE key per header', async () => {
  const prevOwner = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'OWNER_SECRET_MUST_NEVER_BE_SENT';

  try {
    const geminiProv = DEFAULT_PROVIDERS.find((p) => p.id === 'gemini')!;
    let pool: GeminiKeyPoolConfig = {
      strategy: 'failover',
      autoFallbackToFreeLlm: false,
      lastRoundRobinIndex: -1,
      keys: [
        createGeminiKeyEntry('USER_KEY_ONE_AAAA', { id: 'k1', label: 'Key #1', priorityOrder: 0 }),
        createGeminiKeyEntry('USER_KEY_TWO_BBBB', { id: 'k2', label: 'Key #2', priorityOrder: 1 }),
        createGeminiKeyEntry('USER_KEY_THREE_CCCC', { id: 'k3', label: 'Key #3', priorityOrder: 2 }),
        createGeminiKeyEntry('USER_KEY_FOUR_DDDD', { id: 'k4', label: 'Key #4', priorityOrder: 3 }),
        createGeminiKeyEntry('USER_KEY_FIVE_EEEE', { id: 'k5', label: 'Key #5', priorityOrder: 4 }),
        createGeminiKeyEntry('USER_KEY_SIX_FFFF', { id: 'k6', label: 'Key #6', priorityOrder: 5 }),
      ],
    };

    const headersSeen: string[] = [];
    const bodiesSeen: string[] = [];
    const failovers: GeminiFailoverEvent[] = [];
    const events: LLMStreamEvent[] = [];

    const encoder = new TextEncoder();
    const fakeFetch: typeof fetch = async (_url, init) => {
      const h = new Headers(init?.headers);
      const sentKey = h.get('x-gemini-api-key') || '';
      headersSeen.push(sentKey);
      bodiesSeen.push(String(init?.body || ''));
      // Verify ONLY one key is ever sent and owner env key is NEVER sent
      assert.ok(!sentKey.includes(','));
      assert.ok(!sentKey.includes('OWNER_SECRET'));

      if (sentKey === 'USER_KEY_ONE_AAAA') {
        return new Response(JSON.stringify({ error: 'RESOURCE_EXHAUSTED 429 retryDelay: "30s"' }), { status: 429 });
      }
      if (sentKey === 'USER_KEY_TWO_BBBB') {
        return new Response(JSON.stringify({ error: 'API_KEY_INVALID' }), { status: 401 });
      }
      if (sentKey === 'USER_KEY_THREE_CCCC') {
        return new Response(JSON.stringify({ error: 'Payment required / no credits' }), { status: 402 });
      }
      if (sentKey === 'USER_KEY_FOUR_DDDD') {
        return new Response(JSON.stringify({ error: 'FREE_TIER_VERIFICATION_REQUIRED' }), { status: 403 });
      }
      if (sentKey === 'USER_KEY_FIVE_EEEE') {
        return new Response(JSON.stringify({ error: 'Service overloaded' }), { status: 503 });
      }
      // Key #6 succeeds!
      const sse =
        'data: ' + JSON.stringify({ type: 'text', delta: 'Success from Key #6!' }) + '\n\n' +
        'data: ' + JSON.stringify({ type: 'done', provider: 'gemini', model: 'gemini-helium' }) + '\n\n' +
        'data: [DONE]\n\n';
      return new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode(sse));
            c.close();
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      );
    };

    await dispatchProviderRequest(
      'stream',
      geminiProv,
      { req: { model: 'gemini-helium', messages: [{ role: 'user', content: 'hello' }] }, onEvent: (e) => events.push(e) },
      {
        geminiPool: pool,
        fetchImpl: fakeFetch,
        onGeminiPoolChange: (next) => {
          pool = next;
        },
        onGeminiFailover: (ev) => failovers.push(ev),
      }
    );

    assert.deepEqual(headersSeen, [
      'USER_KEY_ONE_AAAA',
      'USER_KEY_TWO_BBBB',
      'USER_KEY_THREE_CCCC',
      'USER_KEY_FOUR_DDDD',
      'USER_KEY_FIVE_EEEE',
      'USER_KEY_SIX_FFFF',
    ]);
    // Verify API keys never leaked into JSON body
    for (const b of bodiesSeen) {
      assert.ok(!b.includes('USER_KEY_'));
      assert.ok(!b.includes('OWNER_SECRET'));
    }
    assert.equal(failovers.length, 5);
    assert.ok(events.some((e) => e.type === 'text' && e.delta === 'Success from Key #6!'));
    // 429 and 503 are scoped per-(keyId, modelId) so global health stays usable for other models
    assert.equal(pool.keys.find((k) => k.id === 'k1')?.health, 'untested');
    assert.equal(pool.keys.find((k) => k.id === 'k1')?.modelCooldowns?.['gemini-helium']?.kind, 'rate_limit');
    assert.equal(pool.keys.find((k) => k.id === 'k2')?.health, 'invalid');
    assert.equal(pool.keys.find((k) => k.id === 'k3')?.health, 'daily_exhausted');
    assert.equal(pool.keys.find((k) => k.id === 'k4')?.health, 'needs_verification');
    assert.equal(pool.keys.find((k) => k.id === 'k5')?.health, 'untested');
    assert.equal(pool.keys.find((k) => k.id === 'k5')?.modelCooldowns?.['gemini-helium']?.kind, 'model_overload');
    assert.equal(pool.keys.find((k) => k.id === 'k6')?.health, 'healthy');
    assert.equal(pool.activeKeyId, 'k6');

    // Secret scrubbing redacts every pool key
    const scrubbed = scrubPoolSecrets('Failed using USER_KEY_ONE_AAAA and USER_KEY_SIX_FFFF', pool);
    assert.ok(!scrubbed.includes('USER_KEY_ONE_AAAA'));
    assert.ok(!scrubbed.includes('USER_KEY_SIX_FFFF'));
    assert.match(scrubbed, /••••AAAA/);
    assert.match(scrubbed, /••••FFFF/);
  } finally {
    if (prevOwner === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevOwner;
  }
});

test('Gemini Key Pool Round-Robin rotates across healthy keys and skips disabled or cooled-down keys', () => {
  const now = Date.now();
  const pool: GeminiKeyPoolConfig = {
    strategy: 'round-robin',
    autoFallbackToFreeLlm: false,
    lastRoundRobinIndex: 0,
    keys: [
      createGeminiKeyEntry('key_1_1111', { id: 'k1', priorityOrder: 0 }),
      { ...createGeminiKeyEntry('key_2_2222', { id: 'k2', priorityOrder: 1 }), enabled: false },
      { ...createGeminiKeyEntry('key_3_3333', { id: 'k3', priorityOrder: 2 }), health: 'cooldown', cooldownUntil: now + 60000 },
      createGeminiKeyEntry('key_4_4444', { id: 'k4', priorityOrder: 3 }),
      createGeminiKeyEntry('key_5_5555', { id: 'k5', priorityOrder: 4 }),
    ],
  };

  const { candidates } = selectCandidateKeys(pool, now);
  // Eligible keys are [k1, k4, k5]; starting after index 0 -> [k4, k5, k1]
  assert.deepEqual(candidates.map((k) => k.id), ['k4', 'k5', 'k1']);
});

test('dispatchProviderRequest does NOT rotate Gemini keys on non-key 400 (thought_signature) or user abort', async () => {
  const geminiProv = DEFAULT_PROVIDERS.find((p) => p.id === 'gemini')!;
  const pool: GeminiKeyPoolConfig = {
    strategy: 'failover',
    autoFallbackToFreeLlm: false,
    lastRoundRobinIndex: -1,
    keys: [
      createGeminiKeyEntry('KEY_FIRST_111111', { id: 'k1', priorityOrder: 0 }),
      createGeminiKeyEntry('KEY_SECOND_22222', { id: 'k2', priorityOrder: 1 }),
    ],
  };

  let calls = 0;
  const failovers: GeminiFailoverEvent[] = [];
  const events: LLMStreamEvent[] = [];
  const badReqFetch: typeof fetch = async () => {
    calls++;
    return new Response(
      JSON.stringify({ error: '400 Function call is missing a thought_signature in functionCall parts.' }),
      { status: 400 }
    );
  };

  await dispatchProviderRequest(
    'stream',
    geminiProv,
    { req: { model: 'gemini-helium', messages: [{ role: 'user', content: 'hi' }] }, onEvent: (e) => events.push(e) },
    { geminiPool: pool, fetchImpl: badReqFetch, onGeminiFailover: (ev) => failovers.push(ev) }
  );
  assert.equal(calls, 1, 'Must NOT rotate on non-key 400 thought_signature error');
  assert.equal(failovers.length, 0);
  assert.ok(events.some((e) => e.type === 'error' && e.status === 400));

  // Verify user abort does NOT rotate
  calls = 0;
  const ac = new AbortController();
  ac.abort();
  await dispatchProviderRequest(
    'stream',
    geminiProv,
    { req: { model: 'gemini-helium', messages: [{ role: 'user', content: 'hi' }] }, onEvent: () => {} },
    { geminiPool: pool, fetchImpl: badReqFetch, signal: ac.signal, onGeminiFailover: (ev) => failovers.push(ev) }
  );
  assert.equal(calls, 0);
  assert.equal(failovers.length, 0);
});

test('Automatic CLI Brain call with resetOnMidStreamFailover recovers cleanly from mid-stream 429 JSON interruption', async () => {
  const geminiProv = DEFAULT_PROVIDERS.find((p) => p.id === 'gemini')!;
  let pool: GeminiKeyPoolConfig = {
    strategy: 'failover',
    autoFallbackToFreeLlm: false,
    lastRoundRobinIndex: -1,
    keys: [
      createGeminiKeyEntry('BRAIN_KEY_ONE_1111', { id: 'b1', label: 'Key #1', priorityOrder: 0 }),
      createGeminiKeyEntry('BRAIN_KEY_TWO_2222', { id: 'b2', label: 'Key #2', priorityOrder: 1 }),
    ],
  };

  const encoder = new TextEncoder();
  const fakeBrainFetch: typeof fetch = async (_url, init) => {
    const key = new Headers(init?.headers).get('x-gemini-api-key');
    if (key === 'BRAIN_KEY_ONE_1111') {
      const sse =
        'data: ' + JSON.stringify({ type: 'text', delta: '{"status":"CONT' }) + '\n\n' +
        'data: ' + JSON.stringify({ type: 'error', status: 429, message: 'Rate limit exceeded mid-stream' }) + '\n\n' +
        'data: [DONE]\n\n';
      return new Response(new ReadableStream({ start(c) { c.enqueue(encoder.encode(sse)); c.close(); } }), {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream' },
      });
    }
    const cleanJson = JSON.stringify({
      status: 'CONTINUE',
      summary: 'Recovered on Key #2',
      issues_found: [],
      next_prompt: 'Run npm test',
    });
    const sse =
      'data: ' + JSON.stringify({ type: 'text', delta: cleanJson }) + '\n\n' +
      'data: ' + JSON.stringify({ type: 'done', provider: 'gemini', model: 'gemini-helium' }) + '\n\n' +
      'data: [DONE]\n\n';
    return new Response(new ReadableStream({ start(c) { c.enqueue(encoder.encode(sse)); c.close(); } }), {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
  };

  let rawOutput = '';
  const failovers: GeminiFailoverEvent[] = [];
  await dispatchProviderRequest(
    'stream',
    geminiProv,
    {
      req: { model: 'gemini-helium', messages: [{ role: 'user', content: 'Review cycle 1' }] },
      onEvent: (e) => {
        if (e.type === 'text') rawOutput += e.delta;
      },
    },
    {
      geminiPool: pool,
      fetchImpl: fakeBrainFetch,
      resetOnMidStreamFailover: true,
      onGeminiPoolChange: (next) => {
        pool = next;
      },
      onGeminiFailover: (ev) => failovers.push(ev),
    }
  );

  assert.equal(failovers.length, 1);
  assert.match(failovers[0].reason, /Key #1.*Key #2/);
  const parsed = parseBrainDecision(rawOutput);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.decision?.status, 'CONTINUE');
  assert.equal(parsed.decision?.summary, 'Recovered on Key #2');
  assert.equal(pool.activeKeyId, 'b2');
});

test('Automatic CLI: sanitizeStaleAutoCliRuns converts ghost active runs to interrupted while preserving logs', () => {
  const mkRun = (id: string, status: AutoCliRunLog['status'], phase: AutoCliRunLog['cycles'][number]['phase']): AutoCliRunLog => ({
    id,
    workspaceId: 'ws1',
    workspaceName: 'demo',
    workspaceSource: 'virtual',
    goal: `Goal ${id}`,
    brainProvider: 'gemini',
    brainModel: 'gemini-helium',
    executorEngine: 'tricode',
    executorProvider: 'gemini',
    executorModel: 'gemini-helium',
    mode: 'full-auto',
    maxCycles: 5,
    status,
    pauseReason: null,
    cycles: [
      {
        cycle: 1,
        phase,
        brainProvider: 'gemini',
        brainModel: 'gemini-helium',
        generatedPrompt: 'Inspect workspace',
        startedAt: 1000,
      },
    ],
    createdAt: 1000,
    updatedAt: 2000,
  });

  const input = [
    mkRun('r_run', 'running_cli', 'running_cli'),
    mkRun('r_gen', 'generating_prompt', 'generating_prompt'),
    mkRun('r_rev', 'reviewing', 'reviewing'),
    mkRun('r_apr', 'awaiting_approval', 'awaiting_approval'),
    mkRun('r_live', 'running_cli', 'running_cli'),
    mkRun('r_done', 'completed', 'done'),
    mkRun('r_stop', 'stopped', 'stopped'),
  ];

  const sanitized = sanitizeStaleAutoCliRuns(input, new Set(['r_live']));
  assert.equal(sanitized.find((r) => r.id === 'r_run')?.status, 'interrupted');
  assert.equal(sanitized.find((r) => r.id === 'r_run')?.cycles[0].phase, 'interrupted');
  assert.equal(sanitized.find((r) => r.id === 'r_gen')?.status, 'interrupted');
  assert.equal(sanitized.find((r) => r.id === 'r_rev')?.status, 'interrupted');
  assert.equal(sanitized.find((r) => r.id === 'r_apr')?.status, 'interrupted');
  // Active live controller stays untouched
  assert.equal(sanitized.find((r) => r.id === 'r_live')?.status, 'running_cli');
  assert.equal(sanitized.find((r) => r.id === 'r_done')?.status, 'completed');
  assert.equal(sanitized.find((r) => r.id === 'r_stop')?.status, 'stopped');
  // Logs remain preserved
  assert.equal(sanitized.find((r) => r.id === 'r_run')?.cycles[0].generatedPrompt, 'Inspect workspace');
});

test('Automatic CLI: buildExecutionReportFromEntries skips rejected empty Bash calls in commandsRun', () => {
  const report = buildExecutionReportFromEntries({
    entries: [
      {
        id: 'tc_bad',
        kind: 'tool',
        content: 'Invalid Bash tool call',
        timestamp: 1,
        tool: {
          id: 'call_bad',
          name: 'Bash',
          args: {},
          status: 'error',
          output: 'Invalid Bash tool call: `command` must be a non-empty string (accepted keys: command, cmd, script). Nothing was executed.',
          durationMs: 0,
          startedAt: 1,
          rejectedBeforeExec: true,
        },
      },
      {
        id: 'tc_ok',
        kind: 'tool',
        content: 'Bash',
        timestamp: 2,
        tool: {
          id: 'call_ok',
          name: 'Bash',
          args: { command: 'npm test' },
          status: 'completed',
          output: 'ok 1 - passing',
          durationMs: 120,
          startedAt: 2,
        },
      },
    ],
    prompt: 'Run tests',
    engine: 'tricode',
    provider: 'gemini',
    model: 'gemini-helium',
    durationMs: 500,
    cycleNumber: 1,
  });

  assert.equal(report.commandsRun.length, 1);
  assert.equal(report.commandsRun[0].command, 'npm test');
  assert.equal(report.commandsRun[0].exitCode, 0);
  assert.equal(report.toolErrors.length, 1);
  assert.match(report.toolErrors[0], /non-empty string/);
});

test('Gemini history: drops orphaned function_call rawSteps while keeping paired parallel thoughtSignature steps', () => {
  const orphanedHistory: NormalizedMessage[] = [
    { role: 'user', content: 'Cycle 1 task' },
    {
      role: 'assistant',
      content: 'Let me check files.',
      sourceProvider: 'gemini',
      sourceModel: 'gemini-helium',
      rawSteps: [
        { type: 'function_call', id: 'c_orphan', name: 'Bash', arguments: { command: 'ls' }, signature: 'sig_abc' },
        { type: 'model_output', content: [{ type: 'text', text: 'Let me check files.' }] },
      ],
    },
    { role: 'user', content: 'Cycle 2 task' },
  ];

  const cleanSteps = buildGeminiInputSteps(orphanedHistory, 'gemini-helium');
  assert.equal(cleanSteps.some((s) => s.type === 'function_call'), false);
  assert.equal(cleanSteps.some((s) => s.type === 'model_output'), true);

  const pairedParallel: NormalizedMessage[] = [
    { role: 'user', content: 'Inspect both files' },
    {
      role: 'assistant',
      content: '',
      sourceProvider: 'gemini',
      sourceModel: 'gemini-helium',
      toolCalls: [
        { id: 'c1', name: 'Read', arguments: { path: 'a.ts' }, thoughtSignature: 'sig_1' },
        { id: 'c2', name: 'Read', arguments: { path: 'b.ts' }, thoughtSignature: 'sig_2' },
      ],
      rawSteps: [
        { type: 'function_call', id: 'c1', name: 'Read', arguments: { path: 'a.ts' }, signature: 'sig_1' },
        { type: 'function_call', id: 'c2', name: 'Read', arguments: { path: 'b.ts' }, signature: 'sig_2' },
      ],
    },
    { role: 'tool', toolCallId: 'c2', toolName: 'Read', content: 'content B' },
    { role: 'tool', toolCallId: 'c1', toolName: 'Read', content: 'content A' },
  ];

  const pairedSteps = buildGeminiInputSteps(pairedParallel, 'gemini-helium');
  const fcSteps = pairedSteps.filter((s) => s.type === 'function_call');
  const frSteps = pairedSteps.filter((s) => s.type === 'function_result');
  assert.equal(fcSteps.length, 2);
  assert.equal(fcSteps[0].signature, 'sig_1');
  assert.equal(fcSteps[1].signature, 'sig_2');
  assert.equal(frSteps.length, 2);
  // Non-interleaved ordering: all function_call before all function_result, aligned by id
  assert.ok(pairedSteps.indexOf(fcSteps[1]) < pairedSteps.indexOf(frSteps[0]));
  assert.equal(frSteps[0].call_id, 'c1');
  assert.equal(frSteps[1].call_id, 'c2');
});

test('Automatic CLI: 60s stall watchdog triggers cleanly and Stop transitions to stopped', () => {
  const t0 = 1_000_000;
  assert.equal(STALL_TIMEOUT_MS, 60_000);
  assert.equal(isStreamStalled(t0, t0 + 59_999), false);
  assert.equal(isStreamStalled(t0, t0 + 60_000), true);
  assert.equal(isStreamStalled(0, t0 + 120_000), false);

  const stopTransition = evaluateLoopTransition({
    mode: 'full-auto',
    currentCycle: 2,
    maxCycles: 5,
    consecutiveErrors: 0,
    pauseRequested: false,
    stopRequested: true,
    decision: {
      status: 'CONTINUE',
      summary: 'Working',
      issues_found: [],
      next_prompt: 'Keep going',
    },
  });
  assert.equal(stopTransition.nextStatus, 'stopped');
  assert.equal(stopTransition.shouldDispatchCli, false);
});

test('Automatic CLI stays mounted across tab switches with isolated session and CLI Output default', () => {
  const appSrc = fs.readFileSync(path.resolve('src/App.tsx'), 'utf8');
  assert.match(appSrc, /mode === 'auto-cli' \? 'h-full' : 'hidden'/);
  assert.match(appSrc, /mode === 'terminal' \? 'h-full' : 'hidden'/);
  assert.match(appSrc, /sanitizeStaleAutoCliRuns/);
  assert.match(appSrc, /activeAutoCliSession/);

  const autoViewSrc = fs.readFileSync(path.resolve('src/components/AutomaticCliView.tsx'), 'utf8');
  assert.match(autoViewSrc, /initialShowRight=\{false\}/);
  assert.match(autoViewSrc, /autoFocusCliStream/);
  assert.match(autoViewSrc, /showInspectorTabsBar/);
});

test('Gemini cold-start binding: resolveBoundInteractions preserves receiver and prevents undefined getClient error', async () => {
  const ai = createGeminiClient('AIzaColdStartTestKey_0123456789');
  assert.ok(ai);
  const bound = resolveBoundInteractions(ai);
  assert.ok(bound, 'Bound interactions helper must initialize cleanly on cold start');
  assert.equal(typeof bound.create, 'function');
  assert.equal(typeof (bound.interactions as unknown as { getClient?: unknown }).getClient, 'function');

  // Verify calling detached method on raw SDK reproduces the exact bug signature
  const detached = ai.interactions.create;
  await assert.rejects(
    async () => {
      await detached({ model: 'gemini-helium', input: 'hello', store: false });
    },
    (err: unknown) => isGetClientReceiverError(err)
  );

  // Verify resolveBoundInteractions returns null for malformed client stubs
  assert.equal(resolveBoundInteractions(null), null);
  assert.equal(
    resolveBoundInteractions({ interactions: { create: async () => ({}) } } as unknown as ReturnType<typeof createGeminiClient>),
    null
  );
  assert.equal(isGetClientReceiverError(new TypeError("Cannot read properties of undefined (reading 'getClient')")), true);
  assert.equal(isGetClientReceiverError(new Error('429 RESOURCE_EXHAUSTED')), false);

  // Verify bound.create keeps `this` bound when invoked (receives mock HTTP error instead of getClient TypeError)
  const fakeInteractions = {
    marker: 'ok',
    getClient() {
      return this.marker;
    },
    async create() {
      return { ok: this.getClient() };
    },
  };
  const boundFake = resolveBoundInteractions({
    interactions: fakeInteractions,
  } as unknown as ReturnType<typeof createGeminiClient>);
  assert.ok(boundFake);
  const result = (await boundFake.create({} as Parameters<NonNullable<typeof ai>['interactions']['create']>[0])) as unknown as { ok: string };
  assert.equal(result.ok, 'ok');
});

test('PortalPopover positioning clamps inside viewport margins and auto-flips vertically', () => {
  // Bottom-right trigger near edge: shifts left so right edge <= viewportWidth - 12 and flips upward
  const flippedUp = computeClampedPopoverPosition({
    anchorRect: { top: 820, bottom: 850, left: 1320, right: 1430, width: 110, height: 30 },
    popWidth: 360,
    popHeight: 400,
    viewportWidth: 1440,
    viewportHeight: 900,
    placement: 'bottom-end',
  });
  assert.equal(flippedUp.flipped, true);
  assert.ok(flippedUp.left >= 12);
  assert.ok(flippedUp.left + 360 <= 1440 - 12);
  assert.ok(flippedUp.top >= 12);
  assert.ok(flippedUp.top < 820);

  // Narrow viewport: clamps width & keeps left >= 12
  const narrow = computeClampedPopoverPosition({
    anchorRect: { top: 40, bottom: 70, left: 4, right: 90, width: 86, height: 30 },
    popWidth: 360,
    popHeight: 300,
    viewportWidth: 375,
    viewportHeight: 667,
    placement: 'bottom-start',
  });
  assert.equal(narrow.left, 12);
  assert.ok(narrow.top >= 70);
});

test('Layout regression: ClaudeCodeTerminal uses responsive flex (no 0px grid bug) and portals popovers', () => {
  const termSrc = fs.readFileSync(path.resolve('src/components/ClaudeCodeTerminal.tsx'), 'utf8');
  assert.ok(!termSrc.includes('gridTemplateColumns'), 'Broken CSS gridTemplateColumns must be removed');
  assert.ok(!termSrc.includes('window.innerWidth < 1024'), 'Render-time window.innerWidth check must be removed');
  assert.match(termSrc, /flex flex-col lg:flex-row h-full w-full min-w-0 min-h-0 overflow-hidden/);
  assert.match(termSrc, /PortalPopover/);
  assert.match(termSrc, /whitespace-nowrap shrink-0 rounded px-2 py-1/);

  const switcherSrc = fs.readFileSync(path.resolve('src/components/ModelSwitcher.tsx'), 'utf8');
  assert.match(switcherSrc, /<PortalPopover/);

  const portalSrc = fs.readFileSync(path.resolve('src/components/PortalPopover.tsx'), 'utf8');
  assert.match(portalSrc, /createPortal\(/);
});

test('Gemini cooldowns are scoped per (keyId, modelId): 429 on gemini-4-hydrogen does not block gemini-helium or gemini-3.5-flash-lite', () => {
  const nowMs = Date.UTC(2026, 11, 20, 10, 0, 0);
  let pool: GeminiKeyPoolConfig = {
    keys: [
      createGeminiKeyEntry('AIzaKeyOne1111111111111', { label: 'Key #1', priorityOrder: 0 }),
      createGeminiKeyEntry('AIzaKeyTwo2222222222222', { label: 'Key #2', priorityOrder: 1 }),
      createGeminiKeyEntry('AIzaKeyThree33333333333', { label: 'Key #3', priorityOrder: 2 }),
    ],
    strategy: 'failover',
    autoFallbackToFreeLlm: false,
    lastRoundRobinIndex: 0,
  };

  // Parse >10m retry string faithfully
  const retryMs = parseRetryAfterMs('429 Rate limit exceeded. Please retry in 23m49s.');
  assert.equal(retryMs, (23 * 60 + 49) * 1000);

  // Hit 429 on ALL 3 keys for gemini-4-hydrogen with staggered retry windows
  const c1 = classifyGeminiKeyError({
    status: 429,
    message: '429 Rate limit exceeded for model: gemini-4-hydrogen. Please retry in 23m49s.',
    modelId: 'gemini-4-hydrogen',
    nowMs,
  });
  const c2 = classifyGeminiKeyError({
    status: 429,
    message: '429 Rate limit exceeded for model: gemini-4-hydrogen. Please retry in 25m10s.',
    modelId: 'gemini-4-hydrogen',
    nowMs,
  });
  const c3 = classifyGeminiKeyError({
    status: 429,
    message: '429 Rate limit exceeded for model: gemini-4-hydrogen. Please retry in 32m11s.',
    modelId: 'gemini-4-hydrogen',
    nowMs,
  });

  assert.equal(c1.scope, 'model');
  assert.equal(c1.health, undefined);

  pool = markKeyFailure(pool, pool.keys[0].id, c1, '429 rate limit', 429, nowMs, 'gemini-4-hydrogen');
  pool = markKeyFailure(pool, pool.keys[1].id, c2, '429 rate limit', 429, nowMs, 'gemini-4-hydrogen');
  pool = markKeyFailure(pool, pool.keys[2].id, c3, '429 rate limit', 429, nowMs, 'gemini-4-hydrogen');

  // gemini-4-hydrogen is blocked across all 3 keys
  assert.equal(selectCandidateKeys(pool, nowMs, 'gemini-4-hydrogen').candidates.length, 0);
  // gemini-helium and gemini-3.5-flash-lite remain 100% READY on all 3 keys!
  assert.equal(selectCandidateKeys(pool, nowMs, 'gemini-helium').candidates.length, 3);
  assert.equal(selectCandidateKeys(pool, nowMs, 'gemini-3.5-flash-lite').candidates.length, 3);

  // Alternate models helper excludes gemini-4-hydrogen and returns ready Gemini models
  const alts = getAvailableAlternateGeminiModels(
    pool,
    'gemini-4-hydrogen',
    ['gemini-4-hydrogen', 'gemini-helium', 'gemini-3.5-flash-lite'],
    nowMs
  );
  assert.deepEqual(alts, ['gemini-helium', 'gemini-3.5-flash-lite']);

  // Shared selector matches getPoolSummary and picks the MINIMUM remaining cooldown (23m49s, NOT 32m11s!)
  const shared = getEarliestModelCooldown(pool, 'gemini-4-hydrogen', nowMs);
  const summary = getPoolSummary(pool, nowMs, 'gemini-4-hydrogen');
  assert.equal(shared.earliestResetMs, nowMs + (23 * 60 + 49) * 1000);
  assert.equal(summary.earliestResetMs, shared.earliestResetMs);
  assert.equal(summary.usable, 0);

  // Succeeding on gemini-helium keeps gemini-4-hydrogen's cooldown intact
  pool = markKeySuccess(pool, pool.keys[0].id, nowMs + 1000, true, 'gemini-helium');
  assert.equal(selectCandidateKeys(pool, nowMs + 1000, 'gemini-4-hydrogen').candidates.length, 0);
  assert.equal(selectCandidateKeys(pool, nowMs + 1000, 'gemini-helium').candidates.length, 3);

  // Error message wording has plural "keys", "last:", and balanced parentheses
  const msg = formatGeminiExhaustedMessage({
    eligibleCount: 3,
    lastErrorMsg: '429 Rate limit exceeded (model: gemini-4-hydrogen). Please retry in 23m49s.',
    modelId: 'gemini-4-hydrogen',
    earliestResetMs: shared.earliestResetMs,
    nowMs,
  });
  assert.match(msg, /^All 3 eligible Gemini keys failed \(last: /);
  assert.match(msg, /23m 49s/);
  assert.equal((msg.match(/\(/g) || []).length, (msg.match(/\)/g) || []).length);
});

test('503 high-demand error uses brief per-model backoff and never poisons keys globally', () => {
  const nowMs = Date.UTC(2026, 11, 20, 10, 0, 0);
  let pool: GeminiKeyPoolConfig = {
    keys: [
      createGeminiKeyEntry('AIzaOverloadKey11111111', { label: 'Key #1', priorityOrder: 0 }),
      createGeminiKeyEntry('AIzaOverloadKey22222222', { label: 'Key #2', priorityOrder: 1 }),
    ],
    strategy: 'failover',
    autoFallbackToFreeLlm: false,
    lastRoundRobinIndex: 0,
  };

  const cls = classifyGeminiKeyError({
    status: 503,
    message: 'GEMINI-4-HYDROGEN is currently experiencing high demand. Spikes in demand are usually temporary. Please try again later.',
    modelId: 'gemini-4-hydrogen',
    nowMs,
  });
  assert.equal(cls.kind, 'model_overload');
  assert.equal(cls.scope, 'model');
  assert.equal(cls.health, undefined);
  assert.equal(cls.cooldownUntil, nowMs + 15 * 1000);
  assert.match(cls.hint || '', /temporarily overloaded \(503 high demand\)/i);

  pool = markKeyFailure(pool, pool.keys[0].id, cls, '503 high demand', 503, nowMs, 'gemini-4-hydrogen');
  pool = markKeyFailure(pool, pool.keys[1].id, cls, '503 high demand', 503, nowMs, 'gemini-4-hydrogen');

  // Keys are NOT globally marked invalid or poisoned for other models
  assert.equal(pool.keys[0].health, 'untested');
  assert.equal(pool.keys[1].health, 'untested');
  assert.equal(selectCandidateKeys(pool, nowMs, 'gemini-helium').candidates.length, 2);
  assert.equal(selectCandidateKeys(pool, nowMs, 'gemini-4-hydrogen').candidates.length, 0);

  const st = getEarliestModelCooldown(pool, 'gemini-4-hydrogen', nowMs);
  assert.equal(st.isOverloadedOnly, true);
  assert.equal(st.earliestResetMs, nowMs + 15 * 1000);

  const overloadMsg = formatGeminiExhaustedMessage({
    eligibleCount: 2,
    modelId: 'gemini-4-hydrogen',
    isOverload: true,
    earliestResetMs: st.earliestResetMs,
    nowMs,
  });
  assert.match(overloadMsg, /Model gemini-4-hydrogen is temporarily overloaded \(503 high demand\)\. Switch model or switch to FreeLLMAPI\./);

  // After 16 seconds, brief per-model backoff expires automatically
  assert.equal(selectCandidateKeys(pool, nowMs + 16 * 1000, 'gemini-4-hydrogen').candidates.length, 2);
});

test('Automatic CLI classifies fatal executor errors and immediately pauses (paused_error) without retrying via Brain', () => {
  const connErr = classifyFatalExecutorError({
    exitError: 'connect ECONNREFUSED 127.0.0.1:31415',
    toolErrors: [],
    finalOutput: '',
    aborted: false,
  });
  assert.equal(connErr.fatal, true);
  assert.equal(connErr.kind, 'conn_refused');

  const geminiErr = classifyFatalExecutorError({
    exitError: undefined,
    toolErrors: ['All 3 eligible Gemini keys failed (last: 429 rate limit). Earliest cooldown ends in 23m 28s.'],
    finalOutput: '',
    aborted: false,
  });
  assert.equal(geminiErr.fatal, true);
  assert.equal(geminiErr.kind, 'gemini_cooldown');

  const overloadErr = classifyFatalExecutorError({
    exitError: 'Model gemini-4-hydrogen is temporarily overloaded (503 high demand). Switch model or switch to FreeLLMAPI.',
    toolErrors: [],
    finalOutput: '',
    aborted: false,
  });
  assert.equal(overloadErr.fatal, true);
  assert.equal(overloadErr.kind, 'gemini_overload');

  const authErr = classifyFatalExecutorError({
    exitError: 'GEMINI_BYOK_REQUIRED: Add your own key.',
    toolErrors: [],
    finalOutput: '',
    aborted: false,
  });
  assert.equal(authErr.fatal, true);
  assert.equal(authErr.kind, 'auth_required');

  // Transition immediately enters paused_error on FIRST fatal executor error (even consecutiveErrors === 1)
  const tr = evaluateLoopTransition({
    mode: 'full-auto',
    currentCycle: 1,
    maxCycles: 5,
    consecutiveErrors: 1,
    pauseRequested: false,
    stopRequested: false,
    fatalError: connErr.message,
    fatalExecutorError: true,
  });
  assert.equal(tr.nextStatus, 'paused_error');
  assert.equal(tr.pauseReason, 'fatal_executor_error');
  assert.equal(tr.shouldDispatchCli, false);
  assert.equal(tr.nextCycleNumber, 1);

  // Pre-flight check blocks starting on a cooling-down Gemini model
  const nowMs = Date.UTC(2026, 11, 20, 10, 0, 0);
  let pool: GeminiKeyPoolConfig = {
    keys: [createGeminiKeyEntry('AIzaPreflightKey1111111', { label: 'Key #1', priorityOrder: 0 })],
    strategy: 'failover',
    autoFallbackToFreeLlm: false,
    lastRoundRobinIndex: 0,
  };
  const rl = classifyGeminiKeyError({
    status: 429,
    message: '429 rate limit. Please retry in 2m.',
    modelId: 'gemini-4-hydrogen',
    nowMs,
  });
  pool = markKeyFailure(pool, pool.keys[0].id, rl, '429', 429, nowMs, 'gemini-4-hydrogen');
  const preflight = preflightAutoCliCheck({
    brainProvider: 'gemini',
    brainModel: 'gemini-4-hydrogen',
    executorEngine: 'tricode',
    executorProvider: 'gemini',
    executorModel: 'gemini-helium',
    geminiPool: pool,
    bridge: { connected: true, claudeCliAvailable: true },
    nowMs,
  });
  assert.equal(preflight.ok, false);
  assert.equal(preflight.brainBlocked, true);
  assert.equal(preflight.executorBlocked, false);
});

test('Claude CLI harmless unrecognized_model notice is ignored and custom ANTHROPIC_BASE_URL is never mislabeled Anthropic Account Login', () => {
  const notice = '[claude-code:unrecognized_model] {"model":"auto","query_source":"sdk"}';
  assert.equal(isHarmlessClaudeCliNotice(notice), true);
  assert.equal(isHarmlessClaudeCliNotice('connect ECONNREFUSED 127.0.0.1:31415'), false);

  const report = buildExecutionReportFromEntries({
    entries: [
      { id: '1', kind: 'error', content: notice, timestamp: 1 },
      { id: '2', kind: 'assistant', content: 'Task completed cleanly.', timestamp: 2 },
    ],
    prompt: 'say hi',
    engine: 'claude-cli',
    provider: 'claude',
    model: 'claude-cli',
    durationMs: 1200,
    cycleNumber: 1,
  });
  assert.equal(report.toolErrors.length, 0);
  assert.equal(classifyFatalExecutorError(report).fatal, false);

  // Even if claudeAuthStatus is logged_in, a custom ANTHROPIC_BASE_URL takes precedence!
  const customBackend = getClaudeBackendDisplay({
    claudeUsesCustomBaseUrl: true,
    claudeCustomBaseOrigin: 'http://127.0.0.1:31415',
    claudeAuthStatus: 'logged_in',
    claudeAuthEmail: 'user@example.com',
  });
  assert.equal(customBackend.isCustom, true);
  assert.equal(customBackend.isPaidLogin, false);
  assert.match(customBackend.label, /FreeLLMAPI \(http:\/\/127\.0\.0\.1:31415\)/);
  assert.ok(!customBackend.label.includes('Anthropic Account Login'));

  // Without custom base URL, logged_in shows Anthropic Account Login
  const paidBackend = getClaudeBackendDisplay({
    claudeUsesCustomBaseUrl: false,
    claudeCustomBaseOrigin: '',
    claudeAuthStatus: 'logged_in',
    claudeAuthEmail: 'user@example.com',
  });
  assert.equal(paidBackend.isCustom, false);
  assert.equal(paidBackend.isPaidLogin, true);
  assert.match(paidBackend.label, /Anthropic Account Login · user@example\.com/);
});

// =========================================================================
// Principal Security, Error-Detection, Reliability & Bridge Audit Tests
// =========================================================================

test('audit 1: redactSecrets scrubs provider keys, Bearer tokens, auth headers, and query params', () => {
  const sample = [
    'gem=AIzaSyDummySecretValue1234567890abcd',
    'free=freellmapi-abcdef123456',
    'ant=sk-ant-api03-secret1234567890',
    'oa=sk-proj1234567890abcdef1234567890',
    'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.secret',
    'x-gemini-api-key: my-custom-header-secret',
    'https://api.example.com/v1/models?key=supersecret&token=tok987654&api_key=k123456',
  ].join(' | ');

  const cleaned = redactSecrets(sample, ['custom-extra-token-999']);
  assert.ok(!cleaned.includes('AIzaSyDummySecretValue1234567890abcd'));
  assert.ok(!cleaned.includes('freellmapi-abcdef123456'));
  assert.ok(!cleaned.includes('sk-ant-api03-secret1234567890'));
  assert.ok(!cleaned.includes('sk-proj1234567890abcdef1234567890'));
  assert.ok(!cleaned.includes('eyJhbGciOiJIUzI1NiJ9.secret'));
  assert.ok(!cleaned.includes('my-custom-header-secret'));
  assert.ok(!cleaned.includes('supersecret'));
  assert.ok(!cleaned.includes('tok987654'));
  assert.ok(!cleaned.includes('k123456'));
  assert.match(cleaned, /AIza\[REDACTED\]/);
  assert.match(cleaned, /freellmapi-\[REDACTED\]/);
  assert.match(cleaned, /Bearer \[REDACTED\]/);
  assert.match(cleaned, /\?key=\[REDACTED\]/);
  assert.match(cleaned, /&token=\[REDACTED\]/);

  // Explicit extra secret scrub
  assert.equal(redactSecrets('failed with custom-extra-token-999', ['custom-extra-token-999']), 'failed with [REDACTED]');
});

test('audit 2: validateEndpointUrl and fetchWithSafeRedirects block SSRF targets and malicious redirects', async () => {
  const blockedUrls = [
    'http://169.254.169.254/latest/meta-data/',
    'http://[::ffff:169.254.169.254]/latest/meta-data/',
    'http://[::ffff:a9fe:a9fe]/latest/meta-data/',
    'http://127.0.0.1:8080/internal',
    'http://localhost:3000/api/health',
    'http://10.0.0.1/secret',
    'http://100.64.0.1/cgnat',
    'http://0x7f000001/hex',
    'http://2130706433/decimal',
    'http://0177.0.0.1/octal',
    'http://0.0.0.0:3000',
    'http://[fe80::1]/link-local',
    'http://[fc00::1]/ula',
    'file:///etc/passwd',
    'javascript:alert(1)',
  ];

  for (const url of blockedUrls) {
    assert.throws(() => validateEndpointUrl(url, { allowLocal: false }), `Expected SSRF block for ${url}`);
  }

  // Public HTTPS URLs are permitted
  assert.equal(validateEndpointUrl('https://api.example.com/v1/models', { allowLocal: false }).hostname, 'api.example.com');

  // Metadata endpoints remain blocked even when allowLocal is true
  assert.throws(() => validateEndpointUrl('http://169.254.169.254/latest/meta-data/', { allowLocal: true }));
  assert.throws(() => validateEndpointUrl('http://[::ffff:169.254.169.254]/', { allowLocal: true }));

  // Redirect hop to cloud metadata IP must be blocked
  const fakeRedirectFetch: typeof fetch = async () =>
    new Response(null, {
      status: 302,
      headers: { Location: 'http://169.254.169.254/latest/meta-data/iam' },
    });
  await assert.rejects(
    () =>
      fetchWithSafeRedirects(
        'https://example.com/redirect',
        { method: 'GET' },
        { allowLocal: false, fetchImpl: fakeRedirectFetch }
      ),
    /Blocked metadata endpoint/i
  );
});

test('audit 3: bridge security helpers enforce loopback Host, constant-time tokens, safe paths, reserved names, and plugin args', () => {
  // DNS-rebinding Host validation
  assert.equal(isValidLoopbackHost('127.0.0.1:4321', 4321), true);
  assert.equal(isValidLoopbackHost('localhost:4321', 4321), true);
  assert.equal(isValidLoopbackHost('[::1]:4321', 4321), true);
  assert.equal(isValidLoopbackHost('evil.example.com:4321', 4321), false);
  assert.equal(isValidLoopbackHost('127.0.0.1.evil.com:4321', 4321), false);
  assert.equal(isValidLoopbackHost('127.0.0.1:9999', 4321), false);

  // Constant-time token comparison handles differing lengths cleanly without throwing
  assert.equal(timingSafeTokenEqual('secret-token-123', 'secret-token-123'), true);
  assert.equal(timingSafeTokenEqual('short', 'much-longer-secret-token'), false);
  assert.equal(timingSafeTokenEqual('', 'secret'), false);

  // UNC paths and Windows reserved device names blocked
  assert.equal(isUncPath('\\\\server\\share\\file.txt'), true);
  assert.equal(isUncPath('\\\\?\\C:\\Windows'), true);
  assert.equal(isUncPath('C:\\TriCodeWorkspace'), false);
  assert.equal(isWindowsReservedName('CON'), true);
  assert.equal(isWindowsReservedName('sub/NUL.txt'), true);
  assert.equal(isWindowsReservedName('com1.log'), true);
  assert.equal(isWindowsReservedName('src/config.ts'), false);

  const root = path.resolve('/tmp/tricode-jail');
  assert.equal(isPathInsideRoot(root, 'CON.txt'), false);
  assert.equal(isPathInsideRoot(root, '\\\\server\\share\\x'), false);
  assert.equal(isPathInsideRoot(root, '../escape.ts'), false);
  assert.equal(isBlockedSystemRoot('\\\\server\\share'), true);

  // sanitizeFilename removes traversal, illegal Windows chars, and reserved stems
  assert.equal(sanitizeFilename('../../CON.txt'), '_CON.txt');
  assert.ok(!sanitizeFilename('../../evil<script>.md').includes('..'));
  assert.ok(!sanitizeFilename('../../evil<script>.md').includes('/'));
  assert.equal(sanitizeFilename('CON'), '_CON');
  assert.equal(sanitizeFilename('nul.json'), '_nul.json');

  // Plugin CLI positional arg hardening blocks flag injection and shell metacharacters
  assert.equal(isSafePluginArg('my-marketplace/plugin-name'), true);
  assert.equal(isSafePluginArg('--dangerously-skip-permissions'), false);
  assert.equal(isSafePluginArg('-x'), false);
  assert.equal(isSafePluginArg('foo;rm -rf /'), false);
  assert.equal(isSafePluginArg('foo && bar'), false);
  assert.equal(isSafePluginArg('foo & bar'), false);
  assert.equal(isSafePluginArg('foo\nbar'), false);
});

test('audit 4: XSS hardening blocks dangerous Markdown URLs/HTML and keeps Live Preview iframe sandboxed', () => {
  assert.equal(isSafeExternalUrl('https://example.com'), true);
  assert.equal(isSafeExternalUrl('http://127.0.0.1:3000'), true);
  assert.equal(isSafeExternalUrl('mailto:dev@example.com', { allowMailto: true }), true);
  assert.equal(isSafeExternalUrl('#section-1', { allowHash: true }), true);
  assert.equal(isSafeExternalUrl('javascript:alert(1)', { allowMailto: true, allowHash: true }), false);
  assert.equal(isSafeExternalUrl('vbscript:msgbox(1)', { allowMailto: true, allowHash: true }), false);
  assert.equal(isSafeExternalUrl('data:text/html,<script>alert(1)</script>', { allowMailto: true, allowHash: true }), false);
  assert.equal(isSafeExternalUrl('//evil.example.com/phish', { allowMailto: true, allowHash: true }), false);

  const mdHtml = renderToStaticMarkup(
    React.createElement(MarkdownRenderer, {
      content: 'Click [bad](javascript:alert(1)) or [ok](https://example.com) <script>alert(1)</script><img src=x onerror=alert(1)>',
    })
  );
  assert.ok(!/javascript:/i.test(mdHtml), 'javascript: href must never render');
  assert.ok(!/<script/i.test(mdHtml), 'raw <script> must never render');
  assert.ok(!/onerror=/i.test(mdHtml), 'raw onerror handler must never render');
  assert.match(mdHtml, /rel="noopener noreferrer"/);

  // Verify Live Preview iframe in TerminalInspector uses sandbox="allow-scripts" without allow-same-origin
  const inspectorSrc = fs.readFileSync(path.join(process.cwd(), 'src/components/TerminalInspector.tsx'), 'utf8');
  const iframeMatch = inspectorSrc.match(/<iframe[\s\S]*?>/);
  assert.ok(iframeMatch, 'Preview iframe should exist in TerminalInspector.tsx');
  assert.match(iframeMatch[0], /sandbox="allow-scripts"/);
  assert.ok(!iframeMatch[0].includes('allow-same-origin'), 'Preview iframe must NOT have allow-same-origin');
});

test('audit 5: streaming UTF-8 split, non-JSON 502 safeReadJson, AbortError, and storage QuotaExceededError recovery', async () => {
  // Split multi-byte UTF-8 emoji across two ReadableStream chunks
  const encoder = new TextEncoder();
  const fullBytes = encoder.encode('data: {"text":"🚀ok"}\n\n');
  const splitAt = fullBytes.indexOf(0xf0) + 2; // Split inside 4-byte UTF-8 sequence
  const decoder = new TextDecoder('utf-8');
  const decoded = decoder.decode(fullBytes.slice(0, splitAt), { stream: true }) + decoder.decode(fullBytes.slice(splitAt));
  assert.ok(decoded.includes('🚀ok'));

  // safeReadJson handles HTML 502 gateway errors cleanly instead of throwing
  const html502 = new Response('<html><body>502 Bad Gateway</body></html>', { status: 502 });
  const parsed502 = await safeReadJson(html502);
  assert.equal(parsed502.ok, false);
  assert.match(parsed502.parseError || '', /HTML instead of JSON.*502/);
  assert.match(formatHttpStatusMessage(502), /Bad gateway/i);

  // safeParseJson tolerates corrupt JSON
  assert.deepEqual(safeParseJson('{broken', ['fallback']), ['fallback']);

  // safeStorageSet recovers from QuotaExceededError via onQuotaTrim
  let calls = 0;
  const mockStore = {
    setItem: (_k: string, v: string) => {
      calls += 1;
      if (calls === 1 && v.length > 10) {
        const err = new Error('Storage quota exceeded');
        err.name = 'QuotaExceededError';
        throw err;
      }
    },
  };
  const saveRes = safeStorageSet('test_key', 'x'.repeat(100), {
    storage: mockStore,
    onQuotaTrim: () => 'small',
  });
  assert.equal(saveRes.ok, true);
  assert.equal(saveRes.trimmed, true);
  assert.equal(calls, 2);
});

test('audit 6: diagnostics ring buffer caps at 100 events, redacts secrets, and ignores ResizeObserver noise', () => {
  clearDiagnostics();
  assert.equal(isHarmlessBrowserNoise('ResizeObserver loop completed with undelivered notifications.'), true);
  assert.equal(isHarmlessBrowserNoise('ResizeObserver loop limit exceeded'), true);
  assert.equal(isHarmlessBrowserNoise('TypeError: Cannot read properties of undefined'), false);

  for (let i = 0; i < MAX_DIAGNOSTIC_EVENTS + 25; i++) {
    recordDiagnostic({
      level: i % 2 === 0 ? 'error' : 'info',
      source: 'audit.test',
      provider: 'gemini',
      model: 'gemini-helium',
      status: 429,
      message: `Event ${i} AIzaSySecretShouldBeScrubbed9999999999`,
    });
  }

  const events = getDiagnostics();
  assert.equal(events.length, MAX_DIAGNOSTIC_EVENTS);
  assert.match(events[0].message, /Event 25/);
  assert.ok(!events.some((e) => e.message.includes('AIzaSySecretShouldBeScrubbed9999999999')));

  const text = formatDiagnosticsText(events);
  assert.ok(!text.includes('AIzaSySecretShouldBeScrubbed9999999999'));
  assert.match(text, /AIza\[REDACTED\]/);
  clearDiagnostics();
});

test('audit 7: generated companion-bridge.mjs passes node --check, preserves CLI flags, and enforces DNS-rebinding & symlink guards', () => {
  const script = generateCompanionBridgeScript('https://tricode.example.com');

  // Verify backward-compatible CLI flags preserved
  assert.match(script, /--port/);
  assert.match(script, /--cwd/);
  assert.match(script, /--token/);
  assert.match(script, /--allowed-origin/);

  // Verify fortress security helpers exist inside generated script
  assert.match(script, /function isValidLoopbackHost/);
  assert.match(script, /function realpathOrNearestAncestor/);
  assert.match(script, /function isUncPath/);
  assert.match(script, /function isWindowsReservedName/);
  assert.match(script, /function redactBridgeSecrets/);
  assert.match(script, /const killChildTree =/);
  assert.match(script, /reader\.releaseLock\(\)/);
  assert.ok(!script.includes('else if (config.allowedOrigin)'), 'Must not reflect fallback CORS Origin when request Origin is disallowed');

  // Syntax-check generated script with node --check AND execute extracted guard helpers to catch any template escaping bugs
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-bridge-audit-'));
  const scriptPath = path.join(tmpDir, 'companion-bridge.mjs');
  try {
    fs.writeFileSync(scriptPath, script, 'utf8');
    execFileSync(process.execPath, ['--check', scriptPath], { stdio: 'pipe' });

    // Extract & test key regex-based helpers directly from generated script source
    const helperMatch = script.match(
      /const WINDOWS_RESERVED_BASENAMES[\s\S]*?function isValidLoopbackHost[\s\S]*?\n\}/
    );
    assert.ok(helperMatch, 'Expected security helper block inside generated companion-bridge.mjs');
    const extracted = new Function(
      `${helperMatch[0]}; return { redactBridgeSecrets, isUncPath, isWindowsReservedName, isValidLoopbackHost };`
    )() as {
      redactBridgeSecrets: (v: unknown) => string;
      isUncPath: (p: string) => boolean;
      isWindowsReservedName: (p: string) => boolean;
      isValidLoopbackHost: (h: string, p?: number) => boolean;
    };

    assert.ok(!extracted.redactBridgeSecrets('Bearer mysecrettoken1234').includes('mysecrettoken1234'));
    assert.ok(!extracted.redactBridgeSecrets('AIzaSyBridgeSecret1234567890abcd').includes('AIzaSyBridgeSecret1234567890abcd'));
    assert.equal(extracted.isUncPath('\\\\server\\share\\file'), true);
    assert.equal(extracted.isUncPath('C:\\TriCodeWorkspace'), false);
    assert.equal(extracted.isWindowsReservedName('CON.txt'), true);
    assert.equal(extracted.isWindowsReservedName('app.js'), false);
    assert.equal(extracted.isValidLoopbackHost('127.0.0.1:4321', 4321), true);
    assert.equal(extracted.isValidLoopbackHost('evil.com:4321', 4321), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
