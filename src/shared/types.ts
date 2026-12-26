export type ProviderId = 'router' | 'gemini' | 'claude' | 'openai' | 'freellmapi' | 'ollama' | 'custom';

export type ProtocolType = 'gemini-interactions' | 'anthropic' | 'openai';

export type AppMode = 'projects' | 'terminal' | 'auto-cli' | 'anime-studio' | 'chat' | 'arena' | 'library' | 'settings';

export type PermissionMode =
  | 'default'
  | 'acceptEdits'
  | 'plan'
  | 'auto'
  | 'dontAsk'
  | 'bypassPermissions';

export type ExecutionEngine = 'tricode' | 'claude-cli';

export type EffortLevel = 'minimal' | 'low' | 'medium' | 'high' | 'max' | 'ultra';

export type TransportMode = 'bridge' | 'direct' | 'proxy';

export type ClaudeAuthMode = 'free-web' | 'claude-cli' | 'api-key' | 'custom-anthropic';

export type OpenAIAuthMode = 'free-web' | 'chatgpt-pkce' | 'api-key' | 'custom-openai';

export type ProviderAuthMode = ClaudeAuthMode | OpenAIAuthMode | 'gemini-byok' | 'built-in' | 'freellmapi' | 'ollama';

export interface PkceConfig {
  clientId: string;
  issuer: string;
  callbackPort: number;
  extAgentHostId: string;
  scopes: string;
  connected?: boolean;
  email?: string;
}

export interface ModelCatalogEntry {
  id: string;
  label?: string;
  available?: boolean;
  unavailableReason?: string;
  executionStatus?: string;
  contextWindow?: number;
  supportsTools?: boolean;
  ownedBy?: string;
}

export interface ProviderConfig {
  id: ProviderId;
  label: string;
  enabled: boolean;
  protocol: ProtocolType;
  baseUrl: string;
  apiKey?: string;
  defaultModel: string;
  models: string[];
  modelCatalog?: ModelCatalogEntry[];
  modelsSynced?: boolean;
  modelsSyncedAt?: number;
  transport: TransportMode;
  authMode?: ProviderAuthMode;
  claudeConfigDir?: string;
  claudeProfiles?: ClaudeProfile[];
  tryClaudePrefill?: boolean;
  pkce?: PkceConfig;
  customHeaders?: Record<string, string>;
  freeTier?: boolean;
  requiresKey: boolean;
  serverConfigured?: boolean;
  privacyWarning?: string;
  presetTag?: string;
}

export interface ProviderStatus {
  id: ProviderId;
  configured: boolean;
  healthy?: boolean;
  latencyMs?: number;
  error?: string;
  diagnostic?: string;
  modelCount?: number;
  transportUsed?: TransportMode;
  checkedAt?: number;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export interface NormalizedToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
  rawArguments?: string;
  thoughtSignature?: string;
  rawStep?: Record<string, unknown>;
}

export interface ChatAttachment {
  name: string;
  mimeType: string;
  base64: string;
  size: number;
}

export interface NormalizedMessage {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  attachments?: ChatAttachment[];
  toolCalls?: NormalizedToolCall[];
  toolCallId?: string;
  toolName?: string;
  rawSteps?: Array<Record<string, unknown>>;
  sourceProvider?: ProviderId;
  sourceModel?: string;
}

export interface LLMStreamRequest {
  provider: ProviderId;
  protocol: ProtocolType;
  baseUrl?: string;
  apiKey?: string;
  model: string;
  systemInstruction?: string;
  messages: NormalizedMessage[];
  tools?: ToolDefinition[];
  effort?: EffortLevel;
  temperature?: number;
  maxTokens?: number;
  fallbackChain?: Array<{
    provider: ProviderId;
    protocol: ProtocolType;
    baseUrl?: string;
    apiKey?: string;
    model: string;
  }>;
}

export type LLMStreamEvent =
  | {
      type: 'meta';
      provider: ProviderId;
      model: string;
      fallbackFrom?: string;
      authBadge?: string;
      routedVia?: string;
      servedByProvider?: string;
      servedByModel?: string;
    }
  | { type: 'thinking'; delta: string }
  | { type: 'text'; delta: string }
  | { type: 'tool_call'; call: NormalizedToolCall }
  | { type: 'raw_steps'; provider: ProviderId; model: string; steps: Array<Record<string, unknown>> }
  | { type: 'usage'; inputTokens?: number; outputTokens?: number }
  | {
      type: 'error';
      message: string;
      status?: number;
      code?: string;
      hint?: string;
      retryAfter?: string;
      diagnostic?: UpstreamErrorDiagnostic;
    }
  | {
      type: 'done';
      provider: ProviderId;
      model: string;
      finishReason?: string;
      authBadge?: string;
      routedVia?: string;
      servedByProvider?: string;
      servedByModel?: string;
    };

export interface VirtualFile {
  path: string;
  content: string;
  language?: string;
  updatedAt: number;
}

export interface WorkspaceProject {
  id: string;
  name: string;
  description: string;
  source?: 'virtual' | 'local';
  localPath?: string;
  addDirs?: string[];
  files: Record<string, string>;
  gitCommits: Array<{
    hash: string;
    message: string;
    timestamp: number;
    snapshot: Record<string, string>;
  }>;
  gitStaged: string[];
  updatedAt: number;
}

