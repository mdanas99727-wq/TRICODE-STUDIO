import { RouterPreset, RouterProviderId } from '../shared/types';

/**
 * Verified Multi-Provider Free-Tier Registry (Dec 2026).
 * Explicitly EXCLUDES retired / non-free-no-card presets (GitHub Models,
 * Hugging Face Inference Providers, Cerebras, SambaNova).
 */
export const ROUTER_PROVIDER_PRESETS: readonly RouterPreset[] = [
  {
    id: 'gemini',
    name: 'Google Gemini (AI Studio)',
    shortName: 'Gemini',
    apiBaseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    proxyHostnames: ['generativelanguage.googleapis.com'],
    signupUrl: 'https://aistudio.google.com/apikey',
    keyPrefixHint: 'AIza...',
    defaultModel: 'gemini-helium',
    suggestedModels: [
      'gemini-helium',
      'gemini-4-hydrogen',
      'gemini-3.5-flash-lite',
      'gemini-3.5-flash',
      'gemini-2.5-pro',
    ],
    limitBadge: 'Free Tier (project quota, resets midnight PT)',
    resetWindow: 'midnight_pt',
    supportsToolsDefault: true,
    useServerProxy: true,
    note: 'Uses native Gemini adapter via x-gemini-api-key header to preserve thoughtSignature for tool calls.',
    forbiddenHint403:
      'Gemini returned 403. Confirm your Google AI Studio key is active and free-tier verification/project access is enabled.',
  },
  {
    id: 'nvidia',
    name: 'NVIDIA NIM',
    shortName: 'NVIDIA NIM',
    apiBaseUrl: 'https://integrate.api.nvidia.com/v1',
    proxyHostnames: ['integrate.api.nvidia.com'],
    signupUrl: 'https://build.nvidia.com',
    keyPrefixHint: 'nvapi-...',
    defaultModel: 'nvidia/nemotron-3.5-super-vl-120b-a12b',
    suggestedModels: [
      'nvidia/nemotron-3.5-super-vl-120b-a12b',
      'qwen/qwen2.5-coder-32b-instruct',
      'deepseek-ai/deepseek-r1',
    ],
    limitBadge: 'Undocumented (~40 RPM reported)',
    privacyBadge: 'Trial endpoint — avoid secrets',
    defaultRpmLimit: 40,
    resetWindow: 'unknown',
    supportsToolsDefault: true,
    useServerProxy: true,
    note: 'Use an nvapi- API key from build.nvidia.com (NOT an NGC personal key).',
    forbiddenHint403:
      'NVIDIA NIM returned 403 Authorization failed. On build.nvidia.com, enable "Public API Endpoints" on your personal org and verify your key starts with nvapi-.',
  },
  {
    id: 'kilo',
    name: 'Kilo Gateway',
    shortName: 'Kilo',
    apiBaseUrl: 'https://ai-gateway.kilo.ai/api/v1',
    proxyHostnames: ['ai-gateway.kilo.ai', 'api.kilo.ai'],
    signupUrl: 'https://kilo.ai',
    defaultModel: 'kilo-auto/free',
    suggestedModels: ['kilo-auto/free'],
    limitBadge: 'Dynamic caps (200 req/hr/IP anon)',
    privacyBadge: 'Auto Free may log prompts — avoid secrets',
    resetWindow: 'unknown',
    supportsToolsDefault: true,
    supportsUnauthenticatedModels: true,
    useServerProxy: true,
    note: 'Supports unauthenticated GET /models catalog sync.',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter',
    shortName: 'OpenRouter',
    apiBaseUrl: 'https://openrouter.ai/api/v1',
    proxyHostnames: ['openrouter.ai'],
    signupUrl: 'https://openrouter.ai/keys',
    keyPrefixHint: 'sk-or-...',
    defaultModel: 'openrouter/free',
    suggestedModels: ['openrouter/free'],
    limitBadge: '20 RPM / 50 RPD (1,000 RPD w/ $10+)',
    privacyBadge: 'Free endpoints may log prompts — avoid secrets',
    defaultRpmLimit: 20,
    defaultRpdLimit: 50,
    resetWindow: '00_00_utc',
    supportsToolsDefault: true,
    supportsUnauthenticatedModels: true,
    useServerProxy: true,
    note: 'Failed attempts count toward daily free quota. Sends safe HTTP-Referer & X-Title headers only.',
  },
  {
    id: 'groq',
    name: 'GroqCloud',
    shortName: 'Groq',
    apiBaseUrl: 'https://api.groq.com/openai/v1',
    proxyHostnames: ['api.groq.com'],
    signupUrl: 'https://console.groq.com/keys',
    keyPrefixHint: 'gsk_...',
    defaultModel: 'openai/gpt-oss-120b',
    suggestedModels: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'qwen/qwen3.8-27b'],
    limitBadge: 'Ref ~10 RPM / 100 RPD / 8K TPM',
    defaultRpmLimit: 10,
    defaultRpdLimit: 100,
    defaultTpmLimit: 8000,
    resetWindow: 'rolling_24h',
    supportsToolsDefault: true,
    useServerProxy: true,
    note: 'Org-level caps vary by model. Live x-ratelimit-remaining-* headers are parsed automatically.',
  },
  {
    id: 'cohere',
    name: 'Cohere (Trial)',
    shortName: 'Cohere',
    apiBaseUrl: 'https://api.cohere.ai/compatibility/v1',
    proxyHostnames: ['api.cohere.ai', 'api.cohere.com'],
    signupUrl: 'https://dashboard.cohere.com/api-keys',
    defaultModel: 'command-a-03-2025',
    suggestedModels: ['command-a-03-2025', 'command-r-plus-08-2024', 'command-r-08-2024'],
    limitBadge: '20 RPM / 1,000 calls per month',
    defaultRpmLimit: 20,
    defaultMonthlyLimit: 1000,
    resetWindow: 'monthly',
    supportsToolsDefault: true,
    useServerProxy: true,
    note: 'Trial API keys reset monthly and use Cohere OpenAI compatibility endpoint.',
  },
  {
    id: 'cloudflare',
    name: 'Cloudflare Workers AI',
    shortName: 'Cloudflare AI',
    apiBaseUrl: 'https://api.cloudflare.com/client/v4/accounts/{account_id}/ai/v1',
    proxyHostnames: ['api.cloudflare.com'],
    signupUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    defaultModel: '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
    suggestedModels: [
      '@cf/meta/llama-3.3-70b-instruct-fp8-fast',
      '@cf/qwen/qwen2.5-coder-32b-instruct',
      '@cf/deepseek-ai/deepseek-r1-distill-qwen-32b',
    ],
    limitBadge: '10,000 Neurons/day (00:00 UTC)',
    resetWindow: '00_00_utc',
    supportsToolsDefault: false,
    requiresAccountId: true,
    useServerProxy: true,
    note: 'Requires your 32-character hex Cloudflare Account ID + API token with Workers AI Read/Write permission.',
  },
  {
    id: 'zai',
    name: 'Z.AI Open Platform',
    shortName: 'Z.AI',
    apiBaseUrl: 'https://api.z.ai/api/paas/v4',
    proxyHostnames: ['api.z.ai'],
    signupUrl: 'https://z.ai',
    defaultModel: 'glm-4.7-flash',
    suggestedModels: ['glm-4.7-flash', 'glm-4.6v-flash'],
    limitBadge: 'Free Flash tier (dynamic concurrency)',
    resetWindow: 'unknown',
    supportsToolsDefault: true,
    useServerProxy: true,
    note: 'Uses api.z.ai/api/paas/v4 (distinct from BigModel open.bigmodel.cn).',
  },
  {
    id: 'mistral',
    name: 'Mistral (La Plateforme)',
    shortName: 'Mistral',
    apiBaseUrl: 'https://api.mistral.ai/v1',
    proxyHostnames: ['api.mistral.ai'],
    signupUrl: 'https://console.mistral.ai/api-keys',
    defaultModel: 'mistral-small-latest',
    suggestedModels: ['mistral-small-latest', 'codestral-latest', 'open-mistral-nemo'],
    limitBadge: 'Free API tier (limits vary)',
    privacyBadge: 'Free tier may train on prompts — avoid secrets',
    resetWindow: 'unknown',
    supportsToolsDefault: true,
    useServerProxy: true,
    note: 'Free experimentation tier for prototyping with dynamic per-account caps.',
  },
  {
    id: 'siliconflow',
    name: 'SiliconFlow (Global)',
    shortName: 'SiliconFlow',
    apiBaseUrl: 'https://api.siliconflow.com/v1',
    proxyHostnames: ['api.siliconflow.com'],
    signupUrl: 'https://cloud.siliconflow.com/account/ak',
    defaultModel: 'Qwen/Qwen2.5-7B-Instruct',
    suggestedModels: ['Qwen/Qwen2.5-7B-Instruct', 'Qwen/Qwen2.5-Coder-7B-Instruct'],
    limitBadge: 'Free models after identity check',
    resetWindow: 'unknown',
    supportsToolsDefault: true,
    useServerProxy: true,
    note: 'Global endpoint api.siliconflow.com/v1; free models require completed identity verification.',
  },
  {
    id: 'ovh',
    name: 'OVHcloud AI Endpoints',
    shortName: 'OVHcloud',
    apiBaseUrl: 'https://oai.endpoints.kepler.ai.cloud.ovh.net/v1',
    proxyHostnames: ['oai.endpoints.kepler.ai.cloud.ovh.net'],
    signupUrl: 'https://endpoints.ai.cloud.ovh.net',
    defaultModel: 'Meta-Llama-3_3-70B-Instruct',
    suggestedModels: ['Meta-Llama-3_3-70B-Instruct', 'Qwen2.5-Coder-32B-Instruct', 'Mistral-Small-24B-Instruct-2501'],
    limitBadge: 'Keyless free (~2 RPM/IP)',
    resetWindow: 'unknown',
    supportsToolsDefault: true,
    supportsUnauthenticatedModels: true,
    useServerProxy: true,
    note: 'Official public anonymous tier (~2 RPM per IP) works without a key on open-weight models. Paid tier optional with personal key.',
  },
  {
    id: 'aihorde',
    name: 'AI Horde (Crowdsourced)',
    shortName: 'AI Horde',
    apiBaseUrl: 'https://oai.aihorde.net/v1',
    proxyHostnames: ['oai.aihorde.net'],
    signupUrl: 'https://aihorde.net/register',
    defaultModel: 'aphrodite/cognitivecomputations/dolphin-2.9.4-llama3.1-8b',
    suggestedModels: ['aphrodite/cognitivecomputations/dolphin-2.9.4-llama3.1-8b'],
    limitBadge: '100% free crowdsourced queue',
    privacyBadge: 'Volunteer workers — never send secrets',
    resetWindow: 'unknown',
    supportsToolsDefault: false,
    supportsUnauthenticatedModels: true,
    useServerProxy: true,
    note: 'Free volunteer compute cluster. Uses anonymous key 0000000000 or your free personal AI Horde key for queue priority.',
  },
  {
    id: 'pollinations',
    name: 'Pollinations AI',
    shortName: 'Pollinations',
    apiBaseUrl: 'https://text.pollinations.ai/v1',
    proxyHostnames: ['text.pollinations.ai'],
    signupUrl: 'https://pollinations.ai',
    defaultModel: 'openai',
    suggestedModels: ['openai', 'mistral', 'qwen-coder'],
    limitBadge: 'Open prototyping free tier',
    privacyBadge: 'Public endpoint — avoid secrets',
    resetWindow: 'unknown',
    supportsToolsDefault: false,
    supportsUnauthenticatedModels: true,
    useServerProxy: true,
    note: 'Public OpenAI-compatible text endpoint for quick prototyping. Limits and model availability fluctuate dynamically.',
  },
  {
    id: 'requesty',
    name: 'Requesty Router',
    shortName: 'Requesty',
    apiBaseUrl: 'https://router.requesty.ai/v1',
    proxyHostnames: ['router.requesty.ai'],
    signupUrl: 'https://app.requesty.ai',
    keyPrefixHint: 'sk-...',
    defaultModel: 'google/gemini-2.5-flash',
    suggestedModels: ['google/gemini-2.5-flash'],
    limitBadge: 'Designated free tier (~200 RPD)',
    resetWindow: '00_00_utc',
    supportsToolsDefault: true,
    useServerProxy: true,
    note: 'Free-tier designated models only under Free-Only Lock; verify live catalog pricing before calling.',
  },
  {
    id: 'typhoon',
    name: 'OpenTyphoon',
    shortName: 'Typhoon',
    apiBaseUrl: 'https://api.opentyphoon.ai/v1',
    proxyHostnames: ['api.opentyphoon.ai'],
    signupUrl: 'https://playground.opentyphoon.ai',
    defaultModel: 'typhoon-v2.5-30b-a3b-instruct',
    suggestedModels: ['typhoon-v2.5-30b-a3b-instruct'],
    limitBadge: 'Free research/showcase tier',
    resetWindow: 'unknown',
    supportsToolsDefault: true,
    useServerProxy: true,
    note: 'SCB 10X Thai/multilingual open-weight research API with no credit card required.',
  },
  {
    id: 'routeway',
    name: 'Routeway',
    shortName: 'Routeway',
    apiBaseUrl: 'https://api.routeway.ai/v1',
    proxyHostnames: ['api.routeway.ai'],
    signupUrl: 'https://routeway.ai',
    defaultModel: 'llama-3.3-70b-instruct:free',
    suggestedModels: ['llama-3.3-70b-instruct:free', 'deepseek-r1:free'],
    limitBadge: ':free models (~200 RPD)',
    resetWindow: '00_00_utc',
    supportsToolsDefault: true,
    useServerProxy: true,
    note: 'Strict :free suffix enforced under Free-Only Lock; non-:free slugs are blocked.',
  },
  {
    id: 'voidai',
    name: 'VoidAI',
    shortName: 'VoidAI',
    apiBaseUrl: 'https://api.voidai.app/v1',
    proxyHostnames: ['api.voidai.app'],
    signupUrl: 'https://voidai.app',
    defaultModel: 'gpt-4o-mini',
    suggestedModels: ['gpt-4o-mini'],
    limitBadge: '125,000 daily free credits (selected models)',
    resetWindow: '00_00_utc',
    supportsToolsDefault: true,
    useServerProxy: true,
    note: 'Free plan uses recurring daily credits on listed models with no credit card required. Requires live catalog verification under Free-Only Lock.',
  },
  {
    id: 'modelscope',
    name: 'ModelScope Inference',
    shortName: 'ModelScope',
    apiBaseUrl: 'https://api-inference.modelscope.cn/v1',
    proxyHostnames: ['api-inference.modelscope.cn'],
    signupUrl: 'https://modelscope.cn/my/myaccesstoken',
    defaultModel: 'Qwen/Qwen2.5-Coder-32B-Instruct',
    suggestedModels: ['Qwen/Qwen2.5-Coder-32B-Instruct', 'Qwen/Qwen2.5-72B-Instruct'],
    limitBadge: '~2,000 RPD shared free quota',
    resetWindow: '00_00_utc',
    supportsToolsDefault: true,
    useServerProxy: true,
    note: 'Daily free inference allowance (no credit card; requires ModelScope / Alibaba Cloud account with phone verification).',
  },
  {
    id: 'sealion',
    name: 'SEA-LION (AI Singapore)',
    shortName: 'SEA-LION',
    apiBaseUrl: 'https://api.sea-lion.ai/v1',
    proxyHostnames: ['api.sea-lion.ai'],
    signupUrl: 'https://playground.sea-lion.ai',
    defaultModel: 'aisingapore/Gemma-SEA-LION-v3-9B-IT',
    suggestedModels: ['aisingapore/Gemma-SEA-LION-v3-9B-IT'],
    limitBadge: 'Free playground key (~10 RPM)',
    resetWindow: 'unknown',
    supportsToolsDefault: false,
    useServerProxy: true,
    note: 'AI Singapore multilingual Southeast Asian model family with free playground API key.',
  },
  {
    id: 'llm7',
    name: 'LLM7 Gateway',
    shortName: 'LLM7',
    apiBaseUrl: 'https://llm7.io/v1',
    proxyHostnames: ['llm7.io'],
    signupUrl: 'https://llm7.io',
    defaultModel: 'default',
    suggestedModels: ['default'],
    limitBadge: 'Free-limited (unverified live quota)',
    privacyBadge: 'Third-party gateway — avoid secrets',
    resetWindow: 'unknown',
    supportsToolsDefault: false,
    useServerProxy: true,
    note: 'Third-party OpenAI-compatible gateway. Exact recurring quota is unverified — restricted until live catalog check succeeds.',
  },
  {
    id: 'custom',
    name: 'Custom OpenAI-Compatible',
    shortName: 'Custom',
    apiBaseUrl: '',
    proxyHostnames: [],
    signupUrl: '',
    defaultModel: '',
    suggestedModels: [],
    limitBadge: 'User-defined endpoint',
    resetWindow: 'unknown',
    supportsToolsDefault: true,
    requiresBaseUrl: true,
    useServerProxy: false,
    note: 'HTTPS endpoints fetch directly from your browser. Local/loopback URLs route through your Local Companion Bridge (never via /api/router/proxy).',
  },
];

