// Shared pieces for the ClosedLoop page and the CAPA panel. Layout and type come from global.css (a
// static stylesheet, always allowed in Forge's Custom UI iframe) on the Atlassian Design System token
// variables; buttons, lozenges, tabs, messages and the slider are ADS components.

import React, { useState } from 'react';
import { rovo, router } from '@forge/bridge';
import ADSButton from '@atlaskit/button/new';
import SectionMessage from '@atlaskit/section-message';
import Lozenge from '@atlaskit/lozenge';
import { token } from '@atlaskit/tokens';

export { Lozenge, token };

const cx = (...a) => a.filter(Boolean).join(' ');

const KIND = { primary: 'primary', danger: 'danger', subtle: 'subtle', default: 'default', warning: 'warning' };

/** ADS button; `kind` kept for the Setup tab's older calls. */
export function Button({ kind = 'default', appearance, disabled, loading, children, onClick, ...rest }) {
  return (
    <ADSButton appearance={appearance ?? KIND[kind] ?? 'default'} isDisabled={disabled} isLoading={loading} onClick={onClick} {...rest}>
      {children}
    </ADSButton>
  );
}

const NOTICE = { info: 'information', success: 'success', danger: 'error', warn: 'warning', discovery: 'discovery' };
export function Notice({ tone = 'info', title, actions, children }) {
  return (
    <SectionMessage appearance={NOTICE[tone] ?? 'information'} title={title} actions={actions}>
      {typeof children === 'string' ? <p className="cl-p">{children}</p> : children}
    </SectionMessage>
  );
}

/** A raised card. look: dashed | selected | danger | sunken; accent: a CSS colour for the left stripe. */
export function Card({ look, tight, flush, interactive, accent, className, style, children, onClick, ...rest }) {
  return (
    <div
      className={cx('cl-card', look, tight && 'tight', flush && 'flush', interactive && 'interactive', accent && 'accent', className)}
      style={accent ? { '--accent': accent, ...style } : style}
      onClick={onClick}
      // A clickable card works from the keyboard too: Enter or Space, like a button.
      onKeyDown={onClick ? (e) => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onClick(e); } } : undefined}
      {...(onClick && rest.tabIndex === undefined ? { tabIndex: 0, role: 'button' } : {})}
      {...rest}
    >
      {children}
    </div>
  );
}

export const Stack = ({ gap = 'md', className, style, children, as: As = 'div' }) => (
  <As className={cx('cl-stack', `g-${gap}`, className)} style={style}>{children}</As>
);
export const Row = ({ gap = 'md', wrap, top, baseline, between, className, style, children }) => (
  <div className={cx('cl-row', `g-${gap}`, wrap && 'wrap', top && 'top', baseline && 'baseline', between && 'between', className)} style={style}>{children}</div>
);

export const H1 = ({ children }) => <h1 className="cl-h1">{children}</h1>;
export const H2 = ({ children, className }) => <h2 className={cx('cl-h2', className)}>{children}</h2>;
export const H3 = ({ children, className }) => <h3 className={cx('cl-h3', className)}>{children}</h3>;
export const P = ({ children, muted, strong, className }) => <p className={cx('cl-p', muted && 'cl-muted', strong && 'cl-strong', className)}>{children}</p>;
export const Small = ({ children, faint, className }) => <p className={cx('cl-small', faint ? 'cl-faint' : 'cl-muted', className)}>{children}</p>;
export const Eyebrow = ({ children }) => <span className="cl-eyebrow">{children}</span>;

/** A section with a heading and an optional line under it. */
export function Section({ title, subtitle, aside, card, tour, children }) {
  return (
    <section className="cl-section" data-tour={tour}>
      <div className="cl-section-head">
        <Stack gap="xs">
          <H2>{title}</H2>
          {subtitle && <Small>{subtitle}</Small>}
        </Stack>
        {aside}
      </div>
      {card ? <Card><div className="cl-setup">{children}</div></Card> : children}
    </section>
  );
}

/** Grid of equal columns that wraps on narrow pages. */
export function Columns({ min = 160, gap = 16, children }) {
  return <div className="cl-grid" style={{ gridTemplateColumns: `repeat(auto-fit, minmax(${min}px, 1fr))`, gap }}>{children}</div>;
}

/** A link to a Jira issue that opens through the bridge (Custom UI runs in an iframe). */
export function IssueLink({ issueKey, children }) {
  if (!issueKey) return '–';
  const href = `/browse/${issueKey}`;
  return (
    <a
      href={href}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); router.open(href); }}
      style={{ color: 'var(--cl-link)', fontWeight: 500, textDecoration: 'none' }}
    >
      {children ?? issueKey}
    </a>
  );
}

/** A text action that reads as a link ("Download template", "Show the statistics"). */
export function LinkButton({ onClick, children, disabled }) {
  return <button type="button" className="cl-linkbtn" onClick={onClick} disabled={disabled}>{children}</button>;
}

