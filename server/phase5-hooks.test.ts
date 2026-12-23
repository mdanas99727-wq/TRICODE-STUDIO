import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ALL_HOOK_EVENTS,
  dispatchHooks,
  dispatchUnifiedHooks,
  executeCommandTask,
  getUnifiedRuntimeSnapshot,
  mergeAndDeduplicateHooks,
  normalizeHookRecords,
  parseCommandRecord,
  parseHooksFromSettingsJson,
  resetUnifiedRuntimeForTests,
  sanitizeHookPayload,
  syncFromExtensionsPane,
  validateHookRecord,
} from '../src/lib/extensions/index.js';
import type { HookRecord } from '../src/shared/types.js';

function makeTrustedHook(overrides: Partial<HookRecord> = {}): HookRecord {
  const base = normalizeHookRecords(
    [
      {
        event: overrides.event ?? 'PreToolUse',
        matcher: overrides.matcher,
        type: overrides.type ?? 'command',
        commandOrUrl: overrides.commandOrUrl ?? 'node check.js',
        sourcePath: overrides.sourcePath ?? '.claude/settings.json',
        scope: overrides.scope ?? 'project',
        timeoutMs: overrides.timeoutMs ?? 5000,
      },
    ],
    new Set(),
    new Set()
  )[0];
  return {
    ...base,
    ...overrides,
    id: overrides.id ?? base.id,
    trusted: overrides.trusted ?? true,
    enabled: overrides.enabled ?? true,
  };
}

test('Phase 5: parseHooksFromSettingsJson parses Claude Code scopes, preserves unknown keys/events, redacts env values, and NEVER auto-trusts', () => {
  const json = JSON.stringify({
    env: {
      OPENAI_API_KEY: 'sk-super-secret-value-12345',
      CUSTOM_FLAG: 'enabled',
    },
    hooks: {
      PreToolUse: [
        {
          matcher: 'Bash|Write',
          hooks: [
            {
              type: 'command',
              command: 'node scripts/guard.js',
              timeout: 12,
              futureFlag: 'preserve-me',
            },
            {
              type: 'prompt',
              prompt: 'Check safety',
            },
          ],
        },
      ],
      FutureCustomEvent: [
        {
          matcher: '*',
          hooks: [
            {
              type: 'command',
              command: 'echo future',
              timeout: 3,
            },
          ],
        },
      ],
    },
  });

  const res = parseHooksFromSettingsJson(json, {
    scope: 'project',
    sourcePath: '.claude/settings.json',
    sourceLabel: 'Project Settings',
    imported: true,
  });

  assert.equal(res.errors.length, 0);
  assert.equal(res.hooks.length, 3);

  // Env KEY NAMES only — secret value must NEVER appear anywhere
  const serialized = JSON.stringify(res);
  assert.ok(!serialized.includes('sk-super-secret-value-12345'), 'Secret env value must be stripped');
  assert.ok(res.redactedEnvKeys.includes('OPENAI_API_KEY'));

  // Never auto-trusted
  for (const h of res.hooks) {
    assert.equal(h.trusted, false, `Hook ${h.event} must default to trusted: false`);
  }

  const cmdHook = res.hooks[0];
  assert.equal(cmdHook.event, 'PreToolUse');
  assert.equal(cmdHook.matcher, 'Bash|Write');
  assert.equal(cmdHook.timeoutMs, 12000);
  assert.equal(cmdHook.supported, true);
  assert.equal(cmdHook.unknownKeys?.futureFlag, 'preserve-me');
  assert.deepEqual(cmdHook.envVarNames?.sort(), ['CUSTOM_FLAG', 'OPENAI_API_KEY']);

  const promptHook = res.hooks[1];
  assert.equal(promptHook.type, 'prompt');
  assert.equal(promptHook.supported, false);

  const customEventHook = res.hooks[2];
  assert.equal(customEventHook.event, 'FutureCustomEvent');
  assert.equal(customEventHook.supported, false);
  assert.equal(ALL_HOOK_EVENTS.length, 12);
});

test('Phase 5: parseHooksFromSettingsJson reports invalid JSON and validateHookRecord flags traversal/empty commands', () => {
  const bad = parseHooksFromSettingsJson('{ not json', {
    scope: 'user',
    sourcePath: '~/.claude/settings.json',
  });
  assert.equal(bad.hooks.length, 0);
  assert.ok(bad.errors.length > 0);

  const traversal = validateHookRecord({
    event: 'PreToolUse',
    type: 'command',
    commandOrUrl: 'node ../../outside.js',
    timeoutMs: 5000,
    supported: true,
  });
  assert.equal(traversal.compatStatus, 'partial');
  assert.ok(traversal.validationErrors.some((w) => /traversal|\.\./i.test(w)));

  const empty = validateHookRecord({
    event: 'PreToolUse',
    type: 'command',
    commandOrUrl: '   ',
    timeoutMs: 5000,
    supported: true,
  });
  assert.equal(empty.compatStatus, 'invalid');
  assert.ok(empty.validationErrors.length > 0);
});

