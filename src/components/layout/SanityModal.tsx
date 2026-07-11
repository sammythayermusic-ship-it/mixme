// Pre-Flight (sanity check) modal.
//
// Triggered from the Header's "Pre-Flight" action. Runs the show-readiness
// pass over the current scene + library + cue list and surfaces issues
// grouped by category, severity-sorted. Distinct from the "Verify" modal,
// which is a .scn round-trip integrity check — this one answers "is this
// scene actually ready to push?"

import { useEffect, useMemo } from 'react';
import { useStore } from '../../core/store';
import {
  categoryLabel,
  groupByCategory,
  runSanityCheck,
  type Issue,
  type IssueCategory,
  type IssueSeverity,
} from '../../core/sanityCheck';

interface SanityModalProps {
  open: boolean;
  onClose: () => void;
}

export function SanityModal({ open, onClose }: SanityModalProps) {
  const scene = useStore((s) => s.current);
  const library = useStore((s) => s.library);
  const cueList = useStore((s) => s.cueList);
  const setView = useStore((s) => s.setView);
  const selectRef = useStore((s) => s.selectRef);

  // Esc-to-close — same affordance the Help and Fidelity modals offer.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') onClose();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  // Recompute only while open. The check is fast (sub-millisecond on the
  // demo scene), but skipping it while the modal is hidden means typing in
  // an inspector doesn't pay for an analyzer pass on every keystroke.
  const report = useMemo(
    () => (open ? runSanityCheck(scene, library, cueList) : null),
    [open, scene, library, cueList]
  );

  if (!open || !report) return null;

  const status =
    report.counts.error > 0
      ? 'ATTENTION'
      : report.counts.warning > 0
        ? 'CAUTION'
        : report.counts.total === 0
          ? 'CLEAN'
          : 'OK';
  const statusColor =
    report.counts.error > 0
      ? '#e63946'
      : report.counts.warning > 0
        ? '#f3a712'
        : report.counts.total === 0
          ? '#3ddc84'
          : '#22d3ee';

  // "Jump to" pulls the modal closed and steers the app at the offending
  // element. We map the issue target onto the existing tab + selectRef
  // surface so this works without any new selection plumbing.
  function jumpTo(iss: Issue) {
    const t = iss.target;
    if (!t) return;
    switch (t.kind) {
      case 'channel':
        if (t.index !== undefined) {
          selectRef({ kind: 'channel', index: t.index });
          setView('channels');
        }
        break;
      case 'aux':
        if (t.index !== undefined) {
          selectRef({ kind: 'auxin', index: t.index });
          setView('channels');
        }
        break;
      case 'fxrtn':
        if (t.index !== undefined) {
          selectRef({ kind: 'fxrtn', index: t.index });
          setView('channels');
        }
        break;
      case 'bus':
        if (t.index !== undefined) {
          selectRef({ kind: 'bus', index: t.index });
          setView('buses');
        }
        break;
      case 'matrix':
        if (t.index !== undefined) {
          selectRef({ kind: 'matrix', index: t.index });
          setView('buses');
        }
        break;
      case 'dca':
        if (t.index !== undefined) {
          selectRef({ kind: 'dca', index: t.index });
          setView('buses');
        }
        break;
      case 'fxrack':
        setView('fx');
        break;
      case 'cue':
        setView('cues');
        break;
      case 'main_st':
        selectRef({ kind: 'main_st' });
        setView('buses');
        break;
      case 'main_m':
        selectRef({ kind: 'main_m' });
        setView('buses');
        break;
      case 'scene':
        setView('scenes');
        break;
    }
    onClose();
  }

  const grouped = groupByCategory(report.issues);
  // Order categories by the same precedence the analyzer uses.
  const orderedCategories: IssueCategory[] = [
    'patch',
    'routing',
    'sends',
    'mutes',
    'preamp',
    'fx',
    'cues',
    'naming',
  ];

  return (
    <div
      className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4"
      onClick={onClose}
    >
      <div
        className="bg-[#0c0c0d] border border-[#3a4659] rounded-md w-[720px] max-w-full max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="flex items-center justify-between px-4 py-2.5 border-b border-[#1f2734]">
          <div className="flex items-center gap-3">
            <span
              className="text-[10px] font-bold tracking-[0.2em] uppercase px-2 py-0.5 rounded"
              style={{ background: statusColor, color: '#0a0c10' }}
            >
              {status}
            </span>
            <span className="text-[#e2e6ef] font-bold text-sm tracking-wide">
              Pre-Flight Sanity Check
            </span>
          </div>
          <button
            onClick={onClose}
            className="text-[#8993a6] hover:text-white text-lg leading-none px-2"
            type="button"
          >
            ×
          </button>
        </header>

        <div className="grid grid-cols-3 gap-4 px-4 py-3 text-[12px] border-b border-[#1f2734]">
          <SeverityStat
            label="Errors"
            count={report.counts.error}
            color="#e63946"
            description="must fix"
          />
          <SeverityStat
            label="Warnings"
            count={report.counts.warning}
            color="#f3a712"
            description="probably fix"
          />
          <SeverityStat
            label="Info"
            count={report.counts.info}
            color="#22d3ee"
            description="worth knowing"
          />
        </div>

        <div className="flex-1 overflow-auto px-4 py-3">
          {report.counts.total === 0 ? (
            <div className="text-center py-12">
              <div className="text-3xl mb-2" style={{ color: '#3ddc84' }}>
                ✓
              </div>
              <p className="text-[13px] text-[#3ddc84] font-bold mb-1">
                Scene looks clean.
              </p>
              <p className="text-[11px] text-[#8993a6]">
                No patch conflicts, dead sends, orphaned channels, or empty cue
                targets detected. Worth a final ear-check, but the routing graph
                is consistent.
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {orderedCategories.map((cat) => {
                const list = grouped.get(cat);
                if (!list || list.length === 0) return null;
                return (
                  <CategorySection
                    key={cat}
                    label={categoryLabel(cat)}
                    issues={list}
                    onJump={jumpTo}
                  />
                );
              })}
            </div>
          )}
        </div>

        <footer className="px-4 py-2 border-t border-[#1f2734] text-[10px] text-[#5a6577] flex items-center justify-between">
          <span>
            Heuristic pre-show pass — click a row to jump straight to the
            offending element.
          </span>
          <span className="font-mono opacity-70">
            {new Date(report.generatedAt).toLocaleTimeString()}
          </span>
        </footer>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Subcomponents
// ---------------------------------------------------------------------------

function SeverityStat({
  label,
  count,
  color,
  description,
}: {
  label: string;
  count: number;
  color: string;
  description: string;
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex items-center gap-2">
        <span
          className="text-[9px] uppercase tracking-widest font-bold"
          style={{ color }}
        >
          {label}
        </span>
        <span className="text-[9px] uppercase tracking-widest text-[#5a6577]">
          {description}
        </span>
      </div>
      <span
        className="font-mono text-2xl tabular-nums"
        style={{ color: count > 0 ? color : '#3a4659' }}
      >
        {count}
      </span>
    </div>
  );
}

function CategorySection({
  label,
  issues,
  onJump,
}: {
  label: string;
  issues: Issue[];
  onJump: (iss: Issue) => void;
}) {
  return (
    <section>
      <h3 className="text-[10px] uppercase tracking-widest text-[#8993a6] font-bold mb-1.5">
        {label}{' '}
        <span className="text-[#5a6577] font-normal">
          ({issues.length})
        </span>
      </h3>
      <ul className="space-y-1">
        {issues.map((iss, i) => (
          <IssueRow key={`${iss.code}-${i}`} issue={iss} onJump={onJump} />
        ))}
      </ul>
    </section>
  );
}

const SEV_BADGE: Record<IssueSeverity, { color: string; label: string }> = {
  error:   { color: '#e63946', label: 'ERR'  },
  warning: { color: '#f3a712', label: 'WARN' },
  info:    { color: '#22d3ee', label: 'INFO' },
};

function IssueRow({
  issue,
  onJump,
}: {
  issue: Issue;
  onJump: (iss: Issue) => void;
}) {
  const badge = SEV_BADGE[issue.severity];
  const jumpable = issue.target !== undefined;
  return (
    <li
      className={
        'flex items-start gap-2 px-2 py-1 rounded border border-transparent ' +
        (jumpable ? 'hover:bg-[#0f141c] hover:border-[#1f2734] cursor-pointer' : '')
      }
      onClick={() => jumpable && onJump(issue)}
      role={jumpable ? 'button' : undefined}
    >
      <span
        className="text-[9px] font-bold tracking-widest px-1.5 py-0.5 rounded shrink-0 mt-0.5"
        style={{ background: badge.color, color: '#0a0c10' }}
      >
        {badge.label}
      </span>
      <span className="text-[12px] text-[#c8ccd6] flex-1">{issue.message}</span>
      {jumpable && (
        <span className="text-[10px] text-[#5a6577] shrink-0 mt-1">
          jump →
        </span>
      )}
    </li>
  );
}
