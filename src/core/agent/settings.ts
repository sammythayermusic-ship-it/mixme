// Local-agent preferences. Persists which (if any) on-device model the
// engineer has opted into and which model id they last chose. There are
// NO API keys here — the agent is fully self-contained, and any LLM
// inference happens via WebLLM running in the renderer process.
//
// Why this file exists at all:
//   - The local model is opt-in (nobody wants a 1.7 GB download to start
//     out of the blue), so we need to remember "yes, this user said go".
//   - The model picker is a one-time choice for most operators, but
//     advanced users may switch (1B for older hardware, 8B for quality).
//
// Persistence shape (localStorage `mixme.agent.local.v1`):
//   {
//     enabled: boolean,    // user clicked "Enable local model"
//     modelId: string,     // last-chosen model id
//     loadOnBoot: boolean, // pre-warm the model when the app launches
//   }

import { DEFAULT_MODEL_ID, AVAILABLE_MODELS } from './llm';

const STORAGE_KEY = 'mixme.agent.local.v1';

export interface LocalAgentSettings {
  /** True once the operator has opted into the local model at least once.
   *  Loading the model still requires an explicit gesture; this flag just
   *  tracks "they've seen the consent flow and said yes." */
  enabled: boolean;
  /** Currently-selected model id. Defaults to DEFAULT_MODEL_ID. */
  modelId: string;
  /** Pre-warm the model when MixMe boots so first inference is instant.
   *  Off by default — startup time matters more than first-prompt latency
   *  for most operators. */
  loadOnBoot: boolean;
}

const DEFAULT: LocalAgentSettings = {
  enabled: false,
  modelId: DEFAULT_MODEL_ID,
  loadOnBoot: false,
};

function isKnownModelId(id: string): boolean {
  return AVAILABLE_MODELS.some((m) => m.id === id);
}

export function loadLocalAgentSettings(): LocalAgentSettings {
  if (typeof window === 'undefined' || !window.localStorage) return { ...DEFAULT };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT };
    const parsed = JSON.parse(raw) as Partial<LocalAgentSettings>;
    return {
      enabled: !!parsed.enabled,
      modelId:
        typeof parsed.modelId === 'string' && isKnownModelId(parsed.modelId)
          ? parsed.modelId
          : DEFAULT_MODEL_ID,
      loadOnBoot: !!parsed.loadOnBoot,
    };
  } catch {
    return { ...DEFAULT };
  }
}

export function saveLocalAgentSettings(s: LocalAgentSettings): void {
  if (typeof window === 'undefined' || !window.localStorage) return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    // Quota / disabled storage — silent fail, same as the rest of the
    // app's persistence layer.
  }
}
