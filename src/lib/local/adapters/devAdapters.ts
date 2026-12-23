/**
 * Phase 10 — Dedicated Developer Adapters: Python, Node.js, npm, and Git.
 *
 * Guarantees:
 *  - Python respects project virtualenvs (.venv/venv) when provided.
 *  - Git never auto-commits, pushes, or overwrites working tree changes silently.
 *  - Safe read-only quick tests for health verification.
 */

import type { LocalToolAdapter, LocalToolInvocation } from '../types.js';

// ---------- Python ----------
export function buildPythonScriptInvocation(params: {
  scriptPath: string;
  args?: string[];
  venvPythonPath?: string;
  cwd?: string;
  root?: string;
  timeoutMs?: number;
}): LocalToolInvocation {
  return {
    toolId: 'python',
    action: 'run_script',
    executablePath: params.venvPythonPath,
    args: [params.scriptPath, ...(params.args || [])],
    cwd: params.cwd,
    root: params.root,
    isMutating: true,
    stream: true,
    timeoutMs: params.timeoutMs || 60000,
  };
}

export function buildPythonPipListInvocation(params: {
  venvPythonPath?: string;
  cwd?: string;
  root?: string;
}): LocalToolInvocation {
  return {
    toolId: 'python',
    action: 'inspect',
    executablePath: params.venvPythonPath,
    args: ['-m', 'pip', 'list', '--format=json'],
    cwd: params.cwd,
    root: params.root,
    isMutating: false,
    timeoutMs: 15000,
  };
}

export function buildPythonPipInstallInvocation(params: {
  packages: string[];
  venvPythonPath?: string;
  cwd?: string;
  root?: string;
  explicitlyConfirmed?: boolean;
}): LocalToolInvocation {
  return {
    toolId: 'python',
    action: 'pip_install',
    executablePath: params.venvPythonPath,
    args: ['-m', 'pip', 'install', ...params.packages],
    cwd: params.cwd,
    root: params.root,
    isMutating: true,
    isNetwork: true,
    explicitlyConfirmed: params.explicitlyConfirmed,
    stream: true,
    timeoutMs: 180000,
  };
}

export const pythonAdapter: LocalToolAdapter = {
  spec: {
    id: 'python',
    name: 'Python',
    category: 'runtime',
    description: 'Local Python interpreter, virtual environments (.venv/venv), and pip tooling.',
    minVersion: '3.8.0',
    defaultBinaryNames: ['python', 'python3', 'py'],
    versionArgs: ['--version'],
    supportsQuickTest: true,
  },
  buildQuickTestArgs: () => ['-c', 'import sys, platform; print(platform.python_version(), sys.executable)'],
  parseVersionOutput: (raw) => {
    const m = raw.match(/Python\s+([0-9]+\.[0-9]+(?:\.[0-9]+)?)/i);
    return m ? m[1] : raw.split(/\r?\n/)[0]?.trim().slice(0, 48) || '';
  },
};

// ---------- Node.js & npm ----------
export function buildNodeScriptInvocation(params: {
  scriptPath: string;
  args?: string[];
  cwd?: string;
  root?: string;
  timeoutMs?: number;
}): LocalToolInvocation {
  return {
    toolId: 'node',
    action: 'run_script',
    args: [params.scriptPath, ...(params.args || [])],
    cwd: params.cwd,
    root: params.root,
    isMutating: true,
    stream: true,
    timeoutMs: params.timeoutMs || 60000,
  };
}

export function buildNpmScriptInvocation(params: {
  scriptName: string;
  cwd?: string;
  root?: string;
  isTestOrBuild?: boolean;
  timeoutMs?: number;
}): LocalToolInvocation {
  return {
    toolId: 'npm',
    action: params.isTestOrBuild ? 'run_build_or_test' : 'run_script',
    args: ['run', params.scriptName],
    cwd: params.cwd,
    root: params.root,
    isMutating: true,
    stream: true,
    timeoutMs: params.timeoutMs || 180000,
  };
}

export const nodeAdapter: LocalToolAdapter = {
  spec: {
    id: 'node',
    name: 'Node.js',
    category: 'runtime',
    description: 'JavaScript/TypeScript runtime for local scripts, tooling, and builds.',
    minVersion: '18.0.0',
    defaultBinaryNames: ['node'],
    versionArgs: ['--version'],
    supportsQuickTest: true,
  },
  buildQuickTestArgs: () => ['-e', 'console.log(process.version, process.platform, process.arch)'],
  parseVersionOutput: (raw) => raw.trim().replace(/^v/i, '').split(/\r?\n/)[0] || '',
};

