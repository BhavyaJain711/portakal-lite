import { describe, expect, it } from "vitest";
import { escpos, formatESCPOSBytes, fromEscapeString, label, toEscapeString } from "../src/index.js";
import { compileToESCPOS, defaultCharsPerLine, escposFontForTsc } from "../src/index.js";
import type { MonochromeBitmap } from "../src/index.js";

const bytes = (buf: Uint8Array): number[] => Array.from(buf);

/** Locate `GS k m n` (native barcode) and return its index. */
function findNativeBarcode(arr: number[]): number {
  return arr.findIndex((b, i) => b === 0x1d && arr[i + 1] === 0x6b && (arr[i + 2] ?? 0) >= 65);
}

/** Locate a `GS ( k` QR block's start. */
function findQrGroup(arr: number[]): number {
  return arr.findIndex((b, i) => b === 0x1d && arr[i + 1] === 0x28 && arr[i + 2] === 0x6b);
}

describe("ESC/POS compiler", () => {
  it("initializes with ESC @ first", () => {
    const out = escpos.compile(label({ width: 80 }));
    expect(out[0]).toBe(0x1b);
    expect(out[1]).toBe(0x40);
  });

  it("returns a Uint8Array", () => {
    expect(escpos.compile(label({ width: 80 }))).toBeInstanceOf(Uint8Array);
  });

  it("emits text followed by a line feed", () => {
    const out = escpos.compile(label({ width: 80 }).text("Hello"));
    expect(new TextDecoder().decode(out)).toContain("Hello");
    expect(bytes(out)).toContain(0x0a);
  });

  it("emits alignment, bold, underline, size and reverse controls", () => {
    const out = bytes(escpos.compile(
      label({ width: 80 }).text("Hi", {
        align: "center",
        bold: true,
        underline: true,
        size: 2,
        reverse: true,
      }),
    ));
    // ESC a 1 — center
    expect(out.findIndex((b, i) => b === 0x1b && out[i + 1] === 0x61 && out[i + 2] === 1)).toBeGreaterThan(-1);
    // ESC E 1 — bold on
    expect(out.findIndex((b, i) => b === 0x1b && out[i + 1] === 0x45 && out[i + 2] === 1)).toBeGreaterThan(-1);
    // ESC - 1 — underline on
    expect(out.findIndex((b, i) => b === 0x1b && out[i + 1] === 0x2d && out[i + 2] === 1)).toBeGreaterThan(-1);
    // GS ! 0x11 — double width and height
    expect(out.findIndex((b, i) => b === 0x1d && out[i + 1] === 0x21 && out[i + 2] === 0x11)).toBeGreaterThan(-1);
    // GS B 1 — reverse on
    expect(out.findIndex((b, i) => b === 0x1d && out[i + 1] === 0x42 && out[i + 2] === 1)).toBeGreaterThan(-1);
  });

  it("caps the character-size magnification at 7", () => {
    const out = bytes(escpos.compile(label({ width: 80 }).text("Big", { size: 20 })));
    const idx = out.findIndex((b, i) => b === 0x1d && out[i + 1] === 0x21);
    expect(idx).toBeGreaterThan(-1);
    expect(out[idx + 2]).toBe(0x77); // ((7)<<4) | 7
  });

  it("emits a GS v 0 raster image with raw pixel bytes", () => {
    const bitmap: MonochromeBitmap = {
      data: Uint8Array.from([0xff, 0x00, 0xff, 0x00]),
      width: 8,
      height: 4,
      bytesPerRow: 1,
    };
    const out = bytes(escpos.compile(label({ width: 80 }).image(bitmap)));

    // ESC 3 0 — line spacing zero before the image
    expect(out.findIndex((b, i) => b === 0x1b && out[i + 1] === 0x33 && out[i + 2] === 0)).toBeGreaterThan(-1);
    // GS v 0 0 xL xH yL yH
    const raster = out.findIndex((b, i) => b === 0x1d && out[i + 1] === 0x76 && out[i + 2] === 0x30);
    expect(raster).toBeGreaterThan(-1);
    expect(out[raster + 4]).toBe(1); // width in bytes
    expect(out[raster + 6]).toBe(4); // height
    // Raw pixels immediately follow — not ASCII, not transformed.
    expect(out.slice(raster + 8, raster + 12)).toEqual([0xff, 0x00, 0xff, 0x00]);
    // ESC 2 — restore line spacing after
    expect(out.findIndex((b, i) => b === 0x1b && out[i + 1] === 0x32)).toBeGreaterThan(raster);
  });

  it("emits a native GS k barcode for code128 by default", () => {
    const out = bytes(escpos.compile(label({ width: 80 }).barcode("1234567890")));
    const idx = findNativeBarcode(out);
    expect(idx).toBeGreaterThan(-1);
    expect(out[idx + 2]).toBe(73); // CODE128
    expect(out[idx + 3]).toBe("1234567890".length); // byte count
    // No raster image in the stream.
    expect(out.findIndex((b, i) => b === 0x1d && out[i + 1] === 0x76)).toBe(-1);
  });

  it("maps native symbologies to their GS k identifiers", () => {
    const cases: [string, number][] = [
      ["ean13", 67],
      ["ean8", 68],
      ["upca", 65],
      ["code39", 69],
      ["itf", 70],
      ["code93", 72],
    ];
    for (const [symbology, m] of cases) {
      const out = bytes(escpos.compile(label({ width: 80 }).barcode("123456", { symbology })));
      const idx = findNativeBarcode(out);
      expect(idx, symbology).toBeGreaterThan(-1);
      expect(out[idx + 2], symbology).toBe(m);
    }
  });

  it("rasterizes a symbology with no native command", () => {
    const out = bytes(escpos.compile(label({ width: 80 }).barcode("123456", { symbology: "msi" })));
    expect(findNativeBarcode(out)).toBe(-1);
    expect(out.findIndex((b, i) => b === 0x1d && out[i + 1] === 0x76)).toBeGreaterThan(-1);
  });

  it("honors render:'raster' for a native symbology", () => {
    const out = bytes(escpos.compile(
      label({ width: 80 }).barcode("1234567890", { render: "raster" }),
    ));
    expect(findNativeBarcode(out)).toBe(-1);
    expect(out.findIndex((b, i) => b === 0x1d && out[i + 1] === 0x76)).toBeGreaterThan(-1);
  });

  it("prints human-readable text after a rasterized barcode", () => {
    const out = escpos.compile(label({ width: 80 }).barcode("ABC123", { render: "raster" }));
    expect(new TextDecoder().decode(out)).toContain("ABC123");
  });

  it("emits a native GS ( k QR block by default", () => {
    const out = bytes(escpos.compile(label({ width: 80 }).qrcode("https://example.com")));
    const idx = findQrGroup(out);
    expect(idx).toBeGreaterThan(-1);
    // Model 2 select: GS ( k 04 00 31 41 32 00
    expect(out.slice(idx, idx + 9)).toEqual([0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00]);
    // Data store: GS ( k pL pH 31 50 30 <data>
    expect(out).toContain(0x50);
    // Print symbol: GS ( k 03 00 31 51 30
    const printSeq = [0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30];
    expect(out.findIndex((_, i) => printSeq.every((v, k) => out[i + k] === v))).toBeGreaterThan(-1);
    // No raster fallback.
    expect(out.findIndex((b, i) => b === 0x1d && out[i + 1] === 0x76)).toBe(-1);
  });

  it("emits the five GS ( k groups with correct lengths", () => {
    const data = "https://example.com";
    const out = bytes(escpos.compile(label({ width: 80 }).qrcode(data)));

    // Walk every GS ( k group and check pL/pH against the consumed size.
    const groups: { len: number; fn: number; consumed: number }[] = [];
    for (let i = 0; i < out.length; i++) {
      if (out[i] === 0x1d && out[i + 1] === 0x28 && out[i + 2] === 0x6b) {
        const len = out[i + 3]! | (out[i + 4]! << 8);
        groups.push({ len, fn: out[i + 6]!, consumed: 5 + len });
        i += 4 + len;
      }
    }

    expect(groups).toHaveLength(5);
    // model (A), module size (C), ecc (E), store (P), print (Q)
    expect(groups.map((g) => g.fn)).toEqual([0x41, 0x43, 0x45, 0x50, 0x51]);
    // model/reserved = 4, size = 3, ecc = 3, store = data+3, print = 3
    expect(groups.map((g) => g.len)).toEqual([4, 3, 3, data.length + 3, 3]);
  });

  it("rasterizes the QR code when render:'raster'", () => {
    const out = bytes(escpos.compile(
      label({ width: 80 }).qrcode("https://example.com", { render: "raster" }),
    ));
    expect(findQrGroup(out)).toBe(-1);
    expect(out.findIndex((b, i) => b === 0x1d && b === 0x1d && out[i + 1] === 0x76)).toBeGreaterThan(-1);
  });

  it("emits a raster image for a matrix symbol", () => {
    const out = bytes(escpos.compile(label({ width: 80 }).datamatrix("DM-DATA")));
    expect(out.findIndex((b, i) => b === 0x1d && out[i + 1] === 0x76)).toBeGreaterThan(-1);
  });

  it("passes raw bytes through verbatim", () => {
    const raw = Uint8Array.from([0x1b, 0x70, 0x00, 0x32, 0x32]); // cash drawer kick
    const out = bytes(escpos.compile(label({ width: 80 }).raw(raw)));
    const idx = out.findIndex((b, i) => b === 0x1b && out[i + 1] === 0x70);
    expect(idx).toBeGreaterThan(-1);
    expect(out.slice(idx, idx + 5)).toEqual([0x1b, 0x70, 0x00, 0x32, 0x32]);
  });

  it("passes raw strings through with code-page encoding", () => {
    const out = escpos.compile(label({ width: 80 }).raw("Héllo"));
    // é needs a code page switch (ESC t).
    const arr = bytes(out);
    expect(arr.findIndex((b, i) => b === 0x1b && arr[i + 1] === 0x74)).toBeGreaterThan(-1);
  });

  it("escapes non-ASCII text through the code-page encoder", () => {
    const out = bytes(escpos.compile(label({ width: 80 }).text("Total: €10.00")));
    // ESC t 19 — CP858, which carries the Euro sign.
    expect(out.findIndex((b, i) => b === 0x1b && out[i + 1] === 0x74 && out[i + 2] === 19)).toBeGreaterThan(-1);
  });

  it("strips quotes/control chars from native barcode data", () => {
    const out = bytes(escpos.compile(label({ width: 80 }).barcode("12\n34")));
    const idx = findNativeBarcode(out);
    const n = out[idx + 3]!;
    const data = out.slice(idx + 4, idx + 4 + n);
    expect(data).toEqual([0x31, 0x32, 0x33, 0x34]);
  });

  it("compileToESCPOS(height-only) works without a label height", () => {
    const resolved = label({ width: 58, charsPerLine: 32 }).resolve();
    const out = compileToESCPOS(resolved);
    expect(out[0]).toBe(0x1b);
  });

  it("defaultCharsPerLine maps paper width to Font-A columns", () => {
    expect(defaultCharsPerLine(58)).toBe(32);
    expect(defaultCharsPerLine(80)).toBe(48);
  });
});