export interface TerminalTodo {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

export interface TerminalToolCard {
  id: string;
  name: string;
  args: Record<string, unknown>;
  status: 'running' | 'awaiting_approval' | 'completed' | 'denied' | 'error';
  output?: string;
  diff?: string;
  durationMs?: number;
  startedAt: number;
  questionOptions?: string[];
  questionPrompt?: string;
  rejectedBeforeExec?: boolean;
}

export interface TerminalCheckpoint {
  id: string;
  label: string;
  timestamp: number;
  filesSnapshot: Record<string, string>;
  entryCount: number;
}

export type TerminalEntryKind =
  | 'user'
  | 'assistant'
  | 'thinking'
  | 'tool'
  | 'shell'
  | 'system'
  | 'plan'
  | 'error';

export interface TerminalEntry {
  id: string;
  kind: TerminalEntryKind;
  content: string;
  timestamp: number;
  provider?: ProviderId;
  model?: string;
  tool?: TerminalToolCard;
  command?: string;
  exitCode?: number;
  checkpointId?: string;
  isStreaming?: boolean;
  isSideQuestion?: boolean;
  attachments?: string[];
  rawSteps?: Array<Record<string, unknown>>;
  sourceProvider?: ProviderId;
  sourceModel?: string;
  autoBadge?: string;
}

export interface TerminalSession {
  id: string;
  workspaceId: string;
  label: string;
  provider: ProviderId;
  model: string;
  goal: string;
  entries: TerminalEntry[];
  todos: TerminalTodo[];
  planMarkdown: string;
  checkpoints: TerminalCheckpoint[];
  allowRules: string[];
  askRules?: string[];
  denyRules: string[];
  permissionMode?: PermissionMode;
  engine?: ExecutionEngine;
  claudeSessionId?: string;
  includeRiskyModesInCycle?: boolean;
  totalInputTokens: number;
  totalOutputTokens: number;
  updatedAt: number;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  timestamp: number;
  provider?: ProviderId;
  model?: string;
  authBadge?: string;
  attachments?: ChatAttachment[];
  thinking?: string;
  error?: string;
  ttftMs?: number;
  durationMs?: number;
  outputTokens?: number;
}

export interface ChatThread {
  id: string;
  title: string;
  provider: ProviderId;
  model: string;
  systemPrompt: string;
  messages: ChatMessage[];
  updatedAt: number;
}

export interface ArenaColumnResult {
  id: string;
  provider: ProviderId;
  model: string;
  authBadge?: string;
  status: 'idle' | 'streaming' | 'done' | 'error' | 'unconfigured' | 'web_sync';
  content: string;
  error?: string;
  ttftMs?: number;
  durationMs?: number;
  outputTokens?: number;
  servedBy?: string;
  isFree?: boolean;
  estimatedCost?: number;
  webLabel?: string;
  webLaunched?: boolean;
  pastedAt?: number;
}

export interface ComparisonRun {
  id: string;
  prompt: string;
  columns: ArenaColumnResult[];
  winnerColumnId?: string;
  winnerModel?: string;
  winnerProvider?: ProviderId;
  synthesis?: string;
  createdAt: number;
}

export interface PromptTemplate {
  id: string;
  title: string;
  category: string;
  body: string;
  version: number;
  updatedAt: number;
}

export interface McpServerDef {
  id: string;
  name: string;
  url: string;
  transport: 'http' | 'sse' | 'stdio';
  status?: 'connected' | 'error' | 'idle' | 'bridge_required';
  tools?: Array<{ name: string; description?: string }>;
  note?: string;
}

export interface BridgeConfig {
  enabled: boolean;
  url: string;
  token: string;
  cwd: string;
  connected: boolean;
  version?: string;
  os?: string;
  nodeVersion?: string;
  approvedRoots?: string[];
  claudeCliAvailable?: boolean;
  claudeVersion?: string;
  claudeError?: string;
  claudeAuthStatus?: string;
  claudeAuthEmail?: string;
  claudeAuthMethod?: string;
  claudeUsesCustomBaseUrl?: boolean;
  claudeCustomBaseOrigin?: string;
}

export interface ContextBreakdown {
  systemTokens: number;
  memoryTokens: number;
  messageTokens: number;
  toolTokens: number;
  totalTokens: number;
  maxTokens: number;
  percent: number;
}

export interface ClaudeProfile {
  id: string;
  label: string;
  configDir: string;
  authKind?: 'anthropic-account' | 'custom-base-url' | 'unknown';
  baseOrigin?: string;
  email?: string;
}

export interface FsTreeNode {
  name: string;
  path: string;
  type: 'dir' | 'file';
  size?: number;
  children?: FsTreeNode[];
}

export interface SkillItem {
  name: string;
  description: string;
  scope: 'project' | 'user' | 'plugin';
  path: string;
  filePath: string;
  pluginName?: string;
  bodyLoaded?: boolean;
  body?: string;
  frontmatter?: Record<string, string>;
}

export interface AgentItem {
  name: string;
  description: string;
  scope: 'project' | 'user' | 'plugin';
  path: string;
  tools?: string;
  model?: string;
  pluginName?: string;
}

export interface RuleItem {
  name: string;
  scope: 'project' | 'user';
  path: string;
  kind: 'claude-md' | 'rule';
}

export interface HookItem {
  event: string;
  matcher?: string;
  command: string;
  scope: 'user' | 'project' | 'local' | 'plugin';
  sourcePath: string;
  pluginName?: string;
}

export interface PluginItem {
  id: string;
  name: string;
  version?: string;
  description?: string;
  enabled?: boolean;
  scope?: string;
  path?: string;
  marketplace?: string;
  hasSkills?: boolean;
  hasAgents?: boolean;
  hasHooks?: boolean;
}

export interface ExtensionScanResult {
  root: string;
  skills: SkillItem[];
  agents: AgentItem[];
  commands: Array<{ name: string; description: string; scope: 'project' | 'user'; path: string }>;
  rules: RuleItem[];
  hooks: HookItem[];
  plugins: PluginItem[];
  mcpServers: Array<{ name: string; transport: string; commandOrUrl: string; source: string; envRedacted?: string[] }>;
  redactedEnvKeys: string[];
  settingsSources: {
    userSettingsExists: boolean;
    projectSettingsExists: boolean;
    localSettingsExists: boolean;
  };
}

// =====================================================================
// Native Claude Code & Hermes Compatibility Engine Types (v1)
// =====================================================================

export type SkillSourceLibrary =
  | 'claude-project'
  | 'claude-global'
  | 'hermes'
  | 'custom'
  | 'plugin'
  | 'imported';

export type SkillImportMode = 'reference' | 'copy';

export type SkillCompatStatus =
  | 'compatible'
  | 'partial'
  | 'requires-local-tools'
  | 'requires-mcp'
  | 'incompatible'
  | 'error';

export interface SkillFrontmatterMeta {
  name?: string;
  description?: string;
  allowedTools?: string[];
  argumentHint?: string;
  disableModelInvocation?: boolean;
  userInvocable?: boolean;
  context?: string;
  agent?: string;
  model?: string;
  effort?: string;
  hooks?: unknown;
  version?: string;
  tags?: string[];
  dependencies?: string[];
  mcpServers?: string[];
  /** Raw parsed frontmatter preserving all known & unknown keys verbatim. */
  raw: Record<string, unknown>;
  /** Keys not part of the canonical schema, preserved instead of discarded. */
  unknownKeys: string[];
}

export type SkillReadinessStatus =
  | 'verified'
  | 'needs-verification'
  | 'missing-deps'
  | 'missing-mcp'
  | 'error';

export type SkillActivationMode = 'automatic' | 'manual' | 'disabled';

export type SkillLifecycleState =
  | 'discovered'
  | 'parsed'
  | 'available'
  | 'active'
  | 'blocked'
  | 'disabled'
  | 'imported';

export interface SkillRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  sourceLibrary: SkillSourceLibrary;
  sourceLabel: string;
  scope: 'project' | 'user' | 'plugin' | 'library';
  /** Directory containing SKILL.md */
  dirPath: string;
  /** Full path to SKILL.md */
  filePath: string;
  /** Relative path within its scanned library root */
  relativePath: string;
  /** Category inferred from nested parent directories (e.g. "video", "blender") */
  category?: string;
  pluginName?: string;
  frontmatter: SkillFrontmatterMeta;
  rawFrontmatter: string;
  /** Full markdown body without frontmatter (loaded on demand or from scan). */
  body?: string;
  /** Raw SKILL.md content (including frontmatter) when available. */
  rawContent?: string;
  bodyLoaded: boolean;
  bodyCharCount: number;
  contentHash: string;
  /** Full 64-char SHA-256 hex hash computed by Companion Bridge when scanning disk. */
  sha256?: string;
  mtimeMs?: number;
  /** Relative companion files inside the skill directory */
  scripts: string[];
  references: string[];
  assets: string[];
  /** Relative resource paths referenced in SKILL.md that do not exist inside the skill directory */
  brokenReferences?: string[];
  /** Env variable NAMES only (never secret values) */
  envVarNames: string[];
  externalTools: string[];
  mcpDependencies: string[];
  dependencies: string[];
  compatStatus: SkillCompatStatus;
  compatNotes: string[];
  parseErrors: string[];
  importMode?: SkillImportMode;
  imported: boolean;
  importedAt?: number;
  enabled: boolean;
  /** Set when another distinct skill file has identical content hash */
  duplicateOfId?: string;
  /** Set when the file is unreadable/missing on disk */
  inaccessible?: boolean;
  /** Root library directory this skill was discovered under */
  sourceRoot?: string;
  /** Honest runtime readiness based on verified local tools & MCP connections */
  readinessStatus?: SkillReadinessStatus;
  /** Optional scan-time warning/error message */
  scanError?: string;
}

