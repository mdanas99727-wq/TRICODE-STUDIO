/**
 * Phase 16 — Provider-Independent Web Research & Documentation Intelligence Engine.
 *
 * Guarantees:
 * - Never fabricates sources, quotations, URLs, or citations.
 * - Clearly separates `source_fact` (backed by real sourceIds) from `interpretation`.
 * - Tracks all 9 research stages explicitly.
 */

import { createCorrelationId } from '../reliability/observabilityEngine.js';
import { createSourceRecord, detectSourceConflicts, formatBibliography } from './sourceRegistry.js';
import type { WebSearchResultItem } from '../integrations/types.js';
import type {
  DocIntelligenceEntry,
  WebCitationStyle,
  WebResearchFinding,
  WebResearchSession,
  WebSourceRecord,
} from './types.js';

export function generateSearchQueries(objective: string): string[] {
  const clean = objective.trim().replace(/\s+/g, ' ');
  if (!clean) return [];
  const lower = clean.toLowerCase();
  const queries = [clean];
  if (/\b(doc|docs|documentation|api|library|sdk|framework|version)\b/.test(lower)) {
    queries.push(`${clean} official documentation`);
    queries.push(`${clean} release notes deprecated`);
  } else if (/\b(compare|vs|versus|alternative|benchmark)\b/.test(lower)) {
    queries.push(`${clean} comparison table`);
    queries.push(`${clean} limitations pricing`);
  } else if (/\b(lton|anime|visual|reference|environment|scene)\b/.test(lower)) {
    queries.push(`${clean} lighting composition visual reference`);
    queries.push(`${clean} historical architectural reference`);
  } else {
    queries.push(`${clean} primary source`);
    queries.push(`${clean} recent updates 2026`);
  }
  return Array.from(new Set(queries)).slice(0, 4);
}

export function createResearchSession(params: {
  objective: string;
  projectId?: string;
  domainId?: string;
  origin?: WebResearchSession['origin'];
  citationStyle?: WebCitationStyle;
}): WebResearchSession {
  const now = Date.now();
  return {
    id: `res_${now}_${Math.random().toString(36).slice(2, 7)}`,
    projectId: params.projectId,
    domainId: params.domainId,
    correlationId: createCorrelationId('webres'),
    objective: params.objective.trim(),
    status: 'draft',
    currentStage: 'generate_queries',
    queries: generateSearchQueries(params.objective),
    sourceIds: [],
    findings: [],
    conflicts: [],
    missingInformation: [],
    notes: '',
    reportMarkdown: '',
    citationStyle: params.citationStyle ?? 'markdown_links',
    origin: params.origin ?? 'research-ui',
    createdAt: now,
    updatedAt: now,
  };
}

export function synthesizeResearchReport(
  session: WebResearchSession,
  sources: WebSourceRecord[]
): WebResearchSession {
  const attached = sources.filter((s) => session.sourceIds.includes(s.id));
  const conflicts = detectSourceConflicts(attached);

  const facts: WebResearchFinding[] = [];
  for (const s of attached) {
    if (s.claims.length > 0) {
      for (const claim of s.claims) {
        facts.push({
          id: `fact_${s.id}_${facts.length}`,
          kind: 'source_fact',
          text: claim,
          sourceIds: [s.id],
          confidence: s.reliability === 'official_docs' || s.reliability === 'primary_source' ? 'high' : 'medium',
        });
      }
    } else if (s.excerptRef) {
      facts.push({
        id: `fact_${s.id}_${facts.length}`,
        kind: 'source_fact',
        text: s.excerptRef,
        sourceIds: [s.id],
        confidence: 'medium',
      });
    }
  }

  const missing: string[] = [];
  if (attached.length === 0) {
    missing.push('No verified external sources have been inspected yet. Fetch a URL or attach a real source.');
  }
  if (attached.length === 1) {
    missing.push('Only 1 source attached; add independent corroborating sources to reduce bias.');
  }
  if (conflicts.length > 0) {
    missing.push(`${conflicts.length} conflicting claim(s) require manual review before treating as settled.`);
  }
  if (attached.some((s) => s.reliability === 'unverified_self_claim')) {
    missing.push('Contains self-description claim(s); verify independently.');
  }

  const interpretations: WebResearchFinding[] = [];
  if (attached.length > 0) {
    interpretations.push({
      id: `interp_${session.id}_summary`,
      kind: 'interpretation',
      text: `Synthesized ${facts.length} sourced statement(s) across ${attached.length} source(s) (${conflicts.length} conflict(s) flagged).`,
      sourceIds: attached.map((s) => s.id),
      confidence: conflicts.length > 0 ? 'low' : attached.length >= 2 ? 'medium' : 'low',
    });
  }

  const reportLines: string[] = [
    `# Research Report: ${session.objective}`,
    '',
    `**Status:** ${attached.length > 0 ? 'Sourced draft' : 'Awaiting sources'}  `,
    `**Sources inspected:** ${attached.length}  `,
    `**Conflicts detected:** ${conflicts.length}`,
    '',
    '## Source-Backed Facts',
    facts.length > 0
      ? facts.map((f) => `- ${f.text} *(sources: ${f.sourceIds.join(', ')})*`).join('\n')
      : '- None recorded yet (TriCode Studio never fabricates citations or facts).',
    '',
    '## Engine Interpretation (Separate from Source Facts)',
    interpretations.length > 0
      ? interpretations.map((i) => `- ${i.text}`).join('\n')
      : '- Pending inspected sources.',
    '',
  ];

  if (conflicts.length > 0) {
    reportLines.push('## Conflicting Claims');
    for (const c of conflicts) {
      reportLines.push(`- **${c.topic}**: "${c.claimA}" (${c.sourceAId}) vs "${c.claimB}" (${c.sourceBId})`);
    }
    reportLines.push('');
  }

  if (missing.length > 0) {
    reportLines.push('## Missing Information / Gaps');
    for (const m of missing) reportLines.push(`- ${m}`);
    reportLines.push('');
  }

  reportLines.push('## References');
  reportLines.push(formatBibliography(attached, session.citationStyle));

  return {
    ...session,
    status: attached.length > 0 ? 'completed' : 'paused',
    currentStage: attached.length > 0 ? 'attach_citations' : 'find_sources',
    findings: [...facts, ...interpretations],
    conflicts,
    missingInformation: missing,
    reportMarkdown: reportLines.join('\n'),
    updatedAt: Date.now(),
  };
}

