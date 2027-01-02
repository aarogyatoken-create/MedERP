import {
  calculateBillTotals,
  computeRefillSchedule,
  makeLog,
  REF_TODAY,
} from '../services/agentOrchestrator';
import type { TenantDataset } from '../data/mockData';
import type {
  AllowedWhatsAppNumber,
  BillLineItem,
  BillRecord,
  ChatMessage,
  LedgerTransaction,
  MedicineItem,
  WhatsAppChat,
} from '../types/erp';

export const STORAGE_PREFIX = 'medagent_erp_v2_';

export interface CreateBillInput {
  patientName: string;
  patientPhone: string;
  doctorName?: string;
  paymentMode: BillRecord['paymentMode'];
  items: BillLineItem[];
  createdByAgent?: BillRecord['createdByAgent'];
  sendToWhatsApp?: boolean;
  refillCourseLabel?: string;
}

export function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, '');
}

export function normalizeAllowedList(
  list: AllowedWhatsAppNumber[] | undefined
): AllowedWhatsAppNumber[] {
  if (!Array.isArray(list)) return [];
  const byPhone = new Map<string, AllowedWhatsAppNumber>();
  for (const item of list) {
    if (!item?.phone) continue;
    const phone = normalizePhone(item.phone);
    if (!phone) continue;
    byPhone.set(phone, {
      ...item,
      phone,
      role: item.role === 'OWNER' ? 'OWNER' : 'STAFF',
      active: item.active !== false,
    });
  }
  return Array.from(byPhone.values());
}

export function applyAllowedRoleToChats(
  chats: WhatsAppChat[],
  allowedList: AllowedWhatsAppNumber[]
): WhatsAppChat[] {
  const allowedByPhone = new Map<string, AllowedWhatsAppNumber>();
  for (const entry of normalizeAllowedList(allowedList)) {
    if (entry.active !== false) {
      allowedByPhone.set(normalizePhone(entry.phone), entry);
    }
  }

  return chats.map((c) => {
    const phone = normalizePhone(c.contactPhone);
    const allowedEntry = allowedByPhone.get(phone);
    if (allowedEntry) {
      return {
        ...c,
        isAllowedStaff: true,
        isPatient: false,
        staffRole: allowedEntry.role,
      };
    }
    return {
      ...c,
      isAllowedStaff: false,
      isPatient: true,
      staffRole: undefined,
    };
  });
}

export function normalizeGstPercent(value: unknown): MedicineItem['gstPercent'] {
  const n = Number(value);
  if (n === 5 || n === 12 || n === 18) return n;
  return 0;
}

export function matchMedicineIndex(
  inventory: MedicineItem[],
  item: { medicineId?: string; name: string }
): number {
  if (item.medicineId) {
    const byId = inventory.findIndex((m) => m.id === item.medicineId);
    if (byId >= 0) return byId;
  }
  const normalizedName = item.name.trim().toLowerCase();
  const exactIdx = inventory.findIndex(
    (m) => m.name.trim().toLowerCase() === normalizedName
  );
  if (exactIdx >= 0) return exactIdx;

  const tokens = normalizedName.split(/\s+/).filter((t) => t.length > 2);
  if (tokens.length >= 2) {
    return inventory.findIndex((m) => {
      const target = m.name.toLowerCase();
      return tokens.every((tok) => target.includes(tok));
    });
  }
  return -1;
}

export function appendAgentLog(
  agents: TenantDataset['agents'],
  roleOrId: string,
  level: 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR',
  message: string,
  referenceId?: string,
  incTask = false
): TenantDataset['agents'] {
  return agents.map((ag) => {
    if (ag.id !== roleOrId && ag.name !== roleOrId) return ag;
    return {
      ...ag,
      tasksCompleted: incTask ? ag.tasksCompleted + 1 : ag.tasksCompleted,
      lastActiveAt: new Date().toISOString(),
      logs: [makeLog(level, message, referenceId), ...ag.logs].slice(0, 40),
    };
  });
}

