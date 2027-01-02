import {
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
  setDoc,
  type Firestore,
} from 'firebase/firestore';
import type { TenantDataset } from '../data/mockData';
import type {
  AllowedWhatsAppNumber,
  BillRecord,
  ChatMessage,
  MedicalTenant,
  MedicineItem,
  PendingConfirmation,
  WhatsAppChat,
} from '../types/erp';
import {
  applyAllowedRoleToChats,
  normalizeAllowedList,
  normalizeGstPercent,
  normalizePhone,
} from './erpHelpers';

export interface TenantSyncRefs {
  skipNextMirrorRef: React.MutableRefObject<boolean>;
  lastSyncedTenantKeyRef: React.MutableRefObject<string>;
  pendingTenantWriteUntilRef: React.MutableRefObject<number>;
  datasetRef: React.MutableRefObject<TenantDataset>;
}

export function buildTenantSyncPayload(tenant: MedicalTenant) {
  return {
    profile: tenant.profile,
    allowedWhatsAppNumbers: normalizeAllowedList(tenant.allowedWhatsAppNumbers),
    whatsappConfig: {
      phoneNumberId: tenant.whatsappConfig?.phoneNumberId || '',
      wabaId: tenant.whatsappConfig?.wabaId || '',
    },
    agentSettings: tenant.agentSettings,
  };
}

export function writeTenantToFirestore(
  firestoreDb: Firestore,
  medicalId: string,
  tenant: MedicalTenant,
  refs: TenantSyncRefs,
  lockMs = 6000
) {
  const payload = buildTenantSyncPayload(tenant);
  refs.lastSyncedTenantKeyRef.current = JSON.stringify(payload);
  refs.pendingTenantWriteUntilRef.current = Date.now() + lockMs;
  refs.skipNextMirrorRef.current = true;

  return setDoc(
    doc(firestoreDb, 'medicals', medicalId),
    {
      medicalId,
      ...payload,
      updatedAt: new Date().toISOString(),
    },
    { merge: true }
  ).catch(() => {
    // Fallback to localStorage if rules/auth block
  });
}

