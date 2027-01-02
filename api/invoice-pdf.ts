import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';

export interface PdfRequest {
  method: string;
  query: Record<string, string | string[] | undefined>;
}

export interface PdfResponse {
  status: (code: number) => PdfResponse;
  setHeader: (name: string, value: string) => void;
  send: (body: unknown) => void;
  json: (body: unknown) => void;
}

interface InvoiceTemplateDoc {
  layoutPreset?: 'A4' | '80mm_thermal';
  accentColor?: string;
  headerNote?: string;
  footerNote?: string;
  showGstSplit?: boolean;
  showHsn?: boolean;
  showBatch?: boolean;
  showExpiry?: boolean;
  showMrp?: boolean;
  showRefillNote?: boolean;
  customLogoDataUrl?: string;
}

function getAdminDb() {
  const envProjectId =
    process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || undefined;

  if (!getApps().length) {
    const rawJson = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
    if (rawJson) {
      const parsed = JSON.parse(rawJson) as {
        project_id?: string;
        projectId?: string;
        client_email?: string;
        clientEmail?: string;
        private_key?: string;
        privateKey?: string;
      };
      const projectId = parsed.project_id || parsed.projectId || envProjectId;
      const clientEmail = parsed.client_email || parsed.clientEmail;
      const privateKey = (parsed.private_key || parsed.privateKey || '').replace(/\\n/g, '\n');

      if (projectId && clientEmail && privateKey) {
        initializeApp({
          credential: cert({ projectId, clientEmail, privateKey }),
          projectId,
        });
      } else {
        initializeApp({ projectId });
      }
    } else {
      initializeApp({ projectId: envProjectId });
    }
  }
  return getFirestore();
}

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

function hexToRgb(
  hex?: string,
  fallback: [number, number, number] = [15, 118, 110]
): [number, number, number] {
  if (!hex) return fallback;
  const cleaned = hex.replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) return fallback;
  return [
    parseInt(cleaned.slice(0, 2), 16),
    parseInt(cleaned.slice(2, 4), 16),
    parseInt(cleaned.slice(4, 6), 16),
  ];
}

