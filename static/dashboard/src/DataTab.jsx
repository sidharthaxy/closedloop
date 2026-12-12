// Data: bring in line data (production file, optional bad parts by type), people and training, and
// see past imports with what each one found. Every file is checked first; nothing is saved until
// "Import N rows". Rows are all-or-nothing: a file with any row to fix is not imported.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@forge/bridge';
import Spinner from '@atlaskit/spinner';
import ProgressBar from '@atlaskit/progress-bar';
import { cancelChecked, checkFile, checkSummary, confirmChecked } from './importFlow.js';
import {
  Box, Button, Card, Columns, Heading, Inline, LinkButton, Lozenge, Notice, Section, Stack, Subtle, Text,
  downloadText, errorText, fmt, tableStyle, td, th, token, when, xcss,
} from './ui.jsx';

const KIND_TEXT = {
  line: { title: 'Production file', sub: 'Parts made and bad parts, per station, week and shift.', badge: 'REQUIRED', look: 'inprogress' },
  defects: { title: 'Bad parts by type', sub: 'Splits bad parts into types like “low torque”, so each problem is tracked on its own.', badge: 'OPTIONAL', look: 'default' },
  roster: { title: 'Roster', sub: 'Who works which station and shift' },
  training: { title: 'Training records', sub: 'Who is trained on which SOP version' },
};
const WRITE_TEXT = { QUEUED: 'Waiting to start', VALIDATING: 'Checking again', WRITING: 'Saving' };

function errorsCsv(errors) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return ['file,line,column,value,problem', ...errors.map((e) => [q(e.file), e.line || '', q(e.column), q(e.value), q(e.message)].join(','))].join('\n') + '\n';
}

/** A hidden file input behind an ADS button. */
function FilePick({ file, onPick, disabled, label = 'Choose CSV file' }) {
  const input = useRef(null);
  return (
    <Inline space="space.100" alignBlock="center" shouldWrap>
      <input
        ref={input} type="file" accept=".csv,text/csv" hidden
        onChange={(e) => { onPick(e.target.files?.[0] ?? null); e.target.value = ''; }}
      />
      <Button onClick={() => input.current?.click()} disabled={disabled}>{file ? 'Choose another file' : label}</Button>
      {file && (
        <Inline space="space.050" alignBlock="center">
          <Text weight="medium">{file.name}</Text>
          <Button appearance="subtle" spacing="compact" disabled={disabled} onClick={() => onPick(null)} aria-label={`Remove ${file.name}`}>Remove</Button>
        </Inline>
      )}
    </Inline>
  );
}

function UploadButton({ onPick, disabled }) {
  const input = useRef(null);
  return (
    <>
      <input ref={input} type="file" accept=".csv,text/csv" hidden onChange={(e) => { onPick(e.target.files?.[0] ?? null); e.target.value = ''; }} />
      <Button onClick={() => input.current?.click()} disabled={disabled}>Upload</Button>
    </>
  );
}

function Progress({ p }) {
  if (!p) return null;
  const text = p.phase === 'setup' ? 'Updating the database first. This takes up to a minute…'
    : p.phase === 'sending' ? `Sending ${p.name}: part ${fmt(p.done + 1)} of ${fmt(p.total)}`
      : p.phase === 'checking' ? `Checking every row of ${p.name}…`
        : p.phase === 'writing' ? `${WRITE_TEXT[p.status] ?? 'Saving'} ${p.name}${p.status === 'WRITING' && p.total ? `: ${fmt(p.done)} of ${fmt(p.total)} rows` : '…'}`
          : '';
  const value = p.phase === 'sending' && p.total ? (p.done + 1) / p.total : p.phase === 'writing' && p.status === 'WRITING' && p.total ? p.done / p.total : undefined;
  return (
    <Stack space="space.075">
      <ProgressBar value={value} isIndeterminate={value === undefined} ariaLabel={text} />
      <Subtle>{text}</Subtle>
    </Stack>
  );
}

