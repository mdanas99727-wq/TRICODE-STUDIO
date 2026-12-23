/**
 * Phase 14 — Provider-Backed Objective Understanding & Autonomous Planning Engine.
 *
 * Uses configured/confirmed AI providers when available (injectable `aiUnderstandFn`
 * / `aiPlanFn`, wired to `streamLLM` in the UI). Falls back deterministically using
 * Phase 13 Domain Packs & Phase 11 Pipeline Templates when no provider is reachable.
 *
 * Never invents tool availability, never bypasses permissions, and distinguishes
 * confirmed requirements from assumptions.
 */

import type {
  AgentRecord,
  ExecutionOrigin,
  McpServerConfig,
  PluginRecord,
  SkillActivationMode,
  SkillRecord,
  SlashCommandRecord,
} from '../../shared/types.js';
import type { LocalToolRecord } from '../local/index.js';
import type { DomainPackDefinition, DomainPackId, UniversalProject } from '../projects/types.js';
import { getDomainPackById } from '../projects/domainPacks.js';
import type { SkillRouterCache } from '../extensions/skillRouter.js';
import {
  evaluateOperatorTaskPermission,
  inferSpecialistRoleForText,
  routeCapabilitiesForObjective,
  selectProviderForRole,
} from './capabilityRouter.js';
import type {
  EvidenceKind,
  ObjectiveUnderstanding,
  OperatorAutonomyProfile,
  OperatorExecutionMode,
  OperatorPlan,
  OperatorResourceEstimate,
  OperatorTaskNode,
  OperatorValidationCriterion,
  ProviderCandidateInfo,
  SpecialistAgentRole,
} from './types.js';

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
}

export function inferDomainIdForObjective(
  objective: string,
  activeProject?: UniversalProject
): DomainPackId {
  if (activeProject) return activeProject.customPackId || activeProject.domainId;
  const g = objective.toLowerCase();
  if (/\b(lton|anime|episode|storyboard|light of night)\b/.test(g)) return 'anime-production';
  if (/\b(android|kotlin|mobile\s*app|play\s*store)\b/.test(g)) return 'software-dev';
  if (/\b(website|web\s*app|portfolio|landing\s*page|react|next\.js|vite|frontend)\b/.test(g)) return 'web-app-dev';
  if (/\b(blender|3d\s*environment|3d\s*model|lighting|shader|mesh)\b/.test(g)) return 'design-2d-3d';
  if (/\b(animation|rig|keyframe|walk\s*cycle|playblast)\b/.test(g)) return 'animation';
  if (/\b(video|film|edit|ffmpeg|ffprobe|subtitle|youtube|transcode)\b/.test(g)) return 'video-film';
  if (/\b(audio|music|podcast|voiceover|mastering|stem|sfx)\b/.test(g)) return 'audio-production';
  if (/\b(brand\s*identity|logo|palette|typography|poster|graphic\s*design)\b/.test(g)) return 'graphic-design';
  if (/\b(dataset|csv|data\s*analysis|statistics|chart|pandas|notebook)\b/.test(g)) return 'data-analysis';
  if (/\b(research|literature|citation|technical\s*subject|whitepaper)\b/.test(g)) return 'research-docs';
  if (/\b(course|curriculum|lesson|education|study\s*guide|quiz)\b/.test(g)) return 'education-learning';
  if (/\b(business|marketing|campaign|proposal|strategy|go-to-market)\b/.test(g)) return 'business-marketing';
  if (/\b(automation|workflow|agent|mcp|prompt|eval)\b/.test(g)) return 'ai-automation';
  if (/\b(software|api|cli|refactor|bug|backend|library|code)\b/.test(g)) return 'software-dev';
  return 'custom';
}

export type AiJsonResponder = (params: {
  providerId: string;
  model: string;
  systemPrompt: string;
  prompt: string;
}) => Promise<string>;

export interface UnderstandObjectiveParams {
  objective: string;
  projects: UniversalProject[];
  activeProjectId?: string;
  customDomainPacks?: DomainPackDefinition[];
  localTools: LocalToolRecord[];
  bridgeConnected: boolean;
  providers: ProviderCandidateInfo[];
  projectMemoryHints?: string[];
  aiResponder?: AiJsonResponder;
}

function extractFirstJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const start = trimmed.indexOf('{');
  const end = trimmed.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(trimmed.slice(start, end + 1));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function toCleanStringArray(val: unknown, max = 12): string[] {
  if (!Array.isArray(val)) return [];
  return val
    .map((item) => String(item || '').trim())
    .filter(Boolean)
    .slice(0, max);
}

/**
 * Provider-backed objective understanding with strict deterministic fallback.
 * Distinguishes confirmed requirements from assumptions and only asks questions
 * when genuinely essential information is missing.
 */
export async function understandObjective(
  params: UnderstandObjectiveParams
): Promise<ObjectiveUnderstanding> {
  const raw = params.objective.trim();
  const objLower = raw.toLowerCase();

  // Strictly match project by explicit mention first, then activeProjectId
  const liveProjects = params.projects.filter((p) => !p.deletedAt);
  const matchedProject =
    liveProjects.find((p) => objLower.includes(p.code.toLowerCase()) || (p.name.length >= 3 && objLower.includes(p.name.toLowerCase()))) ||
    liveProjects.find((p) => p.id === params.activeProjectId);

  const inferredDomainId = inferDomainIdForObjective(raw, matchedProject);
  const domainPack = getDomainPackById(inferredDomainId, params.customDomainPacks);

  const verifiedLocalTools = params.bridgeConnected
    ? params.localTools.filter((t) => t.status === 'installed_verified').map((t) => t.id)
    : [];
  const verifiedSet = new Set(verifiedLocalTools.map((t) => t.toLowerCase()));
  const missingDependencies = domainPack.requiredTools.filter(
    (req) => !verifiedSet.has(req.toLowerCase())
  );

  const requiredApprovals: string[] = [];
  if (/\b(delete|remove|wipe|drop|reset\s+--hard|overwrite)\b/i.test(raw)) {
    requiredApprovals.push('Destructive modification requires explicit confirmation.');
  }
  if (/\b(publish|deploy\s+prod|upload|send\s+email|post\s+live|push\s+to\s+main|play\s*store)\b/i.test(raw)) {
    requiredApprovals.push('External publishing or release action requires explicit approval.');
  }
  if (domainPack.id === 'anime-production') {
    requiredApprovals.push('Locked Phase 12 Story Bible canon & character assets require explicit approval before edits.');
  }

  const relevantInstructions = [
    domainPack.contextInstructions,
    ...(matchedProject?.contextInstructions ? [matchedProject.contextInstructions] : []),
    ...(params.projectMemoryHints || []).slice(0, 5),
  ].filter(Boolean);

  // Essential questions ONLY when genuinely underspecified
  const essentialQuestions: string[] = [];
  if (raw.split(/\s+/).length < 3) {
    essentialQuestions.push('What concrete deliverable or output format should this objective produce?');
  }
  if (domainPack.id === 'video-film' && !/\b(1080|4k|720|vertical|landscape|mp4|mov)\b/i.test(raw)) {
    essentialQuestions.push('What target resolution and output format are required (e.g., 1920x1080 MP4)?');
  }

  const selectedProvider = selectProviderForRole(params.providers, 'planning');
  let aiParsed: Record<string, unknown> | null = null;
  let fallbackReason: string | undefined;

  if (params.aiResponder && selectedProvider) {
    try {
      const responseText = await params.aiResponder({
        providerId: selectedProvider.providerId,
        model: selectedProvider.model,
        systemPrompt: [
          'You are the TriCode Studio Objective Analyzer.',
          'Return STRICT JSON ONLY with keys:',
          'actualGoal (string), deliverables (string[]), constraints (string[]), confirmedRequirements (string[]), assumptions (string[]), completionCriteria (string[]), essentialQuestions (string[]).',
          'Never invent available tools or claim unverified capabilities exist.',
        ].join(' '),
        prompt: JSON.stringify({
          objective: raw,
          project: matchedProject ? { name: matchedProject.name, code: matchedProject.code, goals: matchedProject.goals, requirements: matchedProject.requirements } : null,
          domain: { id: domainPack.id, name: domainPack.name, stages: domainPack.workflowStages, requiredTools: domainPack.requiredTools },
          verifiedLocalTools,
          missingDependencies,
        }),
      });
      aiParsed = extractFirstJsonObject(responseText);
      if (!aiParsed) {
        fallbackReason = 'AI provider returned non-JSON analysis; used deterministic fallback.';
      }
    } catch (err) {
      fallbackReason = err instanceof Error ? `AI provider error: ${err.message}` : 'AI provider failed; used deterministic fallback.';
    }
  } else if (!selectedProvider) {
    fallbackReason = 'No confirmed/connected AI provider configured; used deterministic fallback.';
  } else {
    fallbackReason = 'Deterministic analysis mode (no AI responder attached).';
  }

  const baseDeliverables = domainPack.workflowStages.length > 0
    ? [`${domainPack.name} deliverable matching "${raw.slice(0, 60)}"`, 'Validation evidence & final summary report']
    : ['Structured deliverable output', 'Completion summary report'];

  const confirmedRequirements = aiParsed
    ? toCleanStringArray(aiParsed.confirmedRequirements, 10)
    : [
        ...(matchedProject?.requirements || []).slice(0, 6),
        `Explicit user objective: ${raw}`,
      ];

  const assumptions = aiParsed
    ? toCleanStringArray(aiParsed.assumptions, 10)
    : [
        `Domain classified as ${domainPack.name} (${domainPack.id}).`,
        missingDependencies.length > 0
          ? `Missing local tools (${missingDependencies.join(', ')}) will require installation, Bridge connection, or manual step.`
          : 'All domain-listed local tools are verified or not required.',
        'All permission gates and approval checkpoints remain enforced.',
      ];

  const completionCriteria = aiParsed
    ? toCleanStringArray(aiParsed.completionCriteria, 10)
    : [
        ...domainPack.validationRules.map((r) => `${r.label}: ${r.description}`),
        'Final deliverable report generated with concrete evidence references.',
      ];

  const mergedQuestions = aiParsed
    ? toCleanStringArray(aiParsed.essentialQuestions, 5)
    : essentialQuestions;

  return {
    rawObjective: raw,
    actualGoal: typeof aiParsed?.actualGoal === 'string' && aiParsed.actualGoal.trim()
      ? aiParsed.actualGoal.trim()
      : raw,
    projectId: matchedProject?.id,
    projectName: matchedProject?.name,
    domainId: domainPack.id,
    domainName: domainPack.name,
    deliverables: aiParsed && toCleanStringArray(aiParsed.deliverables).length > 0
      ? toCleanStringArray(aiParsed.deliverables)
      : baseDeliverables,
    constraints: aiParsed && toCleanStringArray(aiParsed.constraints).length > 0
      ? toCleanStringArray(aiParsed.constraints)
      : [
          'Do not bypass central permissions or expose secrets.',
          ...(matchedProject ? [`Stay strictly isolated to project "${matchedProject.name}".`] : []),
          ...(missingDependencies.length > 0 ? [`Unavailable local dependencies: ${missingDependencies.join(', ')}.`] : []),
        ],
    confirmedRequirements,
    assumptions,
    relevantInstructions,
    availableTools: verifiedLocalTools,
    missingDependencies,
    requiredApprovals,
    completionCriteria,
    essentialQuestions: mergedQuestions,
    mode: aiParsed ? 'ai_provider' : 'deterministic_fallback',
    providerUsed: aiParsed && selectedProvider ? selectedProvider.providerId : undefined,
    modelUsed: aiParsed && selectedProvider ? selectedProvider.model : undefined,
    fallbackReason: aiParsed ? undefined : fallbackReason,
    confidence: aiParsed ? 'high' : matchedProject ? 'medium' : raw.split(/\s+/).length >= 4 ? 'medium' : 'low',
    analyzedAt: Date.now(),
  };
}

