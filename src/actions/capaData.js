// Loads what several actions need about one CAPA: the CAPA, its SOP and the version in force, and
// training coverage per shift for that version. Reads stored data only.

import { sopCodeForStation } from '../confluence/sopTable.js';
import { coverage, versionInForce } from './views.js';
import { fail } from './common.js';

const GONE = new Set(['UNDONE', 'DELETED']);

/** { capa } or a fail(...) object. */
export async function findCapa(db, key, { allowClosed = true } = {}) {
  if (!key) return fail('NO_CAPA_KEY', 'Say which CAPA, for example CAPA-12.');
  const capa = await db.getCapa(key);
  if (!capa) return fail('UNKNOWN_CAPA', `${key} is not a ClosedLoop CAPA. Only issues ClosedLoop opened from a detection signal have evidence.`);
  if (GONE.has(capa.stage)) return fail('CAPA_REMOVED', `${key} was closed because the import behind it was undone (or the issue was deleted). There is nothing to investigate.`);
  if (!allowClosed && (capa.stage === 'CLOSED' || capa.outcome === 'FIXED')) return fail('CAPA_CLOSED', `${key} is closed: its fix was proven by the data.`);
  return { capa };
}

/**
 * The SOP of the CAPA's station: the code from a ClosedLoop SOP change at that station if there is
 * one, else the naming rule of the SOP template (SOP-<line>-<station>).
 */
export async function sopOf(db, capa, asOf) {
  const [changes, capas] = await Promise.all([db.allSopChanges(), db.loadCapas()]);
  const stationKeys = new Set(capas.filter((c) => c.stationId === capa.stationId).map((c) => c.issueKey));
  const atStation = changes.filter((c) => stationKeys.has(c.capaKey) && c.sopCode);
  const own = changes.filter((c) => c.capaKey === capa.issueKey);
  const code = atStation.length ? atStation[atStation.length - 1].sopCode : sopCodeForStation(capa.stationCode);
  const codeSource = atStation.length ? 'an SOP change recorded for this station' : 'the SOP naming rule SOP-<line>-<station> from the SOP template';
  const training = await db.trainingOf(code, asOf);
  const approved = atStation.filter((c) => c.sopCode === code && c.status === 'APPROVED');
  const v = versionInForce({ approved, training, asOf });
  return { code, codeSource, version: v.version, versionSource: v.source, training, own, capas };
}

export async function coverageOf(db, capa, sop) {
  const roster = await db.activeRosterByShift(capa.stationId);
  return coverage({ roster, training: sop.training, version: sop.version, capaKey: capa.issueKey });
}
