import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';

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

function pdfEscape(input: string): string {
  return input
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

function buildSimpleInvoicePdfBuffer(params: {
  storeName: string;
  gstin: string;
  drugLicenseNo: string;
  billNo: string;
  createdAt: string;
  patientName: string;
  patientPhone: string;
  paymentMode: string;
  items: Array<{ name?: string; qty?: number; rate?: number; amount?: number; gstAmount?: number }>;
  subtotal: number;
  gstTotal: number;
  grandTotal: number;
  footerNote?: string;
}): Buffer {
  const lines: string[] = [
    `${params.storeName} — GST TAX INVOICE`,
    `GSTIN: ${params.gstin || '-'} | DL: ${params.drugLicenseNo || '-'}`,
    `Invoice: ${params.billNo} | Date: ${params.createdAt.slice(0, 10)} | Mode: ${params.paymentMode}`,
    `Patient: ${params.patientName} (${params.patientPhone || '-'})`,
    '------------------------------------------------------------------------',
    'Items:',
  ];

  params.items.forEach((it, idx) => {
    const lineTotal = Number(it.amount || 0) + Number(it.gstAmount || 0);
    lines.push(
      `${idx + 1}. ${String(it.name || 'Item')} x ${Number(it.qty || 1)} @ ${Number(it.rate || 0).toFixed(2)} = Rs.${lineTotal.toFixed(2)}`
    );
  });

  lines.push(
    '------------------------------------------------------------------------',
    `Subtotal: Rs.${params.subtotal.toFixed(2)} | GST: Rs.${params.gstTotal.toFixed(2)}`,
    `GRAND TOTAL: Rs.${params.grandTotal.toFixed(2)}`,
    params.footerNote || 'Goods once sold will not be taken back.'
  );

  const streamOps = ['BT', '/F1 11 Tf', '36 790 Td', '15 TL'];
  lines.forEach((line, i) => {
    if (i > 0) streamOps.push('T*');
    streamOps.push(`(${pdfEscape(line)}) Tj`);
  });
  streamOps.push('ET');
  const contentStream = streamOps.join('\n');

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(contentStream, 'utf8')} >>\nstream\n${contentStream}\nendstream\nendobj\n`,
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }

  const xrefStart = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;

  return Buffer.from(pdf, 'utf8');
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
    profile?: { storeName?: string; gstin?: string; drugLicenseNo?: string };
    invoiceTemplate?: { footerNote?: string };
  };
  const billData = billSnap.data() as {
    billNo?: string;
    createdAt?: string;
    patientName?: string;
    patientPhone?: string;
    paymentMode?: string;
    items?: Array<{ name?: string; qty?: number; rate?: number; amount?: number; gstAmount?: number }>;
    subtotal?: number;
    gstTotal?: number;
    grandTotal?: number;
  };

  const pdfBuffer = buildSimpleInvoicePdfBuffer({
    storeName: medData.profile?.storeName || 'Medical Store',
    gstin: medData.profile?.gstin || '',
    drugLicenseNo: medData.profile?.drugLicenseNo || '',
    billNo: billData.billNo || billId,
    createdAt: billData.createdAt || new Date().toISOString(),
    patientName: billData.patientName || 'Walk-in Patient',
    patientPhone: billData.patientPhone || '',
    paymentMode: billData.paymentMode || 'CASH',
    items: billData.items || [],
    subtotal: Number(billData.subtotal || 0),
    gstTotal: Number(billData.gstTotal || 0),
    grandTotal: Number(billData.grandTotal || 0),
    footerNote: medData.invoiceTemplate?.footerNote,
  });

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    `inline; filename="${billData.billNo || billId}.pdf"`
  );
  res.setHeader('Cache-Control', 'no-store');
  return res.status(200).send(pdfBuffer);
}
