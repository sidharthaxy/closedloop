// M0 placeholder for the ClosedLoop project page: a "Run setup" button and the live schema check.
// The real tabs (Overview, Scorecard, Data, Setup, Demo) come in later milestones.

import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';

const box = { fontFamily: 'system-ui, sans-serif', padding: 24, maxWidth: 720, color: '#172B4D' };
const button = {
  background: '#0C66E4', color: '#fff', border: 0, borderRadius: 4, padding: '8px 14px',
  fontSize: 14, cursor: 'pointer',
};

export default function App() {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const [queued, setQueued] = useState(null);
  const [starting, setStarting] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setStatus(await invoke('getSetupStatus'));
      setError(null);
    } catch (e) {
      setError(String(e?.message ?? e));
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  // While a setup job is queued, poll until the tables are there.
  useEffect(() => {
    if (!queued || status?.lastRun?.jobId === queued) return undefined;
    const t = setTimeout(refresh, 3000);
    return () => clearTimeout(t);
  }, [queued, status, refresh]);

  const lastRunId = status?.lastRun?.jobId ?? null;
  // Disable the button from the click until the queued job has finished.
  const busy = starting || (Boolean(queued) && lastRunId !== queued);

  const runSetup = async () => {
    if (busy) return;
    setStarting(true);
    setError(null);
    try {
      const res = await invoke('runSetup');
      setQueued(res.jobId);
    } catch (e) {
      setError(String(e?.message ?? e));
    } finally {
      setStarting(false);
    }
  };

  const ready = status && status.missing.length === 0;
  // Disable the button from the click until the queued job has finished.

  return (
    <div style={box}>
      <h2 style={{ marginTop: 0 }}>ClosedLoop</h2>
      <p>Database setup. Creates the ClosedLoop tables in this site's Forge SQL database.</p>
      <button
        style={{ ...button, opacity: busy ? 0.6 : 1, cursor: busy ? 'default' : 'pointer' }}
        onClick={runSetup}
        disabled={busy}
      >
        {busy ? 'Setting up…' : 'Run setup'}
      </button>{' '}
      <button style={{ ...button, background: '#44546F' }} onClick={refresh}>Refresh</button>
      {busy && queued && <p>Setup job queued ({queued}). Checking every 3 seconds…</p>}
      {error && <p style={{ color: '#AE2E24' }}>Error: {error}</p>}
      {status && (
        <>
          <h3>
            {ready ? 'All tables exist' : `${status.missing.length} of ${status.expected.length} tables missing`}
          </h3>
          <p>
            Query: <code>{status.query}</code>
          </p>
          <pre style={{ background: '#F7F8F9', padding: 12, borderRadius: 4 }}>
            {status.tables.length ? status.tables.join('\n') : '(no tables yet)'}
          </pre>
          {status.missing.length > 0 && <p>Missing: {status.missing.join(', ')}</p>}
          <p>Migrations applied: {status.migrations.length}</p>
        </>
      )}
    </div>
  );
}
