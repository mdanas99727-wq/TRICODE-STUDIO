/**
 * Native Plugin Engine for TriCode Studio (Phase 7).
 *
 * Compatible with Claude Code plugin manifests (`.claude-plugin/plugin.json`, `plugin.json`)
 * and marketplace manifests (`.claude-plugin/marketplace.json`).
 *
 * Security & Architecture Guarantees:
 * - Preserves unknown manifest fields verbatim (with secrets stripped).
 * - Uses stable identity (name + scope + normalized source) so identical names from
 *   different sources never silently overwrite each other.
 * - All discovered/imported plugins start `trusted: false`, `enabled: false`, `active: false`.
 * - Separates discovery, import, validation, trust, enable, and activation.
 * - Validates archive paths against traversal (`../`), absolute paths, drive letters,
 *   null bytes, symlinks, and zip-bomb limits before extraction.
 * - Registers plugin components into the EXISTING shared Skills, Commands, Agents,
 *   Hooks, and MCP engines (never parallel plugin-only registries).
 * - Executable plugin components (hooks, MCP servers) are ALWAYS registered untrusted
 *   until explicitly approved in the shared Hook/MCP runtime.
 */

import type {
  AgentRecord,
  HookRecord,
  MarketplaceManifest,
  MarketplacePluginEntry,
  McpServerConfig,
  PluginCompatStatus,
  PluginComponentBundle,
  PluginLifecycleStatus,
  PluginManifest,
  PluginRecord,
  PluginSourceType,
  SkillRecord,
  SlashCommandRecord,
} from '../../shared/types.js';
import type { LocalBinaryStatus } from './dependencyResolver.js';
import { parseAgentRecord } from './agentEngine.js';
import { parseCommandRecord } from './commandEngine.js';
import { parseHooksFromSettingsJson } from './hookEngine.js';
import { parseMcpJsonConfig } from './mcpEngine.js';
import { computeContentHash, normalizeSlug, parseSkillRecord } from './skillEngine.js';

