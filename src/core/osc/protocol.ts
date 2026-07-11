// OSC 1.0 binary protocol — pure encoder/decoder.
//
// MixMe's .scn format is a text dump of the same address tree the console
// speaks live over UDP port 10023. To talk to a real M32R we need to encode
// outbound messages (e.g. `/ch/01/mix/fader ,f 0.75`) and decode inbound
// ones (e.g. `/info ,sssss "M32R" "1.18" …`). This module owns both halves
// of the wire format. It is deliberately transport-agnostic — a UDP socket
// in a desktop shell, an in-memory loopback for tests, or a future
// WebSocket-over-bridge can all sit on top of these primitives.
//
// References:
//   - OSC 1.0 spec  http://opensoundcontrol.org/spec-1_0.html
//   - X32 OSC notes (unofficial)  https://sites.google.com/site/patrickmaillot/x32
//   - The X32/M32 use a strict subset of OSC 1.0: only `f` (float32),
//     `i` (int32), `s` (string), and a few `b` (blob) replies for /showdump.
//     We support exactly those, plus `T`/`F`/`N` constants for completeness.

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/**
 * One argument inside an OSC message. We represent floats and ints as
 * separate tagged variants so the encoder can pick the right wire format —
 * the OSC type tags are part of the on-wire protocol, not derivable from
 * JS's single number type.
 */
export type OscArg =
  | { type: 'f'; value: number }     // float32
  | { type: 'i'; value: number }     // int32
  | { type: 's'; value: string }     // OSC-string (null-terminated, 4-byte padded)
  | { type: 'b'; value: Uint8Array } // blob: int32 length + bytes + 4-byte pad
  | { type: 'T' }                    // true (no payload)
  | { type: 'F' }                    // false (no payload)
  | { type: 'N' };                   // nil (no payload)

export interface OscMessage {
  address: string;
  args: OscArg[];
}

/**
 * OSC bundle. Timetag is a 64-bit NTP-style timestamp; we keep it as a
 * `bigint` to avoid losing the low bits to JS's 53-bit safe-integer range.
 * MixMe's M32R use cases are all "fire immediately" so we'll typically
 * pass the special "now" value (1) — but the encoder/decoder support
 * arbitrary tags so the protocol layer is not a forward-incompat blocker.
 */
export interface OscBundle {
  bundle: true;
  timetag: bigint;
  /** Each element is either a Message or a nested Bundle. */
  elements: Array<OscMessage | OscBundle>;
}

export type OscPacket = OscMessage | OscBundle;

// ---------------------------------------------------------------------------
// Encoding helpers
// ---------------------------------------------------------------------------

/** Round a length up to the next multiple of 4 (OSC alignment rule). */
function pad4(n: number): number {
  return (n + 3) & ~3;
}

/**
 * Encode an OSC string: UTF-8 bytes + a null terminator + zero-pad to a
 * 4-byte boundary. The null terminator is required even if the string is
 * empty — `""` encodes to four zero bytes, not nothing.
 */
function encodeString(s: string): Uint8Array {
  const enc = new TextEncoder();
  const bytes = enc.encode(s);
  const total = pad4(bytes.length + 1); // +1 for the trailing null
  const out = new Uint8Array(total);    // initialised to zeros
  out.set(bytes, 0);
  return out;
}

/** Encode a 32-bit big-endian signed integer. */
function encodeInt32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, value | 0, false);
  return out;
}

/** Encode a 32-bit big-endian float. */
function encodeFloat32(value: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setFloat32(0, value, false);
  return out;
}

/** Encode a 64-bit big-endian unsigned integer (used for bundle timetags). */
function encodeUint64BE(value: bigint): Uint8Array {
  const out = new Uint8Array(8);
  const view = new DataView(out.buffer);
  // BigInt setter expects unsigned 64; we accept either sign and just write
  // the low 64 bits.
  view.setBigUint64(0, BigInt.asUintN(64, value), false);
  return out;
}

/** Glue an array of byte chunks into a single Uint8Array. */
function concat(chunks: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.length;
  }
  return out;
}

// ---------------------------------------------------------------------------
// Decoding helpers
// ---------------------------------------------------------------------------

