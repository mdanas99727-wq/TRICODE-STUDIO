import { ArenaColumnResult, ProviderConfig, ProviderId } from '../shared/types';

export const MAX_WEB_PROMPT_URL_CHARS = 4500;

export interface WebPromptUrlResult {
  url: string;
  prefilled: boolean;
  truncated: boolean;
}

export function isFreeWebProvider(p?: ProviderConfig | null): boolean {
  if (!p) return false;
  return (p.id === 'claude' || p.id === 'openai') && p.authMode === 'free-web';
}

export function getFreeWebBrand(providerId: ProviderId): 'ChatGPT' | 'Claude' | null {
  if (providerId === 'openai') return 'ChatGPT';
  if (providerId === 'claude') return 'Claude';
  return null;
}

export function getFreeWebDefaultModelId(providerId: ProviderId): string {
  if (providerId === 'openai') return 'chatgpt-free-web';
  if (providerId === 'claude') return 'claude-free-web';
  return '';
}

export function getFreeWebDefaultLabel(providerId: ProviderId): string {
  if (providerId === 'openai') return 'ChatGPT Free';
  if (providerId === 'claude') return 'Claude Free';
  return providerId;
}

/**
 * Build a ChatGPT web URL with safe ?q= prefill only up to MAX_WEB_PROMPT_URL_CHARS.
 */
export function buildChatGptWebUrl(prompt: string): WebPromptUrlResult {
  const trimmed = (prompt || '').trim();
  if (!trimmed) {
    return { url: 'https://chatgpt.com/', prefilled: false, truncated: false };
  }
  if (trimmed.length > MAX_WEB_PROMPT_URL_CHARS) {
    return { url: 'https://chatgpt.com/', prefilled: false, truncated: true };
  }
  return {
    url: `https://chatgpt.com/?q=${encodeURIComponent(trimmed)}`,
    prefilled: true,
    truncated: false,
  };
}

/**
 * Build a Claude web URL. Defaults to clean https://claude.ai/new without ?q=.
 * Only attaches ?q= when tryPrefill is explicitly enabled and prompt length <= MAX_WEB_PROMPT_URL_CHARS.
 */
export function buildClaudeWebUrl(prompt: string, tryPrefill = false): WebPromptUrlResult {
  const trimmed = (prompt || '').trim();
  if (!tryPrefill || !trimmed) {
    return { url: 'https://claude.ai/new', prefilled: false, truncated: false };
  }
  if (trimmed.length > MAX_WEB_PROMPT_URL_CHARS) {
    return { url: 'https://claude.ai/new', prefilled: false, truncated: true };
  }
  return {
    url: `https://claude.ai/new?q=${encodeURIComponent(trimmed)}`,
    prefilled: true,
    truncated: false,
  };
}

export function getFreeProviderBadge(providerId: ProviderId, hasOwnGeminiKey?: boolean): string {
  if (providerId === 'router') return 'Free · AI Router';
  if (providerId === 'gemini') {
    return hasOwnGeminiKey === false ? 'Gemini · BYOK Needed' : 'Free · Own Key';
  }
  if (providerId === 'freellmapi') return 'Free · Local';
  if (providerId === 'ollama') return 'Free · Local';
  return `Free · ${providerId}`;
}

export function isFreeLiveProvider(p?: ProviderConfig | null): boolean {
  if (!p) return false;
  return p.id === 'router' || p.id === 'gemini' || p.id === 'freellmapi' || p.id === 'ollama';
}

/**
 * Pick a default free live provider for Prompt Generation/Enhancement or Arena Judge / Synthesis.
 * Never defaults to paid Anthropic/OpenAI API keys or an unconnected Gemini key when AI Router/FreeLLMAPI/Ollama is ready.
 */
