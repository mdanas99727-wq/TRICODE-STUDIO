/**
 * Phase 17 — Universal Deployment Adapter Registry & Safe Deployment Lifecycle.
 *
 * Guarantees:
 * - Never fabricates provider connections, credentials, or deployment URLs.
 * - Never claims "deployed" merely because a build succeeded.
 * - Staging approval NEVER satisfies production deployment approval.
 * - Stores ONLY environment variable names — never raw secret values.
 * - Integrates Phase 15 observability spans and Phase 16 URL SSRF validation.
 */

import {
  createCorrelationId,
  finishOperationSpan,
  startOperationSpan,
} from '../reliability/observabilityEngine.js';
import { validateSafeWebUrl } from '../web/webSecurity.js';
import type {
  DeploymentAdapterDescriptor,
  DeploymentEnvConfig,
  DeploymentEnvironmentKind,
  DeploymentRecord,
  DeploymentTargetKind,
  DeploymentVerificationResult,
  RollbackRecord,
} from './types.js';

export interface DeploymentRegistryContext {
  configuredTargets?: Partial<Record<DeploymentTargetKind, { authenticated?: boolean; reason?: string }>>;
  firebaseProjectId?: string;
}

export function buildDeploymentAdapterRegistry(
  ctx: DeploymentRegistryContext = {}
): DeploymentAdapterDescriptor[] {
  const c = ctx.configuredTargets ?? {};

  const make = (
    base: Omit<DeploymentAdapterDescriptor, 'configured' | 'authenticated' | 'available' | 'status' | 'unavailableReason'>,
    forcedConfigured = false
  ): DeploymentAdapterDescriptor => {
    const info = c[base.id];
    const configured = Boolean(info || forcedConfigured);
    const authenticated = Boolean(info?.authenticated);
    const available = configured && authenticated;
    const status: DeploymentAdapterDescriptor['status'] = available
      ? 'ready'
      : configured
      ? 'auth_required'
      : 'unconfigured';
    return {
      ...base,
      configured,
      authenticated,
      available,
      status,
      unavailableReason: available
        ? undefined
        : info?.reason ||
          (configured
            ? `Authentication required for ${base.name} (${base.requiredSecretNames.join(', ')}).`
            : `${base.name} is not configured. Configure credentials via the Secure Key Vault or CLI.`),
    };
  };

  return [
    make({
      id: 'vercel',
      name: 'Vercel',
      supportsRollback: true,
      supportsPreviewUrl: true,
      requiredSecretNames: ['VERCEL_TOKEN', 'VERCEL_ORG_ID', 'VERCEL_PROJECT_ID'],
      cliToolHint: 'vercel',
      docsUrl: 'https://vercel.com/docs/cli',
    }),
    make({
      id: 'netlify',
      name: 'Netlify',
      supportsRollback: true,
      supportsPreviewUrl: true,
      requiredSecretNames: ['NETLIFY_AUTH_TOKEN', 'NETLIFY_SITE_ID'],
      cliToolHint: 'netlify',
      docsUrl: 'https://docs.netlify.com/cli/get-started/',
    }),
    make({
      id: 'cloudflare_pages',
      name: 'Cloudflare Pages',
      supportsRollback: true,
      supportsPreviewUrl: true,
      requiredSecretNames: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_ACCOUNT_ID'],
      cliToolHint: 'wrangler',
      docsUrl: 'https://developers.cloudflare.com/pages/',
    }),
    make(
      {
        id: 'firebase_hosting',
        name: 'Firebase Hosting',
        supportsRollback: true,
        supportsPreviewUrl: true,
        requiredSecretNames: ['FIREBASE_TOKEN'],
        cliToolHint: 'firebase',
        docsUrl: 'https://firebase.google.com/docs/hosting',
      },
      Boolean(ctx.firebaseProjectId)
    ),
    make({
      id: 'github_pages',
      name: 'GitHub Pages',
      supportsRollback: false,
      supportsPreviewUrl: false,
      requiredSecretNames: ['GITHUB_TOKEN'],
      cliToolHint: 'gh',
      docsUrl: 'https://docs.github.com/en/pages',
    }),
    make({
      id: 'custom_server',
      name: 'Custom Server (SSH / Webhook)',
      supportsRollback: false,
      supportsPreviewUrl: false,
      requiredSecretNames: ['DEPLOY_HOST', 'DEPLOY_WEBHOOK_SECRET'],
      cliToolHint: 'ssh',
      docsUrl: 'https://www.openssh.com/',
    }),
    make({
      id: 'container_env',
      name: 'Container Registry / Runtime',
      supportsRollback: true,
      supportsPreviewUrl: false,
      requiredSecretNames: ['REGISTRY_URL', 'REGISTRY_TOKEN'],
      cliToolHint: 'docker',
      docsUrl: 'https://docs.docker.com/engine/reference/commandline/push/',
    }),
  ];
}

