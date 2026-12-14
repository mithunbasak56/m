import React, { useEffect, useState } from 'react';
import { animate, motion } from 'motion/react';
import { formatINR, formatNumber } from '../utils/accounting';

interface AnimatedCounterProps {
  value: number;
  mode?: 'inr' | 'number';
  className?: string;
}

export const AnimatedCounter: React.FC<AnimatedCounterProps> = ({
  value,
  mode = 'inr',
  className = '',
}) => {
  const [displayValue, setDisplayValue] = useState(value);

  useEffect(() => {
    const controls = animate(displayValue, value, {
      duration: 0.45,
      ease: [0.16, 1, 0.3, 1],
      onUpdate: (latest) => setDisplayValue(latest),
    });
    return () => controls.stop();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  return (
    <span className={`font-mono tabular-nums ${className}`}>
      {mode === 'inr' ? formatINR(displayValue) : formatNumber(displayValue)}
    </span>
  );
};

interface AnimatedTabStripProps<T extends string> {
  tabs: { id: T; label: string }[];
  activeId: T;
  onChange: (id: T) => void;
  layoutGroup: string;
}

export function AnimatedTabStrip<T extends string>({
  tabs,
  activeId,
  onChange,
  layoutGroup,
}: AnimatedTabStripProps<T>) {
  return (
    <div className="inline-flex items-center gap-1 p-1 bg-slate-100/90 border border-slate-200/80 rounded-lg">
      {tabs.map((tab) => {
        const isActive = tab.id === activeId;
        return (
          <button
            key={tab.id}
            type="button"
            onClick={() => onChange(tab.id)}
            className={`relative px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 z-10 ${
              isActive ? 'text-slate-900' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            {isActive && (
              <motion.span
                layoutId={layoutGroup}
                transition={{ type: 'spring', stiffness: 450, damping: 34 }}
                className="absolute inset-0 bg-white rounded-md shadow-xs border border-slate-200/70 -z-10"
              />
            )}
            {tab.label}
          </button>
        );
      })}
    </div>
  );
}

interface BarDatum {
  label: string;
  value: number;
  tone: 'blue' | 'slate' | 'amber' | 'emerald' | 'red';
  sublabel?: string;
}

const TONE_CLASSES: Record<BarDatum['tone'], string> = {
  blue: 'bg-blue-600',
  slate: 'bg-slate-700',
  amber: 'bg-amber-500',
  emerald: 'bg-emerald-600',
  red: 'bg-red-600',
};

export const AnimatedMetricBars: React.FC<{
  items: BarDatum[];
  format?: 'inr' | 'number';
}> = ({ items, format = 'inr' }) => {
  const maxVal = Math.max(1, ...items.map((i) => Math.abs(i.value)));

  return (
    <div className="space-y-3.5">
      {items.map((item, idx) => {
        const ratio = Math.min(1, Math.max(0.03, Math.abs(item.value) / maxVal));
        return (
          <div key={item.label} className="space-y-1.5">
            <div className="flex items-center justify-between text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <span className="font-medium text-slate-800 truncate">{item.label}</span>
                {item.sublabel && (
                  <span className="text-slate-400 truncate hidden sm:inline">
                    · {item.sublabel}
                  </span>
                )}
              </div>
              <span className="font-mono tabular-nums font-semibold text-slate-900 shrink-0">
                {format === 'inr' ? formatINR(item.value) : formatNumber(item.value)}
              </span>
            </div>
            <div className="h-2 w-full bg-slate-100 rounded-sm overflow-hidden">
              <motion.div
                initial={{ scaleX: 0 }}
                animate={{ scaleX: item.value === 0 ? 0 : ratio }}
                transition={{
                  duration: 0.5,
                  delay: idx * 0.05,
                  ease: [0.16, 1, 0.3, 1],
                }}
                style={{ originX: 0 }}
                className={`h-full w-full rounded-sm ${TONE_CLASSES[item.tone]}`}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
};

interface CashflowSeriesPoint {
  label: string;
  sales: number;
  purchasesAndExp: number;
}

export const AnimatedCashflowChart: React.FC<{
  series: CashflowSeriesPoint[];
}> = ({ series }) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const maxVal = Math.max(
    1,
    ...series.flatMap((d) => [d.sales, d.purchasesAndExp]),
  );

  if (series.length === 0) {
    return (
      <div className="h-44 flex items-center justify-center text-xs text-slate-400">
        Post sales or purchase vouchers to view animated cashflow activity.
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between text-xs text-slate-500">
        <div className="flex items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-blue-600 inline-block" />
            Sales Outflow Value
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-2.5 rounded-xs bg-slate-300 inline-block" />
            Purchases &amp; Expenses
          </span>
        </div>
        {hoveredIdx !== null && series[hoveredIdx] && (
          <span className="font-mono tabular-nums text-slate-700">
            {series[hoveredIdx].label}: Sales {formatINR(series[hoveredIdx].sales)} · Out{' '}
            {formatINR(series[hoveredIdx].purchasesAndExp)}
          </span>
        )}
      </div>

      <div className="h-44 flex items-end gap-3 pt-4 border-b border-slate-200 pb-2">
        {series.map((pt, idx) => {
          const salesH = Math.max(4, Math.round((pt.sales / maxVal) * 100));
          const outH = Math.max(4, Math.round((pt.purchasesAndExp / maxVal) * 100));
          return (
            <div
              key={pt.label}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
              className="flex-1 h-full flex flex-col justify-end items-center gap-1.5 group cursor-default"
            >
              <div className="w-full h-full flex items-end justify-center gap-1 px-1">
                <motion.div
                  initial={{ scaleY: 0 }}
                  animate={{ scaleY: 1 }}
                  transition={{
                    duration: 0.45,
                    delay: idx * 0.04,
                    ease: [0.16, 1, 0.3, 1],
                  }}
                  style={{ height: `${pt.sales > 0 ? salesH : 2}%`, originY: 1 }}
                  className="w-1/2 max-w-[18px] bg-blue-600 group-hover:bg-blue-700 rounded-t-xs transition-colors"
                />
                <motion.div
                  initial={{ scaleY: 0 }}
                  animate={{ scaleY: 1 }}
                  transition={{
                    duration: 0.45,
                    delay: idx * 0.04 + 0.04,
                    ease: [0.16, 1, 0.3, 1],
                  }}
                  style={{ height: `${pt.purchasesAndExp > 0 ? outH : 2}%`, originY: 1 }}
                  className="w-1/2 max-w-[18px] bg-slate-300 group-hover:bg-slate-400 rounded-t-xs transition-colors"
                />
              </div>
              <span className="text-[11px] font-mono text-slate-500 truncate max-w-full">
                {pt.label}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};
