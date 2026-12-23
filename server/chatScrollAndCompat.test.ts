import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHAT_STICK_BOTTOM_THRESHOLD_PX,
  computeChatScrollDecision,
  computeShouldStickToBottom,
} from '../src/lib/chatState.js';
import {
  isVisionCapableModel,
  sanitizeChatHistoryForApi,
  serializeOpenAiCompatMessages,
  TEXT_ONLY_IMAGE_PLACEHOLDER,
} from '../src/lib/openAiCompat.js';
import { ChatMessage } from '../src/shared/types.js';

test('OpenAI-compat serializer drops error-only/empty assistant turns and never emits content: null (Ollama fix)', () => {
  const history: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'hello', timestamp: 1 },
    { id: 'a_err', role: 'assistant', content: '', error: 'HTTP 400 DEGRADED function cannot be invoked', timestamp: 2 },
    { id: 'a_empty', role: 'assistant', content: '   ', timestamp: 3 },
    { id: 'a_ok', role: 'assistant', content: 'Hello there!', timestamp: 4 },
    { id: 'u2', role: 'user', content: 'second turn', timestamp: 5 },
  ];

  const sanitized = sanitizeChatHistoryForApi(history);
  assert.equal(sanitized.length, 3);
  assert.deepEqual(sanitized.map((m) => m.role), ['user', 'assistant', 'user']);

  const serialized = serializeOpenAiCompatMessages(history, {
    systemInstruction: 'Be concise.',
    providerId: 'ollama',
    model: 'qwen2.5-coder:7b',
  });

  assert.equal(serialized.length, 4);
  assert.equal(serialized[0].role, 'system');
  for (const msg of serialized) {
    assert.notEqual(msg.content, null, 'content must never be null for Ollama');
    assert.notEqual(msg.content, undefined, 'content must never be undefined');
  }

  // Tool-call assistant turn with empty content also emits "" (never null)
  const withToolCall = serializeOpenAiCompatMessages(
    [
      {
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'tc1', name: 'read_file', arguments: { path: 'a.ts' } }],
      },
    ],
    { providerId: 'ollama', model: 'llama3.2:3b' }
  );
  assert.equal(withToolCall.length, 1);
  assert.equal(withToolCall[0].content, '');
  assert.ok(Array.isArray(withToolCall[0].tool_calls));
});

test('OpenAI-compat serializer replaces older image attachments with text placeholder on text-only/Ollama models', () => {
  assert.equal(isVisionCapableModel('qwen2.5-coder:7b', 'ollama'), false);
  assert.equal(isVisionCapableModel('llava:13b', 'ollama'), true);
  assert.equal(isVisionCapableModel('gpt-4o', 'openai'), true);

  const imgAttachment = {
    name: 'screenshot.png',
    mimeType: 'image/png',
    base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    size: 120,
  };

  // Text-only Ollama model -> string with placeholder, no image_url array item
  const textOnly = serializeOpenAiCompatMessages(
    [{ role: 'user', content: 'Look at this earlier screenshot', attachments: [imgAttachment] }],
    { providerId: 'ollama', model: 'qwen2.5-coder:7b' }
  );
  assert.equal(textOnly.length, 1);
  assert.equal(typeof textOnly[0].content, 'string');
  assert.ok(String(textOnly[0].content).includes(TEXT_ONLY_IMAGE_PLACEHOLDER));
  assert.ok(String(textOnly[0].content).includes('Look at this earlier screenshot'));

  // Vision-capable model -> multimodal array preserved
  const vision = serializeOpenAiCompatMessages(
    [{ role: 'user', content: 'What is in this image?', attachments: [imgAttachment] }],
    { providerId: 'ollama', model: 'llava:13b' }
  );
  assert.equal(Array.isArray(vision[0].content), true);
  const parts = vision[0].content as Array<{ type: string }>;
  assert.equal(parts[0].type, 'text');
  assert.equal(parts[1].type, 'image_url');
});

test('stickToBottom scroll decision auto-scrolls on open/switch/send, disengages >120px up, and re-engages on Jump to latest', () => {
  assert.equal(CHAT_STICK_BOTTOM_THRESHOLD_PX, 120);

  // Near bottom (< 120px) stays stuck
  assert.equal(computeShouldStickToBottom({ scrollHeight: 2000, scrollTop: 1400, clientHeight: 500 }), true);
  // Exactly 120px above bottom disengages
  assert.equal(computeShouldStickToBottom({ scrollHeight: 2000, scrollTop: 1380, clientHeight: 500 }), false);

  // Tab mount, thread switch, initial Firestore load, and Send all force stick + jump
  for (const type of ['tab_mount', 'thread_switch', 'initial_messages_load', 'send'] as const) {
    const d = computeChatScrollDecision(false, { type });
    assert.equal(d.stickToBottom, true);
    assert.equal(d.jumpToBottom, true);
  }

  // Scrolling >120px up disengages auto-follow during streaming
  const scrolledUp = computeChatScrollDecision(true, {
    type: 'user_scroll',
    metrics: { scrollHeight: 3000, scrollTop: 1200, clientHeight: 600 },
  });
  assert.equal(scrolledUp.stickToBottom, false);
  assert.equal(scrolledUp.jumpToBottom, false);

  const duringStreamWhileUp = computeChatScrollDecision(scrolledUp.stickToBottom, {
    type: 'streaming_update',
  });
  assert.equal(duringStreamWhileUp.jumpToBottom, false);

  // Clicking "Jump to latest" re-engages and jumps immediately
  const jumped = computeChatScrollDecision(false, { type: 'jump_to_latest' });
  assert.equal(jumped.stickToBottom, true);
  assert.equal(jumped.jumpToBottom, true);

  const duringStreamAfterJump = computeChatScrollDecision(jumped.stickToBottom, {
    type: 'streaming_update',
  });
  assert.equal(duringStreamAfterJump.jumpToBottom, true);
});
