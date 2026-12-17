import React from 'react';
import { ShieldCheck } from 'lucide-react';
import { APP_NAME } from '../../shared/constants';

interface BrandMarkProps {
  compact?: boolean;
}

export const BrandMark: React.FC<BrandMarkProps> = ({ compact = false }) => {
  return (
    <div className="flex items-center gap-2.5">
      <span
        className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-teal-700 text-white"
        aria-hidden="true"
      >
        <ShieldCheck className="h-4 w-4" />
      </span>
      <span
        className={`font-semibold tracking-tight text-slate-900 whitespace-nowrap ${
          compact ? 'text-sm' : 'text-base'
        }`}
      >
        {APP_NAME}
      </span>
    </div>
  );
};
