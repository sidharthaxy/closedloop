// "ML station scores" on the Data tab: which scores rank-stations uses (an uploaded version, the demo
// factory's bundled scores, or none: plain failure rate), the upload (ml_station_scores.csv and,
// optionally, model_card.json from ml/retrain.py), the check before saving, one-click switch back
// and the last changes. The server checks everything again on save (src/jobs/mlScoreUpload.js).

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke } from '@forge/bridge';
import Spinner from '@atlaskit/spinner';
import { Button, Card, Icon, LinkButton, Notice, P, Row, Section, Small, Stack, errorText, fmt, when } from './ui.jsx';

const MAX_CSV = 100_000;
const MAX_CARD = 20_000;

function usePicker(accept, onPick) {
  const input = useRef(null);
  const el = <input ref={input} type="file" accept={accept} hidden onChange={(e) => { onPick(e.target.files?.[0] ?? null); e.target.value = ''; }} />;
  return [el, () => input.current?.click()];
}

const range = (s) => `${s.trainedFrom} to ${s.trainedTo}`;

function InUse({ inUse }) {
  if (!inUse) {
    return (
      <Stack gap="xs">
        <P strong>Using plain failure rate</P>
        <Small>No station scores are loaded, so the agent ranks stations by bad parts per 100 parts.</Small>
      </Stack>
    );
  }
  const stat = (v, label) => (
    <Stack gap="0">
      <span className="cl-metric">{v}</span>
      <Small>{label}</Small>
    </Stack>
  );
  return (
    <Stack gap="md">
      <Stack gap="xs">
        <P strong>{inUse.source === 'UPLOADED' ? `Version ${inUse.version} in use` : "The demo factory's bundled scores in use"}</P>
        <Small>
          {inUse.source === 'UPLOADED'
            ? `Uploaded by ${inUse.uploadedBy} · ${when(inUse.uploadedAt)}${inUse.modelVersion ? ` · model version ${inUse.modelVersion} from retrain.py` : ''}`
            : 'Loaded with the demo factory, from its synthetic part data. Uploaded scores replace them.'}
        </Small>
      </Stack>
      <Row gap="xxl" wrap>
        {stat(inUse.mcc.toFixed(2), 'MCC')}
        {stat(fmt(inUse.rowsScored), 'parts scored')}
        {stat(fmt(inUse.stations), 'stations')}
      </Row>
      <Small>Trained on part data from {range(inUse)}.</Small>
    </Stack>
  );
}

function CheckView({ check, files, onSave, onCancel, saving }) {
  const s = check.summary;
  return (
    <Card look="sunken" tight>
      <Stack gap="md">
        <P strong>{check.ok ? `Ready to save as version ${check.nextVersion}` : 'These files need fixing'}</P>
        <Small>{[files.csv?.name, files.card?.name].filter(Boolean).join(' + ')}</Small>
        {check.ok && s && (
          <Small>
            {fmt(s.stations)} stations · MCC {Number(s.mcc).toFixed(2)} · {fmt(s.rowsScored)} parts scored · trained on {range(s)} ·
            {' '}top station {s.top.station} ({(s.top.share * 100).toFixed(1)}%)
            {s.card ? ` · model_card.json: version ${s.card.version ?? '?'}, ${s.card.decision}` : ' · no model_card.json'}
          </Small>
        )}
        {(check.errors ?? []).map((e, i) => (
          <Row key={`e${i}`} gap="sm" top><span className="cl-danger" style={{ marginTop: 2 }}><Icon name="alert" size={14} /></span><P>{e}</P></Row>
        ))}
        {(check.warnings ?? []).map((w, i) => <Notice key={`w${i}`} tone="warn">{w}</Notice>)}
        <Row gap="sm" wrap>
          {check.ok ? (
            <>
              <Button appearance="primary" disabled={saving} onClick={onSave}>{saving ? 'Saving…' : `Save as version ${check.nextVersion}`}</Button>
              <Button appearance="subtle" disabled={saving} onClick={onCancel}>Cancel</Button>
              <Small>Nothing is saved until you confirm.</Small>
            </>
          ) : (
            <>
              <Button appearance="primary" onClick={onCancel}>Choose other files</Button>
              <Small>Nothing was saved.</Small>
            </>
          )}
        </Row>
      </Stack>
    </Card>
  );
}

