import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  activatePluginInRuntime,
  buildPluginExportManifest,
  buildUnifiedOrchestratorContext,
  computePluginStableId,
  deactivatePluginInRuntime,
  executeUnifiedMcpTool,
  getUnifiedReadinessSummary,
  getUnifiedRuntimeSnapshot,
  listUnifiedMcpTools,
  mergeAndDeduplicatePlugins,
  normalizeMcpServerConfig,
  normalizePluginRecord,
  parseMarketplaceManifestJson,
  parsePluginManifestJson,
  parseSkillRecord,
  resetUnifiedRuntimeForTests,
  setPluginEnabledInRuntime,
  setPluginTrustInRuntime,
  syncFromExtensionsPane,
  validatePluginArchiveEntries,
  validatePluginManifest,
  validatePluginRecord,
} from '../src/lib/extensions/index.js';
import { evaluateExtensionAction } from '../src/lib/permissions.js';
import type { PluginComponentBundle } from '../src/shared/types.js';

describe('Phase 7 — Native Plugin Compatibility & Unified Plugin Runtime', () => {
  beforeEach(() => {
    resetUnifiedRuntimeForTests();
  });

  it('1. validates plugin.json manifests, preserves unknown fields, flags unsupported features, and redacts secrets', () => {
    const valid = validatePluginManifest(
      {
        name: 'omega-kit',
        version: '2.1.0',
        description: 'Demo plugin',
        author: { name: 'Jane Dev', email: 'jane@example.com' },
        repository: { type: 'git', url: 'https://github.com/example/omega-kit' },
        license: 'MIT',
        keywords: ['ci', 'lint'],
        dependencies: ['git', 'node'],
        skills: ['./skills/a'],
        commands: ['./commands/c.md'],
        agents: ['./agents/ag.md'],
        hooks: ['./hooks/hooks.json'],
        mcpServers: ['./.mcp.json'],
        lspServers: { ts: { command: 'typescript-language-server' } },
        outputStyles: ['./styles/compact.md'],
        customVendorMeta: { tier: 'pro', note: 'keep-me' },
        apiKey: 'sk-1234567890abcdefghijklmnop',
      },
      'fallback'
    );

    assert.equal(valid.valid, true);
    assert.equal(valid.name, 'omega-kit');
    assert.equal(valid.author, 'Jane Dev <jane@example.com>');
    assert.equal(valid.repository, 'https://github.com/example/omega-kit');
    assert.equal(valid.license, 'MIT');
    assert.deepEqual(valid.dependencies, ['git', 'node']);
    assert.equal(valid.unsupportedFeatures?.length, 2);
    assert.equal((valid.unknownKeys?.customVendorMeta as Record<string, unknown>)?.note, 'keep-me');
    assert.equal(valid.raw.apiKey, '[REDACTED]');
    assert.equal(valid.unknownKeys?.apiKey, '[REDACTED]');

    const invalid = validatePluginManifest({ version: 123, description: ['bad'] }, 'missing-name');
    assert.equal(invalid.valid, false);
    assert.ok(invalid.validationErrors.length >= 3);
  });

  it('2. parses .claude-plugin/marketplace.json with source classification, traversal warnings, and secret redaction', () => {
    const raw = JSON.stringify({
      name: 'team-market',
      owner: { name: 'Platform', email: 'plat@example.com' },
      metadata: { description: 'Internal catalog', version: '1.2.0', pluginRoot: './plugins' },
      extraTop: 'keep-top',
      token: 'ghp_1234567890abcdefghij1234567890',
      plugins: [
        { name: 'local-safe', source: './plugins/local-safe', description: 'Safe local' },
        { name: 'local-unsafe', source: '../escape/evil', description: 'Traversal attempt' },
        { name: 'gh-plugin', source: 'org/repo-plugin' },
        { name: 'npm-plugin', source: { source: 'npm', package: '@org/plug' } },
        { name: 'git-plugin', source: { source: 'url', url: 'https://github.com/org/p.git' } },
        { name: 'mystery', source: { source: 'carrier-pigeon' } },
      ],
    });

    const res = parseMarketplaceManifestJson(raw, { sourcePath: '/tmp/marketplace.json' });
    assert.ok(res.marketplace);
    assert.equal(res.errors.length, 0);
    assert.equal(res.marketplace.plugins.length, 6);
    assert.equal(res.marketplace.unknownKeys?.extraTop, 'keep-top');
    assert.equal(res.marketplace.unknownKeys?.token, '[REDACTED]');

    const byName = new Map(res.marketplace.plugins.map((p) => [p.name, p]));
    assert.equal(byName.get('local-safe')?.sourceKind, 'local-path');
    assert.equal(byName.get('local-safe')?.compatStatus, 'compatible');
    assert.equal(byName.get('local-unsafe')?.compatStatus, 'partial');
    assert.ok(byName.get('local-unsafe')?.warnings.some((w) => /traversal/i.test(w)));
    assert.equal(byName.get('gh-plugin')?.sourceKind, 'github');
    assert.equal(byName.get('npm-plugin')?.sourceKind, 'npm');
    assert.equal(byName.get('git-plugin')?.sourceKind, 'git-url');
    assert.equal(byName.get('mystery')?.sourceKind, 'unknown');
    assert.equal(byName.get('mystery')?.compatStatus, 'unsupported');
  });

  it('3. enforces stable identity dedup, scope precedence, and conflict warnings for same-name plugins', () => {
    const sharedId = computePluginStableId('shared-plug', 'project', '/ws/a');
    const otherId = computePluginStableId('shared-plug', 'user', '/home/u/.claude/plugins/shared-plug');
    const pLow = normalizePluginRecord({
      id: sharedId,
      name: 'shared-plug',
      scope: 'marketplace',
      source: '/ws/a',
      manifestRaw: { name: 'shared-plug', version: '1.0.0' },
    });
    const pHigh = normalizePluginRecord({
      id: sharedId,
      name: 'shared-plug',
      scope: 'local',
      source: '/ws/a',
      manifestRaw: { name: 'shared-plug', version: '1.1.0' },
    });
    const pOther = normalizePluginRecord({
      id: otherId,
      name: 'shared-plug',
      scope: 'user',
      source: '/home/u/.claude/plugins/shared-plug',
      manifestRaw: { name: 'shared-plug', version: '2.0.0' },
    });

    const merged = mergeAndDeduplicatePlugins([pLow, pHigh, pOther], {
      trustedPluginIds: [],
      enabledPluginIds: [sharedId],
      activePluginIds: [sharedId], // must NOT activate while untrusted!
    });

    assert.equal(merged.length, 2, 'Same ID deduplicates; distinct IDs stay separate');
    const winner = merged.find((m) => m.id === sharedId)!;
    assert.equal(winner.scope, 'local');
    assert.equal(winner.version, '1.1.0');
    assert.equal(winner.active, false, 'Untrusted plugin must never auto-activate');
    assert.equal(winner.lifecycleStatus, 'untrusted');
    assert.ok(winner.conflictWarning);
    assert.ok(merged.find((m) => m.id === otherId)?.conflictWarning);
  });

  it('4. blocks unsafe zip archive paths, symlinks, and zip-bomb limits', () => {
    assert.equal(validatePluginArchiveEntries([{ name: '.claude-plugin/plugin.json', size: 120 }]).ok, true);
    assert.equal(validatePluginArchiveEntries([]).ok, false);
    assert.equal(validatePluginArchiveEntries([{ name: '../evil.sh', size: 10 }]).ok, false);
    assert.equal(validatePluginArchiveEntries([{ name: '/etc/passwd', size: 10 }]).ok, false);
    assert.equal(validatePluginArchiveEntries([{ name: 'C:\\Windows\\System32\\x.dll', size: 10 }]).ok, false);
    assert.equal(validatePluginArchiveEntries([{ name: 'a\0b.txt', size: 10 }]).ok, false);
    assert.equal(validatePluginArchiveEntries([{ name: 'link', size: 10, isSymlink: true }]).ok, false);
    assert.equal(validatePluginArchiveEntries([{ name: 'big.bin', size: 3 * 1024 * 1024 }]).ok, false);
    assert.equal(
      validatePluginArchiveEntries(
        Array.from({ length: 405 }, (_, i) => ({ name: `f_${i}.txt`, size: 10 }))
      ).ok,
      false
    );
  });

  it('5. gates plugin activation in shared permission evaluator & checks dependencies', () => {
    const denied = evaluateExtensionAction({
      subsystem: 'plugin',
      actionName: 'alpha',
      mode: 'bypassPermissions',
      enabled: true,
      trusted: false,
    });
    assert.equal(denied.decision, 'deny');

    const bad = normalizePluginRecord({
      id: 'plg_bad',
      name: 'bad-path',
      scope: 'custom',
      path: '/ok/../escape',
      manifestRaw: { name: 'bad-path', dependencies: ['missingbin', 'node'] },
    });
    const val = validatePluginRecord(bad, {
      binaryStatuses: {
        missingbin: { available: false },
        node: { available: true, version: '20.0.0' },
      },
    });
    assert.equal(val.valid, false);
    assert.equal(val.compatStatus, 'invalid');
    assert.equal(val.dependencyStatus.missingbin, 'missing');
    assert.equal(val.dependencyStatus.node, 'ok');
  });

  it('6. runs full plugin lifecycle with idempotency, untrusted hooks/MCP invariant, cross-mode parity & sanitized export', () => {
    const bundleJson = JSON.stringify({
      manifest: {
        name: 'suite-pro',
        version: '1.0.0',
        description: 'Full suite bundle',
        customFlag: 'preserved',
        secretToken: 'sk-supersecretvalue1234567890',
      },
      skills: [
        {
          name: 'suite-lint',
          relativePath: 'skills/suite-lint/SKILL.md',
          rawContent: '---\nname: suite-lint\ndescription: Runs suite lint checks\n---\n\nAlways verify lint rules.',
        },
      ],
      commands: [
        {
          name: 'suite-check',
          relativePath: 'commands/suite-check.md',
          rawContent: '---\ndescription: Execute suite check\n---\n\nRun checks now.',
        },
      ],
      agents: [
        {
          name: 'suite-reviewer',
          relativePath: 'agents/suite-reviewer.md',
          rawContent: '---\nname: suite-reviewer\ndescription: Reviews suite changes\ntools: Read, Grep\n---\n\nBe thorough.',
        },
      ],
      hooks: {
        hooks: {
          PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'echo ok' }] }],
        },
      },
      mcpServers: {
        'suite-docs': {
          type: 'http',
          url: 'https://docs.example.com/mcp',
          headers: { Authorization: 'Bearer sk-should-redact-9876543210' },
        },
      },
    });

    const parsed = parsePluginManifestJson(bundleJson, { scope: 'project', source: 'bundle:suite-pro' });
    assert.ok(parsed.plugin);
    const plugin = parsed.plugin;
    assert.equal(plugin.trusted, false);
    assert.equal(plugin.enabled, false);
    assert.equal(plugin.active, false);

    // Seed an unrelated skill so we prove deactivation never touches it
    const unrelatedSkill = {
      ...parseSkillRecord(
        {
          dirPath: '/skills/unrelated',
          filePath: '/skills/unrelated/SKILL.md',
          relativePath: 'unrelated/SKILL.md',
          rawContent: '---\nname: unrelated-skill\ndescription: Must survive plugin lifecycle\n---\n\nkeep',
          contentHash: 'unrelated_hash_1',
          scripts: [],
          references: [],
          assets: [],
        },
        'custom',
        'Custom test',
        { enabled: true }
      ),
      id: 'sk_unrelated',
    };

    syncFromExtensionsPane({
      skills: [unrelatedSkill],
      agents: [],
      commands: [],
      hooks: [],
      mcpServers: [],
      plugins: [plugin],
      rules: [],
    });

    // Cannot activate untrusted plugin
    const blocked = activatePluginInRuntime(plugin.id, 'terminal', false);
    assert.equal(blocked.ok, false);

    // Trust -> Enable -> Activate
    setPluginTrustInRuntime(plugin.id, true, 'terminal', false);
    setPluginEnabledInRuntime(plugin.id, true, 'auto-cli', false);
    const act1 = activatePluginInRuntime(plugin.id, 'terminal', false);
    assert.equal(act1.ok, true);

    const snap1 = getUnifiedRuntimeSnapshot();
    assert.equal(snap1.skills.length, 2, '1 unrelated + 1 plugin skill');
    assert.equal(snap1.commands.filter((c) => c.pluginName === 'suite-pro').length, 1);
    assert.equal(snap1.agents.filter((a) => a.pluginName === 'suite-pro').length, 1);
    assert.equal(snap1.hooks.filter((h) => h.pluginName === 'suite-pro').length, 1);
    assert.equal(snap1.mcpServers.length, 1);
    // CRITICAL SECURITY INVARIANT: plugin hooks and MCP servers MUST stay untrusted!
    assert.equal(snap1.hooks[0].trusted, false);
    assert.equal(snap1.mcpServers[0].trusted, false);
    assert.equal(snap1.mcpServers[0].status, 'untrusted');
    assert.equal(getUnifiedReadinessSummary(snap1).pluginsActive, 1);

    // Repeat activation must be idempotent (no duplicate components)
    const act2 = activatePluginInRuntime(plugin.id, 'auto-cli', false);
    assert.equal(act2.ok, true);
    const snap2 = getUnifiedRuntimeSnapshot();
    assert.equal(snap2.skills.length, 2);
    assert.equal(snap2.commands.filter((c) => c.pluginName === 'suite-pro').length, 1);
    assert.equal(snap2.agents.filter((a) => a.pluginName === 'suite-pro').length, 1);
    assert.equal(snap2.hooks.filter((h) => h.pluginName === 'suite-pro').length, 1);
    assert.equal(snap2.mcpServers.length, 1);

    // Cross-mode parity: Automatic CLI orchestrator context reflects active plugin + components
    const ctx = buildUnifiedOrchestratorContext({ goal: 'run suite lint checks' });
    assert.ok(ctx.contextText.includes('suite-pro'));
    assert.ok(ctx.availableAgentNames.includes('suite-reviewer'));
    assert.equal(ctx.readiness.pluginsActive, 1);
    assert.equal(ctx.readiness.pluginsTotal, 1);

    // History records plugin lifecycle events cleanly
    assert.ok(snap2.executionHistory.some((h) => h.kind === 'plugin' && h.origin === 'terminal'));
    assert.ok(snap2.executionHistory.some((h) => h.kind === 'plugin' && h.origin === 'auto-cli'));

    // Sanitized export keeps unknown keys & redacts secrets
    const exported = JSON.parse(buildPluginExportManifest(plugin)) as Record<string, unknown>;
    assert.equal(exported.customFlag, 'preserved');
    assert.equal(exported.secretToken, '[REDACTED]');
    assert.ok(!JSON.stringify(exported).includes('sk-supersecret'));

    // Deactivate removes plgcmp_* items while preserving unrelated skill
    deactivatePluginInRuntime(plugin.id, 'terminal', false);
    const snap3 = getUnifiedRuntimeSnapshot();
    assert.equal(snap3.skills.length, 1);
    assert.equal(snap3.skills[0].id, 'sk_unrelated');
    assert.equal(snap3.commands.filter((c) => c.pluginName === 'suite-pro').length, 0);
    assert.equal(snap3.agents.filter((a) => a.pluginName === 'suite-pro').length, 0);
    assert.equal(snap3.hooks.filter((h) => h.pluginName === 'suite-pro').length, 0);
    assert.equal(snap3.mcpServers.length, 0);
    assert.equal(getUnifiedReadinessSummary(snap3).pluginsActive, 0);

    // Revoking trust automatically deactivates an active plugin
    activatePluginInRuntime(plugin.id, 'terminal', false);
    assert.equal(getUnifiedReadinessSummary().pluginsActive, 1);
    setPluginTrustInRuntime(plugin.id, false, 'terminal', false);
    assert.equal(getUnifiedReadinessSummary().pluginsActive, 0);
    assert.equal(getUnifiedRuntimeSnapshot().skills.length, 1);
  });

  it('7. Phase 6 MCP live-sync verification: connected server reports MCP: 1/1 identically across Terminal and Automatic CLI', async () => {
    const baseServer = normalizeMcpServerConfig({
      name: 'docs',
      transport: 'http',
      url: 'https://docs.example.com/mcp',
      source: 'test:.mcp.json',
      scope: 'project',
      enabled: true,
      trusted: true,
    });
    const server = {
      ...baseServer,
      status: 'connected' as const,
      trusted: true,
      enabled: true,
      tools: [
        {
          qualifiedName: 'mcp__docs__search',
          serverId: baseServer.id,
          serverName: 'docs',
          name: 'search',
          description: 'Search documentation',
          inputSchema: { type: 'object', properties: { q: { type: 'string' } } },
          readOnly: true,
        },
      ],
    };

    syncFromExtensionsPane({
      skills: [],
      agents: [],
      commands: [],
      hooks: [],
      mcpServers: [server],
      trustedMcpIds: [server.id],
      disabledMcpIds: [],
      rules: [],
    });

    const readiness = getUnifiedReadinessSummary();
    assert.equal(readiness.mcpConnected, 1);
    assert.equal(readiness.mcpTotal, 1);
    assert.equal(listUnifiedMcpTools().length, 1);

    const ctx = buildUnifiedOrchestratorContext({ goal: 'search docs' });
    assert.equal(ctx.readiness.mcpConnected, 1);
    assert.equal(ctx.readiness.mcpTotal, 1);

    const fakeTransport = {
      callTool: async (_s: unknown, tool: string, args: Record<string, unknown>) => ({
        ok: true,
        content: [{ type: 'text', text: `hit:${tool}:${String(args.q || '')}` }],
      }),
    };
    const rTerm = await executeUnifiedMcpTool({
      origin: 'terminal',
      qualifiedToolName: 'mcp__docs__search',
      args: { q: 'plugins' },
      permissionMode: 'bypassPermissions',
      persistToStorage: false,
      transport: fakeTransport,
    });
    const rAuto = await executeUnifiedMcpTool({
      origin: 'auto-cli',
      qualifiedToolName: 'mcp__docs__search',
      args: { q: 'hooks' },
      permissionMode: 'bypassPermissions',
      persistToStorage: false,
      transport: fakeTransport,
    });

    assert.equal(rTerm.ok, true);
    assert.equal(rTerm.output, 'hit:search:plugins');
    assert.equal(rAuto.ok, true);
    assert.equal(rAuto.output, 'hit:search:hooks');
    assert.equal(getUnifiedRuntimeSnapshot().mcpLogs.length, 2);
  });

  it('8. temp-directory fixture integration test (NOT Windows user folders): loads real plugin & marketplace files from disk', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-phase7-'));
    try {
      const pluginDir = path.join(tmpRoot, 'my-disk-plugin');
      fs.mkdirSync(path.join(pluginDir, '.claude-plugin'), { recursive: true });
      fs.mkdirSync(path.join(pluginDir, 'skills', 'disk-skill'), { recursive: true });
      fs.mkdirSync(path.join(pluginDir, 'commands'), { recursive: true });
      fs.mkdirSync(path.join(pluginDir, 'agents'), { recursive: true });
      fs.mkdirSync(path.join(pluginDir, 'hooks'), { recursive: true });

      const manifestRaw = JSON.parse(
        fs.readFileSync(
          (() => {
            const p = path.join(pluginDir, '.claude-plugin', 'plugin.json');
            fs.writeFileSync(p, JSON.stringify({ name: 'disk-plugin', version: '0.4.0', description: 'Loaded from temp fixture' }));
            return p;
          })(),
          'utf8'
        )
      ) as Record<string, unknown>;

      const skillPath = path.join(pluginDir, 'skills', 'disk-skill', 'SKILL.md');
      fs.writeFileSync(skillPath, '---\nname: disk-skill\ndescription: Disk fixture skill\n---\n\nFollow disk fixture rules.');
      const cmdPath = path.join(pluginDir, 'commands', 'hello.md');
      fs.writeFileSync(cmdPath, '---\ndescription: Disk command\n---\n\nSay hello.');
      const agPath = path.join(pluginDir, 'agents', 'helper.md');
      fs.writeFileSync(agPath, '---\nname: helper\ndescription: Disk helper\n---\n\nAssist cleanly.');
      const hooksPath = path.join(pluginDir, 'hooks', 'hooks.json');
      fs.writeFileSync(hooksPath, JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Write', hooks: [{ type: 'command', command: 'echo done' }] }] } }));
      const mcpPath = path.join(pluginDir, '.mcp.json');
      fs.writeFileSync(mcpPath, JSON.stringify({ mcpServers: { fixture: { type: 'http', url: 'https://fixture.example.com/mcp' } } }));

      const mktPath = path.join(tmpRoot, 'marketplace.json');
      fs.writeFileSync(mktPath, JSON.stringify({ name: 'tmp-market', plugins: [{ name: 'disk-plugin', source: './my-disk-plugin' }] }));

      const bundle: PluginComponentBundle = {
        skills: [{ name: 'disk-skill', relativePath: 'skills/disk-skill/SKILL.md', filePath: skillPath, rawContent: fs.readFileSync(skillPath, 'utf8') }],
        commands: [{ name: 'hello', relativePath: 'commands/hello.md', filePath: cmdPath, rawContent: fs.readFileSync(cmdPath, 'utf8') }],
        agents: [{ name: 'helper', relativePath: 'agents/helper.md', filePath: agPath, rawContent: fs.readFileSync(agPath, 'utf8') }],
        hooksJson: JSON.parse(fs.readFileSync(hooksPath, 'utf8')) as Record<string, unknown>,
        mcpJson: JSON.parse(fs.readFileSync(mcpPath, 'utf8')) as Record<string, unknown>,
      };

      const mkt = parseMarketplaceManifestJson(fs.readFileSync(mktPath, 'utf8'), { sourcePath: mktPath });
      assert.ok(mkt.marketplace);
      assert.equal(mkt.marketplace.plugins[0].name, 'disk-plugin');

      const record = normalizePluginRecord({
        id: computePluginStableId('disk-plugin', 'project', pluginDir),
        name: 'disk-plugin',
        scope: 'project',
        path: pluginDir,
        source: pluginDir,
        sourceType: 'local-dir',
        manifestRaw,
        bundle,
      });

      syncFromExtensionsPane({
        skills: [],
        agents: [],
        commands: [],
        hooks: [],
        mcpServers: [],
        plugins: [record],
        marketplaces: [mkt.marketplace],
        rules: [],
      });

      assert.equal(getUnifiedReadinessSummary().pluginsActive, 0);
      setPluginTrustInRuntime(record.id, true, 'terminal', false);
      setPluginEnabledInRuntime(record.id, true, 'terminal', false);
      assert.equal(activatePluginInRuntime(record.id, 'terminal', false).ok, true);

      const snap = getUnifiedRuntimeSnapshot();
      assert.equal(snap.skills.length, 1);
      assert.equal(snap.commands.filter((c) => c.pluginName === 'disk-plugin').length, 1);
      assert.equal(snap.agents.filter((a) => a.pluginName === 'disk-plugin').length, 1);
      assert.equal(snap.hooks.filter((h) => h.pluginName === 'disk-plugin').length, 1);
      assert.equal(snap.mcpServers.length, 1);
      assert.equal(snap.hooks[0].trusted, false);
      assert.equal(snap.mcpServers[0].trusted, false);
      assert.equal(snap.marketplaces.length, 1);
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
