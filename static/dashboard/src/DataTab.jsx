// Data tab: import CSV files (line data, defects by code, roster, training), download templates,
// and see what is stored. The file is read in the browser, cut into chunks that fit one job-queue
// event, and sent through the resolver; the queue job checks the whole file and writes it only if
// every row is good. This tab polls the import's status row for progress.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@forge/bridge';
import { chunkLines, splitLines, stripBom } from '../../../src/engine/csv.js';
import {
  Button, Notice, ProgressBar, Section, colors, downloadText, errorText, fmt, num, table, td, th,
} from './ui.jsx';
import DetectionSection from './DetectionSection.jsx';

const CHUNK_BYTES = 64_000; // JSON-encoded; a queue event may be at most 100 KB
const MAX_FILE_BYTES = 20 * 1024 * 1024;
const POLL_MS = 1500;
const TERMINAL = new Set(['DONE', 'REJECTED', 'FAILED']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const STATUS_TEXT = {
  RECEIVING: 'Waiting for the import job',
  VALIDATING: 'Checking every row',
  WRITING: 'Writing',
  DONE: 'Imported',
  REJECTED: 'Rejected',
  FAILED: 'Failed',
  UNDOING: 'Undoing…',
  UNDONE: 'Undone',
};

function errorsCsv(errors) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return ['line,column,value,problem', ...errors.map((e) => [e.line || '', q(e.column), q(e.value), q(e.message)].join(','))].join('\n') + '\n';
}

/** The browser's file picker has no clear button; this one empties the picker and the state. */
function ClearFile({ name, inputRef, onClear, disabled }) {
  return (
    <button
      type="button"
      aria-label={`Remove ${name}`}
      title={`Remove ${name}`}
      disabled={disabled}
      onClick={() => { if (inputRef.current) inputRef.current.value = ''; onClear(); }}
      style={{
        border: 0, background: '#E9EBEE', color: colors.text, borderRadius: 12, width: 24, height: 24,
        cursor: disabled ? 'default' : 'pointer', fontSize: 15, lineHeight: '24px', padding: 0, opacity: disabled ? 0.55 : 1,
      }}
    >
      ×
    </button>
  );
}

