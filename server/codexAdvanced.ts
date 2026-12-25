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

/**
 * Checks every existing path segment from trustedParent down to target so symlinks/junctions
 * cannot escape trustedParent (never canonicalizes the symlink target as the new trusted root).
 */
function verifyPathWithinTrustedParent(
  targetPath: string,
  trustedParentRoot: string
): { ok: true; canonicalPath: string } | { ok: false; reason: string } {
  if (!targetPath || !trustedParentRoot || targetPath.includes('\0') || trustedParentRoot.includes('\0')) {
    return { ok: false, reason: 'Invalid path.' };
  }
  let realParent: string;
  try {
    realParent = canonicalizeCodexPath(trustedParentRoot);
  } catch {
    return { ok: false, reason: 'Trusted parent directory could not be resolved.' };
  }
  const absTarget = path.resolve(targetPath);
  // Check symlink/reparse status on target itself if it exists
  try {
    const st = fs.lstatSync(absTarget);
    if (st.isSymbolicLink()) {
      const realTarget = canonicalizeCodexPath(absTarget);
      if (!isInsideRootCanonical(realTarget, realParent)) {
        return { ok: false, reason: 'Directory or file symlink resolves outside its trusted root.' };
      }
    }
  } catch {
    // target may not exist yet
  }
  let realTarget: string;
  try {
    realTarget = canonicalizeCodexPath(absTarget);
  } catch {
    return { ok: false, reason: 'Path could not be resolved safely.' };
  }
  if (!isInsideRootCanonical(realTarget, realParent)) {
    return { ok: false, reason: 'Path resolves outside its trusted root.' };
  }
  return { ok: true, canonicalPath: realTarget };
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
  turnId?: string,
  options?: { omitTimestamp?: boolean }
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
        summary:
          typeof obj.message === 'string'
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

  const explicitTs = typeof item.updatedAt === 'number'
    ? item.updatedAt
    : typeof item.createdAt === 'number'
    ? item.createdAt
    : undefined;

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
    ...(explicitTs !== undefined
      ? { updatedAt: explicitTs }
      : options?.omitTimestamp
      ? {}
      : { updatedAt: Date.now() }),
  };
}

// ============================================================
// 2. Spec-Capable Zero-Dependency TOML Parser
// ============================================================

const FORBIDDEN_TOML_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1) return false;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const maxDays = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  return day <= maxDays;
}

function isValidTomlTime(hour: number, minute: number, second: number): boolean {
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 60;
}

function isValidTomlTemporal(tok: string): boolean {
  // Local time: HH:MM:SS(.frac)?
  const timeMatch = tok.match(/^(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?$/);
  if (timeMatch) {
    return isValidTomlTime(Number(timeMatch[1]), Number(timeMatch[2]), Number(timeMatch[3]));
  }
  // Local date: YYYY-MM-DD
  const dateMatch = tok.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateMatch) {
    return isValidCalendarDate(Number(dateMatch[1]), Number(dateMatch[2]), Number(dateMatch[3]));
  }
  // Local date-time or offset date-time using T, t, or single space separator
  const dtMatch = tok.match(
    /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:([Zz])|([+-])(\d{2}):(\d{2}))?$/
  );
  if (!dtMatch) return false;
  if (!isValidCalendarDate(Number(dtMatch[1]), Number(dtMatch[2]), Number(dtMatch[3]))) return false;
  if (!isValidTomlTime(Number(dtMatch[4]), Number(dtMatch[5]), Number(dtMatch[6]))) return false;
  if (dtMatch[9]) {
    const oh = Number(dtMatch[10]);
    const om = Number(dtMatch[11]);
    if (oh > 23 || om > 59) return false;
  }
  return true;
}