export interface SkillDiscoveryStats {
  scannedRoots: number;
  directoriesSeen: number;
  /** Unique directories that contain at least one SKILL.md */
  skillDirectories: number;
  skillFilesFound: number;
  uniqueSkillRecords: number;
  uniqueSkillNames: number;
  uniqueContentHashes: number;
  duplicateFilesFound: number;
  parsedOk: number;
  parseErrors: number;
  inaccessibleFiles: number;
  brokenReferenceFiles: number;
  importedCount: number;
  enabledCount: number;
  disabledCount: number;
  compatibleCount: number;
  requiresLocalToolsCount: number;
  requiresMcpCount: number;
  incompatibleCount: number;
}

export interface AuditInventoryRecord {
  name?: string;
  path?: string;
  relativePath?: string;
  dirPath?: string;
  sha256?: string;
  contentHash?: string;
  source?: string;
}

export interface AuditPathDiff {
  reason: 'same-hash' | 'same-name';
  auditRecord: AuditInventoryRecord;
  liveSkill: SkillRecord;
}

export interface AuditChangedFile {
  auditRecord: AuditInventoryRecord;
  liveSkill: SkillRecord;
  auditHash: string;
  liveHash: string;
}

export interface AuditDuplicateGroup {
  hash: string;
  skills: SkillRecord[];
}

export interface AuditReconciliationResult {
  reconciledAt: number;
  auditTotal: number;
  liveSummary: {
    skillDirectories: number;
    skillFiles: number;
    uniqueSkillNames: number;
    uniqueContentHashes: number;
    importedRecords: number;
  };
  matching: Array<{ auditRecord: AuditInventoryRecord; liveSkill: SkillRecord }>;
  newFiles: SkillRecord[];
  missingFiles: AuditInventoryRecord[];
  changedFiles: AuditChangedFile[];
  duplicateGroups: AuditDuplicateGroup[];
  pathDifferences: AuditPathDiff[];
  invalidAuditRecords: Array<{ index: number; raw: unknown; reason: string }>;
  invalidLiveRecords: SkillRecord[];
}

export interface SkillActivationRecord {
  skillId: string;
  skillName: string;
  reason: 'manual' | 'slash-command' | 'prompt-match' | 'auto-router' | 'tool-call' | 'agent';
  matchedTerms?: string[];
  selectionReason?: string;
  stage?: 'planning' | 'execution' | 'post-process';
  priorityOrder?: number;
  score?: number;
  blockedSubstitutes?: Array<{ skillName: string; reason: string }>;
  conflictNotes?: string[];
  activatedAt: number;
  releasedAt?: number;
  active: boolean;
  loadedResources: string[];
  outcome?: 'completed' | 'released' | 'error';
}

export type ExecutionOrigin = 'terminal' | 'auto-cli';

export type AgentCompatStatus =
  | 'compatible'
  | 'partial'
  | 'requires-local-tools'
  | 'requires-mcp'
  | 'incompatible';

export type AgentDependencyStatus = 'ready' | 'missing-deps' | 'missing-mcp' | 'unknown';

export interface AgentRecord {
  id: string;
  name: string;
  description: string;
  scope: 'project' | 'user' | 'plugin' | 'library' | 'native';
  filePath: string;
  pluginName?: string;
  sourceLabel?: string;
  model?: string;
  tools?: string[];
  disallowedTools?: string[];
  permissionMode?: PermissionMode;
  skills?: string[];
  memory?: string;
  background?: boolean;
  isolation?: string;
  instructions?: string;
  rawFrontmatter: Record<string, unknown>;
  unknownKeys: string[];
  enabled: boolean;
  imported?: boolean;
  importedAt?: number;
  compatStatus?: AgentCompatStatus;
  dependencyStatus?: AgentDependencyStatus;
  missingDependencies?: string[];
  parseErrors: string[];
}

export interface AgentExecutionRecord {
  id: string;
  taskId?: string;
  parentTaskId?: string;
  agentId: string;
  agentName: string;
  task: string;
  origin?: ExecutionOrigin;
  model: string;
  providerId?: ProviderId;
  allowedTools?: string[];
  disallowedTools?: string[];
  permissionMode: PermissionMode;
  status: 'pending' | 'running' | 'completed' | 'error' | 'denied' | 'cancelled' | 'skipped';
  stageIndex?: number;
  dependsOn?: string[];
  activatedSkills?: string[];
  toolsUsed?: string[];
  startedAt: number;
  completedAt?: number;
  durationMs?: number;
  output?: string;
  error?: string;
  toolCallsCount: number;
}

export interface UnifiedRuntimeHistoryEntry {
  id: string;
  kind: 'agent' | 'skill' | 'hook' | 'command' | 'mcp' | 'plugin' | 'plan' | 'local_tool' | 'pipeline' | 'operator';
  origin: ExecutionOrigin;
  title: string;
  detail?: string;
  status: 'ok' | 'running' | 'error' | 'blocked' | 'cancelled' | 'skipped';
  model?: string;
  durationMs?: number;
  timestamp: number;
  metadata?: Record<string, string | number | boolean>;
}

export interface AutoCliTaskPlanStep {
  id: string;
  title: string;
  description?: string;
  agentName?: string;
  skills?: string[];
  dependsOn?: string[];
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  model?: string;
  startedAt?: number;
  completedAt?: number;
  error?: string;
}

export type CommandCompatStatus = 'compatible' | 'partial' | 'incompatible' | 'invalid';

export interface SlashCommandArgumentDef {
  name: string;
  position: number;
  required: boolean;
  description?: string;
}

