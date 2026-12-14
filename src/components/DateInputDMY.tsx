import React, { useEffect, useRef, useState } from 'react';
import { Calendar } from 'lucide-react';
import { formatDateDMY } from '../utils/accounting';

interface DateInputDMYProps {
  value: string; // Canonical YYYY-MM-DD
  onChange: (isoDate: string) => void;
  required?: boolean;
  allowEmpty?: boolean;
  compact?: boolean;
  className?: string;
  id?: string;
  ariaLabel?: string;
  placeholder?: string;
}

function parseUserDateToIso(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;

  const dmy = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (dmy) {
    const day = Number(dmy[1]);
    const month = Number(dmy[2]);
    const year = Number(dmy[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const check = new Date(Date.UTC(year, month - 1, day));
      if (
        check.getUTCFullYear() === year &&
        check.getUTCMonth() + 1 === month &&
        check.getUTCDate() === day
      ) {
        return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      }
    }
    return null;
  }

  const iso = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (iso) {
    const year = Number(iso[1]);
    const month = Number(iso[2]);
    const day = Number(iso[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      const check = new Date(Date.UTC(year, month - 1, day));
      if (
        check.getUTCFullYear() === year &&
        check.getUTCMonth() + 1 === month &&
        check.getUTCDate() === day
      ) {
        return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      }
    }
  }

  return null;
}

export const DateInputDMY: React.FC<DateInputDMYProps> = ({
  value,
  onChange,
  required = false,
  allowEmpty = false,
  compact = false,
  className,
  id,
  ariaLabel,
  placeholder = 'DD-MM-YYYY',
}) => {
  const inputStyle =
    className ||
    (compact
      ? 'w-full px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-300 rounded focus:outline-none focus:ring-2 focus:ring-blue-600'
      : 'w-full px-3 py-2 text-sm font-mono bg-white border border-slate-300 rounded-md focus:outline-none focus:ring-2 focus:ring-blue-600');
  const [text, setText] = useState(() => formatDateDMY(value));
  const nativePickerRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setText(formatDateDMY(value));
  }, [value]);

  const handleTextChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const next = e.target.value;
    setText(next);
    if (allowEmpty && next.trim() === '') {
      onChange('');
      return;
    }
    const parsed = parseUserDateToIso(next);
    if (parsed) {
      onChange(parsed);
    }
  };

  const handleBlur = () => {
    if (allowEmpty && text.trim() === '') {
      onChange('');
      setText('');
      return;
    }
    const parsed = parseUserDateToIso(text);
    if (parsed) {
      onChange(parsed);
      setText(formatDateDMY(parsed));
    } else {
      setText(formatDateDMY(value));
    }
  };

  const openPicker = () => {
    const el = nativePickerRef.current;
    if (!el) return;
    if (typeof (el as HTMLInputElement & { showPicker?: () => void }).showPicker === 'function') {
      try {
        (el as HTMLInputElement & { showPicker: () => void }).showPicker();
        return;
      } catch {
        // Fallback below
      }
    }
    el.focus();
    el.click();
  };

  return (
    <div className="relative flex items-center">
      <input
        id={id}
        type="text"
        inputMode="numeric"
        required={required}
        value={text}
        onChange={handleTextChange}
        onBlur={handleBlur}
        placeholder={placeholder}
        aria-label={ariaLabel}
        maxLength={10}
        className={`${inputStyle} pr-8`}
      />
      <input
        ref={nativePickerRef}
        type="date"
        tabIndex={-1}
        aria-hidden="true"
        value={value}
        onChange={(e) => {
          if (e.target.value) {
            onChange(e.target.value);
            setText(formatDateDMY(e.target.value));
          }
        }}
        className="sr-only pointer-events-none"
      />
      <button
        type="button"
        onClick={openPicker}
        tabIndex={-1}
        title="Pick Date"
        className="absolute right-2 p-1 text-slate-400 hover:text-slate-700 rounded"
      >
        <Calendar className="w-3.5 h-3.5" />
      </button>
    </div>
  );
};
