import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildUnifiedOrchestratorContext,
  createNativeTriCodeCommands,
  executeCommandTask,
  expandCommandArguments,
  extractCommandReferences,
  getUnifiedReadinessSummary,
  getUnifiedRuntimeSnapshot,
  isSafeRelativeReference,
  listCommandsForOrigin,
  mergeAndDeduplicateCommands,
  parseCommandRecord,
  parseSkillRecord,
  resetUnifiedRuntimeForTests,
  subscribeUnifiedRuntime,
  syncFromExtensionsPane,
  validateCommandArguments,
} from '../src/lib/extensions/index.js';
import { buildBrainSystemPrompt, parseBrainDecision } from '../src/lib/autoCliEngine.js';

function makeSkill(name: string, body: string, description: string) {
  return parseSkillRecord(
    {
      filePath: `/skills/${name}/SKILL.md`,
      dirPath: `/skills/${name}`,
      relativePath: `${name}/SKILL.md`,
      rawContent: `---\nname: ${name}\ndescription: ${description}\n---\n${body}`,
      contentHash: `hash_${name}`,
      scripts: [],
      references: [],
      assets: [],
      brokenReferences: [],
    },
    'custom',
    'Test Skills'
  );
}

test('Phase 4: parses full YAML frontmatter, namespaces, unknownKeys, and changed fileHash', () => {
  const md1 = `---
name: render
description: Render video clip safely
argument-hint: <input-file> [preset]
allowed-tools: Read, Grep
disallowed-tools: Bash
effort: high
context: fork
agent: verifier
disable-model-invocation: true
user-invocable: true
hooks: PreToolUse
skills: ffmpeg-helper
dependencies: ffmpeg
custom-vendor-flag: keep-me
---
Render $ARGUMENTS[0] using preset $2.
Full args: $ARGUMENTS.
`;
  const rec1 = parseCommandRecord({
    filePath: 'C:/proj/.claude/commands/video/render.md',
    relativePath: '.claude/commands/video/render.md',
    rawContent: md1,
    scope: 'project',
  });

  assert.equal(rec1.command, '/video:render');
  assert.equal(rec1.namespace, 'video');
  assert.equal(rec1.effort, 'high');
  assert.equal(rec1.context, 'fork');
  assert.equal(rec1.linkedAgentName, 'verifier');
  assert.equal(rec1.disableModelInvocation, true);
  assert.equal(rec1.userInvocable, true);
  assert.deepEqual(rec1.allowedTools, ['Read', 'Grep']);
  assert.deepEqual(rec1.disallowedTools, ['Bash']);
  assert.deepEqual(rec1.hooks, ['PreToolUse']);
  assert.deepEqual(rec1.requiredSkills, ['ffmpeg-helper']);
  assert.deepEqual(rec1.dependencies, ['ffmpeg']);
  assert.equal(rec1.unknownKeys?.['custom-vendor-flag'], 'keep-me');
  assert.equal(rec1.compatStatus, 'compatible');

  const rec2 = parseCommandRecord({
    filePath: 'C:/proj/.claude/commands/video/render.md',
    relativePath: '.claude/commands/video/render.md',
    rawContent: md1 + '\nUpdated note.',
    scope: 'project',
  });
  assert.notEqual(rec1.fileHash, rec2.fileHash);
});

