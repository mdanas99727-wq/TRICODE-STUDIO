/**
 * Phase 23 — Unified Real-Time Operator Event Bus.
 *
 * Extends Phase 15 Observability (`observabilityEngine.ts`) — NOT a competing logger.
 * Covers all 16 lifecycle event categories with monotonic ordering, duplicate
 * prevention, bounded ring storage, reconnection replay, backpressure-safe
 * subscribers, cancellation tracking, and mandatory secret redaction.
 */

import { redactSecrets } from '../security.js';
import { createCorrelationId, startOperationSpan, finishOperationSpan } from '../reliability/observabilityEngine.js';

export type OperatorEventType =
  | 'objective_understanding'
  | 'planning'
  | 'agent_assignment'
  | 'skill_activation'
  | 'model_routing'
  | 'provider_call'
  | 'mcp_execution'
  | 'browser_activity'
  | 'desktop_interaction'
  | 'local_process'
  | 'pipeline_stage'
  | 'artifact_generation'
  | 'quality_gate'
  | 'approval_request'
  | 'recovery_operation'
  | 'final_delivery';

export type OperatorEventStatus =
  | 'queued'
  | 'running'
  | 'completed'
  | 'verified'
  | 'blocked'
  | 'failed'
  | 'recovering'
  | 'cancelled';

export interface OperatorStreamEvent {
  eventId: string;
  seq: number;
  correlationId: string;
  parentOperationId?: string;
  projectId?: string;
  taskId?: string;
  deviceId?: string;
  executionMode: 'terminal' | 'auto-cli' | 'pipeline' | 'desktop' | 'browser' | 'system';
  component: string;
  eventType: OperatorEventType;
  timestamp: number;
  status: OperatorEventStatus;
  details: string;
  milestone?: boolean;
}

export interface EmitOperatorEventInput {
  eventId?: string;
  correlationId?: string;
  parentOperationId?: string;
  projectId?: string;
  taskId?: string;
  deviceId?: string;
  executionMode: OperatorStreamEvent['executionMode'];
  component: string;
  eventType: OperatorEventType;
  status: OperatorEventStatus;
  details: string;
  milestone?: boolean;
  mirrorToObservability?: boolean;
}

export const MAX_OPERATOR_EVENTS = 400;

let eventSeq = 0;
let eventLog: OperatorStreamEvent[] = [];
const seenIds = new Set<string>();
const subscribers = new Set<(event: OperatorStreamEvent) => void>();

export function emitOperatorEvent(
  input: EmitOperatorEventInput,
  extraSecrets?: readonly (string | undefined | null)[]
): OperatorStreamEvent | null {
  const eventId =
    input.eventId || `oev_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

  // Strict duplicate prevention
  if (seenIds.has(eventId)) return null;

  eventSeq += 1;
  const event: OperatorStreamEvent = {
    eventId,
    seq: eventSeq,
    correlationId: input.correlationId || createCorrelationId('opcorr'),
    parentOperationId: input.parentOperationId,
    projectId: input.projectId,
    taskId: input.taskId,
    deviceId: input.deviceId,
    executionMode: input.executionMode,
    component: redactSecrets(input.component, extraSecrets).slice(0, 64),
    eventType: input.eventType,
    timestamp: Date.now(),
    status: input.status,
    details: redactSecrets(input.details, extraSecrets).slice(0, 500),
    milestone: Boolean(input.milestone),
  };

  seenIds.add(eventId);
  eventLog.push(event);

  // Bounded storage + bounded dedupe window
  if (eventLog.length > MAX_OPERATOR_EVENTS) {
    const dropped = eventLog.shift();
    if (dropped) seenIds.delete(dropped.eventId);
  }

  // Optional bridge into existing Phase 15 observability spans
  if (input.mirrorToObservability) {
    const spanMode =
      input.executionMode === 'terminal'
        ? 'claude-code'
        : input.executionMode === 'auto-cli'
        ? 'auto-cli'
        : input.executionMode === 'pipeline'
        ? 'pipeline'
        : 'operator';
    const span = startOperationSpan(
      {
        correlationId: event.correlationId,
        parentOperationId: event.parentOperationId,
        projectId: event.projectId,
        taskId: event.taskId,
        deviceId: event.deviceId,
        executionMode: spanMode,
        component: event.component,
        stage: event.eventType,
        message: event.details,
      },
      extraSecrets
    );
    if (event.status !== 'running' && event.status !== 'queued') {
      finishOperationSpan(
        span.operationId,
        {
          status:
            event.status === 'verified' || event.status === 'completed'
              ? 'completed'
              : event.status === 'failed'
              ? 'failed'
              : event.status === 'blocked'
              ? 'blocked'
              : event.status === 'recovering'
              ? 'recovering'
              : 'cancelled',
          message: event.details,
        },
        extraSecrets
      );
    }
  }

  // Backpressure-safe fanout (subscriber error never breaks execution)
  for (const cb of subscribers) {
    try {
      cb(event);
    } catch {
      // Ignore slow/faulty UI listener errors.
    }
  }

  return event;
}

export function subscribeOperatorEvents(
  listener: (event: OperatorStreamEvent) => void,
  opts?: { replaySinceSeq?: number; signal?: AbortSignal }
): () => void {
  if (opts?.signal?.aborted) return () => {};

  if (typeof opts?.replaySinceSeq === 'number') {
    for (const ev of getOperatorEventsSince(opts.replaySinceSeq)) {
      try {
        listener(ev);
      } catch {
        // Ignore replay error.
      }
    }
  }

  subscribers.add(listener);
  const unsub = () => {
    subscribers.delete(listener);
  };
  if (opts?.signal) {
    opts.signal.addEventListener('abort', unsub, { once: true });
  }
  return unsub;
}

export function getOperatorEventsSince(seq = 0): OperatorStreamEvent[] {
  return eventLog.filter((e) => e.seq > seq);
}

export function listOperatorEvents(opts?: {
  correlationId?: string;
  milestonesOnly?: boolean;
  limit?: number;
}): OperatorStreamEvent[] {
  let rows = eventLog.slice();
  if (opts?.correlationId) {
    rows = rows.filter((e) => e.correlationId === opts.correlationId);
  }
  if (opts?.milestonesOnly) {
    rows = rows.filter((e) => e.milestone);
  }
  if (opts?.limit && opts.limit > 0) {
    rows = rows.slice(-opts.limit);
  }
  return rows;
}

export function getLatestOperatorEventSeq(): number {
  return eventSeq;
}

export function resetOperatorEventsForTests(): void {
  eventSeq = 0;
  eventLog = [];
  seenIds.clear();
  subscribers.clear();
}
