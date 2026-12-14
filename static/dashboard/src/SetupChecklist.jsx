// Setup checklist (M3): the Jira project, issue types and scheme, the Confluence space and pages.
// On open it checks every item (read-only). "Set up ClosedLoop" runs the items in order, one resolver
// call each, as the signed-in user. A second run finds everything in place and changes nothing.

import React, { useCallback, useEffect, useState } from 'react';
import { invoke, router } from '@forge/bridge';
import { Button, Notice, Section, colors, errorText, token } from './ui.jsx';

const ICON = {
  done: { mark: '✓', color: colors.success, bg: colors.successBg, text: 'Done' },
  todo: { mark: '○', color: colors.subtle, bg: colors.surface, text: 'To do' },
  waiting: { mark: '…', color: colors.subtle, bg: colors.surface, text: 'Waiting' },
  blocked: { mark: '!', color: colors.danger, bg: colors.dangerBg, text: 'Needs permission' },
  error: { mark: '✕', color: colors.danger, bg: colors.dangerBg, text: 'Failed' },
  attention: { mark: '!', color: token('color.text.warning'), bg: colors.warnBg, text: 'Needs a Jira admin' },
  running: { mark: '…', color: colors.brand, bg: token('color.background.selected'), text: 'Working' },
};

function StatusIcon({ status }) {
  const s = ICON[status] ?? ICON.todo;
  return (
    <span
      role="img"
      aria-label={s.text}
      title={s.text}
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center', width: 22, height: 22,
        borderRadius: 11, background: s.bg, color: s.color, fontWeight: 700, fontSize: 13, flex: '0 0 auto',
      }}
    >
      {s.mark}
    </span>
  );
}

export default function SetupChecklist() {
  const [steps, setSteps] = useState([]);
  const [results, setResults] = useState({});
  const [phase, setPhase] = useState('loading'); // loading | checking | idle | running
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState(null);

  const runAll = useCallback(async (list, apply) => {
    const out = {};
    for (const s of list) {
      setResults((r) => ({ ...r, [s.id]: { ...r[s.id], status: 'running' } }));
      let res;
      try {
        res = await invoke('runSetupStep', { step: s.id, apply });
      } catch (e) {
        res = { id: s.id, status: 'error', detail: errorText(e) };
      }
      out[s.id] = res;
      setResults((r) => ({ ...r, [s.id]: res }));
      if (res.needsSetup) break;
    }
    return out;
  }, []);

  const check = useCallback(async (list) => {
    setPhase('checking');
    setError(null);
    try {
      await runAll(list, false);
    } finally {
      setPhase('idle');
    }
  }, [runAll]);

  useEffect(() => {
    (async () => {
      try {
        const { steps: list } = await invoke('getSetupSteps');
        setSteps(list);
        await check(list);
      } catch (e) {
        setError(errorText(e));
        setPhase('idle');
      }
    })();
  }, [check]);

  const setUp = async () => {
    setPhase('running');
    setSummary(null);
    setError(null);
    try {
      const out = Object.values(await runAll(steps, true));
      const created = out.filter((r) => r.created).length;
      const left = out.filter((r) => r.status !== 'done').length;
      if (out.some((r) => r.needsSetup)) setSummary({ tone: 'warn', text: 'The database is being set up first. Wait a few seconds (see Database below), then click again.' });
      else if (left) setSummary({ tone: 'danger', text: `${left} item${left === 1 ? '' : 's'} could not be set up. See the message on each item, then run Setup again: what is done stays done.` });
      else if (created) setSummary({ tone: 'success', text: `All set. ${created} item${created === 1 ? '' : 's'} created now.` });
      else setSummary({ tone: 'success', text: 'All set. Everything was already in place; nothing was changed.' });
    } finally {
      setPhase('idle');
    }
  };

  const done = steps.length > 0 && steps.every((s) => results[s.id]?.status === 'done');
  const busy = phase !== 'idle';

  return (
    <Section card title="Jira and Confluence" subtitle="The CAPA project and the SOP space. Setup only creates what is missing.">
      <p style={{ marginTop: 0 }}>
        ClosedLoop needs a company-managed Jira project for CAPAs with the issue types CAPA and Training task, and a
        Confluence space with SOPs, shift briefs and audit packs. It only creates what is missing, picks a free key if
        one is taken, and never changes anything it did not create. Jira items need the Administer Jira permission;
        the space needs Create spaces in Confluence.
      </p>
      <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
        <Button disabled={busy || steps.length === 0} onClick={setUp}>
          {phase === 'running' ? 'Setting up…' : done ? 'Run setup again' : 'Set up ClosedLoop'}
        </Button>
        <Button kind="subtle" disabled={busy || steps.length === 0} onClick={() => check(steps)}>
          {phase === 'checking' ? 'Checking…' : 'Check again'}
        </Button>
      </div>
      {error && <Notice tone="danger">Error: {error}</Notice>}
      {summary && <Notice tone={summary.tone}>{summary.text}</Notice>}
      <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {steps.map((s) => {
          const r = results[s.id] ?? { status: phase === 'loading' ? 'running' : 'todo' };
          const problem = r.status === 'blocked' || r.status === 'error' || r.status === 'attention';
          return (
            <li key={s.id} style={{ display: 'flex', gap: 10, padding: '8px 0', borderBottom: `1px solid ${colors.border}` }}>
              <StatusIcon status={r.status} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600 }}>{s.label}</div>
                {r.detail && (
                  <div style={{ fontSize: 13, color: problem ? colors.danger : colors.subtle, marginTop: 2 }}>
                    {r.detail}
                    {r.link && r.status === 'done' && (
                      <>
                        {' · '}
                        <a href={r.link} onClick={(e) => { e.preventDefault(); router.open(r.link); }} style={{ color: colors.brand }}>Open</a>
                      </>
                    )}
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}