test('Phase 4: deterministic precedence project > user > plugin > skill > native', () => {
  const native = createNativeTriCodeCommands();
  assert.ok(native.length >= 9);
  for (const name of ['/help', '/commands', '/review', '/plan', '/debug', '/test', '/explain', '/skills', '/agents']) {
    assert.ok(native.some((c) => c.command === name), `missing native command ${name}`);
  }

  const pluginReview = parseCommandRecord({
    filePath: '/plugins/acme/commands/review.md',
    relativePath: 'review.md',
    rawContent: '---\ndescription: Plugin review\n---\nPlugin body.',
    scope: 'plugin',
    pluginName: 'acme',
  });
  const userReview = parseCommandRecord({
    filePath: '/home/.claude/commands/review.md',
    relativePath: 'review.md',
    rawContent: '---\ndescription: User review\n---\nUser body.',
    scope: 'user',
  });
  const projectReview = parseCommandRecord({
    filePath: '/proj/.claude/commands/review.md',
    relativePath: 'review.md',
    rawContent: '---\ndescription: Project review\n---\nProject body.',
    scope: 'project',
  });

  const mergedAll = mergeAndDeduplicateCommands([pluginReview, userReview, projectReview], [], {
    includeNative: true,
  });
  const winnerAll = mergedAll.find((c) => c.command === '/review');
  assert.equal(winnerAll?.scope, 'project');

  const mergedNoProj = mergeAndDeduplicateCommands([pluginReview, userReview], [], { includeNative: true });
  assert.equal(mergedNoProj.find((c) => c.command === '/review')?.scope, 'user');

  const mergedPluginOnly = mergeAndDeduplicateCommands([pluginReview], [], { includeNative: true });
  assert.equal(mergedPluginOnly.find((c) => c.command === '/review')?.scope, 'plugin');
});

test('Phase 4: argument schema validation and $ARGUMENTS / $ARGUMENTS[N] / $N expansion', () => {
  const cmd = parseCommandRecord({
    filePath: '/proj/.claude/commands/deploy.md',
    relativePath: 'deploy.md',
    rawContent: '---\nargument-hint: <env> [tag]\n---\nDeploy $1 (arg0=$ARGUMENTS[0]) tag=$2 all=$ARGUMENTS',
    scope: 'project',
  });

  const missing = validateCommandArguments(cmd, '');
  assert.equal(missing.valid, false);
  assert.ok(missing.errors[0].includes('<env>'));

  const ok = validateCommandArguments(cmd, '"prod eu" v2.1');
  assert.equal(ok.valid, true);
  assert.deepEqual(ok.args, ['prod eu', 'v2.1']);

  const expanded = expandCommandArguments(cmd.body || '', '"prod eu" v2.1');
  assert.ok(expanded.includes('Deploy prod eu'));
  assert.ok(expanded.includes('arg0=prod eu'));
  assert.ok(expanded.includes('tag=v2.1'));
});

test('Phase 4: extracts relative references, blocks traversal, and flags shell snippets safely without executing', () => {
  assert.equal(isSafeRelativeReference('scripts/check.mjs'), true);
  assert.equal(isSafeRelativeReference('../../../etc/passwd'), false);
  assert.equal(isSafeRelativeReference('/etc/passwd'), false);
  assert.equal(isSafeRelativeReference('C:\\Windows\\system32\\cmd.exe'), false);

  const body = `
Check @src/app.ts and [guide](references/guide.md) and scripts/verify.mjs.
Unsafe: [leak](../../secret.env)
Dynamic: !\`git status --short\`
`;
  const refs = extractCommandReferences(body);
  assert.ok(refs.supportingFiles.includes('src/app.ts'));
  assert.ok(refs.supportingFiles.includes('references/guide.md'));
  assert.ok(refs.supportingFiles.includes('scripts/verify.mjs'));
  assert.ok(refs.unsafeReferences.includes('../../secret.env'));
  assert.deepEqual(refs.shellSnippets, ['git status --short']);

  const parsed = parseCommandRecord({
    filePath: '/proj/.claude/commands/check.md',
    relativePath: 'check.md',
    rawContent: `---\ndescription: Check with refs\n---\n${body}`,
    scope: 'project',
    knownFiles: new Set(['src/app.ts']),
  });
  assert.equal(parsed.compatStatus, 'partial');
  assert.ok(parsed.brokenReferences?.includes('../../secret.env'));
  assert.ok(parsed.brokenReferences?.includes('references/guide.md'));
  assert.ok(parsed.shellSnippets?.includes('git status --short'));
});

