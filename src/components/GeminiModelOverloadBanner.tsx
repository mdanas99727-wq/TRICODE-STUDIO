import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock, RotateCcw } from 'lucide-react';
import { GeminiKeyPoolConfig } from '../shared/types';
import {
  clearSharedModelOverload,
  formatCooldownRemaining,
  formatModelDisplayName,
  formatSharedOverloadBannerMessage,
  getEarliestModelCooldown,
} from '../lib/geminiKeyPool';
import { getGlobalGeminiPool, setGlobalGeminiPool } from '../lib/geminiPoolStore';

interface GeminiModelOverloadBannerProps {
  pool: GeminiKeyPoolConfig;
  modelId: string;
  onManualRetry?: () => void;
  onClearCooldown?: () => void;
  compact?: boolean;
}

/**
 * Displays a clear, calm model-level overload status banner confirming that all API keys
 * remain healthy and only the affected model is paused temporarily.
 */
export const GeminiModelOverloadBanner: React.FC<GeminiModelOverloadBannerProps> = ({
  pool,
  modelId,
  onManualRetry,
  onClearCooldown,
  compact = false,
}) => {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const entry = pool.sharedModelOverloads
    ? Object.values(pool.sharedModelOverloads).find(
        (e) => e.modelId.trim().toLowerCase() === modelId.trim().toLowerCase()
      )
    : undefined;

  useEffect(() => {
    if (!entry) return;
    if (Date.now() >= entry.cooldownUntil) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [entry?.cooldownUntil]);

  if (!entry) return null;

  const isCooling = nowMs < entry.cooldownUntil;
  const st = getEarliestModelCooldown(pool, modelId, nowMs);
  const healthyCount = st.healthyKeyCount ?? pool.keys.filter((k) => k.enabled && k.health !== 'invalid' && k.health !== 'needs_verification').length;
  const displayName = formatModelDisplayName(entry.modelId || modelId);
  const bannerMessage = isCooling
    ? formatSharedOverloadBannerMessage({
        modelId: entry.modelId || modelId,
        healthyKeyCount: healthyCount,
        cooldownUntil: entry.cooldownUntil,
      })
    : `${displayName} cooldown ended. Your ${healthyCount} API ${healthyCount === 1 ? 'key remains' : 'keys remain'} available for manual retry.`;

  const handleManualRetry = () => {
    if (onClearCooldown) {
      onClearCooldown();
    } else {
      setGlobalGeminiPool(clearSharedModelOverload(getGlobalGeminiPool(), modelId));
    }
    onManualRetry?.();
  };

  return (
    <div
      role="status"
      className={`border border-amber-500/35 bg-amber-500/10 text-amber-100 ${
        compact ? 'rounded-md px-3 py-2 text-[11px]' : 'rounded-lg px-3.5 py-2.5 text-xs'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
            <span className="font-semibold text-amber-200">{displayName}</span>
            <span className="rounded border border-amber-400/30 bg-amber-500/15 px-1.5 py-0.5 font-mono text-[10px] text-amber-200">
              {entry.modelId}
            </span>
            <span className="rounded border border-amber-400/30 bg-black/25 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
              HTTP {entry.status || 503}
            </span>
            {isCooling && (
              <span className="inline-flex items-center gap-1 rounded border border-amber-400/30 bg-black/25 px-1.5 py-0.5 font-mono text-[10px] tabular-nums text-amber-200">
                <Clock className="h-2.5 w-2.5" />
                {formatCooldownRemaining(entry.cooldownUntil, nowMs)}
              </span>
            )}
            <span className="inline-flex items-center gap-1 rounded border border-emerald-500/35 bg-emerald-500/10 px-1.5 py-0.5 text-[10px] font-medium text-emerald-300">
              <CheckCircle2 className="h-2.5 w-2.5" />
              Keys remain healthy
            </span>
          </div>
          <p className="leading-relaxed text-amber-100/90">{bannerMessage}</p>
        </div>

        <button
          type="button"
          onClick={handleManualRetry}
          disabled={isCooling}
          className="inline-flex shrink-0 items-center gap-1 rounded border border-amber-400/40 bg-amber-500/20 px-2.5 py-1 text-[10.5px] font-medium text-amber-100 transition hover:bg-amber-500/30 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RotateCcw className="h-3 w-3" />
          {isCooling ? `Retry in ${formatCooldownRemaining(entry.cooldownUntil, nowMs)}` : `Retry ${displayName}`}
        </button>
      </div>
    </div>
  );
};
