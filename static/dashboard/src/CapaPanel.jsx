// The ClosedLoop panel on a CAPA ticket: the problem in one sentence, where it stands, the three
// numbers (normal, during the spike, after the fix), the likely cause with training by shift, the
// proposed SOP change, and the day 30/60/90 proof. "Show the statistics" opens the numbers behind it.
// The ticket comes from the invocation context; nothing here is invented: empty parts say what is
// still to come.

import React, { useEffect, useState } from 'react';
import { invoke, router } from '@forge/bridge';
import { ProgressTracker } from '@atlaskit/progress-tracker';
import Spinner from '@atlaskit/spinner';
import {
  Box, Button, Card, Columns, Heading, Inline, LinkButton, Lozenge, Notice, Stack, Subtle, Text, errorText, token, xcss,
} from './ui.jsx';

const STEPS = ['Detected', 'Investigating', 'Fixing', 'Proving', 'Closed'];

function Number3({ label, value, unit = 'per 100', sub, look, danger }) {
  return (
    <Card look={look}>
      <Stack space="space.025">
        <Text size="small" color={danger ? 'color.text.danger' : 'color.text.subtle'}>{label}</Text>
        <Inline space="space.050" alignBlock="baseline">
          <span style={{ font: token('font.heading.large'), color: token(danger ? 'color.text.danger' : value ? 'color.text' : 'color.text.subtlest') }}>{value ?? 'Not yet'}</span>
          {value && <Text color={danger ? 'color.text.danger' : 'color.text'}>{unit}</Text>}
        </Inline>
        <Text size="small" color={danger ? 'color.text.danger' : 'color.text.subtle'}>{sub ?? '–'}</Text>
      </Stack>
    </Card>
  );
}

function ShiftBars({ rows, own }) {
  return (
    <Stack space="space.075">
      {rows.map((r) => {
        const low = r.pct !== null && r.pct < 90;
        return (
          <div key={r.shift} style={{ display: 'grid', gridTemplateColumns: '64px 1fr 44px', alignItems: 'center', gap: token('space.150') }}>
            <Text weight={r.shift === own ? 'bold' : 'regular'}>Shift {r.shift}</Text>
            <div
              role="img" aria-label={`Shift ${r.shift}: ${r.pct ?? 0}% trained (${r.trained} of ${r.active})`}
              style={{ height: 8, background: token('color.background.neutral'), borderRadius: 4, overflow: 'hidden' }}
            >
              <div style={{ width: `${r.pct ?? 0}%`, height: '100%', borderRadius: 4, background: token(low ? 'color.chart.warning.bold' : 'color.chart.success.bold') }} />
            </div>
            <Text weight={r.shift === own ? 'bold' : 'regular'} align="end">{r.pct === null ? '–' : `${r.pct}%`}</Text>
          </div>
        );
      })}
    </Stack>
  );
}

function ChangeBox({ change }) {
  const line = (bg, tag, tagColor, text, strike) => (
    <Box xcss={xcss({ backgroundColor: bg, borderRadius: 'radius.medium', padding: 'space.150' })}>
      <Text>
        <Text weight="bold" color={tagColor}>{tag} · </Text>
        <span style={{ textDecoration: strike ? 'line-through' : 'none' }}>{text}</span>
      </Text>
    </Box>
  );
  const pending = change.status === 'PENDING' || change.status === 'DRAFT';
  return (
    <Card>
      <Stack space="space.150">
        <Inline spread="space-between" alignBlock="center">
          <Heading size="xsmall" as="h3">{pending ? 'Proposed change' : change.failed ? 'Last change, which did not hold:' : 'Change'} {change.failed ? 'SOP' : 'to SOP'} step {change.stepNo}</Heading>
          {change.pageId && <LinkButton onClick={() => router.open(`/wiki/pages/viewpage.action?pageId=${change.pageId}`)}>Open SOP in Confluence</LinkButton>}
        </Inline>
        {change.before && line('color.background.danger', 'NOW', 'color.text.danger', change.before, true)}
        {line('color.background.success', 'NEW', 'color.text.success', change.after, false)}
        {change.reason && <Text color="color.text.subtle">Why: {change.reason}</Text>}
        {pending ? (
          <Stack space="space.100">
            <Inline space="space.100">
              <Button appearance="primary" disabled>Approve and publish</Button>
              <Button disabled>Reject with a reason</Button>
            </Inline>
            <Subtle>Approving publishes the new SOP version and sends the training tasks. It comes with milestone 6.</Subtle>
          </Stack>
        ) : change.status === 'APPROVED' ? (
          <Text color="color.text.success">
            Published as {change.sopCode} v{change.version}{change.publishedOn ? ` on ${change.publishedOn}` : ''}.
          </Text>
        ) : <Text color="color.text.subtle">Rejected.</Text>}
      </Stack>
    </Card>
  );
}