test('Phase 4: empty markdown body marked invalid and blocked in execution', async () => {
  resetUnifiedRuntimeForTests();
  const emptyCmd = parseCommandRecord({
    filePath: '/proj/.claude/commands/empty.md',
    relativePath: 'empty.md',
    rawContent: '---\ndescription: Broken empty command\n---\n   \n',
    scope: 'project',
  });
  assert.equal(emptyCmd.compatStatus, 'invalid');

  const res = await executeCommandTask({
    command: emptyCmd,
    origin: 'terminal',
    invokedBy: 'user',
    model: 'test-model',
  });
  assert.equal(res.record.status, 'blocked');
});

test('Phase 4: executeCommandTask runs command, loads safe refs, routes skills, delegates only when linked', async () => {
  resetUnifiedRuntimeForTests();
  const ffmpegSkill = makeSkill(
    'ffmpeg-master',
    'Use ffmpeg carefully to transcode media.',
    'FFmpeg video transcoding and rendering workflows'
  );
  const cmd = parseCommandRecord({
    filePath: '/proj/.claude/commands/media/encode.md',
    relativePath: 'media/encode.md',
    rawContent: `---
description: Encode video using ffmpeg
argument-hint: <file>
allowed-tools: Read, Bash
disallowed-tools: Delete
agent: verifier
---
Encode $1 using @templates/ffmpeg.txt
`,
    scope: 'project',
  });

  syncFromExtensionsPane({
    skills: [ffmpegSkill],
    agents: [],
    commands: [cmd],
    hooks: [],
    mcpServers: [],
    rules: [],
  });

  let runnerCalled = false;
  let agentCalledWith = '';
  const res = await executeCommandTask({
    input: '/media:encode intro.mp4',
    origin: 'terminal',
    invokedBy: 'user',
    model: 'test-model',
    readFile: (rel) => (rel === 'templates/ffmpeg.txt' ? '-c:v libx264 -crf 22' : null),
    runner: async () => {
      runnerCalled = true;
      return 'should not run when agentRunner handles linked agent';
    },
    agentRunner: async (p) => {
      agentCalledWith = p.prompt;
      return { output: 'encoded ok', toolsUsed: ['Read'] };
    },
  });

  assert.equal(res.record.status, 'completed');
  assert.equal(res.record.result, 'encoded ok');
  assert.equal(runnerCalled, false);
  assert.ok(agentCalledWith.includes('intro.mp4'));
  assert.ok(agentCalledWith.includes('-c:v libx264 -crf 22'));
  assert.deepEqual(res.record.loadedFiles, ['templates/ffmpeg.txt']);
  assert.deepEqual(res.record.delegatedAgents, ['verifier']);
  assert.ok(res.record.activatedSkills.includes('ffmpeg-master'));

  // Without linkedAgentName, runner handles execution directly without delegating
  const plainCmd = parseCommandRecord({
    filePath: '/proj/.claude/commands/greet.md',
    relativePath: 'greet.md',
    rawContent: '---\ndescription: Simple greeting\n---\nGreet $ARGUMENTS',
    scope: 'project',
  });
  const plainRes = await executeCommandTask({
    command: plainCmd,
    rawArgs: 'TriCode',
    origin: 'auto-cli',
    invokedBy: 'user',
    model: 'test-model',
    runner: async (p) => `runner:${p.prompt.includes('Greet TriCode')}`,
  });
  assert.equal(plainRes.record.status, 'completed');
  assert.equal(plainRes.record.result, 'runner:true');
  assert.equal(plainRes.record.delegatedAgents.length, 0);
});