export const npmAdapter: LocalToolAdapter = {
  spec: {
    id: 'npm',
    name: 'npm',
    category: 'runtime',
    description: 'Node package script runner (build, test, lint).',
    minVersion: '8.0.0',
    defaultBinaryNames: ['npm'],
    versionArgs: ['--version'],
    supportsQuickTest: true,
  },
  buildQuickTestArgs: () => ['--version'],
  parseVersionOutput: (raw) => raw.trim().split(/\r?\n/)[0] || '',
};

// ---------- Git ----------
export function buildGitStatusInvocation(cwd?: string, root?: string): LocalToolInvocation {
  return {
    toolId: 'git',
    action: 'status',
    args: ['status', '--short', '--branch'],
    cwd,
    root,
    isMutating: false,
    timeoutMs: 10000,
  };
}

export function buildGitDiffInvocation(cwd?: string, root?: string, staged = false): LocalToolInvocation {
  return {
    toolId: 'git',
    action: 'diff',
    args: staged ? ['diff', '--staged'] : ['diff'],
    cwd,
    root,
    isMutating: false,
    timeoutMs: 15000,
  };
}

export function buildGitLogInvocation(cwd?: string, root?: string, limit = 10): LocalToolInvocation {
  return {
    toolId: 'git',
    action: 'log',
    args: ['log', `-n`, String(Math.min(Math.max(limit, 1), 50)), '--oneline', '--decorate'],
    cwd,
    root,
    isMutating: false,
    timeoutMs: 10000,
  };
}

export function buildGitInitInvocation(cwd: string, root?: string, explicitlyConfirmed = false): LocalToolInvocation {
  return {
    toolId: 'git',
    action: 'init',
    args: ['init'],
    cwd,
    root,
    isMutating: true,
    explicitlyConfirmed,
    timeoutMs: 10000,
  };
}

export function buildGitStageAndCommitInvocation(params: {
  files: string[];
  message: string;
  cwd: string;
  root?: string;
  explicitlyConfirmed?: boolean;
}): { stage: LocalToolInvocation; commit: LocalToolInvocation } {
  return {
    stage: {
      toolId: 'git',
      action: 'stage',
      args: ['add', '--', ...params.files],
      cwd: params.cwd,
      root: params.root,
      isMutating: true,
      explicitlyConfirmed: params.explicitlyConfirmed,
      timeoutMs: 15000,
    },
    commit: {
      toolId: 'git',
      action: 'commit',
      args: ['commit', '-m', params.message],
      cwd: params.cwd,
      root: params.root,
      isMutating: true,
      isDestructive: true, // Always requires explicit user authorization — never auto-commit!
      explicitlyConfirmed: params.explicitlyConfirmed,
      timeoutMs: 20000,
    },
  };
}

export function buildGitNetworkInvocation(params: {
  operation: 'pull' | 'push';
  remote?: string;
  branch?: string;
  cwd: string;
  root?: string;
  explicitlyConfirmed?: boolean;
}): LocalToolInvocation {
  const args: string[] = [params.operation];
  if (params.remote) args.push(params.remote);
  if (params.branch) args.push(params.branch);
  return {
    toolId: 'git',
    action: params.operation,
    args,
    cwd: params.cwd,
    root: params.root,
    isMutating: true,
    isNetwork: true,
    isDestructive: params.operation === 'push',
    explicitlyConfirmed: params.explicitlyConfirmed,
    timeoutMs: 45000,
  };
}

export const gitAdapter: LocalToolAdapter = {
  spec: {
    id: 'git',
    name: 'Git',
    category: 'vcs',
    description: 'Repository detection, status, diff, log, and permission-gated VCS operations.',
    minVersion: '2.20.0',
    defaultBinaryNames: ['git'],
    versionArgs: ['--version'],
    supportsQuickTest: true,
  },
  buildQuickTestArgs: () => ['--version'],
  parseVersionOutput: (raw) => {
    const m = raw.match(/git version\s+([0-9]+\.[0-9]+(?:\.[0-9]+)?)/i);
    return m ? m[1] : raw.split(/\r?\n/)[0]?.trim().slice(0, 48) || '';
  },
};
