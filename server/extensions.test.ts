import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import {
  parseYamlFrontmatter,
  parseSkillRecord,
  markDuplicateSkills,
  computeSkillDiscoveryStats,
  matchSkillsForPrompt,
  buildCompactSkillCatalogPrompt,
  buildActivatedSkillsPrompt,
  resolveSafeSkillResourcePath,
  exportSkillsManifest,
  parseAgentRecord,
  isToolAllowedForAgent,
  executeAgentDelegation,
  parseCommandRecord,
  buildSkillSlashCommands,
  expandCommandArguments,
  matchSlashCommand,
  ALL_HOOK_EVENTS,
  normalizeHookRecords,
  matchesHookMatcher,
  dispatchHooks,
  parseMcpJsonText,
  applyMcpProbeResult,
  getConnectedMcpToolDefinitions,
  buildMcpQualifiedToolName,
  parseRuleRecord,
  selectActiveRules,
  validatePluginManifest,
  normalizePluginRecord,
  detectExternalTools,
  detectEnvVarNames,
  buildDependencyReport,
} from '../src/lib/extensions/index.js';
import {
  EXTENSION_PERMISSION_PROFILES,
  evaluateExtensionAction,
  mapModeToExtensionProfile,
} from '../src/lib/permissions.js';
import { generateCompanionBridgeScript } from '../src/lib/companionTemplate.js';
import { streamGemini, GEMINI_BYOK_REQUIRED_CODE } from './providers/gemini.js';

// =====================================================================
// 1. YAML Frontmatter Parser (preserves unknown metadata verbatim)
// =====================================================================
test('parseYamlFrontmatter parses scalars, arrays, multiline blocks, and preserves unknown keys', () => {
  const md = `---
name: blender-director
description: |
  Directs anime lighting and camera moves
  in Blender scenes.
allowed-tools: [Read, Bash, ActivateSkill]
disable-model-invocation: false
tags:
  - anime
  - blender
  - lton
hermes_category: video/3d
custom_nested:
  priority: 5
  experimental: true
---

# Blender Director

Run scripts/render.py using Blender.
`;
  const parsed = parseYamlFrontmatter(md);
  assert.equal(parsed.hasFrontmatter, true);
  assert.equal(parsed.parseErrors.length, 0);
  assert.equal(parsed.data.name, 'blender-director');
  assert.equal(parsed.data.hermes_category, 'video/3d');
  assert.deepEqual(parsed.data['allowed-tools'], ['Read', 'Bash', 'ActivateSkill']);
  assert.deepEqual(parsed.data.tags, ['anime', 'blender', 'lton']);
  assert.deepEqual(parsed.data.custom_nested, { priority: 5, experimental: true });
  assert.ok(String(parsed.data.description).includes('anime lighting'));
  assert.ok(parsed.body.includes('# Blender Director'));
});

// =====================================================================
// 2. Skills Engine (nested discovery, duplicates, matching, activation, safety)
// =====================================================================
test('Skills Engine parses nested SKILL.md, flags duplicates without merging, and preserves unknown metadata', () => {
  const s1 = parseSkillRecord(
    {
      dirPath: '/hermes/video/video-editor',
      filePath: '/hermes/video/video-editor/SKILL.md',
      relativePath: 'video/video-editor/SKILL.md',
      rawContent: `---
name: video-editor
description: Edit anime episodes using FFmpeg and Python.
hermes_version: 2.4
mcp_servers: [timeline-mcp]
---
Use ffmpeg and python scripts/cut.py with process.env.OPENAI_API_KEY
`,
      contentHash: 'abc12345',
      scripts: ['scripts/cut.py'],
      references: ['references/cuts.md'],
      assets: [],
    },
    'hermes',
    'Hermes'
  );

  const s2 = parseSkillRecord(
    {
      dirPath: '/hermes/archive/video-editor-copy',
      filePath: '/hermes/archive/video-editor-copy/SKILL.md',
      relativePath: 'archive/video-editor-copy/SKILL.md',
      rawContent: '---\nname: video-editor\ndescription: duplicate\n---\n',
      contentHash: 'abc12345',
      scripts: [],
      references: [],
      assets: [],
    },
    'hermes',
    'Hermes'
  );

  assert.equal(s1.category, 'video');
  assert.ok(s1.frontmatter.unknownKeys.includes('hermes_version'));
  assert.ok(s1.externalTools.includes('ffmpeg'));
  assert.ok(s1.externalTools.includes('python'));
  assert.ok(s1.mcpDependencies.includes('timeline-mcp'));
  assert.ok(s1.envVarNames.includes('OPENAI_API_KEY'));
  assert.equal(s1.compatStatus, 'requires-local-tools');

  const { records, duplicateCount } = markDuplicateSkills([s1, s2]);
  assert.equal(records.length, 2, 'Distinct skill files must NEVER be merged');
  assert.equal(duplicateCount, 1);
  assert.equal(records[0].duplicateOfId, undefined);
  assert.equal(records[1].duplicateOfId, records[0].id);

  const stats = computeSkillDiscoveryStats(records, { directoriesSeen: 80, skillFilesFound: 2 });
  assert.equal(stats.directoriesSeen, 80);
  assert.equal(stats.uniqueSkillRecords, 2);
  assert.equal(stats.duplicateFilesFound, 1);
});

