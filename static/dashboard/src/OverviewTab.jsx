// Overview: where every problem stands, a few sentences at a glance, questions for the ClosedLoop
// agent, what needs attention and how many fixes held. Numbers and text only: everything comes from
// getOverview (src/lib/present.js), as of the working date.

import React, { useEffect, useState } from 'react';
import { invoke, router } from '@forge/bridge';
import {
  AGENT_FALLBACK, Button, Card, EmptyState, H2, H3, Icon, LinkButton, Loading, Lozenge, Notice, P, Row, Section, Skeleton, SkeletonHead, Small, Stack,
  dateText, errorText, useAskAgent,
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
            <Stack gap="xs" className="cl-stage-text">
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

/** The station an attention item is about, from its title ("Line 2 · Station 32 is making …"). */
function stationOf(a) {
  if (a.kind === 'NEW') return a.title.replace(/ is making .*$/, '');
  if (a.kind === 'MANAGER') return a.title.replace(/ needs a manager.*$/, '');
  if (a.kind === 'REOPENED') return a.title.replace(/^An old fix did not hold: /, '').replace(/ is back above normal$/, '');
  return a.key;
}
const listOf = (items, fmt) => {
  const shown = items.slice(0, 3).map(fmt).join(', ');
  return items.length > 3 ? `${shown} and ${items.length - 3} more` : shown;
};

/** 3 to 5 plain sentences from what getOverview returned; a count of 0 says nothing. */
export function glanceSentences(data) {
  const of = (kind) => data.attention.filter((a) => a.kind === kind);
  const stage = (id) => data.stages.find((s) => s.id === id)?.count ?? 0;
  const out = [];
  const spikes = of('NEW');
  if (spikes.length) out.push(`${spikes.length} new spike${spikes.length === 1 ? '' : 's'}: ${listOf(spikes, (a) => `${stationOf(a)} (${a.key})`)}.`);
  const manager = of('MANAGER');
  if (manager.length) out.push(`${manager.length} problem${manager.length === 1 ? ' needs' : 's need'} a manager: ${listOf(manager, stationOf)}.`);
  const reopened = of('REOPENED');
  if (reopened.length) {
    out.push(`${reopened.length} old fix${reopened.length === 1 ? ' did' : 'es did'} not hold and ${reopened.length === 1 ? 'was' : 'were'} reopened: ${listOf(reopened, (a) => `${stationOf(a)} (${a.key})`)}.`);
  }
  const approvals = of('APPROVAL');
  if (approvals.length) out.push(`${approvals.length} SOP change${approvals.length === 1 ? ' is' : 's are'} waiting for your approval.`);
  if (data.fixes?.total) out.push(`${data.fixes.held} of ${data.fixes.total} proven fix${data.fixes.total === 1 ? '' : 'es'} held.`);
  const fixing = stage('FIXING');
  if (fixing) out.push(`${fixing} fix${fixing === 1 ? ' is' : 'es are'} waiting on training.`);
  const proving = stage('PROVING');
  if (proving) out.push(`${proving} fix${proving === 1 ? ' is' : 'es are'} being proven at day 30, 60 and 90.`);
  const investigating = stage('INVESTIGATING');
  if (investigating) out.push(`${investigating} problem${investigating === 1 ? ' is' : 's are'} being investigated.`);
  return out.slice(0, 5);
}

function AtAGlance({ data }) {
  const lines = glanceSentences(data);
  return (
    <Section title="At a glance">
      <Card>
        {lines.length ? (
          <ul className="cl-glance">{lines.map((t) => <li key={t}>{t}</li>)}</ul>
        ) : <P muted>Nothing needs you right now</P>}
      </Card>
    </Section>
  );
}

const QUESTIONS = [
  { id: 'week', label: 'Summarise this week', prompt: 'Summarise this week\'s quality: open CAPAs, new spikes, and anything waiting on me.' },
  { id: 'newest', label: 'Investigate the newest CAPA', prompt: 'Investigate the newest CAPA and propose a root cause.' },
  { id: 'held', label: 'Which fixes did not hold?', prompt: 'Which past CAPAs did not hold, and why?' },
];

/** Buttons that open Rovo chat with the ClosedLoop agent and the question typed in. */
function AskAgent() {
  const { ask, busy, failed } = useAskAgent();
  return (
    <Section title="Ask the ClosedLoop agent">
      <Card>
        <Stack gap="sm">
          {QUESTIONS.map((q) => (
            <Button key={q.id} shouldFitContainer loading={busy === q.id} onClick={() => ask(q.prompt, q.id)}>{q.label}</Button>
          ))}
          {failed && <Small>{AGENT_FALLBACK}</Small>}
        </Stack>
      </Card>
    </Section>
  );
}

function AttentionCard({ a }) {
  return (
    <Card flush className="cl-attn-card" accent={ATTENTION_ACCENT[a.kind] ?? 'var(--cl-brand)'}>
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

/** The overview's shape while it loads: six stage cards, then attention cards beside the chart. */
function OverviewSkeleton() {
  return (
    <Loading label="Loading the overview">
      <Stack gap="xxl">
        <Stack gap="md">
          <SkeletonHead />
          <div className="cl-pipeline">
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <Card key={i} tight className="cl-stage cl-stage-skel">
                <div className="cl-stage-top"><Skeleton w={40} h={32} /><Skeleton w={32} h={32} r={10} /></div>
                <Stack gap="xs"><Skeleton w="70%" h={14} /><Skeleton w="90%" h={10} /></Stack>
                <Skeleton h={4} r={2} style={{ marginTop: 'auto' }} />
              </Card>
            ))}
          </div>
        </Stack>
        <div className="cl-split">
          <Stack gap="md">
            <Skeleton w={110} h={16} />
            <Card><Stack gap="sm"><Skeleton w="60%" h={12} /><Skeleton w="50%" h={12} /><Skeleton w="40%" h={12} /></Stack></Card>
          </Stack>
          <Stack gap="md">
            <Skeleton w={200} h={16} />
            <Card><Stack gap="sm">{[0, 1, 2].map((i) => <Skeleton key={i} h={32} r={4} />)}</Stack></Card>
          </Stack>
        </div>
        <div className="cl-split">
          <Stack gap="md">
            <SkeletonHead sub={80} />
            {[0, 1].map((i) => (
              <Card key={i}>
                <Stack gap="sm"><Skeleton w={72} h={16} r={3} /><Skeleton w="65%" h={14} /><Skeleton w="45%" h={10} /></Stack>
              </Card>
            ))}
          </Stack>
          <Card><Stack gap="md"><Skeleton w="40%" h={14} /><Skeleton w={56} h={32} /><Skeleton h={8} r={4} /></Stack></Card>
        </div>
      </Stack>
    </Loading>
  );
}

export default function OverviewTab({ go }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    invoke('getOverview').then(setData).catch((e) => setError(errorText(e)));
  }, []);

  if (error) return <Notice tone="danger" title="Could not load the overview">{error}</Notice>;
  if (!data) return <OverviewSkeleton />;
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
        <>
        <div className="cl-split">
          <AtAGlance data={data} />
          <AskAgent />
        </div>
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
          <FixesHeld fixes={data.fixes} go={go} />
        </div>
        </>
      )}
      <Small faint>
        {data.stationCount} station{data.stationCount === 1 ? '' : 's'} checked · as of {dateText(data.asOf)}
        {data.demo ? ' · synthetic demo data' : ''}
      </Small>
    </Stack>
    </div>
  );
}
