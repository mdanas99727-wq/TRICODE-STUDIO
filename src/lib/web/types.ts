/**
 * Phase 16 — Universal Web Research, Browser Automation & Web Interaction Types.
 *
 * Shared across Claude Code Terminal, Automatic CLI, Universal AI Operator,
 * Mission Control, Universal Projects, and Diagnostics Center.
 */

export type WebToolCategory = 'research' | 'inspection' | 'browser' | 'files';

export type WebToolExecutionEnv =
  | 'server_webfetch'
  | 'external_search_api'
  | 'mcp_browser'
  | 'windows_bridge_browser'
  | 'local_only';

export type WebActionRiskLevel = 'read_only' | 'reversible' | 'external_side_effect';

export type WebToolStatus = 'available' | 'unavailable' | 'unconfigured' | 'permission_required';

export interface WebToolDescriptor {
  id: string;
  name: string;
  category: WebToolCategory;
  description: string;
  available: boolean;
  environment: WebToolExecutionEnv;
  riskLevel: WebActionRiskLevel;
  permissionRequired: 'read' | 'confirm' | 'explicit_approval';
  timeoutMs: number;
  status: WebToolStatus;
  provenance: string;
  inputSchema: Record<string, string>;
  outputSchema: Record<string, string>;
  unavailableReason?: string;
}

export type WebSourceReliability =
  | 'official_docs'
  | 'primary_source'
  | 'reputable_secondary'
  | 'unverified_self_claim'
  | 'unknown';

export interface WebSourceRecord {
  id: string;
  projectId?: string;
  url: string;
  title: string;
  domain: string;
  author?: string;
  publishedDate?: string;
  eventDate?: string;
  accessedAt: number;
  excerptRef?: string;
  claims: string[];
  reliability: WebSourceReliability;
  reliabilityNote: string;
  untrustedScreened: boolean;
  injectionFlags: string[];
}

export type WebCitationStyle = 'inline' | 'apa' | 'mla' | 'markdown_links';

export interface WebClaimConflict {
  id: string;
  topic: string;
  sourceAId: string;
  claimA: string;
  sourceBId: string;
  claimB: string;
  detectedAt: number;
  severity: 'info' | 'warning';
}

export type WebResearchStage =
  | 'understand_question'
  | 'generate_queries'
  | 'find_sources'
  | 'inspect_content'
  | 'extract_evidence'
  | 'compare_conflicts'
  | 'identify_gaps'
  | 'produce_report'
  | 'attach_citations';

export interface WebResearchFinding {
  id: string;
  kind: 'source_fact' | 'interpretation';
  text: string;
  sourceIds: string[];
  confidence: 'high' | 'medium' | 'low';
}

export interface WebResearchSession {
  id: string;
  projectId?: string;
  domainId?: string;
  correlationId: string;
  objective: string;
  status: 'draft' | 'running' | 'paused' | 'completed' | 'failed';
  currentStage: WebResearchStage;
  queries: string[];
  sourceIds: string[];
  findings: WebResearchFinding[];
  conflicts: WebClaimConflict[];
  missingInformation: string[];
  notes: string;
  reportMarkdown: string;
  citationStyle: WebCitationStyle;
  origin: 'claude-code' | 'auto-cli' | 'operator' | 'research-ui';
  createdAt: number;
  updatedAt: number;
}

export type BrowserBackendKind =
  | 'mcp_browser'
  | 'windows_bridge_browser'
  | 'webfetch_readonly'
  | 'unavailable';

export type BrowserAuthState =
  | 'anonymous'
  | 'authenticated'
  | 'expired'
  | 'challenge_required'
  | 'logout_pending';

export interface BrowserActionRecord {
  id: string;
  sessionId: string;
  correlationId: string;
  action:
    | 'navigate'
    | 'inspect'
    | 'click'
    | 'type'
    | 'select'
    | 'fill_form'
    | 'submit_form'
    | 'scroll'
    | 'screenshot'
    | 'download'
    | 'upload'
    | 'send_message'
    | 'publish'
    | 'delete'
    | 'change_settings'
    | 'purchase';
  target?: string;
  locatorStrategy?: 'role' | 'label' | 'testid' | 'css' | 'coordinate';
  riskLevel: WebActionRiskLevel;
  approvalStatus: 'auto_allowed' | 'pending_approval' | 'approved' | 'rejected';
  status: 'planned' | 'running' | 'executed_unverified' | 'verified' | 'blocked' | 'paused' | 'failed';
  verified: boolean;
  verificationNote?: string;
  error?: string;
  timestamp: number;
}

export interface BrowserSessionRecord {
  id: string;
  correlationId: string;
  projectId?: string;
  backend: BrowserBackendKind;
  deviceLocalOnly: true;
  currentUrl?: string;
  pageTitle?: string;
  accountLabel?: string;
  authState: BrowserAuthState;
  status: 'idle' | 'active' | 'paused_auth' | 'paused_approval' | 'closed' | 'failed';
  tabs: Array<{ id: string; url: string; title: string; active: boolean }>;
  screenshots: Array<{ id: string; label: string; capturedAt: number; ref: string }>;
  actions: BrowserActionRecord[];
  createdAt: number;
  updatedAt: number;
}

export interface WebSecurityScreeningResult {
  safe: boolean;
  injectionDetected: boolean;
  flags: string[];
  sanitizedText: string;
}

export interface DocIntelligenceEntry {
  id: string;
  library: string;
  version?: string;
  sourceUrl: string;
  isOfficialDocs: boolean;
  codeExamples: string[];
  deprecatedMentions: string[];
  releaseNotesSummary?: string;
  accessedAt: number;
}

export interface WebTestCheckResult {
  id: string;
  category:
    | 'page_load'
    | 'console_errors'
    | 'broken_links'
    | 'navigation'
    | 'form_validation'
    | 'responsive_layout'
    | 'accessibility'
    | 'metadata'
    | 'performance';
  status: 'passed' | 'warning' | 'failed' | 'untested';
  detail: string;
}

export interface WebTestReport {
  id: string;
  url: string;
  projectId?: string;
  usesSafeFixturesOnly: true;
  checks: WebTestCheckResult[];
  brokenLinks: string[];
  metadata: { title?: string; description?: string; canonical?: string; viewport?: string };
  checkedAt: number;
}

export type WebTransferDirection = 'download' | 'upload';

export interface WebTransferRecord {
  id: string;
  projectId?: string;
  direction: WebTransferDirection;
  urlOrDestination: string;
  filename: string;
  safeFilename: string;
  mimeType: string;
  sizeBytes: number;
  checksum?: string;
  status: 'pending_approval' | 'validated' | 'blocked' | 'completed' | 'failed';
  reason?: string;
  createdAt: number;
}
