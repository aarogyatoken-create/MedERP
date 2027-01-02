import crypto from 'node:crypto';
import { cert, getApps, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';

export interface WebhookRequest {
  method: string;
  query: Record<string, string | string[] | undefined>;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
  rawBody?: string | Buffer;
}

export interface WebhookResponse {
  status: (code: number) => WebhookResponse;
  send: (body: unknown) => void;
  json: (body: unknown) => void;
}

interface WhatsAppInboundMessage {
  id: string;
  from: string;
  timestamp: string;
  type: 'text' | 'image' | 'audio' | 'document' | 'interactive';
  text?: { body: string };
  image?: { id: string; mime_type: string; caption?: string };
  audio?: { id: string; mime_type: string; voice?: boolean };
  interactive?: {
    type: 'button_reply' | 'list_reply';
    button_reply?: { id: string; title: string };
  };
}

interface WhatsAppWebhookPayload {
  object: string;
  entry?: Array<{
    id: string;
    changes?: Array<{
      field: string;
      value: {
        metadata?: { display_phone_number?: string; phone_number_id?: string };
        contacts?: Array<{ wa_id: string; profile?: { name?: string } }>;
        messages?: WhatsAppInboundMessage[];
        statuses?: Array<{
          id: string;
          status: 'sent' | 'delivered' | 'read' | 'failed';
          recipient_id: string;
        }>;
      };
    }>;
  }>;
}

type StaffRole = 'OWNER' | 'STAFF';

interface AllowedNumberEntry {
  phone?: string;
  role?: string;
  active?: boolean;
}

interface ParsedBillDraft {
  patientName?: string;
  patientPhone?: string;
  doctorName?: string;
  paymentMode?: 'CASH' | 'UPI' | 'CARD' | 'CREDIT';
  refillCourseLabel?: string;
  items?: Array<{
    name: string;
    qty: number;
    isChronic?: boolean;
    courseDays?: number;
  }>;
}

interface DraftLineItem {
  medicineId: string;
  name: string;
  qty: number;
  sellingRate: number;
  gstPercent: number;
  isChronic?: boolean;
  courseDays?: number | null;
}

interface StoredBillDraftPayload {
  patientName?: string;
  patientPhone?: string;
  doctorName?: string | null;
  paymentMode?: 'CASH' | 'UPI' | 'CARD' | 'CREDIT';
  refillCourseLabel?: string | null;
  items?: DraftLineItem[];
  subtotal?: number;
  gstTotal?: number;
  grandTotal?: number;
  rawTranscript?: string;
  pdfPreviewUrl?: string;
}

interface StoredStockAdjustPayload {
  medicineId: string;
  medicineName: string;
  batchNo: string;
  currentQty: number;
  delta: number;
  reason: string;
}

interface ParsedPurchaseItem {
  name?: string;
  salt?: string;
  batchNo?: string;
  expiryDate?: string;
  hsnCode?: string;
  qty?: number;
  mrp?: number;
  purchaseRate?: number;
  gstPercent?: number;
  amount?: number;
}

interface StoredPurchasePayload {
  supplierName?: string;
  supplierGstin?: string;
  supplierPhone?: string;
  invoiceNo?: string;
  invoiceDate?: string;
  rawCaption?: string;
  items?: ParsedPurchaseItem[];
  subtotal?: number;
  gstTotal?: number;
  grandTotal?: number;
}

const GRAPH_VERSION = process.env.WHATSAPP_CLOUD_API_VERSION || 'v21.0';
const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || 'medagent_sai_verify_2027';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
const APP_BASE_URL = (process.env.APP_BASE_URL || 'https://med-erp-jet.vercel.app').replace(
  /\/+$/,
  ''
);

let firestoreSettingsApplied = false;

function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, '');
}

function stripUndefined<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefined(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v !== undefined) {
        out[k] = stripUndefined(v);
      }
    }
    return out as T;
  }
  return value;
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

  const db = getFirestore();
  if (!firestoreSettingsApplied) {
    try {
      db.settings({ ignoreUndefinedProperties: true });
    } catch {
      // Ignore if Firestore settings were already locked by an earlier call
    }
    firestoreSettingsApplied = true;
  }
  return db;
}

function extractRawBody(req: WebhookRequest): string | Buffer | null {
  if (typeof req.rawBody === 'string' || Buffer.isBuffer(req.rawBody)) {
    return req.rawBody;
  }
  if (typeof req.body === 'string' || Buffer.isBuffer(req.body)) {
    return req.body;
  }
  return null;
}

function verifyMetaSignature(req: WebhookRequest): boolean {
  if (process.env.SKIP_WEBHOOK_SIGNATURE_CHECK === 'true') return true;
  const secret = (process.env.WHATSAPP_APP_SECRET || '').trim();
  if (!secret) return true;

  const headerVal = req.headers['x-hub-signature-256'];
  const sig = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  if (!sig || !sig.startsWith('sha256=')) {
    return process.env.ALLOW_RAW_BODY_FALLBACK === 'true';
  }

  const raw = extractRawBody(req);
  if (!raw) {
    // Vercel parsed JSON body without raw bytes often fails HMAC; allow only when explicitly enabled
    if (process.env.ALLOW_RAW_BODY_FALLBACK === 'true') {
      console.warn('Webhook rawBody missing; allowing verified-header fallback.');
      return true;
    }
    const fallbackRaw = JSON.stringify(req.body ?? {});
    const expectedFallback =
      'sha256=' + crypto.createHmac('sha256', secret).update(fallbackRaw).digest('hex');
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedFallback);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }

  const expected =
    'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) return false;
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

export async function sendWhatsAppMessage(params: {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  payload: Record<string, unknown>;
}) {
  const endpoint = `https://graph.facebook.com/${GRAPH_VERSION}/${params.phoneNumberId}/messages`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: normalizePhone(params.to),
      ...params.payload,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`WhatsApp Cloud API error (${res.status}): ${errText}`);
  }
  return res.json() as Promise<{ messages?: Array<{ id: string }> }>;
}

export async function sendWhatsAppDocument(params: {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  documentUrl: string;
  filename: string;
  caption?: string;
}) {
  return sendWhatsAppMessage({
    phoneNumberId: params.phoneNumberId,
    accessToken: params.accessToken,
    to: params.to,
    payload: {
      type: 'document',
      document: {
        link: params.documentUrl,
        filename: params.filename,
        ...(params.caption ? { caption: params.caption } : {}),
      },
    },
  });
}

export async function fetchWhatsAppMediaBytes(
  mediaId: string,
  accessToken: string
): Promise<{ bytes: Buffer; mimeType: string }> {
  const metaRes = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${mediaId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!metaRes.ok) {
    throw new Error(`Failed to resolve WhatsApp media ${mediaId}: ${metaRes.status}`);
  }
  const meta = (await metaRes.json()) as { url: string; mime_type?: string };
  const binRes = await fetch(meta.url, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!binRes.ok) {
    throw new Error(`Failed to download WhatsApp media ${mediaId}: ${binRes.status}`);
  }
  const arr = await binRes.arrayBuffer();
  return {
    bytes: Buffer.from(arr),
    mimeType: meta.mime_type || 'application/octet-stream',
  };
}

function parseAllowedStaffMap(entries: AllowedNumberEntry[] | undefined): Map<string, StaffRole> {
  const map = new Map<string, StaffRole>();
  for (const entry of entries || []) {
    if (entry.active === false || !entry.phone) continue;
    const phone = normalizePhone(entry.phone);
    if (!phone) continue;
    const normalizedRole = String(entry.role || '').toUpperCase();
    const role: StaffRole = normalizedRole === 'OWNER' ? 'OWNER' : 'STAFF';
    map.set(phone, role);
  }
  return map;
}

