// "ML station scores" on the Data tab: check an upload, save it as a new version, switch versions.
// The caller's account id comes from the resolver's context, never from the page. Saving needs a
// signed-in user; switching versions needs a CAPA project admin or Jira admin. Nothing is saved by
// check: confirm sends the same files again with the check's token, and they are checked again.

import { createHash } from 'node:crypto';
import { activeVersion, checkScores, nextVersion, previousTarget } from '../engine/mlScores.js';

const tokenOf = (csv, card) => createHash('sha256').update(String(csv ?? '')).update('\u0000').update(String(card ?? '')).digest('hex').slice(0, 32);
const r2 = (v) => Math.round(Number(v) * 100) / 100;

/** The check before saving. */
export async function checkUpload({ csv, card }, deps) {
  const knownCodes = (await deps.loadStations()).map((s) => s.code);
  const check = checkScores({ csvText: csv, cardText: card || null, knownCodes });
  const versions = await deps.db.listVersions();
  return { ...check, rows: undefined, nextVersion: nextVersion(versions), token: check.ok ? tokenOf(csv, card) : null };
}

/** Saves the checked files as the new active version. */
export async function confirmUpload({ csv, card, fileName, token, accountId }, deps) {
  if (!accountId) return { ok: false, errors: ['Sign in to Jira to upload scores.'] };
  if (!token || token !== tokenOf(csv, card)) return { ok: false, errors: ['These are not the files that were checked. Check them again.'] };
  const knownCodes = (await deps.loadStations()).map((s) => s.code);
  const check = checkScores({ csvText: csv, cardText: card || null, knownCodes });
  if (!check.ok) return { ok: false, errors: check.errors };
  const version = nextVersion(await deps.db.listVersions());
  const parsedCard = card ? JSON.parse(card) : null;
  await deps.db.saveVersion({ version, summary: check.summary, rows: check.rows, card: parsedCard, fileName, accountId });
  return { ok: true, version, warnings: check.warnings };
}

/** Switches to targetId (null: stop using uploaded scores). Project or Jira admins only. */
export async function switchTo({ targetId, accountId }, deps) {
  if (!accountId) return { ok: false, errors: ['Sign in to Jira to switch scores.'] };
  if (!(await deps.isAdmin())) return { ok: false, errors: ['Only a CAPA project administrator or a Jira administrator can switch score versions.'] };
  const versions = await deps.db.listVersions();
  if (targetId && !versions.some((v) => v.id === targetId)) return { ok: false, errors: ['That version no longer exists.'] };
  if ((activeVersion(versions)?.id ?? null) === (targetId ?? null)) return { ok: true, unchanged: true };
  await deps.db.switchVersion(targetId ?? null, accountId);
  const v = versions.find((x) => x.id === targetId);
  return { ok: true, active: v ? v.version : null };
}

/** What the card shows: the scores in use, every version, the last changes and the switch back. */
export async function cardState({ accountId }, deps) {
  const [versions, events, demo] = await Promise.all([deps.db.listVersions(), deps.db.listEvents(10), deps.db.demoScoresSummary()]);
  const ids = [...new Set([...versions.map((v) => v.uploadedBy), ...events.map((e) => e.accountId)])];
  const names = await deps.displayNames(ids);
  const nameOf = (id) => names[id] ?? 'someone';
  const numberOf = (id) => versions.find((v) => v.id === id)?.version ?? null;
  const act = activeVersion(versions);
  let inUse = null;
  if (act) {
    inUse = { source: 'UPLOADED', version: act.version, mcc: r2(act.mcc), rowsScored: act.rowsScored, trainedFrom: act.trainedFrom, trainedTo: act.trainedTo,
      stations: act.stations, uploadedBy: nameOf(act.uploadedBy), uploadedAt: act.uploadedAt, modelVersion: act.card?.version ?? null };
  } else if (demo) {
    inUse = { source: 'DEMO', version: null, mcc: r2(demo.mcc), rowsScored: demo.rowsScored, trainedFrom: demo.trainedFrom, trainedTo: demo.trainedTo, stations: demo.stations };
  }
  const prev = previousTarget(versions, events);
  // Off (null) means the demo's bundled scores where they are loaded, else plain failure rate.
  const back = prev && !prev.targetId ? { ...prev, label: demo ? "the demo factory's bundled scores" : 'plain failure rate' } : prev;
  return {
    inUse,
    versions: versions.map((v) => ({ id: v.id, version: v.version, active: v.active, mcc: r2(v.mcc), rowsScored: v.rowsScored, trainedFrom: v.trainedFrom, trainedTo: v.trainedTo,
      uploadedBy: nameOf(v.uploadedBy), uploadedAt: v.uploadedAt, modelVersion: v.card?.version ?? null })),
    history: events.map((e) => ({
      at: e.at,
      by: nameOf(e.accountId),
      action: e.action,
      text: e.action === 'UPLOADED'
        ? `Version ${numberOf(e.versionId) ?? '?'} uploaded and made active`
        : `Switched to ${e.versionId ? `version ${numberOf(e.versionId) ?? '?'}` : 'no uploaded scores'}`,
      mcc: e.versionId ? r2(versions.find((v) => v.id === e.versionId)?.mcc) : null,
    })),
    switchBack: back,
    canSwitch: accountId ? await deps.isAdmin() : false,
  };
}
