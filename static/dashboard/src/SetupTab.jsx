// Setup tab: the database check from M0 (SHOW TABLES, applied and pending migrations) and a manual
// "Run setup". Setup also runs by itself on install and before an import when the code has a newer
// schema than the database. Above it, the Jira and Confluence checklist (M3, SetupChecklist.jsx).

import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import { Button, Notice, Section, colors, errorText } from './ui.jsx';
import SetupChecklist from './SetupChecklist.jsx';

export default function SetupTab() {
  return (
    <div className="cl-stack g-xxl">
      <SetupChecklist />
      <DatabaseSection />
    </div>
  );
}

function DatabaseSection() {
  const [status, setStatus] = useState(null);
  const [error, setError] = useState(null);
  const [queued, setQueued] = useState(null);
  const [starting, setStarting] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setStatus(await invoke('getSetupStatus'));
      setError(null);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  // While a setup job is queued, poll until it has reported back.
  useEffect(() => {
    if (!queued || status?.lastRun?.jobId === queued) return undefined;
    const t = setTimeout(refresh, 3000);
    return () => clearTimeout(t);
  }, [queued, status, refresh]);

  // Disabled from the click until the queued job has finished.
  const busy = starting || (Boolean(queued) && status?.lastRun?.jobId !== queued);

  const runSetup = async () => {
    if (busy) return;
    setStarting(true);
    setError(null);
    try {
      setQueued((await invoke('runSetup')).jobId);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setStarting(false);
    }
  };

  const ready = status && status.missing.length === 0 && status.pending.length === 0;

  return (
    <Section card title="Database" subtitle="The ClosedLoop tables in this site's Forge SQL database.">
      <p style={{ marginTop: 0 }}>Creates or updates the ClosedLoop tables in this site's Forge SQL database.</p>
      <div style={{ display: 'flex', gap: 8 }}>
        <Button disabled={busy} onClick={runSetup}>{busy ? 'Setting up…' : 'Run setup'}</Button>
        <Button kind="subtle" onClick={refresh}>Refresh</Button>
      </div>
      {busy && queued && <p>Setup job queued ({queued}). Checking every 3 seconds…</p>}
      {error && <Notice tone="danger">Error: {error}</Notice>}
      {status && (
        <>
          <h4 style={{ marginBottom: 6 }}>
            {ready
              ? 'All tables exist and the database is up to date'
              : `${status.missing.length} of ${status.expected.length} tables missing, ${status.pending.length} migrations pending`}
          </h4>
          <p style={{ margin: '4px 0' }}>Query: <code>{status.query}</code></p>
          <pre className="cl-code" style={{ display: 'block', padding: 12, whiteSpace: 'pre-wrap' }}>
            {status.tables.length ? status.tables.join('\n') : '(no tables yet)'}
          </pre>
          {status.missing.length > 0 && <p>Missing: {status.missing.join(', ')}</p>}
          <p>Migrations applied: {status.migrations.length}{status.pending.length > 0 && `; pending: ${status.pending.join(', ')}`}</p>
        </>
      )}
    </Section>
  );
}