test('Phase 4: cancellation, timeout, error recovery, and unknown command handling', async () => {
  resetUnifiedRuntimeForTests();
  const slowCmd = parseCommandRecord({
    filePath: '/proj/.claude/commands/slow.md',
    relativePath: 'slow.md',
    rawContent: '---\ndescription: Slow op\n---\nWait briefly.',
    scope: 'project',
  });

  // Pre-aborted
  const ac = new AbortController();
  ac.abort();
  const cancelledRes = await executeCommandTask({
    command: slowCmd,
    origin: 'terminal',
    invokedBy: 'user',
    model: 'test-model',
    signal: ac.signal,
    runner: async () => 'never',
  });
  assert.equal(cancelledRes.record.status, 'cancelled');

  // Timeout
  const timeoutRes = await executeCommandTask({
    command: slowCmd,
    origin: 'auto-cli',
    invokedBy: 'brain',
    model: 'test-model',
    timeoutMs: 25,
    runner: async ({ signal }) =>
      new Promise((resolve, reject) => {
        const t = setTimeout(() => resolve('late'), 500);
        signal.addEventListener('abort', () => {
          clearTimeout(t);
          reject(new Error('aborted'));
        });
      }),
  });
  assert.equal(timeoutRes.record.status, 'cancelled');
  assert.ok(timeoutRes.record.error?.includes('timed out'));

  // Runner failure recovery
  const errRes = await executeCommandTask({
    command: slowCmd,
    origin: 'terminal',
    invokedBy: 'user',
    model: 'test-model',
    runner: async () => {
      throw new Error('boom');
    },
  });
  assert.equal(errRes.record.status, 'error');
  assert.equal(errRes.record.error, 'boom');

  // Unknown command
  const unknownRes = await executeCommandTask({
    input: '/does-not-exist',
    origin: 'terminal',
    invokedBy: 'user',
    model: 'test-model',
  });
  assert.equal(unknownRes.record.status, 'error');
  assert.ok(unknownRes.record.error?.includes('Unknown slash command'));
});