const SECRET_KEY_RE = /(TOKEN|SECRET|API[_-]?KEY|PASSWORD|CREDENTIAL|PRIVATE[_-]?KEY|AUTHORIZATION|COOKIE)/i;
const SECRET_VAL_RE = /(sk-[a-zA-Z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[a-zA-Z0-9]{20,}|Bearer\s+[a-zA-Z0-9._-]{12,})/gi;

const KNOWN_PLUGIN_MANIFEST_KEYS = new Set([
  'name',
  'version',
  'description',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'commands',
  'agents',
  'skills',
  'hooks',
  'mcpServers',
  'dependencies',
  'permissions',
  'lspServers',
  'outputStyles',
  'strict',
]);

const KNOWN_MARKETPLACE_KEYS = new Set(['name', 'owner', 'metadata', 'plugins']);

const KNOWN_MARKETPLACE_PLUGIN_KEYS = new Set([
  'name',
  'source',
  'description',
  'version',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'category',
  'tags',
  'strict',
]);

const PLUGIN_SCOPE_PRIORITY: Record<PluginRecord['scope'], number> = {
  local: 6,
  project: 5,
  user: 4,
  marketplace: 3,
  custom: 2,
  cli: 1,
  builtin: 0,
};

export function redactPluginText(input: string): string {
  return String(input || '').replace(SECRET_VAL_RE, '[REDACTED]');
}

export function sanitizePluginValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[TRUNCATED]';
  if (typeof value === 'string') return redactPluginText(value);
  if (Array.isArray(value)) return value.slice(0, 80).map((v) => sanitizePluginValue(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY_RE.test(k) ? '[REDACTED]' : sanitizePluginValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

function asStringArray(val: unknown): string[] | undefined {
  if (typeof val === 'string' && val.trim()) return [val.trim()];
  if (Array.isArray(val)) {
    const items = val.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
    return items.length > 0 ? items : undefined;
  }
  return undefined;
}

function extractAuthor(val: unknown): string | undefined {
  if (typeof val === 'string' && val.trim()) return val.trim();
  if (val && typeof val === 'object' && typeof (val as Record<string, unknown>).name === 'string') {
    const o = val as Record<string, unknown>;
    return o.email ? `${String(o.name)} <${String(o.email)}>` : String(o.name);
  }
  return undefined;
}

export function computePluginStableId(
  name: string,
  scope: PluginRecord['scope'],
  sourceKey?: string
): string {
  const slug = normalizeSlug(name || 'plugin');
  const normSource = (sourceKey || '').trim().toLowerCase().replace(/\\/g, '/').replace(/\/+$/, '');
  const hash = normSource ? computeContentHash(`${scope}:${normSource}`).slice(0, 8) : 'default';
  return `plg_${slug}_${scope}_${hash}`;
}

export function validatePluginManifest(
  raw: Record<string, unknown> | undefined,
  fallbackName: string
): PluginManifest {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      name: fallbackName,
      raw: {},
      valid: false,
      validationErrors: ['Missing .claude-plugin/plugin.json manifest.'],
    };
  }

  const sanitizedRaw = sanitizePluginValue(raw) as Record<string, unknown>;
  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : fallbackName;
  if (!raw.name || typeof raw.name !== 'string' || !raw.name.trim()) {
    errors.push('Manifest "name" field is missing or not a string.');
  }
  if (raw.version !== undefined && typeof raw.version !== 'string') {
    errors.push('Manifest "version" field must be a string.');
  }
  if (raw.description !== undefined && typeof raw.description !== 'string') {
    errors.push('Manifest "description" field must be a string.');
  }

  const unknownKeys: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!KNOWN_PLUGIN_MANIFEST_KEYS.has(k)) {
      unknownKeys[k] = sanitizePluginValue(v);
    }
  }

  const unsupportedFeatures: string[] = [];
  if (raw.lspServers !== undefined) {
    unsupportedFeatures.push('lspServers (LSP server bootstrapping is not supported in TriCode Studio yet)');
  }
  if (raw.outputStyles !== undefined) {
    unsupportedFeatures.push('outputStyles (custom plugin output styles are preserved but not auto-applied)');
  }

  const declaredComponents: NonNullable<PluginManifest['declaredComponents']> = {};
  const dSkills = asStringArray(raw.skills);
  const dCommands = asStringArray(raw.commands);
  const dAgents = asStringArray(raw.agents);
  const dHooks = asStringArray(raw.hooks);
  const dMcp = asStringArray(raw.mcpServers);
  if (dSkills) declaredComponents.skills = dSkills;
  if (dCommands) declaredComponents.commands = dCommands;
  if (dAgents) declaredComponents.agents = dAgents;
  if (dHooks) declaredComponents.hooks = dHooks;
  if (dMcp) declaredComponents.mcpServers = dMcp;

  const dependencies = Array.isArray(raw.dependencies)
    ? raw.dependencies.map(String).filter(Boolean)
    : raw.dependencies && typeof raw.dependencies === 'object'
    ? Object.keys(raw.dependencies as Record<string, unknown>)
    : undefined;

  const requestedPermissions = Array.isArray(raw.permissions)
    ? raw.permissions.map(String).filter(Boolean)
    : undefined;

  return {
    name,
    version: typeof raw.version === 'string' ? raw.version : undefined,
    description: typeof raw.description === 'string' ? raw.description : undefined,
    author: extractAuthor(raw.author),
    homepage: typeof raw.homepage === 'string' ? raw.homepage : undefined,
    repository:
      typeof raw.repository === 'string'
        ? raw.repository
        : raw.repository && typeof raw.repository === 'object' && typeof (raw.repository as Record<string, unknown>).url === 'string'
        ? String((raw.repository as Record<string, unknown>).url)
        : undefined,
    license: typeof raw.license === 'string' ? raw.license : undefined,
    keywords: Array.isArray(raw.keywords) ? raw.keywords.map(String) : undefined,
    dependencies,
    declaredComponents: Object.keys(declaredComponents).length > 0 ? declaredComponents : undefined,
    unknownKeys: Object.keys(unknownKeys).length > 0 ? unknownKeys : undefined,
    unsupportedFeatures: unsupportedFeatures.length > 0 ? unsupportedFeatures : undefined,
    requestedPermissions,
    raw: sanitizedRaw,
    valid: errors.length === 0,
    validationErrors: errors,
  };
}

function summarizeBundleCounts(bundle?: PluginComponentBundle) {
  const skills = bundle?.skills?.length || 0;
  const commands = bundle?.commands?.length || 0;
  const agents = bundle?.agents?.length || 0;
  let hooks = 0;
  if (bundle?.hooksJson && typeof bundle.hooksJson === 'object') {
    const map =
      (bundle.hooksJson as Record<string, unknown>).hooks &&
      typeof (bundle.hooksJson as Record<string, unknown>).hooks === 'object'
        ? ((bundle.hooksJson as Record<string, unknown>).hooks as Record<string, unknown>)
        : (bundle.hooksJson as Record<string, unknown>);
    hooks = Object.keys(map).filter((k) => Array.isArray(map[k])).length;
  }
  let mcp = 0;
  if (bundle?.mcpJson && typeof bundle.mcpJson === 'object') {
    const map = (bundle.mcpJson as Record<string, unknown>).mcpServers;
    if (map && typeof map === 'object' && !Array.isArray(map)) {
      mcp = Object.keys(map as Record<string, unknown>).length;
    }
  }
  return { skills, commands, agents, hooks, mcp };
}

