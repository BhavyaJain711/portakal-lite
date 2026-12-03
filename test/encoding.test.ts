import { describe, expect, it } from "vitest";
import { CODE_PAGES, canEncode, encodeText, encodeTextForPrinter, isASCII } from "../src/index.js";

describe("isASCII", () => {
  it("accepts printable ASCII and CR/LF", () => {
    expect(isASCII("Hello World")).toBe(true);
    expect(isASCII("123 ABC !@#")).toBe(true);
    expect(isASCII("Hello\r\nWorld")).toBe(true);
  });

  it("rejects non-ASCII", () => {
    expect(isASCII("café")).toBe(false);
    expect(isASCII("Привет")).toBe(false);
    expect(isASCII("你好")).toBe(false);
    expect(isASCII("€10")).toBe(false);
  });
});

describe("canEncode", () => {
  it("accepts ASCII, Latin-1, Cyrillic and the Euro sign", () => {
    expect(canEncode(0x41)).toBe(true); // 'A'
    expect(canEncode(0x00e9)).toBe(true); // é
    expect(canEncode(0x041f)).toBe(true); // П
    expect(canEncode(0x20ac)).toBe(true); // €
  });

  it("rejects CJK", () => {
    expect(canEncode(0x4f60)).toBe(false); // 你
  });
});

describe("encodeText", () => {
  it("encodes ASCII in one segment with no code page", () => {
    const segments = encodeText("Hello World");
    expect(segments).toHaveLength(1);
    expect(segments[0]!.codePage).toBe(-1);
    expect(new TextDecoder().decode(segments[0]!.data)).toBe("Hello World");
  });

  it("returns no segments for an empty string", () => {
    expect(encodeText("")).toHaveLength(0);
  });

  it("encodes the Euro sign via CP858", () => {
    const segments = encodeText("Total: €10.00");
    expect(segments.length).toBeGreaterThanOrEqual(2);
    const euro = segments.find((s) => s.codePage === 19); // CP858
    expect(euro).toBeDefined();
    expect(Array.from(euro!.data)).toContain(0xd5);
  });

  it("encodes German umlauts via CP437", () => {
    const segments = encodeText("Größe");
    expect(segments.some((s) => s.codePage === 0)).toBe(true);
  });

  it("encodes Cyrillic via CP866", () => {
    const segments = encodeText("Привет");
    const cyr = segments.find((s) => s.codePage === 17);
    expect(cyr).toBeDefined();
    expect(cyr!.data.length).toBe(6);
  });

  it("replaces unencodable characters with '?'", () => {
    const segments = encodeText("Hi 你好");
    const all = segments.flatMap((s) => Array.from(s.data));
    expect(all.filter((b) => b === 0x3f).length).toBe(2);
  });

  it("keeps newlines as bytes", () => {
    const all = encodeText("Line1\nLine2").flatMap((s) => Array.from(s.data));
    expect(all).toContain(0x0a);
  });

  it("does not switch code pages more than necessary", () => {
    expect(encodeText("Price: €5.00").length).toBeLessThanOrEqual(3);
  });
});

describe("encodeTextForPrinter", () => {
  it("prefixes code-page switches with ESC t", () => {
    const arr = Array.from(encodeTextForPrinter("€"));
    const idx = arr.findIndex((b, i) => b === 0x1b && arr[i + 1] === 0x74);
    expect(idx).toBeGreaterThan(-1);
    expect(arr[idx + 2]).toBe(19); // CP858
  });

  it("emits plain bytes for ASCII (no ESC t)", () => {
    const bytes = encodeTextForPrinter("Hello");
    const arr = Array.from(bytes);
    expect(arr.some((b, i) => b === 0x1b && arr[i + 1] === 0x74)).toBe(false);
    expect(new TextDecoder().decode(bytes)).toBe("Hello");
  });

  it("encodes Cyrillic after an ESC t 17 prefix", () => {
    const arr = Array.from(encodeTextForPrinter("Москва"));
    const idx = arr.findIndex((b, i) => b === 0x1b && arr[i + 1] === 0x74);
    expect(idx).toBeGreaterThan(-1);
    expect(arr[idx + 2]).toBe(17); // CP866
  });
});

describe("CODE_PAGES", () => {
  it("exposes the standard pages with known ids", () => {
    const ids = CODE_PAGES.map((p) => p.id).sort((a, b) => a - b);
    expect(ids).toEqual([0, 13, 16, 17, 19]);
    expect(CODE_PAGES.find((p) => p.name === "CP437")!.id).toBe(0);
  });
});