function estimateResourcesForStage(domainId: DomainPackId, title: string): OperatorResourceEstimate {
  const t = title.toLowerCase();
  if (domainId === 'anime-production' || domainId === 'design-2d-3d' || domainId === 'animation') {
    if (/render|blender|light|shade|scene/.test(t)) {
      return { cpuLevel: 'high', gpuRecommended: true, diskMbEstimate: 512, durationHint: '2–20 min (scene dependent)' };
    }
  }
  if (domainId === 'video-film' || domainId === 'audio-production') {
    if (/encode|render|mix|normalize|transcode/.test(t)) {
      return { cpuLevel: 'high', gpuRecommended: false, diskMbEstimate: 256, durationHint: '30s–5 min' };
    }
  }
  if (/build|test|compile|package/.test(t)) {
    return { cpuLevel: 'medium', gpuRecommended: false, diskMbEstimate: 100, durationHint: '10–60s' };
  }
  return { cpuLevel: 'low', gpuRecommended: false, diskMbEstimate: 10, durationHint: '< 30s' };
}

function inferPermissionAction(
  objective: string,
  stageTitle: string,
  idx: number,
  total: number
): OperatorTaskNode['permissionAction'] {
  const text = `${objective} ${stageTitle}`.toLowerCase();
  if (/\b(rm\s+-rf|wipe|drop\s+table|format\s+disk|overwrite\s+master)\b/.test(text) && idx === total - 1) {
    return 'destructive';
  }
  if (/\b(publish|deploy\s+prod|push\s+live|play\s*store|send\s+email)\b/.test(text) && idx === total - 1) {
    return 'external_publish';
  }
  if (/\b(plan|scope|research|brief|outline|inspect|audit|review|verify|qa|analyze|assess|strategy|collect|concept)\b/.test(stageTitle.toLowerCase())) {
    return 'read';
  }
  if (/\b(render|build|test|encode|normalize|transcode|execute|compile|process|package|clean|run)\b/.test(stageTitle.toLowerCase())) {
    return 'exec';
  }
  return 'edit';
}

