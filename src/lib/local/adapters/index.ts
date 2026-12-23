/**
 * Phase 10 — Extensible Local Tool Adapter Registry.
 *
 * Pre-registers all built-in adapters (Blender, FFmpeg, FFprobe, Python, Node.js,
 * npm, Git, plus specs for PowerShell, ImageMagick, yt-dlp, Whisper, Claude CLI)
 * and exposes `registerToolAdapter` for future tools without modifying core engine code.
 */

import { BUILTIN_TOOL_SPECS } from '../localToolRegistry.js';
import type { LocalToolAdapter } from '../types.js';
import { blenderAdapter } from './blenderAdapter.js';
import { gitAdapter, nodeAdapter, npmAdapter, pythonAdapter } from './devAdapters.js';
import { ffmpegAdapter, ffprobeAdapter } from './ffmpegAdapter.js';

const adapterRegistry = new Map<string, LocalToolAdapter>();

function registerDefaults(): void {
  const rich: LocalToolAdapter[] = [
    blenderAdapter,
    ffmpegAdapter,
    ffprobeAdapter,
    pythonAdapter,
    nodeAdapter,
    npmAdapter,
    gitAdapter,
  ];
  for (const a of rich) {
    adapterRegistry.set(a.spec.id, a);
  }
  for (const spec of BUILTIN_TOOL_SPECS) {
    if (!adapterRegistry.has(spec.id)) {
      adapterRegistry.set(spec.id, {
        spec,
        buildQuickTestArgs: spec.supportsQuickTest ? () => [...spec.versionArgs] : undefined,
      });
    }
  }
}

registerDefaults();

export function registerToolAdapter(adapter: LocalToolAdapter): void {
  adapterRegistry.set(adapter.spec.id.toLowerCase(), adapter);
}

export function getToolAdapter(toolId: string): LocalToolAdapter | undefined {
  return adapterRegistry.get(toolId.toLowerCase());
}

export function listToolAdapters(): LocalToolAdapter[] {
  return Array.from(adapterRegistry.values());
}

export * from './blenderAdapter.js';
export * from './ffmpegAdapter.js';
export * from './devAdapters.js';