test('Skills Engine handles unreadable/inaccessible files cleanly without crashing', () => {
  const broken = parseSkillRecord(
    {
      dirPath: '/hermes/broken',
      filePath: '/hermes/broken/SKILL.md',
      relativePath: 'broken/SKILL.md',
      rawContent: '',
      contentHash: '',
      scripts: [],
      references: [],
      assets: [],
      error: 'EACCES: permission denied',
    },
    'hermes',
    'Hermes'
  );
  assert.equal(broken.inaccessible, true);
  assert.equal(broken.compatStatus, 'error');
  const stats = computeSkillDiscoveryStats([broken]);
  assert.equal(stats.inaccessibleFiles, 1);
  assert.equal(stats.parsedOk, 0);
});

test('Dynamic skill matching, compact catalog, activation prompt, and path-traversal guard', () => {
  const enabledSkill = parseSkillRecord(
    {
      dirPath: '/skills/blender-director',
      filePath: '/skills/blender-director/SKILL.md',
      relativePath: 'blender-director/SKILL.md',
      rawContent: `---\nname: blender-director\ndescription: Camera rigging and anime rendering in Blender.\ntags: [blender, camera]\n---\nFull blender workflow steps here.\n`,
      contentHash: 'h1',
      scripts: ['scripts/render.py'],
      references: ['references/camera.md'],
      assets: [],
    },
    'hermes',
    'Hermes',
    { enabled: true }
  );

  const disabledSkill = { ...enabledSkill, id: 'disabled_1', name: 'hidden-skill', slug: 'hidden-skill', enabled: false };
  const matches = matchSkillsForPrompt('Help me set up a blender camera rig for episode 1', [enabledSkill, disabledSkill]);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].skill.slug, 'blender-director');

  const compact = buildCompactSkillCatalogPrompt([enabledSkill, disabledSkill]);
  assert.ok(compact.includes('blender-director'));
  assert.ok(!compact.includes('Full blender workflow steps here.'), 'Compact catalog must NOT dump full SKILL.md bodies');
  assert.ok(!compact.includes('hidden-skill'));

  const activatedText = buildActivatedSkillsPrompt([enabledSkill], [
    {
      skillId: enabledSkill.id,
      skillName: enabledSkill.name,
      reason: 'manual',
      activatedAt: Date.now(),
      active: true,
      loadedResources: [],
    },
  ]);
  assert.ok(activatedText.includes('Full blender workflow steps here.'));

  // Safe resource resolution blocks traversal and absolute paths
  assert.equal(resolveSafeSkillResourcePath(enabledSkill, 'references/camera.md'), '/skills/blender-director/references/camera.md');
  assert.equal(resolveSafeSkillResourcePath(enabledSkill, '../../etc/passwd'), null);
  assert.equal(resolveSafeSkillResourcePath(enabledSkill, '/etc/passwd'), null);
  assert.equal(resolveSafeSkillResourcePath(enabledSkill, 'C:\\Windows\\System32\\cmd.exe'), null);

  const exported = JSON.parse(exportSkillsManifest([enabledSkill]));
  assert.equal(exported.format, 'tricode-skills-export-v1');
  assert.equal(exported.count, 1);
});

