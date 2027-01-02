export type PrinterType = 'A4' | '80mm_thermal';

export type GstSlab = 0 | 5 | 12 | 18;

export type AgentRole =
  | 'StockAgent'
  | 'LedgerAgent'
  | 'BillingAgent'
  | 'WhatsAppAgent'
  | 'SupervisorAgent'
  | (string & {});

export type AgentStatus = 'ACTIVE' | 'IDLE' | 'ERROR';

export type StaffRole = 'OWNER' | 'STAFF';

export type StaffPermission =
  | 'inventory:write'
  | 'ledgers:write'
  | 'billing:write'
  | 'whatsapp:write'
  | 'agents:write'
  | 'agents:approve';

export interface MedicalProfile {
  storeName: string;
  ownerName: string;
  drugLicenseNo: string;
  gstin: string;
  address: string;
  phone: string;
  email?: string;
  logoUrl?: string;
  printerType: PrinterType;
  createdAt: string;
}

export interface AllowedWhatsAppNumber {
  phone: string; // E.164 digits e.g. "919876543210"
  name: string;
  role: StaffRole;
  permissions: StaffPermission[];
  active: boolean;
}

export interface WhatsAppConfig {
  phoneNumberId: string;
  wabaId: string;
  accessTokenMasked: string; // Real token stays server-side / encrypted
  webhookVerifyToken: string;
  webhookUrl: string;
  connected: boolean;
  lastWebhookAt?: string;
}

export interface AgentSettings {
  activeAgents: string[];
  autoReminderDaysBefore: number; // default: 2
  requirePurchaseConfirmation: boolean;
  autoReplyEnabled: boolean;
  geminiModel: string;
}

export interface InvoiceFormatConfig {
  layoutPreset: PrinterType;
  accentColor: string;
  headerNote: string;
  footerNote: string;
  showGstSplit: boolean;
  showHsn: boolean;
  showBatch: boolean;
  showExpiry: boolean;
  showMrp: boolean;
  showRefillNote: boolean;
  referenceSampleName?: string;
  customLogoDataUrl?: string;
}

export interface MedicalTenant {
  medicalId: string;
  profile: MedicalProfile;
  allowedWhatsAppNumbers: AllowedWhatsAppNumber[];
  whatsappConfig: WhatsAppConfig;
  agentSettings: AgentSettings;
  invoiceTemplate?: InvoiceFormatConfig;
}

// medicals/{medicalId}/inventory/{medicineId}
export interface MedicineItem {
  id: string;
  name: string;
  salt: string;
  manufacturer?: string;
  batchNo: string;
  expiryDate: string; // YYYY-MM-DD
  hsnCode: string;
  mrp: number;
  purchaseRate: number;
  sellingRate: number;
  gstPercent: GstSlab;
  stockQty: number;
  reorderLevel: number;
  supplierId: string;
  isChronic?: boolean;
  defaultCourseDays?: number;
  category?: string;
}

// medicals/{medicalId}/ledgers/{ledgerId}
export type LedgerType = 'SUPPLIER' | 'CUSTOMER';

export interface LedgerTransaction {
  id: string;
  debit: number;
  credit: number;
  billRef: string;
  date: string;
  mode: 'CASH' | 'UPI' | 'CARD' | 'CREDIT' | 'BANK_TRANSFER';
  note?: string;
}

export interface LedgerParty {
  id: string;
  partyName: string;
  type: LedgerType;
  phone: string;
  gstin?: string;
  address?: string;
  balance: number; // Positive = payable (for SUPPLIER) or receivable/udhari (for CUSTOMER)
  transactions: LedgerTransaction[];
}

// medicals/{medicalId}/bills/{billId}
export type BillType = 'SALE' | 'PURCHASE';

export interface BillLineItem {
  medicineId: string;
  name: string;
  batchNo: string;
  expiry: string; // YYYY-MM-DD or MM/YYYY
  hsnCode: string;
  qty: number;
  mrp?: number;
  rate: number;
  gstPercent: GstSlab;
  amount: number; // Taxable base or net line total
  gstAmount: number;
  isChronic?: boolean;
  courseDays?: number;
}

export interface BillRecord {
  id: string;
  billNo: string;
  type: BillType;
  patientName: string;
  patientPhone: string;
  doctorName?: string;
  items: BillLineItem[];
  subtotal: number;
  gstTotal: number;
  grandTotal: number;
  paymentMode: 'CASH' | 'UPI' | 'CARD' | 'CREDIT';
  pdfUrl?: string;
  refillReminderDate?: string; // ISO YYYY-MM-DD
  refillReminderSent?: boolean;
  refillCourseLabel?: string; // e.g., "15-day BP medicine"
  createdByAgent: AgentRole | 'MANUAL';
  createdAt: string;
}

