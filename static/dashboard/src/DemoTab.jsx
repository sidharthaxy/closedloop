// Demo tab (M7): the time slider, the CAPAs being verified and their verdicts. The slider sets
// settings.simDate and runs the same verification code as the daily trigger, as of that date.
// Verification runs in the job queue; this tab polls until the run it started has finished.

import React, { useCallback, useEffect, useState } from 'react';
import { invoke, router } from '@forge/bridge';
import { Button, Notice, Section, colors, errorText, fmt, num, table, td, th } from './ui.jsx';

const POLL_MS = 2500;
const MAX_POLLS = 80;
const SLIDER_DAYS = 150;
const DAY_MS = 86_400_000;
const addDays = (iso, d) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
const pct = (r) => {
  if (r === null || r === undefined) return '–';
  const v = Number(r) * 100;
  return `${v < 1 ? v.toFixed(3) : v.toFixed(2)}%`;
};
const pv = (p) => (p === null || p === undefined ? '–' : p < 0.0001 ? Number(p).toExponential(1) : Number(p).toFixed(4));

const VERDICT = {
  NOT_ENOUGH_DATA: { text: 'Not enough data', color: colors.subtle },
  NOT_FIXED: { text: 'Not fixed', color: colors.danger },
  INCONCLUSIVE: { text: 'Inconclusive', color: '#7F5F01' },
  HOLDING: { text: 'Holding', color: colors.success },
  FIXED: { text: 'Fixed', color: colors.success },
};
const STAGE = {
  INVESTIGATE: 'Investigate', VERIFY: 'Verify', WAIT: 'Waiting (past day 90)', ESCALATED: 'Escalated',
  CLOSED: 'Closed: fixed', CLOSED_MANUAL: 'Closed by hand (still verified)', UNDONE: 'Closed: import undone', DELETED: 'Deleted in Jira',
};

function IssueLink({ issueKey }) {
  const href = `/browse/${issueKey}`;
  return <a href={href} onClick={(e) => { e.preventDefault(); router.open(href); }} style={{ color: colors.brand }}>{issueKey}</a>;
}

function VerdictText({ v }) {
  if (!v) return '–';
  const s = VERDICT[v.verdict] ?? { text: v.verdict, color: colors.text };
  return <span style={{ color: s.color, fontWeight: 600 }}>{s.text}</span>;
}

