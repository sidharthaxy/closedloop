// Counts Forge SQL requests made in this invocation (M8: "how many SQL requests does one demo load
// use?"). Every query in the app goes through sql.prepare(...).execute() (one prepare per request)
// or sql.executeRaw, so wrapping those two counts requests without touching the query modules.

import { sql } from '@forge/sql';

let total = 0;
let wrapped = false;

function wrap() {
  if (wrapped || !sql) return;
  const prepare = sql.prepare.bind(sql);
  const executeRaw = sql.executeRaw.bind(sql);
  sql.prepare = (...args) => {
    total += 1;
    return prepare(...args);
  };
  sql.executeRaw = (...args) => {
    total += 1;
    return executeRaw(...args);
  };
  wrapped = true;
}

/** Starts counting; the function returned gives the requests made since. */
export function countSqlRequests() {
  wrap();
  const start = total;
  return () => total - start;
}
