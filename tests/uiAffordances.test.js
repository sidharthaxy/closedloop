// Small UI rules checked against the page source: the Scorecard's numbers look and read as links,
// the import check names its second button for what the person does next, and the panel's
// investigation form is reachable on every CAPA that can be investigated, Rovo on or off.
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const src = (f) => readFileSync(new URL(`../static/dashboard/src/${f}`, import.meta.url), 'utf8');

describe('Scorecard numbers', () => {
  const sc = src('ScorecardTab.jsx');
  const css = src('global.css');
  it('are buttons in link colour with a chevron, underline on hover and a pointer', () => {
    expect(sc).toMatch(/className=\{`cl-linkbtn cl-count/);
    expect(sc).toMatch(/className="cl-chev" aria-hidden="true">›</);
    expect(css).toMatch(/\.cl-count \{[^}]*color: var\(--cl-link\)/);
    expect(css).toMatch(/\.cl-count:hover \{[^}]*text-decoration-color: currentColor/);
    expect(css).toMatch(/\.cl-linkbtn \{[^}]*cursor: pointer/);
  });
  it('say what they open and whether the list is open', () => {
    expect(sc).toMatch(/aria-expanded=\{Boolean\(open\)\}/);
    expect(sc).toMatch(/`View \$\{n\} CAPA\$\{n === 1 \? '' : 's'\} \$\{PHRASE\[label\] \?\? label\}`/);
    expect(sc).toMatch(/held: 'that held'/);
    // Every Count with CAPAs behind it renders the link; the average opens its fixes too.
    expect(sc).toMatch(/return <CountLink n=\{n\} open=\{open\}/);
    expect(sc).toMatch(/<CountLink big n=\{data\.avgDays\.value\}/);
  });
});

describe('import check', () => {
  it('offers "Choose a corrected file", not "Fix the file first"', () => {
    const data = src('DataTab.jsx');
    expect(data).toContain('>Choose a corrected file</Button>');
    expect(data).not.toContain('Fix the file first');
  });
});

describe('CAPA panel investigation form', () => {
  const panel = src('CapaPanel.jsx');
  it('has "Record the cause yourself" under Likely cause whenever the CAPA can be investigated and Rovo is on', () => {
    const cause = panel.slice(panel.indexOf('<H3>Likely cause</H3>'), panel.indexOf('{change ? <ChangeBox'));
    expect(cause).toMatch(/data\.canInvestigate && rovoOn !== false && !investigating[\s\S]*Record the cause yourself/);
    // Looks like a link: its own class in link colour, underlined, not wrapped in grey small text.
    expect(cause).toMatch(/className="cl-linkbtn cl-actionlink"[\s\S]*Record the cause yourself<span className="cl-chev"/);
    expect(cause).not.toMatch(/<Small>Record the cause yourself/);
    expect(cause).toMatch(/data\.canInvestigate && \(rovoOn === false \|\| investigating\)[\s\S]*<InvestigationForm/);
  });
  it('does not hide the form behind an SOP change already on screen', () => {
    const after = panel.slice(panel.indexOf('{change ? <ChangeBox'));
    expect(after.slice(0, 400)).not.toContain('<InvestigationForm');
  });
});
