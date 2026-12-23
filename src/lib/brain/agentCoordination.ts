/**
 * Phase 18 — Specialist Agent Coordination & Delegation Contracts.
 *
 * Enforces:
 *   - 11 defined specialist roles mapped to existing TriCode agent architecture
 *   - Explicit DelegationContracts with objective, allowedTools, writablePaths,
 *     permission ceiling, success criteria, and context slice
 *   - Strict single-writer-per-file ownership
 *   - Parallelize read-only specialists; serialize conflicting mutations
 *   - Zero approval inheritance across agents (`inheritsApprovals: false`)
 *   - Parent permission ceiling enforcement (child can never exceed parent)
 *   - Fresh-context review gating for substantial/T3 work
 *   - Minimal agent count selection (never over-spawn for simple tasks)
 */

import type {
  AgentCoordinationMode,
  DelegationContract,
  DelegationPlanValidation,
  EffortTier,
  PermissionLevel,
  SpecialistRoleId,
} from './types.js';

export interface SpecialistRoleMeta {
  id: SpecialistRoleId;
  label: string;
  description: string;
  defaultReadOnly: boolean;
  defaultPermissionCeiling: PermissionLevel;
  typicalTools: string[];
}

export const SPECIALIST_ROLES: readonly SpecialistRoleMeta[] = [
  {
    id: 'lead_operator',
    label: 'Lead Operator',
    description: 'Owns the overall objective, DAG plan, integration, and final user summary.',
    defaultReadOnly: false,
    defaultPermissionCeiling: 'P2',
    typicalTools: ['Read', 'Grep', 'Glob', 'Edit', 'Write', 'Bash'],
  },
  {
    id: 'planner',
    label: 'Planner / Architect',
    description: 'Produces dependency-aware plans, interfaces, and acceptance checks without editing files.',
    defaultReadOnly: true,
    defaultPermissionCeiling: 'P0',
    typicalTools: ['Read', 'Grep', 'Glob', 'LS'],
  },
  {
    id: 'explorer',
    label: 'Codebase Explorer',
    description: 'Maps workspace layout, symbols, tests, and config boundaries in read-only mode.',
    defaultReadOnly: true,
    defaultPermissionCeiling: 'P0',
    typicalTools: ['Read', 'Grep', 'Glob', 'LS'],
  },
  {
    id: 'researcher',
    label: 'Researcher',
    description: 'Gathers external docs, comparisons, and verified citations inside untrusted data fences.',
    defaultReadOnly: true,
    defaultPermissionCeiling: 'P0',
    typicalTools: ['WebSearch', 'WebFetch', 'Read', 'MemorySearch'],
  },
  {
    id: 'implementer',
    label: 'Implementer',
    description: 'Applies minimal, surgical, single-writer modifications to assigned paths.',
    defaultReadOnly: false,
    defaultPermissionCeiling: 'P1',
    typicalTools: ['Read', 'Edit', 'Write', 'Grep'],
  },
  {
    id: 'designer',
    label: 'UI / Creative Designer',
    description: 'Designs coherent interfaces, layouts, visual continuity, and creative specs.',
    defaultReadOnly: false,
    defaultPermissionCeiling: 'P1',
    typicalTools: ['Read', 'Edit', 'Write', 'Inspect'],
  },
  {
    id: 'browser_operator',
    label: 'Browser Operator',
    description: 'Navigates web apps and verifies rendered UI state; side effects require bound approval.',
    defaultReadOnly: true,
    defaultPermissionCeiling: 'P2',
    typicalTools: ['BrowserRead', 'Inspect', 'WebFetch'],
  },
  {
    id: 'tester',
    label: 'Tester / Verifier',
    description: 'Runs automated tests, typechecks, and build checks and reports raw observed results.',
    defaultReadOnly: true,
    defaultPermissionCeiling: 'P2',
    typicalTools: ['Read', 'RunTests', 'Build', 'Lint', 'TypeCheck', 'Bash'],
  },
  {
    id: 'security_reviewer',
    label: 'Security Reviewer',
    description: 'Independently audits permissions, secrets handling, SSRF/XSS, and trust boundaries.',
    defaultReadOnly: true,
    defaultPermissionCeiling: 'P0',
    typicalTools: ['Read', 'Grep', 'Glob'],
  },
  {
    id: 'quality_reviewer',
    label: 'Quality Reviewer',
    description: 'Fresh-context reviewer verifying acceptance criteria, edge cases, and regressions.',
    defaultReadOnly: true,
    defaultPermissionCeiling: 'P0',
    typicalTools: ['Read', 'Grep', 'Glob'],
  },
  {
    id: 'documentation_specialist',
    label: 'Documentation Specialist',
    description: 'Maintains clear technical specs, READMEs, and deliverable summaries.',
    defaultReadOnly: false,
    defaultPermissionCeiling: 'P1',
    typicalTools: ['Read', 'Edit', 'Write'],
  },
];

