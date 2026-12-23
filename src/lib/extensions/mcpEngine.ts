/**
 * Native MCP Engine for TriCode Studio (Phase 6).
 *
 * ONE shared parser, validator, server registry, tool/resource/prompt registry,
 * transport adapter interface, and execution pipeline consumed identically by:
 *   - Claude Code Terminal (`origin: 'terminal'`)
 *   - Automatic CLI / Brain Orchestrator (`origin: 'auto-cli'`)
 *
 * Security Guarantees:
 * - Stores env variable NAMES and header KEY NAMES only (never raw credential values).
 * - Never auto-trusts discovered or imported MCP servers (`trusted: false` by default).
 * - Requires explicit `trusted: true` AND `enabled: true` before connecting or executing tools.
 * - Blocks unsafe URL schemes and loopback/private/metadata SSRF endpoints unless explicitly opted in.
 * - Validates cwd against parent-directory traversal (`../`).
 * - Validates tool input against advertised JSON Schema before execution.
 * - Integrates with the shared Permission Engine (`evaluateExtensionAction({ subsystem: 'mcp' })`)
 *   and single-correlation PreToolUse/PostToolUse/PostToolUseFailure hook callbacks.
 */

import type {
  ExecutionOrigin,
  McpExecutionLog,
  McpPromptDef,
  McpResourceDef,
  McpServerConfig,
  McpToolDef,
  McpTransport,
  PermissionMode,
  ToolDefinition,
} from '../../shared/types.js';
import { evaluateExtensionAction } from '../permissions.js';
import { computeContentHash } from './skillEngine.js';

const SECRET_KEY_RE = /(TOKEN|SECRET|API[_-]?KEY|PASSWORD|CREDENTIAL|PRIVATE[_-]?KEY|AUTHORIZATION|COOKIE)/i;
const SECRET_VAL_RE = /(sk-[a-zA-Z0-9_-]{12,}|AIza[0-9A-Za-z_-]{20,}|ghp_[a-zA-Z0-9]{20,}|Bearer\s+[a-zA-Z0-9._-]{12,})/gi;
const KNOWN_MCP_KEYS = new Set([
  'type',
  'transport',
  'command',
  'args',
  'cwd',
  'url',
  'endpoint',
  'env',
  'headers',
  'description',
  'auth',
  'oauth',
  'disabled',
  'enabled',
]);

const SCOPE_PRIORITY: Record<McpServerConfig['scope'], number> = {
  project: 4,
  user: 3,
  plugin: 2,
  custom: 1,
};

export function redactMcpText(input: string): string {
  return String(input || '').replace(SECRET_VAL_RE, '[REDACTED]');
}

export function sanitizeMcpValue(value: unknown, depth = 0): unknown {
  if (depth > 6) return '[TRUNCATED]';
  if (typeof value === 'string') return redactMcpText(value);
  if (Array.isArray(value)) return value.slice(0, 60).map((v) => sanitizeMcpValue(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SECRET_KEY_RE.test(k) ? '[REDACTED]' : sanitizeMcpValue(v, depth + 1);
    }
    return out;
  }
  return value;
}

export function isSafeMcpRemoteUrl(
  rawUrl: string,
  options: { allowLocal?: boolean } = {}
): { ok: boolean; reason?: string; parsed?: URL } {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) return { ok: false, reason: 'MCP endpoint URL is empty.' };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { ok: false, reason: 'MCP endpoint URL is malformed.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `Unsupported URL scheme "${parsed.protocol}" (only http/https allowed).` };
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  // Always block cloud metadata endpoints
  if (host === '169.254.169.254' || host === 'metadata.google.internal' || host.startsWith('169.254.')) {
    return { ok: false, reason: 'Cloud metadata endpoints are blocked for security.' };
  }
  const isLoopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '0.0.0.0';
  const isPrivate =
    /^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^192\.168\.\d{1,3}\.\d{1,3}$/.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$/.test(host) ||
    host.endsWith('.local');

  if (!options.allowLocal && (isLoopback || isPrivate)) {
    return {
      ok: false,
      reason: 'Loopback/private network MCP URLs are blocked in cloud mode (connect via Local Companion Bridge instead).',
    };
  }
  return { ok: true, parsed };
}

export function buildMcpQualifiedToolName(serverName: string, toolName: string): string {
  const s = serverName.replace(/[^a-zA-Z0-9_-]/g, '_');
  const t = toolName.replace(/[^a-zA-Z0-9_-]/g, '_');
  return `mcp__${s}__${t}`;
}

export function parseMcpQualifiedToolName(
  qualifiedName: string
): { serverName: string; toolName: string } | null {
  if (!qualifiedName.startsWith('mcp__')) return null;
  const rest = qualifiedName.slice(5);
  const sep = rest.indexOf('__');
  if (sep <= 0) return null;
  return {
    serverName: rest.slice(0, sep),
    toolName: rest.slice(sep + 2),
  };
}

