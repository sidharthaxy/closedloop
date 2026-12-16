// What a person sees when something fails: plain words and what to do next, never raw API text,
// stack traces or ids. The full error stays in the logs (forge logs) for us.

const PRODUCT = { Jira: 'Jira', Confluence: 'Confluence' };

/**
 * @param e     the error caught
 * @param what  what was being done, as a phrase after "while": "approving the change"
 */
export function plainError(e, what = 'doing that') {
  const status = Number(e?.status ?? 0);
  const product = PRODUCT[e?.product] ?? null;
  const msg = String(e?.message ?? e ?? '');
  if (product && (status === 401 || status === 403)) {
    return `${product} did not allow ClosedLoop to finish ${what} with your permissions. Ask a ${product} administrator for access, or ask someone who has it to do this.`;
  }
  if (product && status === 404) return `${product} could not find what ClosedLoop needed while ${what}: it may have been deleted or moved. Refresh the page and try again.`;
  if (product && status === 409) return `Someone changed this in ${product} at the same time. Refresh the page and try again.`;
  if (product && status === 400) return `${product} refused ${what}: a field or workflow on this site is set up differently than ClosedLoop expects. Run the Setup tab's checks, then try again.`;
  if (status === 429 || /rate limit|too many requests/i.test(msg)) return `${product ?? 'Atlassian'} is busy right now. Wait a minute and try again.`;
  if (product && status >= 500) return `${product} did not answer while ${what}. Try again in a minute.`;
  if (/timed? ?out|timeout/i.test(msg)) return `ClosedLoop took too long while ${what}. Try again in a minute.`;
  if (/sql|table|column|database|doesn't exist|does not exist/i.test(msg)) {
    return `ClosedLoop's database did not answer while ${what}. Try again in a minute; if it keeps happening, open the Setup tab and run setup again.`;
  }
  return `Something went wrong while ${what}. Try again; if it keeps happening, open the Setup tab and run its checks.`;
}

/** Logs the full error and returns the plain text. */
export function logPlain(tag, e, what) {
  console.error(`[${tag}] ${what}: ${e?.stack ?? e}`);
  return plainError(e, what);
}

/** An error ClosedLoop wrote for people (a missing page, a workflow with no way to Done): shown as is. */
export function userError(message) {
  const e = new Error(message);
  e.userFacing = true;
  return e;
}

/** The text to show: our own user-facing message, otherwise plainError. */
export const userMessage = (e, what) => (e?.userFacing ? String(e.message) : plainError(e, what));
