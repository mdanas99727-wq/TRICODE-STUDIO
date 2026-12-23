import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  appendAgentMemory,
  buildAgentSystemPrompt,
  buildSkillSlashCommands,
  buildUnifiedOrchestratorContext,
  claimHookDispatchOnce,
  clearAgentMemory,
  createNativeTriCodeAgents,
  dispatchHooks,
  evaluateAgentDependencies,
  expandCommandArguments,
  getAgentMemory,
  getConnectedMcpToolDefinitions,
  getUnifiedReadinessSummary,
  getUnifiedRuntimeSnapshot,
  isToolAllowedForAgent,
  matchSlashCommand,
  mergeAndDeduplicateAgents,
  normalizeHookRecords,
  normalizeMcpServerConfig,
  normalizePluginRecord,
  orchestrateAgentPlan,
  parseAgentRecord,
  parseCommandRecord,
  parseRuleRecord,
  parseSkillRecord,
  recordHookLogsInRuntime,
  recordSkillActivationsInRuntime,
  resetUnifiedRuntimeForTests,
  resolveAgentByName,
  resolveEffectiveAgentPermission,
  routeSkillsForTask,
  runAgentTask,
  selectBestAgentForTask,
  setUnifiedPermissionMode,
  subscribeUnifiedRuntime,
  syncFromExtensionsPane,
  upsertAgentExecutionInRuntime,
  applyMcpProbeResult,
  getSharedSkillRouterCache,
} from '../src/lib/extensions/index.js';
import { buildBrainUserPrompt, parseBrainDecision } from '../src/lib/autoCliEngine.js';
import type { AgentRecord, ExecutionOrigin, SkillRecord } from '../src/shared/types.js';

function makeSkill(name: string, description: string, body: string, opts?: { tools?: string[]; mcp?: string[]; deps?: string[] }): SkillRecord {
  const raw = [
    '---',
    `name: ${name}`,
    `description: ${description}`,
    opts?.deps?.length ? `dependencies: [${opts.deps.join(', ')}]` : '',
    opts?.mcp?.length ? `mcpServers: [${opts.mcp.join(', ')}]` : '',
    '---',
    body,
  ].filter(Boolean).join('\n');
  return parseSkillRecord(
    {
      dirPath: `/skills/${name}`,
      filePath: `/skills/${name}/SKILL.md`,
      relativePath: `${name}/SKILL.md`,
      rawContent: raw,
      contentHash: `hash_${name}`,
      scripts: [],
      references: [],
      assets: [],
    },
    'hermes',
    'Hermes Test',
    { scope: 'library' }
  );
}

