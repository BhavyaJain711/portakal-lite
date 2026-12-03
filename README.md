# portakal-lite

A standalone, security-hardened label compiler for **TSC/TSPL2**, **ZPL II** and **ESC/POS** printers, extracted from [portakal](https://github.com/productdevbook/portakal).
Integrates [etiket](https://github.com/productdevbook/etiket) package for seamless barcode and qrcode generation for preview svg image.

- Fluent `label()` builder — text, boxes, lines, circles, ellipses, reverse/erase regions, images, raw commands
- `.barcode()` / `.qrcode()` — 40+ symbologies via [etiket](https://github.com/productdevbook/etiket)
- `tsc.compile()` / `zpl.compile()` / `escpos.compile()` → **printer-ready output** — TSC and ESC/POS as a `Uint8Array` (binary payloads), ZPL as a string. No transport, no connection — you send it.
- `tsc.preview()` / `zpl.preview()` / `escpos.preview()` → SVG rendering with per-language font metrics
- Native or raster barcodes/QR codes, chosen per element (`render: "native" | "raster"`)
- ESC/POS code-page encoding (CP437, CP858, CP1252, CP866, CP857) for non-ASCII text
- Receipt layout helpers: `formatPair`, `formatRow`, `formatTable`, `separator`, `wordWrap`
- One runtime dependency (`etiket`, itself zero-dep), pure ESM, works in Node, browsers, Deno, Bun
- Command-injection hardened (see [Security](#security))

## Install

```sh
npm install portakal-lite
```

## Quick start

```ts
import { label, tsc, zpl, escpos } from "portakal-lite";

const myLabel = label({ width: 40, height: 30 }) // mm
  .text("ACME Corp", { x: 10, y: 10, font: "2", size: 2 })
  .box({ x: 5, y: 5, width: 300, height: 200, thickness: 2 })
  .line({ x1: 5, y1: 55, x2: 310, y2: 55 });

const tscCode = tsc.compile(myLabel);    // TSC/TSPL2 commands
const zplCode = zpl.compile(myLabel);    // ZPL II commands
const svg = zpl.preview(myLabel);        // SVG preview

// Receipt printers: same builder, flowing output
const receipt = label({ width: 80 })
  .text("ACME STORE", { align: "center", bold: true, size: 2 })
  .barcode("1234567890")
  .text("TOTAL: $29.48", { align: "right", bold: true });
escpos.compile(receipt);                 // Uint8Array of ESC/POS bytes
```

### Fonts

`.text()` accepts any TSC font id via `font`:

- `"0"` — the scalable TrueType font. `size`/`xScale` are point sizes (or
  multipliers of `fontBase` per `font0Mode`), with independent X/Y.
- `"1"`–`"8"` — fixed-pitch dot fonts (`TSC_DOT_FONTS`): `size`/`xScale` are
  integer multipliers 1–10 of the base dot size (8×12, 12×20, 16×24, 24×32,
  32×48, 14×19 OCR-B, 21×27 OCR-B, 14×25 OCR-A).

```ts
label({ width: 40, height: 30 }).text("CUT: 9.00 m", { x: 10, y: 10, font: "3", size: 3, xScale: 2 });
// → TEXT 10,10,"3",0,2,3,"CUT: 9.00 m"
```

## Barcodes & QR codes

```ts
import { label, tsc, zpl } from "portakal-lite";

const myLabel = label({ width: 40, height: 30 })
  .barcode("123456789", { x: 10, y: 10 })                       // Code 128 (native)
  .qrcode("https://example.com", { x: 250, y: 10, cellSize: 6 }) // QR (native)
  .barcode("4006381333931", { x: 10, y: 100, symbology: "ean13" }) // EAN-13 (raster)
  .datamatrix("DM-DATA", { x: 250, y: 100, cellSize: 4 });         // Data Matrix (raster)

const tscCode = tsc.compile(myLabel);
const zplCode = zpl.compile(myLabel);
```

**Two rendering paths:**
- **Native printer commands** for `code128` and `qr` (TSC `BARCODE`/`QRCODE`, ZPL `^BC`/`^BQ`) — smallest output, uses the printer's built-in encoder.
- **Raster graphics** for every other symbology — encoded by etiket and embedded as TSC `BITMAP` / ZPL `^GFA`. Real, scannable, consistent across printers.

**Supported symbologies** (via etiket): `code128`, `qr`, `ean13`, `ean8`, `upca`, `upce`, `code39`, `code39ext`, `code93`, `code93ext`, `itf`, `itf14`, `codabar`, `msi`, `pharmacode`, `code11`, `gs1-128`, `gs1-databar*`, `isbn`, `issn`, `ismn`, `code32`, `pzn`, postal (`postnet`, `planet`, `rm4scc`, `kix`, ...), and 2D via `.datamatrix()` / `.pdf417()` / `.aztec()` / `.qrcode()`.

Barcode options: `x`, `y`, `height`, `moduleWidth`, `ratio`, `rotation`, `readable`, `fontSize`, plus etiket encoding passthrough (`code128Charset`, `code39CheckDigit`, `msiCheckDigit`, `codabarStart/Stop`, ...).

QR options: `x`, `y`, `cellSize`, `ecc` (`L`/`M`/`Q`/`H`), `rotation`, `version`, `mode`, `mask`, `eci`, `gs1`.

## ESC/POS (receipt printers)

The same `label()` builder also compiles to **ESC/POS** for receipt printers
(Epson, Bixolon, Star compatibility mode, Citizen, most 58 mm/80 mm clones).

```ts
import { label, escpos, formatESCPOSBytes } from "portakal-lite";

const receipt = label({ width: 80, charsPerLine: 48 })
  .text("ACME STORE", { align: "center", bold: true, size: 2 })
  .text("123 Market St", { align: "center" })
  .barcode("1234567890")
  .qrcode("https://example.com/order/1024")
  .text("TOTAL: €29.48", { align: "right", bold: true });

const bytes = escpos.compile(receipt); // Uint8Array — send as-is
formatESCPOSBytes(bytes);              // display form, safe to show in a UI
const svg = escpos.preview(receipt);   // receipt-style SVG preview
```

ESC/POS has two placement modes. By default it flows line by line (right for
receipts); `x`/`y` are ignored except that an `x` on a text element becomes a
line-relative `ESC $` offset. Set `layout: "page"` to use **page mode**
(`ESC L`): every element is placed at its absolute `x`/`y` inside a print area
(`ESC W`, `ESC $`, `GS $`) and flushed with `ESC FF`, so text, images and
symbols can print side by side (logo left, text right). Page mode requires a
label `height`.

```ts
const label80 = label({ width: 80, height: 40, layout: "page" })
  .image(logo, { x: 0, y: 0 })
  .text("ACME", { x: 120, y: 8, size: 3 });
escpos.compile(label80); // page-mode ESC/POS bytes
```

`align`, `bold`, `underline`, `size` (magnifier 1–8) and `reverse` map to their
native escape sequences (`xScale` sets the horizontal magnifier independently).
`box`/`line`/`circle`/`ellipse` are skipped — build receipts and labels from
text, symbols and images.

`charsPerLine` sets the printable columns (default: 32 for 58 mm, 48 for
80 mm paper).

### Barcodes and QR codes: native vs raster

Each symbol can be emitted two ways, chosen per element with `render`:

| `render` | Command | Notes |
|---|---|---|
| `"native"` (default) | `GS k` (1D) / `GS ( k` (QR) | Smallest output; uses the printer's encoder. Native 1D covers UPC-A/E, EAN-13/8, CODE39, ITF, CODABAR, CODE93, CODE128. |
| `"raster"` | `GS v 0` | Larger, but prints identically on every ESC/POS printer. |

```ts
label({ width: 80 })
  .barcode("1234567890")                          // native GS k, CODE128
  .qrcode("https://example.com", { render: "raster" }); // raster GS v 0
```

Anything outside the native set (MSI, GS1, postal, DataMatrix, PDF417, Aztec)
is always rasterized, so it prints regardless of firmware.

`render` also applies to TSC and ZPL: `render: "raster"` forces a
`BITMAP`/`^GFA` image instead of the native `BARCODE`/`QRCODE`/`^BC`/`^BQ`.

### Text encoding

ESC/POS text is not UTF-8, so non-ASCII characters are encoded through
**selectable code pages** (`ESC t`): CP437, CP858 (€), CP1252, CP866
(Cyrillic) and CP857 (Turkish). The encoder switches pages only when needed and
substitutes `?` for characters no configured page can represent.

| Export | Purpose |
|---|---|
| `escpos.compile(builder)` | ESC/POS `Uint8Array` |
| `escpos.preview(builder)` | Receipt-style SVG preview |
| `escpos.previewResolved(resolved)` | Preview from a resolved label |
| `compileToESCPOS(resolved)` | Lower-level compile from resolved label |
| `toEscapeString(bytes)` | Lossless `\x1B\x40Hello\n` string — `printf '%b'` reproduces the exact bytes |
| `fromEscapeString(text)` | Inverse of `toEscapeString` |
| `formatESCPOSBytes(bytes)` | Readable display form (commands as tokens) |
| `encodeText` / `encodeTextForPrinter` | Code-page encoding engine |
| `defaultCharsPerLine(widthMM)` | Columns for a paper width |

### Copying the output as an escaped string

ESC/POS is binary. To move it through a text channel — a clipboard, a log, a
chat message — use `toEscapeString`. It is **lossless**: every byte becomes a
`\xHH` escape, so the string reproduces the stream exactly.

```ts
import { label, escpos, toEscapeString } from "portakal-lite";

const bytes = escpos.compile(label({ width: 80 }).text("Hello from CUPS!"));
toEscapeString(bytes);
// '\\x1B\\x40Hello from CUPS!\\x0A'
```

Then write the bytes back out:

```sh
printf '%b' '\x1B\x40Hello from CUPS!\x0A' > receipt.bin
```

`toEscapeString` escapes command bytes as a unit (`\x1B\x40`, not `\x1B@`) and
leaves only genuine text literal. `fromEscapeString` parses it back, throwing on
a malformed escape. Note that `formatESCPOSBytes` output (`[init][bold]…`) is a
display form with payloads elided — never send that to a printer.

### Sending to a printer

`tsc.compile()` returns a **`Uint8Array`**, not a string: the text commands are
ASCII, but a `BITMAP` payload is raw packed pixels. Send those bytes as-is — the
compiler has already concatenated the whole stream for you. `zpl.compile()`
returns a string (ZPL has no binary payload).

```ts
import { label, tsc } from "portakal-lite";
import net from "node:net";

const bytes = tsc.compile(
  label({ width: 40, height: 30 }).text("Hello", { x: 10, y: 10 }),
);

// TCP label printers usually listen on port 9100
const socket = net.createConnection({ host: "192.168.1.100", port: 9100 });
socket.write(bytes);
socket.end();

// ...or write to a file for a print spooler
// fs.writeFileSync("label.prn", bytes);
```

Do **not** decode the output to text before sending. `new TextDecoder().decode(bytes)`,
`String.fromCharCode(...bytes)`, `bytes.toString()` and `JSON.stringify(bytes)` all
mangle bytes ≥ `0x80` and change the total length, so the printer reads the wrong
byte count — images print as noise, while text-only labels still look fine
because those bytes are pure ASCII.

For HTTP, post the bytes directly (no encoding needed):

```ts
await fetch("/print", {
  method: "POST",
  headers: { "Content-Type": "application/octet-stream" },
  body: bytes, // React Native: new Blob([bytes], { type: "application/octet-stream" })
});
```

If a transport only accepts a `string` (some BLE and Expo bridges), wrap the
bytes losslessly with base64 and let the transport decode them:

```ts
import { bytesToBase64, chunkBytes } from "portakal-lite";

await ble.write(deviceId, characteristicId, bytesToBase64(bytes));

// MTU-limited link? Split the BYTES, then encode each chunk — never split
// an encoded string.
for (const chunk of chunkBytes(bytes, 180)) {
  await ble.write(deviceId, characteristicId, bytesToBase64(chunk));
}
```

TSC output uses LF (`\n`) line endings by default. If your printer firmware
requires CRLF, pass `lineEnding: "\r\n"` (either to `label()` or as the second
argument to `tsc.compile()`):

```ts
const commands = tsc.compile(
  label({ width: 40, height: 30, lineEnding: "\r\n" }).text("Hello", { x: 10, y: 10 }),
);
```

### Showing the output

`formatTSCBytes` (or `tsc.text(builder)`) renders the stream for display — ASCII
commands verbatim, with any binary `BITMAP` payload elided. Use it for a UI, a
log, or a "show compiled commands" panel; never send it in place of the bytes.

```ts
import { formatTSCBytes, tsc } from "portakal-lite";

formatTSCBytes(bytes);
// 'SIZE 40 mm,30 mm\nCLS\nTEXT 10,10,"2",0,1,1,"Hello"\nPRINT 1\n'

tsc.text(builder); // an image label shows: '… BITMAP 10,10,2,16,0,<32 bytes of bitmap data>\nPRINT 1\n'
```

### Receipt-style aligned lines

```ts
import { label, tsc, formatPair, separator } from "portakal-lite";

const line = formatPair("SKU: PRD-00123", "$12.99", 32);
// "SKU: PRD-00123               $12.99"

const b = label({ width: 40, height: 30 })
  .text(separator("=", 32), { x: 10, y: 10 })
  .text(formatPair("Item", "$25.98", 32), { x: 10, y: 30 })
  .text(formatPair("TOTAL", "$29.48", 32), { x: 10, y: 50 });
```

## API

### `label(config)`

| Option | Default | Notes |
|---|---|---|
| `width` | required | Label width |
| `height` | — | Label height (omit for continuous/receipt) |
| `unit` | `"mm"` | `"mm"` \| `"inch"` \| `"dot"` |
| `dpi` | `203` | Printer DPI |
| `printer` | — | Profile: `tsc-te200`, `tsc-te310`, `zebra-zd420`, `zebra-zt410` |
| `gap` | `3` (mm) | Label gap |
| `speed` | `4` | 1–18 |
| `density` | `8` | 0–15 |
| `direction` | `0` | `0` \| `1` |
| `copies` | `1` | ≥ 1 |

### Elements

- `.text(content, { x, y, font, size, xScale, yScale, rotation, bold, reverse, align, maxWidth, lineSpacing })`
- `.barcode(content, { symbology, x, y, height, moduleWidth, ratio, rotation, readable, fontSize, ...etiket })`
- `.qrcode(content, { x, y, cellSize, ecc, rotation, version, mode, mask, ... })`
- `.datamatrix(content, opts)` / `.pdf417(content, opts)` / `.aztec(content, opts)`
- `.box({ x, y, width, height, thickness, radius })`
- `.line({ x1, y1, x2, y2, thickness })`
- `.circle({ x, y, diameter, thickness })`
- `.ellipse({ x, y, width, height, thickness })`
- `.reverse({ x, y, width, height })` / `.erase({ x, y, width, height })`
- `.image(monochromeBitmap, { x, y, width, height })`
- `.raw(string)` — verbatim passthrough (see Security)

`MonochromeBitmap` is a 1-bit packed `Uint8Array`: `{ data, width, height, bytesPerRow }` with `bytesPerRow === Math.ceil(width / 8)`.

### Images

Raster graphics need packed 1-bit pixels. `toMonochromeBitmap` converts raw
grayscale or RGB/RGBA pixels (e.g. a decoded photo) into that shape, with
threshold or error-diffusion dithering:

```ts
import { label, tsc, toMonochromeBitmap } from "portakal-lite";

// pixels: row-major, 1 (grayscale), 3 (RGB) or 4 (RGBA) bytes per pixel.
const bitmap = toMonochromeBitmap(pixels, width, height, {
  dither: "floyd-steinberg", // "threshold" | "floyd-steinberg" | "atkinson" | "ordered"
  threshold: 128,            // luminance cutoff (default 128)
  invert: false,
});

const myLabel = label({ width: 40, height: 30 }).image(bitmap, { x: 20, y: 60 });
```

RGBA is composited over white, so transparent areas print as unmarked paper.
Note that TSC `BITMAP` cannot scale — emit the bitmap at the size you want
printed (ZPL `^GFA` is fixed-size too). See [`examples/image-label.js`](./examples/image-label.js).

## Examples

Runnable examples live in [`examples/`](./examples) — build the package first (`npm run build`), then run any:

```sh
node examples/basic-label.js         # text + box + Code 128 + QR, both languages
node examples/shipping-label.js   # shipping label with tracking barcode + QR
node examples/receipt-label.js    # receipt-style label with order barcode
node examples/max-symbologies.js  # native + rasterized (EAN-13, UPC-A, Code 39, ITF, DataMatrix, PDF417, Aztec)
node examples/image-label.js      # dithered bitmap image (BITMAP / ^GFA)
```

## Security

The compilers are hardened against command injection — the most important thing to know before putting untrusted data (user input, database fields) into a label.

- **ZPL**: text is emitted with `^FH_` and Zebra hex-escapes. `^`, `~`, `_` and control characters become `_HH`, so content can never break out of `^FD` and inject commands. Example: `^FS^XA^FDINJECT^XZ` compiles to `_5EFS_5EXA_5EFDINJECT_5EXZ`. Non-Latin-1 text is encoded as UTF-8 bytes (printer set to `^CI28`). This applies to barcode/QR content too (native `^BC`/`^BQ`).
- **TSC**: text is sanitized — control characters stripped, `"` replaced with `'` — so it cannot break out of the quoted `TEXT`/`BLOCK`/`BARCODE`/`QRCODE` argument and inject `CLS`/`PRINT` lines.
- **Raster path is injection-safe by construction**: for non-native symbologies, the content becomes pixels (`BITMAP`/`^GFA`), never command text.
- **Content caps**: Code 128 ≤ 4096 chars, QR ≤ 708 bytes, and rasterized bitmaps capped (≤ 65535 dots/axis, ≤ 2 MB total) so hostile input can't balloon the output file (DoS).
- **Config validation**: non-finite numbers (`NaN`, `Infinity`), out-of-range `speed`/`density`/`copies`, label sizes above 65535 dots, invalid `rotation`/`ecc`/`symbology` all throw `InvalidConfigError` instead of emitting malformed commands.
- **Image validation**: bitmap shape (`bytesPerRow`, data length) is validated before generating `BITMAP`/`^GFA`.
- **SVG preview** escapes XML, so label text cannot inject markup/scripts into the preview.
- **`.raw()` is trusted input**: it passes strings through verbatim as printer commands. Never pass untrusted strings to `.raw()` — that is your escape hatch and your responsibility.
- No `eval`, no `fs`/`net`/`child_process` in the library. Runtime deps: only `etiket` (itself zero-dep, MIT).

## Differences from portakal

`portakal-lite` keeps the label builder, TSC/ZPL compilers and adds an ESC/POS compiler with code-page encoding, per-language preview, receipt helpers, and barcode/QR support backed by etiket plus image dithering via `toMonochromeBitmap()`. It drops the other 6 languages, parsers, `validate()`, cross-compiler and the transport layer. Behavior of the generated TSC/ZPL commands is identical to portakal's, plus the hardening above.

## License

MIT. Derived from [portakal](https://github.com/productdevbook/portakal) (MIT) — see [LICENSE](./LICENSE). Barcode/QR encoding via [etiket](https://github.com/productdevbook/etiket) (MIT).