function inferValidationKind(stageTitle: string, domainId: DomainPackId): EvidenceKind {
  const t = stageTitle.toLowerCase();
  if (/ffprobe|verify\s+media|loudness|normalize/.test(t)) return 'ffprobe_verified';
  if (/blender|render|rig|scene/.test(t) && (domainId === 'anime-production' || domainId === 'design-2d-3d' || domainId === 'animation')) {
    return 'blender_completed';
  }
  if (/test|qa|assert/.test(t)) return 'tests_passed';
  if (/build|compile|package/.test(t)) return 'build_passed';
  if (/git|review/.test(t)) return 'git_reviewed';
  if (/deliver|export|report|launch/.test(t)) return 'deliverable_ready';
  if (/plan|research|scope|brief|strategy|outline/.test(t)) return 'ai_analysis';
  return 'file_created';
}

export interface BuildOperatorPlanParams {
  objective: string;
  autonomyProfile: OperatorAutonomyProfile;
  origin: ExecutionOrigin;
  projects: UniversalProject[];
  activeProjectId?: string;
  customDomainPacks?: DomainPackDefinition[];
  skills: SkillRecord[];
  agents: AgentRecord[];
  commands: SlashCommandRecord[];
  mcpServers: McpServerConfig[];
  plugins: PluginRecord[];
  localTools: LocalToolRecord[];
  bridgeConnected: boolean;
  trustedWorkspaceRoot?: boolean;
  providers: ProviderCandidateInfo[];
  skillActivationMode?: SkillActivationMode;
  maxSkillsPerTask?: number;
  excludedSkillIds?: string[];
  routerCache?: SkillRouterCache;
  projectMemoryHints?: string[];
  aiResponder?: AiJsonResponder;
}

/**
 * Builds a complete, dependency-aware autonomous execution plan across ANY domain.
 * Supports sequential, parallel, and conditional waves with explicit permission
 * evaluation, validation criteria, resource estimates, and recovery strategies.
 */
