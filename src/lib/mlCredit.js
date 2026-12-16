// The ML wording, kept in one place: the Data tab credit (shown only when station scores are loaded)
// and the note rank-stations returns with an ML_SHAP ranking. The numbers come from ml/model_card.md
// and ml/secom_results.json. Never mention or credit any dataset other than SECOM here.

export const ML_CREDIT_TEXT =
  "Station scores come from a LightGBM model with SHAP explanations, trained on this demo plant's synthetic part data (MCC 0.45). " +
  'The method was validated on real production data from the SECOM semiconductor dataset (UCI ML Repository, CC BY 4.0, ' +
  'McCann & Johnston, 2008): MCC 0.18, against 0.14 for a simple baseline.';

export const ML_TRAINED_ON = "this plant's part data";

/** The note for an ML_SHAP ranking: what the model was trained on, its MCC, and what scores cannot say. */
export const mlRankingNote = (mcc) =>
  `Ranked by each station's SHAP share in a LightGBM model trained on ${ML_TRAINED_ON} (MCC ${mcc}). ` +
  'Scores show where to look, not why: they do not show the cause.';

/** The credit for the Data tab, or null when no ML scores are loaded. */
export const mlCredit = (mlStations) => (Number(mlStations) > 0 ? ML_CREDIT_TEXT : null);