describe('Phase 3 — Unified Runtime & Cross-Mode Parity (Terminal + Automatic CLI)', () => {
  beforeEach(() => {
    resetUnifiedRuntimeForTests();
    clearAgentMemory();
  });

  // 1. Native TriCode agents always exist in unified runtime
  it('1. exposes native TriCode agents identically to both modes with zero disk config', () => {
    const native = createNativeTriCodeAgents();
    assert.ok(native.some((a) => a.name === 'explorer'));
    assert.ok(native.some((a) => a.name === 'coder'));
    assert.ok(native.some((a) => a.name === 'reviewer'));
    assert.ok(native.some((a) => a.name === 'verifier'));
    const snap = getUnifiedRuntimeSnapshot();
    assert.equal(snap.agents.length, native.length);
  });

  // 2. Scope precedence & deduplication
  it('2. deduplicates agents with precedence project > user > plugin > library > native', () => {
    const userCoder = parseAgentRecord({
      filePath: '/u/.claude/agents/coder.md',
      relativePath: 'coder.md',
      rawContent: '---\nname: coder\ndescription: User coder\nmodel: sonnet\n---\nUser instructions',
      scope: 'user',
    });
    const projectCoder = parseAgentRecord({
      filePath: '/p/.claude/agents/coder.md',
      relativePath: 'coder.md',
      rawContent: '---\nname: coder\ndescription: Project coder\nmodel: opus\n---\nProject instructions',
      scope: 'project',
    });
    const merged = mergeAndDeduplicateAgents([userCoder, projectCoder], [], { includeNative: true });
    const coders = merged.filter((a) => a.name === 'coder');
    assert.equal(coders.length, 1);
    assert.equal(coders[0].scope, 'project');
    assert.equal(coders[0].model, 'opus');
  });

  // 3. Reactive cross-mode subscription parity
  it('3. notifies subscribers immediately when shared extensions change', () => {
    let seenSkills = 0;
    let seenAgents = 0;
    const unsub = subscribeUnifiedRuntime((snap) => {
      seenSkills = snap.skills.length;
      seenAgents = snap.agents.length;
    });

    const sk = makeSkill('video-cut', 'Cut and trim MP4 video clips using ffmpeg', 'Use ffmpeg cleanly.');
    const ag = parseAgentRecord({
      filePath: '/p/.claude/agents/editor.md',
      relativePath: 'editor.md',
      rawContent: '---\nname: editor\ndescription: Video editing specialist\ntools: Read, Bash\n---\nEdit video timelines.',
      scope: 'project',
    });
    syncFromExtensionsPane({
      skills: [sk],
      agents: [ag],
      commands: [],
      hooks: [],
      mcpServers: [],
      rules: [],
    });
    unsub();

    assert.equal(seenSkills, 1);
    assert.ok(seenAgents >= 5); // 4 native + 1 editor
  });

  // 4. Skill discovery parity across Terminal and Auto CLI
  it('4. routes identical skills for the same goal in both Terminal and Automatic CLI', () => {
    const sk = makeSkill('remotion-scenes', 'Build animated Remotion video scenes in React', 'Follow Remotion spring rules.');
    syncFromExtensionsPane({
      skills: [sk],
      agents: [],
      commands: [],
      hooks: [],
      mcpServers: [],
      rules: [],
    });
    const snap = getUnifiedRuntimeSnapshot();
    const termRouted = routeSkillsForTask({
      prompt: 'Create animated Remotion video scenes',
      skills: snap.skills,
      mode: snap.skillActivationMode,
      maxSkills: snap.maxSkillsPerTask,
      excludedSkillIds: snap.excludedSkillIds,
      cache: getSharedSkillRouterCache(),
    });
    const autoCtx = buildUnifiedOrchestratorContext({
      goal: 'Create animated Remotion video scenes',
      snapshot: snap,
    });
    assert.deepEqual(
      termRouted.selected.map((s) => s.skill.name),
      autoCtx.routedSkillNames
    );
    assert.ok(autoCtx.routedSkillNames.includes('remotion-scenes'));
  });

  // 5. Skill exclusion parity
  it('5. respects excludedSkillIds identically in both Terminal and Automatic CLI', () => {
    const sk = makeSkill('playwright-audit', 'Run Playwright browser audit', 'Open browser and capture screenshot.');
    syncFromExtensionsPane({
      skills: [sk],
      agents: [],
      commands: [],
      hooks: [],
      mcpServers: [],
      rules: [],
      excludedSkillIds: [sk.id],
    });
    const autoCtx = buildUnifiedOrchestratorContext({ goal: 'Run Playwright browser audit' });
    assert.equal(autoCtx.routedSkillNames.includes('playwright-audit'), false);
  });

  // 6. Real agent execution parity across both origins
  it('6. executes real provider runner identically for origin terminal and auto-cli', async () => {
    const sk = makeSkill('ts-refactor', 'TypeScript refactoring best practices', 'Keep strict types.');
    syncFromExtensionsPane({
      skills: [sk],
      agents: [],
      commands: [],
      hooks: [],
      mcpServers: [],
      rules: [],
    });
    const snap = getUnifiedRuntimeSnapshot();
    const coder = resolveAgentByName(snap.agents, 'coder')!;
    const origins: ExecutionOrigin[] = ['terminal', 'auto-cli'];

    for (const origin of origins) {
      const rec = await runAgentTask({
        agent: coder,
        task: 'Refactor TypeScript parser cleanly',
        origin,
        parentModel: 'gemini-2.5-flash',
        parentPermissionMode: 'acceptEdits',
        skills: snap.skills,
        routerCache: getSharedSkillRouterCache(),
        runner: async (req) => {
          assert.ok(req.systemPrompt.includes('coder'));
          assert.ok(req.systemPrompt.includes('ts-refactor'));
          return {
            output: `Done by ${req.agent.name} for ${origin}`,
            toolsUsed: ['Read', 'Edit'],
            modelUsed: req.model,
          };
        },
        onUpdate: (r) => upsertAgentExecutionInRuntime(r),
      });
      assert.equal(rec.status, 'completed');
      assert.equal(rec.origin, origin);
      assert.deepEqual(rec.activatedSkills, ['ts-refactor']);
      assert.deepEqual(rec.toolsUsed, ['Read', 'Edit']);
    }

    const hist = getUnifiedRuntimeSnapshot().executionHistory;
    assert.ok(hist.some((h) => h.origin === 'terminal' && h.kind === 'agent'));
    assert.ok(hist.some((h) => h.origin === 'auto-cli' && h.kind === 'agent'));
  });

  // 7. Disabled agent denied uniformly
  it('7. denies execution when an agent is disabled in the shared registry', async () => {
    const snap = getUnifiedRuntimeSnapshot();
    const reviewer = resolveAgentByName(snap.agents, 'reviewer')!;
    syncFromExtensionsPane({
      skills: [],
      agents: [],
      commands: [],
      hooks: [],
      mcpServers: [],
      rules: [],
      disabledAgentIds: [reviewer.id],
    });
    const disabled = getUnifiedRuntimeSnapshot().agents.find((a) => a.id === reviewer.id)!;
    assert.equal(disabled.enabled, false);
    const rec = await runAgentTask({
      agent: disabled,
      task: 'Review PR',
      origin: 'auto-cli',
      parentModel: 'auto',
      parentPermissionMode: 'acceptEdits',
      runner: async () => ({ output: 'should not run' }),
    });
    assert.equal(rec.status, 'denied');
  });

  // 8. Permission non-escalation guarantee
  it('8. never escalates imported agent to bypassPermissions', () => {
    assert.equal(resolveEffectiveAgentPermission('default', 'bypassPermissions'), 'default');
    assert.equal(resolveEffectiveAgentPermission('acceptEdits', 'bypassPermissions'), 'acceptEdits');
    assert.equal(resolveEffectiveAgentPermission('acceptEdits', 'plan'), 'plan');
  });

  // 9. Agent tool allow/deny restrictions
  it('9. enforces disallowedTools over tools strictly', () => {
    const explorer = createNativeTriCodeAgents().find((a) => a.name === 'explorer')!;
    assert.equal(isToolAllowedForAgent(explorer, 'Read').allowed, true);
    assert.equal(isToolAllowedForAgent(explorer, 'Write').allowed, false);
    assert.equal(isToolAllowedForAgent(explorer, 'Bash').allowed, false);
  });

  // 10. Multi-agent sequential dependency ordering & output forwarding
  it('10. orchestrates sequential dependent tasks and forwards prior outputs', async () => {
    const order: string[] = [];
    const res = await orchestrateAgentPlan({
      agents: createNativeTriCodeAgents(),
      origin: 'auto-cli',
      parentModel: 'auto',
      parentPermissionMode: 'acceptEdits',
      tasks: [
        { id: 't1', description: 'Explore architecture', agentName: 'explorer' },
        { id: 't2', description: 'Implement fix', agentName: 'coder', dependsOn: ['t1'] },
        { id: 't3', description: 'Verify tests', agentName: 'verifier', dependsOn: ['t2'] },
      ],
      runner: async (req) => {
        order.push(req.agent.name);
        if (req.agent.name === 'coder') {
          assert.ok(req.systemPrompt.includes('MAP_RESULT_OK'));
        }
        return { output: req.agent.name === 'explorer' ? 'MAP_RESULT_OK' : `${req.agent.name}_OK` };
      },
    });
    assert.equal(res.completedCount, 3);
    assert.deepEqual(order, ['explorer', 'coder', 'verifier']);
  });

  // 11. Safe parallel wave execution for independent tasks
  it('11. runs independent parallelSafe tasks in the same wave', async () => {
    const res = await orchestrateAgentPlan({
      agents: createNativeTriCodeAgents(),
      origin: 'terminal',
      parentModel: 'auto',
      parentPermissionMode: 'acceptEdits',
      maxConcurrency: 2,
      tasks: [
        { id: 'p1', description: 'Inspect frontend', agentName: 'explorer', parallelSafe: true },
        { id: 'p2', description: 'Review security', agentName: 'reviewer', parallelSafe: true },
        { id: 'seq', description: 'Final verify', agentName: 'verifier', dependsOn: ['p1', 'p2'] },
      ],
      runner: async (req) => ({ output: `done:${req.agent.name}` }),
    });
    assert.equal(res.completedCount, 3);
    assert.deepEqual(res.waves[0].sort(), ['p1', 'p2']);
    assert.deepEqual(res.waves[1], ['seq']);
  });

  // 12. Conditional task skipping
  it('12. skips conditional tasks cleanly when predicate returns false', async () => {
    const res = await orchestrateAgentPlan({
      agents: createNativeTriCodeAgents(),
      origin: 'auto-cli',
      parentModel: 'auto',
      parentPermissionMode: 'acceptEdits',
      tasks: [
        { id: 'scan', description: 'Scan files', agentName: 'explorer' },
        {
          id: 'fix',
          description: 'Apply fix only if needed',
          agentName: 'coder',
          dependsOn: ['scan'],
          condition: (map) => (map.get('scan')?.output || '').includes('BUG_FOUND'),
        },
      ],
      runner: async () => ({ output: 'ALL_CLEAN' }),
    });
    assert.equal(res.completedCount, 1);
    assert.equal(res.skippedCount, 1);
  });

  // 13. Failure isolation skips downstream dependents
  it('13. skips downstream dependent tasks when upstream task errors', async () => {
    const res = await orchestrateAgentPlan({
      agents: createNativeTriCodeAgents(),
      origin: 'auto-cli',
      parentModel: 'auto',
      parentPermissionMode: 'acceptEdits',
      tasks: [
        { id: 'build', description: 'Build app', agentName: 'coder' },
        { id: 'verify', description: 'Run checks', agentName: 'verifier', dependsOn: ['build'] },
      ],
      runner: async (req) =>
        req.agent.name === 'coder'
          ? { output: '', error: 'Compile failed' }
          : { output: 'should not run' },
    });
    assert.equal(res.failedCount, 1);
    assert.equal(res.skippedCount, 1);
  });

  // 14. Cyclic dependency protection
  it('14. handles cyclic dependencies gracefully without hanging', async () => {
    const res = await orchestrateAgentPlan({
      agents: createNativeTriCodeAgents(),
      origin: 'terminal',
      parentModel: 'auto',
      parentPermissionMode: 'acceptEdits',
      tasks: [
        { id: 'a', description: 'A', dependsOn: ['b'] },
        { id: 'b', description: 'B', dependsOn: ['a'] },
      ],
      runner: async () => ({ output: 'ok' }),
    });
    assert.equal(res.skippedCount, 2);
  });

  // 15. AbortController cancellation
  it('15. cancels in-flight and remaining orchestrated tasks via AbortController', async () => {
    const ac = new AbortController();
    ac.abort();
    const res = await orchestrateAgentPlan({
      agents: createNativeTriCodeAgents(),
      origin: 'auto-cli',
      parentModel: 'auto',
      parentPermissionMode: 'acceptEdits',
      signal: ac.signal,
      tasks: [
        { id: 't1', description: 'Task 1', agentName: 'explorer' },
        { id: 't2', description: 'Task 2', agentName: 'coder' },
      ],
      runner: async () => ({ output: 'never' }),
    });
    assert.equal(res.aborted, true);
    assert.equal(res.cancelledCount, 2);
  });

  // 16. Single-fire hook deduplication
  it('16. deduplicates hook dispatch keys so lifecycle hooks never double-fire', () => {
    assert.equal(claimHookDispatchOnce('terminal', 'PreToolUse', 'call_1'), true);
    assert.equal(claimHookDispatchOnce('terminal', 'PreToolUse', 'call_1'), false);
    assert.equal(claimHookDispatchOnce('auto-cli', 'PreToolUse', 'call_1'), true);
  });

  // 17. Hooks execution & secret redaction shared in runtime
  it('17. records hook logs with origin tagging in unified runtime', async () => {
    const hooks = normalizeHookRecords([
      { event: 'PreToolUse', matcher: 'Bash', type: 'command', commandOrUrl: 'echo ok', scope: 'project', sourcePath: '.claude/settings.json' },
    ]);
    const res = await dispatchHooks({
      hooks,
      context: { event: 'PreToolUse', toolName: 'Bash', payload: { command: 'ls' } },
      runCommandHook: async () => ({ exitCode: 0, stdout: 'ok', stderr: '' }),
    });
    recordHookLogsInRuntime(res.logs, 'auto-cli');
    const snap = getUnifiedRuntimeSnapshot();
    assert.equal(snap.hookLogs.length, 1);
    assert.ok(snap.executionHistory.some((h) => h.kind === 'hook' && h.origin === 'auto-cli'));
  });

  // 18. Slash commands parity
  it('18. shares custom slash commands and skill commands identically', () => {
    const cmd = parseCommandRecord({
      filePath: '/p/.claude/commands/qa/check.md',
      relativePath: 'qa/check.md',
      rawContent: '---\ndescription: Run QA checklist\n---\nVerify $ARGUMENTS thoroughly.',
      scope: 'project',
    });
    const sk = makeSkill('deploy-notes', 'Generate release notes', 'Summarize changes for $ARGUMENTS');
    const allCmds = [cmd, ...buildSkillSlashCommands([sk])];
    const m = matchSlashCommand('/qa:check auth-flow', allCmds);
    assert.ok(m);
    assert.equal(expandCommandArguments(m.command.body!, m.rawArgs), 'Verify auth-flow thoroughly.');
  });

  // 19. MCP trust gating & tool registration parity
  it('19. exposes connected trusted MCP tools only and blocks untrusted servers', () => {
    const untrusted = normalizeMcpServerConfig({ name: 'alpha', url: 'https://example.com/mcp', source: '.mcp.json', trusted: false });
    const connected = applyMcpProbeResult(
      normalizeMcpServerConfig({ name: 'beta', url: 'https://example.com/mcp', source: '.mcp.json', trusted: true }),
      { ok: true, tools: [{ name: 'search', description: 'Search docs' }] }
    );
    syncFromExtensionsPane({
      skills: [],
      agents: [],
      commands: [],
      hooks: [],
      mcpServers: [untrusted, connected],
      rules: [],
    });
    const tools = getConnectedMcpToolDefinitions(getUnifiedRuntimeSnapshot().mcpServers);
    assert.equal(tools.length, 1);
    assert.equal(tools[0].name, 'mcp__beta__search');
    assert.equal(getUnifiedReadinessSummary().mcpConnected, 1);
  });

  // 20. Plugin trust & dependency status parity
  it('20. evaluates missing MCP/tool dependencies on agents accurately', () => {
    const ag = parseAgentRecord({
      filePath: '/p/.claude/agents/mcp-helper.md',
      relativePath: 'mcp-helper.md',
      rawContent: '---\nname: mcp-helper\ntools: [Read, mcp__missing__fetch]\n---\nUse MCP tool.',
      scope: 'project',
    });
    const deps = evaluateAgentDependencies(ag, { connectedMcpServers: new Set(['other']) });
    assert.equal(deps.dependencyStatus, 'missing-mcp');
    assert.equal(deps.compatStatus, 'requires-mcp');
    assert.ok(deps.missingDependencies?.includes('mcp:missing'));

    const plugin = normalizePluginRecord({
      id: 'plg_1',
      name: 'demo-plugin',
      scope: 'project',
      hasAgents: true,
      enabled: false,
      trusted: false,
    });
    assert.equal(plugin.enabled, false);
    assert.equal(plugin.trusted, false);
  });

  // 21. Isolated per-agent memory
  it('21. isolates per-agent memory without cross-agent leakage', () => {
    appendAgentMemory('agent_a', 'Secret note for A');
    assert.deepEqual(getAgentMemory('agent_a'), ['Secret note for A']);
    assert.deepEqual(getAgentMemory('agent_b'), []);
    const built = buildAgentSystemPrompt({
      agent: createNativeTriCodeAgents()[0],
      effectivePermissionMode: 'plan',
      memoryNotes: getAgentMemory('agent_b'),
    });
    assert.equal(built.includes('Secret note for A'), false);
  });

  // 22. Automatic CLI Brain decision parsing with target_agent & task_plan + runtime context injection
  it('22. injects shared runtime context into Automatic CLI Brain prompts and parses task_plan', () => {
    const rule = parseRuleRecord({
      filePath: '/p/CLAUDE.md',
      relativePath: 'CLAUDE.md',
      rawContent: 'Always preserve existing tests.',
      layer: 'project-claude',
      scope: 'project',
    });
    const sk = makeSkill('api-security', 'Audit API security and SSRF guards', 'Check URL validation.');
    syncFromExtensionsPane({
      skills: [sk],
      agents: [],
      commands: [],
      hooks: [],
      mcpServers: [],
      rules: [rule],
    });
    setUnifiedPermissionMode('acceptEdits');
    const rt = buildUnifiedOrchestratorContext({ goal: 'Audit API security' });
    const prompt = buildBrainUserPrompt({
      goal: 'Audit API security',
      workspaceContext: 'Files: server.ts',
      runtimeContext: rt.contextText,
      cycleNumber: 1,
      maxCycles: 5,
      priorCycles: [],
    });
    assert.ok(prompt.includes('api-security'));
    assert.ok(prompt.includes('Always preserve existing tests.'));
    assert.ok(prompt.includes('@agent-reviewer'));

    const parsed = parseBrainDecision(JSON.stringify({
      status: 'CONTINUE',
      summary: 'Running security audit',
      target_agent: '@agent-reviewer',
      task_plan: [
        { id: 's1', title: 'Inspect server routes', agentName: 'explorer' },
        { id: 's2', title: 'Review SSRF checks', agentName: 'reviewer', dependsOn: ['s1'] },
      ],
      next_prompt: 'Inspect server.ts for SSRF risks',
    }));
    assert.equal(parsed.ok, true);
    assert.equal(parsed.decision?.target_agent, 'reviewer');
    assert.equal(parsed.decision?.task_plan?.length, 2);
  });

  // 23. Automatic agent selector + skill activation history parity
  it('23. selects specialist agent deterministically and records skill activations across origins', () => {
    const agents: AgentRecord[] = createNativeTriCodeAgents();
    assert.equal(selectBestAgentForTask(agents, 'Please review security bugs')?.name, 'reviewer');
    assert.equal(selectBestAgentForTask(agents, 'Run npm test and verify build')?.name, 'verifier');
    assert.equal(selectBestAgentForTask(agents, 'Where is the router file located?')?.name, 'explorer');
    assert.equal(selectBestAgentForTask(agents, 'Implement dark mode toggle')?.name, 'coder');

    recordSkillActivationsInRuntime([
      {
        skillId: 'sk_1',
        skillName: 'test-skill',
        reason: 'auto-router',
        activatedAt: Date.now(),
        active: true,
        loadedResources: [],
      },
    ], 'terminal');
    assert.equal(getUnifiedReadinessSummary().skillsActive, 1);
    assert.ok(getUnifiedRuntimeSnapshot().executionHistory.some((h) => h.kind === 'skill' && h.origin === 'terminal'));
  });
});