describe("ESC/POS per-font selection", () => {
  it("maps a TSC font id to the nearest portable built-in font", () => {
    // Small fixed cells (8×12, 14×19) are closest to Font B (9×17).
    expect(escposFontForTsc("1")).toBe("B");
    expect(escposFontForTsc("6")).toBe("B");
    // Larger cells (12×20, 16×24, …) are closest to Font A (12×24).
    expect(escposFontForTsc("2")).toBe("A");
    expect(escposFontForTsc("3")).toBe("A");
    // Scalable font "0" / no font has no fixed cell to match.
    expect(escposFontForTsc("0")).toBeNull();
    expect(escposFontForTsc(undefined)).toBeNull();
  });

  it("never maps to Font C, which not every printer implements", () => {
    for (const f of ["1", "2", "3", "4", "5", "6", "7", "8"]) {
      expect(escposFontForTsc(f)).not.toBe("C");
    }
  });

  it("emits ESC M per element when the font changes", () => {
    const out = bytes(
      escpos.compile(
        label({ width: 80 })
          .text("A-only", { font: "3", escposFont: "A" })
          .text("B-only", { font: "1", escposFont: "B" }),
      ),
    );
    // ESC M 0 then ESC M 1.
    const seq: number[] = [];
    for (let i = 0; i < out.length - 2; i++) if (out[i] === 0x1b && out[i + 1] === 0x4d) seq.push(out[i + 2]);
    expect(seq).toEqual([0, 1]);
  });

  it("skips a redundant ESC M when the font is unchanged", () => {
    const out = bytes(
      escpos.compile(
        label({ width: 80, escposFont: "B" })
          .text("one", { escposFont: "B" })
          .text("two", { escposFont: "B" }),
      ),
    );
    const seq: number[] = [];
    for (let i = 0; i < out.length - 2; i++) if (out[i] === 0x1b && out[i + 1] === 0x4d) seq.push(out[i + 2]);
    // One at stream start (label default), none repeated per element.
    expect(seq).toEqual([1]);
  });

  it("previews each element against its own font cell", () => {
    const svg = escpos.preview(
      label({ width: 80, height: 40, unit: "mm", layout: "page", escposFont: "B" })
        .text("AAAA", { x: 0, y: 0, size: 2, escposFont: "A" }) // 4 × 12 × 2 = 96
        .text("AAAA", { x: 0, y: 60, size: 2, escposFont: "B" }), // 4 × 9 × 2 = 72
    );
    expect(svg).toContain('textLength="96"');
    expect(svg).toContain('textLength="72"');
  });
});