export default function CapaPanel() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { invoke('getCapaPanel').then(setData).catch((e) => setError(errorText(e))); }, []);

  if (error) return <Notice tone="danger" title="Could not load ClosedLoop">{error}</Notice>;
  if (!data) return <Spinner label="Loading" />;
  if (data.error) return <Notice tone="info">{data.error}</Notice>;
  if (data.pending?.length) return <Notice tone="warn">ClosedLoop needs its setup run first: open the ClosedLoop page from the Apps menu.</Notice>;
  if (data.missing) return <Notice tone="info">ClosedLoop is not tracking {data.key}.</Notice>;

  const { headline, numbers, cause, change, proof } = data;
  const items = STEPS.map((label, i) => ({
    id: label, label, percentageComplete: i < data.progress ? 100 : 0,
    status: i < data.progress ? 'visited' : i === data.progress ? 'current' : 'unvisited',
  }));

  return (
    <Box xcss={xcss({ padding: 'space.050' })}>
      <Stack space="space.250">
        <Inline spread="space-between" alignBlock="center">
          <Text size="small" weight="bold" color="color.text.subtle">CLOSEDLOOP</Text>
          <Inline space="space.100" alignBlock="center">
            {data.simulated && <Lozenge appearance="moved">Simulated date {data.asOf}</Lozenge>}
            <Lozenge appearance={data.stageLozenge.appearance} isBold>{data.stageLozenge.text}</Lozenge>
          </Inline>
        </Inline>

        <Card look="sunken">
          <Stack space="space.050">
            <Heading size="small" as="h2">{headline.title}</Heading>
            <Text color="color.text.subtle">{headline.sub}</Text>
          </Stack>
        </Card>

        <ProgressTracker items={items} spacing="compact" label="Where this problem stands" />

        <Columns min={150}>
          <Number3 label="Normal" value={numbers.normal.value} sub={numbers.normal.sub} />
          <Number3 label="During the spike" value={numbers.spike.value} sub={numbers.spike.sub} look="danger" danger />
          <Number3 label="After the fix" value={numbers.after.value} sub={numbers.after.sub} look={numbers.after.value ? 'plain' : 'wait'} />
        </Columns>

        <Stack space="space.100">
          <Heading size="xsmall" as="h3">Likely cause</Heading>
          {cause.text ? <Text>{cause.text}</Text> : (
            <Text color="color.text.subtle">Not found yet. Ask the ClosedLoop agent in Rovo Chat why this station's bad parts went up.</Text>
          )}
          {cause.proposedBy && <Subtle size="medium">{cause.proposedBy}</Subtle>}
          {cause.coverage.length > 0 && (
            <>
              <ShiftBars rows={cause.coverage} own={cause.ownShift?.shift} />
              {cause.coverageNote && <Subtle>{cause.coverageNote}</Subtle>}
            </>
          )}
        </Stack>

        {change ? <ChangeBox change={change} /> : (
          <Card look="wait">
            <Stack space="space.050">
              <Heading size="xsmall" as="h3">SOP change</Heading>
              <Subtle size="medium">No change proposed yet. The agent drafts one once the cause is found; a person approves it here.</Subtle>
            </Stack>
          </Card>
        )}

        <Stack space="space.150">
          <Heading size="xsmall" as="h3">Proof that the fix held</Heading>
          <Columns min={140}>
            {proof.days.map((d) => (
              <Card key={d.day} look={d.badge.text === 'Waiting' ? 'wait' : 'plain'}>
                <Stack space="space.075">
                  <Inline spread="space-between" alignBlock="center">
                    <Text weight="bold">Day {d.day}</Text>
                    {d.badge.text !== 'Waiting' && <Lozenge appearance={d.badge.appearance}>{d.badge.text}</Lozenge>}
                  </Inline>
                  <Text size="small" color="color.text.subtle">{d.badge.text === 'Waiting' && !proof.effectiveDate ? 'Waiting' : d.text}{d.simulated ? ' (simulated)' : ''}</Text>
                </Stack>
              </Card>
            ))}
          </Columns>
          {proof.effectiveDate && <Text>{proof.sentence}</Text>}
          {!proof.effectiveDate && proof.eReason && <Text>The clock has not started: {proof.eReason}</Text>}
          <Subtle size="medium">{proof.note}</Subtle>
        </Stack>

        <Box xcss={xcss({ borderBlockStartColor: 'color.border', borderBlockStartStyle: 'solid', borderBlockStartWidth: 'border.width', paddingBlockStart: 'space.150' })}>
          <Stack space="space.100">
            <Box><LinkButton onClick={() => setOpen((o) => !o)}>{open ? 'Hide the statistics' : 'Show the statistics'}</LinkButton></Box>
            {open && (
              <Stack space="space.075">
                {data.stats.map((s) => <Text key={s} size="small">{s}</Text>)}
              </Stack>
            )}
          </Stack>
        </Box>
      </Stack>
    </Box>
  );
}
