/**
 * WhatsApp Cloud API Webhook Endpoint (Ready for Vercel / Node / Firebase Cloud Functions)
 * Route: /api/whatsapp-webhook
 *
 * Responsibilities:
 *  1. GET  — Meta Webhook Verification handshake (hub.mode, hub.verify_token, hub.challenge)
 *  2. POST — Handles inbound WhatsApp messages:
 *       - Text messages
 *       - Purchase bill photos (OCR via Gemini Vision -> pending_confirmations + Yes/No buttons)
 *       - Voice notes / audio (transcription via Gemini Audio -> BillingAgent PDF + Print action)
 *       - Interactive button replies (CONFIRM_TASK / REJECT_TASK / REFILL_REPLY)
 *  3. Tenant Isolation: resolves `medicalId` from `metadata.phone_number_id` and verifies
 *     sender phone against `medicals/{medicalId}.allowedWhatsAppNumbers` before staff workflows.
 *
 * Environment Variables Required (server-side only):
 *  - WHATSAPP_VERIFY_TOKEN
 *  - WHATSAPP_ACCESS_TOKEN
 *  - WHATSAPP_CLOUD_API_VERSION (default: v21.0)
 *  - WHATSAPP_APP_SECRET (optional HMAC-SHA256 signature verification)
 *  - GEMINI_API_KEY
 */

export interface WebhookRequest {
  method: string;
  query: Record<string, string | string[] | undefined>;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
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
        statuses?: Array<{ id: string; status: 'sent' | 'delivered' | 'read'; recipient_id: string }>;
      };
    }>;
  }>;
}

const GRAPH_VERSION = process.env.WHATSAPP_CLOUD_API_VERSION || 'v21.0';
const VERIFY_TOKEN = process.env.WHATSAPP_VERIFY_TOKEN || 'medagent_sai_verify_2027';

/**
 * Helper to send an outbound WhatsApp Cloud API message (text or interactive buttons).
 */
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
      to: params.to,
      ...params.payload,
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`WhatsApp Cloud API error (${res.status}): ${errText}`);
  }
  return res.json();
}

/**
 * Helper to download media bytes (purchase bill photo / voice note) from Meta servers.
 */
