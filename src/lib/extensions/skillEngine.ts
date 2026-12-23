/**
 * Native Skills Engine for Claude Code & Hermes SKILL.md libraries.
 *
 * Design principles:
 * - Every actual SKILL.md file becomes its own SkillRecord (never silently drops nested skills).
 * - Preserves ALL unknown frontmatter keys instead of discarding them.
 * - Duplicate content hashes are flagged (`duplicateOfId`) without merging distinct records.
 * - Dynamic loading: SkillLoader injects ONLY compact metadata into base prompts,
 *   then activates full SKILL.md instructions on demand (manual, slash command, tool call, or prompt match).
 * - Import NEVER executes scripts or hooks and NEVER modifies original source files.
 */

import type {
  ScannedSkillFilePayload,
  SkillActivationRecord,
  SkillCompatStatus,
  SkillDiscoveryStats,
  SkillFrontmatterMeta,
  SkillImportMode,
  SkillReadinessStatus,
  SkillRecord,
  SkillSourceLibrary,
} from '../../shared/types.js';
import {
  detectEnvVarNames,
  detectExternalTools,
  detectMcpDependencies,
  type LocalBinaryStatus,
} from './dependencyResolver.js';
import { parseYamlFrontmatter, toOptionalBoolean, toStringArray } from './yamlFrontmatter.js';

const KNOWN_FRONTMATTER_KEYS = new Set([
  'name',
  'description',
  'allowed-tools',
  'allowedTools',
  'argument-hint',
  'argumentHint',
  'disable-model-invocation',
  'disableModelInvocation',
  'user-invocable',
  'userInvocable',
  'context',
  'agent',
  'model',
  'effort',
  'hooks',
  'version',
  'tags',
  'dependencies',
  'requires',
  'mcp_servers',
  'mcpServers',
]);

/** Fast deterministic FNV-1a hex hash usable identically in browser and Node without crypto imports. */
export function computeContentHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

export function normalizeSlug(raw: string): string {
  return String(raw || 'skill')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'skill';
}

function inferCategory(relativePath: string): string | undefined {
  const parts = relativePath.replace(/\\/g, '/').split('/').filter(Boolean);
  // Drop trailing SKILL.md and skill folder name
  if (parts.length > 0 && parts[parts.length - 1].toLowerCase() === 'skill.md') parts.pop();
  if (parts.length > 0) parts.pop();
  if (parts.length === 0) return undefined;
  return parts.join('/');
}

function inferSkillDirName(relativePath: string, filePath: string): string {
  const parts = (relativePath || filePath).replace(/\\/g, '/').split('/').filter(Boolean);
  if (parts.length >= 2 && parts[parts.length - 1].toLowerCase() === 'skill.md') {
    return parts[parts.length - 2];
  }
  return parts[parts.length - 1] || 'skill';
}

export function buildSkillId(sourceLibrary: SkillSourceLibrary, filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  return `skill_${sourceLibrary}_${computeContentHash(normalized)}`;
}