function defineSafeTomlProp(obj: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(obj, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function hasOwnTomlProp(obj: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

interface TomlTableMeta {
  definedKeys: Set<string>;
  dottedKeys: Set<string>;
  explicitTables: Set<string>;
  implicitTables: Set<string>;
  inlineTables: Set<string>;
  arrayTables: Set<string>;
}

/**
 * Zero-dependency TOML parser hardened for Phase 26.3.1 conformance:
 * supports basic/literal/multiline strings, Unicode escapes, arrays, inline tables
 * (single-line, no trailing comma), dotted/quoted keys, [tables], [[array_of_tables]],
 * booleans, strict integers (dec/hex/oct/bin, no leading zeros, valid underscores),
 * strict floats (digits on both sides of dot, valid exponents/underscores, inf/nan),
 * local dates, local times, local/offset date-times (T/t or space separator),
 * duplicate-key & invalid table-redefinition rejection, prototype-key blocking,
 * and line-number diagnostics.
 */
export function parseSimpleToml(
  raw: string
): { ok: true; data: Record<string, unknown> } | { ok: false; error: string } {
  if (typeof raw !== 'string') return { ok: false, error: 'TOML content must be a string.' };
  const src = raw.replace(/\r\n/g, '\n');
  let pos = 0;
  let line = 1;

  const metaMap = new WeakMap<object, TomlTableMeta>();
  const getMeta = (obj: Record<string, unknown>): TomlTableMeta => {
    let m = metaMap.get(obj);
    if (!m) {
      m = {
        definedKeys: new Set(),
        dottedKeys: new Set(),
        explicitTables: new Set(),
        implicitTables: new Set(),
        inlineTables: new Set(),
        arrayTables: new Set(),
      };
      metaMap.set(obj, m);
    }
    return m;
  };

  const peek = (offset = 0) => src[pos + offset] ?? '';
  const advance = () => {
    const ch = src[pos++] ?? '';
    if (ch === '\n') line++;
    return ch;
  };
  const skipWs = (allowNewline = false) => {
    while (pos < src.length) {
      const ch = src[pos];
      if (ch === ' ' || ch === '\t' || (allowNewline && ch === '\n')) {
        advance();
      } else if (allowNewline && ch === '#') {
        while (pos < src.length && src[pos] !== '\n') advance();
      } else {
        break;
      }
    }
  };
  const skipCommentAndEol = () => {
    skipWs(false);
    if (peek() === '#') {
      while (pos < src.length && src[pos] !== '\n') advance();
    }
    if (pos < src.length) {
      if (peek() !== '\n') {
        throw new Error(`Unexpected trailing token "${peek()}" at line ${line}.`);
      }
      advance();
    }
  };

  const assertSafeKey = (key: string) => {
    if (FORBIDDEN_TOML_KEYS.has(key)) {
      throw new Error(`Forbidden key "${key}" rejected at line ${line}.`);
    }
  };

  const parseBasicString = (multiline: boolean): string => {
    let out = '';
    if (multiline) {
      pos += 3;
      if (peek() === '\n') advance();
    } else {
      advance();
    }
    while (pos < src.length) {
      if (multiline && src.startsWith('"""', pos)) {
        pos += 3;
        return out;
      }
      const ch = advance();
      if (!multiline && ch === '"') return out;
      if (!multiline && ch === '\n') {
        throw new Error(`Unclosed basic string at line ${line - 1}.`);
      }
      if (ch === '\\') {
        if (pos >= src.length) throw new Error(`Incomplete escape sequence at line ${line}.`);
        const esc = advance();
        if (esc === '"') out += '"';
        else if (esc === '\\') out += '\\';
        else if (esc === 'n') out += '\n';
        else if (esc === 'r') out += '\r';
        else if (esc === 't') out += '\t';
        else if (esc === 'b') out += '\b';
        else if (esc === 'f') out += '\f';
        else if (esc === 'u' || esc === 'U') {
          const len = esc === 'u' ? 4 : 8;
          const hex = src.slice(pos, pos + len);
          if (!new RegExp(`^[0-9A-Fa-f]{${len}}$`).test(hex)) {
            throw new Error(`Invalid Unicode escape at line ${line}.`);
          }
          const code = parseInt(hex, 16);
          if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) {
            throw new Error(`Invalid Unicode scalar value at line ${line}.`);
          }
          pos += len;
          out += String.fromCodePoint(code);
        } else if (multiline && (esc === ' ' || esc === '\t' || esc === '\n')) {
          while (pos < src.length && (src[pos] === ' ' || src[pos] === '\t' || src[pos] === '\n')) {
            advance();
          }
        } else {
          throw new Error(`Invalid escape "\\${esc}" at line ${line}.`);
        }
      } else {
        out += ch;
      }
    }
    throw new Error(`Unclosed ${multiline ? 'multiline ' : ''}basic string.`);
  };

  const parseLiteralString = (multiline: boolean): string => {
    let out = '';
    if (multiline) {
      pos += 3;
      if (peek() === '\n') advance();
    } else {
      advance();
    }
    while (pos < src.length) {
      if (multiline && src.startsWith("'''", pos)) {
        pos += 3;
        return out;
      }
      const ch = advance();
      if (!multiline && ch === "'") return out;
      if (!multiline && ch === '\n') {
        throw new Error(`Unclosed literal string at line ${line - 1}.`);
      }
      out += ch;
    }
    throw new Error(`Unclosed ${multiline ? 'multiline ' : ''}literal string.`);
  };

  const parseKeySegment = (): string => {
    skipWs(false);
    let key = '';
    if (peek() === '"') key = parseBasicString(false);
    else if (peek() === "'") key = parseLiteralString(false);
    else {
      while (pos < src.length && /[A-Za-z0-9_-]/.test(src[pos])) {
        key += advance();
      }
      if (!key) throw new Error(`Expected key name at line ${line}.`);
    }
    assertSafeKey(key);
    return key;
  };

  const parseKeyPath = (): string[] => {
    const parts: string[] = [parseKeySegment()];
    while (true) {
      skipWs(false);
      if (peek() === '.') {
        advance();
        parts.push(parseKeySegment());
      } else {
        break;
      }
    }
    return parts;
  };

  const setNested = (
    target: Record<string, unknown>,
    keyPath: string[],
    val: unknown,
    isInlineVal: boolean
  ) => {
    let cur = target;
    for (let i = 0; i < keyPath.length - 1; i++) {
      const seg = keyPath[i];
      assertSafeKey(seg);
      const curMeta = getMeta(cur);
      if (curMeta.inlineTables.has(seg)) {
        throw new Error(`Cannot extend inline table "${seg}" at line ${line}.`);
      }
      if (curMeta.definedKeys.has(seg) && !curMeta.dottedKeys.has(seg) && !curMeta.implicitTables.has(seg)) {
        throw new Error(`Cannot redefine key "${seg}" as a table at line ${line}.`);
      }
      if (curMeta.arrayTables.has(seg)) {
        throw new Error(`Cannot assign dotted key inside array of tables "${seg}" at line ${line}.`);
      }
      if (!hasOwnTomlProp(cur, seg)) {
        const next: Record<string, unknown> = {};
        defineSafeTomlProp(cur, seg, next);
        curMeta.dottedKeys.add(seg);
        cur = next;
      } else {
        const existing = cur[seg];
        if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
          throw new Error(`Cannot redefine non-table key "${seg}" at line ${line}.`);
        }
        curMeta.dottedKeys.add(seg);
        cur = existing as Record<string, unknown>;
      }
    }
    const leaf = keyPath[keyPath.length - 1];
    assertSafeKey(leaf);
    const leafMeta = getMeta(cur);
    if (
      leafMeta.definedKeys.has(leaf) ||
      leafMeta.dottedKeys.has(leaf) ||
      leafMeta.explicitTables.has(leaf) ||
      leafMeta.implicitTables.has(leaf) ||
      leafMeta.inlineTables.has(leaf) ||
      leafMeta.arrayTables.has(leaf)
    ) {
      throw new Error(`Duplicate key "${keyPath.join('.')}" at line ${line}.`);
    }
    defineSafeTomlProp(cur, leaf, val);
    if (isInlineVal) {
      leafMeta.inlineTables.add(leaf);
    }
    leafMeta.definedKeys.add(leaf);
  };

  const parseArray = (): unknown[] => {
    const startLine = line;
    advance(); // '['
    const arr: unknown[] = [];
    while (true) {
      skipWs(true);
      if (pos >= src.length) throw new Error(`Unclosed array starting at line ${startLine}.`);
      if (peek() === ']') {
        advance();
        return arr;
      }
      if (peek() === ',') {
        throw new Error(`Unexpected "," in array at line ${line}.`);
      }
      arr.push(parseValue().value);
      skipWs(true);
      if (peek() === ',') {
        advance();
        continue;
      }
      if (peek() === ']') {
        advance();
        return arr;
      }
      throw new Error(`Expected "," or "]" in array at line ${line}.`);
    }
  };

  const parseInlineTable = (): Record<string, unknown> => {
    const startLine = line;
    advance(); // '{'
    const tbl: Record<string, unknown> = {};
    skipWs(false);
    if (peek() === '\n') {
      throw new Error(`Newlines are not allowed inside inline tables at line ${line}.`);
    }
    if (peek() === '}') {
      advance();
      return tbl;
    }
    while (true) {
      skipWs(false);
      if (pos >= src.length) throw new Error(`Unclosed inline table starting at line ${startLine}.`);
      if (peek() === '\n') {
        throw new Error(`Newlines are not allowed inside inline tables at line ${line}.`);
      }
      if (peek() === '}') {
        throw new Error(`Trailing comma is not allowed in inline table at line ${line}.`);
      }
      const kp = parseKeyPath();
      skipWs(false);
      if (peek() !== '=') throw new Error(`Expected "=" in inline table at line ${line}.`);
      advance();
      const parsed = parseValue();
      setNested(tbl, kp, parsed.value, parsed.isInlineTable);
      skipWs(false);
      if (peek() === '\n') {
        throw new Error(`Newlines are not allowed inside inline tables at line ${line}.`);
      }
      if (peek() === ',') {
        advance();
        continue;
      }
      if (peek() === '}') {
        advance();
        return tbl;
      }
      throw new Error(`Expected "," or "}" in inline table at line ${line}.`);
    }
  };

  const parseScalar = (): unknown => {
    const startLine = line;
    let tok = '';
    while (pos < src.length && !/[\s,\]}#]/.test(src[pos])) {
      tok += advance();
    }
    // Support TOML offset/local date-time space separator (e.g. "1979-05-27 07:32:00Z")
    if (
      /^\d{4}-\d{2}-\d{2}$/.test(tok) &&
      pos < src.length &&
      src[pos] === ' ' &&
      /^ \d{2}:\d{2}:\d{2}/.test(src.slice(pos))
    ) {
      tok += advance(); // single space separator
      while (pos < src.length && !/[\s,\]}#]/.test(src[pos])) {
        tok += advance();
      }
    }
    if (!tok) throw new Error(`Expected value at line ${startLine}.`);
    if (tok === 'true') return true;
    if (tok === 'false') return false;
    if (tok === 'inf' || tok === '+inf') return Infinity;
    if (tok === '-inf') return -Infinity;
    if (tok === 'nan' || tok === '+nan' || tok === '-nan') return NaN;

    // Radix integers (no leading +/- sign permitted in TOML 1.0)
    if (/^0x[0-9A-Fa-f](?:_?[0-9A-Fa-f])*$/.test(tok)) {
      return parseInt(tok.slice(2).replace(/_/g, ''), 16);
    }
    if (/^0o[0-7](?:_?[0-7])*$/.test(tok)) {
      return parseInt(tok.slice(2).replace(/_/g, ''), 8);
    }
    if (/^0b[01](?:_?[01])*$/.test(tok)) {
      return parseInt(tok.slice(2).replace(/_/g, ''), 2);
    }

    // Strict decimal integers (no leading zeros except 0/+0/-0; underscores strictly between digits)
    if (/^[+-]?(?:0|[1-9](?:_?\d)*)$/.test(tok)) {
      return Number(tok.replace(/_/g, ''));
    }

    // Strict floats (digits required on BOTH sides of dot; no leading zeros; valid exponent)
    if (
      /^[+-]?(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*(?:[eE][+-]?\d(?:_?\d)*)?|[eE][+-]?\d(?:_?\d)*)$/.test(
        tok
      )
    ) {
      return Number(tok.replace(/_/g, ''));
    }

    // Valid TOML local date, local time, local date-time, or offset date-time
    if (isValidTomlTemporal(tok)) {
      return tok;
    }

    throw new Error(`Invalid TOML value "${tok}" at line ${startLine}.`);
  };

  const parseValue = (): { value: unknown; isInlineTable: boolean } => {
    skipWs(false);
    if (src.startsWith('"""', pos)) return { value: parseBasicString(true), isInlineTable: false };
    if (src.startsWith("'''", pos)) return { value: parseLiteralString(true), isInlineTable: false };
    const ch = peek();
    if (ch === '"') return { value: parseBasicString(false), isInlineTable: false };
    if (ch === "'") return { value: parseLiteralString(false), isInlineTable: false };
    if (ch === '[') return { value: parseArray(), isInlineTable: false };
    if (ch === '{') return { value: parseInlineTable(), isInlineTable: true };
    return { value: parseScalar(), isInlineTable: false };
  };

  const root: Record<string, unknown> = {};
  let current: Record<string, unknown> = root;

  try {
    while (pos < src.length) {
      skipWs(true);
      if (pos >= src.length) break;
      if (src.startsWith('[[', pos)) {
        pos += 2;
        const kp = parseKeyPath();
        skipWs(false);
        if (!src.startsWith(']]', pos)) throw new Error(`Expected "]]" at line ${line}.`);
        pos += 2;
        skipCommentAndEol();
        let cursor = root;
        for (let i = 0; i < kp.length - 1; i++) {
          const seg = kp[i];
          assertSafeKey(seg);
          const cm = getMeta(cursor);
          if (cm.inlineTables.has(seg) || (cm.definedKeys.has(seg) && !cm.arrayTables.has(seg))) {
            throw new Error(`Cannot define array of tables inside non-table "${kp.slice(0, i + 1).join('.')}" at line ${line}.`);
          }
          if (!hasOwnTomlProp(cursor, seg)) {
            const next: Record<string, unknown> = {};
            defineSafeTomlProp(cursor, seg, next);
            cm.implicitTables.add(seg);
            cursor = next;
          } else {
            const existing = cursor[seg];
            if (Array.isArray(existing) && cm.arrayTables.has(seg)) {
              cursor = existing[existing.length - 1] as Record<string, unknown>;
            } else if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
              cursor = existing as Record<string, unknown>;
            } else {
              throw new Error(`Cannot redefine "${kp.slice(0, i + 1).join('.')}" as a table at line ${line}.`);
            }
          }
        }
        const leaf = kp[kp.length - 1];
        assertSafeKey(leaf);
        const lm = getMeta(cursor);
        if (lm.explicitTables.has(leaf) || lm.implicitTables.has(leaf) || lm.dottedKeys.has(leaf) || lm.inlineTables.has(leaf)) {
          throw new Error(`Cannot redefine table "${kp.join('.')}" as an array of tables at line ${line}.`);
        }
        if (lm.definedKeys.has(leaf) && !lm.arrayTables.has(leaf)) {
          throw new Error(`Cannot redefine key "${kp.join('.')}" as an array of tables at line ${line}.`);
        }
        if (!hasOwnTomlProp(cursor, leaf)) {
          defineSafeTomlProp(cursor, leaf, []);
          lm.arrayTables.add(leaf);
        }
        const obj: Record<string, unknown> = {};
        (cursor[leaf] as unknown[]).push(obj);
        current = obj;
        continue;
      }
      if (peek() === '[') {
        const headerLine = line;
        advance();
        const kp = parseKeyPath();
        skipWs(false);
        if (peek() !== ']') throw new Error(`Expected "]" at line ${headerLine}.`);
        advance();
        skipCommentAndEol();
        let cursor = root;
        for (let i = 0; i < kp.length; i++) {
          const seg = kp[i];
          assertSafeKey(seg);
          const isLeaf = i === kp.length - 1;
          const cm = getMeta(cursor);
          if (isLeaf) {
            if (cm.explicitTables.has(seg)) {
              throw new Error(`Duplicate table definition "[${kp.join('.')}]" at line ${headerLine}.`);
            }
            if (cm.dottedKeys.has(seg)) {
              throw new Error(`Cannot reopen table "[${kp.join('.')}]" created via dotted keys at line ${headerLine}.`);
            }
            if (cm.inlineTables.has(seg) || cm.arrayTables.has(seg) || (cm.definedKeys.has(seg) && !cm.implicitTables.has(seg))) {
              throw new Error(`Cannot redefine "${kp.join('.')}" as a table at line ${headerLine}.`);
            }
            if (!hasOwnTomlProp(cursor, seg)) {
              const next: Record<string, unknown> = {};
              defineSafeTomlProp(cursor, seg, next);
              cursor = next;
            } else {
              cursor = cursor[seg] as Record<string, unknown>;
            }
            cm.explicitTables.add(seg);
            cm.implicitTables.delete(seg);
          } else {
            if (cm.inlineTables.has(seg) || (cm.definedKeys.has(seg) && !cm.arrayTables.has(seg))) {
              throw new Error(`Cannot define table inside non-table "${kp.slice(0, i + 1).join('.')}" at line ${line}.`);
            }
            if (!hasOwnTomlProp(cursor, seg)) {
              const next: Record<string, unknown> = {};
              defineSafeTomlProp(cursor, seg, next);
              cm.implicitTables.add(seg);
              cursor = next;
            } else {
              const existing = cursor[seg];
              if (Array.isArray(existing) && cm.arrayTables.has(seg)) {
                cursor = existing[existing.length - 1] as Record<string, unknown>;
              } else if (existing && typeof existing === 'object' && !Array.isArray(existing)) {
                cursor = existing as Record<string, unknown>;
              } else {
                throw new Error(`Cannot redefine "${kp.slice(0, i + 1).join('.')}" as a table at line ${line}.`);
              }
            }
          }
        }
        current = cursor;
        continue;
      }
      const kp = parseKeyPath();
      skipWs(false);
      if (peek() !== '=') throw new Error(`Expected "=" after key "${kp.join('.')}" at line ${line}.`);
      advance();
      const parsed = parseValue();
      skipCommentAndEol();
      setNested(current, kp, parsed.value, parsed.isInlineTable);
    }
    return { ok: true, data: root };
  } catch (err) {
    return {
      ok: false,
      error: redactCodexText(err instanceof Error ? err.message : String(err)),
    };
  }
}