const VALID_ENV_NAME_RE = /^[A-Z][A-Z0-9_]{0,63}$/;

export function createDeploymentEnvConfig(params: {
  projectId: string;
  environment: DeploymentEnvironmentKind;
  target: DeploymentTargetKind;
  buildConfigId?: string;
  requiredDependencies?: string[];
  envVarNames?: string[];
  secretStorageMode?: 'vault' | 'backend_env' | 'provider_secret';
}): { ok: boolean; config?: DeploymentEnvConfig; rejectedEntries: string[]; error?: string } {
  const rejectedEntries: string[] = [];
  const validNames: string[] = [];
  for (const raw of params.envVarNames ?? []) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    // Refuse KEY=VALUE strings so raw secrets never enter browser storage or config!
    if (trimmed.includes('=') || !VALID_ENV_NAME_RE.test(trimmed)) {
      rejectedEntries.push(trimmed.includes('=') ? trimmed.split('=')[0] + '=[VALUE_REJECTED]' : trimmed);
      continue;
    }
    validNames.push(trimmed);
  }
  const config: DeploymentEnvConfig = {
    id: `denv_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    projectId: params.projectId,
    environment: params.environment,
    target: params.target,
    buildConfigId: params.buildConfigId,
    requiredDependencies: params.requiredDependencies ? [...params.requiredDependencies] : [],
    envVarNames: Array.from(new Set(validNames)),
    secretStorageMode: params.secretStorageMode ?? 'vault',
    lastStatus: validNames.length > 0 ? 'ready' : 'unconfigured',
    updatedAt: Date.now(),
  };
  return { ok: true, config, rejectedEntries };
}

export function sanitizeEnvConfigForSync(env: DeploymentEnvConfig): DeploymentEnvConfig {
  return {
    ...env,
    envVarNames: env.envVarNames.filter((n) => VALID_ENV_NAME_RE.test(n)),
  };
}

export function evaluateDeploymentApproval(params: {
  environment: DeploymentEnvironmentKind;
  publicPublish: boolean;
  overwritesExisting: boolean;
  changesProductionSettings?: boolean;
  userApproved: boolean;
  approvedEnvironment?: DeploymentEnvironmentKind;
}): { allowed: boolean; requiresApproval: boolean; reason: string } {
  const highRisk =
    params.environment === 'production' ||
    params.publicPublish ||
    params.overwritesExisting ||
    Boolean(params.changesProductionSettings);

  if (!highRisk) {
    return {
      allowed: true,
      requiresApproval: false,
      reason: `Non-production ${params.environment} deployment does not require elevated sign-off.`,
    };
  }

  // CRITICAL: Staging approval MUST NEVER authorize production!
  if (
    params.userApproved &&
    params.environment === 'production' &&
    params.approvedEnvironment &&
    params.approvedEnvironment !== 'production'
  ) {
    return {
      allowed: false,
      requiresApproval: true,
      reason: `Approval for "${params.approvedEnvironment}" cannot authorize a production deployment.`,
    };
  }

  if (!params.userApproved) {
    return {
      allowed: false,
      requiresApproval: true,
      reason: `Explicit user authorization is required before ${params.environment} deployment / public publishing / overwriting an existing deployment.`,
    };
  }

  return {
    allowed: true,
    requiresApproval: true,
    reason: `Explicitly approved for ${params.environment}.`,
  };
}

export function prepareDeployment(params: {
  projectId: string;
  target: DeploymentTargetKind;
  environment: DeploymentEnvironmentKind;
  version: string;
  buildRunId?: string;
  deliverableIds?: string[];
  overwritesExisting?: boolean;
  publicPublish?: boolean;
  previousDeploymentId?: string;
  isSimulatedFixture?: boolean;
}): DeploymentRecord {
  const now = Date.now();
  const needsApproval =
    params.environment === 'production' ||
    Boolean(params.publicPublish) ||
    Boolean(params.overwritesExisting);

  return {
    id: `dep_${now}_${Math.random().toString(36).slice(2, 7)}`,
    projectId: params.projectId,
    correlationId: createCorrelationId('deploy'),
    target: params.target,
    environment: params.environment,
    version: params.version.trim(),
    buildRunId: params.buildRunId,
    deliverableIds: params.deliverableIds ? [...params.deliverableIds] : [],
    overwritesExisting: Boolean(params.overwritesExisting),
    publicPublish: Boolean(params.publicPublish),
    approvalStatus: needsApproval ? 'pending' : 'not_required',
    status: needsApproval ? 'awaiting_approval' : 'preparing',
    previousDeploymentId: params.previousDeploymentId,
    rollbackHistory: [],
    isSimulatedFixture: params.isSimulatedFixture,
    createdAt: now,
    updatedAt: now,
  };
}

export function transitionDeploymentStatus(
  deployment: DeploymentRecord,
  nextStatus: DeploymentRecord['status'],
  extra?: {
    deploymentUrl?: string;
    error?: string;
    verification?: DeploymentVerificationResult;
    approvedEnvironment?: DeploymentEnvironmentKind;
    approvalStatus?: DeploymentRecord['approvalStatus'];
  }
): DeploymentRecord {
  // Never allow transitioning to 'verified' without an actual passing verification record!
  let safeStatus = nextStatus;
  if (nextStatus === 'verified' && !extra?.verification?.ok && !deployment.verification?.ok) {
    safeStatus = 'deployed_unverified';
  }
  const span = startOperationSpan({
    correlationId: deployment.correlationId,
    projectId: deployment.projectId,
    executionMode: 'operator',
    component: `deploy:${deployment.target}`,
    stage: safeStatus,
    message: extra?.error || extra?.deploymentUrl || deployment.environment,
  });
  finishOperationSpan(span.operationId, {
    status:
      safeStatus === 'verified'
        ? 'completed'
        : safeStatus === 'awaiting_approval'
        ? 'waiting_for_approval'
        : safeStatus === 'failed'
        ? 'failed'
        : safeStatus === 'cancelled'
        ? 'cancelled'
        : 'validating',
    message: extra?.error || extra?.verification?.detail || safeStatus,
  });

  return {
    ...deployment,
    status: safeStatus,
    deploymentUrl: extra?.deploymentUrl ?? deployment.deploymentUrl,
    error: extra?.error ?? (safeStatus === 'verified' ? undefined : deployment.error),
    verification: extra?.verification ?? deployment.verification,
    approvedEnvironment: extra?.approvedEnvironment ?? deployment.approvedEnvironment,
    approvalStatus: extra?.approvalStatus ?? deployment.approvalStatus,
    updatedAt: Date.now(),
  };
}

export function verifyDeploymentHttpResult(params: {
  url: string;
  httpStatus: number;
  bodyText?: string;
  expectedContentSnippet?: string;
  expectedVersion?: string;
  healthEndpointOk?: boolean;
}): DeploymentVerificationResult {
  const now = Date.now();
  const urlCheck = validateSafeWebUrl(params.url);
  if (!urlCheck.ok) {
    return {
      ok: false,
      checkedUrl: params.url,
      httpStatus: params.httpStatus,
      detail: `Deployment URL rejected by safety check: ${urlCheck.error}`,
      checkedAt: now,
    };
  }
  const httpOk = params.httpStatus >= 200 && params.httpStatus < 400;
  const contentOk = params.expectedContentSnippet
    ? Boolean(params.bodyText && params.bodyText.includes(params.expectedContentSnippet))
    : undefined;
  const versionOk = params.expectedVersion
    ? Boolean(params.bodyText && params.bodyText.includes(params.expectedVersion))
    : undefined;
  const healthOk = params.healthEndpointOk;

  const ok =
    httpOk &&
    (contentOk === undefined || contentOk) &&
    (versionOk === undefined || versionOk) &&
    (healthOk === undefined || healthOk);

  const details = [`HTTP ${params.httpStatus}`];
  if (contentOk !== undefined) details.push(`contentMatch=${contentOk}`);
  if (versionOk !== undefined) details.push(`versionMatch=${versionOk}`);
  if (healthOk !== undefined) details.push(`healthOk=${healthOk}`);

  return {
    ok,
    checkedUrl: urlCheck.normalized,
    httpStatus: params.httpStatus,
    expectedContentMatched: contentOk,
    versionMatched: versionOk,
    healthEndpointOk: healthOk,
    detail: details.join(', '),
    checkedAt: now,
  };
}

export function requestDeploymentRollback(params: {
  deployment: DeploymentRecord;
  adapter: DeploymentAdapterDescriptor;
  previousDeployment?: DeploymentRecord;
  postStateConfirmed?: boolean;
}): { deployment: DeploymentRecord; rollback: RollbackRecord } {
  const now = Date.now();
  if (!params.adapter.supportsRollback) {
    const rb: RollbackRecord = {
      id: `rb_${now}_${Math.random().toString(36).slice(2, 6)}`,
      deploymentId: params.deployment.id,
      targetDeploymentId: params.previousDeployment?.id || '',
      targetVersion: params.previousDeployment?.version || 'unknown',
      status: 'unsupported',
      detail: `${params.adapter.name} does not expose a native rollback API.`,
      createdAt: now,
    };
    return {
      deployment: {
        ...params.deployment,
        rollbackHistory: [...params.deployment.rollbackHistory, rb],
        updatedAt: now,
      },
      rollback: rb,
    };
  }
  if (!params.previousDeployment) {
    const rb: RollbackRecord = {
      id: `rb_${now}_${Math.random().toString(36).slice(2, 6)}`,
      deploymentId: params.deployment.id,
      targetDeploymentId: '',
      targetVersion: 'none',
      status: 'failed',
      detail: 'No previous verified deployment exists to roll back to.',
      createdAt: now,
    };
    return {
      deployment: {
        ...params.deployment,
        rollbackHistory: [...params.deployment.rollbackHistory, rb],
        updatedAt: now,
      },
      rollback: rb,
    };
  }
  const rb: RollbackRecord = {
    id: `rb_${now}_${Math.random().toString(36).slice(2, 6)}`,
    deploymentId: params.deployment.id,
    targetDeploymentId: params.previousDeployment.id,
    targetVersion: params.previousDeployment.version,
    status: params.postStateConfirmed ? 'verified' : 'requested',
    detail: params.postStateConfirmed
      ? `Rollback to v${params.previousDeployment.version} confirmed by destination state.`
      : `Rollback to v${params.previousDeployment.version} requested; awaiting destination confirmation.`,
    createdAt: now,
  };
  return {
    deployment: {
      ...params.deployment,
      // Only mark rolled_back once destination confirms!
      status: params.postStateConfirmed ? 'rolled_back' : params.deployment.status,
      rollbackHistory: [...params.deployment.rollbackHistory, rb],
      updatedAt: now,
    },
    rollback: rb,
  };
}

export const DEPLOYMENT_LIFECYCLE_STAGES = [
  'select_project',
  'inspect_project_state',
  'identify_deliverables',
  'validate_dependencies',
  'inspect_git_status',
  'prepare_build_config',
  'validate_env_vars',
  'build_output',
  'inspect_build_output',
  'run_quality_checks',
  'prepare_deployment',
  'request_approval',
  'execute_deploy',
  'verify_deployment',
  'record_release_metadata',
  'update_project_history',
] as const;
