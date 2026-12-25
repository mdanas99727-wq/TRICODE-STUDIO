import React, { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  FileCode2,
  Folder,
  FolderOpen,
  Search,
  Trash2,
} from 'lucide-react';
import { FsTreeNode } from '../shared/types';

export const HEAVY_DIR_NAMES = new Set([
  'node_modules',
  '.git',
  '.venv',
  'venv',
  'Lib',
  'site-packages',
  '__pycache__',
  'dist',
  'build',
  '.next',
  '.turbo',
]);

export function isHeavyDirName(name: string): boolean {
  return HEAVY_DIR_NAMES.has(name);
}

export function isHiddenOrHeavyPath(relPath: string): boolean {
  const parts = relPath.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.some((seg) => isHeavyDirName(seg) || (seg.startsWith('.') && seg !== '.claude' && seg !== '.mcp.json'));
}

/**
 * Pure helper converting flat relative paths into a sorted folders-first hierarchical tree.
 * Safe to unit-test in Node without React.
 */
export function buildFileTreeFromPaths(paths: string[], showHiddenAndDeps = false): FsTreeNode[] {
  const root: FsTreeNode = { name: '', path: '', type: 'dir', children: [] };

  for (const raw of paths) {
    const clean = raw.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!clean) continue;
    const parts = clean.split('/').filter(Boolean);
    if (!showHiddenAndDeps) {
      // Collapse heavy dirs into a single placeholder dir node without expanding descendants
      const heavyIdx = parts.findIndex((seg) => isHeavyDirName(seg));
      if (heavyIdx !== -1 && heavyIdx < parts.length - 1) {
        let cur = root;
        for (let i = 0; i <= heavyIdx; i++) {
          const seg = parts[i];
          const segPath = parts.slice(0, i + 1).join('/');
          cur.children = cur.children || [];
          let existing = cur.children.find((c) => c.type === 'dir' && c.name === seg);
          if (!existing) {
            existing = { name: seg, path: segPath, type: 'dir', children: [] };
            cur.children.push(existing);
          }
          cur = existing;
        }
        continue;
      }
      if (parts.some((seg) => seg.startsWith('.') && seg !== '.claude' && seg !== '.mcp.json')) {
        continue;
      }
    }

    let cur = root;
    for (let i = 0; i < parts.length; i++) {
      const seg = parts[i];
      const segPath = parts.slice(0, i + 1).join('/');
      const isLast = i === parts.length - 1;
      cur.children = cur.children || [];
      let existing = cur.children.find((c) => c.name === seg && c.type === (isLast ? 'file' : 'dir'));
      if (!existing) {
        existing = isLast
          ? { name: seg, path: segPath, type: 'file' }
          : { name: seg, path: segPath, type: 'dir', children: [] };
        cur.children.push(existing);
      }
      cur = existing;
    }
  }

  const sortNodes = (nodes: FsTreeNode[]) => {
    nodes.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const n of nodes) {
      if (n.children) sortNodes(n.children);
    }
  };
  sortNodes(root.children || []);
  return root.children || [];
}

function filterTreeNodes(nodes: FsTreeNode[], query: string, showHiddenAndDeps: boolean): FsTreeNode[] {
  const q = query.trim().toLowerCase();
  const out: FsTreeNode[] = [];
  for (const n of nodes) {
    if (!showHiddenAndDeps && n.type === 'file' && n.name.startsWith('.') && n.name !== '.mcp.json') {
      continue;
    }
    if (n.type === 'dir') {
      const heavy = isHeavyDirName(n.name);
      if (!showHiddenAndDeps && n.name.startsWith('.') && n.name !== '.claude') {
        continue;
      }
      if (heavy && !showHiddenAndDeps && !q) {
        // Keep collapsed dimmed placeholder row for heavy dirs
        out.push({ ...n, children: [] });
        continue;
      }
      const filteredChildren = filterTreeNodes(n.children || [], query, showHiddenAndDeps);
      if (!q || n.name.toLowerCase().includes(q) || filteredChildren.length > 0) {
        out.push({ ...n, children: filteredChildren });
      }
    } else if (!q || n.path.toLowerCase().includes(q) || n.name.toLowerCase().includes(q)) {
      out.push(n);
    }
  }
  return out;
}

interface FileTreeProps {
  paths: string[];
  serverNodes?: FsTreeNode[];
  activeFile: string | null;
  onSelectFile: (relPath: string) => void;
  onDeleteFile?: (relPath: string) => void;
  showHiddenAndDeps: boolean;
  onToggleHiddenAndDeps: (next: boolean) => void;
}

