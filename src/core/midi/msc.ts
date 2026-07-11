// MIDI Show Control (MSC) message builder.
//
// MSC is the standard for triggering external devices (lighting consoles,
// playback machines, video servers, projection rigs) from a show
// controller. The wire format is a SysEx packet:
//
//     F0 7F <deviceId> 02 <cmdFormat> <command> [data…] F7
//
// Where:
//   F0 / F7        SysEx start / end
//   7F             "Real Time" universal SysEx
//   deviceId       0x00..0x7E target device, 0x7F = all-call
//   02             MSC sub-id
//   cmdFormat      device class — see CommandFormat below
//   command        what to do — GO (0x01), STOP (0x02), RESUME (0x03), …
//   data           command-specific. For GO it's the cue number plus
//                  optional list and path, all ASCII text separated by
//                  0x00 bytes
//
// MixMe's job here is the GO command on cue fire — that's the 99% case.
// We expose STOP and RESUME as buildables for future use (e.g., a Stop
// button in Show Mode would emit MSC STOP to halt a playback rig). The
// builder is pure so smoke tests can pin the exact byte stream a
// downstream device will see.
//
// Reference: MIDI Manufacturers Association RP-002 / RP-014.

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/**
 * MSC device-class addressing (a.k.a. "command format"). The most useful
 * values for a sound engineer are LIGHTING (lighting console GO) and
 * SOUND (playback rig). ALL_TYPES (0x7F) is a broadcast — every MSC
 * device on the chain receives it. We expose the named values so the UI
 * can render a friendly picker without callers memorising the codes.
 */
export const CommandFormat = {
  LIGHTING: 0x01,
  MOVING_LIGHTS: 0x02,
  COLOR_CHANGERS: 0x03,
  SOUND: 0x10,
  MACHINERY: 0x20,
  VIDEO: 0x30,
  PROJECTION: 0x40,
  PROCESS_CONTROL: 0x50,
  PYROTECHNICS: 0x60,
  ALL_TYPES: 0x7F,
} as const;
export type CommandFormatValue =
  (typeof CommandFormat)[keyof typeof CommandFormat];

/** Command codes — the documented subset MixMe knows how to emit. */
export const Command = {
  GO: 0x01,
  STOP: 0x02,
  RESUME: 0x03,
  TIMED_GO: 0x04,
  LOAD: 0x05,
  SET: 0x06,
  FIRE: 0x07,
  ALL_OFF: 0x08,
  RESTORE: 0x09,
  RESET: 0x0A,
  GO_OFF: 0x0B,
  STANDBY_PLUS: 0x11,
  STANDBY_MINUS: 0x12,
} as const;
export type CommandValue = (typeof Command)[keyof typeof Command];

// ---------------------------------------------------------------------------
// Address validation
// ---------------------------------------------------------------------------

/**
 * Coerce a device id into the 7-bit range MIDI requires. Negative or
 * over-127 inputs become the all-call address (0x7F) — surfacing a
 * silent broadcast is friendlier than throwing on a type-coerced UI value.
 */
function clampDeviceId(id: number): number {
  if (!Number.isFinite(id) || id < 0 || id > 0x7F) return 0x7F;
  return Math.floor(id);
}

/**
 * MSC cue numbers are ASCII strings (e.g. `"1.5.7"` or `"GO"`), padded
 * with 7-bit ASCII characters. We strip anything outside 0x20..0x7E so a
 * Unicode em-dash from a copy-paste cue name can't smuggle in a
 * non-MIDI-legal byte and crash the receiver.
 */
function asciiOrEmpty(s: string | undefined): number[] {
  if (!s) return [];
  const out: number[] = [];
  for (const ch of s) {
    const code = ch.codePointAt(0) ?? 0;
    // 0x00 is reserved as the field separator in MSC GO data, so we
    // exclude it explicitly even though it sits below the printable
    // range. Anything outside printable-ASCII is silently dropped.
    if (code >= 0x20 && code <= 0x7E) out.push(code);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Public builders
// ---------------------------------------------------------------------------

export interface MscGoOptions {
  /** Cue number string. Optional — bare GO with no body is valid MSC. */
  cueNumber?: string;
  /** Cue list identifier (e.g., a separate list of cues on the receiver). */
  cueList?: string;
  /** Cue path — vendor-specific routing within the receiver. */
  cuePath?: string;
}

/**
 * Build an MSC GO message. The body is `cueNumber [00 cueList [00 cuePath]]`
 * — the trailing fields are only emitted when present. All three fields
 * are ASCII; non-printable characters are silently dropped (see
 * `asciiOrEmpty`). Returns the complete SysEx packet, ready to hand to
 * `MIDIOutput.send(...)`.
 */
export function buildMscGo(
  deviceId: number,
  cmdFormat: CommandFormatValue,
  options: MscGoOptions = {}
): Uint8Array {
  const body: number[] = [];
  const cueNumber = asciiOrEmpty(options.cueNumber);
  body.push(...cueNumber);
  // Append optional list / path with leading 00 separators. These are only
  // emitted when the field is populated — the receiver-side parsers we've
  // tested against treat trailing zeros as malformed, so we keep the
  // packet tight.
  const list = asciiOrEmpty(options.cueList);
  const path = asciiOrEmpty(options.cuePath);
  if (list.length > 0 || path.length > 0) {
    body.push(0x00, ...list);
  }
  if (path.length > 0) {
    body.push(0x00, ...path);
  }
  return buildMscRaw(deviceId, cmdFormat, Command.GO, body);
}

/** Bare STOP — no body. Halts the most-recent GO on the receiver. */
export function buildMscStop(deviceId: number, cmdFormat: CommandFormatValue): Uint8Array {
  return buildMscRaw(deviceId, cmdFormat, Command.STOP, []);
}

/** Bare RESUME — no body. Continues a STOP'd cue. */
export function buildMscResume(deviceId: number, cmdFormat: CommandFormatValue): Uint8Array {
  return buildMscRaw(deviceId, cmdFormat, Command.RESUME, []);
}

/**
 * Low-level builder. Exposed for callers that need a command MixMe doesn't
 * yet provide a typed helper for. The body is interpolated raw — caller is
 * responsible for ASCII / byte-range correctness.
 */
export function buildMscRaw(
  deviceId: number,
  cmdFormat: CommandFormatValue,
  command: CommandValue,
  body: number[] = []
): Uint8Array {
  const id = clampDeviceId(deviceId);
  const buf = new Uint8Array(6 + body.length);
  buf[0] = 0xF0;            // SysEx start
  buf[1] = 0x7F;            // universal real-time
  buf[2] = id;              // device id
  buf[3] = 0x02;            // MSC sub-id
  buf[4] = cmdFormat & 0x7F;
  buf[5] = command & 0x7F;
  for (let i = 0; i < body.length; i++) buf[6 + i] = body[i] & 0x7F;
  // Append F7 — we left an extra trailing byte in the buffer for it. We
  // resize via slice rather than mutating buf in place because Uint8Array
  // doesn't grow, and we want the length to be exactly 6+body+1.
  const out = new Uint8Array(buf.length + 1);
  out.set(buf, 0);
  out[out.length - 1] = 0xF7;
  return out;
}