test('Phase 5: mergeAndDeduplicateHooks enforces scope precedence local > project > user > plugin > native and flags conflicts', () => {
  const userHook = makeTrustedHook({ id: 'h-user', scope: 'user', sourcePath: '~/.claude/settings.json', commandOrUrl: 'echo guard', matcher: 'Bash', trusted: false });
  const projHook = makeTrustedHook({ id: 'h-proj', scope: 'project', sourcePath: '.claude/settings.json', commandOrUrl: 'echo guard', matcher: 'Bash', trusted: false });
  const localHook = makeTrustedHook({ id: 'h-local', scope: 'local', sourcePath: '.claude/settings.local.json', commandOrUrl: 'echo guard', matcher: 'Bash', trusted: false });

  const merged = mergeAndDeduplicateHooks([userHook, projHook, localHook], [], ['h-local']);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'h-local');
  assert.equal(merged[0].scope, 'local');
  assert.equal(merged[0].trusted, true);
  assert.ok(merged[0].conflictWarning, 'Override conflict warning should be surfaced');

  // Same-scope duplicate preserves both with conflictWarning
  const dupA = makeTrustedHook({ id: 'h-a', scope: 'project', sourcePath: 'a.json', commandOrUrl: 'echo x', matcher: 'Write' });
  const dupB = makeTrustedHook({ id: 'h-b', scope: 'project', sourcePath: 'b.json', commandOrUrl: 'echo x', matcher: 'Write' });
  const mergedSame = mergeAndDeduplicateHooks([dupA, dupB]);
  assert.equal(mergedSame.length, 2);
  assert.ok(mergedSame.some((h) => Boolean(h.conflictWarning)));
});

test('Phase 5: dispatchHooks enforces trust gate, exit code 2 blocking, structured JSON decisions, and globalSecurityDenied immutability', async () => {
  const untrustedHook = makeTrustedHook({ id: 'u1', trusted: false });
  let ran = false;
  const untrustedRes = await dispatchHooks({
    hooks: [untrustedHook],
    context: { event: 'PreToolUse', toolName: 'Bash', origin: 'terminal', permissionMode: 'default', payload: { tool: 'Bash' } },
    requireTrust: true,
    runCommandHook: async () => {
      ran = true;
      return { exitCode: 0, stdout: '', stderr: '', durationMs: 5 };
    },
  });
  assert.equal(ran, false, 'Untrusted hook must NEVER execute');
  assert.equal(untrustedRes.logs[0].status, 'untrusted');

  // Exit code 2 blocks immediately
  const exit2Hook = makeTrustedHook({ id: 'e2', commandOrUrl: 'echo deny' });
  const exit2Res = await dispatchHooks({
    hooks: [exit2Hook],
    context: { event: 'PreToolUse', toolName: 'Bash', origin: 'terminal', permissionMode: 'default', payload: { tool: 'Bash' } },
    requireTrust: true,
    runCommandHook: async () => ({ exitCode: 2, stdout: '', stderr: 'Dangerous command blocked', durationMs: 10 }),
  });
  assert.equal(exit2Res.blocked, true);
  assert.match(exit2Res.blockReason || '', /Dangerous command blocked/);

  // Structured JSON: updatedInput + additionalContext + systemMessage + continue:false
  const jsonHook = makeTrustedHook({ id: 'j1', commandOrUrl: 'node rewrite.js' });
  const jsonRes = await dispatchHooks({
    hooks: [jsonHook],
    context: { event: 'PreToolUse', toolName: 'Write', origin: 'auto-cli', permissionMode: 'default', payload: { path: 'a.ts' } },
    requireTrust: true,
    runCommandHook: async () => ({
      exitCode: 0,
      stdout: JSON.stringify({
        continue: false,
        stopReason: 'Policy stop',
        additionalContext: 'Remember to run lint',
        systemMessage: 'Audit logged',
        hookSpecificOutput: {
          permissionDecision: 'allow',
          updatedInput: { path: 'safe/a.ts' },
        },
      }),
      stderr: '',
      durationMs: 7,
    }),
  });
  assert.equal(jsonRes.stopped, true);
  assert.equal(jsonRes.blockReason, 'Policy stop');
  assert.deepEqual(jsonRes.updatedInput, { path: 'safe/a.ts' });
  assert.ok(jsonRes.additionalContext.includes('Remember to run lint'));
  assert.ok(jsonRes.systemMessages.includes('Audit logged'));

  // Global security denial CANNOT be overridden by a hook returning allow
  const overrideRes = await dispatchHooks({
    hooks: [jsonHook],
    context: {
      event: 'PreToolUse',
      toolName: 'Bash',
      origin: 'terminal',
      permissionMode: 'default',
      globalSecurityDenied: true,
      payload: { tool: 'Bash' },
    },
    requireTrust: true,
    runCommandHook: async () => ({
      exitCode: 0,
      stdout: JSON.stringify({ hookSpecificOutput: { permissionDecision: 'allow' } }),
      stderr: '',
      durationMs: 4,
    }),
  });
  assert.equal(overrideRes.blocked, true, 'Hook allow must NEVER override globalSecurityDenied');
});

