// The ClosedLoop page (Jira Apps menu). Tabs: Overview, Problems, Data, Demo and Setup. While the time
// slider has set a simulated date, a banner on every tab says so, with "Back to today".

import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import Tabs, { Tab, TabList, TabPanel } from '@atlaskit/tabs';
import OverviewTab from './OverviewTab.jsx';
import ProblemsTab from './ProblemsTab.jsx';
import DataTab from './DataTab.jsx';
import DemoTab from './DemoTab.jsx';
import SetupTab from './SetupTab.jsx';
import { Box, Button, Heading, Inline, Stack, Text, errorText, xcss } from './ui.jsx';

const TABS = [
  { id: 'overview', label: 'Overview', Component: OverviewTab },
  { id: 'problems', label: 'Problems', Component: ProblemsTab },
  { id: 'data', label: 'Data', Component: DataTab },
  { id: 'demo', label: 'Demo', Component: DemoTab },
  { id: 'setup', label: 'Setup', Component: SetupTab },
];

const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

const bannerStyle = xcss({
  backgroundColor: 'color.background.warning', borderRadius: 'radius.large', paddingBlock: 'space.100', paddingInline: 'space.200',
  marginBlockEnd: 'space.200',
});

function SimulatedBanner({ appState, onBack, busy, error }) {
  if (!appState?.simDate) return null;
  const day = daysBetween(appState.origin ?? appState.today, appState.simDate);
  const ahead = daysBetween(appState.today, appState.simDate);
  return (
    <Box xcss={bannerStyle} role="status">
      <Inline space="space.200" alignBlock="center" spread="space-between">
        <Text>
          <Text weight="bold">Simulated date:</Text>{' '}
          {appState.hasFix
            ? `day ${day} after the fix went live (${appState.simDate}).`
            : `${appState.simDate}, ${ahead} day${ahead === 1 ? '' : 's'} from today.`}
          {' '}Every page shows this date until you go back.
          {error ? ` ${error}` : ''}
        </Text>
        <Button appearance="default" loading={busy} onClick={onBack}>Back to today</Button>
      </Inline>
    </Box>
  );
}

const pageStyle = xcss({ paddingInline: 'space.400', paddingBlock: 'space.300', maxWidth: '1200px', marginInline: 'auto' });

export default function App() {
  const [tab, setTab] = useState(() => Math.max(0, TABS.findIndex((t) => `#${t.id}` === window.location.hash)));
  const [appState, setAppState] = useState(null);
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
    }
  }, []);
  useEffect(() => { refreshAppState(); }, [refreshAppState]);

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

  return (
    <Box xcss={pageStyle}>
      <Stack space="space.300">
        <Inline spread="space-between" alignBlock="start">
          <Stack space="space.050">
            <Heading size="large" as="h1">ClosedLoop</Heading>
            <Text color="color.text.subtle">A quality problem stays open until the data proves it is fixed.</Text>
          </Stack>
          {TABS[tab].id !== 'data' && <Button appearance="primary" onClick={() => go('data')}>Import data</Button>}
        </Inline>
        <SimulatedBanner appState={appState} onBack={backToToday} busy={backBusy} error={backError} />
      </Stack>
      <Tabs id="closedloop-tabs" selected={tab} onChange={setTab}>
        <TabList>
          {TABS.map((t) => <Tab key={t.id}>{t.label}</Tab>)}
        </TabList>
        {TABS.map((t, i) => (
          <TabPanel key={t.id}>
            <Box xcss={xcss({ paddingBlockStart: 'space.300', width: '100%' })}>
              {i === tab && <t.Component key={t.id === 'demo' ? 'demo' : stamp} appState={appState} refreshAppState={refreshAppState} go={go} />}
            </Box>
          </TabPanel>
        ))}
      </Tabs>
    </Box>
  );
}
