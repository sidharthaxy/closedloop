// Guided tour (pre-video Part B). The i button in the page header opens "New to ClosedLoop?"; on a
// user's first visit it opens once by itself. "Show me" runs 8 steps with @atlaskit/onboarding
// spotlights, switching tabs itself. A step whose target is not on screen (an empty site) is skipped;
// on an empty site step 1 points at "Import data" and "Try the demo" instead. Esc skips the tour.
// The status (NEW | LATER | DONE | SKIPPED) is kept per user on the server (user_prefs).

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { invoke, rovo } from '@forge/bridge';
import { IconButton } from '@atlaskit/button/new';
import InformationCircleModule from '@atlaskit/icon/core/information-circle';
import Popup from '@atlaskit/popup';
import { Modal, Spotlight, SpotlightTransition } from '@atlaskit/onboarding';
import { Button, Row, Stack } from './ui.jsx';

// The icon file is CommonJS: the bundler may hand back { default: Component }.
const InformationCircleIcon = InformationCircleModule?.default ?? InformationCircleModule;

const AGENT = { type: 'forge', agentName: 'ClosedLoop Quality Agent', agentKey: 'closedloop-agent', prompt: 'Investigate the newest CAPA' };
const TOTAL = 8;
const WAIT_MS = 8000; // longest wait for a tab to load its data

export const STEPS = [
  {
    tab: 'overview', target: 'stages', title: 'From spike to proof',
    body: 'Every quality problem moves through these stages. It only reaches Closed when the data proves the fix held.',
    empty: { target: 'start', title: 'Start here', body: 'Load the demo factory or import your data.' },
  },
  { tab: 'overview', target: 'attention', title: 'Needs your attention', body: 'Problems ClosedLoop found or reopened by itself, each with one next step.' },
  { tab: 'overview', target: 'chart', title: 'Normal range', body: 'The grey band is normal. Weeks outside it open a problem automatically.' },
  { tab: 'data', target: 'imports', title: 'Bring in your data', body: 'Bring in parts made and bad parts per station and week. Nothing is saved until you confirm.' },
  { tab: 'data', target: 'past', title: 'Past imports', body: 'Imported the wrong file? Undo removes it and everything it caused.' },
  { centred: true, title: 'Ask the agent', body: "Ask the ClosedLoop agent in Rovo Chat why a problem happened. It won't accept 'operator error'." },
  { tab: 'demo', target: 'slider', title: 'Move time forward', body: 'Move time forward to watch the day 30, 60 and 90 checks run for real.' },
  { tab: 'scorecard', target: 'scorecard', title: 'Scorecard', body: 'Which fixes held, and which came back. Every number links to its CAPAs.' },
];
const ENDING = 'Open any CAPA to see its ClosedLoop panel: the evidence, the SOP change to approve, and the proof as it comes in.';

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

/**
 * The step's target on its tab, or null. Waits for the tab to finish loading (data-tour-tab), then
 * a moment more; a target still missing then is not on this site (an empty site), so the step is skipped.
 */
async function findTarget(tab, selector) {
  const end = Date.now() + WAIT_MS;
  let readyAt = null;
  for (;;) {
    const el = document.querySelector(selector);
    if (el) return el;
    if (document.querySelector(`[data-tour-tab="${tab}"]`)) {
      readyAt = readyAt ?? Date.now();
      if (Date.now() - readyAt > 400) return null;
    }
    if (Date.now() > end) return null;
    await sleep(100);
  }
}

/** Moves focus into the open step (its primary button), once it has rendered. */
function focusStep() {
  setTimeout(() => {
    const dialogs = [...document.querySelectorAll('[role="dialog"]')];
    const d = dialogs[dialogs.length - 1];
    if (!d) return;
    const primary = [...d.querySelectorAll('button')].find((b) => /^(Next|Done|Close)$/.test(b.textContent.trim()));
    (primary ?? d).focus?.();
  }, 80);
}