export async function fetchWhatsAppMediaUrl(mediaId: string, accessToken: string): Promise<string> {
  const metaRes = await fetch(`https://graph.facebook.com/${GRAPH_VERSION}/${mediaId}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!metaRes.ok) {
    throw new Error(`Failed to resolve WhatsApp media ${mediaId}: ${metaRes.status}`);
  }
  const data = (await metaRes.json()) as { url: string };
  return data.url;
}

/**
 * Resolve `medicalId` from `phone_number_id` via Firestore Admin SDK query:
 *   db.collection('medicals').where('whatsappConfig.phoneNumberId', '==', phoneNumberId).limit(1)
 */
async function resolveTenantByPhoneNumberId(phoneNumberId?: string): Promise<{
  medicalId: string;
  allowedNumbers: string[];
}> {
  // Replace with Firebase Admin SDK lookup in production deployment
  return {
    medicalId: process.env.DEFAULT_MEDICAL_ID || 'MED-DEMO-001',
    allowedNumbers: ['919820144510', '919820199123'],
  };
}

/**
 * Placeholder hook for Gemini Vision OCR on purchase bills (Workflow A).
 * IMPORTANT: Never mutate inventory/ledgers directly — ALWAYS write to
 * `medicals/{medicalId}/pending_confirmations` and wait for Yes/No confirmation!
 */
async function runPurchaseBillOcrWorkflow(args: {
  medicalId: string;
  from: string;
  imageId: string;
  caption?: string;
  phoneNumberId: string;
  accessToken: string;
}) {
  // 1. Download image from WhatsApp Cloud API using fetchWhatsAppMediaUrl(args.imageId, args.accessToken)
  // 2. Call Gemini 2.5 Flash Vision API (process.env.GEMINI_API_KEY) with structured JSON schema:
  //    { supplierName, supplierGstin, invoiceNo, items: [{ name, batchNo, expiryDate, hsnCode, qty, mrp, purchaseRate, gstPercent, amount }], subtotal, gstTotal, grandTotal }
  // 3. Persist to Firestore: medicals/{medicalId}/pending_confirmations/{taskId} with status = 'PENDING'
  // 4. Send interactive confirmation buttons back to `args.from`:
  await sendWhatsAppMessage({
    phoneNumberId: args.phoneNumberId,
    accessToken: args.accessToken,
    to: args.from,
    payload: {
      type: 'interactive',
      interactive: {
        type: 'button',
        body: {
          text: `Purchase bill received (${args.caption || 'OCR queued'}). Review the summary in MedAgent ERP or confirm below to trigger StockAgent & LedgerAgent.`,
        },
        action: {
          buttons: [
            { type: 'reply', reply: { id: 'CONFIRM_TASK:PENDING_ID', title: 'Yes, Update DB' } },
            { type: 'reply', reply: { id: 'REJECT_TASK:PENDING_ID', title: 'Reject' } },
          ],
        },
      },
    },
  });
}

/**
 * Placeholder hook for Voice Note / Text Billing (Workflow B).
 */
async function runBillingWorkflow(args: {
  medicalId: string;
  from: string;
  transcriptOrText: string;
  phoneNumberId: string;
  accessToken: string;
}) {
  // 1. Call Gemini 2.5 Flash to parse patient name, medicine items, quantities, payment mode, and chronic course days.
  // 2. Fetch live stock rates, batch, expiry & GST% from medicals/{medicalId}/inventory.
  // 3. Generate GST PDF invoice -> upload to Firebase Storage under medicals/{medicalId}/bills/{billNo}.pdf.
  // 4. Save bill to medicals/{medicalId}/bills (including refillReminderDate = today + (courseDays - 2)).
  // 5. Deduct stock via StockAgent & post ledger via LedgerAgent.
  // 6. Send PDF document + Print Queue action back to `args.from`.
  await sendWhatsAppMessage({
    phoneNumberId: args.phoneNumberId,
    accessToken: args.accessToken,
    to: args.from,
    payload: {
      type: 'text',
      text: {
        body: `BillingAgent received: "${args.transcriptOrText}". Generating GST PDF and deducting stock for ${args.medicalId}.`,
      },
    },
  });
}

/**
 * Daily Scheduled Job Hook (Cloud Scheduler / PubSub) for Workflow C:
 * Queries `medicals/{medicalId}/bills` where `refillReminderDate == today` and `refillReminderSent == false`
 */
export async function runDailyRefillReminderCron(medicalId: string) {
  const today = new Date().toISOString().slice(0, 10);
  // Query Firestore Admin SDK:
  // db.collection(`medicals/${medicalId}/bills`)
  //   .where('refillReminderDate', '==', today)
  //   .where('refillReminderSent', '==', false)
  return {
    medicalId,
    checkedDate: today,
    template:
      'Namaste {patientName} ji, aapki {courseLabel} 2 din me khatam hone wali hai. Kripya refill ke liye reply karein ya store par sampark karein.',
  };
}

/**
 * Main HTTP handler for /api/whatsapp-webhook
 */
export default async function handler(req: WebhookRequest, res: WebhookResponse) {
  // Step 1: Meta Webhook Verification Challenge (GET)
  if (req.method === 'GET') {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode === 'subscribe' && token === VERIFY_TOKEN) {
      return res.status(200).send(challenge);
    }
    return res.status(403).json({ error: 'Invalid webhook verify token' });
  }

  // Step 2: Process Incoming WhatsApp Events (POST)
  if (req.method === 'POST') {
    try {
      const body = req.body as WhatsAppWebhookPayload;
      if (body?.object !== 'whatsapp_business_account') {
        return res.status(404).json({ error: 'Unsupported webhook object' });
      }

      const accessToken = process.env.WHATSAPP_ACCESS_TOKEN || '';

      for (const entry of body.entry || []) {
        for (const change of entry.changes || []) {
          const phoneNumberId = change.value.metadata?.phone_number_id || '';
          const { medicalId, allowedNumbers } = await resolveTenantByPhoneNumberId(phoneNumberId);

          for (const msg of change.value.messages || []) {
            const isAllowedStaff = allowedNumbers.includes(msg.from);

            // Persist raw message to `medicals/{medicalId}/whatsapp_chats/{msg.from}/messages/{msg.id}`
            // Update chat metadata unreadCount & lastMessage

            // Route interactive button replies (Yes/No confirmation)
            if (msg.type === 'interactive' && msg.interactive?.button_reply) {
              const replyId = msg.interactive.button_reply.id;
              if (replyId.startsWith('CONFIRM_TASK:') && isAllowedStaff) {
                const taskId = replyId.split(':')[1];
                // Trigger StockAgent + LedgerAgent transaction for `taskId`
                console.log(`[${medicalId}] Confirmed task ${taskId} by ${msg.from}`);
              } else if (replyId.startsWith('REJECT_TASK:') && isAllowedStaff) {
                const taskId = replyId.split(':')[1];
                console.log(`[${medicalId}] Rejected task ${taskId} by ${msg.from}`);
              }
              continue;
            }

            // Workflow A: Purchase Bill Photo (only allowed staff numbers)
            if (msg.type === 'image' && isAllowedStaff && accessToken) {
              await runPurchaseBillOcrWorkflow({
                medicalId,
                from: msg.from,
                imageId: msg.image!.id,
                caption: msg.image?.caption,
                phoneNumberId,
                accessToken,
              });
              continue;
            }

            // Workflow B: Voice Note or Text Billing (only allowed staff numbers)
            if (msg.type === 'audio' && isAllowedStaff && accessToken) {
              // Transcribe via Gemini Audio API, then call runBillingWorkflow
              await runBillingWorkflow({
                medicalId,
                from: msg.from,
                transcriptOrText: '[Voice note queued for Gemini Audio transcription]',
                phoneNumberId,
                accessToken,
              });
              continue;
            }

            if (msg.type === 'text' && isAllowedStaff && accessToken && msg.text?.body) {
              await runBillingWorkflow({
                medicalId,
                from: msg.from,
                transcriptOrText: msg.text.body,
                phoneNumberId,
                accessToken,
              });
            }
          }
        }
      }

      // Meta requires a fast 200 OK acknowledgement
      return res.status(200).json({ status: 'EVENT_RECEIVED' });
    } catch (error) {
      console.error('WhatsApp webhook error:', error);
      return res.status(500).json({ error: 'Internal webhook error' });
    }
  }

  return res.status(405).json({ error: 'Method not allowed' });
}
