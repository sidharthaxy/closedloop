// Overview: where every problem stands, what needs attention, the rate chart of the newest spike and
// how many fixes held. Everything comes from getOverview (src/lib/present.js), as of the working date.

import React, { useEffect, useState } from 'react';
import { invoke, router } from '@forge/bridge';
import Spinner from '@atlaskit/spinner';
import RateChart from './RateChart.jsx';
import {
  Button, Card, EmptyState, H2, H3, Icon, LinkButton, Lozenge, Notice, P, Row, Section, Small, Stack, dateText, errorText,
} from './ui.jsx';

const STAGE_LOOK = {
  DETECTED: { color: 'var(--cl-detected)', icon: 'spike' },
  INVESTIGATING: { color: 'var(--cl-investigating)', icon: 'search' },
  FIXING: { color: 'var(--cl-fixing)', icon: 'wrench' },
  PROVING: { color: 'var(--cl-proving)', icon: 'clock' },
  CLOSED: { color: 'var(--cl-closed)', icon: 'check' },
  MANAGER: { color: 'var(--cl-manager)', icon: 'flag' },
};
const ATTENTION_ACCENT = {
  NEW: 'var(--cl-detected)', REOPENED: 'var(--cl-manager)', MANAGER: 'var(--cl-manager)', APPROVAL: 'var(--cl-fixing)',
};

function Pipeline({ stages, go }) {
  const total = stages.reduce((n, s) => n + s.count, 0) || 1;
  return (
    <div className="cl-pipeline">
      {stages.map((s) => {
        const look = STAGE_LOOK[s.id];
        return (
          <Card
            key={s.id} tight interactive className={`cl-stage${s.count ? '' : ' zero'}`} style={{ '--stage': look.color }}
            onClick={() => go('problems')} role="button" tabIndex={0} aria-label={`${s.count} ${s.label}: ${s.hint}`}
          >
            <div className="cl-stage-top">
              <span className="cl-metric">{s.count}</span>
              <span className="cl-stage-icon"><Icon name={look.icon} size={16} /></span>
            </div>
            <Stack gap="0">
              <P strong>{s.label}</P>
              <Small>{s.hint}</Small>
            </Stack>
            <div className="cl-stage-bar"><span style={{ width: `${(100 * s.count) / total}%` }} /></div>
          </Card>
        );
      })}
    </div>
  );
}

function AttentionCard({ a }) {
  return (
    <Card flush accent={ATTENTION_ACCENT[a.kind] ?? 'var(--cl-brand)'}>
      <div className="cl-attn">
        <Stack gap="sm">
          <div><Lozenge appearance={a.appearance} isBold={a.kind !== 'APPROVAL'}>{a.badge}</Lozenge></div>
          <H3 className="cl-attn-title">{a.title}</H3>
          <Small>{a.sub}</Small>
        </Stack>
        <Button appearance={a.kind === 'NEW' ? 'primary' : 'default'} onClick={() => router.open(`/browse/${a.key}`)}>{a.action}</Button>
      </div>
    </Card>
  );
}

function FixesHeld({ fixes, go }) {
  const pct = fixes.total ? (100 * fixes.held) / fixes.total : 0;
  return (
    <Card>
      <Stack gap="md">
        <H3>Fixes that held</H3>
        {fixes.total ? (
          <>
            <Row baseline gap="sm">
              <span className="cl-metric">{fixes.held}</span>
              <P muted>of {fixes.total} closed problem{fixes.total === 1 ? '' : 's'}</P>
            </Row>
            <div className="cl-bar" role="img" aria-label={`${fixes.held} fixes held, ${fixes.failed} failed`}>
              {fixes.held > 0 && <span style={{ flex: `${pct} 0 0`, background: 'var(--ds-background-success-bold, #22A06B)' }} />}
              {fixes.failed > 0 && <span style={{ flex: `${100 - pct} 0 0`, background: 'var(--ds-background-danger-bold, #C9372C)' }} />}
            </div>
            <Row gap="lg" wrap>
              <Small><span className="cl-success cl-strong">● {fixes.held}</span> held</Small>
              <Small><span className="cl-danger cl-strong">● {fixes.failed}</span> came back</Small>
            </Row>
            {fixes.note && <P>{fixes.note}</P>}
            <div><LinkButton onClick={() => go('scorecard')}>See the scorecard →</LinkButton></div>
          </>
        ) : (
          <Small>
            Nothing has been closed by the data yet. A problem counts here once its day 90 check passes, or a check finds the
            fix did not hold.
          </Small>
        )}
      </Stack>
    </Card>
  );
}

