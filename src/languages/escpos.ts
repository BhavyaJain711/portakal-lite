/**
 * ESC/POS compiler.
 *
 * Two layout modes:
 *  - "flow" (default): standard mode, line by line. Text flows; `x` is only a
 *    line-relative `ESC $` offset. Right for receipts.
 *  - "page": page mode (`ESC L`). Each element is placed at absolute `x`/`y`
 *    with `ESC $` / `GS $` inside a print area set by `ESC W`, buffered, then
 *    printed by `ESC FF`. This is how text and graphics print side by side, and
 *    how an absolute label layout is honoured on a receipt printer.
 *
 * Barcodes and QR codes can go out two ways, chosen per element via
 * `options.render`:
 *  - "native" (default): the printer's own encoder (`GS k` / `GS ( k`). Small
 *    output, but only a fixed symbology set and firmware support varies.
 *  - "raster": encoded on the host (etiket) and sent as a `GS v 0` bitmap.
 *    Larger, but identical on every ESC/POS printer.
 * Symbologies with no native command always use the raster path.
 *
 * Ported from portakal (https://github.com/productdevbook/portakal) — MIT.
 */

import type { LabelElement, MonochromeBitmap, ResolvedLabel } from "../types.js";
import { TSC_DOT_FONTS } from "../types.js";
import { rasterizeElement } from "../raster.js";
import { encodeTextForPrinter } from "../encoding.js";
import { InvalidConfigError } from "../errors.js";

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

/**
 * Built-in character cell sizes in dots (width × height).
 *
 * Standard ESC/POS has no scalable font: `GS !` can only magnify one of these
 * fixed cells by a whole number. Font A (12×24) is the default; Font B (9×17)
 * is finer, so short rows quantize less and leave less dead space.
 *
 * Font C (8×16) is defined by the spec but not every printer implements it, so
 * it is never selected automatically — mapping to a cell the hardware ignores
 * would size text for one shape and print another.
 */
export const ESCPOS_FONT_CELLS = {
  A: { w: 12, h: 24 },
  B: { w: 9, h: 17 },
  C: { w: 8, h: 16 },
} as const;

export type ESCPOSFont = keyof typeof ESCPOS_FONT_CELLS;

/** Fonts we will select automatically: the two every ESC/POS printer has. */
const PORTABLE_ESC_POS_FONTS: ESCPOSFont[] = ["A", "B"];

/**
 * The ESC/POS built-in font whose cell is closest to a TSC font id.
 *
 * Returns `null` for font "0" (scalable) and for "no font chosen": those carry
 * no fixed TSC cell to match, so the caller's default should be used instead —
 * that is what lets a page-mode template keep its finer default cell.
 *
 * Fonts "1"–"8" are fixed-pitch cells, so the nearest ESC/POS shape is a
 * principled match: a template that asked for a small font gets the small cell.
 */
export function escposFontForTsc(font: string | undefined): ESCPOSFont | null {
  if (!font || font === "0") return null;
  const tsc = TSC_DOT_FONTS[font as keyof typeof TSC_DOT_FONTS];
  if (!tsc) return null;

  let best: ESCPOSFont = "A";
  let bestScore = Infinity;
  for (const name of PORTABLE_ESC_POS_FONTS) {
    const cell = ESCPOS_FONT_CELLS[name];
    // Manhattan distance in dot space, with ties going to the finer cell
    // (smaller area) so the least space is wasted by integer quantization.
    const score = Math.abs(cell.w - tsc.w) + Math.abs(cell.h - tsc.h);
    const finer = cell.w * cell.h < ESCPOS_FONT_CELLS[best].w * ESCPOS_FONT_CELLS[best].h;
    if (score < bestScore || (score === bestScore && finer)) {
      best = name;
      bestScore = score;
    }
  }
  return best;
}

/** Native barcode `GS k` function-B identifier, or null when we must rasterize. */
const NATIVE_BARCODE: Record<string, number> = {
  upca: 65,
  upce: 66,
  ean13: 67,
  ean8: 68,
  code39: 69,
  itf: 70,
  codabar: 71,
  code93: 72,
  code128: 73,
};

/** QR error-correction level → `GS ( k` parameter. */
const QR_ECC: Record<string, number> = { L: 48, M: 49, Q: 50, H: 51 };

/**
 * Clamp a character-size multiplier to the ESC/POS printable range (1–8).
 * `GS !` encodes each axis in 3 bits, so 8 is the hardware ceiling.
 */
