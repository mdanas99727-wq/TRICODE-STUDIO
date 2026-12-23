import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, ChildProcess } from 'node:child_process';

import { generateCompanionBridgeScript } from '../src/lib/companionTemplate.js';
import {
  buildCompactSkillCatalogPrompt,
  computeSkillDiscoveryStats,
  computeSkillReadiness,
  detectBrokenResourceReferences,
  exportReconciliationReport,
  exportSkillsManifest,
  markDuplicateSkills,
  matchSkillsForPrompt,
  normalizeAuditPath,
  parseAuditInventoryText,
  parseSkillRecord,
  reconcileSkillsWithAudit,
  resolveSafeSkillResourcePath,
} from '../src/lib/extensions/index.js';
import {
  evaluateExtensionAction,
} from '../src/lib/permissions.js';
import type { ExtLibraryScanResult, ScannedSkillFilePayload, SkillRecord } from '../src/shared/types.js';

const BRIDGE_TOKEN = 'test-bridge-token-phase2-abc123456';
const ALLOWED_ORIGIN = 'https://tricode-test.local';

let tmpBase = '';
let workspaceDir = '';
let hermesDir = '';
let claudeDir = '';
let copyDestDir = '';
let outsideDir = '';
let scriptPath = '';
let bridgePort = 0;
let bridgeBaseUrl = '';
let bridgeProc: ChildProcess | null = null;

function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => {
        if (addr && typeof addr === 'object') resolve(addr.port);
        else reject(new Error('Could not bind ephemeral port'));
      });
    });
    srv.on('error', reject);
  });
}

async function waitForBridge(url: string, token: string, timeoutMs = 8000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/health`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Companion Bridge did not become ready at ${url} within ${timeoutMs}ms`);
}

