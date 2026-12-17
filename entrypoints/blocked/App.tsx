import React, { useMemo, useState } from 'react';
import { ArrowLeft, Settings, ShieldAlert } from 'lucide-react';
import { openOptionsPageSafe } from '../../browser/browser-adapter';
import { BrandMark } from '../../components/ui/BrandMark';
import { normalizeDomainHostname } from '../../engine/website-protection-engine';
import { WEBSITE_LIMITS } from '../../shared/constants';

function sanitizeCategoryLabel(raw: string | null): string | null {
  if (!raw) {
    return null;
  }
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .replace(/\s+/g, ' ')
    .slice(0, WEBSITE_LIMITS.MAX_CATEGORY_NAME_LENGTH);
  return cleaned.length > 0 ? cleaned : null;
}

export default function BlockedApp() {
  const [historyNotice, setHistoryNotice] = useState<string | null>(null);

  const { hostname, categoryName } = useMemo(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      const rawHost = params.get('host');
      const rawCat = params.get('cat');
      const safeHost = rawHost ? normalizeDomainHostname(rawHost) : null;
      const safeCat = sanitizeCategoryLabel(rawCat);
      return {
        hostname: safeHost,
        categoryName: safeCat,
      };
    } catch {
      return { hostname: null, categoryName: null };
    }
  }, []);

  const handleGoBack = () => {
    setHistoryNotice(null);
    if (window.history.length > 1) {
      window.history.back();
      window.setTimeout(() => {
        setHistoryNotice(
          'Previous page could not be restored automatically. You can close this tab or adjust your settings.'
        );
      }, 450);
    } else {
      setHistoryNotice(
        'No previous page is available in this tab. Close this tab or open Website Protection settings.'
      );
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 px-5 py-10 text-slate-900">
      <main className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-7">
        <div className="flex items-center justify-between gap-4 border-b border-slate-200 pb-4">
          <BrandMark />
        </div>

        <div className="mt-6 flex items-start gap-3.5">
          <span
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-700"
            aria-hidden="true"
          >
            <ShieldAlert className="h-5 w-5" />
          </span>
          <div>
            <p className="text-xs font-semibold tracking-wide text-teal-800 uppercase">
              Kafaah Web Parenting
            </p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight text-slate-900">
              Website Restricted
            </h1>
          </div>
        </div>

        <p className="mt-4 text-sm leading-relaxed text-slate-600">
          Access to this website has been restricted locally by your protection settings. No data about this navigation was sent to any external server.
        </p>

        <dl className="mt-5 divide-y divide-slate-200 rounded-lg border border-slate-200 bg-slate-50 text-sm">
          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <dt className="text-xs font-medium text-slate-500">Blocked website</dt>
            <dd className="truncate font-mono text-xs font-semibold text-slate-900">
              {hostname ?? 'Restricted domain'}
            </dd>
          </div>

          {categoryName && (
            <div className="flex items-center justify-between gap-4 px-4 py-3">
              <dt className="text-xs font-medium text-slate-500">Category</dt>
              <dd className="text-xs font-semibold text-slate-900">
                {categoryName}
              </dd>
            </div>
          )}
        </dl>

        {historyNotice && (
          <p
            role="status"
            className="mt-4 rounded-lg border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs leading-relaxed text-amber-800"
          >
            {historyNotice}
          </p>
        )}

        <div className="mt-6 flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleGoBack}
            className="inline-flex items-center gap-2 rounded-lg bg-teal-700 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-teal-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            <span>Go back</span>
          </button>

          <button
            type="button"
            onClick={() => void openOptionsPageSafe('website')}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-600"
          >
            <Settings className="h-4 w-4" aria-hidden="true" />
            <span>Website Protection settings</span>
          </button>
        </div>
      </main>
    </div>
  );
}
