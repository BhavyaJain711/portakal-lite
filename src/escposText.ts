/**
 * Render a compiled ESC/POS byte stream for display.
 *
 * The stream is mostly binary command bytes, so decoding it as text is
 * unreadable. This recognises the commands this library emits and prints them
 * as compact tokens (`[align:center]`, `[bold]`, `[raster 576×120]`, …) with
 * text content kept verbatim — safe to show in a UI or log.
 *
 * Display helper only: never send its output to a printer in place of the
 * bytes returned by `escpos.compile`.
 */

/** Recognise one command at `pos`; return its display text and new position. */
function readCommand(bytes: Uint8Array, pos: number): { text: string; next: number } | null {
  const b = bytes[pos]!;
  const b1 = bytes[pos + 1];

  // ESC @ — initialize
  if (b === 0x1b && b1 === 0x40) return { text: "[init]", next: pos + 2 };
  // ESC L / ESC S — enter / leave page mode
  if (b === 0x1b && b1 === 0x4c) return { text: "[page-mode]", next: pos + 2 };
  if (b === 0x1b && b1 === 0x53) return { text: "[/page-mode]", next: pos + 2 };
  // ESC FF — print the buffered page
  if (b === 0x1b && b1 === 0x0c) return { text: "[print-page]", next: pos + 2 };
  // ESC W xL xH yL yH dxL dxH dyL dyH — page-mode print area
  if (b === 0x1b && b1 === 0x57 && pos + 9 < bytes.length) {
    const x = bytes[pos + 2]! | (bytes[pos + 3]! << 8);
    const y = bytes[pos + 4]! | (bytes[pos + 5]! << 8);
    const dx = bytes[pos + 6]! | (bytes[pos + 7]! << 8);
    const dy = bytes[pos + 8]! | (bytes[pos + 9]! << 8);
    return { text: `[area ${dx}x${dy} @${x},${y}]`, next: pos + 10 };
  }
  // ESC T n — print direction in page mode
  if (b === 0x1b && b1 === 0x54 && pos + 2 < bytes.length) {
    return { text: `[dir:${bytes[pos + 2]}]`, next: pos + 3 };
  }
  // GS P x y — motion units
  if (b === 0x1d && b1 === 0x50 && pos + 3 < bytes.length) {
    return { text: `[units:${bytes[pos + 2]},${bytes[pos + 3]}]`, next: pos + 4 };
  }
  // GS $ nL nH — absolute vertical position (page mode)
  if (b === 0x1d && b1 === 0x24 && pos + 3 < bytes.length) {
    return { text: `[y:${bytes[pos + 2]! | (bytes[pos + 3]! << 8)}]`, next: pos + 4 };
  }
  // ESC a n — alignment
  if (b === 0x1b && b1 === 0x61 && pos + 2 < bytes.length) {
    const n = bytes[pos + 2]!;
    return { text: `[align:${n === 1 ? "center" : n === 2 ? "right" : "left"}]`, next: pos + 3 };
  }
  // ESC $ nL nH — absolute position
  if (b === 0x1b && b1 === 0x24 && pos + 3 < bytes.length) {
    return { text: `[x:${bytes[pos + 2]! | (bytes[pos + 3]! << 8)}]`, next: pos + 4 };
  }
  // ESC E n — bold
  if (b === 0x1b && b1 === 0x45 && pos + 2 < bytes.length) {
    return { text: bytes[pos + 2] ? "[bold]" : "[/bold]", next: pos + 3 };
  }
  // ESC - n — underline
  if (b === 0x1b && b1 === 0x2d && pos + 2 < bytes.length) {
    return { text: bytes[pos + 2] ? "[underline]" : "[/underline]", next: pos + 3 };
  }
  // ESC t n — select code page
  if (b === 0x1b && b1 === 0x74 && pos + 2 < bytes.length) {
    return { text: `[cp:${bytes[pos + 2]}]`, next: pos + 3 };
  }
  // ESC 3 n / ESC 2 — line spacing
  if (b === 0x1b && b1 === 0x33 && pos + 2 < bytes.length) return { text: "", next: pos + 3 };
  if (b === 0x1b && b1 === 0x32) return { text: "", next: pos + 2 };
  // GS ! n — character size
  if (b === 0x1d && b1 === 0x21 && pos + 2 < bytes.length) {
    const n = bytes[pos + 2]!;
    const w = ((n >> 4) & 0x07) + 1;
    const h = (n & 0x07) + 1;
    return { text: w === 1 && h === 1 ? "[/size]" : `[size ${w}x${h}]`, next: pos + 3 };
  }
  // GS B n — reverse
  if (b === 0x1d && b1 === 0x42 && pos + 2 < bytes.length) {
    return { text: bytes[pos + 2] ? "[reverse]" : "[/reverse]", next: pos + 3 };
  }
  // GS v 0 — raster image
  if (b === 0x1d && b1 === 0x76 && bytes[pos + 2] === 0x30 && pos + 7 < bytes.length) {
    const w = bytes[pos + 4]! | (bytes[pos + 5]! << 8);
    const h = bytes[pos + 6]! | (bytes[pos + 7]! << 8);
    return { text: `[raster ${w * 8}×${h}]`, next: pos + 8 + w * h };
  }
  // GS h n / GS w n / GS H n / GS f n — barcode setup
  if (b === 0x1d && (b1 === 0x68 || b1 === 0x77 || b1 === 0x48 || b1 === 0x66) && pos + 2 < bytes.length) {
    return { text: "", next: pos + 3 };
  }
  // GS k m n d1…dn — native barcode (function B)
  if (b === 0x1d && b1 === 0x6b && pos + 3 < bytes.length) {
    const m = bytes[pos + 2]!;
    const n = bytes[pos + 3]!;
    if (m >= 65) {
      const data = decodeAscii(bytes.subarray(pos + 4, pos + 4 + n));
      return { text: `[barcode m=${m} "${data}"]`, next: pos + 4 + n };
    }
    return { text: "[barcode]", next: pos + 3 };
  }
  // GS ( k — QR / 2D symbol group: GS ( k pL pH cn fn [params]
  // Total size = 3 (GS ( k) + 2 (pL pH) + len.
  if (b === 0x1d && b1 === 0x28 && bytes[pos + 2] === 0x6b && pos + 5 < bytes.length) {
    const len = bytes[pos + 3]! | (bytes[pos + 4]! << 8);
    const fn = bytes[pos + 6]; // 'A' (0x41) = model, 'P' = store, 'Q' = print
    const tag = fn === 0x41 ? "qrcode" : "2d";
    return { text: `[${tag}]`, next: pos + 5 + len };
  }

  return null;
}

