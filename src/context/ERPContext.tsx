import React, {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useCallback,
} from 'react';
import { doc, setDoc } from 'firebase/firestore';
import samplePurchaseBillImg from '../assets/sample-purchase-bill.jpg';
import {
  createInitialDemoDataset,
  DEMO_MEDICAL_ID,
  type TenantDataset,
} from '../data/mockData';
import {
  buildPurchaseConfirmationText,
  buildRefillReminderText,
  createDynamicAgent,
  daysUntilDate,
  makeLog,
  parseBillingMessage,
  REF_TODAY,
} from '../services/agentOrchestrator';
import { downloadInvoicePdf } from '../services/pdfGenerator';
import { db, isFirebaseConfigured } from '../lib/firebase';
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
} from '../types/erp';
import {
  STORAGE_PREFIX,
  type CreateBillInput,
  normalizePhone,
  normalizeAllowedList,
  applyAllowedRoleToChats,
  normalizeGstPercent,
  matchMedicineIndex,
  appendAgentLog,
  buildSaleBillRecord,
  applySaleBillToDataset,
} from './erpHelpers';
import {
  buildTenantSyncPayload,
  subscribeTenantFirestore,
  writeTenantToFirestore,
  type TenantSyncRefs,
} from './erpFirestoreSync';

export interface ToastNotice {
  id: string;
  title: string;
  description?: string;
  tone: 'success' | 'info' | 'warning' | 'error';
}

interface ERPContextValue {
  medicalId: string;
  dataset: TenantDataset;
  firestoreSynced: boolean;
  toasts: ToastNotice[];
  dismissToast: (id: string) => void;
  pushToast: (toast: Omit<ToastNotice, 'id'>) => void;

  createSaleBill: (input: CreateBillInput) => BillRecord;
  triggerPrintBill: (billId: string, format?: 'A4' | '80mm_thermal') => void;
  downloadBillPdf: (billId: string, format?: 'A4' | '80mm_thermal') => void;

  upsertMedicine: (med: MedicineItem) => void;
  adjustStock: (medicineId: string, delta: number, reason: string) => void;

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

  sendChatMessage: (contactPhone: string, text: string, asInbound?: boolean) => void;
  toggleChatAiPaused: (contactPhone: string) => void;
  markChatRead: (contactPhone: string) => void;
  simulatePurchasePhotoWorkflow: () => void;
  simulateVoiceNoteBillingWorkflow: (customText?: string) => void;

  updateTenant: (updater: (prev: MedicalTenant) => MedicalTenant) => void;
  addAllowedNumber: (entry: AllowedWhatsAppNumber) => void;
  removeAllowedNumber: (phone: string) => void;
  resetDemoData: () => void;
}

const ERPContext = createContext<ERPContextValue | null>(null);

