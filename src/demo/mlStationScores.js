// ML station scores the demo factory loads, made from ml/ml_station_scores.csv by
// `npm run ml:bundle` (scripts/bundle-ml-scores.mjs). Empty until that CSV exists: the agent's
// rank-stations then uses plain failure rate and says so (its `method` field).
// Rows: { stationCode, shapShare, modelMcc, rowsScored, trainedFrom, trainedTo }.

export const ML_STATION_SCORES = [];
