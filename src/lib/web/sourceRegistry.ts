/**
 * Phase 16 — Unified Source & Citation Registry.
 *
 * Never fabricates URLs, quotations, or citations.
 * Clearly marks self-published claims as `unverified_self_claim`.
 */

import { screenUntrustedWebContent, validateSafeWebUrl } from './webSecurity.js';
import type {
  WebCitationStyle,
  WebClaimConflict,
  WebSourceRecord,
  WebSourceReliability,
} from './types.js';

const OFFICIAL_DOC_HOST_RE = /^(docs\.|developer\.|api\.|learn\.|react\.dev|nodejs\.org|python\.org|developer\.mozilla\.org|firebase\.google\.com|docs\.blender\.org|ffmpeg\.org|git-scm\.com)/i;

export function inferSourceReliability(url: string, isSelfDescription = false): {
  reliability: WebSourceReliability;
  note: string;
} {
  if (isSelfDescription) {
    return {
      reliability: 'unverified_self_claim',
      note: 'Self-description from the site itself; verify independently before treating as fact.',
    };
  }
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (OFFICIAL_DOC_HOST_RE.test(host) || /\.gov$|\.edu$/i.test(host)) {
      return {
        reliability: 'official_docs',
        note: 'Official documentation or institutional domain.',
      };
    }
    if (/github\.com|arxiv\.org|ietf\.org|w3\.org/i.test(host)) {
      return {
        reliability: 'primary_source',
        note: 'Primary technical/specification repository.',
      };
    }
    return {
      reliability: 'reputable_secondary',
      note: 'External web source; cross-check key claims across multiple sources.',
    };
  } catch {
    return { reliability: 'unknown', note: 'Unable to classify source reliability.' };
  }
}

export function extractDatesFromText(text: string): { publishedDate?: string; eventDate?: string } {
  const isoMatch = text.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
  const longMatch = text.match(
    /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s+20\d{2}\b/i
  );
  const yearMatch = text.match(/\b(20[12]\d)\b/);
  const dateStr = isoMatch?.[1] || longMatch?.[0] || yearMatch?.[1];
  return dateStr ? { publishedDate: dateStr } : {};
}

export function createSourceRecord(params: {
  url: string;
  title: string;
  projectId?: string;
  author?: string;
  publishedDate?: string;
  contentSnippet?: string;
  claims?: string[];
  isSelfDescription?: boolean;
}): { ok: boolean; source?: WebSourceRecord; error?: string } {
  const check = validateSafeWebUrl(params.url);
  if (!check.ok || !check.normalized) {
    return { ok: false, error: check.error || 'Invalid source URL.' };
  }
  const url = check.normalized;
  const domain = new URL(url).hostname.toLowerCase();
  const screened = screenUntrustedWebContent(params.contentSnippet || '');
  const extracted = params.publishedDate
    ? { publishedDate: params.publishedDate }
    : extractDatesFromText(`${params.title} ${params.contentSnippet || ''}`);
  const rel = inferSourceReliability(url, params.isSelfDescription);

  const source: WebSourceRecord = {
    id: `src_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    projectId: params.projectId,
    url,
    title: (params.title || domain).trim().slice(0, 200),
    domain,
    author: params.author?.trim() || undefined,
    publishedDate: extracted.publishedDate,
    accessedAt: Date.now(),
    excerptRef: screened.sanitizedText ? screened.sanitizedText.slice(0, 400) : undefined,
    claims: (params.claims || []).map((c) => c.trim()).filter(Boolean),
    reliability: rel.reliability,
    reliabilityNote: rel.note,
    untrustedScreened: true,
    injectionFlags: screened.flags,
  };
  return { ok: true, source };
}

export function formatCitation(source: WebSourceRecord, style: WebCitationStyle): string {
  const accessDate = new Date(source.accessedAt).toISOString().slice(0, 10);
  const year = source.publishedDate?.slice(0, 4) || 'n.d.';
  switch (style) {
    case 'markdown_links':
      return `[${source.title}](${source.url}) (${source.domain}, accessed ${accessDate})`;
    case 'apa':
      return `${source.author || source.domain}. (${year}). ${source.title}. Retrieved ${accessDate}, from ${source.url}`;
    case 'mla':
      return `${source.author ? `${source.author}. ` : ''}"${source.title}." ${source.domain}, ${source.publishedDate || 'n.d.'}, ${source.url}. Accessed ${accessDate}.`;
    case 'inline':
    default:
      return `[${source.domain}: ${source.title} — ${source.url}]`;
  }
}

export function formatBibliography(sources: WebSourceRecord[], style: WebCitationStyle): string {
  if (sources.length === 0) return 'No sources attached.';
  return sources.map((s, idx) => `${idx + 1}. ${formatCitation(s, style)}`).join('\n');
}

/**
 * Lightweight contradiction detector comparing negation/numeric disagreements across source claims.
 */
export function detectSourceConflicts(sources: WebSourceRecord[]): WebClaimConflict[] {
  const conflicts: WebClaimConflict[] = [];
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

  for (let i = 0; i < sources.length; i++) {
    for (let j = i + 1; j < sources.length; j++) {
      const a = sources[i];
      const b = sources[j];
      for (const claimA of a.claims) {
        const na = norm(claimA);
        const tokensA = new Set(na.split(' ').filter((t) => t.length > 3));
        for (const claimB of b.claims) {
          const nb = norm(claimB);
          if (na === nb) continue;
          const overlap = nb.split(' ').filter((t) => t.length > 3 && tokensA.has(t));
          if (overlap.length < 2) continue;

          const negA = /\b(not|never|no|deprecated|unsupported|disabled)\b/.test(na);
          const negB = /\b(not|never|no|deprecated|unsupported|disabled)\b/.test(nb);
          const numsA = na.match(/\b\d+(?:\.\d+)?\b/g)?.join(',') || '';
          const numsB = nb.match(/\b\d+(?:\.\d+)?\b/g)?.join(',') || '';

          if (negA !== negB || (numsA && numsB && numsA !== numsB)) {
            conflicts.push({
              id: `conf_${a.id}_${b.id}_${conflicts.length}`,
              topic: overlap.slice(0, 3).join(' '),
              sourceAId: a.id,
              claimA,
              sourceBId: b.id,
              claimB,
              detectedAt: Date.now(),
              severity: 'warning',
            });
          }
        }
      }
    }
  }
  return conflicts;
}
