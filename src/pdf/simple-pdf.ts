/**
 * A very small PDF writer for text-and-shapes documents (quotations, receipts).
 * It uses the standard Helvetica fonts, which every PDF reader has built in,
 * so no font files or third-party packages are needed. Works on Vercel.
 */

// Helvetica advance widths (1/1000 em) for ASCII 32..126.
const HELVETICA_WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278,
  556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556,
  1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556,
  333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556,
  556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

export type Rgb = [number, number, number];
export type FontStyle = "regular" | "bold";

export type TextOptions = {
  size?: number;
  font?: FontStyle;
  color?: Rgb;
  align?: "left" | "right" | "center";
};

const PAGE_WIDTH = 595.28; // A4 in points
const PAGE_HEIGHT = 841.89;

/** Replace characters the built-in fonts cannot show with close ASCII matches. */
export function pdfSafeText(value: string): string {
  return value
    .replace(/[\u2013\u2014\u2212]/g, "-")
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, "\"")
    .replace(/[\u2022\u25CF\u00B7]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u09F3/g, "BDT ")
    .replace(/[\r\t]/g, " ")
    .normalize("NFC")
    // Latin-1 letters (é, ü, ñ...) exist in WinAnsi; strip accents from anything else.
    .replace(/[^\x20-\x7E\n\u00A0-\u00FF]/g, (char) => {
      const base = char.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
      return /^[\x20-\x7E]+$/.test(base) ? base : "?";
    });
}