describe("ESC/POS built-in font selection", () => {
  it("defaults to Font A and emits no ESC M", () => {
    const out = bytes(escpos.compile(label({ width: 80 }).text("Hi")));
    expect(out.slice(0, 2)).toEqual([0x1b, 0x40]); // ESC @
    expect(out[2]).not.toBe(0x1b); // no ESC M follows
  });

  it("selects Font B with ESC M 1 when escposFont is B", () => {
    const out = bytes(escpos.compile(label({ width: 80, escposFont: "B" }).text("Hi")));
    expect(out.slice(0, 5)).toEqual([0x1b, 0x40, 0x1b, 0x4d, 0x01]);
  });

  it("selects Font B in page mode too, before the print area", () => {
    const out = bytes(
      escpos.compile(label({ width: 80, height: 40, unit: "mm", layout: "page", escposFont: "B" }).text("Hi")),
    );
    expect(out.slice(0, 5)).toEqual([0x1b, 0x40, 0x1b, 0x4d, 0x01]);
    expect(out).toContain(0x4c); // ESC L — page mode still entered
  });

  it("sizes the page preview against the Font B cell (9×17)", () => {
    const build = (font: "A" | "B") =>
      label({ width: 80, height: 40, unit: "mm", layout: "page", escposFont: font })
        .text("AB", { x: 10, y: 10, size: 2 });
    // 2 chars × 9 dots × 2 mag = 36 wide; height 17 × 2 = 34.
    expect(escpos.preview(build("B"))).toContain('textLength="36"');
    // Font A: 2 × 12 × 2 = 48 wide; 24 × 2 = 48 tall.
    expect(escpos.preview(build("A"))).toContain('textLength="48"');
  });
});

