/**
 * UTF-8 → ESC/POS code-page encoder.
 *
 * ESC/POS text is not UTF-8: the printer maps bytes 0x80–0xFF through a
 * selectable code page (`ESC t n`). This module finds the code page that can
 * represent each character and emits the minimal number of switch commands,
 * so receipts with `€`, accented Latin, Cyrillic, etc. print correctly instead
 * of as mojibake. Characters no configured page can represent become `?`.
 *
 * Ported from portakal (https://github.com/productdevbook/portakal) — MIT.
 */

/** An ESC/POS code page: its `ESC t` id and a Unicode → byte map for 0x80–0xFF. */
export interface CodePage {
  /** `ESC t` parameter value. */
  id: number;
  /** Human-readable name. */
  name: string;
  /** Unicode code point → byte value (0x80–0xFF range). */
  chars: Map<number, number>;
}

/** A run of bytes encoded with one code page (or ASCII, `codePage: -1`). */
export interface EncodedSegment {
  /** Code page to select (`ESC t n`), or `-1` for ASCII (no switch needed). */
  codePage: number;
  /** Encoded bytes. */
  data: Uint8Array;
}

function buildCharMap(mapping: [number, number][]): Map<number, number> {
  const map = new Map<number, number>();
  for (const [unicode, byte] of mapping) map.set(unicode, byte);
  return map;
}

/** CP437 — US/Standard Europe (the default on most printers). */
const CP437_CHARS: [number, number][] = [
  [0x00c7, 0x80], [0x00fc, 0x81], [0x00e9, 0x82], [0x00e2, 0x83],
  [0x00e4, 0x84], [0x00e0, 0x85], [0x00e5, 0x86], [0x00e7, 0x87],
  [0x00ea, 0x88], [0x00eb, 0x89], [0x00e8, 0x8a], [0x00ef, 0x8b],
  [0x00ee, 0x8c], [0x00ec, 0x8d], [0x00c4, 0x8e], [0x00c5, 0x8f],
  [0x00c9, 0x90], [0x00e6, 0x91], [0x00c6, 0x92], [0x00f4, 0x93],
  [0x00f6, 0x94], [0x00f2, 0x95], [0x00fb, 0x96], [0x00f9, 0x97],
  [0x00ff, 0x98], [0x00d6, 0x99], [0x00dc, 0x9a], [0x00a2, 0x9b],
  [0x00a3, 0x9c], [0x00a5, 0x9d], [0x00df, 0xe1], [0x00b5, 0xe6],
  [0x00f1, 0xa4], [0x00d1, 0xa5],
];

/** CP858 — multilingual with the Euro sign. */
const CP858_CHARS: [number, number][] = [...CP437_CHARS, [0x20ac, 0xd5]];

/** CP1252 — Windows Latin-1 (Western European). */
const CP1252_CHARS: [number, number][] = [
  [0x20ac, 0x80], [0x201a, 0x82], [0x0192, 0x83], [0x201e, 0x84],
  [0x2026, 0x85], [0x2020, 0x86], [0x2021, 0x87], [0x02c6, 0x88],
  [0x2030, 0x89], [0x0160, 0x8a], [0x2039, 0x8b], [0x0152, 0x8c],
  [0x017d, 0x8e], [0x2018, 0x91], [0x2019, 0x92], [0x201c, 0x93],
  [0x201d, 0x94], [0x2022, 0x95], [0x2013, 0x96], [0x2014, 0x97],
  [0x02dc, 0x98], [0x2122, 0x99], [0x0161, 0x9a], [0x203a, 0x9b],
  [0x0153, 0x9c], [0x017e, 0x9e], [0x0178, 0x9f],
  ...Array.from({ length: 96 }, (_, i) => [0x00a0 + i, 0xa0 + i] as [number, number]),
];