function inferAuthMethod(
  envVarNames: string[],
  headersRedacted: string[],
  raw?: Record<string, unknown>
): McpServerConfig['authMethod'] {
  if (raw?.oauth && typeof raw.oauth === 'object') return 'oauth';
  if (headersRedacted.some((h) => /^authorization$/i.test(h))) return 'bearer';
  if (headersRedacted.some((h) => /api[-_]?key|token/i.test(h))) return 'api-key';
  if (headersRedacted.length > 0) return 'custom-headers';
  if (envVarNames.some((k) => SECRET_KEY_RE.test(k))) return 'env';
  return 'none';
}

export function validateMcpServerConfig(
  server: Pick<
    McpServerConfig,
    'name' | 'transport' | 'command' | 'args' | 'cwd' | 'url' | 'envVarNames' | 'headersRedacted' | 'unknownKeys'
  >
): { valid: boolean; compatStatus: 'compatible' | 'partial' | 'unsupported' | 'invalid'; errors: string[] } {
  const errors: string[] = [];
  if (!server.name || !server.name.trim()) {
    errors.push('Server name is required.');
  }
  if (server.transport === 'unknown') {
    errors.push('Unsupported or missing MCP transport type.');
    return { valid: false, compatStatus: 'unsupported', errors };
  }
  if (server.transport === 'stdio') {
    if (!server.command || !server.command.trim()) {
      errors.push('Stdio MCP server requires a non-empty command executable.');
    }
    if (server.cwd && /(^|[\\/])\.\.([\\/]|$)/.test(server.cwd)) {
      errors.push('Working directory contains parent-directory traversal (../) — rejected.');
    }
    if (server.args && !Array.isArray(server.args)) {
      errors.push('Server arguments must be an array of strings.');
    }
  } else {
    const urlCheck = isSafeMcpRemoteUrl(server.url || '', { allowLocal: true });
    if (!urlCheck.ok) {
      errors.push(urlCheck.reason || 'Invalid remote MCP endpoint URL.');
    }
  }
  const hasErrors = errors.length > 0;
  if (hasErrors) {
    return { valid: false, compatStatus: 'invalid', errors };
  }
  const hasUnknown = server.unknownKeys && Object.keys(server.unknownKeys).length > 0;
  const compatStatus = server.transport === 'sse' || hasUnknown ? 'partial' : 'compatible';
  const warnings: string[] = [];
  if (server.transport === 'sse') {
    warnings.push('Legacy HTTP+SSE transport detected (Streamable HTTP is preferred where supported).');
  }
  return { valid: true, compatStatus, errors: warnings };
}

export function normalizeMcpServerConfig(raw: {
  name: string;
  description?: string;
  transport?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  url?: string;
  envVarNames?: string[];
  headersRedacted?: string[];
  authMethod?: McpServerConfig['authMethod'];
  source: string;
  sourcePath?: string;
  scope?: 'project' | 'user' | 'plugin' | 'custom';
  trusted?: boolean;
  enabled?: boolean;
  unknownKeys?: Record<string, unknown>;
  rawConfig?: Record<string, unknown>;
  imported?: boolean;
  importedAt?: number;
}): McpServerConfig {
  const rawTransport = String(raw.transport || '').toLowerCase();
  let transport: McpTransport = 'unknown';
  if (rawTransport === 'stdio' || (!rawTransport && !raw.url && raw.command)) transport = 'stdio';
  else if (rawTransport === 'sse' || rawTransport === 'http+sse') transport = 'sse';
  else if (rawTransport === 'http' || rawTransport === 'streamable-http' || (!rawTransport && raw.url)) {
    transport = 'http';
  }

  const envVarNames = Array.from(new Set(raw.envVarNames || [])).sort();
  const headersRedacted = Array.from(new Set(raw.headersRedacted || [])).sort();
  const id = `mcp_${computeContentHash(`${raw.name}:${raw.source}:${raw.sourcePath || ''}`)}`;
  const trusted = Boolean(raw.trusted);
  const enabled = raw.enabled !== false;

  const validation = validateMcpServerConfig({
    name: raw.name,
    transport,
    command: raw.command,
    args: raw.args,
    cwd: raw.cwd,
    url: raw.url,
    envVarNames,
    headersRedacted,
    unknownKeys: raw.unknownKeys,
  });

  const status: McpServerConfig['status'] =
    transport === 'unknown'
      ? 'unsupported'
      : !enabled
      ? 'disabled'
      : !validation.valid
      ? 'failed'
      : trusted
      ? 'disconnected'
      : 'untrusted';

  return {
    id,
    name: raw.name,
    description: raw.description,
    transport,
    command: raw.command,
    args: raw.args,
    cwd: raw.cwd,
    url: raw.url,
    envVarNames,
    headersRedacted,
    authMethod: raw.authMethod || inferAuthMethod(envVarNames, headersRedacted, raw.rawConfig),
    source: raw.source,
    sourcePath: raw.sourcePath,
    scope: raw.scope || 'project',
    trusted,
    enabled,
    status,
    healthStatus: 'unknown',
    validationErrors: validation.errors.length > 0 ? validation.errors : undefined,
    unknownKeys: raw.unknownKeys && Object.keys(raw.unknownKeys).length > 0 ? raw.unknownKeys : undefined,
    rawConfig: raw.rawConfig,
    imported: raw.imported,
    importedAt: raw.importedAt,
    tools: [],
    resources: [],
    resourceTemplates: [],
    prompts: [],
  };
}

