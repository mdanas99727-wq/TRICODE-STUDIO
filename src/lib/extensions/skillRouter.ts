/**
 * Central Automatic Skill Discovery & Routing Engine.
 *
 * Pure, provider-agnostic, dependency-aware, cached multi-skill router:
 * - Default mode is `automatic`: every valid, compatible, non-excluded skill is searchable
 *   without requiring manual per-skill enablement.
 * - Hybrid relevance scoring over slug, name, description, YAML frontmatter tags/category/tools,
 *   instruction summary excerpts, and dependency/tool mentions.
 * - Hash/mtime metadata cache avoids re-tokenizing unchanged SKILL.md entries across prompts.
 * - Dependency-aware gating skips skills missing checked tools, MCP servers, or broken resources
 *   and records clear reasons so the router can substitute compatible alternatives.
 * - Multi-skill orchestration orders selections (planning -> execution -> post-process),
 *   deduplicates identical hashes, detects conflicting directives, and resolves priority.
 * - Never executes scripts, never installs dependencies, never injects all 111 bodies.
 */

import type {
  SkillActivationMode,
  SkillLifecycleState,
  SkillRecord,
} from '../../shared/types.js';
import type { LocalBinaryStatus } from './dependencyResolver.js';

export type SkillStage = 'planning' | 'execution' | 'post-process';

export interface SkillMetadataIndexEntry {
  cacheKey: string;
  skillId: string;
  slugLower: string;
  nameLower: string;
  highSignalTokens: Set<string>;
  descriptionTokens: Set<string>;
  bodyTokens: Set<string>;
  toolTokens: Set<string>;
  categories: string[];
  summaryExcerpt: string;
  directiveFlags: Set<string>;
  stage: SkillStage;
}

export interface SkillRouterCache {
  entries: Map<string, SkillMetadataIndexEntry>;
}

export interface TaskContextAnalysis {
  rawPrompt: string;
  lowerPrompt: string;
  tokens: string[];
  tokenSet: Set<string>;
  categories: string[];
  explicitMentions: string[];
  toolMentions: string[];
}

export interface RoutedSkillSelection {
  skill: SkillRecord;
  score: number;
  matchedTerms: string[];
  selectionReason: string;
  stage: SkillStage;
  priorityOrder: number;
  prioritySource: string;
  explicitlyMentioned: boolean;
  needsLazyBodyLoad: boolean;
  dependencyWarnings: string[];
}

export interface BlockedSkillCandidate {
  skill: SkillRecord;
  score: number;
  reasons: string[];
  category: 'inaccessible' | 'missing-deps' | 'missing-mcp' | 'broken-refs' | 'parse-error';
}

export interface SkillConflictNote {
  skillIds: string[];
  skillNames: string[];
  kind: 'duplicate-hash' | 'directive-conflict' | 'same-slug';
  resolution: string;
}

export interface SkillRouterInput {
  prompt: string;
  skills: SkillRecord[];
  mode?: SkillActivationMode;
  maxSkills?: number;
  excludedSkillIds?: string[];
  binaryStatuses?: Record<string, LocalBinaryStatus>;
  connectedMcpServers?: string[];
  activeSkillIds?: string[];
  cache?: SkillRouterCache;
  /** Optional explicit user request to override exclusions/manual mode for a named skill */
  allowExplicitMention?: boolean;
}

export interface SkillRouterResult {
  mode: SkillActivationMode;
  task: TaskContextAnalysis;
  selected: RoutedSkillSelection[];
  skippedBlocked: BlockedSkillCandidate[];
  shortlist: Array<{ skill: SkillRecord; score: number; matchedTerms: string[] }>;
  conflicts: SkillConflictNote[];
  eligibleCount: number;
  excludedCount: number;
  cacheHits: number;
  cacheMisses: number;
  durationMs: number;
}