function sanitizeBundle(bundle?: PluginComponentBundle): PluginComponentBundle | undefined {
  if (!bundle) return undefined;
  return {
    ...(bundle.skills ? { skills: bundle.skills.map((s) => ({ ...s, rawContent: redactPluginText(s.rawContent) })) } : {}),
    ...(bundle.commands ? { commands: bundle.commands.map((c) => ({ ...c, rawContent: redactPluginText(c.rawContent) })) } : {}),
    ...(bundle.agents ? { agents: bundle.agents.map((a) => ({ ...a, rawContent: redactPluginText(a.rawContent) })) } : {}),
    ...(bundle.hooksJson ? { hooksJson: sanitizePluginValue(bundle.hooksJson) as Record<string, unknown> } : {}),
    ...(bundle.mcpJson ? { mcpJson: sanitizePluginValue(bundle.mcpJson) as Record<string, unknown> } : {}),
  };
}

export function normalizePluginRecord(params: {
  id: string;
  name: string;
  scope: PluginRecord['scope'];
  path?: string;
  source?: string;
  sourceType?: PluginSourceType;
  marketplace?: string;
  manifestRaw?: Record<string, unknown>;
  bundle?: PluginComponentBundle;
  hasSkills?: boolean;
  hasAgents?: boolean;
  hasCommands?: boolean;
  hasHooks?: boolean;
  hasMcp?: boolean;
  skillCount?: number;
  agentCount?: number;
  commandCount?: number;
  hookCount?: number;
  mcpCount?: number;
  installed?: boolean;
  enabled?: boolean;
  trusted?: boolean;
  active?: boolean;
  managedCopy?: boolean;
  imported?: boolean;
  importedAt?: number;
}): PluginRecord {
  const manifest = params.manifestRaw
    ? validatePluginManifest(params.manifestRaw, params.name)
    : undefined;
  const safeBundle = sanitizeBundle(params.bundle);
  const bCounts = summarizeBundleCounts(safeBundle);
  const skillCount = params.skillCount ?? bCounts.skills;
  const agentCount = params.agentCount ?? bCounts.agents;
  const commandCount = params.commandCount ?? bCounts.commands;
  const hookCount = params.hookCount ?? bCounts.hooks;
  const mcpCount = params.mcpCount ?? bCounts.mcp;

  const hasHooks = Boolean(params.hasHooks || hookCount > 0 || manifest?.declaredComponents?.hooks?.length);
  const hasMcp = Boolean(params.hasMcp || mcpCount > 0 || manifest?.declaredComponents?.mcpServers?.length);
  const hasSkills = Boolean(params.hasSkills || skillCount > 0 || manifest?.declaredComponents?.skills?.length);
  const hasAgents = Boolean(params.hasAgents || agentCount > 0 || manifest?.declaredComponents?.agents?.length);
  const hasCommands = Boolean(params.hasCommands || commandCount > 0 || manifest?.declaredComponents?.commands?.length);

  const executableWarnings: string[] = [];
  if (hasHooks) executableWarnings.push('Contains lifecycle hooks (commands require explicit Hook Trust before running).');
  if (hasMcp) executableWarnings.push('Contains MCP server definitions (require explicit MCP Trust before connecting).');

  const requestedPermissions = Array.from(
    new Set([
      ...(manifest?.requestedPermissions || []),
      ...(hasHooks ? ['hooks:execute (manual trust required)'] : []),
      ...(hasMcp ? ['mcp:connect (manual trust required)'] : []),
      ...(hasSkills ? ['skills:register'] : []),
      ...(hasCommands ? ['commands:register'] : []),
      ...(hasAgents ? ['agents:register'] : []),
    ])
  );

  const validationErrors = manifest ? [...manifest.validationErrors] : [];
  const unsupportedFeatures = manifest?.unsupportedFeatures ? [...manifest.unsupportedFeatures] : [];
  const compatStatus: PluginCompatStatus =
    manifest && !manifest.valid
      ? 'invalid'
      : unsupportedFeatures.length > 0 || (manifest?.unknownKeys && Object.keys(manifest.unknownKeys).length > 0)
      ? 'partial'
      : 'compatible';

  const trusted = Boolean(params.trusted);
  const enabled = Boolean(params.enabled);
  const active = Boolean(params.active && trusted && enabled);
  const lifecycleStatus: PluginLifecycleStatus =
    compatStatus === 'invalid'
      ? 'error'
      : active
      ? 'active'
      : !trusted
      ? 'untrusted'
      : !enabled
      ? 'disabled'
      : 'enabled';

  const contentHash = computeContentHash(
    JSON.stringify({ name: manifest?.name || params.name, version: manifest?.version || '', raw: manifest?.raw || {}, bCounts })
  );

  return {
    id: params.id,
    name: manifest?.name || params.name,
    version: manifest?.version,
    description: manifest?.description,
    author: manifest?.author,
    scope: params.scope,
    path: params.path,
    source: params.source || params.marketplace || params.path || 'manual',
    sourceType: params.sourceType || (params.path ? 'local-dir' : 'manual'),
    marketplace: params.marketplace,
    manifest,
    installed: params.installed !== false,
    enabled,
    trusted,
    active,
    lifecycleStatus,
    compatStatus,
    validationErrors,
    validationWarnings: [],
    unsupportedFeatures,
    dependencies: manifest?.dependencies || [],
    requestedPermissions,
    executableWarnings,
    bundle: safeBundle,
    managedCopy: Boolean(params.managedCopy),
    imported: Boolean(params.imported),
    importedAt: params.importedAt,
    contentHash,
    hasSkills,
    hasAgents,
    hasCommands,
    hasHooks,
    hasMcp,
    skillCount,
    agentCount,
    commandCount,
    hookCount,
    mcpCount,
  };
}

