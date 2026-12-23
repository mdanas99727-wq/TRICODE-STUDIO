import { createTwoFilesPatch } from 'diff';
import { WorkspaceProject } from '../shared/types';

export interface ShellResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  cwd: string;
  updatedFiles?: Record<string, string>;
  updatedGit?: {
    commits: WorkspaceProject['gitCommits'];
    staged: string[];
  };
}

function normalizePath(input: string, cwd: string): string {
  const base = cwd === '/' ? '' : cwd.replace(/^\/+/, '');
  const combined = input.startsWith('/')
    ? input.replace(/^\/+/, '')
    : base
    ? `${base}/${input}`
    : input;
  const parts: string[] = [];
  for (const part of combined.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return parts.join('/');
}

function splitArgs(cmd: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < cmd.length; i++) {
    const ch = cmd[i];
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  return tokens;
}

export function executeVirtualShell(
  rawCommand: string,
  workspace: WorkspaceProject,
  currentCwd = '/'
): ShellResult {
  const trimmed = rawCommand.trim();
  if (!trimmed) {
    return { stdout: '', stderr: '', exitCode: 0, cwd: currentCwd };
  }

  // Handle simple echo redirection: echo "text" > file.txt
  const redirectMatch = trimmed.match(/^echo\s+(.+?)\s*(>>?)\s*(\S+)$/);
  if (redirectMatch) {
    const content = redirectMatch[1].replace(/^["']|["']$/g, '');
    const append = redirectMatch[2] === '>>';
    const target = normalizePath(redirectMatch[3], currentCwd);
    const files = { ...workspace.files };
    files[target] = append && files[target] ? `${files[target]}\n${content}` : `${content}\n`;
    return { stdout: '', stderr: '', exitCode: 0, cwd: currentCwd, updatedFiles: files };
  }

  const args = splitArgs(trimmed);
  const cmd = args[0].toLowerCase();
  const rest = args.slice(1);
  const files = workspace.files;
  const allPaths = Object.keys(files).sort();

  switch (cmd) {
    case 'help':
      return {
        stdout: [
          'TriCode Virtual Workspace Shell',
          'Commands: ls, pwd, cd, cat, head, tail, wc, mkdir, touch, rm, cp, mv,',
          '          grep, find, echo, diff, node <file.js>, git <init|status|add|commit|diff|log>, clear',
        ].join('\n'),
        stderr: '',
        exitCode: 0,
        cwd: currentCwd,
      };

    case 'pwd':
      return { stdout: currentCwd === '/' ? `/workspace/${workspace.name}` : `/workspace/${workspace.name}${currentCwd}`, stderr: '', exitCode: 0, cwd: currentCwd };

    case 'cd': {
      const target = rest[0] || '/';
      const resolved = normalizePath(target, currentCwd);
      return { stdout: '', stderr: '', exitCode: 0, cwd: resolved ? `/${resolved}` : '/' };
    }

    case 'ls': {
      const targetArg = rest.find((r) => !r.startsWith('-'));
      const prefix = targetArg ? normalizePath(targetArg, currentCwd) : currentCwd.replace(/^\/+/, '');
      const entries = new Set<string>();
      for (const p of allPaths) {
        if (!prefix || p.startsWith(`${prefix}/`) || p === prefix) {
          const rel = prefix ? p.slice(prefix.length).replace(/^\/+/, '') : p;
          if (!rel) continue;
          const first = rel.split('/')[0];
          entries.add(rel.includes('/') ? `${first}/` : first);
        }
      }
      const out = Array.from(entries).sort().join('  ');
      return { stdout: out || '(empty)', stderr: '', exitCode: 0, cwd: currentCwd };
    }

    case 'cat': {
      if (!rest[0]) return { stdout: '', stderr: 'cat: missing file operand', exitCode: 1, cwd: currentCwd };
      const p = normalizePath(rest[0], currentCwd);
      if (!(p in files)) return { stdout: '', stderr: `cat: ${rest[0]}: No such file`, exitCode: 1, cwd: currentCwd };
      return { stdout: files[p], stderr: '', exitCode: 0, cwd: currentCwd };
    }

    case 'head': {
      const nIdx = rest.indexOf('-n');
      const count = nIdx >= 0 ? Math.max(1, Number(rest[nIdx + 1]) || 10) : 10;
      const target = rest.find((r, i) => !r.startsWith('-') && i !== nIdx + 1);
      if (!target) return { stdout: '', stderr: 'head: missing file', exitCode: 1, cwd: currentCwd };
      const p = normalizePath(target, currentCwd);
      if (!(p in files)) return { stdout: '', stderr: `head: ${target}: No such file`, exitCode: 1, cwd: currentCwd };
      return { stdout: files[p].split('\n').slice(0, count).join('\n'), stderr: '', exitCode: 0, cwd: currentCwd };
    }

    case 'tail': {
      const nIdx = rest.indexOf('-n');
      const count = nIdx >= 0 ? Math.max(1, Number(rest[nIdx + 1]) || 10) : 10;
      const target = rest.find((r, i) => !r.startsWith('-') && i !== nIdx + 1);
      if (!target) return { stdout: '', stderr: 'tail: missing file', exitCode: 1, cwd: currentCwd };
      const p = normalizePath(target, currentCwd);
      if (!(p in files)) return { stdout: '', stderr: `tail: ${target}: No such file`, exitCode: 1, cwd: currentCwd };
      const lines = files[p].split('\n');
      return { stdout: lines.slice(-count).join('\n'), stderr: '', exitCode: 0, cwd: currentCwd };
    }

    case 'wc': {
      const target = rest.find((r) => !r.startsWith('-'));
      if (!target) return { stdout: '', stderr: 'wc: missing file', exitCode: 1, cwd: currentCwd };
      const p = normalizePath(target, currentCwd);
      if (!(p in files)) return { stdout: '', stderr: `wc: ${target}: No such file`, exitCode: 1, cwd: currentCwd };
      const content = files[p];
      const lines = content.split('\n').length;
      const words = content.trim() ? content.trim().split(/\s+/).length : 0;
      return { stdout: `${lines} ${words} ${content.length} ${p}`, stderr: '', exitCode: 0, cwd: currentCwd };
    }

    case 'mkdir':
      return { stdout: `mkdir: virtual workspace tracks directories automatically on file creation (${rest.join(' ')})`, stderr: '', exitCode: 0, cwd: currentCwd };

    case 'touch': {
      if (!rest[0]) return { stdout: '', stderr: 'touch: missing file operand', exitCode: 1, cwd: currentCwd };
      const next = { ...files };
      for (const f of rest) {
        const p = normalizePath(f, currentCwd);
        if (!(p in next)) next[p] = '';
      }
      return { stdout: '', stderr: '', exitCode: 0, cwd: currentCwd, updatedFiles: next };
    }

    case 'rm': {
      const target = rest.find((r) => !r.startsWith('-'));
      if (!target) return { stdout: '', stderr: 'rm: missing operand', exitCode: 1, cwd: currentCwd };
      const p = normalizePath(target, currentCwd);
      const next = { ...files };
      let removed = 0;
      for (const key of Object.keys(next)) {
        if (key === p || (rest.includes('-r') || rest.includes('-rf')) && key.startsWith(`${p}/`)) {
          delete next[key];
          removed++;
        }
      }
      if (!removed) return { stdout: '', stderr: `rm: ${target}: No such file`, exitCode: 1, cwd: currentCwd };
      return { stdout: '', stderr: '', exitCode: 0, cwd: currentCwd, updatedFiles: next };
    }

    case 'cp': {
      if (rest.length < 2) return { stdout: '', stderr: 'cp: missing destination operand', exitCode: 1, cwd: currentCwd };
      const src = normalizePath(rest[0], currentCwd);
      const dst = normalizePath(rest[1], currentCwd);
      if (!(src in files)) return { stdout: '', stderr: `cp: ${rest[0]}: No such file`, exitCode: 1, cwd: currentCwd };
      return { stdout: '', stderr: '', exitCode: 0, cwd: currentCwd, updatedFiles: { ...files, [dst]: files[src] } };
    }

    case 'mv': {
      if (rest.length < 2) return { stdout: '', stderr: 'mv: missing destination operand', exitCode: 1, cwd: currentCwd };
      const src = normalizePath(rest[0], currentCwd);
      const dst = normalizePath(rest[1], currentCwd);
      if (!(src in files)) return { stdout: '', stderr: `mv: ${rest[0]}: No such file`, exitCode: 1, cwd: currentCwd };
      const next = { ...files, [dst]: files[src] };
      delete next[src];
      return { stdout: '', stderr: '', exitCode: 0, cwd: currentCwd, updatedFiles: next };
    }

    case 'grep': {
      const pattern = rest[0];
      if (!pattern) return { stdout: '', stderr: 'grep: missing pattern', exitCode: 1, cwd: currentCwd };
      const target = rest[1] ? normalizePath(rest[1], currentCwd) : '';
      let re: RegExp;
      try {
        re = new RegExp(pattern, 'i');
      } catch {
        re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      }
      const matches: string[] = [];
      for (const p of allPaths) {
        if (target && p !== target && !p.startsWith(`${target}/`)) continue;
        const lines = files[p].split('\n');
        lines.forEach((line, idx) => {
          if (re.test(line)) matches.push(`${p}:${idx + 1}:${line}`);
        });
      }
      return { stdout: matches.join('\n') || '(no matches)', stderr: '', exitCode: matches.length ? 0 : 1, cwd: currentCwd };
    }

    case 'find': {
      const nameIdx = rest.indexOf('-name');
      const glob = nameIdx >= 0 ? rest[nameIdx + 1] || '*' : '*';
      const regex = new RegExp('^' + glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
      const matched = allPaths.filter((p) => {
        const base = p.split('/').pop() || p;
        return regex.test(base) || regex.test(p);
      });
      return { stdout: matched.join('\n') || '(no matches)', stderr: '', exitCode: 0, cwd: currentCwd };
    }

    case 'echo':
      return { stdout: rest.join(' '), stderr: '', exitCode: 0, cwd: currentCwd };

    case 'diff': {
      if (rest.length < 2) return { stdout: '', stderr: 'diff: need two file paths', exitCode: 1, cwd: currentCwd };
      const a = normalizePath(rest[0], currentCwd);
      const b = normalizePath(rest[1], currentCwd);
      if (!(a in files) || !(b in files)) {
        return { stdout: '', stderr: 'diff: one or both files not found', exitCode: 1, cwd: currentCwd };
      }
      return { stdout: createTwoFilesPatch(a, b, files[a], files[b]), stderr: '', exitCode: 0, cwd: currentCwd };
    }

    case 'node': {
      const target = rest[0];
      if (!target) return { stdout: '', stderr: 'node: specify a JS file (e.g. node utils.js)', exitCode: 1, cwd: currentCwd };
      const p = normalizePath(target, currentCwd);
      if (!(p in files)) return { stdout: '', stderr: `node: cannot find module '${target}'`, exitCode: 1, cwd: currentCwd };
      const logs: string[] = [];
      const errors: string[] = [];
      const mockConsole = {
        log: (...a: unknown[]) => logs.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
        error: (...a: unknown[]) => errors.push(a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')),
        warn: (...a: unknown[]) => logs.push('[warn] ' + a.map(String).join(' ')),
      };
      try {
        // Strip basic ES module exports/imports for sandboxed execution
        let code = files[p].replace(/export\s+/g, '');
        code = code.replace(/import\s+\{[^}]+\}\s+from\s+["']\.\/([^"']+)["'];?/g, (_, dep: string) => {
          return (files[dep] || '').replace(/export\s+/g, '');
        });
        // Run with shadowed console and no browser DOM/storage/network globals
        const fn = new Function(
          'console',
          'window',
          'document',
          'globalThis',
          'self',
          'fetch',
          'XMLHttpRequest',
          'localStorage',
          'sessionStorage',
          'indexedDB',
          'importScripts',
          `"use strict";\n${code}`
        );
        fn(
          mockConsole,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined
        );
        return {
          stdout: logs.join('\n') || '(executed with no stdout)',
          stderr: errors.join('\n'),
          exitCode: errors.length ? 1 : 0,
          cwd: currentCwd,
        };
      } catch (err) {
        return {
          stdout: logs.join('\n'),
          stderr: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
          exitCode: 1,
          cwd: currentCwd,
        };
      }
    }

    case 'git': {
      const sub = rest[0] || 'status';
      const commits = workspace.gitCommits || [];
      const staged = workspace.gitStaged || [];
      const latestSnap = commits[commits.length - 1]?.snapshot || {};

      if (sub === 'init') {
        return { stdout: `Initialized virtual git repository in /workspace/${workspace.name}/.git/`, stderr: '', exitCode: 0, cwd: currentCwd };
      }
      if (sub === 'status') {
        const modified: string[] = [];
        const untracked: string[] = [];
        for (const p of allPaths) {
          if (!(p in latestSnap)) untracked.push(p);
          else if (latestSnap[p] !== files[p]) modified.push(p);
        }
        const deleted = Object.keys(latestSnap).filter((p) => !(p in files));
        const lines = ['On branch main'];
        if (staged.length) lines.push('Staged:', ...staged.map((f) => `  + ${f}`));
        if (modified.length) lines.push('Modified:', ...modified.map((f) => `  M ${f}`));
        if (deleted.length) lines.push('Deleted:', ...deleted.map((f) => `  D ${f}`));
        if (untracked.length) lines.push('Untracked:', ...untracked.map((f) => `  ? ${f}`));
        if (!staged.length && !modified.length && !deleted.length && !untracked.length) {
          lines.push('nothing to commit, working tree clean');
        }
        return { stdout: lines.join('\n'), stderr: '', exitCode: 0, cwd: currentCwd };
      }
      if (sub === 'add') {
        const target = rest[1] || '.';
        const nextStaged = target === '.' || target === '-A' ? [...allPaths] : Array.from(new Set([...staged, normalizePath(target, currentCwd)]));
        return {
          stdout: `Staged ${nextStaged.length} file(s).`,
          stderr: '',
          exitCode: 0,
          cwd: currentCwd,
          updatedGit: { commits, staged: nextStaged },
        };
      }
      if (sub === 'commit') {
        const mIdx = rest.indexOf('-m');
        const message = mIdx >= 0 ? rest.slice(mIdx + 1).join(' ') : 'Update workspace';
        const hash = Math.random().toString(16).slice(2, 9);
        const nextCommits = [
          ...commits,
          { hash, message, timestamp: Date.now(), snapshot: { ...files } },
        ];
        return {
          stdout: `[main ${hash}] ${message}\n ${allPaths.length} files snapshotted`,
          stderr: '',
          exitCode: 0,
          cwd: currentCwd,
          updatedGit: { commits: nextCommits, staged: [] },
        };
      }
      if (sub === 'log') {
        if (!commits.length) return { stdout: 'No commits yet.', stderr: '', exitCode: 0, cwd: currentCwd };
        const out = [...commits]
          .reverse()
          .map((c) => `commit ${c.hash}\nDate: ${new Date(c.timestamp).toLocaleString()}\n\n    ${c.message}`)
          .join('\n\n');
        return { stdout: out, stderr: '', exitCode: 0, cwd: currentCwd };
      }
      if (sub === 'diff') {
        const patches: string[] = [];
        for (const p of allPaths) {
          const oldVal = latestSnap[p] ?? '';
          if (oldVal !== files[p]) {
            patches.push(createTwoFilesPatch(p, p, oldVal, files[p]));
          }
        }
        return { stdout: patches.join('\n') || '(no changes vs HEAD)', stderr: '', exitCode: 0, cwd: currentCwd };
      }
      return { stdout: '', stderr: `git: unsupported subcommand '${sub}'`, exitCode: 1, cwd: currentCwd };
    }

    default:
      return {
        stdout: '',
        stderr: `Command '${cmd}' is not available in Browser Virtual Workspace. Type 'help' for supported commands, or connect the Local Companion Bridge for native Windows PowerShell / Bash.`,
        exitCode: 127,
        cwd: currentCwd,
      };
  }
}