export async function buildOperatorPlan(params: BuildOperatorPlanParams): Promise<OperatorPlan> {
  const understanding = await understandObjective({
    objective: params.objective,
    projects: params.projects,
    activeProjectId: params.activeProjectId,
    customDomainPacks: params.customDomainPacks,
    localTools: params.localTools,
    bridgeConnected: params.bridgeConnected,
    providers: params.providers,
    projectMemoryHints: params.projectMemoryHints,
    aiResponder: params.aiResponder,
  });

  const domainPack = getDomainPackById(understanding.domainId, params.customDomainPacks);
  const routing = routeCapabilitiesForObjective({
    objective: params.objective,
    domainPack,
    skills: params.skills,
    agents: params.agents,
    commands: params.commands,
    mcpServers: params.mcpServers,
    plugins: params.plugins,
    localTools: params.localTools,
    bridgeConnected: params.bridgeConnected,
    providers: params.providers,
    skillActivationMode: params.skillActivationMode,
    maxSkillsPerTask: params.maxSkillsPerTask,
    excludedSkillIds: params.excludedSkillIds,
    routerCache: params.routerCache,
  });

  const stages = domainPack.workflowStages.length > 0
    ? domainPack.workflowStages
    : ['Plan', 'Execute', 'Verify', 'Deliver'];

  const findAgentForRole = (role: SpecialistAgentRole): string => {
    const match = routing.selectedAgents.find((a) => a.role === role);
    if (match) return match.agentName;
    return routing.selectedAgents[0]?.agentName || role;
  };

  const tasks: OperatorTaskNode[] = [];
  const stageIds: string[] = [];

  for (let i = 0; i < stages.length; i++) {
    const stage = stages[i];
    const id = makeId(`opt_${i}`);
    stageIds.push(id);

    const role = i === 0 ? 'planner' : i === stages.length - 1 ? 'quality_controller' : inferSpecialistRoleForText(`${stage} ${domainPack.name}`);
    const agentName = findAgentForRole(role);
    const permissionAction = inferPermissionAction(params.objective, stage, i, stages.length);
    const perm = evaluateOperatorTaskPermission({
      profile: params.autonomyProfile,
      action: permissionAction,
      taskTitle: `${stage}: ${understanding.actualGoal.slice(0, 48)}`,
      trustedWorkspaceRoot: params.trustedWorkspaceRoot,
      commandText: params.objective,
    });

    const requiredKind = inferValidationKind(stage, domainPack.id);
    const validationCriteria: OperatorValidationCriterion[] = [
      {
        id: makeId('vc'),
        label: `Verify ${stage.toLowerCase()} output (${requiredKind})`,
        requiredKind,
        required: true,
      },
    ];

    const executionMode: OperatorExecutionMode =
      i === stages.length - 1 && understanding.missingDependencies.length > 0
        ? 'conditional'
        : 'sequential';

    const linkedPipeline =
      routing.selectedPipelineTemplateId && (i === Math.max(1, stages.length - 2))
        ? routing.selectedPipelineTemplateId
        : undefined;

    tasks.push({
      id,
      title: `${stage}: ${understanding.actualGoal.slice(0, 56)}`,
      description: `Execute stage "${stage}" for ${domainPack.name} objective "${understanding.actualGoal}".`,
      stageIndex: i,
      specialistRole: role,
      agentName,
      executionMode,
      parallelSafe: false,
      conditionNote: executionMode === 'conditional'
        ? `Requires upstream stages completed and dependencies checked (${understanding.missingDependencies.join(', ') || 'none missing'}).`
        : undefined,
      dependsOn: i > 0 ? [stageIds[i - 1]] : [],
      requiredSkills: routing.selectedSkills.slice(0, 2),
      requiredTools: permissionAction === 'exec' ? routing.selectedLocalTools : [],
      requiredMcpTools: i === 1 ? routing.selectedMcpTools.slice(0, 2) : [],
      linkedPipelineTemplateId: linkedPipeline,
      inputs: i === 0 ? ['objective', 'project_context'] : [`output_of_${stages[i - 1].toLowerCase().replace(/\s+/g, '_')}`],
      outputs: [`${stage.toLowerCase().replace(/\s+/g, '_')}_artifact`],
      permissionAction,
      permissionDecision: perm.decision,
      permissionReason: perm.reason,
      requiresApproval: perm.decision === 'ask',
      validationCriteria,
      estimatedResources: estimateResourcesForStage(domainPack.id, stage),
      recoveryStrategy:
        permissionAction === 'exec'
          ? 'Analyze exit error, retry once with safe fallback, preserve upstream checkpoints, and escalate if blocked.'
          : 'Re-run with fallback provider or flag for user review without discarding completed stages.',
      status: perm.decision === 'deny' ? 'blocked' : perm.decision === 'ask' ? 'awaiting_approval' : 'planned',
      attemptCount: 0,
      maxRetries: 1,
      evidence: [],
      checkpointSaved: false,
    });
  }

  // Add a safe parallel independent review/documentation branch before final QA when plan has >= 3 stages
  if (tasks.length >= 3) {
    const docId = makeId('opt_doc');
    const firstStageId = stageIds[0];
    const lastTask = tasks[tasks.length - 1];
    const docPerm = evaluateOperatorTaskPermission({
      profile: params.autonomyProfile,
      action: 'read',
      taskTitle: 'Documentation & Risk Review',
      trustedWorkspaceRoot: params.trustedWorkspaceRoot,
    });
    const docTask: OperatorTaskNode = {
      id: docId,
      title: `Document & Audit Assumptions`,
      description: `Run parallel documentation & risk review alongside core implementation for "${understanding.actualGoal.slice(0, 48)}".`,
      stageIndex: 1,
      specialistRole: 'documentation_specialist',
      agentName: findAgentForRole('documentation_specialist'),
      executionMode: 'parallel',
      parallelSafe: true,
      dependsOn: [firstStageId],
      requiredSkills: routing.selectedSkills.slice(0, 1),
      requiredTools: [],
      requiredMcpTools: [],
      inputs: [`output_of_${stages[0].toLowerCase().replace(/\s+/g, '_')}`],
      outputs: ['assumptions_and_risk_brief'],
      permissionAction: 'read',
      permissionDecision: docPerm.decision,
      permissionReason: docPerm.reason,
      requiresApproval: docPerm.decision === 'ask',
      validationCriteria: [
        {
          id: makeId('vc'),
          label: 'Document assumptions & risk notes',
          requiredKind: 'ai_analysis',
          required: true,
        },
      ],
      estimatedResources: { cpuLevel: 'low', gpuRecommended: false, diskMbEstimate: 5, durationHint: '< 20s' },
      recoveryStrategy: 'Fallback to deterministic template brief if provider is unavailable.',
      status: docPerm.decision === 'deny' ? 'blocked' : 'planned',
      attemptCount: 0,
      maxRetries: 1,
      evidence: [],
      checkpointSaved: false,
    };
    tasks[1].parallelSafe = true;
    tasks.splice(tasks.length - 1, 0, docTask);
    lastTask.dependsOn = Array.from(new Set([...lastTask.dependsOn, docId]));
  }

  const pendingApprovals = tasks
    .filter((t) => t.requiresApproval)
    .map((t) => ({
      id: makeId('apr'),
      taskId: t.id,
      taskTitle: t.title,
      actionKind: t.permissionAction,
      reason: t.permissionReason,
      status: 'pending' as const,
      requestedAt: Date.now(),
    }));

  const now = Date.now();
  const planStatus =
    params.autonomyProfile === 'planning_only'
      ? 'draft'
      : pendingApprovals.length > 0
      ? 'awaiting_approval'
      : 'draft';

  return {
    id: makeId('opl'),
    objective: params.objective.trim(),
    projectId: understanding.projectId,
    projectName: understanding.projectName,
    domainId: understanding.domainId,
    domainName: understanding.domainName,
    autonomyProfile: params.autonomyProfile,
    origin: params.origin,
    status: planStatus,
    understanding,
    capabilityRouting: routing,
    tasks,
    checkpoints: [],
    approvalRequests: pendingApprovals,
    recoveryEvents: [],
    artifacts: [],
    providerUsage: understanding.providerUsed
      ? [
          {
            providerId: understanding.providerUsed,
            model: understanding.modelUsed || 'default',
            purpose: 'understanding',
            fallbackUsed: false,
            recordedAt: now,
          },
        ]
      : [
          {
            providerId: 'deterministic',
            model: 'fallback',
            purpose: 'understanding',
            fallbackUsed: true,
            recordedAt: now,
          },
        ],
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };
}
