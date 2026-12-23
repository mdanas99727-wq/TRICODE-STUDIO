/**
 * Phase 15 — Unified Observability & Distributed Tracing Engine.
 *
 * Traces operations across the full chain:
 * User Objective -> Planner -> Agent -> Skill -> MCP Tool -> Local Execution
 *   -> Blender -> FFmpeg -> Quality Gate -> Deliverable
 *
 * Every message and output reference is redacted via redactSecrets() before storage.
 */

import { redactSecrets } from '../security.js';
import { recordDiagnostic } from '../diagnostics.js';
import type { ObservabilitySpan, ObservabilitySpanStatus, ReliabilityErrorCategory } from './types.js';

export const MAX_OBSERVABILITY_SPANS = 300;

let spans: ObservabilitySpan[] = [];
const listeners = new Set<() => void>();

function notify(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // Never allow subscriber errors to disrupt execution.
    }
  }
}

export function createCorrelationId(prefix = 'corr'): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`;
}

export function createOperationId(prefix = 'op'): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`;
}

export interface StartSpanInput {
  correlationId: string;
  parentOperationId?: string;
  taskId?: string;
  projectId?: string;
  deviceId?: string;
  executionMode: ObservabilitySpan['executionMode'];
  component: string;
  stage: string;
  status?: ObservabilitySpanStatus;
  message?: string;
  outputRefs?: string[];
}

export function startOperationSpan(
  input: StartSpanInput,
  extraSecrets?: readonly (string | undefined | null)[]
): ObservabilitySpan {
  const span: ObservabilitySpan = {
    correlationId: input.correlationId || createCorrelationId(),
    operationId: createOperationId(),
    parentOperationId: input.parentOperationId,
    taskId: input.taskId,
    projectId: input.projectId,
    deviceId: input.deviceId,
    executionMode: input.executionMode,
    component: redactSecrets(input.component, extraSecrets).slice(0, 64),
    stage: redactSecrets(input.stage, extraSecrets).slice(0, 80),
    startTime: Date.now(),
    status: input.status ?? 'running',
    recoveryAttempts: 0,
    outputRefs: (input.outputRefs ?? []).slice(0, 16).map((r) => redactSecrets(r, extraSecrets).slice(0, 200)),
    message: input.message ? redactSecrets(input.message, extraSecrets).slice(0, 400) : undefined,
  };
  spans = [...spans.slice(-(MAX_OBSERVABILITY_SPANS - 1)), span];
  notify();
  return span;
}

export interface FinishSpanPatch {
  status: ObservabilitySpanStatus;
  errorCode?: string;
  errorCategory?: ReliabilityErrorCategory;
  recoveryAttempts?: number;
  outputRefs?: string[];
  message?: string;
}

export function finishOperationSpan(
  operationId: string,
  patch: FinishSpanPatch,
  extraSecrets?: readonly (string | undefined | null)[]
): ObservabilitySpan | undefined {
  const idx = spans.findIndex((s) => s.operationId === operationId);
  if (idx < 0) return undefined;
  const prev = spans[idx];
  const endTime = Date.now();
  const next: ObservabilitySpan = {
    ...prev,
    endTime,
    durationMs: Math.max(0, endTime - prev.startTime),
    status: patch.status,
    errorCode: patch.errorCode ? redactSecrets(patch.errorCode, extraSecrets).slice(0, 64) : prev.errorCode,
    errorCategory: patch.errorCategory ?? prev.errorCategory,
    recoveryAttempts: patch.recoveryAttempts ?? prev.recoveryAttempts,
    outputRefs: patch.outputRefs
      ? patch.outputRefs.slice(0, 20).map((r) => redactSecrets(r, extraSecrets).slice(0, 200))
      : prev.outputRefs,
    message: patch.message ? redactSecrets(patch.message, extraSecrets).slice(0, 400) : prev.message,
  };
  const copy = spans.slice();
  copy[idx] = next;
  spans = copy;
  notify();

  // Mirror notable failures/recoveries into the shared Diagnostics event buffer
  if (next.status === 'failed' || next.status === 'blocked' || next.status === 'recovering') {
    recordDiagnostic(
      {
        level: next.status === 'failed' ? 'error' : 'warn',
        source: `${next.component}:${next.stage}`,
        elapsedMs: next.durationMs,
        message: `[${next.correlationId}] ${next.message || next.errorCode || next.status}`,
      },
      extraSecrets
    );
  }
  return next;
}

export function getObservabilitySpans(): readonly ObservabilitySpan[] {
  return spans;
}

export function getTraceByCorrelationId(correlationId: string): ObservabilitySpan[] {
  return spans
    .filter((s) => s.correlationId === correlationId)
    .sort((a, b) => a.startTime - b.startTime);
}

export function clearObservabilitySpans(): void {
  spans = [];
  notify();
}

export function subscribeObservability(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