// ============================================================
// 3. Symlink-Safe Custom Agent & Config Discovery
// ============================================================

function parseAgentDefinitionObject(
  d: Record<string, unknown>,
  fallbackName: string,
  meta: {
    scope: 'user' | 'project';
    source: CodexCustomAgentDef['source'];
    filePath: string;
    configFile?: string;
    requireAllFields?: boolean;
  }
): CodexCustomAgentDef {
  const name = typeof d.name === 'string' && d.name.trim() ? d.name.trim() : fallbackName;
  const description = typeof d.description === 'string' ? d.description.trim() : undefined;
  const instructions =
    typeof d.developer_instructions === 'string'
      ? d.developer_instructions.trim()
      : typeof d.instructions === 'string'
      ? d.instructions.trim()
      : undefined;

  if (meta.requireAllFields !== false) {
    const missing: string[] = [];
    if (!d.name || typeof d.name !== 'string' || !d.name.trim()) missing.push('name');
    if (!description) missing.push('description');
    if (!instructions) missing.push('developer_instructions');
    if (missing.length > 0) {
      return {
        name,
        description,
        scope: meta.scope,
        source: meta.source,
        configFile: meta.configFile,
        path: meta.filePath,
        valid: false,
        error: `Missing required field(s): ${missing.join(', ')}.`,
      };
    }
  }

  return {
    name,
    description,
    model: typeof d.model === 'string' ? d.model.trim() : undefined,
    reasoningEffort:
      typeof d.reasoning_effort === 'string'
        ? d.reasoning_effort.trim()
        : typeof d.model_reasoning_effort === 'string'
        ? d.model_reasoning_effort.trim()
        : undefined,
    instructions: instructions ? redactCodexText(instructions) : undefined,
    scope: meta.scope,
    source: meta.source,
    configFile: meta.configFile,
    path: meta.filePath,
    valid: true,
  };
}