function getEnvFallbackStaffMap(): Map<string, StaffRole> {
  const map = new Map<string, StaffRole>();
  const raw = process.env.ALLOWED_WHATSAPP_STAFF || '';
  for (const part of raw.split(',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const [phoneRaw, roleRaw] = trimmed.split(':');
    const phone = normalizePhone(phoneRaw || '');
    if (!phone) continue;
    map.set(phone, String(roleRaw || '').toUpperCase() === 'OWNER' ? 'OWNER' : 'STAFF');
  }
  return map;
}

async function resolveTenantByPhoneNumberId(phoneNumberId?: string): Promise<{
  medicalId: string;
  allowedNumbers: string[];
  staffRoles: Map<string, StaffRole>;
}> {
  const fallbackId = process.env.DEFAULT_MEDICAL_ID || 'MED-DEMO-001';
  const db = getAdminDb();
  const envMap = getEnvFallbackStaffMap();

  if (phoneNumberId) {
    const snap = await db
      .collection('medicals')
      .where('whatsappConfig.phoneNumberId', '==', phoneNumberId)
      .limit(1)
      .get();

    if (!snap.empty) {
      const doc = snap.docs[0];
      const data = doc.data() as { allowedWhatsAppNumbers?: AllowedNumberEntry[] };
      const staffRoles = parseAllowedStaffMap(data.allowedWhatsAppNumbers);
      for (const [phone, role] of envMap.entries()) {
        if (!staffRoles.has(phone)) staffRoles.set(phone, role);
      }
      return {
        medicalId: doc.id,
        allowedNumbers: Array.from(staffRoles.keys()),
        staffRoles,
      };
    }
  }

  const fallbackDoc = await db.collection('medicals').doc(fallbackId).get();
  const data = (fallbackDoc.data() || {}) as { allowedWhatsAppNumbers?: AllowedNumberEntry[] };
  const staffRoles = parseAllowedStaffMap(data.allowedWhatsAppNumbers);
  for (const [phone, role] of envMap.entries()) {
    if (!staffRoles.has(phone)) staffRoles.set(phone, role);
  }

  return {
    medicalId: fallbackId,
    allowedNumbers: Array.from(staffRoles.keys()),
    staffRoles,
  };
}

async function callGeminiJson(parts: Array<Record<string, unknown>>, prompt: string) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [...parts, { text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json' },
      }),
    }
  );
  if (!res.ok) return null;
  const json = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const rawText = json.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!rawText) return null;
  try {
    return JSON.parse(rawText) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function callGeminiText(prompt: string): Promise<string | null> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) return null;

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
      }),
    }
  );
  if (!res.ok) return null;
  const json = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  return json.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
}

async function saveChatMessage(params: {
  medicalId: string;
  contactPhone: string;
  contactName?: string;
  isAllowedStaff: boolean;
  staffRole?: StaffRole | null;
  messageId: string;
  sender: string;
  text: string;
  direction: 'inbound' | 'outbound';
  status: 'sent' | 'delivered' | 'read';
  mediaType?: 'text' | 'image' | 'audio' | 'document';
  mediaUrl?: string;
  fileName?: string;
  isAiGenerated?: boolean;
  agentName?: string;
  incrementUnread?: boolean;
}): Promise<boolean> {
  const db = getAdminDb();
  const phone = normalizePhone(params.contactPhone);
  const now = new Date().toISOString();
  const chatRef = db
    .collection('medicals')
    .doc(params.medicalId)
    .collection('whatsapp_chats')
    .doc(phone);

  const msgRef = chatRef.collection('messages').doc(params.messageId);
  const existingMsgSnap = await msgRef.get();
  const isDuplicateInbound = params.direction === 'inbound' && existingMsgSnap.exists;

  const existingSnap = await chatRef.get();
  const existingName = existingSnap.exists
    ? (existingSnap.data() as { contactName?: string })?.contactName
    : undefined;

  await chatRef.set(
    stripUndefined({
      contactPhone: phone,
      contactName: params.contactName || existingName || phone,
      lastMessage: params.text.slice(0, 140),
      lastTimestamp: now,
      isAllowedStaff: params.isAllowedStaff,
      staffRole: params.staffRole ?? null,
      isPatient: !params.isAllowedStaff,
      unreadCount:
        params.incrementUnread && !isDuplicateInbound
          ? FieldValue.increment(1)
          : FieldValue.increment(0),
    }),
    { merge: true }
  );

  await msgRef.set(
    stripUndefined({
      id: params.messageId,
      sender: params.sender,
      text: params.text,
      mediaType: params.mediaType || 'text',
      mediaUrl: params.mediaUrl || null,
      fileName: params.fileName || null,
      direction: params.direction,
      status: params.status,
      timestamp: now,
      isAiGenerated: Boolean(params.isAiGenerated),
      agentName: params.agentName || null,
    }),
    { merge: true }
  );

  return isDuplicateInbound;
}

function isLowStockReportQuery(text: string): boolean {
  return /\b(low\s*stock|reorder|shortage|kam\s*stock|out\s*of\s*stock|zero\s*stock|stock\s*alert)\b/i.test(
    text
  );
}

function isExpiryReportQuery(text: string): boolean {
  return /\b(expiry\s*list|near\s*expiry|expiring|expired|exp\s*list|expire)\b/i.test(text);
}

function isPurchaseStockUpdateIntent(text: string): boolean {
  return /\b(upadate|update|change|sync|post)\s*(?:stock|inventory)?\b.*?\b(bill|invoice|anusar|hisab|purchase)\b|\b(bill|invoice|purchase)\b.*?\b(upadate|update|change|sync|stock)\b|\b(upadate|update)\s*stock\b/i.test(
    text
  );
}

function parseStockAdjustCommand(
  text: string
): { queryName: string; delta: number; reason: string } | null {
  const m = text.match(
    /(?:stock|inventory)?\s*(.+?)\s*(?:me|mein|ka|ki)?\s*([+-]\s*\d+|\d+\s*(?:add|jodo|jodna|badhao|kam|ghatao|ghatana|minus|deduct))\b/i
  );
  if (!m) return null;

  const rawName = m[1]
    .replace(/\b(stock|inventory|update|upadate|adjust|set|karo|krdo|please|banao|bill)\b/gi, ' ')
    .trim();
  if (!rawName || rawName.length < 2) return null;

  const rawOp = m[2].replace(/\s+/g, '').toLowerCase();
  let delta = 0;
  if (/^[+-]\d+$/.test(rawOp)) {
    delta = Number(rawOp);
  } else {
    const num = Number((rawOp.match(/\d+/) || ['0'])[0]);
    if (!num) return null;
    delta = /(kam|ghat|minus|deduct)/.test(rawOp) ? -num : num;
  }

  if (!delta) return null;
  return {
    queryName: rawName,
    delta,
    reason: delta > 0 ? 'WhatsApp stock restock' : 'WhatsApp stock adjustment',
  };
}

function formatPurchasePreviewText(taskId: string, parsed: StoredPurchasePayload): string {
  const items = Array.isArray(parsed.items) ? parsed.items : [];
  const itemLines = items.slice(0, 12).map((it, idx) => {
    const name = String(it.name || `Item ${idx + 1}`);
    const qty = Math.max(0, Number(it.qty || 0));
    const rate = Number(it.purchaseRate ?? it.mrp ?? 0);
    const amt = Number(it.amount ?? qty * rate);
    const batch = it.batchNo ? `B:${it.batchNo}` : '';
    const exp = it.expiryDate ? `Exp:${String(it.expiryDate).slice(0, 7)}` : '';
    const meta = [batch, exp].filter(Boolean).join(' | ');
    return `${idx + 1}. *${name}* × +${qty} @ ₹${rate.toFixed(2)} = ₹${amt.toFixed(2)}${meta ? ` (${meta})` : ''}`;
  });

  const subtotal = Number(parsed.subtotal ?? 0);
  const gstTotal = Number(parsed.gstTotal ?? 0);
  const grandTotal = Number(parsed.grandTotal ?? subtotal + gstTotal);

  return [
    `🧾 *Purchase Bill Preview (${taskId})*`,
    `Supplier: *${parsed.supplierName || 'Unknown Supplier'}*${parsed.supplierGstin ? ` (${parsed.supplierGstin})` : ''}`,
    `Invoice: *${parsed.invoiceNo || '-'}* | Date: ${parsed.invoiceDate || '-'}`,
    itemLines.length ? itemLines.join('\n') : parsed.rawCaption || 'Items extracted from photo.',
    `Subtotal: ₹${subtotal.toFixed(2)} | GST: ₹${gstTotal.toFixed(2)}`,
    `Grand Total: *₹${grandTotal.toFixed(2)}*`,
    `Confirm to add stock & credit supplier ledger.`,
  ].join('\n');
}

