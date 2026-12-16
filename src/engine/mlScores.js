// ML station scores uploaded on the Data tab (ml_station_scores.csv from ml/retrain.py, with its
// model_card.json as an optional second file). Pure functions: the check before saving, version
// numbers, which scores are active, and the switch back. No Forge imports.
//
// Which scores the agent uses: the active uploaded version if there is one (real data, demo = false);
// otherwise the demo factory's bundled scores when the demo is loaded; otherwise plain failure rate.

import { isBlank, parseLine, splitLines, stripBom } from './csv.js';

export const SCORE_COLUMNS = ['station_code', 'shap_share', 'model_mcc', 'rows_scored', 'trained_from', 'trained_to'];
export const MAX_SCORES_BYTES = 100_000;
export const MAX_CARD_BYTES = 20_000;
const CODE_RE = /^L\d+_S\d+$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const SUM_TOLERANCE = 0.001;

const isDate = (s) => DATE_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
const num = (s) => (s === '' || s === undefined ? NaN : Number(s));

function parseCard(text) {
  if (!text) return { card: null };
  if (text.length > MAX_CARD_BYTES) return { error: `model_card.json is larger than ${MAX_CARD_BYTES / 1000} KB.` };
  try {
    const card = JSON.parse(stripBom(text));
    if (!card || typeof card !== 'object' || Array.isArray(card)) return { error: 'model_card.json is not a JSON object.' };
    return { card };
  } catch (e) {
    return { error: `model_card.json is not valid JSON (${e.message}).` };
  }
}

/**
 * The check before saving. csvText: ml_station_scores.csv; cardText: model_card.json or null;
 * knownCodes: station codes ClosedLoop has. Returns { ok, errors, warnings, rows, summary }.
 * Unknown stations are a warning, not an error.
 */
