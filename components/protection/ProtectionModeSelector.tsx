import React from 'react';
import type { BlockingMode } from '../../shared/types';

interface ProtectionModeSelectorProps {
  value: BlockingMode;
  onChange: (mode: BlockingMode) => void;
  compact?: boolean;
  disabled?: boolean;
}

const MODES: Array<{
  value: BlockingMode;
  label: string;
  description: string;
}> = [
  {
    value: 'block_page',
    label: 'Block Current Page',
    description:
      'Covers the webpage with a protection screen and prevents page interaction.',
  },
  {
    value: 'go_back',
    label: 'Go Back',
    description:
      'Navigates to the previous history entry, falling back to Block Current Page if unavailable.',
  },
];

export const ProtectionModeSelector: React.FC<ProtectionModeSelectorProps> = ({
  value,
  onChange,
  compact = false,
  disabled = false,
}) => {
  if (compact) {
    return (
      <div
        role="radiogroup"
        aria-label="Blocking mode"
        className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1"
      >
        {MODES.map((mode) => {
          const active = value === mode.value;
          return (
            <button
              key={mode.value}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={disabled}
              onClick={() => onChange(mode.value)}
              className={`rounded-md px-2.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-teal-600 disabled:cursor-not-allowed disabled:opacity-50 ${
                active
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {mode.label}
            </button>
          );
        })}
      </div>
    );
  }

  return (
    <div
      role="radiogroup"
      aria-label="Default blocking action"
      className="grid gap-3 sm:grid-cols-2"
    >
      {MODES.map((mode) => {
        const active = value === mode.value;
        return (
          <button
            key={mode.value}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onChange(mode.value)}
            className={`flex flex-col items-start rounded-xl border p-4 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600 disabled:cursor-not-allowed disabled:opacity-50 ${
              active
                ? 'border-teal-700 bg-teal-50/40'
                : 'border-slate-200 bg-white hover:border-slate-300'
            }`}
          >
            <div className="flex w-full items-center justify-between gap-2">
              <span className="text-sm font-semibold text-slate-900">
                {mode.label}
              </span>
              <span
                className={`h-4 w-4 rounded-full border flex items-center justify-center ${
                  active ? 'border-teal-700' : 'border-slate-300'
                }`}
                aria-hidden="true"
              >
                {active && <span className="h-2 w-2 rounded-full bg-teal-700" />}
              </span>
            </div>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
              {mode.description}
            </p>
          </button>
        );
      })}
    </div>
  );
};