function escapePdfString(value: string) {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function colorOp(color: Rgb, stroke = false) {
  return `${color.map((part) => part.toFixed(3)).join(" ")} ${stroke ? "RG" : "rg"}`;
}

export class SimplePdf {
  readonly width = PAGE_WIDTH;
  readonly height = PAGE_HEIGHT;
  private pages: string[][] = [];

  constructor() {
    this.addPage();
  }

  get pageCount() {
    return this.pages.length;
  }

  addPage() {
    this.pages.push([]);
  }

  private get ops() {
    return this.pages[this.pages.length - 1];
  }

  /** Switch drawing to an earlier page (used for "Page x of y" footers). */
  onPage(index: number, draw: () => void) {
    const saved = this.pages;
    const target = saved[index];
    this.pages = [...saved.slice(0, index), target];
    draw();
    this.pages = saved;
  }

  textWidth(text: string, size: number, font: FontStyle = "regular") {
    let units = 0;
    for (const char of pdfSafeText(text)) {
      const code = char.charCodeAt(0);
      units += code >= 32 && code <= 126 ? HELVETICA_WIDTHS[code - 32] : 556;
    }
    // Helvetica-Bold is roughly 6% wider than regular on average.
    return (units / 1000) * size * (font === "bold" ? 1.06 : 1);
  }

  /** Split text into lines that fit within maxWidth. */
  wrap(text: string, maxWidth: number, size: number, font: FontStyle = "regular") {
    const lines: string[] = [];
    for (const paragraph of pdfSafeText(text).split("\n")) {
      const words = paragraph.split(/\s+/).filter(Boolean);
      if (!words.length) {
        lines.push("");
        continue;
      }
      let line = "";
      for (const word of words) {
        const candidate = line ? `${line} ${word}` : word;
        if (this.textWidth(candidate, size, font) <= maxWidth) {
          line = candidate;
          continue;
        }
        if (line) lines.push(line);
        // Break words that are longer than a whole line (URLs, IDs).
        let rest = word;
        while (this.textWidth(rest, size, font) > maxWidth && rest.length > 1) {
          let cut = rest.length - 1;
          while (cut > 1 && this.textWidth(rest.slice(0, cut), size, font) > maxWidth) cut -= 1;
          lines.push(rest.slice(0, cut));
          rest = rest.slice(cut);
        }
        line = rest;
      }
      if (line) lines.push(line);
    }
    return lines;
  }

  /** Draw one line of text. y is measured from the top of the page (baseline). */
  text(value: string, x: number, y: number, options: TextOptions = {}) {
    const size = options.size ?? 10;
    const font = options.font ?? "regular";
    const safe = pdfSafeText(value).replace(/\n/g, " ");
    let left = x;
    if (options.align === "right") left = x - this.textWidth(safe, size, font);
    if (options.align === "center") left = x - this.textWidth(safe, size, font) / 2;
    this.ops.push(
      "BT",
      colorOp(options.color ?? [0.13, 0.13, 0.12]),
      `/${font === "bold" ? "F2" : "F1"} ${size} Tf`,
      `${left.toFixed(2)} ${(this.height - y).toFixed(2)} Td`,
      `(${escapePdfString(safe)}) Tj`,
      "ET",
    );
  }

  rect(x: number, y: number, width: number, height: number, fill: Rgb, radius = 0) {
    const bottom = this.height - y - height;
    if (radius <= 0) {
      this.ops.push(colorOp(fill), `${x.toFixed(2)} ${bottom.toFixed(2)} ${width.toFixed(2)} ${height.toFixed(2)} re f`);
      return;
    }
    const r = Math.min(radius, width / 2, height / 2);
    const k = r * 0.5523;
    const left = x;
    const right = x + width;
    const top = bottom + height;
    this.ops.push(
      colorOp(fill),
      `${(left + r).toFixed(2)} ${bottom.toFixed(2)} m`,
      `${(right - r).toFixed(2)} ${bottom.toFixed(2)} l`,
      `${(right - r + k).toFixed(2)} ${bottom.toFixed(2)} ${right.toFixed(2)} ${(bottom + r - k).toFixed(2)} ${right.toFixed(2)} ${(bottom + r).toFixed(2)} c`,
      `${right.toFixed(2)} ${(top - r).toFixed(2)} l`,
      `${right.toFixed(2)} ${(top - r + k).toFixed(2)} ${(right - r + k).toFixed(2)} ${top.toFixed(2)} ${(right - r).toFixed(2)} ${top.toFixed(2)} c`,
      `${(left + r).toFixed(2)} ${top.toFixed(2)} l`,
      `${(left + r - k).toFixed(2)} ${top.toFixed(2)} ${left.toFixed(2)} ${(top - r + k).toFixed(2)} ${left.toFixed(2)} ${(top - r).toFixed(2)} c`,
      `${left.toFixed(2)} ${(bottom + r).toFixed(2)} l`,
      `${left.toFixed(2)} ${(bottom + r - k).toFixed(2)} ${(left + r - k).toFixed(2)} ${bottom.toFixed(2)} ${(left + r).toFixed(2)} ${bottom.toFixed(2)} c`,
      "h f",
    );
  }

  line(x1: number, y1: number, x2: number, y2: number, color: Rgb, width = 0.75) {
    this.ops.push(
      colorOp(color, true),
      `${width.toFixed(2)} w`,
      `${x1.toFixed(2)} ${(this.height - y1).toFixed(2)} m ${x2.toFixed(2)} ${(this.height - y2).toFixed(2)} l S`,
    );
  }

  /** Serialize to PDF bytes. */
  toBuffer(meta: { title?: string; author?: string } = {}): Buffer {
    const objects: string[] = [];
    const pageCount = this.pages.length;
    // Object numbers: 1 catalog, 2 pages, 3 font regular, 4 font bold, 5 info,
    // then (page, content) pairs.
    const pageObjectIds = this.pages.map((_, index) => 6 + index * 2);
    objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
    objects[2] = `<< /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>`;
    objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
    objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
    const created = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
    objects[5] = `<< /Title (${escapePdfString(pdfSafeText(meta.title ?? "Document"))}) /Author (${escapePdfString(pdfSafeText(meta.author ?? "CaterPro"))}) /Producer (CaterPro) /CreationDate (D:${created}Z) >>`;
    this.pages.forEach((ops, index) => {
      const pageId = pageObjectIds[index];
      const stream = ops.join("\n");
      objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${pageId + 1} 0 R >>`;
      objects[pageId + 1] = `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`;
    });

    let output = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
    const offsets: number[] = [];
    for (let id = 1; id < objects.length; id += 1) {
      offsets[id] = Buffer.byteLength(output, "latin1");
      output += `${id} 0 obj\n${objects[id]}\nendobj\n`;
    }
    const xrefOffset = Buffer.byteLength(output, "latin1");
    output += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
    for (let id = 1; id < objects.length; id += 1) {
      output += `${String(offsets[id]).padStart(10, "0")} 00000 n \n`;
    }
    output += `trailer\n<< /Size ${objects.length} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
    return Buffer.from(output, "latin1");
  }
}