/**
 * Validates a plugin record against manifest rules, local binary dependencies, and security policies.
 */
export function validatePluginRecord(
  plugin: PluginRecord,
  options: { binaryStatuses?: Record<string, LocalBinaryStatus> } = {}
): {
  valid: boolean;
  compatStatus: PluginCompatStatus;
  errors: string[];
  warnings: string[];
  unsupportedFeatures: string[];
  executableWarnings: string[];
  dependencyStatus: Record<string, 'ok' | 'missing' | 'unknown'>;
} {
  const errors: string[] = [];
  const warnings: string[] = [];
  const unsupportedFeatures = [...(plugin.unsupportedFeatures || [])];
  const executableWarnings = [...(plugin.executableWarnings || [])];

  if (!plugin.name || !plugin.name.trim()) errors.push('Plugin name is required.');
  if (plugin.path && /(^|[\\/])\.\.([\\/]|$)/.test(plugin.path)) {
    errors.push('Plugin path contains parent-directory traversal (../) — rejected.');
  }
  if (plugin.manifest) {
    if (!plugin.manifest.valid) errors.push(...plugin.manifest.validationErrors);
    if (plugin.manifest.unknownKeys && Object.keys(plugin.manifest.unknownKeys).length > 0) {
      warnings.push(`Preserved unknown manifest fields: ${Object.keys(plugin.manifest.unknownKeys).join(', ')}`);
    }
  } else {
    warnings.push('No plugin.json manifest detected (inferred from directory layout).');
  }

  if (plugin.hasHooks && executableWarnings.length === 0) {
    executableWarnings.push('Contains lifecycle hooks (require explicit Hook Trust before running).');
  }
  if (plugin.hasMcp && !executableWarnings.some((w) => /mcp/i.test(w))) {
    executableWarnings.push('Contains MCP server definitions (require explicit MCP Trust before connecting).');
  }

  const dependencyStatus: Record<string, 'ok' | 'missing' | 'unknown'> = {};
  for (const dep of plugin.dependencies || []) {
    const key = dep.toLowerCase();
    const st = options.binaryStatuses?.[key];
    if (!st) dependencyStatus[dep] = 'unknown';
    else {
      dependencyStatus[dep] = st.available ? 'ok' : 'missing';
      if (!st.available) warnings.push(`Missing dependency: ${dep}`);
    }
  }

  const valid = errors.length === 0;
  const compatStatus: PluginCompatStatus = !valid
    ? 'invalid'
    : unsupportedFeatures.length > 0 || warnings.length > 0
    ? 'partial'
    : 'compatible';

  return { valid, compatStatus, errors, warnings, unsupportedFeatures, executableWarnings, dependencyStatus };
}

/**
 * Safely validates archive entry paths and resource limits before extracting any zip/bundle.
 */