export const ROUTER_PROVIDER_MAP: Record<RouterProviderId, RouterPreset> = Object.fromEntries(
  ROUTER_PROVIDER_PRESETS.map((p) => [p.id, p])
) as Record<RouterProviderId, RouterPreset>;

/**
 * Strict server-side HTTPS hostname allowlist matching built-in presets ONLY.
 * Custom endpoints MUST NOT use /api/router/proxy.
 */
export const ROUTER_PROXY_ALLOWED_HOSTNAMES: ReadonlySet<string> = new Set(
  ROUTER_PROVIDER_PRESETS.filter((p) => p.useServerProxy).flatMap((p) => p.proxyHostnames)
);

export function getRouterPreset(providerId: RouterProviderId): RouterPreset {
  return ROUTER_PROVIDER_MAP[providerId] || ROUTER_PROVIDER_MAP.custom;
}

export function resolveRouterBaseUrl(
  providerId: RouterProviderId,
  options?: { accountId?: string; baseUrl?: string }
): string {
  if (providerId === 'custom') {
    return (options?.baseUrl || '').trim().replace(/\/+$/, '');
  }
  const preset = getRouterPreset(providerId);
  if (providerId === 'cloudflare') {
    const cleanAcc = (options?.accountId || '').trim().toLowerCase();
    return preset.apiBaseUrl.replace('{account_id}', cleanAcc);
  }
  return preset.apiBaseUrl.replace(/\/+$/, '');
}

