/**
 * Phase 17 — Universal Deployment, Publishing & Deliverables Engine Types.
 *
 * One shared deployment & deliverable engine powering software, web, mobile,
 * desktop, anime, video, audio, design, 3D, research, business, education,
 * data analysis, and custom project domains across Terminal and Automatic CLI.
 */

import type { BuiltinDomainPackId, DomainPackId } from '../projects/types.js';

export type DeliverableCategory =
  | 'web_app'
  | 'mobile_app'
  | 'desktop_app'
  | 'backend_service'
  | 'video'
  | 'anime_episode'
  | 'audio'
  | 'subtitles'
  | 'graphic_design'
  | 'asset_3d'
  | 'blender_package'
  | 'animation_sequence'
  | 'report'
  | 'documentation'
  | 'dataset_export'
  | 'campaign_package'
  | 'custom';

export type DeliverableValidationStatus = 'unvalidated' | 'validating' | 'verified' | 'failed';
export type DeliverableApprovalStatus = 'draft' | 'pending_approval' | 'approved' | 'rejected';
export type DeliverableDeliveryStatus =
  | 'planned'
  | 'packaged'
  | 'ready_for_delivery'
  | 'delivered'
  | 'archived';

export interface DeliverableVersionEntry {
  version: string;
  locationKind: 'local' | 'cloud' | 'url';
  locationRef: string;
  sizeBytes?: number;
  checksumSha256?: string;
  note: string;
  createdAt: number;
}

export interface DeliverableRecord {
  id: string;
  projectId: string;
  name: string;
  category: DeliverableCategory;
  version: string;
  format: string;
  sourceTaskId?: string;
  sourcePipelineRunId?: string;
  sourceArtifactId?: string;
  locationKind: 'local' | 'cloud' | 'url';
  /** Machine-local paths stay device-local and are stripped before cloud sync. */
  locationRef: string;
  sizeBytes?: number;
  checksumSha256?: string;
  validationStatus: DeliverableValidationStatus;
  validationDetail?: string;
  approvalStatus: DeliverableApprovalStatus;
  deliveryStatus: DeliverableDeliveryStatus;
  dependencies: string[];
  versionHistory: DeliverableVersionEntry[];
  archivedAt?: number;
  createdAt: number;
  updatedAt: number;
}

export type BuildTargetKind =
  | 'web_spa'
  | 'web_nextjs'
  | 'web_static'
  | 'node_backend'
  | 'android_apk'
  | 'android_aab'
  | 'ios_app'
  | 'windows_exe'
  | 'desktop_installer'
  | 'video_export'
  | 'audio_export'
  | 'subtitle_package'
  | 'animation_sequence'
  | 'blender_package'
  | 'design_export'
  | 'asset_3d'
  | 'pdf_report'
  | 'markdown_docs'
  | 'html_report'
  | 'data_export';

export type BuildAdapterStatus = 'available' | 'unavailable' | 'misconfigured';

export interface BuildAdapterDescriptor {
  id: BuildTargetKind;
  name: string;
  group: 'web' | 'mobile' | 'desktop' | 'creative' | 'documentation';
  available: boolean;
  status: BuildAdapterStatus;
  requiredTools: string[];
  outputFormats: string[];
  supportedOs: Array<'windows' | 'linux' | 'macos' | 'browser'>;
  pipelineTemplateHint?: string;
  unavailableReason?: string;
}

export interface BuildConfigRecord {
  id: string;
  projectId: string;
  name: string;
  target: BuildTargetKind;
  commandPreview: string;
  outputDir: string;
  expectedFormat: string;
  envName: DeploymentEnvironmentKind;
  createdAt: number;
  updatedAt: number;
}

export type BuildRunStatus = 'queued' | 'running' | 'validating' | 'succeeded' | 'failed' | 'cancelled';

export interface BuildRunRecord {
  id: string;
  configId: string;
  projectId: string;
  target: BuildTargetKind;
  correlationId: string;
  status: BuildRunStatus;
  outputPath?: string;
  outputFormatVerified?: boolean;
  outputSizeBytes?: number;
  outputChecksum?: string;
  logs: string[];
  error?: string;
  startedAt: number;
  completedAt?: number;
}

export type DeploymentEnvironmentKind = 'development' | 'testing' | 'staging' | 'production';

export type DeploymentTargetKind =
  | 'vercel'
  | 'netlify'
  | 'cloudflare_pages'
  | 'firebase_hosting'
  | 'github_pages'
  | 'custom_server'
  | 'container_env';