export function subscribeTenantFirestore(params: {
  firestoreDb: Firestore;
  medicalId: string;
  refs: TenantSyncRefs;
  setDataset: React.Dispatch<React.SetStateAction<TenantDataset>>;
  setFirestoreSynced: React.Dispatch<React.SetStateAction<boolean>>;
}): () => void {
  const { firestoreDb, medicalId, refs, setDataset, setFirestoreSynced } = params;
  const unsubs: Array<() => void> = [];
  const messageUnsubs = new Map<string, () => void>();
  const rootDocRef = doc(firestoreDb, 'medicals', medicalId);

  unsubs.push(
    onSnapshot(
      rootDocRef,
      (snap) => {
        if (!snap.exists() || snap.metadata.hasPendingWrites) return;
        const data = snap.data() as Partial<MedicalTenant> & {
          profile?: MedicalTenant['profile'];
        };

        const remoteAllowed = normalizeAllowedList(data.allowedWhatsAppNumbers);
        const incomingKey = JSON.stringify({
          profile: data.profile,
          allowedWhatsAppNumbers: remoteAllowed,
          whatsappConfig: {
            phoneNumberId: data.whatsappConfig?.phoneNumberId || '',
            wabaId: data.whatsappConfig?.wabaId || '',
          },
          agentSettings: data.agentSettings,
        });

        if (Date.now() < refs.pendingTenantWriteUntilRef.current) {
          setFirestoreSynced(true);
          return;
        }

        if (incomingKey === refs.lastSyncedTenantKeyRef.current) {
          setFirestoreSynced(true);
          return;
        }

        refs.skipNextMirrorRef.current = true;
        refs.lastSyncedTenantKeyRef.current = incomingKey;
        setDataset((prev) => {
          const localAllowed = normalizeAllowedList(prev.tenant.allowedWhatsAppNumbers);
          const mergedAllowed = remoteAllowed.length > 0 ? remoteAllowed : localAllowed;

          return {
            ...prev,
            tenant: {
              ...prev.tenant,
              profile: data.profile
                ? { ...prev.tenant.profile, ...data.profile }
                : prev.tenant.profile,
              allowedWhatsAppNumbers: mergedAllowed,
              agentSettings: data.agentSettings
                ? { ...prev.tenant.agentSettings, ...data.agentSettings }
                : prev.tenant.agentSettings,
            },
            chats: applyAllowedRoleToChats(prev.chats, mergedAllowed),
          };
        });
        setFirestoreSynced(true);
      },
      () => setFirestoreSynced(false)
    )
  );

  const mirrorCollection = <T,>(
    subPath: string,
    apply: (prev: TenantDataset, items: T[]) => TenantDataset
  ) => {
    unsubs.push(
      onSnapshot(
        collection(firestoreDb, 'medicals', medicalId, subPath),
        (snap) => {
          if (snap.empty || snap.metadata.hasPendingWrites) return;
          const items = snap.docs.map(
            (d) => ({ ...(d.data() as Record<string, unknown>), id: d.id }) as unknown as T
          );
          setDataset((prev) => apply(prev, items));
          setFirestoreSynced(true);
        },
        () => {}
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

  unsubs.push(
    onSnapshot(
      collection(firestoreDb, 'medicals', medicalId, 'whatsapp_chats'),
      (snap) => {
        if (snap.empty || snap.metadata.hasPendingWrites) return;

        const allowedMap = new Map<string, AllowedWhatsAppNumber>();
        for (const entry of normalizeAllowedList(
          refs.datasetRef.current.tenant.allowedWhatsAppNumbers
        )) {
          if (entry.active !== false) {
            allowedMap.set(normalizePhone(entry.phone), entry);
          }
        }

        const activePhones = new Set<string>();
        const remoteChats: WhatsAppChat[] = snap.docs.map((d) => {
          const raw = d.data() as Partial<WhatsAppChat>;
          const phone = normalizePhone(raw.contactPhone || d.id);
          activePhones.add(phone);

          if (!messageUnsubs.has(phone)) {
            const msgQuery = query(
              collection(firestoreDb, 'medicals', medicalId, 'whatsapp_chats', d.id, 'messages'),
              orderBy('timestamp', 'asc')
            );
            const unsubMsg = onSnapshot(msgQuery, (msgSnap) => {
              const msgs = msgSnap.docs.map(
                (m) =>
                  ({ ...(m.data() as Record<string, unknown>), id: m.id }) as unknown as ChatMessage
              );
              setDataset((prev) => ({
                ...prev,
                chats: prev.chats.map((c) => {
                  if (normalizePhone(c.contactPhone) !== phone) return c;
                  const byId = new Map<string, ChatMessage>();
                  c.messages.forEach((m) => byId.set(m.id, m));
                  msgs.forEach((m) => byId.set(m.id, m));
                  const merged = Array.from(byId.values()).sort((a, b) =>
                    a.timestamp.localeCompare(b.timestamp)
                  );
                  return { ...c, messages: merged };
                }),
              }));
            });
            messageUnsubs.set(phone, unsubMsg);
          }

          const allowedEntry = allowedMap.get(phone);
          const isAllowedStaff = Boolean(allowedEntry);

          return {
            contactPhone: phone,
            contactName: raw.contactName || allowedEntry?.name || phone,
            lastMessage: raw.lastMessage || '',
            lastTimestamp: raw.lastTimestamp || new Date().toISOString(),
            unreadCount: Number(raw.unreadCount) || 0,
            isPatient: !isAllowedStaff,
            isAllowedStaff,
            staffRole: allowedEntry?.role,
            aiPaused: Boolean(raw.aiPaused),
            messages: [],
          } as WhatsAppChat;
        });

        for (const [phone, fn] of messageUnsubs.entries()) {
          if (!activePhones.has(phone)) {
            fn();
            messageUnsubs.delete(phone);
          }
        }

        setDataset((prev) => {
          const currentAllowed = normalizeAllowedList(prev.tenant.allowedWhatsAppNumbers);
          const existingByPhone = new Map(
            prev.chats.map((c) => [normalizePhone(c.contactPhone), c])
          );
          const mergedChats = remoteChats.map((rc) => {
            const old = existingByPhone.get(normalizePhone(rc.contactPhone));
            return {
              ...rc,
              messages: old?.messages?.length ? old.messages : rc.messages,
            };
          });
          for (const old of prev.chats) {
            if (!activePhones.has(normalizePhone(old.contactPhone))) {
              mergedChats.push(old);
            }
          }
          return {
            ...prev,
            chats: applyAllowedRoleToChats(mergedChats, currentAllowed),
          };
        });
        setFirestoreSynced(true);
      },
      () => {}
    )
  );

  return () => {
    messageUnsubs.forEach((fn) => fn());
    messageUnsubs.clear();
    unsubs.forEach((fn) => fn());
  };
}