export function parseSkillFrontmatter(rawContent: string): {
  meta: SkillFrontmatterMeta;
  rawFrontmatter: string;
  body: string;
  parseErrors: string[];
} {
  const parsed = parseYamlFrontmatter(rawContent);
  const data = parsed.data;
  const unknownKeys = Object.keys(data).filter((k) => !KNOWN_FRONTMATTER_KEYS.has(k));

  const requiresObj = data.requires && typeof data.requires === 'object' && !Array.isArray(data.requires)
    ? (data.requires as Record<string, unknown>)
    : undefined;

  const dependencies = [
    ...toStringArray(data.dependencies),
    ...(requiresObj ? toStringArray(requiresObj.tools) : []),
    ...(requiresObj ? toStringArray(requiresObj.packages) : []),
    ...(requiresObj ? toStringArray(requiresObj.bins) : []),
  ];

  const mcpServers = [
    ...toStringArray(data.mcpServers ?? data.mcp_servers),
    ...(requiresObj ? toStringArray(requiresObj.mcp ?? requiresObj.mcpServers) : []),
  ];

  const meta: SkillFrontmatterMeta = {
    name: typeof data.name === 'string' && data.name.trim() ? data.name.trim() : undefined,
    description: typeof data.description === 'string' ? data.description.trim() : undefined,
    allowedTools: toStringArray(data['allowed-tools'] ?? data.allowedTools),
    argumentHint: typeof (data['argument-hint'] ?? data.argumentHint) === 'string'
      ? String(data['argument-hint'] ?? data.argumentHint).trim()
      : undefined,
    disableModelInvocation: toOptionalBoolean(
      data['disable-model-invocation'] ?? data.disableModelInvocation
    ),
    userInvocable: toOptionalBoolean(data['user-invocable'] ?? data.userInvocable),
    context: typeof data.context === 'string' ? data.context.trim() : undefined,
    agent: typeof data.agent === 'string' ? data.agent.trim() : undefined,
    model: typeof data.model === 'string' ? data.model.trim() : undefined,
    effort: typeof data.effort === 'string' ? data.effort.trim() : undefined,
    hooks: data.hooks,
    version: data.version !== undefined && data.version !== '' ? String(data.version).trim() : undefined,
    tags: toStringArray(data.tags),
    dependencies: Array.from(new Set(dependencies)),
    mcpServers: Array.from(new Set(mcpServers)),
    raw: data,
    unknownKeys,
  };

  return {
    meta,
    rawFrontmatter: parsed.rawFrontmatter,
    body: parsed.body.trim(),
    parseErrors: parsed.parseErrors,
  };
}

export function extractFirstParagraph(body: string): string {
  const lines = body.split(/\r?\n/);
  const buf: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) {
      if (buf.length > 0) break;
      continue;
    }
    if (t.startsWith('#')) continue;
    buf.push(t);
    if (buf.join(' ').length > 200) break;
  }
  return buf.join(' ').slice(0, 240);
}

export function assessSkillCompatibility(
  meta: SkillFrontmatterMeta,
  scripts: string[],
  externalTools: string[],
  mcpDependencies: string[],
  parseErrors: string[],
  inaccessible: boolean
): { status: SkillCompatStatus; notes: string[] } {
  const notes: string[] = [];
  if (inaccessible) {
    return { status: 'error', notes: ['SKILL.md could not be read from disk.'] };
  }
  if (parseErrors.length > 0) {
    notes.push(`Frontmatter has ${parseErrors.length} parse warning(s).`);
  }
  if (meta.unknownKeys.length > 0) {
    notes.push(`Preserved ${meta.unknownKeys.length} custom metadata key(s): ${meta.unknownKeys.slice(0, 5).join(', ')}.`);
  }
  if (meta.hooks) {
    notes.push('Declares inline hooks (not executed automatically on import).');
  }
  if (mcpDependencies.length > 0) {
    notes.push(`Requires MCP server(s): ${mcpDependencies.join(', ')}.`);
  }
  const heavyTools = externalTools.filter((t) =>
    ['blender', 'ffmpeg', 'ffprobe', 'python', 'powershell', 'yt-dlp', 'whisper', 'imagemagick', 'docker'].includes(t)
  );
  if (scripts.length > 0 || heavyTools.length > 0) {
    if (scripts.length > 0) {
      notes.push(`Contains ${scripts.length} companion script(s) — require Local Companion Bridge to run.`);
    }
    if (heavyTools.length > 0) {
      notes.push(`Uses local tool(s): ${heavyTools.join(', ')}.`);
    }
    return { status: 'requires-local-tools', notes };
  }
  if (mcpDependencies.length > 0) {
    return { status: 'requires-mcp', notes };
  }
  if (parseErrors.length > 0 || meta.unknownKeys.length > 0) {
    return { status: 'partial', notes };
  }
  return { status: 'compatible', notes };
}