export interface DeploymentAdapterDescriptor {
  id: DeploymentTargetKind;
  name: string;
  configured: boolean;
  authenticated: boolean;
  available: boolean;
  status: 'ready' | 'unconfigured' | 'auth_required' | 'unavailable';
  supportsRollback: boolean;
  supportsPreviewUrl: boolean;
  requiredSecretNames: string[];
  cliToolHint: string;
  docsUrl: string;
  unavailableReason?: string;
}

export interface DeploymentEnvConfig {
  id: string;
  projectId: string;
  environment: DeploymentEnvironmentKind;
  target: DeploymentTargetKind;
  buildConfigId?: string;
  requiredDependencies: string[];
  /** ONLY variable names are ever stored — never raw secret values. */
  envVarNames: string[];
  secretStorageMode: 'vault' | 'backend_env' | 'provider_secret';
  deploymentVersion?: string;
  lastStatus: 'unconfigured' | 'ready' | 'deployed' | 'failed';
  updatedAt: number;
}

export type DeploymentStatus =
  | 'planned'
  | 'preparing'
  | 'awaiting_approval'
  | 'deploying'
  | 'deployed_unverified'
  | 'verified'
  | 'failed'
  | 'rolled_back'
  | 'cancelled';

export interface DeploymentVerificationResult {
  ok: boolean;
  checkedUrl?: string;
  httpStatus?: number;
  expectedContentMatched?: boolean;
  versionMatched?: boolean;
  healthEndpointOk?: boolean;
  detail: string;
  checkedAt: number;
}

export interface RollbackRecord {
  id: string;
  deploymentId: string;
  targetDeploymentId: string;
  targetVersion: string;
  status: 'requested' | 'verified' | 'failed' | 'unsupported';
  detail: string;
  createdAt: number;
}

export interface DeploymentRecord {
  id: string;
  projectId: string;
  correlationId: string;
  target: DeploymentTargetKind;
  environment: DeploymentEnvironmentKind;
  version: string;
  buildRunId?: string;
  deliverableIds: string[];
  overwritesExisting: boolean;
  publicPublish: boolean;
  approvalStatus: 'not_required' | 'pending' | 'approved' | 'rejected';
  /** Separate scope guard: staging approval NEVER authorizes production. */
  approvedEnvironment?: DeploymentEnvironmentKind;
  status: DeploymentStatus;
  deploymentUrl?: string;
  previousDeploymentId?: string;
  verification?: DeploymentVerificationResult;
  rollbackHistory: RollbackRecord[];
  error?: string;
  isSimulatedFixture?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ReleaseRecord {
  id: string;
  projectId: string;
  version: string;
  kind: 'software' | 'web' | 'creative' | 'document' | 'custom';
  title: string;
  releaseNotes: string;
  changelogMarkdown: string;
  gitTagHint?: string;
  deliverableIds: string[];
  artifactIds: string[];
  deploymentIds: string[];
  approvalStatus: 'draft' | 'pending_approval' | 'approved' | 'rejected';
  status: 'draft' | 'ready' | 'published' | 'rolled_back';
  previousReleaseId?: string;
  createdAt: number;
  publishedAt?: number;
  updatedAt: number;
}

export type CiCdProviderKind = 'github_actions' | 'gitlab_ci' | 'deployment_webhook' | 'remote_build';

export interface CiCdSecurityFinding {
  severity: 'warning' | 'critical';
  rule: string;
  detail: string;
}

export interface CiCdWorkflowCheck {
  provider: CiCdProviderKind;
  valid: boolean;
  safeToRun: boolean;
  findings: CiCdSecurityFinding[];
  summary: string;
}

export interface CreativeDeliveryChecklistItem {
  id: string;
  label: string;
  passed: boolean;
  detail: string;
}

export interface CreativePublishPackage {
  id: string;
  domain: 'video' | 'anime' | 'graphic_design' | 'audio' | '3d_blender' | 'research_docs';
  title: string;
  format: string;
  platformHints: string[];
  metadata: Record<string, string | number | boolean>;
  checklist: CreativeDeliveryChecklistItem[];
  readyForDelivery: boolean;
  externalDependencies: string[];
  citationsIncluded?: number;
  createdAt: number;
}

export interface DomainDeliveryWorkflow {
  domainId: BuiltinDomainPackId | DomainPackId;
  stages: string[];
  recommendedBuildTargets: BuildTargetKind[];
  recommendedDeployTargets: DeploymentTargetKind[];
  requiresPublicApproval: boolean;
}

export interface DeliveryActivityEntry {
  id: string;
  projectId?: string;
  kind: 'deliverable' | 'build' | 'deployment' | 'release' | 'approval' | 'rollback' | 'cicd';
  status: 'info' | 'success' | 'warning' | 'error';
  message: string;
  correlationId?: string;
  timestamp: number;
}