export interface SlashCommandRecord {
  id: string;
  command: string;
  name: string;
  namespace?: string;
  description: string;
  argumentHint?: string;
  scope: 'project' | 'user' | 'plugin' | 'skill' | 'native' | 'builtin';
  sourcePath?: string;
  sourceLabel?: string;
  pluginName?: string;
  fileHash?: string;
  mtimeMs?: number;
  body?: string;
  allowedTools?: string[];
  disallowedTools?: string[];
  model?: string;
  effort?: string;
  context?: string;
  disableModelInvocation?: boolean;
  userInvocable?: boolean;
  hooks?: string[];
  requiredSkills?: string[];
  dependencies?: string[];
  argumentSchema?: SlashCommandArgumentDef[];
  supportingFiles?: string[];
  brokenReferences?: string[];
  shellSnippets?: string[];
  compatStatus?: CommandCompatStatus;
  compatNotes?: string[];
  unknownKeys?: Record<string, unknown>;
  linkedSkillId?: string;
  linkedAgentName?: string;
  enabled: boolean;
  imported?: boolean;
  importedAt?: number;
  rawFrontmatter?: Record<string, unknown>;
}

export interface CommandExecutionRecord {
  id: string;
  commandId: string;
  commandName: string;
  rawArgs: string;
  resolvedArgs: string[];
  origin: ExecutionOrigin;
  invokedBy: 'user' | 'brain';
  model: string;
  providerId?: ProviderId;
  activatedSkills: string[];
  delegatedAgents: string[];
  loadedFiles: string[];
  toolsUsed: string[];
  permissionDecisions: Array<{ action: string; allowed: boolean; reason?: string }>;
  status: 'running' | 'completed' | 'error' | 'denied' | 'cancelled' | 'blocked';
  result?: string;
  error?: string;
  startedAt: number;
  completedAt?: number;
  durationMs?: number;
}

export type HookEventName =
  | 'SessionStart'
  | 'UserPromptSubmit'
  | 'PreToolUse'
  | 'PermissionRequest'
  | 'PostToolUse'
  | 'PostToolUseFailure'
  | 'Notification'
  | 'SubagentStart'
  | 'SubagentStop'
  | 'Stop'
  | 'PreCompact'
  | 'SessionEnd';

export type HookHandlerType = 'command' | 'http' | 'prompt' | 'agent' | 'unsupported';

export type HookFailurePolicy = 'optional' | 'required' | 'blocking';
export type HookCompatStatus = 'compatible' | 'partial' | 'unsupported' | 'invalid';

export interface HookStructuredDecision {
  decision?: 'allow' | 'deny' | 'ask' | 'block';
  continue?: boolean;
  stopReason?: string;
  permissionDecision?: 'allow' | 'deny' | 'ask';
  permissionDecisionReason?: string;
  updatedInput?: Record<string, unknown>;
  additionalContext?: string;
  systemMessage?: string;
  raw?: Record<string, unknown>;
}

export interface HookRecord {
  id: string;
  event: HookEventName | string;
  matcher?: string;
  type: HookHandlerType;
  commandOrUrl: string;
  timeoutMs?: number;
  scope: 'user' | 'project' | 'local' | 'plugin' | 'native';
  sourcePath: string;
  sourceLabel?: string;
  pluginName?: string;
  enabled: boolean;
  /** Explicit trust gate — imported/discovered hooks must never be auto-trusted. */
  trusted?: boolean;
  supported: boolean;
  unsupportedReason?: string;
  failurePolicy?: HookFailurePolicy;
  envVarNames?: string[];
  dependencies?: string[];
  referencedResources?: string[];
  compatStatus?: HookCompatStatus;
  validationErrors?: string[];
  unknownKeys?: Record<string, unknown>;
  rawConfig?: Record<string, unknown>;
  imported?: boolean;
  importedAt?: number;
  lastExecutedAt?: number;
  lastStatus?: HookExecutionLog['status'];
  executionCount?: number;
  async?: boolean;
  conflictWarning?: string;
  order: number;
}

export interface HookExecutionLog {
  id: string;
  hookId: string;
  eventId?: string;
  event: string;
  matcher?: string;
  commandPreview: string;
  sourcePath?: string;
  origin?: ExecutionOrigin;
  workspaceId?: string;
  executionId?: string;
  status: 'ok' | 'blocked' | 'error' | 'timeout' | 'skipped' | 'unsupported' | 'denied' | 'cancelled' | 'untrusted';
  exitCode?: number;
  stdout?: string;
  stderr?: string;
  permissionDecision?: 'allow' | 'ask' | 'deny';
  structuredDecision?: HookStructuredDecision;
  durationMs: number;
  timestamp: number;
  startedAt?: number;
  completedAt?: number;
  reason?: string;
}

export type McpTransport = 'stdio' | 'http' | 'sse' | 'unknown';

export type McpConnectionStatus =
  | 'discovered'
  | 'validating'
  | 'trusted'
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'failed'
  | 'disabled'
  | 'unsupported'
  | 'error'
  | 'auth_required'
  | 'untrusted';

export interface McpToolDef {
  serverId?: string;
  serverName: string;
  name: string;
  qualifiedName: string;
  description: string;
  inputSchema: Record<string, unknown>;
  requiredFields?: string[];
  optionalFields?: string[];
  available?: boolean;
  permissionHint?: 'allow' | 'ask' | 'deny';
  compatStatus?: 'compatible' | 'partial' | 'invalid';
}

export interface McpResourceDef {
  serverId?: string;
  serverName: string;
  uri: string;
  uriTemplate?: string;
  isTemplate?: boolean;
  name: string;
  description?: string;
  mimeType?: string;
}

export interface McpPromptDef {
  serverId?: string;
  serverName: string;
  name: string;
  description?: string;
  arguments?: Array<{ name: string; description?: string; required?: boolean }>;
}

export interface McpServerConfig {
  id: string;
  name: string;
  description?: string;
  transport: McpTransport;
  command?: string;
  args?: string[];
  cwd?: string;
  url?: string;
  headersRedacted?: string[];
  /** Env variable NAMES only — never store raw credential values in extension state */
  envVarNames: string[];
  authMethod?: 'none' | 'env' | 'bearer' | 'api-key' | 'oauth' | 'custom-headers';
  source: string;
  sourcePath?: string;
  scope: 'project' | 'user' | 'plugin' | 'custom';
  trusted: boolean;
  enabled: boolean;
  status: McpConnectionStatus;
  protocolVersion?: string;
  serverVersion?: string;
  capabilities?: Record<string, unknown>;
  sessionId?: string;
  healthStatus?: 'healthy' | 'degraded' | 'unreachable' | 'unknown';
  validationErrors?: string[];
  unknownKeys?: Record<string, unknown>;
  rawConfig?: Record<string, unknown>;
  conflictWarning?: string;
  imported?: boolean;
  importedAt?: number;
  lastError?: string;
  lastCheckedAt?: number;
  lastConnectedAt?: number;
  tools: McpToolDef[];
  resources: McpResourceDef[];
  resourceTemplates?: McpResourceDef[];
  prompts: McpPromptDef[];
}