/**
 * A reading cursor — `buf` is the underlying array, `pos` is the current
 * byte offset, advanced as we read. The decoder uses this stateful object
 * because OSC is a forward-only stream and propagating offsets back through
 * recursion is verbose.
 */
interface Cursor {
  buf: Uint8Array;
  pos: number;
}

function readString(c: Cursor): string {
  // Find the null terminator.
  let end = c.pos;
  while (end < c.buf.length && c.buf[end] !== 0) end++;
  if (end >= c.buf.length) {
    throw new Error('OSC string not null-terminated');
  }
  const bytes = c.buf.subarray(c.pos, end);
  const s = new TextDecoder().decode(bytes);
  // Advance past the string + null + alignment padding.
  c.pos = pad4(end - c.pos + 1) + (c.pos);
  return s;
}

function readInt32(c: Cursor): number {
  if (c.pos + 4 > c.buf.length) throw new Error('OSC int32 truncated');
  const v = new DataView(c.buf.buffer, c.buf.byteOffset + c.pos, 4).getInt32(0, false);
  c.pos += 4;
  return v;
}

function readFloat32(c: Cursor): number {
  if (c.pos + 4 > c.buf.length) throw new Error('OSC float32 truncated');
  const v = new DataView(c.buf.buffer, c.buf.byteOffset + c.pos, 4).getFloat32(0, false);
  c.pos += 4;
  return v;
}

function readUint64BE(c: Cursor): bigint {
  if (c.pos + 8 > c.buf.length) throw new Error('OSC uint64 truncated');
  const v = new DataView(c.buf.buffer, c.buf.byteOffset + c.pos, 8).getBigUint64(0, false);
  c.pos += 8;
  return v;
}

function readBlob(c: Cursor): Uint8Array {
  const len = readInt32(c);
  if (len < 0 || c.pos + len > c.buf.length) throw new Error('OSC blob length out of range');
  // Copy out so the caller's slice survives subsequent buffer reuse.
  const bytes = c.buf.slice(c.pos, c.pos + len);
  c.pos += pad4(len);
  return bytes;
}

// ---------------------------------------------------------------------------
// Public encoder
// ---------------------------------------------------------------------------

/**
 * Convenience: encode `address` + `,fff…` typetags + args in one call.
 * Throws on unsupported arg types so callers don't silently drop data.
 */
export function encodeMessage(address: string, args: OscArg[] = []): Uint8Array {
  if (!address.startsWith('/')) {
    throw new Error(`OSC address must start with '/' (got ${JSON.stringify(address)})`);
  }
  // Type tags string: leading comma + one char per arg.
  const tagChars: string[] = [','];
  const argBytes: Uint8Array[] = [];
  for (const a of args) {
    tagChars.push(a.type);
    switch (a.type) {
      case 'f':
        argBytes.push(encodeFloat32(a.value));
        break;
      case 'i':
        argBytes.push(encodeInt32(a.value));
        break;
      case 's':
        argBytes.push(encodeString(a.value));
        break;
      case 'b': {
        argBytes.push(encodeInt32(a.value.length));
        const padded = new Uint8Array(pad4(a.value.length));
        padded.set(a.value, 0);
        argBytes.push(padded);
        break;
      }
      case 'T':
      case 'F':
      case 'N':
        // No payload — type tag alone communicates the value.
        break;
    }
  }
  return concat([
    encodeString(address),
    encodeString(tagChars.join('')),
    ...argBytes,
  ]);
}

/**
 * Encode an OSC bundle. We always emit the 8-byte `#bundle\0` magic, the
 * 8-byte timetag, then for each element a 4-byte big-endian length followed
 * by the element bytes. Nested bundles are supported (the X32 doesn't use
 * them but the protocol does).
 */
export function encodeBundle(timetag: bigint, elements: OscPacket[]): Uint8Array {
  const chunks: Uint8Array[] = [];
  chunks.push(encodeString('#bundle'));
  chunks.push(encodeUint64BE(timetag));
  for (const e of elements) {
    const bytes = encodePacket(e);
    chunks.push(encodeInt32(bytes.length));
    chunks.push(bytes);
  }
  return concat(chunks);
}

