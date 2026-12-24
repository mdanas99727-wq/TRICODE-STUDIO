/**
 * Phase 21 — Open-Source Model Ecosystem Catalog & Hardware-Aware Fit Evaluator.
 *
 * CRITICAL: Never assumes a downloadable model is commercially usable.
 * Every entry records its ACTUAL license ID, commercial-use status,
 * quantization, conservative RAM/VRAM & disk requirements, and compatible runtimes.
 */

import type {
  HardwareFitLevel,
  HardwareProfile,
  ModelCategory,
  ModelHardwareFit,
  OpenSourceModelCatalogEntry,
} from './types.js';

export const OPEN_SOURCE_MODEL_CATALOG: OpenSourceModelCatalogEntry[] = [
  {
    id: 'qwen2.5-coder:7b',
    displayName: 'Qwen 2.5 Coder 7B',
    family: 'qwen',
    publisher: 'Alibaba Cloud (Qwen)',
    categories: ['coding', 'general_reasoning'],
    parameterSizeB: 7,
    quantizations: ['Q4_K_M', 'Q5_K_M', 'Q8_0'],
    recommendedQuant: 'Q4_K_M',
    estimatedRamGb: 6.5,
    estimatedVramGb: 5.5,
    estimatedDiskGb: 4.7,
    contextWindow: 32768,
    modalities: ['text'],
    supportsToolCalling: true,
    supportsReasoning: false,
    licenseId: 'Apache-2.0',
    commercialUseAllowed: true,
    licenseNote: 'Permissive Apache-2.0 license (allows commercial use with attribution).',
    runtimes: ['ollama', 'lm_studio', 'llamacpp', 'magpie'],
    ollamaTag: 'qwen2.5-coder:7b',
    huggingFaceRepo: 'Qwen/Qwen2.5-Coder-7B-Instruct-GGUF',
    hardwareNotes: 'Great coding baseline for 8 GB+ RAM laptops or 6 GB+ GPUs.',
  },
  {
    id: 'qwen2.5-coder:14b',
    displayName: 'Qwen 2.5 Coder 14B',
    family: 'qwen',
    publisher: 'Alibaba Cloud (Qwen)',
    categories: ['coding', 'general_reasoning', 'research'],
    parameterSizeB: 14,
    quantizations: ['Q4_K_M', 'Q5_K_M'],
    recommendedQuant: 'Q4_K_M',
    estimatedRamGb: 12,
    estimatedVramGb: 10.5,
    estimatedDiskGb: 9.0,
    contextWindow: 32768,
    modalities: ['text'],
    supportsToolCalling: true,
    supportsReasoning: false,
    licenseId: 'Apache-2.0',
    commercialUseAllowed: true,
    licenseNote: 'Permissive Apache-2.0 license (verify upstream weight card before redistribution).',
    runtimes: ['ollama', 'lm_studio', 'llamacpp', 'magpie'],
    ollamaTag: 'qwen2.5-coder:14b',
    huggingFaceRepo: 'Qwen/Qwen2.5-Coder-14B-Instruct-GGUF',
    hardwareNotes: 'Recommended for 16 GB+ system RAM or 12 GB+ VRAM.',
  },
  {
    id: 'deepseek-r1:8b',
    displayName: 'DeepSeek-R1 Distill 8B',
    family: 'deepseek',
    publisher: 'DeepSeek',
    categories: ['general_reasoning', 'research', 'coding'],
    parameterSizeB: 8,
    quantizations: ['Q4_K_M', 'Q8_0'],
    recommendedQuant: 'Q4_K_M',
    estimatedRamGb: 7.5,
    estimatedVramGb: 6.2,
    estimatedDiskGb: 4.9,
    contextWindow: 32768,
    modalities: ['text'],
    supportsToolCalling: false,
    supportsReasoning: true,
    licenseId: 'MIT',
    commercialUseAllowed: true,
    licenseNote: 'MIT License on weights; verify distilled base model terms for redistribution.',
    runtimes: ['ollama', 'lm_studio', 'llamacpp', 'magpie'],
    ollamaTag: 'deepseek-r1:8b',
    huggingFaceRepo: 'deepseek-ai/DeepSeek-R1-Distill-Llama-8B',
    hardwareNotes: 'Strong step-by-step reasoning on 8–16 GB RAM machines.',
  },
  {
    id: 'llama3.2:3b',
    displayName: 'Llama 3.2 3B Instruct',
    family: 'llama',
    publisher: 'Meta',
    categories: ['lightweight', 'classification', 'general_reasoning'],
    parameterSizeB: 3,
    quantizations: ['Q4_K_M', 'Q8_0'],
    recommendedQuant: 'Q4_K_M',
    estimatedRamGb: 3.5,
    estimatedVramGb: 2.5,
    estimatedDiskGb: 2.0,
    contextWindow: 131072,
    modalities: ['text'],
    supportsToolCalling: true,
    supportsReasoning: false,
    licenseId: 'Llama-3.2-Community',
    commercialUseAllowed: true,
    licenseNote: 'Llama 3.2 Community License (commercial OK with restrictions under 700M MAU; EU multimodal caveat).',
    runtimes: ['ollama', 'lm_studio', 'llamacpp', 'magpie'],
    ollamaTag: 'llama3.2:3b',
    huggingFaceRepo: 'meta-llama/Llama-3.2-3B-Instruct',
    hardwareNotes: 'Fast lightweight model ideal for routing, tagging, and constrained laptops.',
  },
  {
    id: 'qwen2.5-vl:7b',
    displayName: 'Qwen 2.5 VL 7B (Vision)',
    family: 'qwen',
    publisher: 'Alibaba Cloud (Qwen)',
    categories: ['vision', 'multimodal', 'research'],
    parameterSizeB: 7,
    quantizations: ['Q4_K_M', 'Q5_K_M'],
    recommendedQuant: 'Q4_K_M',
    estimatedRamGb: 8.5,
    estimatedVramGb: 7.0,
    estimatedDiskGb: 6.0,
    contextWindow: 32768,
    modalities: ['text', 'image'],
    supportsToolCalling: false,
    supportsReasoning: false,
    licenseId: 'Apache-2.0',
    commercialUseAllowed: true,
    licenseNote: 'Apache-2.0 license on Qwen 2.5 VL 7B weights.',
    runtimes: ['ollama', 'lm_studio', 'magpie'],
    ollamaTag: 'qwen2.5vl:7b',
    huggingFaceRepo: 'Qwen/Qwen2.5-VL-7B-Instruct',
    hardwareNotes: 'Local screenshot/image inspection without cloud vision APIs.',
  },
  {
    id: 'gemma3:4b',
    displayName: 'Gemma 3 4B',
    family: 'gemma',
    publisher: 'Google',
    categories: ['lightweight', 'multimodal', 'vision', 'classification'],
    parameterSizeB: 4,
    quantizations: ['Q4_K_M', 'Q8_0'],
    recommendedQuant: 'Q4_K_M',
    estimatedRamGb: 5.0,
    estimatedVramGb: 4.0,
    estimatedDiskGb: 3.3,
    contextWindow: 131072,
    modalities: ['text', 'image'],
    supportsToolCalling: false,
    supportsReasoning: false,
    licenseId: 'Gemma-Terms-of-Use',
    commercialUseAllowed: true,
    licenseNote: 'Google Gemma Terms of Use (NOT Apache-2.0; prohibited-use policy & attribution apply).',
    runtimes: ['ollama', 'lm_studio', 'llamacpp', 'magpie'],
    ollamaTag: 'gemma3:4b',
    huggingFaceRepo: 'google/gemma-3-4b-it',
    hardwareNotes: 'Compact multimodal model suitable for 8 GB RAM systems.',
  },
  {
    id: 'nomic-embed-text:latest',
    displayName: 'Nomic Embed Text v1.5',
    family: 'nomic',
    publisher: 'Nomic AI',
    categories: ['embeddings', 'classification'],
    parameterSizeB: 0.14,
    quantizations: ['F16', 'Q8_0'],
    recommendedQuant: 'F16',
    estimatedRamGb: 0.6,
    estimatedVramGb: 0.5,
    estimatedDiskGb: 0.27,
    contextWindow: 8192,
    modalities: ['embedding', 'text'],
    supportsToolCalling: false,
    supportsReasoning: false,
    licenseId: 'Apache-2.0',
    commercialUseAllowed: true,
    licenseNote: 'Apache-2.0 permissive license.',
    runtimes: ['ollama', 'lm_studio', 'llamacpp'],
    ollamaTag: 'nomic-embed-text',
    huggingFaceRepo: 'nomic-ai/nomic-embed-text-v1.5',
    hardwareNotes: 'Tiny footprint; runs effortlessly on CPU for local semantic search.',
  },
  {
    id: 'qwen2.5-coder:32b',
    displayName: 'Qwen 2.5 Coder 32B',
    family: 'qwen',
    publisher: 'Alibaba Cloud (Qwen)',
    categories: ['coding', 'general_reasoning', 'research'],
    parameterSizeB: 32,
    quantizations: ['Q4_K_M'],
    recommendedQuant: 'Q4_K_M',
    estimatedRamGb: 24,
    estimatedVramGb: 21,
    estimatedDiskGb: 19.5,
    contextWindow: 32768,
    modalities: ['text'],
    supportsToolCalling: true,
    supportsReasoning: false,
    licenseId: 'Apache-2.0',
    commercialUseAllowed: true,
    licenseNote: 'Apache-2.0 license (check redistribution terms).',
    runtimes: ['ollama', 'lm_studio', 'llamacpp', 'magpie'],
    ollamaTag: 'qwen2.5-coder:32b',
    huggingFaceRepo: 'Qwen/Qwen2.5-Coder-32B-Instruct-GGUF',
    hardwareNotes: 'Workstation-class only: needs 24 GB+ VRAM or 32 GB+ unified RAM.',
  },
];

