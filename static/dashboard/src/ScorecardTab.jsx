// Scorecard (M9): did the fixes hold? A plain sentence first, then held vs failed by root-cause
// category (operator-error closures apart), and the average days from detection to a proven fix.
// Computed from the verdicts table on every load (getScorecard, src/engine/scorecard.js); every
// number opens the list of CAPAs behind it, each a link to its Jira issue.

import React, { useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import {
  Card, Columns, EmptyState, H2, H3, IssueLink, Loading, Notice, P, Row, Section, Skeleton, SkeletonHead, Small, Stack, dateText, errorText,
} from './ui.jsx';

const HELD = 'var(--ds-background-success-bold, #22A06B)';
const FAILED = 'var(--ds-background-danger-bold, #C9372C)';

const PHRASE = { held: 'that held', failed: 'that failed', 'came back': 'that came back' };

/** "View 3 CAPAs that held": what a number's link opens, for screen readers. */
export const countLabel = (n, label) => `View ${n} CAPA${n === 1 ? '' : 's'} ${PHRASE[label] ?? label}`;

/** A clickable number: link colour, chevron, underline on hover; opens the CAPAs behind it. */
export function CountLink({ n, open, onOpen, ariaLabel, big }) {
  return (
    <button type="button" className={`cl-linkbtn cl-count${big ? ' cl-count-big' : ''}`} onClick={onOpen}
      aria-expanded={Boolean(open)} aria-label={ariaLabel}>
      <span className="cl-strong">{n}</span><span className="cl-chev" aria-hidden="true">›</span>
    </button>
  );
}

/** A number that opens the CAPAs behind it; plain text when there are none. */
function Count({ n, keys, tone, label, open, onOpen }) {
  const cls = tone === 'held' ? 'cl-success' : tone === 'failed' ? 'cl-danger' : '';
  if (!keys?.length) return <span className={`cl-strong ${cls}`}>{n ?? 0}</span>;
  return <CountLink n={n} open={open} onOpen={onOpen} ariaLabel={countLabel(n, label)} />;
}

/** The list behind whichever number of this line is open, shown under the line. */
function OpenList({ open, lists, info }) {
  const keys = lists[open];
  return keys?.length ? <KeyList keys={keys} info={info} /> : null;
}

function KeyList({ keys, info }) {
  return (
    <ul className="cl-keylist">
      {keys.map((k) => (
        <li key={k}>
          <IssueLink issueKey={k} />
          <span className="cl-muted"> · {info[k]?.station ?? ''}{info[k]?.shift ? `, shift ${info[k].shift}` : ''}{info[k]?.defect ? ` · ${info[k].defect}` : ''}</span>
        </li>
      ))}
    </ul>
  );
}

function Bar({ held, failed, big }) {
  const total = held + failed;
  if (!total) return null;
  return (
    <div className={`cl-bar${big ? ' lg' : ''}`} role="img" aria-label={`${held} held, ${failed} failed`}>
      {held > 0 && <span style={{ flex: `${(100 * held) / total} 0 0`, background: HELD }} />}
      {failed > 0 && <span style={{ flex: `${(100 * failed) / total} 0 0`, background: FAILED }} />}
    </div>
  );
}

/** The scorecard's shape while it loads: the headline card, then a bar per root cause. */
function ScorecardSkeleton() {
  return (
    <Loading label="Loading the scorecard">
      <Stack gap="xxl">
        <Card>
          <Stack gap="md"><Skeleton w="45%" h={24} /><Skeleton h={12} r={6} /><Row gap="lg"><Skeleton w={64} h={12} /><Skeleton w={140} h={12} /></Row></Stack>
        </Card>
        <Stack gap="md">
          <SkeletonHead />
          <Card>
            <Stack gap="lg">
              {[0, 1, 2].map((i) => (
                <Stack gap="sm" key={i}><Row between><Skeleton w={160} h={14} /><Skeleton w={96} h={12} /></Row><Skeleton h={8} r={4} /></Stack>
              ))}
            </Stack>
          </Card>
        </Stack>
      </Stack>
    </Loading>
  );
}

export default function ScorecardTab({ go }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [open, setOpen] = useState(null);
  useEffect(() => {
    invoke('getScorecard').then(setData).catch((e) => setError(errorText(e)));
    // Audit pack pages waiting to be written are written now, as you (they need a person present).
    invoke('writeAuditPacks').catch(() => null);
  }, []);
  const toggle = (id) => () => setOpen((o) => (o === id ? null : id));

  if (error) return <Notice tone="danger" title="Could not load the scorecard">{error}</Notice>;
  if (!data) return <ScorecardSkeleton />;
  if (data.pending?.length) return <Notice tone="warn" title="ClosedLoop is not set up yet">Open the Setup tab and run setup.</Notice>;
  if (!data.capaCount) {
    return (
      <EmptyState
        title="No fixes to score yet"
        actions={[{ label: 'Import data', primary: true, onClick: () => go?.('data') }, { label: 'Try the demo', onClick: () => go?.('demo') }]}
      >
        The scorecard shows which fixes held at their day-90 check, by root cause, and what happened to problems closed as
        &ldquo;operator error&rdquo;. It fills in as CAPAs reach day 90.
      </EmptyState>
    );
  }
  const { info } = data;
  const total = data.held.count + data.failed.count;
  const oe = data.operatorError;

  return (
    <div data-tour-tab="scorecard">
    <Stack gap="xxl">
      <Card data-tour="scorecard">
        <Stack gap="md">
          <H2 className="cl-headline">{data.sentence}</H2>
          {data.note && <P>{data.note}</P>}
          {total > 0 && (
            <>
              <Bar big held={data.held.count} failed={data.failed.count} />
              <Row gap="lg" wrap>
                <Small>
                  <Count n={data.held.count} keys={data.held.keys} info={info} tone="held" label="held" open={open === 'held'} onOpen={toggle('held')} /> held
                </Small>
                <Small>
                  <Count n={data.failed.count} keys={data.failed.keys} info={info} tone="failed" label="failed" open={open === 'failed'} onOpen={toggle('failed')} /> failed and reopened
                </Small>
              </Row>
              <OpenList open={open} lists={{ held: data.held.keys, failed: data.failed.keys }} info={info} />
            </>
          )}
          <Small faint>
            A fix holds when its day-90 check is FIXED: bad parts per 100 parts made are back to the rate before the spike.
            It fails when a check finds it Not fixed; the problem reopens and its next fix counts on its own. As of {dateText(data.asOf)}{data.simulated ? ' (simulated)' : ''}.
          </Small>
        </Stack>
      </Card>

      <Section title="By root cause" subtitle="What the fix addressed, and whether it held. Operator-error closures are below, on their own.">
        {data.byCategory.length ? (
          <Card>
            <Stack gap="lg">
              {data.byCategory.map((r) => (
                <Stack gap="sm" key={r.category} className="cl-cat">
                  <Row between wrap gap="sm">
                    <P strong>{r.label}</P>
                    <Small>
                      <Count n={r.held.length} keys={r.held} info={info} tone="held" label="held" open={open === `h-${r.category}`} onOpen={toggle(`h-${r.category}`)} /> held
                      {' · '}
                      <Count n={r.failed.length} keys={r.failed} info={info} tone="failed" label="failed" open={open === `f-${r.category}`} onOpen={toggle(`f-${r.category}`)} /> failed
                    </Small>
                  </Row>
                  <Bar held={r.held.length} failed={r.failed.length} />
                  <OpenList open={open} lists={{ [`h-${r.category}`]: r.held, [`f-${r.category}`]: r.failed }} info={info} />
                </Stack>
              ))}
            </Stack>
          </Card>
        ) : <Small>No fix with a systemic root cause has reached its day-90 check yet.</Small>}
      </Section>

      <Columns min={280} gap={16}>
        <Card accent="var(--ds-border-danger, #E2483D)">
          <Stack gap="sm">
            <H3>Closed as “operator error”</H3>
            <Small>Closures that blamed a person instead of a systemic cause. ClosedLoop keeps checking them.</Small>
            <Small>
              <Count n={oe.failed.length} keys={oe.failed} info={info} tone="failed" label="came back" open={open === 'oe-f'} onOpen={toggle('oe-f')} /> came back
              {' · '}
              <Count n={oe.held.length} keys={oe.held} info={info} tone="held" label="held" open={open === 'oe-h'} onOpen={toggle('oe-h')} /> held
              {' · '}
              <Count n={oe.checking.length} keys={oe.checking} info={info} label="still being checked" open={open === 'oe-c'} onOpen={toggle('oe-c')} /> still being checked
            </Small>
            <OpenList open={open} lists={{ 'oe-f': oe.failed, 'oe-h': oe.held, 'oe-c': oe.checking }} info={info} />
          </Stack>
        </Card>
        <Card>
          <Stack gap="sm">
            <H3>Days from detection to a proven fix</H3>
            {data.avgDays.value === null ? <Small>No fix proven yet.</Small> : (
              <Row baseline gap="sm">
                <span className="cl-metric">
                  <CountLink big n={data.avgDays.value} open={open === 'avg'} onOpen={toggle('avg')}
                    ariaLabel={`View the ${data.avgDays.keys.length} proven fix${data.avgDays.keys.length === 1 ? '' : 'es'} behind the ${data.avgDays.value}-day average`} />
                </span>
                <P muted>days on average, over {data.avgDays.keys.length} proven fix{data.avgDays.keys.length === 1 ? '' : 'es'}</P>
              </Row>
            )}
            {open === 'avg' && <KeyList keys={data.avgDays.keys} info={info} />}
            <Small faint>{data.avgDays.basis}</Small>
          </Stack>
        </Card>
      </Columns>
    </Stack>
    </div>
  );
}
