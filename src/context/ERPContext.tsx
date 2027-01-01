import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import {
  collection,
  doc,
  getFirestore,
  onSnapshot,
  setDoc,
  type Firestore,
} from 'firebase/firestore';
import { getApps, initializeApp } from 'firebase/app';
import samplePurchaseBillImg from '../assets/sample-purchase-bill.jpg';
import {
  createInitialDemoDataset,
  DEMO_MEDICAL_ID,
  type TenantDataset,
} from '../data/mockData';
import {
  buildPurchaseConfirmationText,
  buildRefillReminderText,
  calculateBillTotals,
  computeRefillSchedule,
  createDynamicAgent,
  daysUntilDate,
  makeLog,
  parseBillingMessage,
  REF_TODAY,
} from '../services/agentOrchestrator';
import { downloadInvoicePdf } from '../services/pdfGenerator';
import type {
  AgentStatus,
  AllowedWhatsAppNumber,
  BillLineItem,
  BillRecord,
  ChatMessage,
  LedgerTransaction,
  MedicalTenant,
  MedicineItem,
  ParsedBillPayload,
  ParsedPurchasePayload,
  PendingConfirmation,
  PrintQueueJob,
  WhatsAppChat,
} from '../types/erp';

const STORAGE_PREFIX = 'medagent_erp_v2_';

// Module-level refs to avoid any shadowed/conflicting React.useRef types in bundler/tsc
const toastTimers = new Map<string, number>();
let firestoreDbInstance: Firestore | null = null;
let isHydratingFromFirestore = false;

export interface ToastNotice {
  id: string;
  title: string;
  description?: string;
  tone: 'success' | 'info' | 'warning' | 'error';
}

interface CreateBillInput {
  patientName: string;
  patientPhone: string;
  doctorName?: string;
  paymentMode: BillRecord['paymentMode'];
  items: BillLineItem[];
  createdByAgent?: BillRecord['createdByAgent'];
  sendToWhatsApp?: boolean;
  refillCourseLabel?: string;
}

interface ERPContextValue {
  medicalId: string;
  dataset: TenantDataset;
  firestoreSynced: boolean;
  toasts: ToastNotice[];
  dismissToast: (id: string) => void;
  pushToast: (toast: Omit<ToastNotice, 'id'>) => void;

  // Bills & Printing
  createSaleBill: (input: CreateBillInput) => BillRecord;
  triggerPrintBill: (billId: string, format?: 'A4' | '80mm_thermal') => void;
  downloadBillPdf: (billId: string, format?: 'A4' | '80mm_thermal') => void;

  // Inventory
  upsertMedicine: (med: MedicineItem) => void;
  adjustStock: (medicineId: string, delta: number, reason: string) => void;

  // Ledgers
  recordLedgerPayment: (
    ledgerId: string,
    amount: number,
    mode: LedgerTransaction['mode'],
    note?: string
  ) => void;
  addLedgerParty: (input: {
    partyName: string;
    type: 'SUPPLIER' | 'CUSTOMER';
    phone: string;
    gstin?: string;
    address?: string;
  }) => void;

  // Pending Confirmations & AI Agents
  confirmPendingTask: (taskId: string) => void;
  rejectPendingTask: (taskId: string) => void;
  toggleAgentStatus: (agentId: string) => void;
  hireNewAgent: (input: {
    name: string;
    displayTitle: string;
    description: string;
    capabilities: string[];
    model: string;
  }) => void;
  removeDynamicAgent: (agentId: string) => void;
  runRefillReminderSweep: () => number;

  // WhatsApp Web
  sendChatMessage: (contactPhone: string, text: string, asInbound?: boolean) => void;
  toggleChatAiPaused: (contactPhone: string) => void;
  markChatRead: (contactPhone: string) => void;
  simulatePurchasePhotoWorkflow: () => void;
  simulateVoiceNoteBillingWorkflow: (customText?: string) => void;

  // Tenant Settings
  updateTenant: (updater: (prev: MedicalTenant) => MedicalTenant) => void;
  addAllowedNumber: (entry: AllowedWhatsAppNumber) => void;
  removeAllowedNumber: (phone: string) => void;
  resetDemoData: () => void;
}

const ERPContext = createContext<ERPContextValue | null>(null);

function normalizeGstPercent(value: unknown): MedicineItem['gstPercent'] {
  const n = Number(value);
  if (n === 5 || n === 12 || n === 18) return n;
  return 0;
}

function getOptionalFirestore(): Firestore | null {
  try {
    const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
    const apiKey = env?.VITE_FIREBASE_API_KEY;
    const projectId = env?.VITE_FIREBASE_PROJECT_ID;
    if (!apiKey || !projectId) return null;

    const app =
      getApps().length > 0
        ? getApps()[0]
        : initializeApp({
            apiKey,
            authDomain: env?.VITE_FIREBASE_AUTH_DOMAIN,
            projectId,
            storageBucket: env?.VITE_FIREBASE_STORAGE_BUCKET,
            messagingSenderId: env?.VITE_FIREBASE_MESSAGING_SENDER_ID,
            appId: env?.VITE_FIREBASE_APP_ID,
          });

    return getFirestore(app);
  } catch {
    return null;
  }
}

