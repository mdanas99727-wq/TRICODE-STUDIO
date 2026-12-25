import { useState } from 'react';
import { ChevronDown } from 'lucide-react';

interface ModelComboboxProps {
  value: string;
  onChange: (model: string) => void;
  models: string[];
  modelsSynced?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  compact?: boolean;
}

export function ModelCombobox({
  value,
  onChange,
  models,
  modelsSynced,
  placeholder = 'Enter model ID or sync /v1/models',
  ariaLabel = 'Model selector',
  className = '',
  compact = false,
}: ModelComboboxProps) {
  const [open, setOpen] = useState(false);
  const filtered = models.filter((m) => !value.trim() || m.toLowerCase().includes(value.trim().toLowerCase()));
  const optionsToShow = filtered.length > 0 ? filtered : models;

  return (
    <div className={`relative ${className}`}>
      <div className="flex items-center">
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          onFocus={() => models.length > 0 && setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          placeholder={placeholder}
          aria-label={ariaLabel}
          className={`w-full rounded border border-tc-border bg-tc-canvas font-mono text-tc-text placeholder:text-tc-subtle focus:border-emerald-500 focus:outline-none ${
            compact ? 'py-1 pl-2 pr-6 text-[11px]' : 'py-1.5 pl-2.5 pr-7 text-xs'
          }`}
        />
        {models.length > 0 && (
          <button
            type="button"
            tabIndex={-1}
            aria-label="Toggle model list"
            onMouseDown={(e) => {
              e.preventDefault();
              setOpen((v) => !v);
            }}
            className="absolute right-1.5 text-tc-subtle hover:text-tc-text-2"
          >
            <ChevronDown className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
          </button>
        )}
      </div>
      {open && optionsToShow.length > 0 && (
        <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-48 overflow-y-auto rounded border border-tc-border bg-tc-canvas shadow-xl">
          {!modelsSynced && (
            <div className="border-b border-tc-border px-2.5 py-1 text-[10px] text-amber-700 dark:text-amber-300">
              Placeholder list — click Fetch /v1/models to sync
            </div>
          )}
          {optionsToShow.slice(0, 60).map((m) => (
            <button
              key={m}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                onChange(m);
                setOpen(false);
              }}
              className={`block w-full truncate px-2.5 py-1.5 text-left font-mono text-[11px] hover:bg-tc-elevated ${
                m === value ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300' : 'text-tc-text-2'
              }`}
            >
              {m}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