export function useTour({ go }) {
  const [prefs, setPrefs] = useState(null); // { status, autoOpen, dot }
  const [popover, setPopover] = useState(false);
  const [shown, setShown] = useState(null); // { index, node, empty } | { ending: true }
  const [busy, setBusy] = useState(false);
  const [canRovo, setCanRovo] = useState(false);
  const history = useRef([]); // indexes of the steps shown, for Back
  const buttonRef = useRef(null);
  const runId = useRef(0);

  useEffect(() => {
    invoke('getTourState').then((p) => {
      setPrefs(p);
      if (p?.autoOpen) setPopover(true);
    }).catch(() => setPrefs({ status: 'NEW', autoOpen: false, dot: false }));
    (async () => {
      try {
        if (typeof rovo?.open !== 'function') return;
        const enabled = typeof rovo.isEnabled === 'function' ? await rovo.isEnabled() : true;
        setCanRovo(Boolean(enabled));
      } catch (e) {
        setCanRovo(false);
      }
    })();
  }, []);

  const record = useCallback(async (event) => {
    try {
      const p = await invoke('setTourStatus', { event });
      if (p && !p.error) setPrefs(p);
    } catch (e) {
      // the tour still works; the status is written next time
    }
  }, []);

  const end = useCallback(() => {
    runId.current += 1;
    setShown(null);
    setBusy(false);
    history.current = [];
    setTimeout(() => buttonRef.current?.focus(), 50);
  }, []);

  /** Shows the first step from `from` whose target is on screen, going forward (dir 1) or back (-1). */
  const show = useCallback(async (from, dir = 1) => {
    const id = ++runId.current;
    setBusy(true);
    setShown(null); // the old step goes while the next one is found
    for (let i = from; i >= 0 && i < STEPS.length; i += dir) {
      const step = STEPS[i];
      if (step.centred) {
        if (id !== runId.current) return;
        setShown({ index: i });
        setBusy(false);
        focusStep();
        return;
      }
      go(step.tab);
      const node = await findTarget(step.tab, `[data-tour="${step.target}"]`);
      if (id !== runId.current) return;
      if (!node) continue;
      const emptyNode = step.empty ? document.querySelector(`[data-tour="${step.empty.target}"]`) : null;
      setShown({ index: i, node: emptyNode ?? node, empty: Boolean(emptyNode) });
      setBusy(false);
      focusStep();
      return;
    }
    if (id !== runId.current) return;
    setBusy(false);
    if (dir > 0) {
      setShown({ ending: true });
      record('finish');
      focusStep();
    } else show(0, 1);
  }, [go, record]);

  const start = useCallback(() => {
    setPopover(false);
    history.current = [];
    show(0, 1);
  }, [show]);
  const later = useCallback(() => {
    setPopover(false);
    record('later');
    setTimeout(() => buttonRef.current?.focus(), 50);
  }, [record]);
  const skip = useCallback(() => {
    record('skip');
    end();
  }, [end, record]);
  const next = useCallback(() => {
    if (shown?.index === undefined) return;
    history.current.push(shown.index);
    show(shown.index + 1, 1);
  }, [show, shown]);
  const back = useCallback(() => {
    const prev = history.current.pop();
    if (prev !== undefined) show(prev, 1);
  }, [show]);

  // Esc skips the tour (and closes the ending).
  useEffect(() => {
    if (!shown && !busy) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      if (shown?.ending) end();
      else skip();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [shown, busy, end, skip]);

  return { prefs, popover, setPopover, shown, busy, canRovo, buttonRef, start, later, skip, next, back, end, hasBack: () => history.current.length > 0 };
}

/** The i button and its "New to ClosedLoop?" popover. */
export function TourButton({ tour }) {
  const { prefs, popover, setPopover, buttonRef, start, later } = tour;
  return (
    <Popup
      isOpen={popover}
      onClose={() => setPopover(false)}
      placement="bottom-end"
      label="New to ClosedLoop?"
      shouldReturnFocus
      content={() => (
        <div className="cl-tour-pop">
          <Stack gap="sm">
            <h2 className="cl-tour-pop-title">New to ClosedLoop?</h2>
            <p className="cl-p">Take a 1-minute tour of how a quality problem goes from spike to proof.</p>
            <Row gap="sm" style={{ justifyContent: 'flex-end' }}>
              <Button appearance="subtle" onClick={later}>Later</Button>
              <Button appearance="primary" onClick={start}>Show me</Button>
            </Row>
          </Stack>
        </div>
      )}
      trigger={(triggerProps) => (
        <span className="cl-tour-btn">
          <IconButton
            {...triggerProps}
            ref={(el) => {
              buttonRef.current = el;
              const r = triggerProps.ref;
              if (typeof r === 'function') r(el);
              else if (r) r.current = el;
            }}
            icon={InformationCircleIcon}
            label="About ClosedLoop and guided tour"
            appearance="subtle"
            isSelected={popover}
            onClick={() => setPopover(!popover)}
          />
          {prefs?.dot && <span className="cl-tour-dot" aria-hidden="true" />}
        </span>
      )}
    />
  );
}

/** The step on screen: a spotlight on its target, or a centred dialog. Render inside SpotlightManager. */
export function TourSteps({ tour }) {
  const { shown, canRovo, next, back, skip, end, hasBack } = tour;
  if (!shown) return null;
  if (shown.ending) {
    return (
      <SpotlightTransition>
        <Modal heading="You're ready" actions={[{ text: 'Close', onClick: end }]}>
          <p className="cl-p">{ENDING}</p>
        </Modal>
      </SpotlightTransition>
    );
  }
  const step = STEPS[shown.index];
  const n = shown.index + 1;
  const last = n === TOTAL;
  const actions = [
    { text: last ? 'Done' : 'Next', onClick: next, appearance: 'primary' },
    ...(hasBack() ? [{ text: 'Back', onClick: back, appearance: 'subtle' }] : []),
    { text: 'Skip tour', onClick: skip, appearance: 'subtle' },
  ];
  const counter = <span className="cl-tour-count">Step {n} of {TOTAL}</span>;
  const title = shown.empty ? step.empty.title : step.title;
  const body = shown.empty ? step.empty.body : step.body;

  if (step.centred) {
    return (
      <SpotlightTransition>
        <Modal heading={title} actions={actions}>
          <Stack gap="md">
            <span className="cl-tour-count cl-tour-modal-count">Step {n} of {TOTAL}</span>
            <p className="cl-p">{body}</p>
            {canRovo && (
              <div>
                <Button onClick={() => rovo.open(AGENT).catch(() => null)}>Open the agent</Button>
              </div>
            )}
          </Stack>
        </Modal>
      </SpotlightTransition>
    );
  }
  return (
    <SpotlightTransition>
      <Spotlight
        key={shown.index}
        targetNode={shown.node}
        heading={title}
        headingAfterElement={counter}
        label={title}
        actions={actions}
        dialogPlacement="bottom left"
        dialogWidth={360}
        pulse={!reducedMotion()}
        targetRadius={8}
        scrollPositionBlock="center"
      >
        {body}
      </Spotlight>
    </SpotlightTransition>
  );
}