/**
 * Evaluates whether an open-source model fits reasonably on the detected hardware.
 * Never assumes CUDA and applies conservative headroom so the OS stays responsive.
 */
export function evaluateModelHardwareFit(
  model: OpenSourceModelCatalogEntry,
  hw: HardwareProfile
): ModelHardwareFit {
  const usableRamGb = Math.max(0, hw.totalRamGb - 2.5);
  const vramGb = hw.vramGb ?? 0;
  const diskFreeGb = hw.diskFreeGb;
  const diskOk = diskFreeGb === undefined ? true : diskFreeGb >= model.estimatedDiskGb + 2;

  if (!diskOk) {
    return {
      modelId: model.id,
      fit: 'insufficient_disk',
      availableMemoryGb: vramGb > 0 ? vramGb : usableRamGb,
      requiredMemoryGb: model.estimatedRamGb,
      diskOk: false,
      reason: `Needs ~${model.estimatedDiskGb.toFixed(1)} GB disk + 2 GB buffer, only ~${diskFreeGb?.toFixed(1)} GB free.`,
    };
  }

  let fit: HardwareFitLevel;
  let availableMemoryGb = usableRamGb;
  let requiredMemoryGb = model.estimatedRamGb;
  let reason = '';

  if (vramGb >= model.estimatedVramGb + 0.5) {
    fit = 'recommended';
    availableMemoryGb = vramGb;
    requiredMemoryGb = model.estimatedVramGb;
    reason = `Fits comfortably in ${vramGb.toFixed(1)} GB GPU VRAM (~${model.estimatedVramGb.toFixed(1)} GB needed).`;
  } else if (vramGb > 0 && usableRamGb >= model.estimatedRamGb) {
    fit = 'cpu_offload_slow';
    availableMemoryGb = usableRamGb;
    reason = `Exceeds ${vramGb.toFixed(1)} GB VRAM; will offload layers to RAM (slower).`;
  } else if (usableRamGb >= model.estimatedRamGb + 2.5) {
    fit = 'recommended';
    reason = `Fits in ${hw.totalRamGb.toFixed(1)} GB system RAM with safe OS headroom (~${model.estimatedRamGb.toFixed(1)} GB needed).`;
  } else if (usableRamGb >= model.estimatedRamGb) {
    fit = 'fits_tight';
    reason = `Tight memory fit on ${hw.totalRamGb.toFixed(1)} GB RAM; avoid loading other models concurrently.`;
  } else {
    fit = 'insufficient_memory';
    reason = `Requires ~${model.estimatedRamGb.toFixed(1)} GB RAM; exceeds usable ~${usableRamGb.toFixed(1)} GB on this machine.`;
  }

  return { modelId: model.id, fit, availableMemoryGb, requiredMemoryGb, diskOk, reason };
}

