// The ML wording, kept in one place: the Data tab credit (shown only when station scores are in use)
// and the note rank-stations returns with an ML_SHAP ranking. The SECOM and demo numbers come from
// ml/model_card.md and ml/secom_results.json. Never mention or credit any dataset other than SECOM here.

const SECOM =
  'The method was validated on real production data from the SECOM semiconductor dataset (UCI ML Repository, CC BY 4.0, ' +
  'McCann & Johnston, 2008): MCC 0.18, against 0.14 for a simple baseline.';

/** The credit while the demo factory's bundled scores are in use. */
export const ML_CREDIT_TEXT =
  "Station scores come from a LightGBM model with SHAP explanations, trained on this demo plant's synthetic part data (MCC 0.45). " + SECOM;

/** The credit while an uploaded version is in use. */
export const uploadedCreditText = ({ version, mcc, trainedFrom, trainedTo }) =>
  `Station scores come from version ${version} of this plant's LightGBM model with SHAP explanations, uploaded on this tab ` +
  `(MCC ${mcc}, trained on part data from ${trainedFrom} to ${trainedTo}). ${SECOM}`;

export const ML_TRAINED_ON = "this plant's part data";

/** Which scores: "version N" for an upload, "the demo factory's bundled scores" otherwise. */
export const scoresLabel = (src) => (src?.source === 'UPLOADED' && src.version ? `version ${src.version}` : "the demo factory's bundled scores");

/** The note for an ML_SHAP ranking: which scores, what the model was trained on, its MCC, and what scores cannot say. */
export const mlRankingNote = (mcc, src = { source: 'DEMO' }) =>
  `Ranked by each station's SHAP share in a LightGBM model trained on ${ML_TRAINED_ON} (${scoresLabel(src)}, MCC ${mcc}). ` +
  'Scores show where to look, not why: they do not show the cause.';

/**
 * The credit for the Data tab: for the active upload, else for the demo's bundled scores when they
 * are loaded, else null (plain failure rate).
 */
export function mlCredit({ uploaded = null, demoStations = 0 } = {}) {
  if (uploaded) return uploadedCreditText(uploaded);
  return Number(demoStations) > 0 ? ML_CREDIT_TEXT : null;
}