export default function MlScoresCard({ onChanged }) {
  const [state, setState] = useState(null);
  const [error, setError] = useState(null);
  const [files, setFiles] = useState({ csv: null, card: null });
  const [texts, setTexts] = useState(null);
  const [check, setCheck] = useState(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(null);
  const [updating, setUpdating] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(null);

  const load = useCallback(async () => {
    try {
      const r = await invoke('getMlScores');
      if (r.needsSetup) { setError(null); setUpdating(true); return; }
      setUpdating(false);
      if (r.ok === false) setError(r.errors?.join(' ')); else { setState(r); setError(null); }
    } catch (e) {
      setError(errorText(e));
    }
  }, []);
  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (!updating) return undefined;
    const t = setTimeout(load, 4000);
    return () => clearTimeout(t);
  }, [updating, load]);

  const [csvInput, pickCsv] = usePicker('.csv,text/csv', (f) => { setFiles((x) => ({ ...x, csv: f })); setCheck(null); setDone(null); });
  const [cardInput, pickCard] = usePicker('.json,application/json', (f) => { setFiles((x) => ({ ...x, card: f })); setCheck(null); setDone(null); });

  async function runCheck() {
    setError(null);
    if (files.csv.size > MAX_CSV) return setError(`${files.csv.name} is larger than 100 KB. A station scores file is a few KB.`);
    if (files.card && files.card.size > MAX_CARD) return setError(`${files.card.name} is larger than 20 KB.`);
    setBusy(true);
    try {
      const t = { csv: await files.csv.text(), card: files.card ? await files.card.text() : '' };
      setTexts(t);
      setCheck(await invoke('checkMlScores', t));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function save() {
    setBusy(true);
    try {
      const r = await invoke('confirmMlScores', { ...texts, fileName: files.csv.name, token: check.token });
      if (!r.ok) { setError(r.errors?.join(' ')); return; }
      setDone(`Version ${r.version} saved and in use. The agent ranks stations with it from now on.`);
      setCheck(null); setFiles({ csv: null, card: null }); setTexts(null);
      await load(); onChanged?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function switchBack(targetId, label) {
    setBusy(true); setError(null);
    try {
      const r = await invoke('switchMlScores', { targetId });
      if (!r.ok) { setError(r.errors?.join(' ')); return; }
      setDone(targetId ? `Switched to ${label}.` : 'Uploaded scores switched off.');
      await load(); onChanged?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function deleteVersion(v) {
    setBusy(true); setError(null); setConfirmDelete(null);
    try {
      const r = await invoke('deleteMlScores', { versionId: v.id });
      if (!r.ok) { setError(r.errors?.join(' ')); return; }
      setDone(`Version ${r.deleted} deleted.${r.wasActive ? ' It was in use, so uploaded scores are now off.' : ''} The history keeps its line.`);
      await load(); onChanged?.();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const back = state?.switchBack;
  return (
    <Section title="ML station scores" subtitle="Which scores the agent uses to rank stations. Scores show where to look, not why. Retrain with ml/retrain.py about every 90 days and upload its output here.">
      <Card>
        {updating ? (
          <Row gap="sm"><Spinner size="small" label="Updating" /><Small>Updating the database for station scores. This takes a few seconds.</Small></Row>
        ) : !state && !error ? <Spinner label="Loading" /> : (
          <Stack gap="lg">
            {state && <InUse inUse={state.inUse} />}
            {back && state.canSwitch && (
              <Row gap="sm">
                <Button appearance="default" loading={busy} disabled={busy} onClick={() => switchBack(back.targetId, back.label)}>
                  {`Switch back to ${back.label}`}
                </Button>
                <Small>Undoes the last change.</Small>
              </Row>
            )}
            {back && state && !state.canSwitch && <Small faint>A CAPA project administrator can switch back to {back.label}.</Small>}
            {done && <Notice tone="success">{done}</Notice>}
            {error && <Notice tone="danger">{error}</Notice>}

            {check ? (
              <CheckView check={check} files={files} saving={busy} onSave={save} onCancel={() => { setCheck(null); setFiles({ csv: null, card: null }); }} />
            ) : (
              <Stack gap="sm">
                {csvInput}{cardInput}
                <Row gap="sm" wrap>
                  <Button appearance={files.csv ? 'default' : 'primary'} disabled={busy} onClick={pickCsv}>
                    {files.csv ? files.csv.name : 'Upload new scores'}
                  </Button>
                  <Button appearance="subtle" disabled={busy} onClick={pickCard}>{files.card ? files.card.name : 'Add model_card.json (optional)'}</Button>
                  {files.csv && <Button appearance="primary" disabled={busy} onClick={runCheck}>{busy ? 'Checking…' : 'Check files'}</Button>}
                </Row>
                <Small>ml_station_scores.csv with columns station_code, shap_share, model_mcc, rows_scored, trained_from, trained_to. Nothing is saved until you confirm.</Small>
              </Stack>
            )}

            {state?.history?.length > 0 && (
              <details className="cl-details">
                <summary>History ({state.history.length})</summary>
                <div>
                  <Stack gap="xs">
                    {state.history.map((h, i) => (
                      <Small key={i}>{when(h.at)} · {h.text}{h.mcc !== null && h.mcc !== undefined ? ` (MCC ${h.mcc.toFixed(2)})` : ''} · {h.by}</Small>
                    ))}
                  </Stack>
                </div>
              </details>
            )}
            {state?.versions?.length > 0 && state.canSwitch && (
              <details className="cl-details">
                <summary>Uploaded versions ({state.versions.length})</summary>
                <div>
                  <Stack gap="xs">
                    {state.versions.map((v) => (
                      <Row key={v.id} gap="sm" wrap>
                        <Small>Version {v.version} · MCC {v.mcc.toFixed(2)} · {range(v)} · {v.uploadedBy}, {when(v.uploadedAt)}</Small>
                        {v.active ? <Small faint>in use</Small> : <LinkButton disabled={busy} onClick={() => switchBack(v.id, `version ${v.version}`)}>Use this one</LinkButton>}
                        {confirmDelete === v.id ? (
                          <Row gap="xs">
                            <Small>Delete version {v.version}{v.active ? ' (in use: uploaded scores switch off)' : ''}? This cannot be undone.</Small>
                            <Button appearance="danger" spacing="compact" loading={busy} disabled={busy} onClick={() => deleteVersion(v)}>Delete</Button>
                            <Button appearance="subtle" spacing="compact" onClick={() => setConfirmDelete(null)}>Keep</Button>
                          </Row>
                        ) : (
                          <LinkButton disabled={busy} onClick={() => setConfirmDelete(v.id)}>Delete version</LinkButton>
                        )}
                      </Row>
                    ))}
                  </Stack>
                </div>
              </details>
            )}
          </Stack>
        )}
      </Card>
    </Section>
  );
}
