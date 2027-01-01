import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import type { BillRecord, MedicalProfile, PrinterType } from '../types/erp';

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

/**
 * Generates a GST-compliant PDF invoice in either A4 or 80mm thermal format.
 */
export function buildInvoicePdf(
  bill: BillRecord,
  profile: MedicalProfile,
  format: PrinterType = profile.printerType
): jsPDF {
  const subtotal = safeNum(bill.subtotal);
  const gstTotal = safeNum(bill.gstTotal);
  const grandTotal = safeNum(bill.grandTotal);

  if (format === '80mm_thermal') {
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
    doc.text('ITEM / BATCH / EXP', 4, y);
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
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.5);
      doc.text(
        `B:${item.batchNo} | Exp:${item.expiry.slice(0, 7)} | HSN:${item.hsnCode} | GST:${safeNum(item.gstPercent)}%`,
        4,
        y
      );
      y += 4;
      doc.setFontSize(7);
    });

    doc.line(4, y, 76, y);
    y += 4;

    doc.text('Taxable Subtotal:', 4, y);
    doc.text(formatCurrency(subtotal), 76, y, { align: 'right' });
    y += 3.5;
    doc.text('CGST:', 4, y);
    doc.text(formatCurrency(gstTotal / 2), 76, y, { align: 'right' });
    y += 3.5;
    doc.text('SGST:', 4, y);
    doc.text(formatCurrency(gstTotal / 2), 76, y, { align: 'right' });
    y += 4.5;

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9);
    doc.text('GRAND TOTAL:', 4, y);
    doc.text(formatCurrency(grandTotal), 76, y, { align: 'right' });
    y += 5;

    doc.setLineDashPattern([], 0);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.5);
    if (bill.refillReminderDate) {
      doc.text(
        `Refill Reminder: ${formatDateShort(bill.refillReminderDate)}`,
        40,
        y,
        { align: 'center' }
      );
      y += 3.5;
    }
    doc.text('Get Well Soon! Powered by MedAgent ERP', 40, y, { align: 'center' });
    return doc;
  }

  // Standard A4 GST Tax Invoice
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  // Top Teal Brand Strip
  doc.setFillColor(13, 148, 136);
  doc.rect(0, 0, 210, 8, 'F');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.setTextColor(15, 23, 42);
  doc.text(profile.storeName || 'Medical Store', 14, 22);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text(profile.address || '', 14, 28);
  doc.text(`Drug License No: ${profile.drugLicenseNo}   |   GSTIN: ${profile.gstin}`, 14, 33);
  doc.text(`Phone: ${formatPhone(profile.phone)}${profile.email ? `   |   ${profile.email}` : ''}`, 14, 38);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(13, 148, 136);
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
  doc.line(14, 44, 196, 44);

  // Patient / Party Block
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(14, 48, 182, 20, 2, 2, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text(bill.type === 'SALE' ? 'BILLED TO (PATIENT)' : 'SUPPLIER DETAILS', 18, 55);
  doc.setFont('helvetica', 'normal');
  doc.text(`${bill.patientName}`, 18, 61);
  doc.text(`Phone: ${formatPhone(bill.patientPhone)}`, 18, 65.5);

  if (bill.doctorName) {
    doc.setFont('helvetica', 'bold');
    doc.text('PRESCRIBED BY', 120, 55);
    doc.setFont('helvetica', 'normal');
    doc.text(bill.doctorName, 120, 61);
  }
  if (bill.refillReminderDate) {
    doc.setTextColor(15, 118, 110);
    doc.text(`Next Refill Reminder: ${formatDateShort(bill.refillReminderDate)}`, 120, 65.5);
  }

  // Items Table
  autoTable(doc, {
    startY: 74,
    head: [['#', 'Medicine', 'HSN', 'Batch', 'Expiry', 'Qty', 'Rate', 'GST%', 'Total (Rs.)']],
    body: bill.items.map((item, idx) => {
      const lineTotal = safeNum(item.amount) + safeNum(item.gstAmount);
      return [
        idx + 1,
        item.name,
        item.hsnCode,
        item.batchNo,
        item.expiry.slice(0, 7),
        safeNum(item.qty),
        safeNum(item.rate).toFixed(2),
        `${safeNum(item.gstPercent)}%`,
        lineTotal.toFixed(2),
      ];
    }),
    headStyles: {
      fillColor: [15, 118, 110],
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
      5: { halign: 'right' },
      6: { halign: 'right' },
      7: { halign: 'right' },
      8: { halign: 'right', fontStyle: 'bold' },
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

  doc.text('CGST:', 129, totalsY + 14);
  doc.text(formatCurrency(gstTotal / 2), 191, totalsY + 14, { align: 'right' });

  doc.text('SGST:', 129, totalsY + 20);
  doc.text(formatCurrency(gstTotal / 2), 191, totalsY + 20, { align: 'right' });

  doc.setDrawColor(203, 213, 225);
  doc.line(128, totalsY + 23.5, 192, totalsY + 23.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(15, 118, 110);
  doc.text('Grand Total:', 129, totalsY + 30);
  doc.text(formatCurrency(grandTotal), 191, totalsY + 30, { align: 'right' });

  // Compliance Footer
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('Generated by MedAgent Pharmacy ERP • Automated GST Billing', 14, totalsY + 12);
  doc.text(`Issued via: ${bill.createdByAgent}`, 14, totalsY + 17);
  doc.text('Goods once sold will not be taken back without original invoice.', 14, totalsY + 26);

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
  format: PrinterType = profile.printerType
) {
  const doc = buildInvoicePdf(bill, profile, format);
  const safeName = (bill.patientName || 'Patient').replace(/[^a-zA-Z0-9_-]/g, '_');
  doc.save(`${bill.billNo}_${safeName}_${format}.pdf`);
}
