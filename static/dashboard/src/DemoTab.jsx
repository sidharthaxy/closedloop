// Demo: the 6-step story and "Move time forward". The slider counts days after the fix went live
// (the latest effective date on the board), sets settings.simDate and runs the same verification
// code as the daily trigger, as of that date. Verification runs in the job queue; this tab polls
// until the run it started has finished.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@forge/bridge';
import Range from '@atlaskit/range';
import Spinner from '@atlaskit/spinner';
import {
  Button, Card, H2, H3, Icon, IssueLink, LinkButton, Lozenge, Notice, P, Row, Small, Stack, dateText, errorText, fmt,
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
const BADGE_ACCENT = {
  success: 'var(--ds-icon-success, #6A9A23)', removed: 'var(--ds-icon-danger, #C9372C)', moved: 'var(--ds-icon-warning, #E06C00)',
  inprogress: 'var(--cl-brand)', default: 'var(--cl-border)',
};

function Steps({ steps }) {
  return (
    <div className="cl-steps">
      {steps.map((s) => {
        const state = s.done ? 'done' : s.current ? 'current' : 'todo';
        return (
          <div key={s.n} className={`cl-step ${state}`}>
            <span className={`cl-mark ${state}`}>{s.done ? <Icon name="check" size={14} stroke={3} /> : s.n}</span>
            <Stack gap="0" style={{ paddingTop: 4 }}>
              <P strong>{s.title}</P>
              <Small>{s.sub}</Small>
            </Stack>
          </div>
        );
      })}
    </div>
  );
}

const ACTIVE = new Set(['QUEUED', 'RUNNING', 'REMOVING']);
const FACTORY_POLLS = 240; // 10 minutes at 2.5 s

/** The demo factory's phases while it loads, and what the last load or removal did. */
function FactoryProgress({ factory, isDev }) {
  if (!factory || factory.status === 'REMOVED' && !factory.message) return null;
  if (factory.status === 'REMOVING') {
    return <Row gap="sm"><Spinner size="small" /><Small>Removing demo data: Jira issues, rows and pages…</Small></Row>;
  }
  const loading = factory.status === 'QUEUED' || factory.status === 'RUNNING';
  const failed = factory.status === 'FAILED' || factory.status === 'REMOVE_FAILED';
  return (
    <Stack gap="sm">
      {(loading || failed) && factory.steps?.length > 0 && (
        <Stack gap="xs">
          {factory.steps.map((s) => (
            <Row key={s.id} gap="sm" top>
              <span style={{ width: 16, flex: '0 0 16px', paddingTop: 2 }}>
                {s.status === 'DONE' ? <Icon name="check" size={14} stroke={3} />
                  : s.status === 'RUNNING' ? <Spinner size="small" />
                    : s.status === 'FAILED' ? <Icon name="alert" size={14} /> : <span className="cl-faint">·</span>}
              </span>
              <Stack gap="0">
                <Small>{s.label}</Small>
                {s.detail && (s.status === 'FAILED' || isDev) && <Small faint>{s.detail}</Small>}
              </Stack>
            </Row>
          ))}
        </Stack>
      )}
      {!loading && factory.message && (
        <Notice tone={failed ? 'danger' : factory.warnings?.length ? 'warn' : 'success'}>
          <Stack gap="xs">
            <P>{factory.message}</P>
            {factory.warnings?.length > 0 && <P>{factory.warnings.join(' ')}</P>}
            {factory.pageErrors?.length > 0 && <P>Pages not deleted: {factory.pageErrors.join('; ')}</P>}
            {factory.pagesInTrash > 0 && <P>{factory.pagesInTrash} page(s) are in the QMS space's trash: ClosedLoop could not purge them. Empty the trash before loading the demo again.</P>}
          </Stack>
        </Notice>
      )}
      {isDev && !loading && factory.sqlTotal > 0 && factory.status === 'DONE' && (
        <Small faint>SQL requests for this load: {factory.sqlTotal} ({Object.entries(factory.sql ?? {}).map(([k, v]) => `${k} ${v}`).join(', ')}).</Small>
      )}
      {isDev && factory.status === 'REMOVED' && factory.removeSql > 0 && (
        <Small faint>SQL requests for the removal: {factory.removeSql + (factory.removeResolverSql ?? 0)}.</Small>
      )}
    </Stack>
  );
}

function RunNotice({ run }) {
  if (!run) return null;
  const actions = { CLOSE_FIXED: ' → closed', REOPEN: ' → reopened', ESCALATE: ' → sent to a manager' };
  return (
    <Notice tone={run.status === 'ERRORS' ? 'danger' : 'info'} title={run.status === 'RUNNING' ? `Checking as of ${dateText(run.asOf)}…` : `Last check · ${dateText(run.asOf)}${run.simulated ? ' (simulated)' : ''}`}>
      <Stack gap="xs">
        <P>{run.status === 'RUNNING' ? `${run.batchesDone} of ${run.batches} batches done.` : run.message}</P>
        {run.verdicts?.length > 0 && (
          <P>
            {run.verdicts.map((v, i) => (
              <span key={`${v.key}-${v.checkpoint}`}>
                {i ? '; ' : ''}<IssueLink issueKey={v.key} /> day {v.checkpoint}: {VERDICT[v.verdict] ?? v.verdict}{actions[v.action] ?? ''}
              </span>
            ))}
          </P>
        )}
        {run.errors?.length > 0 && <P>Problems: {run.errors.map((e) => `${e.key}: ${e.message}`).join('; ')}</P>}
      </Stack>
    </Notice>
  );
}

/** Dev only: runs the daily trigger's work now, then shows the detection run it queued. */
function DailyNow() {
  const [state, setState] = useState(null);
  const run = async () => {
    setState({ loading: true });
    try {
      const r = await invoke('runDailyNow');
      if (r.error) { setState({ error: r.error }); return; }
      setState({ text: `Daily check run as of ${r.asOf}; detection queued. Show the result in a few seconds.` });
    } catch (e) {
      setState({ error: errorText(e) });
    }
  };
  const show = async () => {
    try {
      const r = await invoke('getDetectionRun');
      const d = r.run;
      setState({ text: d ? `Last detection (${d.reason}, as of ${d.asOf ?? '?'}, ${d.at}): ${d.message}` + (d.review?.length ? ` For review: ${d.review.map((x) => `${x.station} ${x.shift} ${x.defectCode} ${x.week}`).join(', ')}.` : '') : 'No detection run yet.' });
    } catch (e) {
      setState({ error: errorText(e) });
    }
  };
  return (
    <Card look="sunken" tight>
      <Stack gap="sm">
        <Row gap="sm"><Lozenge appearance="new">Dev only</Lozenge><H3>Daily check</H3></Row>
        <Small>Runs what the daily trigger runs (verification, then detection) as of the working date.</Small>
        <Row gap="sm">
          <Button loading={Boolean(state?.loading)} onClick={run}>Run the daily check now</Button>
          <Button appearance="subtle" onClick={show}>Show the last detection</Button>
        </Row>
        {state?.text && <Small>{state.text}</Small>}
        {state?.error && <Notice tone="danger">{state.error}</Notice>}
      </Stack>
    </Card>
  );
}

export default function DemoTab({ appState, refreshAppState }) {
  const [state, setState] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [day, setDay] = useState(null); // the slider's day while it is being moved
  const [wait, setWait] = useState(null); // { runId, polls } or { fixture: true, prevAt, polls }
  const [leftovers, setLeftovers] = useState(null); // dev only: { plan } | { result } | { loading }
  const [error, setError] = useState(null);
  const [stats, setStats] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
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
  const factory = state?.factory ?? null;
  // A load or removal started elsewhere (or before this tab opened) is followed too.
  useEffect(() => {
    if (factory && ACTIVE.has(factory.status) && !wait) setWait({ factory: true, polls: 0 });
  }, [factory, wait]);
  const done = wait && (
    wait.setup
      ? state && !state.pending?.length
      : wait.factory
      ? factory && !ACTIVE.has(factory.status)
      : wait.agent
      ? state?.agentFixture && state.agentFixture.at !== wait.prevAt && !['QUEUED', 'RUNNING'].includes(state.agentFixture.status)
      : wait.m7
      ? state?.fixture && state.fixture.at !== wait.prevAt && state.fixture.status !== 'RUNNING'
        && (!run || run.status !== 'RUNNING' || run.reason !== 'fixture')
      : run && run.runId === wait.runId && run.status !== 'RUNNING'
  );
  useEffect(() => {
    if (!wait) return undefined;
    if (done || wait.polls >= (wait.factory ? FACTORY_POLLS : MAX_POLLS)) {
      if (!done) setError(wait.factory ? 'The demo factory is still working. Open this tab again in a few minutes.' : 'The checks are taking longer than usual. Open this tab again in a minute.');
      setWait(null);
      if (wait.factory || wait.m7 || wait.agent) refreshAppState();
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
  const minDay = Math.min(todayDay, 0);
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
      setWait({ m7: true, prevAt: state?.fixture?.at ?? null, polls: 0 });
    } catch (e) {
      setError(errorText(e));
    }
    return null;
  };

  const updateDatabase = async () => {
    setError(null);
    try {
      await invoke('runSetup');
      setWait({ setup: true, polls: 0 });
    } catch (e) {
      setError(errorText(e));
    }
  };

  const loadFactory = async () => {
    setError(null);
    try {
      const r = await invoke('loadDemoFactory');
      if (r.error) return setError(r.error);
      if (r.needsSetup) return setError('The database is being updated first; try again in a minute.');
      await refresh();
      setWait({ factory: true, polls: 0 });
    } catch (e) {
      setError(errorText(e));
    }
    return null;
  };
  const removeFactory = async () => {
    setError(null);
    setConfirmRemove(false);
    try {
      const r = await invoke('removeDemoData');
      if (r.error) return setError(r.error);
      await refresh();
      setWait({ factory: true, polls: 0 });
    } catch (e) {
      setError(errorText(e));
    }
    return null;
  };

  const loadAgentFixture = async () => {
    setError(null);
    try {
      const r = await invoke('loadAgentFixture');
      if (r.error) return setError(r.error);
      if (r.needsSetup) return setError('The database is being updated first; try again in a minute.');
      await refresh();
      setWait({ agent: true, prevAt: null, polls: 0 });
    } catch (e) {
      setError(errorText(e));
    }
    return null;
  };

  const checkLeftovers = async () => {
    setError(null);
    setLeftovers({ loading: true });
    try {
      const r = await invoke('planTestLeftovers');
      if (r.error) { setLeftovers(null); return setError(r.error); }
      setLeftovers({ plan: r });
    } catch (e) {
      setLeftovers(null);
      setError(errorText(e));
    }
    return null;
  };
  const removeLeftovers = async () => {
    setError(null);
    const plan = leftovers?.plan;
    setLeftovers({ plan, removing: true });
    try {
      const r = await invoke('removeTestLeftovers', { fingerprint: plan?.fingerprint });
      if (r.error) { setLeftovers({ plan }); return setError(r.error); }
      setLeftovers({ result: r });
      await refresh();
    } catch (e) {
      setLeftovers({ plan });
      setError(errorText(e));
    }
    return null;
  };

  if (loadError) return <Notice tone="danger" title="Could not load the Demo tab">{loadError}</Notice>;
  if (!state) return <Spinner label="Loading" />;
  if (state.pending?.length) {
    return (
      <Notice tone="warn" title="ClosedLoop's database needs an update">
        <Stack gap="sm">
          <P>{state.pending.length} change{state.pending.length === 1 ? '' : 's'} to apply (this version added {state.pending.join(', ')}). It takes about a minute.</P>
          {error && <P>{error}</P>}
          <div><Button appearance="primary" loading={Boolean(wait?.setup)} disabled={busy} onClick={updateDatabase}>Update the database</Button></div>
        </Stack>
      </Notice>
    );
  }
  const noFix = origin === today && !state.cards.some((c) => c.effectiveDate);
  const factoryActive = Boolean(factory && ACTIVE.has(factory.status));
  const factoryLoaded = Boolean(factory && ['QUEUED', 'RUNNING', 'DONE', 'FAILED', 'REMOVING', 'REMOVE_FAILED'].includes(factory.status));
  const canRemove = Boolean(factory && ['DONE', 'FAILED', 'REMOVE_FAILED'].includes(factory.status));
  const pos = (d) => `${((d - minDay) / (maxDay - minDay)) * 100}%`;
  const doneCount = state.steps.filter((s) => s.done).length;

  return (
    <div data-tour-tab="demo">
    <div className="cl-split left">
      <Stack gap="lg">
        <Card>
          <Stack gap="lg">
            <Stack gap="xs">
              <H2>Try the whole story in 6 steps</H2>
              <Small>{doneCount} of 6 done</Small>
            </Stack>
            <Steps steps={state.steps} />
            <Stack gap="sm">
              {confirmRemove ? (
                <Notice tone="warn" title="Remove the demo data?">
                  <Stack gap="sm">
                    <P>
                      This deletes the demo&apos;s CAPA and training issues in Jira, its SOP pages, shift briefs and audit packs in Confluence,
                      every demo row, and the supervisors the demo set. The time slider goes back to today. Your own data stays.
                    </P>
                    <Row gap="sm">
                      <Button appearance="danger" onClick={removeFactory}>Remove demo data</Button>
                      <Button appearance="subtle" onClick={() => setConfirmRemove(false)}>Cancel</Button>
                    </Row>
                  </Stack>
                </Notice>
              ) : (
                <Row gap="sm" wrap>
                  <Button
                    appearance="primary" loading={Boolean(wait?.factory) && factoryActive && factory?.status !== 'REMOVING'}
                    disabled={busy || factoryLoaded} onClick={loadFactory}
                  >
                    Load demo factory
                  </Button>
                  <Button appearance="subtle" loading={factory?.status === 'REMOVING'} disabled={busy || !canRemove} onClick={() => setConfirmRemove(true)}>
                    Remove demo data
                  </Button>
                </Row>
              )}
              <FactoryProgress factory={factory} isDev={appState?.isDev} />
              <Small faint>
                Synthetic line data shaped like the Outside production line sample (L<i>n</i>_S<i>n</i> stations, a few defects per thousand
                parts), with roster, training, SOP pages and 10 past CAPAs. It goes through the real import, detection and verification
                code, and everything it adds is tagged demo.
              </Small>
            </Stack>
          </Stack>
        </Card>
        {appState?.isDev && (
          <Card look="sunken" tight>
            <Stack gap="sm">
              <Row gap="sm"><Lozenge appearance="new">Dev only</Lozenge><H3>Test fixture</H3></Row>
              <Small>
                Line L9 with two CAPAs whose SOP change is published and whose shift is 90% trained today. L9_S1 should hold at
                day 30 and 60 and be fixed at day 90; L9_S2, closed earlier as “operator error”, should be unclear at day 30 and
                not fixed at day 60. Remove it with Undo on the Data tab.
              </Small>
              <div><Button loading={Boolean(wait?.m7)} disabled={busy} onClick={loadFixture}>Load test fixture</Button></div>
              {state.fixture && <Small faint>{state.fixture.message || state.fixture.status}</Small>}
            </Stack>
          </Card>
        )}
        {appState?.isDev && (
          <Card look="sunken" tight>
            <Stack gap="sm">
              <Row gap="sm"><Lozenge appearance="new">Dev only</Lozenge><H3>Agent fixture</H3></Row>
              <Small>
                Line 2, stations L2_S35 to L2_S37, 12 weeks up to last week, through the real import and detection. Shift B at
                L2_S35 spikes on torque low and is 4 of 7 trained on SOP-L2-S35 v4; a test SOP page is added under SOPs.
                Remove it all with one Undo on the Data tab.
              </Small>
              <div><Button loading={Boolean(wait?.agent)} disabled={busy} onClick={loadAgentFixture}>Load agent fixture</Button></div>
              {state.agentFixture && <Small faint>{state.agentFixture.message || state.agentFixture.status}</Small>}
            </Stack>
          </Card>
        )}
        {appState?.isDev && <DailyNow />}
        {appState?.isDev && (
          <Card look="sunken" tight>
            <Stack gap="sm">
              <Row gap="sm"><Lozenge appearance="new">Dev only</Lozenge><H3>Test leftovers</H3></Row>
              <Small>
                Issues in the CAPA project, rows and imports that earlier tests left and that are not demo data (including imports from before Undo existed). Check lists them; nothing is
                removed until you click Remove. Issues are deleted (closed with a comment if Jira refuses).
              </Small>
              <div><Button loading={Boolean(leftovers?.loading)} disabled={busy || leftovers?.removing} onClick={checkLeftovers}>Check test leftovers</Button></div>
              {leftovers?.plan && (
                <Stack gap="xs">
                  <Small>Jira issues: {leftovers.plan.issues.map((i) => `${i.key} (${i.type}, ${i.status})`).join(', ') || 'none'}</Small>
                  <Small>CAPA rows: {leftovers.plan.capas.map((c) => `${c.key} ${c.station ?? ''} ${c.stage}`).join(', ') || 'none'}</Small>
                  <Small>With them: {Object.entries(leftovers.plan.rows).map(([k, v]) => `${v} ${k}`).join(', ')}</Small>
                  <Small>Empty stations: {leftovers.plan.stations.join(', ') || 'none'}</Small>
                  <Small>Undone imports: {leftovers.plan.imports.length ? `${leftovers.plan.imports.length} (${leftovers.plan.imports.join(', ')})` : 'none'}</Small>
                  <Small>
                    Imports from before Undo existed: {leftovers.plan.preBatch?.imports.length ? leftovers.plan.preBatch.imports.join(', ') : 'none'}
                    {leftovers.plan.preBatch?.production || leftovers.plan.preBatch?.defects ? ` · ${leftovers.plan.preBatch.production} production and ${leftovers.plan.preBatch.defects} bad-parts rows` : ''}
                  </Small>
                  <div><Button appearance="danger" loading={Boolean(leftovers.removing)} disabled={busy} onClick={removeLeftovers}>Remove these</Button></div>
                </Stack>
              )}
              {leftovers?.result && (
                <Small>
                  Deleted {leftovers.result.deleted.join(', ') || 'no issues'}
                  {leftovers.result.closed.length ? `; closed ${leftovers.result.closed.join(', ')}` : ''}
                  {'; rows: '}{Object.entries(leftovers.result.rows).map(([k, v]) => `${v} ${k}`).join(', ')}
                  {leftovers.result.errors.length ? `. Not done: ${leftovers.result.errors.join('; ')}` : '.'}
                </Small>
              )}
            </Stack>
          </Card>
        )}
      </Stack>

      <Stack gap="lg">
        <Card>
          <Stack gap="xl">
            <Row between top gap="lg">
              <Stack gap="xs">
                <H2>Move time forward</H2>
                <Small>ClosedLoop runs its real checks as if this many days had passed since the fix went live.</Small>
              </Stack>
              {!noFix && (
                <Stack gap="0" style={{ alignItems: 'flex-end', flex: '0 0 auto' }}>
                  <Row gap="xs" baseline><span className="cl-small cl-muted">Day</span><span className="cl-metric">{shownDay}</span></Row>
                  <Small faint>{dateText(addDays(origin, Math.max(shownDay, todayDay)))}</Small>
                </Stack>
              )}
            </Row>
            {noFix ? (
              <Notice tone="info">No fix has gone live yet, so there is nothing to check. The clock starts when the new SOP is live and 90% of the affected operators are trained.</Notice>
            ) : (
              <div data-tour="slider">
              <Stack gap="sm">
                <Range
                  min={minDay} max={maxDay} step={1} value={shownDay} isDisabled={busy}
                  onChange={(v) => onSlide(Math.max(Number(v), todayDay))}
                  aria-label="Days after the fix went live"
                />
                <div className="cl-marks">
                  <span style={{ left: pos(todayDay), transform: todayDay > minDay ? 'translateX(-50%)' : 'none' }}>
                    <Button appearance="subtle" spacing="compact" isDisabled={busy} isSelected={shownDay === todayDay} onClick={() => jump(todayDay)}>Today</Button>
                  </span>
                  {[30, 60, 90].filter((m) => m > todayDay + 4).map((m) => (
                    <span key={m} style={{ left: pos(m) }}>
                      <Button appearance="subtle" spacing="compact" isDisabled={busy} isSelected={shownDay === m} onClick={() => jump(m)}>Day {m}</Button>
                    </span>
                  ))}
                  <span style={{ left: '100%', transform: 'translateX(-100%)', top: 4 }}><Small faint>Day {maxDay}</Small></span>
                </div>
                {busy && !wait?.factory && !wait?.m7 && !wait?.agent && <Row gap="sm"><Spinner size="small" /><Small>Running the checks as of this date…</Small></Row>}
              </Stack>
              </div>
            )}
            {error && <Notice tone="danger">{error}</Notice>}
          </Stack>
        </Card>

        <Stack gap="md">
          {state.cards.map((c) => (
            <Card key={c.key} accent={BADGE_ACCENT[c.badge.appearance] ?? 'var(--cl-border)'} style={{ padding: '16px 20px 16px 24px' }}>
              <Row between gap="lg">
                <Stack gap="xs">
                  <P><IssueLink issueKey={c.key} /> <span className="cl-strong">· {c.where}</span>{c.note && <span className="cl-muted"> · {c.note}</span>}</P>
                  <P muted>{c.text}</P>
                </Stack>
                <div className="cl-none"><Lozenge appearance={c.badge.appearance} isBold>{c.badge.text}</Lozenge></div>
              </Row>
            </Card>
          ))}
          {!state.cards.length && <Card className="cl-empty"><P muted>No CAPA is being proven yet.</P></Card>}
        </Stack>

        <RunNotice run={run} />

        {state.verdicts.length > 0 && (
          <Stack gap="md">
            <div><LinkButton onClick={() => setStats((s) => !s)}>{stats ? 'Hide the statistics' : 'Show the statistics'}</LinkButton></div>
            {stats && (
              <Card flush>
                <table className="cl-table">
                  <thead>
                    <tr>
                      <th>CAPA</th><th>Check</th><th className="r">Parts</th><th className="r">Bad</th><th className="r">Per 100</th>
                      <th className="r">95% upper</th><th className="r">p</th><th>Verdict</th>
                    </tr>
                  </thead>
                  <tbody>
                    {state.verdicts.map((v) => (
                      <tr key={`${v.capaKey}-${v.effectiveDate}-${v.checkpoint}`}>
                        <td><IssueLink issueKey={v.capaKey} /></td>
                        <td><Small>Day {v.checkpoint} · {dateText(v.asOf)}{v.simulated ? ' (simulated)' : ''}</Small></td>
                        <td className="r">{fmt(v.n1)}</td>
                        <td className="r">{fmt(v.x1)}</td>
                        <td className="r">{per100(v.p1)}</td>
                        <td className="r">{per100(v.upper95)}</td>
                        <td className="r">{pv(v.pValue)}</td>
                        <td>{VERDICT[v.verdict] ?? v.verdict}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Card>
            )}
          </Stack>
        )}
      </Stack>
    </div>
    </div>
  );
}