export function validatePluginArchiveEntries(
  entries: Array<{ name: string; size?: number; isSymlink?: boolean }>
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  const MAX_FILES = 400;
  const MAX_FILE_BYTES = 2 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 10 * 1024 * 1024;

  if (entries.length === 0) {
    return { ok: false, errors: ['Archive is empty.'] };
  }
  if (entries.length > MAX_FILES) {
    return { ok: false, errors: [`Archive exceeds max file limit (${MAX_FILES}).`] };
  }

  let totalBytes = 0;
  for (const entry of entries) {
    const rawName = String(entry.name || '');
    if (!rawName) continue;
    if (rawName.includes('\0')) {
      errors.push(`Archive entry contains null byte: "${rawName}"`);
      continue;
    }
    if (entry.isSymlink) {
      errors.push(`Archive entry is a symlink (blocked): "${rawName}"`);
      continue;
    }
    const normalized = rawName.replace(/\\/g, '/');
    if (
      normalized.startsWith('/') ||
      /^[a-zA-Z]:/.test(normalized) ||
      normalized.split('/').some((seg) => seg === '..')
    ) {
      errors.push(`Unsafe archive path blocked: "${rawName}"`);
      continue;
    }
    const size = Number(entry.size || 0);
    if (size > MAX_FILE_BYTES) {
      errors.push(`Archive entry exceeds 2 MB limit: "${rawName}"`);
    }
    totalBytes += size;
  }
  if (totalBytes > MAX_TOTAL_BYTES) {
    errors.push(`Archive total uncompressed size exceeds 10 MB limit.`);
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Parses either a standalone `plugin.json` manifest OR a TriCode plugin bundle JSON.
 * Always imports as untrusted, disabled, and inactive.
 */
export function parsePluginManifestJson(
  jsonText: string,
  options: {
    scope?: PluginRecord['scope'];
    source?: string;
    sourceType?: PluginSourceType;
    marketplace?: string;
    imported?: boolean;
  } = {}
): { plugin?: PluginRecord; errors: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return { errors: [`Invalid plugin JSON: ${err instanceof Error ? err.message : String(err)}`] };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { errors: ['Plugin JSON must be an object.'] };
  }

  const obj = parsed as Record<string, unknown>;
  const isBundle = Boolean(obj.manifest && typeof obj.manifest === 'object' && !Array.isArray(obj.manifest));
  const manifestRaw = isBundle ? (obj.manifest as Record<string, unknown>) : obj;
  const bundle: PluginComponentBundle | undefined = isBundle
    ? {
        skills: Array.isArray(obj.skills) ? (obj.skills as PluginComponentBundle['skills']) : undefined,
        commands: Array.isArray(obj.commands) ? (obj.commands as PluginComponentBundle['commands']) : undefined,
        agents: Array.isArray(obj.agents) ? (obj.agents as PluginComponentBundle['agents']) : undefined,
        hooksJson:
          obj.hooks && typeof obj.hooks === 'object' && !Array.isArray(obj.hooks)
            ? (obj.hooks as Record<string, unknown>)
            : undefined,
        mcpJson:
          obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)
            ? { mcpServers: obj.mcpServers as Record<string, unknown> }
            : obj.mcp && typeof obj.mcp === 'object' && !Array.isArray(obj.mcp)
            ? (obj.mcp as Record<string, unknown>)
            : undefined,
      }
    : {
        hooksJson:
          obj.hooks && typeof obj.hooks === 'object' && !Array.isArray(obj.hooks)
            ? (obj.hooks as Record<string, unknown>)
            : undefined,
        mcpJson:
          obj.mcpServers && typeof obj.mcpServers === 'object' && !Array.isArray(obj.mcpServers)
            ? { mcpServers: obj.mcpServers as Record<string, unknown> }
            : undefined,
      };

  const fallbackName = typeof manifestRaw.name === 'string' && manifestRaw.name.trim() ? manifestRaw.name.trim() : 'imported-plugin';
  const scope = options.scope || 'custom';
  const source = options.source || 'Manual plugin.json';
  const id = computePluginStableId(fallbackName, scope, source);

  const plugin = normalizePluginRecord({
    id,
    name: fallbackName,
    scope,
    source,
    sourceType: options.sourceType || 'manual',
    marketplace: options.marketplace,
    manifestRaw,
    bundle,
    installed: true,
    trusted: false,
    enabled: false,
    active: false,
    imported: options.imported !== false,
    importedAt: Date.now(),
  });

  const errors = plugin.manifest?.valid === false ? plugin.manifest.validationErrors : [];
  return { plugin, errors };
}