const ROUTER_STOP_WORDS = new Set([
  'this', 'that', 'with', 'from', 'into', 'your', 'have', 'will', 'what', 'when', 'where',
  'about', 'make', 'help', 'need', 'want', 'using', 'used', 'file', 'files', 'code', 'project',
  'also', 'just', 'like', 'some', 'more', 'very', 'here', 'there', 'then', 'than', 'them',
  'only', 'does', 'should', 'would', 'could', 'please', 'create', 'build', 'work', 'prepare',
  'good', 'best', 'task', 'user', 'tell', 'show', 'give', 'take', 'into', 'over', 'after',
  'before', 'during', 'through', 'between', 'which', 'while', 'they', 'their', 'been', 'were',
  'being', 'such', 'each', 'other', 'both', 'most', 'very', 'even', 'back', 'still', 'also',
  'well', 'way', 'time', 'first', 'next', 'last', 'then', 'now', 'all', 'any', 'can', 'for',
  'not', 'but', 'are', 'was', 'has', 'had', 'and', 'the', 'you', 'our', 'its', 'one', 'two',
]);

const CATEGORY_PATTERNS: Array<{ category: string; regex: RegExp }> = [
  { category: 'video', regex: /\b(video|clip|footage|render|timeline|ffmpeg|ffprobe|cut|trim|transcode|codec|mp4|mkv|webm|montage|reel|edit(?:ing)?)\b/i },
  { category: 'blender', regex: /\b(blender|3d|rig(?:ging)?|mesh|shader|cycles|eevee|bpy|camera|keyframe|animation|animate|scene|lighting|viewport)\b/i },
  { category: 'audio', regex: /\b(audio|subtitle|subtitles|srt|ass|vtt|caption|captions|whisper|transcribe|voiceover|tts|music|sound|mix|loudness|normalize)\b/i },
  { category: 'image', regex: /\b(image|images|thumbnail|poster|sprite|resize|crop|convert|png|webp|jpeg|imagemagick|magick|svg|upscale|ocr)\b/i },
  { category: 'python', regex: /\b(python|pip|pytest|venv|django|fastapi|flask|pandas|numpy|torch|script\.py)\b/i },
  { category: 'web', regex: /\b(react|vite|next\.?js|tailwind|css|html|typescript|tsx|jsx|frontend|browser|ui|component|accessibility|responsive)\b/i },
  { category: 'backend', regex: /\b(express|node\.?js|api|endpoint|rest|graphql|server|webhook|auth|oauth|jwt|middleware|backend)\b/i },
  { category: 'database', regex: /\b(sql|postgres|postgresql|mysql|sqlite|firestore|firebase|drizzle|prisma|schema|migration|index|query|database)\b/i },
  { category: 'testing', regex: /\b(test|tests|testing|unit|integration|playwright|vitest|jest|assert|coverage|debug|repro|fix|bug)\b/i },
  { category: 'security', regex: /\b(security|audit|vulnerability|xss|csrf|ssrf|injection|secret|redact|permission|sandbox|traversal|cve)\b/i },
  { category: 'devops', regex: /\b(docker|container|kubernetes|ci|cd|github|workflow|deploy|nginx|linux|bash|powershell|shell|git)\b/i },
  { category: 'docs', regex: /\b(docs|documentation|readme|guide|markdown|spec|architecture|plan|diagram|summary|report)\b/i },
];

const KNOWN_TOOL_NAMES = [
  'blender', 'ffmpeg', 'ffprobe', 'python', 'node', 'powershell',
  'bash', 'git', 'yt-dlp', 'whisper', 'imagemagick', 'docker', 'claude',
];

const DIRECTIVE_PAIRS: Array<{ keyA: string; rxA: RegExp; keyB: string; rxB: RegExp; label: string }> = [
  {
    keyA: 'no-edit-originals',
    rxA: /\b(never modify|do not modify|read[- ]only|immutable|preserve originals?)\b/i,
    keyB: 'overwrite-in-place',
    rxB: /\b(overwrite in[- ]place|modify directly|edit originals? in[- ]place)\b/i,
    label: 'preserve-originals vs overwrite-in-place',
  },
  {
    keyA: 'strict-concise',
    rxA: /\b(ultra[- ]concise|one[- ]line only|terse output)\b/i,
    keyB: 'verbose-full',
    rxB: /\b(always explain every step|verbose detailed walkthrough|long[- ]form explanation)\b/i,
    label: 'concise vs verbose response style',
  },
  {
    keyA: 'no-shell',
    rxA: /\b(never run shell|no bash|avoid terminal commands)\b/i,
    keyB: 'shell-first',
    rxB: /\b(always run bash|execute via cli first|run shell script directly)\b/i,
    label: 'no-shell vs shell-first execution',
  },
];

