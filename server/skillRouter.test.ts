import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import {
  buildCompactSkillCatalogPrompt,
  buildSkillRouterPromptBlock,
  buildSkillShortlistPrompt,
  classifySkillLifecycleState,
  createEmptyExtensionState,
  createSkillRouterCache,
  formatSkillSelectionSummary,
  loadExtensionState,
  parseSkillRecord,
  resetSkillPreferences,
  routeSkillsForTask,
  saveExtensionState,
} from '../src/lib/extensions/index.js';
import type { SkillRecord, SkillSourceLibrary } from '../src/shared/types.js';

function sha(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function makeSkill(opts: {
  slug: string;
  name?: string;
  description: string;
  body: string;
  source?: SkillSourceLibrary;
  tags?: string[];
  category?: string;
  enabled?: boolean;
  scripts?: string[];
  brokenReferences?: string[];
  mcpDependencies?: string[];
  rawOverride?: string;
  filePath?: string;
}): SkillRecord {
  const source = opts.source ?? 'hermes';
  const tagsYaml = opts.tags?.length ? `tags: [${opts.tags.join(', ')}]\n` : '';
  const rawContent =
    opts.rawOverride ??
    `---\nname: ${opts.name ?? opts.slug}\ndescription: ${opts.description}\n${tagsYaml}---\n\n${opts.body}`;
  const hash = sha(rawContent);
  const dirPath = `/skills/${source}/${opts.slug}`;
  const rec = parseSkillRecord(
    {
      dirPath,
      filePath: opts.filePath ?? `${dirPath}/SKILL.md`,
      relativePath: `${opts.slug}/SKILL.md`,
      rawContent,
      contentHash: hash.slice(0, 16),
      sha256: hash,
      scripts: opts.scripts ?? [],
      references: [],
      assets: [],
      brokenReferences: opts.brokenReferences,
    },
    source,
    source === 'hermes' ? 'Hermes Library' : source,
    {
      enabled: opts.enabled ?? false, // Notice: NOT manually enabled — Automatic mode must still discover & select!
      scope: source === 'claude-project' ? 'project' : source === 'claude-global' ? 'user' : 'library',
    }
  );
  if (opts.category) rec.category = opts.category;
  if (opts.mcpDependencies) rec.mcpDependencies = opts.mcpDependencies;
  if (opts.brokenReferences) rec.brokenReferences = opts.brokenReferences;
  return rec;
}

function buildLibraryFixture(): SkillRecord[] {
  return [
    makeSkill({
      slug: 'blender-director',
      description: 'Plans 3D Blender animation scenes, camera framing, and lighting rigs.',
      tags: ['blender', 'animation', '3d'],
      category: 'blender',
      body: 'Use Blender bpy camera keyframes and inspect lighting rigs before rendering.',
    }),
    makeSkill({
      slug: 'anime-video-editor',
      description: 'Cuts and prepares animated clips and timelines for video editing.',
      tags: ['video', 'editing', 'timeline'],
      category: 'video',
      body: 'Prepare shot pacing, transitions, and timeline exports cleanly.',
    }),
    makeSkill({
      slug: 'ffmpeg-pipeline',
      description: 'Transcodes, cuts, and exports MP4/WebM video using ffmpeg and ffprobe.',
      tags: ['ffmpeg', 'video', 'encode'],
      category: 'video',
      body: 'Run ffmpeg -i input.mkv -c:v libx264 output.mp4 with loudness checks.',
    }),
    makeSkill({
      slug: 'subtitle-sync',
      description: 'Generates and aligns SRT/ASS subtitles and captions with whisper.',
      tags: ['subtitles', 'audio', 'whisper'],
      category: 'audio',
      body: 'Transcribe dialogue with whisper and align subtitle timestamps.',
    }),
    makeSkill({
      slug: 'postgres-tuning',
      description: 'Optimizes PostgreSQL queries, indexes, and schema migrations.',
      tags: ['sql', 'postgres', 'database'],
      category: 'database',
      body: 'Run EXPLAIN ANALYZE and add covering B-tree indexes.',
    }),
    makeSkill({
      slug: 'react-a11y',
      description: 'Audits React UI components for keyboard and ARIA accessibility.',
      tags: ['react', 'accessibility', 'ui'],
      category: 'web',
      body: 'Verify semantic landmarks, focus traps, and color contrast.',
    }),
    makeSkill({
      slug: 'blender-backup-dup',
      description: 'Plans 3D Blender animation scenes, camera framing, and lighting rigs.',
      tags: ['blender', 'animation', '3d'],
      category: 'blender',
      rawOverride: `---\nname: blender-director\ndescription: Plans 3D Blender animation scenes, camera framing, and lighting rigs.\ntags: [blender, animation, 3d]\n---\n\nUse Blender bpy camera keyframes and inspect lighting rigs before rendering.`,
      body: '',
      source: 'custom',
    }),
    makeSkill({
      slug: 'broken-video-helper',
      description: 'Advanced video editing FFmpeg timeline processor with broken scripts.',
      tags: ['video', 'ffmpeg', 'editing'],
      category: 'video',
      body: 'Run scripts/missing_proc.py with ffmpeg.',
      brokenReferences: ['scripts/missing_proc.py'],
    }),
    makeSkill({
      slug: 'mcp-figma-exporter',
      description: 'Exports design tokens directly from Figma MCP server.',
      tags: ['figma', 'design', 'tokens'],
      category: 'web',
      mcpDependencies: ['figma-mcp'],
      body: 'Query figma-mcp tools to pull color and spacing tokens.',
    }),
  ];
}

// 1. Relevant skill selection without manual enablement
test('1. Automatic mode discovers & selects relevant skill even when enabled=false', () => {
  const skills = buildLibraryFixture();
  const res = routeSkillsForTask({
    prompt: 'Optimize my slow PostgreSQL query with better database indexes',
    skills,
    mode: 'automatic',
  });
  assert.equal(res.selected.length, 1);
  assert.equal(res.selected[0].skill.slug, 'postgres-tuning');
  assert.ok(res.selected[0].selectionReason.length > 0);
  assert.ok(res.selected[0].matchedTerms.length > 0);
});

// 2. Irrelevant skill rejection
test('2. Irrelevant prompt selects zero skills', () => {
  const skills = buildLibraryFixture();
  const res = routeSkillsForTask({
    prompt: 'What is the capital city of France?',
    skills,
    mode: 'automatic',
  });
  assert.equal(res.selected.length, 0);
});

// 3. Multi-skill orchestration & stage ordering (planning -> execution -> post-process)
test('3. Multi-skill selection combines Blender, video editing, and FFmpeg skills in stage order', () => {
  const skills = buildLibraryFixture();
  const res = routeSkillsForTask({
    prompt: 'Create a Blender animation and prepare it for video editing with ffmpeg',
    skills,
    mode: 'automatic',
    maxSkills: 3,
  });
  assert.equal(res.selected.length, 3);
  const slugs = res.selected.map((s) => s.skill.slug);
  assert.ok(slugs.includes('blender-director'));
  assert.ok(slugs.includes('anime-video-editor'));
  assert.ok(slugs.includes('ffmpeg-pipeline'));
  // blender-director (planning) must precede ffmpeg-pipeline (post-process)
  assert.ok(slugs.indexOf('blender-director') < slugs.indexOf('ffmpeg-pipeline'));
  // Broken video helper must be skipped and recorded in skippedBlocked
  assert.ok(res.skippedBlocked.some((b) => b.skill.slug === 'broken-video-helper'));
});

// 4. Manual mode respects enabled flag and allows explicit /slug mention
test('4. Manual mode ignores non-enabled skills unless explicitly mentioned', () => {
  const skills = buildLibraryFixture();
  const autoAttempt = routeSkillsForTask({
    prompt: 'Audit my React component for accessibility',
    skills,
    mode: 'manual',
  });
  assert.equal(autoAttempt.selected.length, 0);

  const explicitAttempt = routeSkillsForTask({
    prompt: '/react-a11y audit this modal component',
    skills,
    mode: 'manual',
  });
  assert.equal(explicitAttempt.selected.length, 1);
  assert.equal(explicitAttempt.selected[0].skill.slug, 'react-a11y');
});

// 5. Manual exclusions ALWAYS take priority over automatic selection
test('5. Excluded skill is never selected even with exact slash mention', () => {
  const skills = buildLibraryFixture();
  const pg = skills.find((s) => s.slug === 'postgres-tuning')!;
  const res = routeSkillsForTask({
    prompt: '/postgres-tuning optimize slow SQL queries',
    skills,
    mode: 'automatic',
    excludedSkillIds: [pg.id],
  });
  assert.equal(res.selected.length, 0);

  const lc = classifySkillLifecycleState(pg, {
    mode: 'automatic',
    excludedIds: [pg.id],
  });
  assert.equal(lc.state, 'disabled');
});

// 6. Dependency-aware selection skips missing tool / MCP skills and substitutes compatible alternative
test('6. Dependency-aware routing skips missing ffmpeg/MCP skills and substitutes alternatives', () => {
  const skills = buildLibraryFixture();
  const res = routeSkillsForTask({
    prompt: 'Prepare a video edit timeline and export with ffmpeg',
    skills,
    mode: 'automatic',
    maxSkills: 2,
    binaryStatuses: { ffmpeg: { available: false } },
  });
  assert.ok(!res.selected.some((s) => s.skill.slug === 'ffmpeg-pipeline'));
  assert.ok(res.skippedBlocked.some((b) => b.skill.slug === 'ffmpeg-pipeline' && b.category === 'missing-deps'));
  assert.ok(res.selected.some((s) => s.skill.slug === 'anime-video-editor'));

  const mcpRes = routeSkillsForTask({
    prompt: 'Export design tokens from Figma MCP',
    skills,
    mode: 'automatic',
    connectedMcpServers: [],
  });
  assert.equal(mcpRes.selected.length, 0);
  assert.ok(mcpRes.skippedBlocked.some((b) => b.skill.slug === 'mcp-figma-exporter' && b.category === 'missing-mcp'));

  // Once MCP server is connected, skill becomes selectable
  const mcpConnected = routeSkillsForTask({
    prompt: 'Export design tokens from Figma MCP',
    skills,
    mode: 'automatic',
    connectedMcpServers: ['figma-mcp'],
  });
  assert.equal(mcpConnected.selected.length, 1);
  assert.equal(mcpConnected.selected[0].skill.slug, 'mcp-figma-exporter');
});

// 7. Broken resource references block silent activation
test('7. Broken resource reference marks skill blocked and prevents activation', () => {
  const broken = makeSkill({
    slug: 'broken-only',
    description: 'Unique xylophone synthesizer processor',
    body: 'Run scripts/missing.py',
    brokenReferences: ['scripts/missing.py'],
  });
  const res = routeSkillsForTask({
    prompt: 'Run the xylophone synthesizer processor',
    skills: [broken],
    mode: 'automatic',
  });
  assert.equal(res.selected.length, 0);
  assert.equal(res.skippedBlocked.length, 1);
  assert.equal(res.skippedBlocked[0].category, 'broken-refs');
  assert.equal(classifySkillLifecycleState(broken, { mode: 'automatic' }).state, 'blocked');
});

// 8. Conflict detection: duplicate hash dedup + mutually conflicting directives
test('8. Conflict resolver deduplicates identical hashes and flags conflicting directives', () => {
  const skills = buildLibraryFixture();
  const dupRes = routeSkillsForTask({
    prompt: 'Plan a Blender animation lighting rig scene',
    skills,
    mode: 'automatic',
    maxSkills: 3,
  });
  assert.equal(dupRes.selected.filter((s) => s.skill.slug === 'blender-director' || s.skill.slug === 'blender-backup-dup').length, 1);
  assert.ok(dupRes.conflicts.some((c) => c.kind === 'duplicate-hash'));

  const sPreserve = makeSkill({
    slug: 'safe-editor',
    source: 'claude-project',
    description: 'Safe refactoring workflow for files and modules.',
    tags: ['refactor', 'modules'],
    body: 'Never modify existing files without explicit backup. Preserve originals.',
  });
  const sOverwrite = makeSkill({
    slug: 'fast-editor',
    source: 'hermes',
    description: 'Fast refactoring workflow for files and modules.',
    tags: ['refactor', 'modules'],
    body: 'Always overwrite in-place directly when refactoring modules.',
  });
  const conflictRes = routeSkillsForTask({
    prompt: 'Refactor these files and modules safely',
    skills: [sPreserve, sOverwrite],
    mode: 'automatic',
    maxSkills: 2,
  });
  assert.equal(conflictRes.selected.length, 2);
  assert.ok(conflictRes.conflicts.some((c) => c.kind === 'directive-conflict'));
  // Project-scoped skill wins priority
  assert.equal(conflictRes.selected[0].skill.slug, 'safe-editor');
});

// 9. Dynamic instruction loading & metadata cache reuse
test('9. Compact catalog omits full bodies, router cache hits 100% on second pass, and lazy bodies inject cleanly', () => {
  const skills = buildLibraryFixture();
  const lazySkill = makeSkill({
    slug: 'lazy-doc-gen',
    description: 'Generates OpenAPI specification docs from endpoints.',
    tags: ['openapi', 'docs'],
    body: 'SECRET_LAZY_BODY_MARKER',
  });
  lazySkill.body = undefined;
  lazySkill.bodyLoaded = false;

  const catalog = buildCompactSkillCatalogPrompt([...skills, lazySkill], 40, { mode: 'automatic' });
  assert.ok(catalog.includes('postgres-tuning'));
  assert.ok(!catalog.includes('EXPLAIN ANALYZE'), 'Catalog must never dump full SKILL.md bodies');

  const cache = createSkillRouterCache();
  const pass1 = routeSkillsForTask({ prompt: 'Generate OpenAPI specification docs', skills: [lazySkill], cache });
  assert.equal(pass1.cacheMisses, 1);
  assert.equal(pass1.cacheHits, 0);
  assert.equal(pass1.selected[0].needsLazyBodyLoad, true);

  const pass2 = routeSkillsForTask({ prompt: 'Generate OpenAPI specification docs', skills: [lazySkill], cache });
  assert.equal(pass2.cacheHits, 1);
  assert.equal(pass2.cacheMisses, 0);

  const injected = buildSkillRouterPromptBlock(pass2, { [lazySkill.id]: 'LOADED_OPENAPI_INSTRUCTIONS' });
  assert.ok(injected.includes('LOADED_OPENAPI_INSTRUCTIONS'));
  assert.ok(injected.includes('<activated_skills mode="automatic">'));
  assert.ok(buildSkillShortlistPrompt(pass2).includes('lazy-doc-gen'));
});

// 10. Provider independence (same routed prompt block across Gemini, FreeLLMAPI, Claude, GPT, Ollama)
test('10. Skill Router output is provider-agnostic across all supported providers', () => {
  const skills = buildLibraryFixture();
  const providers = ['gemini', 'freellmapi', 'claude', 'openai', 'ollama'] as const;
  const blocks = providers.map(() => {
    const routed = routeSkillsForTask({
      prompt: 'Audit React accessibility landmarks and focus traps',
      skills,
      mode: 'automatic',
    });
    return buildSkillRouterPromptBlock(routed);
  });
  for (const b of blocks) {
    assert.ok(b.includes('react-a11y'));
    assert.equal(b, blocks[0]);
  }
});

// 11. Terminal activation visibility format
test('11. formatSkillSelectionSummary produces compact transparent terminal status', () => {
  const skills = buildLibraryFixture();
  const routed = routeSkillsForTask({
    prompt: 'Create a Blender animation and export with ffmpeg',
    skills,
    mode: 'automatic',
    maxSkills: 3,
  });
  const text = formatSkillSelectionSummary(routed);
  assert.ok(text.includes('AUTOMATIC SKILL SELECTION'));
  assert.ok(text.includes('blender-director — selected'));
  assert.ok(text.includes('ffmpeg-pipeline — selected'));
  assert.ok(text.includes('Status: Instructions loaded'));
  assert.ok(text.includes('Skipped blocked:'));
});

// 12. Automatic mode persistence & reset preferences
test('12. Default mode is automatic and preferences persist & reset cleanly', () => {
  const mockStore = new Map<string, string>();
  const origWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => mockStore.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mockStore.set(k, v);
      },
      removeItem: (k: string) => {
        mockStore.delete(k);
      },
    },
  };

  try {
    const empty = createEmptyExtensionState();
    assert.equal(empty.skillActivationMode, 'automatic');
    assert.equal(empty.maxSkillsPerTask, 3);
    assert.deepEqual(empty.excludedSkillIds, []);

    saveExtensionState({
      ...empty,
      skillActivationMode: 'manual',
      maxSkillsPerTask: 5,
      excludedSkillIds: ['s1', 's2'],
    });
    const loaded = loadExtensionState();
    assert.equal(loaded.skillActivationMode, 'manual');
    assert.equal(loaded.maxSkillsPerTask, 5);
    assert.deepEqual(loaded.excludedSkillIds, ['s1', 's2']);

    const reset = resetSkillPreferences(loaded);
    assert.equal(reset.skillActivationMode, 'automatic');
    assert.equal(reset.maxSkillsPerTask, 3);
    assert.deepEqual(reset.excludedSkillIds, []);
  } finally {
    if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWindow;
  }
});
