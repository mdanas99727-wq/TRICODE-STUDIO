/**
 * Phase 22 — Screenshot & Visual Context Integration (Phase 18 Brain + Phase 8 Context Engine).
 *
 * Guarantees:
 *   - NEVER claims visual understanding when the selected model is text-only.
 *   - Compares before/after screenshots honestly using byte-level sampling.
 *   - Blocks sensitive credential/password dialog captures.
 */

import type {
  DesktopScreenshotArtifact,
  DesktopVisualDiffResult,
  DesktopWindowInfo,
} from './types.js';
import { isSensitiveWindow } from './desktopPermissions.js';

export function canCaptureWindowScreenshot(targetWindow?: DesktopWindowInfo): {
  allowed: boolean;
  reason?: string;
} {
  if (isSensitiveWindow(targetWindow)) {
    return {
      allowed: false,
      reason: 'Refused to capture screenshot of a Windows security, UAC, or credential dialog.',
    };
  }
  return { allowed: true };
}

/**
 * Computes a deterministic before/after screenshot difference using sampled byte comparison.
 * Works identically in browser and Node without native image dependencies.
 */
export function compareDesktopScreenshots(
  before: DesktopScreenshotArtifact,
  after: DesktopScreenshotArtifact
): DesktopVisualDiffResult {
  if (before.sha256Prefix === after.sha256Prefix && before.byteLength === after.byteLength) {
    return {
      changed: false,
      changeRatio: 0,
      beforeId: before.id,
      afterId: after.id,
      summary: 'No visual change detected between before and after screenshots.',
    };
  }
  const a = before.base64Data || '';
  const b = after.base64Data || '';
  const minLen = Math.min(a.length, b.length);
  const maxLen = Math.max(a.length, b.length, 1);
  const step = Math.max(1, Math.floor(minLen / 512));
  let diffSamples = 0;
  let totalSamples = 0;
  for (let i = 0; i < minLen; i += step) {
    totalSamples++;
    if (a.charCodeAt(i) !== b.charCodeAt(i)) diffSamples++;
  }
  const lengthPenalty = Math.abs(a.length - b.length) / maxLen;
  const ratio = Math.min(1, Number(((totalSamples > 0 ? diffSamples / totalSamples : 0) * 0.7 + lengthPenalty * 0.3).toFixed(4)));
  const changed = ratio > 0 || before.width !== after.width || before.height !== after.height;
  return {
    changed,
    changeRatio: ratio,
    beforeId: before.id,
    afterId: after.id,
    summary: changed
      ? `Visual state changed (~${(ratio * 100).toFixed(1)}% difference between captures).`
      : 'Screenshots appear visually unchanged.',
  };
}

/**
 * Strict multimodal gate: never allow a text-only model to pretend it inspected a screenshot.
 */
export function checkMultimodalScreenshotSupport(params: {
  modelId: string;
  declaredModalities?: string[];
}): {
  supported: boolean;
  reason: string;
  fallbackSuggestion?: string;
} {
  const mods = (params.declaredModalities || []).map((m) => m.toLowerCase());
  const id = String(params.modelId || '').toLowerCase();
  const supportsImage =
    mods.includes('image') ||
    mods.includes('vision') ||
    /gemini|gpt-4o|gpt-4\.1|gpt-5|claude-3|claude-sonnet-4|claude-opus-4|qwen2\.5-vl|qwen2\.5vl|llava|gemma3|vision/.test(
      id
    );

  if (supportsImage) {
    return {
      supported: true,
      reason: `Model "${params.modelId}" supports image input for visual screenshot verification.`,
    };
  }
  return {
    supported: false,
    reason: `Model "${params.modelId}" is text-only and cannot inspect screenshots directly.`,
    fallbackSuggestion:
      'Use Windows UI Automation element state inspection, or switch to a multimodal model (e.g. local Qwen 2.5 VL 7B, Gemma 3 4B, or BYOK Gemini).',
  };
}