function formatLowStockReport(
  items: Array<Record<string, unknown>>,
  medicalId: string
): string {
  const lowItems = items
    .filter((m) => {
      const qty = Number(m.stockQty ?? 0);
      const reorder = Number(m.reorderLevel ?? 15);
      return qty <= reorder;
    })
    .sort((a, b) => Number(a.stockQty ?? 0) - Number(b.stockQty ?? 0))
    .slice(0, 12);

  if (!lowItems.length) {
    return `✅ All SKUs in *${medicalId}* are above reorder level. Total items: ${items.length}.`;
  }

  const lines = lowItems.map((m, idx) => {
    const name = String(m.name || m.id);
    const qty = Number(m.stockQty ?? 0);
    const reorder = Number(m.reorderLevel ?? 15);
    const batch = String(m.batchNo || '-');
    const tag = qty === 0 ? 'OUT OF STOCK' : 'LOW';
    return `${idx + 1}. *${name}* [${tag}] — Qty: *${qty}* (Reorder: ${reorder}, Batch: ${batch})`;
  });

  return [
    `📉 *Low Stock Report (${medicalId})*`,
    `Showing ${lowItems.length} item(s) at/below reorder level:`,
    ...lines,
  ].join('\n');
}

function formatExpiryReport(
  items: Array<Record<string, unknown>>,
  medicalId: string
): string {
  const now = new Date();
  const cutoff = new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000);

  const expiring = items
    .filter((m) => {
      const rawExp = String(m.expiryDate || '');
      if (!rawExp) return false;
      const dt = new Date(rawExp.length === 7 ? `${rawExp}-28` : rawExp);
      return !Number.isNaN(dt.getTime()) && dt <= cutoff;
    })
    .sort((a, b) => String(a.expiryDate || '').localeCompare(String(b.expiryDate || '')))
    .slice(0, 10);

  if (!expiring.length) {
    return `✅ No batches expiring within 90 days in *${medicalId}*.`;
  }

  const lines = expiring.map((m, idx) => {
    const name = String(m.name || m.id);
    const exp = String(m.expiryDate || '-').slice(0, 10);
    const qty = Number(m.stockQty ?? 0);
    return `${idx + 1}. *${name}* — Exp: *${exp}* (Qty: ${qty}, Batch: ${String(m.batchNo || '-')})`;
  });

  return [`⏳ *Expiry Alert (<= 90 days, ${medicalId})*`, ...lines].join('\n');
}

function formatInventoryMatches(
  items: Array<Record<string, unknown>>,
  rawQuery: string,
  medicalId: string
): string {
  const cleaned = rawQuery
    .replace(
      /\b(stock|qty|quantity|available|batch|expiry|exp|rate|price|tab|tablet|cap|capsule|syr|syrup|ka|ki|ke|hai|batao|check|list)\b/gi,
      ' '
    )
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  const tokens = cleaned.split(' ').filter((t) => t.length >= 2);
  const matches = items
    .filter((m) => {
      const hay = `${m.name || ''} ${m.salt || ''} ${m.batchNo || ''}`.toLowerCase();
      if (!tokens.length) return true;
      return tokens.some((tok) => hay.includes(tok));
    })
    .slice(0, 4);

  if (!matches.length) {
    return `No matching stock found for "${rawQuery}" in ${medicalId}. Try *"low stock list batao"* or *"expiry list"*.`;
  }

  return matches
    .map((m) => {
      const name = String(m.name || m.id);
      const qty = Number(m.stockQty ?? 0);
      const reorder = Number(m.reorderLevel ?? 15);
      const batch = String(m.batchNo || '-');
      const exp = String(m.expiryDate || '-');
      const rate = m.sellingRate ?? m.mrp ?? '-';
      const statusTag = qty <= 0 ? 'OUT' : qty <= reorder ? 'LOW' : 'OK';
      return `📦 *${name}* [${statusTag}]\n• Stock: ${qty} (Reorder: ${reorder}) | Batch: ${batch}\n• Exp: ${exp} | Rate: ₹${rate}`;
    })
    .join('\n\n');
}

async function lookupInventoryStock(medicalId: string, rawQuery: string): Promise<string> {
  const db = getAdminDb();
  const snap = await db.collection('medicals').doc(medicalId).collection('inventory').get();
  if (snap.empty) {
    return `Inventory empty for ${medicalId}. Use "Sync to Firebase" in Settings.`;
  }

  const items = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) }));
  if (isLowStockReportQuery(rawQuery)) {
    return formatLowStockReport(items, medicalId);
  }
  if (isExpiryReportQuery(rawQuery)) {
    return formatExpiryReport(items, medicalId);
  }
  return formatInventoryMatches(items, rawQuery, medicalId);
}

async function sendLatestPurchaseDraftPreview(params: {
  medicalId: string;
  from: string;
  contactName?: string;
  staffRole: StaffRole;
  phoneNumberId: string;
  accessToken: string;
}): Promise<boolean> {
  const db = getAdminDb();
  const snap = await db
    .collection('medicals')
    .doc(params.medicalId)
    .collection('pending_confirmations')
    .where('actionType', '==', 'PURCHASE_UPDATE')
    .where('status', '==', 'PENDING')
    .limit(10)
    .get();

  if (snap.empty) return false;

  const docs = snap.docs
    .map((d) => ({
      id: d.id,
      data: d.data() as { createdAt?: string; parsedPayload?: StoredPurchasePayload },
    }))
    .sort((a, b) => String(b.data.createdAt || '').localeCompare(String(a.data.createdAt || '')));

  const latest = docs[0];
  const previewText = formatPurchasePreviewText(latest.id, latest.data.parsedPayload || {});
  const sent = await sendInteractiveOrTextReply({
    phoneNumberId: params.phoneNumberId,
    accessToken: params.accessToken,
    to: params.from,
    bodyText: previewText,
    taskId: latest.id,
    confirmTitle: 'Yes, Update DB',
  });

  await saveChatMessage({
    medicalId: params.medicalId,
    contactPhone: params.from,
    contactName: params.contactName,
    isAllowedStaff: true,
    staffRole: params.staffRole,
    messageId: sent.messages?.[0]?.id || `out-pur-prev-${Date.now()}`,
    sender: 'WhatsAppAgent',
    text: previewText,
    direction: 'outbound',
    status: 'sent',
    isAiGenerated: true,
    agentName: 'WhatsAppAgent',
  });
  return true;
}

function parseBillDraftFallback(rawText: string): ParsedBillDraft {
  const phoneMatch = rawText.match(/(?:\+?91[\s-]?)?([6-9]\d{9})/);
  const nameMatch = rawText.match(/patient\s*name\s*[-:]\s*([^\n]+)/i);
  const items: ParsedBillDraft['items'] = [];

  for (const line of rawText.split(/\r?\n/)) {
    const m = line.match(
      /^\s*[-*•]?\s*([A-Za-z0-9][A-Za-z0-9\s\-]+?)\s*[-–:]\s*(\d+)\s*(?:pcs|qty|tab|tabs|strip)?\s*$/i
    );
    if (m) {
      const name = m[1].trim();
      if (/^(patient|mobile|phone|mode|doctor)\b/i.test(name)) continue;
      items.push({ name, qty: Math.max(1, Number(m[2]) || 1) });
    }
  }

  return {
    patientName: nameMatch?.[1]?.trim() || 'Walk-in Patient',
    patientPhone: phoneMatch?.[1] ? `91${phoneMatch[1]}` : '',
    doctorName: null as unknown as undefined,
    paymentMode: 'CASH',
    refillCourseLabel: null as unknown as undefined,
    items,
  };
}

function isBillingIntent(text: string): boolean {
  const normalized = text.trim();
  if (
    /\b(bill|invoice|banao|banaye|qty|pcs|patient|udhari|credit|parchi|slip)\b/i.test(
      normalized
    )
  ) {
    return true;
  }
  return /\b[a-z]{3,}[\w\s-]{0,30}\s+\d+\s*(?:tab|tabs|tablet|cap|capsule|syr|syrup|strip|box|pcs|qty)?\b/i.test(
    normalized
  );
}

