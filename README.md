# MedAgent ERP — Multi-Tenant AI-Powered Medical Store & Pharmacy ERP

A production-ready React, TypeScript, Tailwind CSS, and Firebase pharmacy ERP designed to eliminate manual data entry through **5 autonomous AI agents** and deep **WhatsApp Cloud API** integration.

## Features
- **Strict Multi-Tenant Architecture (`medicals/{medicalId}/...`)**
  - Typed Firestore path helpers in `src/lib/firebase.ts`
  - Strict tenant isolation rules in `firestore.rules` and `storage.rules`
- **5 Autonomous AI Agents (`src/services/agentOrchestrator.ts`)**
  1. **StockAgent** — Batch-wise inventory, 30/60/90-day expiry alerts, low-stock monitoring, post-confirmation updates
  2. **LedgerAgent** — Supplier payables & customer udhari double-entry ledgers
  3. **BillingAgent** — A4 & 80mm thermal GST tax invoices with real `jsPDF` download, one-click print & chronic refill date calculation
  4. **WhatsAppAgent** — Cloud API webhook processing (`text`, `image` OCR, `audio` voice billing), RBAC sender check against `allowedWhatsAppNumbers`, human-in-the-loop Yes/No confirmation loops, and automated daily refill reminders
  5. **SupervisorAgent** — Health/log monitoring, low-confidence escalation, and dynamic sub-agent hiring (`ExpiryReturnAgent`, `SupplierOrderAgent`, `GSTR1ComplianceAgent`, or custom)
- **Full WhatsApp Web Experience (`/whatsapp`)**
  - 3-pane layout: searchable chat list with filter tabs (`All`, `Allowed Staff`, `Patients`, `Pending AI`), real-time message window (photo lightbox, voice note player, PDF Download/Print, status ticks, interactive confirmation buttons, emoji picker, Pause/Resume AI takeover), and contact context drawer.
- **Sample Store Included Out of the Box**
  - `MED-DEMO-001` — **Shree Sai Medico & Wellness** (pre-loaded inventory, Apollo Pharma OCR purchase bill photo & pending confirmation `TASK-PUR-101`, low-confidence voice billing task `TASK-BILL-102`, refill-due patient `Sunita Deshmukh`, and all 5 AI agents).

## Setup
```bash
npm install
cp .env.example .env
# Add your Firebase VITE_FIREBASE_* keys, WHATSAPP_* secrets, and GEMINI_API_KEY
npm run dev
```

## Deploy Firestore & Storage Rules
```bash
firebase deploy --only firestore:rules,storage
```

## WhatsApp Webhook Endpoint
Deploy `api/whatsapp-webhook.ts` as a serverless endpoint or Firebase Cloud Function mapped to `/api/whatsapp-webhook` and configure the verify token matching `WHATSAPP_VERIFY_TOKEN` inside Meta Developer Console.
