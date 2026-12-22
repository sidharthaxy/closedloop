// The ClosedLoop panel on a CAPA ticket: the problem in one sentence, where it stands, the three
// numbers (normal, during the spike, after the fix), the likely cause with training by shift, the
// proposed SOP change, and the day 30/60/90 proof. "Show the statistics" opens the numbers behind it.
// The ticket comes from the invocation context; nothing here is invented: empty parts say what is
// still to come.

import React, { useEffect, useRef, useState } from 'react';
import { invoke, rovo, router } from '@forge/bridge';
import Spinner from '@atlaskit/spinner';
import {
  AGENT_FALLBACK, Button, Card, Columns, Eyebrow, H2, H3, IssueLink, LinkButton, Loading, Lozenge, Notice, P, Row, Skeleton, Small, Stack, dateText,
  errorText, useAskAgent,
} from './ui.jsx';

const STEPS = ['Detected', 'Investigating', 'Fixing', 'Proving', 'Closed'];

/**
 * The investigation filled in here when Rovo is not on for the site (or a person prefers it): the
 * root cause and the SOP step to change. The server runs the agent's own actions, so the same rules
 * apply (no blame-only cause, a systemic cause for operator error, one step, no invented numbers).
 */
function InvestigationForm({ onSaved, onCancel, rovoOff }) {
  const [form, setForm] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(false);
  const [v, setV] = useState({ category: '', systemicCause: '', reasoning: '', stepNo: '', newText: '', reason: '', keepRecordedCause: false });
  useEffect(() => {
    invoke('getInvestigationForm').then((r) => {
      if (r?.ok === false) { setError(r.message); return; }
      setForm(r);
      if (r.causeOnRecord) setV((x) => ({ ...x, keepRecordedCause: true }));
    }).catch((e) => setError(errorText(e)));
  }, []);
  const set = (k) => (e) => setV((x) => ({ ...x, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const step = form?.steps.find((s) => String(s.stepNo) === String(v.stepNo));
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const r = await invoke('submitInvestigation', v);
      if (r?.ok === false) {
        setError(r.causeSaved ? `The root cause is saved. The SOP change was not: ${r.message}` : r.message);
        if (r.causeSaved) setV((x) => ({ ...x, keepRecordedCause: true }));
      } else onSaved();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setSaving(false);
    }
  };
  if (!form) return error ? <Notice tone="danger">{error}</Notice> : <Spinner size="small" label="Loading the form" />;
  const keep = v.keepRecordedCause && form.causeOnRecord;
  return (
    <Card tight>
      <Stack gap="sm">
        <H3>Record the investigation</H3>
        <Small>{rovoOff ? 'Rovo is not turned on for this site, so fill in what the agent would. ' : ''}The same rules apply: a cause that only blames a person is refused, and the new step can only use numbers that are in the SOP or this CAPA's data. A person still approves the change.</Small>
        {form.causeOnRecord && (
          <label className="cl-check"><input type="checkbox" checked={v.keepRecordedCause} onChange={set('keepRecordedCause')} /> Keep the root cause on record: {form.causeOnRecord.systemicCause}</label>
        )}
        {!keep && (
          <>
            <label htmlFor="cl-inv-cat"><Small strong>Cause category</Small></label>
            <select id="cl-inv-cat" className="cl-input" value={v.category} onChange={set('category')}>
              <option value="">Choose…</option>
              {form.categories.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </select>
            <label htmlFor="cl-inv-sys"><Small strong>Systemic cause</Small></label>
            <textarea id="cl-inv-sys" className="cl-input" rows={2} maxLength={2000} value={v.systemicCause} onChange={set('systemicCause')}
              placeholder="What in the method, tooling or organisation let the defect happen" />
            <label htmlFor="cl-inv-why"><Small strong>Why (optional)</Small></label>
            <textarea id="cl-inv-why" className="cl-input" rows={2} maxLength={4000} value={v.reasoning} onChange={set('reasoning')} />
          </>
        )}
        <label htmlFor="cl-inv-step"><Small strong>SOP step to change{form.sopTitle ? ` (${form.sopTitle})` : ''}</Small></label>
        {form.steps.length ? (
          <select id="cl-inv-step" className="cl-input" value={v.stepNo} onChange={set('stepNo')}>
            <option value="">Choose…</option>
            {form.steps.map((s) => <option key={s.stepNo} value={s.stepNo}>Step {s.stepNo}: {s.instruction.slice(0, 80)}</option>)}
            <option value={form.steps.length + 1}>Add step {form.steps.length + 1}</option>
          </select>
        ) : <Small>The SOP page for this station could not be read. Open the Setup tab and run its checks.</Small>}
        {step && <Small faint>Now: {step.instruction}</Small>}
        <label htmlFor="cl-inv-new"><Small strong>New wording of the step</Small></label>
        <textarea id="cl-inv-new" className="cl-input" rows={3} maxLength={1500} value={v.newText} onChange={set('newText')} />
        <label htmlFor="cl-inv-reason"><Small strong>Reason for the change, with the numbers behind it</Small></label>
        <textarea id="cl-inv-reason" className="cl-input" rows={2} maxLength={2000} value={v.reason} onChange={set('reason')} />
        {error && <Notice tone="danger">{error}</Notice>}
        <Row gap="sm">
          <Button appearance="primary" loading={saving} disabled={saving || !form.steps.length} onClick={save}>Save as a draft change</Button>
          {onCancel && <Button appearance="subtle" disabled={saving} onClick={onCancel}>Cancel</Button>}
        </Row>
      </Stack>
    </Card>
  );
}

/** The panel's shape while it loads: stage, headline, progress, the three numbers and the proof days. */
function PanelSkeleton() {
  return (
    <Loading label="Loading ClosedLoop" className="cl-panel">
      <Row between><Skeleton w={72} h={10} /><Skeleton w={88} h={16} r={3} /></Row>
      <Stack gap="xs"><Skeleton w="85%" h={18} /><Skeleton w="60%" h={12} /></Stack>
      <div className="cl-progress">{STEPS.map((x) => <div key={x}><Skeleton h={4} r={2} /><Skeleton w="70%" h={10} /></div>)}</div>
      <Columns min={150} gap={12}>
        {[0, 1, 2].map((i) => (
          <Card key={i} tight><Stack gap="xs"><Skeleton w="50%" h={10} /><Skeleton w="40%" h={24} /><Skeleton w="70%" h={10} /></Stack></Card>
        ))}
      </Columns>
      <Stack gap="sm"><Skeleton w={110} h={14} /><Skeleton h={12} /><Skeleton w="75%" h={12} /></Stack>
      <Stack gap="sm">
        <Skeleton w={160} h={14} />
        <Columns min={140} gap={12}>{[30, 60, 90].map((d) => <Card key={d} tight><Stack gap="xs"><Skeleton w={56} h={14} /><Skeleton w="80%" h={10} /></Stack></Card>)}</Columns>
      </Stack>
    </Loading>
  );
}

function Progress({ index }) {
  return (
    <div className="cl-progress" role="list" aria-label="Where this problem stands">
      {STEPS.map((label, i) => (
        <div key={label} role="listitem" className={i < index ? 'done' : i === index ? 'current' : ''} aria-current={i === index ? 'step' : undefined}>
          <i />
          <span>{label}</span>
        </div>
      ))}
    </div>
  );
}

function NumberCard({ label, value, sub, tone }) {
  const danger = tone === 'danger';
  return (
    <Card tight look={danger ? 'danger' : value ? undefined : 'dashed'}>
      <Stack gap="xs">
        <span className={`cl-small ${danger ? 'cl-danger' : 'cl-muted'}`}>{label}</span>
        <Row gap="xs" baseline>
          <span className={`cl-metric-sm ${danger ? 'cl-danger' : value ? '' : 'cl-faint'}`}>{value ?? 'Not yet'}</span>
          {value && <span className={`cl-small ${danger ? 'cl-danger' : 'cl-muted'}`}>per 100 parts</span>}
        </Row>
        <span className={`cl-small ${danger ? 'cl-danger' : 'cl-faint'}`}>{sub ?? '–'}</span>
      </Stack>
    </Card>
  );
}

function ShiftBars({ rows, own }) {
  return (
    <Stack gap="sm">
      {rows.map((r) => {
        const low = r.pct !== null && r.pct < 90;
        const mine = r.shift === own;
        return (
          <div key={r.shift} style={{ display: 'grid', gridTemplateColumns: '64px 1fr 48px', alignItems: 'center', gap: 12 }}>
            <span className={`cl-small ${mine ? 'cl-strong' : 'cl-muted'}`} style={{ color: mine ? 'var(--cl-text)' : undefined }}>Shift {r.shift}</span>
            <div className="cl-bar" role="img" aria-label={`Shift ${r.shift}: ${r.pct ?? 0}% trained (${r.trained} of ${r.active})`}>
              <span style={{ width: `${r.pct ?? 0}%`, background: low ? 'var(--ds-background-warning-bold, #FBC828)' : 'var(--ds-background-success-bold, #5B7F24)' }} />
            </div>
            <span className={`cl-small cl-num ${mine ? 'cl-strong' : ''}`} style={{ textAlign: 'right' }}>{r.pct === null ? '–' : `${r.pct}%`}</span>
          </div>
        );
      })}
    </Stack>
  );
}

const wikiPage = (id) => `/wiki/pages/viewpage.action?pageId=${id}`;

/**
 * What a click left to say that the reloaded panel does not already show: an error, or warnings
 * (something done only in part). Successes show as the panel's own state, once.
 */
function Outcome({ result }) {
  if (!result) return null;
  if (result.ok === false) return <Notice tone="danger">{result.message}</Notice>;
  if (result.warnings?.length) {
    return (
      <Notice tone="warn" title="Done, with a problem">
        <Stack gap="xs">{result.warnings.map((w) => <Small key={w}>{w}</Small>)}</Stack>
      </Notice>
    );
  }
  return null;
}

/** Keeps only what Outcome shows: errors and warnings. */
const leftover = (r) => (r?.ok === false ? r : r?.warnings?.length ? { warnings: r.warnings } : null);

const openSetup = () => router.navigate({ target: 'module', moduleKey: 'closedloop-global', path: '/setup' });

function FollowUp({ change, onChanged }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const retry = async () => {
    setBusy(true);
    try {
      const r = await invoke('retryFollowUp', { changeId: change.id });
      setResult(leftover(r));
      await onChanged();
    } catch (e) {
      setResult({ ok: false, message: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stack gap="sm">
      {change.tasks.length > 0 && (
        <Stack gap="xs">
          {change.tasks.map((x) => (
            <Small key={x.key}>
              Training task <IssueLink issueKey={x.key} /> · Shift {x.shift} · {x.operators} operator{x.operators === 1 ? '' : 's'}
              {x.assignee ? ` · assigned to ${x.assignee}` : ''}{x.note ? ` · ${x.note}` : ''}
              {x.noSupervisor && (
                <> · No supervisor for Shift {x.shift}. Set one in <LinkButton onClick={openSetup}>Setup</LinkButton> to assign this task.</>
              )}
            </Small>
          ))}
        </Stack>
      )}
      {change.brief?.id && (
        <div><LinkButton onClick={() => router.open(wikiPage(change.brief.id))}>Shift brief in English and Hindi</LinkButton></div>
      )}
      {change.followUpErrors.length > 0 && (
        <Notice tone="warn" title="Some follow-up steps did not finish" actions={[]}>
          <Stack gap="xs">
            {change.followUpErrors.map((e) => <Small key={e}>{e}</Small>)}
            <div><Button onClick={retry} loading={busy}>Retry</Button></div>
          </Stack>
        </Notice>
      )}
      <Outcome result={result} />
    </Stack>
  );
}

function ChangeBox({ change, onChanged }) {
  const [busy, setBusy] = useState(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [result, setResult] = useState(null);
  const pending = change.status === 'PENDING' || change.status === 'DRAFT';
  const title = pending || change.status === 'STALE' || change.status === 'REJECTED' ? `Proposed change to SOP step ${change.stepNo}`
    : change.failed ? `Last change to SOP step ${change.stepNo}, which did not hold` : `Change to SOP step ${change.stepNo}`;

  const decide = async (kind, payload) => {
    setBusy(kind);
    setResult(null);
    try {
      const r = await invoke(kind === 'approve' ? 'approveSopChange' : 'rejectSopChange', { changeId: change.id, ...payload });
      setResult(leftover(r));
      if (r.ok !== false) setRejecting(false);
      await onChanged(); // also after a refusal: someone else may have decided meanwhile
    } catch (e) {
      setResult({ ok: false, message: errorText(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card>
      <Stack gap="md">
        <Row between wrap gap="sm">
          <H3>{title}</H3>
          {change.pageId && <LinkButton onClick={() => router.open(wikiPage(change.pageId))}>Open SOP in Confluence</LinkButton>}
        </Row>
        {change.before && <div className="cl-diff now"><b className="cl-danger">NOW</b><span>{change.before}</span></div>}
        <div className="cl-diff new"><b className="cl-success">NEW</b>{change.after}</div>
        {change.reason && <Small>Why: {change.reason}</Small>}

        {pending && !rejecting && (
          <Stack gap="sm">
            <Row gap="sm" wrap>
              <Button appearance="primary" loading={busy === 'approve'} disabled={Boolean(busy)} onClick={() => decide('approve', {})}>Approve and publish</Button>
              <Button disabled={Boolean(busy)} onClick={() => { setRejecting(true); setResult(null); }}>Reject with a reason</Button>
            </Row>
            <Small faint>Approving publishes step {change.stepNo} as a new version of {change.sopCode} in Confluence under your name, then creates the training tasks and the shift brief.</Small>
          </Stack>
        )}
        {pending && rejecting && (
          <Stack gap="sm">
            <label className="cl-small cl-strong" htmlFor="cl-reject">Why is this change wrong? The agent reads this when it redrafts.</label>
            <textarea id="cl-reject" className="cl-input" rows={3} maxLength={1000} value={reason} onChange={(e) => setReason(e.target.value)}
              placeholder="For example: 24 Nm is the spec for M8 bolts; these hinges use M10 at 45 Nm." />
            <Row gap="sm" wrap>
              <Button appearance="danger" loading={busy === 'reject'} disabled={Boolean(busy) || reason.trim().length < 10} onClick={() => decide('reject', { reason })}>Reject</Button>
              <Button appearance="subtle" disabled={Boolean(busy)} onClick={() => setRejecting(false)}>Cancel</Button>
            </Row>
          </Stack>
        )}
        {change.status === 'PUBLISHING' && <Row gap="sm"><Spinner size="small" /><Small>Being published in Confluence…</Small></Row>}
        {change.status === 'STALE' && <Notice tone="warn" title="Not published">{change.staleText}</Notice>}
        {change.status === 'REJECTED' && (
          <Small><span className="cl-strong" style={{ color: 'var(--cl-text)' }}>Rejected:</span> {String(change.rejectReason ?? 'no reason recorded').replace(/[.!?\s]+$/, '')}. The CAPA is back to Investigating; the agent reads this reason when it redrafts.</Small>
        )}
        {change.status === 'APPROVED' && (
          <Stack gap="sm">
            <Small><span className={change.failed ? 'cl-muted' : 'cl-success cl-strong'}>Published as {change.sopCode} v{change.version}</span>{change.publishedOn ? ` on ${dateText(change.publishedOn)}` : ''}.</Small>
            {!change.failed && <FollowUp change={change} onChanged={onChanged} />}
          </Stack>
        )}
        <Outcome result={result} />
      </Stack>
    </Card>
  );
}

/** Training on the new SOP version, per shift, with "Mark trained" for each shift's supervisor. */
function TrainingCard({ training, own, onChanged }) {
  const [open, setOpen] = useState(null);
  const [picked, setPicked] = useState([]);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const shift = training.shifts.find((x) => x.shift === open) ?? null;
  const toggle = (id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const save = async () => {
    setBusy(true);
    try {
      const r = await invoke('markTrained', { shift: open, operatorIds: picked });
      setResult(leftover(r));
      if (r.ok !== false) {
        setOpen(null);
        setPicked([]);
        await onChanged();
      }
    } catch (e) {
      setResult({ ok: false, message: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <Stack gap="md">
        <Row between wrap gap="sm">
          <H3>Training on {training.sop}</H3>
          <Small faint>90% of shift {own} starts the clock</Small>
        </Row>
        <ShiftBars rows={training.shifts} own={own} />
        {training.clock && (training.clock.started
          ? <Notice tone="success">{training.clock.text}</Notice>
          : training.clock.waiting
            ? <Row gap="sm"><Spinner size="small" /><Small>{training.clock.text}</Small></Row>
            : <Small>{training.clock.text}</Small>)}
        <Row gap="sm" wrap>
          {training.shifts.filter((x) => x.toTrain.length > 0).map((x) => (
            <Button key={x.shift} appearance={open === x.shift ? 'primary' : 'default'} disabled={!x.canMark}
              onClick={() => { setOpen(open === x.shift ? null : x.shift); setPicked([]); setResult(null); }}>
              Mark shift {x.shift} trained
            </Button>
          ))}
        </Row>
        {training.shifts.filter((x) => x.toTrain.length > 0 && !x.canMark).map((x) => (
          <Small key={x.shift} faint>Only shift {x.shift}’s supervisor ({x.supervisor}) can mark training for that shift.</Small>
        ))}
        {shift && (
          <Card look="sunken" tight>
            <Stack gap="sm">
              <Row between>
                <Small>Shift {shift.shift}: {shift.toTrain.length} still to train on {training.sop}. Tick who was trained today.</Small>
                <LinkButton onClick={() => setPicked(picked.length === shift.toTrain.length ? [] : [...shift.toTrain])}>
                  {picked.length === shift.toTrain.length ? 'Clear' : 'Select all'}
                </LinkButton>
              </Row>
              <div className="cl-checks">
                {shift.toTrain.map((id) => (
                  <label key={id}><input type="checkbox" checked={picked.includes(id)} onChange={() => toggle(id)} /> {id}</label>
                ))}
              </div>
              <div><Button appearance="primary" loading={busy} disabled={!picked.length} onClick={save}>Mark {picked.length || ''} trained</Button></div>
            </Stack>
          </Card>
        )}
        <Outcome result={result} />
        <Small faint>Operator ids only. Marking writes the training records for {training.sop}, the same records the effective date reads.</Small>
      </Stack>
    </Card>
  );
}

const POLL_MS = 2500;
const POLL_FOR_MS = 60_000;
const AGENT_POLL_MS = 8000;
const AGENT_POLL_FOR_MS = 20 * 60_000;
const WAITING_TOO_LONG = {
  effectiveDate: 'Setting the effective date is taking longer than usual. ClosedLoop finishes it in the background.',
  publishing: 'Publishing in Confluence is taking longer than usual.',
};

/**
 * Close this CAPA (M9). With proof (a FIXED day-90 check) anyone can move it to Done. Without proof
 * only a project administrator can, with a systemic root cause and a written reason; "operator error"
 * alone never qualifies. The same rule guards the Done transition in Jira itself.
 */
function CloseCard({ close, onChanged }) {
  const [writing, setWriting] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState(null);
  const submit = async (withReason) => {
    setBusy(true);
    setResult(null);
    try {
      const r = await invoke('closeCapa', { reason: withReason ? reason : '' });
      setResult(r);
      if (r.ok) { setWriting(false); await onChanged(); }
    } catch (e) {
      setResult({ ok: false, message: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  const packs = close.auditPacks ?? [];

  return (
    <Card look={close.closed ? undefined : 'dashed'} tight>
      <Stack gap="sm">
        <H3>{close.closed ? 'Closed' : 'Close this CAPA'}</H3>
        {!close.closed && close.fixed && (
          <Stack gap="sm">
            <Small>The day-90 check is FIXED: the data proves the fix held.</Small>
            <div><Button appearance="primary" loading={busy} onClick={() => submit(false)}>Move to Done</Button></div>
          </Stack>
        )}
        {!close.closed && !close.fixed && (
          <Stack gap="sm">
            <Small>
              No proof yet. A CAPA closes when its day-90 check is FIXED. A project or Jira administrator can close it without proof,
              with a systemic root cause and a written reason; “operator error” alone never qualifies. Jira enforces the same rule.
            </Small>
            {close.cause
              ? <Small>Root cause on record: <span className="cl-strong">{close.cause.label}</span>{close.cause.systemicCause ? ` · ${close.cause.systemicCause}` : ''}</Small>
              : <Small>Root cause on record: none yet.</Small>}
            {close.problems.length > 0 && !writing && (
              <ul className="cl-keylist">{close.problems.filter((x) => !/reason/.test(x)).map((x) => <li key={x}><span className="cl-danger">{x}</span></li>)}</ul>
            )}
            {close.isManager && !writing && (
              <div><Button onClick={() => { setWriting(true); setResult(null); }}>Close without proof…</Button></div>
            )}
            {writing && (
              <Stack gap="sm">
                <label className="cl-small cl-strong" htmlFor="cl-close-reason">Why close without proof? This goes on the CAPA and at the top of its audit pack.</label>
                <textarea id="cl-close-reason" className="cl-input" rows={3} maxLength={2000} value={reason} onChange={(e) => setReason(e.target.value)}
                  placeholder="For example: the station was removed from the line on 1 Feb, so no more parts can be measured." />
                <Row gap="sm" wrap>
                  <Button appearance="danger" loading={busy} disabled={busy || reason.trim().length < 30} onClick={() => submit(true)}>Close without proof</Button>
                  <Button appearance="subtle" disabled={busy} onClick={() => setWriting(false)}>Cancel</Button>
                </Row>
              </Stack>
            )}
          </Stack>
        )}
        {result && !result.ok && (
          <Notice tone="danger" title="Not closed">
            {result.problems?.length ? <ul className="cl-keylist">{result.problems.map((x) => <li key={x}>{x}</li>)}</ul> : result.message}
          </Notice>
        )}
        {result?.ok && <Small><span className="cl-success cl-strong">{result.message}</span></Small>}
        {packs.length > 0 && (
          <Stack gap="xs">
            <P strong>Audit pack{packs.length === 1 ? '' : 's'}</P>
            {packs.map((p) => (
              <Small key={`${p.basis}-${p.decidedOn}`}>
                {p.url ? <LinkButton onClick={() => router.open(p.url)}>{p.title}</LinkButton>
                  : <span>{p.basis === 'MANAGER' ? 'Closed without proof' : 'FIXED'} on {dateText(p.decidedOn)}: the page is being written…</span>}
              </Small>
            ))}
          </Stack>
        )}
      </Stack>
    </Card>
  );
}

export default function CapaPanel() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(false);
  const [slow, setSlow] = useState(null);
  const load = async () => {
    try {
      setData(await invoke('getCapaPanel'));
    } catch (e) {
      setError(errorText(e));
    }
  };
  const [rovoOn, setRovoOn] = useState(null);
  const [investigating, setInvestigating] = useState(false);
  useEffect(() => {
    document.documentElement.classList.add('cl-in-panel');
    load();
    Promise.resolve().then(() => rovo.isEnabled()).then((on) => setRovoOn(Boolean(on))).catch(() => setRovoOn(null));
  }, []);

  // An audit pack still to be written (a FIXED close made by the daily check, without a person
  // present) is written now, as you, then the panel reloads to show its link.
  const unwritten = (data?.close?.auditPacks ?? []).some((p) => !p.url);
  useEffect(() => {
    if (!unwritten) return;
    invoke('writeAuditPacks').then((r) => { if (r?.written?.length) load(); }).catch(() => null);
  }, [unwritten]);

  // A click that finishes in the background (the verification job setting the effective date, or
  // someone else publishing) leaves waitingFor set: poll quietly until it lands, then stop.
  const waitingFor = data?.waitingFor ?? null;
  const started = useRef(null);
  useEffect(() => {
    if (!waitingFor) { started.current = null; setSlow(null); return undefined; }
    if (!started.current) started.current = Date.now();
    if (Date.now() - started.current > POLL_FOR_MS) { setSlow(waitingFor); return undefined; }
    const t = setTimeout(load, POLL_MS);
    return () => clearTimeout(t);
  }, [data]);
  // The agent works in the Rovo chat beside this panel (it records a cause, drafts or redrafts the SOP
  // change): while the CAPA is open for investigation, re-read quietly so its work shows without a
  // page reload. Stops after AGENT_POLL_FOR_MS, and never while a click above is still finishing.
  const mountedAt = useRef(Date.now());
  const investigatingNow = data?.stage === 'DETECTED' || data?.stage === 'INVESTIGATING';
  useEffect(() => {
    if (!investigatingNow || waitingFor || Date.now() - mountedAt.current > AGENT_POLL_FOR_MS) return undefined;
    const t = setTimeout(() => { if (typeof document === 'undefined' || !document.hidden) load(); else setData((d) => (d ? { ...d } : d)); }, AGENT_POLL_MS);
    return () => clearTimeout(t);
  }, [data]);
  // After an install or upgrade the database is updated first (about a minute): try again by itself.
  useEffect(() => {
    if (!data?.updating) return undefined;
    const t = setTimeout(load, 8000);
    return () => clearTimeout(t);
  }, [data]);
  const [checking, setChecking] = useState(false);
  const agent = useAskAgent();
  const checkAgain = async () => {
    started.current = Date.now();
    setSlow(null);
    setChecking(true);
    await load();
    setChecking(false);
  };

  if (error) return <Notice tone="danger" title="Could not load ClosedLoop">{error}</Notice>;
  if (!data) return <PanelSkeleton />;
  if (data.updating) return <Notice tone="info" title="Updating ClosedLoop">ClosedLoop is updating its database after an install or upgrade. This takes about a minute; this panel continues by itself.</Notice>;
  if (data.error) return <Notice tone="info">{data.error}</Notice>;
  if (data.pending?.length) return <Notice tone="warn">ClosedLoop needs its setup run first: open the ClosedLoop page from the Apps menu.</Notice>;
  if (data.missing) return <Notice tone="info">ClosedLoop is not tracking {data.key}.</Notice>;

  const { headline, numbers, cause, change, proof } = data;

  return (
    <div className="cl-panel">
      <Row between wrap gap="sm">
        <Eyebrow>ClosedLoop</Eyebrow>
        <Row gap="xs" wrap>
          {data.simulated && <Lozenge appearance="moved">Simulated · {dateText(data.asOf)}</Lozenge>}
          <Lozenge appearance={data.stageLozenge.appearance} isBold>{data.stageLozenge.text}</Lozenge>
        </Row>
      </Row>

      {slow && (
        <Notice tone="warn" title="Still working">
          <Stack gap="xs">
            <Small>{WAITING_TOO_LONG[slow]}</Small>
            <div><Button loading={checking} onClick={checkAgain}>Check again</Button></div>
          </Stack>
        </Notice>
      )}

      <Stack gap="xs">
        <H2>{headline.title}</H2>
        <P muted>{headline.sub}</P>
      </Stack>

      <Stack gap="xs">
        <div>
          <Button spacing="compact" loading={Boolean(agent.busy)} onClick={() => agent.ask(`Investigate ${data.key} and propose a root cause.`)}>
            Ask the agent about this CAPA
          </Button>
        </div>
        {agent.failed && <Small>{AGENT_FALLBACK}</Small>}
      </Stack>

      <Progress index={data.progress} />

      <Columns min={150} gap={12}>
        <NumberCard label="Normal" value={numbers.normal.value} sub={numbers.normal.sub} />
        <NumberCard label="During the spike" value={numbers.spike.value} sub={numbers.spike.sub} tone="danger" />
        <NumberCard label="After the fix" value={numbers.after.value} sub={numbers.after.sub} />
      </Columns>

      <Stack gap="sm">
        <H3>Likely cause</H3>
        {cause.text ? <P>{cause.text}</P> : (
          <P muted>{rovoOn === false
            ? 'Not found yet. Rovo is not turned on for this site: record the investigation below.'
            : 'Not found yet. Ask the ClosedLoop agent in Rovo Chat why this station’s bad parts went up.'}</P>
        )}
        {cause.proposedBy && <Small>{cause.proposedBy}</Small>}
        {data.canInvestigate && rovoOn !== false && !investigating && (
          <div>
            <button type="button" className="cl-linkbtn cl-actionlink" onClick={() => setInvestigating(true)}>
              Record the cause yourself<span className="cl-chev" aria-hidden="true">›</span>
            </button>
          </div>
        )}
        {data.canInvestigate && (rovoOn === false || investigating) && (
          <InvestigationForm rovoOff={rovoOn === false} onSaved={() => { setInvestigating(false); load(); }} onCancel={rovoOn === false ? null : () => setInvestigating(false)} />
        )}
        {!cause.training && cause.coverage.length > 0 && (
          <Card tight>
            <Stack gap="sm">
              <ShiftBars rows={cause.coverage} own={cause.ownShift?.shift} />
              {cause.coverageNote && <Small faint>{cause.coverageNote}</Small>}
            </Stack>
          </Card>
        )}
      </Stack>

      {change ? <ChangeBox change={change} onChanged={load} /> : !(data.canInvestigate && (rovoOn === false || investigating)) && (
        <Card look="dashed" tight>
          <Stack gap="xs">
            <H3>SOP change</H3>
            <Small>{rovoOn === false
              ? 'No change proposed yet. Record the investigation above; a person approves the change here.'
              : 'No change proposed yet. The agent drafts one once the cause is found, or record the cause yourself above; a person approves it here.'}</Small>
          </Stack>
        </Card>
      )}

      {cause.training && <TrainingCard training={cause.training} own={cause.ownShift?.shift} onChanged={load} />}

      <Stack gap="md">
        <H3>Proof that the fix held</H3>
        <Columns min={140} gap={12}>
          {proof.days.map((d) => {
            const waiting = d.badge.text === 'Waiting';
            return (
              <Card key={d.day} tight look={waiting ? 'dashed' : undefined}>
                <Stack gap="xs">
                  <Row between wrap gap="xs">
                    <P strong>Day {d.day}</P>
                    {!waiting && <Lozenge appearance={d.badge.appearance} isBold>{d.badge.text}</Lozenge>}
                  </Row>
                  <Small faint={waiting}>{waiting && !proof.effectiveDate ? 'Waiting' : d.text}{d.simulated ? ' · simulated' : ''}</Small>
                </Stack>
              </Card>
            );
          })}
        </Columns>
        {proof.effectiveDate && <P>{proof.sentence}</P>}
        {!proof.effectiveDate && proof.eReason && <P>The clock has not started: {proof.eReason}</P>}
        <Small>{proof.note}</Small>
      </Stack>

      {data.close && <CloseCard close={data.close} onChanged={load} />}

      <hr className="cl-divider" />
      <Stack gap="sm">
        <div><LinkButton onClick={() => setOpen((o) => !o)}>{open ? 'Hide the statistics' : 'Show the statistics'}</LinkButton></div>
        {open && (
          <Card look="sunken" tight>
            <Stack gap="xs">{data.stats.map((s) => <Small key={s}>{s}</Small>)}</Stack>
          </Card>
        )}
      </Stack>
    </div>
  );
}