const PLANNING_REGEX = /\b(plan|architect|design|spec|audit|review|inspect|analyze|research|director|storyboard)\b/i;
const POST_PROCESS_REGEX = /\b(ffmpeg|transcode|encode|export|mux|subtitle|caption|loudness|compress|deploy|publish|verify|test|lint|check)\b/i;

export function createSkillRouterCache(): SkillRouterCache {
  return { entries: new Map() };
}

function tokenize(text: string, minLen = 3): string[] {
  if (!text) return [];
  const raw = text
    .toLowerCase()
    .split(/[^a-z0-9_+.-]+/)
    .map((t) => t.replace(/^[.-]+|[.-]+$/g, ''))
    .filter((t) => t.length >= minLen && !ROUTER_STOP_WORDS.has(t));
  return raw;
}

function stemToken(tok: string): string {
  if (tok.length <= 4) return tok;
  if (tok.endsWith('ing') && tok.length > 5) return tok.slice(0, -3);
  if (tok.endsWith('ers') && tok.length > 5) return tok.slice(0, -3);
  if (tok.endsWith('ed') && tok.length > 4) return tok.slice(0, -2);
  if (tok.endsWith('es') && tok.length > 4) return tok.slice(0, -2);
  if (tok.endsWith('s') && tok.length > 4 && !tok.endsWith('ss')) return tok.slice(0, -1);
  return tok;
}

function inferCategories(text: string): string[] {
  const found: string[] = [];
  for (const { category, regex } of CATEGORY_PATTERNS) {
    if (regex.test(text)) found.push(category);
  }
  return found;
}

function inferStage(skill: SkillRecord): SkillStage {
  const hay = `${skill.slug} ${skill.name} ${skill.description}`.toLowerCase();
  if (POST_PROCESS_REGEX.test(hay)) return 'post-process';
  if (PLANNING_REGEX.test(hay)) return 'planning';
  return 'execution';
}

