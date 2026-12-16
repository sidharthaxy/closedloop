// Dev only: test fixtures, the daily check now and test leftovers. DemoTab renders this only when the
// resolver says the environment is DEVELOPMENT (appState.isDev === true), and every resolver these
// buttons call refuses outside development too (DEV_ONLY_RESOLVERS in src/resolvers/devOnly.js).
// tests/devOnly.test.js checks both.

import React, { useState } from 'react';
import { invoke } from '@forge/bridge';
import { Button, Card, H3, Lozenge, Notice, Row, Small, Stack, errorText } from './ui.jsx';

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

export default function DevTools({ busy, wait, state, leftovers, onLoadFixture, onLoadAgentFixture, onCheckLeftovers, onRemoveLeftovers }) {
  return (
    <>
      <Card look="sunken" tight>
        <Stack gap="sm">
          <Row gap="sm"><Lozenge appearance="new">Dev only</Lozenge><H3>Test fixture</H3></Row>
          <Small>
            Line L9 with two CAPAs whose SOP change is published and whose shift is 90% trained today. L9_S1 should hold at
            day 30 and 60 and be fixed at day 90; L9_S2, closed earlier as “operator error”, should be unclear at day 30 and
            not fixed at day 60. Remove it with Undo on the Data tab.
          </Small>
          <div><Button loading={Boolean(wait?.m7)} disabled={busy} onClick={onLoadFixture}>Load test fixture</Button></div>
          {state.fixture && <Small faint>{state.fixture.message || state.fixture.status}</Small>}
        </Stack>
      </Card>
      <Card look="sunken" tight>
        <Stack gap="sm">
          <Row gap="sm"><Lozenge appearance="new">Dev only</Lozenge><H3>Agent fixture</H3></Row>
          <Small>
            Line 2, stations L2_S35 to L2_S37, 12 weeks up to last week, through the real import and detection. Shift B at
            L2_S35 spikes on torque low and is 4 of 7 trained on SOP-L2-S35 v4; a test SOP page is added under SOPs.
            Remove it all with one Undo on the Data tab.
          </Small>
          <div><Button loading={Boolean(wait?.agent)} disabled={busy} onClick={onLoadAgentFixture}>Load agent fixture</Button></div>
          {state.agentFixture && <Small faint>{state.agentFixture.message || state.agentFixture.status}</Small>}
        </Stack>
      </Card>
      <DailyNow />
      <Card look="sunken" tight>
        <Stack gap="sm">
          <Row gap="sm"><Lozenge appearance="new">Dev only</Lozenge><H3>Test leftovers</H3></Row>
          <Small>
            Issues in the CAPA project, rows and imports that earlier tests left and that are not demo data (including imports from before Undo existed). Check lists them; nothing is
            removed until you click Remove. Issues are deleted (closed with a comment if Jira refuses).
          </Small>
          <div><Button loading={Boolean(leftovers?.loading)} disabled={busy || leftovers?.removing} onClick={onCheckLeftovers}>Check test leftovers</Button></div>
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
              <div><Button appearance="danger" loading={Boolean(leftovers.removing)} disabled={busy} onClick={onRemoveLeftovers}>Remove these</Button></div>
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
    </>
  );
}