export function isValidCloudflareAccountId(accountId?: string | null): boolean {
  return /^[a-f0-9]{32}$/.test(String(accountId || '').trim().toLowerCase());
}

export const CLOUDFLARE_10000_HINT =
  "Verify your Cloudflare Account ID matches the token's account and that the API token includes 'Workers AI Read' permission (templates like Edit Cloudflare Workers alone can return 10000).";

export const RETIRED_NVIDIA_MODELS: ReadonlySet<string> = new Set([
  'meta/llama-3.3-70b-instruct',
  'bigcode/starcoder2-15b',
]);

export function isRetiredNvidiaModel(modelId?: string): boolean {
  const m = String(modelId || '').trim().toLowerCase();
  return Boolean(m && RETIRED_NVIDIA_MODELS.has(m));
}

export function isOpenRouterPaidModelSlug(modelId?: string): boolean {
  const m = String(modelId || '').trim().toLowerCase();
  if (!m) return false;
  if (m === 'openrouter/free' || m === 'openrouter/auto' || m === 'auto') return false;
  if (m.endsWith(':free')) return false;
  return true;
}

const NON_CHAT_MODEL_RE = /(starcoder|embed|rerank|bge-|whisper|tts|audio|guard|reward|moderation|clip|sdxl|flux|dall-e|imagen|veo|lyria|ocr|parse|retriever|nemo-retriever|deprecated|retired|\beol\b)/i;