function loadDataset(medicalId: string): TenantDataset {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${medicalId}`);
    if (raw) {
      return JSON.parse(raw) as TenantDataset;
    }
  } catch {
    // Fallback to initial seed data
  }
  return createInitialDemoDataset(medicalId);
}

function matchMedicineIndex(
  inventory: MedicineItem[],
  item: { medicineId?: string; name: string }
): number {
  if (item.medicineId) {
    const byId = inventory.findIndex((m) => m.id === item.medicineId);
    if (byId >= 0) return byId;
  }
  const normalizedName = item.name.trim().toLowerCase();
  const exactIdx = inventory.findIndex((m) => m.name.trim().toLowerCase() === normalizedName);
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

export const ERPProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;
  const medicalId = env?.VITE_DEFAULT_MEDICAL_ID || DEMO_MEDICAL_ID;
  const [dataset, setDataset] = useState<TenantDataset>(() => loadDataset(medicalId));
  const [firestoreSynced, setFirestoreSynced] = useState(false);
  const [toasts, setToasts] = useState<ToastNotice[]>([]);

  // Persist locally & optionally mirror root tenant state to Firestore when configured
  useEffect(() => {
    try {
      localStorage.setItem(`${STORAGE_PREFIX}${medicalId}`, JSON.stringify(dataset));
    } catch {
      // Storage quota exceeded — ignore safely
    }

    const db = firestoreDbInstance;
    if (!db || isHydratingFromFirestore) return;

    const rootRef = doc(db, 'medicals', medicalId);
    setDoc(
      rootRef,
      {
        medicalId,
        profile: dataset.tenant.profile,
        allowedWhatsAppNumbers: dataset.tenant.allowedWhatsAppNumbers,
        whatsappConfig: {
          phoneNumberId: dataset.tenant.whatsappConfig?.phoneNumberId || '',
          wabaId: dataset.tenant.whatsappConfig?.wabaId || '',
          webhookVerifyToken: dataset.tenant.whatsappConfig?.webhookVerifyToken || '',
        },
        agentSettings: dataset.tenant.agentSettings,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    ).catch(() => {
      // Rules/auth may block unauthenticated client writes until signed in
    });
  }, [dataset, medicalId]);

  // Subscribe to Firestore collections under medicals/{medicalId}/... when env is present
  useEffect(() => {
    const db = getOptionalFirestore();
    firestoreDbInstance = db;
    if (!db) {
      setFirestoreSynced(false);
      return;
    }

    const unsubs: Array<() => void> = [];
    const rootDocRef = doc(db, 'medicals', medicalId);

    unsubs.push(
      onSnapshot(
        rootDocRef,
        (snap) => {
          if (!snap.exists()) return;
          const data = snap.data() as Partial<MedicalTenant> & {
            profile?: MedicalTenant['profile'];
          };
          isHydratingFromFirestore = true;
          setDataset((prev) => ({
            ...prev,
            tenant: {
              ...prev.tenant,
              profile: data.profile
                ? { ...prev.tenant.profile, ...data.profile }
                : prev.tenant.profile,
              allowedWhatsAppNumbers: Array.isArray(data.allowedWhatsAppNumbers)
                ? data.allowedWhatsAppNumbers
                : prev.tenant.allowedWhatsAppNumbers,
              agentSettings: data.agentSettings
                ? { ...prev.tenant.agentSettings, ...data.agentSettings }
                : prev.tenant.agentSettings,
            },
          }));
          setFirestoreSynced(true);
          window.setTimeout(() => {
            isHydratingFromFirestore = false;
          }, 0);
        },
        () => {
          setFirestoreSynced(false);
        }
      )
    );

    const mirrorCollection = <T,>(
      subPath: string,
      apply: (prev: TenantDataset, items: T[]) => TenantDataset
    ) => {
      unsubs.push(
        onSnapshot(
          collection(db, 'medicals', medicalId, subPath),
          (snap) => {
            if (snap.empty) return;
            const items = snap.docs.map(
              (d) => ({ ...(d.data() as Record<string, unknown>), id: d.id }) as unknown as T
            );
            isHydratingFromFirestore = true;
            setDataset((prev) => apply(prev, items));
            setFirestoreSynced(true);
            window.setTimeout(() => {
              isHydratingFromFirestore = false;
            }, 0);
          },
          () => {
            // Keep local fallback if rules block read before auth
          }
        )
      );
    };

    mirrorCollection<MedicineItem>('inventory', (prev, items) => ({
      ...prev,
      inventory: items.map((m) => ({
        ...m,
        stockQty: Number(m.stockQty) || 0,
        reorderLevel: Number(m.reorderLevel) || 0,
        mrp: Number(m.mrp) || 0,
        purchaseRate: Number(m.purchaseRate) || 0,
        sellingRate: Number(m.sellingRate) || 0,
        gstPercent: normalizeGstPercent(m.gstPercent),
      })),
    }));
    mirrorCollection<BillRecord>('bills', (prev, items) => ({
      ...prev,
      bills: items.map((b) => ({
        ...b,
        subtotal: Number(b.subtotal) || 0,
        gstTotal: Number(b.gstTotal) || 0,
        grandTotal: Number(b.grandTotal) || 0,
      })),
    }));
    mirrorCollection<PendingConfirmation>('pending_confirmations', (prev, items) => ({
      ...prev,
      pendingConfirmations: items,
    }));

    return () => {
      unsubs.forEach((fn) => fn());
    };
  }, [medicalId]);

  useEffect(() => {
    return () => {
      toastTimers.forEach((timerId: number) => window.clearTimeout(timerId));
      toastTimers.clear();
    };
  }, []);

  const dismissToast = useCallback((id: string) => {
    const existing = toastTimers.get(id);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      toastTimers.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback((toast: Omit<ToastNotice, 'id'>) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    const timer = window.setTimeout(() => {
      toastTimers.delete(id);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
    toastTimers.set(id, timer);
  }, []);

  const appendAgentLog = (
    agents: TenantDataset['agents'],
    roleOrId: string,
    level: 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR',
    message: string,
    referenceId?: string,
    incTask = false
  ) =>
    agents.map((ag) => {
      if (ag.id !== roleOrId && ag.name !== roleOrId) return ag;
      return {
        ...ag,
        tasksCompleted: incTask ? ag.tasksCompleted + 1 : ag.tasksCompleted,
        lastActiveAt: new Date().toISOString(),
        logs: [makeLog(level, message, referenceId), ...ag.logs].slice(0, 40),
      };
    });

  const createSaleBill = useCallback(
    (input: CreateBillInput): BillRecord => {
      const { subtotal, gstTotal, grandTotal } = calculateBillTotals(input.items);
      const { refillReminderDate, refillCourseLabel } = computeRefillSchedule(
        input.items,
        dataset.tenant.agentSettings.autoReminderDaysBefore,
        REF_TODAY
      );
      const billSeq = dataset.bills.filter((b) => b.type === 'SALE').length + 101;
      const bill: BillRecord = {
        id: `bill-${Date.now()}`,
        billNo: `INV-2027-${String(billSeq).padStart(4, '0')}`,
        type: 'SALE',
        patientName: input.patientName.trim() || 'Walk-in Patient',
        patientPhone: input.patientPhone.replace(/\D/g, '') || '',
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

      setDataset((prev) => {
        const nextInventory = prev.inventory.map((med) => {
          const line = input.items.find((i) => i.medicineId === med.id);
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
            ((bill.patientPhone && l.phone === bill.patientPhone) ||
              l.partyName.toLowerCase() === bill.patientName.toLowerCase())
        );

        const txDebit: LedgerTransaction = {
          id: `tx-${Date.now()}-d`,
          debit: grandTotal,
          credit: 0,
          billRef: bill.billNo,
          date: bill.createdAt,
          mode: bill.paymentMode,
          note: `GST Sale Bill (${input.items.length} item${input.items.length > 1 ? 's' : ''})`,
        };
        const txs: LedgerTransaction[] = [txDebit];
        if (bill.paymentMode !== 'CREDIT') {
          txs.push({
            id: `tx-${Date.now()}-c`,
            debit: 0,
            credit: grandTotal,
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
                ? Number((Number(target.balance) + grandTotal).toFixed(2))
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
              balance: bill.paymentMode === 'CREDIT' ? grandTotal : 0,
              transactions: txs,
            },
            ...nextLedgers,
          ];
        }

        let nextChats = prev.chats;
        if (input.sendToWhatsApp !== false && bill.patientPhone) {
          const summaryMsg: ChatMessage = {
            id: `msg-${Date.now()}-bill`,
            sender: 'BillingAgent',
            text: `✅ *GST Bill ${bill.billNo}*\nPatient: ${bill.patientName} (${bill.paymentMode})\nTotal: ₹${bill.grandTotal.toFixed(2)}${
              bill.refillReminderDate
                ? `\n📅 Refill reminder scheduled: ${bill.refillReminderDate}`
                : ''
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

          const chatIdx = prev.chats.findIndex((c) => c.contactPhone === bill.patientPhone);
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
          `Generated ${bill.billNo} for ${bill.patientName} (₹${grandTotal.toFixed(2)}).${
            refillReminderDate ? ` Refill scheduled ${refillReminderDate}.` : ''
          }`,
          bill.id,
          true
        );
        nextAgents = appendAgentLog(
          nextAgents,
          'StockAgent',
          'SUCCESS',
          `Deducted stock for ${input.items.length} line item(s) from ${bill.billNo}.`,
          bill.id,
          true
        );
        nextAgents = appendAgentLog(
          nextAgents,
          'LedgerAgent',
          'INFO',
          `Posted ${bill.paymentMode} entry ₹${grandTotal.toFixed(2)} for ${bill.patientName}.`,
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
      });

      pushToast({
        title: `Bill ${bill.billNo} created`,
        description: `₹${grandTotal.toFixed(2)} • Stock deducted & ledger updated`,
        tone: 'success',
      });

      return bill;
    },
    [dataset.bills, dataset.tenant.agentSettings.autoReminderDaysBefore, pushToast]
  );

  const downloadBillPdf = useCallback(
    (billId: string, format?: 'A4' | '80mm_thermal') => {
      const bill = dataset.bills.find((b) => b.id === billId);
      if (!bill) return;
      downloadInvoicePdf(bill, dataset.tenant.profile, format || dataset.tenant.profile.printerType);
      pushToast({
        title: `Downloaded ${bill.billNo}.pdf`,
        description: `Format: ${format || dataset.tenant.profile.printerType}`,
        tone: 'info',
      });
    },
    [dataset.bills, dataset.tenant.profile, pushToast]
  );

  const triggerPrintBill = useCallback(
    (billId: string, format?: 'A4' | '80mm_thermal') => {
      const bill = dataset.bills.find((b) => b.id === billId);
      if (!bill) return;
      const chosenFormat = format || dataset.tenant.profile.printerType;
      const job: PrintQueueJob = {
        id: `pj-${Date.now()}`,
        billId: bill.id,
        billNo: bill.billNo,
        patientName: bill.patientName,
        format: chosenFormat,
        status: 'PRINTING',
        createdAt: new Date().toISOString(),
      };
      setDataset((prev) => ({
        ...prev,
        printQueue: [job, ...prev.printQueue].slice(0, 15),
        agents: appendAgentLog(
          prev.agents,
          'BillingAgent',
          'INFO',
          `Queued ${bill.billNo} for ${chosenFormat} printing.`,
          bill.id
        ),
      }));
      downloadInvoicePdf(bill, dataset.tenant.profile, chosenFormat);
      pushToast({
        title: `Sent ${bill.billNo} to Print Queue`,
        description: `${chosenFormat === '80mm_thermal' ? '80mm Thermal' : 'A4 GST'} PDF generated & ready to print`,
        tone: 'success',
      });
    },
    [dataset.bills, dataset.tenant.profile, pushToast]
  );

  const upsertMedicine = useCallback(
    (med: MedicineItem) => {
      setDataset((prev) => {
        const exists = prev.inventory.some((m) => m.id === med.id);
        return {
          ...prev,
          inventory: exists
            ? prev.inventory.map((m) => (m.id === med.id ? med : m))
            : [med, ...prev.inventory],
          agents: appendAgentLog(
            prev.agents,
            'StockAgent',
            'SUCCESS',
            `${exists ? 'Updated' : 'Added'} SKU ${med.name} (Batch ${med.batchNo}, Qty ${med.stockQty}).`,
            med.id,
            true
          ),
        };
      });
      pushToast({
        title: `Saved ${med.name}`,
        description: `Batch ${med.batchNo} synced`,
        tone: 'success',
      });
    },
    [pushToast]
  );

  const adjustStock = useCallback((medicineId: string, delta: number, reason: string) => {
    setDataset((prev) => {
      const target = prev.inventory.find((m) => m.id === medicineId);
      if (!target) return prev;
      return {
        ...prev,
        inventory: prev.inventory.map((m) =>
          m.id === medicineId ? { ...m, stockQty: Math.max(0, Number(m.stockQty) + delta) } : m
        ),
        agents: appendAgentLog(
          prev.agents,
          'StockAgent',
          'INFO',
          `Adjusted ${target.name} by ${delta >= 0 ? `+${delta}` : delta} (${reason}).`,
          medicineId
        ),
      };
    });
  }, []);

  const recordLedgerPayment = useCallback(
    (ledgerId: string, amount: number, mode: LedgerTransaction['mode'], note?: string) => {
      if (amount <= 0) return;
      setDataset((prev) => {
        const party = prev.ledgers.find((l) => l.id === ledgerId);
        if (!party) return prev;
        const tx: LedgerTransaction = {
          id: `tx-pay-${Date.now()}`,
          debit: party.type === 'SUPPLIER' ? amount : 0,
          credit: party.type === 'CUSTOMER' ? amount : 0,
          billRef: `${mode}-${String(Date.now()).slice(-5)}`,
          date: new Date().toISOString(),
          mode,
          note: note || (party.type === 'SUPPLIER' ? 'Supplier payout' : 'Udhari settlement'),
        };
        return {
          ...prev,
          ledgers: prev.ledgers.map((l) =>
            l.id === ledgerId
              ? {
                  ...l,
                  balance: Number((Number(l.balance) - amount).toFixed(2)),
                  transactions: [tx, ...l.transactions],
                }
              : l
          ),
          agents: appendAgentLog(
            prev.agents,
            'LedgerAgent',
            'SUCCESS',
            `Recorded ${mode} payment ₹${amount.toFixed(2)} for ${party.partyName}.`,
            ledgerId,
            true
          ),
        };
      });
      pushToast({
        title: `Payment recorded`,
        description: `₹${amount.toFixed(2)} via ${mode}`,
        tone: 'success',
      });
    },
    [pushToast]
  );

  const addLedgerParty = useCallback(
    (input: {
      partyName: string;
      type: 'SUPPLIER' | 'CUSTOMER';
      phone: string;
      gstin?: string;
      address?: string;
    }) => {
      setDataset((prev) => ({
        ...prev,
        ledgers: [
          {
            id: `led-${Date.now()}`,
            partyName: input.partyName.trim(),
            type: input.type,
            phone: input.phone.replace(/\D/g, ''),
            gstin: input.gstin?.trim() || undefined,
            address: input.address?.trim() || undefined,
            balance: 0,
            transactions: [],
          },
          ...prev.ledgers,
        ],
      }));
      pushToast({ title: `Ledger created for ${input.partyName}`, tone: 'success' });
    },
    [pushToast]
  );

  const confirmPendingTask = useCallback(
    (taskId: string) => {
      const task = dataset.pendingConfirmations.find((t) => t.id === taskId);
      if (!task || task.status !== 'PENDING') return;
      const actorRole = dataset.tenant.profile.ownerName ? 'OWNER' : 'AUTHORIZED_STAFF';

      if (task.actionType === 'PURCHASE_UPDATE') {
        const payload = task.parsedPayload as ParsedPurchasePayload;
        const now = new Date().toISOString();

        setDataset((prev) => {
          const nextInventory = [...prev.inventory];
          let supplierLedgerId = '';

          const supIdx = prev.ledgers.findIndex(
            (l) =>
              l.type === 'SUPPLIER' &&
              l.partyName.toLowerCase().includes(payload.supplierName.split(' ')[0].toLowerCase())
          );

          const nextLedgers = [...prev.ledgers];
          const tx: LedgerTransaction = {
            id: `tx-pur-${Date.now()}`,
            debit: 0,
            credit: payload.grandTotal,
            billRef: payload.invoiceNo,
            date: now,
            mode: 'CREDIT',
            note: `Auto-posted via WhatsApp OCR (${task.id})`,
          };

          if (supIdx >= 0) {
            supplierLedgerId = nextLedgers[supIdx].id;
            nextLedgers[supIdx] = {
              ...nextLedgers[supIdx],
              balance: Number((Number(nextLedgers[supIdx].balance) + payload.grandTotal).toFixed(2)),
              transactions: [tx, ...nextLedgers[supIdx].transactions],
            };
          } else {
            supplierLedgerId = `led-sup-${Date.now()}`;
            nextLedgers.unshift({
              id: supplierLedgerId,
              partyName: payload.supplierName,
              type: 'SUPPLIER',
              phone: payload.supplierPhone || '',
              gstin: payload.supplierGstin,
              balance: payload.grandTotal,
              transactions: [tx],
            });
          }

          payload.items.forEach((pItem) => {
            const idx = matchMedicineIndex(nextInventory, pItem);
            if (idx >= 0) {
              nextInventory[idx] = {
                ...nextInventory[idx],
                batchNo: pItem.batchNo,
                expiryDate: pItem.expiryDate,
                mrp: pItem.mrp,
                purchaseRate: pItem.purchaseRate,
                stockQty: Number(nextInventory[idx].stockQty) + Number(pItem.qty),
              };
            } else {
              nextInventory.unshift({
                id: `med-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
                name: pItem.name,
                salt: pItem.salt || 'Generic Formulation',
                batchNo: pItem.batchNo,
                expiryDate: pItem.expiryDate,
                hsnCode: pItem.hsnCode,
                mrp: pItem.mrp,
                purchaseRate: pItem.purchaseRate,
                sellingRate: Number((pItem.mrp * 0.92).toFixed(2)),
                gstPercent: normalizeGstPercent(pItem.gstPercent),
                stockQty: Number(pItem.qty),
                reorderLevel: 20,
                supplierId: supplierLedgerId,
              });
            }
          });

          const purchaseBill: BillRecord = {
            id: `bill-pur-${Date.now()}`,
            billNo: payload.invoiceNo,
            type: 'PURCHASE',
            patientName: payload.supplierName,
            patientPhone: payload.supplierPhone || '',
            items: payload.items.map((it) => ({
              medicineId: it.medicineId || it.name,
              name: it.name,
              batchNo: it.batchNo,
              expiry: it.expiryDate,
              hsnCode: it.hsnCode,
              qty: it.qty,
              mrp: it.mrp,
              rate: it.purchaseRate,
              gstPercent: normalizeGstPercent(it.gstPercent),
              amount: it.amount,
              gstAmount: Number(((it.amount * it.gstPercent) / 100).toFixed(2)),
            })),
            subtotal: payload.subtotal,
            gstTotal: payload.gstTotal,
            grandTotal: payload.grandTotal,
            paymentMode: 'CREDIT',
            createdByAgent: 'WhatsAppAgent',
            createdAt: now,
          };

          const nextPending = prev.pendingConfirmations.map((p) =>
            p.id === taskId
              ? { ...p, status: 'CONFIRMED' as const, resolvedAt: now, resolvedBy: actorRole }
              : p
          );

          const ackMsg: ChatMessage = {
            id: `msg-ack-${Date.now()}`,
            sender: 'WhatsAppAgent',
            text: `✅ *Confirmed & Updated!*\n• *StockAgent:* Added ${payload.items.length} batch(es) to inventory\n• *LedgerAgent:* Credited ₹${payload.grandTotal.toFixed(2)} to *${payload.supplierName}*\n• *Invoice Ref:* ${payload.invoiceNo}`,
            mediaType: 'text',
            direction: 'outbound',
            status: 'read',
            timestamp: now,
            isAiGenerated: true,
            agentName: 'WhatsAppAgent',
          };

          const nextChats = prev.chats.map((c) =>
            c.contactPhone === task.requestedByPhone
              ? {
                  ...c,
                  lastMessage: `✅ Purchase ${payload.invoiceNo} updated`,
                  lastTimestamp: now,
                  messages: [...c.messages, ackMsg],
                }
              : c
          );

          let nextAgents = appendAgentLog(
            prev.agents,
            'StockAgent',
            'SUCCESS',
            `Restocked ${payload.items.length} items from confirmed OCR bill ${payload.invoiceNo}.`,
            taskId,
            true
          );
          nextAgents = appendAgentLog(
            nextAgents,
            'LedgerAgent',
            'SUCCESS',
            `Credited ₹${payload.grandTotal.toFixed(2)} to ${payload.supplierName} (${payload.invoiceNo}).`,
            taskId,
            true
          );
          nextAgents = appendAgentLog(
            nextAgents,
            'SupervisorAgent',
            'INFO',
            `Closed confirmation task ${taskId} after approval.`,
            taskId,
            true
          );

          return {
            ...prev,
            inventory: nextInventory,
            ledgers: nextLedgers,
            bills: [purchaseBill, ...prev.bills],
            pendingConfirmations: nextPending,
            chats: nextChats,
            agents: nextAgents,
          };
        });

        pushToast({
          title: `Purchase confirmed (${payload.invoiceNo})`,
          description: `StockAgent & LedgerAgent updated ₹${payload.grandTotal.toFixed(2)}`,
          tone: 'success',
        });
      } else if (task.actionType === 'BILL_CREATE') {
        const payload = task.parsedPayload as ParsedBillPayload;
        const resolvedItems: BillLineItem[] = payload.items
          .map((it) => {
            const med = dataset.inventory.find((m) => m.id === it.medicineId);
            if (!med) return null;
            const amount = Number((med.sellingRate * it.qty).toFixed(2));
            const gstAmount = Number(((amount * med.gstPercent) / 100).toFixed(2));
            return {
              medicineId: med.id,
              name: med.name,
              batchNo: med.batchNo,
              expiry: med.expiryDate,
              hsnCode: med.hsnCode,
              qty: it.qty,
              mrp: med.mrp,
              rate: med.sellingRate,
              gstPercent: med.gstPercent,
              amount,
              gstAmount,
              isChronic: it.isChronic || med.isChronic,
              courseDays: it.courseDays || med.defaultCourseDays,
            } as BillLineItem;
          })
          .filter((x): x is BillLineItem => Boolean(x));

        if (resolvedItems.length > 0) {
          createSaleBill({
            patientName: payload.patientName,
            patientPhone: payload.patientPhone,
            doctorName: payload.doctorName,
            paymentMode: payload.paymentMode,
            items: resolvedItems,
            createdByAgent: 'WhatsAppAgent',
            refillCourseLabel: payload.refillCourseLabel,
            sendToWhatsApp: true,
          });
        }

        const now = new Date().toISOString();
        setDataset((prev) => ({
          ...prev,
          pendingConfirmations: prev.pendingConfirmations.map((p) =>
            p.id === taskId
              ? { ...p, status: 'CONFIRMED', resolvedAt: now, resolvedBy: actorRole }
              : p
          ),
        }));
      }
    },
    [
      createSaleBill,
      dataset.inventory,
      dataset.pendingConfirmations,
      dataset.tenant.profile.ownerName,
      pushToast,
    ]
  );

  const rejectPendingTask = useCallback(
    (taskId: string) => {
      const now = new Date().toISOString();
      const actorRole = dataset.tenant.profile.ownerName ? 'OWNER' : 'AUTHORIZED_STAFF';
      setDataset((prev) => {
        const task = prev.pendingConfirmations.find((p) => p.id === taskId);
        if (!task) return prev;
        return {
          ...prev,
          pendingConfirmations: prev.pendingConfirmations.map((p) =>
            p.id === taskId
              ? { ...p, status: 'REJECTED', resolvedAt: now, resolvedBy: actorRole }
              : p
          ),
          chats: prev.chats.map((c) =>
            c.contactPhone === task.requestedByPhone
              ? {
                  ...c,
                  messages: [
                    ...c.messages,
                    {
                      id: `msg-rej-${Date.now()}`,
                      sender: 'SupervisorAgent',
                      text: `❌ Task *${taskId}* was rejected. No changes were written to stock or ledger.`,
                      mediaType: 'text',
                      direction: 'outbound',
                      status: 'read',
                      timestamp: now,
                      isAiGenerated: true,
                      agentName: 'SupervisorAgent',
                    },
                  ],
                }
              : c
          ),
          agents: appendAgentLog(
            prev.agents,
            'SupervisorAgent',
            'WARNING',
            `Rejected pending AI task ${taskId}. Database unchanged.`,
            taskId
          ),
        };
      });
      pushToast({ title: `Task ${taskId} rejected`, tone: 'warning' });
    },
    [dataset.tenant.profile.ownerName, pushToast]
  );

  const toggleAgentStatus = useCallback((agentId: string) => {
    setDataset((prev) => ({
      ...prev,
      agents: prev.agents.map((ag) => {
        if (ag.id !== agentId) return ag;
        const nextStatus: AgentStatus = ag.status === 'ACTIVE' ? 'IDLE' : 'ACTIVE';
        return {
          ...ag,
          status: nextStatus,
          logs: [makeLog('INFO', `Agent status switched to ${nextStatus}.`), ...ag.logs],
        };
      }),
    }));
  }, []);

  const hireNewAgent = useCallback(
    (input: {
      name: string;
      displayTitle: string;
      description: string;
      capabilities: string[];
      model: string;
    }) => {
      const hired = createDynamicAgent(input);
      setDataset((prev) => ({
        ...prev,
        agents: [
          ...prev.agents.map((ag) =>
            ag.name === 'SupervisorAgent'
              ? {
                  ...ag,
                  tasksCompleted: ag.tasksCompleted + 1,
                  logs: [
                    makeLog(
                      'SUCCESS',
                      `Hired new sub-agent ${hired.name} (${hired.model}) into active pool.`,
                      hired.id
                    ),
                    ...ag.logs,
                  ],
                }
              : ag
          ),
          hired,
        ],
        tenant: {
          ...prev.tenant,
          agentSettings: {
            ...prev.tenant.agentSettings,
            activeAgents: [...prev.tenant.agentSettings.activeAgents, hired.id],
          },
        },
      }));
      pushToast({
        title: `Hired ${hired.name}`,
        description: `Configured under SupervisorAgent`,
        tone: 'success',
      });
    },
    [pushToast]
  );

  const removeDynamicAgent = useCallback(
    (agentId: string) => {
      setDataset((prev) => ({
        ...prev,
        agents: prev.agents.filter((a) => a.id !== agentId || !a.isDynamic),
      }));
      pushToast({ title: 'Dynamic sub-agent removed', tone: 'info' });
    },
    [pushToast]
  );

  const runRefillReminderSweep = useCallback(() => {
    const dueBills = dataset.bills.filter(
      (b) =>
        b.type === 'SALE' &&
        b.refillReminderDate &&
        !b.refillReminderSent &&
        daysUntilDate(b.refillReminderDate, REF_TODAY) <= 2
    );

    if (dueBills.length === 0) {
      pushToast({
        title: 'All refill reminders already sent',
        description: 'No patients due within the next 2 days',
        tone: 'info',
      });
      return 0;
    }

    const now = new Date().toISOString();
    setDataset((prev) => {
      const nextChats = [...prev.chats];
      const nextBills = prev.bills.map((bill) => {
        const hit = dueBills.find((d) => d.id === bill.id);
        if (!hit) return bill;

        const daysLeft = Math.max(0, daysUntilDate(bill.refillReminderDate!, REF_TODAY));
        const text = buildRefillReminderText(bill, prev.tenant.profile.storeName, daysLeft);
        const msg: ChatMessage = {
          id: `msg-rem-${bill.id}-${Date.now()}`,
          sender: 'WhatsAppAgent',
          text,
          mediaType: 'text',
          direction: 'outbound',
          status: 'delivered',
          timestamp: now,
          isAiGenerated: true,
          agentName: 'WhatsAppAgent',
          interactiveButtons: [
            {
              id: `rf-${bill.id}`,
              label: 'Confirm Refill Order',
              action: 'REFILL_REPLY',
              targetId: bill.id,
            },
          ],
        };

        const cIdx = nextChats.findIndex((c) => c.contactPhone === bill.patientPhone);
        if (cIdx >= 0) {
          nextChats[cIdx] = {
            ...nextChats[cIdx],
            lastMessage: '🔔 Refill reminder sent automatically',
            lastTimestamp: now,
            messages: [...nextChats[cIdx].messages, msg],
          };
        } else if (bill.patientPhone) {
          nextChats.unshift({
            contactPhone: bill.patientPhone,
            contactName: bill.patientName,
            lastMessage: '🔔 Refill reminder sent automatically',
            lastTimestamp: now,
            unreadCount: 0,
            isPatient: true,
            isAllowedStaff: false,
            aiPaused: false,
            messages: [msg],
          });
        }
        return { ...bill, refillReminderSent: true };
      });

      const nextAgents = appendAgentLog(
        prev.agents,
        'WhatsAppAgent',
        'SUCCESS',
        `Daily Refill Sweep: Dispatched ${dueBills.length} polite WhatsApp reminder(s).`,
        undefined,
        true
      );

      return { ...prev, bills: nextBills, chats: nextChats, agents: nextAgents };
    });

    pushToast({
      title: `Sent ${dueBills.length} refill reminder${dueBills.length > 1 ? 's' : ''}`,
      description: 'Patients notified on WhatsApp (Workflow C)',
      tone: 'success',
    });
    return dueBills.length;
  }, [dataset.bills, pushToast]);

  const sendChatMessage = useCallback(
    (contactPhone: string, text: string, asInbound = false) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const now = new Date().toISOString();

      const chat = dataset.chats.find((c) => c.contactPhone === contactPhone);
      const isAllowed = dataset.tenant.allowedWhatsAppNumbers.some(
        (n) => n.phone === contactPhone && n.active
      );

      const newMsg: ChatMessage = {
        id: `msg-${Date.now()}`,
        sender: asInbound ? contactPhone : 'Store Operator',
        text: trimmed,
        mediaType: 'text',
        direction: asInbound ? 'inbound' : 'outbound',
        status: asInbound ? 'read' : 'sent',
        timestamp: now,
      };

      setDataset((prev) => ({
        ...prev,
        chats: prev.chats.map((c) =>
          c.contactPhone === contactPhone
            ? {
                ...c,
                lastMessage: trimmed,
                lastTimestamp: now,
                messages: [...c.messages, newMsg],
              }
            : c
        ),
      }));

      if (
        asInbound &&
        isAllowed &&
        chat &&
        !chat.aiPaused &&
        dataset.tenant.agentSettings.autoReplyEnabled
      ) {
        const parsed = parseBillingMessage(trimmed, dataset.inventory);
        if (parsed) {
          const resolvedItems: BillLineItem[] = parsed.items
            .map((it) => {
              const med = dataset.inventory.find((m) => m.id === it.medicineId);
              if (!med) return null;
              const amount = Number((med.sellingRate * it.qty).toFixed(2));
              const gstAmount = Number(((amount * med.gstPercent) / 100).toFixed(2));
              return {
                medicineId: med.id,
                name: med.name,
                batchNo: med.batchNo,
                expiry: med.expiryDate,
                hsnCode: med.hsnCode,
                qty: it.qty,
                mrp: med.mrp,
                rate: med.sellingRate,
                gstPercent: med.gstPercent,
                amount,
                gstAmount,
                isChronic: it.isChronic || med.isChronic,
                courseDays: it.courseDays || med.defaultCourseDays,
              } as BillLineItem;
            })
            .filter((x): x is BillLineItem => Boolean(x));

          if (resolvedItems.length > 0) {
            window.setTimeout(() => {
              createSaleBill({
                patientName: parsed.patientName,
                patientPhone: parsed.patientPhone,
                paymentMode: parsed.paymentMode,
                items: resolvedItems,
                createdByAgent: 'WhatsAppAgent',
                refillCourseLabel: parsed.refillCourseLabel,
                sendToWhatsApp: true,
              });
            }, 350);
          }
        }
      }
    },
    [createSaleBill, dataset.chats, dataset.inventory, dataset.tenant]
  );

  const toggleChatAiPaused = useCallback((contactPhone: string) => {
    setDataset((prev) => ({
      ...prev,
      chats: prev.chats.map((c) =>
        c.contactPhone === contactPhone ? { ...c, aiPaused: !c.aiPaused } : c
      ),
    }));
  }, []);

  const markChatRead = useCallback((contactPhone: string) => {
    setDataset((prev) => ({
      ...prev,
      chats: prev.chats.map((c) =>
        c.contactPhone === contactPhone ? { ...c, unreadCount: 0 } : c
      ),
    }));
  }, []);

  const simulatePurchasePhotoWorkflow = useCallback(() => {
    const now = new Date().toISOString();
    const taskId = `TASK-PUR-${String(Date.now()).slice(-3)}`;
    const allowedEntry = dataset.tenant.allowedWhatsAppNumbers.find((n) => n.active);
    const staffChat = dataset.chats.find((c) => c.isAllowedStaff);
    const requesterPhone = allowedEntry?.phone || staffChat?.contactPhone || '';
    const requesterName =
      allowedEntry?.name ||
      staffChat?.contactName ||
      dataset.tenant.profile.ownerName ||
      'Authorized Staff';

    const payload: ParsedPurchasePayload = {
      supplierName: 'Apollo Pharma Distributors Pvt Ltd',
      supplierGstin: '07AABCA4821D1Z5',
      supplierPhone: '',
      invoiceNo: `AP/2027/${String(Date.now()).slice(-4)}`,
      invoiceDate: '2027-01-01',
      sourceImageUrl: samplePurchaseBillImg,
      confidence: 96,
      items: [
        {
          medicineId: 'med-dolo-650',
          name: 'Dolo 650 mg Tablet',
          batchNo: 'DL27001',
          expiryDate: '2028-06-30',
          hsnCode: '30049099',
          qty: 50,
          mrp: 30.5,
          purchaseRate: 22.0,
          gstPercent: 12,
          amount: 1100.0,
        },
        {
          medicineId: 'med-pand',
          name: 'Pan-D Capsule',
          batchNo: 'PD27012',
          expiryDate: '2028-04-30',
          hsnCode: '30049099',
          qty: 20,
          mrp: 185.0,
          purchaseRate: 110.0,
          gstPercent: 12,
          amount: 2200.0,
        },
      ],
      subtotal: 3300.0,
      gstTotal: 396.0,
      grandTotal: 3696.0,
    };

    const task: PendingConfirmation = {
      id: taskId,
      requestedByPhone: requesterPhone,
      requestedByName: requesterName,
      agentName: 'WhatsAppAgent',
      actionType: 'PURCHASE_UPDATE',
      parsedPayload: payload,
      summaryText: `Simulated OCR Purchase Bill ${payload.invoiceNo} from ${payload.supplierName} (₹${payload.grandTotal.toFixed(2)}). Awaiting confirmation.`,
      status: 'PENDING',
      confidenceScore: 96,
      createdAt: now,
    };

    const inboundMsg: ChatMessage = {
      id: `msg-sim-img-${Date.now()}`,
      sender: requesterPhone || 'OWNER',
      text: 'ye purchase bill hai, ledger aur stock update karo',
      mediaUrl: samplePurchaseBillImg,
      mediaCaption: 'ye purchase bill hai, ledger aur stock update karo',
      mediaType: 'image',
      direction: 'inbound',
      status: 'read',
      timestamp: now,
    };

    const aiReply: ChatMessage = {
      id: `msg-sim-ai-${Date.now()}`,
      sender: 'WhatsAppAgent',
      text: buildPurchaseConfirmationText(payload),
      mediaType: 'text',
      direction: 'outbound',
      status: 'read',
      timestamp: now,
      isAiGenerated: true,
      agentName: 'WhatsAppAgent',
      linkedTaskId: taskId,
      interactiveButtons: [
        {
          id: `btn-c-${taskId}`,
          label: 'Yes, Update Stock & Ledger',
          action: 'CONFIRM_TASK',
          targetId: taskId,
        },
        { id: `btn-r-${taskId}`, label: 'Reject', action: 'REJECT_TASK', targetId: taskId },
      ],
    };

    setDataset((prev) => ({
      ...prev,
      pendingConfirmations: [task, ...prev.pendingConfirmations],
      chats: prev.chats.map((c) =>
        c.contactPhone === requesterPhone
          ? {
              ...c,
              lastMessage: `⏳ Confirm purchase ${payload.invoiceNo}`,
              lastTimestamp: now,
              unreadCount: c.unreadCount + 1,
              messages: [...c.messages, inboundMsg, aiReply],
            }
          : c
      ),
      agents: appendAgentLog(
        prev.agents,
        'WhatsAppAgent',
        'SUCCESS',
        `OCR scan complete for ${payload.invoiceNo} (96% confidence). Awaiting confirmation.`,
        taskId,
        true
      ),
    }));

    pushToast({
      title: 'Purchase Bill OCR received (Workflow A)',
      description: `Confirm ${taskId} in WhatsApp or AI Hub to update DB`,
      tone: 'info',
    });
  }, [
    dataset.chats,
    dataset.tenant.allowedWhatsAppNumbers,
    dataset.tenant.profile.ownerName,
    pushToast,
  ]);

  const simulateVoiceNoteBillingWorkflow = useCallback(
    (customText?: string) => {
      const sample =
        customText || 'Patient Rajesh, Dolo 650 10 qty, Amlodipine 15 qty (15 din BP ki dawai)';
      const targetChat = dataset.chats.find((c) => c.isAllowedStaff) || dataset.chats[0];
      if (!targetChat) return;
      sendChatMessage(targetChat.contactPhone, sample, true);
      pushToast({
        title: 'Voice Note processed (Workflow B)',
        description: 'WhatsAppAgent parsed items & triggered BillingAgent PDF',
        tone: 'success',
      });
    },
    [dataset.chats, pushToast, sendChatMessage]
  );

  const updateTenant = useCallback((updater: (prev: MedicalTenant) => MedicalTenant) => {
    setDataset((prev) => ({
      ...prev,
      tenant: updater(prev.tenant),
    }));
  }, []);

  const addAllowedNumber = useCallback(
    (entry: AllowedWhatsAppNumber) => {
      setDataset((prev) => ({
        ...prev,
        tenant: {
          ...prev.tenant,
          allowedWhatsAppNumbers: [
            ...prev.tenant.allowedWhatsAppNumbers.filter((n) => n.phone !== entry.phone),
            entry,
          ],
        },
      }));
      pushToast({
        title: `Authorized +${entry.phone}`,
        description: `${entry.name} (${entry.role})`,
        tone: 'success',
      });
    },
    [pushToast]
  );

  const removeAllowedNumber = useCallback((phone: string) => {
    setDataset((prev) => ({
      ...prev,
      tenant: {
        ...prev.tenant,
        allowedWhatsAppNumbers: prev.tenant.allowedWhatsAppNumbers.filter(
          (n) => n.phone !== phone
        ),
      },
    }));
  }, []);

  const resetDemoData = useCallback(() => {
    const fresh = createInitialDemoDataset(medicalId);
    setDataset(fresh);
    localStorage.setItem(`${STORAGE_PREFIX}${medicalId}`, JSON.stringify(fresh));
    pushToast({ title: `${medicalId} reset to defaults`, tone: 'info' });
  }, [medicalId, pushToast]);

  return (
    <ERPContext.Provider
      value={{
        medicalId,
        dataset,
        firestoreSynced,
        toasts,
        dismissToast,
        pushToast,
        createSaleBill,
        triggerPrintBill,
        downloadBillPdf,
        upsertMedicine,
        adjustStock,
        recordLedgerPayment,
        addLedgerParty,
        confirmPendingTask,
        rejectPendingTask,
        toggleAgentStatus,
        hireNewAgent,
        removeDynamicAgent,
        runRefillReminderSweep,
        sendChatMessage,
        toggleChatAiPaused,
        markChatRead,
        simulatePurchasePhotoWorkflow,
        simulateVoiceNoteBillingWorkflow,
        updateTenant,
        addAllowedNumber,
        removeAllowedNumber,
        resetDemoData,
      }}
    >
      {children}
    </ERPContext.Provider>
  );
};

export function useERP() {
  const ctx = useContext(ERPContext);
  if (!ctx) throw new Error('useERP must be used within ERPProvider');
  return ctx;
}
