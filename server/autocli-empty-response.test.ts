import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  buildAutoCliBrainRequestParams,
  buildExecutionReportFromEntries,
  evaluateLoopTransition,
  parseBrainDecision,
  sanitizeStaleAutoCliRuns,
} from '../src/lib/autoCliEngine.js';
import {
  classifyEmptyBrainResponse,
  extractInlineStreamError,
  extractNonStreamingAnthropicPayload,
  extractNonStreamingOpenAiPayload,
  extractTextFromContent,
  shouldStripTemperature,
  type BrainStreamDiagnostics,
} from '../src/lib/streamParsing.js';
import {
  buildSafeProviderParams,
  mapReasoningEffortForProvider,
} from '../src/lib/brain/capabilityAdapters.js';
import { listAllBrainProfiles } from '../src/lib/brain/profileRegistry.js';
import type { BrainConfig } from '../src/lib/brain/types.js';
import { streamOpenAI } from './providers/openai.js';
import { streamAnthropic } from './providers/anthropic.js';
import type { AutoCliRunLog, LLMStreamEvent, TerminalEntry } from '../src/shared/types.js';

function makeBrainConfig(overrides: Partial<BrainConfig> = {}): BrainConfig {
  return {
    selectedProvider: 'freellmapi',
    selectedModel: 'auto',
    behaviorProfileId: 'tricode_hybrid',
    reasoningEffort: 'high',
    autonomyProfile: 'confirm_actions',
    contextStrategy: 'balanced',
    agentCoordinationMode: 'selective_specialists',
    retryBudget: 2,
    verificationDepth: 'standard',
    communicationPreference: 'concise',
    multiModelRoutingEnabled: false,
    authorizedProviders: ['freellmapi', 'gemini', 'router', 'ollama'],
    roleRouting: {},
    updatedAt: Date.now(),
    ...overrides,
  };
}

function makeStreamResponse(
  chunks: string[],
  headers: Record<string, string> = { 'content-type': 'text/event-stream' }
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers });
}

function makeDiag(overrides: Partial<BrainStreamDiagnostics> = {}): BrainStreamDiagnostics {
  return {
    providerId: 'freellmapi',
    model: 'auto',
    sawMeta: true,
    sawDone: true,
    sawText: false,
    sawThinking: false,
    thinkingChars: 0,
    toolCallCount: 0,
    ...overrides,
  };
}