function scanAgentsDir(
  dirPath: string,
  scope: 'user' | 'project',
  trustedParentRoot: string
): { agents: CodexCustomAgentDef[]; diagnostics: string[] } {
  const agents: CodexCustomAgentDef[] = [];
  const diagnostics: string[] = [];
  if (!dirPath || !fs.existsSync(dirPath)) return { agents, diagnostics };

  // Workstream D: validate directory BEFORE reading — never canonicalize a symlink as the trusted root!
  const dirCheck = verifyPathWithinTrustedParent(dirPath, trustedParentRoot);
  if (!dirCheck.ok) {
    diagnostics.push(`Skipped ${scope} agents directory: ${dirCheck.reason}`);
    agents.push({
      name: path.basename(dirPath),
      scope,
      source: scope === 'user' ? 'user_agents_dir' : 'project_agents_dir',
      path: dirPath,
      valid: false,
      error: `Blocked ${scope} agents directory symlink escaping its trusted root.`,
    });
    return { agents, diagnostics };
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirCheck.canonicalPath, { withFileTypes: true });
  } catch {
    return { agents, diagnostics };
  }

  for (const ent of entries) {
    if (!ent.name.endsWith('.toml')) continue;
    const fullPath = path.join(dirCheck.canonicalPath, ent.name);
    const fileCheck = verifyPathWithinTrustedParent(fullPath, trustedParentRoot);
    if (!fileCheck.ok) {
      agents.push({
        name: ent.name.replace(/\.toml$/i, ''),
        scope,
        source: scope === 'user' ? 'user_agents_dir' : 'project_agents_dir',
        path: fullPath,
        valid: false,
        error: 'Blocked agent definition escaping its trusted directory via symlink.',
      });
      continue;
    }
    let raw = '';
    try {
      raw = fs.readFileSync(fileCheck.canonicalPath, 'utf8');
    } catch (err) {
      agents.push({
        name: ent.name.replace(/\.toml$/i, ''),
        scope,
        source: scope === 'user' ? 'user_agents_dir' : 'project_agents_dir',
        path: fullPath,
        valid: false,
        error: redactCodexText(err instanceof Error ? err.message : String(err)),
      });
      continue;
    }
    const parsed = parseSimpleToml(raw);
    if (!parsed.ok) {
      agents.push({
        name: ent.name.replace(/\.toml$/i, ''),
        scope,
        source: scope === 'user' ? 'user_agents_dir' : 'project_agents_dir',
        path: fileCheck.canonicalPath,
        valid: false,
        error: parsed.error,
      });
      continue;
    }
    agents.push(
      parseAgentDefinitionObject(parsed.data, ent.name.replace(/\.toml$/i, ''), {
        scope,
        source: scope === 'user' ? 'user_agents_dir' : 'project_agents_dir',
        filePath: fileCheck.canonicalPath,
        requireAllFields: true,
      })
    );
  }
  return { agents, diagnostics };
}

function discoverRoleAgentsFromConfig(
  configData: Record<string, unknown>,
  configPath: string,
  scope: 'user' | 'project',
  trustedParentRoot: string
): CodexCustomAgentDef[] {
  const out: CodexCustomAgentDef[] = [];
  const agentsSection = configData.agents;
  if (!agentsSection || typeof agentsSection !== 'object' || Array.isArray(agentsSection)) return out;
  const reservedKeys = new Set([
    'enabled',
    'max_concurrent_threads_per_session',
    'max_threads',
    'max_depth',
    'default_subagent_model',
    'default_model',
  ]);
  const configDir = path.dirname(configPath);
  for (const [roleName, rawRole] of Object.entries(agentsSection as Record<string, unknown>)) {
    if (reservedKeys.has(roleName) || !rawRole || typeof rawRole !== 'object' || Array.isArray(rawRole)) {
      continue;
    }
    const roleObj = rawRole as Record<string, unknown>;
    const configFileRef = typeof roleObj.config_file === 'string' ? roleObj.config_file.trim() : undefined;
    if (configFileRef) {
      const candidate = path.isAbsolute(configFileRef)
        ? path.resolve(configFileRef)
        : path.resolve(configDir, configFileRef);
      const check = verifyPathWithinTrustedParent(candidate, trustedParentRoot);
      if (!check.ok) {
        out.push({
          name: roleName,
          description: typeof roleObj.description === 'string' ? roleObj.description : undefined,
          scope,
          source: scope === 'user' ? 'user_config_role' : 'project_config_role',
          configFile: configFileRef,
          path: configPath,
          valid: false,
          error: `Blocked agents.${roleName}.config_file escaping its trusted root.`,
        });
        continue;
      }
      if (!fs.existsSync(check.canonicalPath)) {
        out.push({
          name: roleName,
          description: typeof roleObj.description === 'string' ? roleObj.description : undefined,
          scope,
          source: scope === 'user' ? 'user_config_role' : 'project_config_role',
          configFile: configFileRef,
          path: configPath,
          valid: false,
          error: `Referenced config_file "${configFileRef}" does not exist.`,
        });
        continue;
      }
      try {
        const parsedRef = parseSimpleToml(fs.readFileSync(check.canonicalPath, 'utf8'));
        if (!parsedRef.ok) {
          out.push({
            name: roleName,
            scope,
            source: scope === 'user' ? 'user_config_role' : 'project_config_role',
            configFile: configFileRef,
            path: check.canonicalPath,
            valid: false,
            error: parsedRef.error,
          });
          continue;
        }
        out.push(
          parseAgentDefinitionObject({ ...roleObj, ...parsedRef.data }, roleName, {
            scope,
            source: scope === 'user' ? 'user_config_role' : 'project_config_role',
            filePath: check.canonicalPath,
            configFile: configFileRef,
            requireAllFields: false,
          })
        );
      } catch (err) {
        out.push({
          name: roleName,
          scope,
          source: scope === 'user' ? 'user_config_role' : 'project_config_role',
          configFile: configFileRef,
          path: configPath,
          valid: false,
          error: redactCodexText(err instanceof Error ? err.message : String(err)),
        });
      }
    } else {
      out.push(
        parseAgentDefinitionObject(roleObj, roleName, {
          scope,
          source: scope === 'user' ? 'user_config_role' : 'project_config_role',
          filePath: configPath,
          requireAllFields: false,
        })
      );
    }
  }
  return out;
}

export function discoverCustomAgents(options: {
  workspaceRoot?: string;
  codexHome?: string;
}): CodexCustomAgentDef[] {
  const codexHome = options.codexHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const out: CodexCustomAgentDef[] = [];
  if (fs.existsSync(codexHome)) {
    out.push(...scanAgentsDir(path.join(codexHome, 'agents'), 'user', codexHome).agents);
  }
  if (options.workspaceRoot) {
    out.push(
      ...scanAgentsDir(
        path.join(options.workspaceRoot, '.codex', 'agents'),
        'project',
        options.workspaceRoot
      ).agents
    );
  }
  return out;
}

// ============================================================
// 4. Image Attachment Validation & Strict Modality Gate
// ============================================================

export function modelSupportsImageInput(model?: CodexModelInfo | null): boolean {
  if (!model || !Array.isArray(model.inputModalities)) return false;
  return model.inputModalities.some((m) => String(m).toLowerCase() === 'image');
}

function detectMimeFromMagicBytes(buf: Buffer): CodexAllowedImageMime | null {
  if (buf.length < 12) return null;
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
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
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
      name:
        typeof obj.name === 'string' && obj.name.trim()
          ? path.basename(obj.name.trim()).slice(0, 120)
          : 'image',
      mimeType: declaredMime,
      sizeBytes: buf.length,
      dataUrl: `data:${declaredMime};base64,${buf.toString('base64')}`,
    },
  };
}