export function buildSaleBillRecord(
  input: CreateBillInput,
  existingBills: BillRecord[],
  autoReminderDaysBefore: number
): BillRecord {
  const { subtotal, gstTotal, grandTotal } = calculateBillTotals(input.items);
  const { refillReminderDate, refillCourseLabel } = computeRefillSchedule(
    input.items,
    autoReminderDaysBefore,
    REF_TODAY
  );
  const billSeq = existingBills.filter((b) => b.type === 'SALE').length + 101;
  return {
    id: `bill-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
    billNo: `INV-2027-${String(billSeq).padStart(4, '0')}`,
    type: 'SALE',
    patientName: input.patientName.trim() || 'Walk-in Patient',
    patientPhone: normalizePhone(input.patientPhone),
    doctorName: input.doctorName?.trim() || undefined,
    items: input.items,
    subtotal,
    gstTotal,
    grandTotal,
    paymentMode: input.paymentMode,
    refillReminderDate,
    refillReminderSent: false,
    refillCourseLabel: input.refillCourseLabel || refillCourseLabel,
    createdByAgent: input.createdByAgent || 'MANUAL',
    createdAt: new Date().toISOString(),
  };
}

export function applySaleBillToDataset(
  prev: TenantDataset,
  bill: BillRecord,
  sendToWhatsApp: boolean
): TenantDataset {
  const nextInventory = prev.inventory.map((med) => {
    const line = bill.items.find((i) => i.medicineId === med.id);
    if (!line) return med;
    return {
      ...med,
      stockQty: Math.max(0, Number(med.stockQty) - Number(line.qty)),
    };
  });

  let nextLedgers = [...prev.ledgers];
  const existingIdx = nextLedgers.findIndex(
    (l) =>
      l.type === 'CUSTOMER' &&
      ((bill.patientPhone && normalizePhone(l.phone) === bill.patientPhone) ||
        l.partyName.toLowerCase() === bill.patientName.toLowerCase())
  );

  const txDebit: LedgerTransaction = {
    id: `tx-${Date.now()}-d`,
    debit: bill.grandTotal,
    credit: 0,
    billRef: bill.billNo,
    date: bill.createdAt,
    mode: bill.paymentMode,
    note: `GST Sale Bill (${bill.items.length} item${bill.items.length > 1 ? 's' : ''})`,
  };
  const txs: LedgerTransaction[] = [txDebit];
  if (bill.paymentMode !== 'CREDIT') {
    txs.push({
      id: `tx-${Date.now()}-c`,
      debit: 0,
      credit: bill.grandTotal,
      billRef: bill.billNo,
      date: bill.createdAt,
      mode: bill.paymentMode,
      note: `Instant ${bill.paymentMode} payment`,
    });
  }

  if (existingIdx >= 0) {
    const target = nextLedgers[existingIdx];
    nextLedgers[existingIdx] = {
      ...target,
      balance:
        bill.paymentMode === 'CREDIT'
          ? Number((Number(target.balance) + bill.grandTotal).toFixed(2))
          : target.balance,
      transactions: [...txs, ...target.transactions],
    };
  } else if (bill.paymentMode === 'CREDIT' || bill.patientName !== 'Walk-in Patient') {
    nextLedgers = [
      {
        id: `led-c-${Date.now()}`,
        partyName: bill.patientName,
        type: 'CUSTOMER',
        phone: bill.patientPhone,
        balance: bill.paymentMode === 'CREDIT' ? bill.grandTotal : 0,
        transactions: txs,
      },
      ...nextLedgers,
    ];
  }

  let nextChats = prev.chats;
  if (sendToWhatsApp && bill.patientPhone) {
    const summaryMsg: ChatMessage = {
      id: `msg-${Date.now()}-bill`,
      sender: 'BillingAgent',
      text: `✅ *GST Bill ${bill.billNo}*\nPatient: ${bill.patientName} (${bill.paymentMode})\nTotal: ₹${bill.grandTotal.toFixed(2)}${
        bill.refillReminderDate ? `\n📅 Refill reminder scheduled: ${bill.refillReminderDate}` : ''
      }`,
      mediaType: 'document',
      fileName: `${bill.billNo}_${bill.patientName.replace(/\s+/g, '_')}.pdf`,
      direction: 'outbound',
      status: 'delivered',
      timestamp: bill.createdAt,
      isAiGenerated: true,
      agentName: 'BillingAgent',
      linkedBillId: bill.id,
      interactiveButtons: [
        {
          id: `btn-pr-${bill.id}`,
          label: 'Print Invoice',
          action: 'PRINT_BILL',
          targetId: bill.id,
        },
      ],
    };

    const chatIdx = prev.chats.findIndex(
      (c) => normalizePhone(c.contactPhone) === bill.patientPhone
    );
    if (chatIdx >= 0) {
      nextChats = prev.chats.map((c, idx) =>
        idx === chatIdx
          ? {
              ...c,
              lastMessage: `📄 ${bill.billNo} sent (₹${bill.grandTotal.toFixed(2)})`,
              lastTimestamp: bill.createdAt,
              messages: [...c.messages, summaryMsg],
            }
          : c
      );
    } else {
      const newChat: WhatsAppChat = {
        contactPhone: bill.patientPhone,
        contactName: bill.patientName,
        lastMessage: `📄 ${bill.billNo} sent (₹${bill.grandTotal.toFixed(2)})`,
        lastTimestamp: bill.createdAt,
        unreadCount: 0,
        isPatient: true,
        isAllowedStaff: false,
        aiPaused: false,
        messages: [summaryMsg],
      };
      nextChats = [newChat, ...prev.chats];
    }
  }

  let nextAgents = appendAgentLog(
    prev.agents,
    'BillingAgent',
    'SUCCESS',
    `Generated ${bill.billNo} for ${bill.patientName} (₹${bill.grandTotal.toFixed(2)}).${
      bill.refillReminderDate ? ` Refill scheduled ${bill.refillReminderDate}.` : ''
    }`,
    bill.id,
    true
  );
  nextAgents = appendAgentLog(
    nextAgents,
    'StockAgent',
    'SUCCESS',
    `Deducted stock for ${bill.items.length} line item(s) from ${bill.billNo}.`,
    bill.id,
    true
  );
  nextAgents = appendAgentLog(
    nextAgents,
    'LedgerAgent',
    'INFO',
    `Posted ${bill.paymentMode} entry ₹${bill.grandTotal.toFixed(2)} for ${bill.patientName}.`,
    bill.billNo,
    true
  );

  return {
    ...prev,
    inventory: nextInventory,
    ledgers: nextLedgers,
    bills: [bill, ...prev.bills],
    chats: nextChats,
    agents: nextAgents,
  };
}