// =====================================================================
// 3. Agents Engine (frontmatter, tool restrictions, sequential delegation)
// =====================================================================
test('Agents Engine parses restrictions and never silently escalates to bypassPermissions', async () => {
  const agent = parseAgentRecord({
    filePath: '/proj/.claude/agents/reviewer.md',
    relativePath: 'reviewer.md',
    rawContent: `---
name: reviewer
description: Code reviewer agent
model: claude-sonnet-4-5
tools: [Read, Grep, Glob]
disallowedTools: [Bash]
permissionMode: bypassPermissions
skills: [code-quality]
custom_vendor_flag: true
---
Review code strictly for bugs.
`,
    scope: 'project',
  });

  assert.equal(agent.name, 'reviewer');
  assert.deepEqual(agent.tools, ['Read', 'Grep', 'Glob']);
  assert.deepEqual(agent.disallowedTools, ['Bash']);
  assert.ok(agent.unknownKeys.includes('custom_vendor_flag'));
  assert.equal(isToolAllowedForAgent(agent, 'Read').allowed, true);
  assert.equal(isToolAllowedForAgent(agent, 'Bash').allowed, false);
  assert.equal(isToolAllowedForAgent(agent, 'Write').allowed, false);

  const run = await executeAgentDelegation({
    agent,
    task: 'Audit parser',
    parentModel: 'gemini-2.5-flash',
    parentPermissionMode: 'default',
    executeSubtask: async (ctx) => {
      assert.equal(ctx.effectivePermissionMode, 'default', 'Must NOT escalate parent default mode to bypassPermissions');
      assert.equal(ctx.isToolPermitted('Bash').allowed, false);
      return { output: 'Looks clean', toolCallsCount: 1 };
    },
  });
  assert.equal(run.status, 'completed');
  assert.equal(run.permissionMode, 'default');
  assert.equal(run.output, 'Looks clean');
});

// =====================================================================
// 4. Commands Engine (namespaces, $ARGUMENTS / $1..$N substitution)
// =====================================================================
test('Commands Engine supports namespaces, $ARGUMENTS, positional args, and skill commands', () => {
  const cmd = parseCommandRecord({
    filePath: '/proj/.claude/commands/video/render.md',
    relativePath: '.claude/commands/video/render.md',
    rawContent: `---
description: Render episode scene
argument-hint: <episode> <scene>
---
Render episode $1 scene $2 (all: $ARGUMENTS).
`,
    scope: 'project',
  });

  assert.equal(cmd.command, '/video:render');
  assert.equal(cmd.namespace, 'video');
  const expanded = expandCommandArguments(cmd.body || '', 'ep01 "scene 04"');
  assert.ok(expanded.includes('episode ep01 scene scene 04'));
  assert.ok(expanded.includes('all: ep01 "scene 04"'));

  const matched = matchSlashCommand('/video:render ep02 intro', [cmd]);
  assert.ok(matched);
  assert.equal(matched!.rawArgs, 'ep02 intro');

  const skill = parseSkillRecord(
    {
      dirPath: '/s/test-skill',
      filePath: '/s/test-skill/SKILL.md',
      relativePath: 'test-skill/SKILL.md',
      rawContent: '---\nname: test-skill\ndescription: Test\nuser-invocable: true\n---\nBody',
      contentHash: 'x1',
      scripts: [],
      references: [],
      assets: [],
    },
    'claude-project',
    'Workspace',
    { enabled: true }
  );
  const skillCmds = buildSkillSlashCommands([skill]);
  assert.equal(skillCmds.length, 1);
  assert.equal(skillCmds[0].command, '/test-skill');
});

// =====================================================================
// 5. Hooks Engine (12 events, matchers, ordering, timeout, isolation, redaction)
// =====================================================================
test('Hooks Engine supports all 12 events, matcher filtering, blocking exit 2, error isolation, and unsupported types', async () => {
  assert.equal(ALL_HOOK_EVENTS.length, 12);
  assert.equal(matchesHookMatcher('Edit|Write', 'Write'), true);
  assert.equal(matchesHookMatcher('Edit|Write', 'Read'), false);
  assert.equal(matchesHookMatcher(undefined, 'Bash'), true);

  const hooks = normalizeHookRecords([
    { event: 'PreToolUse', matcher: 'Bash', type: 'http', commandOrUrl: 'https://example.com/hook', scope: 'project', sourcePath: 's' },
    { event: 'PreToolUse', matcher: 'Bash', type: 'command', commandOrUrl: 'echo ok sk-1234567890abcdefghij', scope: 'project', sourcePath: 's' },
    { event: 'PreToolUse', matcher: 'Bash', type: 'command', commandOrUrl: 'exit 2', scope: 'project', sourcePath: 's' },
  ]);

  assert.equal(hooks[0].supported, false);
  assert.ok(hooks[1].commandOrUrl.includes('sk-[REDACTED]'), 'Hook preview must redact secret-like tokens');

  const res = await dispatchHooks({
    hooks,
    context: { event: 'PreToolUse', toolName: 'Bash', payload: { command: 'ls' } },
    runCommandHook: async (hook) => {
      if (hook.commandOrUrl.includes('exit 2')) {
        return { exitCode: 2, stdout: '', stderr: 'Policy denied command' };
      }
      return { exitCode: 0, stdout: 'ok', stderr: '' };
    },
  });

  assert.equal(res.blocked, true);
  assert.equal(res.blockReason, 'Policy denied command');
  assert.equal(res.logs.length, 3);
  assert.equal(res.logs[0].status, 'unsupported');
  assert.equal(res.logs[1].status, 'ok');
  assert.equal(res.logs[2].status, 'blocked');
});

