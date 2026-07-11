// Shared helpers for tokenizing and formatting values in M32R/X32 .scn files.
//
// The .scn format is OSC-addressed, space-separated, with double-quoted strings
// and a few format conventions:
//   - Floats with explicit sign: "+6.5", "-12.0", "0.0"
//   - Faders as 4-decimal floats: "0.7500"
//   - Booleans as "ON" / "OFF"
//   - Enums as bare tokens (RD, EXP2, PRE)
//   - Bitfields as raw digit strings ("0000000000000000")
//   - Quoted strings preserve spaces verbatim

// ---------------------------------------------------------------------------
// Tokenizing
// ---------------------------------------------------------------------------

/**
 * Split a value string into tokens, respecting double-quoted strings.
 * Quoted strings are returned with quotes stripped; embedded escaped quotes
 * (\") are unescaped.
 */
export function tokenize(input: string): string[] {
  const tokens: string[] = [];
  let i = 0;
  const n = input.length;
  while (i < n) {
    const ch = input[i];
    if (ch === ' ' || ch === '\t') {
      i++;
      continue;
    }
    if (ch === '"') {
      // Quoted string
      let s = '';
      i++;
      while (i < n) {
        const c = input[i];
        // Unescape the two sequences fmtString emits: \" → " and \\ → \.
        // Other \x sequences are left verbatim for back-compat with files
        // written before backslash escaping was symmetric.
        if (c === '\\' && i + 1 < n && (input[i + 1] === '"' || input[i + 1] === '\\')) {
          s += input[i + 1];
          i += 2;
          continue;
        }
        if (c === '"') {
          i++;
          break;
        }
        s += c;
        i++;
      }
      tokens.push(s);
    } else {
      let s = '';
      while (i < n && input[i] !== ' ' && input[i] !== '\t') {
        s += input[i];
        i++;
      }
      tokens.push(s);
    }
  }
  return tokens;
}

/**
 * Split a .scn file into (path, valueLine) pairs. Lines starting with '#' are
 * comments/header and returned with a null path.
 */
export interface ParsedLine {
  path: string | null;
  raw: string;
  tokens: string[];
}

export function parseLines(text: string): ParsedLine[] {
  const out: ParsedLine[] = [];
  const lines = text.split(/\r?\n/);
  for (const raw of lines) {
    const trimmed = raw.replace(/\s+$/, '');
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) {
      out.push({ path: null, raw: trimmed, tokens: [] });
      continue;
    }
    if (!trimmed.startsWith('/')) {
      // Unknown leading content — preserve verbatim.
      out.push({ path: null, raw: trimmed, tokens: [] });
      continue;
    }
    const spaceIdx = trimmed.indexOf(' ');
    if (spaceIdx === -1) {
      out.push({ path: trimmed, raw: trimmed, tokens: [] });
      continue;
    }
    const path = trimmed.slice(0, spaceIdx);
    const valuePart = trimmed.slice(spaceIdx + 1);
    out.push({ path, raw: trimmed, tokens: tokenize(valuePart) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// Value encoders / decoders
// ---------------------------------------------------------------------------

/** Format a float with an explicit sign (e.g. "+6.5", "-12.0"). */
export function fmtSigned(value: number, decimals = 1): string {
  const fixed = Math.abs(value).toFixed(decimals);
  return (value < 0 ? '-' : '+') + fixed;
}

/** Format a float as a fader value (4 decimals, no sign). */
export function fmtFader(value: number): string {
  return value.toFixed(4);
}

/** Format a plain float without sign. */
export function fmtFloat(value: number, decimals = 2): string {
  return value.toFixed(decimals);
}

/** Format an integer. */
export function fmtInt(value: number): string {
  return Math.round(value).toString();
}

/** Format a boolean as ON/OFF. */
export function fmtBool(value: boolean): string {
  return value ? 'ON' : 'OFF';
}

/** Format a string in double quotes, escaping internal backslashes and
 *  quotes. Backslash MUST be escaped before the quote (otherwise a value
 *  ending in `\` would emit `"…\"` and the tokenizer would read the closing
 *  quote as an escaped quote, swallowing the rest of the line). The matching
 *  unescape lives in `tokenize`. */
export function fmtString(value: string): string {
  return '"' + value.replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
}

/** Parse a possibly-signed float token. */
export function parseFloatToken(tok: string | undefined, fallback = 0): number {
  if (tok === undefined) return fallback;
  const n = parseFloat(tok);
  return Number.isFinite(n) ? n : fallback;
}

/** Parse an integer token. */
export function parseIntToken(tok: string | undefined, fallback = 0): number {
  if (tok === undefined) return fallback;
  const n = parseInt(tok, 10);
  return Number.isFinite(n) ? n : fallback;
}

/** Parse an ON/OFF token. */
export function parseBoolToken(tok: string | undefined, fallback = false): boolean {
  if (tok === undefined) return fallback;
  if (tok === 'ON' || tok === '1' || tok === 'true') return true;
  if (tok === 'OFF' || tok === '0' || tok === 'false') return false;
  return fallback;
}

/** Format a list of bytes/digits as a space-separated bitfield string. */
export function fmtBitfield(bits: string): string {
  // bits is already a digit string like "00000000". Output with spaces between
  // pairs to match documented .scn formatting.
  if (bits.length % 2 !== 0) return bits;
  const out: string[] = [];
  for (let i = 0; i < bits.length; i += 2) out.push(bits.slice(i, i + 2));
  return out.join(' ');
}

/** Parse a possibly space-separated bitfield back into a contiguous digit string. */
export function parseBitfield(tokens: string[]): string {
  return tokens.join('');
}

// ---------------------------------------------------------------------------
// File header
// ---------------------------------------------------------------------------

/**
 * Standard .scn file header line. The version token (e.g. `#2.7#`) is
 * firmware-specific and the console refuses files whose header doesn't
 * match its running firmware, so the writer threads its registry's
 * version through this helper. The signature stays back-compat — calls
 * without an explicit version still get `#2.7#` (the historical default).
 */
export function makeHeader(name: string, note: string, version = '#2.7#'): string {
  // Format: <version> "name" "note" %000000000 1
  return `${version} ${fmtString(name)} ${fmtString(note)} %000000000 1`;
}
