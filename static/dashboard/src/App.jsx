// The ClosedLoop page (Jira Apps menu). Tabs: Overview, Problems, Data, Scorecard, Demo and Setup. While the time
// slider has set a simulated date, a banner on every tab says so, with "Back to today".

import React, { useCallback, useEffect, useState } from 'react';
import { invoke, view } from '@forge/bridge';
import Tabs, { Tab, TabList, TabPanel } from '@atlaskit/tabs';
import OverviewTab from './OverviewTab.jsx';
import ProblemsTab from './ProblemsTab.jsx';
import DataTab from './DataTab.jsx';
import ScorecardTab from './ScorecardTab.jsx';
import DemoTab from './DemoTab.jsx';
import SetupTab from './SetupTab.jsx';
import { SpotlightManager } from '@atlaskit/onboarding';
import { TourButton, TourSteps, useTour } from './Tour.jsx';
import Spinner from '@atlaskit/spinner';
import {
  Button, Card, EmptyState, H1, Icon, Loading, Logo, P, Row, Skeleton, SkeletonHead, Small, Stack, dateText, errorText,
} from './ui.jsx';

const TABS = [
  { id: 'overview', label: 'Overview', Component: OverviewTab },
  { id: 'problems', label: 'Problems', Component: ProblemsTab },
  { id: 'data', label: 'Data', Component: DataTab },
  { id: 'scorecard', label: 'Scorecard', Component: ScorecardTab },
  { id: 'demo', label: 'Demo', Component: DemoTab },
  { id: 'setup', label: 'Setup', Component: SetupTab },
];

const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

function SimulatedBanner({ appState, onBack, busy, error }) {
  if (!appState?.simDate) return null;
  const day = daysBetween(appState.origin ?? appState.today, appState.simDate);
  const ahead = daysBetween(appState.today, appState.simDate);
  return (
    <div className="cl-sim" role="status">
      <span className="cl-sim-icon"><Icon name="clock" size={16} /></span>
      <div className="cl-grow">
        <P>
          <span className="cl-strong">
            {appState.hasFix ? `Simulated date: day ${day} after the fix went live` : `Simulated date: ${ahead} day${ahead === 1 ? '' : 's'} from today`}
          </span>
          <span className="cl-muted"> · {dateText(appState.simDate)} · Every page shows this date until you go back.{error ? ` ${error}` : ''}</span>
        </P>
      </div>
      <Button loading={busy} onClick={onBack}>Back to today</Button>
    </div>
  );
}

/** While pending migrations run (about a minute after an install or upgrade): no tab meets a missing table. */
function UpdatingDatabase() {
  return (
    <Card>
      <Row gap="md">
        <Spinner size="medium" label="Updating" />
        <Stack gap="xs">
          <P strong>Updating ClosedLoop's database</P>
          <Small>This happens once after an install or upgrade and takes about a minute. The page continues by itself.</Small>
        </Stack>
      </Row>
    </Card>
  );
}

/** Before the first answer about the app's state: a neutral page shape, so no spinner flashes before a tab's own placeholder. */
function PageSkeleton() {
  return (
    <Loading>
      <Stack gap="md">
        <SkeletonHead />
        <Card><Stack gap="sm"><Skeleton w="40%" h={14} /><Skeleton h={12} /><Skeleton w="70%" h={12} /></Stack></Card>
      </Stack>
    </Loading>
  );
}

/** Before Setup has run: what ClosedLoop is, and the one next step. */
function SetupFirst({ go }) {
  return (
    <EmptyState title="Set up ClosedLoop first" actions={[{ label: 'Open Setup', primary: true, onClick: () => go('setup') }]}>
      ClosedLoop watches your line data, opens a CAPA when a station spikes, and keeps it open until the data proves the fix held at
      day 30, 60 and 90. Setup takes about a minute: it creates (or reuses) the CAPA project and the QMS space, and changes nothing it did not create.
    </EmptyState>
  );
}