export interface McpExecutionLog {
  id: string;
  serverId: string;
  serverName: string;
  toolId?: string;
  toolName: string;
  operation: 'connect' | 'disconnect' | 'tool_call' | 'resource_read' | 'prompt_get' | 'list_refresh';
  origin: ExecutionOrigin;
  workspaceId?: string;
  agentId?: string;
  commandId?: string;
  skillContext?: string[];
  permissionDecision?: 'allow' | 'ask' | 'deny';
  startedAt: number;
  completedAt: number;
  durationMs: number;
  status: 'ok' | 'error' | 'denied' | 'blocked' | 'timeout' | 'cancelled' | 'untrusted' | 'disconnected';
  resultSummary?: string;
  error?: string;
}

export type RuleLayer =
  | 'global-claude'
  | 'project-claude'
  | 'nested-claude'
  | 'project-rule'
  | 'user-rule'
  | 'agent-memory';

export interface RuleRecord {
  id: string;
  name: string;
  layer: RuleLayer;
  priority: number;
  scope: 'project' | 'user';
  filePath: string;
  relativePath?: string;
  paths?: string[];
  content?: string;
  charCount: number;
  enabled: boolean;
  description?: string;
}

export type PluginLifecycleStatus =
  | 'discovered'
  | 'imported'
  | 'validated'
  | 'untrusted'
  | 'trusted'
  | 'enabled'
  | 'active'
  | 'disabled'
  | 'error'
  | 'incompatible'
  | 'unsupported';

export type PluginCompatStatus = 'compatible' | 'partial' | 'incompatible' | 'unsupported' | 'invalid';

export type PluginSourceType = 'local-dir' | 'archive' | 'marketplace' | 'git' | 'manual' | 'cli';

export interface PluginComponentBundle {
  skills?: Array<{ name: string; relativePath: string; filePath?: string; rawContent: string }>;
  commands?: Array<{ name: string; relativePath: string; filePath?: string; rawContent: string }>;
  agents?: Array<{ name: string; relativePath: string; filePath?: string; rawContent: string }>;
  hooksJson?: Record<string, unknown>;
  mcpJson?: Record<string, unknown>;
}

export interface PluginManifest {
  name: string;
  version?: string;
  description?: string;
  author?: string;
  homepage?: string;
  repository?: string;
  license?: string;
  keywords?: string[];
  dependencies?: string[];
  declaredComponents?: {
    skills?: string[];
    commands?: string[];
    agents?: string[];
    hooks?: string[];
    mcpServers?: string[];
  };
  unknownKeys?: Record<string, unknown>;
  unsupportedFeatures?: string[];
  requestedPermissions?: string[];
  raw: Record<string, unknown>;
  valid: boolean;
  validationErrors: string[];
}

export interface PluginExecutionLog {
  id: string;
  pluginId: string;
  pluginName: string;
  pluginVersion?: string;
  action: 'discover' | 'import' | 'validate' | 'trust' | 'untrust' | 'enable' | 'disable' | 'activate' | 'deactivate' | 'update' | 'uninstall' | 'reconcile' | 'error';
  origin: ExecutionOrigin;
  status: 'ok' | 'blocked' | 'error' | 'skipped';
  detail?: string;
  timestamp: number;
}

export interface MarketplacePluginEntry {
  name: string;
  version?: string;
  description?: string;
  author?: string;
  homepage?: string;
  repository?: string;
  license?: string;
  category?: string;
  tags?: string[];
  source: string | Record<string, unknown>;
  sourceKind: 'local-path' | 'github' | 'git-url' | 'npm' | 'unknown';
  compatStatus: PluginCompatStatus;
  warnings: string[];
  unknownKeys?: Record<string, unknown>;
  raw: Record<string, unknown>;
}

export interface MarketplaceManifest {
  id: string;
  name: string;
  owner?: { name: string; email?: string };
  description?: string;
  version?: string;
  pluginRoot?: string;
  sourcePath?: string;
  plugins: MarketplacePluginEntry[];
  unknownKeys?: Record<string, unknown>;
  valid: boolean;
  validationErrors: string[];
  discoveredAt: number;
}

export interface PluginRecord {
  id: string;
  name: string;
  version?: string;
  description?: string;
  author?: string;
  scope: 'project' | 'user' | 'local' | 'marketplace' | 'builtin' | 'cli' | 'custom';
  path?: string;
  source?: string;
  sourceType?: PluginSourceType;
  marketplace?: string;
  manifest?: PluginManifest;
  installed: boolean;
  enabled: boolean;
  trusted: boolean;
  active?: boolean;
  lifecycleStatus?: PluginLifecycleStatus;
  compatStatus?: PluginCompatStatus;
  validationErrors?: string[];
  validationWarnings?: string[];
  unsupportedFeatures?: string[];
  dependencies?: string[];
  dependencyStatus?: Record<string, 'ok' | 'missing' | 'unknown'>;
  requestedPermissions?: string[];
  executableWarnings?: string[];
  registeredComponentIds?: {
    skills: string[];
    commands: string[];
    agents: string[];
    hooks: string[];
    mcpServers: string[];
  };
  bundle?: PluginComponentBundle;
  managedCopy?: boolean;
  imported?: boolean;
  importedAt?: number;
  lastValidatedAt?: number;
  lastActivatedAt?: number;
  lastError?: string;
  conflictWarning?: string;
  contentHash?: string;
  updateAvailable?: boolean;
  latestVersion?: string;
  hasSkills: boolean;
  hasAgents: boolean;
  hasCommands: boolean;
  hasHooks: boolean;
  hasMcp: boolean;
  skillCount: number;
  agentCount: number;
  commandCount: number;
  hookCount: number;
  mcpCount: number;
}

export interface DependencyCheck {
  name: string;
  kind: 'runtime' | 'tool' | 'script' | 'mcp' | 'env' | 'package';
  available: boolean | null;
  version?: string;
  detail?: string;
  referencedBy: string[];
}

export interface DependencyReport {
  checkedAt: number;
  checks: DependencyCheck[];
  missingTools: string[];
  requiredEnvVars: string[];
  requiredMcpServers: string[];
}

export interface ScannedSkillFilePayload {
  dirPath: string;
  filePath: string;
  relativePath: string;
  rawContent: string;
  contentHash: string;
  sha256?: string;
  mtimeMs?: number;
  scripts: string[];
  references: string[];
  assets: string[];
  brokenReferences?: string[];
  error?: string;
}