function extractSummaryExcerpt(body?: string): string {
  if (!body) return '';
  const cleaned = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/[#>*_`[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, 600);
}

function sourcePriorityWeight(skill: SkillRecord): { weight: number; label: string } {
  if (skill.scope === 'project' || skill.sourceLibrary === 'claude-project') {
    return { weight: 30, label: 'project' };
  }
  if (skill.scope === 'user' || skill.sourceLibrary === 'claude-global') {
    return { weight: 20, label: 'global-claude' };
  }
  if (skill.imported && skill.importMode === 'copy') {
    return { weight: 15, label: 'managed-copy' };
  }
  if (skill.sourceLibrary === 'hermes') {
    return { weight: 10, label: 'hermes' };
  }
  return { weight: 5, label: skill.sourceLibrary };
}

function buildCacheKey(skill: SkillRecord): string {
  return `${skill.id}::${skill.sha256 || skill.contentHash || ''}::${skill.mtimeMs ?? 0}::${skill.bodyLoaded ? 1 : 0}`;
}

export function getIndexedSkillMetadata(
  skill: SkillRecord,
  cache?: SkillRouterCache
): { entry: SkillMetadataIndexEntry; cacheHit: boolean } {
  const key = buildCacheKey(skill);
  if (cache) {
    const hit = cache.entries.get(skill.id);
    if (hit && hit.cacheKey === key) {
      return { entry: hit, cacheHit: true };
    }
  }

  const rawKeywords = skill.frontmatter.raw?.keywords;
  const highSignalText = [
    skill.slug.replace(/[-_]/g, ' '),
    skill.name.replace(/[-_]/g, ' '),
    skill.category || '',
    ...(skill.frontmatter.tags || []),
    ...(Array.isArray(rawKeywords)
      ? rawKeywords.map(String)
      : typeof rawKeywords === 'string'
      ? [rawKeywords]
      : []),
  ].join(' ');

  const descText = skill.description || '';
  const summaryExcerpt = extractSummaryExcerpt(skill.body);
  const bodySample = (skill.body || '').slice(0, 3000);
  const toolText = [
    ...skill.externalTools,
    ...skill.mcpDependencies,
    ...(skill.frontmatter.allowedTools || []),
    ...skill.scripts,
  ].join(' ');

  const highSignalTokens = new Set<string>();
  for (const t of tokenize(highSignalText, 3)) {
    highSignalTokens.add(t);
    highSignalTokens.add(stemToken(t));
  }

  const descriptionTokens = new Set<string>();
  for (const t of tokenize(descText, 3)) {
    descriptionTokens.add(t);
    descriptionTokens.add(stemToken(t));
  }

  const bodyTokens = new Set<string>();
  for (const t of tokenize(bodySample, 4)) {
    bodyTokens.add(t);
    bodyTokens.add(stemToken(t));
  }

  const toolTokens = new Set<string>();
  for (const t of tokenize(toolText, 3)) {
    toolTokens.add(t);
  }

  const directiveFlags = new Set<string>();
  const directiveHay = `${descText}\n${bodySample}`;
  for (const pair of DIRECTIVE_PAIRS) {
    if (pair.rxA.test(directiveHay)) directiveFlags.add(pair.keyA);
    if (pair.rxB.test(directiveHay)) directiveFlags.add(pair.keyB);
  }

  const entry: SkillMetadataIndexEntry = {
    cacheKey: key,
    skillId: skill.id,
    slugLower: skill.slug.toLowerCase(),
    nameLower: skill.name.toLowerCase(),
    highSignalTokens,
    descriptionTokens,
    bodyTokens,
    toolTokens,
    categories: inferCategories(`${highSignalText} ${descText} ${toolText} ${summaryExcerpt}`),
    summaryExcerpt,
    directiveFlags,
    stage: inferStage(skill),
  };

  if (cache) {
    cache.entries.set(skill.id, entry);
  }
  return { entry, cacheHit: false };
}

export function analyzeTaskContext(prompt: string): TaskContextAnalysis {
  const rawPrompt = String(prompt || '').trim();
  const lowerPrompt = rawPrompt.toLowerCase();
  const tokens = tokenize(rawPrompt, 3);
  const tokenSet = new Set<string>();
  for (const t of tokens) {
    tokenSet.add(t);
    tokenSet.add(stemToken(t));
  }

  const explicitMentions = new Set<string>();
  for (const m of rawPrompt.matchAll(/(?:^|\s)[/@]([a-zA-Z0-9][a-zA-Z0-9._-]{1,64})/g)) {
    explicitMentions.add(m[1].toLowerCase());
  }

  const toolMentions = KNOWN_TOOL_NAMES.filter((t) => {
    const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`\\b${escaped}\\b`, 'i').test(rawPrompt);
  });

  return {
    rawPrompt,
    lowerPrompt,
    tokens,
    tokenSet,
    categories: inferCategories(rawPrompt),
    explicitMentions: Array.from(explicitMentions),
    toolMentions,
  };
}

/**
 * Evaluates whether a skill is blocked by missing checked dependencies, MCP servers,
 * broken references, or unreadable files.
 */
export function evaluateSkillBlockers(
  skill: SkillRecord,
  binaryStatuses: Record<string, LocalBinaryStatus> = {},
  connectedMcpServers: string[] = []
): BlockedSkillCandidate | null {
  if (skill.inaccessible) {
    return {
      skill,
      score: 0,
      reasons: [skill.scanError || 'SKILL.md is unreadable or inaccessible on disk.'],
      category: 'inaccessible',
    };
  }
  if (skill.compatStatus === 'error') {
    return {
      skill,
      score: 0,
      reasons: [skill.parseErrors[0] || skill.scanError || 'SKILL.md could not be parsed cleanly.'],
      category: 'parse-error',
    };
  }
  if ((skill.brokenReferences || []).length > 0) {
    return {
      skill,
      score: 0,
      reasons: [`Broken resource reference(s): ${skill.brokenReferences!.slice(0, 4).join(', ')}`],
      category: 'broken-refs',
    };
  }

  // Only treat local tools as blocking when the user has actually probed binaries (binaryStatuses populated)
  const hasBinaryProbe = Object.keys(binaryStatuses).length > 0;
  if (hasBinaryProbe && skill.externalTools.length > 0) {
    const missing: string[] = [];
    for (const tool of skill.externalTools) {
      const st = binaryStatuses[tool] ?? binaryStatuses[tool.toLowerCase()];
      if (st && !st.available) missing.push(tool);
    }
    if (missing.length > 0) {
      return {
        skill,
        score: 0,
        reasons: [`Missing required local tool(s): ${missing.join(', ')}`],
        category: 'missing-deps',
      };
    }
  }

  if (skill.mcpDependencies.length > 0) {
    const connectedSet = new Set(connectedMcpServers.map((n) => n.toLowerCase()));
    const missingMcp = skill.mcpDependencies.filter((m) => !connectedSet.has(m.toLowerCase()));
    if (missingMcp.length > 0) {
      return {
        skill,
        score: 0,
        reasons: [`Requires connected MCP server(s): ${missingMcp.join(', ')}`],
        category: 'missing-mcp',
      };
    }
  }

  return null;
}

