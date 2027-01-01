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

const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY || '',
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN || '',
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID || '',
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET || '',
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID || '',
  appId: import.meta.env.VITE_FIREBASE_APP_ID || '',
};

/**
 * Returns true when real Firebase credentials are provided via .env.
 * When false, the app seamlessly operates in local persisted demo mode
 * using the exact same `medicals/{medicalId}/...` schema.
 */
export const isFirebaseConfigured = Boolean(
  firebaseConfig.apiKey &&
    firebaseConfig.projectId &&
    !firebaseConfig.apiKey.includes('your_')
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

/**
 * Strictly scoped multi-tenant Firestore path helpers.
 * Every query MUST route through `medicalId` so no tenant can cross boundaries.
 */
export function getTenantPaths(medicalId: string) {
  if (!medicalId || medicalId.includes('/')) {
    throw new Error(`Invalid medicalId: "${medicalId}"`);
  }

  return {
    root: `medicals/${medicalId}`,
    inventory: `medicals/${medicalId}/inventory`,
    ledgers: `medicals/${medicalId}/ledgers`,
    ledgerTransactions: (ledgerId: string) =>
      `medicals/${medicalId}/ledgers/${ledgerId}/transactions`,
    bills: `medicals/${medicalId}/bills`,
    whatsappChats: `medicals/${medicalId}/whatsapp_chats`,
    chatMessages: (contactPhone: string) =>
      `medicals/${medicalId}/whatsapp_chats/${contactPhone}/messages`,
    pendingConfirmations: `medicals/${medicalId}/pending_confirmations`,
    aiAgents: `medicals/${medicalId}/ai_agents`,
    agentLogs: (agentId: string) =>
      `medicals/${medicalId}/ai_agents/${agentId}/logs`,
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
