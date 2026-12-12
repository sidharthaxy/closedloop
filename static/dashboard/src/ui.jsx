// Small shared pieces for the ClosedLoop page (plain React, ADS colours).

import React from 'react';

export const colors = {
  text: '#172B4D', subtle: '#44546F', border: '#DCDFE4', surface: '#F7F8F9',
  brand: '#0C66E4', danger: '#AE2E24', dangerBg: '#FFECEB', success: '#216E4E', successBg: '#DCFFF1',
  warnBg: '#FFF7D6',
};

const buttonBase = {
  border: 0, borderRadius: 4, padding: '7px 12px', fontSize: 14, cursor: 'pointer', fontFamily: 'inherit',
};

export function Button({ kind = 'primary', disabled, children, ...rest }) {
  const look = kind === 'primary'
    ? { background: colors.brand, color: '#fff' }
    : kind === 'danger'
      ? { background: '#C9372C', color: '#fff' }
      : { background: '#E9EBEE', color: colors.text };
  return (
    <button
      type="button"
      disabled={disabled}
      style={{ ...buttonBase, ...look, opacity: disabled ? 0.55 : 1, cursor: disabled ? 'default' : 'pointer' }}
      {...rest}
    >
      {children}
    </button>
  );
}

export function Section({ title, children, aside }) {
  return (
    <section style={{ marginBottom: 28 }}>
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between' }}>
        <h3 style={{ margin: '0 0 10px', fontSize: 16 }}>{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function Notice({ tone = 'info', children }) {
  const bg = { info: colors.surface, success: colors.successBg, danger: colors.dangerBg, warn: colors.warnBg }[tone];
  const fg = { info: colors.text, success: colors.success, danger: colors.danger, warn: colors.text }[tone];
  return <div role={tone === 'danger' ? 'alert' : 'status'} style={{ background: bg, color: fg, padding: '10px 12px', borderRadius: 4, margin: '10px 0' }}>{children}</div>;
}

export function ProgressBar({ value, max, label }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div style={{ margin: '8px 0' }}>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-label={label}
        style={{ height: 8, background: '#E9EBEE', borderRadius: 4, overflow: 'hidden' }}
      >
        <div style={{ width: `${pct}%`, height: '100%', background: colors.brand, transition: 'width 0.3s' }} />
      </div>
      <div style={{ fontSize: 13, color: colors.subtle, marginTop: 4 }}>{label}</div>
    </div>
  );
}

export const table = { borderCollapse: 'collapse', width: '100%', fontSize: 13 };
export const th = { textAlign: 'left', borderBottom: `2px solid ${colors.border}`, padding: '6px 8px', color: colors.subtle, fontWeight: 600 };
export const td = { borderBottom: `1px solid ${colors.border}`, padding: '6px 8px', verticalAlign: 'top' };
export const num = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };

export const fmt = (n) => (n === null || n === undefined ? '–' : Number(n).toLocaleString('en-US'));

/** Starts a download of text as a file (the Custom UI iframe allows downloads from a click). */
export function downloadText(fileName, text, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export const errorText = (e) => String(e?.message ?? e);
