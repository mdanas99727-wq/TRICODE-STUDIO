import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type {
  CodexAgentsConfigSummary,
  CodexAllowedImageMime,
  CodexConversationSnapshot,
  CodexCustomAgentDef,
  CodexDiscoveryResult,
  CodexDynamicCapabilityItem,
  CodexImageAttachment,
  CodexPluginInfo,
  CodexRestoredItem,
  CodexSubagentAction,
  CodexSubagentRecord,
  CodexSubagentStatus,
  CodexWebSearchConfig,
  CodexWebSearchEvent,
  CodexWebSearchMode,
  CodexWebSearchResultItem,
} from '../src/shared/codexAdvancedTypes.js';
import type { CodexModelInfo, CodexRuntimeStatus } from '../src/shared/codexTypes.js';
import {
  canonicalizeCodexPath,
  normalizeCodexPathKey,
  redactCodexText,
} from './codexAppServer.js';

export const MAX_CODEX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_CODEX_IMAGES_PER_TURN = 4;

const ALLOWED_IMAGE_MIMES = new Set<CodexAllowedImageMime>([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

const SECRET_CONFIG_KEY_RE = /(api[_-]?key|token|secret|password|authorization|bearer|credential|cookie)/i;

function isInsideRootCanonical(candidate: string, root: string): boolean {
  const ck = normalizeCodexPathKey(canonicalizeCodexPath(candidate));
  const rk = normalizeCodexPathKey(canonicalizeCodexPath(root));
  const sep = rk.endsWith(path.sep) ? rk : rk + path.sep;
  return ck === rk || ck.startsWith(sep);
}

function safeHttpUrl(raw: unknown): string | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
    return u.toString();
  } catch {
    return null;
  }
}

/**
 * Recursively redacts secret-bearing config fields before surfacing runtime config to the UI.
 */
export function redactCodexConfigSecrets(raw: unknown): unknown {
  if (raw === null || raw === undefined) return raw;
  if (typeof raw === 'string') return redactCodexText(raw);
  if (Array.isArray(raw)) return raw.map((item) => redactCodexConfigSecrets(item));
  if (typeof raw !== 'object') return raw;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (SECRET_CONFIG_KEY_RE.test(k) || k.toLowerCase() === 'env' || k.toLowerCase() === 'headers') {
      out[k] = '[redacted]';
    } else {
      out[k] = redactCodexConfigSecrets(v);
    }
  }
  return out;
}

// ============================================================
// 1. Subagent Event Interpreter (collabAgentToolCall)
// ============================================================

function mapSubagentStatus(raw: unknown): CodexSubagentStatus {
  const s = String(raw || '').toLowerCase();
  if (s === 'inprogress' || s === 'in_progress' || s === 'running' || s === 'pending') return 'inProgress';
  if (s === 'completed' || s === 'done' || s === 'success') return 'completed';
  if (s === 'failed' || s === 'error' || s === 'errored') return 'failed';
  if (s === 'interrupted' || s === 'cancelled' || s === 'canceled') return 'interrupted';
  return 'unknown';
}

function mapSubagentAction(raw: unknown): CodexSubagentAction {
  const s = String(raw || '');
  if (s === 'spawnAgent' || s === 'sendInput' || s === 'wait' || s === 'closeAgent' || s === 'resumeAgent') {
    return s;
  }
  return 'unknown';
}

/**
 * Parses a genuine Codex App Server `collabAgentToolCall` item without fabricating threads.
 */
export function parseCollabAgentToolCall(
  item: Record<string, unknown>,
  parentThreadId?: string,
  turnId?: string
): CodexSubagentRecord | null {
  if (!item || item.type !== 'collabAgentToolCall') return null;
  const id = String(item.id || '').trim();
  if (!id) return null;

  const receiverIds = Array.isArray(item.receiverThreadIds)
    ? item.receiverThreadIds.map((v) => String(v || '').trim()).filter(Boolean)
    : [];

  const rawStates =
    item.agentStates && typeof item.agentStates === 'object' && !Array.isArray(item.agentStates)
      ? (item.agentStates as Record<string, unknown>)
      : {};
  const agentStates: CodexSubagentRecord['agentStates'] = [];
  for (const [tid, st] of Object.entries(rawStates)) {
    const cleanTid = String(tid || '').trim();
    if (!cleanTid) continue;
    if (st && typeof st === 'object') {
      const obj = st as Record<string, unknown>;
      agentStates.push({
        threadId: cleanTid,
        nickname: typeof obj.nickname === 'string' ? obj.nickname : undefined,
        role: typeof obj.role === 'string' ? obj.role : undefined,
        status: mapSubagentStatus(obj.status),
        summary: typeof obj.message === 'string'
          ? redactCodexText(obj.message)
          : typeof obj.summary === 'string'
          ? redactCodexText(obj.summary)
          : undefined,
      });
    } else {
      agentStates.push({ threadId: cleanTid, status: mapSubagentStatus(st) });
    }
  }

  const senderId =
    typeof item.senderThreadId === 'string' && item.senderThreadId.trim()
      ? item.senderThreadId.trim()
      : parentThreadId;

  return {
    id,
    action: mapSubagentAction(item.tool || item.action),
    parentThreadId: senderId,
    turnId,
    receiverThreadIds: receiverIds,
    task: typeof item.prompt === 'string' ? redactCodexText(item.prompt) : undefined,
    status: mapSubagentStatus(item.status),
    agentStates,
    result:
      typeof item.result === 'string'
        ? redactCodexText(item.result)
        : typeof item.message === 'string'
        ? redactCodexText(item.message)
        : undefined,
    updatedAt: Date.now(),
  };
}