export interface ExtLibraryScanResult {
  root: string;
  sourceLibrary: SkillSourceLibrary;
  directoriesSeen: number;
  skillFiles: ScannedSkillFilePayload[];
  agentFiles: Array<{ filePath: string; relativePath: string; rawContent: string; mtimeMs?: number; error?: string }>;
  commandFiles: Array<{ filePath: string; relativePath: string; rawContent: string; mtimeMs?: number; error?: string }>;
  ruleFiles: Array<{ filePath: string; relativePath: string; rawContent: string; layer: RuleLayer; mtimeMs?: number; error?: string }>;
  hooks: Array<{ event: string; matcher?: string; type: string; commandOrUrl: string; timeoutMs?: number; scope: 'user' | 'project' | 'local' | 'plugin'; sourcePath: string; pluginName?: string }>;
  mcpServers: Array<{ name: string; transport: string; command?: string; args?: string[]; url?: string; envVarNames: string[]; headersRedacted: string[]; source: string; sourcePath: string; scope: 'project' | 'user' | 'plugin' }>;
  plugins: Array<{
    id: string;
    name: string;
    path: string;
    scope: 'project' | 'user';
    manifestRaw?: Record<string, unknown>;
    bundle?: PluginComponentBundle;
    hasSkills: boolean;
    hasAgents: boolean;
    hasCommands: boolean;
    hasHooks: boolean;
    hasMcp: boolean;
    skillCount: number;
    agentCount: number;
    commandCount: number;
    hookCount: number;
    mcpCount: number;
  }>;
  marketplaces?: Array<{
    name: string;
    sourcePath: string;
    raw: Record<string, unknown>;
  }>;
  redactedEnvKeys: string[];
  inaccessibleCount: number;
  inaccessiblePaths?: string[];
  symlinkSkippedCount?: number;
  skippedDirs?: string[];
  truncated: boolean;
  scannedAt: number;
}

export type AutoCliMode = 'full-auto' | 'confirm-prompt';

export type AutoCliStatus =
  | 'idle'
  | 'generating_prompt'
  | 'awaiting_confirm'
  | 'running_cli'
  | 'awaiting_approval'
  | 'reviewing'
  | 'paused'
  | 'paused_error'
  | 'interrupted'
  | 'completed'
  | 'error'
  | 'stopped';

export type AutoCliPauseReason =
  | 'user_paused'
  | 'max_cycles'
  | 'duplicate_prompt'
  | 'consecutive_errors'
  | 'fatal_executor_error'
  | null;

export type AutoCliFatalErrorKind =
  | 'conn_refused'
  | 'gemini_cooldown'
  | 'gemini_overload'
  | 'auth_required'
  | 'unknown';

export interface BrainDecision {
  status: 'CONTINUE' | 'DONE';
  summary: string;
  issues_found: string[];
  next_prompt: string;
  verification_hint?: string;
  target_agent?: string;
  target_command?: string;
  command_args?: string;
  task_plan?: Array<{
    id: string;
    title: string;
    description?: string;
    agentName?: string;
    commandName?: string;
    dependsOn?: string[];
  }>;
}

export interface CliCommandSummary {
  command: string;
  exitCode?: number;
  outputTail: string;
  isError?: boolean;
}

export interface CliExecutionReport {
  cycleNumber?: number;
  prompt: string;
  engine: ExecutionEngine;
  provider: ProviderId;
  model: string;
  finalOutput: string;
  modifiedFiles: string[];
  diffStats: { additions: number; deletions: number };
  commandsRun: CliCommandSummary[];
  toolErrors: string[];
  exitError?: string;
  aborted?: boolean;
  durationMs: number;
  summaryText: string;
}

export interface AutoCliCycleRecord {
  cycle: number;
  phase:
    | 'generating_prompt'
    | 'awaiting_confirm'
    | 'running_cli'
    | 'awaiting_approval'
    | 'reviewing'
    | 'next_fix'
    | 'done'
    | 'interrupted'
    | 'error'
    | 'stopped';
  brainProvider: ProviderId;
  brainModel: string;
  generatedPrompt: string;
  verificationHint?: string;
  steeringNoteUsed?: string;
  executionReport?: CliExecutionReport;
  reviewDecision?: BrainDecision;
  error?: string;
  keySwitchEvents?: string[];
  livePhaseLabel?: string;
  startedAt: number;
  completedAt?: number;
}

export interface AutoCliHeartbeat {
  phaseLabel: string;
  startedAt: number;
  lastEventAt: number;
  elapsedSec: number;
  isRunning: boolean;
  isWaitingApproval: boolean;
  isStalled: boolean;
  engine: ExecutionEngine;
  provider: ProviderId;
  model: string;
}

export interface AutoCliTabBadge {
  status: AutoCliStatus;
  cycle: number;
  maxCycles: number;
  waitingApproval: boolean;
  unseenDone: boolean;
  isStalled?: boolean;
}

export interface AutoCliRunLog {
  id: string;
  workspaceId: string;
  workspaceName: string;
  workspaceSource: 'virtual' | 'local';
  workspacePath?: string;
  goal: string;
  brainProvider: ProviderId;
  brainModel: string;
  executorEngine: ExecutionEngine;
  executorProvider: ProviderId;
  executorModel: string;
  mode: AutoCliMode;
  maxCycles: number;
  status: AutoCliStatus;
  pauseReason: AutoCliPauseReason;
  finalSummary?: string;
  cycles: AutoCliCycleRecord[];
  createdAt: number;
  updatedAt: number;
}

export type GeminiKeyHealth =
  | 'healthy'
  | 'cooldown'
  | 'daily_exhausted'
  | 'invalid'
  | 'needs_verification'
  | 'untested';

export type GeminiRotationStrategy = 'failover' | 'round-robin';

export interface UpstreamErrorDiagnostic {
  httpStatus?: number;
  googleErrorCode?: string | number;
  googleErrorStatus?: string;
  message: string;
  retryAfter?: string;
  retryDelay?: string;
  requestId?: string;
  model: string;
  phase: 'pre_stream' | 'mid_stream';
  timestamp: string;
}

export interface GeminiModelCooldown {
  cooldownUntil: number;
  kind: 'rate_limit' | 'daily_quota' | 'model_overload' | 'service_unavailable' | 'transient_upstream';
  lastError?: string;
  lastStatus?: number;
  retryDelay?: string;
}

export interface GeminiKeyEntry {
  id: string;
  label: string;
  projectTag?: string;
  apiKey: string;
  enabled: boolean;
  priorityOrder: number;
  health: GeminiKeyHealth;
  cooldownUntil?: number;
  modelCooldowns?: Record<string, GeminiModelCooldown>;
  lastError?: string;
  lastStatus?: number;
  lastUsedAt?: number;
  requestsToday: number;
  requestsDayKey: string;
  failCount: number;
}

export interface GeminiSharedModelOverload {
  modelId: string;
  cooldownUntil: number;
  status: number;
  failCount: number;
  retryDelay?: string;
  lastError?: string;
  updatedAt: number;
}

export interface GeminiKeyPoolConfig {
  keys: GeminiKeyEntry[];
  strategy: GeminiRotationStrategy;
  autoFallbackToFreeLlm: boolean;
  lastRoundRobinIndex: number;
  activeKeyId?: string;
  /** Shared model-level overload cooldowns (never poison or disable individual API keys). */
  sharedModelOverloads?: Record<string, GeminiSharedModelOverload>;
}