/** "Ready to import" after a check: counts, problems, and Import / Fix the file first. */
function CheckResult({ checks, onImport, onCancel, writing }) {
  const [all, setAll] = useState(false);
  const sums = checks.map((c) => ({ ...c, sum: checkSummary(c.row) }));
  const ok = sums.every((c) => c.row.status === 'CHECKED');
  const good = sums.reduce((n, c) => n + (c.sum.good ?? 0), 0);
  const bad = sums.reduce((n, c) => n + c.sum.bad, 0);
  const first = sums[0];
  const errors = sums.flatMap((c) => c.sum.errors.map((e) => ({ ...e, file: c.row.file_name })));
  const shown = all ? errors : errors.slice(0, 8);
  const big = (n, label, color) => (
    <Stack space="space.025">
      <span style={{ font: token('font.heading.large'), color: token(color) }}>{n}</span>
      <Subtle size="medium">{label}</Subtle>
    </Stack>
  );
  return (
    <Card>
      <Stack space="space.200">
        <Heading size="small" as="h3">{ok ? 'Ready to import' : 'Some rows need fixing'}</Heading>
        <Inline space="space.600" shouldWrap>
          {big(fmt(good), 'rows look good', 'color.text.success')}
          {first?.sum.stations !== null && first?.sum.stations !== undefined && big(fmt(first.sum.stations), `stations${first.sum.newStations ? `, ${fmt(first.sum.newStations)} of them new` : ''}`, 'color.text')}
          {big(fmt(bad), bad === 1 ? 'row needs fixing' : 'rows need fixing', bad ? 'color.text.danger' : 'color.text.subtlest')}
        </Inline>
        {sums.filter((c) => c.row.status === 'FAILED').map((c) => (
          <Notice key={c.row.id} tone="danger" title={`${c.row.file_name} could not be checked`}>{c.row.message ?? 'Try again.'}</Notice>
        ))}
        {errors.length > 0 && (
          <Stack space="space.075">
            {shown.map((e, i) => (
              <Text key={i}>
                {e.line ? `Row ${fmt(e.line)}` : e.file}{checks.length > 1 && e.line ? ` of ${e.file}` : ''}: {e.message}
              </Text>
            ))}
            <Inline space="space.200">
              {errors.length > shown.length && <LinkButton onClick={() => setAll(true)}>Show all {fmt(errors.length)}</LinkButton>}
              <LinkButton onClick={() => downloadText('problems.csv', errorsCsv(errors))}>Download the list</LinkButton>
            </Inline>
          </Stack>
        )}
        {writing ? <Progress p={writing} /> : (
          <Inline space="space.100" alignBlock="center" shouldWrap>
            {ok ? (
              <>
                <Button appearance="primary" onClick={onImport}>Import {fmt(good)} rows</Button>
                <Button appearance="subtle" onClick={onCancel}>Cancel</Button>
              </>
            ) : (
              <>
                <Button appearance="primary" onClick={onCancel}>Fix the file first</Button>
                <Subtle>Nothing was saved. Fix these rows and check the file again.</Subtle>
              </>
            )}
          </Inline>
        )}
      </Stack>
    </Card>
  );
}