/**
 * Builds validated Codex turn input items.
 * Phase 26.3: When images are attached, `activeModel` MUST be known and explicitly declare
 * `image` in `inputModalities` (fail-closed when model capabilities are unknown or unsupported).
 */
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
    if (!params.activeModel) {
      return {
        ok: false,
        error: 'Cannot accept image attachments because the selected model capabilities could not be verified from model/list.',
      };
    }
    if (!modelSupportsImageInput(params.activeModel)) {
      return {
        ok: false,
        error: `Selected model "${params.activeModel.displayName || params.activeModel.id}" does not explicitly support image inputs.`,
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
// 5. Web Search Detection & Event Parsing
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
  turnId?: string,
  options?: { omitTimestamp?: boolean }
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
  const explicitTs = typeof item.timestamp === 'number'
    ? item.timestamp
    : typeof item.createdAt === 'number'
    ? item.createdAt
    : undefined;
  return {
    id,
    threadId,
    turnId,
    query: typeof item.query === 'string' ? redactCodexText(item.query) : undefined,
    status: st === 'failed' ? 'failed' : st === 'inprogress' || st === 'in_progress' ? 'inProgress' : 'completed',
    results,
    ...(explicitTs !== undefined
      ? { timestamp: explicitTs }
      : options?.omitTimestamp
      ? {}
      : { timestamp: Date.now() }),
  };
}

// ============================================================
// 6. Symlink-Safe Plugin Discovery & Validation
// ============================================================

export function validatePluginManifest(
  rawManifest: unknown,
  pluginDir: string,
  scope: 'user' | 'project',
  manifestPath: string,
  trustedParentRoot?: string
): CodexPluginInfo {
  const errors: string[] = [];
  const dirReal = canonicalizeCodexPath(pluginDir);
  const boundaryRoot = trustedParentRoot ? canonicalizeCodexPath(trustedParentRoot) : dirReal;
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
    const pluginCheck = verifyPathWithinTrustedParent(resolved, dirReal);
    if (!pluginCheck.ok || !isInsideRootCanonical(pluginCheck.canonicalPath, boundaryRoot)) {
      errors.push(`${label} path "${relTarget}" escapes the plugin root directory.`);
      return null;
    }
    return pluginCheck.canonicalPath;
  };

  const skillsTarget =
    m.skills !== undefined ? checkPointerInsidePlugin(m.skills, 'skills') : path.join(dirReal, 'skills');
  if (skillsTarget && fs.existsSync(skillsTarget)) {
    const skillsDirCheck = verifyPathWithinTrustedParent(skillsTarget, dirReal);
    if (!skillsDirCheck.ok || !isInsideRootCanonical(skillsDirCheck.canonicalPath, boundaryRoot)) {
      errors.push('Plugin skills directory escapes the plugin root via symlink.');
    } else {
      try {
        const ents = fs.readdirSync(skillsDirCheck.canonicalPath, { withFileTypes: true });
        for (const e of ents) {
          const entryPath = path.join(skillsDirCheck.canonicalPath, e.name);
          const entryCheck = verifyPathWithinTrustedParent(entryPath, dirReal);
          if (!entryCheck.ok || !isInsideRootCanonical(entryCheck.canonicalPath, boundaryRoot)) {
            errors.push(`Bundled skill "${e.name}" escapes the plugin root via symlink.`);
            continue;
          }
          let isDir = false;
          try {
            isDir = fs.statSync(entryCheck.canonicalPath).isDirectory();
          } catch {
            continue;
          }
          if (isDir) {
            const skillMd = path.join(entryCheck.canonicalPath, 'SKILL.md');
            if (fs.existsSync(skillMd)) {
              const mdCheck = verifyPathWithinTrustedParent(skillMd, dirReal);
              if (mdCheck.ok && isInsideRootCanonical(mdCheck.canonicalPath, boundaryRoot)) {
                bundledSkills.push({ name: e.name, path: mdCheck.canonicalPath });
              } else {
                errors.push(`Bundled skill "${e.name}/SKILL.md" escapes the plugin root via symlink.`);
              }
            }
          }
        }
      } catch {
        // ignore unreadable skills subdir
      }
    }
  }

  const mcpCandidates: string[] = [];
  if (m.mcpServers !== undefined && typeof m.mcpServers === 'string') {
    const p = checkPointerInsidePlugin(m.mcpServers, 'mcpServers');
    if (p) mcpCandidates.push(p);
  } else {
    mcpCandidates.push(path.join(dirReal, '.mcp.json'), path.join(dirReal, 'mcp.json'));
  }
  for (const mcpFile of mcpCandidates) {
    if (!fs.existsSync(mcpFile)) continue;
    const mcpCheck = verifyPathWithinTrustedParent(mcpFile, dirReal);
    if (!mcpCheck.ok || !isInsideRootCanonical(mcpCheck.canonicalPath, boundaryRoot)) {
      errors.push(`Plugin MCP config "${path.basename(mcpFile)}" escapes the plugin root via symlink.`);
      continue;
    }
    try {
      const parsed = JSON.parse(fs.readFileSync(mcpCheck.canonicalPath, 'utf8')) as Record<string, unknown>;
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

function scanPluginsRoot(
  rootDir: string,
  scope: 'user' | 'project',
  trustedParentRoot: string
): { plugins: CodexPluginInfo[]; diagnostics: string[] } {
  const out: CodexPluginInfo[] = [];
  const diagnostics: string[] = [];
  if (!rootDir || !fs.existsSync(rootDir)) return { plugins: out, diagnostics };

  // Workstream D: validate rootDir strictly against trustedParentRoot BEFORE reading!
  const rootCheck = verifyPathWithinTrustedParent(rootDir, trustedParentRoot);
  if (!rootCheck.ok) {
    diagnostics.push(`Skipped ${scope} plugins directory: ${rootCheck.reason}`);
    out.push({
      name: path.basename(rootDir),
      path: rootDir,
      manifestPath: rootDir,
      scope,
      runtimeConfirmed: false,
      bundledSkills: [],
      bundledMcpServers: [],
      valid: false,
      errors: [`Blocked ${scope} plugins directory symlink escaping its trusted root.`],
    });
    return { plugins: out, diagnostics };
  }

  const realRoot = rootCheck.canonicalPath;

  const inspectPluginDir = (dir: string) => {
    const dirCheck = verifyPathWithinTrustedParent(dir, trustedParentRoot);
    if (!dirCheck.ok) {
      out.push({
        name: path.basename(dir),
        path: dir,
        manifestPath: dir,
        scope,
        runtimeConfirmed: false,
        bundledSkills: [],
        bundledMcpServers: [],
        valid: false,
        errors: ['Plugin directory escapes its trusted root via symlink.'],
      });
      return;
    }
    const safeDir = dirCheck.canonicalPath;
    const portable = path.join(safeDir, 'plugin.json');
    const codexSub = path.join(safeDir, '.codex-plugin', 'plugin.json');
    const manifestPath = fs.existsSync(portable)
      ? portable
      : fs.existsSync(codexSub)
      ? codexSub
      : '';
    if (!manifestPath) return;

    const manifestCheck = verifyPathWithinTrustedParent(manifestPath, safeDir);
    if (!manifestCheck.ok || !isInsideRootCanonical(manifestCheck.canonicalPath, trustedParentRoot)) {
      out.push({
        name: path.basename(safeDir),
        path: safeDir,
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
      const parsed = JSON.parse(fs.readFileSync(manifestCheck.canonicalPath, 'utf8'));
      out.push(validatePluginManifest(parsed, safeDir, scope, manifestCheck.canonicalPath, trustedParentRoot));
    } catch (err) {
      out.push({
        name: path.basename(safeDir),
        path: safeDir,
        manifestPath: manifestCheck.canonicalPath,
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
      if (ent.isDirectory() || ent.isSymbolicLink()) {
        const subPath = path.join(realRoot, ent.name);
        const subCheck = verifyPathWithinTrustedParent(subPath, trustedParentRoot);
        if (!subCheck.ok) {
          out.push({
            name: ent.name,
            path: subPath,
            manifestPath: subPath,
            scope,
            runtimeConfirmed: false,
            bundledSkills: [],
            bundledMcpServers: [],
            valid: false,
            errors: ['Plugin subdirectory escapes its trusted root via symlink.'],
          });
          continue;
        }
        try {
          if (fs.statSync(subCheck.canonicalPath).isDirectory()) {
            inspectPluginDir(subCheck.canonicalPath);
          }
        } catch {
          // ignore broken entry
        }
      }
    }
  } catch {
    // ignore
  }
  return { plugins: out, diagnostics };
}

export function discoverCodexPlugins(options: {
  workspaceRoot?: string;
  codexHome?: string;
}): CodexPluginInfo[] {
  const out: CodexPluginInfo[] = [];
  const codexHome = options.codexHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  if (fs.existsSync(codexHome)) {
    out.push(...scanPluginsRoot(path.join(codexHome, 'plugins'), 'user', codexHome).plugins);
  }
  if (options.workspaceRoot) {
    out.push(...scanPluginsRoot(options.workspaceRoot, 'project', options.workspaceRoot).plugins);
    out.push(
      ...scanPluginsRoot(
        path.join(options.workspaceRoot, '.codex', 'plugins'),
        'project',
        options.workspaceRoot
      ).plugins
    );
  }
  const seen = new Set<string>();
  return out.filter((p) => {
    const key = normalizeCodexPathKey(p.manifestPath);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function deepMergeConfig(
  base: Record<string, unknown>,
  override: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base };
  for (const [k, v] of Object.entries(override)) {
    if (FORBIDDEN_TOML_KEYS.has(k)) continue;
    if (
      v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      out[k] &&
      typeof out[k] === 'object' &&
      !Array.isArray(out[k])
    ) {
      defineSafeTomlProp(
        out,
        k,
        deepMergeConfig(out[k] as Record<string, unknown>, v as Record<string, unknown>)
      );
    } else {
      defineSafeTomlProp(out, k, v);
    }
  }
  return out;
}

export function discoverCodexLocalEnvironment(options: {
  workspaceRoot?: string;
  codexHome?: string;
  runtimeConfig?: Record<string, unknown> | null;
}): CodexDiscoveryResult {
  const codexHome = options.codexHome || process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const diagnostics: string[] = [];
  const configSources: string[] = [];
  const customAgents: CodexCustomAgentDef[] = [];
  const plugins: CodexPluginInfo[] = [];

  let mergedConfig: Record<string, unknown> = {};

  // 1. User layer (lower precedence)
  if (fs.existsSync(codexHome)) {
    const userAgentsScan = scanAgentsDir(path.join(codexHome, 'agents'), 'user', codexHome);
    customAgents.push(...userAgentsScan.agents);
    diagnostics.push(...userAgentsScan.diagnostics);

    const userPluginsScan = scanPluginsRoot(path.join(codexHome, 'plugins'), 'user', codexHome);
    plugins.push(...userPluginsScan.plugins);
    diagnostics.push(...userPluginsScan.diagnostics);

    const userCfgPath = path.join(codexHome, 'config.toml');
    if (fs.existsSync(userCfgPath)) {
      const check = verifyPathWithinTrustedParent(userCfgPath, codexHome);
      if (!check.ok) {
        diagnostics.push(`Blocked user config.toml: ${check.reason}`);
      } else {
        try {
          const parsed = parseSimpleToml(fs.readFileSync(check.canonicalPath, 'utf8'));
          if (parsed.ok) {
            mergedConfig = deepMergeConfig(mergedConfig, parsed.data);
            configSources.push(check.canonicalPath);
            customAgents.push(
              ...discoverRoleAgentsFromConfig(parsed.data, check.canonicalPath, 'user', codexHome)
            );
          } else {
            diagnostics.push(`User config.toml parse error: ${parsed.error}`);
          }
        } catch {
          diagnostics.push('User config.toml could not be read.');
        }
      }
    }
  }

  // 2. Project layer (higher precedence than user config)
  if (options.workspaceRoot) {
    const projAgentsScan = scanAgentsDir(
      path.join(options.workspaceRoot, '.codex', 'agents'),
      'project',
      options.workspaceRoot
    );
    customAgents.push(...projAgentsScan.agents);
    diagnostics.push(...projAgentsScan.diagnostics);

    const wsRootPlugins = scanPluginsRoot(options.workspaceRoot, 'project', options.workspaceRoot);
    const projPluginsScan = scanPluginsRoot(
      path.join(options.workspaceRoot, '.codex', 'plugins'),
      'project',
      options.workspaceRoot
    );
    plugins.push(...wsRootPlugins.plugins, ...projPluginsScan.plugins);
    diagnostics.push(...wsRootPlugins.diagnostics, ...projPluginsScan.diagnostics);

    const projCfgPath = path.join(options.workspaceRoot, '.codex', 'config.toml');
    if (fs.existsSync(projCfgPath)) {
      const check = verifyPathWithinTrustedParent(projCfgPath, options.workspaceRoot);
      if (!check.ok) {
        diagnostics.push(`Blocked project .codex/config.toml: ${check.reason}`);
      } else {
        try {
          const parsed = parseSimpleToml(fs.readFileSync(check.canonicalPath, 'utf8'));
          if (parsed.ok) {
            mergedConfig = deepMergeConfig(mergedConfig, parsed.data);
            configSources.push(check.canonicalPath);
            customAgents.push(
              ...discoverRoleAgentsFromConfig(parsed.data, check.canonicalPath, 'project', options.workspaceRoot)
            );
          } else {
            diagnostics.push(`Project .codex/config.toml parse error: ${parsed.error}`);
          }
        } catch {
          diagnostics.push('Project .codex/config.toml could not be read.');
        }
      }
    }
  }

  // 3. Effective runtime config/read layer (highest precedence when available)
  if (options.runtimeConfig && typeof options.runtimeConfig === 'object') {
    const rawRt =
      options.runtimeConfig.config && typeof options.runtimeConfig.config === 'object'
        ? (options.runtimeConfig.config as Record<string, unknown>)
        : options.runtimeConfig;
    mergedConfig = deepMergeConfig(mergedConfig, rawRt);
    configSources.push('runtime:config/read');
  }

  let agentsConfig: CodexAgentsConfigSummary = {};
  if (mergedConfig.agents && typeof mergedConfig.agents === 'object' && !Array.isArray(mergedConfig.agents)) {
    const a = mergedConfig.agents as Record<string, unknown>;
    agentsConfig = {
      enabled: typeof a.enabled === 'boolean' ? a.enabled : undefined,
      maxConcurrentThreads:
        typeof a.max_concurrent_threads_per_session === 'number'
          ? a.max_concurrent_threads_per_session
          : typeof a.max_threads === 'number'
          ? a.max_threads
          : undefined,
      defaultSubagentModel:
        typeof a.default_subagent_model === 'string'
          ? a.default_subagent_model
          : typeof a.default_model === 'string'
          ? a.default_model
          : undefined,
      source: configSources[configSources.length - 1],
    };
  }

  // Deduplicate plugins by canonical manifest path
  const seenManifests = new Set<string>();
  const uniquePlugins = plugins.filter((p) => {
    const key = normalizeCodexPathKey(p.manifestPath);
    if (seenManifests.has(key)) return false;
    seenManifests.add(key);
    return true;
  });

  return {
    customAgents,
    agentsConfig,
    plugins: uniquePlugins,
    webSearchConfig: detectWebSearchConfig({
      configObj: mergedConfig,
      source: configSources[configSources.length - 1],
    }),
    diagnostics,
    configSources,
    scannedAt: Date.now(),
  };
}

// ============================================================
// 7. Paginated History Restoration & Cursor Validation
// ============================================================

export function validateCodexCursor(
  rawCursor: unknown
): { ok: true; cursor: string | null } | { ok: false; error: string } {
  if (rawCursor === undefined || rawCursor === null) {
    return { ok: true, cursor: null };
  }
  if (typeof rawCursor !== 'string') {
    return { ok: false, error: 'Pagination cursor must be a string or null.' };
  }
  if (!rawCursor.trim()) {
    return { ok: false, error: 'Pagination cursor must not be empty or whitespace.' };
  }
  if (rawCursor.length > 2048) {
    return { ok: false, error: 'Pagination cursor exceeds maximum length.' };
  }
  // Reject ASCII control characters
  for (let i = 0; i < rawCursor.length; i++) {
    const code = rawCursor.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) {
      return { ok: false, error: 'Pagination cursor contains invalid control characters.' };
    }
  }
  return { ok: true, cursor: rawCursor };
}

function mapCommandStatus(
  raw: unknown
): 'running' | 'completed' | 'failed' | 'declined' | 'interrupted' | 'unknown' {
  const s = String(raw ?? '').toLowerCase().trim();
  if (s === 'inprogress' || s === 'in_progress' || s === 'running' || s === 'pending') return 'running';
  if (s === 'completed' || s === 'succeeded' || s === 'success') return 'completed';
  if (s === 'failed' || s === 'error' || s === 'errored') return 'failed';
  if (s === 'declined' || s === 'rejected') return 'declined';
  if (s === 'interrupted' || s === 'cancelled' || s === 'canceled') return 'interrupted';
  return 'unknown';
}

function mapTurnItemStatus(
  turnStatus: string
): 'running' | 'completed' | 'failed' | 'interrupted' | 'unknown' {
  if (turnStatus === 'interrupted' || turnStatus === 'cancelled' || turnStatus === 'canceled') return 'interrupted';
  if (turnStatus === 'failed' || turnStatus === 'error') return 'failed';
  if (turnStatus === 'inprogress' || turnStatus === 'in_progress' || turnStatus === 'running') return 'running';
  if (turnStatus === 'completed') return 'completed';
  return 'unknown';
}

function isPlainRecord(val: unknown): val is Record<string, unknown> {
  return Boolean(val && typeof val === 'object' && !Array.isArray(val));
}

function finiteTimestamp(val: unknown): number | undefined {
  return typeof val === 'number' && Number.isFinite(val) ? val : undefined;
}

export interface UnwrappedThreadItemEntry {
  item: Record<string, unknown>;
  turnId?: string;
  startedAtMs?: number;
  completedAtMs?: number;
}

/**
 * Unwraps an official Codex App Server ThreadItemEntry:
 * `{ turnId?: string, item: ThreadItem, startedAtMs?: number, completedAtMs?: number }`.
 * When `requireWrapper` is true (used for `thread/items/list`), bare objects without a
 * valid nested `item` object are rejected safely instead of reading wrapper fields as item fields.
 */
export function unwrapThreadItemEntry(
  raw: unknown,
  fallbackTurnId?: string,
  requireWrapper = false
): UnwrappedThreadItemEntry | null {
  if (!isPlainRecord(raw)) return null;
  const hasItemProp = Object.prototype.hasOwnProperty.call(raw, 'item');
  if (requireWrapper || hasItemProp) {
    if (!isPlainRecord(raw.item)) return null;
    const item = raw.item;
    if (typeof item.type !== 'string' || !item.type.trim()) return null;
    const wrapperTurnId =
      typeof raw.turnId === 'string' && raw.turnId.trim() ? raw.turnId.trim() : undefined;
    const itemTurnId =
      typeof item.turnId === 'string' && item.turnId.trim() ? item.turnId.trim() : undefined;
    const startedAtMs = finiteTimestamp(raw.startedAtMs);
    const completedAtMs = finiteTimestamp(raw.completedAtMs);
    return {
      item,
      turnId: wrapperTurnId ?? itemTurnId ?? (fallbackTurnId && fallbackTurnId.trim() ? fallbackTurnId.trim() : undefined),
      ...(startedAtMs !== undefined ? { startedAtMs } : {}),
      ...(completedAtMs !== undefined ? { completedAtMs } : {}),
    };
  }
  if (typeof raw.type !== 'string' || !raw.type.trim()) return null;
  const itemTurnId =
    typeof raw.turnId === 'string' && raw.turnId.trim() ? raw.turnId.trim() : undefined;
  return {
    item: raw,
    turnId: itemTurnId ?? (fallbackTurnId && fallbackTurnId.trim() ? fallbackTurnId.trim() : undefined),
  };
}

function convertRawHistoryItem(
  it: unknown,
  context: {
    threadId: string;
    turnId: string;
    turnStatus: string;
    turnTs?: number;
    index: number;
    requireWrapper?: boolean;
  }
): CodexRestoredItem | null {
  const unwrapped = unwrapThreadItemEntry(it, context.turnId, Boolean(context.requireWrapper));
  if (!unwrapped) return null;
  const obj = unwrapped.item;
  const effectiveTurnId = unwrapped.turnId || (context.turnId ? context.turnId : undefined);
  const itemId =
    typeof obj.id === 'string' && obj.id.trim()
      ? obj.id.trim()
      : `${context.threadId}_${effectiveTurnId || 'turn'}_${context.index}`;
  const itemType = String(obj.type || '').trim();
  if (!itemType) return null;
  const startedAtMs = unwrapped.startedAtMs;
  const completedAtMs = unwrapped.completedAtMs;
  const itemCreatedAt = finiteTimestamp(obj.createdAt);
  const itemTs = startedAtMs ?? completedAtMs ?? itemCreatedAt ?? context.turnTs;
  const wrapperTsFields = {
    ...(itemTs !== undefined ? { timestamp: itemTs } : {}),
    ...(startedAtMs !== undefined ? { startedAtMs } : {}),
    ...(completedAtMs !== undefined ? { completedAtMs } : {}),
  };

  if (itemType === 'userMessage') {
    const contentArr = Array.isArray(obj.content) ? obj.content : [];
    const text = contentArr
      .map((c) => {
        if (!isPlainRecord(c)) return '';
        if (c.type === 'text' && typeof c.text === 'string') return c.text;
        if (c.type === 'image' || c.type === 'localImage') return '[image attachment]';
        return '';
      })
      .filter(Boolean)
      .join('\n');
    return {
      id: itemId,
      ...(effectiveTurnId ? { turnId: effectiveTurnId } : {}),
      role: 'user',
      kind: 'message',
      text,
      status: 'completed',
      ...wrapperTsFields,
    };
  }
  if (itemType === 'agentMessage') {
    const itemStatus =
      typeof obj.status === 'string' && obj.status.trim()
        ? mapTurnItemStatus(String(obj.status).toLowerCase().trim())
        : mapTurnItemStatus(context.turnStatus);
    return {
      id: itemId,
      ...(effectiveTurnId ? { turnId: effectiveTurnId } : {}),
      role: 'assistant',
      kind: 'message',
      text: typeof obj.text === 'string' ? obj.text : String(obj.text ?? ''),
      status: itemStatus,
      ...wrapperTsFields,
    };
  }
  if (itemType === 'commandExecution') {
    const cmdStatus = mapCommandStatus(
      obj.status ?? (context.turnStatus === 'interrupted' ? 'interrupted' : undefined)
    );
    const safeCmd = redactCodexText(obj.command || '');
    const safeOutput = redactCodexText(obj.aggregatedOutput || '');
    return {
      id: itemId,
      ...(effectiveTurnId ? { turnId: effectiveTurnId } : {}),
      role: 'tool',
      kind: 'command',
      text: safeCmd,
      status: cmdStatus,
      ...wrapperTsFields,
      command: {
        id: itemId,
        command: safeCmd,
        cwd: typeof obj.cwd === 'string' ? obj.cwd : undefined,
        output: safeOutput,
        status: cmdStatus,
        exitCode: typeof obj.exitCode === 'number' ? obj.exitCode : undefined,
      },
    };
  }
  if (itemType === 'fileChange') {
    const changes = Array.isArray(obj.changes)
      ? obj.changes
          .filter((c): c is Record<string, unknown> => isPlainRecord(c))
          .map((c) => {
            const rawKind = c.kind;
            const kind =
              typeof rawKind === 'string'
                ? rawKind
                : isPlainRecord(rawKind) && typeof rawKind.type === 'string'
                ? rawKind.type
                : undefined;
            return {
              path: String(c.path || ''),
              kind,
              diff: typeof c.diff === 'string' ? redactCodexText(c.diff) : undefined,
            };
          })
          .filter((c) => Boolean(c.path))
      : [];
    const itemStatus =
      typeof obj.status === 'string' && obj.status.trim()
        ? mapTurnItemStatus(String(obj.status).toLowerCase().trim())
        : mapTurnItemStatus(context.turnStatus);
    return {
      id: itemId,
      ...(effectiveTurnId ? { turnId: effectiveTurnId } : {}),
      role: 'tool',
      kind: 'file_change',
      text: `${changes.length} file change(s)`,
      status: itemStatus,
      ...wrapperTsFields,
      changes,
    };
  }
  if (itemType === 'webSearch') {
    const ws = parseWebSearchItem(obj, context.threadId, effectiveTurnId, { omitTimestamp: true });
    if (!ws) return null;
    return {
      id: itemId,
      ...(effectiveTurnId ? { turnId: effectiveTurnId } : {}),
      role: 'tool',
      kind: 'web_search',
      text: ws.query ? `Web search: ${ws.query}` : 'Web search',
      status: ws.status === 'failed' ? 'failed' : ws.status === 'inProgress' ? 'running' : 'completed',
      ...wrapperTsFields,
      webSearch: itemTs !== undefined ? { ...ws, timestamp: itemTs } : ws,
    };
  }
  if (itemType === 'collabAgentToolCall') {
    const sub = parseCollabAgentToolCall(obj, context.threadId, effectiveTurnId, { omitTimestamp: true });
    if (!sub) return null;
    const subStatus =
      sub.status === 'failed'
        ? 'failed'
        : sub.status === 'interrupted'
        ? 'interrupted'
        : sub.status === 'inProgress'
        ? 'running'
        : sub.status === 'completed'
        ? 'completed'
        : 'unknown';
    return {
      id: itemId,
      ...(effectiveTurnId ? { turnId: effectiveTurnId } : {}),
      role: 'tool',
      kind: 'subagent',
      text: sub.task || `Subagent action: ${sub.action}`,
      status: subStatus,
      ...wrapperTsFields,
      subagent: itemTs !== undefined ? { ...sub, updatedAt: itemTs } : sub,
    };
  }
  return null;
}

export function restoreConversationFromTurns(
  turns: unknown[],
  metadata: {
    threadId: string;
    title?: string;
    cwd?: string;
    createdAt?: number;
    updatedAt?: number;
  },
  options?: {
    existingIds?: Set<string>;
    sortDirection?: 'asc' | 'desc';
    nextCursor?: string | null;
    backwardsCursor?: string | null;
    hasMore?: boolean;
    paginationSupported?: boolean;
  }
): CodexConversationSnapshot {
  const existingIds = options?.existingIds ?? new Set<string>();
  const sortDirection = options?.sortDirection ?? 'asc';
  const orderedTurns = sortDirection === 'desc' ? [...turns].reverse() : [...turns];
  const items: CodexRestoredItem[] = [];
  const seenIds = new Set<string>();
  const interruptedTurnIds: string[] = [];

  for (const t of orderedTurns) {
    if (!t || typeof t !== 'object') continue;
    const turn = t as Record<string, unknown>;
    const turnId = String(turn.id || '');
    const turnStatus = String(turn.status || '').toLowerCase().trim();
    if (
      (turnStatus === 'interrupted' || turnStatus === 'cancelled' || turnStatus === 'canceled') &&
      turnId &&
      !interruptedTurnIds.includes(turnId)
    ) {
      interruptedTurnIds.push(turnId);
    }
    const turnItems = Array.isArray(turn.items) ? turn.items : [];
    const turnTs = typeof turn.createdAt === 'number' ? turn.createdAt : undefined;
    for (let idx = 0; idx < turnItems.length; idx++) {
      const converted = convertRawHistoryItem(turnItems[idx], {
        threadId: metadata.threadId,
        turnId,
        turnStatus,
        turnTs,
        index: idx,
      });
      if (!converted) continue;
      if (existingIds.has(converted.id) || seenIds.has(converted.id)) continue;
      seenIds.add(converted.id);
      items.push(converted);
    }
  }

  return {
    threadId: metadata.threadId,
    ...(metadata.title ? { title: metadata.title } : {}),
    ...(metadata.cwd ? { cwd: metadata.cwd } : {}),
    ...(metadata.createdAt !== undefined ? { createdAt: metadata.createdAt } : {}),
    ...(metadata.updatedAt !== undefined ? { updatedAt: metadata.updatedAt } : {}),
    ...(options?.nextCursor !== undefined ? { nextCursor: options.nextCursor } : {}),
    ...(options?.backwardsCursor !== undefined ? { backwardsCursor: options.backwardsCursor } : {}),
    sortDirection,
    ...(options?.hasMore !== undefined ? { hasMore: options.hasMore } : {}),
    loadedTurnCount: orderedTurns.filter((t) => Boolean(t && typeof t === 'object')).length,
    ...(options?.paginationSupported !== undefined ? { paginationSupported: options.paginationSupported } : {}),
    interruptedTurnIds,
    items,
  };
}

export function restoreItemsFromList(
  rawItems: unknown[],
  context: { threadId: string; turnId?: string; turnStatus?: string },
  options?: { existingIds?: Set<string>; sortDirection?: 'asc' | 'desc' }
): CodexRestoredItem[] {
  const existingIds = options?.existingIds ?? new Set<string>();
  const ordered = options?.sortDirection === 'desc' ? [...rawItems].reverse() : [...rawItems];
  const out: CodexRestoredItem[] = [];
  const seen = new Set<string>();
  for (let idx = 0; idx < ordered.length; idx++) {
    const converted = convertRawHistoryItem(ordered[idx], {
      threadId: context.threadId,
      turnId: context.turnId || '',
      turnStatus: String(context.turnStatus || '').toLowerCase().trim(),
      index: idx,
      requireWrapper: true,
    });
    if (!converted) continue;
    if (existingIds.has(converted.id) || seen.has(converted.id)) continue;
    seen.add(converted.id);
    out.push(converted);
  }
  return out;
}

export function restoreConversationFromThreadRead(
  rawThread: Record<string, unknown>,
  fallbackThreadId: string,
  existingIds: Set<string> = new Set(),
  pagination?: {
    nextCursor?: string | null;
    backwardsCursor?: string | null;
    hasMore?: boolean;
    sortDirection?: 'asc' | 'desc';
    paginationSupported?: boolean;
  }
): CodexConversationSnapshot {
  const threadId = String(rawThread.id || fallbackThreadId || '').trim();
  const turns = Array.isArray(rawThread.turns) ? rawThread.turns : [];
  return restoreConversationFromTurns(
    turns,
    {
      threadId,
      title: typeof rawThread.title === 'string' ? rawThread.title : undefined,
      cwd: typeof rawThread.cwd === 'string' ? rawThread.cwd : undefined,
      createdAt: typeof rawThread.createdAt === 'number' ? rawThread.createdAt : undefined,
      updatedAt: typeof rawThread.updatedAt === 'number' ? rawThread.updatedAt : undefined,
    },
    {
      existingIds,
      sortDirection: pagination?.sortDirection ?? 'asc',
      nextCursor: pagination?.nextCursor,
      backwardsCursor: pagination?.backwardsCursor,
      hasMore: pagination?.hasMore,
      paginationSupported: pagination?.paginationSupported,
    }
  );
}

// ============================================================
// 8. Honest Dynamic Runtime Capability Classification
// ============================================================

export function buildDynamicCapabilityMatrix(input: {
  status: CodexRuntimeStatus;
  activeModel?: CodexModelInfo | null;
  webSearchMode?: CodexWebSearchMode;
  hasModels?: boolean;
  hasSkills?: boolean;
  hasMcp?: boolean;
  threadReadSupported?: boolean | null;
  historyPaginationSupported?: boolean | null;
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
      status: connected
        ? 'verified'
        : input.status.appServerSubcommandAvailable
        ? 'available'
        : 'unverified',
      detail: input.status.codexVersion
        ? `CLI v${input.status.codexVersion}${connected ? ' · JSON-RPC initialized' : ''}`
        : 'Requires local Codex CLI + Companion Bridge v3.8.1+',
      runtimeConfirmed: connected,
    },
    {
      id: 'auth',
      label: 'Authentication (fail-closed)',
      status: authed
        ? 'verified'
        : input.status.account.status === 'unauthenticated'
        ? 'config_required'
        : 'unverified',
      detail: authed
        ? 'Verified authenticated account; coding operations unlocked.'
        : 'Only confirmed authenticated accounts can start threads, turns, or reviews.',
      runtimeConfirmed: authed,
    },
    {
      id: 'thread-read',
      label: 'History Pagination (thread/turns/list)',
      status:
        input.historyPaginationSupported === true
          ? 'verified'
          : input.historyPaginationSupported === false
          ? 'unsupported'
          : 'version_dependent',
      detail:
        input.historyPaginationSupported === true
          ? 'Verified on this runtime via thread/turns/list (with thread/read metadata only).'
          : input.historyPaginationSupported === false
          ? 'thread/turns/list is not supported by this Codex App Server version (deprecated full-history fallback disabled).'
          : 'Unverified until a paginated thread/turns/list response is received.',
      runtimeConfirmed: input.historyPaginationSupported === true,
    },
    {
      id: 'subagents',
      label: 'Native Subagents (collabAgentToolCall)',
      status: 'experimental',
      detail: input.subagentEventSeen
        ? 'Observed event payload in session; full multi-agent operation remains experimental and inherits parent sandbox.'
        : 'Depends on runtime multi-agent support and [agents].enabled config.',
      runtimeConfirmed: false,
    },
    {
      id: 'custom-agents',
      label: 'Custom Agent Definitions (.codex/agents)',
      status: (input.customAgentCount || 0) > 0 ? 'available' : 'config_required',
      detail:
        (input.customAgentCount || 0) > 0
          ? `${input.customAgentCount} local definition(s) discovered; not confirmed active by runtime.`
          : 'No .codex/agents/*.toml or [agents.<name>] roles found.',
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
        ? 'Connect and load model/list to inspect image modality support (server blocks unverified models).'
        : imgSupported
        ? `${input.activeModel.displayName || input.activeModel.id} reports image modality; end-to-end processing awaits live runtime confirmation.`
        : `${input.activeModel.displayName || input.activeModel.id} does not report image input support.`,
      runtimeConfirmed: false,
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
          ? 'Configured mode: live (config detection does not guarantee active web search).'
          : input.webSearchMode === 'cached'
          ? 'Configured mode: cached/indexed (default safe mode; depends on account).'
          : input.webSearchMode === 'disabled'
          ? 'Explicitly disabled in Codex configuration.'
          : 'No explicit web_search mode detected in config.',
      runtimeConfirmed: false,
    },
    {
      id: 'plugins',
      label: 'Codex Plugins (Local Manifest Discovery)',
      status: (input.pluginCount || 0) > 0 ? 'available' : 'unsupported',
      detail:
        (input.pluginCount || 0) > 0
          ? `${input.pluginCount} local manifest(s) discovered (not runtime-confirmed). Runtime plugin API support is not yet available for production use.`
          : 'Local manifest discovery only. Runtime plugin API support (plugin/list) is under development and not available for production use.',
      runtimeConfirmed: false,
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
