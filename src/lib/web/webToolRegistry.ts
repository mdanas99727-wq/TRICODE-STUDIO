/**
 * Phase 16 — Authoritative Unified Web Tool Registry.
 *
 * Strictly honest capability reporting:
 * - Never advertises unconfigured external search APIs or disconnected browsers as available.
 * - Dynamically detects trusted browser MCP servers and server-side /api/webfetch.
 */

import type { McpServerConfig } from '../../shared/types.js';
import type { LocalToolRecord } from '../local/types.js';
import type { WebToolDescriptor } from './types.js';

export interface WebRegistryContext {
  webfetchEndpointAvailable: boolean;
  searchApiConfigured?: boolean;
  searchProviderName?: string;
  mcpServers: McpServerConfig[];
  localTools: LocalToolRecord[];
  bridgeConnected: boolean;
}

const BROWSER_MCP_RE = /playwright|puppeteer|browser|selenium|chrome|firecrawl|crawl/i;

export function buildUnifiedWebToolRegistry(ctx: WebRegistryContext): WebToolDescriptor[] {
  const trustedBrowserMcp = ctx.mcpServers.find(
    (s) => s.trusted && s.enabled && s.status === 'connected' && BROWSER_MCP_RE.test(`${s.name} ${s.id}`)
  );
  const searchReady = Boolean(ctx.searchApiConfigured);
  const bridgeBrowserReady =
    ctx.bridgeConnected &&
    ctx.localTools.some((t) => t.status === 'installed_verified' && /chrome|edge|playwright|python/i.test(t.name));
  const browserAvailable = Boolean(trustedBrowserMcp || bridgeBrowserReady);
  const browserEnv = trustedBrowserMcp
    ? ('mcp_browser' as const)
    : bridgeBrowserReady
    ? ('windows_bridge_browser' as const)
    : ('mcp_browser' as const);
  const browserProvenance = trustedBrowserMcp
    ? `Trusted MCP server: ${trustedBrowserMcp.name}`
    : bridgeBrowserReady
    ? 'Windows Companion Bridge browser runtime'
    : 'No trusted browser MCP server or Bridge browser adapter connected';

  return [
    {
      id: 'web.search',
      name: 'Web Search',
      category: 'research',
      description: 'Search the web for relevant sources and citations.',
      available: searchReady,
      environment: 'external_search_api',
      riskLevel: 'read_only',
      permissionRequired: 'read',
      timeoutMs: 12_000,
      status: searchReady ? 'available' : 'unconfigured',
      provenance: searchReady ? `Search API: ${ctx.searchProviderName || 'configured'}` : 'No search API configured',
      inputSchema: { query: 'string', maxResults: 'number?' },
      outputSchema: { sources: 'WebSourceRecord[]' },
      unavailableReason: searchReady
        ? undefined
        : 'Configure a search API or connect a trusted search MCP server. You can still inspect URLs directly via /api/webfetch.',
    },
    {
      id: 'web.docs_search',
      name: 'Documentation Search',
      category: 'research',
      description: 'Discover official library documentation, versions, and release notes.',
      available: searchReady || ctx.webfetchEndpointAvailable,
      environment: searchReady ? 'external_search_api' : 'server_webfetch',
      riskLevel: 'read_only',
      permissionRequired: 'read',
      timeoutMs: 10_000,
      status: searchReady || ctx.webfetchEndpointAvailable ? 'available' : 'unavailable',
      provenance: searchReady ? `Search API: ${ctx.searchProviderName || 'configured'}` : 'Direct URL inspection via /api/webfetch',
      inputSchema: { library: 'string', version: 'string?', docsUrl: 'string?' },
      outputSchema: { entry: 'DocIntelligenceEntry' },
    },
    {
      id: 'web.open_url',
      name: 'Open & Extract URL',
      category: 'inspection',
      description: 'Fetch a public HTTP/HTTPS URL safely (SSRF/redirect protected) and extract clean text.',
      available: ctx.webfetchEndpointAvailable,
      environment: 'server_webfetch',
      riskLevel: 'read_only',
      permissionRequired: 'read',
      timeoutMs: 8_000,
      status: ctx.webfetchEndpointAvailable ? 'available' : 'unavailable',
      provenance: 'Built-in Express /api/webfetch (SSRF-guarded, rate-limited)',
      inputSchema: { url: 'string' },
      outputSchema: { status: 'number', contentType: 'string', content: 'string' },
      unavailableReason: ctx.webfetchEndpointAvailable ? undefined : '/api/webfetch endpoint unavailable.',
    },
    {
      id: 'web.inspect_metadata',
      name: 'Inspect Page Metadata & Links',
      category: 'inspection',
      description: 'Extract HTML title, meta description, canonical link, headings, and outbound links.',
      available: ctx.webfetchEndpointAvailable,
      environment: 'server_webfetch',
      riskLevel: 'read_only',
      permissionRequired: 'read',
      timeoutMs: 8_000,
      status: ctx.webfetchEndpointAvailable ? 'available' : 'unavailable',
      provenance: 'Built-in HTML metadata inspector',
      inputSchema: { url: 'string', html: 'string?' },
      outputSchema: { metadata: 'object', links: 'string[]' },
    },
    {
      id: 'browser.navigate',
      name: 'Browser Navigate & Inspect',
      category: 'browser',
      description: 'Navigate pages and inspect accessibility tree using a trusted browser backend.',
      available: browserAvailable,
      environment: browserEnv,
      riskLevel: 'read_only',
      permissionRequired: 'read',
      timeoutMs: 20_000,
      status: browserAvailable ? 'available' : 'unavailable',
      provenance: browserProvenance,
      inputSchema: { sessionId: 'string', url: 'string' },
      outputSchema: { currentUrl: 'string', pageTitle: 'string', verified: 'boolean' },
      unavailableReason: browserAvailable ? undefined : browserProvenance,
    },
    {
      id: 'browser.interact',
      name: 'Browser Click / Type / Fill Form',
      category: 'browser',
      description: 'Interact with page controls using role/label locators without submitting side effects.',
      available: browserAvailable,
      environment: browserEnv,
      riskLevel: 'reversible',
      permissionRequired: 'confirm',
      timeoutMs: 20_000,
      status: browserAvailable ? 'permission_required' : 'unavailable',
      provenance: browserProvenance,
      inputSchema: { sessionId: 'string', action: 'string', target: 'string', value: 'string?' },
      outputSchema: { verified: 'boolean', verificationNote: 'string' },
      unavailableReason: browserAvailable ? undefined : browserProvenance,
    },
    {
      id: 'browser.submit_external',
      name: 'Browser Submit / External Side Effect',
      category: 'browser',
      description: 'Commit form submissions, posts, messages, or settings updates after explicit approval.',
      available: browserAvailable,
      environment: browserEnv,
      riskLevel: 'external_side_effect',
      permissionRequired: 'explicit_approval',
      timeoutMs: 25_000,
      status: browserAvailable ? 'permission_required' : 'unavailable',
      provenance: browserProvenance,
      inputSchema: { sessionId: 'string', action: 'string', target: 'string', approvalId: 'string' },
      outputSchema: { verified: 'boolean', confirmation: 'string' },
      unavailableReason: browserAvailable ? undefined : browserProvenance,
    },
    {
      id: 'browser.screenshot',
      name: 'Capture Screenshot',
      category: 'browser',
      description: 'Capture viewport screenshot from an active trusted browser session.',
      available: browserAvailable,
      environment: browserEnv,
      riskLevel: 'read_only',
      permissionRequired: 'read',
      timeoutMs: 20_000,
      status: browserAvailable ? 'available' : 'unavailable',
      provenance: browserProvenance,
      inputSchema: { sessionId: 'string', label: 'string?' },
      outputSchema: { ref: 'string', capturedAt: 'number' },
      unavailableReason: browserAvailable ? undefined : browserProvenance,
    },
    {
      id: 'files.download',
      name: 'Controlled File Download',
      category: 'files',
      description: 'Validate URL, MIME type, filename, and size cap before registering a downloaded asset.',
      available: true,
      environment: 'local_only',
      riskLevel: 'reversible',
      permissionRequired: 'confirm',
      timeoutMs: 30_000,
      status: 'permission_required',
      provenance: 'Built-in Phase 16 download validator & transfer ledger',
      inputSchema: { url: 'string', filename: 'string', mimeType: 'string', sizeBytes: 'number' },
      outputSchema: { transfer: 'WebTransferRecord' },
    },
    {
      id: 'files.upload',
      name: 'Authorized File Upload',
      category: 'files',
      description: 'Upload a single user-approved file after explicit destination & confirmation check.',
      available: browserAvailable,
      environment: browserEnv,
      riskLevel: 'external_side_effect',
      permissionRequired: 'explicit_approval',
      timeoutMs: 30_000,
      status: browserAvailable ? 'permission_required' : 'unavailable',
      provenance: browserProvenance,
      inputSchema: { destinationUrl: 'string', filePath: 'string', userApproved: 'boolean' },
      outputSchema: { transfer: 'WebTransferRecord' },
      unavailableReason: browserAvailable ? undefined : 'Connect a browser backend to execute external uploads.',
    },
  ];
}