/** The check, confirm, cancel cycle for one group of files (line data, roster or training). */
function useImport(onSaved) {
  const [progress, setProgress] = useState(null);
  const [checks, setChecks] = useState(null); // [{ kind, row }]
  const [writing, setWriting] = useState(null);
  const [error, setError] = useState(null);
  const [saved, setSaved] = useState(null);

  const check = async (files) => {
    setError(null); setSaved(null); setChecks(null);
    const out = [];
    try {
      for (const f of files) {
        const name = f.file.name;
        setProgress({ phase: 'sending', name, done: 0, total: 1 });
        const row = await checkFile(f.kind, f.file, {
          runDetection: f.runDetection ?? true,
          batchId: f.withLine ? out[0]?.row.id : null,
          onProgress: (p) => setProgress({ ...p, name }),
        });
        out.push({ kind: f.kind, row });
        if (row.status !== 'CHECKED') break; // the bad parts file is not checked against a rejected production file
      }
      setChecks(out);
    } catch (e) {
      setError(errorText(e));
      await Promise.all(out.map((c) => cancelChecked(c.row.id)));
    } finally {
      setProgress(null);
    }
  };
  const confirm = async () => {
    setError(null);
    const done = [];
    try {
      for (const c of checks) {
        const name = c.row.file_name;
        setWriting({ phase: 'writing', name, status: 'QUEUED' });
        const row = await confirmChecked(c.row.id, (r) => setWriting({
          phase: 'writing', name, status: r.status, done: Number(r.rows_written ?? 0), total: Number(r.rows_to_write ?? 0),
        }));
        done.push(row);
        if (row.status !== 'DONE') throw new Error(`${name} was not saved: ${row.message ?? row.status.toLowerCase()}`);
      }
      setSaved(done);
      setChecks(null);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setWriting(null);
      onSaved?.();
    }
  };
  const cancel = async () => {
    const ids = (checks ?? []).filter((c) => c.row.status === 'CHECKED').map((c) => c.row.id);
    setChecks(null);
    await Promise.all(ids.map(cancelChecked));
  };
  return { progress, checks, writing, error, saved, check, confirm, cancel, busy: Boolean(progress || writing), clearSaved: () => setSaved(null) };
}

function savedText(rows) {
  return rows.map((r) => {
    const parts = [
      Number(r.rows_new) ? `${fmt(r.rows_new)} new` : null,
      Number(r.rows_changed) ? `${fmt(r.rows_changed)} changed` : null,
      Number(r.rows_unchanged) ? `${fmt(r.rows_unchanged)} already there` : null,
    ].filter(Boolean);
    return `${r.file_name}: ${fmt(r.rows_to_write ?? r.rows_total)} rows saved${parts.length ? ` (${parts.join(', ')})` : ''}.`;
  }).join(' ');
}

const isTrue = (v) => v === true || Number(v) === 1;

function foundLook(r) {
  if (r.status === 'UNDONE') return { text: 'Undone' };
  if (r.status === 'UNDOING') return { text: 'Undoing…' };
  if (r.status === 'REJECTED') return { text: `Not imported: ${fmt(r.error_count)} problem${Number(r.error_count) === 1 ? '' : 's'}`, lozenge: 'removed' };
  if (r.status === 'FAILED') return { text: 'Failed', lozenge: 'removed' };
  if (r.status !== 'DONE') return { text: 'Importing…' };
  if (r.kind === 'roster') return { text: 'Roster updated' };
  if (r.kind === 'training') return { text: 'Training records updated' };
  if (r.kind !== 'line' && r.kind !== 'defects') return { text: r.message ?? 'Imported' };
  if (!r.found) return { text: r.kind === 'line' && !isTrue(r.run_detection) ? 'Checked with its bad parts file' : 'Checking stations…' };
  return { text: r.found, lozenge: /new problem|known problem/.test(r.found) ? 'removed' : null };
}

