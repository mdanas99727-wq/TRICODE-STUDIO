import crypto from 'node:crypto';
import path from 'node:path';
import {
  isUncPath,
  isValidLoopbackHost,
  isWindowsReservedName,
} from '../src/lib/security.js';

export { isUncPath, isValidLoopbackHost, isWindowsReservedName };

function normalizeForComparison(p: string): string {
  const isWinPath = /^[a-zA-Z]:[\\/]/.test(p) || p.includes('\\');
  const resolved = path.resolve(p);
  return isWinPath || process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/**
 * Constant-time token comparison safe against differing Buffer byte lengths.
 */
export function timingSafeTokenEqual(presented: string, expected: string): boolean {
  if (!presented || !expected) return false;
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.byteLength !== b.byteLength) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Rejects leading '-' flag injection and shell metacharacters on plugin CLI positional args.
 */
export function isSafePluginArg(rawArg: unknown): boolean {
  const s = String(rawArg ?? '').trim();
  if (!s || s.length > 200) return false;
  if (s.startsWith('-')) return false;
  if (/[\r\n\0"&|<>^%;!`]/.test(s)) return false;
  return true;
}

/**
 * Pure security guard helpers mirrored inside downloadable companion-bridge.mjs
 * and directly covered by unit tests.
 */
export function isPathInsideRoot(workspaceRoot: string, relPath: string): boolean {
  const rawRel = String(relPath || '.');
  if (isUncPath(rawRel) || isWindowsReservedName(rawRel)) return false;
  const root = normalizeForComparison(workspaceRoot);
  const candidate = normalizeForComparison(path.resolve(workspaceRoot, rawRel));
  const sep = root.endsWith(path.sep) ? root : root + path.sep;
  return candidate === root || candidate.startsWith(sep);
}

export function resolveSafeWorkspacePath(workspaceRoot: string, relPath: string): string {
  const rawRel = String(relPath || '.');
  if (isUncPath(rawRel)) {
    throw new Error('Access denied: UNC/device paths are blocked.');
  }
  if (isWindowsReservedName(rawRel)) {
    throw new Error('Access denied: Windows reserved device names are blocked.');
  }
  const root = path.resolve(workspaceRoot);
  const candidate = path.resolve(root, rawRel);
  const rk = normalizeForComparison(root);
  const ck = normalizeForComparison(candidate);
  const sep = rk.endsWith(path.sep) ? rk : rk + path.sep;
  if (ck !== rk && !ck.startsWith(sep)) {
    throw new Error('Access denied: path escapes workspace root.');
  }
  return candidate;
}

export function isLoopbackProxyTarget(rawUrl: string): { allowed: boolean; reason?: string; parsed?: URL } {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { allowed: false, reason: 'Invalid target URL.' };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { allowed: false, reason: 'Only http:// and https:// loopback URLs are allowed.' };
  }
  const host = parsed.hostname.toLowerCase();
  const isLoopback = host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]';
  if (!isLoopback) {
    return {
      allowed: false,
      reason: `Proxy target host "${host}" is blocked. Companion Bridge /proxy strictly allows loopback targets (127.0.0.1 / localhost / ::1).`,
    };
  }
  return { allowed: true, parsed };
}

export function isBlockedSystemRoot(rawPath: string): boolean {
  const raw = String(rawPath || '').trim();
  if (!raw) return true;
  if (isUncPath(raw)) return true;
  const cleaned = raw.replace(/[\\/]+$/, '');
  if (!cleaned) return true;

  // Block bare Windows drive roots (e.g. "C:" or "C:\") and critical OS directories
  if (/^[a-zA-Z]:$/.test(cleaned)) return true;
  const winLower = cleaned.replace(/\//g, '\\').toLowerCase();
  const blockedWinPrefixes = [
    'windows',
    'program files',
    'program files (x86)',
    'system volume information',
    '$recycle.bin',
    'recovery',
    'programdata',
  ];
  const driveMatch = winLower.match(/^[a-z]:\\(.*)$/);
  if (driveMatch) {
    const rest = driveMatch[1];
    if (!rest) return true;
    for (const seg of blockedWinPrefixes) {
      if (rest === seg || rest.startsWith(seg + '\\')) return true;
    }
  }

  // Block critical POSIX system directories
  const posixLower = cleaned.replace(/\\/g, '/').toLowerCase();
  if (posixLower === '/' || posixLower === '') return true;
  const blockedPosix = ['/system', '/etc', '/usr', '/bin', '/sbin', '/proc', '/sys', '/dev', '/boot'];
  for (const b of blockedPosix) {
    if (posixLower === b || posixLower.startsWith(b + '/')) return true;
  }

  return false;
}

export function isPathInsideApprovedRoots(candidatePath: string, approvedRoots: string[]): boolean {
  if (isUncPath(candidatePath) || isWindowsReservedName(candidatePath)) return false;
  const resolvedCandidate = normalizeForComparison(candidatePath);
  for (const r of approvedRoots) {
    const root = normalizeForComparison(r);
    const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
    if (resolvedCandidate === root || resolvedCandidate.startsWith(rootWithSep)) {
      return true;
    }
  }
  return false;
}

export interface ClaudeCliArgsOptions {
  prompt?: string;
  model?: string;
  permissionMode?: string;
  addDirs?: string[];
  allowedTools?: string[];
  disallowedTools?: string[];
  effort?: string;
  continueSession?: boolean;
  resumeSessionId?: string;
  includePartialMessages?: boolean;
  permissionPromptsNone?: boolean;
}

export function buildSafeClaudeCliArgs(promptOrOpts: string | ClaudeCliArgsOptions, model?: string): string[] {
  if (typeof promptOrOpts === 'string') {
    const args = ['-p', String(promptOrOpts || ''), '--output-format', 'stream-json', '--verbose'];
    if (model && model.trim() && model !== 'auto' && !model.includes('placeholder')) {
      args.push('--model', model.trim());
    }
    return args;
  }

  const opts = promptOrOpts;
  const args = ['-p', '--output-format', 'stream-json', '--verbose'];
  if (opts.includePartialMessages !== false) {
    args.push('--include-partial-messages');
  }
  if (opts.permissionMode && ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions'].includes(opts.permissionMode)) {
    args.push('--permission-mode', opts.permissionMode);
  }
  if (Array.isArray(opts.addDirs)) {
    for (const dir of opts.addDirs) {
      const clean = String(dir || '').trim();
      if (clean) args.push('--add-dir', clean);
    }
  }
  if (Array.isArray(opts.allowedTools) && opts.allowedTools.length > 0) {
    const clean = opts.allowedTools.map((t) => String(t).trim()).filter(Boolean);
    if (clean.length > 0) args.push('--allowedTools', clean.join(','));
  }
  if (Array.isArray(opts.disallowedTools) && opts.disallowedTools.length > 0) {
    const clean = opts.disallowedTools.map((t) => String(t).trim()).filter(Boolean);
    if (clean.length > 0) args.push('--disallowedTools', clean.join(','));
  }
  if (opts.model && opts.model.trim() && opts.model !== 'auto' && !opts.model.includes('placeholder') && opts.model !== 'claude-cli') {
    args.push('--model', opts.model.trim());
  }
  if (opts.effort && ['low', 'medium', 'high', 'max'].includes(opts.effort)) {
    args.push('--effort', opts.effort);
  }
  if (opts.resumeSessionId && opts.resumeSessionId.trim()) {
    args.push('--resume', opts.resumeSessionId.trim());
  } else if (opts.continueSession) {
    args.push('--continue');
  }
  if (opts.permissionPromptsNone) {
    args.push('--permission-prompts', 'none');
  }
  return args;
}

export const STRIPPED_UPSTREAM_HEADERS = new Set([
  'cross-origin-resource-policy',
  'content-security-policy',
  'content-security-policy-report-only',
  'cross-origin-opener-policy',
  'cross-origin-embedder-policy',
  'access-control-allow-origin',
  'access-control-allow-credentials',
  'access-control-allow-headers',
  'access-control-allow-methods',
  'content-length',
  'transfer-encoding',
  'connection',
]);
