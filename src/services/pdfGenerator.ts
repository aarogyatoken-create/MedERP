import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type {
  BillRecord,
  InvoiceFormatConfig,
  MedicalProfile,
  PrinterType,
} from '../types/erp';

function safeNum(val: unknown): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

function formatCurrency(val: unknown): string {
  return `Rs. ${safeNum(val).toFixed(2)}`;
}

function formatDateShort(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatPhone(phone?: string): string {
  const digits = (phone || '').replace(/\D/g, '');
  return digits ? `+${digits}` : '—';
}

function hexToRgb(hex?: string, fallback: [number, number, number] = [13, 148, 136]): [number, number, number] {
  if (!hex) return fallback;
  const cleaned = hex.replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return fallback;
  return [
    parseInt(cleaned.slice(0, 2), 16),
    parseInt(cleaned.slice(2, 4), 16),
    parseInt(cleaned.slice(4, 6), 16),
  ];
}

function resolveTemplate(
  profile: MedicalProfile,
  format: PrinterType,
  template?: InvoiceFormatConfig
): Required<
  Pick<
    InvoiceFormatConfig,
    | 'layoutPreset'
    | 'accentColor'
    | 'headerNote'
    | 'footerNote'
    | 'showGstSplit'
    | 'showHsn'
    | 'showBatch'
    | 'showExpiry'
    | 'showMrp'
    | 'showRefillNote'
  >
> & { logoDataUrl?: string } {
  return {
    layoutPreset: template?.layoutPreset || format || profile.printerType,
    accentColor: template?.accentColor || '#0f766e',
    headerNote: template?.headerNote || 'GST Tax Invoice • Schedule H / H1 Compliant',
    footerNote:
      template?.footerNote || 'Goods once sold will not be taken back without original invoice.',
    showGstSplit: template?.showGstSplit ?? true,
    showHsn: template?.showHsn ?? true,
    showBatch: template?.showBatch ?? true,
    showExpiry: template?.showExpiry ?? true,
    showMrp: template?.showMrp ?? true,
    showRefillNote: template?.showRefillNote ?? true,
    logoDataUrl: template?.customLogoDataUrl || profile.logoUrl,
  };
}

/**
 * Generates a GST-compliant PDF invoice in either A4 or 80mm thermal format,
 * respecting tenant-level custom format settings when provided.
 */
export function buildInvoicePdf(
  bill: BillRecord,
  profile: MedicalProfile,
  format: PrinterType = profile.printerType,
  invoiceTemplate?: InvoiceFormatConfig
): jsPDF {
  const subtotal = safeNum(bill.subtotal);
  const gstTotal = safeNum(bill.gstTotal);
  const grandTotal = safeNum(bill.grandTotal);
  const tpl = resolveTemplate(profile, format, invoiceTemplate);
  const [r, g, b] = hexToRgb(tpl.accentColor);
  const activeFormat = format || tpl.layoutPreset;

  if (activeFormat === '80mm_thermal') {
    const estimatedHeight = Math.max(165, 118 + bill.items.length * 15);
    const doc = new jsPDF({
      orientation: 'portrait',
      unit: 'mm',
      format: [80, estimatedHeight],
    });

    let y = 8;
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    const storeLines = doc.splitTextToSize(profile.storeName || 'Medical Store', 72);
    doc.text(storeLines, 40, y, { align: 'center' });
    y += storeLines.length * 4.5;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    if (tpl.headerNote) {
      const noteLines = doc.splitTextToSize(tpl.headerNote, 72);
      doc.text(noteLines, 40, y, { align: 'center' });
      y += noteLines.length * 3.2;
    }
    const addrLines = doc.splitTextToSize(profile.address || '', 72);
    doc.text(addrLines, 40, y, { align: 'center' });
    y += addrLines.length * 3.2;

    doc.text(`DL: ${profile.drugLicenseNo || '—'}`, 40, y, { align: 'center' });
    y += 3.2;
    doc.text(`GSTIN: ${profile.gstin || '—'}`, 40, y, { align: 'center' });
    y += 3.2;
    doc.text(`Ph: ${formatPhone(profile.phone)}`, 40, y, { align: 'center' });
    y += 3.5;

    doc.setLineDashPattern([1, 1], 0);
    doc.line(4, y, 76, y);
    y += 4;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text('GST TAX INVOICE (80mm)', 40, y, { align: 'center' });
    y += 4;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.text(`Bill: ${bill.billNo}`, 4, y);
    doc.text(formatDateShort(bill.createdAt), 76, y, { align: 'right' });
    y += 3.5;
    const patientLines = doc.splitTextToSize(`Patient: ${bill.patientName}`, 72);
    doc.text(patientLines, 4, y);
    y += patientLines.length * 3.5;
    if (bill.doctorName) {
      doc.text(`Dr.: ${bill.doctorName}`, 4, y);
      y += 3.5;
    }
    doc.text(`Mode: ${bill.paymentMode}`, 4, y);
    y += 3;

    doc.line(4, y, 76, y);
    y += 3.5;
    doc.setFont('helvetica', 'bold');
    doc.text('ITEM / META', 4, y);
    doc.text('QTY', 50, y, { align: 'right' });
    doc.text('AMT', 76, y, { align: 'right' });
    y += 2.5;
    doc.line(4, y, 76, y);
    y += 3.5;

    doc.setFont('helvetica', 'normal');
    bill.items.forEach((item) => {
      const lineTotal = safeNum(item.amount) + safeNum(item.gstAmount);
      doc.setFont('helvetica', 'bold');
      doc.text(item.name.slice(0, 28), 4, y);
      doc.text(String(safeNum(item.qty)), 50, y, { align: 'right' });
      doc.text(lineTotal.toFixed(2), 76, y, { align: 'right' });
      y += 3.2;

      const metaParts: string[] = [];
      if (tpl.showBatch) metaParts.push(`B:${item.batchNo}`);
      if (tpl.showExpiry) metaParts.push(`Exp:${item.expiry.slice(0, 7)}`);
      if (tpl.showHsn) metaParts.push(`HSN:${item.hsnCode}`);
      if (tpl.showMrp && item.mrp !== undefined) metaParts.push(`MRP:${safeNum(item.mrp).toFixed(2)}`);
      metaParts.push(`GST:${safeNum(item.gstPercent)}%`);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.5);
      doc.text(metaParts.join(' | '), 4, y);
      y += 4;
      doc.setFontSize(7);
    });

    doc.line(4, y, 76, y);
    y += 4;

    doc.text('Taxable Subtotal:', 4, y);
    doc.text(formatCurrency(subtotal), 76, y, { align: 'right' });
    y += 3.5;

    if (tpl.showGstSplit) {
      doc.text('CGST:', 4, y);
      doc.text(formatCurrency(gstTotal / 2), 76, y, { align: 'right' });
      y += 3.5;
      doc.text('SGST:', 4, y);
      doc.text(formatCurrency(gstTotal / 2), 76, y, { align: 'right' });
      y += 3.5;
    } else {
      doc.text('GST Total:', 4, y);
      doc.text(formatCurrency(gstTotal), 76, y, { align: 'right' });
      y += 3.5;
    }
    y += 1;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text('GRAND TOTAL:', 4, y);
    doc.text(formatCurrency(grandTotal), 76, y, { align: 'right' });
    y += 5;

    doc.setLineDashPattern([], 0);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    if (tpl.showRefillNote && bill.refillReminderDate) {
      doc.text(
        `Refill Reminder: ${formatDateShort(bill.refillReminderDate)}`,
        40,
        y,
        { align: 'center' }
      );
      y += 3.5;
    }
    if (tpl.footerNote) {
      const footLines = doc.splitTextToSize(tpl.footerNote, 72);
      doc.text(footLines, 40, y, { align: 'center' });
      y += footLines.length * 3.2;
    }
    doc.text('Powered by MedAgent ERP', 40, y, { align: 'center' });
    return doc;
  }

  // Standard A4 GST Tax Invoice
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  // Top Accent Strip
  doc.setFillColor(r, g, b);
  doc.rect(0, 0, 210, 8, 'F');

  let titleX = 14;
  if (tpl.logoDataUrl && tpl.logoDataUrl.startsWith('data:image/')) {
    try {
      const imgType = tpl.logoDataUrl.includes('png') ? 'PNG' : 'JPEG';
      doc.addImage(tpl.logoDataUrl, imgType, 14, 13, 14, 14);
      titleX = 31;
    } catch {
      titleX = 14;
    }
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(15, 23, 42);
  doc.text(profile.storeName || 'Medical Store', titleX, 22);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(r, g, b);
  if (tpl.headerNote) {
    doc.text(tpl.headerNote, titleX, 27);
  }

  doc.setTextColor(71, 85, 105);
  doc.text(profile.address || '', 14, 33);
  doc.text(`Drug License No: ${profile.drugLicenseNo}   |   GSTIN: ${profile.gstin}`, 14, 38);
  doc.text(
    `Phone: ${formatPhone(profile.phone)}${profile.email ? `   |   ${profile.email}` : ''}`,
    14,
    42.5
  );

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(r, g, b);
  doc.text(bill.type === 'SALE' ? 'GST TAX INVOICE' : 'PURCHASE VOUCHER', 196, 22, {
    align: 'right',
  });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(51, 65, 85);
  doc.text(`Invoice No: ${bill.billNo}`, 196, 29, { align: 'right' });
  doc.text(`Date: ${formatDateShort(bill.createdAt)}`, 196, 34, { align: 'right' });
  doc.text(`Payment Mode: ${bill.paymentMode}`, 196, 39, { align: 'right' });

  doc.setDrawColor(226, 232, 240);
  doc.line(14, 46, 196, 46);

  // Patient / Party Block
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(14, 50, 182, 20, 2, 2, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text(bill.type === 'SALE' ? 'BILLED TO (PATIENT)' : 'SUPPLIER DETAILS', 18, 57);
  doc.setFont('helvetica', 'normal');
  doc.text(`${bill.patientName}`, 18, 63);
  doc.text(`Phone: ${formatPhone(bill.patientPhone)}`, 18, 67.5);

  if (bill.doctorName) {
    doc.setFont('helvetica', 'bold');
    doc.text('PRESCRIBED BY', 120, 57);
    doc.setFont('helvetica', 'normal');
    doc.text(bill.doctorName, 120, 63);
  }
  if (tpl.showRefillNote && bill.refillReminderDate) {
    doc.setTextColor(r, g, b);
    doc.text(`Next Refill Reminder: ${formatDateShort(bill.refillReminderDate)}`, 120, 67.5);
  }

  // Dynamic Columns based on InvoiceFormatConfig
  const headers: string[] = ['#', 'Medicine'];
  if (tpl.showHsn) headers.push('HSN');
  if (tpl.showBatch) headers.push('Batch');
  if (tpl.showExpiry) headers.push('Expiry');
  headers.push('Qty');
  if (tpl.showMrp) headers.push('MRP');
  headers.push('Rate', 'GST%', 'Total (Rs.)');

  const bodyRows = bill.items.map((item, idx) => {
    const lineTotal = safeNum(item.amount) + safeNum(item.gstAmount);
    const row: Array<string | number> = [idx + 1, item.name];
    if (tpl.showHsn) row.push(item.hsnCode);
    if (tpl.showBatch) row.push(item.batchNo);
    if (tpl.showExpiry) row.push(item.expiry.slice(0, 7));
    row.push(safeNum(item.qty));
    if (tpl.showMrp) row.push(safeNum(item.mrp).toFixed(2));
    row.push(safeNum(item.rate).toFixed(2), `${safeNum(item.gstPercent)}%`, lineTotal.toFixed(2));
    return row;
  });

  const lastColIdx = headers.length - 1;

  autoTable(doc, {
    startY: 76,
    head: [headers],
    body: bodyRows,
    headStyles: {
      fillColor: [r, g, b],
      textColor: 255,
      fontSize: 8.5,
      fontStyle: 'bold',
    },
    bodyStyles: {
      fontSize: 8.5,
      textColor: [30, 41, 59],
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    columnStyles: {
      0: { cellWidth: 9, halign: 'center' },
      [lastColIdx]: { halign: 'right', fontStyle: 'bold' },
    },
    margin: { left: 14, right: 14 },
  });

  const finalY =
    (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? 130;

  let totalsY = finalY + 8;
  if (totalsY + 62 > 285) {
    doc.addPage();
    totalsY = 20;
  }

  // Totals Box
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(124, totalsY, 72, 34, 2, 2, 'F');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text('Taxable Subtotal:', 129, totalsY + 8);
  doc.text(formatCurrency(subtotal), 191, totalsY + 8, { align: 'right' });

  if (tpl.showGstSplit) {
    doc.text('CGST:', 129, totalsY + 14);
    doc.text(formatCurrency(gstTotal / 2), 191, totalsY + 14, { align: 'right' });

    doc.text('SGST:', 129, totalsY + 20);
    doc.text(formatCurrency(gstTotal / 2), 191, totalsY + 20, { align: 'right' });
  } else {
    doc.text('GST Total:', 129, totalsY + 17);
    doc.text(formatCurrency(gstTotal), 191, totalsY + 17, { align: 'right' });
  }

  doc.setDrawColor(203, 213, 225);
  doc.line(128, totalsY + 23.5, 192, totalsY + 23.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(r, g, b);
  doc.text('Grand Total:', 129, totalsY + 30);
  doc.text(formatCurrency(grandTotal), 191, totalsY + 30, { align: 'right' });

  // Compliance Footer
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('Generated by MedAgent Pharmacy ERP • Automated GST Billing', 14, totalsY + 12);
  doc.text(`Issued via: ${bill.createdByAgent}`, 14, totalsY + 17);
  if (tpl.footerNote) {
    const footLines = doc.splitTextToSize(tpl.footerNote, 105);
    doc.text(footLines, 14, totalsY + 26);
  }

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(30, 41, 59);
  doc.text(`For ${profile.storeName}`, 196, totalsY + 48, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.text('Authorized Pharmacist / Signatory', 196, totalsY + 58, { align: 'right' });

  return doc;
}

export function downloadInvoicePdf(
  bill: BillRecord,
  profile: MedicalProfile,
  format: PrinterType = profile.printerType,
  invoiceTemplate?: InvoiceFormatConfig
) {
  const doc = buildInvoicePdf(bill, profile, format, invoiceTemplate);
  const safeName = (bill.patientName || 'Patient').replace(/[^a-zA-Z0-9_-]/g, '_');
  doc.save(`${bill.billNo}_${safeName}_${format}.pdf`);
}
