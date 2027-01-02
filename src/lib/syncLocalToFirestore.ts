import { doc, writeBatch } from 'firebase/firestore';
import { db, isFirebaseConfigured } from './firebase';
import type { TenantDataset } from '../data/mockData';

const STORAGE_PREFIX = 'medagent_erp_v2_';

function normalizePhone(phone: string): string {
  return phone.replace(/\D/g, '');
}

export async function syncLocalDatasetToFirestore(
  medicalId: string,
  fallbackDataset?: TenantDataset
): Promise<{ ok: boolean; counts: Record<string, number>; error?: string }> {
  if (!isFirebaseConfigured || !db) {
    return { ok: false, counts: {}, error: 'Firebase client is not configured' };
  }

  let dataset = fallbackDataset;
  try {
    const raw = localStorage.getItem(`${STORAGE_PREFIX}${medicalId}`);
    if (raw) dataset = JSON.parse(raw) as TenantDataset;
  } catch {
    // Use fallbackDataset if localStorage parse fails
  }

  if (!dataset) {
    return { ok: false, counts: {}, error: 'No local dataset found' };
  }

  const firestoreDb = db;
  const counts: Record<string, number> = {
    inventory: 0,
    bills: 0,
    ledgers: 0,
    pending_confirmations: 0,
    whatsapp_chats: 0,
    messages: 0,
  };

  type BatchOp = (batch: ReturnType<typeof writeBatch>) => void;
  const ops: BatchOp[] = [];

  // 1. Root tenant doc (medicals/{medicalId})
  const rootRef = doc(firestoreDb, 'medicals', medicalId);
  ops.push((batch) =>
    batch.set(
      rootRef,
      {
        medicalId,
        profile: dataset!.tenant.profile,
        allowedWhatsAppNumbers: dataset!.tenant.allowedWhatsAppNumbers,
        whatsappConfig: {
          phoneNumberId: dataset!.tenant.whatsappConfig?.phoneNumberId || '',
          wabaId: dataset!.tenant.whatsappConfig?.wabaId || '',
        },
        agentSettings: dataset!.tenant.agentSettings,
        updatedAt: new Date().toISOString(),
      },
      { merge: true }
    )
  );

  // 2. Inventory
  for (const med of dataset.inventory || []) {
    const ref = doc(firestoreDb, 'medicals', medicalId, 'inventory', med.id);
    ops.push((batch) => batch.set(ref, med, { merge: true }));
    counts.inventory += 1;
  }

  // 3. Bills
  for (const bill of dataset.bills || []) {
    const ref = doc(firestoreDb, 'medicals', medicalId, 'bills', bill.id);
    ops.push((batch) => batch.set(ref, bill, { merge: true }));
    counts.bills += 1;
  }

  // 4. Ledgers
  for (const ledger of dataset.ledgers || []) {
    const ref = doc(firestoreDb, 'medicals', medicalId, 'ledgers', ledger.id);
    ops.push((batch) => batch.set(ref, ledger, { merge: true }));
    counts.ledgers += 1;
  }

  // 5. Pending confirmations
  for (const task of dataset.pendingConfirmations || []) {
    const ref = doc(firestoreDb, 'medicals', medicalId, 'pending_confirmations', task.id);
    ops.push((batch) => batch.set(ref, task, { merge: true }));
    counts.pending_confirmations += 1;
  }

  // 6. WhatsApp chats + messages subcollection
  for (const chat of dataset.chats || []) {
    const phone = normalizePhone(chat.contactPhone);
    if (!phone) continue;
    const { messages = [], ...chatMeta } = chat;
    const chatRef = doc(firestoreDb, 'medicals', medicalId, 'whatsapp_chats', phone);
    ops.push((batch) =>
      batch.set(
        chatRef,
        {
          ...chatMeta,
          contactPhone: phone,
          staffRole: chat.staffRole ?? null,
        },
        { merge: true }
      )
    );
    counts.whatsapp_chats += 1;

    for (const msg of messages) {
      const msgRef = doc(
        firestoreDb,
        'medicals',
        medicalId,
        'whatsapp_chats',
        phone,
        'messages',
        msg.id
      );
      ops.push((batch) => batch.set(msgRef, msg, { merge: true }));
      counts.messages += 1;
    }
  }

  // Commit in chunks of 400 operations
  const CHUNK_SIZE = 400;
  for (let i = 0; i < ops.length; i += CHUNK_SIZE) {
    const batch = writeBatch(firestoreDb);
    for (const op of ops.slice(i, i + CHUNK_SIZE)) {
      op(batch);
    }
    await batch.commit();
  }

  return { ok: true, counts };
}