function magOf(value: number | undefined): number {
  if (value == null || !Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(8, Math.round(value)));
}

/** `ESC M` parameter for a font name, or null when none is requested. */
function escposFontCode(font: ESCPOSFont | undefined): number | null {
  if (!font) return null;
  return font === "B" ? 1 : 0;
}

function alignByte(align: string | undefined): number {
  switch (align) {
    case "center":
      return 1;
    case "right":
      return 2;
    default:
      return 0;
  }
}

/** Bytes for native barcode data: ESC/POS has no escaping, so strip control chars. */
function printableBytes(text: string): Uint8Array {
  const out: number[] = [];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c >= 0x20 && c <= 0x7e) out.push(c);
  }
  return Uint8Array.from(out);
}

class ByteBuffer {
  private readonly chunks: Uint8Array[] = [];

  write(...bytes: number[]): void {
    this.chunks.push(Uint8Array.from(bytes));
  }

  writeBytes(data: Uint8Array): void {
    this.chunks.push(data);
  }

  writeText(text: string): void {
    this.chunks.push(encodeTextForPrinter(text));
  }

  toUint8Array(): Uint8Array {
    let total = 0;
    for (const c of this.chunks) total += c.length;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of this.chunks) {
      out.set(c, offset);
      offset += c.length;
    }
    return out;
  }
}

/** Emit a `GS v 0` raster image (1 = black, MSB-first — matches MonochromeBitmap). */
function writeRaster(buf: ByteBuffer, bmp: MonochromeBitmap): void {
  buf.write(ESC, 0x33, 0); // ESC 3 0 — line spacing 0 so the image isn't padded
  buf.write(
    GS, 0x76, 0x30, 0, // GS v 0 m=0
    bmp.bytesPerRow & 0xff, (bmp.bytesPerRow >> 8) & 0xff,
    bmp.height & 0xff, (bmp.height >> 8) & 0xff,
  );
  buf.writeBytes(bmp.data);
  buf.write(ESC, 0x32); // ESC 2 — restore default line spacing
}

/** Emit a native `GS k` barcode. Returns false if the symbology isn't native. */
function writeNativeBarcode(
  buf: ByteBuffer,
  symbology: string,
  content: string,
  opts: { height?: number; moduleWidth?: number; readable?: boolean },
): boolean {
  const m = NATIVE_BARCODE[symbology.toLowerCase()];
  if (m === undefined) return false;

  const data = printableBytes(content);
  if (data.length === 0) return false;

  buf.write(GS, 0x68, Math.max(1, Math.min(255, Math.round(opts.height ?? 80)))); // GS h — height
  buf.write(GS, 0x77, Math.max(1, Math.min(6, Math.round(opts.moduleWidth ?? 2)))); // GS w — width
  buf.write(GS, 0x48, opts.readable === false ? 0 : 2); // GS H — HRI below
  buf.write(GS, 0x66, 0); // GS f — font A

  // Function B: GS k m n d1…dn (n = byte count). m >= 65.
  buf.write(GS, 0x6b, m, data.length);
  buf.writeBytes(data);
  return true;
}

/** Emit a native `GS ( k` QR code (Epson model 2). Returns false on empty content. */
function writeNativeQr(
  buf: ByteBuffer,
  content: string,
  opts: { cellSize?: number; ecc?: "L" | "M" | "Q" | "H" },
): boolean {
  const data = printableBytes(content);
  if (data.length === 0) return false;

  // Select model 2.
  buf.write(GS, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00);
  // Module size 1–16.
  buf.write(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, Math.max(1, Math.min(16, Math.round(opts.cellSize ?? 6))));
  // Error correction level: pL pH cn fn n → 3 data bytes, no trailer.
  buf.write(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, QR_ECC[opts.ecc ?? "M"] ?? 49);
  // Store data: length includes the 3-byte header (0x31 0x50 0x30).
  const len = data.length + 3;
  buf.write(GS, 0x28, 0x6b, len & 0xff, (len >> 8) & 0xff, 0x31, 0x50, 0x30);
  buf.writeBytes(data);
  // Print the symbol.
  buf.write(GS, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30);
  return true;
}

/** Compiler state shared across elements, so redundant commands are skipped. */
interface Ctx {
  /** Last alignment byte emitted (0 = left, the printer default). */
  align: number;
  /** Font currently selected (0 = A, 1 = B), so `ESC M` is only sent on change. */
  font?: number;
}