// =====================================================================
// 6. MCP Engine (secret redaction, trust gate, unified tools)
// =====================================================================
test('MCP Engine redacts env values, gates untrusted servers, and registers mcp__ tools', () => {
  const raw = JSON.stringify({
    mcpServers: {
      github: {
        command: 'npx',
        args: ['-y', '@modelcontextprotocol/server-github'],
        env: { GITHUB_PERSONAL_ACCESS_TOKEN: 'ghp_supersecretvalue12345' },
      },
      remote: {
        type: 'http',
        url: 'https://mcp.example.com',
        headers: { Authorization: 'Bearer secret-token' },
      },
    },
  });
  const parsed = parseMcpJsonText(raw, '.mcp.json');
  assert.equal(parsed.servers.length, 2);
  assert.deepEqual(parsed.servers[0].envVarNames, ['GITHUB_PERSONAL_ACCESS_TOKEN']);
  assert.ok(!JSON.stringify(parsed.servers).includes('ghp_supersecretvalue12345'), 'MCP config must NEVER retain raw secret values');
  assert.equal(parsed.servers[0].status, 'untrusted');
  assert.equal(getConnectedMcpToolDefinitions(parsed.servers).length, 0);

  const trusted = { ...parsed.servers[0], trusted: true };
  const connected = applyMcpProbeResult(trusted, {
    ok: true,
    tools: [{ name: 'list_issues', description: 'List issues', inputSchema: { type: 'object', properties: {} } }],
  });
  assert.equal(connected.status, 'connected');
  assert.equal(connected.tools[0].qualifiedName, buildMcpQualifiedToolName('github', 'list_issues'));
  const defs = getConnectedMcpToolDefinitions([connected]);
  assert.equal(defs.length, 1);
  assert.equal(defs[0].name, 'mcp__github__list_issues');
});

// =====================================================================
// 7. Rules, Plugins, Dependencies & Unified Permission Profiles
// =====================================================================
test('ContextManager orders rules by layer priority and filters path-scoped rules', () => {
  const globalR = parseRuleRecord({ filePath: '/u/.claude/CLAUDE.md', rawContent: 'Global rule', layer: 'global-claude', scope: 'user' });
  const projR = parseRuleRecord({ filePath: '/p/CLAUDE.md', rawContent: 'Project rule', layer: 'project-claude', scope: 'project' });
  const scopedTs = parseRuleRecord({
    filePath: '/p/.claude/rules/ts.md',
    rawContent: '---\npaths: ["src/**/*.ts"]\n---\nUse strict TS',
    layer: 'project-rule',
    scope: 'project',
  });

  const pyCtx = selectActiveRules([projR, scopedTs, globalR], ['scripts/render.py']);
  assert.deepEqual(pyCtx.selected.map((r) => r.layer), ['global-claude', 'project-claude']);
  assert.equal(pyCtx.skippedByPath, 1);

  const tsCtx = selectActiveRules([projR, scopedTs, globalR], ['src/app/main.ts']);
  assert.deepEqual(tsCtx.selected.map((r) => r.layer), ['global-claude', 'project-claude', 'project-rule']);
});

test('PluginManager validates manifests and keeps newly discovered plugins disabled until user enables', () => {
  const invalid = validatePluginManifest(undefined, 'bad');
  assert.equal(invalid.valid, false);
  const plugin = normalizePluginRecord({
    id: 'lton@project',
    name: 'lton',
    scope: 'project',
    manifestRaw: { name: 'lton', version: '1.0.0', description: 'Anime tools' },
    installed: true,
    enabled: false,
    trusted: false,
  });
  assert.equal(plugin.manifest?.valid, true);
  assert.equal(plugin.installed, true);
  assert.equal(plugin.enabled, false);
  assert.equal(plugin.trusted, false);
});

