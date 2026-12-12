// ClosedLoop project page. Tabs so far: Data (M2), Demo (M7) and Setup. Overview and Scorecard come
// in later milestones (guide part 6.2). While the time slider has set a simulated date, a banner on
// every tab says so, with "Back to today".

import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import DataTab from './DataTab.jsx';
import DemoTab from './DemoTab.jsx';
import SetupTab from './SetupTab.jsx';
import { Button, colors, errorText } from './ui.jsx';

const TABS = [
  { id: 'data', label: 'Data', Component: DataTab },
  { id: 'demo', label: 'Demo', Component: DemoTab },
  { id: 'setup', label: 'Setup', Component: SetupTab },
];

const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

function SimulatedBanner({ appState, onBack, busy, error }) {
  if (!appState?.simDate) return null;
  const ahead = daysBetween(appState.today, appState.simDate);
  return (
    <div
      role="status"
      style={{
        display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', background: colors.warnBg, border: '1px solid #F5CD47',
        borderRadius: 4, padding: '8px 12px', margin: '8px 0 12px', fontSize: 14,
      }}
    >
      <span>
        <strong>Simulated date: {appState.simDate}</strong> ({ahead} day{ahead === 1 ? '' : 's'} after today, {appState.today}).
        ClosedLoop reads only data up to this date; verdicts made now are marked simulated.
      </span>
      <Button kind="subtle" disabled={busy} onClick={onBack}>{busy ? 'Going back…' : 'Back to today'}</Button>
      {error && <span style={{ color: colors.danger }}>{error}</span>}
    </div>
  );
}

export default function App() {
  const [tab, setTab] = useState('data');
  const [appState, setAppState] = useState(null);
  const [backBusy, setBackBusy] = useState(false);
  const [backError, setBackError] = useState(null);
  const Current = TABS.find((t) => t.id === tab).Component;

  const refreshAppState = useCallback(async () => {
    try {
      setAppState(await invoke('getAppState'));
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

  return (
    <div style={{ fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif', padding: '8px 24px 24px', maxWidth: 1000, color: colors.text }}>
      <SimulatedBanner appState={appState} onBack={backToToday} busy={backBusy} error={backError} />
      <div role="tablist" aria-label="ClosedLoop" style={{ display: 'flex', gap: 4, borderBottom: `2px solid ${colors.border}`, marginBottom: 20 }}>
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            style={{
              background: 'none', border: 0, padding: '8px 12px', fontSize: 14, cursor: 'pointer', fontFamily: 'inherit',
              color: tab === t.id ? colors.brand : colors.subtle, fontWeight: tab === t.id ? 600 : 400,
              borderBottom: `2px solid ${tab === t.id ? colors.brand : 'transparent'}`, marginBottom: -2,
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel"><Current appState={appState} refreshAppState={refreshAppState} /></div>
    </div>
  );
}
