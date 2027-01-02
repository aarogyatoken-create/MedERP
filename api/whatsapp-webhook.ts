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

const GRAPH_VERSION = process.env.WHATSAPP_CLOUD_API_VERSION || 'v21.0';
const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || 'medagent_sai_verify_2027';
const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash';

function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, '');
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

function verifyMetaSignature(req: WebhookRequest): boolean {
  if (process.env.SKIP_WEBHOOK_SIGNATURE_CHECK === 'true') return true;
  const secret = process.env.WHATSAPP_APP_SECRET;
  if (!secret) return true;

  const headerVal = req.headers['x-hub-signature-256'];
  const sig = Array.isArray(headerVal) ? headerVal[0] : headerVal;
  if (!sig || !sig.startsWith('sha256=')) return false;

  const raw =
    typeof req.rawBody === 'string' || Buffer.isBuffer(req.rawBody)
      ? req.rawBody
      : JSON.stringify(req.body ?? {});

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
  isAiGenerated?: boolean;
  agentName?: string;
  incrementUnread?: boolean;
}) {
  const db = getAdminDb();
  const phone = normalizePhone(params.contactPhone);
  const now = new Date().toISOString();
  const chatRef = db
    .collection('medicals')
    .doc(params.medicalId)
    .collection('whatsapp_chats')
    .doc(phone);

  const existingSnap = await chatRef.get();
  const existingName = existingSnap.exists
    ? (existingSnap.data() as { contactName?: string })?.contactName
    : undefined;

  await chatRef.set(
    {
      contactPhone: phone,
      contactName: params.contactName || existingName || phone,
      lastMessage: params.text.slice(0, 140),
      lastTimestamp: now,
      isAllowedStaff: params.isAllowedStaff,
      staffRole: params.staffRole ?? null,
      isPatient: !params.isAllowedStaff,
      unreadCount: params.incrementUnread ? FieldValue.increment(1) : 0,
    },
    { merge: true }
  );

  await chatRef.collection('messages').doc(params.messageId).set(
    {
      id: params.messageId,
      sender: params.sender,
      text: params.text,
      mediaType: params.mediaType || 'text',
      direction: params.direction,
      status: params.status,
      timestamp: now,
      isAiGenerated: Boolean(params.isAiGenerated),
      agentName: params.agentName || null,
    },
    { merge: true }
  );
}

function formatInventoryMatches(
  items: Array<Record<string, unknown>>,
  rawQuery: string,
  medicalId: string
): string {
  const cleaned = rawQuery
    .replace(
      /\b(stock|qty|quantity|available|batch|expiry|exp|rate|price|tab|tablet|cap|capsule|syr|syrup|ka|ki|ke|hai|batao|check)\b/gi,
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
    return `No matching stock found for "${rawQuery}" in ${medicalId}.`;
  }

  return matches
    .map((m) => {
      const name = String(m.name || m.id);
      const qty = Number(m.stockQty ?? 0);
      const batch = String(m.batchNo || '-');
      const exp = String(m.expiryDate || '-');
      const rate = m.sellingRate ?? m.mrp ?? '-';
      return `📦 *${name}*\n• Stock: ${qty} | Batch: ${batch}\n• Exp: ${exp} | Rate: ₹${rate}`;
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
  return formatInventoryMatches(items, rawQuery, medicalId);
}

async function runPurchaseBillOcrWorkflow(args: {
  medicalId: string;
  from: string;
  contactName?: string;
  staffRole: StaffRole;
  imageId: string;
  caption?: string;
  phoneNumberId: string;
  accessToken: string;
}) {
  const db = getAdminDb();
  const taskId = `TASK-PUR-${Date.now().toString().slice(-6)}`;
  const { bytes, mimeType } = await fetchWhatsAppMediaBytes(args.imageId, args.accessToken);

  const parsed = await callGeminiJson(
    [{ inline_data: { mime_type: mimeType, data: bytes.toString('base64') } }],
    'Extract pharmacy purchase bill JSON: { supplierName, supplierGstin, invoiceNo, invoiceDate, items: [{ name, batchNo, expiryDate, hsnCode, qty, mrp, purchaseRate, gstPercent, amount }], subtotal, gstTotal, grandTotal }'
  );

  await db
    .collection('medicals')
    .doc(args.medicalId)
    .collection('pending_confirmations')
    .doc(taskId)
    .set({
      id: taskId,
      requestedByPhone: normalizePhone(args.from),
      requestedByName: args.contactName || args.from,
      agentName: 'WhatsAppAgent',
      actionType: 'PURCHASE_UPDATE',
      parsedPayload: parsed || { rawCaption: args.caption || '' },
      summaryText: `OCR purchase bill queued (${args.caption || 'photo'}). Awaiting confirmation.`,
      status: 'PENDING',
      createdAt: new Date().toISOString(),
    });

  const replyText = `Purchase bill received (${taskId}). Confirm below to update StockAgent & LedgerAgent.`;
  const sent = await sendWhatsAppMessage({
    phoneNumberId: args.phoneNumberId,
    accessToken: args.accessToken,
    to: args.from,
    payload: {
      type: 'interactive',
      interactive: {
        type: 'button',
        body: { text: replyText },
        action: {
          buttons: [
            { type: 'reply', reply: { id: `CONFIRM_TASK:${taskId}`, title: 'Yes, Update DB' } },
            { type: 'reply', reply: { id: `REJECT_TASK:${taskId}`, title: 'Reject' } },
          ],
        },
      },
    },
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
  phoneNumberId: string;
  accessToken: string;
}) {
  const isStockQuery = /\b(stock|qty|quantity|available|batch|expiry|exp)\b/i.test(
    args.transcriptOrText
  );

  const replyText = isStockQuery
    ? await lookupInventoryStock(args.medicalId, args.transcriptOrText)
    : (await callGeminiText(
        `You are MedAgent ERP WhatsApp assistant for pharmacy ${args.medicalId}. Reply briefly and helpfully in Hinglish/English to ${args.staffRole}: "${args.transcriptOrText}"`
      )) || `BillingAgent received: "${args.transcriptOrText}". Logged for ${args.medicalId}.`;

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

            await saveChatMessage({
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

            if (msg.type === 'interactive' && msg.interactive?.button_reply && isAllowedStaff) {
              const replyId = msg.interactive.button_reply.id;
              const [action, taskId] = replyId.split(':');
              if (taskId && (action === 'CONFIRM_TASK' || action === 'REJECT_TASK')) {
                await db
                  .collection('medicals')
                  .doc(medicalId)
                  .collection('pending_confirmations')
                  .doc(taskId)
                  .set(
                    {
                      status: action === 'CONFIRM_TASK' ? 'CONFIRMED' : 'REJECTED',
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
                  ? transcriptObj.transcript
                  : '[Voice note queued for transcription]';

              await runBillingWorkflow({
                medicalId,
                from: senderPhone,
                contactName,
                staffRole,
                transcriptOrText: transcript,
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
                phoneNumberId,
                accessToken,
              });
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
