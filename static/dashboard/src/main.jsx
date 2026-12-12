import React from 'react';
import { createRoot } from 'react-dom/client';
import { view } from '@forge/bridge';
import '@atlaskit/css-reset';
import App from './App.jsx';
import './global.css';

// Loads Jira's design tokens (colours, spacing, Jira's font) and follows the user's theme.
view.theme.enable().catch(() => {});
createRoot(document.getElementById('root')).render(<App />);
