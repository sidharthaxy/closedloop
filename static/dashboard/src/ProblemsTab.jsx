// Problems: every CAPA ClosedLoop opened, where it stands and what its last check said, plus the
// stations being watched (a spike too small to judge yet).

import React, { useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import Spinner from '@atlaskit/spinner';
import {
  Box, Button, Card, Heading, Inline, IssueLink, Lozenge, Notice, Section, Stack, Subtle, Text, errorText, fmt, tableStyle, td, th, xcss,
} from './ui.jsx';

const STAGE_LOZENGE = {
  DETECTED: 'new', INVESTIGATING: 'inprogress', FIXING: 'inprogress', PROVING: 'inprogress', CLOSED: 'success', MANAGER: 'removed',
};
const stationLabel = (code) => {
  const m = /^L(\w+?)_S(\w+)$/.exec(code ?? '');
  return m ? `Line ${m[1]} · Station ${m[2]}` : code;
};

export default function ProblemsTab() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState(null);
  useEffect(() => { invoke('getProblems').then(setData).catch((e) => setError(errorText(e))); }, []);

  if (error) return <Notice tone="danger" title="Could not load the problems">{error}</Notice>;
  if (!data) return <Spinner label="Loading" />;
  if (data.pending?.length) return <Notice tone="warn">Open the Setup tab and run setup first.</Notice>;
  const label = Object.fromEntries(data.stages.map((s) => [s.id, s.label]));
  const rows = filter ? data.rows.filter((r) => r.stage === filter) : data.rows;

  return (
    <Stack space="space.300">
      <Section title="Every problem">
        <Box xcss={xcss({ marginBlockEnd: 'space.150' })}>
          <Inline space="space.100" shouldWrap>
            <Button appearance={filter ? 'subtle' : 'default'} isSelected={!filter} onClick={() => setFilter(null)}>All {data.rows.length}</Button>
            {data.stages.filter((s) => s.count).map((s) => (
              <Button key={s.id} appearance="subtle" isSelected={filter === s.id} onClick={() => setFilter(s.id)}>{s.label} {s.count}</Button>
            ))}
          </Inline>
        </Box>
        {rows.length ? (
          <Card look="flush">
            <table style={tableStyle}>
              <thead>
                <tr><th style={th}>Problem</th><th style={th}>Stage</th><th style={th}>Last check</th></tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key}>
                    <td style={td}>
                      <Stack space="space.025">
                        <Text weight="medium">{r.headline.title}</Text>
                        <Subtle>
                          <IssueLink issueKey={r.key} /> · {r.headline.sub}{r.note ? ` · ${r.note}` : ''}
                          {r.reopenCount ? ` · reopened ${r.reopenCount}×` : ''}
                        </Subtle>
                      </Stack>
                    </td>
                    <td style={{ ...td, whiteSpace: 'nowrap' }}><Lozenge appearance={STAGE_LOZENGE[r.stage]}>{label[r.stage]}</Lozenge></td>
                    <td style={td}>
                      <Stack space="space.025">
                        {r.day !== null && <Box><Lozenge appearance={r.badge.appearance}>{r.badge.text}</Lozenge></Box>}
                        <Subtle>{r.sentence}{r.day !== null ? ` Day ${r.day} after the fix.` : ''}</Subtle>
                      </Stack>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : <Subtle size="medium">No problems yet. A CAPA opens by itself when a station makes more bad parts than its normal range.</Subtle>}
      </Section>

      <Section title="Being watched">
        <Box xcss={xcss({ marginBlockEnd: 'space.150' })}>
          <Subtle size="medium">
            These weeks were above normal, but too few parts were made to be sure (fewer than 5 bad parts expected). ClosedLoop
            keeps checking; no CAPA is opened.
          </Subtle>
        </Box>
        {data.watch.length ? (
          <Card look="flush">
            <table style={tableStyle}>
              <thead><tr><th style={th}>Station</th><th style={th}>Week of</th><th style={th}>Bad parts</th><th style={th}>Expected</th></tr></thead>
              <tbody>
                {data.watch.map((w) => (
                  <tr key={w.id}>
                    <td style={td}>{stationLabel(w.stationCode)}{w.shift ? ` · Shift ${w.shift}` : ''}</td>
                    <td style={td}>{w.week}</td>
                    <td style={td}>{fmt(w.defects)} of {fmt(w.parts)}</td>
                    <td style={td}>{w.expected === null ? '–' : Number(w.expected).toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        ) : <Subtle size="medium">Nothing is being watched.</Subtle>}
      </Section>
    </Stack>
  );
}