async function sendInteractiveOrTextReply(params: {
  phoneNumberId: string;
  accessToken: string;
  to: string;
  bodyText: string;
  taskId: string;
  confirmTitle: string;
}) {
  try {
    return await sendWhatsAppMessage({
      phoneNumberId: params.phoneNumberId,
      accessToken: params.accessToken,
      to: params.to,
      payload: {
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: params.bodyText.slice(0, 980) },
          action: {
            buttons: [
              {
                type: 'reply',
                reply: {
                  id: `CONFIRM_TASK:${params.taskId}`,
                  title: params.confirmTitle.slice(0, 20),
                },
              },
              {
                type: 'reply',
                reply: { id: `REJECT_TASK:${params.taskId}`, title: 'Reject' },
              },
            ],
          },
        },
      },
    });
  } catch {
    return sendWhatsAppMessage({
      phoneNumberId: params.phoneNumberId,
      accessToken: params.accessToken,
      to: params.to,
      payload: {
        type: 'text',
        text: {
          body: `${params.bodyText}\n\nReply CONFIRM ${params.taskId} or REJECT ${params.taskId}.`,
        },
      },
    });
  }
}

async function createPendingStockAdjustDraft(params: {
  medicalId: string;
  from: string;
  contactName?: string;
  queryName: string;
  delta: number;
  reason: string;
  sourceMessageId: string;
  phoneNumberId: string;
  accessToken: string;
  staffRole: StaffRole;
}) {
  const db = getAdminDb();
  const invSnap = await db.collection('medicals').doc(params.medicalId).collection('inventory').get();
  const token = params.queryName.toLowerCase().split(/\s+/)[0] || '';
  const hit = invSnap.docs
    .map((d) => ({ id: d.id, ...(d.data() as Record<string, unknown>) }))
    .find((m) => String(m.name || '').toLowerCase().includes(token));

  if (!hit) {
    const errText = `Stock item "${params.queryName}" not found in ${params.medicalId}.`;
    const sent = await sendWhatsAppMessage({
      phoneNumberId: params.phoneNumberId,
      accessToken: params.accessToken,
      to: params.from,
      payload: { type: 'text', text: { body: errText } },
    });
    await saveChatMessage({
      medicalId: params.medicalId,
      contactPhone: params.from,
      contactName: params.contactName,
      isAllowedStaff: true,
      staffRole: params.staffRole,
      messageId: sent.messages?.[0]?.id || `out-${Date.now()}`,
      sender: 'StockAgent',
      text: errText,
      direction: 'outbound',
      status: 'sent',
      isAiGenerated: true,
      agentName: 'StockAgent',
    });
    return;
  }

  const taskId = `TASK-STK-${Date.now().toString().slice(-6)}`;
  const currentQty = Number(hit.stockQty ?? 0);
  const nextQty = Math.max(0, currentQty + params.delta);
  const payload: StoredStockAdjustPayload = {
    medicineId: String(hit.id),
    medicineName: String(hit.name || hit.id),
    batchNo: String(hit.batchNo || '-'),
    currentQty,
    delta: params.delta,
    reason: params.reason,
  };

  await db
    .collection('medicals')
    .doc(params.medicalId)
    .collection('pending_confirmations')
    .doc(taskId)
    .set(
      stripUndefined({
        id: taskId,
        requestedByPhone: normalizePhone(params.from),
        requestedByName: params.contactName || params.from,
        agentName: 'StockAgent',
        actionType: 'STOCK_ADJUST',
        parsedPayload: payload,
        summaryText: `Stock ${params.delta >= 0 ? '+' : ''}${params.delta} for ${payload.medicineName} (${currentQty} -> ${nextQty}).`,
        status: 'PENDING',
        confidenceScore: 95,
        sourceMessageId: params.sourceMessageId,
        idempotencyKey: `stk-${params.sourceMessageId}`,
        createdAt: new Date().toISOString(),
      })
    );

  const replyText = [
    `📦 *Stock Adjustment Draft (${taskId})*`,
    `Item: *${payload.medicineName}* (Batch: ${payload.batchNo})`,
    `Change: *${params.delta >= 0 ? `+${params.delta}` : params.delta}* (${currentQty} → *${nextQty}*)`,
  ].join('\n');

  const sent = await sendInteractiveOrTextReply({
    phoneNumberId: params.phoneNumberId,
    accessToken: params.accessToken,
    to: params.from,
    bodyText: replyText,
    taskId,
    confirmTitle: 'Confirm Stock',
  });

  await saveChatMessage({
    medicalId: params.medicalId,
    contactPhone: params.from,
    contactName: params.contactName,
    isAllowedStaff: true,
    staffRole: params.staffRole,
    messageId: sent.messages?.[0]?.id || `out-${Date.now()}`,
    sender: 'StockAgent',
    text: replyText,
    direction: 'outbound',
    status: 'sent',
    isAiGenerated: true,
    agentName: 'StockAgent',
  });
}

async function createPendingBillDraft(params: {
  medicalId: string;
  from: string;
  contactName?: string;
  transcriptOrText: string;
  sourceMessageId: string;
  phoneNumberId: string;
  accessToken: string;
  staffRole: StaffRole;
}) {
  const db = getAdminDb();
  const invSnap = await db.collection('medicals').doc(params.medicalId).collection('inventory').get();
  const inventory = invSnap.docs.map((d) => ({
    id: d.id,
    ...(d.data() as Record<string, unknown>),
  }));

  const extracted =
    ((await callGeminiJson(
      [],
      `Extract pharmacy sale bill JSON from text: "${params.transcriptOrText}". Schema: { "patientName": string, "patientPhone": string, "doctorName"?: string, "paymentMode": "CASH"|"UPI"|"CARD"|"CREDIT", "refillCourseLabel"?: string, "items": [{ "name": string, "qty": number, "isChronic"?: boolean, "courseDays"?: number }] }`
    )) as ParsedBillDraft | null) || parseBillDraftFallback(params.transcriptOrText);

  const matchedItems: DraftLineItem[] = (extracted?.items || []).map((rawItem) => {
    const targetName = String(rawItem.name || '').toLowerCase();
    const firstToken = targetName.split(/\s+/)[0] || '';
    const hit = inventory.find((m) =>
      String(m.name || '')
        .toLowerCase()
        .includes(firstToken)
    );
    const courseDays = Number(rawItem.courseDays || hit?.defaultCourseDays || 0);
    return stripUndefined({
      medicineId: hit ? String(hit.id) : `custom-${Date.now()}`,
      name: hit ? String(hit.name) : rawItem.name,
      qty: Math.max(1, Number(rawItem.qty) || 1),
      sellingRate: hit ? Number(hit.sellingRate ?? hit.mrp ?? 0) : 0,
      gstPercent: hit ? Number(hit.gstPercent ?? 0) : 0,
      isChronic: Boolean(rawItem.isChronic || hit?.isChronic),
      courseDays: courseDays > 0 ? courseDays : null,
    });
  });

  const subtotal = matchedItems.reduce((sum, it) => sum + it.sellingRate * it.qty, 0);
  const gstTotal = matchedItems.reduce(
    (sum, it) => sum + (it.sellingRate * it.qty * it.gstPercent) / 100,
    0
  );
  const grandTotal = Number((subtotal + gstTotal).toFixed(2));

  const taskId = `TASK-BILL-${Date.now().toString().slice(-6)}`;
  const parsedPayload: StoredBillDraftPayload = stripUndefined({
    patientName: extracted?.patientName || 'Walk-in Patient',
    patientPhone: normalizePhone(extracted?.patientPhone || ''),
    doctorName: extracted?.doctorName ?? null,
    paymentMode: extracted?.paymentMode || 'CASH',
    refillCourseLabel: extracted?.refillCourseLabel ?? null,
    items: matchedItems,
    subtotal: Number(subtotal.toFixed(2)),
    gstTotal: Number(gstTotal.toFixed(2)),
    grandTotal,
    rawTranscript: params.transcriptOrText,
    pdfPreviewUrl: `${APP_BASE_URL}/billing?draft=${encodeURIComponent(taskId)}`,
  });

  await db
    .collection('medicals')
    .doc(params.medicalId)
    .collection('pending_confirmations')
    .doc(taskId)
    .set(
      stripUndefined({
        id: taskId,
        requestedByPhone: normalizePhone(params.from),
        requestedByName: params.contactName || params.from,
        agentName: 'BillingAgent',
        actionType: 'BILL_CREATE',
        parsedPayload,
        summaryText: `Bill draft for ${parsedPayload.patientName} (${matchedItems.length} item(s), ₹${grandTotal.toFixed(2)}).`,
        status: 'PENDING',
        confidenceScore: matchedItems.length ? 90 : 60,
        sourceMessageId: params.sourceMessageId,
        idempotencyKey: `bill-${params.sourceMessageId}`,
        createdAt: new Date().toISOString(),
      })
    );

  const linesText = matchedItems.length
    ? matchedItems
        .map(
          (it, idx) =>
            `${idx + 1}. ${it.name} × ${it.qty} — Taxable ₹${(it.sellingRate * it.qty).toFixed(2)} (${it.gstPercent}% GST)`
        )
        .join('\n')
    : params.transcriptOrText;

  const replyText = [
    `🧾 *Bill Draft Ready (${taskId})*`,
    `Patient: *${parsedPayload.patientName}*${parsedPayload.patientPhone ? ` (${parsedPayload.patientPhone})` : ''}`,
    `Mode: ${parsedPayload.paymentMode} | Subtotal: ₹${Number(parsedPayload.subtotal || 0).toFixed(2)} | GST: ₹${Number(parsedPayload.gstTotal || 0).toFixed(2)}`,
    `Est. Total (incl. GST): *₹${grandTotal.toFixed(2)}*`,
    linesText,
  ].join('\n');

  const sent = await sendInteractiveOrTextReply({
    phoneNumberId: params.phoneNumberId,
    accessToken: params.accessToken,
    to: params.from,
    bodyText: replyText,
    taskId,
    confirmTitle: 'Confirm & Bill',
  });

  await saveChatMessage({
    medicalId: params.medicalId,
    contactPhone: params.from,
    contactName: params.contactName,
    isAllowedStaff: true,
    staffRole: params.staffRole,
    messageId: sent.messages?.[0]?.id || `out-${Date.now()}`,
    sender: 'BillingAgent',
    text: replyText,
    direction: 'outbound',
    status: 'sent',
    isAiGenerated: true,
    agentName: 'BillingAgent',
  });
}