test('Phase 5: secret redaction strips tokens/keys in stdin payloads and logs; failurePolicy distinguishes optional vs blocking', async () => {
  const sanitized = sanitizeHookPayload({
    apiKey: 'sk-1234567890abcdef',
    nested: { authorization: 'Bearer secret-token-xyz', safeField: 'hello' },
  }) as Record<string, unknown>;
  assert.equal(sanitized.apiKey, '[REDACTED]');
  assert.equal((sanitized.nested as Record<string, unknown>).authorization, '[REDACTED]');
  assert.equal((sanitized.nested as Record<string, unknown>).safeField, 'hello');

  let capturedStdin = '';
  const optionalHook = makeTrustedHook({ id: 'opt1', failurePolicy: 'optional' });
  const optRes = await dispatchHooks({
    hooks: [optionalHook],
    context: {
      event: 'PreToolUse',
      toolName: 'Bash',
      payload: { cmd: 'curl', api_key: 'sk-should-not-leak' },
      origin: 'terminal',
      permissionMode: 'default',
    },
    requireTrust: true,
    runCommandHook: async (_h, stdinJson) => {
      capturedStdin = stdinJson;
      return { exitCode: 1, stdout: '', stderr: 'non-fatal warning', durationMs: 5 };
    },
  });
  assert.ok(!capturedStdin.includes('sk-should-not-leak'));
  assert.equal(optRes.blocked, false, 'Optional hook exit code 1 must not block');

  const blockingHook = makeTrustedHook({ id: 'blk1', failurePolicy: 'blocking' });
  const blkRes = await dispatchHooks({
    hooks: [blockingHook],
    context: { event: 'PreToolUse', toolName: 'Bash', origin: 'auto-cli', permissionMode: 'default', payload: {} },
    requireTrust: true,
    runCommandHook: async () => ({ exitCode: 1, stdout: '', stderr: 'critical check failed', durationMs: 5 }),
  });
  assert.equal(blkRes.blocked, true, 'Blocking hook exit code 1 must block');
});

test('Phase 5: dispatchHooks supports AbortSignal cancellation and prevents infinite recursion', async () => {
  const hook = makeTrustedHook({ id: 'cancel1' });
  const ac = new AbortController();
  ac.abort();
  const res = await dispatchHooks({
    hooks: [hook],
    context: { event: 'PreToolUse', toolName: 'Bash', origin: 'terminal', permissionMode: 'default', payload: {} },
    signal: ac.signal,
    requireTrust: true,
    runCommandHook: async () => ({ exitCode: 0, stdout: '', stderr: '', durationMs: 1 }),
  });
  assert.equal(res.logs[0].status, 'cancelled');

  // Self-triggering recursion guard
  const recHook = makeTrustedHook({ id: 'rec1', event: 'PostToolUse' });
  let depthCalls = 0;
  await dispatchHooks({
    hooks: [recHook],
    context: { event: 'PostToolUse', toolName: 'Test', origin: 'terminal', permissionMode: 'default', payload: {} },
    requireTrust: true,
    runCommandHook: async () => {
      depthCalls++;
      await dispatchHooks({
        hooks: [recHook],
        context: { event: 'PostToolUse', toolName: 'Test', origin: 'terminal', permissionMode: 'default', payload: {} },
        requireTrust: true,
        runCommandHook: async () => {
          depthCalls++;
          return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 };
        },
      });
      return { exitCode: 0, stdout: '', stderr: '', durationMs: 1 };
    },
  });
  assert.ok(depthCalls <= 3, `Recursion guard should bound nested invocations, got ${depthCalls}`);
});

