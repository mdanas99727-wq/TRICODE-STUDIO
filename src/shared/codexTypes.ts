/**
 * Phase 26 — Native OpenAI Codex App Server shared types.
 * Aligned strictly with the documented `codex app-server --listen stdio://` JSON-RPC 2.0 protocol.
 * Never includes credentials, tokens, or passwords.
 */

import type {
  CodexImageAttachment,
  CodexSubagentRecord,
  CodexWebSearchEvent,
} from './codexAdvancedTypes';

export type CodexConnectionState =
  | 'disconnected'
  | 'bridge_required'
  | 'cli_missing'
  | 'starting'
  | 'connected'
  | 'auth_required'
  | 'error';

export type CodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';

export type CodexApprovalPolicy = 'on-request' | 'never';

export const SUPPORTED_CODEX_APPROVAL_POLICIES = ['on-request', 'never'] as const;

export type CodexApprovalDecision = 'accept' | 'acceptForSession' | 'decline' | 'cancel';

export type CodexReasoningEffort = 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export type CodexCapabilitySupport =
  | 'stable'
  | 'experimental'
  | 'cli_only'
  | 'sdk_only'
  | 'account_dependent'
  | 'unavailable'
  | 'unconfirmed';

export interface CodexCapabilityItem {
  id: string;
  label: string;
  support: CodexCapabilitySupport;
  transport: string;
  notes: string;
  confirmedByRuntime: boolean;
}

export interface CodexSecurityPolicy {
  sandboxMode: CodexSandboxMode;
  approvalPolicy: CodexApprovalPolicy;
  networkAccess: boolean;
  /** Must be explicitly set true by the user when selecting danger-full-access. */
  confirmFullAccess?: boolean;
}

export const DEFAULT_CODEX_SECURITY_POLICY: CodexSecurityPolicy = {
  sandboxMode: 'read-only',
  approvalPolicy: 'on-request',
  networkAccess: false,
  confirmFullAccess: false,
};

export interface CodexAccountInfo {
  status: 'authenticated' | 'unauthenticated' | 'unknown';
  authMode?: 'chatgpt' | 'api_key' | 'unknown';
  planType?: string;
  requiresOpenaiAuth?: boolean;
  loginCommand: string;
  note?: string;
}

export interface CodexRuntimeStatus {
  bridgeConnected: boolean;
  bridgeVersion?: string;
  codexInstalled: boolean;
  codexVersion?: string;
  appServerSubcommandAvailable?: boolean;
  appServerSupported: boolean;
  appServerRunning: boolean;
  initialized?: boolean;
  authenticated?: boolean;
  connectionState: CodexConnectionState;
  cwd?: string;
  protocolVersion?: string;
  userAgent?: string;
  account: CodexAccountInfo;
  activeThreadId?: string;
  activeTurnId?: string;
  pendingApprovalCount: number;
  lastError?: string;
  checkedAt: number;
}

export interface CodexModelInfo {
  id: string;
  model: string;
  displayName?: string;
  description?: string;
  isDefault?: boolean;
  supportedReasoningEfforts?: Array<{
    reasoningEffort: CodexReasoningEffort | string;
    description?: string;
  }>;
  defaultReasoningEffort?: string;
  inputModalities?: string[];
  hidden?: boolean;
}

export interface CodexThreadSummary {
  id: string;
  title?: string;
  preview?: string;
  cwd?: string;
  model?: string;
  createdAt?: number;
  updatedAt?: number;
  status?: 'idle' | 'active' | 'interrupted' | 'error' | 'completed';
}

export interface CodexChangedFile {
  path: string;
  kind?: 'add' | 'modify' | 'delete' | 'rename' | string;
  diff?: string;
}

export interface CodexCommandExecution {
  id: string;
  command: string;
  cwd?: string;
  output: string;
  status: 'running' | 'completed' | 'failed' | 'declined' | 'interrupted' | 'pending_approval' | 'unknown';
  exitCode?: number;
  sandboxed?: boolean;
  requiresApproval?: boolean;
}

export interface CodexApprovalRequest {
  requestId: string;
  kind: 'commandExecution' | 'fileChange';
  threadId?: string;
  turnId?: string;
  itemId?: string;
  command?: string;
  cwd?: string;
  reason?: string;
  changes?: CodexChangedFile[];
  availableDecisions: CodexApprovalDecision[];
  receivedAt: number;
}

export interface CodexMessageItem {
  id: string;
  role: 'user' | 'assistant' | 'system' | 'tool';
  text: string;
  status?: 'streaming' | 'running' | 'completed' | 'failed' | 'declined' | 'interrupted' | 'unknown';
  kind?: 'message' | 'reasoning' | 'command' | 'file_change' | 'web_search' | 'subagent' | 'review' | 'error' | 'notice';
  command?: CodexCommandExecution;
  changes?: CodexChangedFile[];
  images?: CodexImageAttachment[];
  webSearch?: CodexWebSearchEvent;
  subagent?: CodexSubagentRecord;
  timestamp?: number;
}

export interface CodexSkillInfo {
  name: string;
  description?: string;
  path?: string;
  enabled?: boolean;
  scope?: string;
  cwd?: string;
}

export interface CodexMcpToolInfo {
  name: string;
  description?: string;
}

export interface CodexMcpServerStatus {
  name: string;
  authStatus?: string;
  tools: CodexMcpToolInfo[];
  resourceCount?: number;
  capabilities?: Record<string, unknown> | null;
  error?: string;
}

export interface CodexPluginInfo {
  name: string;
  description?: string;
  enabled?: boolean;
  source?: string;
}

export interface CodexStreamEvent {
  type:
    | 'connection'
    | 'account'
    | 'thread_started'
    | 'turn_started'
    | 'turn_completed'
    | 'turn_failed'
    | 'agent_delta'
    | 'reasoning_delta'
    | 'command_started'
    | 'command_output'
    | 'command_completed'
    | 'file_change'
    | 'item_completed'
    | 'approval_requested'
    | 'approval_resolved'
    | 'subagent_update'
    | 'web_search'
    | 'protocol_error'
    | 'stderr'
    | 'exit';
  timestamp: number;
  state?: CodexConnectionState;
  threadId?: string;
  turnId?: string;
  itemId?: string;
  delta?: string;
  text?: string;
  command?: CodexCommandExecution;
  changes?: CodexChangedFile[];
  approval?: CodexApprovalRequest;
  decision?: CodexApprovalDecision;
  subagent?: CodexSubagentRecord;
  webSearch?: CodexWebSearchEvent;
  status?: string;
  error?: string;
  exitCode?: number | null;
  account?: CodexAccountInfo;
}

export type CodexHistorySortDirection = 'asc' | 'desc';

export type CodexHistoryItemsView = 'notLoaded' | 'summary' | 'full';

export interface CodexHistoryPageRequest {
  threadId: string;
  cursor?: string | null;
  limit?: number;
  sortDirection?: CodexHistorySortDirection;
  itemsView?: CodexHistoryItemsView;
  turnId?: string;
}

export const ALLOWED_CODEX_RPC_METHODS = [
  'account/read',
  'account/login/start',
  'model/list',
  'thread/list',
  'thread/read',
  'thread/turns/list',
  'thread/items/list',
  'thread/start',
  'thread/resume',
  'turn/start',
  'turn/interrupt',
  'skills/list',
  'mcpServerStatus/list',
  'config/mcpServer/reload',
  'config/read',
  'plugin/list',
  'review/start',
] as const;

export type AllowedCodexRpcMethod = (typeof ALLOWED_CODEX_RPC_METHODS)[number];