describe('Auto CLI empty-response repair & hardening', () => {
  it('1. builds valid Brain request params without forced temperature', () => {
    const req = buildAutoCliBrainRequestParams({
      brainConfig: makeBrainConfig({ selectedProvider: 'freellmapi', selectedModel: 'auto', reasoningEffort: 'high' }),
      goal: 'Fix failing unit test',
      userPrompt: 'Cycle #1 prompt',
    });
    assert.equal(req.model, 'auto');
    assert.equal(req.temperature, undefined);
    assert.equal(req.messages.length, 1);
    assert.equal(req.messages[0].role, 'user');
    assert.ok(req.systemInstruction.includes('JSON'));

    assert.equal(shouldStripTemperature('gemini', 'gemini-2.5-flash'), true);
    assert.equal(shouldStripTemperature('freellmapi', 'auto'), true);
    assert.equal(shouldStripTemperature('router', 'auto'), true);
    assert.equal(shouldStripTemperature('router', 'openai:auto'), true);
    assert.equal(shouldStripTemperature('openai', 'o3-mini'), true);
    assert.equal(shouldStripTemperature('openai', 'gpt-5'), true);
    assert.equal(shouldStripTemperature('openai', 'codex-mini-latest'), true);
    assert.equal(shouldStripTemperature('openai', 'gpt-4o-mini'), false);

    const safeO3 = buildSafeProviderParams({
      providerId: 'openai',
      model: 'o3-mini',
      requestedEffort: 'high',
      temperature: 0.2,
    });
    assert.equal(safeO3.temperature, undefined);
    const safeAuto = buildSafeProviderParams({
      providerId: 'freellmapi',
      model: 'auto',
      requestedEffort: 'high',
      temperature: 0.2,
    });
    assert.equal(safeAuto.temperature, undefined);
  });

  it('2. parses successful Brain JSON decision cleanly', () => {
    const res = parseBrainDecision(
      JSON.stringify({
        status: 'CONTINUE',
        summary: 'Inspecting project tests',
        issues_found: ['Empty SSE frame dropped'],
        next_prompt: 'Run npm test and report results.',
        verification_hint: 'All tests pass',
      })
    );
    assert.equal(res.ok, true);
    assert.equal(res.decision?.status, 'CONTINUE');
    assert.equal(res.decision?.next_prompt, 'Run npm test and report results.');
  });

  it('3. streamOpenAI flushes trailing SSE frame missing final newline', async () => {
    const events: LLMStreamEvent[] = [];
    const payload = JSON.stringify({
      status: 'DONE',
      summary: 'Final chunk flushed',
      issues_found: [],
      next_prompt: '',
    });
    const fakeFetch: typeof fetch = async () =>
      makeStreamResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: payload } }] })}`,
      ]);

    const res = await streamOpenAI(
      {
        provider: 'freellmapi',
        protocol: 'openai',
        baseUrl: 'http://127.0.0.1:31415/v1',
        model: 'auto',
        messages: [{ role: 'user', content: 'hi' }],
      },
      (ev) => events.push(ev),
      new AbortController().signal,
      { allowLocal: true, fetchImpl: fakeFetch }
    );

    assert.equal(res.outputText, payload);
    assert.equal(parseBrainDecision(res.outputText).ok, true);
    assert.ok(events.some((e) => e.type === 'text' && e.delta === payload));
  });

  it('4. handles structured content arrays and non-streaming JSON payloads', async () => {
    assert.equal(
      extractTextFromContent([
        { type: 'thinking', text: 'internal' },
        { type: 'text', text: '{"status":"DONE",' },
        { type: 'text', text: '"summary":"ok"}' },
      ]),
      '{"status":"DONE","summary":"ok"}'
    );

    const oaiJson = extractNonStreamingOpenAiPayload({
      choices: [
        {
          finish_reason: 'stop',
          message: {
            content: [{ type: 'text', text: 'Hello from JSON body' }],
            reasoning_content: 'Thought first',
          },
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5 },
    });
    assert.equal(oaiJson?.text, 'Hello from JSON body');
    assert.equal(oaiJson?.thinking, 'Thought first');
    assert.equal(oaiJson?.finishReason, 'stop');

    const antJson = extractNonStreamingAnthropicPayload({
      content: [
        { type: 'thinking', thinking: 'hmm' },
        { type: 'text', text: 'Anthropic JSON reply' },
        { type: 'tool_use', id: 'tu_1', name: 'Read', input: { path: 'README.md' } },
      ],
      stop_reason: 'tool_use',
      usage: { input_tokens: 12, output_tokens: 8 },
    });
    assert.equal(antJson?.text, 'Anthropic JSON reply');
    assert.equal(antJson?.toolCalls.length, 1);
    assert.equal(antJson?.toolCalls[0].name, 'Read');

    const events: LLMStreamEvent[] = [];
    const fakeOaiFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          choices: [{ finish_reason: 'stop', message: { content: 'Non-streaming OpenAI text' } }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    const out = await streamOpenAI(
      {
        provider: 'freellmapi',
        protocol: 'openai',
        baseUrl: 'http://127.0.0.1:31415/v1',
        model: 'auto',
        messages: [{ role: 'user', content: 'hi' }],
      },
      (ev) => events.push(ev),
      new AbortController().signal,
      { allowLocal: true, fetchImpl: fakeOaiFetch }
    );
    assert.equal(out.outputText, 'Non-streaming OpenAI text');
    assert.equal(out.finishReason, 'stop');

    const antEvents: LLMStreamEvent[] = [];
    const fakeAntFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          content: [{ type: 'text', text: 'Non-streaming Anthropic text' }],
          stop_reason: 'end_turn',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    const antOut = await streamAnthropic(
      {
        provider: 'claude',
        protocol: 'anthropic',
        baseUrl: 'https://api.anthropic.com',
        apiKey: 'sk-ant-test-placeholder-0000',
        model: 'claude-sonnet-4-5',
        messages: [{ role: 'user', content: 'hi' }],
      },
      (ev) => antEvents.push(ev),
      new AbortController().signal,
      { fetchImpl: fakeAntFetch }
    );
    assert.equal(antOut.outputText, 'Non-streaming Anthropic text');
    assert.equal(antOut.finishReason, 'end_turn');
  });

  it('5. detects and extracts streamed tool calls cleanly', async () => {
    const events: LLMStreamEvent[] = [];
    const fakeFetch: typeof fetch = async () =>
      makeStreamResponse([
        `data: ${JSON.stringify({
          choices: [{
            delta: {
              tool_calls: [{ index: 0, id: 'call_1', function: { name: 'Read', arguments: '{"path":' } }],
            },
          }],
        })}\n\n`,
        `data: ${JSON.stringify({
          choices: [{
            delta: {
              tool_calls: [{ index: 0, function: { arguments: '"package.json"}' } }],
            },
            finish_reason: 'tool_calls',
          }],
        })}`,
      ]);

    const res = await streamOpenAI(
      {
        provider: 'freellmapi',
        protocol: 'openai',
        baseUrl: 'http://127.0.0.1:31415/v1',
        model: 'auto',
        messages: [{ role: 'user', content: 'read package.json' }],
      },
      (ev) => events.push(ev),
      new AbortController().signal,
      { allowLocal: true, fetchImpl: fakeFetch }
    );
    assert.equal(res.toolCalls.length, 1);
    assert.equal(res.toolCalls[0].name, 'Read');
    assert.deepEqual(res.toolCalls[0].arguments, { path: 'package.json' });
  });

  it('6. serializes tool execution results back into CliExecutionReport', () => {
    const entries: TerminalEntry[] = [
      {
        id: 't1',
        kind: 'tool',
        content: 'Read package.json (47 lines)',
        tool: {
          id: 'tc_1',
          name: 'Read',
          args: { path: 'package.json' },
          status: 'completed',
          output: '47 lines read',
          startedAt: 1000,
        },
        timestamp: 1000,
      },
      {
        id: 't2',
        kind: 'assistant',
        content: 'Inspected package.json successfully.',
        timestamp: 1010,
      },
    ];
    const report = buildExecutionReportFromEntries({
      engine: 'tricode',
      provider: 'freellmapi',
      model: 'auto',
      prompt: 'Inspect package.json',
      cycleNumber: 1,
      entries,
      durationMs: 1200,
    });
    assert.equal(report.cycleNumber, 1);
    assert.ok(report.finalOutput.includes('Inspected package.json'));
    assert.equal(report.toolErrors.length, 0);
  });

  it('7. classifies empty Brain responses with concrete failure categories', () => {
    // Backwards-compatible default without diagnostics
    assert.equal(parseBrainDecision('').error, 'Brain returned an empty response.');

    const empty = classifyEmptyBrainResponse(makeDiag());
    assert.equal(empty.category, 'empty_stream');
    assert.match(empty.message, /no text, reasoning, or tool calls/i);

    const thinkingOnly = classifyEmptyBrainResponse(
      makeDiag({ sawThinking: true, thinkingChars: 420 })
    );
    assert.equal(thinkingOnly.category, 'thinking_only');
    assert.match(thinkingOnly.message, /reasoning \(420 chars\)/i);

    const truncatedThinking = classifyEmptyBrainResponse(
      makeDiag({ sawThinking: true, thinkingChars: 900, finishReason: 'length' })
    );
    assert.equal(truncatedThinking.category, 'truncated_response');
    assert.match(truncatedThinking.message, /truncated/i);

    const toolOnly = classifyEmptyBrainResponse(
      makeDiag({ toolCallCount: 2, finishReason: 'tool_calls' })
    );
    assert.equal(toolOnly.category, 'tool_call_only');
    assert.match(toolOnly.message, /2 tool call/i);

    const interrupted = classifyEmptyBrainResponse(
      makeDiag({ sawMeta: true, sawDone: false })
    );
    assert.equal(interrupted.category, 'interrupted_stream');
    assert.match(interrupted.message, /ended before completion/i);

    const parsed = parseBrainDecision('', makeDiag({ sawThinking: true, thinkingChars: 50 }));
    assert.equal(parsed.ok, false);
    assert.match(parsed.error || '', /reasoning \(50 chars\)/i);
  });

  it('8. handles malformed JSON payloads safely without crashing', () => {
    assert.equal(extractNonStreamingOpenAiPayload(null), null);
    assert.equal(extractNonStreamingOpenAiPayload(['not', 'an', 'object']), null);
    assert.equal(extractNonStreamingAnthropicPayload({ unexpected: true }), null);

    const bad = parseBrainDecision('This is not JSON at all.');
    assert.equal(bad.ok, false);
    assert.match(bad.error || '', /Could not parse structured JSON/i);
  });

  it('9. propagates inline HTTP-200 SSE errors instead of returning empty success', async () => {
    const inline = extractInlineStreamError({
      type: 'error',
      error: { type: 'rate_limit_error', message: 'Quota exceeded', status: 429 },
    });
    assert.equal(inline?.message, 'Quota exceeded');
    assert.equal(inline?.status, 429);

    const fakeOpenAiErr: typeof fetch = async () =>
      makeStreamResponse([
        `data: ${JSON.stringify({ error: { message: 'Upstream backend crashed', code: 502 } })}\n\n`,
      ]);
    await assert.rejects(
      () =>
        streamOpenAI(
          {
            provider: 'freellmapi',
            protocol: 'openai',
            baseUrl: 'http://127.0.0.1:31415/v1',
            model: 'auto',
            messages: [{ role: 'user', content: 'hi' }],
          },
          () => {},
          new AbortController().signal,
          { allowLocal: true, fetchImpl: fakeOpenAiErr }
        ),
      /Upstream backend crashed/i
    );

    const fakeAntErr: typeof fetch = async () =>
      makeStreamResponse([
        `data: ${JSON.stringify({ type: 'error', error: { type: 'overloaded_error', message: 'Service overloaded' } })}\n\n`,
      ]);
    await assert.rejects(
      () =>
        streamAnthropic(
          {
            provider: 'claude',
            protocol: 'anthropic',
            baseUrl: 'https://api.anthropic.com',
            apiKey: 'sk-ant-test-placeholder-0000',
            model: 'claude-sonnet-4-5',
            messages: [{ role: 'user', content: 'hi' }],
          },
          () => {},
          new AbortController().signal,
          { fetchImpl: fakeAntErr }
        ),
      /Service overloaded/i
    );
  });

  it('10. cleans up aborted streams safely', async () => {
    const controller = new AbortController();
    controller.abort();
    const fakeFetch: typeof fetch = async () =>
      makeStreamResponse([`data: ${JSON.stringify({ choices: [{ delta: { content: 'never' } }] })}\n\n`]);
    const res = await streamOpenAI(
      {
        provider: 'freellmapi',
        protocol: 'openai',
        baseUrl: 'http://127.0.0.1:31415/v1',
        model: 'auto',
        messages: [{ role: 'user', content: 'hi' }],
      },
      () => {},
      controller.signal,
      { allowLocal: true, fetchImpl: fakeFetch }
    );
    assert.equal(res.outputText, '');
  });

  it('11. loop transitions pause safely on error and honor stop/max-cycles', () => {
    const firstErr = evaluateLoopTransition({
      mode: 'full-auto',
      currentCycle: 1,
      maxCycles: 5,
      consecutiveErrors: 1,
      pauseRequested: false,
      stopRequested: false,
      fatalError: 'Brain returned empty stream',
    });
    assert.equal(firstErr.nextStatus, 'error');
    assert.equal(firstErr.shouldDispatchCli, false);

    const secondErr = evaluateLoopTransition({
      mode: 'full-auto',
      currentCycle: 2,
      maxCycles: 5,
      consecutiveErrors: 2,
      pauseRequested: false,
      stopRequested: false,
      fatalError: 'Brain returned empty stream',
    });
    assert.equal(secondErr.nextStatus, 'paused');
    assert.equal(secondErr.pauseReason, 'consecutive_errors');
  });

  it('12. recovery preserves cycle history when marking stale active runs interrupted', () => {
    const stale: AutoCliRunLog[] = [
      {
        id: 'run_1',
        workspaceId: 'ws_1',
        workspaceName: 'Test Workspace',
        workspaceSource: 'virtual',
        goal: 'Test recovery',
        brainProvider: 'freellmapi',
        brainModel: 'auto',
        executorEngine: 'tricode',
        executorProvider: 'freellmapi',
        executorModel: 'auto',
        mode: 'full-auto',
        maxCycles: 5,
        status: 'generating_prompt',
        pauseReason: null,
        cycles: [
          {
            cycle: 1,
            phase: 'generating_prompt',
            brainProvider: 'freellmapi',
            brainModel: 'auto',
            generatedPrompt: '',
            startedAt: 1000,
          },
        ],
        createdAt: 1000,
        updatedAt: 2000,
      },
    ];
    const sanitized = sanitizeStaleAutoCliRuns(stale);
    assert.equal(sanitized[0].status, 'interrupted');
    assert.equal(sanitized[0].cycles.length, 1);
    assert.equal(sanitized[0].cycles[0].phase, 'interrupted');
  });

  it('13. normal FreeLLMAPI Auto path sends one single POST /chat/completions with model: "auto" and no forced temperature', async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      calls.push({
        url: String(input),
        body: JSON.parse(String(init?.body || '{}')) as Record<string, unknown>,
      });
      return makeStreamResponse([
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'OK' }, finish_reason: 'stop' }] })}\n\n`,
      ]);
    };
    const res = await streamOpenAI(
      {
        provider: 'freellmapi',
        protocol: 'openai',
        baseUrl: 'http://127.0.0.1:31415/v1',
        model: 'auto',
        temperature: 0.2,
        messages: [{ role: 'user', content: 'ping' }],
      },
      () => {},
      new AbortController().signal,
      { allowLocal: true, fetchImpl: fakeFetch }
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'http://127.0.0.1:31415/v1/chat/completions');
    assert.equal(calls[0].body.model, 'auto');
    assert.equal('temperature' in calls[0].body, false);
    assert.equal(res.outputText, 'OK');
  });

  it('14. preserves all 4 distinct Brain Thinking Styles and Ultra effort mapping', () => {
    const ids = listAllBrainProfiles().map((p) => p.id);
    assert.deepEqual(ids.sort(), [
      'claude_inspired',
      'gemini_inspired',
      'gpt_inspired',
      'tricode_hybrid',
    ]);
    const ultraGemini = mapReasoningEffortForProvider('gemini', 'gemini-2.5-flash', 'ultra');
    assert.equal(ultraGemini.requested, 'ultra');
    assert.notEqual(ultraGemini.sentLevel, 'ultra');
  });
});
