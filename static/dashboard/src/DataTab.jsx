// Data: bring in line data (production file, optional bad parts by type), people and training, and
// see past imports with what each one found. Every file is checked first; nothing is saved until
// "Import N rows". Rows are all-or-nothing: a file with any row to fix is not imported.

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@forge/bridge';
import Spinner from '@atlaskit/spinner';
import ProgressBar from '@atlaskit/progress-bar';
import { cancelChecked, checkFile, checkSummary, confirmChecked } from './importFlow.js';
import MlScoresCard from './MlScoresCard.jsx';
import {
  Button, Card, Columns, H2, H3, Icon, LinkButton, Lozenge, Notice, P, Row, Section, Small, Stack,
  downloadText, errorText, fmt, userError, when,
} from './ui.jsx';

const KIND_TEXT = {
  line: { title: 'Production file', sub: 'Parts made and bad parts, per station, week and shift.', badge: 'Required', look: 'inprogress', icon: 'file' },
  defects: { title: 'Bad parts by type', sub: 'Splits bad parts into types like “low torque”, so each problem is tracked on its own.', badge: 'Optional', look: 'default', icon: 'file' },
  roster: { title: 'Roster', sub: 'Who works which station and shift', icon: 'people' },
  training: { title: 'Training records', sub: 'Who is trained on which SOP version', icon: 'book' },
};
const WRITE_TEXT = { QUEUED: 'Waiting to start', VALIDATING: 'Checking again', WRITING: 'Saving' };
const isTrue = (v) => v === true || Number(v) === 1;

function errorsCsv(errors) {
  const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  return ['file,line,column,value,problem', ...errors.map((e) => [q(e.file), e.line || '', q(e.column), q(e.value), q(e.message)].join(','))].join('\n') + '\n';
}

function useFilePicker(onPick) {
  const input = useRef(null);
  const el = (
    <input ref={input} type="file" accept=".csv,text/csv" hidden onChange={(e) => { onPick(e.target.files?.[0] ?? null); e.target.value = ''; }} />
  );
  return [el, () => input.current?.click()];
}

function IconTile({ name, tone = 'brand' }) {
  const bg = tone === 'brand' ? 'var(--ds-background-information, #E9F2FE)' : 'var(--ds-background-neutral, #0515240F)';
  const fg = tone === 'brand' ? 'var(--ds-icon-information, #1868DB)' : 'var(--cl-subtle)';
  return <span style={{ width: 36, height: 36, borderRadius: 10, display: 'grid', placeItems: 'center', background: bg, color: fg, flex: '0 0 auto' }}><Icon name={name} size={18} /></span>;
}

function FileCard({ kind, file, onPick, disabled, onTemplate }) {
  const t = KIND_TEXT[kind];
  const [input, open] = useFilePicker(onPick);
  return (
    <Card look={file ? undefined : 'dashed'} style={{ padding: 20 }}>
      {input}
      <Stack gap="lg">
        <Row between top>
          <Row gap="md" top>
            <IconTile name={t.icon} tone={kind === 'line' ? 'brand' : 'neutral'} />
            <Stack gap="xs">
              <Row gap="sm"><H3>{t.title}</H3><Lozenge appearance={t.look}>{t.badge}</Lozenge></Row>
              <Small>{t.sub}</Small>
            </Stack>
          </Row>
        </Row>
        {file ? (
          <Row between gap="sm" className="cl-card sunken" style={{ padding: '10px 12px' }}>
            <Row gap="sm"><span className="cl-success"><Icon name="check" /></span><P strong>{file.name}</P><Small faint>{fmt(Math.round(file.size / 1024))} KB</Small></Row>
            <Button appearance="subtle" spacing="compact" disabled={disabled} onClick={() => onPick(null)}>Remove</Button>
          </Row>
        ) : (
          <Row gap="md" wrap>
            <Button onClick={open} disabled={disabled}>Choose CSV file</Button>
            <LinkButton onClick={onTemplate}>Download template</LinkButton>
          </Row>
        )}
      </Stack>
    </Card>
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
    <Stack gap="sm">
      <ProgressBar value={value} isIndeterminate={value === undefined} ariaLabel={text} />
      <Small>{text}</Small>
    </Stack>
  );
}