export function checkScores({ csvText, cardText = null, knownCodes = [] }) {
  const errors = [];
  const warnings = [];
  const fail = (msg) => ({ ok: false, errors: [...errors, msg].filter(Boolean), warnings, rows: [], summary: null });
  if (!csvText || !String(csvText).trim()) return fail('The scores file is empty.');
  if (csvText.length > MAX_SCORES_BYTES) return fail(`The scores file is larger than ${MAX_SCORES_BYTES / 1000} KB; ml_station_scores.csv has one short row per station.`);

  const lines = splitLines(stripBom(String(csvText))).filter((l) => !isBlank(l));
  const head = parseLine(lines[0]);
  if (head.error) return fail(`Line 1: ${head.error}.`);
  const cols = head.fields.map((f) => f.trim());
  if (cols.join(',') !== SCORE_COLUMNS.join(',')) {
    return fail(`The columns must be exactly ${SCORE_COLUMNS.join(', ')} in that order (this file has ${cols.join(', ') || 'none'}).`);
  }
  if (lines.length < 2) return fail('The scores file has no station rows.');

  const rows = [];
  const seen = new Set();
  for (let i = 1; i < lines.length; i += 1) {
    const where = `Line ${i + 1}`;
    const p = parseLine(lines[i]);
    if (p.error) { errors.push(`${where}: ${p.error}.`); continue; }
    const f = p.fields.map((x) => x.trim());
    if (f.length !== SCORE_COLUMNS.length) { errors.push(`${where}: ${f.length} fields, expected ${SCORE_COLUMNS.length}.`); continue; }
    const [code, share, mcc, scored, from, to] = f;
    if (!CODE_RE.test(code)) errors.push(`${where}: station_code "${code}" does not look like L<line>_S<station>, for example L2_S32.`);
    else if (seen.has(code)) errors.push(`${where}: ${code} appears twice.`);
    seen.add(code);
    const s = num(share);
    if (!Number.isFinite(s) || s < 0 || s > 1) errors.push(`${where}: shap_share "${share}" must be a number from 0 to 1.`);
    const m = num(mcc);
    if (!Number.isFinite(m) || m < -1 || m > 1) errors.push(`${where}: model_mcc "${mcc}" must be a number from -1 to 1.`);
    const r = num(scored);
    if (!Number.isInteger(r) || r < 1) errors.push(`${where}: rows_scored "${scored}" must be a whole number above 0.`);
    if (!isDate(from)) errors.push(`${where}: trained_from "${from}" must be a date YYYY-MM-DD.`);
    if (!isDate(to)) errors.push(`${where}: trained_to "${to}" must be a date YYYY-MM-DD.`);
    rows.push({ stationCode: code, shapShare: s, modelMcc: m, rowsScored: r, trainedFrom: from, trainedTo: to });
    if (errors.length >= 20) { errors.push('Stopped after 20 problems.'); break; }
  }
  if (errors.length) return { ok: false, errors, warnings, rows: [], summary: null };

  const sum = rows.reduce((a, x) => a + x.shapShare, 0);
  if (Math.abs(sum - 1) > SUM_TOLERANCE) errors.push(`The shap_share values must add up to 1 (±${SUM_TOLERANCE}); they add up to ${sum.toFixed(4)}.`);
  const one = (key, label) => {
    const values = [...new Set(rows.map((x) => x[key]))];
    if (values.length > 1) errors.push(`${label} must be the same on every row (this file has ${values.slice(0, 3).join(', ')}${values.length > 3 ? ', …' : ''}).`);
    return values[0];
  };
  const mcc = one('modelMcc', 'model_mcc (one model, one MCC)');
  const rowsScored = one('rowsScored', 'rows_scored');
  const trainedFrom = one('trainedFrom', 'trained_from');
  const trainedTo = one('trainedTo', 'trained_to');
  if (trainedFrom && trainedTo && trainedFrom > trainedTo) errors.push(`trained_from ${trainedFrom} is after trained_to ${trainedTo}.`);

  const { card, error: cardError } = parseCard(cardText);
  if (cardError) errors.push(cardError);
  if (card) {
    if (card.decision && card.decision !== 'PROMOTE') errors.push(`model_card.json says the decision was ${card.decision}: retrain.py kept the current model, so these scores are not the new ones.`);
    if (card.model_mcc !== undefined && Number.isFinite(Number(card.model_mcc)) && Math.abs(Number(card.model_mcc) - mcc) > 1e-6) {
      errors.push(`model_card.json is for another model: its MCC is ${card.model_mcc}, the scores file says ${mcc}.`);
    }
  }
  if (errors.length) return { ok: false, errors, warnings, rows: [], summary: null };

  const known = new Set(knownCodes);
  const unknown = rows.map((x) => x.stationCode).filter((c) => !known.has(c));
  if (unknown.length) {
    warnings.push(`${unknown.length} station${unknown.length === 1 ? '' : 's'} ClosedLoop does not know yet: ${unknown.join(', ')}. Their scores are kept and used once line data for them is imported.`);
  }
  const top = [...rows].sort((a, b) => b.shapShare - a.shapShare)[0];
  return {
    ok: true,
    errors: [],
    warnings,
    rows,
    summary: {
      stations: rows.length,
      mcc,
      rowsScored,
      trainedFrom,
      trainedTo,
      top: { station: top.stationCode, share: top.shapShare },
      unknown,
      card: card ? {
        version: card.version ?? null, date: card.date ?? null, oldMcc: card.old_mcc ?? null, newMcc: card.new_mcc ?? null,
        decision: card.decision ?? null, rows: card.rows ?? null,
      } : null,
    },
  };
}

/** The next app version number. */
export const nextVersion = (versions) => versions.reduce((a, v) => Math.max(a, Number(v.version) || 0), 0) + 1;

/** The active uploaded version, or null. */
export const activeVersion = (versions) => versions.find((v) => v.active) ?? null;

/**
 * The one-click switch back: undo the latest change. events: newest first, each with versionId (made
 * active; null = none) and previousVersionId (active before it). Returns { targetId, label } or null
 * when there is nothing to switch back to. targetId null means "no uploaded scores".
 */
export function previousTarget(versions, events) {
  const latest = events[0];
  if (!latest) return null;
  const current = activeVersion(versions)?.id ?? null;
  let targetId = latest.previousVersionId ?? null;
  if (targetId && !versions.some((v) => v.id === targetId)) targetId = null;
  if (targetId === current) return null;
  const v = versions.find((x) => x.id === targetId);
  return { targetId, label: v ? `version ${v.version}` : 'no uploaded scores' };
}

/** Maps a version's rows (by station code) onto the stations given, for rank-stations. */
export function rowsForStations(version, stations) {
  const byCode = new Map(stations.map((s) => [s.code, s.id]));
  return (version?.rows ?? []).filter((r) => byCode.has(r.stationCode)).map((r) => ({
    stationId: byCode.get(r.stationCode), shapShare: r.shapShare, modelMcc: r.modelMcc, rowsScored: r.rowsScored, trainedFrom: r.trainedFrom, trainedTo: r.trainedTo,
  }));
}