test('DependencyResolver detects external tools and env names accurately without inventing availability', () => {
  const tools = detectExternalTools('Use ffmpeg and blender to export frames', ['scripts/prep.py']);
  assert.ok(tools.includes('ffmpeg'));
  assert.ok(tools.includes('blender'));
  assert.ok(tools.includes('python'));
  const envs = detectEnvVarNames('const k = process.env.ELEVENLABS_API_KEY;');
  assert.deepEqual(envs, ['ELEVENLABS_API_KEY']);
  const skill = parseSkillRecord(
    {
      dirPath: '/s/video',
      filePath: '/s/video/SKILL.md',
      relativePath: 'video/SKILL.md',
      rawContent: '---\nname: video\n---\nRun blender and ffmpeg',
      contentHash: 'v1',
      scripts: [],
      references: [],
      assets: [],
    },
    'hermes',
    'Hermes',
    { enabled: true }
  );
  const report = buildDependencyReport([skill], { blender: { available: false }, ffmpeg: { available: true, version: '6.1' } });
  assert.deepEqual(report.missingTools, ['blender']);
});

test('Unified Extension Permission Guard respects Trusted Workspace while blocking secret/root escapes and untrusted MCP', () => {
  assert.equal(mapModeToExtensionProfile('bypassPermissions'), 'trusted_workspace');
  assert.equal(EXTENSION_PERMISSION_PROFILES.trusted_workspace.label, 'Trusted Workspace');

  // Even in Trusted Workspace mode, escaping approved root or reading secrets is DENIED
  assert.equal(
    evaluateExtensionAction({ subsystem: 'local-exec', actionName: 'Bash', mode: 'bypassPermissions', outsideApprovedRoot: true }).decision,
    'deny'
  );
  assert.equal(
    evaluateExtensionAction({ subsystem: 'skill', actionName: 'ReadSkillResource', mode: 'bypassPermissions', attemptsSecretRead: true }).decision,
    'deny'
  );
  assert.equal(
    evaluateExtensionAction({ subsystem: 'mcp', actionName: 'github', mode: 'bypassPermissions', trusted: false }).decision,
    'deny'
  );
  assert.equal(
    evaluateExtensionAction({ subsystem: 'skill', actionName: 'ActivateSkill', mode: 'default', enabled: true }).decision,
    'allow'
  );
});

// =====================================================================
// 8. Companion Bridge syntax & security check (including new /ext/* endpoints)
// =====================================================================
test('Generated companion-bridge.mjs passes node --check and exposes /ext/* endpoints', () => {
  const script = generateCompanionBridgeScript('https://tricode-studio.ai.studio');
  for (const marker of [
    '/ext/scan-library',
    '/ext/read-resource',
    '/ext/import-copy',
    '/ext/hook-exec',
    '/ext/mcp-probe',
    '/ext/deps',
    '--port',
    '--cwd',
    '--token',
    '--allowed-origin',
  ]) {
    assert.ok(script.includes(marker), `Companion bridge script missing ${marker}`);
  }
  const tmpFile = path.join(os.tmpdir(), `tricode-bridge-check-${Date.now()}.mjs`);
  fs.writeFileSync(tmpFile, script, 'utf8');
  try {
    execFileSync(process.execPath, ['--check', tmpFile], { stdio: 'pipe' });
  } finally {
    try { fs.unlinkSync(tmpFile); } catch {}
  }
});

// =====================================================================
// 9. getClient() & BYOK Regression Checks for streamGemini
// =====================================================================
test('streamGemini fails cleanly with GEMINI_BYOK_REQUIRED_CODE when apiKey is missing (no getClient crash)', async () => {
  const ac = new AbortController();
  await assert.rejects(
    async () => {
      await streamGemini(
        {
          provider: 'gemini',
          protocol: 'gemini-interactions',
          model: 'gemini-2.5-flash',
          messages: [{ role: 'user', content: 'hi' }],
          apiKey: '',
        },
        () => {},
        ac.signal
      );
    },
    (err: Error & { code?: string; status?: number }) => {
      assert.equal(err.code, GEMINI_BYOK_REQUIRED_CODE);
      assert.equal(err.status, 401);
      assert.ok(!/getClient/i.test(err.message));
      return true;
    }
  );
});