// ============================================================
// 2. Custom Agent Discovery (.codex/agents/*.toml)
// ============================================================

/**
 * Lightweight, safe TOML subset parser tailored for Codex config.toml and agent definitions.
 * Handles top-level strings, multiline triple-quoted strings, numbers, booleans, and [section] headers.
 */
export function parseSimpleToml(raw: string): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'TOML content must be a string.' };
  const root: Record<string, unknown> = {};
  let current: Record<string, unknown> = root;
  const lines = raw.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    // Reject unclosed brackets or obviously malformed lines
    const secMatch = trimmed.match(/^\[([A-Za-z0-9_.\-"']+)\]\s*(?:#.*)?$/);
    if (secMatch) {
      const secPath = secMatch[1].replace(/["']/g, '').split('.').filter(Boolean);
      let cursor: Record<string, unknown> = root;
      for (const seg of secPath) {
        if (!cursor[seg] || typeof cursor[seg] !== 'object' || Array.isArray(cursor[seg])) {
          cursor[seg] = {};
        }
        cursor = cursor[seg] as Record<string, unknown>;
      }
      current = cursor;
      continue;
    }

    const kvMatch = trimmed.match(/^([A-Za-z0-9_-]+)\s*=\s*(.*)$/);
    if (!kvMatch) {
      return { ok: false, error: `Invalid TOML syntax at line ${i + 1}.` };
    }
    const key = kvMatch[1];
    let valRaw = kvMatch[2].trim();

    if (valRaw.startsWith('"""')) {
      let rest = valRaw.slice(3);
      const endIdx = rest.indexOf('"""');
      if (endIdx >= 0) {
        current[key] = rest.slice(0, endIdx).trim();
        continue;
      }
      const chunks: string[] = [rest];
      let closed = false;
      while (++i < lines.length) {
        const line = lines[i];
        const closePos = line.indexOf('"""');
        if (closePos >= 0) {
          chunks.push(line.slice(0, closePos));
          closed = true;
          break;
        }
        chunks.push(line);
      }
      if (!closed) {
        return { ok: false, error: `Unclosed multiline string for key "${key}".` };
      }
      current[key] = chunks.join('\n').trim();
      continue;
    }

    // Strip inline comment outside quotes
    if (valRaw.startsWith('"')) {
      const m = valRaw.match(/^"((?:\\.|[^"\\])*)"\s*(?:#.*)?$/);
      if (!m) return { ok: false, error: `Malformed string value for key "${key}" at line ${i + 1}.` };
      current[key] = m[1].replace(/\\"/g, '"').replace(/\\n/g, '\n').replace(/\\\\/g, '\\');
    } else if (valRaw.startsWith("'")) {
      const m = valRaw.match(/^'([^']*)'\s*(?:#.*)?$/);
      if (!m) return { ok: false, error: `Malformed literal string for key "${key}" at line ${i + 1}.` };
      current[key] = m[1];
    } else {
      const noComment = valRaw.split('#')[0].trim();
      if (noComment === 'true') current[key] = true;
      else if (noComment === 'false') current[key] = false;
      else if (/^-?\d+(\.\d+)?$/.test(noComment)) current[key] = Number(noComment);
      else return { ok: false, error: `Unsupported TOML value for key "${key}" at line ${i + 1}.` };
    }
  }

  return { ok: true, data: root };
}

function scanAgentsDir(dirPath: string, scope: 'user' | 'project'): CodexCustomAgentDef[] {
  const results: CodexCustomAgentDef[] = [];
  if (!fs.existsSync(dirPath)) return results;
  let realDir: string;
  try {
    realDir = canonicalizeCodexPath(dirPath);
  } catch {
    return results;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(realDir, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const ent of entries) {
    if (!ent.name.endsWith('.toml')) continue;
    const fullPath = path.join(realDir, ent.name);
    if (!isInsideRootCanonical(fullPath, realDir)) {
      results.push({
        name: ent.name.replace(/\.toml$/i, ''),
        scope,
        path: fullPath,
        valid: false,
        error: 'Blocked agent definition escaping the agents directory via symlink.',
      });
      continue;
    }
    let raw = '';
    try {
      raw = fs.readFileSync(fullPath, 'utf8');
    } catch (err) {
      results.push({
        name: ent.name.replace(/\.toml$/i, ''),
        scope,
        path: fullPath,
        valid: false,
        error: redactCodexText(err instanceof Error ? err.message : String(err)),
      });
      continue;
    }
    const parsed = parseSimpleToml(raw);
    if (!parsed.ok) {
      results.push({
        name: ent.name.replace(/\.toml$/i, ''),
        scope,
        path: fullPath,
        valid: false,
        error: parsed.error,
      });
      continue;
    }
    const d = parsed.data;
    const name = typeof d.name === 'string' ? d.name.trim() : '';
    const description = typeof d.description === 'string' ? d.description.trim() : '';
    const instructions =
      typeof d.developer_instructions === 'string'
        ? d.developer_instructions.trim()
        : typeof d.instructions === 'string'
        ? d.instructions.trim()
        : '';
    const missing: string[] = [];
    if (!name) missing.push('name');
    if (!description) missing.push('description');
    if (!instructions) missing.push('developer_instructions');
    if (missing.length > 0) {
      results.push({
        name: name || ent.name.replace(/\.toml$/i, ''),
        description: description || undefined,
        scope,
        path: fullPath,
        valid: false,
        error: `Missing required field(s): ${missing.join(', ')}.`,
      });
      continue;
    }
    results.push({
      name,
      description,
      model: typeof d.model === 'string' ? d.model.trim() : undefined,
      reasoningEffort:
        typeof d.reasoning_effort === 'string'
          ? d.reasoning_effort.trim()
          : typeof d.model_reasoning_effort === 'string'
          ? d.model_reasoning_effort.trim()
          : undefined,
      instructions: redactCodexText(instructions),
      scope,
      path: fullPath,
      valid: true,
    });
  }
  return results;
}

export function discoverCustomAgents(options: {
  workspaceRoot?: string;
  codexHome?: string;
}): CodexCustomAgentDef[] {
  const out: CodexCustomAgentDef[] = [];
  const codexHome = options.codexHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  out.push(...scanAgentsDir(path.join(codexHome, 'agents'), 'user'));
  if (options.workspaceRoot) {
    out.push(...scanAgentsDir(path.join(options.workspaceRoot, '.codex', 'agents'), 'project'));
  }
  return out;
}

// ============================================================
// 3. Image Attachment Validation & Modality Gate
// ============================================================

export function modelSupportsImageInput(model?: CodexModelInfo | null): boolean {
  if (!model || !Array.isArray(model.inputModalities)) return false;
  return model.inputModalities.some((m) => String(m).toLowerCase() === 'image');
}

function detectMimeFromMagicBytes(buf: Buffer): CodexAllowedImageMime | null {
  if (buf.length < 12) return null;
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // GIF: GIF87a / GIF89a
  if (
    buf[0] === 0x47 &&
    buf[1] === 0x49 &&
    buf[2] === 0x46 &&
    buf[3] === 0x38 &&
    (buf[4] === 0x37 || buf[4] === 0x39) &&
    buf[5] === 0x61
  ) {
    return 'image/gif';
  }
  // WebP: RIFF....WEBP
  if (
    buf.slice(0, 4).toString('ascii') === 'RIFF' &&
    buf.slice(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export function validateCodexImageAttachment(
  raw: unknown
): { ok: true; attachment: CodexImageAttachment } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Image attachment must be an object.' };
  }
  const obj = raw as Record<string, unknown>;
  const dataUrl = typeof obj.dataUrl === 'string' ? obj.dataUrl.trim() : '';
  const m = dataUrl.match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) {
    return {
      ok: false,
      error: 'Unsupported image format. Only PNG, JPEG, WebP, and GIF base64 data URLs are allowed.',
    };
  }
  const declaredMime = m[1].toLowerCase() as CodexAllowedImageMime;
  if (!ALLOWED_IMAGE_MIMES.has(declaredMime)) {
    return { ok: false, error: `Unsupported image MIME type: ${declaredMime}` };
  }
  const b64 = m[2].replace(/\s+/g, '');
  let buf: Buffer;
  try {
    buf = Buffer.from(b64, 'base64');
  } catch {
    return { ok: false, error: 'Malformed base64 image payload.' };
  }
  if (buf.length === 0) {
    return { ok: false, error: 'Image payload is empty.' };
  }
  if (buf.length > MAX_CODEX_IMAGE_BYTES) {
    return {
      ok: false,
      error: `Image exceeds maximum size of ${Math.round(MAX_CODEX_IMAGE_BYTES / (1024 * 1024))} MB.`,
    };
  }
  const detectedMime = detectMimeFromMagicBytes(buf);
  if (!detectedMime || detectedMime !== declaredMime) {
    return {
      ok: false,
      error: 'Image file contents do not match the declared image MIME type.',
    };
  }
  return {
    ok: true,
    attachment: {
      id: typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : `img_${Date.now()}`,
      name: typeof obj.name === 'string' && obj.name.trim() ? path.basename(obj.name.trim()).slice(0, 120) : 'image',
      mimeType: declaredMime,
      sizeBytes: buf.length,
      dataUrl: `data:${declaredMime};base64,${buf.toString('base64')}`,
    },
  };
}

export function buildCodexTurnInputItems(params: {
  prompt: string;
  images?: CodexImageAttachment[];
  activeModel?: CodexModelInfo | null;
}): { ok: true; input: Array<Record<string, unknown>> } | { ok: false; error: string } {
  const input: Array<Record<string, unknown>> = [];
  const cleanPrompt = String(params.prompt || '').trim();
  if (cleanPrompt) {
    input.push({ type: 'text', text: cleanPrompt });
  }
  const imgs = params.images || [];
  if (imgs.length > MAX_CODEX_IMAGES_PER_TURN) {
    return { ok: false, error: `At most ${MAX_CODEX_IMAGES_PER_TURN} images may be attached per turn.` };
  }
  if (imgs.length > 0) {
    if (params.activeModel && !modelSupportsImageInput(params.activeModel)) {
      return {
        ok: false,
        error: `Selected model "${params.activeModel.displayName || params.activeModel.id}" does not report image input support.`,
      };
    }
    for (const img of imgs) {
      const checked = validateCodexImageAttachment(img);
      if (!checked.ok) return checked;
      input.push({ type: 'image', url: checked.attachment.dataUrl });
    }
  }
  if (input.length === 0) {
    return { ok: false, error: 'Prompt or image attachment is required.' };
  }
  return { ok: true, input };
}

// ============================================================
// 4. Web Search Detection & Event Parsing
// ============================================================

export function detectWebSearchConfig(options: {
  configObj?: Record<string, unknown> | null;
  tomlText?: string;
  source?: string;
}): CodexWebSearchConfig {
  let rawMode: unknown;
  if (options.configObj && typeof options.configObj === 'object') {
    rawMode = options.configObj.web_search ?? options.configObj.webSearch;
    if (rawMode === undefined && options.configObj.tools && typeof options.configObj.tools === 'object') {
      const tools = options.configObj.tools as Record<string, unknown>;
      if (tools.web_search === true) rawMode = 'cached';
      if (tools.web_search === false) rawMode = 'disabled';
    }
  }
  if (rawMode === undefined && options.tomlText) {
    const parsed = parseSimpleToml(options.tomlText);
    if (parsed.ok) {
      rawMode = parsed.data.web_search;
      if (rawMode === undefined && parsed.data.tools && typeof parsed.data.tools === 'object') {
        const tools = parsed.data.tools as Record<string, unknown>;
        if (tools.web_search === true) rawMode = 'cached';
        if (tools.web_search === false) rawMode = 'disabled';
      }
    }
  }

  let mode: CodexWebSearchMode = 'unknown';
  const s = String(rawMode ?? '').toLowerCase().trim();
  if (s === 'live') mode = 'live';
  else if (s === 'cached' || s === 'indexed') mode = 'cached';
  else if (s === 'disabled' || rawMode === false) mode = 'disabled';

  const note =
    mode === 'live'
      ? 'Codex is configured for live web search (subject to account/model support).'
      : mode === 'cached'
      ? 'Codex is configured for cached/indexed web search (default safe mode).'
      : mode === 'disabled'
      ? 'Web search is explicitly disabled in your Codex configuration.'
      : 'No explicit web_search mode detected in config.toml. Runtime behavior depends on Codex defaults and account policy.';

  return { mode, source: options.source, note };
}

export function parseWebSearchItem(
  item: Record<string, unknown>,
  threadId?: string,
  turnId?: string
): CodexWebSearchEvent | null {
  if (!item || item.type !== 'webSearch') return null;
  const id = String(item.id || '').trim();
  if (!id) return null;
  const rawResults = Array.isArray(item.results) ? item.results : [];
  const results: CodexWebSearchResultItem[] = [];
  for (const r of rawResults) {
    if (!r || typeof r !== 'object') continue;
    const obj = r as Record<string, unknown>;
    const safeUrl = safeHttpUrl(obj.url || obj.link);
    if (!safeUrl) continue;
    results.push({
      url: safeUrl,
      title: typeof obj.title === 'string' ? redactCodexText(obj.title).slice(0, 180) : undefined,
      snippet: typeof obj.snippet === 'string' ? redactCodexText(obj.snippet).slice(0, 320) : undefined,
    });
  }
  const st = String(item.status || 'completed').toLowerCase();
  return {
    id,
    threadId,
    turnId,
    query: typeof item.query === 'string' ? redactCodexText(item.query) : undefined,
    status: st === 'failed' ? 'failed' : st === 'inprogress' || st === 'in_progress' ? 'inProgress' : 'completed',
    results,
    timestamp: Date.now(),
  };
}

// ============================================================
// 5. Plugin Manifest Discovery & Path-Traversal Validation
// ============================================================

export function validatePluginManifest(
  rawManifest: unknown,
  pluginDir: string,
  scope: 'user' | 'project',
  manifestPath: string
): CodexPluginInfo {
  const errors: string[] = [];
  const dirReal = canonicalizeCodexPath(pluginDir);
  if (!rawManifest || typeof rawManifest !== 'object' || Array.isArray(rawManifest)) {
    return {
      name: path.basename(pluginDir),
      path: dirReal,
      manifestPath,
      scope,
      runtimeConfirmed: false,
      bundledSkills: [],
      bundledMcpServers: [],
      valid: false,
      errors: ['Plugin manifest must be a JSON object.'],
    };
  }
  const m = rawManifest as Record<string, unknown>;
  const name = typeof m.name === 'string' && m.name.trim() ? m.name.trim() : path.basename(pluginDir);
  if (typeof m.name !== 'string' || !m.name.trim()) {
    errors.push('Missing required "name" field in plugin manifest.');
  }

  const bundledSkills: CodexPluginInfo['bundledSkills'] = [];
  const bundledMcpServers: CodexPluginInfo['bundledMcpServers'] = [];

  const checkPointerInsidePlugin = (relTarget: unknown, label: string): string | null => {
    if (typeof relTarget !== 'string' || !relTarget.trim()) return null;
    if (relTarget.includes('\0') || path.isAbsolute(relTarget)) {
      errors.push(`${label} path "${relTarget}" must be relative to the plugin root.`);
      return null;
    }
    const resolved = path.resolve(dirReal, relTarget);
    if (!isInsideRootCanonical(resolved, dirReal)) {
      errors.push(`${label} path "${relTarget}" escapes the plugin root directory.`);
      return null;
    }
    return canonicalizeCodexPath(resolved);
  };

  // Validate skills path pointer (or default ./skills)
  const skillsTarget =
    m.skills !== undefined ? checkPointerInsidePlugin(m.skills, 'skills') : path.join(dirReal, 'skills');
  if (skillsTarget && fs.existsSync(skillsTarget) && isInsideRootCanonical(skillsTarget, dirReal)) {
    try {
      const ents = fs.readdirSync(skillsTarget, { withFileTypes: true });
      for (const e of ents) {
        if (e.isDirectory()) {
          const skillMd = path.join(skillsTarget, e.name, 'SKILL.md');
          if (fs.existsSync(skillMd) && isInsideRootCanonical(skillMd, dirReal)) {
            bundledSkills.push({ name: e.name, path: skillMd });
          }
        }
      }
    } catch {
      // ignore unreadable skills subdir
    }
  }

  // Validate MCP config pointer (or default .mcp.json / mcp.json) — expose server NAMES only (no secrets!).
  const mcpCandidates: string[] = [];
  if (m.mcpServers !== undefined && typeof m.mcpServers === 'string') {
    const p = checkPointerInsidePlugin(m.mcpServers, 'mcpServers');
    if (p) mcpCandidates.push(p);
  } else {
    mcpCandidates.push(path.join(dirReal, '.mcp.json'), path.join(dirReal, 'mcp.json'));
  }
  for (const mcpFile of mcpCandidates) {
    if (!fs.existsSync(mcpFile) || !isInsideRootCanonical(mcpFile, dirReal)) continue;
    try {
      const parsed = JSON.parse(fs.readFileSync(mcpFile, 'utf8')) as Record<string, unknown>;
      const serversObj =
        parsed.mcpServers && typeof parsed.mcpServers === 'object'
          ? (parsed.mcpServers as Record<string, unknown>)
          : {};
      for (const srvName of Object.keys(serversObj)) {
        if (srvName && !bundledMcpServers.some((s) => s.name === srvName)) {
          bundledMcpServers.push({ name: srvName });
        }
      }
    } catch {
      errors.push(`Invalid JSON in plugin MCP config: ${path.basename(mcpFile)}.`);
    }
    break;
  }

  return {
    name,
    version: typeof m.version === 'string' ? m.version : undefined,
    description: typeof m.description === 'string' ? redactCodexText(m.description) : undefined,
    path: dirReal,
    manifestPath,
    scope,
    runtimeConfirmed: false,
    bundledSkills,
    bundledMcpServers,
    valid: errors.length === 0,
    errors,
  };
}

function scanPluginsRoot(rootDir: string, scope: 'user' | 'project'): CodexPluginInfo[] {
  const out: CodexPluginInfo[] = [];
  if (!fs.existsSync(rootDir)) return out;
  const realRoot = canonicalizeCodexPath(rootDir);

  const inspectPluginDir = (dir: string) => {
    if (!isInsideRootCanonical(dir, realRoot)) return;
    const portable = path.join(dir, 'plugin.json');
    const codexSub = path.join(dir, '.codex-plugin', 'plugin.json');
    const manifestPath = fs.existsSync(portable)
      ? portable
      : fs.existsSync(codexSub)
      ? codexSub
      : '';
    if (!manifestPath) return;
    if (!isInsideRootCanonical(manifestPath, dir)) {
      out.push({
        name: path.basename(dir),
        path: dir,
        manifestPath,
        scope,
        runtimeConfirmed: false,
        bundledSkills: [],
        bundledMcpServers: [],
        valid: false,
        errors: ['Plugin manifest escapes plugin directory via symlink.'],
      });
      return;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      out.push(validatePluginManifest(parsed, dir, scope, manifestPath));
    } catch (err) {
      out.push({
        name: path.basename(dir),
        path: dir,
        manifestPath,
        scope,
        runtimeConfirmed: false,
        bundledSkills: [],
        bundledMcpServers: [],
        valid: false,
        errors: [`Malformed plugin manifest JSON: ${redactCodexText(err instanceof Error ? err.message : String(err))}`],
      });
    }
  };

  inspectPluginDir(realRoot);
  try {
    const ents = fs.readdirSync(realRoot, { withFileTypes: true });
    for (const ent of ents) {
      if (ent.isDirectory()) {
        inspectPluginDir(path.join(realRoot, ent.name));
      }
    }
  } catch {
    // ignore
  }
  return out;
}

export function discoverCodexPlugins(options: {
  workspaceRoot?: string;
  codexHome?: string;
}): CodexPluginInfo[] {
  const out: CodexPluginInfo[] = [];
  const codexHome = options.codexHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  out.push(...scanPluginsRoot(path.join(codexHome, 'plugins'), 'user'));
  if (options.workspaceRoot) {
    out.push(...scanPluginsRoot(options.workspaceRoot, 'project'));
    out.push(...scanPluginsRoot(path.join(options.workspaceRoot, '.codex', 'plugins'), 'project'));
  }
  const seen = new Set<string>();
  return out.filter((p) => {
    const key = normalizeCodexPathKey(p.manifestPath);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function discoverCodexLocalEnvironment(options: {
  workspaceRoot?: string;
  codexHome?: string;
}): CodexDiscoveryResult {
  const codexHome = options.codexHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  let tomlText = '';
  let configSource: string | undefined;
  for (const cand of [
    options.workspaceRoot ? path.join(options.workspaceRoot, '.codex', 'config.toml') : '',
    path.join(codexHome, 'config.toml'),
  ]) {
    if (cand && fs.existsSync(cand)) {
      try {
        tomlText = fs.readFileSync(cand, 'utf8');
        configSource = cand;
        break;
      } catch {
        // ignore unreadable config
      }
    }
  }

  let agentsConfig: CodexAgentsConfigSummary = {};
  if (tomlText) {
    const parsed = parseSimpleToml(tomlText);
    if (parsed.ok && parsed.data.agents && typeof parsed.data.agents === 'object') {
      const a = parsed.data.agents as Record<string, unknown>;
      agentsConfig = {
        enabled: typeof a.enabled === 'boolean' ? a.enabled : undefined,
        maxConcurrentThreads:
          typeof a.max_concurrent_threads_per_session === 'number'
            ? a.max_concurrent_threads_per_session
            : undefined,
        defaultSubagentModel:
          typeof a.default_subagent_model === 'string' ? a.default_subagent_model : undefined,
        source: configSource,
      };
    }
  }

  return {
    customAgents: discoverCustomAgents({ workspaceRoot: options.workspaceRoot, codexHome }),
    agentsConfig,
    plugins: discoverCodexPlugins({ workspaceRoot: options.workspaceRoot, codexHome }),
    webSearchConfig: detectWebSearchConfig({ tomlText, source: configSource }),
    scannedAt: Date.now(),
  };
}

// ============================================================
// 6. Conversation Restoration from thread/read
// ============================================================

export function restoreConversationFromThreadRead(
  rawThread: Record<string, unknown>,
  fallbackThreadId: string,
  existingIds: Set<string> = new Set()
): CodexConversationSnapshot {
  const threadId = String(rawThread.id || fallbackThreadId || '').trim();
  const turns = Array.isArray(rawThread.turns) ? rawThread.turns : [];
  const items: CodexRestoredItem[] = [];
  const interruptedTurnIds: string[] = [];

  const pushUnique = (item: CodexRestoredItem) => {
    if (existingIds.has(item.id) || items.some((x) => x.id === item.id)) return;
    items.push(item);
  };

  for (const t of turns) {
    if (!t || typeof t !== 'object') continue;
    const turn = t as Record<string, unknown>;
    const turnId = String(turn.id || '');
    const turnStatus = String(turn.status || '').toLowerCase();
    if (turnStatus === 'interrupted' && turnId) {
      interruptedTurnIds.push(turnId);
    }
    const turnItems = Array.isArray(turn.items) ? turn.items : [];
    const baseTs =
      typeof turn.createdAt === 'number'
        ? turn.createdAt
        : typeof rawThread.updatedAt === 'number'
        ? rawThread.updatedAt
        : Date.now();

    for (let idx = 0; idx < turnItems.length; idx++) {
      const it = turnItems[idx];
      if (!it || typeof it !== 'object') continue;
      const obj = it as Record<string, unknown>;
      const itemId = String(obj.id || `${threadId}_${turnId}_${idx}`);
      const itemType = String(obj.type || '');

      if (itemType === 'userMessage') {
        const contentArr = Array.isArray(obj.content) ? obj.content : [];
        const text = contentArr
          .map((c) => {
            if (!c || typeof c !== 'object') return '';
            const cc = c as Record<string, unknown>;
            if (cc.type === 'text' && typeof cc.text === 'string') return cc.text;
            if (cc.type === 'image' || cc.type === 'localImage') return '[image attachment]';
            return '';
          })
          .filter(Boolean)
          .join('\n');
        pushUnique({ id: itemId, role: 'user', kind: 'message', text, status: 'completed', timestamp: baseTs });
      } else if (itemType === 'agentMessage') {
        pushUnique({
          id: itemId,
          role: 'assistant',
          kind: 'message',
          text: String(obj.text || ''),
          status: turnStatus === 'interrupted' ? 'interrupted' : turnStatus === 'failed' ? 'failed' : 'completed',
          timestamp: baseTs,
        });
      } else if (itemType === 'commandExecution') {
        pushUnique({
          id: itemId,
          role: 'tool',
          kind: 'command',
          text: redactCodexText(obj.command || ''),
          status: String(obj.status || '') === 'failed' ? 'failed' : 'completed',
          timestamp: baseTs,
          command: {
            id: itemId,
            command: redactCodexText(obj.command || ''),
            cwd: typeof obj.cwd === 'string' ? obj.cwd : undefined,
            output: redactCodexText(obj.aggregatedOutput || ''),
            status:
              String(obj.status || '') === 'failed'
                ? 'failed'
                : String(obj.status || '') === 'declined'
                ? 'declined'
                : 'completed',
            exitCode: typeof obj.exitCode === 'number' ? obj.exitCode : undefined,
          },
        });
      } else if (itemType === 'fileChange') {
        const changes = Array.isArray(obj.changes)
          ? obj.changes
              .filter((c): c is Record<string, unknown> => Boolean(c && typeof c === 'object'))
              .map((c) => ({
                path: String(c.path || ''),
                kind: typeof c.kind === 'string' ? c.kind : undefined,
                diff: typeof c.diff === 'string' ? redactCodexText(c.diff) : undefined,
              }))
              .filter((c) => Boolean(c.path))
          : [];
        pushUnique({
          id: itemId,
          role: 'tool',
          kind: 'file_change',
          text: `${changes.length} file change(s)`,
          status: 'completed',
          timestamp: baseTs,
          changes,
        });
      } else if (itemType === 'webSearch') {
        const ws = parseWebSearchItem(obj, threadId, turnId);
        if (ws) {
          pushUnique({
            id: itemId,
            role: 'tool',
            kind: 'web_search',
            text: ws.query ? `Web search: ${ws.query}` : 'Web search',
            status: ws.status === 'failed' ? 'failed' : 'completed',
            timestamp: baseTs,
            webSearch: ws,
          });
        }
      } else if (itemType === 'collabAgentToolCall') {
        const sub = parseCollabAgentToolCall(obj, threadId, turnId);
        if (sub) {
          pushUnique({
            id: itemId,
            role: 'tool',
            kind: 'subagent',
            text: sub.task || `Subagent action: ${sub.action}`,
            status: sub.status === 'failed' ? 'failed' : sub.status === 'interrupted' ? 'interrupted' : 'completed',
            timestamp: baseTs,
            subagent: sub,
          });
        }
      }
    }
  }

  return {
    threadId,
    title: typeof rawThread.title === 'string' ? rawThread.title : undefined,
    cwd: typeof rawThread.cwd === 'string' ? rawThread.cwd : undefined,
    createdAt: typeof rawThread.createdAt === 'number' ? rawThread.createdAt : undefined,
    updatedAt: typeof rawThread.updatedAt === 'number' ? rawThread.updatedAt : undefined,
    interruptedTurnIds,
    items,
  };
}

// ============================================================
// 7. Dynamic Runtime Capability Classification
// ============================================================

export function buildDynamicCapabilityMatrix(input: {
  status: CodexRuntimeStatus;
  activeModel?: CodexModelInfo | null;
  webSearchMode?: CodexWebSearchMode;
  hasModels?: boolean;
  hasSkills?: boolean;
  hasMcp?: boolean;
  threadReadSupported?: boolean | null;
  pluginListSupported?: boolean | null;
  subagentEventSeen?: boolean;
  customAgentCount?: number;
  pluginCount?: number;
}): CodexDynamicCapabilityItem[] {
  const connected = input.status.appServerRunning && input.status.initialized === true;
  const authed = input.status.account.status === 'authenticated';
  const imgSupported = modelSupportsImageInput(input.activeModel);

  return [
    {
      id: 'app-server',
      label: 'Codex App Server (stdio)',
      status: connected ? 'verified' : input.status.appServerSubcommandAvailable ? 'available' : 'unverified',
      detail: input.status.codexVersion
        ? `CLI v${input.status.codexVersion}${connected ? ' · JSON-RPC initialized' : ''}`
        : 'Requires local Codex CLI + Companion Bridge v3.6.0+',
      runtimeConfirmed: connected,
    },
    {
      id: 'auth',
      label: 'Authentication (fail-closed)',
      status: authed ? 'verified' : input.status.account.status === 'unauthenticated' ? 'config_required' : 'unverified',
      detail: authed
        ? 'Verified authenticated account; coding operations unlocked.'
        : 'Only confirmed authenticated accounts can start threads, turns, or reviews.',
      runtimeConfirmed: authed,
    },
    {
      id: 'thread-read',
      label: 'Conversation Restoration (thread/read)',
      status:
        input.threadReadSupported === true
          ? 'verified'
          : input.threadReadSupported === false
          ? 'unsupported'
          : 'version_dependent',
      detail:
        input.threadReadSupported === true
          ? 'Verified on this runtime; restores messages, commands, diffs, web search, and subagent history.'
          : input.threadReadSupported === false
          ? 'Not supported by the installed Codex App Server version.'
          : 'Verified dynamically when resuming a thread.',
      runtimeConfirmed: input.threadReadSupported === true,
    },
    {
      id: 'subagents',
      label: 'Native Subagents (collabAgentToolCall)',
      status: input.subagentEventSeen ? 'verified' : 'experimental',
      detail: input.subagentEventSeen
        ? 'Subagent events observed on this runtime; inherits parent sandbox & permissions.'
        : 'Depends on Codex runtime multi-agent support and [agents].enabled config.',
      runtimeConfirmed: Boolean(input.subagentEventSeen),
    },
    {
      id: 'custom-agents',
      label: 'Custom Agent Definitions (.codex/agents)',
      status: (input.customAgentCount || 0) > 0 ? 'available' : 'config_required',
      detail:
        (input.customAgentCount || 0) > 0
          ? `${input.customAgentCount} agent TOML file(s) discovered locally.`
          : 'No .codex/agents/*.toml files found in user or workspace directories.',
      runtimeConfirmed: false,
    },
    {
      id: 'image-inputs',
      label: 'Image & Visual Context Inputs',
      status: !input.activeModel
        ? 'model_dependent'
        : imgSupported
        ? 'available'
        : 'unsupported',
      detail: !input.activeModel
        ? 'Connect and load model/list to inspect image modality support.'
        : imgSupported
        ? `${input.activeModel.displayName || input.activeModel.id} reports image input modality.`
        : `${input.activeModel.displayName || input.activeModel.id} does not report image input support.`,
      runtimeConfirmed: Boolean(input.activeModel),
    },
    {
      id: 'web-search',
      label: 'Native Web Search',
      status:
        input.webSearchMode === 'disabled'
          ? 'unsupported'
          : input.webSearchMode === 'live' || input.webSearchMode === 'cached'
          ? 'account_dependent'
          : 'config_required',
      detail:
        input.webSearchMode === 'live'
          ? 'Mode: live (subject to account/model availability).'
          : input.webSearchMode === 'cached'
          ? 'Mode: cached/indexed (default safe mode).'
          : input.webSearchMode === 'disabled'
          ? 'Explicitly disabled in Codex config.toml.'
          : 'No explicit web_search mode detected in config.toml.',
      runtimeConfirmed: false,
    },
    {
      id: 'plugins',
      label: 'Codex Plugins (plugin.json / plugin/list)',
      status:
        input.pluginListSupported === true
          ? 'verified'
          : input.pluginListSupported === false
          ? 'version_dependent'
          : (input.pluginCount || 0) > 0
          ? 'available'
          : 'experimental',
      detail:
        input.pluginListSupported === true
          ? 'Runtime plugin/list confirmed active plugin inventory.'
          : (input.pluginCount || 0) > 0
          ? `${input.pluginCount} local manifest(s) discovered (not yet confirmed active by runtime).`
          : 'Local manifest discovery ready; runtime plugin/list depends on Codex version.',
      runtimeConfirmed: input.pluginListSupported === true,
    },
    {
      id: 'skills',
      label: 'Skills Discovery & Reload',
      status: input.hasSkills ? 'verified' : 'available',
      detail: 'Uses skills/list with forceReload and validated extra directories.',
      runtimeConfirmed: Boolean(input.hasSkills),
    },
    {
      id: 'mcp',
      label: 'MCP Server Status & Reload',
      status: input.hasMcp ? 'verified' : 'available',
      detail: 'Uses mcpServerStatus/list and config/mcpServer/reload (secrets redacted).',
      runtimeConfirmed: Boolean(input.hasMcp),
    },
  ];
}
