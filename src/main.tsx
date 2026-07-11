import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import { installDesktopBridge } from './desktop/installBridge';
import { installNativeLlmBridge } from './desktop/installLlmBridge';
import './index.css';

// Install the OSC bridge hook before React mounts so any feature code that
// runs in the first effect tick already sees `window.__mixmeOscBridge`.
// On a plain browser (no Tauri runtime) this resolves to a no-op
// immediately — the OSC view will surface the existing "Desktop shell
// required" banner. We don't await: the bridge install is fast and
// blocking the first paint on it would be silly when it's a no-op
// most of the time.
void installDesktopBridge();

// Install the native LLM bridge hook (v1.60+) for the same reason and in
// the same idiom. The agent layer in src/core/agent/llm.ts prefers the
// native backend when this hook is present and a model is loaded; in the
// web build it's a no-op and the WebLLM path runs as before.
void installNativeLlmBridge();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