export function parseMcpJsonConfig(
  jsonText: string,
  options: {
    source: string;
    sourcePath?: string;
    scope?: 'project' | 'user' | 'plugin' | 'custom';
    imported?: boolean;
  }
): { servers: McpServerConfig[]; errors: string[]; redactedKeys: string[] } {
  const errors: string[] = [];
  const redactedKeys = new Set<string>();
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch (err) {
    return {
      servers: [],
      errors: [`Invalid MCP JSON configuration: ${err instanceof Error ? err.message : String(err)}`],
      redactedKeys: [],
    };
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { servers: [], errors: ['MCP configuration must be a JSON object.'], redactedKeys: [] };
  }

  const root = parsed as Record<string, unknown>;
  const map =
    root.mcpServers && typeof root.mcpServers === 'object' && !Array.isArray(root.mcpServers)
      ? (root.mcpServers as Record<string, unknown>)
      : root.servers && typeof root.servers === 'object' && !Array.isArray(root.servers)
      ? (root.servers as Record<string, unknown>)
      : {};

  if (Object.keys(map).length === 0) {
    return { servers: [], errors: ['No entries found under "mcpServers" (or "servers").'], redactedKeys: [] };
  }

  const servers: McpServerConfig[] = [];
  const seenNames = new Map<string, number>();

  for (const [name, rawEntry] of Object.entries(map)) {
    if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) {
      errors.push(`Skipped malformed MCP entry "${name}".`);
      continue;
    }
    const cfg = rawEntry as Record<string, unknown>;
    const envObj = cfg.env && typeof cfg.env === 'object' && !Array.isArray(cfg.env) ? (cfg.env as Record<string, unknown>) : undefined;
    const headersObj =
      cfg.headers && typeof cfg.headers === 'object' && !Array.isArray(cfg.headers)
        ? (cfg.headers as Record<string, unknown>)
        : undefined;
    const envVarNames = envObj ? Object.keys(envObj) : [];
    const headersRedacted = headersObj ? Object.keys(headersObj) : [];
    envVarNames.forEach((k) => redactedKeys.add(k));
    headersRedacted.forEach((k) => redactedKeys.add(k));

    // Preserve unknown keys verbatim (with secret values stripped)
    const unknownKeys: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(cfg)) {
      if (!KNOWN_MCP_KEYS.has(k)) {
        unknownKeys[k] = sanitizeMcpValue(v);
      }
    }

    // Build sanitized raw snapshot (env & header VALUES stripped forever)
    const sanitizedRaw: Record<string, unknown> = {
      ...sanitizeMcpValue(unknownKeys) as Record<string, unknown>,
      ...(typeof cfg.type === 'string' ? { type: cfg.type } : {}),
      ...(typeof cfg.transport === 'string' ? { transport: cfg.transport } : {}),
      ...(typeof cfg.command === 'string' ? { command: redactMcpText(cfg.command) } : {}),
      ...(Array.isArray(cfg.args) ? { args: cfg.args.map((a) => redactMcpText(String(a))) } : {}),
      ...(typeof cfg.cwd === 'string' ? { cwd: cfg.cwd } : {}),
      ...(typeof cfg.url === 'string' ? { url: redactMcpText(cfg.url) } : {}),
      ...(typeof cfg.endpoint === 'string' ? { endpoint: redactMcpText(cfg.endpoint) } : {}),
      ...(envObj ? { env: Object.fromEntries(envVarNames.map((k) => [k, '[REDACTED]'])) } : {}),
      ...(headersObj ? { headers: Object.fromEntries(headersRedacted.map((k) => [k, '[REDACTED]'])) } : {}),
    };

    const rawUrl = typeof cfg.url === 'string' ? cfg.url : typeof cfg.endpoint === 'string' ? cfg.endpoint : undefined;
    const count = (seenNames.get(name) || 0) + 1;
    seenNames.set(name, count);

    const server = normalizeMcpServerConfig({
      name,
      description: typeof cfg.description === 'string' ? cfg.description : undefined,
      transport: typeof cfg.type === 'string' ? cfg.type : typeof cfg.transport === 'string' ? cfg.transport : undefined,
      command: typeof cfg.command === 'string' ? cfg.command : undefined,
      args: Array.isArray(cfg.args) ? cfg.args.map(String) : undefined,
      cwd: typeof cfg.cwd === 'string' ? cfg.cwd : undefined,
      url: rawUrl,
      envVarNames,
      headersRedacted,
      source: options.source,
      sourcePath: options.sourcePath,
      scope: options.scope || 'project',
      // NEVER auto-trust imported or discovered servers
      trusted: false,
      enabled: cfg.disabled === true ? false : cfg.enabled !== false,
      unknownKeys,
      rawConfig: sanitizedRaw,
      imported: options.imported,
      importedAt: options.imported ? Date.now() : undefined,
    });

    if (count > 1) {
      server.conflictWarning = `Duplicate server name "${name}" inside ${options.source}.`;
    }
    servers.push(server);
  }

  return { servers, errors, redactedKeys: Array.from(redactedKeys).sort() };
}