export default function App() {
  const [tab, setTab] = useState(() => Math.max(0, TABS.findIndex((t) => `#${t.id}` === window.location.hash)));
  const [appState, setAppState] = useState(null);
  const [stateLoaded, setStateLoaded] = useState(false); // tabs wait for the first answer (or failure)
  const [backBusy, setBackBusy] = useState(false);
  const [backError, setBackError] = useState(null);
  const [stamp, setStamp] = useState(0); // bumps when the working date changes, so tabs reload

  const refreshAppState = useCallback(async () => {
    try {
      const s = await invoke('getAppState');
      setAppState((old) => {
        if (old && old.simDate !== s.simDate) setStamp((n) => n + 1);
        return s;
      });
    } catch (e) {
      setAppState(null);
    } finally {
      setStateLoaded(true);
    }
  }, []);
  useEffect(() => { refreshAppState(); }, [refreshAppState]);
  // After an install or upgrade the database is updated first: wait for it, then load the tabs fresh.
  const updating = Boolean(appState?.updating);
  useEffect(() => {
    if (!updating) return undefined;
    const t = setTimeout(async () => { await refreshAppState(); setStamp((n) => n + 1); }, 5000);
    return () => clearTimeout(t);
  }, [updating, appState, refreshAppState]);

  // Links from elsewhere (the CAPA panel's "Set one in Setup") open a tab by path: /setup.
  useEffect(() => {
    let stop = null;
    view.createHistory().then((history) => {
      const pick = (loc) => {
        const i = TABS.findIndex((t) => `/${t.id}` === String(loc?.pathname ?? '').replace(/\/+$/, ''));
        if (i >= 0) setTab(i);
      };
      pick(history.location);
      stop = history.listen((loc) => pick(loc?.location ?? loc));
    }).catch(() => {});
    return () => { if (typeof stop === 'function') stop(); };
  }, []);

  const backToToday = async () => {
    setBackBusy(true);
    setBackError(null);
    try {
      await invoke('clearSimDate');
      await refreshAppState();
    } catch (e) {
      setBackError(errorText(e));
    } finally {
      setBackBusy(false);
    }
  };
  const go = useCallback((id) => setTab(TABS.findIndex((t) => t.id === id)), []);
  const tour = useTour({ go });

  return (
    <SpotlightManager blanketIsTinted>
    <div className="cl-page">
      <header className="cl-header">
        <Row between gap="lg" wrap>
          <div className="cl-brand">
            <Logo />
            <Stack gap="xs">
              <H1>ClosedLoop</H1>
              <P muted>A quality problem stays open until the data proves it is fixed.</P>
            </Stack>
          </div>
          <Row gap="sm">
            {appState && !appState.simDate && (
              <span className="cl-chip"><span className="cl-dot" /> Live data · {dateText(appState.today)}</span>
            )}
            {TABS[tab].id !== 'data' && <Button appearance="primary" onClick={() => go('data')}>Import data</Button>}
            <TourButton tour={tour} />
          </Row>
        </Row>
        <SimulatedBanner appState={appState} onBack={backToToday} busy={backBusy} error={backError} />
      </header>
      <div className="cl-tabs">
        <Tabs id="closedloop-tabs" selected={tab} onChange={setTab}>
          <TabList>
            {TABS.map((t) => <Tab key={t.id}>{t.label}</Tab>)}
          </TabList>
          {TABS.map((t, i) => (
            <TabPanel key={t.id}>
              <div style={{ paddingTop: 24, width: '100%' }}>
                {i === tab && (!stateLoaded ? <PageSkeleton /> : updating ? <UpdatingDatabase /> : appState && !appState.setupDone && t.id !== 'setup' ? <SetupFirst go={go} /> : (
                  <t.Component key={t.id === 'demo' ? 'demo' : stamp} appState={appState} refreshAppState={refreshAppState} go={go} />
                ))}
              </div>
            </TabPanel>
          ))}
        </Tabs>
      </div>
      <TourSteps tour={tour} />
    </div>
    </SpotlightManager>
  );
}
