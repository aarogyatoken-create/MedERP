import type {
  AIAgent,
  AgentLog,
  BillLineItem,
  BillRecord,
  MedicineItem,
  ParsedBillPayload,
  ParsedPurchasePayload,
} from '../types/erp';

export const REF_TODAY = new Date('2027-01-01T00:00:00Z');

export function daysUntilDate(dateStr: string, fromDate: Date = REF_TODAY): number {
  const target = new Date(dateStr);
  if (Number.isNaN(target.getTime())) return 999;
  const diffMs = target.getTime() - fromDate.getTime();
  return Math.ceil(diffMs / (1000 * 60 * 60 * 24));
}

export function addDaysIso(date: Date, days: number): string {
  const next = new Date(date.getTime());
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}

export function makeLog(
  level: AgentLog['level'],
  message: string,
  referenceId?: string
): AgentLog {
  return {
    id: `lg-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
    level,
    message,
    referenceId,
  };
}

/**
 * Agent 1 — StockAgent helpers
 */
export function getExpiryAlerts(inventory: MedicineItem[], fromDate: Date = REF_TODAY) {
  const expiring30 = inventory.filter((m) => {
    const d = daysUntilDate(m.expiryDate, fromDate);
    return d >= 0 && d <= 30;
  });
  const expiring60 = inventory.filter((m) => {
    const d = daysUntilDate(m.expiryDate, fromDate);
    return d > 30 && d <= 60;
  });
  const expiring90 = inventory.filter((m) => {
    const d = daysUntilDate(m.expiryDate, fromDate);
    return d > 60 && d <= 90;
  });
  const expired = inventory.filter((m) => daysUntilDate(m.expiryDate, fromDate) < 0);
  const lowStock = inventory.filter((m) => m.stockQty <= m.reorderLevel);

  return { expired, expiring30, expiring60, expiring90, lowStock };
}

/**
 * Agent 3 — BillingAgent helpers
 * Calculates line GST, grand totals, and detects chronic course refill reminder dates.
 */
export function calculateBillTotals(items: BillLineItem[]) {
  const subtotal = Number(items.reduce((s, it) => s + it.amount, 0).toFixed(2));
  const gstTotal = Number(items.reduce((s, it) => s + it.gstAmount, 0).toFixed(2));
  const grandTotal = Number((subtotal + gstTotal).toFixed(2));
  return { subtotal, gstTotal, grandTotal };
}

export function computeRefillSchedule(
  items: BillLineItem[],
  daysBefore = 2,
  fromDate: Date = REF_TODAY
): { refillReminderDate?: string; refillCourseLabel?: string } {
  const chronicItem = items.find((i) => i.isChronic && (i.courseDays ?? 0) > 0);
  if (!chronicItem || !chronicItem.courseDays) return {};

  const reminderInDays = Math.max(1, chronicItem.courseDays - daysBefore);
  return {
    refillReminderDate: addDaysIso(fromDate, reminderInDays),
    refillCourseLabel: `${chronicItem.courseDays}-day course (${chronicItem.name})`,
  };
}

/**
 * Agent 4 — WhatsAppAgent natural-language billing parser
 * Parses Hinglish/English messages or voice transcripts like:
 *   "Patient Rajesh, Dolo 650 10 qty, Amlodipine 15 qty (15 din BP ki dawai)"
 * In production, replace/augment with a Gemini 2.5 Flash structured JSON call.
 */
export function parseBillingMessage(
  text: string,
  inventory: MedicineItem[]
): ParsedBillPayload | null {
  const lower = text.toLowerCase();

  // Extract patient name
  let patientName = 'Walk-in Patient';
  const patientMatch =
    text.match(/(?:patient|name|naam)\s*[:\-]?\s*([A-Za-z][A-Za-z\s]{1,28}?)(?=[,\n]|ke naam|$)/i) ||
    text.match(/^([A-Za-z][A-Za-z\s]{1,22})\s+ke naam/i);
  if (patientMatch?.[1]) {
    patientName = patientMatch[1].trim();
  }

  // Extract course days (e.g., "15 din", "30 day")
  const courseMatch = lower.match(/(\d{1,3})\s*(?:din|day|days)/i);
  const detectedCourseDays = courseMatch ? Number(courseMatch[1]) : undefined;

  // Match medicines from live inventory
  const matchedItems: ParsedBillPayload['items'] = [];
  for (const med of inventory) {
    const firstToken = med.name.split(/\s+/)[0].toLowerCase();
    const shortName = med.name.replace(/\s+(mg|tablet|tab|capsule|cap|duo)/gi, '').toLowerCase();
    const hit =
      lower.includes(firstToken) ||
      lower.includes(shortName.trim()) ||
      (firstToken === 'augmentin' && lower.includes('amoxyclav'));

    if (!hit) continue;

    // Prefer explicit qty/strip/patta phrasing over dosage numbers
    const escaped = firstToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const explicitQtyRegex = new RegExp(
      `${escaped}[^,\\n]{0,28}?(\\d{1,3})\\s*(?:qty|pcs|strip|strips|patta|tab|tabs|cap|caps)`,
      'i'
    );
    const explicitMatch = lower.match(explicitQtyRegex);
    let qty = explicitMatch ? Number(explicitMatch[1]) : 1;

    if (!explicitMatch) {
      const qtyRegex = new RegExp(`${escaped}[^\\d]{0,12}(\\d{1,2})(?!\\s*(?:mg|ml|iu))`, 'i');
      const qtyMatch = lower.match(qtyRegex);
      if (qtyMatch) qty = Number(qtyMatch[1]);
    }

    if (lower.includes('ek patta') && lower.indexOf('ek patta') > lower.indexOf(firstToken)) {
      qty = 1;
    } else if (
      lower.includes('do patta') &&
      lower.indexOf('do patta') > lower.indexOf(firstToken)
    ) {
      qty = 2;
    }

    matchedItems.push({
      medicineId: med.id,
      name: med.name,
      qty: Math.max(1, Math.min(200, qty)),
      isChronic: med.isChronic || Boolean(detectedCourseDays && med.category?.includes('BP')),
      courseDays:
        detectedCourseDays || (med.isChronic ? med.defaultCourseDays ?? 30 : undefined),
    });
  }

  if (matchedItems.length === 0) return null;

  const paymentMode: ParsedBillPayload['paymentMode'] =
    lower.includes('udhari') || lower.includes('credit')
      ? 'CREDIT'
      : lower.includes('cash')
        ? 'CASH'
        : lower.includes('card')
          ? 'CARD'
          : 'UPI';

  return {
    patientName,
    patientPhone: patientName.toLowerCase().includes('rajesh')
      ? '919819223344'
      : patientName.toLowerCase().includes('sunita')
        ? '919821556677'
        : patientName.toLowerCase().includes('vikram')
          ? '919833001122'
          : '919800001234',
    paymentMode,
    items: matchedItems,
    refillCourseLabel: detectedCourseDays
      ? `${detectedCourseDays}-day ${lower.includes('bp') ? 'BP ' : ''}medicine`
      : undefined,
    confidence: matchedItems.length >= 2 ? 93 : 86,
    rawTranscript: text,
  };
}

/**
 * Generates polite Hinglish refill reminder copy for Workflow C.
 */
export function buildRefillReminderText(
  bill: BillRecord,
  storeName: string,
  daysLeft = 2
): string {
  const firstName = bill.patientName.split(/\s+/)[0] || bill.patientName;
  const label = bill.refillCourseLabel || 'regular dawai';
  const timing =
    daysLeft <= 0 ? 'aaj khatam hone wali hai' : `${daysLeft} din me khatam hone wali hai`;
  return `Namaste ${firstName} ji, aapki *${label}* ${timing}. Kripya refill ke liye yahan reply karein ya *${storeName}* par sampark karein. 🙏`;
}

/**
 * Formats a clean WhatsApp confirmation message for Workflow A (Purchase Bill OCR).
 */
export function buildPurchaseConfirmationText(payload: ParsedPurchasePayload): string {
  const lines = payload.items.map(
    (it, i) =>
      `${i + 1}. ${it.name} × ${it.qty} @ ₹${it.purchaseRate.toFixed(2)} (B: ${it.batchNo})`
  );
  return [
    `🤖 *Purchase Bill Scanned (${payload.confidence}% confidence)*`,
    '',
    `• *Supplier:* ${payload.supplierName}`,
    `• *Invoice No:* ${payload.invoiceNo}`,
    payload.supplierGstin ? `• *GSTIN:* ${payload.supplierGstin}` : '',
    '',
    `*Extracted Items (${payload.items.length}):*`,
    ...lines,
    '',
    `• *Subtotal:* ₹${payload.subtotal.toFixed(2)}`,
    `• *GST:* ₹${payload.gstTotal.toFixed(2)}`,
    `• *Grand Total:* ₹${payload.grandTotal.toFixed(2)}`,
    '',
    '⚠️ *DB not updated yet.* Confirm below to trigger *StockAgent* & *LedgerAgent*:',
  ]
    .filter((line) => line.length > 0 || line === '')
    .join('\n');
}

/**
 * Production Gemini API stub — wire GEMINI_API_KEY on server/Cloud Function.
 */
export async function callGeminiVisionOcrStub(
  _imageUrl: string,
  _prompt: string
): Promise<string> {
  return JSON.stringify({
    provider: 'gemini-2.5-flash',
    note: 'Replace with live POST to Cloud Function /api/whatsapp-webhook with GEMINI_API_KEY',
  });
}

/**
 * Presets for SupervisorAgent dynamic sub-agent hiring.
 */
export const DYNAMIC_AGENT_TEMPLATES: Array<{
  name: string;
  displayTitle: string;
  description: string;
  capabilities: string[];
  model: string;
}> = [
  {
    name: 'ExpiryReturnAgent',
    displayTitle: 'Expiry Return & Credit Note Agent',
    description:
      'Automatically identifies batches within 60 days of expiry, groups them by supplier, and drafts GST debit notes for wholesaler returns.',
    capabilities: ['60d Expiry Grouping', 'Debit Note Drafting', 'Supplier WhatsApp Dispatch'],
    model: 'gemini-2.5-flash',
  },
  {
    name: 'SupplierOrderAgent',
    displayTitle: 'Auto Reorder & PO Agent',
    description:
      'Monitors low-stock fast-moving SKUs and generates WhatsApp purchase orders to the best-priced distributor automatically.',
    capabilities: ['Reorder Forecasting', 'PO Generation', 'Rate Comparison'],
    model: 'gemini-2.5-flash',
  },
  {
    name: 'GSTR1ComplianceAgent',
    displayTitle: 'GSTR-1 & HSN Audit Agent',
    description:
      'Reconciles monthly sale/purchase GST slabs, flags HSN mismatches, and exports accountant-ready GSTR-1 summaries.',
    capabilities: ['HSN Validation', 'CGST/SGST Audit', 'GSTR-1 Export Prep'],
    model: 'gemini-2.5-pro',
  },
  {
    name: 'PatientAdherenceAgent',
    displayTitle: 'Chronic Care Follow-Up Agent',
    description:
      'Tracks BP, diabetes, and thyroid adherence cycles and sends personalized WhatsApp dosage check-ins and lab test nudges.',
    capabilities: ['Chronic Cohorts', 'Missed Refill Escalation', 'Dosage Check-ins'],
    model: 'gemini-2.5-flash',
  },
];

export function createDynamicAgent(input: {
  name: string;
  displayTitle: string;
  description: string;
  capabilities: string[];
  model: string;
}): AIAgent {
  const cleanRole = input.name.replace(/\s+/g, '');
  return {
    id: `dyn-${cleanRole.toLowerCase()}-${Date.now()}`,
    name: cleanRole,
    role: cleanRole,
    displayTitle: input.displayTitle,
    description: input.description,
    status: 'ACTIVE',
    tasksCompleted: 0,
    successRate: 100,
    avgLatencyMs: 260,
    model: input.model,
    isDynamic: true,
    lastActiveAt: new Date().toISOString(),
    capabilities: input.capabilities,
    logs: [
      makeLog(
        'SUCCESS',
        `Dynamically hired & initialized by SupervisorAgent using ${input.model}.`
      ),
    ],
  };
}
