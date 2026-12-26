import { createTwoFilesPatch } from 'diff';
import {
  ContextBreakdown,
  PermissionMode,
  TerminalEntry,
  ToolDefinition,
} from '../shared/types';
import {
  evaluatePermission,
  isDestructiveShellCommand,
  matchesClaudePermissionRule,
  normalizeLegacyPermissionMode,
} from './permissions';

export const AGENT_TOOLS: ToolDefinition[] = [
  {
    name: 'Read',
    description: 'Read the full text contents of a file in the active workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path, e.g. app.js' },
      },
      required: ['path'],
    },
  },
  {
    name: 'Write',
    description: 'Create or completely overwrite a file in the active workspace.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path' },
        content: { type: 'string', description: 'Complete file content' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'Edit',
    description: 'Replace an exact substring inside an existing file with new text.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Workspace-relative file path' },
        old_string: { type: 'string', description: 'Exact existing text to replace' },
        new_string: { type: 'string', description: 'Replacement text' },
      },
      required: ['path', 'old_string', 'new_string'],
    },
  },
  {
    name: 'Glob',
    description: 'List workspace files matching a simple glob pattern (e.g. *.js or src/*).',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob pattern, default *' },
      },
    },
  },
  {
    name: 'Grep',
    description: 'Search workspace file contents with a regex or substring.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Search regex or text' },
        path: { type: 'string', description: 'Optional file or directory filter' },
      },
      required: ['pattern'],
    },
  },
  {
    name: 'Bash',
    description: 'Run a shell command in the workspace (virtual sandbox or Local Companion Bridge PowerShell/Bash).',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to execute' },
      },
      required: ['command'],
    },
  },
  {
    name: 'WebFetch',
    description: 'Fetch readable text from a public HTTP/HTTPS URL.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'Public http/https URL' },
      },
      required: ['url'],
    },
  },
  {
    name: 'TodoWrite',
    description: 'Update the live session task checklist shown in the Plan & Tasks inspector.',
    parameters: {
      type: 'object',
      properties: {
        todos: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              content: { type: 'string' },
              status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
            },
            required: ['content', 'status'],
          },
        },
      },
      required: ['todos'],
    },
  },
  {
    name: 'AskUserQuestion',
    description: 'Pause execution and present an interactive multiple-choice question to the user.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Short question to ask the user' },
        options: {
          type: 'array',
          items: { type: 'string' },
          description: '2-4 short selectable choices',
        },
      },
      required: ['question', 'options'],
    },
  },
  {
    name: 'Agent',
    description: 'Delegate a focused read-only analysis subtask and report findings back.',
    parameters: {
      type: 'object',
      properties: {
        task: { type: 'string', description: 'Focused subtask description' },
        agent: { type: 'string', description: 'Optional subagent name from .claude/agents (e.g. "reviewer")' },
      },
      required: ['task'],
    },
  },
  {
    name: 'ActivateSkill',
    description: 'Dynamically load the full instructions and companion resource list for an enabled Claude Code or Hermes skill by name or slug.',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Skill name or slug from the compact skill catalog' },
        reason: { type: 'string', description: 'Brief reason why this skill is relevant to the current task' },
      },
      required: ['name'],
    },
  },
  {
    name: 'ReadSkillResource',
    description: 'Read a companion reference, script, or asset text file relative to an activated skill directory (approved roots only).',
    parameters: {
      type: 'object',
      properties: {
        skill: { type: 'string', description: 'Activated skill name or slug' },
        resource: { type: 'string', description: 'Relative path inside the skill directory (e.g. scripts/render.py or references/guide.md)' },
      },
      required: ['skill', 'resource'],
    },
  },
];

export const READ_ONLY_TOOLS = new Set([
  'Read',
  'Glob',
  'Grep',
  'WebFetch',
  'TodoWrite',
  'AskUserQuestion',
  'Agent',
  'ActivateSkill',
  'ReadSkillResource',
]);

export function isMutatingTool(toolName: string): boolean {
  return toolName === 'Write' || toolName === 'Edit' || toolName === 'Bash' || toolName.startsWith('mcp__');
}

export function isDestructiveCommand(cmd: string): boolean {
  return isDestructiveShellCommand(cmd);
}

export function matchesPermissionRule(
  rule: string,
  toolName: string,
  args: Record<string, unknown>
): boolean {
  return matchesClaudePermissionRule(rule, toolName, args);
}

export function requiresApproval(
  toolName: string,
  args: Record<string, unknown>,
  mode: PermissionMode | 'ask',
  allowRules: string[],
  denyRules: string[],
  sessionAllowedTools: Set<string>,
  askRules: string[] = []
): 'allow' | 'deny' | 'ask' {
  return evaluatePermission({
    toolName,
    args,
    mode: normalizeLegacyPermissionMode(mode),
    allowRules,
    askRules,
    denyRules,
    sessionAllowedTools,
  }).decision;
}

export function buildUnifiedDiff(path: string, oldText: string, newText: string): string {
  return createTwoFilesPatch(path, path, oldText, newText, 'before', 'after', { context: 3 });
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(text.length / 4);
}