export interface GeminiFailoverEvent {
  timestamp: number;
  fromKeyId: string;
  fromLabel: string;
  toKeyId?: string;
  toLabel?: string;
  status?: number;
  code?: string;
  modelId?: string;
  reason: string;
  exhaustedAll?: boolean;
  isOverload?: boolean;
  isServiceUnavailable?: boolean;
  sharedModelCooldown?: boolean;
  earliestResetMs?: number;
  diagnostic?: UpstreamErrorDiagnostic;
}

export type RouterProviderId =
  | 'gemini'
  | 'nvidia'
  | 'kilo'
  | 'openrouter'
  | 'groq'
  | 'cohere'
  | 'cloudflare'
  | 'zai'
  | 'mistral'
  | 'siliconflow'
  | 'ovh'
  | 'aihorde'
  | 'pollinations'
  | 'requesty'
  | 'typhoon'
  | 'routeway'
  | 'voidai'
  | 'modelscope'
  | 'sealion'
  | 'llm7'
  | 'custom';

export type RouterResetWindow =
  | 'midnight_pt'
  | '00_00_utc'
  | 'rolling_24h'
  | 'monthly'
  | 'unknown';

export type AutoRoutingProfile = 'balanced' | 'fastest' | 'coding' | 'failover';

export type RouterRoutingMode =
  | 'balanced'
  | 'fastest'
  | 'coding'
  | 'failover'
  | 'round-robin'
  | 'lowest-usage';

export type RouterEntryStatus =
  | 'ready'
  | 'cooldown'
  | 'daily_exhausted'
  | 'monthly_exhausted'
  | 'exhausted_402'
  | 'invalid'
  | 'needs_verification'
  | 'error'
  | 'untested';

export interface FreeModelEntry {
  id: string;
  providerId: RouterProviderId;
  label?: string;
  verifiedFree: boolean;
  pricingReason?: string;
  supportsTools?: boolean;
  contextWindow?: number;
  privacyNotice?: string;
  outputModalities?: string[];
}

export interface ProviderFreeCatalog {
  providerId: RouterProviderId;
  models: FreeModelEntry[];
  paidBlockedCount: number;
  nonChatFilteredCount: number;
  fetchedAt: number;
  source: 'live' | 'curated';
  lastError?: string;
}

export type ModelQuarantineReason =
  | 'paid_402'
  | 'retired_410'
  | 'not_found_404'
  | 'permission_403'
  | 'degraded_outage'
  | 'transient';

export interface ModelHealthRecord {
  providerId: RouterProviderId;
  modelId: string;
  status: 'verified' | 'quarantined' | 'unknown';
  reason?: ModelQuarantineReason;
  quarantinedUntil?: number;
  permanentUnderFreeLock?: boolean;
  lastError?: string;
  lastStatus?: number;
  ewmaLatencyMs?: number;
  successCount: number;
  failCount: number;
  toolSuccessCount: number;
  lastCheckedAt: number;
  lastSuccessAt?: number;
}

export interface RouterRateHeaders {
  remainingRequests?: number;
  limitRequests?: number;
  remainingTokens?: number;
  limitTokens?: number;
  resetRequestsAt?: number;
  resetTokensAt?: number;
  freeModelDailyUsed?: number;
  freeModelDailyLimit?: number;
  updatedAt?: number;
}

export interface RouterModelCooldown {
  cooldownUntil: number;
  kind:
    | 'rate_limit'
    | 'daily_quota'
    | 'monthly_quota'
    | 'model_overload'
    | 'service_unavailable'
    | 'model_retired'
    | 'model_not_found'
    | 'transient_upstream';
  lastError?: string;
  lastStatus?: number;
}

export interface RouterKeyEntry {
  id: string;
  providerId: RouterProviderId;
  label: string;
  apiKey: string;
  /** Required for Cloudflare Workers AI (32-char lowercase hex account ID). */
  accountId?: string;
  /** Required for Custom OpenAI-compatible endpoints (HTTPS direct or loopback via Bridge). */
  baseUrl?: string;
  /** 'auto' lets the router pick the best verified-free model automatically; 'pinned' locks to defaultModel. */
  modelMode?: 'auto' | 'pinned';
  /** Explicit user opt-in marking a remote Custom OpenAI-compatible URL as free/local under Free-Only Lock. */
  isFreeLocal?: boolean;
  defaultModel: string;
  models?: string[];
  enabled: boolean;
  priorityOrder: number;
  orgOrProjectTag?: string;
  supportsTools?: boolean;
  /** Optional editable limit metadata for usage bars and Lowest Usage % routing. */
  rpmLimit?: number;
  rpdLimit?: number;
  tpmLimit?: number;
  monthlyLimit?: number;
  resetWindow: RouterResetWindow;
  /** Runtime health & usage tracking */
  status: RouterEntryStatus;
  cooldownUntil?: number;
  modelCooldowns?: Record<string, RouterModelCooldown>;
  lastError?: string;
  lastStatus?: number;
  lastUsedAt?: number;
  requestsToday: number;
  requestsDayKey: string;
  requestsThisMinute: number;
  requestsMinuteKey: string;
  requestsThisMonth: number;
  requestsMonthKey: string;
  failCount: number;
  maskedKey: string;
  rateHeaders?: RouterRateHeaders;
  routedVia?: 'proxy' | 'direct' | 'bridge';
}

export interface AiRouterConfig {
  entries: RouterKeyEntry[];
  mode: RouterRoutingMode;
  /** Fail-closed Free-Only Lock (defaults to true when omitted). */
  freeOnlyLock?: boolean;
  autoRoutingProfile?: AutoRoutingProfile;
  modelHealthCache?: Record<string, ModelHealthRecord>;
  providerCatalogs?: Partial<Record<RouterProviderId, ProviderFreeCatalog>>;
  autoHealNotice?: string;
  geminiFreeTierNoticeDismissed?: boolean;
  autoFallbackToFreeLlm: boolean;
  autoFallbackToOllama: boolean;
  lastRoundRobinIndex: number;
  activeEntryId?: string;
  /** Shared model-level Gemini overload cooldowns persisted with router state. */
  geminiModelOverloads?: Record<string, GeminiSharedModelOverload>;
}

export interface RouterFailoverEvent {
  timestamp: number;
  fromEntryId: string;
  fromProviderId: RouterProviderId | 'freellmapi' | 'ollama' | 'router';
  fromLabel: string;
  fromModel?: string;
  toEntryId?: string;
  toProviderId?: RouterProviderId | 'freellmapi' | 'ollama';
  toLabel?: string;
  toModel?: string;
  status?: number;
  modelId?: string;
  reason: string;
  exhaustedAll?: boolean;
  isOverload?: boolean;
  blockedByFreeLock?: boolean;
  earliestResetMs?: number;
}