/** Small inline icons (stroke, currentColor). */
const PATHS = {
  spike: 'M3 17l5-6 4 3 5-8 4 5',
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4',
  wrench: 'M14.5 6.5a4 4 0 0 0-5.3 5L4 16.7 7.3 20l5.2-5.2a4 4 0 0 0 5-5.3l-2.5 2.5-2.4-.6-.6-2.4z',
  clock: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4l3 2',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  flag: 'M6 20V5M6 5h10l-2 3.5L16 12H6',
  upload: 'M12 16V5M7 9.5L12 5l5 4.5M5 19h14',
  calendar: 'M5 6h14v13H5zM5 10h14M9 4v4M15 4v4',
  alert: 'M12 4l9 16H3zM12 10v4M12 17.5v.5',
  file: 'M7 3h7l4 4v14H7zM14 3v4h4',
  people: 'M9 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M16 5.5a3 3 0 0 1 0 5.5M18 14.5c1.8.8 3 2.6 3 4.5',
  book: 'M5 4h10a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h10',
};
export function Icon({ name, size = 16, stroke = 2 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={stroke} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

export function Logo({ size = 44 }) {
  return (
    <div className="cl-logo" style={{ width: size, height: size, borderRadius: size * 0.27 }} aria-hidden="true">
      <svg width={size * 0.55} height={size * 0.55} viewBox="0 0 24 24" fill="none">
        <path d="M20 12a8 8 0 1 1-2.34-5.66" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
        <path d="M20 4v4.5h-4.5" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
        <path d="m8.5 12.2 2.4 2.4 4.6-4.8" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </div>
  );
}

/** A grey placeholder bar while a tab loads: w and h in px or any CSS length. */
export function Skeleton({ w = '100%', h = 12, r, style }) {
  return <span className="cl-skel" style={{ width: w, height: h, borderRadius: r, ...style }} aria-hidden="true" />;
}

/** Wraps placeholders shaped like the content on its way; read as "Loading" by screen readers. */
export function Loading({ label = 'Loading', className, children }) {
  return <div className={cx('cl-loading', className)} role="status" aria-busy="true" aria-label={label}>{children}</div>;
}

/** Placeholder heading and line for a Section while it loads. */
export const SkeletonHead = ({ sub = '60%' }) => (
  <Stack gap="sm"><Skeleton w={220} h={16} /><Skeleton w={sub} h={12} style={{ maxWidth: 520 }} /></Stack>
);

/** Our Rovo agent; the key matches the rovo:agent module in manifest.yml. */
const AGENT = { type: 'forge', agentKey: 'closedloop-agent', agentName: 'ClosedLoop Quality Agent' };
export const AGENT_FALLBACK = 'Open Ask Rovo in the top bar and pick ClosedLoop Quality Agent.';

/**
 * Opens Rovo chat with the ClosedLoop agent and a question already typed. ask(prompt, id); busy is
 * the id of the button still opening; failed is true when Rovo could not be opened from here.
 */
export function useAskAgent() {
  const [busy, setBusy] = useState(null);
  const [failed, setFailed] = useState(false);
  const ask = async (prompt, id = prompt) => {
    setFailed(false);
    setBusy(id);
    try {
      await rovo.open({ ...AGENT, prompt });
    } catch (e) {
      console.error('[closedloop] rovo.open', e);
      setFailed(true);
    } finally {
      setBusy(null);
    }
  };
  return { ask, busy, failed };
}

export const fmt = (n) => (n === null || n === undefined ? '–' : Number(n).toLocaleString('en-US'));
/** An error this page wrote for people (a file too big, a row to fix): errorText shows it as is. */
export const userError = (message) => Object.assign(new Error(message), { userFacing: true });

/**
 * What a person sees when a call fails: our own messages as they are, anything else (the bridge, the
 * network, a resolver that threw) in plain words with what to do next. The raw error goes to the console.
 */
export function errorText(e) {
  if (e?.userFacing) return String(e.message);
  if (typeof e === 'string') return e;
  console.error('[closedloop]', e);
  const m = String(e?.message ?? '');
  if (/timed? ?out|timeout/i.test(m)) return 'ClosedLoop took too long to answer. Try again in a minute.';
  if (/network|failed to fetch|offline|load failed/i.test(m)) return 'ClosedLoop could not be reached. Check your connection, then try again.';
  return 'ClosedLoop did not answer. Refresh the page and try again; if it keeps happening, open the Setup tab and run its checks.';
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Starts a download of text as a file (the Custom UI iframe allows downloads from a click). */
export function downloadText(fileName, text, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

/** "Today, 14:13", "Yesterday", "3 Dec" in the viewer's time zone. */
export function when(at) {
  if (!at) return '–';
  const s = String(at);
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
  if (Number.isNaN(d.getTime())) return s;
  const now = new Date();
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86_400_000);
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  if (diff === 0) return `Today, ${time}`;
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}

/** "12 Mar 2027" from an ISO date. */
export function dateText(iso) {
  if (!iso) return '–';
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

/** Token colours for the Setup tab's checklist. */
export const colors = {
  text: 'var(--cl-text)', subtle: 'var(--cl-subtle)', border: 'var(--cl-border)', surface: token('color.background.neutral'),
  brand: 'var(--cl-link)', danger: token('color.text.danger'), dangerBg: token('color.background.danger'),
  success: token('color.text.success'), successBg: token('color.background.success'), warnBg: token('color.background.warning'),
};

/**
 * An empty tab or section: what it is for, and the one next step (actions: [{ label, onClick, primary }]).
 */
export function EmptyState({ title, children, actions = [], tour }) {
  return (
    <Card className="cl-empty">
      <Stack gap="md" style={{ alignItems: 'center', textAlign: 'center' }}>
        <H2>{title}</H2>
        <P muted>{children}</P>
        {actions.length > 0 && (
          <div {...(tour ? { 'data-tour': tour, className: 'cl-tour-target' } : {})}>
            <Row gap="sm" wrap style={{ justifyContent: 'center' }}>
              {actions.map((a) => <Button key={a.label} appearance={a.primary ? 'primary' : 'default'} onClick={a.onClick}>{a.label}</Button>)}
            </Row>
          </div>
        )}
      </Stack>
    </Card>
  );
}