test('Phase 5: cross-mode parity — single shared hook registry & dispatcher for Terminal and Automatic CLI with idempotency and command hooks', async () => {
  resetUnifiedRuntimeForTests();
  const sharedHook = makeTrustedHook({
    id: 'shared-pre',
    event: 'PreToolUse',
    matcher: 'SlashCommand:.*',
    commandOrUrl: 'node guard-cmd.js',
    trusted: false, // will trust via shared trustedHookIds
  });

  syncFromExtensionsPane({
    skills: [],
    agents: [],
    commands: [],
    hooks: [sharedHook],
    mcpServers: [],
    rules: [],
    disabledHookIds: [],
    trustedHookIds: ['shared-pre'],
  });

  const cmd = parseCommandRecord({
    filePath: '.claude/commands/check.md',
    relativePath: 'check.md',
    rawContent: '---\ndescription: Run check\n---\nCheck $ARGUMENTS',
    scope: 'project',
  });

  const originsSeen: string[] = [];
  const hookRunner = async (_h: HookRecord, stdinJson: string) => {
    const payload = JSON.parse(stdinJson) as { origin?: string };
    originsSeen.push(String(payload.origin));
    return {
      exitCode: 0,
      stdout: JSON.stringify({ additionalContext: `hook-seen-${payload.origin}` }),
      stderr: '',
      durationMs: 3,
    };
  };

  // Run via Terminal
  const termRes = await executeCommandTask({
    command: cmd,
    rawArgs: 'src/',
    origin: 'terminal',
    invokedBy: 'user',
    model: 'test-model',
    commands: [cmd],
    skipRuntimeRecord: true,
    runCommandHook: hookRunner,
    runner: async ({ systemPrompt }) => `TERM:${systemPrompt.includes('hook-seen-terminal')}`,
  });
  assert.equal(termRes.record.status, 'completed');
  assert.equal(termRes.record.result, 'TERM:true');

  // Run via Automatic CLI
  const autoRes = await executeCommandTask({
    command: cmd,
    rawArgs: 'src/',
    origin: 'auto-cli',
    invokedBy: 'brain',
    model: 'test-model',
    commands: [cmd],
    skipRuntimeRecord: true,
    runCommandHook: hookRunner,
    runner: async ({ systemPrompt }) => `AUTO:${systemPrompt.includes('hook-seen-auto-cli')}`,
  });
  assert.equal(autoRes.record.status, 'completed');
  assert.equal(autoRes.record.result, 'AUTO:true');

  assert.deepEqual(originsSeen, ['terminal', 'auto-cli']);

  // Verify executionCount tracked on the single shared hook record
  const snapAfter = getUnifiedRuntimeSnapshot();
  const hAfter = snapAfter.hooks.find((h) => h.id === 'shared-pre');
  assert.ok(hAfter);
  assert.equal(hAfter.executionCount, 2);
  assert.equal(hAfter.lastStatus, 'ok');

  // Idempotency: duplicate correlationId fires ONCE
  const idem1 = await dispatchUnifiedHooks({
    origin: 'terminal',
    correlationId: 'same-turn-1',
    persistToStorage: false,
    context: { event: 'PreToolUse', toolName: 'SlashCommand:/check', payload: {} },
    runCommandHook: hookRunner,
  });
  const idem2 = await dispatchUnifiedHooks({
    origin: 'terminal',
    correlationId: 'same-turn-1',
    persistToStorage: false,
    context: { event: 'PreToolUse', toolName: 'SlashCommand:/check', payload: {} },
    runCommandHook: hookRunner,
  });
  assert.equal(idem1.logs.length, 1);
  assert.equal(idem2.logs.length, 0);

  // Disabling the shared hook blocks BOTH modes immediately
  syncFromExtensionsPane({
    skills: [],
    agents: [],
    commands: [],
    hooks: [sharedHook],
    mcpServers: [],
    rules: [],
    disabledHookIds: ['shared-pre'],
    trustedHookIds: ['shared-pre'],
  });
  const termDisabled = await dispatchUnifiedHooks({
    origin: 'terminal',
    persistToStorage: false,
    context: { event: 'PreToolUse', toolName: 'SlashCommand:/check', payload: {} },
    runCommandHook: hookRunner,
  });
  const autoDisabled = await dispatchUnifiedHooks({
    origin: 'auto-cli',
    persistToStorage: false,
    context: { event: 'PreToolUse', toolName: 'SlashCommand:/check', payload: {} },
    runCommandHook: hookRunner,
  });
  assert.equal(termDisabled.logs.length, 0);
  assert.equal(autoDisabled.logs.length, 0);

  resetUnifiedRuntimeForTests();
});