describe("ESC/POS preview", () => {
  it("renders an SVG receipt with the text", () => {
    const svg = escpos.preview(label({ width: 80 }).text("ACME", { align: "center", bold: true }));
    expect(svg).toContain("<svg");
    expect(svg).toContain("ACME");
    expect(svg).toContain("— ESC/POS");
  });

  it("uses the configured charsPerLine for the preview width", () => {
    const svg = escpos.preview(label({ width: 80, charsPerLine: 32 }).text("Hi"));
    expect(svg).toContain("32 cols — ESC/POS");
  });

  it("escapes XML in preview text", () => {
    const svg = escpos.preview(label({ width: 80 }).text("<script>&"));
    expect(svg).not.toContain("<script>");
    expect(svg).toContain("&lt;script&gt;&amp;");
  });

  it("draws barcodes and QR codes as raster paths", () => {
    const svg = escpos.preview(label({ width: 80 }).barcode("1234567890").qrcode("https://x.io"));
    expect(svg).toContain("<path");
  });
});

describe("toEscapeString / fromEscapeString", () => {
  const esc = (b: number[]): string => toEscapeString(Uint8Array.from(b));

  it("escapes command bytes as a unit, leaving text literal", () => {
    const out = toEscapeString(
      escpos.compile(label({ width: 80 }).text("Hello from CUPS!", { size: 2 })),
    );
    expect(out).toBe("\\x1B\\x40\\x1D\\x21\\x11Hello from CUPS!\\n\\x1D\\x21\\x00");
  });

  it("matches the hand-written printf form from the docs", () => {
    expect(esc([0x1b, 0x40])).toBe("\\x1B\\x40");
    expect(esc([0x0a])).toBe("\\n");
    expect(esc([0x0d])).toBe("\\r");
    expect(esc([0x09])).toBe("\\t");
    expect(esc([0x5c])).toBe("\\\\");
  });

  it("is lossless for every byte value", () => {
    const all = Uint8Array.from({ length: 256 }, (_, i) => i);
    expect(Array.from(fromEscapeString(toEscapeString(all)))).toEqual(Array.from(all));
  });

  it("round-trips a real receipt with a raster image", () => {
    const bytes = escpos.compile(label({ width: 80 }).text("Hi").barcode("123456"));
    expect(Array.from(fromEscapeString(toEscapeString(bytes)))).toEqual(Array.from(bytes));
  });

  it("supports lowercase hex", () => {
    expect(toEscapeString(Uint8Array.from([0x1b, 0x40]), { upperCase: false })).toBe("\\x1b\\x40");
  });

  it("rejects a malformed escape", () => {
    expect(() => fromEscapeString("\\xZZ")).toThrow(/malformed/);
    expect(() => fromEscapeString("abc\\")).toThrow(/trailing backslash/);
    expect(() => fromEscapeString("\\q")).toThrow(/unknown escape/);
  });

  it("rejects raw non-ASCII input", () => {
    expect(() => fromEscapeString("café")).toThrow(/non-ASCII/);
  });
});

