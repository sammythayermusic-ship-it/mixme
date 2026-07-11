// Smart-agent input bar — the always-visible "tell the agent what to do" row
// that sits at the top of the app under the header. Two-stage UX:
//   1. User types a prompt and submits. We call the planner, which either
//      hits the local rules engine or the configured LLM provider.
//   2. The resulting plan opens in a preview modal listing every step. The
//      user clicks Apply to commit the whole batch (one undo step), or
//      Cancel to throw it away.
//
// Cmd/Ctrl+J focuses the input from anywhere — chosen instead of ⌘K because
// AppShell already owns ⌘K for the command palette.

import { useEffect, useRef, useState } from 'react';
import { useStore } from '../../core/store';
import { planAgentRequest, type PlanOutcome } from '../../core/agent/planner';
import {
  addSkill,
  deleteSkill,
  duplicateSkill,
  editSkill,
  extractVariables,
  formatSkillBundle,
  hasVariables,
  loadSkills,
  mergeSkills,
  moveSkill,
  parseSkillBundle,
  setSkills as overwriteSkills,
  skillBundleFilename,
  substituteVariables,
  type AgentSkill,
} from '../../core/agent/skills';
import type { AgentPlan } from '../../core/agent/types';
import {
  catalogByCategory,
  filterCatalog,
  type CatalogEntry,
} from '../../core/agent/catalog';
import {
  AVAILABLE_MODELS,
  getCurrentModelId,
  getLlmStatus,
  isWebGpuAvailable,
  loadLocalLlm,
  subscribeLlmStatus,
  type LlmProgress,
  type LlmStatus,
} from '../../core/agent/llm';
import { loadLocalAgentSettings } from '../../core/agent/settings';

/** Window event that opens the agent chat panel and focuses its input —
 *  the programmatic twin of ⌘J. Dispatched by e.g. the Getting Started
 *  guide's "start with the agent" button (mirrors OPEN_GUIDE_EVENT). */
export const OPEN_AGENT_EVENT = 'mixme:open-agent';

interface State {
  status: 'idle' | 'thinking' | 'preview' | 'error';
  plan?: AgentPlan;
  error?: string;
  /** Optional hint text — when the rules engine couldn't translate the
   *  prompt, the planner returns example phrasings here. We surface them
   *  as a follow-up agent message so the engineer learns the vocabulary
   *  without leaving the chat. */
  errorHint?: string;
  /** Result of the most recent applied plan — surfaced briefly as a toast. */
  toast?: string;
}

/**
 * One entry in the agent conversation transcript shown in the messenger
 * panel. Each user submit produces one `user` message; each plan resolution
 * (apply / cancel / error) produces one `agent` message. Steps and source
 * are optional so the agent message can carry plan metadata for richer
 * rendering (e.g. "Applied 4 steps · Claude").
 */
interface ChatMessage {
  id: string;
  role: 'user' | 'agent';
  text: string;
  timestamp: number;
  /** For agent messages: terse subline like "Applied 3 steps" or "Cancelled". */
  subline?: string;
  /** For agent messages: 'success' | 'error' | 'info' — colors the badge. */
  tone?: 'success' | 'error' | 'info';
}

const CHAT_STORAGE_KEY = 'mixme.agentChat.v1';
const CHAT_HISTORY_CAP = 200;

function loadChatHistory(): ChatMessage[] {
  try {
    const raw = localStorage.getItem(CHAT_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (m): m is ChatMessage =>
        m && typeof m.id === 'string' &&
        (m.role === 'user' || m.role === 'agent') &&
        typeof m.text === 'string' &&
        typeof m.timestamp === 'number'
    );
  } catch {
    return [];
  }
}