export function pickDefaultFreeProvider(
  providers: ProviderConfig[],
  preferredProviderId?: ProviderId,
  preferredModel?: string,
  options?: { bridgeConnected?: boolean; routerReadyCount?: number; geminiPoolCount?: number }
): { provider: ProviderConfig; model: string; badge: string; ready: boolean } {
  const freeLive = providers.filter(isFreeLiveProvider);
  const preferred = preferredProviderId
    ? freeLive.find((p) => p.id === preferredProviderId)
    : undefined;
  const routerProv = freeLive.find((p) => p.id === 'router');
  const routerReady = Boolean(routerProv && (options?.routerReadyCount ?? 0) > 0);
  const gemini = freeLive.find((p) => p.id === 'gemini');
  const geminiHasKey = Boolean(gemini?.apiKey?.trim() || (options?.geminiPoolCount ?? 0) > 0);
  const freellmapi = freeLive.find((p) => p.id === 'freellmapi');
  const freellmapiReady = Boolean(
    freellmapi && (freellmapi.modelsSynced || (options?.bridgeConnected && freellmapi.transport === 'bridge'))
  );
  const ollama = freeLive.find((p) => p.id === 'ollama');
  const ollamaReady = Boolean(
    ollama && (ollama.modelsSynced || (options?.bridgeConnected && ollama.transport === 'bridge'))
  );

  // If user explicitly picked a provider, honor it; otherwise prefer actually-ready free providers first.
  const chosen =
    preferred ||
    (routerReady ? routerProv : undefined) ||
    (geminiHasKey ? gemini : undefined) ||
    (freellmapiReady ? freellmapi : undefined) ||
    (ollamaReady ? ollama : undefined) ||
    freellmapi ||
    routerProv ||
    gemini ||
    ollama ||
    providers[0];

  const fallbackModel =
    chosen.id === 'router'
      ? chosen.defaultModel || 'auto'
      : chosen.id === 'freellmapi'
      ? chosen.defaultModel || 'auto'
      : chosen.defaultModel || chosen.models[0] || '';
  const model = (preferred && preferredModel?.trim()) || fallbackModel;
  const ready =
    chosen.id === 'router'
      ? routerReady
      : chosen.id === 'gemini'
      ? geminiHasKey
      : chosen.id === 'freellmapi'
      ? freellmapiReady
      : chosen.id === 'ollama'
      ? ollamaReady
      : true;

  return {
    provider: chosen,
    model,
    badge: getFreeProviderBadge(chosen.id, chosen.id === 'gemini' ? geminiHasKey : undefined),
    ready,
  };
}

export function isColumnAnswered(col: ArenaColumnResult): boolean {
  return Boolean(col.content.trim()) && (col.status === 'done' || col.status === 'web_sync');
}

export async function copyTextSafely(text: string): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export async function readClipboardSafely(): Promise<string | null> {
  if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) return null;
  try {
    return await navigator.clipboard.readText();
  } catch {
    return null;
  }
}

export function openWebAccountUrl(
  url: string,
  targetName: string,
  asPopup = false
): Window | null {
  if (typeof window === 'undefined' || typeof window.open !== 'function') return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  } catch {
    return null;
  }
  const features = asPopup
    ? 'width=520,height=780,resizable=yes,scrollbars=yes,noopener,noreferrer'
    : 'noopener,noreferrer';
  const win = asPopup
    ? window.open(url, targetName, features)
    : window.open(url, '_blank', features);
  if (win) {
    try {
      win.opener = null;
    } catch {
      // Ignore cross-origin opener guard
    }
  }
  return win;
}

export interface LaunchFreeWebOptions {
  brand: 'ChatGPT' | 'Claude';
  prompt: string;
  tryClaudePrefill?: boolean;
  asPopup?: boolean;
}

export interface LaunchFreeWebResult extends WebPromptUrlResult {
  copied: boolean;
  blocked: boolean;
  toastMessage: string;
  toastKind: 'success' | 'info' | 'error';
}

export async function launchFreeWebPrompt({
  brand,
  prompt,
  tryClaudePrefill = false,
  asPopup = false,
}: LaunchFreeWebOptions): Promise<LaunchFreeWebResult> {
  const copied = prompt.trim() ? await copyTextSafely(prompt.trim()) : false;
  const built =
    brand === 'ChatGPT'
      ? buildChatGptWebUrl(prompt)
      : buildClaudeWebUrl(prompt, tryClaudePrefill);

  const targetName = asPopup
    ? brand === 'ChatGPT'
      ? 'tricode_chatgpt_free'
      : 'tricode_claude_free'
    : '_blank';
  const win = openWebAccountUrl(built.url, targetName, asPopup);
  const blocked = !win;

  let toastMessage = '';
  let toastKind: 'success' | 'info' | 'error' = 'success';

  if (blocked) {
    toastKind = 'info';
    toastMessage = copied
      ? `Popup blocked — allow popups for ${brand}. Prompt is copied to your clipboard.`
      : `Popup blocked — allow popups for ${brand} and copy the prompt manually.`;
  } else if (brand === 'Claude' && !built.prefilled) {
    toastMessage = built.truncated
      ? 'Prompt > 4,500 chars — copied to clipboard. Press Ctrl+V and Enter in Claude.'
      : copied
      ? 'Prompt copied — press Ctrl+V and Enter in Claude'
      : 'Opened Claude — paste your prompt and press Enter.';
  } else if (brand === 'ChatGPT' && built.truncated) {
    toastKind = 'info';
    toastMessage = copied
      ? 'Prompt > 4,500 chars — opened ChatGPT cleanly. Press Ctrl+V and Enter.'
      : 'Prompt > 4,500 chars — opened ChatGPT cleanly. Copy and paste your prompt.';
  } else {
    toastMessage = copied
      ? `Copied & opened ${brand} (${asPopup ? 'side popup' : 'new tab'}).`
      : `Opened ${brand} (${asPopup ? 'side popup' : 'new tab'}).`;
  }

  return {
    ...built,
    copied,
    blocked,
    toastMessage,
    toastKind,
  };
}
