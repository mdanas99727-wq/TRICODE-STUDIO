import { ChatMessage, ChatThread } from '../shared/types';

/**
 * Pure functional updater for a single chat thread by ID.
 * Always avoids mutating input arrays and never drops other threads.
 */
export function patchChatThreadById(
  threads: ChatThread[],
  id: string,
  updater: (thread: ChatThread) => ChatThread
): ChatThread[] {
  let changed = false;
  const next = threads.map((t) => {
    if (t.id !== id) return t;
    changed = true;
    return updater(t);
  });
  return changed ? next : threads;
}

/**
 * Safely merge incoming Firestore/snapshot chat threads into current local state.
 * Guarantees:
 * - Never overwrites an actively streaming thread.
 * - Never wipes optimistically appended messages (if local has more messages).
 * - Preserves newly created local threads missing from an older snapshot.
 */
export function mergeIncomingChats(
  current: ChatThread[],
  incoming: ChatThread[],
  streamingThreadId?: string | null
): ChatThread[] {
  if (!incoming || incoming.length === 0) return current;

  const byId = new Map<string, ChatThread>();

  // Start with current threads so local/new threads are never dropped
  for (const local of current) {
    byId.set(local.id, local);
  }

  for (const remote of incoming) {
    const local = byId.get(remote.id);
    if (!local) {
      byId.set(remote.id, remote);
      continue;
    }

    // Never clobber the actively streaming thread
    if (streamingThreadId && remote.id === streamingThreadId) {
      continue;
    }

    // Never clobber optimistic local messages with a shorter remote snapshot
    const localMsgCount = Array.isArray(local.messages) ? local.messages.length : 0;
    const remoteMsgCount = Array.isArray(remote.messages) ? remote.messages.length : 0;
    if (localMsgCount > remoteMsgCount) {
      continue;
    }

    // Keep whichever copy is strictly newer when counts tie
    if (localMsgCount === remoteMsgCount && (local.updatedAt || 0) >= (remote.updatedAt || 0)) {
      continue;
    }

    byId.set(remote.id, remote);
  }

  return Array.from(byId.values()).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
}

function stripUndefinedShallow<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) clean[k] = v;
  }
  return clean;
}

/**
 * Sanitize a ChatThread for Firestore `setDoc` so no `undefined` field ever throws.
 */
export function sanitizeChatForFirestore(
  thread: ChatThread,
  ownerId: string
): Record<string, unknown> {
  const cleanMessages = (Array.isArray(thread.messages) ? thread.messages : []).map((m: ChatMessage) =>
    stripUndefinedShallow({
      id: m.id || `cm_${Date.now()}`,
      role: m.role,
      content: typeof m.content === 'string' ? m.content : '',
      timestamp: typeof m.timestamp === 'number' ? m.timestamp : Date.now(),
      provider: m.provider,
      model: m.model,
      authBadge: m.authBadge,
      thinking: m.thinking,
      error: m.error,
      ttftMs: m.ttftMs,
      durationMs: m.durationMs,
      outputTokens: m.outputTokens,
      attachments: Array.isArray(m.attachments) && m.attachments.length > 0 ? m.attachments : undefined,
    })
  );

  const serialized = JSON.stringify(cleanMessages).slice(0, 440000);
  return {
    id: String(thread.id || `chat_${Date.now()}`),
    ownerId: String(ownerId),
    title: String(thread.title || 'New Chat').slice(0, 200),
    provider: String(thread.provider || 'gemini'),
    model: String(thread.model || 'gemini-helium'),
    systemPrompt: String(thread.systemPrompt || '').slice(0, 8000),
    messagesJson: serialized,
    updatedAt: new Date(thread.updatedAt || Date.now()).toISOString(),
  };
}

export const CHAT_STICK_BOTTOM_THRESHOLD_PX = 120;

export interface ChatScrollMetrics {
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
}

export function computeDistanceFromBottom(metrics: ChatScrollMetrics): number {
  const height = Number.isFinite(metrics.scrollHeight) ? metrics.scrollHeight : 0;
  const top = Number.isFinite(metrics.scrollTop) ? metrics.scrollTop : 0;
  const client = Number.isFinite(metrics.clientHeight) ? metrics.clientHeight : 0;
  return Math.max(0, height - top - client);
}

/**
 * Returns true when the scroll container is within thresholdPx (default 120px) of the bottom.
 */
export function computeShouldStickToBottom(
  metrics: ChatScrollMetrics,
  thresholdPx = CHAT_STICK_BOTTOM_THRESHOLD_PX
): boolean {
  return computeDistanceFromBottom(metrics) < thresholdPx;
}

export type ChatScrollEvent =
  | { type: 'tab_mount' }
  | { type: 'thread_switch' }
  | { type: 'initial_messages_load' }
  | { type: 'send' }
  | { type: 'jump_to_latest' }
  | { type: 'user_scroll'; metrics: ChatScrollMetrics; thresholdPx?: number }
  | { type: 'streaming_update' };

export function computeChatScrollDecision(
  currentStickToBottom: boolean,
  event: ChatScrollEvent
): { stickToBottom: boolean; jumpToBottom: boolean } {
  switch (event.type) {
    case 'tab_mount':
    case 'thread_switch':
    case 'initial_messages_load':
    case 'send':
    case 'jump_to_latest':
      return { stickToBottom: true, jumpToBottom: true };
    case 'user_scroll':
      return {
        stickToBottom: computeShouldStickToBottom(event.metrics, event.thresholdPx),
        jumpToBottom: false,
      };
    case 'streaming_update':
      return {
        stickToBottom: currentStickToBottom,
        jumpToBottom: currentStickToBottom,
      };
  }
}