/**
 * Computes the honest UI & runtime lifecycle state for a skill.
 * In `automatic` mode, valid non-excluded skills are `available` (NOT `OFF`).
 */
export function classifySkillLifecycleState(
  skill: SkillRecord,
  opts: {
    mode?: SkillActivationMode;
    excludedIds?: Set<string> | string[];
    activeIds?: Set<string> | string[];
    binaryStatuses?: Record<string, LocalBinaryStatus>;
    connectedMcpServers?: string[];
  } = {}
): { state: SkillLifecycleState; reason: string } {
  const mode = opts.mode ?? 'automatic';
  const excludedSet =
    opts.excludedIds instanceof Set ? opts.excludedIds : new Set(opts.excludedIds || []);
  const activeSet =
    opts.activeIds instanceof Set ? opts.activeIds : new Set(opts.activeIds || []);

  if (activeSet.has(skill.id)) {
    return { state: 'active', reason: 'Selected and loaded for current task.' };
  }
  if (excludedSet.has(skill.id)) {
    return { state: 'disabled', reason: 'Excluded by user from automatic activation.' };
  }
  if (mode === 'disabled') {
    return { state: 'disabled', reason: 'Automatic Skills Engine is disabled.' };
  }
  if (mode === 'manual' && !skill.enabled) {
    return { state: 'disabled', reason: 'Disabled in Manual mode (enable to use).' };
  }

  const blocker = evaluateSkillBlockers(skill, opts.binaryStatuses, opts.connectedMcpServers);
  if (blocker) {
    return { state: 'blocked', reason: blocker.reasons.join('; ') };
  }

  if (skill.frontmatter.disableModelInvocation && mode === 'automatic') {
    return { state: 'disabled', reason: 'Skill metadata disables automatic model invocation.' };
  }

  return {
    state: 'available',
    reason:
      mode === 'automatic'
        ? 'Eligible for automatic discovery & routing.'
        : 'Enabled in Manual mode.',
  };
}

/**
 * Central Automatic Skill Router: analyzes the user request, searches all eligible skills,
 * checks dependencies, handles conflicts & ordering, and returns only relevant selections.
 */
