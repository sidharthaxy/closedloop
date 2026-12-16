// People never see raw API text, stack traces or ids: errors become plain words with a next step.
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { plainError, userError, userMessage } from '../src/lib/plainError.js';
import { ApiError } from '../src/lib/apiError.js';

describe('plainError', () => {
  const api = (product, status, body) => new ApiError(product, status, body, 'create issue');
  it.each([
    [api('Jira', 403, { errorMessages: ['You do not have permission'] }), /^Jira did not allow ClosedLoop to finish approving the change with your permissions\. Ask a Jira administrator/],
    [api('Confluence', 404, 'Not Found'), /^Confluence could not find what ClosedLoop needed while approving the change/],
    [api('Jira', 409, {}), /at the same time\. Refresh the page and try again\./],
    [api('Jira', 400, { errors: { customfield_10010: 'Field cannot be set' } }), /^Jira refused approving the change: .*Run the Setup tab's checks/],
    [api('Jira', 429, {}), /^Jira is busy right now\. Wait a minute/],
    [api('Confluence', 502, '<html>Bad gateway</html>'), /^Confluence did not answer while approving the change\. Try again in a minute\.$/],
    [new Error('Request timed out after 25000ms'), /^ClosedLoop took too long while approving the change/],
    [Object.assign(new Error('Table \'x.capas\' doesn\'t exist'), { context: { debug: { message: 'sql' } } }), /^ClosedLoop's database did not answer/],
    [new TypeError("Cannot read properties of undefined (reading 'id')"), /^Something went wrong while approving the change\. Try again; if it keeps happening, open the Setup tab/],
  ])('%s', (e, expected) => {
    const text = plainError(e, 'approving the change');
    expect(text).toMatch(expected);
    expect(text).not.toMatch(/customfield|Bad gateway|undefined|<html>|\(\d{3}\)/);
  });

  it('keeps messages ClosedLoop wrote for people', () => {
    expect(userMessage(userError('the workflow has no move from "To Do" to Done'), 'x')).toBe('the workflow has no move from "To Do" to Done');
    expect(userMessage(new Error('ECONNRESET 10.0.0.1'), 'x')).not.toMatch(/ECONNRESET|10\.0/);
  });
});

describe('no raw error text reaches a person', () => {
  const files = ['src/resolvers', 'src/capa', 'src/jobs', 'src/actions', 'src/jira', 'src/confluence']
    .flatMap((d) => readdirSync(d).filter((f) => f.endsWith('.js')).map((f) => `${d}/${f}`));
  it('e.message is only logged, never returned, stored for the UI or pushed into a list', () => {
    const offenders = [];
    for (const f of files) {
      readFileSync(f, 'utf8').split('\n').forEach((line, i) => {
        if (!/\be2?\??\.message\b/.test(line)) return;
        if (/console\.(error|warn|log)/.test(line)) return;
        // Allowed: classifying an error by its text, and the dev-only leftovers cleanup report.
        if (/\.test\(|includes\(|match\(|e\.message\)\s*\?|userFacing|status === 404|new ApiError\(/.test(line)) return;
        offenders.push(`${f}:${i + 1}: ${line.trim()}`);
      });
    }
    expect(offenders).toEqual([]);
  });
});
