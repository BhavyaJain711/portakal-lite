/**
 * ESC/POS language module — compile + preview.
 * Receipt-style: text flows line by line; there is no absolute x/y layout.
 * The preview renders a monospace receipt so it matches what prints.
 *
 * Ported from portakal (https://github.com/productdevbook/portakal) — MIT.
 */

import type { LabelBuilder } from "../builder.js";
import type { LabelElement, ResolvedLabel } from "../types.js";
import {
  ESCPOS_FONT_CELLS,
  compileToESCPOS,
  compileToESCPOSPage,
  defaultCharsPerLine,
} from "../languages/escpos.js";
import { monochromeToSvgPath, rasterizeElement } from "../raster.js";
import { canEncode } from "../encoding.js";

/** Font A cell in dots: 12 wide × 24 tall at 203 DPI. */
const CHAR_W = 12;
const CHAR_H = 24;
/** Extra leading between lines, in dots. */
const LINE_GAP = 6;

function escapeXml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Mirror the compiler: characters no code page can represent print as "?". */
function printable(text: string): string {
  let out = "";
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0x3f;
    out += canEncode(cp) ? ch : "?";
  }
  return out;
}

function renderElement(
  el: LabelElement,
  charsPerLine: number,
  state: { y: number },
): string {
  const lineHeight = (size: number | undefined): number => {
    const mag = size && size > 1 ? Math.min(7, Math.round(size)) : 1;
    return CHAR_H * mag + LINE_GAP;
  };

  switch (el.type) {
    case "text": {
      const o = el.options;
      const size = o.size ?? 1;
      const fs = CHAR_H * (size > 1 ? Math.min(7, Math.round(size)) : 1);
      const ch = lineHeight(size);
      const align = o.align ?? "left";
      const widthDots = charsPerLine * CHAR_W;
      const anchor = align === "center" ? "middle" : align === "right" ? "end" : "start";
      const tx = align === "center" ? widthDots / 2 : align === "right" ? widthDots : 0;
      const weight = o.bold ? "bold" : "normal";
      const decoration = o.underline ? ' text-decoration="underline"' : "";
      const text = printable(el.content);

      let svg = "";
      if (o.reverse) {
        svg += `<rect x="0" y="${state.y}" width="${widthDots}" height="${fs}" fill="#000"/>`;
      }
      svg += `<text x="${tx}" y="${state.y + fs * 0.82}" fill="${o.reverse ? "#fff" : "#000"}" font-size="${fs}" font-weight="${weight}" font-family="monospace" text-anchor="${anchor}"${decoration}>${escapeXml(text)}</text>`;
      state.y += ch;
      return svg;
    }

    case "image": {
      const bmp = el.bitmap;
      const y = state.y;
      state.y += bmp.height + LINE_GAP;
      return `<g transform="translate(0, ${y})"><path d="${monochromeToSvgPath(bmp, { maxDimension: charsPerLine * CHAR_W })}" fill="#000"/></g>`;
    }

    case "barcode":
    case "qrcode":
    case "matrix": {
      const o = el.options;
      const bmp = rasterizeElement(el);
      const widthDots = charsPerLine * CHAR_W;
      const x = Math.max(0, Math.floor((widthDots - bmp.width) / 2));
      const y = state.y;
      state.y += bmp.height + LINE_GAP;
      let svg = `<g transform="translate(${x}, ${y})"><path d="${monochromeToSvgPath(bmp, { maxDimension: charsPerLine * CHAR_W })}" fill="#000"/></g>`;
      const showText =
        el.type === "barcode"
          ? (o as { readable?: boolean }).readable !== false
          : !!(o as { showText?: boolean }).showText;
      if (showText) {
        const content = el.type === "qrcode" || el.type === "barcode" ? el.content : "";
        svg += `<text x="${widthDots / 2}" y="${state.y}" text-anchor="middle" fill="#000" font-size="${CHAR_H * 0.7}" font-family="monospace">${escapeXml(printable(content))}</text>`;
        state.y += CHAR_H;
      }
      return svg;
    }

    case "line":
    case "box":
    case "circle":
    case "ellipse":
    case "reverse":
    case "erase":
      return "";

    case "raw":
      return "";
  }
}

function renderReceiptSVG(resolved: ResolvedLabel): string {
  const charsPerLine =
    resolved.charsPerLine ?? defaultCharsPerLine(resolved.widthDots > 0 ? (resolved.widthDots / resolved.dpi) * 25.4 : 80);
  const widthDots = charsPerLine * CHAR_W;
  const state = { y: 8 };
  let els = "";
  for (const el of resolved.elements) {
    els += renderElement(el, charsPerLine, state);
  }

  const heightDots = Math.max(state.y + 8, 160);
  const pad = 10;
  const svgW = widthDots + pad * 2;
  const svgH = heightDots + pad * 2;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}">`,
    `<rect x="0" y="0" width="${svgW}" height="${svgH}" fill="#f5f5f4" rx="4"/>`,
    `<rect x="${pad}" y="${pad}" width="${widthDots}" height="${heightDots}" fill="#fff" stroke="#e5e5e5" stroke-width="1" rx="2"/>`,
    `<g transform="translate(${pad},${pad})">`,
    els,
    "</g>",
    `<text x="${svgW / 2}" y="${svgH - 1}" text-anchor="middle" fill="#a1a1aa" font-size="8" font-family="monospace">${charsPerLine} cols — ESC/POS</text>`,
    "</svg>",
  ].join("\n");
}

