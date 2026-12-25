export const BRIDGE_VERSION = '3.8.0';

export function generateCompanionBridgeScript(defaultOrigin?: string): string {
  const originHint = defaultOrigin || 'https://your-tricode-studio-url';
  return `#!/usr/bin/env node
/**
 * TriCode Studio — Local Companion Bridge v3 (Zero External Dependencies, Node 20+)
 *
 * Bridges TriCode Studio (cloud preview or local browser) securely to:
 *   - Multi-root approved filesystem (/fs/browse-dirs, /roots, /roots/add, /roots/remove)
 *   - Root-jailed file operations (/fs/list, /fs/read, /fs/write, /fs/edit, /fs/delete, /fs/mkdir, /fs/rename, /fs/move, /fs/stat, /fs/glob, /fs/grep, /fs/search, /fs/watch-poll)
 *   - Local Toolchain Engine (/tools/discover, /tools/exec, /tools/verify-output, /heartbeat, /processes, /processes/cancel)
 *   - Streaming shell (/shell/exec) using PowerShell on Windows 11, bash/sh on POSIX
 *   - Native terminal launcher (/terminal/open) for Windows Terminal (wt.exe) / PowerShell / Explorer reveal
 *   - Loopback-only unbuffered SSE proxy (/proxy) for FreeLLMAPI (127.0.0.1:31415) & Ollama (127.0.0.1:11434)
 *     Strips upstream CORP/CSP/COOP headers and adds CORS + Access-Control-Allow-Private-Network: true
 *   - Official local Claude Code CLI runner (/claude-cli/run) with stdin prompt, --permission-mode, --add-dir,
 *     --allowedTools, --disallowedTools, --resume/--continue, and safe Windows .exe/.cmd handling
 *
 * SECURITY:
 *   - Binds strictly to 127.0.0.1 (never 0.0.0.0).
 *   - Requires Bearer pairing token (--token) on every route except OPTIONS preflight.
 *   - Enforces approved-roots.json (seeded with --cwd) and blocks OS system roots.
 *   - Never logs API keys, Authorization headers, or pairing tokens.
 *
 * Windows 11 PowerShell quickstart (100% backward-compatible flags):
 *   node companion-bridge.mjs --port 4321 --cwd "C:\\TriCodeWorkspace" --token "YOUR_TOKEN" --allowed-origin "${originHint}"
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';

function parseArgs(argv) {
  const args = { port: 4321, cwd: process.cwd(), token: '', allowedOrigin: '' };
  for (let i = 2; i < argv.length; i++) {
    const k = argv[i];
    const v = argv[i + 1];
    if (k === '--port' && v) { args.port = Number(v); i++; }
    else if (k === '--cwd' && v) { args.cwd = path.resolve(v); i++; }
    else if (k === '--token' && v) { args.token = String(v).trim(); i++; }
    else if ((k === '--allowed-origin' || k === '--origin') && v) { args.allowedOrigin = String(v).trim(); i++; }
  }
  return args;
}

const config = parseArgs(process.argv);
if (!config.token) {
  console.error('Error: Missing required --token argument. Copy the pairing command from TriCode Studio Settings.');
  process.exit(1);
}

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WORKSPACE_ROOT = path.resolve(config.cwd);
if (!fs.existsSync(WORKSPACE_ROOT)) {
  fs.mkdirSync(WORKSPACE_ROOT, { recursive: true });
}

const APPROVED_ROOTS_FILE = path.join(SCRIPT_DIR, 'approved-roots.json');
const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'dist-server', '.next', 'build', '.turbo', '.venv', 'venv', '__pycache__', 'site-packages']);
const HEAVY_DIR_NAMES = new Set(['node_modules', '.git', '.venv', 'venv', 'Lib', 'site-packages', '__pycache__', 'dist', 'build', '.next', '.turbo']);
const ALLOWED_PERMISSION_MODES = new Set(['default', 'acceptEdits', 'plan', 'auto', 'dontAsk', 'bypassPermissions']);
const ALLOWED_PLUGIN_ACTIONS = new Set(['list', 'validate', 'enable', 'disable', 'install', 'uninstall', 'update', 'marketplace']);
const ALLOWED_MARKETPLACE_SUBACTIONS = new Set(['list', 'add', 'remove', 'update']);

const WINDOWS_RESERVED_BASENAMES = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);
const BRIDGE_VERSION = '3.8.0';
const BRIDGE_STARTED_AT = Date.now();
const BRIDGE_CAPABILITIES = [
  'fs.v2',
  'fs.stat',
  'fs.search',
  'fs.move',
  'fs.watch-poll',
  'shell.sse',
  'tools.discover',
  'tools.exec',
  'tools.verify-output',
  'processes.cancel',
  'heartbeat',
  'resources',
  'claude-cli',
  'codex.app-server',
  'codex.discover',
  'mcp.stdio',
  'mcp.http',
  'hooks.exec',
  'proxy.loopback',
  'desktop.v1',
  'desktop.uia',
  'desktop.screenshot',
  'desktop.apps',
];
const MAX_JSON_BODY_BYTES = 15 * 1024 * 1024;
const MAX_STREAM_CHUNK_BYTES = 64 * 1024;
const MAX_STDERR_BYTES = 128 * 1024;
const MAX_STDOUT_LINE_BYTES = 2 * 1024 * 1024;

// Global active process registry (tracked for /processes, /processes/cancel, and clean shutdown)
const activeProcesses = new Map();

function killChildTree(child) {
  if (!child || !child.pid) return false;
  try {
    if (process.platform === 'win32') {
      spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' });
    } else {
      child.kill('SIGKILL');
    }
    return true;
  } catch {
    try { child.kill(); } catch {}
    return false;
  }
}

function registerActiveProcess(meta) {
  activeProcesses.set(meta.processId, meta);
  return () => {
    activeProcesses.delete(meta.processId);
  };
}

function cleanupAllActiveProcesses() {
  for (const [, proc] of activeProcesses) {
    try { proc.cancel(); } catch {}
  }
  activeProcesses.clear();
}

function buildSanitizedToolEnv(extraEnv) {
  const clean = {};
  const secretKeyRe = /(TOKEN|SECRET|API[_-]?KEY|PASSWORD|CREDENTIAL|PRIVATE[_-]?KEY|VAULT_MASTER_KEY)/i;
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (secretKeyRe.test(k)) continue;
    clean[k] = v;
  }
  if (extraEnv && typeof extraEnv === 'object') {
    for (const [k, v] of Object.entries(extraEnv)) {
      if (typeof k !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
      if (secretKeyRe.test(k)) continue;
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
        clean[k] = String(v);
      }
    }
  }
  return clean;
}

function resolveExecutableCandidates(toolId, spec, workspaceDir, overridePath) {
  const isWin = process.platform === 'win32';
  const candidates = [];
  const push = (p, source) => {
    const clean = String(p || '').trim();
    if (!clean) return;
    if (!candidates.some((c) => (isWin ? c.path.toLowerCase() === clean.toLowerCase() : c.path === clean))) {
      candidates.push({ path: clean, source });
    }
  };
  if (overridePath) push(overridePath, 'override');

  // Project-local venv / node_modules/.bin
  if (workspaceDir && fs.existsSync(workspaceDir)) {
    if (toolId === 'python') {
      push(path.join(workspaceDir, '.venv', isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python3'), 'project-venv');
      push(path.join(workspaceDir, 'venv', isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python3'), 'project-venv');
    } else if (toolId === 'node' || toolId === 'npm') {
      push(path.join(workspaceDir, 'node_modules', '.bin', isWin ? toolId + '.cmd' : toolId), 'project-local');
    } else {
      push(path.join(workspaceDir, 'node_modules', '.bin', isWin ? toolId + '.cmd' : toolId), 'project-local');
    }
  }

  // Known Windows install locations
  if (isWin) {
    const pf = process.env['ProgramFiles'] || 'C:\\\\Program Files';
    const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\\\Program Files (x86)';
    const localApp = process.env['LOCALAPPDATA'] || '';
    const userProfile = process.env['USERPROFILE'] || '';
    if (toolId === 'blender') {
      const bfDir = path.join(pf, 'Blender Foundation');
      if (fs.existsSync(bfDir)) {
        try {
          const dirs = fs.readdirSync(bfDir).filter((d) => /^Blender/i.test(d)).sort().reverse();
          for (const d of dirs) {
            push(path.join(bfDir, d, 'blender.exe'), 'known-dir');
          }
        } catch {}
      }
      push(path.join(pf, 'Blender Foundation', 'Blender', 'blender.exe'), 'known-dir');
    } else if (toolId === 'ffmpeg' || toolId === 'ffprobe') {
      const exe = toolId + '.exe';
      push('C:\\\\ffmpeg\\\\bin\\\\' + exe, 'known-dir');
      push(path.join(pf, 'ffmpeg', 'bin', exe), 'known-dir');
      if (localApp) push(path.join(localApp, 'Microsoft', 'WinGet', 'Links', exe), 'winget');
      if (userProfile) push(path.join(userProfile, 'scoop', 'shims', exe), 'scoop');
      push('C:\\\\ProgramData\\\\chocolatey\\\\bin\\\\' + exe, 'choco');
    } else if (toolId === 'python') {
      if (localApp) {
        const pyRoot = path.join(localApp, 'Programs', 'Python');
        if (fs.existsSync(pyRoot)) {
          try {
            const dirs = fs.readdirSync(pyRoot).filter((d) => /^Python3/i.test(d)).sort().reverse();
            for (const d of dirs) push(path.join(pyRoot, d, 'python.exe'), 'known-dir');
          } catch {}
        }
      }
      push('C:\\\\Python312\\\\python.exe', 'known-dir');
      push('C:\\\\Python311\\\\python.exe', 'known-dir');
    } else if (toolId === 'node') {
      push(path.join(pf, 'nodejs', 'node.exe'), 'known-dir');
      push(path.join(pf86, 'nodejs', 'node.exe'), 'known-dir');
    } else if (toolId === 'npm') {
      push(path.join(pf, 'nodejs', 'npm.cmd'), 'known-dir');
    } else if (toolId === 'git') {
      push(path.join(pf, 'Git', 'cmd', 'git.exe'), 'known-dir');
      push(path.join(pf, 'Git', 'bin', 'git.exe'), 'known-dir');
    } else if (toolId === 'imagemagick') {
      if (fs.existsSync(pf)) {
        try {
          const dirs = fs.readdirSync(pf).filter((d) => /^ImageMagick/i.test(d)).sort().reverse();
          for (const d of dirs) push(path.join(pf, d, 'magick.exe'), 'known-dir');
        } catch {}
      }
    } else if (toolId === 'powershell') {
      push(path.join(pf, 'PowerShell', '7', 'pwsh.exe'), 'known-dir');
      push('C:\\\\Windows\\\\System32\\\\WindowsPowerShell\\\\v1.0\\\\powershell.exe', 'known-dir');
    } else if (toolId === 'yt-dlp' || toolId === 'whisper') {
      if (localApp) push(path.join(localApp, 'Microsoft', 'WinGet', 'Links', toolId + '.exe'), 'winget');
      if (userProfile) push(path.join(userProfile, 'scoop', 'shims', toolId + '.exe'), 'scoop');
    }
  }

  for (const bin of spec.bins) {
    push(bin, 'path');
  }
  return candidates;
}

function locateOnPath(binName) {
  return new Promise((resolve) => {
    const cmd = process.platform === 'win32' ? 'where.exe' : 'which';
    try {
      execFile(cmd, [binName], { timeout: 2500, windowsHide: true, shell: false }, (err, stdout) => {
        if (err || !stdout) { resolve(''); return; }
        const first = String(stdout).split(/\\r?\\n/).map((l) => l.trim()).find(Boolean) || '';
        resolve(first);
      });
    } catch {
      resolve('');
    }
  });
}

function execProbe(bin, args, timeoutMs) {
  return new Promise((resolve) => {
    try {
      execFile(bin, args, { timeout: timeoutMs || 4000, windowsHide: true, shell: false, env: buildSanitizedToolEnv() }, (err, stdout, stderr) => {
        if (err) {
          resolve({
            ok: false,
            code: err.code,
            stdout: String(stdout || ''),
            stderr: String(stderr || ''),
            error: redactBridgeSecrets(String(err.code || err.message || 'exec failed')).slice(0, 180),
          });
          return;
        }
        resolve({
          ok: true,
          code: 0,
          stdout: String(stdout || ''),
          stderr: String(stderr || ''),
          error: '',
        });
      });
    } catch (e) {
      resolve({ ok: false, code: 'SPAWN_ERR', stdout: '', stderr: '', error: redactBridgeSecrets(String(e)).slice(0, 180) });
    }
  });
}

function parseToolVersion(toolId, rawText) {
  const text = String(rawText || '').trim();
  const firstLine = text.split(/\\r?\\n/).find((l) => l.trim()) || '';
  if (!firstLine) return '';
  const m =
    toolId === 'blender' ? text.match(/Blender\\s+([0-9]+\\.[0-9]+(?:\\.[0-9]+)?)/i) :
    toolId === 'ffmpeg' || toolId === 'ffprobe' ? text.match(/version\\s+([a-zA-Z0-9._-]+)/i) :
    toolId === 'python' ? text.match(/Python\\s+([0-9]+\\.[0-9]+(?:\\.[0-9]+)?)/i) :
    toolId === 'node' ? text.match(/v?([0-9]+\\.[0-9]+\\.[0-9]+)/i) :
    toolId === 'npm' ? text.match(/^\\s*([0-9]+\\.[0-9]+\\.[0-9]+)/m) :
    toolId === 'git' ? text.match(/git version\\s+([0-9]+\\.[0-9]+(?:\\.[0-9]+)?)/i) :
    toolId === 'imagemagick' ? text.match(/ImageMagick\\s+([0-9]+\\.[0-9]+(?:\\.[0-9]+(?:-[0-9]+)?)?)/i) :
    toolId === 'powershell' ? text.match(/([0-9]+\\.[0-9]+(?:\\.[0-9]+)?)/) :
    text.match(/([0-9]+\\.[0-9]+(?:\\.[0-9]+)?)/);
  return m ? m[1] : firstLine.slice(0, 64);
}

function discoverPythonVenvs(workspaceDir) {
  const found = [];
  if (!workspaceDir || !fs.existsSync(workspaceDir)) return found;
  const isWin = process.platform === 'win32';
  for (const name of ['.venv', 'venv', 'env']) {
    const dir = path.join(workspaceDir, name);
    const exe = path.join(dir, isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python3');
    const altExe = path.join(dir, isWin ? 'Scripts' : 'bin', 'python');
    const chosen = fs.existsSync(exe) ? exe : (fs.existsSync(altExe) ? altExe : '');
    if (chosen) {
      found.push({ name, path: dir, executablePath: chosen, active: true });
    }
  }
  return found;
}

function probeBlenderCapabilities(blenderBin) {
  return new Promise((resolve) => {
    const expr = 'import bpy, json; prefs = bpy.context.preferences.addons.get("cycles"); dev = [];\\ntry:\\n  cp = prefs.preferences if prefs else None\\n  if cp:\\n    cp.get_devices()\\n    dev = [d.name + ":" + d.type for d in getattr(cp, "devices", [])]\\nexcept Exception:\\n  pass\\nprint("TRICODE_CAP:" + json.dumps({"engine": bpy.context.scene.render.engine, "version": bpy.app.version_string, "devices": dev}))';
    execFile(blenderBin, ['--background', '--factory-startup', '--python-expr', expr], { timeout: 9000, windowsHide: true, shell: false, env: buildSanitizedToolEnv() }, (err, stdout) => {
      if (err) {
        resolve({ cpuAvailable: true, cudaDetected: false, optixDetected: false, devices: [], note: 'Probe skipped or timed out; default CPU rendering assumed safe.' });
        return;
      }
      const line = String(stdout || '').split(/\\r?\\n/).find((l) => l.includes('TRICODE_CAP:'));
      if (!line) {
        resolve({ cpuAvailable: true, cudaDetected: false, optixDetected: false, devices: [], note: 'Default CPU fallback (no GPU capability line returned).' });
        return;
      }
      try {
        const parsed = JSON.parse(line.slice(line.indexOf('TRICODE_CAP:') + 12));
        const devs = Array.isArray(parsed.devices) ? parsed.devices.map(String) : [];
        resolve({
          cpuAvailable: true,
          cudaDetected: devs.some((d) => d.toUpperCase().includes('CUDA')),
          optixDetected: devs.some((d) => d.toUpperCase().includes('OPTIX')),
          devices: devs.slice(0, 8),
          defaultEngine: String(parsed.engine || 'CYCLES'),
        });
      } catch {
        resolve({ cpuAvailable: true, cudaDetected: false, optixDetected: false, devices: [] });
      }
    });
  });
}

function collectWatchSnapshot(rootDir, maxFiles) {
  const snap = {};
  let count = 0;
  const walk = (dir, depth) => {
    if (depth > 4 || count >= maxFiles) return;
    let items;
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      if (count >= maxFiles) return;
      if (IGNORED_DIRS.has(item.name)) continue;
      const full = path.join(dir, item.name);
      if (item.isDirectory()) {
        walk(full, depth + 1);
      } else if (item.isFile()) {
        try {
          const st = fs.statSync(full);
          const rel = path.relative(rootDir, full).replace(/\\\\/g, '/');
          snap[rel] = Math.round(st.mtimeMs) + ':' + st.size;
          count++;
        } catch {}
      }
    }
  };
  walk(rootDir, 0);
  return { snapshot: snap, totalFiles: count };
}

function redactBridgeSecrets(input) {
  return String(input ?? '')
    .replace(/AIza[a-zA-Z0-9\\-_]{16,}/g, 'AIza[REDACTED]')
    .replace(/freellmapi-[a-zA-Z0-9\\-_]{8,}/gi, 'freellmapi-[REDACTED]')
    .replace(/sk-ant-[a-zA-Z0-9\\-_]{12,}/gi, 'sk-ant-[REDACTED]')
    .replace(/sk-[a-zA-Z0-9\\-_]{16,}/g, 'sk-[REDACTED]')
    .replace(/Bearer\\s+[a-zA-Z0-9\\-_.=:+/]{8,}/gi, 'Bearer [REDACTED]')
    .replace(/((?:x-gemini-api-key|x-api-key|authorization|cookie)["']?\\s*[:=]\\s*["']?)[^\\s"',;}\\]]+/gi, '$1[REDACTED]')
    .replace(/([?&](?:key|api_key|apikey|token|access_token|auth|secret)=)[^&#\\s"'<>]+/gi, '$1[REDACTED]');
}

function isUncPath(rawPath) {
  const s = String(rawPath || '').trim();
  return /^(\\\\\\\\|\\/\\/)/.test(s) || /^\\\\\\\\[?.]\\\\/.test(s);
}

function isWindowsReservedName(rawPath) {
  const s = String(rawPath || '').trim();
  if (!s) return false;
  const segments = s.split(/[\\\\/]+/).filter(Boolean);
  for (const seg of segments) {
    const normalized = seg.replace(/[. ]+$/, '');
    if (!normalized || /^[a-zA-Z]:$/.test(normalized)) continue;
    const dotIdx = normalized.indexOf('.');
    const stem = (dotIdx >= 0 ? normalized.slice(0, dotIdx) : normalized).toLowerCase();
    if (WINDOWS_RESERVED_BASENAMES.has(stem)) return true;
  }
  return false;
}

function isValidLoopbackHost(hostHeader, expectedPort) {
  const raw = String(hostHeader || '').trim().toLowerCase();
  if (!raw) return false;
  let hostname = '';
  let portStr = '';
  if (raw.startsWith('[')) {
    const closeIdx = raw.indexOf(']');
    if (closeIdx < 0) return false;
    hostname = raw.slice(0, closeIdx + 1);
    const rest = raw.slice(closeIdx + 1);
    if (rest) {
      if (!rest.startsWith(':')) return false;
      portStr = rest.slice(1);
    }
  } else {
    const colonIdx = raw.lastIndexOf(':');
    if (colonIdx >= 0) {
      hostname = raw.slice(0, colonIdx);
      portStr = raw.slice(colonIdx + 1);
    } else {
      hostname = raw;
    }
  }
  if (hostname !== '127.0.0.1' && hostname !== 'localhost' && hostname !== '[::1]') return false;
  if (portStr) {
    if (!/^\\d+$/.test(portStr)) return false;
    const p = Number(portStr);
    if (p < 1 || p > 65535 || (expectedPort && p !== expectedPort)) return false;
  }
  return true;
}

function isBlockedSystemRoot(rawPath) {
  const raw = String(rawPath || '').trim();
  if (!raw || isUncPath(raw)) return true;
  const cleaned = raw.replace(/[\\\\/]+$/, '');
  if (!cleaned) return true;
  if (/^[a-zA-Z]:$/.test(cleaned)) return true;

  const winLower = cleaned.replace(/\\//g, '\\\\').toLowerCase();
  const blockedWin = [
    'windows',
    'program files',
    'program files (x86)',
    'system volume information',
    '$recycle.bin',
    'recovery',
    'programdata',
  ];
  const driveMatch = winLower.match(/^[a-z]:\\\\(.*)$/);
  if (driveMatch) {
    const rest = driveMatch[1];
    if (!rest) return true;
    for (const seg of blockedWin) {
      if (rest === seg || rest.startsWith(seg + '\\\\')) return true;
    }
  }

  const posixLower = cleaned.replace(/\\\\/g, '/').toLowerCase();
  if (posixLower === '/' || posixLower === '') return true;
  const blockedPosix = ['/system', '/etc', '/usr', '/bin', '/sbin', '/proc', '/sys', '/dev', '/boot'];
  for (const b of blockedPosix) {
    if (posixLower === b || posixLower.startsWith(b + '/')) return true;
  }
  return false;
}

function normalizeRootKey(p) {
  const resolved = path.resolve(String(p || ''));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function loadApprovedRoots() {
  const defaults = [WORKSPACE_ROOT];
  try {
    if (fs.existsSync(APPROVED_ROOTS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(APPROVED_ROOTS_FILE, 'utf8'));
      const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.roots) ? parsed.roots : [];
      const seen = new Set();
      const out = [];
      for (const item of [...defaults, ...arr]) {
        if (typeof item !== 'string' || !item.trim()) continue;
        const resolved = path.resolve(item.trim());
        const key = normalizeRootKey(resolved);
        if (!seen.has(key) && (!isBlockedSystemRoot(resolved) || key === normalizeRootKey(WORKSPACE_ROOT))) {
          seen.add(key);
          out.push(resolved);
        }
      }
      return out;
    }
  } catch { /* fall back to default */ }
  saveApprovedRoots(defaults);
  return defaults;
}

function saveApprovedRoots(roots) {
  try {
    fs.writeFileSync(APPROVED_ROOTS_FILE, JSON.stringify({ roots, updatedAt: new Date().toISOString() }, null, 2), 'utf8');
  } catch (err) {
    console.error('Warning: failed to persist approved-roots.json:', err instanceof Error ? err.message : String(err));
  }
}

let APPROVED_ROOTS = loadApprovedRoots();

function normalizePathKeyCrossPlatform(p) {
  const s = String(p || '');
  const isWin = /^[a-zA-Z]:[\\\\/]/.test(s) || s.includes('\\\\');
  const resolved = path.resolve(s);
  return isWin || process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

function realpathOrNearestAncestor(p) {
  const resolved = path.resolve(String(p || ''));
  const trailing = [];
  let cur = resolved;
  while (true) {
    if (fs.existsSync(cur)) {
      const base = fs.realpathSync.native ? fs.realpathSync.native(cur) : fs.realpathSync(cur);
      return trailing.length > 0 ? path.join(base, ...trailing.reverse()) : base;
    }
    const parent = path.dirname(cur);
    if (parent === cur) return resolved;
    trailing.push(path.basename(cur));
    cur = parent;
  }
}

function findApprovedRoot(rawRoot) {
  const input = !rawRoot || !String(rawRoot).trim() ? WORKSPACE_ROOT : String(rawRoot);
  if (input.includes('\\0')) {
    const denied = new Error('Access denied: invalid path.');
    denied.statusCode = 403;
    throw denied;
  }
  const trimmed = input.trim();
  if (isUncPath(trimmed)) {
    const denied = new Error('Access denied: UNC/device paths are blocked.');
    denied.statusCode = 403;
    throw denied;
  }
  if (isWindowsReservedName(trimmed)) {
    const denied = new Error('Access denied: Windows reserved device names are blocked.');
    denied.statusCode = 403;
    throw denied;
  }
  if (isBlockedSystemRoot(trimmed)) {
    const denied = new Error('Access denied: critical OS/system directories are blocked.');
    denied.statusCode = 403;
    throw denied;
  }

  const candidateLex = path.resolve(trimmed);
  const candidateReal = realpathOrNearestAncestor(candidateLex);
  if (isUncPath(candidateReal) || isWindowsReservedName(candidateReal) || isBlockedSystemRoot(candidateReal)) {
    const denied = new Error('Access denied: resolved workspace path targets a blocked system location.');
    denied.statusCode = 403;
    throw denied;
  }

  const candLexKey = normalizePathKeyCrossPlatform(candidateLex);
  const candRealKey = normalizePathKeyCrossPlatform(candidateReal);

  for (const r of APPROVED_ROOTS) {
    const rootLex = path.resolve(String(r || ''));
    const rootReal = realpathOrNearestAncestor(rootLex);
    if (isBlockedSystemRoot(rootReal)) continue;

    const rLexKey = normalizePathKeyCrossPlatform(rootLex);
    const rLexSep = rLexKey.endsWith(path.sep) ? rLexKey : rLexKey + path.sep;
    const insideLex = candLexKey === rLexKey || candLexKey.startsWith(rLexSep);

    const rRealKey = normalizePathKeyCrossPlatform(rootReal);
    const rRealSep = rRealKey.endsWith(path.sep) ? rRealKey : rRealKey + path.sep;
    const insideReal = candRealKey === rRealKey || candRealKey.startsWith(rRealSep);

    if (insideReal) {
      return candidateReal;
    }
    if (insideLex && !insideReal) {
      const denied = new Error('Access denied: symlink target escapes approved roots.');
      denied.statusCode = 403;
      throw denied;
    }
  }

  const denied = new Error('Access denied: folder is not in approved-roots.json. Approve it in the Local Folder picker first.');
  denied.statusCode = 403;
  throw denied;
}

function safeResolveInRoot(rootDir, relPath) {
  const root = path.resolve(rootDir || WORKSPACE_ROOT);
  const input = String(relPath || '.');
  if (isUncPath(input)) {
    const denied = new Error('Access denied: UNC/device paths are blocked.');
    denied.statusCode = 403;
    throw denied;
  }
  if (isWindowsReservedName(input)) {
    const denied = new Error('Access denied: Windows reserved device names are blocked.');
    denied.statusCode = 403;
    throw denied;
  }
  const normalizedInput = path.isAbsolute(input) ? input : input.replace(/^[\\\\/]+/, '');
  const candidate = path.isAbsolute(normalizedInput)
    ? path.resolve(normalizedInput)
    : path.resolve(root, normalizedInput || '.');
  const rk = normalizeRootKey(root);
  const ck = normalizeRootKey(candidate);
  const rootWithSep = rk.endsWith(path.sep) ? rk : rk + path.sep;
  if (ck !== rk && !ck.startsWith(rootWithSep)) {
    const denied = new Error('Access denied: path escapes approved root.');
    denied.statusCode = 403;
    throw denied;
  }
  // Defend against symlink / junction escapes using realpath on root and target (or nearest existing ancestor)
  const realRoot = normalizeRootKey(realpathOrNearestAncestor(root));
  const realCand = normalizeRootKey(realpathOrNearestAncestor(candidate));
  const realRootWithSep = realRoot.endsWith(path.sep) ? realRoot : realRoot + path.sep;
  if (realCand !== realRoot && !realCand.startsWith(realRootWithSep)) {
    const denied = new Error('Access denied: symlink target escapes approved root.');
    denied.statusCode = 403;
    throw denied;
  }
  return candidate;
}

function listDrivesOrDirs(rawPath) {
  const trimmed = String(rawPath || '').trim();
  if (!trimmed) {
    if (process.platform === 'win32') {
      const drives = [];
      for (let code = 65; code <= 90; code++) {
        const letter = String.fromCharCode(code) + ':\\\\';
        try {
          if (fs.existsSync(letter)) {
            drives.push({ name: letter, path: letter, isDrive: true, blocked: false });
          }
        } catch { /* ignore inaccessible drive */ }
      }
      return {
        currentPath: '',
        parentPath: '',
        defaultCwd: WORKSPACE_ROOT,
        approvedRoots: APPROVED_ROOTS,
        entries: drives,
      };
    }
    const home = os.homedir();
    return listDrivesOrDirs(home);
  }

  const resolved = path.resolve(trimmed);
  if (!fs.existsSync(resolved)) {
    throw new Error('Directory does not exist: ' + resolved);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isDirectory()) {
    throw new Error('Path is not a directory: ' + resolved);
  }

  const entries = [];
  let dirents = [];
  try {
    dirents = fs.readdirSync(resolved, { withFileTypes: true });
  } catch (err) {
    throw new Error('Cannot read directory: ' + (err instanceof Error ? err.message : String(err)));
  }

  for (const d of dirents) {
    if (!d.isDirectory()) continue;
    if (d.name === '$RECYCLE.BIN' || d.name === 'System Volume Information') continue;
    const full = path.join(resolved, d.name);
    entries.push({
      name: d.name,
      path: full,
      isDrive: false,
      blocked: isBlockedSystemRoot(full),
    });
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));

  const parsed = path.parse(resolved);
  const atRoot = parsed.root === resolved;
  const parentPath = atRoot ? (process.platform === 'win32' ? '' : resolved) : path.dirname(resolved);

  return {
    currentPath: resolved,
    parentPath,
    defaultCwd: WORKSPACE_ROOT,
    approvedRoots: APPROVED_ROOTS,
    entries: entries.slice(0, 200),
  };
}

function isLoopbackProxyTarget(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const h = parsed.hostname.toLowerCase();
    return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
  } catch {
    return false;
  }
}

function isOriginAllowed(reqOrigin) {
  if (!reqOrigin) return false;
  const cleanReq = String(reqOrigin).trim().replace(/\\/+$/, '');
  const cleanAllowed = String(config.allowedOrigin || '').trim().replace(/\\/+$/, '');
  if (cleanAllowed && cleanReq === cleanAllowed) return true;
  if (/^https?:\\/\\/(localhost|127\\.0\\.0\\.1)(:\\d+)?$/i.test(cleanReq)) return true;
  return false;
}

function setCorsHeaders(req, res) {
  const reqOrigin = req.headers.origin || '';
  if (reqOrigin && isOriginAllowed(reqOrigin)) {
    res.setHeader('Access-Control-Allow-Origin', reqOrigin);
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Api-Key, Anthropic-Version');
  res.setHeader('Access-Control-Allow-Private-Network', 'true');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Vary', 'Origin');
}

function isAuthorized(req) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) return false;
  const presented = auth.slice(7).trim();
  if (!presented || !config.token) return false;
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(config.token, 'utf8');
  if (a.byteLength !== b.byteLength) return false;
  return crypto.timingSafeEqual(a, b);
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let totalBytes = 0;
    let settled = false;
    req.on('data', (chunk) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.byteLength;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        settled = true;
        const err = new Error('Payload too large (max 15 MB).');
        err.statusCode = 413;
        reject(err);
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch {
        const err = new Error('Invalid JSON body');
        err.statusCode = 400;
        reject(err);
      }
    });
    req.on('error', (e) => {
      if (!settled) {
        settled = true;
        reject(e);
      }
    });
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

function walkFiles(rootDir, dir = rootDir, acc = [], depth = 0, limit = 800, includeHeavy = false) {
  if (depth > 8 || acc.length >= limit) return acc;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return acc; }
  for (const entry of entries) {
    if (!includeHeavy && IGNORED_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    const rel = path.relative(rootDir, full).replace(/\\\\/g, '/');
    if (entry.isDirectory()) walkFiles(rootDir, full, acc, depth + 1, limit, includeHeavy);
    else acc.push(rel);
    if (acc.length >= limit) break;
  }
  return acc;
}

function walkTreeNodes(rootDir, dir = rootDir, depth = 0, state = { count: 0, limit: 1200 }, includeHeavy = false) {
  if (depth > 6 || state.count >= state.limit) return [];
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
  entries.sort((a, b) => {
    const ad = a.isDirectory() ? 0 : 1;
    const bd = b.isDirectory() ? 0 : 1;
    if (ad !== bd) return ad - bd;
    return a.name.localeCompare(b.name);
  });
  const nodes = [];
  for (const entry of entries) {
    if (state.count >= state.limit) break;
    const full = path.join(dir, entry.name);
    const rel = path.relative(rootDir, full).replace(/\\\\/g, '/');
    if (entry.isDirectory()) {
      state.count++;
      const isHeavy = HEAVY_DIR_NAMES.has(entry.name);
      const children =
        !isHeavy || includeHeavy
          ? walkTreeNodes(rootDir, full, depth + 1, state, includeHeavy)
          : [];
      nodes.push({ name: entry.name, path: rel, type: 'dir', children });
    } else {
      state.count++;
      let size = undefined;
      try { size = fs.statSync(full).size; } catch { /* ignore */ }
      nodes.push({ name: entry.name, path: rel, type: 'file', size });
    }
  }
  return nodes;
}

function parseFrontmatter(content) {
  const text = String(content || '');
  const m = text.match(/^---\\r?\\n([\\s\\S]*?)\\r?\\n---/);
  const frontmatter = {};
  if (!m) return { frontmatter, body: text };
  for (const line of m[1].split(/\\r?\\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim().replace(/^["']|["']$/g, '');
      if (k) frontmatter[k] = v;
    }
  }
  return { frontmatter, body: text.slice(m[0].length).trim() };
}

function isSensitiveKeyName(k) {
  return /(token|secret|key|password|auth|credential|cookie|bearer)/i.test(String(k || ''));
}

function extractHooksFromSettings(settingsObj, scope, sourcePath, pluginName) {
  const hooks = [];
  const rawHooks = settingsObj && typeof settingsObj.hooks === 'object' ? settingsObj.hooks : null;
  if (!rawHooks) return hooks;
  for (const [eventName, entries] of Object.entries(rawHooks)) {
    if (!Array.isArray(entries)) continue;
    for (const entry of entries) {
      const matcher = entry && typeof entry.matcher === 'string' ? entry.matcher : undefined;
      const innerList = Array.isArray(entry?.hooks) ? entry.hooks : (entry?.command ? [entry] : []);
      for (const h of innerList) {
        if (!h || typeof h !== 'object') continue;
        const cmd = typeof h.command === 'string' ? h.command : (typeof h.url === 'string' ? h.url : '');
        if (!cmd) continue;
        hooks.push({
          event: eventName,
          matcher,
          command: redactBridgeSecrets(cmd),
          scope,
          sourcePath,
          ...(pluginName ? { pluginName } : {}),
        });
      }
    }
  }
  return hooks;
}

function scanMarkdownDir(baseDir, scope, kind, pluginName) {
  const out = [];
  if (!fs.existsSync(baseDir)) return out;
  const walk = (d, depth = 0) => {
    if (depth > 5) return;
    let items = [];
    try { items = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      const full = path.join(d, item.name);
      if (item.isDirectory()) {
        if (kind === 'skill') {
          const skillFile = path.join(full, 'SKILL.md');
          if (fs.existsSync(skillFile)) {
            try {
              const raw = fs.readFileSync(skillFile, 'utf8');
              const { frontmatter } = parseFrontmatter(raw);
              out.push({
                name: frontmatter.name || item.name,
                description: frontmatter.description || '',
                scope,
                path: full,
                filePath: skillFile,
                ...(pluginName ? { pluginName } : {}),
                frontmatter,
              });
            } catch { /* ignore unreadable skill */ }
          }
          // Always recurse so nested SKILL.md files in the same directory tree are discovered
          walk(full, depth + 1);
        } else {
          walk(full, depth + 1);
        }
      } else if (item.isFile() && item.name.toLowerCase().endsWith('.md')) {
        if (kind === 'skill') continue;
        try {
          const raw = fs.readFileSync(full, 'utf8');
          const { frontmatter } = parseFrontmatter(raw);
          const baseName = item.name.replace(/\\.md$/i, '');
          out.push({
            name: frontmatter.name || baseName,
            description: frontmatter.description || '',
            scope,
            path: full,
            ...(frontmatter.tools ? { tools: frontmatter.tools } : {}),
            ...(frontmatter.model ? { model: frontmatter.model } : {}),
            ...(pluginName ? { pluginName } : {}),
          });
        } catch { /* ignore */ }
      }
    }
  };
  walk(baseDir);
  return out;
}

function collectRedactedEnvKeys(obj, acc) {
  if (!obj || typeof obj !== 'object') return;
  if (obj.env && typeof obj.env === 'object') {
    for (const k of Object.keys(obj.env)) acc.add(k);
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'env') continue;
    if (isSensitiveKeyName(k) && (typeof v === 'string' || typeof v === 'number')) {
      acc.add(k);
    } else if (v && typeof v === 'object' && !Array.isArray(v)) {
      collectRedactedEnvKeys(v, acc);
    }
  }
}

async function scanClaudeExtensions(rootDir, customConfigDir) {
  const userBase = customConfigDir ? path.resolve(customConfigDir) : path.join(os.homedir(), '.claude');
  const projectBase = path.join(rootDir, '.claude');
  const redactedKeys = new Set();

  const skills = [
    ...scanMarkdownDir(path.join(projectBase, 'skills'), 'project', 'skill'),
    ...scanMarkdownDir(path.join(userBase, 'skills'), 'user', 'skill'),
  ];
  const agents = [
    ...scanMarkdownDir(path.join(projectBase, 'agents'), 'project', 'agent'),
    ...scanMarkdownDir(path.join(userBase, 'agents'), 'user', 'agent'),
  ];
  const commands = [
    ...scanMarkdownDir(path.join(projectBase, 'commands'), 'project', 'command'),
    ...scanMarkdownDir(path.join(userBase, 'commands'), 'user', 'command'),
  ];
  const rules = [];
  const rootClaudeMd = path.join(rootDir, 'CLAUDE.md');
  if (fs.existsSync(rootClaudeMd)) {
    rules.push({ name: 'CLAUDE.md', scope: 'project', path: rootClaudeMd, kind: 'claude-md' });
  }
  const projectClaudeMd = path.join(projectBase, 'CLAUDE.md');
  if (fs.existsSync(projectClaudeMd)) {
    rules.push({ name: '.claude/CLAUDE.md', scope: 'project', path: projectClaudeMd, kind: 'claude-md' });
  }
  const userClaudeMd = path.join(userBase, 'CLAUDE.md');
  if (fs.existsSync(userClaudeMd)) {
    rules.push({ name: '~/.claude/CLAUDE.md', scope: 'user', path: userClaudeMd, kind: 'claude-md' });
  }
  for (const r of scanMarkdownDir(path.join(projectBase, 'rules'), 'project', 'rule')) {
    rules.push({ name: r.name, scope: 'project', path: r.path, kind: 'rule' });
  }
  for (const r of scanMarkdownDir(path.join(userBase, 'rules'), 'user', 'rule')) {
    rules.push({ name: r.name, scope: 'user', path: r.path, kind: 'rule' });
  }

  const hooks = [];
  const mcpServers = [];
  const readJsonSafe = (p) => {
    try {
      if (!fs.existsSync(p)) return null;
      return JSON.parse(fs.readFileSync(p, 'utf8'));
    } catch { return null; }
  };

  const userSettingsPath = path.join(userBase, 'settings.json');
  const projectSettingsPath = path.join(projectBase, 'settings.json');
  const localSettingsPath = path.join(projectBase, 'settings.local.json');

  const userSettings = readJsonSafe(userSettingsPath);
  const projectSettings = readJsonSafe(projectSettingsPath);
  const localSettings = readJsonSafe(localSettingsPath);

  if (userSettings) {
    collectRedactedEnvKeys(userSettings, redactedKeys);
    hooks.push(...extractHooksFromSettings(userSettings, 'user', userSettingsPath));
  }
  if (projectSettings) {
    collectRedactedEnvKeys(projectSettings, redactedKeys);
    hooks.push(...extractHooksFromSettings(projectSettings, 'project', projectSettingsPath));
  }
  if (localSettings) {
    collectRedactedEnvKeys(localSettings, redactedKeys);
    hooks.push(...extractHooksFromSettings(localSettings, 'local', localSettingsPath));
  }

  const mcpFiles = [
    { file: path.join(rootDir, '.mcp.json'), label: '.mcp.json' },
    { file: path.join(projectBase, '.mcp.json'), label: '.claude/.mcp.json' },
  ];
  for (const mf of mcpFiles) {
    const parsed = readJsonSafe(mf.file);
    const map = parsed?.mcpServers || {};
    if (map && typeof map === 'object') {
      for (const [name, cfg] of Object.entries(map)) {
        if (!cfg || typeof cfg !== 'object') continue;
        const envRedacted = cfg.env && typeof cfg.env === 'object' ? Object.keys(cfg.env) : [];
        envRedacted.forEach((k) => redactedKeys.add(k));
        mcpServers.push({
          name,
          transport: typeof cfg.url === 'string' ? (cfg.type || 'http') : 'stdio',
          commandOrUrl: typeof cfg.url === 'string' ? cfg.url : [cfg.command, ...(Array.isArray(cfg.args) ? cfg.args : [])].filter(Boolean).join(' '),
          source: mf.label,
          ...(envRedacted.length ? { envRedacted } : {}),
        });
      }
    }
  }

  // Plugins from local .claude/plugins & CLI 'claude plugin list --json'
  const plugins = [];
  const seenPlugins = new Set();
  const scanPluginDir = (dir, scope) => {
    if (!fs.existsSync(dir)) return;
    let items = [];
    try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const item of items) {
      if (!item.isDirectory()) continue;
      const pDir = path.join(dir, item.name);
      const manifest = readJsonSafe(path.join(pDir, '.claude-plugin', 'plugin.json')) || readJsonSafe(path.join(pDir, 'plugin.json'));
      const pName = manifest?.name || item.name;
      const pId = pName + '@' + scope;
      if (!seenPlugins.has(pId)) {
        seenPlugins.add(pId);
        plugins.push({
          id: pId,
          name: pName,
          version: manifest?.version,
          description: manifest?.description,
          enabled: true,
          scope,
          path: pDir,
          hasSkills: fs.existsSync(path.join(pDir, 'skills')),
          hasAgents: fs.existsSync(path.join(pDir, 'agents')),
          hasHooks: fs.existsSync(path.join(pDir, 'hooks', 'hooks.json')),
        });
      }
      skills.push(...scanMarkdownDir(path.join(pDir, 'skills'), 'plugin', 'skill', pName));
      agents.push(...scanMarkdownDir(path.join(pDir, 'agents'), 'plugin', 'agent', pName));
      const pHooks = readJsonSafe(path.join(pDir, 'hooks', 'hooks.json'));
      if (pHooks) {
        hooks.push(...extractHooksFromSettings(pHooks, 'plugin', path.join(pDir, 'hooks', 'hooks.json'), pName));
      }
    }
  };
  scanPluginDir(path.join(projectBase, 'plugins'), 'project');
  scanPluginDir(path.join(userBase, 'plugins'), 'user');

  try {
    const cliPlugins = await runFixedClaudeSubcommand(['plugin', 'list', '--json'], customConfigDir, 4500);
    if (cliPlugins.ok && cliPlugins.stdout) {
      const parsed = JSON.parse(cliPlugins.stdout);
      const list = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.plugins) ? parsed.plugins : [];
      for (const p of list) {
        const id = String(p.id || p.name || '');
        if (!id || seenPlugins.has(id)) continue;
        seenPlugins.add(id);
        plugins.push({
          id,
          name: String(p.name || id),
          version: p.version ? String(p.version) : undefined,
          description: p.description ? String(p.description) : undefined,
          enabled: p.enabled !== false,
          scope: p.scope ? String(p.scope) : undefined,
          path: p.installPath || p.path ? String(p.installPath || p.path) : undefined,
          marketplace: p.marketplace ? String(p.marketplace) : undefined,
        });
      }
    }
  } catch { /* claude CLI missing or old version */ }

  return {
    root: rootDir,
    skills,
    agents,
    commands,
    rules,
    hooks,
    plugins,
    mcpServers,
    redactedEnvKeys: Array.from(redactedKeys).sort(),
    settingsSources: {
      userSettingsExists: Boolean(userSettings),
      projectSettingsExists: Boolean(projectSettings),
      localSettingsExists: Boolean(localSettings),
    },
  };
}

function globToRegex(pattern) {
  const escaped = String(pattern || '**/*')
    .replace(/[.+^$\{}()|[\\]\\\\]/g, '\\\\$&')
    .replace(/\\*\\*/g, '___GLOBSTAR___')
    .replace(/\\*/g, '[^/]*')
    .replace(/\\?/g, '.')
    .replace(/___GLOBSTAR___/g, '.*');
  return new RegExp('^' + escaped + '$', 'i');
}

function readClaudeSettingsMeta(customConfigDir) {
  const baseDir = customConfigDir ? path.resolve(customConfigDir) : path.join(os.homedir(), '.claude');
  const settingsPath = path.join(baseDir, 'settings.json');
  try {
    if (!fs.existsSync(settingsPath)) return { usesCustomBaseUrl: false, baseOrigin: '' };
    const parsed = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    const rawBase = parsed?.env?.ANTHROPIC_BASE_URL || parsed?.ANTHROPIC_BASE_URL || '';
    if (!rawBase || typeof rawBase !== 'string') return { usesCustomBaseUrl: false, baseOrigin: '' };
    try {
      const u = new URL(rawBase);
      return { usesCustomBaseUrl: true, baseOrigin: u.origin };
    } catch {
      return { usesCustomBaseUrl: true, baseOrigin: '' };
    }
  } catch {
    return { usesCustomBaseUrl: false, baseOrigin: '' };
  }
}

function isCmdOrBatShim(binPath) {
  return /\\.(cmd|bat)$/i.test(String(binPath || '').trim());
}

function isSafeShellPath(p) {
  const s = String(p || '').trim();
  return s.length > 0 && !/[\\r\\n"&|<>^%;!\`]/.test(s);
}

function quoteWinCmdArg(arg) {
  const s = String(arg || '');
  if (!s) return '""';
  if (/[\\s"&|<>^%!]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function resolveWindowsShellBin() {
  if (process.platform !== 'win32') return '/bin/sh';
  const sysRoot = process.env.SystemRoot || process.env.WINDIR || 'C:\\\\Windows';
  const fullPs = path.join(sysRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  try {
    if (fs.existsSync(fullPs)) return fullPs;
  } catch { /* fall back to PATH lookup */ }
  return 'powershell.exe';
}

function selectPreferredClaudeCandidate(lines) {
  const cleaned = lines
    .map((line) => String(line || '').trim())
    .filter((line) => line.length > 0);
  if (cleaned.length === 0) return null;
  // Prefer native .exe over .cmd/.bat shims (avoids cmd.exe and Node CVE-2024-27980 EINVAL)
  const exe = cleaned.find((line) => /\\.exe$/i.test(line));
  if (exe) return { bin: exe, isShim: false, useShell: false, resolved: true };
  const shim = cleaned.find((line) => isCmdOrBatShim(line));
  if (shim) return { bin: shim, isShim: true, useShell: true, resolved: true };
  const first = cleaned[0];
  const needsShell = isCmdOrBatShim(first);
  return { bin: first, isShim: needsShell, useShell: needsShell, resolved: true };
}

function resolveClaudeExecutable() {
  return new Promise((resolve) => {
    if (process.platform !== 'win32') {
      resolve({ bin: 'claude', isShim: false, useShell: false, resolved: true });
      return;
    }
    try {
      execFile('where.exe', ['claude'], { timeout: 3000, windowsHide: true }, (err, stdout) => {
        if (!err && stdout) {
          const picked = selectPreferredClaudeCandidate(String(stdout).split(/\\r?\\n/));
          if (picked) {
            resolve(picked);
            return;
          }
        }
        // Bare 'claude' fallback on Windows requires shell: true on Node 20.12+/22+/24+
        resolve({ bin: 'claude', isShim: true, useShell: true, resolved: false });
      });
    } catch {
      resolve({ bin: 'claude', isShim: true, useShell: true, resolved: false });
    }
  });
}

function runFixedClaudeSubcommand(subArgs, customConfigDir, timeoutMs = 4000) {
  return new Promise((resolve) => {
    resolveClaudeExecutable()
      .then((target) => {
        const isWin = process.platform === 'win32';
        const useShell = Boolean(isWin && (target.useShell || target.isShim || target.bin === 'claude'));
        const env = { ...process.env };
        if (customConfigDir && String(customConfigDir).trim()) {
          env.CLAUDE_CONFIG_DIR = path.resolve(String(customConfigDir).trim());
        }
        const opts = { timeout: timeoutMs, windowsHide: true, shell: useShell, env };
        let runBin = target.bin;
        let runArgs = subArgs;
        if (useShell && isWin) {
          if (!isSafeShellPath(target.bin)) {
            resolve({ ok: false, stdout: '', error: 'Unsafe characters in claude executable path.' });
            return;
          }
          runBin = [quoteWinCmdArg(target.bin), ...subArgs.map(quoteWinCmdArg)].join(' ');
          runArgs = [];
        }
        try {
          execFile(runBin, runArgs, opts, (err, stdout, stderr) => {
            if (!err && stdout) {
              resolve({ ok: true, stdout: String(stdout).trim(), error: '' });
              return;
            }
            const rawMsg = (err && err.message) || String(stderr || '') || String(stdout || '') || 'command failed';
            resolve({ ok: false, stdout: String(stdout || '').trim(), error: String(rawMsg).trim().split(/\\r?\\n/)[0].slice(0, 160) });
          });
        } catch (syncErr) {
          resolve({ ok: false, stdout: '', error: (syncErr instanceof Error ? syncErr.message : String(syncErr)).slice(0, 160) });
        }
      })
      .catch((err) => {
        resolve({ ok: false, stdout: '', error: (err instanceof Error ? err.message : String(err)).slice(0, 160) });
      });
  });
}

function checkClaudeCliVersion() {
  return runFixedClaudeSubcommand(['--version'], '', 4000).then((res) => {
    if (res.ok && res.stdout) {
      return { available: true, version: res.stdout.split(/\\r?\\n/)[0].slice(0, 64), error: '' };
    }
    return { available: false, version: '', error: res.error || 'claude CLI not found' };
  });
}

function parseSafeAuthStatus(stdout) {
  if (!stdout) return { status: 'unknown', email: '', method: '' };
  try {
    const parsed = JSON.parse(stdout);
    const loggedIn = Boolean(parsed?.loggedIn || parsed?.authenticated);
    const email = typeof parsed?.email === 'string' ? parsed.email : '';
    const method = typeof parsed?.authMethod === 'string' ? parsed.authMethod : typeof parsed?.provider === 'string' ? parsed.provider : '';
    return {
      status: loggedIn ? 'logged_in' : 'logged_out',
      email,
      method,
    };
  } catch {
    const lower = stdout.toLowerCase();
    if (lower.includes('logged in') || lower.includes('authenticated')) {
      return { status: 'logged_in', email: '', method: '' };
    }
    if (lower.includes('not logged in') || lower.includes('logged out')) {
      return { status: 'logged_out', email: '', method: '' };
    }
    return { status: 'unknown', email: '', method: '' };
  }
}

function sanitizeToolRules(rawRules, useShell) {
  if (!Array.isArray(rawRules)) return [];
  const out = [];
  for (const r of rawRules) {
    const clean = String(r || '').trim();
    if (!clean) continue;
    if (useShell && /[\\r\\n"&|<>^%;!\`]/.test(clean)) {
      throw new Error('Permission rule contains unsafe characters for Windows shim execution.');
    }
    out.push(clean);
  }
  return out;
}

const server = http.createServer(async (req, res) => {
  // DNS-rebinding defense: reject non-loopback Host headers before any CORS or routing
  if (!isValidLoopbackHost(req.headers.host, config.port)) {
    sendJson(res, 403, { error: 'Forbidden: invalid Host header.' });
    return;
  }
  const reqOrigin = req.headers.origin || '';
  if (reqOrigin && !isOriginAllowed(reqOrigin)) {
    sendJson(res, 403, { error: 'Forbidden: origin not allowed by companion bridge.' });
    return;
  }
  setCorsHeaders(req, res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (!isAuthorized(req)) {
    sendJson(res, 401, { error: 'Unauthorized. Provide Authorization: Bearer <pairing-token>.' });
    return;
  }

  try {
    const url = new URL(req.url || '/', 'http://127.0.0.1');

    // Health check with Claude CLI & backend detection (never leaks secrets or fails on missing claude)
    if (req.method === 'GET' && url.pathname === '/health') {
      const configDir = url.searchParams.get('claudeConfigDir') || '';
      let cli = { available: false, version: '', error: '' };
      let authMeta = { status: 'unknown', email: '', method: '' };
      try {
        cli = await checkClaudeCliVersion();
        if (cli.available) {
          const authRes = await runFixedClaudeSubcommand(['auth', 'status'], configDir, 4000);
          authMeta = parseSafeAuthStatus(authRes.stdout);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        cli = { available: false, version: '', error: msg.slice(0, 160) };
      }
      const meta = readClaudeSettingsMeta(configDir);
      sendJson(res, 200, {
        ok: true,
        bridgeVersion: BRIDGE_VERSION,
        deviceName: os.hostname(),
        arch: process.arch,
        uptimeSec: Math.round((Date.now() - BRIDGE_STARTED_AT) / 1000),
        capabilities: BRIDGE_CAPABILITIES,
        activeProcessCount: activeProcesses.size,
        os: process.platform,
        nodeVersion: process.version,
        cwd: WORKSPACE_ROOT,
        approvedRoots: APPROVED_ROOTS,
        claudeCliAvailable: cli.available,
        claudeVersion: cli.version || undefined,
        claudeError: cli.available ? undefined : (cli.error || undefined),
        claudeAuthStatus: authMeta.status,
        claudeAuthEmail: authMeta.email || undefined,
        claudeAuthMethod: authMeta.method || undefined,
        claudeUsesCustomBaseUrl: meta.usesCustomBaseUrl,
        claudeCustomBaseOrigin: meta.baseOrigin || undefined,
      });
      return;
    }

    // Lightweight heartbeat (no slow CLI probes)
    if (req.method === 'GET' && url.pathname === '/heartbeat') {
      sendJson(res, 200, {
        ok: true,
        bridgeVersion: BRIDGE_VERSION,
        deviceName: os.hostname(),
        os: process.platform,
        arch: process.arch,
        uptimeSec: Math.round((Date.now() - BRIDGE_STARTED_AT) / 1000),
        activeProcessCount: activeProcesses.size,
        approvedRootsCount: APPROVED_ROOTS.length,
        timestamp: Date.now(),
      });
      return;
    }

    // Real OS resource telemetry (CPU, RAM, free disk space) for resource-aware pipelines (Phase 11)
    if (req.method === 'GET' && url.pathname === '/resources') {
      const targetRoot = url.searchParams.get('root') ? findApprovedRoot(url.searchParams.get('root')) : WORKSPACE_ROOT;
      const cpus = os.cpus() || [];
      let diskFreeMb;
      let diskTotalMb;
      try {
        if (typeof fs.statfsSync === 'function') {
          const st = fs.statfsSync(targetRoot);
          diskFreeMb = Math.round((st.bavail * st.bsize) / (1024 * 1024));
          diskTotalMb = Math.round((st.blocks * st.bsize) / (1024 * 1024));
        }
      } catch {
        // Leave undefined if filesystem does not support statfs
      }
      const totalMemoryMb = Math.round(os.totalmem() / (1024 * 1024));
      const freeMemoryMb = Math.round(os.freemem() / (1024 * 1024));
      sendJson(res, 200, {
        ok: true,
        os: process.platform,
        arch: process.arch,
        cpuCount: cpus.length || 1,
        cpuModel: cpus[0]?.model || undefined,
        totalMemoryMb,
        freeMemoryMb,
        diskFreeMb,
        diskTotalMb,
        root: targetRoot,
        collectedAt: Date.now(),
      });
      return;
    }

    // Active process list & cancellation
    if (req.method === 'GET' && url.pathname === '/processes') {
      const list = [];
      for (const [, p] of activeProcesses) {
        list.push({
          processId: p.processId,
          pid: p.pid,
          toolId: p.toolId,
          command: p.command,
          cwd: p.cwd,
          startedAt: p.startedAt,
        });
      }
      sendJson(res, 200, { ok: true, processes: list });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/processes/cancel') {
      const body = await readJson(req);
      const processId = String(body.processId || '').trim();
      if (!processId) {
        sendJson(res, 400, { ok: false, error: 'processId is required.' });
        return;
      }
      const entry = activeProcesses.get(processId);
      if (!entry) {
        sendJson(res, 200, { ok: true, cancelled: false, message: 'Process not running or already completed.' });
        return;
      }
      const killed = entry.cancel();
      activeProcesses.delete(processId);
      sendJson(res, 200, { ok: true, cancelled: killed, processId, pid: entry.pid });
      return;
    }

    // Approved Roots & Directory Browser
    if (req.method === 'GET' && url.pathname === '/roots') {
      sendJson(res, 200, { defaultCwd: WORKSPACE_ROOT, roots: APPROVED_ROOTS });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/roots/add') {
      const body = await readJson(req);
      const rawPath = String(body.path || '').trim();
      if (!rawPath) {
        sendJson(res, 400, { error: 'Folder path is required.' });
        return;
      }
      const resolved = path.resolve(rawPath);
      if (isBlockedSystemRoot(resolved)) {
        sendJson(res, 403, { error: 'System root blocked for safety: ' + resolved });
        return;
      }
      if (!fs.existsSync(resolved)) {
        if (body.createIfMissing) {
          fs.mkdirSync(resolved, { recursive: true });
        } else {
          sendJson(res, 404, { error: 'Folder does not exist: ' + resolved });
          return;
        }
      }
      const stat = fs.statSync(resolved);
      if (!stat.isDirectory()) {
        sendJson(res, 400, { error: 'Path is not a directory: ' + resolved });
        return;
      }
      const key = normalizeRootKey(resolved);
      if (!APPROVED_ROOTS.some((r) => normalizeRootKey(r) === key)) {
        APPROVED_ROOTS.push(resolved);
        saveApprovedRoots(APPROVED_ROOTS);
      }
      sendJson(res, 200, { ok: true, root: resolved, roots: APPROVED_ROOTS });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/roots/remove') {
      const body = await readJson(req);
      const rawPath = String(body.path || '').trim();
      if (!rawPath) {
        sendJson(res, 400, { error: 'Folder path is required.' });
        return;
      }
      const key = normalizeRootKey(rawPath);
      if (key === normalizeRootKey(WORKSPACE_ROOT)) {
        sendJson(res, 400, { error: 'Cannot remove the default --cwd root.' });
        return;
      }
      APPROVED_ROOTS = APPROVED_ROOTS.filter((r) => normalizeRootKey(r) !== key);
      saveApprovedRoots(APPROVED_ROOTS);
      sendJson(res, 200, { ok: true, roots: APPROVED_ROOTS });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/fs/browse-dirs') {
      const targetPath = url.searchParams.get('path') || '';
      sendJson(res, 200, listDrivesOrDirs(targetPath));
      return;
    }

    if (req.method === 'POST' && url.pathname === '/fs/mkdir') {
      const body = await readJson(req);
      const rawPath = String(body.path || '').trim();
      if (!rawPath) {
        sendJson(res, 400, { error: 'Folder path is required.' });
        return;
      }
      let target;
      if (body.root) {
        const rootDir = findApprovedRoot(body.root);
        target = safeResolveInRoot(rootDir, rawPath);
      } else {
        target = path.resolve(rawPath);
      }
      if (isBlockedSystemRoot(target)) {
        sendJson(res, 403, { error: 'Cannot create directory inside a blocked system root.' });
        return;
      }
      fs.mkdirSync(target, { recursive: true });
      sendJson(res, 200, { ok: true, path: target });
      return;
    }

    // Filesystem routes (+ legacy aliases), all strictly validated against approved roots
    if (req.method === 'GET' && (url.pathname === '/fs/list' || url.pathname === '/files')) {
      const rootDir = findApprovedRoot(url.searchParams.get('root') || '');
      const includeHeavy = url.searchParams.get('includeHeavy') === '1';
      sendJson(res, 200, {
        root: rootDir,
        files: walkFiles(rootDir, rootDir, [], 0, 800, includeHeavy),
        nodes: walkTreeNodes(rootDir, rootDir, 0, { count: 0, limit: 1200 }, includeHeavy),
      });
      return;
    }

    // Claude Code Extensions Scanner (strictly redacts ALL env keys & tokens)
    if (req.method === 'GET' && url.pathname === '/claude-ext/scan') {
      const rootDir = findApprovedRoot(url.searchParams.get('root') || '');
      const configDir = url.searchParams.get('claudeConfigDir') || '';
      const result = await scanClaudeExtensions(rootDir, configDir);
      sendJson(res, 200, result);
      return;
    }

    // Safe allowlisted \`claude plugin\` runner (never interpolates raw strings into cmd.exe)
    if (req.method === 'POST' && url.pathname === '/claude-ext/plugin') {
      const body = await readJson(req);
      const action = String(body.action || '').trim();
      if (!ALLOWED_PLUGIN_ACTIONS.has(action)) {
        sendJson(res, 400, { error: 'Unsupported plugin action: ' + action });
        return;
      }
      const configDir = typeof body.claudeConfigDir === 'string' ? body.claudeConfigDir.trim() : '';
      const subArgs = ['plugin', action];
      const safeArg = (v) => {
        const s = String(v || '').trim();
        if (!s || s.length > 200 || s.startsWith('-') || /[\\r\\n\\0"&|<>^%;!\`]/.test(s)) return null;
        return s;
      };
      if (action === 'list') {
        subArgs.push('--json');
      } else if (action === 'marketplace') {
        const mAction = String(body.subAction || 'list').trim();
        if (!ALLOWED_MARKETPLACE_SUBACTIONS.has(mAction)) {
          sendJson(res, 400, { error: 'Unsupported marketplace sub-action.' });
          return;
        }
        subArgs.push(mAction);
        if (mAction === 'list') subArgs.push('--json');
        if (body.target) {
          const t = safeArg(body.target);
          if (!t) { sendJson(res, 400, { error: 'Invalid marketplace target.' }); return; }
          subArgs.push(t);
        }
      } else {
        if (body.target) {
          const t = safeArg(body.target);
          if (!t) { sendJson(res, 400, { error: 'Invalid plugin target.' }); return; }
          subArgs.push(t);
        }
        if ((action === 'install' || action === 'uninstall') && body.scope) {
          const sc = String(body.scope).trim();
          if (['user', 'project', 'local'].includes(sc)) subArgs.push('--scope', sc);
        }
      }
      const result = await runFixedClaudeSubcommand(subArgs, configDir, 15000);
      let parsedJson = undefined;
      if (result.ok && result.stdout) {
        try { parsedJson = JSON.parse(result.stdout); } catch { /* plain text output */ }
      }
      sendJson(res, result.ok ? 200 : 400, {
        ok: result.ok,
        stdout: result.stdout,
        error: result.error || undefined,
        data: parsedJson,
      });
      return;
    }

    // Launch official \`claude auth login\` in Windows Terminal or PowerShell
    if (req.method === 'POST' && url.pathname === '/claude-ext/login-terminal') {
      const body = await readJson(req);
      const isWin = process.platform === 'win32';
      const configDir = typeof body.claudeConfigDir === 'string' && body.claudeConfigDir.trim()
        ? path.resolve(body.claudeConfigDir.trim())
        : '';
      if (!isWin) {
        sendJson(res, 200, { ok: true, message: 'Run: ' + (configDir ? 'CLAUDE_CONFIG_DIR="' + configDir + '" ' : '') + 'claude auth login' });
        return;
      }
      if (configDir && !isSafeShellPath(configDir)) {
        sendJson(res, 400, { error: 'Unsafe characters in CLAUDE_CONFIG_DIR path.' });
        return;
      }
      const loginCmd = (configDir ? "$env:CLAUDE_CONFIG_DIR='" + configDir.replace(/'/g, "''") + "'; " : '') + 'claude auth login';
      try {
        const proc = spawn('wt.exe', ['powershell.exe', '-NoExit', '-Command', loginCmd], { detached: true, stdio: 'ignore', windowsHide: false });
        proc.on('error', () => {
          spawn(resolveWindowsShellBin(), ['-NoExit', '-Command', loginCmd], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
        });
        proc.unref();
        sendJson(res, 200, { ok: true, launched: true });
      } catch (err) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    if (req.method === 'POST' && (url.pathname === '/fs/read' || url.pathname === '/tool/read')) {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const target = safeResolveInRoot(rootDir, body.path);
      const content = fs.readFileSync(target, 'utf8');
      sendJson(res, 200, { root: rootDir, path: body.path, content });
      return;
    }

    if (req.method === 'POST' && (url.pathname === '/fs/write' || url.pathname === '/tool/write')) {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const target = safeResolveInRoot(rootDir, body.path);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, String(body.content ?? ''), 'utf8');
      sendJson(res, 200, { ok: true, root: rootDir, path: body.path });
      return;
    }

    if (req.method === 'POST' && (url.pathname === '/fs/edit' || url.pathname === '/tool/edit')) {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const target = safeResolveInRoot(rootDir, body.path);
      const prev = fs.readFileSync(target, 'utf8');
      const oldStr = String(body.old_string ?? '');
      const newStr = String(body.new_string ?? '');
      if (!oldStr || !prev.includes(oldStr)) {
        sendJson(res, 400, { error: 'old_string not found in file.' });
        return;
      }
      fs.writeFileSync(target, prev.replace(oldStr, newStr), 'utf8');
      sendJson(res, 200, { ok: true, root: rootDir, path: body.path });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/fs/rename') {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const fromTarget = safeResolveInRoot(rootDir, body.from);
      const toTarget = safeResolveInRoot(rootDir, body.to);
      if (fromTarget === rootDir) {
        sendJson(res, 400, { error: 'Cannot rename workspace root.' });
        return;
      }
      fs.mkdirSync(path.dirname(toTarget), { recursive: true });
      fs.renameSync(fromTarget, toTarget);
      sendJson(res, 200, { ok: true, from: body.from, to: body.to });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/fs/delete') {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const target = safeResolveInRoot(rootDir, body.path);
      if (normalizeRootKey(target) === normalizeRootKey(rootDir)) {
        sendJson(res, 400, { error: 'Cannot delete workspace root.' });
        return;
      }
      fs.rmSync(target, { recursive: true, force: false });
      sendJson(res, 200, { ok: true, path: body.path });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/fs/glob') {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const rx = globToRegex(body.pattern || '**/*');
      const files = walkFiles(rootDir).filter((f) => rx.test(f));
      sendJson(res, 200, { root: rootDir, files });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/fs/grep') {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const pattern = String(body.pattern || '');
      if (!pattern) {
        sendJson(res, 400, { error: 'Missing grep pattern.' });
        return;
      }
      let rx;
      try { rx = new RegExp(pattern, body.flags || 'i'); }
      catch { rx = new RegExp(pattern.replace(/[.*+?^$\{}()|[\\]\\\\]/g, '\\\\$&'), 'i'); }
      const matches = [];
      for (const rel of walkFiles(rootDir)) {
        if (matches.length >= 120) break;
        try {
          const full = safeResolveInRoot(rootDir, rel);
          const stat = fs.statSync(full);
          if (stat.size > 512 * 1024) continue;
          const lines = fs.readFileSync(full, 'utf8').split(/\\r?\\n/);
          for (let i = 0; i < lines.length; i++) {
            if (rx.test(lines[i])) {
              matches.push({ file: rel, line: i + 1, text: lines[i].slice(0, 220) });
              if (matches.length >= 120) break;
            }
          }
        } catch { /* skip unreadable files */ }
      }
      sendJson(res, 200, { root: rootDir, matches });
      return;
    }

    // Native terminal launcher & Explorer reveal (approved roots only)
    if (req.method === 'POST' && url.pathname === '/terminal/open') {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const action = String(body.action || 'terminal');
      const isWin = process.platform === 'win32';

      if (action === 'reveal') {
        if (isWin) {
          spawn('explorer.exe', [rootDir], { detached: true, stdio: 'ignore' }).unref();
        } else if (process.platform === 'darwin') {
          spawn('open', [rootDir], { detached: true, stdio: 'ignore' }).unref();
        } else {
          spawn('xdg-open', [rootDir], { detached: true, stdio: 'ignore' }).unref();
        }
        sendJson(res, 200, { ok: true, action: 'reveal', root: rootDir });
        return;
      }

      if (!isWin) {
        sendJson(res, 200, { ok: true, message: 'Open a terminal manually at ' + rootDir });
        return;
      }

      const launchClaude = action === 'claude';
      const argsList = [];
      if (launchClaude) {
        const mode = String(body.permissionMode || 'default');
        if (ALLOWED_PERMISSION_MODES.has(mode)) {
          argsList.push('--permission-mode', mode);
        }
        if (Array.isArray(body.addDirs)) {
          for (const d of body.addDirs) {
            const approved = findApprovedRoot(String(d));
            argsList.push('--add-dir', approved);
          }
        }
        if (body.continueSession) argsList.push('--continue');
      }

      const claudeCmd = launchClaude
        ? 'claude ' + argsList.map((a) => (/\\s/.test(a) ? "'" + a.replace(/'/g, "''") + "'" : a)).join(' ')
        : '';

      try {
        const wtArgs = launchClaude
          ? ['-d', rootDir, 'powershell.exe', '-NoExit', '-Command', claudeCmd]
          : ['-d', rootDir];
        const proc = spawn('wt.exe', wtArgs, { detached: true, stdio: 'ignore', windowsHide: false });
        proc.on('error', () => {
          const psArgs = launchClaude
            ? ['-NoExit', '-Command', "Set-Location -LiteralPath '" + rootDir.replace(/'/g, "''") + "'; " + claudeCmd]
            : ['-NoExit', '-Command', "Set-Location -LiteralPath '" + rootDir.replace(/'/g, "''") + "'"];
          spawn(resolveWindowsShellBin(), psArgs, { detached: true, stdio: 'ignore', windowsHide: false }).unref();
        });
        proc.unref();
        sendJson(res, 200, { ok: true, action, root: rootDir });
      } catch (err) {
        sendJson(res, 500, { error: err instanceof Error ? err.message : String(err) });
      }
      return;
    }

    // Streaming shell execution (PowerShell on Windows 11, sh/bash on POSIX)
    if (req.method === 'POST' && (url.pathname === '/shell/exec' || url.pathname === '/tool/exec')) {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const command = String(body.command || '').trim();
      if (!command) {
        sendJson(res, 400, { error: 'Empty command.' });
        return;
      }
      const timeoutMs = Math.min(Math.max(Number(body.timeoutMs || 30000), 1000), 120000);
      const isWin = process.platform === 'win32';
      const bin = resolveWindowsShellBin();
      const args = isWin ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-lc', command];

      if (url.pathname === '/tool/exec' && !body.stream) {
        try {
          execFile(bin, args, { cwd: rootDir, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
            sendJson(res, 200, {
              stdout: String(stdout || ''),
              stderr: String(stderr || ''),
              exitCode: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
            });
          });
        } catch (spawnErr) {
          sendJson(res, 200, {
            stdout: '',
            stderr: spawnErr instanceof Error ? spawnErr.message : String(spawnErr),
            exitCode: 1,
          });
        }
        return;
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      const emit = (obj) => { if (!res.writableEnded) res.write('data: ' + JSON.stringify(obj) + '\\n\\n'); };
      const ac = new AbortController();
      let child;
      try {
        child = spawn(bin, args, { cwd: rootDir, windowsHide: true, shell: false, signal: ac.signal });
      } catch (spawnErr) {
        emit({ type: 'error', message: spawnErr instanceof Error ? spawnErr.message : String(spawnErr) });
        res.write('data: [DONE]\\n\\n');
        res.end();
        return;
      }
      const killChildTree = () => {
        if (!child || !child.pid) return;
        if (isWin) {
          try { execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => {}); } catch {}
        } else {
          try { child.kill('SIGKILL'); } catch {}
        }
      };
      const timer = setTimeout(() => { ac.abort(); killChildTree(); }, timeoutMs);
      res.on('close', () => { if (!res.writableEnded) { clearTimeout(timer); ac.abort(); killChildTree(); } });
      child.stdout.on('data', (d) => emit({ type: 'stdout', data: redactBridgeSecrets(d.toString('utf8').slice(0, MAX_STREAM_CHUNK_BYTES)) }));
      child.stderr.on('data', (d) => emit({ type: 'stderr', data: redactBridgeSecrets(d.toString('utf8').slice(0, MAX_STREAM_CHUNK_BYTES)) }));
      child.on('error', (e) => {
        clearTimeout(timer);
        if (!res.writableEnded) {
          if (e && e.name !== 'AbortError') emit({ type: 'error', message: e.message });
          res.end();
        }
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (!res.writableEnded) {
          emit({ type: 'exit', exitCode: code ?? 0 });
          res.write('data: [DONE]\\n\\n');
          res.end();
        }
      });
      return;
    }

    // Loopback-only unbuffered SSE proxy for FreeLLMAPI & Ollama
    if (req.method === 'POST' && (url.pathname === '/proxy' || url.pathname === '/proxy/llm')) {
      const body = await readJson(req);
      const targetUrl = String(body.url || '');
      if (!isLoopbackProxyTarget(targetUrl)) {
        sendJson(res, 400, { error: 'Bridge /proxy strictly allows loopback targets (127.0.0.1, localhost, ::1) only.' });
        return;
      }
      const method = String(body.method || 'POST').toUpperCase();
      const safeHeaders = {};
      if (body.headers && typeof body.headers === 'object') {
        for (const [k, v] of Object.entries(body.headers)) {
          const lower = k.toLowerCase();
          if (lower === 'authorization' || lower === 'x-api-key' || lower === 'content-type' || lower === 'anthropic-version' || lower === 'accept') {
            safeHeaders[k] = String(v);
          }
        }
      }
      const ac = new AbortController();
      req.on('close', () => { if (!res.writableEnded) ac.abort(); });
      const upstream = await fetch(targetUrl, {
        method,
        headers: safeHeaders,
        body: method === 'GET' || method === 'HEAD' || body.body === undefined
          ? undefined
          : (typeof body.body === 'string' ? body.body : JSON.stringify(body.body)),
        signal: ac.signal,
      });

      const outHeaders = {};
      const blocked = new Set([
        'cross-origin-resource-policy',
        'content-security-policy',
        'cross-origin-opener-policy',
        'content-encoding',
        'content-length',
      ]);
      upstream.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (blocked.has(lower) || lower.startsWith('access-control-')) return;
        outHeaders[key] = value;
      });
      setCorsHeaders(req, res);
      res.writeHead(upstream.status, outHeaders);
      res.flushHeaders?.();
      if (upstream.body) {
        const reader = upstream.body.getReader();
        try {
          while (!ac.signal.aborted) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!res.writableEnded) res.write(value);
          }
        } finally {
          if (ac.signal.aborted) {
            reader.cancel().catch(() => {});
          }
          try { reader.releaseLock(); } catch {}
        }
      }
      if (!res.writableEnded) res.end();
      return;
    }

    // Official local Claude Code CLI runner (prompt over stdin — never passed through cmd.exe)
    if (req.method === 'POST' && url.pathname === '/claude-cli/run') {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const prompt = String(body.prompt || '').trim();
      if (!prompt) {
        sendJson(res, 400, { error: 'Prompt is required.' });
        return;
      }
      const target = await resolveClaudeExecutable();
      const isWin = process.platform === 'win32';
      const useShell = Boolean(isWin && (target.useShell || target.isShim || target.bin === 'claude'));
      const cliArgs = ['-p', '--output-format', 'stream-json', '--verbose'];

      if (body.includePartialMessages !== false) {
        cliArgs.push('--include-partial-messages');
      }

      const mode = typeof body.permissionMode === 'string' ? body.permissionMode.trim() : '';
      if (mode && ALLOWED_PERMISSION_MODES.has(mode)) {
        cliArgs.push('--permission-mode', mode);
      }

      if (Array.isArray(body.addDirs)) {
        for (const d of body.addDirs) {
          const approved = findApprovedRoot(String(d));
          if (useShell && !isSafeShellPath(approved)) {
            sendJson(res, 400, { error: 'addDir contains unsafe characters for Windows shim execution.' });
            return;
          }
          cliArgs.push('--add-dir', approved);
        }
      }

      if (Array.isArray(body.pluginDirs)) {
        for (const pd of body.pluginDirs) {
          const approved = findApprovedRoot(String(pd));
          if (useShell && !isSafeShellPath(approved)) {
            sendJson(res, 400, { error: 'pluginDir contains unsafe characters for Windows shim execution.' });
            return;
          }
          cliArgs.push('--plugin-dir', approved);
        }
      }

      const rawModel = typeof body.model === 'string' ? body.model.trim() : '';
      if (rawModel && rawModel !== 'auto' && rawModel !== 'claude-cli' && rawModel !== 'claude-free-web') {
        if (!/^[a-zA-Z0-9._:/-]+$/.test(rawModel)) {
          sendJson(res, 400, { error: 'Invalid model identifier.' });
          return;
        }
        cliArgs.push('--model', rawModel);
      }

      const rawEffort = typeof body.effort === 'string' ? body.effort.trim().toLowerCase() : '';
      if (rawEffort && ['low', 'medium', 'high', 'max'].includes(rawEffort)) {
        cliArgs.push('--effort', rawEffort);
      }

      const allowTools = sanitizeToolRules(body.allowedTools, useShell);
      if (allowTools.length > 0) {
        cliArgs.push('--allowedTools', allowTools.join(','));
      }
      const denyTools = sanitizeToolRules(body.disallowedTools, useShell);
      if (denyTools.length > 0) {
        cliArgs.push('--disallowedTools', denyTools.join(','));
      }

      if (typeof body.resumeSessionId === 'string' && /^[a-zA-Z0-9._-]+$/.test(body.resumeSessionId.trim())) {
        cliArgs.push('--resume', body.resumeSessionId.trim());
      } else if (body.continueSession) {
        cliArgs.push('--continue');
      }

      if (body.permissionPromptsNone) {
        cliArgs.push('--permission-prompts', 'none');
      }

      const env = { ...process.env };
      if (typeof body.claudeConfigDir === 'string' && body.claudeConfigDir.trim()) {
        env.CLAUDE_CONFIG_DIR = path.resolve(body.claudeConfigDir.trim());
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      const emit = (obj) => { if (!res.writableEnded) res.write('data: ' + JSON.stringify(obj) + '\\n\\n'); };

      let spawnBin = target.bin;
      let spawnArgs = cliArgs;
      if (useShell && isWin) {
        if (!isSafeShellPath(target.bin)) {
          emit({ type: 'error', message: 'Unsafe characters in claude executable path.' });
          res.write('data: [DONE]\\n\\n');
          res.end();
          return;
        }
        // Single command string avoids Node DEP0190; user prompt is sent via stdin only
        spawnBin = [quoteWinCmdArg(target.bin), ...cliArgs.map(quoteWinCmdArg)].join(' ');
        spawnArgs = [];
      }

      const ac = new AbortController();
      let child;
      try {
        child = spawn(spawnBin, spawnArgs, {
          cwd: rootDir,
          env,
          windowsHide: true,
          shell: useShell,
          signal: ac.signal,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (spawnErr) {
        emit({ type: 'error', message: 'Failed to launch claude CLI: ' + (spawnErr instanceof Error ? spawnErr.message : String(spawnErr)) });
        res.write('data: [DONE]\\n\\n');
        res.end();
        return;
      }

      res.on('close', () => {
        if (!res.writableEnded) {
          ac.abort();
          if (isWin && useShell && child.pid) {
            try { execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => {}); } catch {}
          }
        }
      });

      if (child.stdin) {
        child.stdin.on('error', () => {});
        child.stdin.write(prompt, 'utf8');
        child.stdin.end();
      }

      let buf = '';
      let stderrBytes = 0;
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        if (buf.length > MAX_STDOUT_LINE_BYTES) {
          buf = buf.slice(-MAX_STDOUT_LINE_BYTES);
        }
        const lines = buf.split(/\\r?\\n/);
        buf = lines.pop() || '';
        for (const line of lines) {
          const t = line.trim();
          if (!t) continue;
          try { emit({ type: 'cli_event', data: JSON.parse(t) }); }
          catch { emit({ type: 'cli_text', text: redactBridgeSecrets(t) }); }
        }
      });
      child.stderr.on('data', (chunk) => {
        if (stderrBytes >= MAX_STDERR_BYTES) return;
        const text = chunk.toString('utf8').slice(0, 1000);
        stderrBytes += text.length;
        emit({ type: 'stderr', text: redactBridgeSecrets(text) });
      });
      child.on('error', (err) => {
        if (!res.writableEnded) {
          if (err && err.name !== 'AbortError') {
            emit({ type: 'error', message: 'Failed to launch claude CLI: ' + err.message });
          }
          res.write('data: [DONE]\\n\\n');
          res.end();
        }
      });
      child.on('close', (code) => {
        if (!res.writableEnded) {
          if (buf.trim()) {
            try { emit({ type: 'cli_event', data: JSON.parse(buf.trim()) }); }
            catch { emit({ type: 'cli_text', text: buf.trim() }); }
          }
          emit({ type: 'exit', exitCode: code ?? 0 });
          res.write('data: [DONE]\\n\\n');
          res.end();
        }
      });
      return;
    }

    // =================================================================
    // Native Claude Code & Hermes Compatibility Engine Endpoints (/ext/*)
    // =================================================================

    // Validate a candidate library directory before adding (optionally approve into approved-roots.json)
    if (req.method === 'POST' && url.pathname === '/ext/validate-path') {
      const body = await readJson(req);
      const rawPath = String(body.path || '').trim();
      if (!rawPath) {
        sendJson(res, 400, { ok: false, resolvedPath: '', exists: false, isDirectory: false, blocked: false, approved: false, readable: false, error: 'Folder path is required.' });
        return;
      }
      if (isUncPath(rawPath) || isWindowsReservedName(rawPath)) {
        sendJson(res, 403, { ok: false, resolvedPath: rawPath, exists: false, isDirectory: false, blocked: true, approved: false, readable: false, error: 'UNC, device, or reserved paths are blocked for safety.' });
        return;
      }
      const resolved = path.resolve(rawPath);
      const blocked = isBlockedSystemRoot(resolved);
      if (blocked) {
        sendJson(res, 403, { ok: false, resolvedPath: resolved, exists: fs.existsSync(resolved), isDirectory: false, blocked: true, approved: false, readable: false, error: 'System root blocked for safety: ' + resolved });
        return;
      }
      let exists = false;
      let isDirectory = false;
      let readable = false;
      try {
        exists = fs.existsSync(resolved);
        if (exists) {
          const st = fs.statSync(resolved);
          isDirectory = st.isDirectory();
          if (isDirectory) {
            fs.readdirSync(resolved);
            readable = true;
          }
        }
      } catch (err) {
        readable = false;
        sendJson(res, 200, {
          ok: false,
          resolvedPath: resolved,
          exists,
          isDirectory,
          blocked: false,
          approved: false,
          readable: false,
          error: 'Directory is not readable: ' + (err instanceof Error ? err.message : String(err)),
        });
        return;
      }
      if (!exists) {
        sendJson(res, 200, { ok: false, resolvedPath: resolved, exists: false, isDirectory: false, blocked: false, approved: false, readable: false, error: 'Folder does not exist on disk: ' + resolved });
        return;
      }
      if (!isDirectory) {
        sendJson(res, 200, { ok: false, resolvedPath: resolved, exists: true, isDirectory: false, blocked: false, approved: false, readable: false, error: 'Path is not a directory: ' + resolved });
        return;
      }
      const key = normalizeRootKey(resolved);
      let approved = APPROVED_ROOTS.some((r) => {
        const rk = normalizeRootKey(r);
        const sep = rk.endsWith(path.sep) ? rk : rk + path.sep;
        return key === rk || key.startsWith(sep);
      });
      if (!approved && body.approve === true) {
        APPROVED_ROOTS.push(resolved);
        saveApprovedRoots(APPROVED_ROOTS);
        approved = true;
      }
      // Quick non-recursive top-level estimate so users immediately see it is a valid library
      let skillCountEstimate = 0;
      try {
        for (const ent of fs.readdirSync(resolved, { withFileTypes: true })) {
          if (ent.isFile() && ent.name.toLowerCase() === 'skill.md') skillCountEstimate++;
          else if (ent.isDirectory() && fs.existsSync(path.join(resolved, ent.name, 'SKILL.md'))) skillCountEstimate++;
        }
      } catch { /* ignore estimate error */ }
      sendJson(res, 200, {
        ok: true,
        resolvedPath: resolved,
        exists: true,
        isDirectory: true,
        blocked: false,
        approved,
        readable,
        skillCountEstimate,
        approvedRoots: APPROVED_ROOTS,
      });
      return;
    }

    // Recursive extension library scanner (approved roots only, symlink-loop safe, bounded reads, full SHA-256, never leaks env values)
    if (req.method === 'POST' && url.pathname === '/ext/scan-library') {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const sourceLibrary = String(body.sourceLibrary || 'custom');
      const maxDepth = Math.min(Math.max(Number(body.maxDepth || 10), 1), 14);
      const maxFiles = Math.min(Math.max(Number(body.maxFiles || 2500), 10), 5000);
      const MAX_CONTENT_BYTES = 512 * 1024;
      let aborted = false;
      req.on('close', () => { if (!res.writableEnded) aborted = true; });

      const visitedRealDirs = new Set();
      const rootRealKey = normalizeRootKey(realpathOrNearestAncestor(rootDir));
      const rootRealSep = rootRealKey.endsWith(path.sep) ? rootRealKey : rootRealKey + path.sep;
      let directoriesSeen = 0;
      let inaccessibleCount = 0;
      let symlinkSkippedCount = 0;
      const inaccessiblePaths = [];
      const skippedDirs = [];
      let truncated = false;
      const skillFiles = [];
      const agentFiles = [];
      const commandFiles = [];
      const ruleFiles = [];
      const hooks = [];
      const mcpServers = [];
      const plugins = [];
      const redactedKeys = new Set();

      const recordInaccessible = (p) => {
        inaccessibleCount++;
        if (inaccessiblePaths.length < 50) inaccessiblePaths.push(String(p));
      };

      const readUtf8Bounded = (filePath) => {
        let fd;
        try {
          fd = fs.openSync(filePath, 'r');
          const st = fs.fstatSync(fd);
          const toRead = Math.min(st.size, MAX_CONTENT_BYTES);
          const buf = Buffer.allocUnsafe(toRead);
          const bytesRead = fs.readSync(fd, buf, 0, toRead, 0);
          return {
            content: buf.subarray(0, bytesRead).toString('utf8'),
            size: st.size,
            truncatedFile: st.size > MAX_CONTENT_BYTES,
            sha256: crypto.createHash('sha256').update(buf.subarray(0, bytesRead)).digest('hex'),
          };
        } finally {
          if (fd !== undefined) {
            try { fs.closeSync(fd); } catch { /* ignore */ }
          }
        }
      };

      const detectDiskBrokenRefs = (skillDir, rawContent) => {
        const broken = new Set();
        const patterns = [
          /(?:^|[\\s(\`"'\\[])((?:scripts|references|assets)\\/[a-zA-Z0-9._\\-\\/]+\\.[a-zA-Z0-9]{1,8})(?:$|[\\s)\`"',.;:\\]])/g,
          /\\[[^\\]]*\\]\\((?:\\.\\/)?((?:scripts|references|assets)\\/[^)#\\s]+)\\)/g,
        ];
        for (const rx of patterns) {
          let m;
          while ((m = rx.exec(rawContent)) !== null) {
            const ref = String(m[1] || '').replace(/\\\\/g, '/').replace(/^\\.\\//, '');
            if (!ref || ref.includes('<') || ref.includes('*') || ref.includes('..')) continue;
            try {
              const target = safeResolveInRoot(skillDir, ref);
              if (!fs.existsSync(target)) broken.add(ref);
            } catch {
              broken.add(ref);
            }
          }
        }
        return Array.from(broken).sort().slice(0, 40);
      };

      const readJsonSafe = (p) => {
        try {
          if (!fs.existsSync(p)) return null;
          const st = fs.statSync(p);
          if (st.size > 2 * 1024 * 1024) return null;
          return JSON.parse(fs.readFileSync(p, 'utf8'));
        } catch { return null; }
      };

      const collectCompanionFiles = (skillDir) => {
        const scripts = [];
        const references = [];
        const assets = [];
        const scanSub = (subName, targetArr) => {
          const subDir = path.join(skillDir, subName);
          if (!fs.existsSync(subDir)) return;
          const walkSub = (cur, depth) => {
            if (depth > 4 || targetArr.length >= 80) return;
            let ents = [];
            try { ents = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
            for (const e of ents) {
              const full = path.join(cur, e.name);
              try {
                const lst = fs.lstatSync(full);
                if (lst.isSymbolicLink()) continue;
                if (lst.isDirectory()) walkSub(full, depth + 1);
                else if (lst.isFile()) {
                  targetArr.push(path.relative(skillDir, full).replace(/\\\\/g, '/'));
                }
              } catch { /* ignore */ }
            }
          };
          walkSub(subDir, 0);
        };
        scanSub('scripts', scripts);
        scanSub('references', references);
        scanSub('assets', assets);
        // Also capture top-level helper scripts directly next to SKILL.md
        try {
          const top = fs.readdirSync(skillDir, { withFileTypes: true });
          for (const e of top) {
            if (!e.isFile()) continue;
            if (e.name.toLowerCase() === 'skill.md') continue;
            const ext = path.extname(e.name).toLowerCase();
            if (['.py', '.js', '.mjs', '.cjs', '.ts', '.ps1', '.sh', '.bat'].includes(ext)) {
              if (!scripts.includes(e.name)) scripts.push(e.name);
            } else if (['.md', '.txt', '.json', '.yaml', '.yml'].includes(ext)) {
              if (!references.includes(e.name) && references.length < 40) references.push(e.name);
            }
          }
        } catch { /* ignore */ }
        return { scripts, references, assets };
      };

      const walkLibrary = (dir, depth) => {
        if (aborted || depth > maxDepth || truncated) return;
        let realDir = dir;
        try {
          realDir = fs.realpathSync.native ? fs.realpathSync.native(dir) : fs.realpathSync(dir);
        } catch {
          recordInaccessible(dir);
          return;
        }
        const rk = normalizeRootKey(realDir);
        if (rk !== rootRealKey && !rk.startsWith(rootRealSep)) {
          symlinkSkippedCount++;
          return;
        }
        if (visitedRealDirs.has(rk)) return;
        visitedRealDirs.add(rk);
        directoriesSeen++;

        let dirents = [];
        try {
          dirents = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          recordInaccessible(dir);
          return;
        }

        const relDir = path.relative(rootDir, dir).replace(/\\\\/g, '/');
        const lowerRelDir = relDir.toLowerCase();

        for (const d of dirents) {
          if (aborted) return;
          if (skillFiles.length + agentFiles.length + commandFiles.length + ruleFiles.length >= maxFiles) {
            truncated = true;
            return;
          }
          const full = path.join(dir, d.name);
          let lst;
          try { lst = fs.lstatSync(full); } catch { recordInaccessible(full); continue; }
          if (lst.isSymbolicLink()) {
            // Skip symlinks that escape the approved root or form loops
            try {
              const targetReal = normalizeRootKey(fs.realpathSync(full));
              if (targetReal !== rootRealKey && !targetReal.startsWith(rootRealSep)) {
                symlinkSkippedCount++;
                continue;
              }
              const tstat = fs.statSync(full);
              if (tstat.isDirectory()) {
                if (visitedRealDirs.has(targetReal)) continue;
                walkLibrary(full, depth + 1);
              }
            } catch {
              symlinkSkippedCount++;
              recordInaccessible(full);
            }
            continue;
          }

          if (lst.isDirectory()) {
            if (IGNORED_DIRS.has(d.name) && d.name !== '.claude') {
              if (skippedDirs.length < 30) skippedDirs.push(path.relative(rootDir, full).replace(/\\\\/g, '/'));
              continue;
            }
            walkLibrary(full, depth + 1);
            continue;
          }

          if (!lst.isFile()) continue;
          const lowerName = d.name.toLowerCase();
          const relPath = path.relative(rootDir, full).replace(/\\\\/g, '/');

          if (lowerName === 'skill.md') {
            try {
              const readRes = readUtf8Bounded(full);
              const rawContent = readRes.content;
              const sha256 = readRes.sha256;
              const companions = collectCompanionFiles(dir);
              const brokenReferences = detectDiskBrokenRefs(dir, rawContent);
              skillFiles.push({
                dirPath: dir,
                filePath: full,
                relativePath: relPath,
                rawContent,
                contentHash: sha256,
                sha256,
                mtimeMs: lst.mtimeMs,
                scripts: companions.scripts,
                references: companions.references,
                assets: companions.assets,
                brokenReferences,
              });
            } catch (err) {
              recordInaccessible(full);
              skillFiles.push({
                dirPath: dir,
                filePath: full,
                relativePath: relPath,
                rawContent: '',
                contentHash: '',
                mtimeMs: lst.mtimeMs,
                scripts: [],
                references: [],
                assets: [],
                brokenReferences: [],
                error: err instanceof Error ? err.message : 'Unreadable SKILL.md',
              });
            }
            continue;
          }

          if (lowerName.endsWith('.md')) {
            const isAgentFile = /(^|\\/)agents(\\/|$)/.test(lowerRelDir) || lowerRelDir.endsWith('/agents') || lowerRelDir === 'agents';
            const isCmdFile = /(^|\\/)commands(\\/|$)/.test(lowerRelDir) || lowerRelDir.endsWith('/commands') || lowerRelDir === 'commands';
            const isRuleFile = /(^|\\/)rules(\\/|$)/.test(lowerRelDir) || lowerRelDir.endsWith('/rules') || lowerRelDir === 'rules';
            const isMemoryDir = /(^|\\/)memory(\\/|$)/.test(lowerRelDir) || lowerRelDir.endsWith('/memory') || lowerRelDir === 'memory';
            const isMemoryFile = lowerName === 'memory.md' || isMemoryDir;
            const isClaudeMd = lowerName === 'claude.md';
            if (isAgentFile || isCmdFile || isRuleFile || isClaudeMd || isMemoryFile) {
              try {
                const rawOriginal = readUtf8Bounded(full).content;
                const rawContent = rawOriginal
                  .replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\\s\\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]')
                  .replace(/\\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{18,}\\b/g, '[REDACTED_API_KEY]')
                  .replace(/\\bAIza[0-9A-Za-z_-]{25,}\\b/g, '[REDACTED_API_KEY]')
                  .replace(/\\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\\b/g, '[REDACTED_GITHUB_TOKEN]')
                  .replace(/\\b(Bearer\\s+)[A-Za-z0-9._~+/=-]{20,}/gi, '$1[REDACTED_TOKEN]');
                if (isAgentFile) {
                  agentFiles.push({ filePath: full, relativePath: relPath, rawContent: rawOriginal, mtimeMs: lst.mtimeMs });
                } else if (isCmdFile) {
                  const cmdHash = crypto.createHash('sha256').update(rawOriginal).digest('hex').slice(0, 16);
                  commandFiles.push({ filePath: full, relativePath: relPath, rawContent: rawOriginal, mtimeMs: lst.mtimeMs, sha256: cmdHash });
                } else {
                  let layer = 'project-rule';
                  if (isMemoryFile) {
                    layer = 'agent-memory';
                  } else if (isClaudeMd) {
                    layer = (relPath === 'CLAUDE.md' || relPath === '.claude/CLAUDE.md') ? 'project-claude' : 'nested-claude';
                    if (sourceLibrary === 'claude-global') layer = 'global-claude';
                  } else if (sourceLibrary === 'claude-global') {
                    layer = 'user-rule';
                  }
                  ruleFiles.push({ filePath: full, relativePath: relPath, rawContent, layer, mtimeMs: lst.mtimeMs });
                }
              } catch {
                recordInaccessible(full);
              }
            }
          }
        }
      };

      walkLibrary(rootDir, 0);

      // Parse hooks & MCP servers inside the scanned root (env KEY NAMES only)
      const collectHooksFromObj = (obj, scope, sourcePath, pluginName) => {
        const rawHooks = obj && typeof obj.hooks === 'object' ? obj.hooks : null;
        if (!rawHooks) return;
        for (const [eventName, entries] of Object.entries(rawHooks)) {
          if (!Array.isArray(entries)) continue;
          for (const entry of entries) {
            const matcher = entry && typeof entry.matcher === 'string' ? entry.matcher : undefined;
            const inner = Array.isArray(entry?.hooks) ? entry.hooks : (entry?.command || entry?.url ? [entry] : []);
            for (const h of inner) {
              if (!h || typeof h !== 'object') continue;
              const type = typeof h.type === 'string' ? h.type : 'command';
              const cmd = typeof h.command === 'string' ? h.command : (typeof h.url === 'string' ? h.url : '');
              if (!cmd) continue;
              const envVarNames = h.env && typeof h.env === 'object' ? Object.keys(h.env) : [];
              envVarNames.forEach((k) => redactedKeys.add(k));
              const sanitizedRaw = { ...h };
              if (h.env && typeof h.env === 'object') {
                sanitizedRaw.env = Object.fromEntries(envVarNames.map((k) => [k, '[REDACTED]']));
              }
              if (typeof sanitizedRaw.command === 'string') {
                sanitizedRaw.command = redactBridgeSecrets(sanitizedRaw.command);
              }
              hooks.push({
                event: eventName,
                matcher,
                type,
                commandOrUrl: redactBridgeSecrets(cmd),
                timeoutMs: typeof h.timeout === 'number' ? h.timeout * 1000 : (typeof h.timeoutMs === 'number' ? h.timeoutMs : undefined),
                scope,
                sourcePath,
                envVarNames,
                rawConfig: sanitizedRaw,
                async: h.async === true,
                ...(pluginName ? { pluginName } : {}),
              });
            }
          }
        }
      };

      const settingsCandidates = [
        { file: path.join(rootDir, 'settings.json'), scope: sourceLibrary === 'claude-global' ? 'user' : 'project' },
        { file: path.join(rootDir, '.claude', 'settings.json'), scope: 'project' },
        { file: path.join(rootDir, '.claude', 'settings.local.json'), scope: 'local' },
      ];
      for (const sc of settingsCandidates) {
        const obj = readJsonSafe(sc.file);
        if (!obj) continue;
        collectRedactedEnvKeys(obj, redactedKeys);
        collectHooksFromObj(obj, sc.scope, sc.file);
      }

      const mcpCandidates = [
        { file: path.join(rootDir, '.mcp.json'), label: '.mcp.json', scope: sourceLibrary === 'claude-global' ? 'user' : 'project' },
        { file: path.join(rootDir, '.claude', '.mcp.json'), label: '.claude/.mcp.json', scope: 'project' },
      ];
      for (const mc of mcpCandidates) {
        const obj = readJsonSafe(mc.file);
        const map = obj?.mcpServers;
        if (!map || typeof map !== 'object') continue;
        for (const [name, cfg] of Object.entries(map)) {
          if (!cfg || typeof cfg !== 'object') continue;
          const envVarNames = cfg.env && typeof cfg.env === 'object' ? Object.keys(cfg.env) : [];
          const headersRedacted = cfg.headers && typeof cfg.headers === 'object' ? Object.keys(cfg.headers) : [];
          envVarNames.forEach((k) => redactedKeys.add(k));
          mcpServers.push({
            name,
            transport: typeof cfg.type === 'string' ? cfg.type : (cfg.url ? 'http' : 'stdio'),
            command: typeof cfg.command === 'string' ? cfg.command : undefined,
            args: Array.isArray(cfg.args) ? cfg.args.map(String) : undefined,
            url: typeof cfg.url === 'string' ? cfg.url : undefined,
            envVarNames,
            headersRedacted,
            source: mc.label,
            sourcePath: mc.file,
            scope: mc.scope,
          });
        }
      }

      // Discover plugin directories & manifests (never auto-activates)
      const pluginBaseDirs = [
        { dir: path.join(rootDir, '.claude', 'plugins'), scope: 'project' },
        { dir: path.join(rootDir, 'plugins'), scope: sourceLibrary === 'claude-global' ? 'user' : 'project' },
      ];
      const seenPluginPaths = new Set();
      for (const pb of pluginBaseDirs) {
        if (!fs.existsSync(pb.dir)) continue;
        let items = [];
        try { items = fs.readdirSync(pb.dir, { withFileTypes: true }); } catch { continue; }
        for (const item of items) {
          if (!item.isDirectory()) continue;
          const pDir = path.join(pb.dir, item.name);
          if (seenPluginPaths.has(pDir)) continue;
          seenPluginPaths.add(pDir);
          const manifestRaw = readJsonSafe(path.join(pDir, '.claude-plugin', 'plugin.json')) || readJsonSafe(path.join(pDir, 'plugin.json')) || undefined;
          const pName = manifestRaw?.name || item.name;
          const countFiles = (sub, matchFn) => {
            const target = path.join(pDir, sub);
            if (!fs.existsSync(target)) return 0;
            let count = 0;
            const walkCount = (d, depth) => {
              if (depth > 4) return;
              let ents = [];
              try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
              for (const e of ents) {
                const full = path.join(d, e.name);
                if (e.isDirectory()) walkCount(full, depth + 1);
                else if (e.isFile() && matchFn(e.name.toLowerCase())) count++;
              }
            };
            walkCount(target, 0);
            return count;
          };
          const skillCount = countFiles('skills', (n) => n === 'skill.md');
          const agentCount = countFiles('agents', (n) => n.endsWith('.md'));
          const commandCount = countFiles('commands', (n) => n.endsWith('.md'));
          const collectMdFiles = (sub, matchFn, maxItems) => {
            const target = path.join(pDir, sub);
            const found = [];
            if (!fs.existsSync(target)) return found;
            const walkBundle = (d, depth) => {
              if (depth > 4 || found.length >= maxItems) return;
              let ents = [];
              try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
              for (const e of ents) {
                if (found.length >= maxItems) break;
                const full = path.join(d, e.name);
                if (e.isSymbolicLink && e.isSymbolicLink()) continue;
                if (e.isDirectory()) walkBundle(full, depth + 1);
                else if (e.isFile() && matchFn(e.name.toLowerCase())) {
                  const readRes = readUtf8Bounded(full);
                  if (readRes) {
                    const rel = path.relative(pDir, full).replace(/\\\\/g, '/');
                    const baseName = e.name.toLowerCase() === 'skill.md' ? path.basename(path.dirname(full)) : path.basename(e.name, path.extname(e.name));
                    found.push({
                      name: baseName,
                      relativePath: rel,
                      filePath: full,
                      rawContent: redactBridgeSecrets(readRes.content),
                    });
                  }
                }
              }
            };
            walkBundle(target, 0);
            return found;
          };
          const bSkills = collectMdFiles('skills', (n) => n === 'skill.md', 40);
          const bAgents = collectMdFiles('agents', (n) => n.endsWith('.md'), 40);
          const bCommands = collectMdFiles('commands', (n) => n.endsWith('.md'), 40);
          const pHooks = readJsonSafe(path.join(pDir, 'hooks', 'hooks.json'));
          if (pHooks) collectHooksFromObj(pHooks, 'plugin', path.join(pDir, 'hooks', 'hooks.json'), pName);
          const hookCount = pHooks && pHooks.hooks && typeof pHooks.hooks === 'object' ? Object.keys(pHooks.hooks).length : 0;
          const pMcp = readJsonSafe(path.join(pDir, '.mcp.json'));
          if (pMcp && pMcp.mcpServers && typeof pMcp.mcpServers === 'object') {
            collectRedactedEnvKeys(pMcp, redactedKeys);
          }
          const mcpCount = pMcp && pMcp.mcpServers && typeof pMcp.mcpServers === 'object' ? Object.keys(pMcp.mcpServers).length : 0;
          const sanitizedMcpJson = pMcp && pMcp.mcpServers && typeof pMcp.mcpServers === 'object'
            ? {
                mcpServers: Object.fromEntries(
                  Object.entries(pMcp.mcpServers).map(([mKey, mVal]) => {
                    if (!mVal || typeof mVal !== 'object') return [mKey, mVal];
                    const clean = { ...mVal };
                    if (clean.env && typeof clean.env === 'object') {
                      clean.env = Object.fromEntries(Object.keys(clean.env).map((ek) => [ek, '[REDACTED]']));
                    }
                    if (clean.headers && typeof clean.headers === 'object') {
                      clean.headers = Object.fromEntries(Object.keys(clean.headers).map((hk) => [hk, '[REDACTED]']));
                    }
                    return [mKey, clean];
                  })
                ),
              }
            : undefined;
          plugins.push({
            id: pName + '@' + pb.scope,
            name: pName,
            path: pDir,
            scope: pb.scope,
            manifestRaw,
            bundle: {
              ...(bSkills.length ? { skills: bSkills } : {}),
              ...(bAgents.length ? { agents: bAgents } : {}),
              ...(bCommands.length ? { commands: bCommands } : {}),
              ...(pHooks ? { hooksJson: pHooks } : {}),
              ...(sanitizedMcpJson ? { mcpJson: sanitizedMcpJson } : {}),
            },
            hasSkills: bSkills.length > 0,
            hasAgents: bAgents.length > 0,
            hasCommands: bCommands.length > 0,
            hasHooks: hookCount > 0,
            hasMcp: mcpCount > 0,
            skillCount: bSkills.length,
            agentCount: bAgents.length,
            commandCount: bCommands.length,
            hookCount,
            mcpCount,
          });
        }
      }

      // Discover .claude-plugin/marketplace.json manifests (read-only)
      const marketplaces = [];
      const marketplaceCandidates = [
        path.join(rootDir, '.claude-plugin', 'marketplace.json'),
        path.join(rootDir, '.claude', '.claude-plugin', 'marketplace.json'),
        path.join(rootDir, '.claude', 'plugins', 'marketplace.json'),
      ];
      for (const mp of marketplaceCandidates) {
        const mObj = readJsonSafe(mp);
        if (mObj && typeof mObj === 'object') {
          marketplaces.push({
            name: typeof mObj.name === 'string' ? mObj.name : path.basename(path.dirname(mp)),
            sourcePath: mp,
            raw: mObj,
          });
        }
      }

      sendJson(res, 200, {
        root: rootDir,
        sourceLibrary,
        directoriesSeen,
        skillFiles,
        agentFiles,
        commandFiles,
        ruleFiles,
        hooks,
        mcpServers,
        plugins,
        marketplaces,
        redactedEnvKeys: Array.from(redactedKeys).sort(),
        inaccessibleCount,
        inaccessiblePaths,
        symlinkSkippedCount,
        skippedDirs,
        truncated,
        scannedAt: Date.now(),
      });
      return;
    }

    // Read a single skill/agent/command/rule or companion resource strictly inside an approved root
    if (req.method === 'POST' && url.pathname === '/ext/read-resource') {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const target = safeResolveInRoot(rootDir, body.path);
      if (!fs.existsSync(target)) {
        sendJson(res, 404, { error: 'Resource not found.' });
        return;
      }
      const stat = fs.statSync(target);
      if (!stat.isFile()) {
        sendJson(res, 400, { error: 'Target is not a file.' });
        return;
      }
      if (stat.size > 2 * 1024 * 1024) {
        sendJson(res, 413, { error: 'Resource exceeds 2 MB limit.' });
        return;
      }
      const content = fs.readFileSync(target, 'utf8');
      sendJson(res, 200, { path: target, size: stat.size, mtimeMs: stat.mtimeMs, content });
      return;
    }

    // Safely copy a skill directory into TriCode-managed library (never modifies original!)
    if (req.method === 'POST' && url.pathname === '/ext/import-copy') {
      const body = await readJson(req);
      const srcRoot = findApprovedRoot(body.sourceRoot);
      const dstRoot = findApprovedRoot(body.destRoot);
      const srcDir = safeResolveInRoot(srcRoot, body.sourceDir);
      const slug = String(body.slug || path.basename(srcDir)).replace(/[^a-zA-Z0-9._-]+/g, '-').slice(0, 80);
      if (!slug || slug === '.' || slug === '..') {
        sendJson(res, 400, { error: 'Invalid target skill slug.' });
        return;
      }
      if (!fs.existsSync(srcDir) || !fs.statSync(srcDir).isDirectory()) {
        sendJson(res, 404, { error: 'Source skill directory not found.' });
        return;
      }
      const managedBase = safeResolveInRoot(dstRoot, '.tricode/skills');
      const targetDir = safeResolveInRoot(dstRoot, path.join('.tricode/skills', slug));
      const realSrcKey = normalizeRootKey(realpathOrNearestAncestor(srcDir));
      const realDstKey = normalizeRootKey(realpathOrNearestAncestor(targetDir));
      const srcWithSep = realSrcKey.endsWith(path.sep) ? realSrcKey : realSrcKey + path.sep;
      if (realDstKey === realSrcKey || realDstKey.startsWith(srcWithSep)) {
        sendJson(res, 400, { error: 'Cannot copy a skill directory into itself.' });
        return;
      }
      fs.mkdirSync(managedBase, { recursive: true });
      let filesCopied = 0;
      let skippedSymlinks = 0;
      let skippedLargeFiles = 0;
      const copySafeDir = (from, to, depth) => {
        if (depth > 6) return;
        fs.mkdirSync(to, { recursive: true });
        for (const ent of fs.readdirSync(from, { withFileTypes: true })) {
          const srcItem = path.join(from, ent.name);
          const dstItem = path.join(to, ent.name);
          const lst = fs.lstatSync(srcItem);
          if (lst.isSymbolicLink()) { skippedSymlinks++; continue; }
          if (lst.isDirectory()) copySafeDir(srcItem, dstItem, depth + 1);
          else if (lst.isFile()) {
            if (lst.size <= 5 * 1024 * 1024) {
              fs.copyFileSync(srcItem, dstItem);
              filesCopied++;
            } else {
              skippedLargeFiles++;
            }
          }
        }
      };
      copySafeDir(srcDir, targetDir, 0);
      sendJson(res, 200, {
        ok: true,
        copiedTo: targetDir,
        skillFile: path.join(targetDir, 'SKILL.md'),
        filesCopied,
        skippedSymlinks,
        skippedLargeFiles,
      });
      return;
    }

    // Execute a configured command hook with JSON stdin, timeout, process-tree kill, and secret redaction
    if (req.method === 'POST' && url.pathname === '/ext/hook-exec') {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const command = String(body.command || '').trim();
      if (!command) {
        sendJson(res, 400, { error: 'Hook command is empty.' });
        return;
      }
      const timeoutMs = Math.min(Math.max(Number(body.timeoutMs || 15000), 1000), 120000);
      const stdinJson = typeof body.stdinJson === 'string' ? body.stdinJson : '{}';
      const isWin = process.platform === 'win32';
      const bin = resolveWindowsShellBin();
      const args = isWin ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-lc', command];

      const result = await new Promise((resolve) => {
        let stdout = '';
        let stderr = '';
        let timedOut = false;
        let finished = false;
        const done = (payload) => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          resolve(payload);
        };
        let child;
        try {
          const safeEnv = {};
          for (const [ek, ev] of Object.entries(process.env)) {
            if (!/(TOKEN|SECRET|API[_-]?KEY|PASSWORD|CREDENTIAL|PRIVATE[_-]?KEY)/i.test(ek)) {
              safeEnv[ek] = ev;
            }
          }
          safeEnv.CLAUDE_PROJECT_DIR = rootDir;
          child = spawn(bin, args, {
            cwd: rootDir,
            windowsHide: true,
            shell: false,
            env: safeEnv,
            stdio: ['pipe', 'pipe', 'pipe'],
          });
        } catch (err) {
          done({ exitCode: 1, stdout: '', stderr: err instanceof Error ? err.message : String(err), timedOut: false });
          return;
        }
        const timer = setTimeout(() => {
          timedOut = true;
          if (child.pid) {
            if (isWin) {
              try { execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => {}); } catch {}
            } else {
              try { child.kill('SIGKILL'); } catch {}
            }
          }
          done({ exitCode: 124, stdout, stderr: (stderr + '\\nHook timed out').trim(), timedOut: true });
        }, timeoutMs);

        if (child.stdin) {
          child.stdin.on('error', () => {});
          child.stdin.write(stdinJson, 'utf8');
          child.stdin.end();
        }
        child.stdout.on('data', (d) => { if (stdout.length < MAX_STDERR_BYTES) stdout += d.toString('utf8'); });
        child.stderr.on('data', (d) => { if (stderr.length < MAX_STDERR_BYTES) stderr += d.toString('utf8'); });
        child.on('error', (err) => done({ exitCode: 1, stdout, stderr: err.message, timedOut: false }));
        child.on('close', (code) => done({ exitCode: code ?? 0, stdout, stderr, timedOut }));
      });

      sendJson(res, 200, {
        exitCode: result.exitCode,
        stdout: redactBridgeSecrets(result.stdout.slice(0, 8192)),
        stderr: redactBridgeSecrets(result.stderr.slice(0, 8192)),
        timedOut: result.timedOut,
      });
      return;
    }

    // Explicit trust-gated MCP session pool & JSON-RPC 2.0 helpers (stdio + Streamable HTTP/SSE)
    // Shared across BOTH Claude Code Terminal and Automatic CLI — connect once, use everywhere.
    if (!globalThis.__tricodeMcpSessions) {
      globalThis.__tricodeMcpSessions = new Map();
      const cleanupAllMcp = () => {
        for (const [, sess] of globalThis.__tricodeMcpSessions) {
          try { sess.child?.kill('SIGKILL'); } catch {}
        }
        globalThis.__tricodeMcpSessions.clear();
      };
      const shutdownBridge = () => {
        cleanupAllActiveProcesses();
        cleanupAllMcp();
      };
      process.once('exit', shutdownBridge);
      process.once('SIGINT', () => { shutdownBridge(); process.exit(0); });
      process.once('SIGTERM', () => { shutdownBridge(); process.exit(0); });
    }
    const mcpSessions = globalThis.__tricodeMcpSessions;
    const isBlockedMetadataHost = (rawUrl) => {
      try {
        const u = new URL(rawUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Only http/https MCP endpoints are permitted.';
        const h = u.hostname.toLowerCase().replace(/^\\[|\\]$/g, '');
        if (h === '169.254.169.254' || h === 'metadata.google.internal' || h.startsWith('169.254.')) {
          return 'Cloud metadata endpoints are blocked for security.';
        }
        return null;
      } catch {
        return 'Invalid MCP endpoint URL.';
      }
    };
    const buildSafeMcpEnv = () => {
      const clean = {};
      const secretRe = /(TOKEN|SECRET|API[_-]?KEY|PASSWORD|CREDENTIAL|PRIVATE[_-]?KEY)/i;
      for (const [k, v] of Object.entries(process.env)) {
        if (!secretRe.test(k) && typeof v === 'string') clean[k] = v;
      }
      return clean;
    };
    const parseMcpHttpBody = async (httpRes) => {
      const sessionId = httpRes.headers.get('mcp-session-id') || undefined;
      const ct = (httpRes.headers.get('content-type') || '').toLowerCase();
      const text = await httpRes.text();
      if (!text.trim()) return { sessionId, json: {} };
      if (ct.includes('text/event-stream') || text.startsWith('event:') || text.startsWith('data:')) {
        const lines = text.split(/\\r?\\n/);
        for (let i = lines.length - 1; i >= 0; i--) {
          const line = lines[i].trim();
          if (!line.startsWith('data:')) continue;
          const payload = line.slice(5).trim();
          if (!payload || payload === '[DONE]') continue;
          try { return { sessionId, json: JSON.parse(payload) }; } catch {}
        }
        return { sessionId, error: 'SSE stream returned no valid JSON-RPC frame.' };
      }
      try { return { sessionId, json: JSON.parse(text) }; } catch (e) { return { sessionId, error: e.message }; }
    };
    const httpMcpRpc = async (targetUrl, method, params, sessionId, timeoutMs = 15000) => {
      const ac = new AbortController();
      const t = setTimeout(() => ac.abort(), timeoutMs);
      try {
        const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
        if (sessionId) headers['mcp-session-id'] = sessionId;
        const r = await fetch(targetUrl, {
          method: 'POST',
          headers,
          body: JSON.stringify({ jsonrpc: '2.0', id: Math.floor(Math.random() * 1e6) + 1, method, params: params || {} }),
          signal: ac.signal,
          redirect: 'manual',
        });
        if (r.status === 401 || r.status === 403) {
          return { ok: false, status: 'auth_required', error: 'MCP endpoint returned HTTP ' + r.status };
        }
        if (!r.ok) {
          return { ok: false, status: 'error', error: 'MCP endpoint returned HTTP ' + r.status };
        }
        const parsed = await parseMcpHttpBody(r);
        if (parsed.error) return { ok: false, status: 'error', error: parsed.error, sessionId: parsed.sessionId };
        if (parsed.json?.error) return { ok: false, status: 'error', error: parsed.json.error.message || 'MCP RPC error', sessionId: parsed.sessionId };
        return { ok: true, result: parsed.json?.result || {}, sessionId: parsed.sessionId };
      } catch (err) {
        return { ok: false, status: 'error', error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)) };
      } finally {
        clearTimeout(t);
      }
    };
    const getOrStartStdioSession = async (sessionKey, command, mcpArgs, cwdDir) => {
      const existing = mcpSessions.get(sessionKey);
      if (existing && existing.child && !existing.child.killed && existing.child.exitCode === null) {
        return existing;
      }
      const child = spawn(command, mcpArgs, {
        cwd: cwdDir,
        env: buildSafeMcpEnv(),
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const pending = new Map();
      let outBuf = '';
      let errBuf = '';
      let nextId = 1;
      child.stderr.on('data', (d) => { if (errBuf.length < 4096) errBuf += d.toString('utf8'); });
      child.stdout.on('data', (d) => {
        outBuf += d.toString('utf8');
        const lines = outBuf.split(/\\r?\\n/);
        outBuf = lines.pop() || '';
        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith('{')) continue;
          try {
            const msg = JSON.parse(t);
            if (typeof msg.id === 'number' && pending.has(msg.id)) {
              const p = pending.get(msg.id);
              pending.delete(msg.id);
              clearTimeout(p.timer);
              if (msg.error) p.resolve({ ok: false, error: redactBridgeSecrets(msg.error.message || 'MCP RPC error') });
              else p.resolve({ ok: true, result: msg.result || {} });
            }
          } catch {}
        }
      });
      const onDead = (reason) => {
        mcpSessions.delete(sessionKey);
        for (const [, p] of pending) {
          clearTimeout(p.timer);
          p.resolve({ ok: false, error: redactBridgeSecrets(reason || errBuf || 'MCP stdio process closed') });
        }
        pending.clear();
      };
      child.on('error', (err) => onDead(err.message));
      child.on('close', (code) => onDead(errBuf || ('MCP process exited with code ' + code)));
      const rpc = (method, params, timeoutMs = 15000) => new Promise((resolve) => {
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          resolve({ ok: false, error: 'MCP stdio request timed out (' + method + ')' });
        }, timeoutMs);
        pending.set(id, { resolve, timer });
        try {
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\\n');
        } catch (err) {
          clearTimeout(timer);
          pending.delete(id);
          resolve({ ok: false, error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)) });
        }
      });
      const notify = (method, params) => {
        try { child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method, params: params || {} }) + '\\n'); } catch {}
      };
      const sess = { child, rpc, notify, stderr: () => redactBridgeSecrets(errBuf) };
      mcpSessions.set(sessionKey, sess);
      const init = await rpc('initialize', {
        protocolVersion: '2025-03-26',
        capabilities: { tools: {}, resources: {}, prompts: {} },
        clientInfo: { name: 'tricode-studio', version: '1.0' },
      }, 10000);
      if (!init.ok) {
        try { child.kill('SIGKILL'); } catch {}
        mcpSessions.delete(sessionKey);
        return { error: init.error || sess.stderr() || 'MCP initialize failed' };
      }
      notify('notifications/initialized', {});
      sess.initResult = init.result;
      return sess;
    };

    if (req.method === 'POST' && url.pathname === '/ext/mcp-probe') {
      const body = await readJson(req);
      if (body.trusted !== true) {
        sendJson(res, 403, { ok: false, status: 'untrusted', error: 'MCP server must be explicitly marked trusted before connecting.' });
        return;
      }
      const transport = String(body.transport || 'stdio').toLowerCase();
      const serverKey = String(body.serverId || body.url || body.command || 'default');
      if (transport === 'http' || transport === 'sse') {
        const targetUrl = String(body.url || '').trim();
        const urlErr = isBlockedMetadataHost(targetUrl);
        if (urlErr) { sendJson(res, 400, { ok: false, error: urlErr }); return; }
        const init = await httpMcpRpc(targetUrl, 'initialize', {
          protocolVersion: '2025-03-26',
          capabilities: { tools: {}, resources: {}, prompts: {} },
          clientInfo: { name: 'tricode-studio', version: '1.0' },
        }, undefined, 10000);
        if (!init.ok) { sendJson(res, 200, { ok: false, status: init.status || 'error', error: init.error }); return; }
        const sid = init.sessionId;
        const toolsRes = await httpMcpRpc(targetUrl, 'tools/list', {}, sid, 8000);
        const resRes = await httpMcpRpc(targetUrl, 'resources/list', {}, sid, 6000);
        const tmplRes = await httpMcpRpc(targetUrl, 'resources/templates/list', {}, sid, 6000);
        const prmRes = await httpMcpRpc(targetUrl, 'prompts/list', {}, sid, 6000);
        sendJson(res, 200, {
          ok: true,
          status: 'connected',
          sessionId: sid,
          protocolVersion: init.result?.protocolVersion || '2025-03-26',
          serverVersion: init.result?.serverInfo?.version,
          capabilities: init.result?.capabilities || {},
          tools: Array.isArray(toolsRes.result?.tools) ? toolsRes.result.tools : [],
          resources: Array.isArray(resRes.result?.resources) ? resRes.result.resources : [],
          resourceTemplates: Array.isArray(tmplRes.result?.resourceTemplates) ? tmplRes.result.resourceTemplates : [],
          prompts: Array.isArray(prmRes.result?.prompts) ? prmRes.result.prompts : [],
        });
        return;
      }

      const command = String(body.command || '').trim();
      const mcpArgs = Array.isArray(body.args) ? body.args.map(String) : [];
      if (!command) { sendJson(res, 400, { ok: false, error: 'MCP stdio command is required.' }); return; }
      const rootDir = body.root ? findApprovedRoot(body.root) : WORKSPACE_ROOT;
      const sess = await getOrStartStdioSession(serverKey, command, mcpArgs, rootDir);
      if (!sess || sess.error) {
        sendJson(res, 200, { ok: false, status: 'error', error: sess?.error || 'Failed to start stdio MCP server.' });
        return;
      }
      const toolsRes = await sess.rpc('tools/list', {}, 8000);
      const resRes = await sess.rpc('resources/list', {}, 6000);
      const tmplRes = await sess.rpc('resources/templates/list', {}, 6000);
      const prmRes = await sess.rpc('prompts/list', {}, 6000);
      sendJson(res, 200, {
        ok: true,
        status: 'connected',
        sessionId: serverKey,
        protocolVersion: sess.initResult?.protocolVersion || '2025-03-26',
        serverVersion: sess.initResult?.serverInfo?.version,
        capabilities: sess.initResult?.capabilities || {},
        tools: Array.isArray(toolsRes.result?.tools) ? toolsRes.result.tools : [],
        resources: Array.isArray(resRes.result?.resources) ? resRes.result.resources : [],
        resourceTemplates: Array.isArray(tmplRes.result?.resourceTemplates) ? tmplRes.result.resourceTemplates : [],
        prompts: Array.isArray(prmRes.result?.prompts) ? prmRes.result.prompts : [],
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/ext/mcp-call') {
      const body = await readJson(req);
      if (body.trusted !== true) { sendJson(res, 403, { ok: false, error: 'MCP server must be trusted before calling tools.' }); return; }
      const transport = String(body.transport || 'stdio').toLowerCase();
      const toolName = String(body.toolName || '').trim();
      const toolArgs = body.args && typeof body.args === 'object' ? body.args : {};
      if (!toolName) { sendJson(res, 400, { ok: false, error: 'toolName is required.' }); return; }
      if (transport === 'http' || transport === 'sse') {
        const targetUrl = String(body.url || '').trim();
        const urlErr = isBlockedMetadataHost(targetUrl);
        if (urlErr) { sendJson(res, 400, { ok: false, error: urlErr }); return; }
        const callRes = await httpMcpRpc(targetUrl, 'tools/call', { name: toolName, arguments: toolArgs }, body.sessionId, Number(body.timeoutMs || 20000));
        if (!callRes.ok) { sendJson(res, 200, { ok: false, isError: true, error: callRes.error }); return; }
        sendJson(res, 200, { ok: true, isError: Boolean(callRes.result?.isError), content: callRes.result?.content || [], structuredContent: callRes.result?.structuredContent });
        return;
      }
      const serverKey = String(body.serverId || body.command || 'default');
      const command = String(body.command || '').trim();
      const mcpArgs = Array.isArray(body.argsList) ? body.argsList.map(String) : [];
      const rootDir = body.root ? findApprovedRoot(body.root) : WORKSPACE_ROOT;
      const sess = mcpSessions.get(serverKey) || (command ? await getOrStartStdioSession(serverKey, command, mcpArgs, rootDir) : null);
      if (!sess || sess.error) { sendJson(res, 200, { ok: false, isError: true, error: sess?.error || 'MCP stdio session is not connected.' }); return; }
      const callRes = await sess.rpc('tools/call', { name: toolName, arguments: toolArgs }, Number(body.timeoutMs || 20000));
      if (!callRes.ok) { sendJson(res, 200, { ok: false, isError: true, error: callRes.error }); return; }
      sendJson(res, 200, { ok: true, isError: Boolean(callRes.result?.isError), content: callRes.result?.content || [], structuredContent: callRes.result?.structuredContent });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/ext/mcp-resource') {
      const body = await readJson(req);
      if (body.trusted !== true) { sendJson(res, 403, { ok: false, error: 'MCP server must be trusted before reading resources.' }); return; }
      const transport = String(body.transport || 'stdio').toLowerCase();
      const uri = String(body.uri || '').trim();
      if (!uri) { sendJson(res, 400, { ok: false, error: 'Resource URI is required.' }); return; }
      if (transport === 'http' || transport === 'sse') {
        const targetUrl = String(body.url || '').trim();
        const urlErr = isBlockedMetadataHost(targetUrl);
        if (urlErr) { sendJson(res, 400, { ok: false, error: urlErr }); return; }
        const rr = await httpMcpRpc(targetUrl, 'resources/read', { uri }, body.sessionId, 12000);
        if (!rr.ok) { sendJson(res, 200, { ok: false, error: rr.error }); return; }
        sendJson(res, 200, { ok: true, contents: Array.isArray(rr.result?.contents) ? rr.result.contents : [] });
        return;
      }
      const sess = mcpSessions.get(String(body.serverId || body.command || 'default'));
      if (!sess) { sendJson(res, 200, { ok: false, error: 'MCP stdio session is not connected.' }); return; }
      const rr = await sess.rpc('resources/read', { uri }, 12000);
      if (!rr.ok) { sendJson(res, 200, { ok: false, error: rr.error }); return; }
      sendJson(res, 200, { ok: true, contents: Array.isArray(rr.result?.contents) ? rr.result.contents : [] });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/ext/mcp-prompt') {
      const body = await readJson(req);
      if (body.trusted !== true) { sendJson(res, 403, { ok: false, error: 'MCP server must be trusted before retrieving prompts.' }); return; }
      const transport = String(body.transport || 'stdio').toLowerCase();
      const name = String(body.name || '').trim();
      if (!name) { sendJson(res, 400, { ok: false, error: 'Prompt name is required.' }); return; }
      if (transport === 'http' || transport === 'sse') {
        const targetUrl = String(body.url || '').trim();
        const urlErr = isBlockedMetadataHost(targetUrl);
        if (urlErr) { sendJson(res, 400, { ok: false, error: urlErr }); return; }
        const pr = await httpMcpRpc(targetUrl, 'prompts/get', { name, arguments: body.arguments || {} }, body.sessionId, 12000);
        if (!pr.ok) { sendJson(res, 200, { ok: false, error: pr.error }); return; }
        sendJson(res, 200, { ok: true, description: pr.result?.description, messages: Array.isArray(pr.result?.messages) ? pr.result.messages : [] });
        return;
      }
      const sess = mcpSessions.get(String(body.serverId || body.command || 'default'));
      if (!sess) { sendJson(res, 200, { ok: false, error: 'MCP stdio session is not connected.' }); return; }
      const pr = await sess.rpc('prompts/get', { name, arguments: body.arguments || {} }, 12000);
      if (!pr.ok) { sendJson(res, 200, { ok: false, error: pr.error }); return; }
      sendJson(res, 200, { ok: true, description: pr.result?.description, messages: Array.isArray(pr.result?.messages) ? pr.result.messages : [] });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/ext/mcp-disconnect') {
      const body = await readJson(req);
      const key = String(body.serverId || body.command || '');
      const sess = key ? mcpSessions.get(key) : null;
      if (sess) {
        try { sess.child?.kill('SIGKILL'); } catch {}
        mcpSessions.delete(key);
      }
      sendJson(res, 200, { ok: true, disconnected: Boolean(sess) });
      return;
    }

    // Local binary & runtime dependency check (honest availability, fixed execFile args)
    if (req.method === 'GET' && url.pathname === '/ext/deps') {
      const checks = [
        { key: 'python', bin: process.platform === 'win32' ? 'python' : 'python3', args: ['--version'] },
        { key: 'node', bin: 'node', args: ['--version'] },
        { key: 'ffmpeg', bin: 'ffmpeg', args: ['-version'] },
        { key: 'ffprobe', bin: 'ffprobe', args: ['-version'] },
        { key: 'blender', bin: 'blender', args: ['--version'] },
        { key: 'git', bin: 'git', args: ['--version'] },
        { key: 'yt-dlp', bin: 'yt-dlp', args: ['--version'] },
        { key: 'whisper', bin: 'whisper', args: ['--help'] },
        { key: 'imagemagick', bin: 'magick', args: ['-version'] },
        { key: 'claude', bin: 'claude', args: ['--version'] },
        { key: 'powershell', bin: process.platform === 'win32' ? 'powershell.exe' : 'pwsh', args: ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'] },
      ];
      const probeBin = (spec) => new Promise((resolve) => {
        try {
          execFile(spec.bin, spec.args, { timeout: 3500, windowsHide: true }, (err, stdout, stderr) => {
            if (err) {
              resolve({ key: spec.key, available: false, detail: String(err.code || err.message || 'not found').slice(0, 80) });
              return;
            }
            const firstLine = String(stdout || stderr || '').split(/\\r?\\n/).find((l) => l.trim()) || '';
            resolve({ key: spec.key, available: true, version: firstLine.trim().slice(0, 80) });
          });
        } catch {
          resolve({ key: spec.key, available: false, detail: 'not found' });
        }
      });
      const results = await Promise.all(checks.map(probeBin));
      const statuses = {};
      for (const r of results) {
        statuses[r.key] = { available: r.available, version: r.version, detail: r.detail };
      }
      sendJson(res, 200, { ok: true, statuses, checkedAt: Date.now() });
      return;
    }

    // Extended root-jailed filesystem operations (Phase 10)
    if (req.method === 'POST' && url.pathname === '/fs/stat') {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const target = safeResolveInRoot(rootDir, body.path || '.');
      if (!fs.existsSync(target)) {
        sendJson(res, 200, { ok: true, exists: false, path: target });
        return;
      }
      const st = fs.statSync(target);
      sendJson(res, 200, {
        ok: true,
        exists: true,
        path: target,
        isFile: st.isFile(),
        isDirectory: st.isDirectory(),
        size: st.size,
        mtimeMs: Math.round(st.mtimeMs),
        ctimeMs: Math.round(st.ctimeMs),
        readonly: (st.mode & 0o200) === 0,
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/fs/move') {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const src = safeResolveInRoot(rootDir, body.from || body.src);
      const destRoot = body.destRoot ? findApprovedRoot(body.destRoot) : rootDir;
      const dest = safeResolveInRoot(destRoot, body.to || body.dest);
      if (!fs.existsSync(src)) {
        sendJson(res, 404, { ok: false, error: 'Source path does not exist.' });
        return;
      }
      if (fs.existsSync(dest) && body.overwrite !== true) {
        sendJson(res, 409, { ok: false, error: 'Destination already exists. Set overwrite: true to replace.' });
        return;
      }
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      try {
        fs.renameSync(src, dest);
      } catch (err) {
        if (err && err.code === 'EXDEV') {
          fs.copyFileSync(src, dest);
          fs.unlinkSync(src);
        } else {
          throw err;
        }
      }
      sendJson(res, 200, { ok: true, from: src, to: dest });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/fs/search') {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const query = String(body.query || '').trim();
      const lowerQ = query.toLowerCase();
      const includeContent = Boolean(body.includeContent);
      const maxResults = Math.min(Math.max(Number(body.maxResults || 60), 1), 200);
      if (!query) {
        sendJson(res, 400, { ok: false, error: 'query is required.' });
        return;
      }
      const matches = [];
      let scanned = 0;
      const walk = (dir, depth) => {
        if (depth > 5 || matches.length >= maxResults || scanned >= 1500) return;
        let items;
        try { items = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
        for (const item of items) {
          if (matches.length >= maxResults || scanned >= 1500) return;
          if (IGNORED_DIRS.has(item.name)) continue;
          const full = path.join(dir, item.name);
          const rel = path.relative(rootDir, full).replace(/\\\\/g, '/');
          if (item.isDirectory()) {
            walk(full, depth + 1);
          } else if (item.isFile()) {
            scanned++;
            if (rel.toLowerCase().includes(lowerQ)) {
              matches.push({ path: rel, matchType: 'filename' });
              continue;
            }
            if (includeContent) {
              try {
                const st = fs.statSync(full);
                if (st.size <= 512 * 1024) {
                  const content = fs.readFileSync(full, 'utf8');
                  const lines = content.split(/\\r?\\n/);
                  for (let i = 0; i < lines.length; i++) {
                    if (lines[i].toLowerCase().includes(lowerQ)) {
                      matches.push({
                        path: rel,
                        matchType: 'content',
                        line: i + 1,
                        snippet: redactBridgeSecrets(lines[i].trim().slice(0, 180)),
                      });
                      break;
                    }
                  }
                }
              } catch {}
            }
          }
        }
      };
      walk(rootDir, 0);
      sendJson(res, 200, { ok: true, matches, scannedFiles: scanned, truncated: scanned >= 1500 || matches.length >= maxResults });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/fs/watch-poll') {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const prev = body.previousSnapshot && typeof body.previousSnapshot === 'object' ? body.previousSnapshot : null;
      const { snapshot, totalFiles } = collectWatchSnapshot(rootDir, 800);
      const changes = [];
      if (prev) {
        for (const [k, v] of Object.entries(snapshot)) {
          if (!(k in prev)) changes.push({ path: k, kind: 'added' });
          else if (prev[k] !== v) changes.push({ path: k, kind: 'modified' });
        }
        for (const k of Object.keys(prev)) {
          if (!(k in snapshot)) changes.push({ path: k, kind: 'deleted' });
        }
      }
      sendJson(res, 200, { ok: true, root: rootDir, snapshot, totalFiles, changes: changes.slice(0, 100), checkedAt: Date.now() });
      return;
    }

    // Multi-source local developer tool discovery (Phase 10) — NEVER auto-installs anything
    if (req.method === 'POST' && url.pathname === '/tools/discover') {
      const body = await readJson(req);
      const requestedRoot = body.root ? findApprovedRoot(body.root) : WORKSPACE_ROOT;
      const overrides = body.overrides && typeof body.overrides === 'object' ? body.overrides : {};
      const probeBlender = Boolean(body.probeBlenderCapabilities);
      const filterIds = Array.isArray(body.toolIds) ? new Set(body.toolIds.map((x) => String(x).toLowerCase())) : null;

      const specs = [
        { id: 'blender', name: 'Blender', bins: ['blender'], args: ['--version'] },
        { id: 'ffmpeg', name: 'FFmpeg', bins: ['ffmpeg'], args: ['-version'] },
        { id: 'ffprobe', name: 'FFprobe', bins: ['ffprobe'], args: ['-version'] },
        { id: 'python', name: 'Python', bins: process.platform === 'win32' ? ['python', 'py', 'python3'] : ['python3', 'python'], args: ['--version'] },
        { id: 'node', name: 'Node.js', bins: ['node'], args: ['--version'] },
        { id: 'npm', name: 'npm', bins: process.platform === 'win32' ? ['npm.cmd', 'npm'] : ['npm'], args: ['--version'] },
        { id: 'git', name: 'Git', bins: ['git'], args: ['--version'] },
        { id: 'powershell', name: 'PowerShell', bins: process.platform === 'win32' ? ['pwsh.exe', 'powershell.exe'] : ['pwsh'], args: ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'] },
        { id: 'imagemagick', name: 'ImageMagick', bins: ['magick', 'convert'], args: ['-version'] },
        { id: 'yt-dlp', name: 'yt-dlp', bins: ['yt-dlp'], args: ['--version'] },
        { id: 'whisper', name: 'Whisper', bins: ['whisper'], args: ['--help'] },
        { id: 'claude', name: 'Claude CLI', bins: ['claude'], args: ['--version'] },
      ].filter((s) => !filterIds || filterIds.has(s.id));

      const results = await Promise.all(specs.map(async (spec) => {
        const overridePath = typeof overrides[spec.id] === 'string' ? overrides[spec.id].trim() : '';
        const candidates = resolveExecutableCandidates(spec.id, spec, requestedRoot, overridePath);
        let foundPath = '';
        let foundSource = 'missing';
        let probeRes = null;

        for (const cand of candidates) {
          let targetBin = cand.path;
          if (cand.source === 'path') {
            const located = await locateOnPath(cand.path);
            if (!located) continue;
            targetBin = located;
          } else if (!fs.existsSync(targetBin)) {
            continue;
          }
          const pr = await execProbe(targetBin, spec.args, 4000);
          if (pr.ok) {
            foundPath = targetBin;
            foundSource = cand.source;
            probeRes = pr;
            break;
          }
          if (pr.code === 'EACCES' || pr.code === 'EPERM') {
            return {
              id: spec.id,
              name: spec.name,
              installed: true,
              verified: false,
              status: 'permission_denied',
              executablePath: targetBin,
              source: cand.source,
              error: pr.error || 'Permission denied executing binary.',
            };
          }
          // Record first existing binary even if version check returned non-zero
          if (!foundPath && cand.source !== 'path') {
            foundPath = targetBin;
            foundSource = cand.source;
            probeRes = pr;
          }
        }

        if (!foundPath) {
          return {
            id: spec.id,
            name: spec.name,
            installed: false,
            verified: false,
            status: 'not_installed',
            source: 'missing',
            error: 'Executable not found on PATH or standard install locations.',
          };
        }
        if (!probeRes || !probeRes.ok) {
          return {
            id: spec.id,
            name: spec.name,
            installed: true,
            verified: false,
            status: 'installed_unverified',
            executablePath: foundPath,
            source: foundSource,
            error: probeRes ? probeRes.error : 'Version verification failed.',
          };
        }
        const combined = (probeRes.stdout || probeRes.stderr || '').trim();
        const version = parseToolVersion(spec.id, combined);
        const item = {
          id: spec.id,
          name: spec.name,
          installed: true,
          verified: true,
          status: 'installed_verified',
          executablePath: foundPath,
          source: foundSource,
          version: version || 'detected',
          rawVersionLine: combined.split(/\\r?\\n/).find((l) => l.trim())?.slice(0, 120) || '',
        };
        if (spec.id === 'blender' && probeBlender) {
          item.capabilities = await probeBlenderCapabilities(foundPath);
        }
        return item;
      }));

      const pythonVenvs = discoverPythonVenvs(requestedRoot);
      sendJson(res, 200, {
        ok: true,
        bridgeVersion: BRIDGE_VERSION,
        deviceName: os.hostname(),
        os: process.platform,
        arch: process.arch,
        root: requestedRoot,
        tools: results,
        pythonVenvs,
        checkedAt: Date.now(),
      });
      return;
    }

    // Structured local tool execution (shell: false, approved-root cwd, active process tracking, secret redaction)
    if (req.method === 'POST' && url.pathname === '/tools/exec') {
      const body = await readJson(req);
      const toolId = String(body.toolId || 'custom').trim().slice(0, 48);
      const executablePath = String(body.executablePath || '').trim();
      const args = Array.isArray(body.args) ? body.args.map((a) => String(a)) : [];
      const timeoutMs = Math.min(Math.max(Number(body.timeoutMs || 30000), 1000), 600000);
      const wantStream = Boolean(body.stream);
      const processId = String(body.processId || ('proc_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7)));

      if (!executablePath || isUncPath(executablePath) || isWindowsReservedName(executablePath)) {
        sendJson(res, 400, { ok: false, error: 'Valid non-UNC executablePath is required.' });
        return;
      }
      const rootDir = body.root ? findApprovedRoot(body.root) : WORKSPACE_ROOT;
      const cwd = body.cwd ? safeResolveInRoot(rootDir, body.cwd) : rootDir;
      if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
        sendJson(res, 400, { ok: false, error: 'Working directory does not exist or is not a directory.' });
        return;
      }

      const env = buildSanitizedToolEnv(body.env);
      const startedAt = Date.now();
      let timedOut = false;
      let cancelled = false;
      let stdoutAcc = '';
      let stderrAcc = '';
      const capBytes = 256 * 1024;

      let child;
      try {
        child = spawn(executablePath, args, {
          cwd,
          env,
          shell: false,
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        });
      } catch (err) {
        sendJson(res, 200, {
          ok: false,
          processId,
          toolId,
          exitCode: -1,
          stdout: '',
          stderr: '',
          error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)),
          durationMs: Date.now() - startedAt,
          timedOut: false,
          cancelled: false,
        });
        return;
      }

      if (typeof body.stdin === 'string' && child.stdin) {
        try { child.stdin.write(body.stdin); child.stdin.end(); } catch {}
      } else if (child.stdin) {
        try { child.stdin.end(); } catch {}
      }

      const unregister = registerActiveProcess({
        processId,
        pid: child.pid || 0,
        toolId,
        command: path.basename(executablePath) + ' ' + args.slice(0, 4).join(' '),
        cwd,
        startedAt,
        cancel: () => {
          cancelled = true;
          return killChildTree(child);
        },
      });

      const timer = setTimeout(() => {
        timedOut = true;
        killChildTree(child);
      }, timeoutMs);

      if (wantStream) {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
        });
        const emit = (obj) => {
          try { res.write('data: ' + JSON.stringify(obj) + '\\n\\n'); } catch {}
        };
        emit({ type: 'start', processId, pid: child.pid || 0, toolId, cwd, startedAt });
        child.stdout?.on('data', (chunk) => {
          const text = redactBridgeSecrets(chunk.toString('utf8'));
          if (stdoutAcc.length < capBytes) stdoutAcc += text.slice(0, capBytes - stdoutAcc.length);
          emit({ type: 'stdout', text });
        });
        child.stderr?.on('data', (chunk) => {
          const text = redactBridgeSecrets(chunk.toString('utf8'));
          if (stderrAcc.length < capBytes) stderrAcc += text.slice(0, capBytes - stderrAcc.length);
          emit({ type: 'stderr', text });
        });
        req.on('close', () => {
          if (!res.writableEnded) {
            cancelled = true;
            killChildTree(child);
          }
        });
        child.on('error', (err) => {
          clearTimeout(timer);
          unregister();
          emit({ type: 'exit', ok: false, processId, pid: child.pid || 0, exitCode: -1, error: redactBridgeSecrets(err.message), timedOut, cancelled, durationMs: Date.now() - startedAt });
          res.end();
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          unregister();
          emit({ type: 'exit', ok: code === 0 && !timedOut && !cancelled, processId, pid: child.pid || 0, exitCode: code ?? -1, timedOut, cancelled, durationMs: Date.now() - startedAt });
          res.end();
        });
        return;
      }

      await new Promise((resolve) => {
        child.stdout?.on('data', (chunk) => {
          if (stdoutAcc.length < capBytes) stdoutAcc += chunk.toString('utf8').slice(0, capBytes - stdoutAcc.length);
        });
        child.stderr?.on('data', (chunk) => {
          if (stderrAcc.length < capBytes) stderrAcc += chunk.toString('utf8').slice(0, capBytes - stderrAcc.length);
        });
        child.on('error', (err) => {
          stderrAcc += (stderrAcc ? '\\n' : '') + err.message;
          resolve(null);
        });
        child.on('close', (code) => {
          clearTimeout(timer);
          unregister();
          sendJson(res, 200, {
            ok: code === 0 && !timedOut && !cancelled,
            processId,
            pid: child.pid || 0,
            toolId,
            exitCode: code ?? -1,
            stdout: redactBridgeSecrets(stdoutAcc),
            stderr: redactBridgeSecrets(stderrAcc),
            timedOut,
            cancelled,
            durationMs: Date.now() - startedAt,
          });
          resolve(null);
        });
      });
      return;
    }

    // Output artifact verification inside approved roots (Phase 10)
    if (req.method === 'POST' && url.pathname === '/tools/verify-output') {
      const body = await readJson(req);
      const rootDir = findApprovedRoot(body.root);
      const targetPath = safeResolveInRoot(rootDir, body.outputPath || body.path || '');
      if (!fs.existsSync(targetPath)) {
        sendJson(res, 200, { ok: true, exists: false, isFile: false, size: 0, path: targetPath });
        return;
      }
      const st = fs.statSync(targetPath);
      sendJson(res, 200, {
        ok: true,
        exists: true,
        isFile: st.isFile(),
        size: st.size,
        mtimeMs: Math.round(st.mtimeMs),
        path: targetPath,
      });
      return;
    }

    // Phase 22 — Authenticated Desktop Automation Subsystem (strictly inherits Bearer token, Origin, loopback & root guards)
    if (req.method === 'GET' && url.pathname === '/desktop/capabilities') {
      const isWin = process.platform === 'win32';
      sendJson(res, 200, {
        available: isWin,
        platform: process.platform,
        backend: isWin ? 'powershell_uia' : 'windows_uia',
        uiAutomationAvailable: isWin,
        screenshotAvailable: isWin,
        appDiscoveryAvailable: isWin,
        keyboardAvailable: isWin,
        maxConcurrentSessions: 1,
        maxHeavyGuiApps: os.totalmem() >= 24 * 1024 ** 3 ? 2 : 1,
        reason: isWin
          ? undefined
          : 'Native Windows UI Automation requires running companion-bridge.mjs on Windows 10/11.',
        capturedAt: Date.now(),
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/desktop/apps/discover') {
      if (process.platform !== 'win32') {
        sendJson(res, 200, { ok: true, apps: [], platform: process.platform, note: 'Installed Windows app discovery is available only when bridge runs on Windows.' });
        return;
      }
      const psScript = [
        'Get-Process | Where-Object { $_.MainWindowTitle -and $_.MainWindowTitle.Length -gt 0 } |',
        'Select-Object Id, ProcessName, MainWindowTitle, Path | ConvertTo-Json -Compress',
      ].join(' ');
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], { timeout: 8000, windowsHide: true, shell: false }, (err, stdout) => {
        if (err) {
          sendJson(res, 500, { ok: false, apps: [], error: redactBridgeSecrets(err.message) });
          return;
        }
        try {
          const parsed = stdout && stdout.trim() ? JSON.parse(stdout.trim()) : [];
          const rows = Array.isArray(parsed) ? parsed : [parsed];
          const apps = rows.filter(Boolean).map((r) => ({
            id: String(r.ProcessName || 'app').toLowerCase() + '_' + String(r.Id || 0),
            name: String(r.ProcessName || 'Application'),
            executablePath: r.Path ? String(r.Path) : undefined,
            processId: Number(r.Id || 0),
            windowTitle: redactBridgeSecrets(String(r.MainWindowTitle || '')),
            running: true,
            installed: true,
            accessibilitySupport: 'partial',
            automationMethods: ['powershell_uia', 'windows_uia'],
            heavyGui: /blender|krita|gimp/i.test(String(r.ProcessName || '')),
          }));
          sendJson(res, 200, { ok: true, apps });
        } catch (parseErr) {
          sendJson(res, 500, { ok: false, apps: [], error: 'Failed to parse process discovery output.' });
        }
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/desktop/windows') {
      if (process.platform !== 'win32') {
        sendJson(res, 200, { ok: true, windows: [], platform: process.platform });
        return;
      }
      const body = await readJson(req);
      const pidFilter = Number(body.processId || 0);
      const psScript = [
        'Get-Process | Where-Object { $_.MainWindowHandle -ne 0 -and $_.MainWindowTitle } |',
        'Select-Object Id, ProcessName, MainWindowTitle, @{N="Handle";E={[string]$_.MainWindowHandle}} | ConvertTo-Json -Compress',
      ].join(' ');
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], { timeout: 8000, windowsHide: true, shell: false }, (err, stdout) => {
        if (err) {
          sendJson(res, 500, { ok: false, windows: [], error: redactBridgeSecrets(err.message) });
          return;
        }
        try {
          const parsed = stdout && stdout.trim() ? JSON.parse(stdout.trim()) : [];
          const rows = Array.isArray(parsed) ? parsed : [parsed];
          const windows = rows
            .filter((r) => r && (!pidFilter || Number(r.Id) === pidFilter))
            .map((r) => {
              const title = redactBridgeSecrets(String(r.MainWindowTitle || ''));
              const isCred = /credential|password|sign in.*password/i.test(title);
              const isUac = /user account control|windows security|smartscreen|bitlocker/i.test(title);
              return {
                windowId: 'hwnd_' + String(r.Handle || r.Id),
                processId: Number(r.Id || 0),
                appName: String(r.ProcessName || 'app'),
                title,
                focused: false,
                minimized: false,
                maximized: false,
                hasUnsavedIndicator: /\\*$/.test(title.trim()) || title.includes('Unsaved'),
                isPasswordOrCredentialDialog: isCred,
                isUacOrSecurityPrompt: isUac,
                accessibilitySupport: 'partial',
              };
            });
          sendJson(res, 200, { ok: true, windows });
        } catch {
          sendJson(res, 500, { ok: false, windows: [], error: 'Failed to parse window list.' });
        }
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/desktop/uia/tree') {
      if (process.platform !== 'win32') {
        sendJson(res, 200, { ok: false, elements: [], error: 'Windows UI Automation is only available on Windows.' });
        return;
      }
      const body = await readJson(req);
      const rawHandle = String(body.windowId || '').replace(/^hwnd_/, '');
      if (!/^\\d+$/.test(rawHandle)) {
        sendJson(res, 400, { ok: false, elements: [], error: 'Invalid numeric window handle.' });
        return;
      }
      const psScript = [
        'Add-Type -AssemblyName UIAutomationClient;',
        '$h = [IntPtr][int64]$env:TRICODE_HWND;',
        '$root = [System.Windows.Automation.AutomationElement]::FromHandle($h);',
        '$children = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition);',
        '$out = @(); $limit = [Math]::Min($children.Count, 120);',
        'for ($i = 0; $i -lt $limit; $i++) { $c = $children.Item($i); $cur = $c.Current;',
        '  $out += [pscustomobject]@{ elementId = "uia_" + $i; automationId = $cur.AutomationId; name = $cur.Name; role = $cur.ControlType.ProgrammaticName; enabled = $cur.IsEnabled; offscreen = $cur.IsOffscreen; isPassword = $cur.IsPassword } }',
        '$out | ConvertTo-Json -Compress',
      ].join(' ');
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        timeout: 9000,
        windowsHide: true,
        shell: false,
        env: { ...process.env, TRICODE_HWND: rawHandle },
      }, (err, stdout) => {
        if (err) {
          sendJson(res, 500, { ok: false, elements: [], error: redactBridgeSecrets(err.message) });
          return;
        }
        try {
          const parsed = stdout && stdout.trim() ? JSON.parse(stdout.trim()) : [];
          const rows = Array.isArray(parsed) ? parsed : [parsed];
          const elements = rows.filter(Boolean).map((e) => ({
            elementId: String(e.elementId || ''),
            automationId: e.automationId ? String(e.automationId) : undefined,
            name: e.isPassword ? '[REDACTED_PASSWORD_FIELD]' : redactBridgeSecrets(String(e.name || '')),
            role: String(e.role || 'ControlType.Unknown'),
            enabled: Boolean(e.enabled),
            offscreen: Boolean(e.offscreen),
            isPassword: Boolean(e.isPassword),
          }));
          sendJson(res, 200, { ok: true, elements });
        } catch {
          sendJson(res, 500, { ok: false, elements: [], error: 'Failed to parse UI Automation tree.' });
        }
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/desktop/action') {
      const body = await readJson(req);
      const action = String(body.action || '');
      const forbidden = ['uac_bypass', 'security_prompt_bypass', 'credential_extract', 'hidden_password_read', 'captcha_bypass', 'mfa_bypass', 'other_user_session', 'covert_monitoring'];
      if (forbidden.includes(action)) {
        sendJson(res, 403, { accepted: false, error: 'Blocked forbidden desktop security action.' });
        return;
      }
      if (action === 'coordinate_click' && !body.allowCoordinateFallback) {
        sendJson(res, 400, { accepted: false, error: 'Coordinate fallback is disabled unless explicitly enabled as low-reliability.' });
        return;
      }
      const supportedActions = [
        'focus_window', 'minimize_window', 'maximize_window', 'restore_window', 'close_window',
        'find_element', 'click_element', 'toggle_control', 'enter_text', 'type_text',
        'select_menu', 'select_dropdown', 'scroll_element', 'send_keys',
      ];
      if (!supportedActions.includes(action)) {
        sendJson(res, 400, { accepted: false, unsupported: true, error: 'Unsupported desktop action: ' + action });
        return;
      }
      if (process.platform !== 'win32') {
        sendJson(res, 200, { accepted: false, error: 'Live Windows GUI actions require running companion-bridge.mjs on Windows.' });
        return;
      }
      const rawHandle = String(body.windowId || '').replace(/^hwnd_/, '');
      if (!/^\\d+$/.test(rawHandle)) {
        sendJson(res, 400, { accepted: false, error: 'Invalid numeric window handle.' });
        return;
      }
      const env = { ...process.env, TRICODE_HWND: rawHandle, TRICODE_ACTION: action };
      let psScript = '';

      if (action === 'focus_window') {
        psScript = 'Add-Type -AssemblyName Microsoft.VisualBasic; $p = Get-Process | Where-Object { [string]$_.MainWindowHandle -eq $env:TRICODE_HWND } | Select-Object -First 1; if ($p) { [Microsoft.VisualBasic.Interaction]::AppActivate($p.Id); "OK" } else { "MISSING" }';
      } else if (action === 'minimize_window' || action === 'maximize_window' || action === 'restore_window' || action === 'close_window') {
        psScript = [
          'Add-Type -AssemblyName UIAutomationClient;',
          '$el = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr][int64]$env:TRICODE_HWND);',
          'if (-not $el) { "MISSING"; exit 0 }',
          '$wp = $el.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern);',
          'if ($env:TRICODE_ACTION -eq "minimize_window") { $wp.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Minimized); "OK" }',
          'elseif ($env:TRICODE_ACTION -eq "maximize_window") { $wp.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Maximized); "OK" }',
          'elseif ($env:TRICODE_ACTION -eq "restore_window") { $wp.SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Normal); "OK" }',
          'else { $wp.Close(); "OK" }',
        ].join(' ');
      } else if (action === 'send_keys') {
        const keys = String(body.keyCombo || '').slice(0, 64);
        if (!keys || !/^[a-zA-Z0-9 +^%{}()\\-_.]+$/.test(keys)) {
          sendJson(res, 400, { accepted: false, error: 'Unsupported or unsafe key combination.' });
          return;
        }
        env.TRICODE_KEYS = keys;
        psScript = 'Add-Type -AssemblyName System.Windows.Forms,Microsoft.VisualBasic; $p = Get-Process | Where-Object { [string]$_.MainWindowHandle -eq $env:TRICODE_HWND } | Select-Object -First 1; if (-not $p) { "MISSING"; exit 0 }; [Microsoft.VisualBasic.Interaction]::AppActivate($p.Id) | Out-Null; [System.Windows.Forms.SendKeys]::SendWait($env:TRICODE_KEYS); "OK"';
      } else {
        const elIdx = String(body.targetElementId || '').replace(/^uia_/, '');
        const hasIdx = /^\\d+$/.test(elIdx);
        env.TRICODE_EL_IDX = hasIdx ? elIdx : '-1';
        env.TRICODE_EL_NAME = String(body.targetElementName || '').slice(0, 200);
        env.TRICODE_TEXT = String(body.textInput || '').slice(0, 4000);
        psScript = [
          'Add-Type -AssemblyName UIAutomationClient;',
          '$root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr][int64]$env:TRICODE_HWND);',
          'if (-not $root) { "MISSING"; exit 0 }',
          '$all = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition);',
          '$idx = [int]$env:TRICODE_EL_IDX;',
          '$target = $null;',
          'if ($idx -ge 0 -and $idx -lt $all.Count) { $target = $all.Item($idx) }',
          'elseif ($env:TRICODE_EL_NAME) { for ($i = 0; $i -lt [Math]::Min($all.Count, 200); $i++) { if ($all.Item($i).Current.Name -eq $env:TRICODE_EL_NAME) { $target = $all.Item($i); break } } }',
          'if (-not $target) { "STALE_ELEMENT"; exit 0 }',
          'if ($target.Current.IsPassword) { "BLOCKED_PASSWORD"; exit 0 }',
          'if ($env:TRICODE_ACTION -eq "find_element") { "FOUND:" + $target.Current.ControlType.ProgrammaticName }',
          'elseif ($env:TRICODE_ACTION -eq "click_element") { $p = $target.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern); $p.Invoke(); "OK" }',
          'elseif ($env:TRICODE_ACTION -eq "toggle_control") { $p = $target.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern); $p.Toggle(); "OK" }',
          'elseif ($env:TRICODE_ACTION -eq "enter_text" -or $env:TRICODE_ACTION -eq "type_text") { $p = $target.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern); $p.SetValue($env:TRICODE_TEXT); "OK" }',
          'elseif ($env:TRICODE_ACTION -eq "select_menu" -or $env:TRICODE_ACTION -eq "select_dropdown") { $s = $target.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern); $s.Select(); "OK" }',
          'elseif ($env:TRICODE_ACTION -eq "scroll_element") { $sc = $target.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern); $sc.Scroll([System.Windows.Automation.ScrollAmount]::NoAmount, [System.Windows.Automation.ScrollAmount]::SmallIncrement); "OK" }',
          'else { "UNSUPPORTED" }',
        ].join(' ');
      }

      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
        timeout: 8000,
        windowsHide: true,
        shell: false,
        env,
      }, (err, stdout) => {
        if (err) {
          sendJson(res, 200, { accepted: false, error: redactBridgeSecrets(err.message) });
          return;
        }
        const out = String(stdout || '').trim();
        if (out === 'BLOCKED_PASSWORD') {
          sendJson(res, 403, { accepted: false, error: 'Refused to write or read a password control.' });
          return;
        }
        if (out === 'STALE_ELEMENT') {
          sendJson(res, 200, { accepted: false, staleElement: true, error: 'Accessibility element not found or stale.' });
          return;
        }
        if (out === 'MISSING') {
          sendJson(res, 200, { accepted: false, crashed: true, error: 'Target window disappeared.' });
          return;
        }
        const ok = out.endsWith('OK') || out.startsWith('FOUND:');
        sendJson(res, 200, { accepted: ok, message: out || 'Completed', backend: 'powershell_uia' });
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/desktop/screenshot') {
      if (process.platform !== 'win32') {
        sendJson(res, 501, { ok: false, error: 'Native screenshot capture requires running companion-bridge.mjs on Windows.' });
        return;
      }
      const psScript = [
        'Add-Type -AssemblyName System.Windows.Forms,System.Drawing;',
        '$b = [System.Windows.Forms.Screen]::PrimaryScreen.Bounds;',
        '$bmp = New-Object System.Drawing.Bitmap($b.Width, $b.Height);',
        '$g = [System.Drawing.Graphics]::FromImage($bmp);',
        '$g.CopyFromScreen($b.Location, [System.Drawing.Point]::Empty, $b.Size);',
        '$ms = New-Object System.IO.MemoryStream;',
        '$bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png);',
        '$g.Dispose(); $bmp.Dispose();',
        '[pscustomobject]@{ width = $b.Width; height = $b.Height; b64 = [Convert]::ToBase64String($ms.ToArray()) } | ConvertTo-Json -Compress',
      ].join(' ');
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], { timeout: 10000, windowsHide: true, shell: false, maxBuffer: 14 * 1024 * 1024 }, (err, stdout) => {
        if (err) {
          sendJson(res, 500, { ok: false, error: redactBridgeSecrets(err.message) });
          return;
        }
        try {
          const parsed = JSON.parse(String(stdout || '{}').trim());
          const b64 = String(parsed.b64 || '');
          sendJson(res, 200, {
            ok: true,
            id: 'shot_' + Date.now().toString(36),
            scope: 'application',
            width: Number(parsed.width || 0),
            height: Number(parsed.height || 0),
            mimeType: 'image/png',
            base64Data: b64,
            byteLength: Math.floor((b64.length * 3) / 4),
            sha256Prefix: b64.slice(0, 16),
            capturedAt: Date.now(),
            redactedSensitiveContent: false,
          });
        } catch {
          sendJson(res, 500, { ok: false, error: 'Failed to parse screenshot payload.' });
        }
      });
      return;
    }

    if (req.method === 'POST' && url.pathname === '/desktop/session/stop') {
      sendJson(res, 200, { ok: true, stoppedAt: Date.now() });
      return;
    }

    // ---- Phase 26.1: Hardened Native OpenAI Codex App Server (stdio JSON-RPC 2.0, loopback + Bearer protected) ----
    if (url.pathname.startsWith('/codex/')) {
      const codexState = globalThis.__TRICODE_CODEX_STATE__ || (globalThis.__TRICODE_CODEX_STATE__ = {
        child: null,
        rl: null,
        nextId: 1,
        pending: new Map(),
        approvals: new Map(),
        resolvedApprovals: new Set(),
        threadWorkspaces: new Map(),
        threadModels: new Map(),
        modelsCache: [],
        sseClients: new Set(),
        state: 'disconnected',
        cwd: '',
        version: '',
        appServerSubcommandAvailable: false,
        initialized: false,
        protocolVersion: '',
        userAgent: '',
        account: { status: 'unknown', loginCommand: 'codex login' },
        activeThreadId: '',
        activeTurnId: '',
        savedThreadIds: new Set(),
        lastError: '',
      });

      const CODEX_ALLOWED_RPC = new Set([
        'account/read',
        'account/login/start',
        'model/list',
        'thread/list',
        'thread/read',
        'thread/turns/list',
        'thread/items/list',
        'thread/start',
        'thread/resume',
        'turn/start',
        'turn/interrupt',
        'skills/list',
        'mcpServerStatus/list',
        'config/read',
        'config/mcpServer/reload',
        'plugin/list',
        'review/start',
      ]);
      const CODEX_ALLOWED_DECISIONS = new Set(['accept', 'acceptForSession', 'decline', 'cancel']);
      const CODEX_ALLOWED_SANDBOX = new Set(['read-only', 'workspace-write', 'danger-full-access']);
      const CODEX_ALLOWED_APPROVAL_POLICY = new Set(['on-request', 'never']);
      const CODEX_ALLOWED_SANDBOX_POLICY_KEYS = new Set(['type', 'writableRoots', 'networkAccess']);
      const CODEX_MAX_IMAGE_BYTES = 5 * 1024 * 1024;
      const CODEX_MAX_IMAGES_PER_TURN = 4;
      const CODEX_SECRET_KEY_RE = /(api[_-]?key|token|secret|password|authorization|bearer|credential|cookie)/i;

      const requireCodexAuthenticated = (res, actionLabel) => {
        if (!codexState.account || codexState.account.status !== 'authenticated') {
          const curStatus = (codexState.account && codexState.account.status) || 'unknown';
          sendJson(res, 403, {
            ok: false,
            error:
              'Codex authentication must be confirmed before ' +
              actionLabel +
              ' (status: ' +
              curStatus +
              '). Run codex login locally and verify your account.',
          });
          return false;
        }
        return true;
      };

      const redactCodexConfigObj = (raw) => {
        if (raw === null || raw === undefined) return raw;
        if (typeof raw === 'string') return redactBridgeSecrets(raw);
        if (Array.isArray(raw)) return raw.map((item) => redactCodexConfigObj(item));
        if (typeof raw !== 'object') return raw;
        const out = {};
        for (const [k, v] of Object.entries(raw)) {
          if (CODEX_SECRET_KEY_RE.test(k) || k.toLowerCase() === 'env' || k.toLowerCase() === 'headers') {
            out[k] = '[redacted]';
          } else {
            out[k] = redactCodexConfigObj(v);
          }
        }
        return out;
      };

      const safeHttpUrlBridge = (raw) => {
        const s = String(raw || '').trim();
        if (!s) return null;
        try {
          const u = new URL(s);
          if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
          return u.toString();
        } catch {
          return null;
        }
      };

      const parseWebSearchItemBridge = (item, threadId, turnId) => {
        if (!item || item.type !== 'webSearch') return null;
        const id = String(item.id || '').trim();
        if (!id) return null;
        const rawResults = Array.isArray(item.results) ? item.results : [];
        const results = [];
        for (const r of rawResults) {
          if (!r || typeof r !== 'object') continue;
          const u = safeHttpUrlBridge(r.url || r.link);
          if (!u) continue;
          results.push({
            url: u,
            title: typeof r.title === 'string' ? redactBridgeSecrets(r.title).slice(0, 180) : undefined,
            snippet: typeof r.snippet === 'string' ? redactBridgeSecrets(r.snippet).slice(0, 320) : undefined,
          });
        }
        const st = String(item.status || 'completed').toLowerCase();
        return {
          id,
          threadId,
          turnId,
          query: typeof item.query === 'string' ? redactBridgeSecrets(item.query) : undefined,
          status: st === 'failed' ? 'failed' : (st === 'inprogress' || st === 'in_progress') ? 'inProgress' : 'completed',
          results,
          timestamp: Date.now(),
        };
      };

      const parseCollabAgentItemBridge = (item, parentThreadId, turnId) => {
        if (!item || item.type !== 'collabAgentToolCall') return null;
        const id = String(item.id || '').trim();
        if (!id) return null;
        const validActions = new Set(['spawnAgent', 'sendInput', 'wait', 'closeAgent', 'resumeAgent']);
        const rawAction = String(item.tool || item.action || '');
        const mapSt = (s) => {
          const lo = String(s || '').toLowerCase();
          if (lo === 'inprogress' || lo === 'in_progress' || lo === 'running' || lo === 'pending') return 'inProgress';
          if (lo === 'completed' || lo === 'done' || lo === 'success') return 'completed';
          if (lo === 'failed' || lo === 'error' || lo === 'errored') return 'failed';
          if (lo === 'interrupted' || lo === 'cancelled' || lo === 'canceled') return 'interrupted';
          return 'unknown';
        };
        const receiverThreadIds = Array.isArray(item.receiverThreadIds)
          ? item.receiverThreadIds.map((v) => String(v || '').trim()).filter(Boolean)
          : [];
        const rawStates = item.agentStates && typeof item.agentStates === 'object' && !Array.isArray(item.agentStates)
          ? item.agentStates
          : {};
        const agentStates = [];
        for (const [tid, st] of Object.entries(rawStates)) {
          const cleanTid = String(tid || '').trim();
          if (!cleanTid) continue;
          if (st && typeof st === 'object') {
            agentStates.push({
              threadId: cleanTid,
              nickname: typeof st.nickname === 'string' ? st.nickname : undefined,
              role: typeof st.role === 'string' ? st.role : undefined,
              status: mapSt(st.status),
              summary: typeof st.message === 'string'
                ? redactBridgeSecrets(st.message)
                : (typeof st.summary === 'string' ? redactBridgeSecrets(st.summary) : undefined),
            });
          } else {
            agentStates.push({ threadId: cleanTid, status: mapSt(st) });
          }
        }
        return {
          id,
          action: validActions.has(rawAction) ? rawAction : 'unknown',
          parentThreadId: typeof item.senderThreadId === 'string' && item.senderThreadId.trim() ? item.senderThreadId.trim() : parentThreadId,
          turnId,
          receiverThreadIds,
          task: typeof item.prompt === 'string' ? redactBridgeSecrets(item.prompt) : undefined,
          status: mapSt(item.status),
          agentStates,
          result: typeof item.result === 'string'
            ? redactBridgeSecrets(item.result)
            : (typeof item.message === 'string' ? redactBridgeSecrets(item.message) : undefined),
          updatedAt: Date.now(),
        };
      };

      const detectCodexImageMime = (buf) => {
        if (!buf || buf.length < 12) return null;
        if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) return 'image/png';
        if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
        if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38 && (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61) return 'image/gif';
        if (buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
        return null;
      };

      const validateCodexTurnInput = (rawInput) => {
        if (!Array.isArray(rawInput)) {
          return { ok: false, error: 'input must be an array.' };
        }
        const out = [];
        let imageCount = 0;
        for (const item of rawInput) {
          if (!item || typeof item !== 'object' || Array.isArray(item)) {
            return { ok: false, error: 'Each input item must be an object.' };
          }
          if (item.type === 'text') {
            if (typeof item.text !== 'string') {
              return { ok: false, error: 'Text input item requires a string text field.' };
            }
            out.push({ type: 'text', text: item.text });
          } else if (item.type === 'image') {
            imageCount++;
            if (imageCount > CODEX_MAX_IMAGES_PER_TURN) {
              return { ok: false, error: 'At most ' + CODEX_MAX_IMAGES_PER_TURN + ' images are allowed per turn.' };
            }
            const dataUrl = typeof item.url === 'string' ? item.url.trim() : '';
            const m = dataUrl.match(/^data:(image\\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\\s]+)$/i);
            if (!m) {
              return { ok: false, error: 'Only PNG, JPEG, WebP, and GIF base64 image data URLs are allowed.' };
            }
            const declared = m[1].toLowerCase();
            const b64 = m[2].replace(/\\s+/g, '');
            const buf = Buffer.from(b64, 'base64');
            if (!buf.length) return { ok: false, error: 'Image payload is empty.' };
            if (buf.length > CODEX_MAX_IMAGE_BYTES) {
              return { ok: false, error: 'Image exceeds maximum size of 5 MB.' };
            }
            const detected = detectCodexImageMime(buf);
            if (!detected || detected !== declared) {
              return { ok: false, error: 'Image bytes do not match declared MIME type.' };
            }
            out.push({ type: 'image', url: 'data:' + declared + ';base64,' + buf.toString('base64') });
          } else if (item.type === 'localImage') {
            return { ok: false, error: 'Arbitrary localImage paths are blocked. Upload an image attachment instead.' };
          } else {
            return { ok: false, error: 'Unsupported turn input item type: ' + String(item.type || '') };
          }
        }
        return { ok: true, input: out };
      };

      const canonicalizeBridgePathSafe = (target) => {
        const resolved = path.resolve(target);
        const trailing = [];
        let cur = resolved;
        while (true) {
          if (fs.existsSync(cur)) {
            const realBase = fs.realpathSync.native ? fs.realpathSync.native(cur) : fs.realpathSync(cur);
            return trailing.length ? path.join(realBase, ...trailing.reverse()) : realBase;
          }
          const parent = path.dirname(cur);
          if (parent === cur) return resolved;
          trailing.push(path.basename(cur));
          cur = parent;
        }
      };

      const isInsideBridgeDir = (candidate, root) => {
        const ck = normalizePathKeyCrossPlatform(canonicalizeBridgePathSafe(candidate));
        const rk = normalizePathKeyCrossPlatform(canonicalizeBridgePathSafe(root));
        const sep = rk.endsWith(path.sep) ? rk : rk + path.sep;
        return ck === rk || ck.startsWith(sep);
      };

      const verifyBridgePathWithinTrustedParent = (targetPath, trustedParentRoot) => {
        if (!targetPath || !trustedParentRoot || String(targetPath).includes('\\0') || String(trustedParentRoot).includes('\\0')) {
          return { ok: false, reason: 'Invalid path.' };
        }
        let realParent;
        try {
          realParent = canonicalizeBridgePathSafe(trustedParentRoot);
        } catch {
          return { ok: false, reason: 'Trusted parent directory could not be resolved.' };
        }
        const absTarget = path.resolve(targetPath);
        try {
          const st = fs.lstatSync(absTarget);
          if (st.isSymbolicLink()) {
            const realSym = canonicalizeBridgePathSafe(absTarget);
            if (!isInsideBridgeDir(realSym, realParent)) {
              return { ok: false, reason: 'Symlink target resolves outside its trusted root.' };
            }
          }
        } catch {}
        let realTarget;
        try {
          realTarget = canonicalizeBridgePathSafe(absTarget);
        } catch {
          return { ok: false, reason: 'Path could not be resolved safely.' };
        }
        if (!isInsideBridgeDir(realTarget, realParent)) {
          return { ok: false, reason: 'Path resolves outside its trusted root.' };
        }
        return { ok: true, canonicalPath: realTarget };
      };

      const FORBIDDEN_TOML_KEYS_BRIDGE = new Set(['__proto__', 'prototype', 'constructor']);

      const isValidCalendarDateBridge = (year, month, day) => {
        if (month < 1 || month > 12 || day < 1) return false;
        const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
        const maxDays = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
        return day <= maxDays;
      };

      const isValidTomlTimeBridge = (hour, minute, second) => {
        return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 60;
      };

      const isValidTomlTemporalBridge = (tok) => {
        const tm = tok.match(/^(\\d{2}):(\\d{2}):(\\d{2})(?:\\.(\\d+))?$/);
        if (tm) return isValidTomlTimeBridge(Number(tm[1]), Number(tm[2]), Number(tm[3]));
        const dm = tok.match(/^(\\d{4})-(\\d{2})-(\\d{2})$/);
        if (dm) return isValidCalendarDateBridge(Number(dm[1]), Number(dm[2]), Number(dm[3]));
        const dtm = tok.match(/^(\\d{4})-(\\d{2})-(\\d{2})[Tt ](\\d{2}):(\\d{2}):(\\d{2})(?:\\.(\\d+))?(?:([Zz])|([+-])(\\d{2}):(\\d{2}))?$/);
        if (!dtm) return false;
        if (!isValidCalendarDateBridge(Number(dtm[1]), Number(dtm[2]), Number(dtm[3]))) return false;
        if (!isValidTomlTimeBridge(Number(dtm[4]), Number(dtm[5]), Number(dtm[6]))) return false;
        if (dtm[9]) {
          const oh = Number(dtm[10]);
          const om = Number(dtm[11]);
          if (oh > 23 || om > 59) return false;
        }
        return true;
      };

      const defineSafePropBridge = (obj, key, value) => {
        Object.defineProperty(obj, key, {
          value,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      };

      const hasOwnPropBridge = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

      const parseSimpleTomlBridge = (raw) => {
        if (typeof raw !== 'string') return { ok: false, error: 'TOML content must be a string.' };
        const src = raw.replace(/\\r\\n/g, '\\n');
        let pos = 0;
        let line = 1;
        const metaMap = new WeakMap();
        const getMeta = (obj) => {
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
        const peek = (o = 0) => src[pos + o] || '';
        const advance = () => {
          const ch = src[pos++] || '';
          if (ch === '\\n') line++;
          return ch;
        };
        const skipWs = (allowNl = false) => {
          while (pos < src.length) {
            const ch = src[pos];
            if (ch === ' ' || ch === '\\t' || (allowNl && ch === '\\n')) advance();
            else if (allowNl && ch === '#') { while (pos < src.length && src[pos] !== '\\n') advance(); }
            else break;
          }
        };
        const skipEol = () => {
          skipWs(false);
          if (peek() === '#') { while (pos < src.length && src[pos] !== '\\n') advance(); }
          if (pos < src.length) {
            if (peek() !== '\\n') throw new Error('Unexpected trailing token "' + peek() + '" at line ' + line + '.');
            advance();
          }
        };
        const assertSafeKey = (key) => {
          if (FORBIDDEN_TOML_KEYS_BRIDGE.has(key)) {
            throw new Error('Forbidden key "' + key + '" rejected at line ' + line + '.');
          }
        };
        const parseBasicStr = (multi) => {
          let out = '';
          if (multi) { pos += 3; if (peek() === '\\n') advance(); }
          else advance();
          while (pos < src.length) {
            if (multi && src.startsWith('"""', pos)) { pos += 3; return out; }
            const ch = advance();
            if (!multi && ch === '"') return out;
            if (!multi && ch === '\\n') throw new Error('Unclosed basic string at line ' + (line - 1) + '.');
            if (ch === '\\\\') {
              if (pos >= src.length) throw new Error('Incomplete escape sequence at line ' + line + '.');
              const esc = advance();
              if (esc === '"') out += '"';
              else if (esc === '\\\\') out += '\\\\';
              else if (esc === 'n') out += '\\n';
              else if (esc === 'r') out += '\\r';
              else if (esc === 't') out += '\\t';
              else if (esc === 'b') out += '\\b';
              else if (esc === 'f') out += '\\f';
              else if (esc === 'u' || esc === 'U') {
                const len = esc === 'u' ? 4 : 8;
                const hex = src.slice(pos, pos + len);
                if (!new RegExp('^[0-9A-Fa-f]{' + len + '}$').test(hex)) throw new Error('Invalid Unicode escape at line ' + line + '.');
                const code = parseInt(hex, 16);
                if (code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) throw new Error('Invalid Unicode scalar value at line ' + line + '.');
                pos += len;
                out += String.fromCodePoint(code);
              } else if (multi && (esc === ' ' || esc === '\\t' || esc === '\\n')) {
                while (pos < src.length && (src[pos] === ' ' || src[pos] === '\\t' || src[pos] === '\\n')) advance();
              } else throw new Error('Invalid escape "\\\\' + esc + '" at line ' + line + '.');
            } else out += ch;
          }
          throw new Error('Unclosed ' + (multi ? 'multiline ' : '') + 'basic string.');
        };
        const parseLiteralStr = (multi) => {
          let out = '';
          if (multi) { pos += 3; if (peek() === '\\n') advance(); }
          else advance();
          while (pos < src.length) {
            if (multi && src.startsWith("'''", pos)) { pos += 3; return out; }
            const ch = advance();
            if (!multi && ch === "'") return out;
            if (!multi && ch === '\\n') throw new Error('Unclosed literal string at line ' + (line - 1) + '.');
            out += ch;
          }
          throw new Error('Unclosed ' + (multi ? 'multiline ' : '') + 'literal string.');
        };
        const parseKeySeg = () => {
          skipWs(false);
          let k = '';
          if (peek() === '"') k = parseBasicStr(false);
          else if (peek() === "'") k = parseLiteralStr(false);
          else {
            while (pos < src.length && /[A-Za-z0-9_-]/.test(src[pos])) k += advance();
            if (!k) throw new Error('Expected key name at line ' + line + '.');
          }
          assertSafeKey(k);
          return k;
        };
        const parseKeyPath = () => {
          const parts = [parseKeySeg()];
          while (true) {
            skipWs(false);
            if (peek() === '.') { advance(); parts.push(parseKeySeg()); }
            else break;
          }
          return parts;
        };
        const setNested = (target, kp, val, isInlineVal) => {
          let c = target;
          for (let i = 0; i < kp.length - 1; i++) {
            const s = kp[i];
            assertSafeKey(s);
            const cm = getMeta(c);
            if (cm.inlineTables.has(s)) throw new Error('Cannot extend inline table "' + s + '" at line ' + line + '.');
            if (cm.definedKeys.has(s) && !cm.dottedKeys.has(s) && !cm.implicitTables.has(s)) {
              throw new Error('Cannot redefine key "' + s + '" as a table at line ' + line + '.');
            }
            if (cm.arrayTables.has(s)) throw new Error('Cannot assign dotted key inside array of tables "' + s + '" at line ' + line + '.');
            if (!hasOwnPropBridge(c, s)) {
              const next = {};
              defineSafePropBridge(c, s, next);
              cm.dottedKeys.add(s);
              c = next;
            } else {
              const existing = c[s];
              if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
                throw new Error('Cannot redefine non-table key "' + s + '" at line ' + line + '.');
              }
              cm.dottedKeys.add(s);
              c = existing;
            }
          }
          const leaf = kp[kp.length - 1];
          assertSafeKey(leaf);
          const lm = getMeta(c);
          if (lm.definedKeys.has(leaf) || lm.dottedKeys.has(leaf) || lm.explicitTables.has(leaf) || lm.implicitTables.has(leaf) || lm.inlineTables.has(leaf) || lm.arrayTables.has(leaf)) {
            throw new Error('Duplicate key "' + kp.join('.') + '" at line ' + line + '.');
          }
          defineSafePropBridge(c, leaf, val);
          if (isInlineVal) lm.inlineTables.add(leaf);
          lm.definedKeys.add(leaf);
        };
        const parseArray = () => {
          const sl = line;
          advance();
          const arr = [];
          while (true) {
            skipWs(true);
            if (pos >= src.length) throw new Error('Unclosed array starting at line ' + sl + '.');
            if (peek() === ']') { advance(); return arr; }
            if (peek() === ',') throw new Error('Unexpected "," in array at line ' + line + '.');
            arr.push(parseVal().value);
            skipWs(true);
            if (peek() === ',') { advance(); continue; }
            if (peek() === ']') { advance(); return arr; }
            throw new Error('Expected "," or "]" in array at line ' + line + '.');
          }
        };
        const parseInlineTable = () => {
          const sl = line;
          advance();
          const tbl = {};
          skipWs(false);
          if (peek() === '\\n') throw new Error('Newlines are not allowed inside inline tables at line ' + line + '.');
          if (peek() === '}') { advance(); return tbl; }
          while (true) {
            skipWs(false);
            if (pos >= src.length) throw new Error('Unclosed inline table starting at line ' + sl + '.');
            if (peek() === '\\n') throw new Error('Newlines are not allowed inside inline tables at line ' + line + '.');
            if (peek() === '}') throw new Error('Trailing comma is not allowed in inline table at line ' + line + '.');
            const kp = parseKeyPath();
            skipWs(false);
            if (peek() !== '=') throw new Error('Expected "=" in inline table at line ' + line + '.');
            advance();
            const parsed = parseVal();
            setNested(tbl, kp, parsed.value, parsed.isInlineTable);
            skipWs(false);
            if (peek() === '\\n') throw new Error('Newlines are not allowed inside inline tables at line ' + line + '.');
            if (peek() === ',') { advance(); continue; }
            if (peek() === '}') { advance(); return tbl; }
            throw new Error('Expected "," or "}" in inline table at line ' + line + '.');
          }
        };
        const parseScalar = () => {
          const sl = line;
          let tok = '';
          while (pos < src.length && !/[\\s,\\]}#]/.test(src[pos])) tok += advance();
          if (/^\\d{4}-\\d{2}-\\d{2}$/.test(tok) && pos < src.length && src[pos] === ' ' && /^ \\d{2}:\\d{2}:\\d{2}/.test(src.slice(pos))) {
            tok += advance();
            while (pos < src.length && !/[\\s,\\]}#]/.test(src[pos])) tok += advance();
          }
          if (!tok) throw new Error('Expected value at line ' + sl + '.');
          if (tok === 'true') return true;
          if (tok === 'false') return false;
          if (tok === 'inf' || tok === '+inf') return Infinity;
          if (tok === '-inf') return -Infinity;
          if (tok === 'nan' || tok === '+nan' || tok === '-nan') return NaN;
          if (/^0x[0-9A-Fa-f](?:_?[0-9A-Fa-f])*$/.test(tok)) return parseInt(tok.slice(2).replace(/_/g, ''), 16);
          if (/^0o[0-7](?:_?[0-7])*$/.test(tok)) return parseInt(tok.slice(2).replace(/_/g, ''), 8);
          if (/^0b[01](?:_?[01])*$/.test(tok)) return parseInt(tok.slice(2).replace(/_/g, ''), 2);
          if (/^[+-]?(?:0|[1-9](?:_?\\d)*)$/.test(tok)) return Number(tok.replace(/_/g, ''));
          if (/^[+-]?(?:0|[1-9](?:_?\\d)*)(?:\\.\\d(?:_?\\d)*(?:[eE][+-]?\\d(?:_?\\d)*)?|[eE][+-]?\\d(?:_?\\d)*)$/.test(tok)) return Number(tok.replace(/_/g, ''));
          if (isValidTomlTemporalBridge(tok)) return tok;
          throw new Error('Invalid TOML value "' + tok + '" at line ' + sl + '.');
        };
        const parseVal = () => {
          skipWs(false);
          if (src.startsWith('"""', pos)) return { value: parseBasicStr(true), isInlineTable: false };
          if (src.startsWith("'''", pos)) return { value: parseLiteralStr(true), isInlineTable: false };
          const ch = peek();
          if (ch === '"') return { value: parseBasicStr(false), isInlineTable: false };
          if (ch === "'") return { value: parseLiteralStr(false), isInlineTable: false };
          if (ch === '[') return { value: parseArray(), isInlineTable: false };
          if (ch === '{') return { value: parseInlineTable(), isInlineTable: true };
          return { value: parseScalar(), isInlineTable: false };
        };
        const root = {};
        let cur = root;
        try {
          while (pos < src.length) {
            skipWs(true);
            if (pos >= src.length) break;
            if (src.startsWith('[[', pos)) {
              pos += 2;
              const kp = parseKeyPath();
              skipWs(false);
              if (!src.startsWith(']]', pos)) throw new Error('Expected "]]" at line ' + line + '.');
              pos += 2;
              skipEol();
              let c = root;
              for (let i = 0; i < kp.length - 1; i++) {
                const s = kp[i];
                assertSafeKey(s);
                const cm = getMeta(c);
                if (cm.inlineTables.has(s) || (cm.definedKeys.has(s) && !cm.arrayTables.has(s))) {
                  throw new Error('Cannot define array of tables inside non-table "' + kp.slice(0, i + 1).join('.') + '" at line ' + line + '.');
                }
                if (!hasOwnPropBridge(c, s)) {
                  const next = {};
                  defineSafePropBridge(c, s, next);
                  cm.implicitTables.add(s);
                  c = next;
                } else {
                  const ex = c[s];
                  if (Array.isArray(ex) && cm.arrayTables.has(s)) c = ex[ex.length - 1];
                  else if (ex && typeof ex === 'object' && !Array.isArray(ex)) c = ex;
                  else throw new Error('Cannot redefine "' + kp.slice(0, i + 1).join('.') + '" as a table at line ' + line + '.');
                }
              }
              const leaf = kp[kp.length - 1];
              assertSafeKey(leaf);
              const lm = getMeta(c);
              if (lm.explicitTables.has(leaf) || lm.implicitTables.has(leaf) || lm.dottedKeys.has(leaf) || lm.inlineTables.has(leaf)) {
                throw new Error('Cannot redefine table "' + kp.join('.') + '" as an array of tables at line ' + line + '.');
              }
              if (lm.definedKeys.has(leaf) && !lm.arrayTables.has(leaf)) {
                throw new Error('Cannot redefine key "' + kp.join('.') + '" as an array of tables at line ' + line + '.');
              }
              if (!hasOwnPropBridge(c, leaf)) {
                defineSafePropBridge(c, leaf, []);
                lm.arrayTables.add(leaf);
              }
              const obj = {};
              c[leaf].push(obj);
              cur = obj;
              continue;
            }
            if (peek() === '[') {
              const headerLine = line;
              advance();
              const kp = parseKeyPath();
              skipWs(false);
              if (peek() !== ']') throw new Error('Expected "]" at line ' + headerLine + '.');
              advance();
              skipEol();
              let c = root;
              for (let i = 0; i < kp.length; i++) {
                const s = kp[i];
                assertSafeKey(s);
                const isLeaf = i === kp.length - 1;
                const cm = getMeta(c);
                if (isLeaf) {
                  if (cm.explicitTables.has(s)) throw new Error('Duplicate table definition "[' + kp.join('.') + ']" at line ' + headerLine + '.');
                  if (cm.dottedKeys.has(s)) throw new Error('Cannot reopen table "[' + kp.join('.') + ']" created via dotted keys at line ' + headerLine + '.');
                  if (cm.inlineTables.has(s) || cm.arrayTables.has(s) || (cm.definedKeys.has(s) && !cm.implicitTables.has(s))) {
                    throw new Error('Cannot redefine "' + kp.join('.') + '" as a table at line ' + headerLine + '.');
                  }
                  if (!hasOwnPropBridge(c, s)) {
                    const next = {};
                    defineSafePropBridge(c, s, next);
                    c = next;
                  } else c = c[s];
                  cm.explicitTables.add(s);
                  cm.implicitTables.delete(s);
                } else {
                  if (cm.inlineTables.has(s) || (cm.definedKeys.has(s) && !cm.arrayTables.has(s))) {
                    throw new Error('Cannot define table inside non-table "' + kp.slice(0, i + 1).join('.') + '" at line ' + line + '.');
                  }
                  if (!hasOwnPropBridge(c, s)) {
                    const next = {};
                    defineSafePropBridge(c, s, next);
                    cm.implicitTables.add(s);
                    c = next;
                  } else {
                    const ex = c[s];
                    if (Array.isArray(ex) && cm.arrayTables.has(s)) c = ex[ex.length - 1];
                    else if (ex && typeof ex === 'object' && !Array.isArray(ex)) c = ex;
                    else throw new Error('Cannot redefine "' + kp.slice(0, i + 1).join('.') + '" as a table at line ' + line + '.');
                  }
                }
              }
              cur = c;
              continue;
            }
            const kp = parseKeyPath();
            skipWs(false);
            if (peek() !== '=') throw new Error('Expected "=" after key "' + kp.join('.') + '" at line ' + line + '.');
            advance();
            const parsed = parseVal();
            skipEol();
            setNested(cur, kp, parsed.value, parsed.isInlineTable);
          }
          return { ok: true, data: root };
        } catch (err) {
          return { ok: false, error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)) };
        }
      };

      const deepMergeBridgeConfig = (base, override) => {
        const out = Object.assign({}, base);
        for (const [k, v] of Object.entries(override || {})) {
          if (FORBIDDEN_TOML_KEYS_BRIDGE.has(k)) continue;
          if (v && typeof v === 'object' && !Array.isArray(v) && out[k] && typeof out[k] === 'object' && !Array.isArray(out[k])) {
            defineSafePropBridge(out, k, deepMergeBridgeConfig(out[k], v));
          } else {
            defineSafePropBridge(out, k, v);
          }
        }
        return out;
      };

      const parseAgentDefBridge = (d, fallbackName, meta) => {
        const name = typeof d.name === 'string' && d.name.trim() ? d.name.trim() : fallbackName;
        const description = typeof d.description === 'string' ? d.description.trim() : undefined;
        const instructions = typeof d.developer_instructions === 'string'
          ? d.developer_instructions.trim()
          : (typeof d.instructions === 'string' ? d.instructions.trim() : undefined);
        if (meta.requireAllFields !== false) {
          const missing = [];
          if (!d.name || typeof d.name !== 'string' || !d.name.trim()) missing.push('name');
          if (!description) missing.push('description');
          if (!instructions) missing.push('developer_instructions');
          if (missing.length) {
            return {
              name,
              description,
              scope: meta.scope,
              source: meta.source,
              configFile: meta.configFile,
              path: meta.filePath,
              valid: false,
              error: 'Missing required field(s): ' + missing.join(', ') + '.',
            };
          }
        }
        return {
          name,
          description,
          model: typeof d.model === 'string' ? d.model.trim() : undefined,
          reasoningEffort: typeof d.reasoning_effort === 'string'
            ? d.reasoning_effort.trim()
            : (typeof d.model_reasoning_effort === 'string' ? d.model_reasoning_effort.trim() : undefined),
          instructions: instructions ? redactBridgeSecrets(instructions) : undefined,
          scope: meta.scope,
          source: meta.source,
          configFile: meta.configFile,
          path: meta.filePath,
          valid: true,
        };
      };

      const scanCodexDiscoveryBridge = (workspaceRoot, runtimeConfig) => {
        const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
        const customAgents = [];
        const diagnostics = [];
        const configSources = [];
        const plugins = [];
        const seenManifests = new Set();
        let mergedConfig = {};

        const scanAgents = (dir, scope, trustedParent) => {
          if (!dir || !fs.existsSync(dir)) return;
          const dirCheck = verifyBridgePathWithinTrustedParent(dir, trustedParent);
          if (!dirCheck.ok) {
            diagnostics.push('Skipped ' + scope + ' agents directory: ' + dirCheck.reason);
            customAgents.push({
              name: path.basename(dir),
              scope,
              source: scope === 'user' ? 'user_agents_dir' : 'project_agents_dir',
              path: dir,
              valid: false,
              error: 'Blocked ' + scope + ' agents directory symlink escaping its trusted root.',
            });
            return;
          }
          let entries = [];
          try { entries = fs.readdirSync(dirCheck.canonicalPath, { withFileTypes: true }); } catch { return; }
          for (const ent of entries) {
            if (!ent.name.endsWith('.toml')) continue;
            const full = path.join(dirCheck.canonicalPath, ent.name);
            const fileCheck = verifyBridgePathWithinTrustedParent(full, trustedParent);
            if (!fileCheck.ok) {
              customAgents.push({
                name: ent.name.replace(/\\.toml$/i, ''),
                scope,
                source: scope === 'user' ? 'user_agents_dir' : 'project_agents_dir',
                path: full,
                valid: false,
                error: 'Blocked agent definition escaping its trusted directory via symlink.',
              });
              continue;
            }
            let raw = '';
            try { raw = fs.readFileSync(fileCheck.canonicalPath, 'utf8'); } catch (err) {
              customAgents.push({
                name: ent.name.replace(/\\.toml$/i, ''),
                scope,
                source: scope === 'user' ? 'user_agents_dir' : 'project_agents_dir',
                path: full,
                valid: false,
                error: redactBridgeSecrets(err.message),
              });
              continue;
            }
            const parsed = parseSimpleTomlBridge(raw);
            if (!parsed.ok) {
              customAgents.push({
                name: ent.name.replace(/\\.toml$/i, ''),
                scope,
                source: scope === 'user' ? 'user_agents_dir' : 'project_agents_dir',
                path: fileCheck.canonicalPath,
                valid: false,
                error: parsed.error,
              });
              continue;
            }
            customAgents.push(parseAgentDefBridge(parsed.data, ent.name.replace(/\\.toml$/i, ''), {
              scope,
              source: scope === 'user' ? 'user_agents_dir' : 'project_agents_dir',
              filePath: fileCheck.canonicalPath,
              requireAllFields: true,
            }));
          }
        };

        const discoverRoleAgentsBridge = (cfgData, cfgPath, scope, trustedParent) => {
          const agentsSec = cfgData && cfgData.agents;
          if (!agentsSec || typeof agentsSec !== 'object' || Array.isArray(agentsSec)) return;
          const reserved = new Set(['enabled', 'max_concurrent_threads_per_session', 'max_threads', 'max_depth', 'default_subagent_model', 'default_model']);
          const cfgDir = path.dirname(cfgPath);
          for (const [roleName, rawRole] of Object.entries(agentsSec)) {
            if (reserved.has(roleName) || !rawRole || typeof rawRole !== 'object' || Array.isArray(rawRole)) continue;
            const src = scope === 'user' ? 'user_config_role' : 'project_config_role';
            const cfgFileRef = typeof rawRole.config_file === 'string' ? rawRole.config_file.trim() : undefined;
            if (cfgFileRef) {
              const cand = path.isAbsolute(cfgFileRef) ? path.resolve(cfgFileRef) : path.resolve(cfgDir, cfgFileRef);
              const check = verifyBridgePathWithinTrustedParent(cand, trustedParent);
              if (!check.ok) {
                customAgents.push({
                  name: roleName,
                  description: typeof rawRole.description === 'string' ? rawRole.description : undefined,
                  scope,
                  source: src,
                  configFile: cfgFileRef,
                  path: cfgPath,
                  valid: false,
                  error: 'Blocked agents.' + roleName + '.config_file escaping its trusted root.',
                });
                continue;
              }
              if (!fs.existsSync(check.canonicalPath)) {
                customAgents.push({
                  name: roleName,
                  description: typeof rawRole.description === 'string' ? rawRole.description : undefined,
                  scope,
                  source: src,
                  configFile: cfgFileRef,
                  path: cfgPath,
                  valid: false,
                  error: 'Referenced config_file "' + cfgFileRef + '" does not exist.',
                });
                continue;
              }
              try {
                const parsedRef = parseSimpleTomlBridge(fs.readFileSync(check.canonicalPath, 'utf8'));
                if (!parsedRef.ok) {
                  customAgents.push({ name: roleName, scope, source: src, configFile: cfgFileRef, path: check.canonicalPath, valid: false, error: parsedRef.error });
                  continue;
                }
                customAgents.push(parseAgentDefBridge(Object.assign({}, rawRole, parsedRef.data), roleName, {
                  scope, source: src, filePath: check.canonicalPath, configFile: cfgFileRef, requireAllFields: false,
                }));
              } catch (err) {
                customAgents.push({ name: roleName, scope, source: src, configFile: cfgFileRef, path: cfgPath, valid: false, error: redactBridgeSecrets(err.message) });
              }
            } else {
              customAgents.push(parseAgentDefBridge(rawRole, roleName, {
                scope, source: src, filePath: cfgPath, requireAllFields: false,
              }));
            }
          }
        };

        const inspectPlugin = (dir, scope, trustedParent) => {
          const dirCheck = verifyBridgePathWithinTrustedParent(dir, trustedParent);
          if (!dirCheck.ok) {
            plugins.push({ name: path.basename(dir), path: dir, manifestPath: dir, scope, runtimeConfirmed: false, bundledSkills: [], bundledMcpServers: [], valid: false, errors: ['Plugin directory escapes its trusted root via symlink.'] });
            return;
          }
          const dirReal = dirCheck.canonicalPath;
          const portable = path.join(dirReal, 'plugin.json');
          const codexSub = path.join(dirReal, '.codex-plugin', 'plugin.json');
          const manifestPath = fs.existsSync(portable) ? portable : (fs.existsSync(codexSub) ? codexSub : '');
          if (!manifestPath) return;
          const manifestCheck = verifyBridgePathWithinTrustedParent(manifestPath, dirReal);
          if (!manifestCheck.ok || !isInsideBridgeDir(manifestCheck.canonicalPath, trustedParent)) {
            plugins.push({ name: path.basename(dirReal), path: dirReal, manifestPath, scope, runtimeConfirmed: false, bundledSkills: [], bundledMcpServers: [], valid: false, errors: ['Plugin manifest escapes plugin directory via symlink.'] });
            return;
          }
          const key = normalizePathKeyCrossPlatform(manifestCheck.canonicalPath);
          if (seenManifests.has(key)) return;
          seenManifests.add(key);
          let m;
          try { m = JSON.parse(fs.readFileSync(manifestCheck.canonicalPath, 'utf8')); } catch (err) {
            plugins.push({ name: path.basename(dirReal), path: dirReal, manifestPath: manifestCheck.canonicalPath, scope, runtimeConfirmed: false, bundledSkills: [], bundledMcpServers: [], valid: false, errors: ['Malformed plugin manifest JSON: ' + redactBridgeSecrets(err.message)] });
            return;
          }
          const errors = [];
          if (!m || typeof m !== 'object' || Array.isArray(m)) {
            plugins.push({ name: path.basename(dirReal), path: dirReal, manifestPath: manifestCheck.canonicalPath, scope, runtimeConfirmed: false, bundledSkills: [], bundledMcpServers: [], valid: false, errors: ['Plugin manifest must be an object.'] });
            return;
          }
          const name = typeof m.name === 'string' && m.name.trim() ? m.name.trim() : path.basename(dirReal);
          if (typeof m.name !== 'string' || !m.name.trim()) errors.push('Missing required "name" field.');
          const checkPtr = (rel, label) => {
            if (typeof rel !== 'string' || !rel.trim()) return null;
            if (rel.includes('\\0') || path.isAbsolute(rel)) {
              errors.push(label + ' path "' + rel + '" must be relative to plugin root.');
              return null;
            }
            const resolved = path.resolve(dirReal, rel);
            const pCheck = verifyBridgePathWithinTrustedParent(resolved, dirReal);
            if (!pCheck.ok || !isInsideBridgeDir(pCheck.canonicalPath, trustedParent)) {
              errors.push(label + ' path "' + rel + '" escapes plugin root.');
              return null;
            }
            return pCheck.canonicalPath;
          };
          const bundledSkills = [];
          const skillsDir = m.skills !== undefined ? checkPtr(m.skills, 'skills') : path.join(dirReal, 'skills');
          if (skillsDir && fs.existsSync(skillsDir)) {
            const sdCheck = verifyBridgePathWithinTrustedParent(skillsDir, dirReal);
            if (!sdCheck.ok || !isInsideBridgeDir(sdCheck.canonicalPath, trustedParent)) {
              errors.push('Plugin skills directory escapes plugin root via symlink.');
            } else {
              try {
                for (const e of fs.readdirSync(sdCheck.canonicalPath, { withFileTypes: true })) {
                  const ep = path.join(sdCheck.canonicalPath, e.name);
                  const ec = verifyBridgePathWithinTrustedParent(ep, dirReal);
                  if (!ec.ok || !isInsideBridgeDir(ec.canonicalPath, trustedParent)) {
                    errors.push('Bundled skill "' + e.name + '" escapes plugin root via symlink.');
                    continue;
                  }
                  let isDir = false;
                  try { isDir = fs.statSync(ec.canonicalPath).isDirectory(); } catch { continue; }
                  if (isDir) {
                    const skMd = path.join(ec.canonicalPath, 'SKILL.md');
                    if (fs.existsSync(skMd)) {
                      const mdc = verifyBridgePathWithinTrustedParent(skMd, dirReal);
                      if (mdc.ok && isInsideBridgeDir(mdc.canonicalPath, trustedParent)) {
                        bundledSkills.push({ name: e.name, path: mdc.canonicalPath });
                      } else {
                        errors.push('Bundled skill "' + e.name + '/SKILL.md" escapes plugin root via symlink.');
                      }
                    }
                  }
                }
              } catch {}
            }
          }
          const bundledMcpServers = [];
          const mcpFiles = [];
          if (typeof m.mcpServers === 'string') {
            const mp = checkPtr(m.mcpServers, 'mcpServers');
            if (mp) mcpFiles.push(mp);
          } else {
            mcpFiles.push(path.join(dirReal, '.mcp.json'), path.join(dirReal, 'mcp.json'));
          }
          for (const mf of mcpFiles) {
            if (!fs.existsSync(mf)) continue;
            const mfc = verifyBridgePathWithinTrustedParent(mf, dirReal);
            if (!mfc.ok || !isInsideBridgeDir(mfc.canonicalPath, trustedParent)) {
              errors.push('Plugin MCP config "' + path.basename(mf) + '" escapes plugin root via symlink.');
              continue;
            }
            try {
              const mp = JSON.parse(fs.readFileSync(mfc.canonicalPath, 'utf8'));
              const srvs = mp && mp.mcpServers && typeof mp.mcpServers === 'object' ? mp.mcpServers : {};
              for (const sn of Object.keys(srvs)) {
                if (sn && !bundledMcpServers.some((x) => x.name === sn)) bundledMcpServers.push({ name: sn });
              }
            } catch {
              errors.push('Invalid JSON in ' + path.basename(mf));
            }
            break;
          }
          plugins.push({
            name,
            version: typeof m.version === 'string' ? m.version : undefined,
            description: typeof m.description === 'string' ? redactBridgeSecrets(m.description) : undefined,
            path: dirReal,
            manifestPath: manifestCheck.canonicalPath,
            scope,
            runtimeConfirmed: false,
            bundledSkills,
            bundledMcpServers,
            valid: errors.length === 0,
            errors,
          });
        };

        const scanPluginsRoot = (rootDir, scope, trustedParent) => {
          if (!rootDir || !fs.existsSync(rootDir)) return;
          const rc = verifyBridgePathWithinTrustedParent(rootDir, trustedParent);
          if (!rc.ok) {
            diagnostics.push('Skipped ' + scope + ' plugins directory: ' + rc.reason);
            plugins.push({ name: path.basename(rootDir), path: rootDir, manifestPath: rootDir, scope, runtimeConfirmed: false, bundledSkills: [], bundledMcpServers: [], valid: false, errors: ['Blocked ' + scope + ' plugins directory symlink escaping its trusted root.'] });
            return;
          }
          const realRoot = rc.canonicalPath;
          inspectPlugin(realRoot, scope, trustedParent);
          try {
            for (const ent of fs.readdirSync(realRoot, { withFileTypes: true })) {
              if (ent.isDirectory() || ent.isSymbolicLink()) {
                const sub = path.join(realRoot, ent.name);
                const sc = verifyBridgePathWithinTrustedParent(sub, trustedParent);
                if (!sc.ok) {
                  plugins.push({ name: ent.name, path: sub, manifestPath: sub, scope, runtimeConfirmed: false, bundledSkills: [], bundledMcpServers: [], valid: false, errors: ['Plugin subdirectory escapes its trusted root via symlink.'] });
                  continue;
                }
                try {
                  if (fs.statSync(sc.canonicalPath).isDirectory()) inspectPlugin(sc.canonicalPath, scope, trustedParent);
                } catch {}
              }
            }
          } catch {}
        };

        // 1. User layer (lower precedence)
        if (fs.existsSync(codexHome)) {
          scanAgents(path.join(codexHome, 'agents'), 'user', codexHome);
          scanPluginsRoot(path.join(codexHome, 'plugins'), 'user', codexHome);
          const uCfg = path.join(codexHome, 'config.toml');
          if (fs.existsSync(uCfg)) {
            const uc = verifyBridgePathWithinTrustedParent(uCfg, codexHome);
            if (!uc.ok) diagnostics.push('Blocked user config.toml: ' + uc.reason);
            else {
              try {
                const parsed = parseSimpleTomlBridge(fs.readFileSync(uc.canonicalPath, 'utf8'));
                if (parsed.ok) {
                  mergedConfig = deepMergeBridgeConfig(mergedConfig, parsed.data);
                  configSources.push(uc.canonicalPath);
                  discoverRoleAgentsBridge(parsed.data, uc.canonicalPath, 'user', codexHome);
                } else diagnostics.push('User config.toml parse error: ' + parsed.error);
              } catch { diagnostics.push('User config.toml could not be read.'); }
            }
          }
        }

        // 2. Project layer (higher precedence than user config)
        if (workspaceRoot) {
          scanAgents(path.join(workspaceRoot, '.codex', 'agents'), 'project', workspaceRoot);
          scanPluginsRoot(workspaceRoot, 'project', workspaceRoot);
          scanPluginsRoot(path.join(workspaceRoot, '.codex', 'plugins'), 'project', workspaceRoot);
          const pCfg = path.join(workspaceRoot, '.codex', 'config.toml');
          if (fs.existsSync(pCfg)) {
            const pc = verifyBridgePathWithinTrustedParent(pCfg, workspaceRoot);
            if (!pc.ok) diagnostics.push('Blocked project .codex/config.toml: ' + pc.reason);
            else {
              try {
                const parsed = parseSimpleTomlBridge(fs.readFileSync(pc.canonicalPath, 'utf8'));
                if (parsed.ok) {
                  mergedConfig = deepMergeBridgeConfig(mergedConfig, parsed.data);
                  configSources.push(pc.canonicalPath);
                  discoverRoleAgentsBridge(parsed.data, pc.canonicalPath, 'project', workspaceRoot);
                } else diagnostics.push('Project .codex/config.toml parse error: ' + parsed.error);
              } catch { diagnostics.push('Project .codex/config.toml could not be read.'); }
            }
          }
        }

        // 3. Effective runtime config/read layer (highest precedence)
        if (runtimeConfig && typeof runtimeConfig === 'object') {
          const rtObj = runtimeConfig.config && typeof runtimeConfig.config === 'object' ? runtimeConfig.config : runtimeConfig;
          mergedConfig = deepMergeBridgeConfig(mergedConfig, rtObj);
          configSources.push('runtime:config/read');
        }

        let wsMode = 'unknown';
        let rm = mergedConfig.web_search !== undefined ? mergedConfig.web_search : mergedConfig.webSearch;
        if (rm === undefined && mergedConfig.tools && typeof mergedConfig.tools === 'object') {
          if (mergedConfig.tools.web_search === true) rm = 'cached';
          if (mergedConfig.tools.web_search === false) rm = 'disabled';
        }
        const rs = String(rm === undefined ? '' : rm).toLowerCase().trim();
        if (rs === 'live') wsMode = 'live';
        else if (rs === 'cached' || rs === 'indexed') wsMode = 'cached';
        else if (rs === 'disabled' || rm === false) wsMode = 'disabled';

        let agentsConfig = {};
        if (mergedConfig.agents && typeof mergedConfig.agents === 'object' && !Array.isArray(mergedConfig.agents)) {
          const a = mergedConfig.agents;
          agentsConfig = {
            enabled: typeof a.enabled === 'boolean' ? a.enabled : undefined,
            maxConcurrentThreads: typeof a.max_concurrent_threads_per_session === 'number'
              ? a.max_concurrent_threads_per_session
              : (typeof a.max_threads === 'number' ? a.max_threads : undefined),
            defaultSubagentModel: typeof a.default_subagent_model === 'string'
              ? a.default_subagent_model
              : (typeof a.default_model === 'string' ? a.default_model : undefined),
            source: configSources[configSources.length - 1],
          };
        }
        const wsNote =
          wsMode === 'live'
            ? 'Codex is configured for live web search (subject to account/model support).'
            : wsMode === 'cached'
            ? 'Codex is configured for cached/indexed web search (default safe mode).'
            : wsMode === 'disabled'
            ? 'Web search is explicitly disabled in your Codex configuration.'
            : 'No explicit web_search mode detected in config.toml.';
        return {
          customAgents,
          agentsConfig,
          plugins,
          webSearchConfig: { mode: wsMode, source: configSources[configSources.length - 1], note: wsNote },
          diagnostics,
          configSources,
          scannedAt: Date.now(),
        };
      };

      const broadcastCodex = (evt) => {
        const line = 'data: ' + JSON.stringify(Object.assign({ timestamp: Date.now() }, evt)) + '\\n\\n';
        for (const client of Array.from(codexState.sseClients)) {
          try {
            if (client.writableEnded || client.destroyed) {
              codexState.sseClients.delete(client);
              continue;
            }
            client.write(line);
          } catch {
            codexState.sseClients.delete(client);
          }
        }
      };

      const isCodexRunning = () => Boolean(codexState.child && codexState.child.exitCode === null && !codexState.child.killed);

      const getCodexStatusPayload = (installed, version, appServerSubcmd, errorMsg) => {
        const running = isCodexRunning();
        const subcmdOk = Boolean(appServerSubcmd || codexState.appServerSubcommandAvailable || codexState.initialized);
        return {
          bridgeConnected: true,
          bridgeVersion: BRIDGE_VERSION,
          codexInstalled: Boolean(installed || running),
          codexVersion: version || codexState.version || undefined,
          appServerSubcommandAvailable: subcmdOk,
          appServerSupported: Boolean(codexState.initialized || subcmdOk),
          appServerRunning: running,
          initialized: Boolean(codexState.initialized && running),
          authenticated: Boolean(codexState.account && codexState.account.status === 'authenticated'),
          connectionState: codexState.state,
          cwd: codexState.cwd || WORKSPACE_ROOT,
          protocolVersion: codexState.protocolVersion || undefined,
          userAgent: codexState.userAgent || undefined,
          account: codexState.account,
          activeThreadId: codexState.activeThreadId || undefined,
          activeTurnId: codexState.activeTurnId || undefined,
          pendingApprovalCount: codexState.approvals.size,
          lastError: errorMsg || codexState.lastError || undefined,
          checkedAt: Date.now(),
        };
      };

      const writeCodexJson = (obj) => {
        if (!codexState.child || !codexState.child.stdin || codexState.child.stdin.destroyed) {
          throw new Error('Codex App Server stdin is not available.');
        }
        codexState.child.stdin.write(JSON.stringify(obj) + '\\n');
      };

      const sendCodexRpc = (method, params) => new Promise((resolve, reject) => {
        if (!isCodexRunning()) {
          reject(new Error('Codex App Server is not running.'));
          return;
        }
        const id = codexState.nextId++;
        const timer = setTimeout(() => {
          codexState.pending.delete(id);
          reject(new Error('Codex RPC timeout for ' + method));
        }, 25000);
        codexState.pending.set(id, { resolve, reject, timer });
        try {
          writeCodexJson({ jsonrpc: '2.0', id, method, params: params || {} });
        } catch (err) {
          clearTimeout(timer);
          codexState.pending.delete(id);
          reject(err);
        }
      });

      const stopCodexChild = () => {
        if (codexState.rl) {
          try { codexState.rl.close(); } catch {}
          codexState.rl = null;
        }
        const ch = codexState.child;
        codexState.child = null;
        codexState.initialized = false;
        for (const [, p] of codexState.pending) {
          clearTimeout(p.timer);
          p.reject(new Error('Codex App Server stopped.'));
        }
        codexState.pending.clear();
        codexState.approvals.clear();
        codexState.threadWorkspaces.clear();
        codexState.threadModels.clear();
        codexState.modelsCache = [];
        codexState.activeTurnId = '';
        codexState.state = 'disconnected';
        if (ch) {
          killChildTree(ch);
        }
      };

      if (!globalThis.__TRICODE_CODEX_SHUTDOWN_REGISTERED__) {
        globalThis.__TRICODE_CODEX_SHUTDOWN_REGISTERED__ = true;
        const onBridgeExit = () => {
          try { stopCodexChild(); } catch {}
        };
        process.once('SIGTERM', onBridgeExit);
        process.once('SIGINT', onBridgeExit);
      }

      const resolveCodexExecutable = () => new Promise((resolve) => {
        if (process.platform !== 'win32') {
          resolve({ bin: 'codex', argsPrefix: [], useShell: false, isShim: false, resolved: true });
          return;
        }
        try {
          execFile('where.exe', ['codex'], { timeout: 3000, windowsHide: true }, (err, stdout) => {
            if (!err && stdout) {
              const lines = String(stdout).split(/\\r?\\n/).map((l) => l.trim()).filter(Boolean);
              const exe = lines.find((l) => /\\.exe$/i.test(l));
              if (exe) {
                resolve({ bin: exe, argsPrefix: [], useShell: false, isShim: false, resolved: true });
                return;
              }
              const shim = lines.find((l) => isCmdOrBatShim(l));
              if (shim) {
                // Prefer launching the underlying @openai/codex JS entry directly via Node (shell: false).
                const dir = path.dirname(shim);
                const candidates = [
                  path.join(dir, 'node_modules', '@openai', 'codex', 'bin', 'codex.js'),
                  path.join(dir, '..', 'node_modules', '@openai', 'codex', 'bin', 'codex.js'),
                ];
                const jsEntry = candidates.find((c) => {
                  try { return fs.existsSync(c); } catch { return false; }
                });
                if (jsEntry) {
                  resolve({ bin: process.execPath, argsPrefix: [jsEntry], useShell: false, isShim: false, resolved: true });
                  return;
                }
                resolve({ bin: shim, argsPrefix: [], useShell: true, isShim: true, resolved: true });
                return;
              }
              if (lines[0]) {
                const needsShell = isCmdOrBatShim(lines[0]);
                resolve({ bin: lines[0], argsPrefix: [], useShell: needsShell, isShim: needsShell, resolved: true });
                return;
              }
            }
            resolve({ bin: 'codex', argsPrefix: [], useShell: false, isShim: false, resolved: false });
          });
        } catch {
          resolve({ bin: 'codex', argsPrefix: [], useShell: false, isShim: false, resolved: false });
        }
      });

      const spawnCodexSubprocess = (target, subArgs, opts) => {
        const isWin = process.platform === 'win32';
        const fullArgs = (target.argsPrefix || []).concat(subArgs || []);
        if (isWin && target.useShell) {
          if (!isSafeShellPath(target.bin)) {
            throw new Error('Unsafe characters in Codex executable path.');
          }
          for (const a of fullArgs) {
            if (!isSafeShellPath(a)) {
              throw new Error('Unsafe characters in Codex launch argument.');
            }
          }
          const cmdLine = [quoteWinCmdArg(target.bin), ...fullArgs.map(quoteWinCmdArg)].join(' ');
          return spawn(cmdLine, [], Object.assign({}, opts, { shell: true }));
        }
        return spawn(target.bin, fullArgs, Object.assign({}, opts, { shell: false }));
      };

      const runShortCodexProbe = (target, subArgs, timeoutMs) => new Promise((resolve) => {
        let out = '';
        let done = false;
        const finish = (r) => {
          if (done) return;
          done = true;
          clearTimeout(t);
          resolve(r);
        };
        const t = setTimeout(() => {
          try { if (ch) killChildTree(ch); } catch {}
          finish({ ok: false, code: null, out: '', error: 'Timed out probing codex ' + subArgs.join(' ') });
        }, timeoutMs);
        let ch;
        try {
          ch = spawnCodexSubprocess(target, subArgs, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
        } catch (err) {
          finish({ ok: false, code: null, out: '', error: redactBridgeSecrets(err && err.message ? err.message : String(err)) });
          return;
        }
        ch.stdout.on('data', (d) => { if (out.length < 8192) out += d.toString('utf8'); });
        ch.stderr.on('data', (d) => { if (out.length < 8192) out += d.toString('utf8'); });
        ch.on('error', (err) => {
          finish({
            ok: false,
            code: null,
            out: '',
            error: err && err.code === 'ENOENT'
              ? 'Codex CLI was not found on PATH. Install @openai/codex locally.'
              : redactBridgeSecrets(err.message),
          });
        });
        ch.on('close', (code) => {
          finish({ ok: code === 0, code, out: redactBridgeSecrets(out).trim(), error: '' });
        });
      });

      const probeCodexCapabilities = async () => {
        const target = await resolveCodexExecutable();
        const ver = await runShortCodexProbe(target, ['--version'], 4000);
        if (!ver.ok) {
          codexState.appServerSubcommandAvailable = false;
          return {
            installed: false,
            version: '',
            appServerSubcommandAvailable: false,
            error: ver.error || ver.out || 'codex --version exited with code ' + ver.code,
          };
        }
        const m = ver.out.match(/\\b(\\d+\\.\\d+\\.\\d+(?:-[a-zA-Z0-9._-]+)?)\\b/);
        const version = m ? m[1] : ver.out;
        codexState.version = version;

        // Separate feature detection: never assume app-server support from --version alone.
        const help = await runShortCodexProbe(target, ['app-server', '--help'], 4000);
        const lowerHelp = String(help.out || '').toLowerCase();
        const subcmdOk = Boolean(
          help.ok &&
          (lowerHelp.includes('app-server') || lowerHelp.includes('--listen') || lowerHelp.includes('stdio'))
        );
        codexState.appServerSubcommandAvailable = subcmdOk;
        return {
          installed: true,
          version,
          appServerSubcommandAvailable: subcmdOk,
          error: subcmdOk
            ? ''
            : 'Codex CLI is installed, but the app-server subcommand could not be confirmed by this version.',
        };
      };

      const parseAcct = (raw) => {
        const acct = raw && raw.account;
        if (acct && typeof acct === 'object') {
          const t = String(acct.type || '').toLowerCase();
          return {
            status: 'authenticated',
            authMode: t.includes('chatgpt') ? 'chatgpt' : t.includes('api') ? 'api_key' : 'unknown',
            planType: typeof acct.planType === 'string' ? acct.planType : undefined,
            requiresOpenaiAuth: Boolean(raw.requiresOpenaiAuth),
            loginCommand: 'codex login',
          };
        }
        return {
          status: 'unauthenticated',
          requiresOpenaiAuth: true,
          loginCommand: 'codex login',
          note: 'Run \`codex login\` in your local terminal to authenticate Codex.',
        };
      };

      const startCodexProcess = async (requestedCwd) => {
        const targetCwd = findApprovedRoot(requestedCwd || codexState.cwd || WORKSPACE_ROOT);
        if (isCodexRunning()) {
          return getCodexStatusPayload(true, codexState.version, codexState.appServerSubcommandAvailable);
        }
        stopCodexChild();
        codexState.cwd = targetCwd;
        codexState.state = 'starting';
        codexState.lastError = '';
        broadcastCodex({ type: 'connection', state: 'starting' });

        const target = await resolveCodexExecutable();
        const ch = spawnCodexSubprocess(target, ['app-server', '--listen', 'stdio://'], {
          cwd: targetCwd,
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        });
        codexState.child = ch;
        let lineBuf = '';
        ch.stdout.on('data', (chunk) => {
          lineBuf += chunk.toString('utf8');
          if (lineBuf.length > 2 * 1024 * 1024) {
            lineBuf = '';
            broadcastCodex({ type: 'protocol_error', error: 'Dropped oversized Codex JSON-RPC line.' });
            return;
          }
          const lines = lineBuf.split(/\\r?\\n/);
          lineBuf = lines.pop() || '';
          for (const rawLine of lines) {
            const trimmed = rawLine.trim();
            if (!trimmed) continue;
            let msg;
            try {
              msg = JSON.parse(trimmed);
            } catch {
              broadcastCodex({ type: 'protocol_error', error: 'Malformed JSON-RPC line from Codex App Server.' });
              continue;
            }
            if (!msg || typeof msg !== 'object') continue;
            if (msg.id !== undefined && !('method' in msg)) {
              const p = codexState.pending.get(Number(msg.id));
              if (!p) continue;
              clearTimeout(p.timer);
              codexState.pending.delete(Number(msg.id));
              if (msg.error) {
                p.reject(new Error(redactBridgeSecrets(msg.error.message || JSON.stringify(msg.error))));
              } else {
                p.resolve(msg.result);
              }
            } else if (msg.id !== undefined && typeof msg.method === 'string') {
              const params = msg.params || {};
              if (msg.method === 'item/commandExecution/requestApproval' || msg.method === 'item/fileChange/requestApproval') {
                const requestId = 'appr_' + String(msg.id);
                if (codexState.approvals.has(requestId) || codexState.resolvedApprovals.has(requestId)) {
                  try {
                    writeCodexJson({ jsonrpc: '2.0', id: msg.id, error: { code: -32600, message: 'Duplicate or already-resolved approval id' } });
                  } catch {}
                  continue;
                }
                const approval = {
                  requestId,
                  kind: msg.method === 'item/commandExecution/requestApproval' ? 'commandExecution' : 'fileChange',
                  threadId: typeof params.threadId === 'string' ? params.threadId : (codexState.activeThreadId || undefined),
                  turnId: typeof params.turnId === 'string' ? params.turnId : (codexState.activeTurnId || undefined),
                  itemId: params.itemId,
                  command: params.command ? redactBridgeSecrets(String(params.command)) : undefined,
                  cwd: params.cwd || codexState.cwd,
                  reason: params.reason ? redactBridgeSecrets(String(params.reason)) : undefined,
                  changes: Array.isArray(params.changes) ? params.changes : undefined,
                  availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel'],
                  receivedAt: Date.now(),
                };
                codexState.approvals.set(requestId, { rpcId: msg.id, approval });
                broadcastCodex({ type: 'approval_requested', approval });
              } else {
                try {
                  writeCodexJson({ jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: 'Unsupported server request' } });
                } catch {}
              }
            } else if (typeof msg.method === 'string') {
              const params = msg.params || {};
              if (msg.method === 'thread/started' && params.thread && params.thread.id) {
                codexState.activeThreadId = params.thread.id;
                codexState.savedThreadIds.add(params.thread.id);
                broadcastCodex({ type: 'thread_started', threadId: params.thread.id });
              } else if (msg.method === 'turn/started') {
                const tid = (params.turn && params.turn.id) || params.turnId || '';
                codexState.activeTurnId = tid;
                broadcastCodex({ type: 'turn_started', threadId: params.threadId || codexState.activeThreadId, turnId: tid });
              } else if (msg.method === 'turn/completed') {
                const completedTurnId = (params.turn && params.turn.id) || params.turnId || codexState.activeTurnId || '';
                codexState.activeTurnId = '';
                if (completedTurnId) {
                  for (const [reqId, a] of codexState.approvals) {
                    if (a.approval && a.approval.turnId === completedTurnId) {
                      codexState.approvals.delete(reqId);
                    }
                  }
                }
                const st = (params.turn && params.turn.status) || params.status || 'completed';
                const errObj = (params.turn && params.turn.error) || params.error;
                if (st === 'failed' || errObj) {
                  broadcastCodex({ type: 'turn_failed', threadId: params.threadId, turnId: completedTurnId || undefined, error: redactBridgeSecrets(errObj && errObj.message ? errObj.message : String(errObj || 'Turn failed')) });
                } else {
                  broadcastCodex({ type: 'turn_completed', threadId: params.threadId, turnId: completedTurnId || undefined, status: st });
                }
              } else if (msg.method === 'item/agentMessage/delta') {
                broadcastCodex({ type: 'agent_delta', itemId: params.itemId, delta: String(params.delta || '') });
              } else if (msg.method === 'item/reasoning/summaryTextDelta' || msg.method === 'item/reasoning/textDelta') {
                broadcastCodex({ type: 'reasoning_delta', itemId: params.itemId, delta: String(params.delta || '') });
              } else if (msg.method === 'item/commandExecution/outputDelta') {
                broadcastCodex({ type: 'command_output', itemId: params.itemId, delta: redactBridgeSecrets(String(params.delta || '')) });
              } else if ((msg.method === 'item/started' || msg.method === 'item/completed') && params.item) {
                const it = params.item;
                if (it.type === 'commandExecution') {
                  broadcastCodex({
                    type: msg.method === 'item/started' ? 'command_started' : 'command_completed',
                    itemId: it.id,
                    command: {
                      id: String(it.id || ''),
                      command: redactBridgeSecrets(String(it.command || '')),
                      cwd: it.cwd,
                      output: redactBridgeSecrets(String(it.aggregatedOutput || '')),
                      status: (() => {
                        if (msg.method === 'item/started') return 'running';
                        const rs = String(it.status || '').toLowerCase();
                        if (rs === 'failed' || rs === 'error') return 'failed';
                        if (rs === 'declined' || rs === 'rejected') return 'declined';
                        if (rs === 'interrupted' || rs === 'cancelled' || rs === 'canceled') return 'interrupted';
                        if (rs === 'inprogress' || rs === 'in_progress' || rs === 'running') return 'running';
                        if (!rs || rs === 'completed' || rs === 'succeeded' || rs === 'success') return 'completed';
                        return 'unknown';
                      })(),
                      exitCode: typeof it.exitCode === 'number' ? it.exitCode : undefined,
                    },
                  });
                } else if (it.type === 'fileChange') {
                  broadcastCodex({ type: 'file_change', itemId: it.id, status: it.status, changes: Array.isArray(it.changes) ? it.changes : [] });
                } else if (it.type === 'webSearch') {
                  const ws = parseWebSearchItemBridge(it, params.threadId || codexState.activeThreadId, params.turnId || codexState.activeTurnId);
                  if (ws) broadcastCodex({ type: 'web_search', threadId: ws.threadId, turnId: ws.turnId, itemId: ws.id, status: ws.status, webSearch: ws });
                } else if (it.type === 'collabAgentToolCall') {
                  const sub = parseCollabAgentItemBridge(it, params.threadId || codexState.activeThreadId, params.turnId || codexState.activeTurnId);
                  if (sub) broadcastCodex({ type: 'subagent_update', threadId: sub.parentThreadId, turnId: sub.turnId, itemId: sub.id, status: sub.status, subagent: sub });
                } else if (msg.method === 'item/completed') {
                  broadcastCodex({ type: 'item_completed', itemId: it.id, text: typeof it.text === 'string' ? it.text : undefined, status: it.type });
                }
              } else if (msg.method === 'account/updated') {
                codexState.account = parseAcct(params);
                if (codexState.account.status === 'authenticated' && codexState.state === 'auth_required') {
                  codexState.state = 'connected';
                  broadcastCodex({ type: 'connection', state: 'connected' });
                } else if (codexState.account.status !== 'authenticated' && codexState.state === 'connected') {
                  codexState.state = 'auth_required';
                  broadcastCodex({ type: 'connection', state: 'auth_required' });
                }
                broadcastCodex({ type: 'account', account: codexState.account });
              } else if (msg.method === 'error') {
                broadcastCodex({ type: 'protocol_error', error: redactBridgeSecrets(String((params.error && params.error.message) || params.message || 'Codex error')) });
              }
            }
          }
        });
        ch.stderr.on('data', (d) => {
          const clean = redactBridgeSecrets(d.toString('utf8')).trim();
          if (clean) broadcastCodex({ type: 'stderr', text: clean });
        });
        ch.on('error', (err) => {
          codexState.initialized = false;
          codexState.state = err && err.code === 'ENOENT' ? 'cli_missing' : 'error';
          codexState.lastError = redactBridgeSecrets(err.message);
          broadcastCodex({ type: 'connection', state: codexState.state, error: codexState.lastError });
        });
        ch.on('close', (code) => {
          if (codexState.child === ch) {
            codexState.child = null;
            codexState.initialized = false;
            codexState.approvals.clear();
            codexState.threadWorkspaces.clear();
            codexState.threadModels.clear();
            codexState.modelsCache = [];
            codexState.activeTurnId = '';
            codexState.state = code && code !== 0 ? 'error' : 'disconnected';
            broadcastCodex({ type: 'exit', exitCode: code });
            broadcastCodex({ type: 'connection', state: codexState.state });
          }
        });

        const init = await sendCodexRpc('initialize', {
          clientInfo: { name: 'tricode_studio', title: 'TriCode Studio', version: BRIDGE_VERSION },
          capabilities: { experimentalApi: false },
        });
        codexState.protocolVersion = (init && init.protocolVersion) || 'jsonrpc-2.0';
        codexState.userAgent = (init && init.userAgent) || '';
        writeCodexJson({ jsonrpc: '2.0', method: 'initialized', params: {} });
        codexState.initialized = true;
        codexState.appServerSubcommandAvailable = true;

        try {
          const acctRaw = await sendCodexRpc('account/read', { refreshToken: false });
          codexState.account = parseAcct(acctRaw);
          codexState.state = codexState.account.status === 'authenticated' ? 'connected' : 'auth_required';
        } catch {
          // Fail closed: cannot confirm authentication, so block coding operations until verified.
          codexState.account = {
            status: 'unknown',
            loginCommand: 'codex login',
            note: 'Could not verify Codex account status. Run codex login locally and retry.',
          };
          codexState.state = 'auth_required';
        }
        broadcastCodex({ type: 'connection', state: codexState.state });
        broadcastCodex({ type: 'account', account: codexState.account });
        return getCodexStatusPayload(true, codexState.version, true);
      };

      const validateApprovalPolicyOrRespond = (rawPolicy, res) => {
        const ap = rawPolicy === undefined || rawPolicy === null ? 'on-request' : String(rawPolicy);
        if (!CODEX_ALLOWED_APPROVAL_POLICY.has(ap)) {
          sendJson(res, 400, {
            ok: false,
            error: 'Unsupported approval policy "' + ap + '". Supported values are "on-request" and "never".',
          });
          return null;
        }
        return ap;
      };

      if (req.method === 'GET' && url.pathname === '/codex/status') {
        const probe = isCodexRunning()
          ? { installed: true, version: codexState.version, appServerSubcommandAvailable: codexState.appServerSubcommandAvailable || codexState.initialized, error: '' }
          : await probeCodexCapabilities();
        if (!probe.installed && !isCodexRunning()) {
          codexState.state = 'cli_missing';
          codexState.lastError = probe.error || '';
        }
        sendJson(res, 200, getCodexStatusPayload(probe.installed, probe.version, probe.appServerSubcommandAvailable, probe.error));
        return;
      }

      if (req.method === 'POST' && url.pathname === '/codex/start') {
        const body = await readJson(req);
        try {
          const st = await startCodexProcess(body.cwd);
          const pendingApprovals = Array.from(codexState.approvals.values()).map((a) => a.approval);
          sendJson(res, 200, { ok: true, status: st, pendingApprovals });
        } catch (err) {
          stopCodexChild();
          const code = err && typeof err.statusCode === 'number' ? err.statusCode : 500;
          sendJson(res, code, { ok: false, error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)) });
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/codex/stop') {
        stopCodexChild();
        sendJson(res, 200, { ok: true });
        return;
      }

      if (req.method === 'POST' && url.pathname === '/codex/reconnect') {
        const prevCwd = codexState.cwd || WORKSPACE_ROOT;
        stopCodexChild();
        try {
          const st = await startCodexProcess(prevCwd);
          sendJson(res, 200, { ok: true, status: st });
        } catch (err) {
          const code = err && typeof err.statusCode === 'number' ? err.statusCode : 500;
          sendJson(res, code, { ok: false, error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)) });
        }
        return;
      }

      if (req.method === 'GET' && url.pathname === '/codex/events') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
        });
        codexState.sseClients.add(res);
        res.write('data: ' + JSON.stringify({ type: 'connection', state: codexState.state, timestamp: Date.now() }) + '\\n\\n');
        const removeClient = () => {
          codexState.sseClients.delete(res);
        };
        req.on('close', removeClient);
        res.on('close', removeClient);
        res.on('error', removeClient);
        return;
      }

      if (req.method === 'POST' && url.pathname === '/codex/rpc') {
        const body = await readJson(req);
        const method = String(body.method || '').trim();
        if (!CODEX_ALLOWED_RPC.has(method)) {
          sendJson(res, 403, { ok: false, error: 'Disallowed Codex RPC method: ' + redactBridgeSecrets(method) });
          return;
        }
        if (body.params !== undefined && (!body.params || typeof body.params !== 'object' || Array.isArray(body.params))) {
          sendJson(res, 400, { ok: false, error: 'RPC params must be a JSON object.' });
          return;
        }
        const params = body.params ? Object.assign({}, body.params) : {};

        if (method === 'thread/start') {
          if (!requireCodexAuthenticated(res, 'starting a thread')) return;
          let safeCwd;
          try {
            safeCwd = findApprovedRoot(params.cwd || codexState.cwd || WORKSPACE_ROOT);
          } catch (err) {
            sendJson(res, 403, { ok: false, error: redactBridgeSecrets(err.message) });
            return;
          }
          const sb = String(params.sandbox || 'read-only');
          if (!CODEX_ALLOWED_SANDBOX.has(sb)) {
            sendJson(res, 400, { ok: false, error: 'Unsupported sandbox mode.' });
            return;
          }
          const ap = validateApprovalPolicyOrRespond(params.approvalPolicy, res);
          if (!ap) return;
          if (sb === 'danger-full-access' && params.confirmFullAccess !== true) {
            sendJson(res, 400, { ok: false, error: 'danger-full-access requires explicit confirmation.' });
            return;
          }
          if (params.networkAccess !== undefined && typeof params.networkAccess !== 'boolean') {
            sendJson(res, 400, { ok: false, error: 'networkAccess must be a boolean.' });
            return;
          }
          const forwardParams = {
            cwd: safeCwd,
            sandbox: sb,
            approvalPolicy: ap,
            ...(typeof params.model === 'string' && params.model.trim() ? { model: params.model.trim() } : {}),
          };
          try {
            const result = await sendCodexRpc('thread/start', forwardParams);
            const threadObj = (result && result.thread) || {};
            const threadId = String(threadObj.id || (result && result.threadId) || '').trim();
            if (!threadId) {
              sendJson(res, 502, { ok: false, error: 'Codex App Server did not return a thread ID.' });
              return;
            }
            let verifiedRoot = safeCwd;
            if (typeof threadObj.cwd === 'string' && threadObj.cwd.trim()) {
              try {
                verifiedRoot = findApprovedRoot(threadObj.cwd);
              } catch (err) {
                sendJson(res, 403, { ok: false, error: 'Returned thread workspace rejected: ' + redactBridgeSecrets(err.message) });
                return;
              }
            }
            codexState.threadWorkspaces.set(threadId, verifiedRoot);
            const tModel = typeof threadObj.model === 'string' && threadObj.model.trim()
              ? threadObj.model.trim()
              : (typeof params.model === 'string' && params.model.trim() ? params.model.trim() : '');
            if (tModel) codexState.threadModels.set(threadId, tModel);
            codexState.savedThreadIds.add(threadId);
            codexState.activeThreadId = threadId;
            codexState.cwd = verifiedRoot;
            sendJson(res, 200, { ok: true, result });
          } catch (err) {
            sendJson(res, 500, { ok: false, error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)) });
          }
          return;
        }

        if (method === 'thread/resume') {
          const requestedThreadId = String(params.threadId || '').trim();
          if (!requestedThreadId) {
            sendJson(res, 400, { ok: false, error: 'threadId is required to resume a thread.' });
            return;
          }
          if (params.approvalPolicy !== undefined) {
            const ap = validateApprovalPolicyOrRespond(params.approvalPolicy, res);
            if (!ap) return;
          }
          try {
            const result = await sendCodexRpc('thread/resume', { threadId: requestedThreadId });
            const threadObj = (result && result.thread) || {};
            const resumedId = String(threadObj.id || '').trim();
            if (!resumedId) {
              sendJson(res, 502, { ok: false, error: 'Codex App Server did not return a thread ID on resume.' });
              return;
            }
            const rawResumedCwd = typeof threadObj.cwd === 'string' ? threadObj.cwd.trim() : '';
            if (!rawResumedCwd) {
              codexState.threadWorkspaces.delete(resumedId);
              sendJson(res, 403, {
                ok: false,
                error: 'Cannot resume thread because its workspace directory could not be verified.',
              });
              return;
            }
            let verifiedCwd;
            try {
              verifiedCwd = findApprovedRoot(rawResumedCwd);
            } catch (err) {
              codexState.threadWorkspaces.delete(resumedId);
              sendJson(res, 403, {
                ok: false,
                error: 'Resumed thread workspace rejected: ' + redactBridgeSecrets(err.message),
              });
              return;
            }
            codexState.threadWorkspaces.set(resumedId, verifiedCwd);
            if (typeof threadObj.model === 'string' && threadObj.model.trim()) {
              codexState.threadModels.set(resumedId, threadObj.model.trim());
            }
            codexState.savedThreadIds.add(resumedId);
            codexState.activeThreadId = resumedId;
            codexState.cwd = verifiedCwd;
            sendJson(res, 200, { ok: true, result });
          } catch (err) {
            sendJson(res, 500, { ok: false, error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)) });
          }
          return;
        }

        if (method === 'model/list') {
          try {
            const result = await sendCodexRpc('model/list', {});
            if (result && Array.isArray(result.data)) {
              codexState.modelsCache = result.data.filter((m) => m && typeof m === 'object');
            }
            sendJson(res, 200, { ok: true, result });
          } catch (err) {
            sendJson(res, 500, { ok: false, error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)) });
          }
          return;
        }

        const validateBridgeCursor = (rawCursor) => {
          if (rawCursor === undefined || rawCursor === null) return { ok: true, cursor: null };
          if (typeof rawCursor !== 'string') return { ok: false, error: 'Pagination cursor must be a string or null.' };
          if (!rawCursor.trim()) return { ok: false, error: 'Pagination cursor must not be empty or whitespace.' };
          if (rawCursor.length > 2048) return { ok: false, error: 'Pagination cursor exceeds maximum length.' };
          for (let i = 0; i < rawCursor.length; i++) {
            const code = rawCursor.charCodeAt(i);
            if (code < 0x20 || code === 0x7f) return { ok: false, error: 'Pagination cursor contains invalid control characters.' };
          }
          return { ok: true, cursor: rawCursor };
        };

        const verifyMappedThreadOrRespond = (requestedThreadId, res, label) => {
          if (!requestedThreadId) {
            sendJson(res, 400, { ok: false, error: 'threadId is required.' });
            return null;
          }
          const storedRoot = codexState.threadWorkspaces.get(requestedThreadId);
          if (!storedRoot) {
            sendJson(res, 403, {
              ok: false,
              error: 'Unknown or unverified thread. Start or resume this thread within an approved workspace first.',
            });
            return null;
          }
          try {
            const canonical = findApprovedRoot(storedRoot);
            if (!fs.existsSync(canonical) || !fs.statSync(canonical).isDirectory()) {
              throw new Error('Approved workspace directory no longer exists.');
            }
            const realNow = fs.realpathSync.native ? fs.realpathSync.native(canonical) : fs.realpathSync(canonical);
            if (normalizePathKeyCrossPlatform(realNow) !== normalizePathKeyCrossPlatform(storedRoot)) {
              throw new Error('Approved workspace directory changed or was replaced.');
            }
            return realNow;
          } catch (err) {
            codexState.threadWorkspaces.delete(requestedThreadId);
            codexState.threadModels.delete(requestedThreadId);
            sendJson(res, 403, {
              ok: false,
              error: 'Thread workspace is no longer approved for ' + label + ': ' + redactBridgeSecrets(err.message),
            });
            return null;
          }
        };

        if (method === 'thread/read') {
          const requestedThreadId = String(params.threadId || '').trim();
          const trustedRoot = verifyMappedThreadOrRespond(requestedThreadId, res, 'reading thread');
          if (!trustedRoot) return;
          try {
            // Phase 26.3.1: default to metadata-only (includeTurns: false); pagination uses thread/turns/list.
            const result = await sendCodexRpc('thread/read', {
              threadId: requestedThreadId,
              includeTurns: params.includeTurns === true,
            });
            const threadObj = (result && result.thread) || {};
            const rawReturnedCwd = typeof threadObj.cwd === 'string' ? threadObj.cwd.trim() : '';
            if (!rawReturnedCwd) {
              codexState.threadWorkspaces.delete(requestedThreadId);
              codexState.threadModels.delete(requestedThreadId);
              sendJson(res, 403, {
                ok: false,
                error: 'Thread metadata rejected because Codex did not return a verifiable workspace directory.',
              });
              return;
            }
            let verifiedCwd;
            try {
              verifiedCwd = findApprovedRoot(rawReturnedCwd);
            } catch (err) {
              codexState.threadWorkspaces.delete(requestedThreadId);
              codexState.threadModels.delete(requestedThreadId);
              sendJson(res, 403, { ok: false, error: 'Thread workspace rejected: ' + redactBridgeSecrets(err.message) });
              return;
            }
            if (normalizePathKeyCrossPlatform(verifiedCwd) !== normalizePathKeyCrossPlatform(trustedRoot)) {
              codexState.threadWorkspaces.delete(requestedThreadId);
              codexState.threadModels.delete(requestedThreadId);
              sendJson(res, 403, {
                ok: false,
                error: 'Returned thread workspace does not match the previously verified workspace mapping.',
              });
              return;
            }
            threadObj.cwd = verifiedCwd;
            codexState.threadWorkspaces.set(requestedThreadId, verifiedCwd);
            if (typeof threadObj.model === 'string' && threadObj.model.trim()) {
              codexState.threadModels.set(requestedThreadId, threadObj.model.trim());
            }
            sendJson(res, 200, { ok: true, result });
          } catch (err) {
            sendJson(res, 500, { ok: false, error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)) });
          }
          return;
        }

        if (method === 'thread/turns/list') {
          const requestedThreadId = String(params.threadId || '').trim();
          const trustedRoot = verifyMappedThreadOrRespond(requestedThreadId, res, 'listing turns');
          if (!trustedRoot) return;
          const cursorCheck = validateBridgeCursor(params.cursor);
          if (!cursorCheck.ok) {
            sendJson(res, 400, { ok: false, error: cursorCheck.error });
            return;
          }
          const sortDirection = params.sortDirection === 'asc' ? 'asc' : params.sortDirection === 'desc' || params.sortDirection === undefined ? 'desc' : '';
          if (!sortDirection) {
            sendJson(res, 400, { ok: false, error: 'sortDirection must be "asc" or "desc".' });
            return;
          }
          const itemsView = params.itemsView === undefined ? 'full' : String(params.itemsView);
          if (itemsView !== 'notLoaded' && itemsView !== 'summary' && itemsView !== 'full') {
            sendJson(res, 400, { ok: false, error: 'itemsView must be "notLoaded", "summary", or "full".' });
            return;
          }
          const limit = typeof params.limit === 'number' && Number.isFinite(params.limit)
            ? Math.max(1, Math.min(100, Math.floor(params.limit)))
            : 20;
          try {
            const result = await sendCodexRpc('thread/turns/list', {
              threadId: requestedThreadId,
              cursor: cursorCheck.cursor,
              limit,
              sortDirection,
              itemsView,
            });
            sendJson(res, 200, { ok: true, result });
          } catch (err) {
            const msg = redactBridgeSecrets(err instanceof Error ? err.message : String(err));
            const unsupported = /method not found|-32601|unknown method|unsupported/i.test(msg);
            sendJson(res, unsupported ? 501 : 500, { ok: false, unsupported, error: msg });
          }
          return;
        }

        if (method === 'thread/items/list') {
          const requestedThreadId = String(params.threadId || '').trim();
          const trustedRoot = verifyMappedThreadOrRespond(requestedThreadId, res, 'listing items');
          if (!trustedRoot) return;
          const cursorCheck = validateBridgeCursor(params.cursor);
          if (!cursorCheck.ok) {
            sendJson(res, 400, { ok: false, error: cursorCheck.error });
            return;
          }
          const sortDirection = params.sortDirection === 'desc' ? 'desc' : params.sortDirection === 'asc' || params.sortDirection === undefined ? 'asc' : '';
          if (!sortDirection) {
            sendJson(res, 400, { ok: false, error: 'sortDirection must be "asc" or "desc".' });
            return;
          }
          const limit = typeof params.limit === 'number' && Number.isFinite(params.limit)
            ? Math.max(1, Math.min(100, Math.floor(params.limit)))
            : 50;
          const forwardParams = {
            threadId: requestedThreadId,
            cursor: cursorCheck.cursor,
            limit,
            sortDirection,
            ...(typeof params.turnId === 'string' && params.turnId.trim() ? { turnId: params.turnId.trim() } : {}),
          };
          try {
            const result = await sendCodexRpc('thread/items/list', forwardParams);
            sendJson(res, 200, { ok: true, result });
          } catch (err) {
            const msg = redactBridgeSecrets(err instanceof Error ? err.message : String(err));
            const unsupported = /method not found|-32601|unknown method|unsupported/i.test(msg);
            sendJson(res, unsupported ? 501 : 500, { ok: false, unsupported, error: msg });
          }
          return;
        }

        if (method === 'config/read') {
          try {
            const result = await sendCodexRpc('config/read', { includeLayers: false });
            sendJson(res, 200, { ok: true, result: redactCodexConfigObj(result) });
          } catch (err) {
            sendJson(res, 500, { ok: false, error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)) });
          }
          return;
        }

        if (method === 'plugin/list') {
          if (params.experimental !== true) {
            sendJson(res, 501, {
              ok: false,
              unsupported: true,
              error: 'Runtime plugin/list is experimental and disabled in standard mode. Pass experimental: true to probe explicitly.',
            });
            return;
          }
          try {
            const result = await sendCodexRpc('plugin/list', {});
            sendJson(res, 200, { ok: true, result });
          } catch (err) {
            const msg = redactBridgeSecrets(err instanceof Error ? err.message : String(err));
            const unsupported = /method not found|-32601|unknown method|unsupported/i.test(msg);
            sendJson(res, unsupported ? 501 : 500, { ok: false, unsupported, error: msg });
          }
          return;
        }

        if (method === 'turn/start') {
          if (!requireCodexAuthenticated(res, 'running prompts')) return;
          const threadId = String(params.threadId || '').trim();
          if (!threadId) {
            sendJson(res, 400, { ok: false, error: 'threadId is required.' });
            return;
          }
          const storedRoot = codexState.threadWorkspaces.get(threadId);
          if (!storedRoot) {
            sendJson(res, 403, {
              ok: false,
              error: 'Unknown or unverified thread. Start or resume this thread within an approved workspace first.',
            });
            return;
          }
          let trustedRoot;
          try {
            trustedRoot = findApprovedRoot(storedRoot);
          } catch (err) {
            codexState.threadWorkspaces.delete(threadId);
            codexState.threadModels.delete(threadId);
            sendJson(res, 403, {
              ok: false,
              error: 'Thread workspace is no longer approved: ' + redactBridgeSecrets(err.message),
            });
            return;
          }
          if (params.cwd !== undefined && String(params.cwd).trim()) {
            let requestedCanonical;
            try {
              requestedCanonical = findApprovedRoot(String(params.cwd));
            } catch (err) {
              sendJson(res, 403, { ok: false, error: redactBridgeSecrets(err.message) });
              return;
            }
            if (normalizePathKeyCrossPlatform(requestedCanonical) !== normalizePathKeyCrossPlatform(trustedRoot)) {
              sendJson(res, 403, {
                ok: false,
                error: 'Requested workspace does not match the thread’s approved workspace root.',
              });
              return;
            }
          }

          const ap = validateApprovalPolicyOrRespond(params.approvalPolicy, res);
          if (!ap) return;

          // Determine intent strictly server-side; never forward raw browser sandboxPolicy or arbitrary writableRoots.
          let sandboxMode = 'read-only';
          let networkAccess = false;
          if (params.sandboxPolicy !== undefined) {
            if (!params.sandboxPolicy || typeof params.sandboxPolicy !== 'object' || Array.isArray(params.sandboxPolicy)) {
              sendJson(res, 400, { ok: false, error: 'sandboxPolicy must be an object.' });
              return;
            }
            for (const key of Object.keys(params.sandboxPolicy)) {
              if (!CODEX_ALLOWED_SANDBOX_POLICY_KEYS.has(key)) {
                sendJson(res, 400, { ok: false, error: 'Unsupported sandboxPolicy field: ' + key });
                return;
              }
            }
            const pType = String(params.sandboxPolicy.type || '');
            if (pType === 'readOnly') {
              if (params.sandboxPolicy.networkAccess === true) {
                sendJson(res, 400, { ok: false, error: 'readOnly sandbox cannot enable networkAccess.' });
                return;
              }
              sandboxMode = 'read-only';
              networkAccess = false;
            } else if (pType === 'dangerFullAccess') {
              if (params.confirmFullAccess !== true) {
                sendJson(res, 400, { ok: false, error: 'danger-full-access requires explicit confirmation.' });
                return;
              }
              sandboxMode = 'danger-full-access';
              networkAccess = false;
            } else if (pType === 'workspaceWrite') {
              if (params.sandboxPolicy.networkAccess !== undefined && typeof params.sandboxPolicy.networkAccess !== 'boolean') {
                sendJson(res, 400, { ok: false, error: 'sandboxPolicy.networkAccess must be a boolean.' });
                return;
              }
              if (params.sandboxPolicy.writableRoots !== undefined) {
                if (!Array.isArray(params.sandboxPolicy.writableRoots)) {
                  sendJson(res, 400, { ok: false, error: 'sandboxPolicy.writableRoots must be an array.' });
                  return;
                }
                for (const wr of params.sandboxPolicy.writableRoots) {
                  let wrCanon;
                  try {
                    if (typeof wr !== 'string' || !wr.trim()) {
                      throw new Error('Invalid writableRoot entry.');
                    }
                    wrCanon = findApprovedRoot(wr);
                  } catch (err) {
                    sendJson(res, 403, {
                      ok: false,
                      error: 'Writable root rejected: ' + redactBridgeSecrets(err.message),
                    });
                    return;
                  }
                  if (normalizePathKeyCrossPlatform(wrCanon) !== normalizePathKeyCrossPlatform(trustedRoot)) {
                    sendJson(res, 403, {
                      ok: false,
                      error: 'Writable root does not match the thread’s verified workspace root.',
                    });
                    return;
                  }
                }
              }
              sandboxMode = 'workspace-write';
              networkAccess = params.sandboxPolicy.networkAccess === true;
            } else {
              sendJson(res, 400, { ok: false, error: 'Unsupported sandboxPolicy type: ' + pType });
              return;
            }
          } else {
            const rawMode = params.sandboxMode !== undefined ? String(params.sandboxMode) : 'read-only';
            if (!CODEX_ALLOWED_SANDBOX.has(rawMode)) {
              sendJson(res, 400, { ok: false, error: 'Unsupported sandbox mode: ' + rawMode });
              return;
            }
            if (rawMode === 'danger-full-access' && params.confirmFullAccess !== true) {
              sendJson(res, 400, { ok: false, error: 'danger-full-access requires explicit confirmation.' });
              return;
            }
            if (params.networkAccess !== undefined && typeof params.networkAccess !== 'boolean') {
              sendJson(res, 400, { ok: false, error: 'networkAccess must be a boolean.' });
              return;
            }
            sandboxMode = rawMode;
            networkAccess = sandboxMode === 'workspace-write' ? params.networkAccess === true : false;
          }

          const reconstructedSandboxPolicy =
            sandboxMode === 'read-only'
              ? { type: 'readOnly' }
              : sandboxMode === 'danger-full-access'
              ? { type: 'dangerFullAccess' }
              : { type: 'workspaceWrite', writableRoots: [trustedRoot], networkAccess };

          const inputCheck = validateCodexTurnInput(params.input !== undefined ? params.input : []);
          if (!inputCheck.ok) {
            sendJson(res, 400, { ok: false, error: inputCheck.error });
            return;
          }

          // Workstream B: fail-closed server-side image modality check against real model/list cache.
          // Never trust any browser-supplied inputModalities or activeModel object.
          const hasImageInput = inputCheck.input.some((it) => it && it.type === 'image');
          const requestedModel = typeof params.model === 'string' ? params.model.trim() : '';
          if (hasImageInput) {
            const effectiveModelId = requestedModel || codexState.threadModels.get(threadId) || '';
            const findCachedModel = (mid) => {
              if (mid) return codexState.modelsCache.find((m) => m.model === mid || m.id === mid) || null;
              return codexState.modelsCache.find((m) => m.isDefault) || (codexState.modelsCache.length === 1 ? codexState.modelsCache[0] : null);
            };
            let matchedModel = findCachedModel(effectiveModelId);
            if (!codexState.modelsCache.length || (effectiveModelId && !matchedModel)) {
              try {
                const ml = await sendCodexRpc('model/list', {});
                if (ml && Array.isArray(ml.data)) {
                  codexState.modelsCache = ml.data.filter((m) => m && typeof m === 'object');
                }
              } catch {}
              matchedModel = findCachedModel(effectiveModelId);
            }
            if (!matchedModel) {
              sendJson(res, 400, {
                ok: false,
                error: 'Cannot accept image attachments because the selected model capabilities could not be verified from model/list.',
              });
              return;
            }
            const mods = Array.isArray(matchedModel.inputModalities)
              ? matchedModel.inputModalities.map((v) => String(v).toLowerCase())
              : [];
            if (!mods.includes('image')) {
              sendJson(res, 400, {
                ok: false,
                error: 'Selected model "' + (matchedModel.displayName || matchedModel.model || matchedModel.id) + '" does not explicitly support image inputs.',
              });
              return;
            }
          }

          if (requestedModel) {
            codexState.threadModels.set(threadId, requestedModel);
          }

          const forwardParams = {
            threadId,
            input: inputCheck.input,
            sandboxPolicy: reconstructedSandboxPolicy,
            approvalPolicy: ap,
            ...(requestedModel ? { model: requestedModel } : {}),
            ...(typeof params.effort === 'string' && params.effort.trim() ? { effort: params.effort.trim() } : {}),
          };
          try {
            const result = await sendCodexRpc('turn/start', forwardParams);
            sendJson(res, 200, { ok: true, result });
          } catch (err) {
            sendJson(res, 500, { ok: false, error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)) });
          }
          return;
        }

        if (method === 'review/start') {
          if (!requireCodexAuthenticated(res, 'running a review')) return;
          const threadId = String(params.threadId || '').trim();
          if (!threadId) {
            sendJson(res, 400, { ok: false, error: 'threadId is required for review.' });
            return;
          }
          const storedReviewRoot = codexState.threadWorkspaces.get(threadId);
          if (!storedReviewRoot) {
            sendJson(res, 403, { ok: false, error: 'Unknown or unverified thread for review.' });
            return;
          }
          try {
            findApprovedRoot(storedReviewRoot);
          } catch (err) {
            codexState.threadWorkspaces.delete(threadId);
            codexState.threadModels.delete(threadId);
            sendJson(res, 403, {
              ok: false,
              error: 'Thread workspace is no longer approved for review: ' + redactBridgeSecrets(err.message),
            });
            return;
          }
          // Never forward browser-supplied cwd or unvalidated fields as review root.
          const reviewForward = {
            threadId,
            target: params.target && typeof params.target === 'object' ? params.target : { type: 'uncommittedChanges' },
            delivery: params.delivery === 'detached' ? 'detached' : 'inline',
          };
          try {
            const result = await sendCodexRpc('review/start', reviewForward);
            sendJson(res, 200, { ok: true, result });
          } catch (err) {
            sendJson(res, 500, { ok: false, error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)) });
          }
          return;
        }

        try {
          const result = await sendCodexRpc(method, params);
          sendJson(res, 200, { ok: true, result });
        } catch (err) {
          sendJson(res, 500, { ok: false, error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)) });
        }
        return;
      }

      if (req.method === 'POST' && url.pathname === '/codex/approval') {
        const body = await readJson(req);
        const requestId = String(body.requestId || '').trim();
        const decision = String(body.decision || '').trim();
        if (!requestId) {
          sendJson(res, 400, { ok: false, error: 'requestId is required.' });
          return;
        }
        if (!CODEX_ALLOWED_DECISIONS.has(decision)) {
          sendJson(res, 400, { ok: false, error: 'Invalid approval decision.' });
          return;
        }
        if (codexState.resolvedApprovals.has(requestId)) {
          sendJson(res, 409, { ok: false, error: 'Approval request has already been resolved and cannot be reused.' });
          return;
        }
        const entry = codexState.approvals.get(requestId);
        if (!entry) {
          sendJson(res, 404, { ok: false, error: 'Pending approval not found or already expired.' });
          return;
        }
        if (!isCodexRunning()) {
          codexState.approvals.delete(requestId);
          sendJson(res, 409, { ok: false, error: 'Codex App Server is no longer running.' });
          return;
        }
        codexState.approvals.delete(requestId);
        codexState.resolvedApprovals.add(requestId);
        if (codexState.resolvedApprovals.size > 500) {
          const oldest = codexState.resolvedApprovals.values().next().value;
          if (oldest) codexState.resolvedApprovals.delete(oldest);
        }
        try {
          writeCodexJson({ jsonrpc: '2.0', id: entry.rpcId, result: { decision } });
          broadcastCodex({
            type: 'approval_resolved',
            threadId: entry.approval.threadId,
            turnId: entry.approval.turnId,
            decision,
            approval: entry.approval,
          });
          sendJson(res, 200, { ok: true, requestId, decision });
        } catch (err) {
          sendJson(res, 500, { ok: false, error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)) });
        }
        return;
      }

      if (req.method === 'GET' && url.pathname === '/codex/discover') {
        const reqCwd = url.searchParams.get('cwd') || codexState.cwd || WORKSPACE_ROOT;
        let verifiedCwd = '';
        try {
          verifiedCwd = findApprovedRoot(reqCwd);
        } catch (err) {
          sendJson(res, 403, { ok: false, error: redactBridgeSecrets(err.message) });
          return;
        }
        try {
          let runtimeCfg = null;
          if (isCodexRunning() && codexState.initialized) {
            try {
              runtimeCfg = await sendCodexRpc('config/read', { includeLayers: false });
            } catch {}
          }
          const discovery = scanCodexDiscoveryBridge(verifiedCwd, runtimeCfg);
          sendJson(res, 200, { ok: true, cwd: verifiedCwd, discovery });
        } catch (err) {
          sendJson(res, 500, { ok: false, error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)) });
        }
        return;
      }

      sendJson(res, 404, { ok: false, error: 'Unknown Codex route.' });
      return;
    }

    sendJson(res, 404, { error: 'Not found' });
  } catch (err) {
    const code = err && typeof err.statusCode === 'number' ? err.statusCode : 500;
    sendJson(res, code, { error: redactBridgeSecrets(err instanceof Error ? err.message : String(err)) });
  }
});

server.listen(config.port, '127.0.0.1', () => {
  console.log('TriCode Studio Companion Bridge ready (v' + BRIDGE_VERSION + ') at http://127.0.0.1:' + config.port);
  console.log('Default workspace root:', WORKSPACE_ROOT);
  console.log('Approved roots (' + APPROVED_ROOTS.length + '):', APPROVED_ROOTS.join(', '));
  console.log('Allowed origin:', config.allowedOrigin || 'localhost/127.0.0.1 only');
});
`;
}