/** Encode a packet (message or bundle) — single entrypoint for transports. */
export function encodePacket(p: OscPacket): Uint8Array {
  if ((p as OscBundle).bundle) {
    const b = p as OscBundle;
    return encodeBundle(b.timetag, b.elements);
  }
  const m = p as OscMessage;
  return encodeMessage(m.address, m.args);
}

// ---------------------------------------------------------------------------
// Public decoder
// ---------------------------------------------------------------------------

/** Decode a packet — discriminates between message and bundle automatically. */
export function decodePacket(buf: Uint8Array): OscPacket {
  if (buf.length === 0) throw new Error('Empty OSC packet');
  if (buf[0] === 0x23 /* '#' */) {
    // Could be a bundle — confirm by reading the address.
    const c: Cursor = { buf, pos: 0 };
    const head = readString(c);
    if (head !== '#bundle') throw new Error(`Unknown OSC packet magic: ${head}`);
    const timetag = readUint64BE(c);
    const elements: OscPacket[] = [];
    while (c.pos < buf.length) {
      const elementLen = readInt32(c);
      if (elementLen < 0 || c.pos + elementLen > buf.length) {
        throw new Error('OSC bundle element length out of range');
      }
      const slice = buf.subarray(c.pos, c.pos + elementLen);
      elements.push(decodePacket(slice));
      c.pos += elementLen;
    }
    return { bundle: true, timetag, elements };
  }
  return decodeMessage(buf);
}

/**
 * Decode a single OSC message starting at offset 0. The X32 only ever sends
 * `,f`, `,i`, `,s`, and combinations thereof; anything else surfaces as a
 * thrown error so the caller doesn't silently swallow a malformed packet.
 */
export function decodeMessage(buf: Uint8Array): OscMessage {
  const c: Cursor = { buf, pos: 0 };
  const address = readString(c);
  if (!address.startsWith('/')) {
    throw new Error(`OSC message address must start with '/': ${JSON.stringify(address)}`);
  }
  // The type-tag string is optional in OSC 1.0 — strict implementations
  // omit the trailing comma+tags when there are no args. Both real consoles
  // we care about always include the tags, but we still tolerate the bare
  // form so unit tests of one-shot keepalives don't have to fake it.
  if (c.pos >= buf.length) {
    return { address, args: [] };
  }
  const tags = readString(c);
  if (!tags.startsWith(',')) {
    throw new Error(`OSC type-tag string must start with ',': ${JSON.stringify(tags)}`);
  }
  const args: OscArg[] = [];
  for (let i = 1; i < tags.length; i++) {
    const t = tags[i];
    switch (t) {
      case 'f':
        args.push({ type: 'f', value: readFloat32(c) });
        break;
      case 'i':
        args.push({ type: 'i', value: readInt32(c) });
        break;
      case 's':
        args.push({ type: 's', value: readString(c) });
        break;
      case 'b':
        args.push({ type: 'b', value: readBlob(c) });
        break;
      case 'T':
        args.push({ type: 'T' });
        break;
      case 'F':
        args.push({ type: 'F' });
        break;
      case 'N':
        args.push({ type: 'N' });
        break;
      default:
        throw new Error(`Unsupported OSC type tag '${t}' in ${JSON.stringify(tags)}`);
    }
  }
  return { address, args };
}

// ---------------------------------------------------------------------------
// Convenience helpers for the M32R argument styles
// ---------------------------------------------------------------------------

/** Wrap a number as a float32 OSC arg. The X32 expresses faders and
 *  panoramas as float32 in the 0..1 range, which mirrors the .scn format. */
export const fArg = (value: number): OscArg => ({ type: 'f', value });

/** Wrap a number as an int32 OSC arg. The X32 uses int32 for things like
 *  EQ band indexes and on/off flags. */
export const iArg = (value: number): OscArg => ({ type: 'i', value });

/** Wrap a string as an OSC arg. The X32 uses strings for scribble strip
 *  names and a handful of metadata replies. */
export const sArg = (value: string): OscArg => ({ type: 's', value });