export const FileTree: React.FC<FileTreeProps> = ({
  paths,
  serverNodes,
  activeFile,
  onSelectFile,
  onDeleteFile,
  showHiddenAndDeps,
  onToggleHiddenAndDeps,
}) => {
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(['src', '.claude']));

  const baseTree = useMemo(() => {
    if (serverNodes && serverNodes.length > 0) return serverNodes;
    return buildFileTreeFromPaths(paths, showHiddenAndDeps);
  }, [serverNodes, paths, showHiddenAndDeps]);

  const visibleTree = useMemo(
    () => filterTreeNodes(baseTree, search, showHiddenAndDeps),
    [baseTree, search, showHiddenAndDeps]
  );

  const toggleDir = (dirPath: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else next.add(dirPath);
      return next;
    });
  };

  const renderNodes = (nodes: FsTreeNode[], depth = 0): React.ReactNode => {
    return nodes.map((node) => {
      const isDir = node.type === 'dir';
      const heavy = isDir && isHeavyDirName(node.name);
      const isOpen = Boolean(search.trim()) || expanded.has(node.path);
      const isActive = activeFile === node.path;

      if (isDir) {
        return (
          <div key={node.path}>
            <button
              type="button"
              onClick={() => toggleDir(node.path)}
              style={{ paddingLeft: `${8 + depth * 12}px` }}
              className={`flex w-full items-center gap-1 rounded px-1.5 py-1 text-left text-[11px] hover:bg-tc-inset ${
                heavy ? 'text-tc-subtle opacity-65' : 'text-tc-text-2'
              }`}
              title={heavy ? `${node.path} (collapsed generated/deps folder)` : node.path}
            >
              {isOpen ? (
                <ChevronDown className="h-3 w-3 shrink-0 text-tc-subtle" />
              ) : (
                <ChevronRight className="h-3 w-3 shrink-0 text-tc-subtle" />
              )}
              {isOpen ? (
                <FolderOpen className={`h-3 w-3 shrink-0 ${heavy ? 'text-tc-subtle' : 'text-amber-700 dark:text-amber-400/80'}`} />
              ) : (
                <Folder className={`h-3 w-3 shrink-0 ${heavy ? 'text-tc-subtle' : 'text-amber-700 dark:text-amber-400/70'}`} />
              )}
              <span className="truncate font-mono">{node.name}</span>
              {heavy && !showHiddenAndDeps && (
                <span className="ml-auto font-mono text-[9px] text-tc-subtle">deps</span>
              )}
            </button>
            {isOpen && node.children && node.children.length > 0 && renderNodes(node.children, depth + 1)}
          </div>
        );
      }

      return (
        <div
          key={node.path}
          style={{ paddingLeft: `${18 + depth * 12}px` }}
          className={`group flex items-center gap-1.5 rounded px-1.5 py-1 text-[11px] transition-colors ${
            isActive
              ? 'bg-emerald-500/12 text-emerald-800 dark:text-emerald-200'
              : 'text-tc-muted hover:bg-tc-inset hover:text-tc-text'
          }`}
        >
          <button
            type="button"
            onClick={() => onSelectFile(node.path)}
            className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
            title={node.path}
          >
            <FileCode2 className="h-3 w-3 shrink-0 text-tc-subtle" />
            <span className="truncate font-mono">{node.name}</span>
          </button>
          {onDeleteFile && (
            <button
              type="button"
              onClick={() => onDeleteFile(node.path)}
              className="hidden shrink-0 rounded p-0.5 text-tc-subtle hover:text-red-400 group-hover:block"
              aria-label={`Delete ${node.name}`}
            >
              <Trash2 className="h-2.5 w-2.5" />
            </button>
          )}
        </div>
      );
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col space-y-1.5">
      <div className="flex items-center gap-1">
        <div className="flex flex-1 items-center gap-1 rounded border border-tc-border bg-tc-canvas px-2 py-1">
          <Search className="h-3 w-3 shrink-0 text-tc-subtle" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter files…"
            aria-label="Filter workspace files"
            className="w-full bg-transparent font-mono text-[10.5px] text-tc-text-2 placeholder:text-tc-subtle outline-none"
          />
        </div>
        <button
          type="button"
          onClick={() => onToggleHiddenAndDeps(!showHiddenAndDeps)}
          className={`rounded border p-1 transition-colors ${
            showHiddenAndDeps
              ? 'border-emerald-500/40 bg-emerald-500/12 text-emerald-700 dark:text-emerald-300'
              : 'border-tc-border bg-tc-canvas text-tc-subtle hover:text-tc-text-2'
          }`}
          title={showHiddenAndDeps ? 'Hide hidden/deps folders' : 'Show hidden/deps folders (node_modules, .venv, Lib)'}
          aria-label="Toggle hidden and dependency folders"
        >
          {showHiddenAndDeps ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto space-y-0.5 pr-0.5">
        {visibleTree.length === 0 ? (
          <p className="px-2 py-3 text-[10.5px] text-tc-subtle">No matching files.</p>
        ) : (
          renderNodes(visibleTree)
        )}
      </div>
    </div>
  );
};