function loadDataset(medicalId: string): TenantDataset {
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${medicalId}`);
    if (raw) {
      const parsed = JSON.parse(raw) as TenantDataset;
      const normalizedAllowed = normalizeAllowedList(parsed.tenant?.allowedWhatsAppNumbers);
      return {
        ...parsed,
        tenant: {
          ...parsed.tenant,
          allowedWhatsAppNumbers: normalizedAllowed,
        },
        chats: applyAllowedRoleToChats(parsed.chats || [], normalizedAllowed),
      };
    }
  } catch {
    // Fallback to initial seed data
  }
  return createInitialDemoDataset(medicalId);
}

export const ERPProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const medicalId = (import.meta.env.VITE_DEFAULT_MEDICAL_ID || DEMO_MEDICAL_ID).trim();
  const [dataset, setDataset] = useState<TenantDataset>(() => loadDataset(medicalId));
  const [firestoreSynced, setFirestoreSynced] = useState(false);
  const [toasts, setToasts] = useState<ToastNotice[]>([]);

  const toastTimersRef = useRef(new Map<string, number>());
  const skipNextMirrorRef = useRef(false);
  const lastSyncedTenantKeyRef = useRef('');
  const pendingTenantWriteUntilRef = useRef(0);
  const datasetRef = useRef(dataset);
  datasetRef.current = dataset;

  const syncRefs = useRef<TenantSyncRefs>({
    skipNextMirrorRef,
    lastSyncedTenantKeyRef,
    pendingTenantWriteUntilRef,
    datasetRef,
  }).current;

  useEffect(() => {
    try {
      localStorage.setItem(`${STORAGE_PREFIX}${medicalId}`, JSON.stringify(dataset));
    } catch {
      // Storage quota exceeded
    }
  }, [dataset, medicalId]);

  const tenantSyncPayload = buildTenantSyncPayload(dataset.tenant);
  const tenantSyncKey = JSON.stringify(tenantSyncPayload);

  const syncTenantToFirestore = useCallback(
    (nextTenant: MedicalTenant) => {
      if (!isFirebaseConfigured || !db) return;
      writeTenantToFirestore(db, medicalId, nextTenant, syncRefs, 6000);
    },
    [medicalId, syncRefs]
  );

  useEffect(() => {
    if (!isFirebaseConfigured || !db) return;

    if (skipNextMirrorRef.current) {
      skipNextMirrorRef.current = false;
      lastSyncedTenantKeyRef.current = tenantSyncKey;
      return;
    }

    if (lastSyncedTenantKeyRef.current === tenantSyncKey) return;
    lastSyncedTenantKeyRef.current = tenantSyncKey;
    pendingTenantWriteUntilRef.current = Date.now() + 6000;

    setDoc(
      doc(db, 'medicals', medicalId),
      {
        medicalId,
        ...tenantSyncPayload,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    ).catch(() => {
      // Rules/auth may block unauthenticated client writes until signed in
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantSyncKey, medicalId]);

  useEffect(() => {
    if (!isFirebaseConfigured || !db) {
      setFirestoreSynced(false);
      return;
    }
    return subscribeTenantFirestore({
      firestoreDb: db,
      medicalId,
      refs: syncRefs,
      setDataset,
      setFirestoreSynced,
    });
  }, [medicalId, syncRefs]);

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      timers.forEach((timerId: number) => window.clearTimeout(timerId));
      timers.clear();
    };
  }, []);

  const dismissToast = useCallback((id: string) => {
    const existing = toastTimersRef.current.get(id);
    if (existing !== undefined) {
      window.clearTimeout(existing);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback((toast: Omit<ToastNotice, 'id'>) => {
    const id = `toast-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`;
    setToasts((prev) => [...prev.slice(-3), { ...toast, id }]);
    const timer = window.setTimeout(() => {
      toastTimersRef.current.delete(id);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4200);
    toastTimersRef.current.set(id, timer);
  }, []);

  const createSaleBill = useCallback(
    (input: CreateBillInput): BillRecord => {
      const current = datasetRef.current;
      const bill = buildSaleBillRecord(
        input,
        current.bills,
        current.tenant.agentSettings.autoReminderDaysBefore
      );
      const sendToWhatsApp = input.sendToWhatsApp !== false;

      setDataset((prev) => applySaleBillToDataset(prev, bill, sendToWhatsApp));

      pushToast({
        title: `Bill ${bill.billNo} created`,
        description: `₹${bill.grandTotal.toFixed(2)} • Stock deducted & ledger updated`,
        tone: 'success',
      });

      return bill;
    },
    [pushToast]
  );

  const downloadBillPdf = useCallback(
    (billId: string, format?: 'A4' | '80mm_thermal') => {
      const bill = datasetRef.current.bills.find((b) => b.id === billId);
      if (!bill) return;
      const tenant = datasetRef.current.tenant;
      const profile = tenant.profile;
      downloadInvoicePdf(bill, profile, format || profile.printerType, tenant.invoiceTemplate);
      pushToast({
        title: `Downloaded ${bill.billNo}.pdf`,
        description: `Format: ${format || profile.printerType}`,
        tone: 'info',
      });
    },
    [pushToast]
  );

  const triggerPrintBill = useCallback(
    (billId: string, format?: 'A4' | '80mm_thermal') => {
      const bill = datasetRef.current.bills.find((b) => b.id === billId);
      if (!bill) return;
      const tenant = datasetRef.current.tenant;
      const profile = tenant.profile;
      const chosenFormat = format || profile.printerType;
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
      downloadInvoicePdf(bill, profile, chosenFormat, tenant.invoiceTemplate);
      pushToast({
        title: `Sent ${bill.billNo} to Print Queue`,
        description: `${chosenFormat === '80mm_thermal' ? '80mm Thermal' : 'A4 GST'} PDF generated & ready to print`,
        tone: 'success',
      });
    },
    [pushToast]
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
            phone: normalizePhone(input.phone),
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
      const current = datasetRef.current;
      const task = current.pendingConfirmations.find((t) => t.id === taskId);
      if (!task || task.status !== 'PENDING') return;
      const actorRole = current.tenant.profile.ownerName ? 'OWNER' : 'AUTHORIZED_STAFF';
      const now = new Date().toISOString();

      if (task.actionType === 'PURCHASE_UPDATE') {
        const payload = task.parsedPayload as ParsedPurchasePayload;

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
              phone: normalizePhone(payload.supplierPhone || ''),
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
            patientPhone: normalizePhone(payload.supplierPhone || ''),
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
            normalizePhone(c.contactPhone) === normalizePhone(task.requestedByPhone)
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
        setDataset((prev) => {
          const resolvedItems: BillLineItem[] = payload.items
            .map((it) => {
              const med = prev.inventory.find((m) => m.id === it.medicineId);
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

          const withConfirmed = {
            ...prev,
            pendingConfirmations: prev.pendingConfirmations.map((p) =>
              p.id === taskId
                ? { ...p, status: 'CONFIRMED' as const, resolvedAt: now, resolvedBy: actorRole }
                : p
            ),
          };

          if (resolvedItems.length === 0) return withConfirmed;

          const bill = buildSaleBillRecord(
            {
              patientName: payload.patientName,
              patientPhone: payload.patientPhone,
              doctorName: payload.doctorName,
              paymentMode: payload.paymentMode,
              items: resolvedItems,
              createdByAgent: 'WhatsAppAgent',
              refillCourseLabel: payload.refillCourseLabel,
              sendToWhatsApp: true,
            },
            withConfirmed.bills,
            withConfirmed.tenant.agentSettings.autoReminderDaysBefore
          );
          return applySaleBillToDataset(withConfirmed, bill, true);
        });
      }
    },
    [pushToast]
  );

  const rejectPendingTask = useCallback(
    (taskId: string) => {
      const now = new Date().toISOString();
      const actorRole = datasetRef.current.tenant.profile.ownerName ? 'OWNER' : 'AUTHORIZED_STAFF';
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
            normalizePhone(c.contactPhone) === normalizePhone(task.requestedByPhone)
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
    [pushToast]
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
    const dueBills = datasetRef.current.bills.filter(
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

        const cIdx = nextChats.findIndex(
          (c) => normalizePhone(c.contactPhone) === normalizePhone(bill.patientPhone)
        );
        if (cIdx >= 0) {
          nextChats[cIdx] = {
            ...nextChats[cIdx],
            lastMessage: '🔔 Refill reminder sent automatically',
            lastTimestamp: now,
            messages: [...nextChats[cIdx].messages, msg],
          };
        } else if (bill.patientPhone) {
          nextChats.unshift({
            contactPhone: normalizePhone(bill.patientPhone),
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
  }, [pushToast]);

  const sendChatMessage = useCallback(
    (contactPhone: string, text: string, asInbound = false) => {
      const trimmed = text.trim();
      if (!trimmed) return;
      const now = new Date().toISOString();
      const normalizedPhone = normalizePhone(contactPhone);
      const current = datasetRef.current;

      const chat = current.chats.find(
        (c) => normalizePhone(c.contactPhone) === normalizedPhone
      );
      const isAllowed = current.tenant.allowedWhatsAppNumbers.some(
        (n) => normalizePhone(n.phone) === normalizedPhone && n.active !== false
      );

      const newMsg: ChatMessage = {
        id: `msg-${Date.now()}`,
        sender: asInbound ? normalizedPhone : 'Store Operator',
        text: trimmed,
        mediaType: 'text',
        direction: asInbound ? 'inbound' : 'outbound',
        status: asInbound ? 'read' : 'sent',
        timestamp: now,
      };

      setDataset((prev) => ({
        ...prev,
        chats: prev.chats.map((c) =>
          normalizePhone(c.contactPhone) === normalizedPhone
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
        current.tenant.agentSettings.autoReplyEnabled
      ) {
        const parsed = parseBillingMessage(trimmed, current.inventory);
        if (parsed) {
          const resolvedItems: BillLineItem[] = parsed.items
            .map((it) => {
              const med = current.inventory.find((m) => m.id === it.medicineId);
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
    [createSaleBill]
  );

  const toggleChatAiPaused = useCallback((contactPhone: string) => {
    const target = normalizePhone(contactPhone);
    setDataset((prev) => ({
      ...prev,
      chats: prev.chats.map((c) =>
        normalizePhone(c.contactPhone) === target ? { ...c, aiPaused: !c.aiPaused } : c
      ),
    }));
  }, []);

  const markChatRead = useCallback((contactPhone: string) => {
    const target = normalizePhone(contactPhone);
    setDataset((prev) => ({
      ...prev,
      chats: prev.chats.map((c) =>
        normalizePhone(c.contactPhone) === target ? { ...c, unreadCount: 0 } : c
      ),
    }));
  }, []);

  const simulatePurchasePhotoWorkflow = useCallback(() => {
    const now = new Date().toISOString();
    const taskId = `TASK-PUR-${String(Date.now()).slice(-3)}`;
    const current = datasetRef.current;
    const allowedEntry = current.tenant.allowedWhatsAppNumbers.find((n) => n.active !== false);
    const staffChat = current.chats.find((c) => c.isAllowedStaff);
    const requesterPhone = normalizePhone(
      allowedEntry?.phone || staffChat?.contactPhone || ''
    );
    const requesterName =
      allowedEntry?.name ||
      staffChat?.contactName ||
      current.tenant.profile.ownerName ||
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
        normalizePhone(c.contactPhone) === requesterPhone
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
  }, [pushToast]);

  const simulateVoiceNoteBillingWorkflow = useCallback(
    (customText?: string) => {
      const sample =
        customText || 'Patient Rajesh, Dolo 650 10 qty, Amlodipine 15 qty (15 din BP ki dawai)';
      const current = datasetRef.current;
      const targetChat = current.chats.find((c) => c.isAllowedStaff) || current.chats[0];
      if (!targetChat) return;
      sendChatMessage(targetChat.contactPhone, sample, true);
      pushToast({
        title: 'Voice Note processed (Workflow B)',
        description: 'WhatsAppAgent parsed items & triggered BillingAgent PDF',
        tone: 'success',
      });
    },
    [pushToast, sendChatMessage]
  );

  const updateTenant = useCallback((updater: (prev: MedicalTenant) => MedicalTenant) => {
    setDataset((prev) => {
      const nextTenant = updater(prev.tenant);
      const cleanAllowed = normalizeAllowedList(nextTenant.allowedWhatsAppNumbers);
      return {
        ...prev,
        tenant: {
          ...nextTenant,
          allowedWhatsAppNumbers: cleanAllowed,
        },
        chats: applyAllowedRoleToChats(prev.chats, cleanAllowed),
      };
    });
  }, []);

  const addAllowedNumber = useCallback(
    (entry: AllowedWhatsAppNumber) => {
      const normalizedEntry: AllowedWhatsAppNumber = {
        ...entry,
        phone: normalizePhone(entry.phone),
        role: entry.role === 'OWNER' ? 'OWNER' : 'STAFF',
        active: entry.active !== false,
      };
      if (!normalizedEntry.phone) return;

      setDataset((prev) => {
        const nextAllowed = normalizeAllowedList([
          ...prev.tenant.allowedWhatsAppNumbers.filter(
            (n) => normalizePhone(n.phone) !== normalizedEntry.phone
          ),
          normalizedEntry,
        ]);
        const nextTenant: MedicalTenant = {
          ...prev.tenant,
          allowedWhatsAppNumbers: nextAllowed,
        };
        syncTenantToFirestore(nextTenant);

        return {
          ...prev,
          tenant: nextTenant,
          chats: applyAllowedRoleToChats(prev.chats, nextAllowed),
        };
      });

      pushToast({
        title: `Authorized +${normalizedEntry.phone}`,
        description: `${normalizedEntry.name} (${normalizedEntry.role})`,
        tone: 'success',
      });
    },
    [pushToast, syncTenantToFirestore]
  );

  const removeAllowedNumber = useCallback(
    (phone: string) => {
      const target = normalizePhone(phone);
      setDataset((prev) => {
        const nextAllowed = prev.tenant.allowedWhatsAppNumbers.filter(
          (n) => normalizePhone(n.phone) !== target
        );
        const nextTenant: MedicalTenant = {
          ...prev.tenant,
          allowedWhatsAppNumbers: nextAllowed,
        };
        syncTenantToFirestore(nextTenant);

        return {
          ...prev,
          tenant: nextTenant,
          chats: applyAllowedRoleToChats(prev.chats, nextAllowed),
        };
      });
    },
    [syncTenantToFirestore]
  );

  const resetDemoData = useCallback(() => {
    const fresh = createInitialDemoDataset(medicalId);
    setDataset(fresh);
    try {
      localStorage.setItem(`${STORAGE_PREFIX}${medicalId}`, JSON.stringify(fresh));
    } catch {
      // ignore
    }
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