async function commitConfirmedBillTask(params: {
  medicalId: string;
  taskId: string;
  actorPhone: string;
  phoneNumberId?: string;
  accessToken?: string;
}) {
  const db = getAdminDb();
  const medicalRef = db.collection('medicals').doc(params.medicalId);
  const taskRef = medicalRef.collection('pending_confirmations').doc(params.taskId);

  const result = await db.runTransaction(async (tx) => {
    const taskSnap = await tx.get(taskRef);
    if (!taskSnap.exists) {
      return { outcome: 'NOT_FOUND' as const };
    }

    const taskData = taskSnap.data() as {
      status?: string;
      actionType?: string;
      parsedPayload?:
        | StoredBillDraftPayload
        | StoredStockAdjustPayload
        | StoredPurchasePayload;
      confirmedBillId?: string;
      confirmedBillNo?: string;
    };

    if (taskData.status === 'CONFIRMED') {
      return {
        outcome: 'ALREADY_CONFIRMED' as const,
        billId: taskData.confirmedBillId,
        billNo: taskData.confirmedBillNo,
      };
    }

    if (taskData.status === 'REJECTED') {
      return { outcome: 'ALREADY_REJECTED' as const };
    }

    const now = new Date().toISOString();

    if (taskData.actionType === 'STOCK_ADJUST') {
      const stkPayload = (taskData.parsedPayload || {}) as StoredStockAdjustPayload;
      const invRef = medicalRef.collection('inventory').doc(stkPayload.medicineId);
      const invSnap = await tx.get(invRef);
      const curQty = invSnap.exists
        ? Number((invSnap.data() as { stockQty?: number })?.stockQty ?? 0)
        : Number(stkPayload.currentQty || 0);
      const nextQty = Math.max(0, curQty + Number(stkPayload.delta || 0));

      if (invSnap.exists) {
        tx.update(invRef, { stockQty: nextQty, updatedAt: now });
      }
      tx.set(
        taskRef,
        { status: 'CONFIRMED', resolvedBy: params.actorPhone, resolvedAt: now },
        { merge: true }
      );
      return {
        outcome: 'STOCK_UPDATED' as const,
        medicineName: stkPayload.medicineName || stkPayload.medicineId,
        delta: Number(stkPayload.delta || 0),
        nextQty,
      };
    }

    if (taskData.actionType === 'PURCHASE_UPDATE') {
      const purPayload = (taskData.parsedPayload || {}) as StoredPurchasePayload;
      const purItems = Array.isArray(purPayload.items) ? purPayload.items : [];
      const invSnap = await tx.get(medicalRef.collection('inventory'));
      const invDocs = invSnap.docs.map((d) => ({
        ref: d.ref,
        id: d.id,
        data: d.data() as Record<string, unknown>,
      }));

      const supplierName = purPayload.supplierName || 'Wholesale Supplier';
      const supplierPhone = normalizePhone(purPayload.supplierPhone || '');
      const invoiceNo = purPayload.invoiceNo || `PUR-${Date.now().toString().slice(-6)}`;
      const billId = `bill-pur-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

      let computedSubtotal = 0;
      let computedGst = 0;
      let updatedCount = 0;

      const voucherItems = purItems.map((pIt, idx) => {
        const name = String(pIt.name || `Item ${idx + 1}`);
        const token = name.toLowerCase().split(/\s+/)[0] || '';
        const qty = Math.max(0, Number(pIt.qty || 0));
        const mrp = Number(pIt.mrp ?? pIt.purchaseRate ?? 0);
        const purchaseRate = Number(pIt.purchaseRate ?? pIt.mrp ?? 0);
        const gstPercent = Number(pIt.gstPercent ?? 12);
        const amount = Number((pIt.amount ?? purchaseRate * qty).toFixed(2));
        const gstAmount = Number(((amount * gstPercent) / 100).toFixed(2));
        computedSubtotal += amount;
        computedGst += gstAmount;

        const invMatch = invDocs.find((d) =>
          String(d.data.name || '')
            .toLowerCase()
            .includes(token)
        );
        if (invMatch && qty > 0) {
          updatedCount += 1;
          const curQty = Number(invMatch.data.stockQty ?? 0);
          tx.update(invMatch.ref, {
            stockQty: curQty + qty,
            batchNo: pIt.batchNo || invMatch.data.batchNo || 'BATCH-01',
            expiryDate: pIt.expiryDate || invMatch.data.expiryDate || '2028-12-31',
            mrp: mrp || invMatch.data.mrp || 0,
            purchaseRate: purchaseRate || invMatch.data.purchaseRate || 0,
            updatedAt: now,
          });
        } else if (qty > 0) {
          updatedCount += 1;
          const newMedId = `med-${Date.now()}-${idx}`;
          tx.set(medicalRef.collection('inventory').doc(newMedId), {
            id: newMedId,
            name,
            salt: pIt.salt || 'Generic Formulation',
            batchNo: pIt.batchNo || 'BATCH-01',
            expiryDate: pIt.expiryDate || '2028-12-31',
            hsnCode: pIt.hsnCode || '30049099',
            mrp,
            purchaseRate,
            sellingRate: Number((mrp * 0.92).toFixed(2)),
            gstPercent,
            stockQty: qty,
            reorderLevel: 15,
            updatedAt: now,
          });
        }

        return {
          medicineId: invMatch ? invMatch.id : `pur-${idx}`,
          name,
          batchNo: pIt.batchNo || 'BATCH-01',
          expiry: pIt.expiryDate || '2028-12-31',
          hsnCode: pIt.hsnCode || '30049099',
          qty,
          mrp,
          rate: purchaseRate,
          gstPercent,
          amount,
          gstAmount,
        };
      });

      const subtotal = Number((purPayload.subtotal ?? computedSubtotal).toFixed(2));
      const gstTotal = Number((purPayload.gstTotal ?? computedGst).toFixed(2));
      const grandTotal = Number((purPayload.grandTotal ?? subtotal + gstTotal).toFixed(2));

      tx.set(
        medicalRef.collection('bills').doc(billId),
        stripUndefined({
          id: billId,
          billNo: invoiceNo,
          type: 'PURCHASE',
          patientName: supplierName,
          patientPhone: supplierPhone,
          items: voucherItems,
          subtotal,
          gstTotal,
          grandTotal,
          paymentMode: 'CREDIT',
          createdByAgent: 'WhatsAppAgent',
          sourceTaskId: params.taskId,
          createdAt: now,
        })
      );

      const supDocId = `sup-${supplierName.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 28)}`;
      tx.set(
        medicalRef.collection('ledgers').doc(supDocId),
        {
          id: supDocId,
          partyName: supplierName,
          type: 'SUPPLIER',
          phone: supplierPhone,
          gstin: purPayload.supplierGstin || null,
          balance: FieldValue.increment(grandTotal),
          updatedAt: now,
        },
        { merge: true }
      );

      tx.set(
        taskRef,
        {
          status: 'CONFIRMED',
          resolvedBy: params.actorPhone,
          resolvedAt: now,
          confirmedBillId: billId,
          confirmedBillNo: invoiceNo,
        },
        { merge: true }
      );

      return {
        outcome: 'PURCHASE_UPDATED' as const,
        invoiceNo,
        supplierName,
        updatedCount,
        grandTotal,
      };
    }

    if (taskData.actionType !== 'BILL_CREATE') {
      tx.set(
        taskRef,
        {
          status: 'CONFIRMED',
          resolvedBy: params.actorPhone,
          resolvedAt: now,
        },
        { merge: true }
      );
      return { outcome: 'NON_BILL_CONFIRMED' as const };
    }

    const payload = (taskData.parsedPayload || {}) as StoredBillDraftPayload;
    const draftItems = payload.items || [];
    const invSnap = await tx.get(medicalRef.collection('inventory'));
    const invDocs = invSnap.docs.map((d) => ({
      ref: d.ref,
      id: d.id,
      data: d.data() as Record<string, unknown>,
    }));

    const billsSnap = await tx.get(medicalRef.collection('bills'));
    const year = new Date().getUTCFullYear();
    let maxSeq = 100;
    for (const bDoc of billsSnap.docs) {
      const bNo = String((bDoc.data() as { billNo?: string })?.billNo || '');
      const match = bNo.match(/^INV-\d{4}-(\d+)$/);
      if (match) {
        maxSeq = Math.max(maxSeq, Number(match[1]) || 0);
      }
    }
    const billNo = `INV-${year}-${String(maxSeq + 1).padStart(4, '0')}`;
    const billId = `bill-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;

    const lineItems = draftItems.map((it) => {
      const token = String(it.name || '').toLowerCase().split(/\s+/)[0] || '';
      const invMatch =
        invDocs.find((d) => d.id === it.medicineId) ||
        invDocs.find((d) =>
          String(d.data.name || '')
            .toLowerCase()
            .includes(token)
        );

      const qty = Math.max(1, Number(it.qty) || 1);
      const rate = Number(
        invMatch?.data.sellingRate ?? it.sellingRate ?? invMatch?.data.mrp ?? 0
      );
      const gstPercent = Number(invMatch?.data.gstPercent ?? it.gstPercent ?? 0);
      const amount = Number((rate * qty).toFixed(2));
      const gstAmount = Number(((amount * gstPercent) / 100).toFixed(2));

      if (invMatch) {
        const currentQty = Number(invMatch.data.stockQty ?? 0);
        tx.update(invMatch.ref, {
          stockQty: Math.max(0, currentQty - qty),
          updatedAt: now,
        });
      }

      return stripUndefined({
        medicineId: invMatch ? invMatch.id : it.medicineId,
        name: invMatch ? String(invMatch.data.name || it.name) : it.name,
        batchNo: invMatch ? String(invMatch.data.batchNo || 'BATCH-01') : 'BATCH-01',
        expiry: invMatch ? String(invMatch.data.expiryDate || '2028-12-31') : '2028-12-31',
        hsnCode: invMatch ? String(invMatch.data.hsnCode || '30049099') : '30049099',
        qty,
        mrp: Number(invMatch?.data.mrp ?? rate),
        rate,
        gstPercent,
        amount,
        gstAmount,
        isChronic: Boolean(it.isChronic ?? invMatch?.data.isChronic),
        courseDays: it.courseDays ?? null,
      });
    });

    const subtotal = Number(
      lineItems.reduce((sum, item) => sum + Number(item.amount || 0), 0).toFixed(2)
    );
    const gstTotal = Number(
      lineItems.reduce((sum, item) => sum + Number(item.gstAmount || 0), 0).toFixed(2)
    );
    const grandTotal = Number((subtotal + gstTotal).toFixed(2));
    const paymentMode = payload.paymentMode || 'CASH';
    const patientName = payload.patientName || 'Walk-in Patient';
    const patientPhone = normalizePhone(payload.patientPhone || '');
    const pdfUrl = `${APP_BASE_URL}/api/invoice-pdf?medicalId=${encodeURIComponent(
      params.medicalId
    )}&billId=${encodeURIComponent(billId)}`;

    const billDoc = stripUndefined({
      id: billId,
      billNo,
      type: 'SALE',
      patientName,
      patientPhone,
      doctorName: payload.doctorName ?? null,
      items: lineItems,
      subtotal,
      gstTotal,
      grandTotal,
      paymentMode,
      pdfUrl,
      refillCourseLabel: payload.refillCourseLabel ?? null,
      createdByAgent: 'WhatsAppAgent',
      sourceTaskId: params.taskId,
      createdAt: now,
    });

    tx.set(medicalRef.collection('bills').doc(billId), billDoc);

    if (paymentMode === 'CREDIT' && patientPhone) {
      const ledgerRef = medicalRef.collection('ledgers').doc(`cust-${patientPhone}`);
      tx.set(
        ledgerRef,
        {
          id: `cust-${patientPhone}`,
          partyName: patientName,
          type: 'CUSTOMER',
          phone: patientPhone,
          balance: FieldValue.increment(grandTotal),
          updatedAt: now,
        },
        { merge: true }
      );
    }

    tx.set(
      taskRef,
      {
        status: 'CONFIRMED',
        resolvedBy: params.actorPhone,
        resolvedAt: now,
        confirmedBillId: billId,
        confirmedBillNo: billNo,
        pdfUrl,
      },
      { merge: true }
    );

    return {
      outcome: 'CREATED' as const,
      billId,
      billNo,
      patientName,
      grandTotal,
      paymentMode,
      itemCount: lineItems.length,
      pdfUrl,
    };
  });

  if (result.outcome === 'PURCHASE_UPDATED' && params.phoneNumberId && params.accessToken) {
    const purText = [
      `✅ *Purchase Stock Updated (${result.invoiceNo})*`,
      `Supplier: *${result.supplierName}*`,
      `Items Updated: *${result.updatedCount}* | Ledger Credited: *₹${result.grandTotal.toFixed(2)}*`,
    ].join('\n');
    const sent = await sendWhatsAppMessage({
      phoneNumberId: params.phoneNumberId,
      accessToken: params.accessToken,
      to: params.actorPhone,
      payload: { type: 'text', text: { body: purText } },
    });
    await saveChatMessage({
      medicalId: params.medicalId,
      contactPhone: params.actorPhone,
      isAllowedStaff: true,
      staffRole: 'STAFF',
      messageId: sent.messages?.[0]?.id || `out-pur-${Date.now()}`,
      sender: 'StockAgent',
      text: purText,
      direction: 'outbound',
      status: 'sent',
      isAiGenerated: true,
      agentName: 'StockAgent',
    });
    return;
  }

  if (result.outcome === 'STOCK_UPDATED' && params.phoneNumberId && params.accessToken) {
    const stkText = `✅ Stock updated for *${result.medicineName}* (${result.delta >= 0 ? `+${result.delta}` : result.delta}). New Qty: *${result.nextQty}*.`;
    const sent = await sendWhatsAppMessage({
      phoneNumberId: params.phoneNumberId,
      accessToken: params.accessToken,
      to: params.actorPhone,
      payload: { type: 'text', text: { body: stkText } },
    });
    await saveChatMessage({
      medicalId: params.medicalId,
      contactPhone: params.actorPhone,
      isAllowedStaff: true,
      staffRole: 'STAFF',
      messageId: sent.messages?.[0]?.id || `out-stk-${Date.now()}`,
      sender: 'StockAgent',
      text: stkText,
      direction: 'outbound',
      status: 'sent',
      isAiGenerated: true,
      agentName: 'StockAgent',
    });
    return;
  }

  if (result.outcome === 'CREATED' && params.phoneNumberId && params.accessToken) {
    const filename = `${result.billNo}.pdf`;
    const confirmText = [
      `✅ *Invoice Generated: ${result.billNo}*`,
      `Patient: *${result.patientName}*`,
      `Items: ${result.itemCount} | Mode: ${result.paymentMode}`,
      `Grand Total: *₹${result.grandTotal.toFixed(2)}*`,
      `PDF bill attached below.`,
    ].join('\n');

    const sentText = await sendWhatsAppMessage({
      phoneNumberId: params.phoneNumberId,
      accessToken: params.accessToken,
      to: params.actorPhone,
      payload: { type: 'text', text: { body: confirmText } },
    });

    await saveChatMessage({
      medicalId: params.medicalId,
      contactPhone: params.actorPhone,
      isAllowedStaff: true,
      staffRole: 'STAFF',
      messageId: sentText.messages?.[0]?.id || `out-bill-${Date.now()}`,
      sender: 'BillingAgent',
      text: confirmText,
      direction: 'outbound',
      status: 'sent',
      isAiGenerated: true,
      agentName: 'BillingAgent',
    });

    const sentDoc = await sendWhatsAppDocument({
      phoneNumberId: params.phoneNumberId,
      accessToken: params.accessToken,
      to: params.actorPhone,
      documentUrl: result.pdfUrl,
      filename,
      caption: `${result.billNo} — ${result.patientName} (Rs.${result.grandTotal.toFixed(2)})`,
    });

    await saveChatMessage({
      medicalId: params.medicalId,
      contactPhone: params.actorPhone,
      isAllowedStaff: true,
      staffRole: 'STAFF',
      messageId: sentDoc.messages?.[0]?.id || `out-pdf-${Date.now()}`,
      sender: 'BillingAgent',
      text: `📄 ${filename}`,
      mediaType: 'document',
      mediaUrl: result.pdfUrl,
      fileName: filename,
      direction: 'outbound',
      status: 'sent',
      isAiGenerated: true,
      agentName: 'BillingAgent',
    });
  }
}