/** Compilation options threaded through element handling. */
interface ElementCtx {
  /**
   * Page mode: positions are absolute and the printer buffers the page, so
   * line feeds and alignment commands must not be emitted — they would move
   * the cursor away from the next element's explicit position.
   */
  page?: boolean;
}

function compileElement(el: LabelElement, buf: ByteBuffer, ctx: Ctx, ec: ElementCtx = {}): void {
  const page = ec.page === true;

  switch (el.type) {
    case "text": {
      const o = el.options;
      const align = alignByte(o.align);

      // Pick the built-in font this element asked for, matched from its TSC
      // font id, so a template's font choice survives to the receipt printer.
      // Emitted only when it differs from what is already selected.
      const wanted = escposFontCode(o.escposFont);
      if (wanted !== null && wanted !== ctx.font) {
        buf.write(ESC, 0x4d, wanted);
        ctx.font = wanted;
      }

      if (!page && o.x != null && o.x > 0) {
        // Absolute horizontal position for the current line: ESC $ nL nH.
        const x = Math.round(o.x);
        buf.write(ESC, 0x24, x & 0xff, (x >> 8) & 0xff);
      }

      // In page mode the position is already absolute; `ESC a` would only
      // shift the text within the print area and fight the explicit x.
      if (!page && align !== ctx.align) {
        buf.write(ESC, 0x61, align);
        ctx.align = align;
      }
      if (o.bold) buf.write(ESC, 0x45, 1);
      if (o.underline) buf.write(ESC, 0x2d, 1);

      // `GS ! n` packs width and height magnification into one byte
      // (high nibble = width, low = height), each 1–8.
      //
      // `size` is the vertical multiplier and `xScale` the horizontal one, both
      // in units of the printer's font cell. Font A is 12×24 dots, so a caller
      // sizing text for a cell (the template autoscaler) gets the same coverage
      // here as on TSC/ZPL. Honour xScale too — using `size` for both axes
      // would stretch every glyph into a square and overflow the line.
      const hMag = magOf(o.size);
      const wMag = o.xScale != null ? magOf(o.xScale) : hMag;
      if (wMag > 1 || hMag > 1) {
        buf.write(GS, 0x21, ((wMag - 1) & 0x07) << 4 | ((hMag - 1) & 0x07));
      }
      if (o.reverse) buf.write(GS, 0x42, 1);

      buf.writeText(el.content);
      if (!page) buf.write(LF);

      if (o.reverse) buf.write(GS, 0x42, 0);
      if (wMag > 1 || hMag > 1) buf.write(GS, 0x21, 0);
      if (o.underline) buf.write(ESC, 0x2d, 0);
      if (o.bold) buf.write(ESC, 0x45, 0);
      break;
    }

    case "image":
      writeRaster(buf, el.bitmap);
      break;

    case "barcode": {
      const o = el.options;
      if (o.render !== "raster") {
        const done = writeNativeBarcode(buf, el.symbology, el.content, {
          height: o.height,
          moduleWidth: o.moduleWidth,
          readable: o.readable,
        });
        if (done) {
          if (!page && o.readable !== false) buf.write(LF);
          break;
        }
      }
      writeRaster(buf, rasterizeElement(el));
      if (o.readable !== false) {
        // Rasterizing drops the human-readable line; print it under the image.
        buf.writeText(el.content);
        if (!page) buf.write(LF);
      }
      break;
    }

    case "qrcode": {
      const o = el.options;
      if (o.render !== "raster") {
        const done = writeNativeQr(buf, el.content, { cellSize: o.cellSize, ecc: o.ecc });
        if (done) break;
      }
      writeRaster(buf, rasterizeElement(el));
      break;
    }

    case "matrix":
      writeRaster(buf, rasterizeElement(el));
      break;

    case "line":
    case "box":
    case "circle":
    case "ellipse":
    case "reverse":
    case "erase":
      // Geometry has no portable ESC/POS equivalent; a receipt is built from
      // text/barcodes/images. (Templates that need rules can use text.)
      break;

    case "raw":
      if (typeof el.content === "string") buf.writeText(el.content);
      else buf.writeBytes(el.content);
      break;
  }
}

/**
 * Compile a resolved label to an ESC/POS byte stream in standard ("flow")
 * mode: one element per line, top to bottom. The stream starts with `ESC @`
 * (initialize) and is ready to send to the printer.
 */
