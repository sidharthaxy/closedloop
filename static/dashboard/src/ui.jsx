// Shared pieces for the ClosedLoop page and the CAPA panel, built on the Atlassian Design System.
// Colours, spacing and type come from ADS tokens, so both pages use Jira's own font and follow the
// user's light or dark theme.

import React from 'react';
import { router } from '@forge/bridge';
import ADSButton from '@atlaskit/button/new';
import SectionMessage from '@atlaskit/section-message';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import { Box, Inline, Stack, Text, xcss } from '@atlaskit/primitives';
import { token } from '@atlaskit/tokens';

export { Heading, Lozenge, Box, Inline, Stack, Text, xcss, token };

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
    <Box xcss={xcss({ marginBlock: 'space.150' })}>
      <SectionMessage appearance={NOTICE[tone] ?? 'information'} title={title} actions={actions}>
        {typeof children === 'string' ? <Text>{children}</Text> : children}
      </SectionMessage>
    </Box>
  );
}

const cardBase = {
  borderColor: 'color.border', borderStyle: 'solid', borderWidth: 'border.width', borderRadius: 'radius.large',
  backgroundColor: 'elevation.surface', padding: 'space.200',
};
const cardStyles = {
  plain: xcss(cardBase),
  dashed: xcss({ ...cardBase, borderStyle: 'dashed', borderWidth: 'border.width.selected' }),
  selected: xcss({ ...cardBase, borderColor: 'color.border.selected', borderWidth: 'border.width.selected', backgroundColor: 'color.background.selected' }),
  danger: xcss({ ...cardBase, borderColor: 'color.border.danger', backgroundColor: 'color.background.danger' }),
  sunken: xcss({ ...cardBase, borderColor: 'color.border.disabled', backgroundColor: 'elevation.surface.sunken' }),
  wait: xcss({ ...cardBase, borderStyle: 'dashed' }),
  flush: xcss({ ...cardBase, padding: 'space.0', overflow: 'hidden' }),
};
export function Card({ look = 'plain', children, padding, testId }) {
  return <Box xcss={cardStyles[look] ?? cardStyles.plain} padding={padding} testId={testId}>{children}</Box>;
}

/** A section with a heading, like "Where every problem stands". */
export function Section({ title, aside, children, size = 'small' }) {
  return (
    <Box as="section">
      <Box xcss={xcss({ marginBlockEnd: 'space.150' })}>
        <Inline spread="space-between" alignBlock="center">
          <Heading size={size} as="h2">{title}</Heading>
          {aside}
        </Inline>
      </Box>
      {children}
    </Box>
  );
}

export const Subtle = ({ children, size = 'small', as = 'p' }) => <Text as={as} size={size} color="color.text.subtle">{children}</Text>;

/** Grid of equal columns that wraps on narrow pages. */
export function Columns({ min = 160, gap = 'space.150', children }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: `repeat(auto-fit, minmax(${min}px, 1fr))`, gap: token(gap) }}>{children}</div>
  );
}

/** A link to a Jira issue that opens through the bridge (Custom UI runs in an iframe). */
export function IssueLink({ issueKey, children }) {
  if (!issueKey) return '–';
  const href = `/browse/${issueKey}`;
  return (
    <a href={href} onClick={(e) => { e.preventDefault(); router.open(href); }} style={{ color: token('color.link') }}>
      {children ?? issueKey}
    </a>
  );
}

/** A text action that reads as a link ("Download template", "Show the statistics"). */
export function LinkButton({ onClick, children, disabled }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      style={{
        background: 'none', border: 0, padding: 0, font: token('font.body'), color: disabled ? token('color.text.disabled') : token('color.link'),
        cursor: disabled ? 'default' : 'pointer', textAlign: 'left',
      }}
    >
      {children}
    </button>
  );
}

export const tableStyle = { borderCollapse: 'separate', borderSpacing: 0, width: '100%', font: token('font.body') };
export const th = {
  textAlign: 'left', padding: `${token('space.100')} ${token('space.150')}`, color: token('color.text.subtle'), font: token('font.heading.xxsmall'),
  borderBottom: `${token('border.width')} solid ${token('color.border')}`, background: token('elevation.surface.sunken'),
};
export const td = { padding: `${token('space.150')} ${token('space.150')}`, borderBottom: `${token('border.width')} solid ${token('color.border')}`, verticalAlign: 'middle' };
export const num = { ...td, textAlign: 'right', fontVariantNumeric: 'tabular-nums' };

export const fmt = (n) => (n === null || n === undefined ? '–' : Number(n).toLocaleString('en-US'));
export const errorText = (e) => String(e?.message ?? e);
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

/** Token colours for the Setup tab's checklist. */
export const colors = {
  text: token('color.text'), subtle: token('color.text.subtle'), border: token('color.border'), surface: token('elevation.surface.sunken'),
  brand: token('color.link'), danger: token('color.text.danger'), dangerBg: token('color.background.danger'),
  success: token('color.text.success'), successBg: token('color.background.success'), warnBg: token('color.background.warning'),
};
