import type { BookingManagerSnapshot, BookingRecord } from "../types/booking.js";
import { SimplePdf, type Rgb } from "./simple-pdf.js";

const BRAND: Rgb = [0.239, 0.329, 0.231];
const BRAND_SOFT: Rgb = [0.933, 0.945, 0.918];
const CREAM: Rgb = [0.976, 0.957, 0.918];
const INK: Rgb = [0.13, 0.13, 0.12];
const MUTED: Rgb = [0.42, 0.42, 0.39];
const RULE: Rgb = [0.86, 0.85, 0.81];
const WHITE: Rgb = [1, 1, 1];
const GOLD: Rgb = [0.72, 0.53, 0.2];

/** Bookings the caterer has accepted: these have an approved quotation. */
export const QUOTATION_STATUSES = ["confirmed", "preparation", "in_progress", "completed"] as const;

export function quotationNumber(booking: Pick<BookingRecord, "_id">) {
  return `CP-Q-${booking._id.toHexString().slice(-8).toUpperCase()}`;
}

function money(amount: number) {
  return `BDT ${Math.round(amount).toLocaleString("en-US")}`;
}

function longDate(value: Date | string) {
  const date = typeof value === "string" ? new Date(`${value.slice(0, 10)}T00:00:00.000Z`) : value;
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
}

function titleCase(value: string) {
  return value.replace(/_/g, " ").replace(/\b\w/g, (char) => char.toUpperCase());
}

