// Detection on the Data tab (M4): "Run detection", the last run, and recent signals (CAPA, attached
// and WATCH). Detection runs in the job queue after each line data or defects import, and from the
// button; this section polls until the run it is waiting for has reported.

import React, { useEffect, useState } from 'react';
import { invoke, router } from '@forge/bridge';
import { Button, Notice, Section, colors, errorText, fmt, num, table, td, th } from './ui.jsx';

const POLL_MS = 3000;
const MAX_POLLS = 60;

const pct = (r) => {
  if (r === null || r === undefined) return '–';
  const v = Number(r) * 100;
  return `${v < 1 ? v.toFixed(3) : v.toFixed(2)}%`;
};
const RULE = { WE1_3SIGMA: '> 3σ', WE2_2OF3_2SIGMA: '2 of 3 > 2σ', WE3_8_ABOVE_CENTRE: '8 above centre' };
const STATUS = {
  CAPA: { text: 'CAPA opened', color: colors.danger },
  ATTACHED: { text: 'Attached', color: colors.text },
  WATCH: { text: 'Watch', color: '#7F5F01' },
  OPENING: { text: 'Opening…', color: colors.subtle },
};

function IssueLink({ issueKey }) {
  if (!issueKey) return '–';
  const href = `/browse/${issueKey}`;
  return <a href={href} onClick={(e) => { e.preventDefault(); router.open(href); }} style={{ color: colors.brand }}>{issueKey}</a>;
}

export default function DetectionSection({ detection, disabled, waitForImport, onRefresh, onWaitDone }) {
  const [wait, setWait] = useState(null); // { importId } or { prevAt }
  const [error, setError] = useState(null);
  const lastRun = detection?.lastRun ?? null;
  const signals = detection?.signals ?? [];

  useEffect(() => {
    if (waitForImport) setWait({ importId: waitForImport, polls: 0 });
  }, [waitForImport]);

  const arrived = wait && lastRun && lastRun.status !== 'RETRYING'
    && (wait.importId ? lastRun.importId === wait.importId : lastRun.at !== wait.prevAt);

  // Poll until the run we wait for has reported, for about three minutes at most.
  useEffect(() => {
    if (!wait) return undefined;
    if (arrived) {
      setWait(null);
      onWaitDone?.();
      return undefined;
    }
    if (wait.polls >= MAX_POLLS) {
      setWait(null);
      onWaitDone?.();
      setError('Detection is taking longer than usual. Click Refresh in a minute to see the result.');
      return undefined;
    }
    const t = setTimeout(async () => {
      await onRefresh();
      setWait((w) => (w ? { ...w, polls: (w.polls ?? 0) + 1 } : w));
    }, POLL_MS);
    return () => clearTimeout(t);
  }, [wait, arrived, onRefresh, onWaitDone]);

  const run = async () => {
    setError(null);
    try {
      const r = await invoke('runDetection');
      if (r.needsSetup) setError('The database is being updated first; click again in a minute.');
      else setWait({ prevAt: lastRun?.at ?? null, polls: 0 });
    } catch (e) {
      setError(errorText(e));
    }
  };

  const tone = !lastRun ? 'info' : lastRun.status === 'NEEDS_SETUP' || lastRun.status === 'ERRORS' ? 'danger' : 'info';

  return (
    <Section title="Detection" aside={<Button kind="subtle" disabled={disabled} onClick={onRefresh}>Refresh</Button>}>
      <p style={{ margin: '0 0 10px', fontSize: 13, color: colors.subtle }}>
        After each line data import ClosedLoop checks every station and shift with a p-chart (Western Electric rules
        1 to 3 against the 8 weeks before a spike), on the total defect rate and on each defect code with enough volume.
        Fewer than 5 expected defects gives a WATCH, not a CAPA. A spike on a station and defect code that already has
        an open CAPA is attached to it. Each week is checked once, when it arrives.
      </p>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        <Button disabled={disabled || Boolean(wait)} onClick={run}>{wait ? 'Detecting…' : 'Run detection'}</Button>
        {wait && <span style={{ fontSize: 13, color: colors.subtle }}>Waiting for the detection job…</span>}
      </div>
      {error && <Notice tone="danger">{error}</Notice>}
      {lastRun && (
        <Notice tone={tone}>
          <strong>Last run</strong> ({String(lastRun.at).slice(0, 16).replace('T', ' ')} UTC
          {lastRun.reason === 'import' ? ', after an import' : lastRun.reason === 'button' ? ', from the button' : ''}): {lastRun.message}
          {lastRun.created?.length > 0 && (
            <div style={{ marginTop: 6 }}>
              Opened: {lastRun.created.map((c, i) => (
                <span key={c.key}>{i ? ', ' : ''}<IssueLink issueKey={c.key} /> ({c.station} shift {c.shift}, {c.defectCode})</span>
              ))}
            </div>
          )}
          {lastRun.attached?.length > 0 && (
            <div style={{ marginTop: 4 }}>
              Attached to: {lastRun.attached.map((a, i) => <span key={a.key}>{i ? ', ' : ''}<IssueLink issueKey={a.key} /> (week {a.weeks.join(', ')})</span>)}
            </div>
          )}
          {lastRun.errors?.length > 0 && <div style={{ marginTop: 4 }}>Problems: {lastRun.errors.join('; ')}</div>}
        </Notice>
      )}
      {signals.length > 0 ? (
        <table style={{ ...table, marginTop: 8 }}>
          <thead>
            <tr>
              <th style={th}>Week</th><th style={th}>Station</th><th style={th}>Shift</th><th style={th}>Series</th>
              <th style={th}>Rule</th><th style={{ ...th, textAlign: 'right' }}>Defects / parts</th>
              <th style={{ ...th, textAlign: 'right' }}>Rate</th><th style={{ ...th, textAlign: 'right' }}>Baseline</th>
              <th style={{ ...th, textAlign: 'right' }}>Expected</th><th style={th}>Result</th><th style={th}>CAPA</th>
            </tr>
          </thead>
          <tbody>
            {signals.map((s) => {
              const st = STATUS[s.status] ?? { text: s.status, color: colors.text };
              return (
                <tr key={s.id}>
                  <td style={td}>{s.weekStart}</td>
                  <td style={td}>{s.stationCode ?? '–'}</td>
                  <td style={td}>{s.shift ?? '–'}</td>
                  <td style={td}>{s.seriesCode === '*' ? `Total (${s.defectCode})` : s.seriesCode}</td>
                  <td style={td}>{(s.details?.rules ?? [s.rule]).map((r) => RULE[r] ?? r).join(', ')}</td>
                  <td style={num}>{fmt(s.defects)} / {fmt(s.parts)}</td>
                  <td style={num}>{pct(s.rate)}</td>
                  <td style={num}>{pct(s.baselineRate)}</td>
                  <td style={num}>{s.details?.expectedDefects === undefined ? '–' : Number(s.details.expectedDefects).toFixed(1)}</td>
                  <td style={{ ...td, color: st.color, fontWeight: s.status === 'CAPA' ? 600 : 400 }}>{st.text}</td>
                  <td style={td}><IssueLink issueKey={s.capaKey} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <p style={{ fontSize: 13, color: colors.subtle }}>{detection ? 'No signals yet.' : 'Available after the database update.'}</p>
      )}
    </Section>
  );
}