/**
 * Backward-compatible wrapper preserving the existing Phase 1–5 signature.
 */
export function parseMcpJsonText(
  jsonText: string,
  source: string,
  scope: 'project' | 'user' | 'plugin' | 'custom' = 'project'
): { servers: McpServerConfig[]; error?: string } {
  const res = parseMcpJsonConfig(jsonText, { source, scope });
  return {
    servers: res.servers,
    error: res.errors.length > 0 && res.servers.length === 0 ? res.errors[0] : undefined,
  };
}

/**
 * Deterministic scope precedence (`project > user > plugin > custom`).
 * Never silently discards conflicting servers with the same name.
 */
export function mergeAndDeduplicateMcpServers(
  servers: McpServerConfig[],
  disabledIds: string[] = [],
  trustedIds: string[] = []
): McpServerConfig[] {
  const disabledSet = new Set(disabledIds);
  const trustedSet = new Set(trustedIds);
  const byName = new Map<string, McpServerConfig>();
  const out: McpServerConfig[] = [];

  for (const s of servers) {
    const trusted = trustedSet.has(s.id) || s.trusted === true;
    const enabled = !disabledSet.has(s.id) && s.enabled !== false;
    const nextStatus: McpServerConfig['status'] =
      s.transport === 'unknown'
        ? 'unsupported'
        : !enabled
        ? 'disabled'
        : !trusted
        ? 'untrusted'
        : s.status === 'untrusted' || s.status === 'disabled'
        ? 'disconnected'
        : s.status;

    const normalized: McpServerConfig = {
      ...s,
      trusted,
      enabled,
      status: nextStatus,
    };

    const existing = byName.get(normalized.name);
    if (!existing) {
      byName.set(normalized.name, normalized);
      continue;
    }

    // Exact same ID (e.g. imported copy + live scan) — keep fresher runtime status/tools
    if (existing.id === normalized.id) {
      const winner =
        normalized.status === 'connected' && existing.status !== 'connected'
          ? normalized
          : existing.status === 'connected' && normalized.status !== 'connected'
          ? { ...existing, conflictWarning: normalized.conflictWarning || existing.conflictWarning }
          : normalized;
      byName.set(normalized.name, winner);
      continue;
    }

    const existingPrio = SCOPE_PRIORITY[existing.scope] || 0;
    const nextPrio = SCOPE_PRIORITY[normalized.scope] || 0;
    if (nextPrio > existingPrio) {
      byName.set(normalized.name, {
        ...normalized,
        conflictWarning: `Overrides lower-scope "${existing.name}" from ${existing.sourcePath || existing.source} (${existing.scope}).`,
      });
    } else if (nextPrio === existingPrio) {
      out.push({
        ...normalized,
        conflictWarning: `Duplicate server name "${normalized.name}" also defined in ${existing.sourcePath || existing.source} (${existing.scope}).`,
      });
    } else {
      // Lower-scope server kept in conflict visibility without overwriting winner
      out.push({
        ...normalized,
        conflictWarning: `Shadowed by higher-scope "${existing.name}" from ${existing.sourcePath || existing.source} (${existing.scope}).`,
      });
    }
  }

  return [...byName.values(), ...out].sort((a, b) => {
    const pDiff = (SCOPE_PRIORITY[b.scope] || 0) - (SCOPE_PRIORITY[a.scope] || 0);
    if (pDiff !== 0) return pDiff;
    return a.name.localeCompare(b.name);
  });
}

function enrichToolDef(server: McpServerConfig, raw: { name: string; description?: string; inputSchema?: Record<string, unknown> }): McpToolDef {
  const schema = raw.inputSchema && typeof raw.inputSchema === 'object' ? raw.inputSchema : { type: 'object', properties: {} };
  const props =
    schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
      ? Object.keys(schema.properties as Record<string, unknown>)
      : [];
  const requiredFields = Array.isArray(schema.required) ? schema.required.map(String) : [];
  const optionalFields = props.filter((p) => !requiredFields.includes(p));
  const invalidName = !raw.name || !raw.name.trim();
  return {
    serverId: server.id,
    serverName: server.name,
    name: raw.name,
    qualifiedName: buildMcpQualifiedToolName(server.name, raw.name),
    description: raw.description || `MCP tool ${raw.name} from ${server.name}`,
    inputSchema: schema,
    requiredFields,
    optionalFields,
    available: server.enabled && server.trusted && !invalidName,
    compatStatus: invalidName ? 'invalid' : 'compatible',
    permissionHint: server.trusted ? 'ask' : 'deny',
  };
}

