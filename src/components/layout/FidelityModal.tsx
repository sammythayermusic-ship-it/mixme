// Round-trip fidelity report modal.
//
// Triggered from the Header's "Verify" action. Runs the parser/writer
// round-trip on the current scene and shows whether anything is lost or
// reformatted. Operators sanity-check this before sneakernet to a console.

import { useMemo } from 'react';
import { useStore } from '../../core/store';
import { checkFidelity } from '../../core/fidelity';

interface FidelityModalProps {
  open: boolean;
  onClose: () => void;
}

export function FidelityModal({ open, onClose }: FidelityModalProps) {
  const scene = useStore((s) => s.current);
  const report = useMemo(() => (open ? checkFidelity(scene) : null), [open, scene]);

  if (!open || !report) return null;

  const status = report.pass ? 'PASS' : 'FAIL';
  const statusColor = report.pass ? '#3ddc84' : '#e63946';

  return (
    <div
      className="fixed inset-0 bg-black/70 flex items-center justify-center z-50"
      onClick={onClose}
    >
      <div
        className="bg-[#0c0c0d] border border-[#3a4659] rounded-md w-[640px] max-h-[80vh] flex flex-col"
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
              Round-Trip Fidelity Check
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

        <div className="grid grid-cols-2 gap-4 px-4 py-3 text-[12px] border-b border-[#1f2734]">
          <Stat label="Lines written" value={report.linesWritten.toLocaleString()} />
          <Stat label="Lines parsed back" value={report.linesParsed.toLocaleString()} />
          <Stat
            label="Idempotent writer"
            value={report.idempotent ? 'yes' : 'NO'}
            warn={!report.idempotent}
          />
          <Stat
            label="Passthrough nodes"
            value={report.passthrough.toString()}
          />
        </div>

        <div className="flex-1 overflow-auto px-4 py-3">
          {report.warnings.length > 0 && (
            <section className="mb-3">
              <h3 className="text-[10px] uppercase tracking-widest text-[#f3a712] font-bold mb-1.5">
                Parser warnings ({report.warnings.length})
              </h3>
              <ul className="text-[11px] font-mono text-[#c8ccd6] space-y-0.5">
                {report.warnings.slice(0, 20).map((w, i) => (
                  <li key={i}>• {w}</li>
                ))}
                {report.warnings.length > 20 && (
                  <li className="text-[#5a6577]">
                    … and {report.warnings.length - 20} more
                  </li>
                )}
              </ul>
            </section>
          )}

          {report.diffs.length === 0 ? (
            <p className="text-[12px] text-[#3ddc84]">
              All parameters round-trip cleanly. The scene you export will read
              back identically when re-imported.
            </p>
          ) : (
            <section>
              <h3 className="text-[10px] uppercase tracking-widest text-[#e63946] font-bold mb-1.5">
                Drift ({report.diffs.length} field{report.diffs.length === 1 ? '' : 's'})
              </h3>
              <table className="w-full text-[11px] font-mono">
                <thead>
                  <tr className="text-left text-[#8993a6]">
                    <th className="py-1 pr-2 font-normal">Path</th>
                    <th className="py-1 pr-2 font-normal">Before</th>
                    <th className="py-1 font-normal">After</th>
                  </tr>
                </thead>
                <tbody>
                  {report.diffs.slice(0, 80).map((d, i) => (
                    <tr key={i} className="border-t border-[#1f2734]">
                      <td className="py-1 pr-2 text-[#c8ccd6]">{d.path}</td>
                      <td className="py-1 pr-2 text-[#f3a712]">{stringify(d.before)}</td>
                      <td className="py-1 text-[#22d3ee]">{stringify(d.after)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {report.diffs.length > 80 && (
                <p className="text-[10px] text-[#5a6577] mt-2">
                  … and {report.diffs.length - 80} more
                </p>
              )}
            </section>
          )}
        </div>

        <footer className="px-4 py-2 border-t border-[#1f2734] text-[10px] text-[#5a6577]">
          The check writes the current scene to .scn, parses it back, and
          deep-compares. Anything listed here would be lost if you export →
          re-import.
        </footer>
      </div>
    </div>
  );
}

function Stat({ label, value, warn }: { label: string; value: string; warn?: boolean }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[9px] uppercase tracking-widest text-[#8993a6]">{label}</span>
      <span
        className="font-mono"
        style={{ color: warn ? '#e63946' : '#e2e6ef' }}
      >
        {value}
      </span>
    </div>
  );
}

function stringify(v: unknown): string {
  if (v === undefined) return '—';
  if (typeof v === 'string') return v;
  return JSON.stringify(v);
}
