/**
 * Dependency & External Tool Requirement Resolver.
 * Detects referenced scripts, runtimes, domain binaries (FFmpeg, Blender, Python, Node, etc.),
 * MCP servers, and env var NAMES only (never reads or exposes secret values).
 */

import type { DependencyCheck, DependencyReport, SkillRecord } from '../../shared/types.js';

export interface LocalBinaryStatus {
  available: boolean;
  version?: string;
  path?: string;
  detail?: string;
}

const KNOWN_TOOL_PATTERNS: Array<{ name: string; kind: 'runtime' | 'tool'; regex: RegExp }> = [
  { name: 'blender', kind: 'tool', regex: /\bblender(?:\.exe)?\b/i },
  { name: 'ffmpeg', kind: 'tool', regex: /\bffmpeg(?:\.exe)?\b/i },
  { name: 'ffprobe', kind: 'tool', regex: /\bffprobe(?:\.exe)?\b/i },
  { name: 'python', kind: 'runtime', regex: /\bpython3?(?:\.exe)?\b|\bpip3?\b/i },
  { name: 'node', kind: 'runtime', regex: /\bnode(?:\.exe)?\b|\bnpm\b|\bnpx\b/i },
  { name: 'powershell', kind: 'runtime', regex: /\bpowershell(?:\.exe)?\b|\bpwsh\b|\.ps1\b/i },
  { name: 'bash', kind: 'runtime', regex: /\bbash\b|\.sh\b/i },
  { name: 'git', kind: 'tool', regex: /\bgit\b/i },
  { name: 'imagemagick', kind: 'tool', regex: /\bmagick\b|\bconvert\s+-/i },
  { name: 'yt-dlp', kind: 'tool', regex: /\byt-dlp\b/i },
  { name: 'whisper', kind: 'tool', regex: /\bwhisper\b/i },
  { name: 'docker', kind: 'tool', regex: /\bdocker\b/i },
  { name: 'claude', kind: 'tool', regex: /\bclaude\s+-p\b|\bclaude-cli\b/i },
];

const ENV_VAR_PATTERNS = [
  /\bprocess\.env\.([A-Z][A-Z0-9_]{2,})\b/g,
  /\bos\.environ(?:\.get\(|\[)['"]([A-Z][A-Z0-9_]{2,})['"]/g,
  /\$(?:env:)?([A-Z][A-Z0-9_]*(?:KEY|TOKEN|SECRET|URL|HOST|PORT|DIR|PATH|ID|API)[A-Z0-9_]*)\b/g,
  /\$\{([A-Z][A-Z0-9_]{2,})\}/g,
];

const IGNORED_ENV_NAMES = new Set(['HOME', 'PATH', 'PWD', 'USER', 'SHELL', 'TMP', 'TEMP', 'TERM', 'CLAUDE_PROJECT_DIR']);

export function detectExternalTools(text: string, scripts: string[] = []): string[] {
  const combined = `${text}\n${scripts.join('\n')}`;
  const found = new Set<string>();
  for (const spec of KNOWN_TOOL_PATTERNS) {
    if (spec.regex.test(combined)) {
      found.add(spec.name);
    }
  }
  for (const s of scripts) {
    const lower = s.toLowerCase();
    if (lower.endsWith('.py')) found.add('python');
    if (lower.endsWith('.js') || lower.endsWith('.mjs') || lower.endsWith('.cjs') || lower.endsWith('.ts')) found.add('node');
    if (lower.endsWith('.ps1')) found.add('powershell');
    if (lower.endsWith('.sh')) found.add('bash');
  }
  return Array.from(found).sort();
}

export function detectEnvVarNames(text: string): string[] {
  const found = new Set<string>();
  for (const rx of ENV_VAR_PATTERNS) {
    const local = new RegExp(rx.source, rx.flags);
    let m: RegExpExecArray | null;
    while ((m = local.exec(text)) !== null) {
      const name = m[1];
      if (name && !IGNORED_ENV_NAMES.has(name)) {
        found.add(name);
      }
    }
  }
  return Array.from(found).sort();
}

export function detectMcpDependencies(text: string, frontmatterMcp?: string[]): string[] {
  const found = new Set<string>(frontmatterMcp || []);
  const rx = /\bmcp__([a-zA-Z0-9_-]+)__[a-zA-Z0-9_-]+\b/g;
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    if (m[1]) found.add(m[1]);
  }
  return Array.from(found).sort();
}

export function buildDependencyReport(
  skills: SkillRecord[],
  binaryStatuses: Record<string, LocalBinaryStatus> = {},
  connectedMcpServers: string[] = []
): DependencyReport {
  const toolRefs = new Map<string, Set<string>>();
  const envRefs = new Map<string, Set<string>>();
  const mcpRefs = new Map<string, Set<string>>();
  const scriptRefs = new Map<string, Set<string>>();

  const addRef = (map: Map<string, Set<string>>, key: string, skillName: string) => {
    const existing = map.get(key) || new Set<string>();
    existing.add(skillName);
    map.set(key, existing);
  };

  for (const skill of skills) {
    if (!skill.enabled) continue;
    for (const t of skill.externalTools) addRef(toolRefs, t, skill.name);
    for (const e of skill.envVarNames) addRef(envRefs, e, skill.name);
    for (const m of skill.mcpDependencies) addRef(mcpRefs, m, skill.name);
    for (const s of skill.scripts) addRef(scriptRefs, s, skill.name);
  }

  const checks: DependencyCheck[] = [];
  const missingTools: string[] = [];
  const connectedSet = new Set(connectedMcpServers.map((s) => s.toLowerCase()));

  for (const [tool, refs] of toolRefs.entries()) {
    const bin = binaryStatuses[tool] ?? binaryStatuses[tool.toLowerCase()];
    const available = bin ? bin.available : null;
    if (available === false) missingTools.push(tool);
    checks.push({
      name: tool,
      kind: ['python', 'node', 'powershell', 'bash'].includes(tool) ? 'runtime' : 'tool',
      available,
      version: bin?.version,
      detail: bin?.detail ?? (available === null ? 'Connect Companion Bridge to check local availability' : undefined),
      referencedBy: Array.from(refs).sort(),
    });
  }

  for (const [server, refs] of mcpRefs.entries()) {
    const available = connectedSet.has(server.toLowerCase());
    checks.push({
      name: server,
      kind: 'mcp',
      available,
      detail: available ? 'Connected' : 'MCP server not connected or not configured',
      referencedBy: Array.from(refs).sort(),
    });
  }

  for (const [envName, refs] of envRefs.entries()) {
    checks.push({
      name: envName,
      kind: 'env',
      available: null,
      detail: 'Name detected only (values are never read or stored by TriCode Studio)',
      referencedBy: Array.from(refs).sort(),
    });
  }

  for (const [script, refs] of scriptRefs.entries()) {
    checks.push({
      name: script,
      kind: 'script',
      available: null,
      detail: 'Companion script (never executed during import)',
      referencedBy: Array.from(refs).sort(),
    });
  }

  return {
    checkedAt: Date.now(),
    checks,
    missingTools: missingTools.sort(),
    requiredEnvVars: Array.from(envRefs.keys()).sort(),
    requiredMcpServers: Array.from(mcpRefs.keys()).sort(),
  };
}
