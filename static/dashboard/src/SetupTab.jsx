// Setup tab: the database check from M0 (SHOW TABLES, applied and pending migrations) and a manual
// "Run setup". Setup also runs by itself on install and before an import when the code has a newer
// schema than the database. Above it, the Jira and Confluence checklist (M3, SetupChecklist.jsx).

import React, { useCallback, useEffect, useState } from 'react';
import { invoke } from '@forge/bridge';
import { Button, Card, LinkButton, Notice, Row, Section, Small, Stack, colors, errorText } from './ui.jsx';
import SetupChecklist from './SetupChecklist.jsx';

export default function SetupTab() {
  return (
    <div className="cl-stack g-xxl">
      <SetupChecklist />
      <SupervisorsSection />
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

/**
 * Shift supervisors, per line and shift with operators on the roster. Training tasks are assigned to
 * them, and only they can mark training for their shift on the CAPA panel (anyone can while none is set).
 */
function SupervisorsSection() {
  const [rows, setRows] = useState(null);
  const [error, setError] = useState(null);
  const [editing, setEditing] = useState(null);
  const [query, setQuery] = useState('');
  const [found, setFound] = useState([]);
  const [note, setNote] = useState(null);

  const refresh = useCallback(async () => {
    try {
      setRows((await invoke('getSupervisors')).rows);
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  useEffect(() => {
    if (!editing || query.trim().length < 2) { setFound([]); return undefined; }
    const t = setTimeout(async () => {
      const r = await invoke('searchUsers', { query });
      setFound(r.users ?? []);
      setNote(r.error ?? null);
    }, 300);
    return () => clearTimeout(t);
  }, [editing, query]);

  const [assigned, setAssigned] = useState(null);
  const save = async (key, user) => {
    const r = await invoke('setSupervisor', { key, accountId: user?.accountId ?? null, displayName: user?.displayName ?? null });
    const keys = r?.assignedTasks ?? [];
    const failed = r?.assignErrors ?? [];
    setAssigned(keys.length || failed.length ? {
      tone: failed.length ? 'warn' : 'success',
      text: [keys.length ? `Assigned ${keys.join(', ')} to ${user?.displayName ?? 'the supervisor'}.` : '', failed.length ? `Could not assign: ${failed.join('; ')}` : ''].filter(Boolean).join(' '),
    } : null);
    setEditing(null);
    setQuery('');
    await refresh();
  };

  return (
    <Section title="Shift supervisors" subtitle="Training tasks go to the shift's supervisor, who marks operators trained on the CAPA.">
      {error && <Notice tone="danger">{error}</Notice>}
      {assigned && <Notice tone={assigned.tone}>{assigned.text}</Notice>}
      {rows && !rows.length && <Small>No roster yet. Import roster.csv on the Data tab, then set a supervisor per line and shift here.</Small>}
      {rows && rows.length > 0 && (
        <Stack gap="sm">
          {rows.map((r) => (
            <Card key={r.key} tight>
              <Stack gap="sm">
                <Row between gap="md">
                  <span className="cl-p"><b>Line {r.line.replace(/^L/, '')} · Shift {r.shift}</b> <span className="cl-small cl-muted">({r.stations.length} station{r.stations.length === 1 ? '' : 's'})</span></span>
                  <Row gap="sm">
                    <span className="cl-small">{r.supervisor?.displayName ?? 'Not set'}</span>
                    <LinkButton onClick={() => { setEditing(editing === r.key ? null : r.key); setQuery(''); }}>{editing === r.key ? 'Cancel' : r.supervisor ? 'Change' : 'Set'}</LinkButton>
                    {r.supervisor && editing !== r.key && <LinkButton onClick={() => save(r.key, null)}>Clear</LinkButton>}
                  </Row>
                </Row>
                {editing === r.key && (
                  <Stack gap="xs">
                    <input className="cl-input" autoFocus placeholder="Search people by name" value={query} onChange={(e) => setQuery(e.target.value)} aria-label={`Supervisor for line ${r.line} shift ${r.shift}`} />
                    {note && <Small>{note}</Small>}
                    {found.map((u) => (
                      <div key={u.accountId}><LinkButton onClick={() => save(r.key, u)}>{u.displayName}</LinkButton></div>
                    ))}
                  </Stack>
                )}
              </Stack>
            </Card>
          ))}
          <Small faint>Without a supervisor, tasks are created unassigned and anyone can mark training on the CAPA.</Small>
        </Stack>
      )}
      {!rows && !error && <Small faint>Loading…</Small>}
    </Section>
  );
}