export function routeSkillsForTask(input: SkillRouterInput): SkillRouterResult {
  const startedAt = Date.now();
  const mode: SkillActivationMode = input.mode ?? 'automatic';
  const maxSkills = Math.min(Math.max(Math.round(input.maxSkills ?? 3), 1), 8);
  const excludedSet = new Set(input.excludedSkillIds || []);
  const binaryStatuses = input.binaryStatuses || {};
  const connectedMcpServers = input.connectedMcpServers || [];
  const task = analyzeTaskContext(input.prompt);

  let cacheHits = 0;
  let cacheMisses = 0;
  let eligibleCount = 0;
  let excludedCount = 0;

  if (mode === 'disabled' && !input.allowExplicitMention) {
    return {
      mode,
      task,
      selected: [],
      skippedBlocked: [],
      shortlist: [],
      conflicts: [],
      eligibleCount: 0,
      excludedCount: input.skills.length,
      cacheHits: 0,
      cacheMisses: 0,
      durationMs: Date.now() - startedAt,
    };
  }

  if (task.tokens.length === 0 && task.explicitMentions.length === 0) {
    return {
      mode,
      task,
      selected: [],
      skippedBlocked: [],
      shortlist: [],
      conflicts: [],
      eligibleCount: 0,
      excludedCount: 0,
      cacheHits: 0,
      cacheMisses: 0,
      durationMs: Date.now() - startedAt,
    };
  }

  interface ScoredCandidate {
    skill: SkillRecord;
    entry: SkillMetadataIndexEntry;
    score: number;
    matchedTerms: string[];
    explicitlyMentioned: boolean;
    reasons: string[];
    blocker: BlockedSkillCandidate | null;
    dependencyWarnings: string[];
  }

  const candidates: ScoredCandidate[] = [];

  for (const skill of input.skills) {
    const isExcluded = excludedSet.has(skill.id);
    const { entry, cacheHit } = getIndexedSkillMetadata(skill, input.cache);
    if (cacheHit) cacheHits++;
    else cacheMisses++;

    const explicitlyMentioned =
      task.explicitMentions.includes(entry.slugLower) ||
      task.explicitMentions.includes(entry.nameLower);

    // Explicit user exclusions ALWAYS override automatic selection (never auto-select excluded skills).
    if (isExcluded) {
      excludedCount++;
      continue;
    }

    if (mode === 'disabled' && !(input.allowExplicitMention && explicitlyMentioned)) {
      excludedCount++;
      continue;
    }

    if (mode === 'manual' && !skill.enabled && !explicitlyMentioned) {
      excludedCount++;
      continue;
    }

    if (skill.frontmatter.disableModelInvocation && !explicitlyMentioned) {
      excludedCount++;
      continue;
    }

    eligibleCount++;

    let score = 0;
    const matchedTerms = new Set<string>();
    const reasons: string[] = [];

    if (explicitlyMentioned) {
      score += 30;
      matchedTerms.add(skill.slug);
      reasons.push('explicitly mentioned');
    } else if (entry.slugLower.length >= 4 && task.lowerPrompt.includes(entry.slugLower)) {
      score += 12;
      matchedTerms.add(skill.slug);
      reasons.push('slug match');
    } else if (entry.nameLower.length >= 4 && task.lowerPrompt.includes(entry.nameLower)) {
      score += 10;
      matchedTerms.add(skill.name);
      reasons.push('name match');
    }

    let highHits = 0;
    let descHits = 0;
    let bodyHits = 0;
    const seenStems = new Set<string>();

    for (const rawTok of task.tokens) {
      const st = stemToken(rawTok);
      if (seenStems.has(st)) continue;
      seenStems.add(st);

      if (entry.highSignalTokens.has(rawTok) || entry.highSignalTokens.has(st)) {
        score += 5;
        highHits++;
        matchedTerms.add(rawTok);
      } else if (entry.descriptionTokens.has(rawTok) || entry.descriptionTokens.has(st)) {
        score += 3;
        descHits++;
        matchedTerms.add(rawTok);
      } else if (entry.toolTokens.has(rawTok)) {
        score += 4;
        matchedTerms.add(rawTok);
        reasons.push(`tool:${rawTok}`);
      } else if (rawTok.length >= 4 && (entry.bodyTokens.has(rawTok) || entry.bodyTokens.has(st))) {
        score += 1.25;
        bodyHits++;
        if (matchedTerms.size < 6) matchedTerms.add(rawTok);
      }
    }

    if (highHits > 0) reasons.push(`name/tag match (${highHits})`);
    if (descHits > 0) reasons.push(`description match (${descHits})`);
    if (bodyHits >= 2) reasons.push(`instruction match (${bodyHits})`);

    // Category alignment bonus
    const sharedCategories = task.categories.filter((c) => entry.categories.includes(c));
    if (sharedCategories.length > 0 && (highHits > 0 || descHits > 0 || bodyHits > 0 || explicitlyMentioned)) {
      score += sharedCategories.length * 2.5;
      reasons.push(`category:${sharedCategories.join(',')}`);
    }

    // Explicit tool mentions boost matching tool-dependent skills
    const matchedTools = task.toolMentions.filter(
      (t) =>
        skill.externalTools.some((et) => et.toLowerCase() === t.toLowerCase()) ||
        entry.toolTokens.has(t.toLowerCase())
    );
    if (matchedTools.length > 0) {
      score += matchedTools.length * 3;
      for (const mt of matchedTools) matchedTerms.add(mt);
    }

    // Gate minimum threshold so irrelevant tasks select zero skills
    const passesThreshold = explicitlyMentioned || score >= 6;
    if (!passesThreshold || matchedTerms.size === 0) continue;

    // Dependency & resource integrity check
    const blocker = evaluateSkillBlockers(skill, binaryStatuses, connectedMcpServers);
    const dependencyWarnings: string[] = [];
    if (!blocker && skill.externalTools.length > 0 && Object.keys(binaryStatuses).length === 0) {
      dependencyWarnings.push(`Unverified local tool(s): ${skill.externalTools.join(', ')}`);
    }

    candidates.push({
      skill,
      entry,
      score: Math.round(score * 100) / 100,
      matchedTerms: Array.from(matchedTerms).slice(0, 6),
      explicitlyMentioned,
      reasons: reasons.length > 0 ? reasons : ['relevance score'],
      blocker,
      dependencyWarnings,
    });
  }

  // Sort by explicit mention -> score -> source priority
  candidates.sort((a, b) => {
    if (a.explicitlyMentioned !== b.explicitlyMentioned) {
      return a.explicitlyMentioned ? -1 : 1;
    }
    if (b.score !== a.score) return b.score - a.score;
    return sourcePriorityWeight(b.skill).weight - sourcePriorityWeight(a.skill).weight;
  });

  const skippedBlocked: BlockedSkillCandidate[] = [];
  const conflicts: SkillConflictNote[] = [];
  const chosen: ScoredCandidate[] = [];
  const seenHashes = new Set<string>();
  const seenSlugs = new Set<string>();

  for (const cand of candidates) {
    if (cand.blocker) {
      skippedBlocked.push({
        ...cand.blocker,
        score: cand.score,
      });
      continue;
    }

    if (chosen.length >= maxSkills) continue;

    const hashKey = cand.skill.sha256 || cand.skill.contentHash;
    if (hashKey && seenHashes.has(hashKey)) {
      const winner = chosen.find((c) => (c.skill.sha256 || c.skill.contentHash) === hashKey);
      conflicts.push({
        skillIds: [winner?.skill.id || '', cand.skill.id].filter(Boolean),
        skillNames: [winner?.skill.name || '', cand.skill.name].filter(Boolean),
        kind: 'duplicate-hash',
        resolution: `Skipped duplicate copy "${cand.skill.name}" (kept "${winner?.skill.name || cand.skill.name}" by priority).`,
      });
      continue;
    }

    if (seenSlugs.has(cand.entry.slugLower)) {
      const winner = chosen.find((c) => c.entry.slugLower === cand.entry.slugLower);
      conflicts.push({
        skillIds: [winner?.skill.id || '', cand.skill.id].filter(Boolean),
        skillNames: [winner?.skill.name || '', cand.skill.name].filter(Boolean),
        kind: 'same-slug',
        resolution: `Resolved same-slug collision in favor of "${winner?.skill.name}" (${winner ? sourcePriorityWeight(winner.skill).label : 'higher score'}).`,
      });
      continue;
    }

    // Check mutually conflicting directive pairs with already chosen skills
    for (const prev of chosen) {
      for (const pair of DIRECTIVE_PAIRS) {
        const aHit =
          (prev.entry.directiveFlags.has(pair.keyA) && cand.entry.directiveFlags.has(pair.keyB)) ||
          (prev.entry.directiveFlags.has(pair.keyB) && cand.entry.directiveFlags.has(pair.keyA));
        if (aHit) {
          conflicts.push({
            skillIds: [prev.skill.id, cand.skill.id],
            skillNames: [prev.skill.name, cand.skill.name],
            kind: 'directive-conflict',
            resolution: `Conflict (${pair.label}): prioritizing "${prev.skill.name}" (score ${prev.score}, ${sourcePriorityWeight(prev.skill).label}) over "${cand.skill.name}".`,
          });
        }
      }
    }

    if (hashKey) seenHashes.add(hashKey);
    seenSlugs.add(cand.entry.slugLower);
    chosen.push(cand);
  }

  // Order multi-skill orchestration cleanly: planning -> execution -> post-process
  const stageRank: Record<SkillStage, number> = {
    planning: 0,
    execution: 1,
    'post-process': 2,
  };
  const ordered = [...chosen].sort((a, b) => {
    const sr = stageRank[a.entry.stage] - stageRank[b.entry.stage];
    if (sr !== 0) return sr;
    return b.score - a.score;
  });

  const selected: RoutedSkillSelection[] = ordered.map((c, idx) => ({
    skill: c.skill,
    score: c.score,
    matchedTerms: c.matchedTerms,
    selectionReason: c.reasons.slice(0, 3).join(' · '),
    stage: c.entry.stage,
    priorityOrder: idx + 1,
    prioritySource: sourcePriorityWeight(c.skill).label,
    explicitlyMentioned: c.explicitlyMentioned,
    needsLazyBodyLoad: !c.skill.body,
    dependencyWarnings: c.dependencyWarnings,
  }));

  const shortlist = candidates
    .filter((c) => !c.blocker)
    .slice(0, 6)
    .map((c) => ({ skill: c.skill, score: c.score, matchedTerms: c.matchedTerms }));

  return {
    mode,
    task,
    selected,
    skippedBlocked,
    shortlist,
    conflicts,
    eligibleCount,
    excludedCount,
    cacheHits,
    cacheMisses,
    durationMs: Date.now() - startedAt,
  };
}