export function buildQuotationPdf(booking: BookingRecord, manager: BookingManagerSnapshot) {
  const pdf = new SimplePdf();
  const margin = 48;
  const contentWidth = pdf.width - margin * 2;
  const bottomLimit = pdf.height - 60;
  const approval = [...booking.statusHistory].reverse().find((change) => change.status === "confirmed");
  const issuedOn = approval?.changedAt ?? booking.updatedAt;
  let y = 0;

  function ensureSpace(needed: number) {
    if (y + needed <= bottomLimit) return;
    pdf.addPage();
    pdf.rect(0, 0, pdf.width, 6, BRAND);
    y = 52;
  }

  function sectionTitle(label: string) {
    ensureSpace(40);
    pdf.text(label.toUpperCase(), margin, y, { size: 8.5, font: "bold", color: BRAND });
    pdf.line(margin, y + 6, margin + contentWidth, y + 6, RULE);
    y += 22;
  }

  // ---------- Header band ----------
  pdf.rect(0, 0, pdf.width, 128, BRAND);
  pdf.text("CaterPro", margin, 54, { size: 26, font: "bold", color: WHITE });
  pdf.text("Catering Service Management Platform", margin, 72, { size: 9, color: [0.85, 0.9, 0.82] });
  pdf.text("CATERING QUOTATION", pdf.width - margin, 50, { size: 15, font: "bold", color: WHITE, align: "right" });
  pdf.text(quotationNumber(booking), pdf.width - margin, 68, { size: 10, color: [0.9, 0.93, 0.88], align: "right" });
  pdf.text(`Issued ${longDate(issuedOn)}`, pdf.width - margin, 84, { size: 9, color: [0.85, 0.9, 0.82], align: "right" });

  const paid = booking.paymentStatus === "paid";
  const badge = paid ? "PAID" : booking.paymentStatus === "refunded" ? "REFUNDED" : "APPROVED";
  const badgeWidth = pdf.textWidth(badge, 8.5, "bold") + 22;
  pdf.rect(pdf.width - margin - badgeWidth, 94, badgeWidth, 20, paid ? GOLD : WHITE, 10);
  pdf.text(badge, pdf.width - margin - badgeWidth / 2, 107.5, {
    size: 8.5, font: "bold", color: paid ? WHITE : BRAND, align: "center",
  });

  // ---------- Parties ----------
  y = 154;
  const columnWidth = (contentWidth - 20) / 2;
  const caterer = [
    manager.businessName || manager.name,
    manager.businessName && manager.name ? `Manager: ${manager.name}` : "",
    manager.businessPhone,
    manager.businessEmail,
    manager.businessAddress,
  ].filter(Boolean);
  const customer = [booking.customerName, booking.customerEmail].filter(Boolean);

  function partyBlock(label: string, lines: string[], x: number) {
    pdf.text(label.toUpperCase(), x, y, { size: 8.5, font: "bold", color: BRAND });
    let lineY = y + 18;
    lines.forEach((value, index) => {
      for (const part of pdf.wrap(value, columnWidth, index === 0 ? 11 : 9.5, index === 0 ? "bold" : "regular")) {
        pdf.text(part, x, lineY, { size: index === 0 ? 11 : 9.5, font: index === 0 ? "bold" : "regular", color: index === 0 ? INK : MUTED });
        lineY += index === 0 ? 15 : 13;
      }
    });
    return lineY;
  }
  const partiesBottom = Math.max(
    partyBlock("Prepared by", caterer, margin),
    partyBlock("Prepared for", customer, margin + columnWidth + 20),
  );
  y = partiesBottom + 14;

  // ---------- Event summary card ----------
  const facts: Array<[string, string]> = [
    ["Event date", longDate(booking.eventDate)],
    ["Guests", `${booking.guestCount} people`],
    ["Booking status", titleCase(booking.status)],
  ];
  pdf.rect(margin, y, contentWidth, 54, CREAM, 10);
  const factWidth = contentWidth / facts.length;
  facts.forEach(([label, value], index) => {
    const x = margin + 16 + index * factWidth;
    pdf.text(label.toUpperCase(), x, y + 22, { size: 7.5, font: "bold", color: MUTED });
    pdf.text(value, x, y + 38, { size: 11, font: "bold", color: INK });
  });
  y += 68;
  const locationLines = pdf.wrap(booking.eventLocation, contentWidth - 70, 9.5);
  pdf.text("Venue", margin, y, { size: 9.5, font: "bold", color: INK });
  locationLines.forEach((line, index) => pdf.text(line, margin + 70, y + index * 13, { size: 9.5, color: MUTED }));
  y += Math.max(1, locationLines.length) * 13 + 12;

  // ---------- Pricing table ----------
  sectionTitle("Quotation");
  const columns = { item: margin + 12, rate: margin + 300, qty: margin + 350, total: margin + contentWidth - 12 };
  pdf.rect(margin, y - 4, contentWidth, 24, BRAND_SOFT, 6);
  pdf.text("Description", columns.item, y + 11, { size: 8.5, font: "bold", color: BRAND });
  pdf.text("Per guest", columns.rate, y + 11, { size: 8.5, font: "bold", color: BRAND, align: "right" });
  pdf.text("Guests", columns.qty + 20, y + 11, { size: 8.5, font: "bold", color: BRAND, align: "right" });
  pdf.text("Amount", columns.total, y + 11, { size: 8.5, font: "bold", color: BRAND, align: "right" });
  y += 40;
  const descriptionLines = pdf.wrap(booking.package.name, 220, 10.5, "bold");
  descriptionLines.forEach((line, index) => pdf.text(line, columns.item, y + index * 14, { size: 10.5, font: "bold" }));
  pdf.text(booking.package.categoryName ? `${booking.package.categoryName} catering package` : "Catering package", columns.item, y + descriptionLines.length * 14, { size: 8.5, color: MUTED });
  pdf.text(money(booking.pricePerPerson), columns.rate, y, { size: 10, align: "right" });
  pdf.text(String(booking.guestCount), columns.qty + 20, y, { size: 10, align: "right" });
  pdf.text(money(booking.totalAmount), columns.total, y, { size: 10, font: "bold", align: "right" });
  y += descriptionLines.length * 14 + 18;
  pdf.line(margin, y, margin + contentWidth, y, RULE);
  y += 20;

  const totalsX = margin + contentWidth - 210;
  pdf.text("Subtotal", totalsX, y, { size: 9.5, color: MUTED });
  pdf.text(money(booking.totalAmount), columns.total, y, { size: 9.5, align: "right" });
  y += 16;
  pdf.text("Service charge & VAT", totalsX, y, { size: 9.5, color: MUTED });
  pdf.text("Included", columns.total, y, { size: 9.5, align: "right" });
  y += 12;
  pdf.rect(totalsX - 12, y, 222, 30, BRAND, 8);
  pdf.text("Total", totalsX, y + 19.5, { size: 11, font: "bold", color: WHITE });
  pdf.text(money(booking.totalAmount), columns.total, y + 19.5, { size: 12, font: "bold", color: WHITE, align: "right" });
  y += 44;

  // ---------- Menu ----------
  if (booking.package.menuItems.length) {
    sectionTitle("Menu included");
    const groups = new Map<string, typeof booking.package.menuItems>();
    for (const item of booking.package.menuItems) {
      groups.set(item.category, [...(groups.get(item.category) ?? []), item]);
    }
    // Two compact columns when the whole menu fits on this page; otherwise one flowing column.
    const gap = 24;
    const halfWidth = (contentWidth - gap) / 2;
    const measured = [...groups].map(([category, items]) => {
      const rows = items.map((item) => pdf.wrap(item.description ? `${item.name} - ${item.description}` : item.name, halfWidth - 12, 9));
      return { category, rows, height: 15 + rows.reduce((sum, lines) => sum + lines.length * 12 + 3, 0) + 8 };
    });
    const columnHeights = [0, 0];
    const placed = measured.map((group) => {
      const column = columnHeights[0] <= columnHeights[1] ? 0 : 1;
      const top = columnHeights[column];
      columnHeights[column] += group.height;
      return { ...group, column, top };
    });
    const twoColumnHeight = Math.max(...columnHeights);
    if (measured.length > 1 && y + twoColumnHeight <= bottomLimit) {
      for (const group of placed) {
        const x = margin + group.column * (halfWidth + gap);
        let rowY = y + group.top;
        pdf.text(group.category, x, rowY, { size: 10, font: "bold", color: GOLD });
        rowY += 15;
        for (const lines of group.rows) {
          pdf.rect(x + 2, rowY - 4, 3, 3, BRAND);
          lines.forEach((line, index) => pdf.text(line, x + 12, rowY + index * 12, { size: 9, color: index === 0 ? INK : MUTED }));
          rowY += lines.length * 12 + 3;
        }
      }
      y += twoColumnHeight;
    } else for (const [category, items] of groups) {
      ensureSpace(34);
      pdf.text(category, margin, y, { size: 10, font: "bold", color: GOLD });
      y += 15;
      for (const item of items) {
        const detail = item.description ? `${item.name} - ${item.description}` : item.name;
        const lines = pdf.wrap(detail, contentWidth - 16, 9.5);
        ensureSpace(lines.length * 13 + 4);
        pdf.rect(margin + 2, y - 4, 3, 3, BRAND);
        lines.forEach((line, index) => pdf.text(line, margin + 12, y + index * 13, { size: 9.5, color: index === 0 ? INK : MUTED }));
        y += lines.length * 13 + 3;
      }
      y += 8;
    }
  }

  // ---------- Notes ----------
  const notes: Array<[string, string]> = [];
  if (booking.specialRequirements.trim()) notes.push(["Special requirements", booking.specialRequirements.trim()]);
  if (booking.package.additionalInfo.trim()) notes.push(["Package notes", booking.package.additionalInfo.trim()]);
  for (const [label, value] of notes) {
    sectionTitle(label);
    for (const line of pdf.wrap(value, contentWidth, 9.5)) {
      ensureSpace(14);
      pdf.text(line, margin, y, { size: 9.5, color: MUTED });
      y += 13;
    }
    y += 10;
  }

  sectionTitle("Payment terms");
  const terms = [
    paid
      ? `Payment of ${money(booking.totalAmount)} was received in full. Thank you for choosing CaterPro.`
      : "Pay the full amount online through Stripe from your booking page: in advance now, or after your event is completed.",
    "The amount above is based on the confirmed guest count. Changes to guests or menu may change the total.",
    "Please quote the quotation number above in any message about this booking.",
  ];
  for (const term of terms) {
    const lines = pdf.wrap(term, contentWidth - 14, 9);
    ensureSpace(lines.length * 12 + 4);
    pdf.text("-", margin, y, { size: 9, color: BRAND, font: "bold" });
    lines.forEach((line, index) => pdf.text(line, margin + 12, y + index * 12, { size: 9, color: MUTED }));
    y += lines.length * 12 + 5;
  }

  // ---------- Footer on every page ----------
  const total = pdf.pageCount;
  for (let index = 0; index < total; index += 1) {
    pdf.onPage(index, () => {
      pdf.line(margin, pdf.height - 46, margin + contentWidth, pdf.height - 46, RULE);
      pdf.text(`CaterPro  -  ${quotationNumber(booking)}  -  Booking ${booking._id.toHexString()}`, margin, pdf.height - 30, { size: 7.5, color: MUTED });
      pdf.text(`Page ${index + 1} of ${total}`, margin + contentWidth, pdf.height - 30, { size: 7.5, color: MUTED, align: "right" });
    });
  }

  return pdf.toBuffer({ title: `CaterPro quotation ${quotationNumber(booking)}`, author: manager.businessName || "CaterPro" });
}