export function compileToESCPOS(label: ResolvedLabel): Uint8Array {
  const buf = new ByteBuffer();
  buf.write(ESC, 0x40);
  // `ESC @` resets the printer, so it starts left-aligned in Font A.
  const ctx: Ctx = { align: 0 };
  // Label-wide default; per-element fonts override it as they are reached.
  writeFontSelect(buf, label, ctx);
  for (const el of label.elements) compileElement(el, buf, ctx);
  return buf.toUint8Array();
}

/** `ESC M n` selects a built-in font (0 = A, 1 = B). Font A is the default. */
function writeFontSelect(buf: ByteBuffer, label: ResolvedLabel, ctx: Ctx): void {
  const code = escposFontCode(label.escposFont);
  if (code != null) {
    buf.write(ESC, 0x4d, code);
    ctx.font = code;
  }
}

/**
 * Compile a resolved label to ESC/POS **page mode** (`ESC L` … `ESC FF`).
 *
 * Each element is placed at its absolute `x`/`y`:
 *  - `ESC $ nL nH` sets the horizontal position in dots,
 *  - `GS $ nL nH` sets the vertical position in dots,
 *  - `ESC T 0` fixes the origin at the top-left so both axes read naturally.
 *
 * The printer buffers everything and renders the page on `ESC FF`, so images,
 * text and symbols can overlap or sit side by side — the mechanism a receipt
 * printer uses for an absolute layout.
 *
 * Requires a finite label height; throw rather than silently clipping.
 */
export function compileToESCPOSPage(label: ResolvedLabel): Uint8Array {
  if (!(label.heightDots > 0)) {
    throw new InvalidConfigError(
      'ESC/POS layout "page" requires a label height (page mode needs a print area)',
    );
  }

  const buf = new ByteBuffer();
  buf.write(ESC, 0x40); // ESC @ — initialize
  const ctx: Ctx = { align: 0 };
  writeFontSelect(buf, label, ctx); // ESC M — built-in font, before any text

  // GS P — motion units. With both set to the DPI, 1 unit = 1 dot, so ESC W /
  // ESC $ / GS $ take plain dot coordinates on any 203-dpi-class printer.
  const dpi = Math.max(1, Math.min(255, Math.round(label.dpi)));
  buf.write(GS, 0x50, dpi & 0xff, dpi & 0xff);

  buf.write(ESC, 0x4c); // ESC L — enter page mode

  // ESC W — print area: origin (0,0), size = the whole label.
  const w = Math.min(0xffff, Math.round(label.widthDots));
  const h = Math.min(0xffff, Math.round(label.heightDots));
  buf.write(
    ESC, 0x57,
    0, 0, 0, 0,
    w & 0xff, (w >> 8) & 0xff,
    h & 0xff, (h >> 8) & 0xff,
  );
  buf.write(ESC, 0x54, 0); // ESC T 0 — origin top-left, printing left→right

  for (const el of label.elements) {
    const pos = elementPosition(el);
    if (pos) {
      const x = Math.max(0, Math.min(0xffff, Math.round(pos.x)));
      const y = Math.max(0, Math.min(0xffff, Math.round(pos.y)));
      buf.write(ESC, 0x24, x & 0xff, (x >> 8) & 0xff); // ESC $ — absolute x
      buf.write(GS, 0x24, y & 0xff, (y >> 8) & 0xff); // GS $ — absolute y
    }
    compileElement(el, buf, ctx, { page: true });
  }

  buf.write(ESC, 0x0c); // ESC FF — print the buffered page
  buf.write(ESC, 0x53); // ESC S — return to standard mode
  return buf.toUint8Array();
}

/** The `x`/`y` an element requested, when it has them. */
function elementPosition(el: LabelElement): { x: number; y: number } | null {
  switch (el.type) {
    case "text":
    case "image":
    case "barcode":
    case "qrcode":
    case "matrix": {
      const o = el.options as { x?: number; y?: number };
      if (o.x == null && o.y == null) return null;
      return { x: o.x ?? 0, y: o.y ?? 0 };
    }
    case "box":
    case "line":
    case "circle":
    case "ellipse":
    case "reverse":
    case "erase": {
      const o = el.options as { x?: number; y?: number; y1?: number };
      const y = o.y ?? o.y1;
      if (o.x == null && y == null) return null;
      return { x: o.x ?? 0, y: y ?? 0 };
    }
    default:
      return null;
  }
}


/** Default Font-A characters per line for a paper width in millimetres. */
export function defaultCharsPerLine(widthMM: number): number {
  return widthMM >= 70 ? 48 : 32;
}