/**
 * Formats ONLY the routed skills' full instructions for prompt injection.
 * Preserves original paths, companion resource lists, priority order, and conflict resolutions.
 */
export function buildSkillRouterPromptBlock(
  result: SkillRouterResult,
  loadedBodiesById: Record<string, string> = {}
): string {
  if (result.selected.length === 0) return '';

  const sections: string[] = [];
  for (const item of result.selected) {
    const body = (loadedBodiesById[item.skill.id] ?? item.skill.body ?? '').trim();
    if (!body) continue;
    const resources = [
      ...item.skill.scripts.map((r) => `script:${r}`),
      ...item.skill.references.map((r) => `ref:${r}`),
      ...item.skill.assets.map((r) => `asset:${r}`),
    ];
    const resourceLine = resources.length
      ? `\nCompanion resources (relative to ${item.skill.dirPath}): ${resources.slice(0, 20).join(', ')}`
      : '';
    const warnLine = item.dependencyWarnings.length
      ? `\nDependency note: ${item.dependencyWarnings.join('; ')}`
      : '';
    sections.push(
      `### [Priority ${item.priorityOrder} · ${item.stage}] Skill: ${item.skill.name} (${item.skill.sourceLibrary})\nReason: ${item.selectionReason} (matched: ${item.matchedTerms.join(', ')})\nSource: ${item.skill.filePath}${resourceLine}${warnLine}\n\n${body}`
    );
  }

  if (sections.length === 0) return '';

  const conflictBlock =
    result.conflicts.length > 0
      ? `\n\nInstruction Priority & Conflict Resolution:\n${result.conflicts.map((c) => `- ${c.resolution}`).join('\n')}`
      : '';

  return `<activated_skills mode="${result.mode}">\nFollow the activated skill instructions in priority order. Original skill files are read-only; apply global permission checks before running any local tools or scripts.\n\n${sections.join('\n\n---\n\n')}${conflictBlock}\n</activated_skills>`;
}

