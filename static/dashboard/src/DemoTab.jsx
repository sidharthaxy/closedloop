// Demo: the 6-step story and "Move time forward". The slider counts days after the fix went live
// (the latest effective date on the board), sets settings.simDate and runs the same verification
// code as the daily trigger, as of that date. Verification runs in the job queue; this tab polls
// until the run it started has finished.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@forge/bridge';
import Range from '@atlaskit/range';
import Spinner from '@atlaskit/spinner';
import {
  Box, Button, Card, Heading, Inline, IssueLink, LinkButton, Lozenge, Notice, Stack, Subtle, Text,
  errorText, fmt, tableStyle, td, th, num, token, xcss,
} from './ui.jsx';

const POLL_MS = 2500;
const MAX_POLLS = 80;
const DEBOUNCE_MS = 700;
const DAY_MS = 86_400_000;
const addDays = (iso, d) => new Date(Date.parse(`${iso}T00:00:00Z`) + d * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);
const per100 = (r) => (r === null || r === undefined ? '–' : (r * 100 < 1 ? (r * 100).toFixed(2) : (r * 100).toFixed(1)));
const pv = (p) => (p === null || p === undefined ? '–' : p < 0.0001 ? Number(p).toExponential(1) : Number(p).toFixed(4));
const VERDICT = { NOT_ENOUGH_DATA: 'Not enough data', NOT_FIXED: 'Not fixed', INCONCLUSIVE: 'Unclear', HOLDING: 'Holding', FIXED: 'Fixed' };

function StepMark({ step }) {
  const size = 24;
  const base = {
    width: size, height: size, borderRadius: size / 2, display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    font: token('font.heading.xxsmall'), flex: '0 0 auto',
  };
  if (step.done) return <span aria-label="Done" style={{ ...base, background: token('color.background.success.bold'), color: token('color.text.inverse') }}>✓</span>;
  if (step.current) return <span style={{ ...base, background: token('color.background.brand.bold'), color: token('color.text.inverse') }}>{step.n}</span>;
  return <span style={{ ...base, background: token('color.background.neutral'), color: token('color.text.subtle') }}>{step.n}</span>;
}

function Steps({ steps }) {
  return (
    <Stack space="space.100">
      {steps.map((s) => (
        <Card key={s.n} look={s.current ? 'selected' : 'plain'}>
          <Inline space="space.150" alignBlock="center">
            <StepMark step={s} />
            <Stack space="space.025">
              <Text weight="bold">{s.title}</Text>
              <Subtle>{s.sub}</Subtle>
            </Stack>
          </Inline>
        </Card>
      ))}
    </Stack>
  );
}

function RunNotice({ run }) {
  if (!run) return null;
  const actions = { CLOSE_FIXED: ' → closed', REOPEN: ' → reopened', ESCALATE: ' → sent to a manager' };
  return (
    <Notice tone={run.status === 'ERRORS' ? 'danger' : 'info'} title={run.status === 'RUNNING' ? `Checking as of ${run.asOf}…` : `Last check: as of ${run.asOf}${run.simulated ? ' (simulated)' : ''}`}>
      <Stack space="space.050">
        <Text>{run.status === 'RUNNING' ? `${run.batchesDone} of ${run.batches} batches done.` : run.message}</Text>
        {run.verdicts?.length > 0 && (
          <Text>
            {run.verdicts.map((v, i) => (
              <span key={`${v.key}-${v.checkpoint}`}>
                {i ? '; ' : ''}<IssueLink issueKey={v.key} /> day {v.checkpoint}: {VERDICT[v.verdict] ?? v.verdict}{actions[v.action] ?? ''}
              </span>
            ))}
          </Text>
        )}
        {run.errors?.length > 0 && <Text>Problems: {run.errors.map((e) => `${e.key}: ${e.message}`).join('; ')}</Text>}
      </Stack>
    </Notice>
  );
}