export function applyMcpProbeResult(
  server: McpServerConfig,
  probe: {
    ok: boolean;
    status?: McpServerConfig['status'];
    error?: string;
    protocolVersion?: string;
    serverVersion?: string;
    capabilities?: Record<string, unknown>;
    sessionId?: string;
    tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
    resources?: Array<{ uri: string; name: string; description?: string; mimeType?: string }>;
    resourceTemplates?: Array<{ uriTemplate?: string; uri?: string; name: string; description?: string; mimeType?: string }>;
    prompts?: Array<{ name: string; description?: string; arguments?: Array<{ name: string; description?: string; required?: boolean }> }>;
  }
): McpServerConfig {
  if (!probe.ok) {
    const errLower = (probe.error || '').toLowerCase();
    const status: McpServerConfig['status'] =
      probe.status ||
      (/401|403|unauthori|forbidden|api key|auth/i.test(errLower) ? 'auth_required' : 'error');
    return {
      ...server,
      status,
      healthStatus: status === 'auth_required' ? 'degraded' : 'unreachable',
      lastError: redactMcpText(probe.error || 'Connection failed'),
      lastCheckedAt: Date.now(),
    };
  }

  const tools: McpToolDef[] = (probe.tools || []).map((t) => enrichToolDef(server, t));
  const resources: McpResourceDef[] = (probe.resources || []).map((r) => ({
    serverId: server.id,
    serverName: server.name,
    uri: r.uri,
    name: r.name,
    description: r.description,
    mimeType: r.mimeType,
  }));
  const resourceTemplates: McpResourceDef[] = (probe.resourceTemplates || []).map((rt) => ({
    serverId: server.id,
    serverName: server.name,
    uri: rt.uriTemplate || rt.uri || '',
    uriTemplate: rt.uriTemplate || rt.uri,
    isTemplate: true,
    name: rt.name,
    description: rt.description,
    mimeType: rt.mimeType,
  }));
  const prompts: McpPromptDef[] = (probe.prompts || []).map((p) => ({
    serverId: server.id,
    serverName: server.name,
    name: p.name,
    description: p.description,
    arguments: p.arguments,
  }));

  const now = Date.now();
  return {
    ...server,
    status: 'connected',
    healthStatus: 'healthy',
    protocolVersion: probe.protocolVersion || server.protocolVersion || '2025-03-26',
    serverVersion: probe.serverVersion || server.serverVersion,
    capabilities: probe.capabilities || server.capabilities,
    sessionId: probe.sessionId || server.sessionId,
    lastError: undefined,
    lastCheckedAt: now,
    lastConnectedAt: now,
    tools,
    resources,
    resourceTemplates,
    prompts,
  };
}

/**
 * Validates tool call arguments against the advertised JSON Schema before execution.
 */