export default function DataTab() {
  const [overview, setOverview] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [lineFile, setLineFile] = useState(null);
  const [defectsFile, setDefectsFile] = useState(null);
  const [confirmUndo, setConfirmUndo] = useState(null);
  const [undoError, setUndoError] = useState(null);

  const refresh = useCallback(async () => {
    try {
      setOverview(await invoke('getDataOverview'));
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  const lineImport = useImport(refresh);
  const rosterImport = useImport(refresh);
  const trainingImport = useImport(refresh);
  const anyBusy = lineImport.busy || rosterImport.busy || trainingImport.busy;

  const imports = (overview?.imports ?? []).filter((r) => !isTrue(r.check_only) && r.status !== 'CANCELLED');
  const undoing = imports.some((r) => r.status === 'UNDOING');
  const waitingFound = imports.some((r) => foundLook(r).text === 'Checking stations…'
    && Date.now() - Date.parse(`${String(r.created_at).replace(' ', 'T').replace(/Z?$/, 'Z')}`) < 10 * 60_000);
  useEffect(() => {
    if (!undoing && !waitingFound) return undefined;
    const t = setTimeout(refresh, 3000);
    return () => clearTimeout(t);
  }, [undoing, waitingFound, overview, refresh]);

  async function undo(batchId) {
    setUndoError(null);
    setConfirmUndo(null);
    try {
      const r = await invoke('undoImport', { batchId });
      if (r.error) setUndoError(r.error);
      await refresh();
    } catch (e) {
      setUndoError(errorText(e));
    }
  }

  const template = (kind) => {
    const f = overview?.formats.find((x) => x.kind === kind);
    if (f) downloadText(f.fileName, f.template);
  };
  const checkLine = () => lineImport.check([
    { kind: 'line', file: lineFile, runDetection: !defectsFile },
    ...(defectsFile ? [{ kind: 'defects', file: defectsFile, withLine: true }] : []),
  ]);

  return (
    <Stack space="space.400">
      {loadError && <Notice tone="danger" title="Could not load the Data tab">{loadError}</Notice>}
      {overview?.pending?.length > 0 && (
        <Notice tone="warn">The database needs an update. It runs by itself when you check a file, or from the Setup tab.</Notice>
      )}

      <Box as="section">
        <Stack space="space.200">
          <Stack space="space.050">
            <Heading size="medium" as="h2">Bring in your line data</Heading>
            <Text color="color.text.subtle">How many parts each station made per week, and how many were bad. ClosedLoop checks every station after each import.</Text>
          </Stack>
          {lineImport.checks ? (
            <CheckResult
              checks={lineImport.checks}
              writing={lineImport.writing}
              onImport={async () => { await lineImport.confirm(); setLineFile(null); setDefectsFile(null); }}
              onCancel={lineImport.cancel}
            />
          ) : (
            <>
              <Columns min={300} gap="space.200">
                {[['line', lineFile, setLineFile], ['defects', defectsFile, setDefectsFile]].map(([kind, file, set]) => (
                  <Card key={kind} look="dashed">
                    <Stack space="space.150">
                      <Box><Lozenge appearance={KIND_TEXT[kind].look}>{KIND_TEXT[kind].badge}</Lozenge></Box>
                      <Stack space="space.050">
                        <Heading size="xsmall" as="h3">{KIND_TEXT[kind].title}</Heading>
                        <Subtle size="medium">{KIND_TEXT[kind].sub}</Subtle>
                      </Stack>
                      <FilePick file={file} onPick={set} disabled={anyBusy} />
                      <Box><LinkButton onClick={() => template(kind)} disabled={!overview}>Download template</LinkButton></Box>
                    </Stack>
                  </Card>
                ))}
              </Columns>
              {lineImport.progress ? <Progress p={lineImport.progress} /> : (
                <Inline space="space.150" alignBlock="center">
                  <Button appearance="primary" disabled={!lineFile || anyBusy || !overview} onClick={checkLine}>Check files</Button>
                  <Subtle size="medium">{lineFile || !defectsFile ? 'Nothing is saved until you confirm.' : 'Choose the production file too: bad parts by type go with it.'}</Subtle>
                </Inline>
              )}
            </>
          )}
          {lineImport.error && <Notice tone="danger">{lineImport.error}</Notice>}
          {lineImport.saved && (
            <Notice tone="success" title="Imported">
              {`${savedText(lineImport.saved)} ClosedLoop is checking every station now; Past imports shows what it finds.`}
            </Notice>
          )}
          <details style={{ border: `${token('border.width')} solid ${token('color.border')}`, borderRadius: token('radius.large'), padding: `${token('space.150')} ${token('space.200')}` }}>
            <summary style={{ cursor: 'pointer', font: token('font.heading.xsmall') }}>What should the files look like?</summary>
            <Box xcss={xcss({ paddingBlockStart: 'space.150' })}>
              <Stack space="space.150">
                <Text>One row per station, week and shift. A new station code such as L2_S32 adds Line 2, Station 32. Importing the same file again never adds duplicates.</Text>
                {(overview?.formats ?? []).map((f) => (
                  <Stack key={f.kind} space="space.050">
                    <Text weight="bold">{KIND_TEXT[f.kind]?.title ?? f.label} ({f.fileName})</Text>
                    <Box>
                      <code style={{ font: token('font.code'), background: token('color.background.neutral'), padding: `${token('space.025')} ${token('space.100')}`, borderRadius: token('radius.small') }}>{f.columns.join(', ')}</code>
                    </Box>
                    <Subtle>{f.help}</Subtle>
                  </Stack>
                ))}
              </Stack>
            </Box>
          </details>
        </Stack>
      </Box>

      <Section title="People and training">
        <Columns min={300} gap="space.200">
          {[['roster', rosterImport], ['training', trainingImport]].map(([kind, flow]) => (
            <Card key={kind}>
              <Stack space="space.150">
                <Inline spread="space-between" alignBlock="center" space="space.150">
                  <Stack space="space.025">
                    <Text weight="bold">{KIND_TEXT[kind].title}</Text>
                    <Subtle>{KIND_TEXT[kind].sub}</Subtle>
                  </Stack>
                  {!flow.checks && !flow.progress && (
                    <UploadButton disabled={anyBusy || !overview} onPick={(file) => file && flow.check([{ kind, file }])} />
                  )}
                </Inline>
                {flow.progress && <Progress p={flow.progress} />}
                {flow.checks && <CheckResult checks={flow.checks} writing={flow.writing} onImport={flow.confirm} onCancel={flow.cancel} />}
                {flow.error && <Notice tone="danger">{flow.error}</Notice>}
                {flow.saved && <Text color="color.text.success">{savedText(flow.saved)}</Text>}
                {!flow.checks && <Box><LinkButton onClick={() => template(kind)} disabled={!overview}>Download template</LinkButton></Box>}
              </Stack>
            </Card>
          ))}
        </Columns>
      </Section>

      <Section title="Past imports">
        {undoError && <Notice tone="danger">{undoError}</Notice>}
        {overview?.undo && (
          <Notice tone={overview.undo.status === 'DONE' ? 'info' : 'danger'} title={`Last undo, ${when(overview.undo.at)}`}>{overview.undo.message}</Notice>
        )}
        {!overview ? <Spinner label="Loading" /> : imports.length ? (
          <Card look="flush">
            <table style={tableStyle}>
              <thead>
                <tr><th style={th}>File</th><th style={th}>Rows</th><th style={th}>When</th><th style={th}>What it found</th><th style={th}><span hidden>Undo</span></th></tr>
              </thead>
              <tbody>
                {imports.map((r) => {
                  const f = foundLook(r);
                  return (
                    <tr key={r.id}>
                      <td style={td}><Text weight="medium">{r.file_name}</Text></td>
                      <td style={td}>{fmt(r.rows_total)}</td>
                      <td style={td}>{when(r.created_at)}</td>
                      <td style={td}>{f.lozenge ? <Lozenge appearance={f.lozenge}>{f.text}</Lozenge> : <Text>{f.text}</Text>}</td>
                      <td style={{ ...td, whiteSpace: 'nowrap' }}>
                        {r.status !== 'DONE' ? null : !r.batch_id ? (
                          <Subtle>Import it again to undo</Subtle>
                        ) : r.batch_id !== r.id ? (
                          <Subtle>Undone with its production file</Subtle>
                        ) : confirmUndo === r.id ? (
                          <Inline space="space.075" alignBlock="center">
                            <Text size="small">Remove this data?</Text>
                            <Button appearance="danger" spacing="compact" onClick={() => undo(r.id)}>Undo</Button>
                            <Button appearance="subtle" spacing="compact" onClick={() => setConfirmUndo(null)}>Keep</Button>
                          </Inline>
                        ) : (
                          <LinkButton disabled={anyBusy || undoing} onClick={() => setConfirmUndo(r.id)}>Undo</LinkButton>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        ) : <Subtle size="medium">No imports yet.</Subtle>}
        <Box xcss={xcss({ paddingBlockStart: 'space.100' })}>
          <Subtle>
            Undo removes the rows of that import (a production file and its bad parts file count as one), checks the stations
            again and closes a CAPA that came only from that data, with a comment in Jira. Jira issues are never deleted.
          </Subtle>
        </Box>
      </Section>
    </Stack>
  );
}