async function runPurchaseBillOcrWorkflow(args: {
  medicalId: string;
  from: string;
  contactName?: string;
  staffRole: StaffRole;
  imageId: string;
  sourceMessageId: string;
  caption?: string;
  phoneNumberId: string;
  accessToken: string;
}) {
  const db = getAdminDb();
  const taskId = `TASK-PUR-${Date.now().toString().slice(-6)}`;

  let parsed: StoredPurchasePayload | null = null;
  let ocrWarning = '';

  try {
    const { bytes, mimeType } = await fetchWhatsAppMediaBytes(args.imageId, args.accessToken);
    parsed = (await callGeminiJson(
      [{ inline_data: { mime_type: mimeType, data: bytes.toString('base64') } }],
      'Extract pharmacy purchase bill JSON: { supplierName, supplierGstin, invoiceNo, invoiceDate, items: [{ name, batchNo, expiryDate, hsnCode, qty, mrp, purchaseRate, gstPercent, amount }], subtotal, gstTotal, grandTotal }'
    )) as StoredPurchasePayload | null;

    if (!parsed) {
      ocrWarning = 'OCR JSON parse nahi ho paya — draft manual review ke liye queue kiya gaya hai.';
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Media download failed';
    console.error(`Purchase OCR media error (${args.imageId}):`, msg);
    ocrWarning = `Photo download/OCR fail (${msg}).`;
  }

  const payloadToSave: StoredPurchasePayload = parsed || {
    rawCaption: args.caption || '[Purchase bill photo]',
    items: [],
  };

  await db
    .collection('medicals')
    .doc(args.medicalId)
    .collection('pending_confirmations')
    .doc(taskId)
    .set(
      stripUndefined({
        id: taskId,
        requestedByPhone: normalizePhone(args.from),
        requestedByName: args.contactName || args.from,
        agentName: 'WhatsAppAgent',
        actionType: 'PURCHASE_UPDATE',
        parsedPayload: payloadToSave,
        summaryText:
          ocrWarning ||
          `OCR purchase bill ${payloadToSave.invoiceNo || taskId} from ${payloadToSave.supplierName || 'Supplier'} (₹${Number(payloadToSave.grandTotal || 0).toFixed(2)}).`,
        status: 'PENDING',
        confidenceScore: parsed ? 92 : 25,
        sourceMessageId: args.sourceMessageId,
        idempotencyKey: `pur-${args.sourceMessageId}`,
        createdAt: new Date().toISOString(),
      })
    );

  const replyText = [
    formatPurchasePreviewText(taskId, payloadToSave),
    ocrWarning ? `\n⚠️ ${ocrWarning}` : '',
  ]
    .join('')
    .trim();

  const sent = await sendInteractiveOrTextReply({
    phoneNumberId: args.phoneNumberId,
    accessToken: args.accessToken,
    to: args.from,
    bodyText: replyText,
    taskId,
    confirmTitle: 'Yes, Update DB',
  });

  await saveChatMessage({
    medicalId: args.medicalId,
    contactPhone: args.from,
    contactName: args.contactName,
    isAllowedStaff: true,
    staffRole: args.staffRole,
    messageId: sent.messages?.[0]?.id || `out-${Date.now()}`,
    sender: 'WhatsAppAgent',
    text: replyText,
    mediaType: 'image',
    direction: 'outbound',
    status: 'sent',
    isAiGenerated: true,
    agentName: 'WhatsAppAgent',
  });
}

async function runBillingWorkflow(args: {
  medicalId: string;
  from: string;
  contactName?: string;
  staffRole: StaffRole;
  transcriptOrText: string;
  sourceMessageId: string;
  phoneNumberId: string;
  accessToken: string;
}) {
  const text = args.transcriptOrText.trim();
  const isStockReport = isLowStockReportQuery(text) || isExpiryReportQuery(text);
  const stockAdjust = parseStockAdjustCommand(text);
  const isStockQuery = /\b(stock|qty|quantity|available|batch|expiry|exp)\b/i.test(text);

  if (isPurchaseStockUpdateIntent(text)) {
    const shown = await sendLatestPurchaseDraftPreview({
      medicalId: args.medicalId,
      from: args.from,
      contactName: args.contactName,
      staffRole: args.staffRole,
      phoneNumberId: args.phoneNumberId,
      accessToken: args.accessToken,
    });
    if (shown) return;

    const guideText =
      'Koi pending purchase bill draft nahi mila. Pehle purchase bill ki photo bhejein — preview aane ke baad Confirm dabakar stock update hoga.';
    const sent = await sendWhatsAppMessage({
      phoneNumberId: params.phoneNumberId,
      accessToken: params.accessToken,
      to: params.from,
      payload: { type: 'text', text: { body: guideText } },
    });
    await saveChatMessage({
      medicalId: args.medicalId,
      contactPhone: args.from,
      contactName: args.contactName,
      isAllowedStaff: true,
      staffRole: args.staffRole,
      messageId: sent.messages?.[0]?.id || `out-pur-guide-${Date.now()}`,
      sender: 'StockAgent',
      text: guideText,
      direction: 'outbound',
      status: 'sent',
      isAiGenerated: true,
      agentName: 'StockAgent',
    });
    return;
  }

  if (isStockReport) {
    const replyText = await lookupInventoryStock(args.medicalId, text);
    const sent = await sendWhatsAppMessage({
      phoneNumberId: args.phoneNumberId,
      accessToken: args.accessToken,
      to: args.from,
      payload: { type: 'text', text: { body: replyText } },
    });
    await saveChatMessage({
      medicalId: args.medicalId,
      contactPhone: args.from,
      contactName: args.contactName,
      isAllowedStaff: true,
      staffRole: args.staffRole,
      messageId: sent.messages?.[0]?.id || `out-${Date.now()}`,
      sender: 'StockAgent',
      text: replyText,
      direction: 'outbound',
      status: 'sent',
      isAiGenerated: true,
      agentName: 'StockAgent',
    });
    return;
  }

  if (stockAdjust) {
    await createPendingStockAdjustDraft({
      medicalId: args.medicalId,
      from: args.from,
      contactName: args.contactName,
      queryName: stockAdjust.queryName,
      delta: stockAdjust.delta,
      reason: stockAdjust.reason,
      sourceMessageId: args.sourceMessageId,
      phoneNumberId: args.phoneNumberId,
      accessToken: args.accessToken,
      staffRole: args.staffRole,
    });
    return;
  }

  if (isBillingIntent(text) && !isStockQuery) {
    await createPendingBillDraft({
      medicalId: args.medicalId,
      from: args.from,
      contactName: args.contactName,
      transcriptOrText: text,
      sourceMessageId: args.sourceMessageId,
      phoneNumberId: args.phoneNumberId,
      accessToken: args.accessToken,
      staffRole: args.staffRole,
    });
    return;
  }

  const replyText = isStockQuery
    ? await lookupInventoryStock(args.medicalId, text)
    : (await callGeminiText(
        `You are MedAgent ERP WhatsApp assistant for pharmacy ${args.medicalId}. Reply briefly and helpfully in Hinglish/English to ${args.staffRole}: "${text}"`
      )) || `BillingAgent received: "${text}". Logged for ${args.medicalId}.`;

  const sent = await sendWhatsAppMessage({
    phoneNumberId: args.phoneNumberId,
    accessToken: args.accessToken,
    to: args.from,
    payload: { type: 'text', text: { body: replyText } },
  });

  await saveChatMessage({
    medicalId: args.medicalId,
    contactPhone: args.from,
    contactName: args.contactName,
    isAllowedStaff: true,
    staffRole: args.staffRole,
    messageId: sent.messages?.[0]?.id || `out-${Date.now()}`,
    sender: isStockQuery ? 'StockAgent' : 'BillingAgent',
    text: replyText,
    direction: 'outbound',
    status: 'sent',
    isAiGenerated: true,
    agentName: isStockQuery ? 'StockAgent' : 'BillingAgent',
  });
}

export default async function handler(req: WebhookRequest, res: WebhookResponse) {
  if (req.method === 'GET') {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === VERIFY_TOKEN) {
      return res.status(200).send(challenge);
    }
    return res.status(403).json({ error: 'Invalid webhook verify token' });
  }

  if (req.method === 'POST') {
    if (!verifyMetaSignature(req)) {
      return res.status(401).json({ error: 'Invalid webhook signature' });
    }

    try {
      const body = req.body as WhatsAppWebhookPayload;
      if (body?.object !== 'whatsapp_business_account') {
        return res.status(404).json({ error: 'Unsupported webhook object' });
      }

      const accessToken = process.env.WHATSAPP_ACCESS_TOKEN || '';
      const db = getAdminDb();

      for (const entry of body.entry || []) {
        for (const change of entry.changes || []) {
          const phoneNumberId = change.value.metadata?.phone_number_id || '';
          const { medicalId, allowedNumbers, staffRoles } =
            await resolveTenantByPhoneNumberId(phoneNumberId);
          const contactsMap = new Map(
            (change.value.contacts || []).map((c) => [normalizePhone(c.wa_id), c.profile?.name])
          );

          for (const st of change.value.statuses || []) {
            const recipient = normalizePhone(st.recipient_id);
            await db
              .collection('medicals')
              .doc(medicalId)
              .collection('whatsapp_chats')
              .doc(recipient)
              .collection('messages')
              .doc(st.id)
              .set({ status: st.status }, { merge: true });
          }

          for (const msg of change.value.messages || []) {
            try {
              const senderPhone = normalizePhone(msg.from);
              const contactName = contactsMap.get(senderPhone);
              const staffRole = staffRoles.get(senderPhone) || null;
              const isAllowedStaff = allowedNumbers.includes(senderPhone) && staffRole !== null;

              const inboundText =
                msg.type === 'text'
                  ? msg.text?.body || ''
                  : msg.type === 'image'
                    ? msg.image?.caption || '[Purchase bill photo]'
                    : msg.type === 'audio'
                      ? '[Voice note]'
                      : msg.interactive?.button_reply?.title || '[Interactive reply]';

              const isDuplicate = await saveChatMessage({
                medicalId,
                contactPhone: senderPhone,
                contactName,
                isAllowedStaff,
                staffRole,
                messageId: msg.id,
                sender: senderPhone,
                text: inboundText,
                direction: 'inbound',
                status: 'read',
                mediaType:
                  msg.type === 'image' || msg.type === 'audio' || msg.type === 'document'
                    ? msg.type
                    : 'text',
                incrementUnread: true,
              });

              if (isDuplicate) continue;

              if (msg.type === 'interactive' && msg.interactive?.button_reply && isAllowedStaff) {
                const replyId = msg.interactive.button_reply.id;
                const [action, taskId] = replyId.split(':');
                if (taskId && action === 'CONFIRM_TASK') {
                  await commitConfirmedBillTask({
                    medicalId,
                    taskId,
                    actorPhone: senderPhone,
                    phoneNumberId,
                    accessToken,
                  });
                } else if (taskId && action === 'REJECT_TASK') {
                  await db
                    .collection('medicals')
                    .doc(medicalId)
                    .collection('pending_confirmations')
                    .doc(taskId)
                    .set(
                      {
                        status: 'REJECTED',
                        resolvedBy: senderPhone,
                        resolvedAt: new Date().toISOString(),
                      },
                      { merge: true }
                    );
                }
                continue;
              }

              if (!isAllowedStaff || !staffRole || !accessToken) continue;

              if (msg.type === 'image' && msg.image?.id) {
                await runPurchaseBillOcrWorkflow({
                  medicalId,
                  from: senderPhone,
                  contactName,
                  staffRole,
                  imageId: msg.image.id,
                  sourceMessageId: msg.id,
                  caption: msg.image.caption,
                  phoneNumberId,
                  accessToken,
                });
              } else if (msg.type === 'audio' && msg.audio?.id) {
                const { bytes, mimeType } = await fetchWhatsAppMediaBytes(msg.audio.id, accessToken);
                const transcriptObj = await callGeminiJson(
                  [{ inline_data: { mime_type: mimeType, data: bytes.toString('base64') } }],
                  'Transcribe this Hindi/Hinglish/English pharmacy voice note into JSON: { transcript }'
                );
                const transcript =
                  typeof transcriptObj?.transcript === 'string'
                    ? transcriptObj.transcript.trim()
                    : '';

                if (!transcript) {
                  const errReply =
                    'Voice note clear transcribe nahi ho paya. Kripya dobara bhejein ya text me bill likhein.';
                  const sent = await sendWhatsAppMessage({
                    phoneNumberId,
                    accessToken,
                    to: senderPhone,
                    payload: { type: 'text', text: { body: errReply } },
                  });
                  await saveChatMessage({
                    medicalId,
                    contactPhone: senderPhone,
                    contactName,
                    isAllowedStaff,
                    staffRole,
                    messageId: sent.messages?.[0]?.id || `out-${Date.now()}`,
                    sender: 'WhatsAppAgent',
                    text: errReply,
                    direction: 'outbound',
                    status: 'sent',
                    isAiGenerated: true,
                    agentName: 'WhatsAppAgent',
                  });
                  continue;
                }

                await runBillingWorkflow({
                  medicalId,
                  from: senderPhone,
                  contactName,
                  staffRole,
                  transcriptOrText: transcript,
                  sourceMessageId: msg.id,
                  phoneNumberId,
                  accessToken,
                });
              } else if (msg.type === 'text' && msg.text?.body) {
                await runBillingWorkflow({
                  medicalId,
                  from: senderPhone,
                  contactName,
                  staffRole,
                  transcriptOrText: msg.text.body,
                  sourceMessageId: msg.id,
                  phoneNumberId,
                  accessToken,
                });
              }
            } catch (msgErr) {
              console.error(`WhatsApp message handling error (${msg.id}):`, msgErr);
            }
          }
        }
      }

      return res.status(200).json({ status: 'EVENT_RECEIVED' });
    } catch (error) {
      console.error('WhatsApp webhook error:', error);
      return res.status(500).json({ error: 'Internal webhook error' });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