export function planSafeLocalConcurrency(hw: HardwareProfile): number {
  if (hw.vramGb && hw.vramGb >= 24) return 2;
  if (hw.totalRamGb >= 32) return 2;
  return 1;
}

/**
 * Converts Local Companion Bridge GET /resources telemetry (from the user's own PC)
 * into an explicitly labeled `companion_bridge` HardwareProfile.
 */
export function buildHardwareProfileFromBridgeResources(resources: {
  os?: string;
  arch?: string;
  cpuCount: number;
  cpuModel?: string;
  totalMemoryMb: number;
  freeMemoryMb: number;
  diskFreeMb?: number;
  collectedAt?: number;
}): HardwareProfile {
  const totalRamGb = Number(Math.max(0, resources.totalMemoryMb / 1024).toFixed(2));
  const freeRamGb = Number(Math.max(0, resources.freeMemoryMb / 1024).toFixed(2));
  const diskFreeGb =
    typeof resources.diskFreeMb === 'number' && Number.isFinite(resources.diskFreeMb)
      ? Number(Math.max(0, resources.diskFreeMb / 1024).toFixed(2))
      : undefined;
  const platform = resources.os || 'unknown';
  const arch = resources.arch || 'unknown';
  const supportedBackends: string[] = ['cpu', 'companion_bridge'];
  if (platform === 'darwin' && arch === 'arm64') supportedBackends.push('metal_possible');

  const profile: HardwareProfile = {
    source: 'companion_bridge',
    platform,
    arch,
    cpuModel: resources.cpuModel || 'Local PC CPU',
    cpuCores: Math.max(1, Number(resources.cpuCount) || 1),
    totalRamGb,
    freeRamGb,
    diskFreeGb,
    supportedBackends,
    recommendedMaxConcurrentLargeModels: 1,
    capturedAt: resources.collectedAt || Date.now(),
  };
  profile.recommendedMaxConcurrentLargeModels = planSafeLocalConcurrency(profile);
  return profile;
}

export function filterCatalogByCategory(
  category: 'all' | ModelCategory
): OpenSourceModelCatalogEntry[] {
  if (category === 'all') return OPEN_SOURCE_MODEL_CATALOG;
  return OPEN_SOURCE_MODEL_CATALOG.filter((m) => m.categories.includes(category));
}