async function bridgePost<T = Record<string, unknown>>(
  endpoint: string,
  body: Record<string, unknown>,
  opts?: { token?: string; origin?: string }
): Promise<{ status: number; data: T }> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const tok = opts && 'token' in opts ? opts.token : BRIDGE_TOKEN;
  if (tok) headers.Authorization = `Bearer ${tok}`;
  if (opts?.origin !== undefined) headers.Origin = opts.origin;
  const res = await fetch(`${bridgeBaseUrl}${endpoint}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const data = (await res.json().catch(() => ({}))) as T;
  return { status: res.status, data };
}

before(async () => {
  tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'tricode-phase2-'));
  workspaceDir = path.join(tmpBase, 'workspace');
  hermesDir = path.join(tmpBase, 'hermes', 'skills');
  claudeDir = path.join(tmpBase, 'global-claude');
  copyDestDir = path.join(workspaceDir, '.claude', 'skills');
  outsideDir = path.join(tmpBase, 'outside-secret');

  fs.mkdirSync(workspaceDir, { recursive: true });
  fs.mkdirSync(copyDestDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  writeFile(path.join(outsideDir, 'secret.txt'), 'TOP_SECRET_DO_NOT_READ');

  // --- Hermes fixture: nested skill dirs + multi-SKILL.md + companion files + broken ref + duplicate + invalid ---
  const videoSkillContent = `---
name: anime-video-editor
description: Cuts anime clips with ffmpeg and Python helper scripts.
allowed-tools: [Read, Bash]
tags: [video, ffmpeg]
---

# Anime Video Editor

Run scripts/cut.py with ffmpeg and reference references/timing.md.
Also check scripts/missing_helper.py and references/missing_guide.md which do not exist.
Requires API key env var FFMPEG_CLOUD_API_KEY (name only).
`;
  writeFile(path.join(hermesDir, 'video', 'anime-editor', 'SKILL.md'), videoSkillContent);
  writeFile(path.join(hermesDir, 'video', 'anime-editor', 'scripts', 'cut.py'), 'print("ok")\n');
  writeFile(path.join(hermesDir, 'video', 'anime-editor', 'references', 'timing.md'), '# Timing\n');
  writeFile(path.join(hermesDir, 'video', 'anime-editor', 'assets', 'lut.txt'), 'lut\n');

  // Nested sub-skill inside anime-editor (multi-SKILL.md within same parent tree!)
  const nestedSubSkill = `---
name: anime-subtitle-sync
description: Aligns ASS subtitles to audio using whisper.
---

# Subtitle Sync

Align subtitles cleanly.
`;
  writeFile(path.join(hermesDir, 'video', 'anime-editor', 'sub-skills', 'subtitle-sync', 'SKILL.md'), nestedSubSkill);

  // Exact duplicate content in another folder
  writeFile(path.join(hermesDir, 'archive', 'anime-editor-copy', 'SKILL.md'), videoSkillContent);

  // Skill with NO YAML frontmatter
  writeFile(
    path.join(hermesDir, 'plain-no-frontmatter', 'SKILL.md'),
    '# Plain Helper Skill\n\nA skill markdown file without YAML frontmatter.\n'
  );

  // Skill with malformed YAML frontmatter
  writeFile(
    path.join(hermesDir, 'malformed-yaml', 'SKILL.md'),
    '---\nname: broken-skill\n: [unterminated\n---\n\n# Broken\n'
  );

  // Deeply nested skill (depth 5)
  writeFile(
    path.join(hermesDir, 'a', 'b', 'c', 'd', 'deep-skill', 'SKILL.md'),
    '---\nname: deep-nested-skill\ndescription: Found via recursive deep scan.\n---\n\n# Deep\n'
  );

  // Symlink escaping the library root (must be skipped safely)
  try {
    fs.symlinkSync(outsideDir, path.join(hermesDir, 'escaped-symlink-dir'), 'dir');
  } catch {
    // Ignore on filesystems that disallow symlinks
  }

  // Global Claude fixture
  writeFile(
    path.join(claudeDir, 'skills', 'code-reviewer', 'SKILL.md'),
    '---\nname: code-reviewer\ndescription: Reviews TypeScript diffs for bugs and security issues.\n---\n\n# Code Reviewer\n'
  );

  // Write generated companion-bridge.mjs and spawn the real HTTP server
  scriptPath = path.join(tmpBase, 'companion-bridge.mjs');
  fs.writeFileSync(scriptPath, generateCompanionBridgeScript(ALLOWED_ORIGIN), 'utf8');

  bridgePort = await getFreePort();
  bridgeBaseUrl = `http://127.0.0.1:${bridgePort}`;

  bridgeProc = spawn(
    process.execPath,
    [
      scriptPath,
      '--port',
      String(bridgePort),
      '--cwd',
      workspaceDir,
      '--token',
      BRIDGE_TOKEN,
      '--allowed-origin',
      ALLOWED_ORIGIN,
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env },
    }
  );

  let stderrBuf = '';
  bridgeProc.stderr?.on('data', (d) => {
    stderrBuf += d.toString();
  });

  try {
    await waitForBridge(bridgeBaseUrl, BRIDGE_TOKEN);
  } catch (err) {
    throw new Error(`${err instanceof Error ? err.message : String(err)}\nBridge stderr:\n${stderrBuf}`);
  }
});