export function buildDocumentationIntelligence(params: {
  library: string;
  version?: string;
  sourceUrl: string;
  content: string;
}): DocIntelligenceEntry {
  const host = (() => {
    try {
      return new URL(params.sourceUrl).hostname.toLowerCase();
    } catch {
      return '';
    }
  })();
  const isOfficialDocs = /^(docs\.|developer\.|react\.dev|nodejs\.org|python\.org|developer\.mozilla\.org|firebase\.google\.com|docs\.blender\.org|ffmpeg\.org)/i.test(host);

  const codeMatches = Array.from(params.content.matchAll(/```[\w-]*\n([\s\S]*?)```/g))
    .map((m) => m[1].trim().slice(0, 400))
    .slice(0, 5);

  const deprecatedMentions = params.content
    .split(/[\n.]+/)
    .map((line) => line.trim())
    .filter((line) => /\b(deprecated|removed in|legacy|replaced by)\b/i.test(line))
    .slice(0, 6);

  return {
    id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    library: params.library.trim(),
    version: params.version?.trim() || undefined,
    sourceUrl: params.sourceUrl,
    isOfficialDocs,
    codeExamples: codeMatches,
    deprecatedMentions,
    releaseNotesSummary: deprecatedMentions.length > 0
      ? `Detected ${deprecatedMentions.length} deprecation/migration note(s).`
      : 'No explicit deprecation notices detected in excerpt.',
    accessedAt: Date.now(),
  };
}

/**
 * Phase 20 — Connects real web search results (Firecrawl / Brave / Tavily)
 * into the existing Source Registry and Research Session without fabricating URLs.
 */
export function ingestSearchResultsIntoSession(params: {
  session: WebResearchSession;
  existingSources: WebSourceRecord[];
  results: WebSearchResultItem[];
}): {
  session: WebResearchSession;
  addedSources: WebSourceRecord[];
  rejectedUrls: Array<{ url: string; reason: string }>;
} {
  const existingUrls = new Set(params.existingSources.map((s) => s.url.toLowerCase()));
  const addedSources: WebSourceRecord[] = [];
  const rejectedUrls: Array<{ url: string; reason: string }> = [];
  const attachedIds = new Set(params.session.sourceIds);

  for (const item of params.results) {
    const cleanUrl = (item.url || '').trim();
    if (!cleanUrl) continue;
    if (existingUrls.has(cleanUrl.toLowerCase())) {
      const match = params.existingSources.find((s) => s.url.toLowerCase() === cleanUrl.toLowerCase());
      if (match) attachedIds.add(match.id);
      continue;
    }
    const created = createSourceRecord({
      url: cleanUrl,
      title: item.title || cleanUrl,
      projectId: params.session.projectId,
      publishedDate: item.publishedDate,
      contentSnippet: item.snippet,
      claims: item.snippet ? [item.snippet.slice(0, 240)] : [],
    });
    if (!created.ok || !created.source) {
      rejectedUrls.push({ url: cleanUrl, reason: created.error || 'Rejected by source safety check.' });
      continue;
    }
    existingUrls.add(created.source.url.toLowerCase());
    addedSources.push(created.source);
    attachedIds.add(created.source.id);
  }

  return {
    session: {
      ...params.session,
      sourceIds: Array.from(attachedIds),
      currentStage: addedSources.length > 0 ? 'inspect_content' : params.session.currentStage,
      updatedAt: Date.now(),
    },
    addedSources,
    rejectedUrls,
  };
}