export default function OverviewTab({ go }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    invoke('getOverview').then(setData).catch((e) => setError(errorText(e)));
  }, []);

  if (error) return <Notice tone="danger" title="Could not load the overview">{error}</Notice>;
  if (!data) return <Spinner label="Loading" />;
  if (data.pending?.length) {
    return <Notice tone="warn" title="ClosedLoop is not set up yet">Open the Setup tab and run setup. It creates the database tables, the CAPA project and the SOP space.</Notice>;
  }
  const empty = data.stages.every((s) => s.count === 0);

  return (
    <div data-tour-tab="overview">
    <Stack gap="xxl">
      <Section tour="stages" title="Where every problem stands" subtitle="Each problem moves left to right. It only closes when the data proves the fix held.">
        <Pipeline stages={data.stages} go={go} />
      </Section>

      {empty ? (
        data.stationCount > 0 ? (
          <EmptyState
            title="No problems yet" tour="start"
            actions={[{ label: 'See the stations being watched', primary: true, onClick: () => go('problems') }, { label: 'Import more data', onClick: () => go('data') }]}
          >
            Your line data is in ({data.stationCount} station{data.stationCount === 1 ? '' : 's'}) and no station is making more bad parts than its
            normal range. ClosedLoop checks again after every import and every day; a spike opens a CAPA by itself.
          </EmptyState>
        ) : (
          <EmptyState
            title="No problems yet" tour="start"
            actions={[{ label: 'Import data', primary: true, onClick: () => go('data') }, { label: 'Try the demo', onClick: () => go('demo') }]}
          >
            Import your line data and ClosedLoop checks every station and shift. A station making more bad parts than its normal range opens a CAPA by itself.
          </EmptyState>
        )
      ) : (
        <div className="cl-split">
          <Section tour="attention" title="Needs your attention" subtitle={data.attention.length ? `${data.attention.length} item${data.attention.length === 1 ? '' : 's'}` : null}>
            {data.attention.length ? (
              <Stack gap="md">{data.attention.map((a) => <AttentionCard key={`${a.kind}-${a.key}`} a={a} />)}</Stack>
            ) : (
              <Card className="cl-empty">
                <Stack gap="xs" style={{ alignItems: 'center' }}>
                  <span className="cl-success"><Icon name="check" size={28} /></span>
                  <P strong>Nothing needs you right now</P>
                  <Small>Problems being proven are checked by themselves at day 30, 60 and 90.</Small>
                </Stack>
              </Card>
            )}
          </Section>
          <Stack gap="lg">
            {data.chart?.points?.length > 0 && (
              <Card data-tour="chart">
                <Stack gap="md">
                  <Stack gap="xs">
                    <H3>{data.chart.title}</H3>
                    <Small>{data.chart.sub}</Small>
                  </Stack>
                  <RateChart points={data.chart.points} />
                  <Small>Grey band: the normal range, from the 8 weeks before the spike. Red: weeks outside it.</Small>
                </Stack>
              </Card>
            )}
            <FixesHeld fixes={data.fixes} go={go} />
          </Stack>
        </div>
      )}
      <Small faint>
        {data.stationCount} station{data.stationCount === 1 ? '' : 's'} checked · as of {dateText(data.asOf)}
        {data.demo ? ' · synthetic demo data' : ''}
      </Small>
    </Stack>
    </div>
  );
}