after(async () => {
  if (bridgeProc && !bridgeProc.killed) {
    bridgeProc.kill('SIGTERM');
    await new Promise((r) => {
      bridgeProc?.once('exit', () => r(undefined));
      setTimeout(r, 1500);
    });
  }
  if (tmpBase && fs.existsSync(tmpBase)) {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

// 1. Bridge auth & origin enforcement (trailing slash normalized, bad token 401, bad origin 403)
test('1. Bridge enforces pairing auth (401), allowed origin (403), and trailing-slash origin normalization', async () => {
  const unauth = await fetch(`${bridgeBaseUrl}/health`);
  assert.equal(unauth.status, 401);

  const badTok = await fetch(`${bridgeBaseUrl}/health`, {
    headers: { Authorization: 'Bearer wrong-token' },
  });
  assert.equal(badTok.status, 401);

  const badOrigin = await fetch(`${bridgeBaseUrl}/health`, {
    headers: {
      Authorization: `Bearer ${BRIDGE_TOKEN}`,
      Origin: 'https://evil-attacker.example',
    },
  });
  assert.equal(badOrigin.status, 403);

  const okWithSlash = await fetch(`${bridgeBaseUrl}/health`, {
    headers: {
      Authorization: `Bearer ${BRIDGE_TOKEN}`,
      Origin: `${ALLOWED_ORIGIN}/`,
    },
  });
  assert.equal(okWithSlash.status, 200);
  const body = (await okWithSlash.json()) as { ok?: boolean; cwd?: string; approvedRoots?: string[] };
  assert.equal(body.ok, true);
  assert.ok(Array.isArray(body.approvedRoots));
});

// 2. /ext/validate-path checks exists, isDirectory, readable, blocked, approved, and supports approve: true
test('2. /ext/validate-path validates missing, file, blocked, and approves real Hermes & Claude directories', async () => {
  const missing = await bridgePost<{ ok: boolean; exists: boolean; error?: string }>('/ext/validate-path', {
    path: path.join(tmpBase, 'does-not-exist'),
  });
  assert.equal(missing.data.ok, false);
  assert.equal(missing.data.exists, false);

  const regularFile = path.join(hermesDir, 'video', 'anime-editor', 'SKILL.md');
  const notDir = await bridgePost<{ ok: boolean; exists: boolean; isDirectory: boolean }>('/ext/validate-path', {
    path: regularFile,
  });
  assert.equal(notDir.data.ok, false);
  assert.equal(notDir.data.isDirectory, false);

  const unc = await bridgePost<{ ok: boolean; blocked: boolean }>('/ext/validate-path', {
    path: '\\\\server\\share\\skills',
  });
  assert.equal(unc.data.blocked, true);
  assert.equal(unc.data.ok, false);

  const rootBlocked = await bridgePost<{ ok: boolean; blocked: boolean }>('/ext/validate-path', {
    path: path.parse(tmpBase).root,
  });
  assert.equal(rootBlocked.data.blocked, true);

  // Unapproved first
  const checkBefore = await bridgePost<{ ok: boolean; exists: boolean; approved: boolean }>('/ext/validate-path', {
    path: hermesDir,
    approve: false,
  });
  assert.equal(checkBefore.data.exists, true);
  assert.equal(checkBefore.data.approved, false);

  // Approve Hermes & Claude roots
  const approveHermes = await bridgePost<{
    ok: boolean;
    approved: boolean;
    approvedRoots?: string[];
  }>('/ext/validate-path', {
    path: hermesDir,
    approve: true,
  });
  assert.equal(approveHermes.data.ok, true);
  assert.equal(approveHermes.data.approved, true);
  assert.ok(approveHermes.data.approvedRoots?.some((r) => path.resolve(r) === path.resolve(hermesDir)));

  const approveClaude = await bridgePost<{ ok: boolean; approved: boolean }>('/ext/validate-path', {
    path: claudeDir,
    approve: true,
  });
  assert.equal(approveClaude.data.ok, true);
  assert.equal(approveClaude.data.approved, true);
});

// 3. Deep recursive scan discovers nested + multi-SKILL.md + full 64-char SHA-256 + broken refs + skips symlink escape
test('3. /ext/scan-library discovers nested & multi-SKILL.md, computes 64-char SHA-256, flags broken refs, and skips symlink escapes', async () => {
  const res = await bridgePost<ExtLibraryScanResult>('/ext/scan-library', {
    root: hermesDir,
    sourceLibrary: 'hermes',
    maxDepth: 10,
    maxFiles: 2500,
  });
  assert.equal(res.status, 200);
  assert.ok(Array.isArray(res.data.skillFiles));

  const skills = res.data.skillFiles;
  assert.equal(skills.length, 6, `Expected 6 SKILL.md files in Hermes fixture, got ${skills.length}`);

  const slugs = skills.map((s) => path.basename(s.dirPath));
  assert.ok(slugs.includes('anime-editor'));
  assert.ok(slugs.includes('subtitle-sync'), 'Nested sub-skill inside anime-editor must be discovered');
  assert.ok(slugs.includes('anime-editor-copy'));
  assert.ok(slugs.includes('plain-no-frontmatter'));
  assert.ok(slugs.includes('malformed-yaml'));
  assert.ok(slugs.includes('deep-skill'));

  // Symlink escape must never expose outsideDir/secret.txt
  assert.ok(!skills.some((s) => s.filePath.includes('outside-secret')));
  assert.ok((res.data.symlinkSkippedCount || 0) >= 1, 'Expected symlink escape to be counted and skipped');

  const videoSkill = skills.find((s) => path.basename(s.dirPath) === 'anime-editor')!;
  assert.ok(videoSkill.sha256 && /^[a-f0-9]{64}$/.test(videoSkill.sha256), 'SHA-256 must be full 64 hex chars');
  assert.ok(videoSkill.scripts.includes('scripts/cut.py'));
  assert.ok(videoSkill.references.includes('references/timing.md'));
  assert.ok(videoSkill.assets.includes('assets/lut.txt'));
  assert.ok(videoSkill.brokenReferences?.includes('scripts/missing_helper.py'));
  assert.ok(videoSkill.brokenReferences?.includes('references/missing_guide.md'));

  const dupSkill = skills.find((s) => path.basename(s.dirPath) === 'anime-editor-copy')!;
  assert.equal(dupSkill.sha256, videoSkill.sha256);
});

// 4. Scan Global Claude .claude layout & parse records with honest readiness
test('4. parseSkillRecord + computeSkillReadiness handle YAML, missing frontmatter, malformed YAML, and unverified tools honestly', async () => {
  const claudeScan = await bridgePost<ExtLibraryScanResult>('/ext/scan-library', {
    root: claudeDir,
    sourceLibrary: 'claude-global',
  });
  assert.equal(claudeScan.status, 200);
  assert.equal(claudeScan.data.skillFiles.length, 1);

  const hermesScan = await bridgePost<ExtLibraryScanResult>('/ext/scan-library', {
    root: hermesDir,
    sourceLibrary: 'hermes',
  });
  const parsed = hermesScan.data.skillFiles.map((payload) =>
    parseSkillRecord(payload, 'hermes', 'Hermes Fixture', { sourceRoot: hermesDir, imported: false, enabled: false })
  );
  const { records, duplicateCount } = markDuplicateSkills(parsed);
  assert.equal(duplicateCount, 1, 'Expected exactly 1 duplicate skill pair');

  const stats = computeSkillDiscoveryStats(records);
  assert.equal(stats.skillFilesFound, 6);
  assert.equal(stats.skillDirectories, 6);
  assert.equal(stats.uniqueContentHashes, 5);
  assert.equal(stats.duplicateFilesFound, 1);
  assert.equal(stats.brokenReferenceFiles, 2); // anime-editor + anime-editor-copy both reference missing scripts/refs
  assert.equal(stats.importedCount, 0);

  const videoRec = records.find((r) => r.name === 'anime-video-editor' && r.dirPath.endsWith('anime-editor'))!;
  assert.equal(videoRec.enabled, false, 'Discovered skills must never auto-enable');
  assert.ok((videoRec.brokenReferences || []).length >= 2);
  // Without binary check results, readiness MUST NOT claim verified
  const rUnchecked = computeSkillReadiness(videoRec, {}, []);
  assert.equal(rUnchecked.status, 'needs-verification');

  // With ffmpeg marked missing, readiness must report missing-deps
  const rMissing = computeSkillReadiness(videoRec, { ffmpeg: { available: false } }, []);
  assert.equal(rMissing.status, 'missing-deps');

  const noFm = records.find((r) => r.dirPath.endsWith('plain-no-frontmatter'))!;
  assert.ok(noFm.description.includes('without YAML frontmatter'));

  const malformed = records.find((r) => r.dirPath.endsWith('malformed-yaml'))!;
  assert.ok(malformed.parseErrors.length > 0 || malformed.compatStatus === 'partial' || malformed.compatStatus === 'error');
});

// 5. Path traversal rejection on /ext/read-resource and resolveSafeSkillResourcePath
test('5. Path traversal and symlink escape are blocked on /ext/read-resource and resolveSafeSkillResourcePath', async () => {
  const skillDir = path.join(hermesDir, 'video', 'anime-editor');
  const okRead = await bridgePost<{ content?: string }>('/ext/read-resource', {
    root: skillDir,
    path: 'scripts/cut.py',
  });
  assert.equal(okRead.status, 200);
  assert.ok(okRead.data.content?.includes('print("ok")'));

  const traversal = await bridgePost('/ext/read-resource', {
    root: skillDir,
    path: '../../../../outside-secret/secret.txt',
  });
  assert.ok(traversal.status === 400 || traversal.status === 403);

  const dummySkill: SkillRecord = parseSkillRecord(
    {
      dirPath: skillDir,
      filePath: path.join(skillDir, 'SKILL.md'),
      relativePath: 'video/anime-editor/SKILL.md',
      rawContent: '# test',
      contentHash: sha256Hex('# test').slice(0, 16),
      sha256: sha256Hex('# test'),
      scripts: ['scripts/cut.py'],
      references: [],
      assets: [],
    },
    'hermes',
    'Hermes'
  );
  assert.equal(resolveSafeSkillResourcePath(dummySkill, '../secret.txt'), null);
  assert.equal(resolveSafeSkillResourcePath(dummySkill, '/etc/passwd'), null);
  assert.ok(resolveSafeSkillResourcePath(dummySkill, 'scripts/cut.py'));
});

// 6. Selective copy import preserves directory structure, leaves originals byte-for-byte unchanged, and blocks self-copy
test('6. /ext/import-copy copies skill preserving companion dirs, leaves original unchanged, and rejects self-copy', async () => {
  const srcSkillDir = path.join(hermesDir, 'video', 'anime-editor');
  const beforeBytes = fs.readFileSync(path.join(srcSkillDir, 'SKILL.md'));

  const copyRes = await bridgePost<{
    ok: boolean;
    copiedTo: string;
    skillFile: string;
    filesCopied?: number;
  }>('/ext/import-copy', {
    sourceRoot: hermesDir,
    destRoot: workspaceDir,
    sourceDir: srcSkillDir,
    slug: 'anime-editor-imported',
  });
  assert.equal(copyRes.status, 200);
  assert.equal(copyRes.data.ok, true);
  assert.ok((copyRes.data.filesCopied || 0) >= 4, 'Should copy SKILL.md + scripts + references + assets');
  assert.ok(fs.existsSync(path.join(copyRes.data.copiedTo, 'scripts', 'cut.py')));
  assert.ok(fs.existsSync(path.join(copyRes.data.copiedTo, 'references', 'timing.md')));
  assert.ok(fs.existsSync(path.join(copyRes.data.copiedTo, 'assets', 'lut.txt')));

  // Original file must be untouched byte-for-byte
  const afterBytes = fs.readFileSync(path.join(srcSkillDir, 'SKILL.md'));
  assert.equal(Buffer.compare(beforeBytes, afterBytes), 0);

  // Self-copy / descendant-copy must be rejected
  const selfCopy = await bridgePost<{ ok?: boolean; error?: string }>('/ext/import-copy', {
    sourceRoot: hermesDir,
    destRoot: path.join(srcSkillDir, 'scripts'),
    sourceDir: srcSkillDir,
    slug: 'nested-loop',
  });
  assert.equal(selfCopy.status, 400);
});

// 7. Audit inventory reconciliation (matching, new, missing, changed, duplicate groups, path differences, invalid records)
test('7. auditReconciler distinguishes dirs/files/names/hashes/imported and detects matching, new, missing, changed, duplicates, moved, and invalid records', () => {
  const mkSkill = (rel: string, name: string, body: string, opts?: { imported?: boolean; parseError?: string }): SkillRecord => {
    const raw = `---\nname: ${name}\ndescription: Desc for ${name}\n---\n\n${body}`;
    const full = `C:\\Users\\Demo\\hermes\\skills\\${rel.replace(/\//g, '\\')}`;
    const dir = path.dirname(full.replace(/\\/g, '/')).replace(/\//g, '\\');
    const sha = sha256Hex(raw);
    const rec = parseSkillRecord(
      {
        dirPath: dir,
        filePath: full,
        relativePath: rel,
        rawContent: raw,
        contentHash: sha.slice(0, 16),
        sha256: sha,
        scripts: [],
        references: [],
        assets: [],
      },
      'hermes',
      'Hermes',
      { imported: opts?.imported ?? false, enabled: false }
    );
    if (opts?.parseError) rec.parseErrors.push(opts.parseError);
    return rec;
  };

  const alpha = mkSkill('alpha/SKILL.md', 'alpha', 'Alpha body v1', { imported: true });
  const betaNew = mkSkill('beta/SKILL.md', 'beta', 'Beta new content');
  const gammaChanged = mkSkill('gamma/SKILL.md', 'gamma', 'Gamma body v2 updated');
  const dupA = mkSkill('dup-a/SKILL.md', 'dup-skill', 'Identical duplicate content');
  const dupB = mkSkill('dup-b/SKILL.md', 'dup-skill', 'Identical duplicate content');
  const moved = mkSkill('relocated/delta/SKILL.md', 'delta', 'Delta moved body');

  const auditJson = JSON.stringify({
    records: [
      { name: 'alpha', path: 'C:/Users/Demo/hermes/skills/alpha/SKILL.md', sha256: alpha.sha256 },
      { name: 'gamma', relativePath: 'gamma/SKILL.md', sha256: sha256Hex('old gamma content') },
      { name: 'delta', relativePath: 'old-location/delta/SKILL.md', sha256: moved.sha256 },
      { name: 'missing-skill', relativePath: 'gone/SKILL.md', sha256: '0'.repeat(64) },
      { foo: 'invalid-record-no-path-or-name' },
    ],
  });

  const parsedAudit = parseAuditInventoryText(auditJson);
  assert.equal(parsedAudit.records.length, 4);
  assert.equal(parsedAudit.invalid.length, 1);

  const recon = reconcileSkillsWithAudit(
    [alpha, betaNew, gammaChanged, dupA, dupB, moved],
    parsedAudit.records,
    parsedAudit.invalid
  );

  assert.equal(recon.liveSummary.skillDirectories, 6);
  assert.equal(recon.liveSummary.skillFiles, 6);
  assert.equal(recon.liveSummary.uniqueSkillNames, 5);
  assert.equal(recon.liveSummary.uniqueContentHashes, 5);
  assert.equal(recon.liveSummary.importedRecords, 1);

  assert.equal(recon.matching.length, 1);
  assert.equal(recon.changedFiles.length, 1);
  assert.equal(recon.pathDifferences.length, 1);
  assert.equal(recon.pathDifferences[0].reason, 'same-hash');
  assert.equal(recon.missingFiles.length, 1);
  assert.equal(recon.duplicateGroups.length, 1);
  assert.equal(recon.duplicateGroups[0].skills.length, 2);
  assert.equal(recon.newFiles.length, 3); // beta + dupA + dupB
  assert.equal(recon.invalidAuditRecords.length, 1);

  const reportJson = exportReconciliationReport(recon);
  const reportObj = JSON.parse(reportJson) as { format: string; counts: Record<string, number> };
  assert.equal(reportObj.format, 'tricode-skill-audit-reconciliation-v1');
  assert.equal(reportObj.counts.changedFiles, 1);
  assert.equal(normalizeAuditPath('C:\\Users\\Demo\\skills\\foo\\SKILL.md'), 'c:/users/demo/skills/foo/skill.md');
});

// 8. Export JSON excludes secrets & env var values, and /ext/deps returns expected tools
test('8. exportSkillsManifest omits raw secret values and /ext/deps reports tool availability', async () => {
  const secretRaw = `---\nname: secret-check\ndescription: Checks env names.\n---\n\nUse API_KEY=sk-proj-SUPERSECRET1234567890.\n`;
  const rec = parseSkillRecord(
    {
      dirPath: '/tmp/secret-check',
      filePath: '/tmp/secret-check/SKILL.md',
      relativePath: 'secret-check/SKILL.md',
      rawContent: secretRaw,
      contentHash: sha256Hex(secretRaw).slice(0, 16),
      sha256: sha256Hex(secretRaw),
      scripts: [],
      references: [],
      assets: [],
    },
    'custom',
    'Custom'
  );
  const exported = exportSkillsManifest([rec]);
  assert.ok(!exported.includes('sk-proj-SUPERSECRET1234567890'), 'Export manifest must never leak raw body secrets');

  const depsRes = await fetch(`${bridgeBaseUrl}/ext/deps`, {
    headers: { Authorization: `Bearer ${BRIDGE_TOKEN}` },
  });
  assert.equal(depsRes.status, 200);
  const depsJson = (await depsRes.json()) as { ok: boolean; statuses: Record<string, { available: boolean }> };
  assert.equal(depsJson.ok, true);
  assert.ok('node' in depsJson.statuses);
  assert.ok('yt-dlp' in depsJson.statuses);
  assert.ok('whisper' in depsJson.statuses);
  assert.ok('imagemagick' in depsJson.statuses);
});

// 9. Dynamic skill activation uses compact catalog budget & permission profiles enforce safety
test('9. Compact catalog excludes full bodies, prompt-match activates only relevant skills, and permission engine enforces profiles', () => {
  const raw1 = '---\nname: blender-camera\ndescription: Configures anime camera rigs in Blender.\n---\n\nLONG_BODY_ONLY_WHEN_ACTIVATED_BLENDER';
  const raw2 = '---\nname: sql-tuning\ndescription: Optimizes PostgreSQL indexes.\n---\n\nLONG_BODY_ONLY_WHEN_ACTIVATED_SQL';
  const s1 = parseSkillRecord(
    {
      dirPath: '/skills/blender',
      filePath: '/skills/blender/SKILL.md',
      relativePath: 'blender/SKILL.md',
      rawContent: raw1,
      contentHash: sha256Hex(raw1).slice(0, 16),
      sha256: sha256Hex(raw1),
      scripts: [],
      references: [],
      assets: [],
    },
    'hermes',
    'Hermes',
    { enabled: true }
  );
  const s2 = parseSkillRecord(
    {
      dirPath: '/skills/sql',
      filePath: '/skills/sql/SKILL.md',
      relativePath: 'sql/SKILL.md',
      rawContent: raw2,
      contentHash: sha256Hex(raw2).slice(0, 16),
      sha256: sha256Hex(raw2),
      scripts: [],
      references: [],
      assets: [],
    },
    'hermes',
    'Hermes',
    { enabled: true }
  );

  const catalog = buildCompactSkillCatalogPrompt([s1, s2]);
  assert.ok(catalog.includes('blender-camera'));
  assert.ok(!catalog.includes('LONG_BODY_ONLY_WHEN_ACTIVATED_BLENDER'), 'Compact catalog must not dump full bodies');

  const matches = matchSkillsForPrompt('Help me rig an anime camera in Blender', [s1, s2], 2);
  assert.equal(matches.length, 1);
  assert.equal(matches[0].skill.slug, 'blender-camera');

  const outsideRoot = evaluateExtensionAction({
    subsystem: 'skill',
    actionName: 'ReadSkillResource',
    mode: 'default',
    outsideApprovedRoot: true,
    enabled: true,
  });
  assert.equal(outsideRoot.decision, 'deny');

  const untrustedMcp = evaluateExtensionAction({
    subsystem: 'mcp',
    actionName: 'github__list_issues',
    mode: 'default',
    trusted: false,
    enabled: true,
  });
  assert.equal(untrustedMcp.decision, 'deny');

  const broken = detectBrokenResourceReferences(
    'Run scripts/real.py and scripts/missing.py',
    ['scripts/real.py'],
    [],
    []
  );
  assert.deepEqual(broken, ['scripts/missing.py']);
});
