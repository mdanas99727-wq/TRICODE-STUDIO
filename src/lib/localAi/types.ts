/**
 * Phase 21 — Zero-Cost Local-First AI Ecosystem, Open-Source Models & Magpie Types.
 *
 * Strictly separates:
 *   - Execution cost category (local_free, free_remote_tier, limited_free_tier, paid_disabled, unknown_not_verified)
 *   - Open-source license vs API pricing (downloadable weights != free commercial API)
 *   - Foundation model identity vs Brain thinking style
 */

export type ExecutionCostCategory =
  | 'local_free'
  | 'free_remote_tier'
  | 'limited_free_tier'
  | 'paid_disabled'
  | 'unknown_not_verified';

export type LocalRuntimeId =
  | 'magpie'
  | 'ollama'
  | 'lm_studio'
  | 'llamacpp'
  | 'openai_compat_local'
  | 'freellmapi';

export type ModelCategory =
  | 'coding'
  | 'general_reasoning'
  | 'research'
  | 'multimodal'
  | 'vision'
  | 'embeddings'
  | 'classification'
  | 'lightweight';

export type ModelTaskRole =
  | 'router'
  | 'planner'
  | 'coder'
  | 'researcher'
  | 'vision'
  | 'reviewer'
  | 'verifier'
  | 'embeddings';

export type ModelModality = 'text' | 'image' | 'audio' | 'video' | 'embedding';

export interface MagpieConnectionConfig {
  id: string;
  label: string;
  baseUrl: string;
  isRemote: boolean;
  requiresAuth: boolean;
  /** True when user explicitly authorizes sending gateway token from memory or Vault */
  hasSessionToken?: boolean;
  hasVaultToken?: boolean;
  defaultModel?: string;
  createdAt: number;
}

export interface MagpieHelloResult {
  ok: boolean;
  isMagpie: boolean;
  endpoint: string;
  name?: string;
  version?: string;
  latencyMs: number;
  error?: string;
  statusCode?: number;
  checkedAt: number;
}

export interface MagpieDiscoveredModel {
  id: string;
  displayName: string;
  provider: string;
  modelFamily: string;
  modelVersion?: string;
  contextWindow?: number;
  maxOutputTokens?: number;
  modalities: ModelModality[];
  outputModalities: ModelModality[];
  supportsToolCalling: boolean;
  supportsStructuredOutput: boolean;
  supportsReasoning: boolean;
  reasoningLevels?: string[];
  executionLocation: 'local' | 'remote' | 'unknown';
  pricingCategory: ExecutionCostCategory;
  pricingNote: string;
  nativeEndpoints?: string[];
  magpieVia?: string[];
  magpieBy?: string;
  connectionStatus: 'available' | 'unverified' | 'disabled_paid';
}

export interface MagpieQuotaInfo {
  ok: boolean;
  supported: boolean;
  rawSummary?: string;
  entries?: Array<{
    provider: string;
    label: string;
    remaining?: string;
    limit?: string;
    resetAt?: string;
  }>;
  error?: string;
  checkedAt: number;
}

export interface MagpieDiscoveryResult {
  ok: boolean;
  endpoint: string;
  models: MagpieDiscoveredModel[];
  count: number;
  latencyMs: number;
  error?: string;
  statusCode?: number;
  checkedAt: number;
}

export interface LocalRuntimeProbeResult {
  ok: boolean;
  runtime: LocalRuntimeId;
  endpoint: string;
  reachable: boolean;
  version?: string;
  models: Array<{
    id: string;
    displayName: string;
    sizeBytes?: number;
    contextWindow?: number;
    quantization?: string;
    family?: string;
  }>;
  latencyMs: number;
  error?: string;
  checkedAt: number;
}

export interface OpenSourceModelCatalogEntry {
  id: string;
  displayName: string;
  family: string;
  publisher: string;
  categories: ModelCategory[];
  parameterSizeB: number;
  quantizations: string[];
  recommendedQuant: string;
  estimatedRamGb: number;
  estimatedVramGb: number;
  estimatedDiskGb: number;
  contextWindow: number;
  modalities: ModelModality[];
  supportsToolCalling: boolean;
  supportsReasoning: boolean;
  licenseId: string;
  commercialUseAllowed: boolean;
  licenseNote: string;
  runtimes: LocalRuntimeId[];
  ollamaTag?: string;
  huggingFaceRepo?: string;
  hardwareNotes: string;
}

export interface HardwareProfile {
  source: 'server_host' | 'companion_bridge' | 'browser_estimate';
  platform: string;
  arch: string;
  cpuModel: string;
  cpuCores: number;
  totalRamGb: number;
  freeRamGb: number;
  gpuName?: string;
  vramGb?: number;
  sharedGpuMemoryGb?: number;
  diskFreeGb?: number;
  supportedBackends: string[];
  recommendedMaxConcurrentLargeModels: number;
  capturedAt: number;
}

export type HardwareFitLevel =
  | 'recommended'
  | 'fits_tight'
  | 'cpu_offload_slow'
  | 'insufficient_memory'
  | 'insufficient_disk';

export interface ModelHardwareFit {
  modelId: string;
  fit: HardwareFitLevel;
  availableMemoryGb: number;
  requiredMemoryGb: number;
  diskOk: boolean;
  reason: string;
}

export interface UnifiedModelEntry {
  /** Deduplicated canonical key (e.g. "qwen2.5-coder:7b") */
  canonicalKey: string;
  id: string;
  displayName: string;
  /** Actual underlying provider/owner identity (never overwritten by Brain style) */
  provider: string;
  runtime: string;
  connectionStatus: 'connected' | 'verified' | 'configured_untested' | 'offline' | 'disabled_paid';
  available: boolean;
  executionLocation: 'local' | 'remote' | 'unknown';
  pricingCategory: ExecutionCostCategory;
  pricingNote: string;
  contextWindow?: number;
  modalities: ModelModality[];
  supportsToolCalling: boolean;
  supportsStructuredOutput: boolean;
  supportsReasoning: boolean;
  licenseId?: string;
  commercialUseAllowed?: boolean;
  selected: boolean;
  /** All gateways exposing this same model (deduplicated view) */
  availableVia: string[];
}

export interface RoleRouteSelection {
  role: ModelTaskRole;
  selected?: UnifiedModelEntry;
  skippedReasons: string[];
  usedSingleModelFallback: boolean;
  blockedPaidCount: number;
}

export interface BrainLocalModelBinding {
  foundationModelId: string;
  foundationModelName: string;
  provider: string;
  runtime: string;
  pricingCategory: ExecutionCostCategory;
  brainStyleId: 'gpt' | 'gemini' | 'claude' | 'tricode';
  brainStyleLabel: string;
  /** Explicitly never pretends a local model IS GPT, Gemini, or Claude */
  displayLabel: string;
}
