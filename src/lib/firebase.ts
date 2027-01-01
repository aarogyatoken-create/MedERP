import { initializeApp, getApps, type FirebaseApp } from 'firebase/app';
import { getAuth, type Auth } from 'firebase/auth';
import {
  getFirestore,
  collection,
  doc,
  type Firestore,
  type CollectionReference,
  type DocumentReference,
} from 'firebase/firestore';
import { getStorage, type FirebaseStorage } from 'firebase/storage';

const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env;

const firebaseConfig = {
  apiKey: (env?.VITE_FIREBASE_API_KEY || '').trim(),
  authDomain: (env?.VITE_FIREBASE_AUTH_DOMAIN || '').trim(),
  projectId: (env?.VITE_FIREBASE_PROJECT_ID || '').trim(),
  storageBucket: (env?.VITE_FIREBASE_STORAGE_BUCKET || '').trim(),
  messagingSenderId: (env?.VITE_FIREBASE_MESSAGING_SENDER_ID || '').trim(),
  appId: (env?.VITE_FIREBASE_APP_ID || '').trim(),
};

const PLACEHOLDER_PATTERNS = ['your_', 'demo', 'placeholder', 'changeme'];

function looksLikePlaceholder(value: string): boolean {
  const lower = value.toLowerCase();
  return PLACEHOLDER_PATTERNS.some((p) => lower.includes(p));
}

/**
 * Returns true when real Firebase credentials are provided via .env.
 * When false, the app seamlessly operates in local persisted demo mode
 * using the exact same `medicals/{medicalId}/...` schema.
 */
export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey &&
    firebaseConfig.projectId &&
    firebaseConfig.appId &&
    !looksLikePlaceholder(firebaseConfig.apiKey) &&
    !looksLikePlaceholder(firebaseConfig.projectId)
);

let app: FirebaseApp | null = null;
let auth: Auth | null = null;
let db: Firestore | null = null;
let storage: FirebaseStorage | null = null;

if (isFirebaseConfigured) {
  app = getApps().length ? getApps()[0] : initializeApp(firebaseConfig);
  auth = getAuth(app);
  db = getFirestore(app);
  storage = getStorage(app);
}

export { app, auth, db, storage };

function assertSafeSegment(value: string, label: string): string {
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('..') ||
    /%2f/i.test(trimmed) ||
    /\s/.test(trimmed)
  ) {
    throw new Error(`Invalid ${label}: "${value}"`);
  }
  return trimmed;
}

/**
 * Strictly scoped multi-tenant Firestore path helpers.
 * Every query MUST route through `medicalId` so no tenant can cross boundaries.
 */
export function getTenantPaths(medicalId: string) {
  const safeMedicalId = assertSafeSegment(medicalId, 'medicalId');

  return {
    root: `medicals/${safeMedicalId}`,
    inventory: `medicals/${safeMedicalId}/inventory`,
    ledgers: `medicals/${safeMedicalId}/ledgers`,
    ledgerTransactions: (ledgerId: string) =>
      `medicals/${safeMedicalId}/ledgers/${assertSafeSegment(ledgerId, 'ledgerId')}/transactions`,
    bills: `medicals/${safeMedicalId}/bills`,
    whatsappChats: `medicals/${safeMedicalId}/whatsapp_chats`,
    chatMessages: (contactPhone: string) =>
      `medicals/${safeMedicalId}/whatsapp_chats/${assertSafeSegment(contactPhone, 'contactPhone')}/messages`,
    pendingConfirmations: `medicals/${safeMedicalId}/pending_confirmations`,
    aiAgents: `medicals/${safeMedicalId}/ai_agents`,
    agentLogs: (agentId: string) =>
      `medicals/${safeMedicalId}/ai_agents/${assertSafeSegment(agentId, 'agentId')}/logs`,
  };
}

export function getTenantRefs(medicalId: string) {
  if (!db) {
    throw new Error(
      'Firebase is not configured. Add VITE_FIREBASE_* keys to .env to use live Firestore refs.'
    );
  }
  const firestore: Firestore = db;
  const paths = getTenantPaths(medicalId);
  return {
    root: doc(firestore, paths.root) as DocumentReference,
    inventory: collection(firestore, paths.inventory) as CollectionReference,
    ledgers: collection(firestore, paths.ledgers) as CollectionReference,
    bills: collection(firestore, paths.bills) as CollectionReference,
    whatsappChats: collection(firestore, paths.whatsappChats) as CollectionReference,
    pendingConfirmations: collection(firestore, paths.pendingConfirmations) as CollectionReference,
    aiAgents: collection(firestore, paths.aiAgents) as CollectionReference,
    ledgerTransactions: (ledgerId: string) =>
      collection(firestore, paths.ledgerTransactions(ledgerId)) as CollectionReference,
    chatMessages: (contactPhone: string) =>
      collection(firestore, paths.chatMessages(contactPhone)) as CollectionReference,
    agentLogs: (agentId: string) =>
      collection(firestore, paths.agentLogs(agentId)) as CollectionReference,
  };
}