export interface RouterPreset {
  id: RouterProviderId;
  name: string;
  shortName: string;
  apiBaseUrl: string;
  proxyHostnames: string[];
  signupUrl: string;
  keyPrefixHint?: string;
  defaultModel: string;
  suggestedModels: string[];
  limitBadge: string;
  privacyBadge?: string;
  defaultRpmLimit?: number;
  defaultRpdLimit?: number;
  defaultTpmLimit?: number;
  defaultMonthlyLimit?: number;
  resetWindow: RouterResetWindow;
  supportsToolsDefault: boolean;
  requiresAccountId?: boolean;
  requiresBaseUrl?: boolean;
  supportsUnauthenticatedModels?: boolean;
  useServerProxy: boolean;
  note?: string;
  forbiddenHint403?: string;
}

/* ================= PHASE 8: UNIFIED MEMORY & CONTEXT ENGINE ================= */

export type MemoryScope = 'user' | 'project' | 'session' | 'task' | 'knowledge';

export type MemoryCategory =
  | 'preference'
  | 'instruction'
  | 'architecture'
  | 'convention'
  | 'decision'
  | 'workflow'
  | 'dependency'
  | 'environment'
  | 'bug-fix'
  | 'constraint'
  | 'file-role'
  | 'objective'
  | 'completed'
  | 'outstanding'
  | 'test-result'
  | 'error'
  | 'general';

export type MemoryVerificationStatus =
  | 'candidate'
  | 'verified'
  | 'unverified'
  | 'rejected'
  | 'archived';

export type MemorySourceType =
  | 'manual'
  | 'claude-md'
  | 'claude-rule'
  | 'auto-memory'
  | 'terminal'
  | 'auto-cli'
  | 'chat'
  | 'import'
  | 'compaction';

export type MemoryRetrievalMode = 'keyword' | 'hybrid';

export interface MemoryVersionSnapshot {
  version: number;
  title: string;
  content: string;
  category: MemoryCategory;
  tags: string[];
  updatedAt: number;
  updatedBy: ExecutionOrigin | 'system' | 'user';
  reason?: string;
}

export interface MemoryEntry {
  id: string;
  scope: MemoryScope;
  /** Strictly required for `project`, `session`, and `task` isolation. */
  workspaceId?: string;
  sessionId?: string;
  category: MemoryCategory;
  title: string;
  content: string;
  tags: string[];
  source: MemorySourceType;
  sourceRef?: string;
  origin: ExecutionOrigin | 'system' | 'user';
  confidence: number; // 0..1
  relevance: number; // 0..1
  pinned: boolean;
  verificationStatus: MemoryVerificationStatus;
  version: number;
  history: MemoryVersionSnapshot[];
  contentHash: string;
  /** True if secret patterns were detected and redacted before storing. */
  redactedSecrets?: boolean;
  /** True if prompt-injection patterns were detected and neutralized. */
  injectionFlagged?: boolean;
  injectionNotes?: string[];
  /** Soft-delete timestamp (recoverable). */
  deletedAt?: number;
  createdAt: number;
  updatedAt: number;
  lastAccessedAt?: number;
  accessCount: number;
  supersedesId?: string;
  mergedFromIds?: string[];
  /** Optional namespace lock for plugin/MCP isolation (never unrestricted). */
  ownerNamespace?: string;
  /** Optional expiration for ephemeral task/session entries. */
  expiresAt?: number;
}

export interface MemoryAuditEntry {
  id: string;
  timestamp: number;
  action:
    | 'create'
    | 'update'
    | 'delete'
    | 'restore'
    | 'archive'
    | 'pin'
    | 'unpin'
    | 'approve'
    | 'reject'
    | 'merge'
    | 'import'
    | 'export'
    | 'compact'
    | 'resume'
    | 'conflict'
    | 'redact'
    | 'injection-neutralized';
  memoryId?: string;
  scope?: MemoryScope;
  workspaceId?: string;
  origin: ExecutionOrigin | 'system' | 'user';
  detail: string;
  previousVersion?: number;
  newVersion?: number;
}

export interface MemoryConflict {
  id: string;
  kind: 'duplicate' | 'contradiction' | 'stale-version';
  entryIds: string[];
  reason: string;
  detectedAt: number;
  resolved?: boolean;
}

export interface MemorySessionSummary {
  objective: string;
  requirements: string[];
  completedSteps: string[];
  outstandingTasks: string[];
  decisions: string[];
  modifiedFiles: string[];
  testResults: string[];
  errorsAndResolutions: string[];
  blockers: string[];
  sourceRefs: string[];
  compactedAt: number;
  messageCountCompacted: number;
}

export interface MemorySessionRecord {
  id: string;
  workspaceId: string;
  title: string;
  origin: ExecutionOrigin;
  status: 'active' | 'compacted' | 'archived';
  objective: string;
  activeFiles: string[];
  recentNotes: string[];
  summary?: MemorySessionSummary;
  createdAt: number;
  updatedAt: number;
}

export interface MemoryBundleExport {
  schemaVersion: number;
  exportedAt: number;
  workspaceId?: string;
  entries: MemoryEntry[];
  sessions: MemorySessionRecord[];
}

export type ContextLayerKind =
  | 'security-system'
  | 'task'
  | 'user-instruction'
  | 'project-claude'
  | 'nested-rule'
  | 'memory-pinned'
  | 'memory-retrieved'
  | 'session-summary'
  | 'workspace-files'
  | 'agent'
  | 'skill'
  | 'command'
  | 'hook'
  | 'mcp'
  | 'plugin'
  | 'runtime-constraint';

export interface ContextTraceItem {
  id: string;
  kind: ContextLayerKind;
  label: string;
  tokens: number;
  priority: number;
  score?: number;
  source?: string;
  status: 'included' | 'omitted' | 'truncated';
  reason: string;
}

export interface ContextTrace {
  assembledAt: number;
  workspaceId?: string;
  sessionId?: string;
  origin: ExecutionOrigin | 'system';
  retrievalMode: MemoryRetrievalMode;
  modelContextLimit: number;
  responseReserveTokens: number;
  memoryBudgetTokens: number;
  totalBudgetTokens: number;
  totalUsedTokens: number;
  memoryUsedTokens: number;
  included: ContextTraceItem[];
  omitted: ContextTraceItem[];
  injectionWarnings: string[];
  deduplicatedCount: number;
}

export interface MemoryWriteResult {
  ok: boolean;
  entry?: MemoryEntry;
  conflict?: MemoryConflict;
  error?: string;
}

export interface MemoryRetrievalResult {
  mode: MemoryRetrievalMode;
  entries: Array<{
    entry: MemoryEntry;
    score: number;
    keywordScore: number;
    semanticScore: number;
    reasons: string[];
  }>;
  excludedCrossProject: number;
  excludedDeletedOrRejected: number;
  excludedNamespace: number;
}

export interface MemoryExtractionCandidate {
  entry: MemoryEntry;
  autoApproved: boolean;
  reasons: string[];
}
