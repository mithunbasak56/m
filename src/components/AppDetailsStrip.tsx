import React from 'react';
import { Lightbulb } from 'lucide-react';

export function AppDetailsStrip() {
  return (
    <footer className="mt-auto md:sticky md:bottom-0 z-20 bg-gradient-to-r from-slate-900/85 via-blue-950/85 to-teal-950/85 backdrop-blur-2xl saturate-150 border-t border-white/20 shadow-[0_-4px_24px_rgba(15,23,42,0.14)] text-sm text-white no-print">
      <div className="relative overflow-hidden px-4 py-2 flex items-center justify-center">
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden">
          <div className="absolute -left-10 -top-10 w-44 h-44 rounded-full bg-sky-400/30 blur-2xl" />
          <div className="absolute left-1/2 -translate-x-1/2 -top-12 w-56 h-40 rounded-full bg-indigo-500/25 blur-2xl" />
          <div className="absolute -right-10 -bottom-10 w-44 h-44 rounded-full bg-teal-400/30 blur-2xl" />
        </div>
        <div className="inline-flex items-center gap-2 font-semibold tracking-wide whitespace-nowrap">
          <Lightbulb className="w-4 h-4 text-amber-300 shrink-0" aria-hidden="true" />
          <span className="bg-gradient-to-r from-white via-sky-100 to-teal-200 bg-clip-text text-transparent">
            Idea By MITHUN BASAK
          </span>
        </div>
      </div>
    </footer>
  );
}