const PERM_RANK: Record<PermissionLevel, number> = {
  P0: 0,
  P1: 1,
  P2: 2,
  P3: 3,
  P4: 4,
};

export function getSpecialistRoleMeta(role: SpecialistRoleId): SpecialistRoleMeta {
  return SPECIALIST_ROLES.find((r) => r.id === role) || SPECIALIST_ROLES[0];
}

export function createDelegationContract(params: {
  parentAgentId: string;
  parentPermissionCeiling: PermissionLevel;
  specialistRole: SpecialistRoleId;
  objective: string;
  allowedTools?: string[];
  writablePaths?: string[];
  requestedPermissionCeiling?: PermissionLevel;
  successCriteria: string[];
  contextSliceSummary: string;
  requiresIndependentCheck?: boolean;
  maxAttempts?: number;
}): { ok: boolean; error?: string; contract?: DelegationContract } {
  const meta = getSpecialistRoleMeta(params.specialistRole);
  const requested = params.requestedPermissionCeiling ?? meta.defaultPermissionCeiling;

  // Enforce strict parent ceiling — subagents can never escalate privileges
  if (PERM_RANK[requested] > PERM_RANK[params.parentPermissionCeiling]) {
    return {
      ok: false,
      error: `Delegation denied: requested permission ${requested} exceeds parent ceiling ${params.parentPermissionCeiling}.`,
    };
  }
  if (requested === 'P4') {
    return {
      ok: false,
      error: 'Delegation denied: P4 forbidden permission level cannot be assigned to any agent.',
    };
  }

  const writablePaths = (params.writablePaths || [])
    .map((p) => p.trim().replace(/\\/g, '/'))
    .filter(Boolean);
  const readOnly = meta.defaultReadOnly && writablePaths.length === 0;
  if (meta.defaultReadOnly && writablePaths.length > 0 && requested === 'P0') {
    return {
      ok: false,
      error: `Delegation denied: read-only role "${meta.id}" with P0 ceiling cannot hold writablePaths.`,
    };
  }

  const contract: DelegationContract = {
    id: `del_${params.specialistRole}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    parentAgentId: params.parentAgentId,
    specialistRole: params.specialistRole,
    objective: params.objective.trim(),
    allowedTools: params.allowedTools && params.allowedTools.length > 0 ? [...params.allowedTools] : [...meta.typicalTools],
    writablePaths: readOnly ? [] : writablePaths,
    readOnly,
    permissionCeiling: requested,
    successCriteria: params.successCriteria.filter(Boolean),
    contextSliceSummary: params.contextSliceSummary.trim().slice(0, 800),
    inheritsApprovals: false,
    requiresIndependentCheck: params.requiresIndependentCheck ?? true,
    maxAttempts: Math.min(4, Math.max(1, params.maxAttempts ?? 2)),
    createdAt: Date.now(),
  };

  return { ok: true, contract };
}

export function validateDelegationPlan(
  contracts: DelegationContract[],
  parentPermissionCeiling: PermissionLevel
): DelegationPlanValidation {
  const errors: string[] = [];
  const warnings: string[] = [];
  const pathOwners = new Map<string, string[]>();

  for (const c of contracts) {
    if (c.inheritsApprovals !== false) {
      errors.push(`Contract ${c.id} must not inherit approvals from parent.`);
    }
    if (PERM_RANK[c.permissionCeiling] > PERM_RANK[parentPermissionCeiling]) {
      errors.push(
        `Contract ${c.id} (${c.specialistRole}) exceeds parent permission ceiling (${c.permissionCeiling} > ${parentPermissionCeiling}).`
      );
    }
    if (c.successCriteria.length === 0) {
      warnings.push(`Contract ${c.id} has no explicit successCriteria; results will remain untrusted until checked.`);
    }
    if (!c.readOnly) {
      for (const wp of c.writablePaths) {
        const norm = wp.toLowerCase();
        const existing = pathOwners.get(norm) || [];
        existing.push(c.id);
        pathOwners.set(norm, existing);
      }
    }
  }

  const serializedConflicts: Array<{ path: string; contractIds: string[] }> = [];
  for (const [path, ids] of pathOwners.entries()) {
    if (ids.length > 1) {
      serializedConflicts.push({ path, contractIds: ids });
      warnings.push(`Multiple writers target "${path}" (${ids.join(', ')}); execution MUST be serialized (single-writer-per-file).`);
    }
  }

  // Group all read-only contracts into parallel Group 0; serialize overlapping writers into separate groups
  const readOnlyIds = contracts.filter((c) => c.readOnly).map((c) => c.id);
  const writers = contracts.filter((c) => !c.readOnly);
  const parallelGroups: string[][] = [];
  if (readOnlyIds.length > 0) parallelGroups.push(readOnlyIds);

  const usedPathSets: Array<Set<string>> = [];
  const writerGroups: string[][] = [];
  for (const w of writers) {
    const wPaths = new Set(w.writablePaths.map((p) => p.toLowerCase()));
    let placed = false;
    for (let i = 0; i < writerGroups.length; i++) {
      let overlaps = false;
      for (const p of wPaths) {
        if (usedPathSets[i].has(p)) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) {
        writerGroups[i].push(w.id);
        for (const p of wPaths) usedPathSets[i].add(p);
        placed = true;
        break;
      }
    }
    if (!placed) {
      writerGroups.push([w.id]);
      usedPathSets.push(wPaths);
    }
  }
  parallelGroups.push(...writerGroups);

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    parallelGroups,
    serializedConflicts,
  };
}

/**
 * Selects the minimal necessary specialist roles for a task given effort tier & coordination mode.
 */
export function selectMinimalSpecialists(params: {
  effortTier: EffortTier;
  coordinationMode: AgentCoordinationMode;
  needsResearch?: boolean;
  needsSecurityReview?: boolean;
  needsBrowserCheck?: boolean;
}): SpecialistRoleId[] {
  if (params.coordinationMode === 'single_agent' || params.effortTier === 'T0' || params.effortTier === 'T1') {
    return ['lead_operator'];
  }

  const roles: SpecialistRoleId[] = [];
  if (params.coordinationMode === 'parallel_readonly') {
    roles.push('explorer');
    if (params.needsResearch) roles.push('researcher');
    roles.push('planner');
    return roles;
  }

  roles.push('lead_operator');
  if (params.effortTier === 'T2') {
    if (params.needsResearch) roles.push('researcher');
    roles.push('implementer', 'tester');
    if (params.coordinationMode === 'multi_stage_review') {
      roles.push('quality_reviewer');
    }
    return roles;
  }

  // T3: full disciplined cycle with fresh-context review
  roles.push('explorer', 'planner');
  if (params.needsResearch) roles.push('researcher');
  roles.push('implementer');
  if (params.needsBrowserCheck) roles.push('browser_operator');
  roles.push('tester');
  if (params.needsSecurityReview) roles.push('security_reviewer');
  roles.push('quality_reviewer');
  return roles;
}
