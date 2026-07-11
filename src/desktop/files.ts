// Native file dialog helpers — used when MixMe is hosted inside its Tauri
// shell. Falls back to a browser-shaped result on the web so call sites can
// stay shell-agnostic.
//
// Why these wrappers exist: in a browser, "open a file" goes through a
// hidden <input type="file"> element + FileReader, and "save a file" means
// triggering an anchor download with a Blob URL. Both work, but on
// desktop the engineer wants real native dialogs — pick a real folder,
// see the actual file path the next time they save, get OS-level
// "replace this file?" confirmation. This module bridges the two so the
// rest of the app keeps a single contract.

import { isTauri } from './installBridge';

export interface OpenFilePickResult {
  /** UTF-8 contents of the chosen file. */
  text: string;
  /** Original filename (basename only) for the alert/log strings. */
  name: string;
  /** Absolute path on the user's machine. Empty on web. */
  path: string;
}

export interface OpenFileFilter {
  name: string;
  extensions: string[];
}

/**
 * Native open-file dialog when running inside Tauri; otherwise resolves
 * `null` so the caller can fall back to the existing `<input type=file>`
 * flow. We deliberately don't try to *replicate* a browser file picker
 * here — the existing import buttons already drive a hidden input
 * element, and that pipeline is well-tested.
 */
export async function openTextFileNative(
  filters: OpenFileFilter[]
): Promise<OpenFilePickResult | null> {
  if (!isTauri()) return null;
  const dialog = await import('@tauri-apps/plugin-dialog');
  const fs = await import('@tauri-apps/plugin-fs');
  const selected = await dialog.open({
    multiple: false,
    filters,
  });
  if (!selected || Array.isArray(selected)) return null;
  const path = String(selected);
  const text = await fs.readTextFile(path);
  // Pull the basename off the path for friendly strings. Cheap and works
  // for both POSIX and Windows separators.
  const name = path.split(/[/\\]/).pop() || path;
  return { text, name, path };
}

/**
 * Native save-file dialog. Returns the absolute path the file was written
 * to, or `null` if the user cancelled. On web returns `null` and the
 * caller is expected to trigger the existing Blob-download fallback.
 *
 * Defaults the suggested filename via `defaultName`. The actual write goes
 * through Tauri's fs plugin so the OS file pickers behave normally —
 * including the "replace this file?" confirmation.
 */
export async function saveTextFileNative(
  text: string,
  filters: OpenFileFilter[],
  defaultName?: string
): Promise<string | null> {
  if (!isTauri()) return null;
  const dialog = await import('@tauri-apps/plugin-dialog');
  const fs = await import('@tauri-apps/plugin-fs');
  const path = await dialog.save({
    filters,
    defaultPath: defaultName,
  });
  if (!path) return null;
  await fs.writeTextFile(path, text);
  return path;
}