function decodeAscii(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : "?";
  return out;
}

function hex2(b: number): string {
  return b.toString(16).padStart(2, "0").toUpperCase();
}

/** Render an ESC/POS byte stream as readable display text. */
export function formatESCPOSBytes(bytes: Uint8Array): string {
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const cmd = readCommand(bytes, i);
    if (cmd) {
      out += cmd.text;
      i = cmd.next;
      continue;
    }

    const b = bytes[i]!;
    if (b === 0x0a) {
      out += "\n";
      i++;
      continue;
    }
    if (b >= 0x20 && b <= 0x7e) {
      out += String.fromCharCode(b);
      i++;
      continue;
    }

    // Unknown control/binary run — collapse long runs, escape short ones.
    let j = i;
    while (j < bytes.length && !(bytes[j]! >= 0x20 && bytes[j]! <= 0x7e) && bytes[j] !== 0x0a && !readCommand(bytes, j)) {
      j++;
    }
    if (j === i) j = i + 1; // avoid an infinite loop on a false negative
    if (j - i >= 32) out += `<${j - i} bytes of binary data>`;
    else for (let k = i; k < j; k++) out += `\\x${hex2(bytes[k]!)}`;
    i = j;
  }
  return out;
}

/**
 * Render an ESC/POS byte stream as a C-style escaped string — the form you
 * can hand to a shell or any `printf`-like helper to reproduce the exact bytes:
 *
 *   const s = toEscapeString(escpos.compile(receipt));
 *   // '\\x1B\\x40Hello\\x0A'
 *   // $ printf '%b' '\x1B\x40Hello\x0A' > receipt.bin
 *
 * Command bytes are escaped as a unit (`\x1B\x40`, not `\x1B@`), so the string
 * reads the way the protocol does; only genuine text stays literal. The result
 * is **lossless** — unlike `formatESCPOSBytes`, nothing is elided — so decoding
 * it reproduces the input exactly. Use it to carry the stream through a text
 * channel, log it, or paste it where a `.bin` is expected.
 *
 * Prefer sending the `Uint8Array` directly when you can — this is for the
 * cases where only text can be carried.
 */
export function toEscapeString(
  bytes: Uint8Array,
  options: { upperCase?: boolean } = {},
): string {
  const hex = (b: number): string =>
    options.upperCase === false ? hex2(b).toLowerCase() : hex2(b);

  /** Escape every byte of a span (a command or binary payload). */
  const escapeAll = (from: number, to: number): string => {
    let s = "";
    for (let k = from; k < to; k++) {
      const b = bytes[k]!;
      if (b === 0x0a) s += "\\n";
      else if (b === 0x0d) s += "\\r";
      else if (b === 0x09) s += "\\t";
      else if (b === 0x5c) s += "\\\\";
      else s += `\\x${hex(b)}`;
    }
    return s;
  };

  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const cmd = readCommand(bytes, i);
    if (cmd) {
      out += escapeAll(i, cmd.next);
      i = cmd.next;
      continue;
    }

    const b = bytes[i]!;
    if (b === 0x0a) out += "\\n";
    else if (b === 0x0d) out += "\\r";
    else if (b === 0x09) out += "\\t";
    else if (b === 0x5c) out += "\\\\"; // backslash must be escaped first
    else if (b >= 0x20 && b <= 0x7e) out += String.fromCharCode(b);
    else out += `\\x${hex(b)}`;
    i++;
  }
  return out;
}

/**
 * Inverse of `toEscapeString` — parse a C-style escaped string back into bytes.
 * Accepts `\xHH`, `\n`, `\r`, `\t`, `\0`, `\\` and literal printable ASCII.
 * Throws on a malformed escape so a typo can't silently produce wrong bytes.
 */
export function fromEscapeString(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch !== "\\") {
      const code = text.charCodeAt(i);
      if (code > 0x7f) {
        throw new Error(
          `fromEscapeString: non-ASCII character "${ch}" (offset ${i}) — escape it as \\xHH`,
        );
      }
      out.push(code);
      continue;
    }

    const next = text[i + 1];
    if (next === undefined) throw new Error("fromEscapeString: trailing backslash");
    if (next === "x" || next === "X") {
      const hex = text.slice(i + 2, i + 4);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) {
        throw new Error(`fromEscapeString: malformed \\x escape "\\x${hex}" at offset ${i}`);
      }
      out.push(parseInt(hex, 16));
      i += 3;
      continue;
    }
    const simple: Record<string, number> = { n: 0x0a, r: 0x0d, t: 0x09, "0": 0x00, "\\": 0x5c };
    const value = simple[next];
    if (value === undefined) {
      throw new Error(`fromEscapeString: unknown escape "\\${next}" at offset ${i}`);
    }
    out.push(value);
    i += 1;
  }
  return Uint8Array.from(out);
}