function makeMsgId(): string {
  return `msg-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function AgentBar() {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const [prompt, setPrompt] = useState('');
  const [state, setState] = useState<State>({ status: 'idle' });
  // Saved-prompt picker. We re-load from storage every time the menu opens
  // so a skill saved in another tab shows up without a refresh; the cost is
  // negligible for the small list we expect.
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [skills, setSkills] = useState<AgentSkill[]>([]);
  // Expanded "compose window" — opens when the user clicks/focuses the
  // single-line input. Gives them a 3-row textarea with room to read
  // longer compound prompts. Closes on Esc / outside-click / submit.
  const [expanded, setExpanded] = useState(false);
  // When the user picks a skill whose prompt contains `$name` placeholders
  // we open a small fill-in dialog before dropping the (substituted) text
  // into the input. Holding the original skill here lets the dialog show
  // the raw prompt as a preview while the engineer fills the blanks.
  const [varSkill, setVarSkill] = useState<AgentSkill | null>(null);
  // Conversation transcript shown in the messenger panel. Hydrated from
  // localStorage so the engineer's recent agent history survives reloads —
  // capped at CHAT_HISTORY_CAP so a long-running session doesn't bloat
  // the persisted blob.
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadChatHistory());
  // Floating-panel open/closed state. Default closed so the bubble doesn't
  // cover the console on first paint. Persisted in localStorage so an
  // engineer who left it open mid-show finds it open after a reload.
  const [chatOpen, setChatOpen] = useState<boolean>(() => {
    try { return localStorage.getItem('mixme.agentChat.open') === '1'; } catch { return false; }
  });
  const messagesScrollRef = useRef<HTMLDivElement>(null);
  const chatTextareaRef = useRef<HTMLTextAreaElement>(null);
  // Live-autocomplete state for the composer. The dropdown is open whenever
  // the textarea has focus; selection wraps with arrow keys; Enter / Tab
  // commits the highlighted entry. The dropdown closes on Esc, on submit,
  // and when the user clicks outside the panel.
  const [autocompleteOpen, setAutocompleteOpen] = useState(false);
  const [autocompleteIdx, setAutocompleteIdx] = useState(0);
  const [referenceOpen, setReferenceOpen] = useState(false);
  const autocompleteEntries: CatalogEntry[] = filterCatalog(prompt, 6);

  // ---- Local-LLM status, progress, auto-load on boot ----------------------
  // Mirrors the singleton state from `core/agent/llm.ts`. We subscribe so
  // the chat panel reflects load progress whether the user kicked it off
  // here or in Setup → Local Agent.
  const [llmStatus, setLlmStatus] = useState<LlmStatus>(getLlmStatus());
  const [llmProgress, setLlmProgress] = useState<LlmProgress | null>(null);
  const [llmModelId, setLlmModelId] = useState<string | null>(getCurrentModelId());
  useEffect(() => {
    return subscribeLlmStatus(() => {
      setLlmStatus(getLlmStatus());
      setLlmModelId(getCurrentModelId());
    });
  }, []);

  // Auto-load on boot if the user opted into it. We only fire once per
  // mount — the singleton in llm.ts handles the "already-loaded" no-op.
  useEffect(() => {
    const settings = loadLocalAgentSettings();
    if (settings.enabled && settings.loadOnBoot && getLlmStatus() === 'idle' && isWebGpuAvailable()) {
      loadLocalLlm(settings.modelId, (p) => setLlmProgress(p))
        .then(() => setLlmProgress(null))
        .catch(() => setLlmProgress(null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Kick off a model download from the chat empty-state. Reuses whichever
   *  model id the user last picked in Setup, defaulting to Llama 3.2 3B. */
  function loadModelFromChat() {
    const settings = loadLocalAgentSettings();
    setLlmProgress({ progress: 0, text: 'starting…' });
    loadLocalLlm(settings.modelId, (p) => setLlmProgress(p))
      .then(() => setLlmProgress(null))
      .catch(() => setLlmProgress(null));
  }

  // Drop a catalog entry's TEMPLATE into the textarea (with `_` blanks
  // intact so the engineer fills them in). We pre-select the first blank
  // so they can start typing immediately. If the template has no blanks
  // (e.g. "engage automix"), we just paste it verbatim and place the
  // cursor at the end.
  function fillFromCatalog(entry: CatalogEntry) {
    const tpl = entry.template;
    setPrompt(tpl);
    setAutocompleteOpen(false);
    setAutocompleteIdx(0);
    // Defer focus + selection until React has flushed the new value into
    // the textarea, otherwise selecting "_" before the value lands does
    // nothing.
    window.setTimeout(() => {
      const el = chatTextareaRef.current;
      if (!el) return;
      el.focus();
      const firstBlank = tpl.indexOf('_');
      if (firstBlank >= 0) {
        el.setSelectionRange(firstBlank, firstBlank + 1);
      } else {
        el.setSelectionRange(tpl.length, tpl.length);
      }
    }, 0);
  }

  // Tab key inside the composer jumps to the next "_" placeholder so the
  // engineer can fill blanks left-to-right without reaching for the mouse.
  // Returns true if it consumed the key (caller should preventDefault).
  function jumpToNextBlank(): boolean {
    const el = chatTextareaRef.current;
    if (!el) return false;
    const value = el.value;
    const cursor = el.selectionEnd ?? value.length;
    const nextBlank = value.indexOf('_', cursor);
    if (nextBlank < 0) return false;
    el.setSelectionRange(nextBlank, nextBlank + 1);
    return true;
  }

  function appendMessage(msg: Omit<ChatMessage, 'id' | 'timestamp'>) {
    const full: ChatMessage = {
      id: makeMsgId(),
      timestamp: Date.now(),
      ...msg,
    };
    setMessages((prev) => {
      const next = [...prev, full];
      // Drop the oldest entries when over cap so the persisted blob stays
      // bounded. Cap is generous enough that a normal show is fully kept.
      if (next.length > CHAT_HISTORY_CAP) next.splice(0, next.length - CHAT_HISTORY_CAP);
      return next;
    });
  }

  function clearChatHistory() {
    if (!window.confirm('Clear the agent conversation history? This cannot be undone.')) return;
    setMessages([]);
  }

  // Persist transcript to localStorage on every change. Cheap (a few KB at
  // most) and avoids a subtle dropped-history bug on reload.
  useEffect(() => {
    try {
      localStorage.setItem(CHAT_STORAGE_KEY, JSON.stringify(messages));
    } catch {
      // localStorage can throw in private mode or when over quota; the chat
      // still works in-session, just won't survive a reload.
    }
  }, [messages]);

  // Persist open/closed state so the panel doesn't snap closed every reload.
  useEffect(() => {
    try {
      localStorage.setItem('mixme.agentChat.open', chatOpen ? '1' : '0');
    } catch {}
  }, [chatOpen]);

  // Auto-scroll to the latest message whenever the list grows or the panel
  // opens — engineers expect the freshest entry at the bottom of the view.
  useEffect(() => {
    if (!chatOpen) return;
    const el = messagesScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [messages, chatOpen]);

  const scene = useStore((s) => s.current);
  const library = useStore((s) => s.library);
  const cueList = useStore((s) => s.cueList);
  const applyAgentPlan = useStore((s) => s.applyAgentPlan);
  const setView = useStore((s) => s.setView);

  // Cmd/Ctrl+J → open the chat panel and focus the textarea. We deliberately
  // don't preventDefault when the user is already in another input field;
  // the global shortcut is enough. OPEN_AGENT_EVENT is the programmatic
  // twin (dispatched by the Getting Started guide) — same open+focus path.
  useEffect(() => {
    function isEditable(target: EventTarget | null): boolean {
      if (!(target instanceof HTMLElement)) return false;
      if (target.isContentEditable) return true;
      const tag = target.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    }
    function openAndFocus() {
      setChatOpen(true);
      // Defer focus to next tick so the textarea has mounted after the
      // open-state flip.
      window.setTimeout(() => {
        chatTextareaRef.current?.focus();
      }, 0);
    }
    function onKey(e: KeyboardEvent) {
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'j' && !isEditable(e.target)) {
        e.preventDefault();
        openAndFocus();
      }
    }
    window.addEventListener('keydown', onKey);
    window.addEventListener(OPEN_AGENT_EVENT, openAndFocus);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener(OPEN_AGENT_EVENT, openAndFocus);
    };
  }, []);

  // Close the compose popup on Esc or outside-click. Submit / Apply also
  // close it via their own paths so we don't have to special-case here.
  useEffect(() => {
    if (!expanded) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        setExpanded(false);
      }
    }
    function onClick(e: MouseEvent) {
      const t = e.target as HTMLElement | null;
      if (
        t?.closest('[data-agent-compose]') ||
        t?.closest('[data-agent-bar-row]')
      ) {
        return;
      }
      setExpanded(false);
    }
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onClick);
    };
  }, [expanded]);

  // Autofocus the textarea when the popup opens so typing doesn't skip a
  // beat. Move the cursor to the end so a partially-typed prompt isn't
  // selected (which would clobber the input on the next keystroke).
  useEffect(() => {
    if (expanded && textareaRef.current) {
      const el = textareaRef.current;
      el.focus();
      const len = el.value.length;
      el.setSelectionRange(len, len);
    }
  }, [expanded]);

  // Auto-dismiss the success toast after a couple seconds.
  useEffect(() => {
    if (!state.toast) return;
    const id = window.setTimeout(() => {
      setState((s) => ({ ...s, toast: undefined }));
    }, 3000);
    return () => window.clearTimeout(id);
  }, [state.toast]);

  async function submit() {
    const text = prompt.trim();
    if (!text || state.status === 'thinking') return;
    // Close the compose popup before kicking off the request so the preview
    // modal isn't covering the textarea on success.
    setExpanded(false);
    appendMessage({ role: 'user', text });
    setPrompt('');
    setState({ status: 'thinking' });
    const outcome: PlanOutcome = await planAgentRequest({
      prompt: text,
      scene,
      library,
      cueList,
    });
    if (!outcome.ok) {
      setState({
        status: 'error',
        error: outcome.error,
        errorHint: outcome.hint,
      });
      appendMessage({
        role: 'agent',
        text: outcome.error,
        subline: 'Not understood',
        tone: 'error',
      });
      // If the planner returned a hint with example phrasings, drop it as
      // a separate info message so the engineer can scan the suggestions
      // without the error wall reading as the agent's only response.
      if (outcome.hint) {
        appendMessage({
          role: 'agent',
          text: outcome.hint,
          subline: 'Try these',
          tone: 'info',
        });
      }
      return;
    }
    setState({ status: 'preview', plan: outcome.plan });
  }

  function cancelPreview() {
    if (state.plan) {
      const stepCount = state.plan.steps.length;
      appendMessage({
        role: 'agent',
        text: `Plan cancelled — ${stepCount} step${stepCount === 1 ? '' : 's'} discarded without applying.`,
        subline: 'Cancelled',
        tone: 'info',
      });
    }
    setState({ status: 'idle' });
  }

  function openSkills() {
    setSkills(loadSkills());
    setSkillsOpen(true);
  }
  function closeSkills() {
    setSkillsOpen(false);
  }
  function pickSkill(s: AgentSkill) {
    setSkillsOpen(false);
    if (hasVariables(s.prompt)) {
      // Defer dropping the prompt into the input until the engineer fills
      // the placeholders — the substituted result lands in `prompt` via
      // applyVarSubstitution() below.
      setVarSkill(s);
      return;
    }
    setPrompt(s.prompt);
    chatTextareaRef.current?.focus();
  }
  function applyVarSubstitution(values: Record<string, string>) {
    if (!varSkill) return;
    const filled = substituteVariables(varSkill.prompt, values);
    setPrompt(filled);
    setVarSkill(null);
    // Open the compose popup so the engineer can review / tweak the
    // substituted prompt before submitting. Most skill prompts are
    // multi-clause, and a quick eyeball-confirm is reassuring after
    // a multi-field fill-in.
    setExpanded(true);
    chatTextareaRef.current?.focus();
  }
  function cancelVarSubstitution() {
    setVarSkill(null);
  }
  function saveCurrentAsSkill() {
    const text = prompt.trim();
    if (!text) return;
    const label = window.prompt('Name this skill:', text.slice(0, 40));
    if (!label) return;
    addSkill(label, text);
    setSkills(loadSkills());
  }
  function removeSkill(id: string) {
    deleteSkill(id);
    setSkills(loadSkills());
  }
  function dupSkill(id: string) {
    duplicateSkill(id);
    setSkills(loadSkills());
  }
  function nudgeSkill(id: string, direction: -1 | 1) {
    moveSkill(id, direction);
    setSkills(loadSkills());
  }
  // The skill-editor modal lives at the AgentBar level so we can open it
  // from the SkillsMenu and dismiss it without unmounting the menu (the
  // menu's own outside-click handler ignores nodes inside the modal).
  const [editingSkill, setEditingSkill] = useState<AgentSkill | null>(null);
  function openSkillEditor(s: AgentSkill) {
    setSkillsOpen(false);
    setEditingSkill(s);
  }
  function commitSkillEdit(label: string, prompt: string) {
    if (!editingSkill) return;
    editSkill(editingSkill.id, label, prompt);
    setSkills(loadSkills());
    setEditingSkill(null);
  }
  function cancelSkillEdit() {
    setEditingSkill(null);
  }
  // Bundle export — write the current skill list to a JSON file via a Blob
  // download. Mirrors the snippet exporter's user gesture flow.
  function exportSkillBundle() {
    const text = formatSkillBundle(loadSkills());
    const blob = new Blob([text], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = skillBundleFilename();
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    setState((s) => ({ ...s, toast: 'Skills exported.' }));
  }
  // Bundle import — open a hidden file input, read the chosen JSON, parse
  // it, and merge against the existing list. We surface the count via the
  // existing toast slot rather than a modal because the merge is fully
  // additive (collisions are skipped, never overwriting), so there's
  // nothing for the operator to confirm post-hoc.
  const importInputRef = useRef<HTMLInputElement>(null);
  function triggerImportSkills() {
    importInputRef.current?.click();
  }
  async function onImportSkillsFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-importing the same file later
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseSkillBundle(text);
      if ('error' in parsed) {
        setState((s) => ({ ...s, toast: `Import failed: ${parsed.error}` }));
        return;
      }
      const existing = loadSkills();
      const merged = mergeSkills(existing, parsed.bundle.skills);
      overwriteSkills(merged.merged);
      setSkills(loadSkills());
      const skipNote = merged.skipped > 0
        ? ` · skipped ${merged.skipped} duplicate${merged.skipped === 1 ? '' : 's'}`
        : '';
      setState((s) => ({
        ...s,
        toast: `Imported ${merged.added} skill${merged.added === 1 ? '' : 's'}${skipNote}.`,
      }));
    } catch (err) {
      setState((s) => ({ ...s, toast: `Import failed: ${(err as Error).message}` }));
    }
  }

  function apply() {
    if (state.status !== 'preview' || !state.plan) return;
    const plan = state.plan;
    const result = applyAgentPlan(plan.steps);
    const errCount = result.errors.length;
    const note =
      errCount === 0
        ? `Applied ${result.applied} step${result.applied === 1 ? '' : 's'}.`
        : `Applied ${result.applied}. Skipped ${errCount} step${errCount === 1 ? '' : 's'} with errors.`;
    const planSourceLabel =
      plan.source === 'llm-native'
        ? `Native model${plan.modelUsed ? ` · ${plan.modelUsed}` : ''}`
        : plan.source === 'llm-local'
          ? `Local model${plan.modelUsed ? ` · ${plan.modelUsed}` : ''}`
          : 'Local rules';
    appendMessage({
      role: 'agent',
      text: note,
      subline: planSourceLabel,
      tone: errCount === 0 ? 'success' : 'info',
    });
    setState({ status: 'idle', toast: note });
    setPrompt('');
  }

  // ----------------------------------------------------------------------
  // Source badge — tells the user where the plan came from. Kept as a
  // function (rather than inlined) so a future "skill ran" / "macro
  // recorded" source can carry its own colour without touching callers.
  // ----------------------------------------------------------------------
  function sourceBadge(plan: AgentPlan) {
    // Three source-kind colourings: native LLM (emerald — distinguishes
    // the new v1.60 path so the operator can confirm at a glance that
    // the faster GBNF-constrained backend planned the request), WebLLM
    // (blue — the legacy v1.10+ in-browser path), and rules (neutral
    // console grey, the always-available deterministic path).
    const isNative = plan.source === 'llm-native';
    const isWebllm = plan.source === 'llm-local';
    const isLlm = isNative || isWebllm;
    const label = isNative ? 'Native model' : isWebllm ? 'Local model' : 'Local rules';
    const className =
      'text-[10px] px-2 py-0.5 rounded uppercase tracking-widest ' +
      (isNative
        ? 'bg-emerald-900/40 text-emerald-200'
        : isWebllm
          ? 'bg-blue-900/40 text-blue-200'
          : 'bg-console-700 text-console-200');
    return (
      <span
        className={className}
        title={isLlm && plan.modelUsed ? `Generated by ${plan.modelUsed}` : undefined}
      >
        {label}
      </span>
    );
  }

  // Auto-grow the chat textarea up to a reasonable cap as the engineer
  // types, so multi-clause prompts read clearly without scrolling within
  // the field. Capped at 6 lines; beyond that the field scrolls.
  function autosizeChatTextarea(el: HTMLTextAreaElement | null) {
    if (!el) return;
    el.style.height = 'auto';
    const max = 6 * 18 + 12; // ~6 lines at 18px line-height + padding
    el.style.height = Math.min(el.scrollHeight, max) + 'px';
  }
  useEffect(() => {
    autosizeChatTextarea(chatTextareaRef.current);
  }, [prompt, chatOpen]);

  // Pretty-print a chat timestamp as HH:MM (24h, locale-free) for the
  // small subscript line under each message bubble.
  function fmtChatTime(ms: number): string {
    const d = new Date(ms);
    return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
  }

  const unreadHint = !chatOpen && messages.length > 0 && messages[messages.length - 1].role === 'agent';

  return (
    <>
      {/* Floating messenger anchored to the bottom-LEFT corner. Replaces the
          old full-width banner — banner ate vertical space the operator
          wanted for the console surface. We use inline `position: fixed`
          rather than Tailwind classes so a stale Tailwind cache during dev
          can't accidentally drop the positioning and let the panel land
          inline. The pill collapses to a small launcher; clicking it opens
          a 400×560 chat panel that slides up from the same corner. */}
      <div
        data-agent-bar-row
        style={{
          position: 'fixed',
          bottom: 16,
          left: 16,
          zIndex: 50,
          // Pointer-events: 'none' on the wrapper would block click; instead
          // we keep auto here and let the inner content receive events.
        }}
      >
        {chatOpen ? (
          <div
            className="flex flex-col"
            style={{
              width: 400,
              height: 560,
              maxHeight: 'min(560px, calc(100vh - 120px))',
              background:
                'linear-gradient(180deg, rgba(15,17,22,0.97) 0%, rgba(10,12,16,0.97) 100%)',
              border: '1px solid #2a3445',
              borderRadius: 12,
              boxShadow:
                '0 12px 32px rgba(0,0,0,0.55), 0 2px 8px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.04)',
              backdropFilter: 'blur(8px)',
              WebkitBackdropFilter: 'blur(8px)',
              overflow: 'hidden',
              animation: 'agent-slide-up 220ms cubic-bezier(0.2, 0.9, 0.3, 1)',
            }}
          >
            {/* Header — accent stripe + title + status pill + actions. */}
            <div
              className="flex items-center justify-between px-3.5 py-2.5"
              style={{
                borderBottom: '1px solid #1f2734',
                background:
                  'linear-gradient(180deg, rgba(59,130,246,0.10) 0%, transparent 100%)',
              }}
            >
              <div className="flex items-center gap-2.5">
                <div
                  className="flex items-center justify-center"
                  style={{
                    width: 26,
                    height: 26,
                    borderRadius: 7,
                    background:
                      'linear-gradient(135deg, rgba(59,130,246,0.25) 0%, rgba(59,130,246,0.08) 100%)',
                    border: '1px solid rgba(59,130,246,0.4)',
                    color: '#60a5fa',
                    fontSize: 14,
                    lineHeight: 1,
                  }}
                >
                  ⚡
                </div>
                <div className="flex flex-col leading-tight">
                  <span className="text-[13px] font-semibold text-console-100">Agent</span>
                  <span className="text-[9.5px] uppercase tracking-widest text-console-500">
                    {state.status === 'thinking'
                      ? 'thinking…'
                      : state.status === 'preview'
                        ? 'reviewing plan'
                        : messages.length === 0
                          ? 'ready'
                          : `${messages.length} message${messages.length === 1 ? '' : 's'}`}
                  </span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {/* Tiny LLM-state pill — green when the local model is loaded
                    and ready to backstop the rules engine; pulses amber while
                    loading; hidden when idle so the chrome stays clean for
                    rules-only operators. */}
                {(llmStatus === 'ready' || llmStatus === 'loading') && (
                  <div
                    className="flex items-center gap-1"
                    title={
                      llmStatus === 'ready'
                        ? `Local model ready · ${llmModelId ?? ''}`
                        : 'Loading local model…'
                    }
                  >
                    <span
                      style={{
                        width: 6,
                        height: 6,
                        borderRadius: 999,
                        background: llmStatus === 'ready' ? '#10b981' : '#f59e0b',
                        boxShadow:
                          llmStatus === 'ready'
                            ? '0 0 4px #10b981'
                            : '0 0 4px #f59e0b',
                      }}
                    />
                    <span className="text-[9.5px] uppercase tracking-widest text-console-500">
                      {llmStatus === 'ready' ? 'LLM' : 'LLM…'}
                    </span>
                  </div>
                )}
                <div className="flex items-center gap-0.5">
                <button
                  onClick={() => setReferenceOpen((o) => !o)}
                  className={
                    'px-2 py-1 text-[10px] uppercase tracking-wider rounded transition-colors ' +
                    (referenceOpen
                      ? 'text-accent-blue bg-console-800'
                      : 'text-console-400 hover:text-console-200')
                  }
                  title="Show every command the agent recognises"
                  type="button"
                >
                  Help
                </button>
                {messages.length > 0 && (
                  <button
                    onClick={clearChatHistory}
                    className="px-2 py-1 text-[10px] uppercase tracking-wider text-console-400 hover:text-accent-red rounded transition-colors"
                    title="Clear conversation history"
                    type="button"
                  >
                    Clear
                  </button>
                )}
                <button
                  onClick={() => setChatOpen(false)}
                  className="flex items-center justify-center text-console-400 hover:text-console-100 hover:bg-console-800 rounded transition-colors"
                  title="Close (⌘J to reopen)"
                  type="button"
                  style={{ width: 24, height: 24, fontSize: 18, lineHeight: 1 }}
                >
                  ×
                </button>
                </div>
              </div>
            </div>

            {/* Reference drawer — overlays the messages area when toggled
                from the header's "Help" button. Lists every command
                category with two examples each; clicking an example fills
                the composer (same code path the autocomplete uses). */}
            {referenceOpen && (
              <div
                className="flex-1 overflow-y-auto px-3 py-3 space-y-3"
                style={{ scrollBehavior: 'smooth' }}
              >
                <div className="text-[11px] text-console-400 leading-relaxed pb-2 border-b border-console-800">
                  Click any example to fill the composer. Underscores (
                  <span className="font-mono text-console-200">_</span>
                  ) are blanks — press <span className="font-mono text-console-200">Tab</span> to jump between them.
                </div>
                {catalogByCategory().map(({ category, entries }) => (
                  <div key={category}>
                    <div className="text-[10px] uppercase tracking-widest text-accent-blue font-semibold mb-1.5">
                      {category}
                    </div>
                    <div className="space-y-1.5">
                      {entries.map((entry) => (
                        <button
                          key={entry.template + entry.example}
                          onClick={() => {
                            fillFromCatalog(entry);
                            setReferenceOpen(false);
                          }}
                          type="button"
                          className="w-full text-left rounded transition-colors"
                          style={{
                            background: '#0c0e13',
                            border: '1px solid #1f2734',
                            padding: '6px 9px',
                            cursor: 'pointer',
                          }}
                          onMouseEnter={(e) => {
                            (e.currentTarget as HTMLElement).style.background = 'rgba(59,130,246,0.10)';
                            (e.currentTarget as HTMLElement).style.borderColor = 'rgba(59,130,246,0.40)';
                          }}
                          onMouseLeave={(e) => {
                            (e.currentTarget as HTMLElement).style.background = '#0c0e13';
                            (e.currentTarget as HTMLElement).style.borderColor = '#1f2734';
                          }}
                        >
                          <div className="text-[12px] font-mono text-console-100">{entry.template}</div>
                          <div className="text-[10.5px] text-console-500 mt-0.5">
                            <span className="text-console-400">e.g.</span> {entry.example}
                          </div>
                          <div className="text-[10px] text-console-600 mt-0.5">{entry.description}</div>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Messages — hidden while the reference drawer is open. */}
            {!referenceOpen && (
            <div
              ref={messagesScrollRef}
              className="flex-1 overflow-y-auto px-3 py-3 space-y-2.5"
              style={{ scrollBehavior: 'smooth' }}
            >
              {messages.length === 0 ? (
                <div className="h-full flex items-center justify-center text-center px-4">
                  <div className="space-y-2.5 max-w-[280px]">
                    <div
                      className="mx-auto flex items-center justify-center"
                      style={{
                        width: 44,
                        height: 44,
                        borderRadius: 12,
                        background:
                          'linear-gradient(135deg, rgba(59,130,246,0.18) 0%, rgba(59,130,246,0.04) 100%)',
                        border: '1px solid rgba(59,130,246,0.3)',
                        color: '#60a5fa',
                        fontSize: 22,
                      }}
                    >
                      ⚡
                    </div>
                    <div className="text-[13px] text-console-200 font-semibold">
                      Talk to the agent
                    </div>
                    <div className="text-[11px] text-console-500 leading-relaxed">
                      Describe what you want and review a preview before it lands on your scene.
                    </div>
                    <div className="text-[10px] text-console-600 space-y-1 pt-1">
                      <div className="font-mono">"color drums red"</div>
                      <div className="font-mono">"boost the lows on bass"</div>
                      <div className="font-mono">"compress the kick at 4:1"</div>
                    </div>
                    <div className="text-[10px] text-console-600 pt-1">
                      Press{' '}
                      <span className="px-1 py-0.5 bg-console-800 rounded font-mono text-console-400">
                        ⌘J
                      </span>{' '}
                      to focus from anywhere.
                    </div>
                    {/* Local-model opt-in CTA. Only shown when WebGPU is
                        available AND the model isn't already loaded. The
                        rules engine handles the common cases instantly;
                        the local model is for the long tail of fuzzy
                        intent that the deterministic phrasebook misses. */}
                    {isWebGpuAvailable() && llmStatus !== 'ready' && llmStatus !== 'loading' && (
                      <div className="pt-3 border-t border-console-800 mt-3">
                        <div className="text-[10px] text-console-500 leading-relaxed mb-2">
                          For prompts the rules engine doesn't catch, you can load an on-device language model. ~{AVAILABLE_MODELS.find((m) => m.id === loadLocalAgentSettings().modelId)?.sizeGb ?? 1.7} GB download, runs offline after that.
                        </div>
                        <button
                          onClick={loadModelFromChat}
                          className="px-2.5 py-1 text-[11px] uppercase tracking-wider rounded font-semibold transition-colors"
                          style={{
                            background: 'linear-gradient(180deg, #3b82f6 0%, #2563eb 100%)',
                            color: '#fff',
                            border: '1px solid #2563eb',
                          }}
                          type="button"
                        >
                          Load local model
                        </button>
                      </div>
                    )}
                    {llmStatus === 'ready' && llmModelId && (
                      <div className="pt-3 border-t border-console-800 mt-3 text-[10px] text-emerald-300/80 leading-relaxed">
                        Local model loaded ·{' '}
                        <span className="font-mono">{llmModelId}</span>
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                messages.map((m) => (
                  <div
                    key={m.id}
                    className={'flex ' + (m.role === 'user' ? 'justify-end' : 'justify-start')}
                  >
                    <div
                      className={'flex flex-col ' + (m.role === 'user' ? 'items-end' : 'items-start')}
                      style={{ maxWidth: '85%' }}
                    >
                      <div
                        className="text-[12.5px] leading-relaxed whitespace-pre-wrap break-words"
                        style={{
                          padding: '7px 11px',
                          borderRadius: 12,
                          borderTopLeftRadius: m.role === 'user' ? 12 : 4,
                          borderTopRightRadius: m.role === 'user' ? 4 : 12,
                          ...(m.role === 'user'
                            ? {
                                background:
                                  'linear-gradient(180deg, #3b82f6 0%, #2563eb 100%)',
                                color: '#ffffff',
                                boxShadow: '0 1px 2px rgba(0,0,0,0.3)',
                              }
                            : m.tone === 'error'
                              ? {
                                  background: 'rgba(220,38,38,0.15)',
                                  color: '#fecaca',
                                  border: '1px solid rgba(220,38,38,0.35)',
                                }
                              : m.tone === 'success'
                                ? {
                                    background: 'rgba(16,185,129,0.10)',
                                    color: '#a7f3d0',
                                    border: '1px solid rgba(16,185,129,0.30)',
                                  }
                                : {
                                    background: '#11151c',
                                    color: '#e2e6ef',
                                    border: '1px solid #1f2734',
                                  }),
                        }}
                      >
                        {m.text}
                      </div>
                      <div className="text-[9px] uppercase tracking-widest text-console-600 mt-1 px-1 flex items-center gap-1.5">
                        {m.subline && (
                          <span className="text-console-500 font-medium">{m.subline}</span>
                        )}
                        <span>{fmtChatTime(m.timestamp)}</span>
                      </div>
                    </div>
                  </div>
                ))
              )}
              {state.status === 'thinking' && (
                <div className="flex justify-start">
                  <div
                    className="flex items-center gap-1.5"
                    style={{
                      padding: '8px 12px',
                      borderRadius: 12,
                      borderTopLeftRadius: 4,
                      background: '#11151c',
                      border: '1px solid #1f2734',
                    }}
                  >
                    <span className="agent-typing-dot" />
                    <span className="agent-typing-dot" style={{ animationDelay: '0.15s' }} />
                    <span className="agent-typing-dot" style={{ animationDelay: '0.30s' }} />
                  </div>
                </div>
              )}
            </div>
            )}

            {/* Local-model load progress strip — surfaces ABOVE the composer
                while the model is downloading + compiling. Stays out of
                the way once the model is ready. */}
            {llmStatus === 'loading' && (
              <div
                style={{
                  borderTop: '1px solid #1f2734',
                  padding: '8px 12px',
                  background: 'rgba(59,130,246,0.08)',
                }}
              >
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] uppercase tracking-widest text-blue-300 font-semibold">
                    Loading local model
                  </span>
                  <span className="text-[10px] font-mono text-blue-300/80">
                    {llmProgress
                      ? `${Math.round((llmProgress.progress ?? 0) * 100)}%`
                      : '…'}
                  </span>
                </div>
                <div
                  className="h-1 rounded overflow-hidden"
                  style={{ background: 'rgba(59,130,246,0.18)' }}
                >
                  <div
                    className="h-full transition-all"
                    style={{
                      width: `${Math.min(100, Math.max(0, (llmProgress?.progress ?? 0) * 100))}%`,
                      background: 'linear-gradient(90deg, #3b82f6 0%, #60a5fa 100%)',
                    }}
                  />
                </div>
                {llmProgress?.text && (
                  <div className="text-[10px] text-blue-200/70 font-mono truncate mt-1">
                    {llmProgress.text}
                  </div>
                )}
              </div>
            )}

            {/* Composer */}
            <div
              style={{
                borderTop: '1px solid #1f2734',
                padding: '10px 10px 10px 10px',
                background: 'rgba(10,12,16,0.55)',
                position: 'relative',
              }}
            >
              {/* Autocomplete dropdown — anchored above the composer so the
                  list flows upward into the messages area, the way every
                  modern chat smart-bar (Slack, Discord, VS Code) handles
                  command suggestions. */}
              {autocompleteOpen && autocompleteEntries.length > 0 && (
                <div
                  style={{
                    position: 'absolute',
                    bottom: 'calc(100% + 4px)',
                    left: 8,
                    right: 8,
                    background: 'rgba(10,12,16,0.98)',
                    border: '1px solid #2a3445',
                    borderRadius: 10,
                    boxShadow: '0 -8px 24px rgba(0,0,0,0.55)',
                    overflow: 'hidden',
                    zIndex: 10,
                    maxHeight: 280,
                  }}
                  onMouseDown={(e) => {
                    // Prevent textarea blur on click — otherwise the dropdown
                    // closes the moment you try to pick an item.
                    e.preventDefault();
                  }}
                >
                  <div
                    className="px-3 py-1.5 text-[9px] uppercase tracking-widest text-console-500"
                    style={{ borderBottom: '1px solid #1f2734' }}
                  >
                    {prompt.trim()
                      ? `${autocompleteEntries.length} match${autocompleteEntries.length === 1 ? '' : 'es'}`
                      : 'Suggestions · ↑↓ select · Enter pick'}
                  </div>
                  <div style={{ maxHeight: 240, overflowY: 'auto' }}>
                    {autocompleteEntries.map((entry, i) => {
                      const active = i === autocompleteIdx;
                      return (
                        <button
                          key={entry.template + entry.example}
                          onClick={() => fillFromCatalog(entry)}
                          onMouseEnter={() => setAutocompleteIdx(i)}
                          type="button"
                          className="w-full text-left px-3 py-1.5 transition-colors"
                          style={{
                            background: active ? 'rgba(59,130,246,0.18)' : 'transparent',
                            borderLeft: active
                              ? '2px solid #3b82f6'
                              : '2px solid transparent',
                            cursor: 'pointer',
                          }}
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className="text-[10px] uppercase tracking-widest"
                              style={{ color: active ? '#93c5fd' : '#5a6577', minWidth: 70 }}
                            >
                              {entry.category}
                            </span>
                            <span className="text-[12px] font-mono text-console-100">
                              {entry.template}
                            </span>
                          </div>
                          <div className="text-[10.5px] text-console-500 mt-0.5 ml-[78px] truncate">
                            {entry.example}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div
                className="flex items-end gap-1.5"
                style={{
                  background: '#0c0e13',
                  border: '1px solid #1f2734',
                  borderRadius: 10,
                  padding: 6,
                }}
              >
                <textarea
                  ref={chatTextareaRef}
                  value={prompt}
                  onChange={(e) => {
                    setPrompt(e.target.value);
                    setAutocompleteIdx(0);
                    setAutocompleteOpen(true);
                  }}
                  onFocus={() => setAutocompleteOpen(true)}
                  onBlur={() => {
                    // Defer the close so a click on a dropdown entry has
                    // a chance to fire fillFromCatalog before the dropdown
                    // unmounts.
                    window.setTimeout(() => setAutocompleteOpen(false), 120);
                  }}
                  onKeyDown={(e) => {
                    // Autocomplete navigation: arrow keys cycle, Tab fills,
                    // Esc closes. Enter sends as before unless the dropdown
                    // is open AND has a focused item, in which case the
                    // first Enter picks the entry (Enter again sends).
                    const visible = autocompleteOpen && autocompleteEntries.length > 0;
                    if (visible && e.key === 'ArrowDown') {
                      e.preventDefault();
                      setAutocompleteIdx((i) => (i + 1) % autocompleteEntries.length);
                      return;
                    }
                    if (visible && e.key === 'ArrowUp') {
                      e.preventDefault();
                      setAutocompleteIdx((i) => (i - 1 + autocompleteEntries.length) % autocompleteEntries.length);
                      return;
                    }
                    if (e.key === 'Escape') {
                      e.preventDefault();
                      setAutocompleteOpen(false);
                      return;
                    }
                    if (e.key === 'Tab') {
                      // Prefer jumping to the next blank in the current
                      // value; if there is none, treat Tab as "accept the
                      // top suggestion" so the keyboard flow feels natural.
                      if (jumpToNextBlank()) {
                        e.preventDefault();
                        return;
                      }
                      if (visible) {
                        e.preventDefault();
                        fillFromCatalog(autocompleteEntries[autocompleteIdx]);
                        return;
                      }
                    }
                    if (e.key === 'Enter' && !e.shiftKey) {
                      e.preventDefault();
                      // If the dropdown is open AND the input still contains
                      // a literal `_` blank, treat Enter as "pick suggestion"
                      // rather than submit (the prompt isn't ready to send
                      // yet — there are blanks to fill). Otherwise Enter
                      // submits as expected.
                      if (visible && prompt.includes('_')) {
                        fillFromCatalog(autocompleteEntries[autocompleteIdx]);
                        return;
                      }
                      submit();
                    }
                  }}
                  disabled={state.status === 'thinking'}
                  rows={1}
                  placeholder='Message the agent…  (Tab to fill blanks)'
                  className="flex-1 resize-none bg-transparent border-none outline-none text-[13px] text-console-100 placeholder:text-console-500 disabled:opacity-60"
                  style={{ lineHeight: '18px', padding: '4px 6px', minHeight: 26 }}
                />
                <button
                  onClick={submit}
                  disabled={!prompt.trim() || state.status === 'thinking'}
                  className="flex items-center justify-center disabled:opacity-30 disabled:cursor-not-allowed transition-all"
                  style={{
                    width: 32,
                    height: 32,
                    borderRadius: 8,
                    background:
                      prompt.trim() && state.status !== 'thinking'
                        ? 'linear-gradient(180deg, #3b82f6 0%, #2563eb 100%)'
                        : '#1a2030',
                    color: '#ffffff',
                    border:
                      prompt.trim() && state.status !== 'thinking'
                        ? '1px solid #2563eb'
                        : '1px solid #1f2734',
                  }}
                  title="Send (Enter)"
                  type="button"
                >
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M5 12h14M13 6l6 6-6 6" />
                  </svg>
                </button>
              </div>
              <div className="flex items-center justify-between mt-1.5 px-0.5">
                <div className="relative">
                  <button
                    data-skills-trigger
                    onClick={openSkills}
                    className="px-2 py-0.5 text-[10px] uppercase tracking-wider text-console-400 hover:text-console-200 transition-colors"
                    title="Saved prompts — load or save the current one"
                    type="button"
                  >
                    Skills ▾
                  </button>
                  {skillsOpen && (
                    <SkillsMenu
                      skills={skills}
                      currentPrompt={prompt.trim()}
                      onPick={pickSkill}
                      onSave={saveCurrentAsSkill}
                      onDelete={removeSkill}
                      onDuplicate={dupSkill}
                      onMove={nudgeSkill}
                      onEdit={openSkillEditor}
                      onExport={exportSkillBundle}
                      onImport={triggerImportSkills}
                      onClose={closeSkills}
                    />
                  )}
                  <input
                    ref={importInputRef}
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={onImportSkillsFile}
                  />
                </div>
                <span className="text-[9px] uppercase tracking-widest text-console-600">
                  Enter to send · Shift+Enter newline
                </span>
              </div>
            </div>
          </div>
        ) : (
          <button
            onClick={() => setChatOpen(true)}
            className="flex items-center gap-2 transition-all"
            style={{
              padding: '10px 16px 10px 14px',
              borderRadius: 999,
              background: unreadHint
                ? 'linear-gradient(180deg, #3b82f6 0%, #2563eb 100%)'
                : 'linear-gradient(180deg, rgba(20,23,29,0.95) 0%, rgba(12,14,19,0.95) 100%)',
              border: unreadHint ? '1px solid #2563eb' : '1px solid #2a3445',
              color: unreadHint ? '#ffffff' : '#e2e6ef',
              boxShadow: unreadHint
                ? '0 4px 14px rgba(59,130,246,0.45), 0 1px 3px rgba(0,0,0,0.4)'
                : '0 4px 14px rgba(0,0,0,0.45), 0 1px 3px rgba(0,0,0,0.3)',
              backdropFilter: 'blur(6px)',
              WebkitBackdropFilter: 'blur(6px)',
              cursor: 'pointer',
            }}
            title="Open agent chat (⌘J)"
            type="button"
          >
            <span style={{ fontSize: 15, lineHeight: 1, color: unreadHint ? '#ffffff' : '#60a5fa' }}>
              ⚡
            </span>
            <span className="text-[12px] uppercase tracking-wider font-semibold">Agent</span>
            {messages.length > 0 && (
              <span
                className="text-[10px] font-mono"
                style={{
                  padding: '1px 6px',
                  borderRadius: 999,
                  background: unreadHint ? 'rgba(255,255,255,0.22)' : 'rgba(96,165,250,0.18)',
                  color: unreadHint ? '#ffffff' : '#93c5fd',
                  fontWeight: 600,
                }}
              >
                {messages.length}
              </span>
            )}
          </button>
        )}
      </div>

      {state.status === 'preview' && state.plan && (
        <PreviewModal
          plan={state.plan}
          onCancel={cancelPreview}
          onApply={apply}
          sourceBadge={sourceBadge}
        />
      )}

      {varSkill && (
        <VariableFillModal
          skill={varSkill}
          onApply={applyVarSubstitution}
          onCancel={cancelVarSubstitution}
        />
      )}

      {editingSkill && (
        <SkillEditorModal
          skill={editingSkill}
          onSave={commitSkillEdit}
          onCancel={cancelSkillEdit}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------------------
// Preview modal — diff-style list of every step the agent wants to take.
// ---------------------------------------------------------------------------

interface PreviewProps {
  plan: AgentPlan;
  onCancel: () => void;
  onApply: () => void;
  sourceBadge: (plan: AgentPlan) => React.ReactNode;
}

function PreviewModal({ plan, onCancel, onApply, sourceBadge }: PreviewProps) {
  // Esc dismisses; Cmd/Ctrl+Enter applies — same convention as the rest of
  // the app's modals (FidelityModal, ShowSummaryModal).
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        onApply();
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel, onApply]);

  const stepCount = plan.steps.length;
  const errCount = plan.steps.filter((s) => s.summary.includes('⚠')).length;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      onClick={onCancel}
    >
      <div
        className="bg-console-900 border border-console-700 rounded-lg shadow-2xl w-full max-w-2xl max-h-[80vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-console-700">
          <div className="text-base font-bold text-console-100">Agent plan</div>
          {sourceBadge(plan)}
          <div className="ml-auto text-[11px] text-console-400">
            {stepCount} step{stepCount === 1 ? '' : 's'}
            {errCount > 0 && (
              <span className="ml-2 text-amber-300">{errCount} warning{errCount === 1 ? '' : 's'}</span>
            )}
          </div>
        </div>

        {plan.note && (
          <div className="px-4 py-2 text-xs text-console-300 border-b border-console-800 bg-console-950/60 italic">
            {plan.note}
          </div>
        )}

        <div className="flex-1 overflow-y-auto px-4 py-2 space-y-1">
          {plan.steps.length === 0 && (
            <div className="text-xs text-console-400 py-4 text-center">
              The plan is empty.
            </div>
          )}
          {plan.steps.map((step, i) => {
            const warn = step.summary.includes('⚠');
            return (
              <div
                key={i}
                className={
                  'flex items-start gap-3 text-xs font-mono py-1 px-2 rounded ' +
                  (warn ? 'bg-amber-900/20 text-amber-200' : 'text-console-200 hover:bg-console-800')
                }
              >
                <span className="text-console-500 w-8 text-right tabular-nums shrink-0">
                  {String(i + 1).padStart(3, ' ')}.
                </span>
                <span className="flex-1 break-words">{step.summary}</span>
              </div>
            );
          })}
        </div>

        <div className="flex items-center gap-2 px-4 py-3 border-t border-console-700">
          <div className="text-[10px] text-console-500 uppercase tracking-widest">
            One undo step • ⌘↵ apply • Esc cancel
          </div>
          <div className="ml-auto flex gap-2">
            <button
              onClick={onCancel}
              className="px-3 py-1.5 text-xs uppercase tracking-wider bg-console-800 hover:bg-console-700 border border-console-600 rounded"
            >
              Cancel
            </button>
            <button
              onClick={onApply}
              disabled={stepCount === 0}
              className="px-3 py-1.5 text-xs uppercase tracking-wider bg-accent-blue hover:bg-blue-500 disabled:opacity-40 text-white rounded"
            >
              Apply
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Skills menu — lightweight popover with the saved-prompt list.
// ---------------------------------------------------------------------------

interface SkillsMenuProps {
  skills: AgentSkill[];
  /** The text currently in the agent input — enables/disables "Save current". */
  currentPrompt: string;
  onPick: (s: AgentSkill) => void;
  onSave: () => void;
  onDelete: (id: string) => void;
  onDuplicate: (id: string) => void;
  onEdit: (s: AgentSkill) => void;
  onMove: (id: string, direction: -1 | 1) => void;
  onExport: () => void;
  onImport: () => void;
  onClose: () => void;
}

function SkillsMenu({
  skills,
  currentPrompt,
  onPick,
  onSave,
  onDelete,
  onDuplicate,
  onEdit,
  onMove,
  onExport,
  onImport,
  onClose,
}: SkillsMenuProps) {
  // Close on outside click + Esc. We attach a window-level handler rather
  // than relying on focus-trap so the menu plays nice with the agent
  // input that's still rendered behind it.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    }
    function onClick(e: MouseEvent) {
      const target = e.target as HTMLElement | null;
      if (target?.closest('[data-skills-menu]') || target?.closest('[data-skills-trigger]')) {
        return;
      }
      onClose();
    }
    window.addEventListener('keydown', onKey);
    window.addEventListener('mousedown', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('mousedown', onClick);
    };
  }, [onClose]);

  return (
    <div
      data-skills-menu
      className="absolute right-0 top-full mt-1 w-80 z-40 bg-console-900 border border-console-700 rounded shadow-2xl"
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="px-3 py-2 border-b border-console-700 flex items-center gap-3">
        <span className="text-[10px] uppercase tracking-widest text-console-300 flex-1">
          Saved Skills
        </span>
        <button
          onClick={onSave}
          disabled={!currentPrompt}
          className="text-[10px] uppercase tracking-widest text-accent-blue hover:underline disabled:opacity-40 disabled:cursor-not-allowed disabled:no-underline"
          title="Save the current prompt as a new skill"
        >
          + Save
        </button>
        <button
          onClick={onImport}
          className="text-[10px] uppercase tracking-widest text-console-300 hover:text-console-100 hover:underline"
          title="Import a .json skill bundle (duplicates are skipped)"
        >
          Import
        </button>
        <button
          onClick={onExport}
          disabled={skills.length === 0}
          className="text-[10px] uppercase tracking-widest text-console-300 hover:text-console-100 hover:underline disabled:opacity-40 disabled:cursor-not-allowed disabled:no-underline"
          title="Export every saved skill as a .json bundle"
        >
          Export
        </button>
      </div>
      {skills.length === 0 ? (
        <div className="px-3 py-3 text-xs text-console-400">
          No saved skills yet. Type a prompt and click <em>Save current</em> to start a library.
        </div>
      ) : (
        <ul className="max-h-72 overflow-y-auto">
          {skills.map((s, i) => {
            // Variables-present badge — gives the engineer a heads-up that
            // picking this skill will open the fill-in dialog rather than
            // dropping straight into the input. Cheap to recompute on every
            // render: the menu only opens with a small, hand-curated list.
            const vars = extractVariables(s.prompt);
            const isFirst = i === 0;
            const isLast = i === skills.length - 1;
            return (
              <li
                key={s.id}
                className="flex items-start gap-2 px-3 py-2 hover:bg-console-800 group"
              >
                <button onClick={() => onPick(s)} className="flex-1 text-left min-w-0">
                  <div className="flex items-center gap-2">
                    <div className="text-xs text-console-100 font-semibold truncate">
                      {s.label}
                    </div>
                    {vars.length > 0 && (
                      <span
                        className="text-[9px] px-1.5 py-0.5 rounded uppercase tracking-widest bg-console-700 text-accent-blue"
                        title={`Variables: ${vars.map((v) => '$' + v).join(', ')}`}
                      >
                        {vars.length} var{vars.length === 1 ? '' : 's'}
                      </span>
                    )}
                  </div>
                  <div
                    className="text-[11px] text-console-400 font-mono truncate"
                    title={s.prompt}
                  >
                    {s.prompt}
                  </div>
                </button>
                {/* Per-row affordances. Sit hidden behind opacity until the
                    operator hovers the row — keeps the picker calm when
                    they're scanning, but the buttons are exactly where
                    they expect on hover. Each one stops propagation so the
                    enclosing `pickSkill` hit target doesn't fire. */}
                <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100">
                  <button
                    onClick={(e) => { e.stopPropagation(); onMove(s.id, -1); }}
                    disabled={isFirst}
                    className="text-[10px] text-console-400 hover:text-console-100 px-1 disabled:opacity-30 disabled:cursor-not-allowed"
                    title="Move up"
                  >
                    ▲
                  </button>
                  <button
                    onClick={(e) => { e.stopPropagation(); onMove(s.id, 1); }}
                    disabled={isLast}
                    className="text-[10px] text-console-400 hover:text-console-100 px-1 disabled:opacity-30 disabled:cursor-not-allowed"
                    title="Move down"
                  >
                    ▼
                  </button>
                  <button
                    onClick={(e) => { e.stopPropagation(); onEdit(s); }}
                    className="text-[10px] text-console-300 hover:text-accent-blue px-1"
                    title="Edit label and prompt"
                  >
                    ✎
                  </button>
                  <button
                    onClick={(e) => { e.stopPropagation(); onDuplicate(s.id); }}
                    className="text-[10px] text-console-300 hover:text-accent-blue px-1"
                    title="Duplicate skill"
                  >
                    ⎘
                  </button>
                  <button
                    onClick={(e) => { e.stopPropagation(); onDelete(s.id); }}
                    className="text-[10px] text-red-300 hover:text-red-200 px-1"
                    title="Delete skill"
                  >
                    ✕
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Compose popup — multi-line textarea anchored under the agent input. Opens
// when the user clicks/focuses the input so they can see longer prompts in
// full while typing them. Submit / Esc / outside-click close it.
// ---------------------------------------------------------------------------

interface ComposeProps {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  onClose: () => void;
  disabled: boolean;
  textareaRef: React.RefObject<HTMLTextAreaElement>;
}

function ComposePopup({ value, onChange, onSubmit, onClose, disabled, textareaRef }: ComposeProps) {
  // Auto-resize the textarea up to a reasonable cap so the popup grows with
  // long compound prompts but doesn't take over the screen for the
  // single-line case. Recompute on every value change.
  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const next = Math.min(el.scrollHeight, 240); // ≈ 10 rows
    el.style.height = `${Math.max(64, next)}px`;
  }, [value, textareaRef]);

  return (
    <div
      data-agent-compose
      className="absolute left-4 right-4 top-full mt-1 z-40 bg-console-900 border border-console-700 rounded shadow-2xl flex flex-col"
      onMouseDown={(e) => e.stopPropagation()}
    >
      <textarea
        ref={textareaRef}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          // Enter submits (closes popup); Shift+Enter inserts a newline.
          // Cmd/Ctrl+Enter also submits — same convention as Slack/ChatGPT.
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            onSubmit();
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
        disabled={disabled}
        rows={3}
        spellCheck={false}
        placeholder='Compound prompts work — separate clauses with "and" or "then"&#10;Examples:&#10;  color drums red and put them on dca 1&#10;  compress the kick at 4:1 with a 30 ms attack&#10;  send vocals to bus 3 at -6 dB and gate them at -45&#10;  main to -3 dB · matrix 1 to unity · enable automix&#10;  engage mute group 3 · remove drums from dca 1 · name dca 4 Vocals'
        className="bg-transparent border-0 px-3 py-2.5 text-sm font-mono text-console-100 focus:outline-none placeholder:text-console-500 resize-none disabled:opacity-60"
      />
      <div className="flex items-center justify-between border-t border-console-800 px-3 py-1.5">
        <div className="text-[10px] text-console-500 uppercase tracking-widest">
          ↵ submit · ⇧↵ newline · Esc close
        </div>
        <button
          onClick={onSubmit}
          disabled={!value.trim() || disabled}
          className="px-3 py-1 text-xs uppercase tracking-wider bg-accent-blue hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded"
        >
          {disabled ? 'Thinking…' : 'Plan'}
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Variable fill-in dialog — opens when the engineer picks a skill whose
// prompt contains `$name` placeholders. Renders one input per distinct
// variable, in first-seen order, plus a live preview of the substituted
// prompt at the bottom so the engineer can see exactly what's about to be
// run. Submit (or ⌘↵) closes the modal and drops the substituted prompt
// into the agent input. Esc cancels with no side effects.
// ---------------------------------------------------------------------------

interface VariableFillProps {
  skill: AgentSkill;
  onApply: (values: Record<string, string>) => void;
  onCancel: () => void;
}

function VariableFillModal({ skill, onApply, onCancel }: VariableFillProps) {
  // The variable list is fixed for the lifetime of the modal — the skill
  // itself doesn't mutate while we're prompting — so a single up-front
  // extraction is fine. AgentBar only opens the modal when hasVariables
  // returned true, but we still defend against an empty list rather than
  // assuming the precondition holds.
  const variables = extractVariables(skill.prompt);

  const [values, setValues] = useState<Record<string, string>>(() => {
    const seed: Record<string, string> = {};
    for (const v of variables) seed[v] = '';
    return seed;
  });
  const firstInputRef = useRef<HTMLInputElement>(null);

  // Autofocus the first variable field. We use a ref rather than autofocus
  // attribute so the modal behaves predictably when re-opened with a
  // different skill.
  useEffect(() => {
    firstInputRef.current?.focus();
  }, []);

  // Keyboard plumbing — Esc cancels, ⌘↵/Ctrl↵ confirms (same convention as
  // the agent's other modals). Plain Enter on the *last* field also confirms
  // so a one-variable skill feels like a native prompt() dialog.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        onApply(values);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onApply, onCancel, values]);

  const preview = substituteVariables(skill.prompt, values);

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      onClick={onCancel}
    >
      <div
        className="bg-console-900 border border-console-700 rounded-lg shadow-2xl w-full max-w-lg flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-console-700">
          <div className="text-base font-bold text-console-100">Fill in skill</div>
          <span className="text-[10px] px-2 py-0.5 rounded uppercase tracking-widest bg-console-700 text-console-200">
            {skill.label}
          </span>
          <div className="ml-auto text-[11px] text-console-400">
            {variables.length} variable{variables.length === 1 ? '' : 's'}
          </div>
        </div>

        <div className="px-4 py-3 space-y-2.5">
          {variables.length === 0 && (
            <div className="text-xs text-console-400 italic">
              This skill has no variables to fill in.
            </div>
          )}
          {variables.map((name, i) => (
            <label key={name} className="block">
              <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">
                ${name}
              </div>
              <input
                ref={i === 0 ? firstInputRef : undefined}
                type="text"
                value={values[name] ?? ''}
                onChange={(e) =>
                  setValues((v) => ({ ...v, [name]: e.target.value }))
                }
                onKeyDown={(e) => {
                  // Plain Enter on the *last* field commits — convenience
                  // for the common single-variable case where there's
                  // nothing else to tab to.
                  if (
                    e.key === 'Enter' &&
                    !e.shiftKey &&
                    i === variables.length - 1
                  ) {
                    e.preventDefault();
                    onApply(values);
                  }
                }}
                placeholder={`e.g. ${defaultPlaceholderFor(name)}`}
                className="w-full bg-console-950 border border-console-700 rounded px-3 py-1.5 text-sm font-mono text-console-100 focus:outline-none focus:border-accent-blue placeholder:text-console-600"
              />
            </label>
          ))}
        </div>

        <div className="px-4 py-2 border-t border-console-800 bg-console-950/60">
          <div className="text-[10px] uppercase tracking-widest text-console-500 mb-1">
            Preview
          </div>
          <div className="text-xs font-mono text-console-200 break-words whitespace-pre-wrap">
            {preview}
          </div>
        </div>

        <div className="flex items-center px-4 py-3 border-t border-console-700">
          <div className="text-[10px] text-console-500 uppercase tracking-widest">
            ⌘↵ apply · Esc cancel
          </div>
          <div className="ml-auto flex gap-2">
            <button
              onClick={onCancel}
              className="px-3 py-1.5 text-xs uppercase tracking-wider bg-console-800 hover:bg-console-700 border border-console-600 rounded"
            >
              Cancel
            </button>
            <button
              onClick={() => onApply(values)}
              className="px-3 py-1.5 text-xs uppercase tracking-wider bg-accent-blue hover:bg-blue-500 text-white rounded"
            >
              Use
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Cheap heuristic for the per-variable input placeholder. Matches the
 * vocabulary suggested in the skills.ts docstring (`$range`, `$color`, …)
 * so engineers see a hint that lines up with how they'd write the skill;
 * unknown names get a generic "value" suggestion. Keep it pure — no
 * dependence on scene state — so the placeholder never stalls the modal.
 */
function defaultPlaceholderFor(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('range')) return '1-8';
  if (lower.includes('color') || lower.includes('colour')) return 'red';
  if (lower.includes('bus') || lower.includes('aux')) return '3';
  if (lower.includes('dca')) return '1';
  if (lower.includes('chan') || lower === 'ch') return '4';
  if (lower.includes('name')) return 'Lead Vox';
  if (
    lower.includes('db') ||
    lower.includes('level') ||
    lower.includes('gain')
  ) {
    return '-6 dB';
  }
  return 'value';
}

// ---------------------------------------------------------------------------
// Skill editor modal — opened from the picker's ✎ button. Lets the engineer
// rewrite both the label and the prompt of an existing skill in one place,
// rather than juggling renameSkill + delete-and-re-add. Keeps the same Esc /
// ⌘↵ keyboard convention as the rest of the agent's modals so muscle memory
// transfers; the live variable preview at the bottom doubles as a sanity
// check on `$placeholder` placement (the engineer can confirm the variable
// list looks right before saving).
// ---------------------------------------------------------------------------

interface SkillEditorProps {
  skill: AgentSkill;
  onSave: (label: string, prompt: string) => void;
  onCancel: () => void;
}

function SkillEditorModal({ skill, onSave, onCancel }: SkillEditorProps) {
  const [label, setLabel] = useState(skill.label);
  const [text, setText] = useState(skill.prompt);
  const labelRef = useRef<HTMLInputElement>(null);

  // Autofocus the label field so a rename — by far the most common edit —
  // is one keystroke away. Select the existing text so the operator can
  // type to overwrite without an extra ⌘A.
  useEffect(() => {
    const el = labelRef.current;
    if (!el) return;
    el.focus();
    el.select();
  }, []);

  // Esc cancels, ⌘↵ saves. Same convention as VariableFillModal /
  // PreviewModal / ShowSummaryModal — operators expect it everywhere.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        onSave(label, text);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [label, text, onSave, onCancel]);

  const vars = extractVariables(text);
  const dirty = label.trim() !== skill.label || text.trim() !== skill.prompt;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4"
      onClick={onCancel}
    >
      <div
        className="bg-console-900 border border-console-700 rounded-lg shadow-2xl w-full max-w-lg flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-3 px-4 py-3 border-b border-console-700">
          <div className="text-base font-bold text-console-100">Edit skill</div>
          {vars.length > 0 && (
            <span
              className="text-[10px] px-2 py-0.5 rounded uppercase tracking-widest bg-console-700 text-accent-blue"
              title={`Variables: ${vars.map((v) => '$' + v).join(', ')}`}
            >
              {vars.length} variable{vars.length === 1 ? '' : 's'}
            </span>
          )}
          <div className="ml-auto text-[10px] text-console-500 uppercase tracking-widest">
            {dirty ? 'Unsaved' : 'Unchanged'}
          </div>
        </div>

        <div className="px-4 py-3 space-y-3">
          <label className="block">
            <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">
              Label
            </div>
            <input
              ref={labelRef}
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className="w-full bg-console-950 border border-console-700 rounded px-3 py-1.5 text-sm text-console-100 focus:outline-none focus:border-accent-blue"
            />
          </label>
          <label className="block">
            <div className="text-[10px] uppercase tracking-widest text-console-400 mb-1">
              Prompt
            </div>
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={5}
              spellCheck={false}
              className="w-full bg-console-950 border border-console-700 rounded px-3 py-2 text-sm font-mono text-console-100 focus:outline-none focus:border-accent-blue resize-y min-h-[6rem]"
            />
            <div className="text-[10px] text-console-500 mt-1">
              Use <code>$name</code> for fill-ins. Escape literal dollars with <code>\$</code>.
            </div>
          </label>
        </div>

        <div className="flex items-center px-4 py-3 border-t border-console-700">
          <div className="text-[10px] text-console-500 uppercase tracking-widest">
            ⌘↵ save · Esc cancel
          </div>
          <div className="ml-auto flex gap-2">
            <button
              onClick={onCancel}
              className="px-3 py-1.5 text-xs uppercase tracking-wider bg-console-800 hover:bg-console-700 border border-console-600 rounded"
            >
              Cancel
            </button>
            <button
              onClick={() => onSave(label, text)}
              disabled={!dirty || !label.trim()}
              className="px-3 py-1.5 text-xs uppercase tracking-wider bg-accent-blue hover:bg-blue-500 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded"
            >
              Save
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