/** CP866 — Cyrillic. */
const CP866_CHARS: [number, number][] = [
  ...Array.from({ length: 32 }, (_, i) => [0x0410 + i, 0x80 + i] as [number, number]),
  ...Array.from({ length: 16 }, (_, i) => [0x0430 + i, 0xa0 + i] as [number, number]),
  ...Array.from({ length: 16 }, (_, i) => [0x0440 + i, 0xe0 + i] as [number, number]),
  [0x0401, 0xf0], [0x0451, 0xf1], [0x0404, 0xf2], [0x0454, 0xf3],
  [0x0407, 0xf4], [0x0457, 0xf5], [0x040e, 0xf6], [0x045e, 0xf7],
];

/** CP857 — Turkish. */
const CP857_CHARS: [number, number][] = [
  ...CP437_CHARS.filter(([u]) => u !== 0x00df),
  [0x011e, 0xa0], [0x011f, 0xa1], [0x0130, 0x98], [0x0131, 0x8d],
  [0x015e, 0x9e], [0x015f, 0x9f],
];

/** Available code pages, in lookup priority order. */
export const CODE_PAGES: CodePage[] = [
  { id: 0, name: "CP437", chars: buildCharMap(CP437_CHARS) },
  { id: 19, name: "CP858", chars: buildCharMap(CP858_CHARS) },
  { id: 16, name: "CP1252", chars: buildCharMap(CP1252_CHARS) },
  { id: 17, name: "CP866", chars: buildCharMap(CP866_CHARS) },
  { id: 13, name: "CP857", chars: buildCharMap(CP857_CHARS) },
];

function findCodePage(codePoint: number): { cpId: number; byte: number } | null {
  for (const cp of CODE_PAGES) {
    const byte = cp.chars.get(codePoint);
    if (byte !== undefined) return { cpId: cp.id, byte };
  }
  return null;
}

/**
 * Encode text into byte segments, switching code pages only when required.
 * ASCII (0x20–0x7E, plus CR/LF) never needs a switch.
 */
export function encodeText(text: string): EncodedSegment[] {
  const segments: EncodedSegment[] = [];
  let currentCP = -1;
  let buffer: number[] = [];

  const flush = (): void => {
    if (buffer.length > 0) {
      segments.push({ codePage: currentCP, data: new Uint8Array(buffer) });
      buffer = [];
    }
  };

  for (let i = 0; i < text.length; i++) {
    const cp = text.codePointAt(i)!;

    if ((cp >= 0x20 && cp <= 0x7e) || cp === 0x0a || cp === 0x0d) {
      buffer.push(cp);
    } else {
      const result = findCodePage(cp);
      if (result) {
        if (result.cpId !== currentCP) {
          flush();
          currentCP = result.cpId;
        }
        buffer.push(result.byte);
      } else {
        buffer.push(0x3f); // '?'
      }
    }

    if (cp > 0xffff) i++; // skip the surrogate pair's low half
  }

  flush();
  return segments;
}

/** Encode text with the `ESC t` code-page switches included — printer-ready bytes. */
export function encodeTextForPrinter(text: string): Uint8Array {
  const chunks: Uint8Array[] = [];
  for (const seg of encodeText(text)) {
    if (seg.codePage >= 0) chunks.push(new Uint8Array([0x1b, 0x74, seg.codePage]));
    chunks.push(seg.data);
  }

  let total = 0;
  for (const c of chunks) total += c.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

/** True when every character is printable ASCII (CR/LF allowed). */
export function isASCII(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const cp = text.charCodeAt(i);
    if (cp < 0x20 || cp > 0x7e) {
      if (cp !== 0x0a && cp !== 0x0d) return false;
    }
  }
  return true;
}

/** True when a character can be represented as ASCII or by some code page. */
export function canEncode(codePoint: number): boolean {
  if ((codePoint >= 0x20 && codePoint <= 0x7e) || codePoint === 0x0a || codePoint === 0x0d) {
    return true;
  }
  return findCodePage(codePoint) !== null;
}
