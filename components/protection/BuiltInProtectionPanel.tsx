import React from 'react';
import { Lock, ShieldCheck } from 'lucide-react';
import type { BuiltInProtectionStatus } from '../../shared/types';

interface BuiltInProtectionPanelProps {
  status: BuiltInProtectionStatus;
  onOpenCustomKeywords: () => void;
}

export const BuiltInProtectionPanel: React.FC<BuiltInProtectionPanelProps> = ({
  status,
  onOpenCustomKeywords,
}) => {
  return (
    <div className="space-y-5">
      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div
              className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-lg ${
                status.active
                  ? 'bg-teal-50 text-teal-700'
                  : 'bg-slate-100 text-slate-500'
              }`}
            >
              <ShieldCheck className="h-5 w-5" aria-hidden="true" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Built-in Adult Protection:{' '}
                <span className={status.active ? 'text-teal-700' : 'text-slate-600'}>
                  {status.active ? 'Active' : 'Paused'}
                </span>
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-slate-600">
                {status.description}
              </p>
            </div>
          </div>

          <span className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700">
            <Lock className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
            <span>Read-only · v{status.version}</span>
          </span>
        </div>

        <div className="mt-4 grid gap-3 border-t border-slate-100 pt-4 sm:grid-cols-2">
          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
            <p className="text-xs font-semibold text-slate-800">
              Built-in protection pack
            </p>
            <p className="mt-1 text-xs leading-relaxed text-slate-600">
              Managed by Kafaah Web Parenting. Rules remain hidden, non-editable, and separate from your personal keyword list and JSON exports. Operates automatically whenever master protection is active.
            </p>
          </div>

          <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3.5">
            <p className="text-xs font-semibold text-slate-800">
              Protected rule categories
            </p>
            <ul className="mt-1.5 space-y-1 text-xs text-slate-600">
              {status.categoryLabels.map((label) => (
                <li key={label} className="flex items-center gap-1.5">
                  <span className="h-1.5 w-1.5 rounded-full bg-teal-600" aria-hidden="true" />
                  <span>{label}</span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      <section className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              Personal custom keywords remain separate
            </h3>
            <p className="mt-1 text-xs leading-relaxed text-slate-500">
              Your own keywords and phrases live in a separate database that you can add to, export, or schedule for delayed removal without affecting built-in protection.
            </p>
          </div>
          <button
            type="button"
            onClick={onOpenCustomKeywords}
            className="rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
          >
            Manage custom keywords
          </button>
        </div>
      </section>
    </div>
  );
};