describe("formatESCPOSBytes", () => {
  it("renders commands as compact tokens and keeps text", () => {
    const text = formatESCPOSBytes(
      escpos.compile(label({ width: 80 }).text("Hello", { align: "center", bold: true })),
    );
    expect(text).toContain("[init]");
    expect(text).toContain("[align:center]");
    expect(text).toContain("[bold]");
    expect(text).toContain("Hello");
  });

  it("collapses a raster payload instead of showing it", () => {
    const text = formatESCPOSBytes(
      escpos.compile(label({ width: 80 }).qrcode("https://example.com", { render: "raster" })),
    );
    expect(text).toContain("[raster");
    expect(text).not.toContain("\uFFFD");
  });

  it("consumes every QR group without leaking payload bytes", () => {
    // A QR emits 5 GS ( k groups (model, module size, ecc, store, print). A
    // wrong group length would spill their parameter bytes as escaped junk.
    const text = formatESCPOSBytes(
      escpos.compile(label({ width: 80 }).qrcode("https://ordyn.app/o/1")),
    );
    expect(text).toBe("[init][qrcode][2d][2d][2d][2d]");
    expect(text).not.toContain("\\x");
  });

  it("shows a code-page switch for non-ASCII text", () => {
    const text = formatESCPOSBytes(escpos.compile(label({ width: 80 }).text("Total: €29.48")));
    expect(text).toContain("[cp:19]");
  });
});
