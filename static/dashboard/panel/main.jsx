import React from 'react';
import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
import '@atlaskit/css-reset';
import CapaPanel from '../src/CapaPanel.jsx';
import '../src/global.css';

// Jira's design tokens (colours, spacing, Jira's font), following the user's theme.
view.theme.enable().catch(() => {});
createRoot(document.getElementById('root')).render(<CapaPanel />);
