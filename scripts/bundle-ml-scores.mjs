// Turns ml/ml_station_scores.csv (the Hosted notebook's export) into src/demo/mlStationScores.js,
// which the demo factory loads into ml_station_scores (tagged demo).
// Columns: station_code, shap_share, model_mcc, rows_scored, trained_from, trained_to.
// Usage: npm run ml:bundle

import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const SRC = 'ml/ml_station_scores.csv';
const OUT = 'src/demo/mlStationScores.js';
if (!existsSync(SRC)) {
  console.log(`${SRC} not found: nothing bundled (the agent ranks by plain failure rate).`);
  process.exit(0);
}
const [header, ...lines] = readFileSync(SRC, 'utf8').trim().split(/\r?\n/);
const cols = header.split(',').map((c) => c.trim().toLowerCase());
const at = (name) => {
  const i = cols.indexOf(name);
  if (i < 0 && ['station_code', 'shap_share'].includes(name)) throw new Error(`${SRC} has no ${name} column`);
  return i;
};
const idx = Object.fromEntries(['station_code', 'shap_share', 'model_mcc', 'rows_scored', 'trained_from', 'trained_to'].map((c) => [c, at(c)]));
const num = (v) => (v === undefined || v === '' ? null : Number(v));
const rows = lines.filter(Boolean).map((line) => {
  const f = line.split(',').map((x) => x.trim());
  const get = (c) => (idx[c] >= 0 ? f[idx[c]] : undefined);
  return {
    stationCode: get('station_code').toUpperCase(), shapShare: num(get('shap_share')), modelMcc: num(get('model_mcc')),
    rowsScored: num(get('rows_scored')), trainedFrom: get('trained_from') || null, trainedTo: get('trained_to') || null,
  };
}).filter((r) => /^L\d+_S\d+$/.test(r.stationCode) && Number.isFinite(r.shapShare));
const head = readFileSync(OUT, 'utf8').split('export const')[0];
writeFileSync(OUT, `${head}export const ML_STATION_SCORES = ${JSON.stringify(rows, null, 2)};\n`);
console.log(`Bundled ${rows.length} station scores into ${OUT}.`);
