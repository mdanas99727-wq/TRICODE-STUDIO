/**
 * Phase 16 — Website & Web Application Inspection / Testing Helpers.
 *
 * Uses safe fixtures only; never submits real customer data.
 */

import type { WebTestCheckResult, WebTestReport } from './types.js';
import { validateSafeWebUrl } from './webSecurity.js';

export function extractLinksFromHtml(baseUrl: string, html: string): string[] {
  const links = new Set<string>();
  const re = /href\s*=\s*["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null && links.size < 100) {
    const raw = m[1].trim();
    if (!raw || raw.startsWith('#') || raw.startsWith('mailto:') || raw.startsWith('javascript:')) continue;
    try {
      const resolved = new URL(raw, baseUrl).toString();
      if (validateSafeWebUrl(resolved).ok) {
        links.add(resolved);
      }
    } catch {
      // Skip invalid URLs
    }
  }
  return Array.from(links);
}

export function inspectHtmlMetadataAndAccessibility(params: {
  url: string;
  html: string;
  httpStatus?: number;
  projectId?: string;
}): WebTestReport {
  const html = params.html || '';
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1]?.replace(/\s+/g, ' ').trim();
  const description = html.match(/<meta[^>]*name=["']description["'][^>]*content=["']([^"']+)["']/i)?.[1]?.trim();
  const canonical = html.match(/<link[^>]*rel=["']canonical["'][^>]*href=["']([^"']+)["']/i)?.[1]?.trim();
  const viewport = html.match(/<meta[^>]*name=["']viewport["'][^>]*content=["']([^"']+)["']/i)?.[1]?.trim();
  const hasH1 = /<h1[\s>]/i.test(html);
  const imgsWithoutAlt = Array.from(html.matchAll(/<img\b[^>]*>/gi)).filter((m) => !/\balt\s*=/i.test(m[0])).length;
  const links = extractLinksFromHtml(params.url, html);

  const checks: WebTestCheckResult[] = [
    {
      id: 'chk_load',
      category: 'page_load',
      status:
        params.httpStatus === undefined
          ? 'untested'
          : params.httpStatus >= 200 && params.httpStatus < 400
          ? 'passed'
          : 'failed',
      detail: params.httpStatus !== undefined ? `HTTP ${params.httpStatus}` : 'HTTP status unavailable.',
    },
    {
      id: 'chk_meta',
      category: 'metadata',
      status: title && description ? 'passed' : title ? 'warning' : 'failed',
      detail: `title: ${title ? 'present' : 'missing'}, description: ${description ? 'present' : 'missing'}.`,
    },
    {
      id: 'chk_viewport',
      category: 'responsive_layout',
      status: viewport ? 'passed' : 'warning',
      detail: viewport ? `Viewport meta set (${viewport}).` : 'Missing responsive viewport meta tag.',
    },
    {
      id: 'chk_a11y',
      category: 'accessibility',
      status: hasH1 && imgsWithoutAlt === 0 ? 'passed' : 'warning',
      detail: `h1: ${hasH1 ? 'present' : 'missing'}, images missing alt: ${imgsWithoutAlt}.`,
    },
    {
      id: 'chk_links',
      category: 'broken_links',
      status: 'untested',
      detail: `Discovered ${links.length} outbound/internal safe link(s); HEAD probing not executed automatically.`,
    },
    {
      id: 'chk_console',
      category: 'console_errors',
      status: 'untested',
      detail: 'Requires connected interactive browser backend to inspect runtime console errors.',
    },
  ];

  return {
    id: `wtest_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    url: params.url,
    projectId: params.projectId,
    usesSafeFixturesOnly: true,
    checks,
    brokenLinks: [],
    metadata: { title, description, canonical, viewport },
    checkedAt: Date.now(),
  };
}
