import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractFallbackToolCalls,
  normalizeBaseUrl,
  redactErrorMessage,
  repairAndParseJson,
  validateEndpointUrl,
} from './utils';

test('normalizeBaseUrl handles Anthropic bare origin and OpenAI /v1 suffix', () => {
  assert.equal(normalizeBaseUrl('https://api.anthropic.com/v1', 'anthropic'), 'https://api.anthropic.com');
  assert.equal(normalizeBaseUrl('http://localhost:3001/v1/messages', 'anthropic'), 'http://localhost:3001');
  assert.equal(normalizeBaseUrl('http://localhost:3001', 'openai'), 'http://localhost:3001/v1');
  assert.equal(normalizeBaseUrl('http://localhost:11434/v1/chat/completions', 'openai'), 'http://localhost:11434/v1');
});

test('validateEndpointUrl blocks metadata IPs and non-http schemes', () => {
  assert.throws(() => validateEndpointUrl('http://169.254.169.254/latest/meta-data', { allowLocal: true }));
  assert.throws(() => validateEndpointUrl('file:///etc/passwd', { allowLocal: true }));
  assert.throws(() => validateEndpointUrl('http://localhost:3001', { allowLocal: false }));
  assert.ok(validateEndpointUrl('http://localhost:3001', { allowLocal: true }));
});

test('repairAndParseJson and fallback XML tool_call parser handle free-model output', () => {
  const repaired = repairAndParseJson('```json\n{"path": "app.js",}\n```');
  assert.equal(repaired.path, 'app.js');

  const extracted = extractFallbackToolCalls(
    'Let me check that.\n<tool_call>{"name":"Read","arguments":{"path":"CLAUDE.md",}}</tool_call>'
  );
  assert.equal(extracted.calls.length, 1);
  assert.equal(extracted.calls[0].name, 'Read');
  assert.equal(extracted.calls[0].arguments.path, 'CLAUDE.md');
});

test('redactErrorMessage strips API keys and Bearer tokens', () => {
  const out = redactErrorMessage('Auth failed for Bearer sk-1234567890abcdefghijklmnop', 'sk-1234567890abcdefghijklmnop');
  assert.ok(!out.includes('sk-1234567890'));
  assert.ok(out.includes('[REDACTED]'));
});