/**
 * Render a page-mode label at its absolute dot coordinates, mirroring what the
 * printer produces: text at `x`/`y`, images and symbols at their placed origin.
 */
function renderAbsoluteSVG(resolved: ResolvedLabel): string {
  const widthDots = Math.max(1, resolved.widthDots);
  const heightDots = Math.max(1, resolved.heightDots);
  const defaultCell = ESCPOS_FONT_CELLS[resolved.escposFont ?? "A"];
  const parts: string[] = [];

  for (const el of resolved.elements) {
    if (el.type === "text") {
      const o = el.options;
      // Each element may select its own built-in font, so size against the
      // cell this one actually prints with.
      const cell = ESCPOS_FONT_CELLS[o.escposFont ?? resolved.escposFont ?? "A"] ?? defaultCell;
      // Horizontal and vertical magnifiers are independent (`GS !`); mirror
      // both so the preview's glyph width matches the emitted bytes.
      const mag = o.size && o.size > 1 ? Math.min(8, Math.round(o.size)) : 1;
      const xMag = o.xScale != null ? Math.min(8, Math.round(o.xScale)) : mag;
      const fs = cell.h * mag;
      const tw = el.content.length * cell.w * xMag;
      const tx = Math.max(0, o.x ?? 0);
      const ty = Math.max(0, o.y ?? 0);
      if (o.reverse) {
        parts.push(`<rect x="${tx}" y="${ty}" width="${Math.max(0, tw)}" height="${fs}" fill="#000"/>`);
      }
      // `textLength` pins the rendered width to the compiler's dot model
      // (chars × cell width × magnifier); a monospace font's natural advance
      // is wider, which would make right/center alignment look wrong here.
      const fit = tw > 0 ? ` textLength="${tw}" lengthAdjust="spacingAndGlyphs"` : "";
      parts.push(
        `<text x="${tx}" y="${ty + fs * 0.82}" fill="${o.reverse ? "#fff" : "#000"}" font-size="${fs}" font-weight="${o.bold ? "bold" : "normal"}" font-family="monospace"${fit}>${escapeXml(printable(el.content))}</text>`,
      );
    } else if (el.type === "image") {
      const bmp = el.bitmap;
      const x = Math.max(0, (el.options as { x?: number }).x ?? 0);
      const y = Math.max(0, (el.options as { y?: number }).y ?? 0);
      parts.push(
        `<g transform="translate(${x}, ${y})"><path d="${monochromeToSvgPath(bmp)}" fill="#000"/></g>`,
      );
    } else if (el.type === "barcode" || el.type === "qrcode" || el.type === "matrix") {
      const o = el.options as { x?: number; y?: number };
      const bmp = rasterizeElement(el);
      const x = Math.max(0, o.x ?? 0);
      const y = Math.max(0, o.y ?? 0);
      parts.push(
        `<g transform="translate(${x}, ${y})"><path d="${monochromeToSvgPath(bmp)}" fill="#000"/></g>`,
      );
    }
    // Geometry primitives have no portable ESC/POS form (see compileElement).
  }

  const pad = 10;
  const svgW = widthDots + pad * 2;
  const svgH = heightDots + pad * 2;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW} ${svgH}" width="${svgW}" height="${svgH}">`,
    `<rect x="0" y="0" width="${svgW}" height="${svgH}" fill="#f5f5f4" rx="4"/>`,
    `<rect x="${pad}" y="${pad}" width="${widthDots}" height="${heightDots}" fill="#fff" stroke="#e5e5e5" stroke-width="1" rx="2"/>`,
    `<g transform="translate(${pad},${pad})">`,
    ...parts,
    "</g>",
    `<text x="${svgW / 2}" y="${svgH - 1}" text-anchor="middle" fill="#a1a1aa" font-size="8" font-family="monospace">page mode — ESC/POS</text>`,
    "</svg>",
  ].join("\n");
}

/** ESC/POS language module. */
export const escpos = {
  /**
   * Compile label to an ESC/POS byte stream. Uses page mode (`ESC L`) when the
   * builder's `layout` is "page", otherwise standard flowing mode.
   */
  compile(builder: LabelBuilder): Uint8Array {
    const resolved = builder.resolve();
    return resolved.layout === "page"
      ? compileToESCPOSPage(resolved)
      : compileToESCPOS(resolved);
  },

  /** Render label preview as a receipt-style SVG. */
  preview(builder: LabelBuilder): string {
    return escpos.previewResolved(builder.resolve());
  },

  /**
   * Render from a resolved label. Page-mode labels are previewed at their
   * absolute dot positions, since that is what the printer will produce.
   */
  previewResolved(resolved: ResolvedLabel): string {
    return resolved.layout === "page"
      ? renderAbsoluteSVG(resolved)
      : renderReceiptSVG(resolved);
  },
};