test('Phase 4 parity: Terminal and Automatic CLI share registry, policy flags, Brain context, and single history entries', async () => {
  resetUnifiedRuntimeForTests();

  const userOnlyCmd = parseCommandRecord({
    filePath: '/proj/.claude/commands/manual-only.md',
    relativePath: 'manual-only.md',
    rawContent: '---\ndescription: User only workflow\ndisable-model-invocation: true\n---\nRun manual workflow $ARGUMENTS',
    scope: 'project',
  });
  const modelOnlyCmd = parseCommandRecord({
    filePath: '/proj/.claude/commands/auto-only.md',
    relativePath: 'auto-only.md',
    rawContent: '---\ndescription: Brain only workflow\nuser-invocable: false\n---\nRun automated check $ARGUMENTS',
    scope: 'project',
  });
  const sharedCmd = parseCommandRecord({
    filePath: '/proj/.claude/commands/audit.md',
    relativePath: 'audit.md',
    rawContent: '---\ndescription: Security audit workflow\nallowed-tools: Read, Grep\n---\nAudit $ARGUMENTS',
    scope: 'project',
  });

  syncFromExtensionsPane({
    skills: [],
    agents: [],
    commands: [userOnlyCmd, modelOnlyCmd, sharedCmd],
    hooks: [],
    mcpServers: [],
    rules: [],
  });

  // Live subscriber check
  let notifyCount = 0;
  const unsub = subscribeUnifiedRuntime(() => {
    notifyCount++;
  });

  // Brain context exposes /audit and /auto-only, EXCLUDES /manual-only from auto-invocable list
  const ctx = buildUnifiedOrchestratorContext({ goal: 'audit security' });
  assert.ok(ctx.contextText.includes('/audit'));
  assert.ok(ctx.contextText.includes('/auto-only'));
  assert.ok(ctx.contextText.includes('User-Only Commands'));
  assert.ok(ctx.contextText.includes('/manual-only'));
  assert.ok(!listCommandsForOrigin('brain').some((c) => c.command === '/manual-only'));
  assert.ok(!listCommandsForOrigin('user').some((c) => c.command === '/auto-only'));

  // Brain policy enforcement
  const brainBlocked = await executeCommandTask({
    input: '/manual-only secrets',
    origin: 'auto-cli',
    invokedBy: 'brain',
    model: 'brain-model',
    runner: async () => 'nope',
  });
  assert.equal(brainBlocked.record.status, 'blocked');

  // User invocation of disableModelInvocation command succeeds in Terminal
  const userAllowed = await executeCommandTask({
    input: '/manual-only secrets',
    origin: 'terminal',
    invokedBy: 'user',
    model: 'term-model',
    runner: async () => 'manual ok',
  });
  assert.equal(userAllowed.record.status, 'completed');

  // User invocation of user-invocable: false is blocked in both modes
  const userBlocked = await executeCommandTask({
    input: '/auto-only',
    origin: 'terminal',
    invokedBy: 'user',
    model: 'term-model',
    runner: async () => 'nope',
  });
  assert.equal(userBlocked.record.status, 'blocked');

  // Shared execution across Terminal and Auto CLI uses exact same command ID & single history entry each
  const termAudit = await executeCommandTask({
    input: '/audit src/auth.ts',
    origin: 'terminal',
    invokedBy: 'user',
    model: 'same-model',
    runner: async (p) => `ok:${p.allowedTools?.join(',')}`,
  });
  const autoAudit = await executeCommandTask({
    input: '/audit src/auth.ts',
    origin: 'auto-cli',
    invokedBy: 'brain',
    model: 'same-model',
    runner: async (p) => `ok:${p.allowedTools?.join(',')}`,
  });

  assert.equal(termAudit.record.commandId, autoAudit.record.commandId);
  assert.equal(termAudit.record.result, autoAudit.record.result);
  assert.equal(termAudit.record.origin, 'terminal');
  assert.equal(autoAudit.record.origin, 'auto-cli');

  const snap = getUnifiedRuntimeSnapshot();
  const auditHistEntries = snap.executionHistory.filter((h) => h.kind === 'command' && h.title.startsWith('/audit'));
  assert.equal(auditHistEntries.length, 2, 'must record exactly one history entry per execution');

  // Disabling shared command syncs live readiness immediately
  const beforeReady = getUnifiedReadinessSummary(snap).commandsRegistered;
  syncFromExtensionsPane({
    skills: [],
    agents: [],
    commands: [userOnlyCmd, modelOnlyCmd, sharedCmd],
    hooks: [],
    mcpServers: [],
    rules: [],
    disabledCommandIds: [sharedCmd.id],
  });
  const afterReady = getUnifiedReadinessSummary(getUnifiedRuntimeSnapshot()).commandsRegistered;
  assert.equal(afterReady, beforeReady - 1);
  assert.ok(notifyCount > 0);
  unsub();

  // Disabled command is blocked identically in BOTH origins
  const termDisabled = await executeCommandTask({
    input: '/audit src/a.ts',
    origin: 'terminal',
    invokedBy: 'user',
    model: 'same-model',
  });
  const autoDisabled = await executeCommandTask({
    input: '/audit src/a.ts',
    origin: 'auto-cli',
    invokedBy: 'brain',
    model: 'same-model',
  });
  assert.equal(termDisabled.record.status, 'blocked');
  assert.equal(autoDisabled.record.status, 'blocked');

  // Brain decision parser handles target_command & command_args
  const sysPrompt = buildBrainSystemPrompt();
  assert.ok(sysPrompt.includes('target_command'));
  const parsed = parseBrainDecision(
    JSON.stringify({
      status: 'CONTINUE',
      summary: 'Run security audit command',
      issues_found: [],
      target_command: '/audit',
      command_args: 'src/api.ts',
      task_plan: [{ id: 's1', title: 'Audit API', commandName: 'audit' }],
    })
  );
  assert.equal(parsed.ok, true);
  if (parsed.ok && parsed.decision) {
    assert.equal(parsed.decision.target_command, '/audit');
    assert.equal(parsed.decision.command_args, 'src/api.ts');
    assert.equal(parsed.decision.task_plan?.[0].commandName, '/audit');
  }
});
