// ClosedLoop project page. Tabs so far: Data (M2) and Setup. Overview, Scorecard and Demo come in
// later milestones (guide part 6.2).

import React, { useState } from 'react';
import DataTab from './DataTab.jsx';
import SetupTab from './SetupTab.jsx';
import { colors } from './ui.jsx';

const TABS = [
  { id: 'data', label: 'Data', Component: DataTab },
  { id: 'setup', label: 'Setup', Component: SetupTab },
];

export default function App() {
  const [tab, setTab] = useState('data');
  const Current = TABS.find((t) => t.id === tab).Component;
  return (
    <div style={{ fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif', padding: '8px 24px 24px', maxWidth: 1000, color: colors.text }}>
      <div role="tablist" aria-label="ClosedLoop" style={{ display: 'flex', gap: 4, borderBottom: `2px solid ${colors.border}`, marginBottom: 20 }}>
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            style={{
              background: 'none', border: 0, padding: '8px 12px', fontSize: 14, cursor: 'pointer', fontFamily: 'inherit',
              color: tab === t.id ? colors.brand : colors.subtle, fontWeight: tab === t.id ? 600 : 400,
              borderBottom: `2px solid ${tab === t.id ? colors.brand : 'transparent'}`, marginBottom: -2,
            }}
          >
            {t.label}
          </button>
        ))}
      </div>
      <div role="tabpanel"><Current /></div>
    </div>
  );
}
