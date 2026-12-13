// The ClosedLoop panel on a CAPA ticket: the problem in one sentence, where it stands, the three
// numbers (normal, during the spike, after the fix), the likely cause with training by shift, the
// proposed SOP change, and the day 30/60/90 proof. "Show the statistics" opens the numbers behind it.
// The ticket comes from the invocation context; nothing here is invented: empty parts say what is
// still to come.

import React, { useEffect, useState } from 'react';
import { invoke, router } from '@forge/bridge';
import Spinner from '@atlaskit/spinner';
import {
  Button, Card, Columns, Eyebrow, H2, H3, LinkButton, Lozenge, Notice, P, Row, Small, Stack, dateText, errorText,
} from './ui.jsx';

const STEPS = ['Detected', 'Investigating', 'Fixing', 'Proving', 'Closed'];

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
          {value && <span className={`cl-small ${danger ? 'cl-danger' : 'cl-muted'}`}>per 100</span>}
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

function ChangeBox({ change }) {
  const pending = change.status === 'PENDING' || change.status === 'DRAFT';
  const title = pending ? `Proposed change to SOP step ${change.stepNo}`
    : change.failed ? `Last change to SOP step ${change.stepNo}, which did not hold` : `Change to SOP step ${change.stepNo}`;
  return (
    <Card>
      <Stack gap="md">
        <Row between gap="md">
          <H3>{title}</H3>
          {change.pageId && <LinkButton onClick={() => router.open(`/wiki/pages/viewpage.action?pageId=${change.pageId}`)}>Open SOP in Confluence</LinkButton>}
        </Row>
        {change.before && <div className="cl-diff now"><b className="cl-danger">NOW</b><span>{change.before}</span></div>}
        <div className="cl-diff new"><b className="cl-success">NEW</b>{change.after}</div>
        {change.reason && <Small>Why: {change.reason}</Small>}
        {pending ? (
          <Stack gap="sm">
            <Row gap="sm">
              <Button appearance="primary" disabled>Approve and publish</Button>
              <Button disabled>Reject with a reason</Button>
            </Row>
            <Small faint>Approving publishes the new SOP version and sends the training tasks. It comes with milestone 6.</Small>
          </Stack>
        ) : change.status === 'APPROVED' ? (
          <Small><span className={change.failed ? 'cl-muted' : 'cl-success cl-strong'}>Published as {change.sopCode} v{change.version}</span>{change.publishedOn ? ` on ${dateText(change.publishedOn)}` : ''}.</Small>
        ) : <Small>Rejected.</Small>}
      </Stack>
    </Card>
  );
}

export default function CapaPanel() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    document.documentElement.classList.add('cl-in-panel');
    invoke('getCapaPanel').then(setData).catch((e) => setError(errorText(e)));
  }, []);

  if (error) return <Notice tone="danger" title="Could not load ClosedLoop">{error}</Notice>;
  if (!data) return <Spinner label="Loading" />;
  if (data.error) return <Notice tone="info">{data.error}</Notice>;
  if (data.pending?.length) return <Notice tone="warn">ClosedLoop needs its setup run first: open the ClosedLoop page from the Apps menu.</Notice>;
  if (data.missing) return <Notice tone="info">ClosedLoop is not tracking {data.key}.</Notice>;

  const { headline, numbers, cause, change, proof } = data;

  return (
    <div className="cl-panel">
      <Row between>
        <Eyebrow>ClosedLoop</Eyebrow>
        <Row gap="sm">
          {data.simulated && <Lozenge appearance="moved">Simulated · {dateText(data.asOf)}</Lozenge>}
          <Lozenge appearance={data.stageLozenge.appearance} isBold>{data.stageLozenge.text}</Lozenge>
        </Row>
      </Row>

      <Stack gap="xs">
        <H2>{headline.title}</H2>
        <P muted>{headline.sub}</P>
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
          <P muted>Not found yet. Ask the ClosedLoop agent in Rovo Chat why this station’s bad parts went up.</P>
        )}
        {cause.proposedBy && <Small>{cause.proposedBy}</Small>}
        {cause.coverage.length > 0 && (
          <Card tight>
            <Stack gap="sm">
              <ShiftBars rows={cause.coverage} own={cause.ownShift?.shift} />
              {cause.coverageNote && <Small faint>{cause.coverageNote}</Small>}
            </Stack>
          </Card>
        )}
      </Stack>

      {change ? <ChangeBox change={change} /> : (
        <Card look="dashed" tight>
          <Stack gap="xs">
            <H3>SOP change</H3>
            <Small>No change proposed yet. The agent drafts one once the cause is found; a person approves it here.</Small>
          </Stack>
        </Card>
      )}

      <Stack gap="md">
        <H3>Proof that the fix held</H3>
        <Columns min={140} gap={12}>
          {proof.days.map((d) => {
            const waiting = d.badge.text === 'Waiting';
            return (
              <Card key={d.day} tight look={waiting ? 'dashed' : undefined}>
                <Stack gap="xs">
                  <Row between>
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
