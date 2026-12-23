/**
 * Phase 17 — Creative & Research Publishing Preparation Helpers.
 *
 * Prepares delivery packages and validation checklists for video/anime,
 * graphic design, audio, 3D/Blender, and research/documentation domains.
 * Never bypasses platform restrictions.
 */

import type { WebSourceRecord } from '../web/types.js';
import type { CreativeDeliveryChecklistItem, CreativePublishPackage } from './types.js';

export function buildMediaPublishPackage(params: {
  domain: 'video' | 'anime';
  title: string;
  format: string;
  width?: number;
  height?: number;
  codec?: string;
  hasAudio?: boolean;
  hasSubtitles?: boolean;
  thumbnailRef?: string;
  description?: string;
  platformHints?: string[];
}): CreativePublishPackage {
  const checklist: CreativeDeliveryChecklistItem[] = [
    {
      id: 'res',
      label: 'Resolution verified',
      passed: Boolean(params.width && params.height && params.width >= 640 && params.height >= 360),
      detail: params.width && params.height ? `${params.width}×${params.height}` : 'Missing resolution metadata.',
    },
    {
      id: 'codec',
      label: 'Codec specified',
      passed: Boolean(params.codec),
      detail: params.codec ? `Codec: ${params.codec}` : 'Run FFprobe to confirm video codec.',
    },
    {
      id: 'audio',
      label: 'Audio stream present',
      passed: Boolean(params.hasAudio),
      detail: params.hasAudio ? 'Audio stream verified.' : 'No verified audio stream reported.',
    },
    {
      id: 'subs',
      label: 'Subtitles checked',
      passed: params.hasSubtitles !== undefined ? params.hasSubtitles : false,
      detail: params.hasSubtitles ? 'Subtitle stream/sidecar attached.' : 'Optional subtitles not attached yet.',
    },
    {
      id: 'thumb',
      label: 'Thumbnail & description',
      passed: Boolean(params.thumbnailRef && params.description),
      detail: params.thumbnailRef && params.description ? 'Ready for platform upload.' : 'Missing thumbnail or description.',
    },
  ];
  return {
    id: `cpk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    domain: params.domain,
    title: params.title,
    format: params.format,
    platformHints: params.platformHints ?? ['official-api-only', 'local-archive'],
    metadata: {
      width: params.width ?? 0,
      height: params.height ?? 0,
      codec: params.codec ?? 'unknown',
      hasAudio: Boolean(params.hasAudio),
      hasSubtitles: Boolean(params.hasSubtitles),
    },
    checklist,
    readyForDelivery: checklist.filter((c) => c.id !== 'subs').every((c) => c.passed),
    externalDependencies: [],
    createdAt: Date.now(),
  };
}

export function buildDesignOr3dPackage(params: {
  domain: 'graphic_design' | 'audio' | '3d_blender';
  title: string;
  format: string;
  sourceFilePreserved: boolean;
  metadataVerified: boolean;
  externalDependencies?: string[];
  platformHints?: string[];
}): CreativePublishPackage {
  const deps = params.externalDependencies ?? [];
  const checklist: CreativeDeliveryChecklistItem[] = [
    {
      id: 'source',
      label: 'Source master preserved',
      passed: params.sourceFilePreserved,
      detail: params.sourceFilePreserved ? 'Original editable source preserved.' : 'Confirm master file backup before delivery.',
    },
    {
      id: 'meta',
      label: 'Format & metadata verified',
      passed: params.metadataVerified,
      detail: params.metadataVerified ? `Verified .${params.format} output.` : 'Metadata validation pending.',
    },
    {
      id: 'deps',
      label: 'External dependencies resolved',
      passed: deps.length === 0,
      detail: deps.length === 0 ? 'All linked assets self-contained.' : `Unpacked dependencies: ${deps.join(', ')}`,
    },
  ];
  return {
    id: `cpk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    domain: params.domain,
    title: params.title,
    format: params.format,
    platformHints: params.platformHints ?? ['local-delivery'],
    metadata: { sourceFilePreserved: params.sourceFilePreserved, format: params.format },
    checklist,
    readyForDelivery: checklist.every((c) => c.passed),
    externalDependencies: deps,
    createdAt: Date.now(),
  };
}

export function buildResearchDeliveryPackage(params: {
  title: string;
  format: 'md' | 'html' | 'pdf' | 'json';
  sources: WebSourceRecord[];
  hasReportBody: boolean;
}): CreativePublishPackage {
  const checklist: CreativeDeliveryChecklistItem[] = [
    {
      id: 'body',
      label: 'Report content present',
      passed: params.hasReportBody,
      detail: params.hasReportBody ? 'Synthesized body attached.' : 'Report body is empty.',
    },
    {
      id: 'citations',
      label: 'Verified sources attached',
      passed: params.sources.length > 0,
      detail: `${params.sources.length} source(s) linked from Source Registry.`,
    },
  ];
  return {
    id: `cpk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    domain: 'research_docs',
    title: params.title,
    format: params.format,
    platformHints: ['export-download'],
    metadata: { format: params.format, sourceCount: params.sources.length },
    checklist,
    readyForDelivery: checklist.every((c) => c.passed),
    externalDependencies: [],
    citationsIncluded: params.sources.length,
    createdAt: Date.now(),
  };
}
