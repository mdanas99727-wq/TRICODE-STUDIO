/**
 * Phase 17 — Universal Release Manager.
 *
 * Manages semantic/creative versioning, changelogs, release notes,
 * approvals, rollback linkage, and verified-artifact enforcement.
 */

import type { DeliverableRecord, ReleaseRecord } from './types.js';

export function parseSemver(version: string): [number, number, number] | null {
  const m = version.trim().replace(/^v/i, '').match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function bumpSemver(version: string, kind: 'major' | 'minor' | 'patch'): string {
  const parsed = parseSemver(version);
  if (!parsed) return '1.0.0';
  const [maj, min, pat] = parsed;
  if (kind === 'major') return `${maj + 1}.0.0`;
  if (kind === 'minor') return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

export function generateChangelogMarkdown(params: {
  version: string;
  title: string;
  releaseNotes: string;
  deliverables: DeliverableRecord[];
}): string {
  const dateStr = new Date().toISOString().slice(0, 10);
  const lines: string[] = [
    `# ${params.version} — ${params.title}`,
    '',
    `**Date:** ${dateStr}`,
    '',
    '## Notes',
    params.releaseNotes.trim() || 'No release notes provided.',
    '',
    '## Verified Artifacts & Deliverables',
  ];
  if (params.deliverables.length === 0) {
    lines.push('- None attached yet.');
  } else {
    for (const d of params.deliverables) {
      const check = d.validationStatus === 'verified' ? 'verified' : d.validationStatus;
      lines.push(
        `- **${d.name}** (${d.format}, v${d.version}) — status: \`${check}\`${d.checksumSha256 ? `, sha256: \`${d.checksumSha256.slice(0, 12)}…\`` : ''}`
      );
    }
  }
  return lines.join('\n');
}

export function prepareGitTagCommand(version: string, message: string): string {
  const safeTag = version.trim().replace(/[^a-zA-Z0-9._-]/g, '');
  const tag = safeTag.startsWith('v') ? safeTag : `v${safeTag}`;
  const safeMsg = message.replace(/["`$\\]/g, '').slice(0, 120);
  return `git tag -a ${tag} -m "${safeMsg || `Release ${tag}`}"`;
}

export function createReleaseRecord(params: {
  projectId: string;
  version: string;
  kind: ReleaseRecord['kind'];
  title: string;
  releaseNotes: string;
  deliverables: DeliverableRecord[];
  artifactIds?: string[];
  deploymentIds?: string[];
  previousReleaseId?: string;
}): { ok: boolean; release?: ReleaseRecord; error?: string } {
  const unverified = params.deliverables.filter((d) => d.validationStatus !== 'verified');
  if (params.deliverables.length > 0 && unverified.length > 0) {
    return {
      ok: false,
      error: `All deliverables attached to a release must be verified first (unverified: ${unverified.map((d) => d.name).join(', ')}).`,
    };
  }
  const now = Date.now();
  const changelogMarkdown = generateChangelogMarkdown({
    version: params.version,
    title: params.title,
    releaseNotes: params.releaseNotes,
    deliverables: params.deliverables,
  });
  return {
    ok: true,
    release: {
      id: `rel_${now}_${Math.random().toString(36).slice(2, 7)}`,
      projectId: params.projectId,
      version: params.version.trim(),
      kind: params.kind,
      title: params.title.trim(),
      releaseNotes: params.releaseNotes.trim(),
      changelogMarkdown,
      gitTagHint:
        params.kind === 'software' || params.kind === 'web'
          ? prepareGitTagCommand(params.version, params.title)
          : undefined,
      deliverableIds: params.deliverables.map((d) => d.id),
      artifactIds: params.artifactIds ? [...params.artifactIds] : [],
      deploymentIds: params.deploymentIds ? [...params.deploymentIds] : [],
      approvalStatus: 'draft',
      status: params.deliverables.length > 0 ? 'ready' : 'draft',
      previousReleaseId: params.previousReleaseId,
      createdAt: now,
      updatedAt: now,
    },
  };
}

export function approveRelease(release: ReleaseRecord, approved: boolean): ReleaseRecord {
  return {
    ...release,
    approvalStatus: approved ? 'approved' : 'rejected',
    updatedAt: Date.now(),
  };
}

export function markReleasePublished(release: ReleaseRecord): {
  ok: boolean;
  release: ReleaseRecord;
  error?: string;
} {
  if (release.deliverableIds.length === 0) {
    return {
      ok: false,
      release,
      error: 'A release must reference at least one verified deliverable before publishing.',
    };
  }
  if (release.approvalStatus !== 'approved') {
    return {
      ok: false,
      release,
      error: 'Explicit release approval is required before publishing.',
    };
  }
  const now = Date.now();
  return {
    ok: true,
    release: {
      ...release,
      status: 'published',
      publishedAt: now,
      updatedAt: now,
    },
  };
}