export default function DataTab() {
  const [overview, setOverview] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [kind, setKind] = useState('line');
  const [file, setFile] = useState(null);
  const [defectsFile, setDefectsFile] = useState(null); // optional, with line data
  const [step, setStep] = useState(null); // which file of a pair is being imported
  const [detectionWait, setDetectionWait] = useState(null); // { importId } of the import that queued detection
  const [phase, setPhase] = useState('idle'); // idle | sending | setup | processing
  const [sent, setSent] = useState({ done: 0, total: 0 });
  const [importRow, setImportRow] = useState(null);
  const [runError, setRunError] = useState(null);
  const [showAll, setShowAll] = useState(false);
  const fileInput = useRef(null);
  const defectsInput = useRef(null);

  const refresh = useCallback(async () => {
    try {
      setOverview(await invoke('getDataOverview'));
      setLoadError(null);
    } catch (e) {
      setLoadError(errorText(e));
    }
  }, []);

  useEffect(() => { refresh(); }, [refresh]);

  // Undo import: a confirmation on the row, then the queued job; the table polls until it is done.
  const [confirmUndo, setConfirmUndo] = useState(null); // batch id
  const [undoError, setUndoError] = useState(null);
  const undoing = overview?.imports?.some((r) => r.status === 'UNDOING');
  useEffect(() => {
    if (!undoing) return undefined;
    const t = setTimeout(refresh, 3000);
    return () => clearTimeout(t);
  }, [undoing, overview, refresh]);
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

  const format = overview?.formats.find((f) => f.kind === kind);
  const busy = phase !== 'idle';

  async function waitForSetup() {
    for (let i = 0; i < 60; i += 1) {
      await sleep(3000);
      const s = await invoke('getSetupStatus');
      if (!s.pending.length && !s.missing.length) return;
    }
    throw new Error('The database update is taking too long. Open the Setup tab and check it.');
  }

  /** Imports one file and waits for its result. Returns the final imports row. */
  async function importOne(kindToSend, theFile, runDetection, batchId = null) {
    if (theFile.size > MAX_FILE_BYTES) throw new Error(`${theFile.name} is larger than 20 MB. Split it into smaller files.`);
    setPhase('sending');
    setImportRow(null);
    const lines = splitLines(stripBom(await theFile.text()));
    if (!lines.length || !lines[0].trim()) throw new Error(`${theFile.name} is empty, or its first line (the header) is blank.`);
    const [header, ...data] = lines;
    while (data.length && !data[data.length - 1].trim()) data.pop();
    const chunks = chunkLines(data, 2, CHUNK_BYTES);
    setSent({ done: 0, total: chunks.length });

    const input = { kind: kindToSend, fileName: theFile.name, header, totalChunks: chunks.length, runDetection, ...(batchId ? { batchId } : {}) };
    let started = await invoke('startImport', input);
    if (started.needsSetup) {
      setPhase('setup');
      await waitForSetup();
      setPhase('sending');
      started = await invoke('startImport', input);
    }
    if (started.error) throw new Error(`${theFile.name}: ${started.error}`);

    for (const [seq, c] of chunks.entries()) {
      const r = await invoke('importChunk', { importId: started.importId, seq, firstLine: c.firstLine, text: c.text });
      if (r.error) throw new Error(`Sending part ${seq + 1} of ${chunks.length}: ${r.error}`);
      setSent({ done: seq + 1, total: chunks.length });
    }

    setPhase('processing');
    for (;;) {
      const row = await invoke('getImport', { importId: started.importId });
      if (row.error) throw new Error(row.error);
      setImportRow(row);
      if (TERMINAL.has(row.status)) return row;
      await sleep(POLL_MS);
    }
  }

  async function runImport() {
    if (!file || busy) return;
    setRunError(null);
    setImportRow(null);
    setShowAll(false);
    try {
      const pair = kind === 'line' && defectsFile;
      setStep(pair ? `1 of 2: ${file.name}` : null);
      // Line data sent with its defects file: detection waits for the defects file.
      let last = await importOne(kind, file, !pair);
      if (pair && last.status === 'DONE') {
        setStep(`2 of 2: ${defectsFile.name}`);
        // The defects file joins the line data's batch: one "Undo import" removes both.
        last = await importOne('defects', defectsFile, true, last.id);
      } else if (pair) {
        setRunError(`${file.name} was not imported, so ${defectsFile.name} was not sent either.`);
      }
      // A finished line data or defects import queues detection; the section below waits for it.
      if (last.status === 'DONE' && (last.kind === 'line' || last.kind === 'defects')) setDetectionWait({ importId: last.id });
      await refresh();
    } catch (e) {
      setRunError(errorText(e));
    } finally {
      setPhase('idle');
      setStep(null);
    }
  }

  const st = importRow?.status;
  const errors = importRow?.errors ?? [];
  const shown = showAll ? errors : errors.slice(0, 50);

  return (
    <div>
      {loadError && <Notice tone="danger">Could not load the Data tab: {loadError}</Notice>}
      {overview?.pending?.length > 0 && (
        <Notice tone="warn">
          The database needs an update ({overview.pending.length} change{overview.pending.length === 1 ? '' : 's'}).
          It runs by itself when you start an import, or from the Setup tab.
        </Notice>
      )}

      <Section title="Import a CSV file">
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 10 }} role="radiogroup" aria-label="What the file holds">
          {(overview?.formats ?? []).map((f) => (
            <label
              key={f.kind}
              style={{
                border: `1px solid ${kind === f.kind ? colors.brand : colors.border}`, borderRadius: 4, padding: '6px 10px',
                cursor: busy ? 'default' : 'pointer', background: kind === f.kind ? '#E9F2FF' : '#fff',
              }}
            >
              <input
                type="radio"
                name="kind"
                value={f.kind}
                checked={kind === f.kind}
                disabled={busy}
                onChange={() => setKind(f.kind)}
                style={{ marginRight: 6 }}
              />
              {f.label}
            </label>
          ))}
        </div>
        {format && (
          <p style={{ margin: '0 0 10px', color: colors.subtle, fontSize: 13 }}>
            Columns: <code>{format.columns.join(', ')}</code>. {format.help}
          </p>
        )}
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <input
            ref={fileInput}
            type="file"
            accept=".csv,text/csv"
            disabled={busy}
            aria-label="CSV file"
            onChange={(e) => { setFile(e.target.files?.[0] ?? null); setImportRow(null); setRunError(null); }}
          />
          {file && <ClearFile name={file.name} inputRef={fileInput} disabled={busy} onClear={() => { setFile(null); setImportRow(null); setRunError(null); }} />}
          <Button disabled={!file || busy || !overview} onClick={runImport}>
            {busy ? 'Importing…' : kind === 'line' && defectsFile ? 'Import both files' : `Import ${format ? format.label.toLowerCase() : ''}`}
          </Button>
        </div>
        {kind === 'line' && (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginTop: 8, fontSize: 13 }}>
            <label htmlFor="defects-file" style={{ color: colors.subtle }}>Defects by code for the same weeks (optional):</label>
            <input
              id="defects-file"
              ref={defectsInput}
              type="file"
              accept=".csv,text/csv"
              disabled={busy}
              onChange={(e) => { setDefectsFile(e.target.files?.[0] ?? null); setImportRow(null); setRunError(null); }}
            />
            {defectsFile && <ClearFile name={defectsFile.name} inputRef={defectsInput} disabled={busy} onClear={() => setDefectsFile(null)} />}
          </div>
        )}
        {kind === 'line' && (
          <p style={{ margin: '6px 0 0', color: colors.subtle, fontSize: 13 }}>
            Detection runs after the import. Send the defects file here too, so CAPAs are opened for the right defect
            code; without it every defect counts as QC_FAIL.
          </p>
        )}
        {step && <div style={{ fontSize: 13, marginTop: 8 }}>Importing file {step}</div>}

        {phase === 'setup' && <Notice tone="warn">Updating the database first. This takes up to a minute…</Notice>}
        {phase === 'sending' && sent.total > 0 && (
          <ProgressBar value={sent.done} max={sent.total} label={`Sending part ${fmt(sent.done)} of ${fmt(sent.total)}`} />
        )}
        {importRow && !TERMINAL.has(st) && (
          <>
            {st === 'RECEIVING' && (
              <ProgressBar value={importRow.chunks_received} max={importRow.total_chunks}
                label={`${STATUS_TEXT[st]}: ${fmt(importRow.chunks_received)} of ${fmt(importRow.total_chunks)} parts received`} />
            )}
            {st === 'VALIDATING' && <ProgressBar value={0} max={1} label={`${STATUS_TEXT[st]} (${fmt(importRow.rows_total)} rows)…`} />}
            {st === 'WRITING' && (
              <ProgressBar value={importRow.rows_written} max={importRow.rows_to_write}
                label={`${STATUS_TEXT[st]}: ${fmt(importRow.rows_written)} of ${fmt(importRow.rows_to_write)} rows`} />
            )}
            {importRow.message && <div style={{ fontSize: 13, color: colors.subtle }}>{importRow.message}</div>}
          </>
        )}
        {runError && <Notice tone="danger">{runError}</Notice>}

        {st === 'DONE' && (
          <Notice tone="success">
            <strong>{importRow.file_name} imported.</strong> {importRow.message}
          </Notice>
        )}
        {st === 'FAILED' && <Notice tone="danger"><strong>Import failed.</strong> {importRow.message}</Notice>}
        {st === 'REJECTED' && (
          <>
            <Notice tone="danger"><strong>{importRow.file_name} was not imported.</strong> {importRow.message}</Notice>
            <table style={table}>
              <thead>
                <tr><th style={{ ...th, width: 60 }}>Line</th><th style={{ ...th, width: 120 }}>Column</th><th style={th}>Problem</th></tr>
              </thead>
              <tbody>
                {shown.map((e, i) => (
                  <tr key={i}>
                    <td style={num}>{e.line || '–'}</td>
                    <td style={td}><code>{e.column || '–'}</code></td>
                    <td style={td}>{e.message}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div style={{ display: 'flex', gap: 8, marginTop: 8, alignItems: 'center' }}>
              {errors.length > shown.length && (
                <Button kind="subtle" onClick={() => setShowAll(true)}>Show all {fmt(errors.length)}</Button>
              )}
              <Button kind="subtle" onClick={() => downloadText(`errors_${importRow.file_name || 'import.csv'}`, errorsCsv(errors))}>
                Download the error list
              </Button>
              {importRow.error_count > errors.length && (
                <span style={{ fontSize: 13, color: colors.subtle }}>
                  The first {fmt(errors.length)} of {fmt(importRow.error_count)} problems are kept.
                </span>
              )}
            </div>
          </>
        )}
      </Section>

      <DetectionSection
        detection={overview?.detection ?? null}
        disabled={busy || !overview || overview?.pending?.length > 0}
        waitForImport={detectionWait?.importId ?? null}
        onRefresh={refresh}
        onWaitDone={() => setDetectionWait(null)}
      />

      <Section title="Templates">
        <p style={{ margin: '0 0 8px', fontSize: 13, color: colors.subtle }}>
          Import in this order: line data, then defects by code (optional), then roster, then training.
        </p>
        <table style={table}>
          <thead><tr><th style={th}>File</th><th style={th}>Columns</th><th style={th} /></tr></thead>
          <tbody>
            {(overview?.formats ?? []).map((f) => (
              <tr key={f.kind}>
                <td style={td}>{f.label}</td>
                <td style={td}><code>{f.columns.join(', ')}</code></td>
                <td style={{ ...td, textAlign: 'right' }}>
                  <Button kind="subtle" onClick={() => downloadText(f.fileName, f.template)}>Download {f.fileName}</Button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>

      <Section title="Stored in ClosedLoop" aside={<Button kind="subtle" disabled={busy} onClick={refresh}>Refresh</Button>}>
        {overview?.summary ? (
          <table style={{ ...table, width: 'auto', minWidth: 360 }}>
            <tbody>
              {[
                ['Lines', overview.summary.lines],
                ['Stations', overview.summary.stations],
                ['Line data rows (station × week × shift), from CSV', overview.summary.productionCsv],
                ['Defect code rows, from CSV', overview.summary.defectsCsv],
                ['Roster rows', overview.summary.roster],
                ['SOP training records', overview.summary.sopTraining],
              ].map(([label, n]) => (
                <tr key={label}><td style={td}>{label}</td><td style={num}>{fmt(n)}</td></tr>
              ))}
            </tbody>
          </table>
        ) : <p style={{ color: colors.subtle }}>{overview ? 'Available after the database update.' : 'Loading…'}</p>}
      </Section>

      {overview?.imports?.length > 0 && (
        <Section title="Recent imports">
          <p style={{ margin: '0 0 10px', fontSize: 13, color: colors.subtle }}>
            Undo import removes the rows of that import (line data with its defects file count as one), checks the
            stations again, dismisses signals that no longer hold and closes a CAPA that came only from that data,
            with a comment in Jira. Jira issues are never deleted.
          </p>
          {undoError && <Notice tone="danger">{undoError}</Notice>}
          {overview.undo && (
            <Notice tone={overview.undo.status === 'DONE' ? 'info' : 'danger'}>
              <strong>Last undo</strong> ({String(overview.undo.at).slice(0, 16).replace('T', ' ')} UTC): {overview.undo.message}
            </Notice>
          )}
          <table style={table}>
            <thead>
              <tr>
                <th style={th}>When (UTC)</th><th style={th}>File</th><th style={th}>Type</th><th style={th}>Result</th>
                <th style={{ ...th, textAlign: 'right' }}>Rows</th><th style={{ ...th, textAlign: 'right' }}>New</th>
                <th style={{ ...th, textAlign: 'right' }}>Changed</th><th style={{ ...th, textAlign: 'right' }}>Unchanged</th>
                <th style={th} aria-label="Undo" />
              </tr>
            </thead>
            <tbody>
              {overview.imports.map((r) => (
                <tr key={r.id}>
                  <td style={td}>{String(r.created_at).slice(0, 16).replace('T', ' ')}</td>
                  <td style={td}>{r.file_name}</td>
                  <td style={td}>{overview.formats.find((f) => f.kind === r.kind)?.label ?? r.kind}</td>
                  <td style={{ ...td, color: r.status === 'DONE' ? colors.success : r.status === 'REJECTED' || r.status === 'FAILED' ? colors.danger : colors.text }}>
                    {STATUS_TEXT[r.status] ?? r.status}{r.status === 'REJECTED' ? ` (${fmt(r.error_count)} problems)` : ''}
                  </td>
                  <td style={num}>{fmt(r.rows_total)}</td>
                  <td style={num}>{r.status === 'DONE' ? fmt(r.rows_new) : '–'}</td>
                  <td style={num}>{r.status === 'DONE' ? fmt(r.rows_changed) : '–'}</td>
                  <td style={num}>{r.status === 'DONE' ? fmt(r.rows_unchanged) : '–'}</td>
                  <td style={{ ...td, whiteSpace: 'nowrap' }}>
                    {!r.batch_id ? (
                      <span style={{ fontSize: 12, color: colors.subtle }} title="Import the same file again, then undo the new import.">
                        Before batches: import again to undo
                      </span>
                    ) : r.batch_id !== r.id ? (
                      <span style={{ fontSize: 12, color: colors.subtle }}>with its line data</span>
                    ) : r.status === 'DONE' && confirmUndo === r.id ? (
                      <span style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                        <span style={{ fontSize: 12 }}>Remove this data?</span>
                        <Button kind="danger" onClick={() => undo(r.id)}>Undo</Button>
                        <Button kind="subtle" onClick={() => setConfirmUndo(null)}>Cancel</Button>
                      </span>
                    ) : r.status === 'DONE' ? (
                      <Button kind="subtle" disabled={busy || undoing} onClick={() => setConfirmUndo(r.id)}>Undo import</Button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}
    </div>
  );
}