// medicals/{medicalId}/whatsapp_chats/{contactPhone}
export type MediaType = 'text' | 'image' | 'audio' | 'document';
export type MessageDirection = 'inbound' | 'outbound';
export type MessageStatus = 'sent' | 'delivered' | 'read';

export interface ChatMessage {
  id: string;
  sender: string;
  text: string;
  mediaUrl?: string;
  mediaCaption?: string;
  mediaType: MediaType;
  fileName?: string;
  audioDurationSec?: number;
  direction: MessageDirection;
  status: MessageStatus;
  timestamp: string;
  isAiGenerated?: boolean;
  agentName?: string;
  linkedTaskId?: string;
  linkedBillId?: string;
  interactiveButtons?: Array<{
    id: string;
    label: string;
    action: 'CONFIRM_TASK' | 'REJECT_TASK' | 'PRINT_BILL' | 'REFILL_REPLY';
    targetId?: string;
  }>;
}

export interface WhatsAppChat {
  contactPhone: string; // document ID
  contactName: string;
  lastMessage: string;
  lastTimestamp: string;
  unreadCount: number;
  isPatient: boolean;
  isAllowedStaff: boolean;
  staffRole?: StaffRole;
  aiPaused: boolean;
  linkedLedgerId?: string;
  messages: ChatMessage[];
}

// medicals/{medicalId}/pending_confirmations/{taskId}
export type PendingActionType = 'PURCHASE_UPDATE' | 'STOCK_UPDATE' | 'BILL_CREATE';
export type PendingStatus = 'PENDING' | 'CONFIRMED' | 'REJECTED';

export interface ParsedPurchasePayload {
  supplierName: string;
  supplierGstin?: string;
  supplierPhone?: string;
  invoiceNo: string;
  invoiceDate: string;
  items: Array<{
    medicineId?: string;
    name: string;
    salt?: string;
    batchNo: string;
    expiryDate: string;
    hsnCode: string;
    qty: number;
    mrp: number;
    purchaseRate: number;
    gstPercent: GstSlab;
    amount: number;
  }>;
  subtotal: number;
  gstTotal: number;
  grandTotal: number;
  confidence: number; // 0..100
  sourceImageUrl?: string;
}

export interface ParsedBillPayload {
  patientName: string;
  patientPhone: string;
  doctorName?: string;
  paymentMode: 'CASH' | 'UPI' | 'CARD' | 'CREDIT';
  items: Array<{
    medicineId: string;
    name: string;
    qty: number;
    isChronic?: boolean;
    courseDays?: number;
  }>;
  refillCourseLabel?: string;
  confidence: number;
  rawTranscript?: string;
}

interface PendingConfirmationBase {
  id: string;
  requestedByPhone: string;
  requestedByName?: string;
  agentName: AgentRole;
  summaryText: string;
  status: PendingStatus;
  confidenceScore: number;
  sourceMessageId?: string;
  idempotencyKey?: string;
  createdAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
}

export type PendingConfirmation =
  | (PendingConfirmationBase & {
      actionType: 'PURCHASE_UPDATE';
      parsedPayload: ParsedPurchasePayload;
    })
  | (PendingConfirmationBase & {
      actionType: 'BILL_CREATE';
      parsedPayload: ParsedBillPayload;
    })
  | (PendingConfirmationBase & {
      actionType: 'STOCK_UPDATE';
      parsedPayload: Record<string, unknown>;
    });

// medicals/{medicalId}/ai_agents/{agentId}
export interface AgentLog {
  id: string;
  timestamp: string;
  level: 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR';
  message: string;
  referenceId?: string;
}

export interface AIAgent {
  id: string;
  name: string;
  role: AgentRole;
  displayTitle: string;
  description: string;
  status: AgentStatus;
  tasksCompleted: number;
  successRate: number;
  avgLatencyMs: number;
  model: string;
  isDynamic?: boolean;
  lastActiveAt: string;
  capabilities: string[];
  logs: AgentLog[];
}

export interface PrintQueueJob {
  id: string;
  billId: string;
  billNo: string;
  patientName: string;
  format: PrinterType;
  status: 'QUEUED' | 'PRINTING' | 'PRINTED';
  createdAt: string;
}

export type AppRoute =
  | 'dashboard'
  | 'billing'
  | 'inventory'
  | 'ledgers'
  | 'whatsapp'
  | 'agents'
  | 'settings';
