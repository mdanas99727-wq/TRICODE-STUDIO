/**
 * Phase 26.2 — Advanced Native OpenAI Codex App Server shared types.
 * Strictly aligned with documented Codex App Server primitives and config formats.
 * Never holds credentials, API keys, or localStorage-persisted image payloads.
 */

export type CodexSubagentAction =
  | 'spawnAgent'
  | 'sendInput'
  | 'wait'
  | 'closeAgent'
  | 'resumeAgent'
  | 'unknown';

export type CodexSubagentStatus =
  | 'inProgress'
  | 'completed'
  | 'failed'
  | 'interrupted'
  | 'unknown';

export interface CodexSubagentRecord {
  id: string;
  action: CodexSubagentAction;
  parentThreadId?: string;
  turnId?: string;
  receiverThreadIds: string[];
  task?: string;
  status: CodexSubagentStatus;
  agentStates: Array<{
    threadId: string;
    nickname?: string;
    role?: string;
    status: CodexSubagentStatus;
    summary?: string;
  }>;
  result?: string;
  /** Optional unix timestamp; omitted when not supplied by history source. */
  updatedAt?: number;
}

export interface CodexCustomAgentDef {
  name: string;
  description?: string;
  model?: string;
  reasoningEffort?: string;
  instructions?: string;
  scope: 'user' | 'project';
  source?: 'user_agents_dir' | 'project_agents_dir' | 'user_config_role' | 'project_config_role';
  configFile?: string;
  path: string;
  valid: boolean;
  error?: string;
}

export interface CodexAgentsConfigSummary {
  enabled?: boolean;
  maxConcurrentThreads?: number;
  defaultSubagentModel?: string;
  source?: string;
}

export type CodexAllowedImageMime = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';

export interface CodexImageAttachment {
  id: string;
  name: string;
  mimeType: CodexAllowedImageMime;
  sizeBytes: number;
  /** In-memory only data URL (never written to localStorage or project disk). */
  dataUrl: string;
}

export type CodexWebSearchMode = 'cached' | 'live' | 'disabled' | 'unknown';

export interface CodexWebSearchConfig {
  mode: CodexWebSearchMode;
  source?: string;
  note: string;
}

export interface CodexWebSearchResultItem {
  title?: string;
  url: string;
  snippet?: string;
}

export interface CodexWebSearchEvent {
  id: string;
  threadId?: string;
  turnId?: string;
  query?: string;
  status: 'inProgress' | 'completed' | 'failed';
  results: CodexWebSearchResultItem[];
  /** Optional unix timestamp; omitted when not supplied by history source. */
  timestamp?: number;
}

export interface CodexPluginInfo {
  name: string;
  version?: string;
  description?: string;
  path: string;
  manifestPath: string;
  scope: 'user' | 'project' | 'runtime';
  enabled?: boolean;
  runtimeConfirmed: boolean;
  bundledSkills: Array<{ name: string; path: string }>;
  bundledMcpServers: Array<{ name: string }>;
  valid: boolean;
  errors: string[];
}

export interface CodexDiscoveryResult {
  customAgents: CodexCustomAgentDef[];
  agentsConfig: CodexAgentsConfigSummary;
  plugins: CodexPluginInfo[];
  webSearchConfig: CodexWebSearchConfig;
  diagnostics?: string[];
  configSources?: string[];
  scannedAt: number;
}

export interface CodexRestoredItem {
  id: string;
  turnId?: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  kind: 'message' | 'reasoning' | 'command' | 'file_change' | 'web_search' | 'subagent' | 'review' | 'error' | 'notice';
  text: string;
  status?: 'running' | 'completed' | 'failed' | 'declined' | 'interrupted' | 'unknown';
  timestamp?: number;
  /** Recorded item start timestamp from official ThreadItemEntry metadata (startedAtMs). */
  startedAtMs?: number;
  /** Recorded item completion timestamp from official ThreadItemEntry metadata (completedAtMs). */
  completedAtMs?: number;
  command?: {
    id: string;
    command: string;
    cwd?: string;
    output: string;
    status: 'running' | 'completed' | 'failed' | 'declined' | 'interrupted' | 'pending_approval' | 'unknown';
    exitCode?: number;
  };
  changes?: Array<{ path: string; kind?: string; diff?: string }>;
  webSearch?: CodexWebSearchEvent;
  subagent?: CodexSubagentRecord;
}

export interface CodexConversationSnapshot {
  threadId: string;
  title?: string;
  cwd?: string;
  createdAt?: number;
  updatedAt?: number;
  nextCursor?: string | null;
  backwardsCursor?: string | null;
  sortDirection?: 'asc' | 'desc';
  hasMore?: boolean;
  loadedTurnCount?: number;
  paginationSupported?: boolean;
  /** Turn IDs whose item hydration stopped early (page limit, repeated cursor, or error). */
  incompleteItemTurnIds?: string[];
  /** True if any turn's items could not be completely hydrated. */
  itemsIncomplete?: boolean;
  /** Non-fatal hydration warnings surfaced honestly to the UI. */
  hydrationWarnings?: string[];
  interruptedTurnIds: string[];
  items: CodexRestoredItem[];
}

export type CodexItemsStopReason = 'complete' | 'page_limit' | 'repeated_cursor' | 'unsupported' | 'error';

export interface CodexThreadItemsPage {
  threadId: string;
  turnId?: string;
  items: CodexRestoredItem[];
  interruptedTurnIds: string[];
  nextCursor?: string | null;
  backwardsCursor?: string | null;
  sortDirection?: 'asc' | 'desc';
  hasMore: boolean;
  /** True if additional pages remain or hydration terminated early. */
  incomplete?: boolean;
  stopReason?: CodexItemsStopReason;
  pagesLoaded?: number;
  warning?: string;
}

export type CodexDynamicCapabilityStatus =
  | 'available'
  | 'verified'
  | 'experimental'
  | 'account_dependent'
  | 'model_dependent'
  | 'version_dependent'
  | 'config_required'
  | 'unsupported'
  | 'unverified';

export interface CodexDynamicCapabilityItem {
  id: string;
  label: string;
  status: CodexDynamicCapabilityStatus;
  detail: string;
  runtimeConfirmed: boolean;
}