/**
 * Parses a Claude Code `.claude-plugin/marketplace.json` manifest safely.
 */
export function parseMarketplaceManifestJson(
  jsonText: string,
  options: { sourcePath?: string } = {}
): { marketplace?: MarketplaceManifest; errors: string[] } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return { errors: [`Invalid marketplace JSON: ${err instanceof Error ? err.message : String(err)}`] };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { errors: ['Marketplace JSON must be an object.'] };
  }
  const obj = parsed as Record<string, unknown>;
  const errors: string[] = [];
  const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : 'unnamed-marketplace';
  if (!obj.name || typeof obj.name !== 'string') {
    errors.push('Marketplace "name" field is missing or not a string.');
  }
  const rawPlugins = Array.isArray(obj.plugins) ? obj.plugins : [];
  if (!Array.isArray(obj.plugins)) {
    errors.push('Marketplace "plugins" field must be an array.');
  }

  const unknownKeys: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (!KNOWN_MARKETPLACE_KEYS.has(k)) unknownKeys[k] = sanitizePluginValue(v);
  }

  const plugins: MarketplacePluginEntry[] = [];
  for (const item of rawPlugins) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const p = item as Record<string, unknown>;
    const pName = typeof p.name === 'string' && p.name.trim() ? p.name.trim() : '';
    if (!pName) continue;
    const src = p.source;
    let sourceKind: MarketplacePluginEntry['sourceKind'] = 'unknown';
    const warnings: string[] = [];
    if (typeof src === 'string') {
      if (src.startsWith('.') || src.startsWith('/') || /^[a-zA-Z]:/.test(src)) {
        sourceKind = 'local-path';
        if (src.split(/[\\/]/).includes('..')) warnings.push('Source path contains parent traversal (../).');
      } else if (src.includes('/')) {
        sourceKind = 'github';
      }
    } else if (src && typeof src === 'object' && !Array.isArray(src)) {
      const sObj = src as Record<string, unknown>;
      const sType = String(sObj.source || '').toLowerCase();
      if (sType === 'github') sourceKind = 'github';
      else if (sType === 'url' || sType === 'git-subdir') sourceKind = 'git-url';
      else if (sType === 'npm') sourceKind = 'npm';
    }
    if (sourceKind === 'unknown') warnings.push('Unsupported or unrecognized plugin source format.');

    const pUnknown: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(p)) {
      if (!KNOWN_MARKETPLACE_PLUGIN_KEYS.has(k)) pUnknown[k] = sanitizePluginValue(v);
    }

    plugins.push({
      name: pName,
      version: typeof p.version === 'string' ? p.version : undefined,
      description: typeof p.description === 'string' ? p.description : undefined,
      author: extractAuthor(p.author),
      homepage: typeof p.homepage === 'string' ? p.homepage : undefined,
      repository: typeof p.repository === 'string' ? p.repository : undefined,
      license: typeof p.license === 'string' ? p.license : undefined,
      category: typeof p.category === 'string' ? p.category : undefined,
      tags: Array.isArray(p.tags) ? p.tags.map(String) : undefined,
      source: typeof src === 'string' ? src : (sanitizePluginValue(src) as Record<string, unknown>) || '',
      sourceKind,
      compatStatus: sourceKind === 'unknown' ? 'unsupported' : warnings.length > 0 ? 'partial' : 'compatible',
      warnings,
      unknownKeys: Object.keys(pUnknown).length > 0 ? pUnknown : undefined,
      raw: sanitizePluginValue(p) as Record<string, unknown>,
    });
  }

  const meta = obj.metadata && typeof obj.metadata === 'object' ? (obj.metadata as Record<string, unknown>) : {};
  const owner =
    obj.owner && typeof obj.owner === 'object' && typeof (obj.owner as Record<string, unknown>).name === 'string'
      ? {
          name: String((obj.owner as Record<string, unknown>).name),
          email: typeof (obj.owner as Record<string, unknown>).email === 'string' ? String((obj.owner as Record<string, unknown>).email) : undefined,
        }
      : undefined;

  const marketplace: MarketplaceManifest = {
    id: `mkt_${normalizeSlug(name)}_${computeContentHash(options.sourcePath || name).slice(0, 6)}`,
    name,
    owner,
    description: typeof meta.description === 'string' ? meta.description : undefined,
    version: typeof meta.version === 'string' ? meta.version : undefined,
    pluginRoot: typeof meta.pluginRoot === 'string' ? meta.pluginRoot : undefined,
    sourcePath: options.sourcePath,
    plugins,
    unknownKeys: Object.keys(unknownKeys).length > 0 ? unknownKeys : undefined,
    valid: errors.length === 0,
    validationErrors: errors,
    discoveredAt: Date.now(),
  };

  return { marketplace, errors };
}

