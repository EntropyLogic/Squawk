import React from 'react';
import ReactDOM from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource-variable/space-grotesk';
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '@fontsource/ibm-plex-mono/600.css';
import './ui/theme.css';
import './ui/shell.css';
import './ui/pages.css';
import './ui/messages.css';
import App from './App';
import { ToastProvider } from './ui/kit';
import { applyStoredTheme } from './ui/theme';

applyStoredTheme();
ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode><ToastProvider><App /></ToastProvider></React.StrictMode>,
);