/**
 * Compact metadata shortlist for optional AI-assisted reranking without extra token bloat.
 */
export function buildSkillShortlistPrompt(result: SkillRouterResult): string {
  if (result.shortlist.length === 0) return '';
  return result.shortlist
    .map(
      (item) =>
        `- ${item.skill.slug} (score ${item.score}): ${(item.skill.description || '').replace(/\s+/g, ' ').slice(0, 110)}`
    )
    .join('\n');
}

/**
 * Compact terminal transparency message shown whenever automatic skill routing activates.
 */
export function formatSkillSelectionSummary(result: SkillRouterResult): string {
  if (result.selected.length === 0 && result.skippedBlocked.length === 0) return '';

  const lines: string[] = [];
  if (result.selected.length > 0) {
    lines.push('AUTOMATIC SKILL SELECTION');
    for (const item of result.selected) {
      lines.push(
        `• ${item.skill.name} — selected (${item.stage}, #${item.priorityOrder}) · ${item.selectionReason} [${item.matchedTerms.join(', ')}]`
      );
    }
    const loadedStatus = result.selected.some((s) => s.needsLazyBodyLoad)
      ? 'Status: Instructions loaded on demand.'
      : 'Status: Instructions loaded.';
    lines.push(loadedStatus);
  }

  if (result.skippedBlocked.length > 0) {
    const blockedPreview = result.skippedBlocked
      .slice(0, 3)
      .map((b) => `${b.skill.name} (${b.reasons[0]})`)
      .join('; ');
    lines.push(`Skipped blocked: ${blockedPreview}`);
  }

  if (result.conflicts.length > 0) {
    lines.push(`Conflict resolution: ${result.conflicts.map((c) => c.resolution).join(' | ')}`);
  }

  return lines.join('\n');
}
