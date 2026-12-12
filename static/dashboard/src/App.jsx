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
    if (!queued || (status && status.missing.length === 0)) return undefined;
    const t = setTimeout(refresh, 3000);
    return () => clearTimeout(t);
  }, [queued, status, refresh]);

  const runSetup = async () => {
    setError(null);
    try {
      const res = await invoke('runSetup');
      setQueued(res.jobId);
    } catch (e) {
      setError(String(e?.message ?? e));
    }
  };

  const ready = status && status.missing.length === 0;

  return (
    <div style={box}>
      <h2 style={{ marginTop: 0 }}>ClosedLoop</h2>
      <p>Database setup. Creates the ClosedLoop tables in this site's Forge SQL database.</p>
      <button style={button} onClick={runSetup}>Run setup</button>{' '}
      <button style={{ ...button, background: '#44546F' }} onClick={refresh}>Refresh</button>
      {queued && !ready && <p>Setup job queued ({queued}). Checking every 3 seconds…</p>}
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