export function calculateContextBreakdown(
  systemPrompt: string,
  memoryContent: string,
  entries: TerminalEntry[],
  maxTokens = 128000
): ContextBreakdown {
  const systemTokens = estimateTokens(systemPrompt);
  const memoryTokens = estimateTokens(memoryContent);
  let messageTokens = 0;
  let toolTokens = 0;
  for (const e of entries) {
    if (e.kind === 'tool') {
      toolTokens += estimateTokens(JSON.stringify(e.tool?.args || {})) + estimateTokens(e.tool?.output || '');
    } else if (e.kind === 'user' || e.kind === 'assistant' || e.kind === 'plan') {
      messageTokens += estimateTokens(e.content);
    }
  }
  const totalTokens = systemTokens + memoryTokens + messageTokens + toolTokens;
  return {
    systemTokens,
    memoryTokens,
    messageTokens,
    toolTokens,
    totalTokens,
    maxTokens,
    percent: Math.min(100, Math.round((totalTokens / Math.max(1, maxTokens)) * 100)),
  };
}

export interface SlashCommandDef {
  command: string;
  argsHint?: string;
  description: string;
  group: 'Core' | 'Session' | 'Review' | 'Config';
}

export const SLASH_COMMANDS: SlashCommandDef[] = [
  { command: '/help', description: 'Grouped reference of commands, prefixes, and shortcuts', group: 'Core' },
  { command: '/init', description: 'Inspect workspace files and generate CLAUDE.md', group: 'Core' },
  { command: '/memory', description: 'Open CLAUDE.md in the Code Editor', group: 'Core' },
  { command: '/plan', argsHint: '[task]', description: 'Switch to Plan mode and draft an approval plan', group: 'Core' },
  { command: '/model', argsHint: '[provider:model]', description: 'Switch active provider or model', group: 'Config' },
  { command: '/effort', argsHint: '[minimal|low|medium|high|max|ultra]', description: 'Adjust reasoning/thinking effort level (ultra = native max + orchestration rigor)', group: 'Config' },
  { command: '/permissions', description: 'Manage allow/deny rules (e.g. Bash(npm run *))', group: 'Config' },
  { command: '/mcp', description: 'Manage MCP server definitions', group: 'Config' },
  { command: '/context', description: 'Show token breakdown across prompt, memory, and tools', group: 'Session' },
  { command: '/compact', argsHint: '[focus]', description: 'Summarize session history to reclaim context window', group: 'Session' },
  { command: '/autocompact', argsHint: '[auto|tokens]', description: 'Set auto-compaction threshold', group: 'Session' },
  { command: '/clear', argsHint: '[label]', description: 'Snapshot session to history and start fresh', group: 'Session' },
  { command: '/resume', description: 'Resume an earlier session snapshot', group: 'Session' },
  { command: '/branch', description: 'Fork current session from this point', group: 'Session' },
  { command: '/fork', description: 'Alias for /branch', group: 'Session' },
  { command: '/goal', argsHint: '[condition|clear]', description: 'Set or clear a persistent goal banner', group: 'Session' },
  { command: '/btw', argsHint: '[question]', description: 'Side question without polluting main history', group: 'Session' },
  { command: '/diff', description: 'Open full session diff in the Diff Viewer', group: 'Review' },
  { command: '/review', description: 'Audit current diff for bugs and regressions', group: 'Review' },
  { command: '/code-review', description: 'Alias for /review', group: 'Review' },
  { command: '/security-review', description: 'Audit diff for secrets, XSS, injection, and SSRF', group: 'Review' },
  { command: '/tasks', description: 'Show active checklist and subagent steps', group: 'Review' },
  { command: '/cost', description: 'Display session token and estimated cost breakdown', group: 'Review' },
  { command: '/export', description: 'Download session transcript as Markdown', group: 'Review' },
];

export function fuzzyFilterFiles(files: string[], query: string): string[] {
  const q = query.trim().toLowerCase();
  if (!q) return files.slice(0, 10);
  return files
    .filter((f) => f.toLowerCase().includes(q))
    .sort((a, b) => {
      const aStarts = a.toLowerCase().split('/').pop()?.startsWith(q) ? 0 : 1;
      const bStarts = b.toLowerCase().split('/').pop()?.startsWith(q) ? 0 : 1;
      return aStarts - bStarts || a.length - b.length;
    })
    .slice(0, 10);
}

export function extractTemplateVariables(body: string): string[] {
  const seen = new Set<string>();
  const matches = body.matchAll(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g);
  for (const m of matches) seen.add(m[1]);
  return Array.from(seen);
}

export function interpolateTemplate(body: string, values: Record<string, string>): string {
  return body.replace(/\{\{\s*([a-zA-Z0-9_.-]+)\s*\}\}/g, (match, key: string) => {
    const val = values[key];
    return val !== undefined && val.trim() !== '' ? val : match;
  });
}

export function estimateCostUsd(
  provider: string,
  inputTokens: number,
  outputTokens: number
): { label: string; amount: number; isFree: boolean } {
  if (provider === 'ollama') {
    return { label: '$0.00 Free', amount: 0, isFree: true };
  }
  if (provider === 'freellmapi') {
    // FreeLLMAPI Auto Router delegates to backend gateway providers whose pricing cannot be guaranteed $0 by TriCode.
    return { label: 'Gateway-dependent', amount: 0, isFree: false };
  }
  const rate =
    provider === 'claude'
      ? { in: 3.0, out: 15.0 }
      : provider === 'openai'
      ? { in: 0.4, out: 1.6 }
      : { in: 0.15, out: 0.6 };
  const amount = (inputTokens * rate.in + outputTokens * rate.out) / 1_000_000;
  return {
    label: `$${amount < 0.01 ? amount.toFixed(4) : amount.toFixed(3)}`,
    amount,
    isFree: false,
  };
}