export default function DemoTab({ appState, refreshAppState }) {
  const [state, setState] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [day, setDay] = useState(0);
  const [touched, setTouched] = useState(false);
  const [wait, setWait] = useState(null); // { runId, polls } or { fixture: true, prevAt, polls }
  const [error, setError] = useState(null);
  const [focus, setFocus] = useState('');

  const today = appState?.today ?? null;
  const refresh = useCallback(async () => {
    try {
      setState(await invoke('getVerificationState'));
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  // The slider follows the working date until someone moves it.
  useEffect(() => {
    if (!touched && today) setDay(appState?.simDate ? daysBetween(today, appState.simDate) : 0);
  }, [appState, today, touched]);

  const run = state?.run ?? null;
  const done = wait && (
    wait.fixture
      ? state?.fixture && state.fixture.at !== wait.prevAt && state.fixture.status !== 'RUNNING'
        && (!run || run.status !== 'RUNNING' || run.reason !== 'fixture')
      : run && run.runId === wait.runId && run.status !== 'RUNNING'
  );
  useEffect(() => {
    if (!wait) return undefined;
    if (done || wait.polls >= MAX_POLLS) {
      if (!done) setError('Verification is taking longer than usual. Click Refresh in a minute.');
      setWait(null);
      return undefined;
    }
    const t = setTimeout(async () => {
      await refresh();
      setWait((w) => (w ? { ...w, polls: w.polls + 1 } : w));
    }, POLL_MS);
    return () => clearTimeout(t);
  }, [wait, done, refresh]);

  const target = today ? addDays(today, day) : null;
  const apply = async (date = target) => {
    setError(null);
    try {
      const r = await invoke('setSimDate', { date });
      if (r.error) return setError(r.error);
      if (r.needsSetup) return setError('The database is being updated first; try again in a minute.');
      // Follow the stored date again only once it has been read back; before that the slider
      // would jump to the old date for a moment.
      await refreshAppState();
      setTouched(false);
      await refresh();
      if (r.run.status === 'RUNNING') setWait({ runId: r.run.runId, polls: 0 });
    } catch (e) {
      setError(errorText(e));
    }
    return null;
  };
  const verifyNow = async () => {
    setError(null);
    try {
      const r = await invoke('runVerification');
      if (r.needsSetup) return setError('The database is being updated first; try again in a minute.');
      await refresh();
      if (r.run.status === 'RUNNING') setWait({ runId: r.run.runId, polls: 0 });
    } catch (e) {
      setError(errorText(e));
    }
    return null;
  };
  const loadFixture = async () => {
    setError(null);
    try {
      const r = await invoke('loadM7Fixture');
      if (r.error) return setError(r.error);
      if (r.needsSetup) return setError('The database is being updated first; try again in a minute.');
      setWait({ fixture: true, prevAt: state?.fixture?.at ?? null, polls: 0 });
    } catch (e) {
      setError(errorText(e));
    }
    return null;
  };

  const capas = state?.capas ?? [];
  const withE = capas.filter((c) => c.effectiveDate);
  const focusCapa = withE.find((c) => c.key === focus) ?? withE[0] ?? null;
  const busy = Boolean(wait);
  const checkpointDate = (cp) => (focusCapa ? addDays(focusCapa.effectiveDate, cp) : null);

  return (
    <div>
      {loadError && <Notice tone="danger">Could not load the Demo tab: {loadError}</Notice>}
      {state?.pending?.length > 0 && <Notice tone="warn">The database needs an update first: open the Setup tab and run setup.</Notice>}

      <Section
        title="Time slider"
        aside={<Button kind="subtle" disabled={busy} onClick={refresh}>Refresh</Button>}
      >
        <p style={{ margin: '0 0 10px', fontSize: 13, color: colors.subtle }}>
          Move the date forward and ClosedLoop runs the same verification as the daily check, as of that date: it reads
          only weeks up to the date, evaluates every checkpoint (day 30, 60, 90, 120 after the effective date) that has
          come due, posts the numbers to Jira, and closes, reopens or escalates. Back to today clears the date; what was
          done on a simulated date stays, marked simulated.
        </p>
        {today && (
          <>
            <label htmlFor="sim-day" style={{ display: 'block', fontSize: 14, marginBottom: 4 }}>
              Date: <strong>{target}</strong> ({day === 0 ? 'today' : `today + ${day} days`})
            </label>
            <input
              id="sim-day"
              type="range"
              min={0}
              max={SLIDER_DAYS}
              step={1}
              value={day}
              disabled={busy}
              onChange={(e) => { setTouched(true); setDay(Number(e.target.value)); }}
              style={{ width: '100%' }}
            />
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginTop: 8 }}>
              <Button disabled={busy || target === (appState?.simDate ?? today)} onClick={() => apply()}>
                {busy && !wait?.fixture ? 'Verifying…' : `Go to ${target}`}
              </Button>
              <Button kind="subtle" disabled={busy} onClick={verifyNow}>Run verification now</Button>
              {focusCapa && (
                <span style={{ fontSize: 13, display: 'inline-flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                  Jump to a checkpoint of
                  <select value={focusCapa.key} onChange={(e) => setFocus(e.target.value)} disabled={busy} aria-label="CAPA">
                    {withE.map((c) => <option key={c.key} value={c.key}>{c.key} ({c.stationCode})</option>)}
                  </select>
                  {[30, 60, 90, 120].map((cp) => {
                    const d = checkpointDate(cp);
                    const off = daysBetween(today, d);
                    return (
                      <Button
                        key={cp}
                        kind="subtle"
                        disabled={busy || off < 0 || off > 400}
                        title={d}
                        onClick={() => { setTouched(true); setDay(Math.min(off, SLIDER_DAYS)); apply(d); }}
                      >
                        Day {cp}
                      </Button>
                    );
                  })}
                </span>
              )}
            </div>
          </>
        )}
        {error && <Notice tone="danger">{error}</Notice>}
        {run && (
          <Notice tone={run.status === 'ERRORS' ? 'danger' : 'info'}>
            <strong>{run.status === 'RUNNING' ? 'Verifying' : 'Last verification'}</strong> as of {run.asOf}
            {run.simulated ? ' (simulated)' : ''}, {run.reason === 'daily' ? 'daily check' : run.reason === 'slider' ? 'time slider' : run.reason}:{' '}
            {run.status === 'RUNNING' ? `${run.batchesDone} of ${run.batches} batches done…` : run.message}
            {run.verdicts?.length > 0 && (
              <div style={{ marginTop: 6 }}>
                {run.verdicts.map((v, i) => (
                  <span key={`${v.key}-${v.checkpoint}`}>
                    {i ? '; ' : ''}<IssueLink issueKey={v.key} /> day {v.checkpoint}: <VerdictText v={v} />
                    {v.action === 'CLOSE_FIXED' ? ' → closed' : v.action === 'REOPEN' ? ' → reopened' : v.action === 'ESCALATE' ? ' → escalated' : ''}
                  </span>
                ))}
              </div>
            )}
            {run.errors?.length > 0 && <div style={{ marginTop: 4 }}>Problems: {run.errors.map((e) => `${e.key}: ${e.message}`).join('; ')}</div>}
          </Notice>
        )}
      </Section>

      <Section title="CAPAs being verified">
        {capas.length ? (
          <table style={table}>
            <thead>
              <tr>
                <th style={th}>CAPA</th><th style={th}>Station</th><th style={th}>Code</th><th style={th}>Stage</th>
                <th style={th}>Effective date</th><th style={{ ...th, textAlign: 'right' }}>Day</th>
                <th style={th}>Last verdict</th><th style={th}>Next check</th><th style={{ ...th, textAlign: 'right' }}>Reopens</th>
              </tr>
            </thead>
            <tbody>
              {capas.map((c) => (
                <tr key={c.key}>
                  <td style={td}><IssueLink issueKey={c.key} /></td>
                  <td style={td}>{c.stationCode ?? '–'} {c.shift ? `shift ${c.shift}` : ''}</td>
                  <td style={td}>{c.defectCode}</td>
                  <td style={td}>{STAGE[c.stage] ?? c.stage}{c.escalated && c.stage !== 'ESCALATED' ? ' (escalated)' : ''}</td>
                  <td style={td}>
                    {c.effectiveDate ?? <span style={{ color: colors.subtle }}>Not started: {c.eReason ?? 'not checked yet.'}</span>}
                  </td>
                  <td style={num}>{c.day ?? '–'}</td>
                  <td style={td}>
                    {c.lastVerdict ? (
                      <>
                        <VerdictText v={c.lastVerdict} /> <span style={{ fontSize: 12, color: colors.subtle }}>day {c.lastVerdict.checkpoint}{c.lastVerdict.simulated ? ', simulated' : ''}</span>
                      </>
                    ) : '–'}
                  </td>
                  <td style={td}>{c.next ? `Day ${c.next.day}, ${c.next.date}` : '–'}</td>
                  <td style={num}>{fmt(c.reopenCount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p style={{ fontSize: 13, color: colors.subtle }}>{state ? 'No CAPAs yet.' : 'Loading…'}</p>}
      </Section>

      <Section title="Recent verdicts">
        {state?.verdicts?.length ? (
          <table style={table}>
            <thead>
              <tr>
                <th style={th}>CAPA</th><th style={{ ...th, textAlign: 'right' }}>Day</th><th style={th}>Check date</th>
                <th style={{ ...th, textAlign: 'right' }}>Parts (n1)</th><th style={{ ...th, textAlign: 'right' }}>Defects (x1)</th>
                <th style={{ ...th, textAlign: 'right' }}>p1</th><th style={{ ...th, textAlign: 'right' }}>Upper 95%</th>
                <th style={{ ...th, textAlign: 'right' }}>p-value</th><th style={th}>Verdict</th>
              </tr>
            </thead>
            <tbody>
              {state.verdicts.map((v) => (
                <tr key={`${v.capaKey}-${v.effectiveDate}-${v.checkpoint}`}>
                  <td style={td}><IssueLink issueKey={v.capaKey} /></td>
                  <td style={num}>{v.checkpoint}</td>
                  <td style={td}>{v.asOf}{v.simulated ? ' (simulated)' : ''}</td>
                  <td style={num}>{fmt(v.n1)}</td>
                  <td style={num}>{fmt(v.x1)}</td>
                  <td style={num}>{pct(v.p1)}</td>
                  <td style={num}>{pct(v.upper95)}</td>
                  <td style={num}>{pv(v.pValue)}</td>
                  <td style={td}><VerdictText v={v} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p style={{ fontSize: 13, color: colors.subtle }}>No verdicts yet.</p>}
      </Section>

      {appState?.isDev && (
        <Section title="Development only: M7 test fixture">
          <p style={{ margin: '0 0 10px', fontSize: 13, color: colors.subtle }}>
            Line L9 with two CAPAs whose SOP change is approved and published and whose shift is 90% trained today:
            L9_S1 should be Holding at day 30 and 60 and Fixed at day 90; L9_S2, closed earlier as "operator error",
            should be Inconclusive at day 30 and come back Not fixed at day 60. Future weeks stay hidden until the slider
            reaches them. Remove it with Undo import on the Data tab. Hidden in production.
          </p>
          <Button kind="subtle" disabled={busy} onClick={loadFixture}>{wait?.fixture ? 'Loading…' : 'Load M7 test fixture'}</Button>
          {state?.fixture && (
            <Notice tone={state.fixture.status === 'DONE' ? 'info' : 'danger'}>{state.fixture.message || state.fixture.status}</Notice>
          )}
        </Section>
      )}
    </div>
  );
}
