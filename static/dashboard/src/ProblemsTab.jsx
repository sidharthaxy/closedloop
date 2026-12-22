// Problems: every CAPA ClosedLoop opened, where it stands and what its last check said, plus the
// stations being watched (a spike too small to judge yet).

import React, { useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import {
  Button, Card, EmptyState, IssueLink, Loading, Lozenge, Notice, P, Row, Section, Skeleton, SkeletonHead, Small, Stack, dateText, errorText, fmt,
} from './ui.jsx';

const STAGE_LOZENGE = {
  DETECTED: 'removed', INVESTIGATING: 'moved', FIXING: 'new', PROVING: 'inprogress', CLOSED: 'success', MANAGER: 'removed',
};
const STAGE_COLOR = {
  DETECTED: 'var(--cl-detected)', INVESTIGATING: 'var(--cl-investigating)', FIXING: 'var(--cl-fixing)',
  PROVING: 'var(--cl-proving)', CLOSED: 'var(--cl-closed)', MANAGER: 'var(--cl-manager)',
};
const stationLabel = (code) => {
  const m = /^L(\w+?)_S(\w+)$/.exec(code ?? '');
  return m ? `Line ${m[1]} · Station ${m[2]}` : code;
};

/** The problems table's shape while it loads: filter buttons, a header row and a few problem rows. */
function ProblemsSkeleton() {
  return (
    <Loading label="Loading the problems">
      <Stack gap="md">
        <div className="cl-section-head">
          <SkeletonHead />
          <Row gap="xs">{[64, 96, 84].map((w) => <Skeleton key={w} w={w} h={32} r={4} />)}</Row>
        </div>
        <Card flush>
          <table className="cl-table top cl-table-problems">
            <thead><tr><th className="cl-col-problem"><Skeleton w={56} h={10} /></th><th className="cl-col-stage"><Skeleton w={40} h={10} /></th><th><Skeleton w={64} h={10} /></th></tr></thead>
            <tbody>
              {[0, 1, 2, 3].map((i) => (
                <tr key={i}>
                  <td><Stack gap="xs"><Skeleton w="75%" h={14} /><Skeleton w="50%" h={10} /></Stack></td>
                  <td><Skeleton w={80} h={16} r={3} /></td>
                  <td><Stack gap="xs"><Skeleton w={96} h={16} r={3} /><Skeleton w="85%" h={10} /></Stack></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      </Stack>
    </Loading>
  );
}

export default function ProblemsTab({ go }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState(null);
  useEffect(() => { invoke('getProblems').then(setData).catch((e) => setError(errorText(e))); }, []);

  if (error) return <Notice tone="danger" title="Could not load the problems">{error}</Notice>;
  if (!data) return <ProblemsSkeleton />;
  if (data.pending?.length) return <Notice tone="warn">Open the Setup tab and run setup first.</Notice>;
  const label = Object.fromEntries(data.stages.map((s) => [s.id, s.label]));
  const rows = filter ? data.rows.filter((r) => r.stage === filter) : data.rows;

  return (
    <Stack gap="xxl">
      <Section
        title="Every problem"
        subtitle="Each CAPA ClosedLoop opened, where it stands, and what its last check said."
        aside={(
          <Row gap="xs" wrap>
            <Button appearance="subtle" isSelected={!filter} onClick={() => setFilter(null)}>All · {data.rows.length}</Button>
            {data.stages.filter((s) => s.count).map((s) => (
              <Button key={s.id} appearance="subtle" isSelected={filter === s.id} onClick={() => setFilter(s.id)}>{s.label} · {s.count}</Button>
            ))}
          </Row>
        )}
      >
        {rows.length ? (
          <Card flush>
            <table className="cl-table top cl-table-problems">
              <thead>
                <tr><th className="cl-col-problem">Problem</th><th className="cl-col-stage">Stage</th><th>Last check</th></tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key}>
                    <td style={{ boxShadow: `inset 3px 0 0 ${STAGE_COLOR[r.stage]}` }}>
                      <Stack gap="xs">
                        <P strong>{r.headline.title}</P>
                        <Small>
                          <IssueLink issueKey={r.key} /> · {r.headline.sub}{r.note ? ` · ${r.note}` : ''}
                          {r.reopenCount ? ` · reopened ${r.reopenCount}×` : ''}
                        </Small>
                      </Stack>
                    </td>
                    <td className="cl-col-stage"><Lozenge appearance={STAGE_LOZENGE[r.stage]}>{label[r.stage]}</Lozenge></td>
                    <td>
                      <Stack gap="xs">
                        {r.day !== null && (
                          <Row gap="sm" wrap><Lozenge appearance={r.badge.appearance} isBold>{r.badge.text}</Lozenge><Small faint>Day {r.day}</Small></Row>
                        )}
                        <Small>{r.sentence}</Small>
                      </Stack>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : (
          <EmptyState
            title="No problems yet"
            actions={[{ label: 'Import data', primary: true, onClick: () => go?.('data') }, { label: 'Try the demo', onClick: () => go?.('demo') }]}
          >
            Every CAPA ClosedLoop opens is listed here with its stage and its last day 30, 60 or 90 check. A CAPA opens by itself when a
            station makes more bad parts than its normal range.
          </EmptyState>
        )}
      </Section>

      <Section
        title="Being watched"
        subtitle="Weeks above normal, but with too few parts made to be sure (fewer than 5 bad parts expected), and spikes found on a simulated date (marked For review). ClosedLoop opens no CAPA for these."
      >
        {data.watch.length ? (
          <Card flush>
            <table className="cl-table">
              <thead><tr><th>Station</th><th>Week of</th><th className="r">Bad parts</th><th className="r">Expected</th></tr></thead>
              <tbody>
                {data.watch.map((w) => (
                  <tr key={w.id}>
                    <td>
                      <Row gap="xs"><P strong>{stationLabel(w.stationCode)}</P>{w.review && <Lozenge appearance="moved">For review</Lozenge>}</Row>
                      {w.shift && <Small>Shift {w.shift}</Small>}
                    </td>
                    <td>{dateText(w.week)}</td>
                    <td className="r">{fmt(w.defects)} of {fmt(w.parts)}</td>
                    <td className="r">{w.expected === null ? '–' : Number(w.expected).toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : <Card className="cl-empty"><P muted>Nothing is being watched.</P></Card>}
      </Section>
    </Stack>
  );
}