/** "Ready to import" after a check: counts, problems, and Import / Choose a corrected file. */
function CheckResult({ checks, onImport, onCancel, writing }) {
  const [all, setAll] = useState(false);
  const sums = checks.map((c) => ({ ...c, sum: checkSummary(c.row) }));
  const ok = sums.every((c) => c.row.status === 'CHECKED');
  const good = sums.reduce((n, c) => n + (c.sum.good ?? 0), 0);
  const bad = sums.reduce((n, c) => n + c.sum.bad, 0);
  const first = sums[0];
  const errors = sums.flatMap((c) => c.sum.errors.map((e) => ({ ...e, file: c.row.file_name })));
  const shown = all ? errors : errors.slice(0, 8);
  const stat = (n, label, cls) => (
    <Stack gap="0">
      <span className={`cl-metric ${cls ?? ''}`}>{n}</span>
      <Small>{label}</Small>
    </Stack>
  );
  return (
    <Card accent={ok ? 'var(--ds-icon-success, #6A9A23)' : 'var(--ds-icon-danger, #C9372C)'} style={{ paddingLeft: 28 }}>
      <Stack gap="lg">
        <Stack gap="xs">
          <H2>{ok ? 'Ready to import' : 'Some rows need fixing'}</H2>
          <Small>{checks.map((c) => c.row.file_name).join(' + ')}</Small>
        </Stack>
        <Row gap="xxl" wrap>
          {stat(fmt(good), 'rows look good', 'cl-success')}
          {first?.sum.stations !== null && first?.sum.stations !== undefined
            && stat(fmt(first.sum.stations), `stations${first.sum.newStations ? `, ${fmt(first.sum.newStations)} of them new` : ''}`)}
          {stat(fmt(bad), bad === 1 ? 'row needs fixing' : 'rows need fixing', bad ? 'cl-danger' : 'cl-faint')}
          {first?.sum.deactivate !== undefined && first?.sum.deactivate !== null
            && stat(fmt(first.sum.deactivate), first.sum.deactivate === 1 ? 'operator not in the file becomes inactive' : 'operators not in the file become inactive', first.sum.deactivate ? 'cl-danger' : 'cl-faint')}
        </Row>
        {sums.filter((c) => c.row.status === 'FAILED').map((c) => (
          <Notice key={c.row.id} tone="danger" title={`${c.row.file_name} could not be checked`}>{c.row.message ?? 'Try again.'}</Notice>
        ))}
        {errors.length > 0 && (
          <Card look="sunken" tight>
            <Stack gap="sm">
              {shown.map((e, i) => (
                <Row key={i} gap="sm" top>
                  <span className="cl-danger" style={{ marginTop: 2 }}><Icon name="alert" size={14} /></span>
                  <P><span className="cl-strong">{e.line ? `Row ${fmt(e.line)}` : e.file}{checks.length > 1 && e.line ? ` of ${e.file}` : ''}:</span> {e.message}</P>
                </Row>
              ))}
              <Row gap="lg">
                {errors.length > shown.length && <LinkButton onClick={() => setAll(true)}>Show all {fmt(errors.length)}</LinkButton>}
                <LinkButton onClick={() => downloadText('problems.csv', errorsCsv(errors))}>Download the list</LinkButton>
              </Row>
            </Stack>
          </Card>
        )}
        {writing ? <Progress p={writing} /> : (
          <Row gap="sm" wrap>
            {ok ? (
              <>
                <Button appearance="primary" onClick={onImport}>Import {fmt(good)} rows</Button>
                <Button appearance="subtle" onClick={onCancel}>Cancel</Button>
              </>
            ) : (
              <>
                <Button appearance="primary" onClick={onCancel}>Choose a corrected file</Button>
                <Small>Nothing was saved. Fix these rows and check the file again.</Small>
              </>
            )}
          </Row>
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
          mode: f.mode ?? null,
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
        if (row.status !== 'DONE') throw userError(`${name} was not saved: ${row.message ?? row.status.toLowerCase()}`);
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
  return { progress, checks, writing, error, saved, check, confirm, cancel, busy: Boolean(progress || writing) };
}

function savedText(rows) {
  return rows.map((r) => {
    const parts = [
      Number(r.rows_new) ? `${fmt(r.rows_new)} new` : null,
      Number(r.rows_changed) ? `${fmt(r.rows_changed)} changed` : null,
      Number(r.rows_unchanged) ? `${fmt(r.rows_unchanged)} already there` : null,
    ].filter(Boolean);
    const inactive = /Replace roster: ([\d,]+ operators? not in the file marked inactive)/.exec(r.message ?? '')?.[1];
    return `${r.file_name}: ${fmt(r.rows_to_write ?? r.rows_total)} rows saved${parts.length ? ` (${parts.join(', ')})` : ''}.${inactive ? ` ${inactive}.` : ''}`;
  }).join(' ');
}

function foundLook(r) {
  if (r.status === 'UNDONE') return { text: 'Undone', faint: true };
  if (r.status === 'UNDOING') return { text: 'Undoing…' };
  if (r.status === 'REJECTED') return { text: `Not imported: ${fmt(r.error_count)} problem${Number(r.error_count) === 1 ? '' : 's'}`, lozenge: 'removed' };
  if (r.status === 'FAILED') return { text: 'Failed', lozenge: 'removed' };
  if (r.status !== 'DONE') return { text: 'Importing…' };
  if (r.kind === 'roster') return { text: 'Roster updated' };
  if (r.kind === 'training') return { text: 'Training records updated' };
  if (r.kind !== 'line' && r.kind !== 'defects') return { text: r.message ?? 'Imported' };
  if (!r.found && !isTrue(r.run_detection)) return { text: r.kind === 'line' ? 'Checked with its bad parts file' : 'Checked' };
  if (!r.found) return { text: 'Checking stations…' };
  return { text: r.found, lozenge: /new problem|known problem/.test(r.found) ? 'removed' : null };
}

function PeopleCard({ kind, flow, disabled, onTemplate }) {
  const t = KIND_TEXT[kind];
  const [mode, setMode] = useState('ADD'); // roster only
  const [input, open] = useFilePicker((file) => file && flow.check([{ kind, file, ...(kind === 'roster' ? { mode } : {}) }]));
  const idle = !flow.checks && !flow.progress;
  return (
    <Card>
      {input}
      <Stack gap="lg">
        <Row between gap="md">
          <Row gap="md">
            <IconTile name={t.icon} tone="neutral" />
            <Stack gap="0"><H3>{t.title}</H3><Small>{t.sub}</Small></Stack>
          </Row>
          {!flow.checks && !flow.progress && <Button onClick={open} disabled={disabled}>Upload</Button>}
        </Row>
        {flow.progress && <Progress p={flow.progress} />}
        {flow.checks && <CheckResult checks={flow.checks} writing={flow.writing} onImport={flow.confirm} onCancel={flow.cancel} />}
        {flow.error && <Notice tone="danger">{flow.error}</Notice>}
        {flow.saved && <Row gap="sm"><span className="cl-success"><Icon name="check" /></span><Small>{savedText(flow.saved)}</Small></Row>}
        {kind === 'roster' && idle && (
          <fieldset className="cl-choice">
            <legend className="cl-small cl-strong">When the file is imported</legend>
            <label>
              <input type="radio" name="roster-mode" value="ADD" checked={mode === 'ADD'} onChange={() => setMode('ADD')} disabled={disabled} />
              <span><span className="cl-strong">Add or update</span><span className="cl-muted"> · operators not in the file stay as they are</span></span>
            </label>
            <label>
              <input type="radio" name="roster-mode" value="REPLACE" checked={mode === 'REPLACE'} onChange={() => setMode('REPLACE')} disabled={disabled} />
              <span><span className="cl-strong">Replace roster</span><span className="cl-muted"> · operators not in the file become inactive (kept for history); they no longer count towards training or get training tasks</span></span>
            </label>
          </fieldset>
        )}
        {idle && <div><LinkButton onClick={onTemplate}>Download template</LinkButton></div>}
      </Stack>
    </Card>
  );
}

/**
 * Where the data comes from (guide 6.x Data panel): the demo data is synthetic, how L#_S#_F# station
 * names map to a line and a station, QC_FAIL, the ML credit when station scores are loaded
 * (wording from the resolver, src/lib/mlCredit.js), and how many rows are in use.
 */
function DataSource({ summary }) {
  const demoRows = summary?.productionDemo ?? 0;
  const csvRows = Math.max(0, (summary?.productionAll ?? 0) - demoRows);
  return (
    <Section title="Where the data comes from" subtitle="The demo plant, and how station names map onto lines and stations.">
      <Card>
        <Stack gap="md">
          <P>
            The demo plant's data is synthetic. Station codes follow the common L#_S#_F# convention: line, station, measurement.
            It goes through the same import, detection and verdict code as your own files.
          </P>
          <Stack gap="xs">
            <P strong>How L#_S#_F# maps to a line and a station</P>
            <Small>
              A measurement is named like <code className="cl-code">L3_S32_F3850</code>:
              {' '}<span className="cl-strong">L3</span> is the line, <span className="cl-strong">S32</span> the station on that line, and
              {' '}<span className="cl-strong">F3850</span> one measurement taken there.
              ClosedLoop works per station, so it keeps <code className="cl-code">L3_S32</code> as the station code (Line 3 · Station 32) and leaves the
              F part out: a part counts once at each station it went through, and it counts as bad when it failed.
            </Small>
            <Small>
              Data that says only pass or fail per part, with no defect type, is imported with the single defect
              code <code className="cl-code">QC_FAIL</code>.
            </Small>
          </Stack>
          {summary?.mlCredit && (
            <Stack gap="xs">
              <P strong>Station scores</P>
              <Small>{summary.mlCredit}</Small>
            </Stack>
          )}
          <Small faint>
            Rows in use: {fmt(demoRows)} station-week-shift row{demoRows === 1 ? '' : 's'} from the demo factory · {fmt(csvRows)} from your imported files.
          </Small>
        </Stack>
      </Card>
    </Section>
  );
}

export default function DataTab() {
  const [overview, setOverview] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [lineFile, setLineFile] = useState(null);
  const [defectsFile, setDefectsFile] = useState(null);
  const [confirmUndo, setConfirmUndo] = useState(null);
  const [undoError, setUndoError] = useState(null);
  const [undoBusy, setUndoBusy] = useState(null);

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
    setUndoBusy(batchId);
    try {
      const r = await invoke('undoImport', { batchId });
      if (r.error) setUndoError(r.error);
      await refresh();
    } catch (e) {
      setUndoError(errorText(e));
    } finally {
      setUndoBusy(null);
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
    <div data-tour-tab="data">
    <Stack gap="xxl">
      {loadError && <Notice tone="danger" title="Could not load the Data tab">{loadError}</Notice>}
      {overview?.pending?.length > 0 && (
        <Notice tone="warn">The database needs an update. It runs by itself when you check a file, or from the Setup tab.</Notice>
      )}

      <Section tour="imports" title="Bring in your line data" subtitle="How many parts each station made per week, and how many were bad. ClosedLoop checks every station after each import.">
        <Stack gap="lg">
          {lineImport.checks ? (
            <CheckResult
              checks={lineImport.checks}
              writing={lineImport.writing}
              onImport={async () => { await lineImport.confirm(); setLineFile(null); setDefectsFile(null); }}
              onCancel={lineImport.cancel}
            />
          ) : (
            <>
              <Columns min={320}>
                <FileCard kind="line" file={lineFile} onPick={setLineFile} disabled={anyBusy} onTemplate={() => template('line')} />
                <FileCard kind="defects" file={defectsFile} onPick={setDefectsFile} disabled={anyBusy} onTemplate={() => template('defects')} />
              </Columns>
              {lineImport.progress ? <Progress p={lineImport.progress} /> : (
                <Row gap="md">
                  <Button appearance="primary" disabled={!lineFile || anyBusy || !overview} onClick={checkLine}>Check files</Button>
                  <Small>{lineFile || !defectsFile ? 'Nothing is saved until you confirm.' : 'Choose the production file too: bad parts by type go with it.'}</Small>
                </Row>
              )}
            </>
          )}
          {lineImport.error && <Notice tone="danger">{lineImport.error}</Notice>}
          {lineImport.saved && (
            <Notice tone="success" title="Imported">
              {`${savedText(lineImport.saved)} ClosedLoop is checking every station now; Past imports shows what it finds.`}
            </Notice>
          )}
          <details className="cl-details">
            <summary>What should the files look like?</summary>
            <div>
              <Stack gap="lg">
                <P muted>One row per station, week and shift. A new station code such as L2_S32 adds Line 2 · Station 32. Importing the same file again never adds duplicates.</P>
                <P muted>Corrected a past week? ClosedLoop checks that station and week again; a closed CAPA is never reopened or changed, but gets a Jira comment if its numbers used that week.</P>
                {(overview?.formats ?? []).map((f) => (
                  <Stack key={f.kind} gap="xs">
                    <Row gap="sm"><P strong>{KIND_TEXT[f.kind]?.title ?? f.label}</P><Small faint>{f.fileName}</Small></Row>
                    <div><code className="cl-code">{f.columns.join(', ')}</code></div>
                    <Small>{f.help}</Small>
                  </Stack>
                ))}
              </Stack>
            </div>
          </details>
        </Stack>
      </Section>

      <DataSource summary={overview?.summary} />

      <MlScoresCard onChanged={refresh} />

      <Section title="People and training" subtitle="Who works where, and who is trained on which SOP version. ClosedLoop uses operator IDs only.">
        <Columns min={320}>
          <PeopleCard kind="roster" flow={rosterImport} disabled={anyBusy || !overview} onTemplate={() => template('roster')} />
          <PeopleCard kind="training" flow={trainingImport} disabled={anyBusy || !overview} onTemplate={() => template('training')} />
        </Columns>
      </Section>

      <Section tour="past" title="Past imports" subtitle="Undo removes the rows of an import (a production file and its bad parts file count as one), checks the stations again and closes a CAPA that came only from that data. Jira issues are never deleted.">
        {undoError && <Notice tone="danger">{undoError}</Notice>}
        {overview?.undo && (
          <Notice tone={overview.undo.status === 'DONE' ? 'info' : 'danger'} title={`Last undo · ${when(overview.undo.at)}`}>{overview.undo.message}</Notice>
        )}
        {!overview ? <Spinner label="Loading" /> : imports.length ? (
          <Card flush>
            <table className="cl-table">
              <thead>
                <tr><th>File</th><th className="r">Rows</th><th>When</th><th>What it found</th><th className="r"><span className="cl-faint">Undo</span></th></tr>
              </thead>
              <tbody>
                {imports.map((r) => {
                  const f = foundLook(r);
                  return (
                    <tr key={r.id}>
                      <td><Row gap="sm"><span className="cl-faint"><Icon name="file" /></span><P strong>{r.file_name}</P></Row></td>
                      <td className="r">{fmt(r.rows_total)}</td>
                      <td><Small>{when(r.created_at)}</Small></td>
                      <td>{f.lozenge ? <Lozenge appearance={f.lozenge} isBold>{f.text}</Lozenge> : <P className={f.faint ? 'cl-faint' : 'cl-muted'}>{f.text}</P>}</td>
                      <td className="r" style={{ whiteSpace: 'nowrap' }}>
                        {r.status !== 'DONE' ? null : !r.batch_id ? (
                          <Small faint>Import again to undo</Small>
                        ) : r.batch_id !== r.id ? (
                          <Small faint>With its production file</Small>
                        ) : confirmUndo === r.id ? (
                          <Row gap="xs" style={{ justifyContent: 'flex-end' }}>
                            <Small>Remove this data?</Small>
                            <Button appearance="danger" spacing="compact" onClick={() => undo(r.id)}>Undo</Button>
                            <Button appearance="subtle" spacing="compact" onClick={() => setConfirmUndo(null)}>Keep</Button>
                          </Row>
                        ) : (
                          undoBusy === r.id ? <Spinner size="small" label="Undoing" /> : <LinkButton disabled={anyBusy || undoing || Boolean(undoBusy)} onClick={() => setConfirmUndo(r.id)}>Undo</LinkButton>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </Card>
        ) : <Card className="cl-empty"><P muted>No imports yet.</P></Card>}
      </Section>
    </Stack>
    </div>
  );
}