export default function DemoTab({ appState, refreshAppState }) {
  const [state, setState] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [day, setDay] = useState(null); // the slider's day while it is being moved
  const [wait, setWait] = useState(null); // { runId, polls } or { fixture: true, prevAt, polls }
  const [error, setError] = useState(null);
  const [stats, setStats] = useState(false);
  const timer = useRef(null);

  const refresh = useCallback(async () => {
    try {
      setState(await invoke('getDemo'));
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);
  useEffect(() => () => clearTimeout(timer.current), []);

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
      if (!done) setError('The checks are taking longer than usual. Open this tab again in a minute.');
      setWait(null);
      if (wait.fixture) refreshAppState();
      return undefined;
    }
    const t = setTimeout(async () => {
      await refresh();
      setWait((w) => (w ? { ...w, polls: w.polls + 1 } : w));
    }, POLL_MS);
    return () => clearTimeout(t);
  }, [wait, done, refresh, refreshAppState]);

  const today = state?.today ?? appState?.today ?? null;
  const origin = state?.origin ?? today;
  const savedDate = state?.simDate ?? today;
  const savedDay = origin && savedDate ? daysBetween(origin, savedDate) : 0;
  const todayDay = origin && today ? daysBetween(origin, today) : 0;
  const maxDay = Math.max(120, todayDay + 30);
  const shownDay = day ?? savedDay;
  const busy = Boolean(wait);

  const apply = async (targetDay) => {
    setError(null);
    const date = addDays(origin, Math.max(targetDay, todayDay));
    if (date === savedDate) { setDay(null); return; }
    try {
      const r = await invoke('setSimDate', { date });
      if (r.error) { setError(r.error); setDay(null); return; }
      if (r.needsSetup) { setError('The database is being updated first; try again in a minute.'); setDay(null); return; }
      await refreshAppState();
      await refresh();
      setDay(null); // follow the saved date only once it has been read back, so the slider never jumps
      if (r.run.status === 'RUNNING') setWait({ runId: r.run.runId, polls: 0 });
    } catch (e) {
      setError(errorText(e));
      setDay(null);
    }
  };
  const onSlide = (v) => {
    setDay(v);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => apply(v), DEBOUNCE_MS);
  };
  const jump = (d) => { clearTimeout(timer.current); setDay(d); apply(d); };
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

  if (loadError) return <Notice tone="danger" title="Could not load the Demo tab">{loadError}</Notice>;
  if (!state) return <Spinner label="Loading" />;
  if (state.pending?.length) return <Notice tone="warn">Open the Setup tab and run setup first.</Notice>;
  const noFix = origin === today && !state.cards.some((c) => c.effectiveDate);
  const marks = [30, 60, 90];
  const pos = (d) => `${((d - Math.min(todayDay, 0)) / (maxDay - Math.min(todayDay, 0))) * 100}%`;

  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(260px, 1fr) minmax(0, 2fr)', gap: token('space.300'), alignItems: 'start' }}>
      <Stack space="space.150">
        <Heading size="small" as="h2">Try the whole story in 6 steps</Heading>
        <Steps steps={state.steps} />
        <Inline space="space.100" shouldWrap>
          <Button disabled title="The demo factory comes with milestone 8">{state.steps[0]?.done ? 'Reload demo factory' : 'Load demo factory'}</Button>
          <Button appearance="subtle" disabled title="The demo factory comes with milestone 8">Remove demo data</Button>
        </Inline>
        <Subtle>The demo factory is not built yet: it comes with milestone 8.</Subtle>
        {appState?.isDev && (
          <Card look="sunken">
            <Stack space="space.100">
              <Text weight="bold">Development only: test fixture</Text>
              <Subtle>
                Line L9 with two CAPAs whose SOP change is published and whose shift is 90% trained today. L9_S1 should hold at
                day 30 and 60 and be fixed at day 90; L9_S2, closed earlier as “operator error”, should be unclear at day 30 and
                not fixed at day 60. Remove it with Undo on the Data tab. Hidden in production.
              </Subtle>
              <Box><Button loading={Boolean(wait?.fixture)} disabled={busy} onClick={loadFixture}>Load test fixture</Button></Box>
              {state.fixture && <Subtle>{state.fixture.message || state.fixture.status}</Subtle>}
            </Stack>
          </Card>
        )}
      </Stack>

      <Card>
        <Stack space="space.250">
          <Stack space="space.050">
            <Heading size="small" as="h2">Move time forward</Heading>
            <Text color="color.text.subtle">ClosedLoop runs its real checks as if this many days had passed since the fix went live.</Text>
          </Stack>
          {noFix ? (
            <Notice tone="info">No fix has gone live yet, so there is nothing to check. The clock starts when the new SOP is live and 90% of the affected operators are trained.</Notice>
          ) : (
            <Stack space="space.100">
              <Inline spread="space-between" alignBlock="center">
                <Text weight="bold">Day {shownDay} after the fix</Text>
                {busy && !wait?.fixture ? <Inline space="space.075" alignBlock="center"><Spinner size="small" /><Subtle>Running the checks…</Subtle></Inline>
                  : <Subtle>{addDays(origin, Math.max(shownDay, todayDay))}</Subtle>}
              </Inline>
              <Range
                min={Math.min(todayDay, 0)} max={maxDay} step={1} value={shownDay} isDisabled={busy}
                onChange={(v) => onSlide(Math.max(Number(v), todayDay))}
                aria-label="Days after the fix went live"
              />
              <div style={{ position: 'relative', height: 32 }}>
                <span style={{ position: 'absolute', left: pos(todayDay), transform: todayDay > 0 ? 'translateX(-50%)' : 'none' }}>
                  <Button appearance="subtle" spacing="compact" isDisabled={busy} onClick={() => jump(todayDay)}>Today</Button>
                </span>
                {marks.filter((m) => m > todayDay + 4).map((m) => (
                  <span key={m} style={{ position: 'absolute', left: pos(m), transform: 'translateX(-50%)' }}>
                    <Button appearance="subtle" spacing="compact" isDisabled={busy} isSelected={shownDay === m} onClick={() => jump(m)}>Day {m}</Button>
                  </span>
                ))}
                <span style={{ position: 'absolute', right: 0, top: 4 }}><Subtle>Day {maxDay}</Subtle></span>
              </div>
            </Stack>
          )}
          {error && <Notice tone="danger">{error}</Notice>}
          <Stack space="space.100">
            {state.cards.map((c) => (
              <Card key={c.key}>
                <Inline spread="space-between" alignBlock="center" space="space.200">
                  <Stack space="space.025">
                    <Text>
                      <Text weight="bold"><IssueLink issueKey={c.key} /> · {c.where}</Text>
                      {c.note && <Text color="color.text.subtle"> · {c.note}</Text>}
                    </Text>
                    <Text>{c.text}</Text>
                  </Stack>
                  <Box xcss={xcss({ flexShrink: 0 })}><Lozenge appearance={c.badge.appearance}>{c.badge.text}</Lozenge></Box>
                </Inline>
              </Card>
            ))}
            {!state.cards.length && <Subtle size="medium">No CAPA is being proven yet.</Subtle>}
          </Stack>
          <RunNotice run={run} />
          {state.verdicts.length > 0 && (
            <Stack space="space.100">
              <Box><LinkButton onClick={() => setStats((s) => !s)}>{stats ? 'Hide the statistics' : 'Show the statistics'}</LinkButton></Box>
              {stats && (
                <table style={tableStyle}>
                  <thead>
                    <tr>
                      <th style={th}>CAPA</th><th style={th}>Check</th><th style={{ ...th, textAlign: 'right' }}>Parts</th>
                      <th style={{ ...th, textAlign: 'right' }}>Bad</th><th style={{ ...th, textAlign: 'right' }}>Per 100</th>
                      <th style={{ ...th, textAlign: 'right' }}>95% upper</th><th style={{ ...th, textAlign: 'right' }}>p</th><th style={th}>Verdict</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.verdicts.map((v) => (
                      <tr key={`${v.capaKey}-${v.effectiveDate}-${v.checkpoint}`}>
                        <td style={td}><IssueLink issueKey={v.capaKey} /></td>
                        <td style={td}>Day {v.checkpoint}, {v.asOf}{v.simulated ? ' (simulated)' : ''}</td>
                        <td style={num}>{fmt(v.n1)}</td>
                        <td style={num}>{fmt(v.x1)}</td>
                        <td style={num}>{per100(v.p1)}</td>
                        <td style={num}>{per100(v.upper95)}</td>
                        <td style={num}>{pv(v.pValue)}</td>
                        <td style={td}>{VERDICT[v.verdict] ?? v.verdict}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </Stack>
          )}
        </Stack>
      </Card>
    </div>
  );
}