/**
 * Filter fetched model catalogs down to active chat-capable models (excluding
 * embed/rerank/reward/deprecated/retired entries and retired NVIDIA endpoints).
 */
export function filterActiveChatModels(
  providerId: RouterProviderId,
  models: string[]
): string[] {
  return models.filter((raw) => {
    const m = String(raw || '').trim();
    if (!m) return false;
    if (NON_CHAT_MODEL_RE.test(m)) return false;
    if (providerId === 'nvidia' && isRetiredNvidiaModel(m)) return false;
    return true;
  });
}

/**
 * Pick the best chat-capable default model from a fetched catalog, preferring preset
 * curated active chat models over non-chat or retired entries.
 */
export function pickPreferredChatModel(
  providerId: RouterProviderId,
  fetchedModels: string[],
  currentModel?: string
): string {
  const preset = getRouterPreset(providerId);
  const activeModels = filterActiveChatModels(providerId, fetchedModels);
  const pool = activeModels.length > 0 ? activeModels : fetchedModels;
  if (
    currentModel &&
    pool.includes(currentModel) &&
    !NON_CHAT_MODEL_RE.test(currentModel) &&
    !(providerId === 'nvidia' && isRetiredNvidiaModel(currentModel))
  ) {
    return currentModel;
  }
  for (const suggested of preset.suggestedModels) {
    if (pool.includes(suggested)) return suggested;
  }
  const chatLike = pool.find(
    (m) =>
      /instruct|chat|llama|qwen|deepseek|nemotron|free|command|mistral|glm|gemini/i.test(m) &&
      !NON_CHAT_MODEL_RE.test(m) &&
      !(providerId === 'nvidia' && isRetiredNvidiaModel(m))
  );
  if (chatLike) return chatLike;
  const nonBanned = pool.find(
    (m) => !NON_CHAT_MODEL_RE.test(m) && !(providerId === 'nvidia' && isRetiredNvidiaModel(m))
  );
  return nonBanned || preset.defaultModel || pool[0] || '';
}

export function isRouterProviderPresetListClean(): boolean {
  const joined = ROUTER_PROVIDER_PRESETS.map((p) => `${p.id} ${p.name}`).join(' ').toLowerCase();
  return !(
    joined.includes('github') ||
    joined.includes('hugging') ||
    joined.includes('cerebras') ||
    joined.includes('sambanova')
  );
}