/**
 * Deduplicates plugins by stable ID while preserving distinct plugins that share a name.
 * Applies persisted trust/enabled/active sets and never auto-activates untrusted plugins.
 */
export function mergeAndDeduplicatePlugins(
  plugins: PluginRecord[],
  options: {
    trustedPluginIds?: string[];
    enabledPluginIds?: string[];
    activePluginIds?: string[];
    binaryStatuses?: Record<string, LocalBinaryStatus>;
  } = {}
): PluginRecord[] {
  const trustedSet = new Set(options.trustedPluginIds || []);
  const enabledSet = new Set(options.enabledPluginIds || []);
  const activeSet = new Set(options.activePluginIds || []);

  const byId = new Map<string, PluginRecord>();
  for (const p of plugins) {
    const existing = byId.get(p.id);
    if (!existing) {
      byId.set(p.id, p);
    } else {
      const winner = (PLUGIN_SCOPE_PRIORITY[p.scope] || 0) >= (PLUGIN_SCOPE_PRIORITY[existing.scope] || 0) ? p : existing;
      byId.set(p.id, {
        ...existing,
        ...winner,
        bundle: winner.bundle || existing.bundle,
      });
    }
  }

  // Flag same-name plugins coming from different IDs/sources so nothing is conflated
  const byName = new Map<string, PluginRecord[]>();
  for (const p of byId.values()) {
    const key = normalizeSlug(p.name);
    const list = byName.get(key) || [];
    list.push(p);
    byName.set(key, list);
  }

  const out: PluginRecord[] = [];
  for (const p of byId.values()) {
    const sameName = byName.get(normalizeSlug(p.name)) || [];
    const trusted = trustedSet.has(p.id);
    const enabled = enabledSet.has(p.id);
    const active = trusted && enabled && activeSet.has(p.id);
    const val = validatePluginRecord(p, { binaryStatuses: options.binaryStatuses });
    const lifecycleStatus: PluginLifecycleStatus = !val.valid
      ? 'error'
      : active
      ? 'active'
      : !trusted
      ? 'untrusted'
      : !enabled
      ? 'disabled'
      : 'enabled';

    out.push({
      ...p,
      trusted,
      enabled,
      active,
      compatStatus: val.compatStatus,
      validationErrors: val.errors,
      validationWarnings: val.warnings,
      unsupportedFeatures: val.unsupportedFeatures,
      executableWarnings: val.executableWarnings,
      dependencyStatus: val.dependencyStatus,
      lifecycleStatus,
      conflictWarning:
        sameName.length > 1
          ? `Another plugin named "${p.name}" exists from a different source/scope (${sameName.filter((x) => x.id !== p.id).map((x) => x.scope).join(', ')}).`
          : undefined,
    });
  }

  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Materializes a trusted, enabled, active plugin's bundled components into REAL
 * records compatible with the existing Skills, Commands, Agents, Hooks, and MCP engines.
 *
 * Security invariant: executable components (hooks & MCP servers) ALWAYS register as
 * `trusted: false` so activating a plugin never silently bypasses Hook/MCP trust gates.
 */
export function buildPluginComponentsForRuntime(plugin: PluginRecord): {
  skills: SkillRecord[];
  commands: SlashCommandRecord[];
  agents: AgentRecord[];
  hooks: HookRecord[];
  mcpServers: McpServerConfig[];
  registeredComponentIds: NonNullable<PluginRecord['registeredComponentIds']>;
} {
  const emptyIds = { skills: [], commands: [], agents: [], hooks: [], mcpServers: [] };
  if (!plugin.trusted || !plugin.enabled || !plugin.active || !plugin.bundle) {
    return { skills: [], commands: [], agents: [], hooks: [], mcpServers: [], registeredComponentIds: emptyIds };
  }

  const originTag = `plugin:${plugin.name}${plugin.version ? `@${plugin.version}` : ''}`;
  const pluginBasePath = plugin.path || `plugin://${plugin.id}`;

  const skills: SkillRecord[] = (plugin.bundle.skills || []).map((s) => {
    const rec = parseSkillRecord(
      {
        dirPath: `${pluginBasePath}/skills/${s.name}`,
        filePath: s.filePath || `${pluginBasePath}/${s.relativePath}`,
        relativePath: s.relativePath,
        rawContent: s.rawContent,
        contentHash: computeContentHash(s.rawContent || ''),
        scripts: [],
        references: [],
        assets: [],
      },
      'plugin',
      originTag,
      {
        scope: 'plugin',
        pluginName: plugin.name,
        enabled: true,
        importMode: 'reference',
      }
    );
    return {
      ...rec,
      id: `plgcmp_${plugin.id}_sk_${normalizeSlug(s.name)}`,
      pluginName: plugin.name,
      enabled: true,
    };
  });

  const commands: SlashCommandRecord[] = (plugin.bundle.commands || []).map((c) => {
    const rec = parseCommandRecord({
      filePath: c.filePath || `${pluginBasePath}/${c.relativePath}`,
      relativePath: c.relativePath,
      rawContent: c.rawContent,
      scope: 'plugin',
      pluginName: plugin.name,
      sourceLabel: originTag,
    });
    return {
      ...rec,
      id: `plgcmp_${plugin.id}_cmd_${normalizeSlug(c.name)}`,
      pluginName: plugin.name,
      enabled: true,
    };
  });

  const agents: AgentRecord[] = (plugin.bundle.agents || []).map((a) => {
    const rec = parseAgentRecord({
      filePath: a.filePath || `${pluginBasePath}/${a.relativePath}`,
      relativePath: a.relativePath,
      rawContent: a.rawContent,
      scope: 'plugin',
      pluginName: plugin.name,
    });
    return {
      ...rec,
      id: `plgcmp_${plugin.id}_ag_${normalizeSlug(a.name)}`,
      pluginName: plugin.name,
      enabled: true,
    };
  });

  let hooks: HookRecord[] = [];
  if (plugin.bundle.hooksJson) {
    const parsedHooks = parseHooksFromSettingsJson(JSON.stringify(plugin.bundle.hooksJson), {
      scope: 'plugin',
      sourcePath: `${pluginBasePath}/hooks/hooks.json`,
      sourceLabel: originTag,
      pluginName: plugin.name,
    });
    // NEVER auto-trust plugin hooks — explicit Hook Trust is still required
    hooks = parsedHooks.hooks.map((h, i) => ({
      ...h,
      id: `plgcmp_${plugin.id}_hk_${i}_${computeContentHash(h.commandOrUrl).slice(0, 6)}`,
      pluginName: plugin.name,
      trusted: false,
      enabled: true,
    }));
  }

  let mcpServers: McpServerConfig[] = [];
  if (plugin.bundle.mcpJson) {
    const parsedMcp = parseMcpJsonConfig(JSON.stringify(plugin.bundle.mcpJson), {
      source: originTag,
      sourcePath: `${pluginBasePath}/.mcp.json`,
      scope: 'plugin',
      imported: true,
    });
    // NEVER auto-trust plugin MCP servers — explicit MCP Trust is still required
    mcpServers = parsedMcp.servers.map((m) => ({
      ...m,
      id: `plgcmp_${plugin.id}_mcp_${normalizeSlug(m.name)}`,
      trusted: false,
      status: 'untrusted',
    }));
  }

  return {
    skills,
    commands,
    agents,
    hooks,
    mcpServers,
    registeredComponentIds: {
      skills: skills.map((s) => s.id),
      commands: commands.map((c) => c.id),
      agents: agents.map((a) => a.id),
      hooks: hooks.map((h) => h.id),
      mcpServers: mcpServers.map((m) => m.id),
    },
  };
}

export function buildPluginExportManifest(plugin: PluginRecord): string {
  const exported: Record<string, unknown> = {
    name: plugin.name,
    ...(plugin.version ? { version: plugin.version } : {}),
    ...(plugin.description ? { description: plugin.description } : {}),
    ...(plugin.author ? { author: plugin.author } : {}),
    ...(plugin.manifest?.homepage ? { homepage: plugin.manifest.homepage } : {}),
    ...(plugin.manifest?.repository ? { repository: plugin.manifest.repository } : {}),
    ...(plugin.manifest?.license ? { license: plugin.manifest.license } : {}),
    ...(plugin.manifest?.keywords?.length ? { keywords: plugin.manifest.keywords } : {}),
    ...(plugin.manifest?.dependencies?.length ? { dependencies: plugin.manifest.dependencies } : {}),
    ...(plugin.manifest?.declaredComponents ? plugin.manifest.declaredComponents : {}),
    ...(plugin.manifest?.unknownKeys || {}),
  };
  return JSON.stringify(sanitizePluginValue(exported), null, 2);
}