/**
 * Detects relative resource references inside SKILL.md (scripts/*, references/*, assets/*, markdown links)
 * that are NOT present in the discovered companion files list.
 */
export function detectBrokenResourceReferences(
  body: string,
  scripts: string[],
  references: string[],
  assets: string[],
  diskBroken?: string[]
): string[] {
  const known = new Set(
    [...scripts, ...references, ...assets].map((p) => p.replace(/\\/g, '/').replace(/^\.\//, '').toLowerCase())
  );
  const broken = new Set<string>((diskBroken || []).map((p) => p.replace(/\\/g, '/')));
  const candidateRx = [
    /(?:^|[\s(`"'[])((?:scripts|references|assets)\/[a-zA-Z0-9._\-/]+\.[a-zA-Z0-9]{1,8})(?:$|[\s)`"',.;:\]])/g,
    /\[[^\]]*\]\((?:\.\/)?((?:scripts|references|assets)\/[^)#\s]+)\)/g,
  ];
  for (const rx of candidateRx) {
    const local = new RegExp(rx.source, rx.flags);
    let m: RegExpExecArray | null;
    while ((m = local.exec(body)) !== null) {
      const ref = String(m[1] || '').replace(/\\/g, '/').replace(/^\.\//, '');
      if (!ref || /^https?:/i.test(ref) || ref.includes('<') || ref.includes('*')) continue;
      if (!known.has(ref.toLowerCase())) {
        broken.add(ref);
      }
    }
  }
  return Array.from(broken).sort();
}

/**
 * Honest runtime readiness classifier: never marks a skill "verified" until required
 * local tools and MCP servers are actually confirmed available.
 */
export function computeSkillReadiness(
  skill: SkillRecord,
  binaryStatuses: Record<string, LocalBinaryStatus> = {},
  connectedMcpServers: string[] = []
): { status: SkillReadinessStatus; detail: string } {
  if (skill.inaccessible || skill.compatStatus === 'error') {
    return { status: 'error', detail: skill.scanError || 'SKILL.md could not be read or parsed.' };
  }
  const connectedSet = new Set(connectedMcpServers.map((n) => n.toLowerCase()));
  if (skill.mcpDependencies.length > 0) {
    const missingMcp = skill.mcpDependencies.filter((m) => !connectedSet.has(m.toLowerCase()));
    if (missingMcp.length > 0) {
      return { status: 'missing-mcp', detail: `Requires connected MCP server(s): ${missingMcp.join(', ')}.` };
    }
  }
  const localTools = skill.externalTools.filter((t) =>
    ['blender', 'ffmpeg', 'ffprobe', 'python', 'node', 'powershell', 'bash', 'git', 'yt-dlp', 'whisper', 'imagemagick', 'docker', 'claude'].includes(t)
  );
  if (localTools.length > 0) {
    const unchecked: string[] = [];
    const missing: string[] = [];
    for (const tool of localTools) {
      const st = binaryStatuses[tool] ?? binaryStatuses[tool.toLowerCase()];
      if (!st) unchecked.push(tool);
      else if (!st.available) missing.push(tool);
    }
    if (missing.length > 0) {
      return { status: 'missing-deps', detail: `Missing local tool(s): ${missing.join(', ')}.` };
    }
    if (unchecked.length > 0) {
      return { status: 'needs-verification', detail: `Run Deps check to verify: ${unchecked.join(', ')}.` };
    }
  }
  if ((skill.brokenReferences || []).length > 0) {
    return { status: 'needs-verification', detail: `${skill.brokenReferences!.length} broken resource reference(s) detected.` };
  }
  if (skill.scripts.length > 0 && Object.keys(binaryStatuses).length === 0) {
    return { status: 'needs-verification', detail: 'Contains companion script(s); verify Companion Bridge & runtime.' };
  }
  return { status: 'verified', detail: 'All detected requirements verified.' };
}

export function parseSkillRecord(
  payload: ScannedSkillFilePayload,
  sourceLibrary: SkillSourceLibrary,
  sourceLabel: string,
  options?: {
    scope?: SkillRecord['scope'];
    pluginName?: string;
    imported?: boolean;
    enabled?: boolean;
    importMode?: SkillImportMode;
    sourceRoot?: string;
  }
): SkillRecord {
  const id = buildSkillId(sourceLibrary, payload.filePath);
  const folderName = inferSkillDirName(payload.relativePath, payload.filePath);
  const scope: SkillRecord['scope'] =
    options?.scope ??
    (sourceLibrary === 'claude-project'
      ? 'project'
      : sourceLibrary === 'claude-global'
      ? 'user'
      : sourceLibrary === 'plugin'
      ? 'plugin'
      : 'library');

  if (payload.error) {
    return {
      id,
      slug: normalizeSlug(folderName),
      name: folderName,
      description: payload.error,
      sourceLibrary,
      sourceLabel,
      scope,
      dirPath: payload.dirPath,
      filePath: payload.filePath,
      relativePath: payload.relativePath,
      category: inferCategory(payload.relativePath),
      pluginName: options?.pluginName,
      frontmatter: { raw: {}, unknownKeys: [] },
      rawFrontmatter: '',
      bodyLoaded: false,
      bodyCharCount: 0,
      contentHash: payload.sha256 || payload.contentHash || computeContentHash(payload.filePath),
      sha256: payload.sha256,
      mtimeMs: payload.mtimeMs,
      scripts: payload.scripts || [],
      references: payload.references || [],
      assets: payload.assets || [],
      brokenReferences: payload.brokenReferences || [],
      envVarNames: [],
      externalTools: [],
      mcpDependencies: [],
      dependencies: [],
      compatStatus: 'error',
      compatNotes: [payload.error],
      parseErrors: [payload.error],
      importMode: options?.importMode,
      imported: Boolean(options?.imported),
      enabled: Boolean(options?.enabled),
      inaccessible: true,
      sourceRoot: options?.sourceRoot,
      readinessStatus: 'error',
      scanError: payload.error,
    };
  }

  const parsed = parseSkillFrontmatter(payload.rawContent);
  const displayName = parsed.meta.name || folderName;
  const description = parsed.meta.description || extractFirstParagraph(parsed.body);
  const scripts = payload.scripts || [];
  const references = payload.references || [];
  const assets = payload.assets || [];
  const brokenReferences = detectBrokenResourceReferences(
    parsed.body,
    scripts,
    references,
    assets,
    payload.brokenReferences
  );
  const externalTools = detectExternalTools(parsed.body, scripts);
  const envVarNames = detectEnvVarNames(payload.rawContent);
  const mcpDependencies = detectMcpDependencies(parsed.body, parsed.meta.mcpServers);
  const compat = assessSkillCompatibility(
    parsed.meta,
    scripts,
    externalTools,
    mcpDependencies,
    parsed.parseErrors,
    false
  );
  if (brokenReferences.length > 0) {
    compat.notes.push(`Missing referenced resource(s): ${brokenReferences.slice(0, 5).join(', ')}`);
  }

  const fullHash = payload.sha256 || payload.contentHash || computeContentHash(payload.rawContent);
  const baseRec: SkillRecord = {
    id,
    slug: normalizeSlug(displayName),
    name: displayName,
    description,
    sourceLibrary,
    sourceLabel,
    scope,
    dirPath: payload.dirPath,
    filePath: payload.filePath,
    relativePath: payload.relativePath,
    category: inferCategory(payload.relativePath),
    pluginName: options?.pluginName,
    frontmatter: parsed.meta,
    rawFrontmatter: parsed.rawFrontmatter,
    body: parsed.body,
    rawContent: payload.rawContent,
    bodyLoaded: true,
    bodyCharCount: parsed.body.length,
    contentHash: fullHash,
    sha256: payload.sha256,
    mtimeMs: payload.mtimeMs,
    scripts,
    references,
    assets,
    brokenReferences,
    envVarNames,
    externalTools,
    mcpDependencies,
    dependencies: Array.from(new Set([...(parsed.meta.dependencies || []), ...externalTools])),
    compatStatus: compat.status,
    compatNotes: compat.notes,
    parseErrors: parsed.parseErrors,
    importMode: options?.importMode,
    imported: Boolean(options?.imported),
    enabled: Boolean(options?.enabled),
    inaccessible: false,
    sourceRoot: options?.sourceRoot,
  };
  baseRec.readinessStatus = computeSkillReadiness(baseRec).status;
  return baseRec;
}

/**
 * Flags identical content hashes with `duplicateOfId` WITHOUT merging or deleting distinct records.
 */
export function markDuplicateSkills(skills: SkillRecord[]): { records: SkillRecord[]; duplicateCount: number } {
  const firstByHash = new Map<string, string>();
  let duplicateCount = 0;
  const records = skills.map((s) => {
    const hash = s.sha256 || s.contentHash;
    if (s.inaccessible || !hash) return { ...s, duplicateOfId: undefined };
    const existing = firstByHash.get(hash);
    if (existing && existing !== s.id) {
      duplicateCount++;
      return { ...s, duplicateOfId: existing };
    }
    if (!existing) firstByHash.set(hash, s.id);
    return { ...s, duplicateOfId: undefined };
  });
  return { records, duplicateCount };
}

export function computeSkillDiscoveryStats(
  records: SkillRecord[],
  meta?: { scannedRoots?: number; directoriesSeen?: number; skillFilesFound?: number; duplicateFilesFound?: number }
): SkillDiscoveryStats {
  const uniqueDirs = new Set<string>();
  const uniqueNames = new Set<string>();
  const uniqueHashes = new Set<string>();

  const stats: SkillDiscoveryStats = {
    scannedRoots: meta?.scannedRoots ?? 1,
    directoriesSeen: meta?.directoriesSeen ?? 0,
    skillDirectories: 0,
    skillFilesFound: meta?.skillFilesFound ?? records.length,
    uniqueSkillRecords: records.length,
    uniqueSkillNames: 0,
    uniqueContentHashes: 0,
    duplicateFilesFound: meta?.duplicateFilesFound ?? records.filter((r) => Boolean(r.duplicateOfId)).length,
    parsedOk: 0,
    parseErrors: 0,
    inaccessibleFiles: 0,
    brokenReferenceFiles: 0,
    importedCount: 0,
    enabledCount: 0,
    disabledCount: 0,
    compatibleCount: 0,
    requiresLocalToolsCount: 0,
    requiresMcpCount: 0,
    incompatibleCount: 0,
  };

  for (const r of records) {
    if (r.dirPath) uniqueDirs.add(r.dirPath.replace(/\\/g, '/').replace(/\/$/, '').toLowerCase());
    if (r.slug || r.name) uniqueNames.add((r.slug || r.name).trim().toLowerCase());
    const h = r.sha256 || r.contentHash;
    if (h) uniqueHashes.add(h.toLowerCase());

    if (r.inaccessible) {
      stats.inaccessibleFiles++;
    } else if (r.parseErrors.length > 0) {
      stats.parseErrors++;
    } else {
      stats.parsedOk++;
    }
    if ((r.brokenReferences || []).length > 0) stats.brokenReferenceFiles++;
    if (r.imported) stats.importedCount++;
    if (r.enabled) stats.enabledCount++;
    else stats.disabledCount++;

    if (r.compatStatus === 'compatible' || r.compatStatus === 'partial') stats.compatibleCount++;
    else if (r.compatStatus === 'requires-local-tools') stats.requiresLocalToolsCount++;
    else if (r.compatStatus === 'requires-mcp') stats.requiresMcpCount++;
    else if (r.compatStatus === 'incompatible' || r.compatStatus === 'error') stats.incompatibleCount++;
  }
  stats.skillDirectories = uniqueDirs.size;
  stats.uniqueSkillNames = uniqueNames.size;
  stats.uniqueContentHashes = uniqueHashes.size;
  return stats;
}

/**
 * Matches a user prompt against ENABLED skills only (respecting `disableModelInvocation`).
 * Returns compact scored matches without loading bodies into the base prompt.
 */
export function matchSkillsForPrompt(
  prompt: string,
  skills: SkillRecord[],
  maxResults = 3
): Array<{ skill: SkillRecord; score: number; matchedTerms: string[] }> {
  const pLower = prompt.toLowerCase();
  const promptTokens = new Set(
    pLower
      .split(/[^a-z0-9_-]+/)
      .filter((t) => t.length >= 3)
  );
  if (promptTokens.size === 0) return [];

  const matches: Array<{ skill: SkillRecord; score: number; matchedTerms: string[] }> = [];

  for (const skill of skills) {
    if (!skill.enabled || skill.inaccessible) continue;
    if (skill.frontmatter.disableModelInvocation) continue;

    let score = 0;
    const matchedTerms = new Set<string>();

    // Direct slash or skill name mention
    const slugLower = skill.slug.toLowerCase();
    const nameLower = skill.name.toLowerCase();
    if (pLower.includes(`/${slugLower}`) || pLower.includes(`@${slugLower}`)) {
      score += 20;
      matchedTerms.add(skill.slug);
    } else if (slugLower.length >= 4 && pLower.includes(slugLower)) {
      score += 8;
      matchedTerms.add(skill.slug);
    } else if (nameLower.length >= 4 && pLower.includes(nameLower)) {
      score += 7;
      matchedTerms.add(skill.name);
    }

    // Description, tags, category keyword overlap
    const searchable = [
      skill.slug.replace(/[-_]/g, ' '),
      skill.name.replace(/[-_]/g, ' '),
      skill.description,
      skill.category || '',
      ...(skill.frontmatter.tags || []),
    ]
      .join(' ')
      .toLowerCase();

    const skillTokens = new Set(
      searchable
        .split(/[^a-z0-9]+/)
        .filter((t) => t.length >= 4 && !STOP_WORDS.has(t))
    );

    for (const tok of promptTokens) {
      if (tok.length < 4 || STOP_WORDS.has(tok)) continue;
      if (skillTokens.has(tok)) {
        score += 2;
        matchedTerms.add(tok);
      }
    }

    if (score >= 4 && matchedTerms.size > 0) {
      matches.push({ skill, score, matchedTerms: Array.from(matchedTerms).slice(0, 6) });
    }
  }

  return matches.sort((a, b) => b.score - a.score).slice(0, maxResults);
}

const STOP_WORDS = new Set([
  'this', 'that', 'with', 'from', 'into', 'your', 'have', 'will', 'what', 'when', 'where',
  'about', 'make', 'help', 'need', 'want', 'using', 'used', 'file', 'files', 'code', 'project',
  'also', 'just', 'like', 'some', 'more', 'very', 'here', 'there', 'then', 'than', 'them',
  'only', 'does', 'should', 'would', 'could', 'please', 'create', 'build', 'work',
]);

/**
 * Formats ONLY compact metadata for the base system prompt (never dumps 111 full SKILL.md bodies).
 */
export function buildCompactSkillCatalogPrompt(
  skills: SkillRecord[],
  maxItems = 40,
  options?: { mode?: 'automatic' | 'manual' | 'disabled'; excludedIds?: string[] }
): string {
  const mode = options?.mode ?? 'manual';
  if (mode === 'disabled') return '';
  const excludedSet = new Set(options?.excludedIds || []);
  const eligible = skills.filter((s) => {
    if (s.inaccessible || excludedSet.has(s.id) || s.frontmatter.disableModelInvocation) return false;
    return mode === 'automatic' ? true : s.enabled;
  });
  if (eligible.length === 0) return '';
  const shown = eligible.slice(0, maxItems);
  const lines = shown.map((s) => {
    const desc = (s.description || '').replace(/\s+/g, ' ').slice(0, 120);
    const extras: string[] = [];
    if (s.scripts.length) extras.push(`${s.scripts.length} script(s)`);
    if (s.mcpDependencies.length) extras.push(`mcp:${s.mcpDependencies.join(',')}`);
    const suffix = extras.length ? ` [${extras.join(', ')}]` : '';
    return `- ${s.slug} (${s.sourceLibrary}): ${desc}${suffix}`;
  });
  const label = mode === 'automatic' ? 'available' : 'enabled';
  const overflow = eligible.length > maxItems ? `\n... (+${eligible.length - maxItems} more ${label} skills; call ActivateSkill by name)` : '';
  return `Available Skills (compact catalog — call ActivateSkill tool to load full instructions when relevant):\n${lines.join('\n')}${overflow}`;
}

/**
 * Formats full instructions of currently activated skills ONLY.
 */
export function buildActivatedSkillsPrompt(
  skills: SkillRecord[],
  activations: SkillActivationRecord[]
): string {
  const activeIds = new Set(activations.filter((a) => a.active).map((a) => a.skillId));
  if (activeIds.size === 0) return '';
  const blocks: string[] = [];
  for (const s of skills) {
    if (!activeIds.has(s.id) || !s.body) continue;
    const resources = [
      ...s.scripts.map((r) => `script:${r}`),
      ...s.references.map((r) => `ref:${r}`),
      ...s.assets.map((r) => `asset:${r}`),
    ];
    const resourceLine = resources.length
      ? `\nCompanion resources (relative to ${s.dirPath}): ${resources.slice(0, 20).join(', ')}`
      : '';
    blocks.push(
      `### Active Skill: ${s.name} (${s.sourceLibrary})\nSource: ${s.filePath}${resourceLine}\n\n${s.body}`
    );
  }
  return blocks.join('\n\n---\n\n');
}

/**
 * Safe relative resource path resolver rejecting traversal (`..`) and absolute escapes.
 */
export function resolveSafeSkillResourcePath(skill: SkillRecord, relPath: string): string | null {
  const cleaned = String(relPath || '').replace(/\\/g, '/').trim();
  if (!cleaned || cleaned.startsWith('/') || /^[a-zA-Z]:/.test(cleaned) || cleaned.includes('\0')) {
    return null;
  }
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.some((p) => p === '..' || p === '.')) return null;
  const known = new Set([...skill.scripts, ...skill.references, ...skill.assets].map((p) => p.replace(/\\/g, '/')));
  // Allow either listed companion resources or clean nested relative paths under the skill dir
  if (known.has(cleaned) || parts.length >= 1) {
    return `${skill.dirPath.replace(/[\\/]+$/, '')}/${parts.join('/')}`;
  }
  return null;
}

/**
 * Exports skill definitions (metadata + instructions, NO raw secrets) as portable JSON.
 */
export function exportSkillsManifest(skills: SkillRecord[]): string {
  return JSON.stringify(
    {
      format: 'tricode-skills-export-v1',
      exportedAt: new Date().toISOString(),
      count: skills.length,
      skills: skills.map((s) => ({
        name: s.name,
        slug: s.slug,
        sourceLibrary: s.sourceLibrary,
        category: s.category,
        description: s.description,
        compatStatus: s.compatStatus,
        frontmatter: s.frontmatter.raw,
        unknownKeys: s.frontmatter.unknownKeys,
        scripts: s.scripts,
        references: s.references,
        assets: s.assets,
        externalTools: s.externalTools,
        mcpDependencies: s.mcpDependencies,
        envVarNames: s.envVarNames,
        contentHash: s.contentHash,
        enabled: s.enabled,
        importMode: s.importMode,
      })),
    },
    null,
    2
  );
}