function buildStyledInvoicePdfBuffer(params: {
  format: 'A4' | '80mm_thermal';
  profile: {
    storeName?: string;
    address?: string;
    drugLicenseNo?: string;
    gstin?: string;
    phone?: string;
    email?: string;
    logoUrl?: string;
  };
  template?: InvoiceTemplateDoc;
  bill: {
    billNo: string;
    type: string;
    patientName: string;
    patientPhone: string;
    doctorName?: string;
    paymentMode: string;
    createdAt: string;
    createdByAgent?: string;
    refillReminderDate?: string;
    subtotal: number;
    gstTotal: number;
    grandTotal: number;
    items: Array<{
      name?: string;
      hsnCode?: string;
      batchNo?: string;
      expiry?: string;
      qty?: number;
      mrp?: number;
      rate?: number;
      gstPercent?: number;
      amount?: number;
      gstAmount?: number;
    }>;
  };
}): Buffer {
  const { format, profile, template, bill } = params;
  const [r, g, b] = hexToRgb(template?.accentColor);
  const showHsn = template?.showHsn ?? true;
  const showBatch = template?.showBatch ?? true;
  const showExpiry = template?.showExpiry ?? true;
  const showMrp = template?.showMrp ?? true;
  const showGstSplit = template?.showGstSplit ?? true;
  const showRefillNote = template?.showRefillNote ?? true;
  const headerNote = template?.headerNote || 'GST Tax Invoice • Schedule H / H1 Compliant';
  const footerNote =
    template?.footerNote || 'Goods once sold will not be taken back without original invoice.';
  const logoDataUrl = template?.customLogoDataUrl || profile.logoUrl;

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
    doc.text(doc.splitTextToSize(profile.storeName || 'Medical Store', 72), 40, y, {
      align: 'center',
    });
    y += 5;

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7);
    doc.text(doc.splitTextToSize(profile.address || '', 72), 40, y, { align: 'center' });
    y += 7;
    doc.text(`DL: ${profile.drugLicenseNo || '—'} | GSTIN: ${profile.gstin || '—'}`, 40, y, {
      align: 'center',
    });
    y += 4;
    doc.text(`Bill: ${bill.billNo}`, 4, y);
    doc.text(formatDateShort(bill.createdAt), 76, y, { align: 'right' });
    y += 4;
    doc.text(`Patient: ${bill.patientName}`, 4, y);
    y += 4;
    doc.line(4, y, 76, y);
    y += 4;

    bill.items.forEach((it) => {
      const lineTotal = safeNum(it.amount) + safeNum(it.gstAmount);
      doc.setFont('helvetica', 'bold');
      doc.text(String(it.name || 'Item').slice(0, 28), 4, y);
      doc.text(String(safeNum(it.qty)), 52, y, { align: 'right' });
      doc.text(lineTotal.toFixed(2), 76, y, { align: 'right' });
      y += 4;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.5);
      doc.text(
        `B:${it.batchNo || '-'} | Exp:${String(it.expiry || '').slice(0, 7) || '-'} | GST:${safeNum(it.gstPercent)}%`,
        4,
        y
      );
      y += 4.5;
      doc.setFontSize(7);
    });

    doc.line(4, y, 76, y);
    y += 4;
    doc.text('Subtotal:', 4, y);
    doc.text(formatCurrency(bill.subtotal), 76, y, { align: 'right' });
    y += 4;
    doc.text('GST Total:', 4, y);
    doc.text(formatCurrency(bill.gstTotal), 76, y, { align: 'right' });
    y += 4.5;
    doc.setFont('helvetica', 'bold');
    doc.text('GRAND TOTAL:', 4, y);
    doc.text(formatCurrency(bill.grandTotal), 76, y, { align: 'right' });

    return Buffer.from(doc.output('arraybuffer'));
  }

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
  });

  doc.setFillColor(r, g, b);
  doc.rect(0, 0, 210, 8, 'F');

  let titleX = 14;
  if (logoDataUrl && logoDataUrl.startsWith('data:image/')) {
    try {
      const imgType = logoDataUrl.includes('png') ? 'PNG' : 'JPEG';
      doc.addImage(logoDataUrl, imgType, 14, 13, 14, 14);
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
  doc.text(headerNote, titleX, 27);

  doc.setTextColor(71, 85, 105);
  doc.text(profile.address || '', 14, 33);
  doc.text(
    `Drug License No: ${profile.drugLicenseNo || '—'}   |   GSTIN: ${profile.gstin || '—'}`,
    14,
    38
  );
  doc.text(
    `Phone: ${formatPhone(profile.phone)}${profile.email ? `   |   ${profile.email}` : ''}`,
    14,
    42.5
  );

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(r, g, b);
  doc.text(bill.type === 'PURCHASE' ? 'PURCHASE VOUCHER' : 'GST TAX INVOICE', 196, 22, {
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

  doc.setFillColor(248, 250, 252);
  doc.roundedRect(14, 50, 182, 20, 2, 2, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(15, 23, 42);
  doc.text(bill.type === 'PURCHASE' ? 'SUPPLIER DETAILS' : 'BILLED TO (PATIENT)', 18, 57);
  doc.setFont('helvetica', 'normal');
  doc.text(bill.patientName, 18, 63);
  doc.text(`Phone: ${formatPhone(bill.patientPhone)}`, 18, 67.5);

  if (bill.doctorName) {
    doc.setFont('helvetica', 'bold');
    doc.text('PRESCRIBED BY', 120, 57);
    doc.setFont('helvetica', 'normal');
    doc.text(bill.doctorName, 120, 63);
  }
  if (showRefillNote && bill.refillReminderDate) {
    doc.setTextColor(r, g, b);
    doc.text(`Next Refill Reminder: ${formatDateShort(bill.refillReminderDate)}`, 120, 67.5);
  }

  const headers: string[] = ['#', 'Medicine'];
  if (showHsn) headers.push('HSN');
  if (showBatch) headers.push('Batch');
  if (showExpiry) headers.push('Expiry');
  headers.push('Qty');
  if (showMrp) headers.push('MRP');
  headers.push('Rate', 'GST%', 'Total (Rs.)');

  const bodyRows = bill.items.map((it, idx) => {
    const lineTotal = safeNum(it.amount) + safeNum(it.gstAmount);
    const row: Array<string | number> = [idx + 1, it.name || 'Item'];
    if (showHsn) row.push(it.hsnCode || '30049099');
    if (showBatch) row.push(it.batchNo || '-');
    if (showExpiry) row.push(String(it.expiry || '').slice(0, 7) || '-');
    row.push(safeNum(it.qty));
    if (showMrp) row.push(safeNum(it.mrp ?? it.rate).toFixed(2));
    row.push(safeNum(it.rate).toFixed(2), `${safeNum(it.gstPercent)}%`, lineTotal.toFixed(2));
    return row;
  });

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
    bodyStyles: { fontSize: 8.5, textColor: [30, 41, 59] },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: {
      0: { cellWidth: 9, halign: 'center' },
      [headers.length - 1]: { halign: 'right', fontStyle: 'bold' },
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

  doc.setFillColor(248, 250, 252);
  doc.roundedRect(124, totalsY, 72, 34, 2, 2, 'F');
  doc.setFontSize(9);
  doc.setTextColor(71, 85, 105);
  doc.text('Taxable Subtotal:', 129, totalsY + 8);
  doc.text(formatCurrency(bill.subtotal), 191, totalsY + 8, { align: 'right' });

  if (showGstSplit) {
    doc.text('CGST:', 129, totalsY + 14);
    doc.text(formatCurrency(safeNum(bill.gstTotal) / 2), 191, totalsY + 14, { align: 'right' });
    doc.text('SGST:', 129, totalsY + 20);
    doc.text(formatCurrency(safeNum(bill.gstTotal) / 2), 191, totalsY + 20, { align: 'right' });
  } else {
    doc.text('GST Total:', 129, totalsY + 17);
    doc.text(formatCurrency(bill.gstTotal), 191, totalsY + 17, { align: 'right' });
  }

  doc.setDrawColor(203, 213, 225);
  doc.line(128, totalsY + 23.5, 192, totalsY + 23.5);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(r, g, b);
  doc.text('Grand Total:', 129, totalsY + 30);
  doc.text(formatCurrency(bill.grandTotal), 191, totalsY + 30, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(100, 116, 139);
  doc.text('Generated by MedAgent Pharmacy ERP • Automated GST Billing', 14, totalsY + 12);
  doc.text(`Issued via: ${bill.createdByAgent || 'WhatsAppAgent'}`, 14, totalsY + 17);
  doc.text(doc.splitTextToSize(footerNote, 105), 14, totalsY + 26);

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(30, 41, 59);
  doc.text(`For ${profile.storeName || 'Medical Store'}`, 196, totalsY + 48, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.text('Authorized Pharmacist / Signatory', 196, totalsY + 58, { align: 'right' });

  return Buffer.from(doc.output('arraybuffer'));
}

export default async function handler(req: PdfRequest, res: PdfResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const medicalId = String(req.query.medicalId || process.env.DEFAULT_MEDICAL_ID || 'MED-DEMO-001');
  const billId = String(req.query.billId || '');
  if (!billId) {
    return res.status(400).json({ error: 'Missing billId' });
  }

  const db = getAdminDb();
  const medRef = db.collection('medicals').doc(medicalId);
  const [medSnap, billSnap] = await Promise.all([
    medRef.get(),
    medRef.collection('bills').doc(billId).get(),
  ]);

  if (!billSnap.exists) {
    return res.status(404).json({ error: 'Bill not found' });
  }

  const medData = (medSnap.data() || {}) as {
    profile?: PdfRequest extends never ? never : Record<string, string>;
    invoiceTemplate?: InvoiceTemplateDoc;
  };
  const profile = (medData.profile || {}) as {
    storeName?: string;
    address?: string;
    drugLicenseNo?: string;
    gstin?: string;
    phone?: string;
    email?: string;
    logoUrl?: string;
    printerType?: 'A4' | '80mm_thermal';
  };
  const billData = (billSnap.data() || {}) as {
    billNo?: string;
    type?: string;
    patientName?: string;
    patientPhone?: string;
    doctorName?: string;
    paymentMode?: string;
    createdAt?: string;
    createdByAgent?: string;
    refillReminderDate?: string;
    subtotal?: number;
    gstTotal?: number;
    grandTotal?: number;
    items?: Array<{
      name?: string;
      hsnCode?: string;
      batchNo?: string;
      expiry?: string;
      qty?: number;
      mrp?: number;
      rate?: number;
      gstPercent?: number;
      amount?: number;
      gstAmount?: number;
    }>;
  };

  const queryFormat = req.query.format;
  const format: 'A4' | '80mm_thermal' =
    queryFormat === '80mm_thermal' || queryFormat === 'A4'
      ? queryFormat
      : medData.invoiceTemplate?.layoutPreset || profile.printerType || 'A4';

  const pdfBuffer = buildStyledInvoicePdfBuffer({
    format,
    profile,
    template: medData.invoiceTemplate,
    bill: {
      billNo: billData.billNo || billId,
      type: billData.type || 'SALE',
      patientName: billData.patientName || 'Walk-in Patient',
      patientPhone: billData.patientPhone || '',
      doctorName: billData.doctorName,
      paymentMode: billData.paymentMode || 'CASH',
      createdAt: billData.createdAt || new Date().toISOString(),
      createdByAgent: billData.createdByAgent || 'WhatsAppAgent',
      refillReminderDate: billData.refillReminderDate,
      subtotal: safeNum(billData.subtotal),
      gstTotal: safeNum(billData.gstTotal),
      grandTotal: safeNum(billData.grandTotal),
      items: billData.items || [],
    },
  });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `inline; filename="${billData.billNo || billId}.pdf"`);
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).send(pdfBuffer);
}
