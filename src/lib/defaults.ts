import {
  BridgeConfig,
  PromptTemplate,
  ProviderConfig,
  WorkspaceProject,
} from '../shared/types';

export const DEFAULT_PROVIDERS: ProviderConfig[] = [
  {
    id: 'router',
    label: 'AI Router · Auto',
    enabled: true,
    protocol: 'openai',
    baseUrl: 'router://auto',
    apiKey: '',
    defaultModel: 'auto',
    models: ['auto', 'gemini', 'nvidia', 'kilo', 'openrouter', 'groq', 'cohere', 'cloudflare', 'zai', 'mistral', 'siliconflow', 'custom'],
    modelsSynced: true,
    transport: 'proxy',
    authMode: 'built-in',
    freeTier: true,
    requiresKey: false,
    serverConfigured: false,
    presetTag: 'Multi-Provider Failover',
  },
  {
    id: 'gemini',
    label: 'Gemini (Google AI)',
    enabled: true,
    protocol: 'gemini-interactions',
    baseUrl: 'https://generativelanguage.googleapis.com',
    apiKey: '',
    defaultModel: 'gemini-helium',
    models: ['gemini-helium', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
    modelsSynced: false,
    transport: 'proxy',
    authMode: 'gemini-byok',
    freeTier: true,
    requiresKey: true,
    serverConfigured: false,
    presetTag: 'Free Tier BYOK',
  },
  {
    id: 'claude',
    label: 'Claude (Anthropic)',
    enabled: true,
    protocol: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    apiKey: '',
    defaultModel: 'claude-free-web',
    models: [],
    modelsSynced: false,
    transport: 'bridge',
    authMode: 'free-web',
    claudeConfigDir: '',
    tryClaudePrefill: false,
    freeTier: true,
    requiresKey: false,
    presetTag: 'Free Web / CLI / API Key',
  },
  {
    id: 'openai',
    label: 'GPT / OpenAI-Compatible',
    enabled: true,
    protocol: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    defaultModel: 'chatgpt-free-web',
    models: [],
    modelsSynced: false,
    transport: 'proxy',
    authMode: 'free-web',
    pkce: {
      clientId: '',
      issuer: 'https://auth.openai.com',
      callbackPort: 1455,
      extAgentHostId: '',
      scopes: 'openid profile email offline_access',
      connected: false,
    },
    freeTier: true,
    requiresKey: false,
    presetTag: 'Free Web / PKCE / API Key',
  },
  {
    id: 'freellmapi',
    label: 'FreeLLMAPI',
    enabled: true,
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:31415',
    apiKey: '',
    defaultModel: 'auto',
    models: ['auto'],
    modelsSynced: false,
    transport: 'bridge',
    authMode: 'freellmapi',
    freeTier: true,
    requiresKey: false,
    presetTag: 'Desktop App (31415)',
    privacyWarning:
      'FreeLLMAPI forwards prompts and code to third-party free-tier providers for personal experimentation only. Do not paste secrets, credentials, or private client code.',
  },
  {
    id: 'ollama',
    label: 'Ollama (Local)',
    enabled: true,
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    apiKey: '',
    defaultModel: '',
    models: [],
    modelsSynced: false,
    transport: 'bridge',
    authMode: 'ollama',
    freeTier: true,
    requiresKey: false,
    presetTag: 'Local Models (11434)',
  },
];

export const FREELLMAPI_PRESETS = [
  { label: 'Desktop App (Default)', url: 'http://127.0.0.1:31415', note: 'Confirmed FreeLLMAPI Desktop port' },
  { label: 'Self-hosted Server', url: 'http://localhost:3001', note: 'Secondary Docker / Node server port' },
  { label: 'Tunnel / HTTPS', url: 'https://your-tunnel.trycloudflare.com', note: 'Cloudflare Tunnel or ngrok URL' },
];

export const OPENAI_PRESETS = [
  { label: 'OpenAI', url: 'https://api.openai.com/v1', model: '' },
  { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1', model: '' },
  { label: 'Groq', url: 'https://api.groq.com/openai/v1', model: '' },
  { label: 'DeepSeek', url: 'https://api.deepseek.com/v1', model: '' },
  { label: 'NVIDIA NIM', url: 'https://integrate.api.nvidia.com/v1', model: '' },
];

export const DEFAULT_BRIDGE_CONFIG: BridgeConfig = {
  enabled: false,
  url: 'http://127.0.0.1:4321',
  token: '',
  cwd: '',
  connected: false,
};

export const SEEDED_PROMPTS: PromptTemplate[] = [
  {
    id: 'prompt-debug-root-cause',
    title: 'Bug Root-Cause Debugger',
    category: 'Debugging',
    version: 1,
    updatedAt: Date.now() - 86400000 * 4,
    body: `Analyze the following bug in {{language}} code and pinpoint the exact root cause before proposing a minimal patch.

Error / Symptom:
{{error_message}}

Relevant code:
\`\`\`{{language}}
{{code_snippet}}
\`\`\`

Respond with:
1. Root cause (2-3 sentences max)
2. Minimal unified diff fix
3. One regression test to prevent recurrence`,
  },
  {
    id: 'prompt-refactor-diff',
    title: 'Refactor & Diff Plan',
    category: 'Refactoring',
    version: 1,
    updatedAt: Date.now() - 86400000 * 3,
    body: `Plan a safe, incremental refactor for {{target_module}} with goal: {{goal}}.

Constraints:
- Preserve public API contracts and existing behavior
- Avoid unrelated formatting churn
- Highlight any risky edge cases

Provide a numbered plan followed by the exact file edits.`,
  },
  {
    id: 'prompt-arch-compare',
    title: 'Architecture Comparison',
    category: 'Architecture',
    version: 1,
    updatedAt: Date.now() - 86400000 * 2,
    body: `Compare {{option_a}} vs {{option_b}} for building {{system_description}} at scale ({{scale_target}}).

Output a concise comparison table covering:
- Operational complexity
- Latency / performance profile
- Cost trajectory
- Failure modes & migration path

Conclude with a clear recommendation and the single biggest tradeoff.`,
  },
  {
    id: 'prompt-system-crafter',
    title: 'System Prompt Crafter',
    category: 'Prompting',
    version: 1,
    updatedAt: Date.now() - 86400000,
    body: `Write a crisp, high-signal system prompt for an AI coding assistant specializing in {{domain}}.

Requirements:
- Tone: {{tone}}
- Strict output format: {{output_format}}
- Include explicit anti-patterns to avoid and a concise verification checklist.`,
  },
  {
    id: 'prompt-security-audit',
    title: 'Code Security Audit',
    category: 'Security',
    version: 1,
    updatedAt: Date.now(),
    body: `Audit the following {{language}} code for concrete security risks (injection, XSS, path traversal, SSRF, auth bypass, secret leakage).

\`\`\`{{language}}
{{code_snippet}}
\`\`\`

For each verified issue, provide:
- Severity (High / Medium / Low)
- Exact line or expression
- Hardened replacement code`,
  },
];

export const DEFAULT_WORKSPACE: WorkspaceProject = {
  id: 'ws-starter-app',
  name: 'tricode-demo-app',
  description: 'Interactive web utility sandbox with live HTML/JS preview and virtual Git.',
  updatedAt: Date.now(),
  gitStaged: [],
  gitCommits: [
    {
      hash: 'a1b2c3d',
      message: 'Initial starter workspace',
      timestamp: Date.now() - 3600000,
      snapshot: {},
    },
  ],
  files: {
    'CLAUDE.md': `# Project Memory — tricode-demo-app

## Conventions
- Keep JavaScript modules small, zero-dependency, and ES2022 compliant.
- Use clean dark UI surfaces (#09090b canvas, #141418 cards, #10b981 accent).
- Always run \`node app.js\` or inspect Live Preview after making edits.

## Key Files
- \`index.html\` — Entry page rendered by the Live Preview tab
- \`styles.css\` — Minimal dark styling
- \`app.js\` — Interactive task timer & focus counter logic
- \`utils.js\` — Pure formatting & validation helpers
- \`package.json\` — Project metadata
`,
    'package.json': `{
  "name": "tricode-demo-app",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "scripts": {
    "start": "node app.js",
    "test": "node utils.js"
  }
}
`,
    'index.html': `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Focus Timer Demo</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
  <main class="shell">
    <h1>Focus Timer</h1>
    <p class="subtitle">Built inside TriCode Studio Virtual Workspace</p>
    <div id="display" class="timer">25:00</div>
    <div class="controls">
      <button id="toggle">Start</button>
      <button id="reset" class="ghost">Reset</button>
    </div>
    <ul id="log" class="log"></ul>
  </main>
  <script type="module" src="app.js"></script>
</body>
</html>
`,
    'styles.css': `body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  background: #09090b;
  color: #f4f4f5;
  font-family: system-ui, -apple-system, sans-serif;
}
.shell {
  width: min(380px, 90vw);
  padding: 28px;
  border: 1px solid #27272a;
  border-radius: 10px;
  background: #121216;
  text-align: center;
}
h1 { margin: 0 0 6px; font-size: 1.25rem; }
.subtitle { margin: 0 0 22px; color: #a1a1aa; font-size: 0.85rem; }
.timer {
  font-family: ui-monospace, monospace;
  font-size: 3rem;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: #34d399;
  margin-bottom: 20px;
}
.controls { display: flex; justify-content: center; gap: 10px; }
button {
  padding: 9px 18px;
  border-radius: 6px;
  border: 1px solid #10b981;
  background: #10b981;
  color: #052e16;
  font-weight: 600;
  cursor: pointer;
}
button.ghost {
  background: transparent;
  color: #d4d4d8;
  border-color: #3f3f46;
}
.log {
  list-style: none;
  padding: 0;
  margin: 18px 0 0;
  text-align: left;
  font-size: 0.78rem;
  color: #a1a1aa;
  font-family: ui-monospace, monospace;
}
`,
    'utils.js': `export function formatSeconds(totalSeconds) {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = String(Math.floor(safe / 60)).padStart(2, '0');
  const secs = String(safe % 60).padStart(2, '0');
  return mins + ':' + secs;
}

export function clampDuration(minutes) {
  return Math.min(120, Math.max(1, Number(minutes) || 25));
}

if (typeof window === 'undefined') {
  console.log('formatSeconds(1500) =>', formatSeconds(1500));
  console.log('formatSeconds(65) =>', formatSeconds(65));
}
`,
    'app.js': `import { formatSeconds } from './utils.js';

let remaining = 25 * 60;
let timerId = null;

if (typeof document !== 'undefined') {
  const display = document.getElementById('display');
  const toggleBtn = document.getElementById('toggle');
  const resetBtn = document.getElementById('reset');
  const log = document.getElementById('log');

  const render = () => {
    if (display) display.textContent = formatSeconds(remaining);
  };

  toggleBtn?.addEventListener('click', () => {
    if (timerId) {
      clearInterval(timerId);
      timerId = null;
      toggleBtn.textContent = 'Start';
      return;
    }
    toggleBtn.textContent = 'Pause';
    timerId = setInterval(() => {
      if (remaining > 0) {
        remaining -= 1;
        render();
      } else {
        clearInterval(timerId);
        timerId = null;
        toggleBtn.textContent = 'Start';
        const li = document.createElement('li');
        li.textContent = 'Session complete at ' + new Date().toLocaleTimeString();
        log?.prepend(li);
      }
    }, 1000);
  });

  resetBtn?.addEventListener('click', () => {
    if (timerId) clearInterval(timerId);
    timerId = null;
    remaining = 25 * 60;
    if (toggleBtn) toggleBtn.textContent = 'Start';
    render();
  });

  render();
} else {
  console.log('Focus Timer initialized:', formatSeconds(remaining));
}
`,
  },
};

export function inferLanguage(filePath: string): string {
  const ext = filePath.split('.').pop()?.toLowerCase() || '';
  switch (ext) {
    case 'ts':
    case 'tsx':
      return 'typescript';
    case 'js':
    case 'jsx':
    case 'mjs':
    case 'cjs':
      return 'javascript';
    case 'json':
      return 'json';
    case 'html':
      return 'html';
    case 'css':
      return 'css';
    case 'md':
      return 'markdown';
    case 'py':
      return 'python';
    case 'go':
      return 'go';
    case 'rs':
      return 'rust';
    case 'sh':
    case 'bash':
      return 'bash';
    default:
      return 'text';
  }
}

export function buildPreviewHtml(files: Record<string, string>): string {
  let html = files['index.html'] || '<!doctype html><html><body style="background:#09090b;color:#f4f4f5;font-family:sans-serif;padding:24px;">No index.html in workspace.</body></html>';
  // Inline local CSS references
  html = html.replace(/<link[^>]+href=["']\.?\/?([^"']+\.css)["'][^>]*>/gi, (_, href: string) => {
    const css = files[href] ?? files[href.replace(/^\.\//, '')];
    return css !== undefined ? `<style>\n${css}\n</style>` : '';
  });
  // Inline local JS module scripts cleanly (rewriting simple relative imports if possible)
  html = html.replace(/<script[^>]+src=["']\.?\/?([^"']+\.js)["'][^>]*><\/script>/gi, (_, src: string) => {
    let js = files[src] ?? files[src.replace(/^\.\//, '')];
    if (js === undefined) return '';
    // Inline simple relative ES module imports from virtual files
    js = js.replace(/import\s+\{([^}]+)\}\s+from\s+["']\.\/([^"']+)["'];?/g, (__, _names: string, modPath: string) => {
      const modCode = files[modPath] || '';
      return modCode.replace(/export\s+/g, '');
    });
    js = js.replace(/export\s+/g, '');
    return `<script>\n${js}\n</script>`;
  });
  return html;
}
