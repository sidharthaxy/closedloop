// Overview: where every problem stands, what needs attention, the rate chart of the newest spike and
// how many fixes held. Everything comes from getOverview (src/lib/present.js), as of the working date.

import React, { useEffect, useState } from 'react';
import { invoke, router } from '@forge/bridge';
import Spinner from '@atlaskit/spinner';
import RateChart from './RateChart.jsx';
import {
  Box, Button, Card, Columns, Heading, Inline, LinkButton, Lozenge, Notice, Section, Stack, Subtle, Text, errorText, token, xcss,
} from './ui.jsx';

const STAGE_COLOR = { CLOSED: 'color.text.success', MANAGER: 'color.text.danger' };

function StageCard({ s }) {
  const color = s.count > 0 ? STAGE_COLOR[s.id] ?? 'color.text' : 'color.text';
  return (
    <Card look={s.id === 'MANAGER' && s.count > 0 ? 'danger' : 'plain'}>
      <Stack space="space.050">
        <span style={{ font: token('font.heading.large'), color: token(color) }}>{s.count}</span>
        <Text weight="bold">{s.label}</Text>
        <Subtle>{s.hint}</Subtle>
      </Stack>
    </Card>
  );
}

function AttentionCard({ a }) {
  return (
    <Card>
      <Inline space="space.200" alignBlock="center" spread="space-between">
        <Stack space="space.075">
          <Box><Lozenge appearance={a.appearance}>{a.badge}</Lozenge></Box>
          <Heading size="xsmall" as="h3">{a.title}</Heading>
          <Subtle size="medium">{a.sub}</Subtle>
        </Stack>
        <Box xcss={xcss({ flexShrink: 0 })}>
          <Button onClick={() => router.open(`/browse/${a.key}`)}>{a.action}</Button>
        </Box>
      </Inline>
    </Card>
  );
}

function FixesHeld({ fixes, go }) {
  const pct = fixes.total ? (100 * fixes.held) / fixes.total : 0;
  return (
    <Card>
      <Stack space="space.150">
        <Heading size="xsmall" as="h3">Fixes that held</Heading>
        {fixes.total ? (
          <>
            <Inline space="space.100" alignBlock="baseline">
              <span style={{ font: token('font.heading.large') }}>{fixes.held}</span>
              <Text color="color.text.subtle">of {fixes.total} closed problem{fixes.total === 1 ? '' : 's'}</Text>
            </Inline>
            <div
              role="img"
              aria-label={`${fixes.held} fixes held, ${fixes.failed} failed`}
              style={{ display: 'flex', gap: 2, height: 8 }}
            >
              {fixes.held > 0 && <div style={{ flex: `${pct} 0 0`, background: token('color.chart.success.bold'), borderRadius: 4 }} />}
              {fixes.failed > 0 && <div style={{ flex: `${100 - pct} 0 0`, background: token('color.chart.danger.bold'), borderRadius: 4 }} />}
            </div>
            <Stack space="space.050">
              {fixes.note && <Text>{fixes.note}</Text>}
              <Box><LinkButton onClick={() => go('problems')}>See every problem</LinkButton></Box>
            </Stack>
          </>
        ) : <Subtle size="medium">No problem has been closed by the data yet. Each one counts here once its day 90 check is done, or a check finds the fix did not hold.</Subtle>}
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
    <Stack space="space.400">
      <Section title="Where every problem stands">
        <Columns min={150}>{data.stages.map((s) => <StageCard key={s.id} s={s} />)}</Columns>
      </Section>

      {empty ? (
        <Notice tone="info" title="No problems yet" actions={[{ key: 'data', text: 'Import data', onClick: () => go('data') }, { key: 'demo', text: 'Try the demo', onClick: () => go('demo') }]}>
          Import your line data and ClosedLoop checks every station and shift. A station making more bad parts than its
          normal range opens a CAPA by itself.
        </Notice>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(280px, 1fr)', gap: token('space.300'), alignItems: 'start' }}>
          <Section title="Needs your attention">
            {data.attention.length ? (
              <Stack space="space.150">{data.attention.map((a) => <AttentionCard key={`${a.kind}-${a.key}`} a={a} />)}</Stack>
            ) : <Subtle size="medium">Nothing needs you right now. Problems being proven are checked at day 30, 60 and 90.</Subtle>}
          </Section>
          <Stack space="space.200">
            {data.chart?.points?.length > 0 && (
              <Card>
                <Stack space="space.150">
                  <Stack space="space.025">
                    <Heading size="xsmall" as="h3">{data.chart.title}</Heading>
                    <Subtle>{data.chart.sub}</Subtle>
                  </Stack>
                  <RateChart points={data.chart.points} />
                  <Subtle>Grey band: the normal range, from the 8 weeks before the spike. Red: weeks outside it.</Subtle>
                </Stack>
              </Card>
            )}
            <FixesHeld fixes={data.fixes} go={go} />
          </Stack>
        </div>
      )}
      <Box xcss={xcss({ borderBlockStartColor: 'color.border', borderBlockStartStyle: 'solid', borderBlockStartWidth: 'border.width', paddingBlockStart: 'space.200' })}>
        <Subtle>
          {data.stationCount} station{data.stationCount === 1 ? '' : 's'} checked · as of {data.asOf}
          {data.demo ? ' · demo data based on the outside competition dataset (Hosted)' : ''}
        </Subtle>
      </Box>
    </Stack>
  );
}