export function validateMcpToolArguments(
  tool: Pick<McpToolDef, 'name' | 'inputSchema'>,
  args: Record<string, unknown>
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!args || typeof args !== 'object' || Array.isArray(args)) {
    return { valid: false, errors: [`Tool "${tool.name}" arguments must be a JSON object.`] };
  }
  const schema = tool.inputSchema || {};
  const required = Array.isArray(schema.required) ? schema.required.map(String) : [];
  for (const key of required) {
    if (args[key] === undefined || args[key] === null) {
      errors.push(`Missing required argument "${key}" for MCP tool "${tool.name}".`);
    }
  }
  const props =
    schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
      ? (schema.properties as Record<string, Record<string, unknown>>)
      : {};
  for (const [k, val] of Object.entries(args)) {
    const pSchema = props[k];
    if (!pSchema || val === undefined || val === null) continue;
    const expectedType = typeof pSchema.type === 'string' ? pSchema.type : undefined;
    if (expectedType === 'string' && typeof val !== 'string') {
      errors.push(`Argument "${k}" must be a string.`);
    } else if (expectedType === 'number' && typeof val !== 'number') {
      errors.push(`Argument "${k}" must be a number.`);
    } else if (expectedType === 'integer' && (typeof val !== 'number' || !Number.isInteger(val))) {
      errors.push(`Argument "${k}" must be an integer.`);
    } else if (expectedType === 'boolean' && typeof val !== 'boolean') {
      errors.push(`Argument "${k}" must be a boolean.`);
    } else if (expectedType === 'array' && !Array.isArray(val)) {
      errors.push(`Argument "${k}" must be an array.`);
    } else if (expectedType === 'object' && (typeof val !== 'object' || Array.isArray(val))) {
      errors.push(`Argument "${k}" must be an object.`);
    }
    if (Array.isArray(pSchema.enum) && !pSchema.enum.includes(val)) {
      errors.push(`Argument "${k}" must be one of: ${pSchema.enum.join(', ')}.`);
    }
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Filters MCP tools by allowlist/denylist for scoped Agent, Command, or Skill execution.
 */
export function filterMcpToolsForScope(
  tools: McpToolDef[],
  options?: { allowlist?: string[]; denylist?: string[] }
): McpToolDef[] {
  const allow = options?.allowlist && options.allowlist.length > 0
    ? new Set(options.allowlist.map((x) => x.toLowerCase()))
    : null;
  const deny = new Set((options?.denylist || []).map((x) => x.toLowerCase()));

  return tools.filter((t) => {
    const q = t.qualifiedName.toLowerCase();
    const dot = `${t.serverName}.${t.name}`.toLowerCase();
    const srv = t.serverName.toLowerCase();
    const n = t.name.toLowerCase();
    if (deny.has(q) || deny.has(dot) || deny.has(n) || deny.has(srv) || deny.has(`${srv}.*`)) {
      return false;
    }
    if (!allow) return true;
    return allow.has(q) || allow.has(dot) || allow.has(n) || allow.has(srv) || allow.has(`${srv}.*`);
  });
}

export function buildMcpToolRegistry(servers: McpServerConfig[]): McpToolDef[] {
  const seen = new Set<string>();
  const registry: McpToolDef[] = [];
  for (const s of servers) {
    if (!s.enabled || !s.trusted || s.status !== 'connected') continue;
    for (const tool of s.tools) {
      if (seen.has(tool.qualifiedName)) continue;
      seen.add(tool.qualifiedName);
      registry.push({
        ...tool,
        serverId: tool.serverId || s.id,
        available: true,
      });
    }
  }
  return registry;
}

export function getConnectedMcpToolDefinitions(
  servers: McpServerConfig[],
  scopeOptions?: { allowlist?: string[]; denylist?: string[] }
): ToolDefinition[] {
  const tools = filterMcpToolsForScope(buildMcpToolRegistry(servers), scopeOptions);
  return tools.map((tool) => {
    const schema = tool.inputSchema || {};
    const props =
      schema.properties && typeof schema.properties === 'object' && !Array.isArray(schema.properties)
        ? (schema.properties as Record<string, unknown>)
        : {};
    const req = Array.isArray(schema.required) ? schema.required.map(String) : undefined;
    return {
      name: tool.qualifiedName,
      description: `[MCP:${tool.serverName}] ${tool.description}`,
      parameters: {
        type: 'object',
        properties: props,
        ...(req ? { required: req } : {}),
      },
    };
  });
}

export interface McpToolCallResponse {
  ok: boolean;
  content?: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
  error?: string;
}

export interface McpTransportAdapter {
  callTool(
    server: McpServerConfig,
    toolName: string,
    args: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<McpToolCallResponse>;
  readResource?(
    server: McpServerConfig,
    uri: string,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; contents?: Array<{ uri: string; mimeType?: string; text?: string }>; error?: string }>;
  getPrompt?(
    server: McpServerConfig,
    promptName: string,
    args?: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<{ ok: boolean; description?: string; messages?: Array<{ role: string; content: unknown }>; error?: string }>;
}

/**
 * Parses either JSON or SSE (`data: {...}`) MCP HTTP responses.
 */
export async function parseMcpHttpResponseBody(response: Response): Promise<{
  sessionId?: string;
  json?: Record<string, unknown>;
  error?: string;
}> {
  const sessionId = response.headers.get('mcp-session-id') || undefined;
  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const text = await response.text();
  if (!text.trim()) return { sessionId, json: {} };

  if (contentType.includes('text/event-stream') || text.startsWith('event:') || text.startsWith('data:')) {
    const lines = text.split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        return { sessionId, json: JSON.parse(payload) as Record<string, unknown> };
      } catch {
        // continue searching previous data frame
      }
    }
    return { sessionId, error: 'SSE response did not contain a valid JSON-RPC frame.' };
  }

  try {
    return { sessionId, json: JSON.parse(text) as Record<string, unknown> };
  } catch (err) {
    return { sessionId, error: `Invalid JSON response: ${err instanceof Error ? err.message : String(err)}` };
  }
}

export interface ExecuteMcpToolPipelineParams {
  servers: McpServerConfig[];
  qualifiedToolName: string;
  args: Record<string, unknown>;
  origin: ExecutionOrigin;
  permissionMode: PermissionMode;
  workspaceId?: string;
  agentId?: string;
  commandId?: string;
  skillContext?: string[];
  allowlist?: string[];
  denylist?: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
  transport: McpTransportAdapter;
  onHook?: (params: {
    event: 'PreToolUse' | 'PostToolUse' | 'PostToolUseFailure';
    correlationId: string;
    toolName: string;
    payload: Record<string, unknown>;
  }) => Promise<{ blocked?: boolean; reason?: string; updatedInput?: Record<string, unknown> } | void>;
}

export interface ExecuteMcpToolPipelineResult {
  ok: boolean;
  output: string;
  isError: boolean;
  log: McpExecutionLog;
  raw?: McpToolCallResponse;
}

/**
 * Shared 12-step MCP tool execution pipeline used identically by Terminal, Automatic CLI, Agents, and Commands.
 */
export async function executeMcpToolPipeline(
  params: ExecuteMcpToolPipelineParams
): Promise<ExecuteMcpToolPipelineResult> {
  const startedAt = Date.now();
  const execId = `mcpexec_${startedAt}_${Math.random().toString(36).slice(2, 8)}`;

  const makeLog = (
    overrides: Partial<McpExecutionLog> & { status: McpExecutionLog['status']; serverId?: string; serverName?: string; toolName?: string }
  ): McpExecutionLog => {
    const completedAt = Date.now();
    return {
      id: execId,
      serverId: overrides.serverId || 'unknown',
      serverName: overrides.serverName || 'unknown',
      toolId: params.qualifiedToolName,
      toolName: overrides.toolName || params.qualifiedToolName,
      operation: 'tool_call',
      origin: params.origin,
      workspaceId: params.workspaceId,
      agentId: params.agentId,
      commandId: params.commandId,
      skillContext: params.skillContext,
      permissionDecision: overrides.permissionDecision,
      startedAt,
      completedAt,
      durationMs: Math.max(0, completedAt - startedAt),
      status: overrides.status,
      resultSummary: overrides.resultSummary ? redactMcpText(overrides.resultSummary).slice(0, 600) : undefined,
      error: overrides.error ? redactMcpText(overrides.error).slice(0, 600) : undefined,
    };
  };

  // 1. Resolve server & tool
  const parsed = parseMcpQualifiedToolName(params.qualifiedToolName);
  if (!parsed) {
    const error = `Invalid qualified MCP tool identifier "${params.qualifiedToolName}".`;
    return { ok: false, output: error, isError: true, log: makeLog({ status: 'error', error }) };
  }
  const server = params.servers.find(
    (s) => s.name === parsed.serverName || s.name.replace(/[^a-zA-Z0-9_-]/g, '_') === parsed.serverName
  );
  if (!server) {
    const error = `MCP server "${parsed.serverName}" is not registered.`;
    return { ok: false, output: error, isError: true, log: makeLog({ status: 'disconnected', serverName: parsed.serverName, toolName: parsed.toolName, error }) };
  }

  // 2. Confirm trust
  if (!server.trusted) {
    const error = `MCP server "${server.name}" is untrusted. Trust it explicitly in Extensions → MCP before calling tools.`;
    return { ok: false, output: error, isError: true, log: makeLog({ status: 'untrusted', serverId: server.id, serverName: server.name, toolName: parsed.toolName, permissionDecision: 'deny', error }) };
  }

  // 3. Confirm enabled & connected
  if (!server.enabled) {
    const error = `MCP server "${server.name}" is disabled.`;
    return { ok: false, output: error, isError: true, log: makeLog({ status: 'denied', serverId: server.id, serverName: server.name, toolName: parsed.toolName, permissionDecision: 'deny', error }) };
  }
  if (server.status !== 'connected') {
    const error = `MCP server "${server.name}" is not connected (status: ${server.status}).`;
    return { ok: false, output: error, isError: true, log: makeLog({ status: 'disconnected', serverId: server.id, serverName: server.name, toolName: parsed.toolName, error }) };
  }

  const tool = server.tools.find(
    (t) => t.qualifiedName === params.qualifiedToolName || t.name === parsed.toolName
  );
  if (!tool) {
    const error = `Tool "${parsed.toolName}" is not advertised by MCP server "${server.name}".`;
    return { ok: false, output: error, isError: true, log: makeLog({ status: 'error', serverId: server.id, serverName: server.name, toolName: parsed.toolName, error }) };
  }

  // Scope allowlist/denylist check (Agent/Command/Skill)
  const scoped = filterMcpToolsForScope([tool], { allowlist: params.allowlist, denylist: params.denylist });
  if (scoped.length === 0) {
    const error = `MCP tool "${tool.qualifiedName}" is blocked by current agent/command/skill scope restrictions.`;
    return { ok: false, output: error, isError: true, log: makeLog({ status: 'denied', serverId: server.id, serverName: server.name, toolName: tool.name, permissionDecision: 'deny', error }) };
  }

  // 4. Validate tool arguments against JSON Schema
  let effectiveArgs = params.args || {};
  const argCheck = validateMcpToolArguments(tool, effectiveArgs);
  if (!argCheck.valid) {
    const error = argCheck.errors.join(' ');
    return { ok: false, output: error, isError: true, log: makeLog({ status: 'error', serverId: server.id, serverName: server.name, toolName: tool.name, error }) };
  }

  // 5. Shared Permission Engine check
  const perm = evaluateExtensionAction({
    subsystem: 'mcp',
    actionName: tool.qualifiedName,
    mode: params.permissionMode,
    enabled: server.enabled,
    trusted: server.trusted,
  });
  if (perm.decision === 'deny') {
    const error = perm.reason || `Permission denied for MCP tool "${tool.qualifiedName}".`;
    return { ok: false, output: error, isError: true, log: makeLog({ status: 'denied', serverId: server.id, serverName: server.name, toolName: tool.name, permissionDecision: 'deny', error }) };
  }

  // 6. Dispatch PreToolUse hook (single correlation)
  if (params.onHook) {
    const hookRes = await params.onHook({
      event: 'PreToolUse',
      correlationId: `${execId}:pre`,
      toolName: tool.qualifiedName,
      payload: sanitizeMcpValue({ serverName: server.name, toolName: tool.name, args: effectiveArgs }) as Record<string, unknown>,
    });
    if (hookRes?.updatedInput && typeof hookRes.updatedInput === 'object') {
      effectiveArgs = hookRes.updatedInput;
    }
    if (hookRes?.blocked) {
      const error = hookRes.reason || `PreToolUse hook blocked MCP tool "${tool.qualifiedName}".`;
      return { ok: false, output: error, isError: true, log: makeLog({ status: 'blocked', serverId: server.id, serverName: server.name, toolName: tool.name, permissionDecision: perm.decision, error }) };
    }
  }

  // 7. Cancellation & timeout coordination
  if (params.signal?.aborted) {
    const error = `MCP tool "${tool.qualifiedName}" was cancelled before execution.`;
    return { ok: false, output: error, isError: true, log: makeLog({ status: 'cancelled', serverId: server.id, serverName: server.name, toolName: tool.name, permissionDecision: perm.decision, error }) };
  }
  const ac = new AbortController();
  let timedOut = false;
  const timeoutMs = params.timeoutMs && params.timeoutMs > 0 ? params.timeoutMs : 20000;
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, timeoutMs);
  const onParentAbort = () => ac.abort();
  params.signal?.addEventListener('abort', onParentAbort, { once: true });

  try {
    // 8. Execute via transport adapter (racing abort signal for guaranteed timeout/cancel)
    const abortPromise = new Promise<never>((_, reject) => {
      const onAbort = () => {
        reject(new Error(timedOut ? `MCP tool "${tool.qualifiedName}" timed out after ${timeoutMs}ms.` : `MCP tool "${tool.qualifiedName}" cancelled.`));
      };
      if (ac.signal.aborted) onAbort();
      else ac.signal.addEventListener('abort', onAbort, { once: true });
    });
    const res = await Promise.race([
      params.transport.callTool(server, tool.name, effectiveArgs, ac.signal),
      abortPromise,
    ]);
    const textParts = Array.isArray(res.content)
      ? res.content
          .map((c) => (typeof c.text === 'string' ? c.text : JSON.stringify(c)))
          .filter(Boolean)
      : [];
    const output = redactMcpText(
      textParts.join('\n') ||
        (res.structuredContent ? JSON.stringify(sanitizeMcpValue(res.structuredContent), null, 2) : '') ||
        (res.ok ? 'MCP tool completed with empty response.' : res.error || 'MCP tool execution failed.')
    );
    const failed = !res.ok || res.isError === true;

    if (params.onHook) {
      await params.onHook({
        event: failed ? 'PostToolUseFailure' : 'PostToolUse',
        correlationId: `${execId}:post`,
        toolName: tool.qualifiedName,
        payload: sanitizeMcpValue({ serverName: server.name, toolName: tool.name, ok: !failed, ...(failed ? { error: output.slice(0, 400) } : {}) }) as Record<string, unknown>,
      });
    }

    const log = makeLog({
      status: failed ? 'error' : 'ok',
      serverId: server.id,
      serverName: server.name,
      toolName: tool.name,
      permissionDecision: perm.decision,
      resultSummary: failed ? undefined : output,
      error: failed ? output : undefined,
    });
    return { ok: !failed, output, isError: failed, log, raw: res };
  } catch (err) {
    const isAbort = ac.signal.aborted;
    const status: McpExecutionLog['status'] = timedOut ? 'timeout' : isAbort ? 'cancelled' : 'error';
    const message = timedOut
      ? `MCP tool "${tool.qualifiedName}" timed out after ${timeoutMs}ms.`
      : isAbort
      ? `MCP tool "${tool.qualifiedName}" was cancelled.`
      : redactMcpText(err instanceof Error ? err.message : String(err));

    if (params.onHook) {
      await params.onHook({
        event: 'PostToolUseFailure',
        correlationId: `${execId}:post-err`,
        toolName: tool.qualifiedName,
        payload: { serverName: server.name, toolName: tool.name, ok: false, error: message },
      });
    }
    return {
      ok: false,
      output: message,
      isError: true,
      log: makeLog({ status, serverId: server.id, serverName: server.name, toolName: tool.name, permissionDecision: perm.decision, error: message }),
    };
  } finally {
    clearTimeout(timer);
    params.signal?.removeEventListener('abort', onParentAbort);
  }
}
