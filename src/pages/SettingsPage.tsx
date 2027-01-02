import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  CloudUpload,
  Copy,
  Download,
  FileText,
  KeyRound,
  Plus,
  Printer,
  RefreshCcw,
  RotateCcw,
  ShieldCheck,
  Store,
  Trash2,
  Upload,
  Webhook,
} from 'lucide-react';
import { useERP } from '../context/ERPContext';
import { isFirebaseConfigured } from '../lib/firebase';
import { syncLocalDatasetToFirestore } from '../lib/syncLocalToFirestore';
import type { InvoiceFormatConfig, PrinterType, StaffRole } from '../types/erp';

const DEFAULT_INVOICE_FORMAT: InvoiceFormatConfig = {
  layoutPreset: 'A4',
  accentColor: '#0f766e',
  headerNote: 'GST Tax Invoice • Schedule H / H1 Compliant',
  footerNote: 'Goods once sold will not be taken back. Subject to local jurisdiction.',
  showGstSplit: true,
  showHsn: true,
  showBatch: true,
  showExpiry: true,
  showMrp: true,
  showRefillNote: true,
};

export const SettingsPage: React.FC = () => {
  const {
    medicalId,
    dataset,
    updateTenant,
    addAllowedNumber,
    removeAllowedNumber,
    resetDemoData,
    pushToast,
  } = useERP();

  const { tenant } = dataset;
  const rawFormat = tenant.invoiceTemplate;
  const invoiceFormat: InvoiceFormatConfig = {
    ...DEFAULT_INVOICE_FORMAT,
    ...rawFormat,
    layoutPreset: rawFormat?.layoutPreset || tenant.profile.printerType,
  };

  const [newPhone, setNewPhone] = useState('');
  const [newName, setNewName] = useState('');
  const [newRole, setNewRole] = useState<StaffRole>('STAFF');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [syncingToCloud, setSyncingToCloud] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const jsonInputRef = useRef<HTMLInputElement | null>(null);
  const sampleInputRef = useRef<HTMLInputElement | null>(null);
  const logoInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const updateInvoiceFormat = (updater: (prev: InvoiceFormatConfig) => InvoiceFormatConfig) => {
    updateTenant((prev) => {
      const current: InvoiceFormatConfig = {
        ...DEFAULT_INVOICE_FORMAT,
        ...prev.invoiceTemplate,
        layoutPreset: prev.profile.printerType,
      };
      const next = updater(current);
      return {
        ...prev,
        profile: {
          ...prev.profile,
          printerType: next.layoutPreset,
          logoUrl: next.customLogoDataUrl ?? prev.profile.logoUrl,
        },
        invoiceTemplate: next,
      };
    });
  };

  const handleCopy = async (val: string, key: string) => {
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(val);
      }
      setCopiedKey(key);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopiedKey(null);
      }, 1600);
    } catch {
      pushToast({ title: 'Copy failed', description: 'Clipboard permission denied', tone: 'warning' });
    }
  };

  const handleSyncLocalToFirebase = async () => {
    if (!isFirebaseConfigured) {
      pushToast({
        title: 'Firebase not configured',
        description: 'Add VITE_FIREBASE_* keys first',
        tone: 'warning',
      });
      return;
    }

    setSyncingToCloud(true);
    try {
      const res = await syncLocalDatasetToFirestore(medicalId, dataset);
      if (res.ok) {
        pushToast({
          title: 'Local data shifted to Firebase',
          description: `Inv: ${res.counts.inventory ?? 0} • Bills: ${res.counts.bills ?? 0} • Chats: ${res.counts.whatsapp_chats ?? 0}`,
          tone: 'success',
        });
      } else {
        pushToast({
          title: 'Firebase sync failed',
          description: res.error || 'Check Firestore rules/auth',
          tone: 'error',
        });
      }
    } catch (err) {
      pushToast({
        title: 'Firebase sync error',
        description: err instanceof Error ? err.message : 'Unexpected failure',
        tone: 'error',
      });
    } finally {
      setSyncingToCloud(false);
    }
  };

  const handleExportFormatJson = () => {
    const blob = new Blob([JSON.stringify(invoiceFormat, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${medicalId}-invoice-format.json`;
    a.click();
    URL.revokeObjectURL(url);
    pushToast({ title: 'Exported invoice format JSON', tone: 'info' });
  };

  const handleUploadFormatJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<InvoiceFormatConfig>;
      updateInvoiceFormat((prev) => ({
        ...prev,
        ...parsed,
        layoutPreset:
          parsed.layoutPreset === '80mm_thermal' || parsed.layoutPreset === 'A4'
            ? parsed.layoutPreset
            : prev.layoutPreset,
      }));
      pushToast({
        title: 'Custom invoice format applied',
        description: file.name,
        tone: 'success',
      });
    } catch {
      pushToast({
        title: 'Invalid JSON format',
        description: 'Please upload a valid invoice format JSON file',
        tone: 'error',
      });
    } finally {
      e.target.value = '';
    }
  };

  const handleReferenceSampleUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    updateInvoiceFormat((prev) => ({
      ...prev,
      referenceSampleName: file.name,
    }));
    pushToast({
      title: 'Reference bill attached',
      description: `${file.name} saved as layout guide`,
      tone: 'success',
    });
    e.target.value = '';
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        updateInvoiceFormat((prev) => ({
          ...prev,
          customLogoDataUrl: reader.result as string,
        }));
        pushToast({ title: 'Store logo updated', tone: 'success' });
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleResetFormat = () => {
    updateInvoiceFormat(() => ({
      ...DEFAULT_INVOICE_FORMAT,
      layoutPreset: tenant.profile.printerType,
    }));
    pushToast({ title: 'Invoice format reset to default', tone: 'info' });
  };

  const handleAddStaff = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = newPhone.replace(/\D/g, '');
    const trimmedName = newName.trim();
    if (cleaned.length < 10 || !trimmedName) return;

    const alreadyExists = tenant.allowedWhatsAppNumbers.some(
      (n) => n.phone.replace(/\D/g, '') === cleaned
    );
    addAllowedNumber({
      phone: cleaned,
      name: trimmedName,
      role: newRole,
      active: true,
      permissions:
        newRole === 'OWNER'
          ? [
              'inventory:write',
              'ledgers:write',
              'billing:write',
              'whatsapp:write',
              'agents:write',
              'agents:approve',
            ]
          : ['inventory:write', 'billing:write', 'whatsapp:write', 'agents:write'],
    });
    if (alreadyExists) {
      pushToast({ title: `Updated +${cleaned}`, tone: 'info' });
    }
    setNewPhone('');
    setNewName('');
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      {/* Multi-Tenant Isolation Banner */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-teal-200 bg-teal-50/70 p-5">
        <div>
          <div className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-teal-800">
            <ShieldCheck className="h-4 w-4" />
            Strict Multi-Tenant Isolation Active
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <span className="font-mono text-lg font-bold text-slate-900">{medicalId}</span>
            <button
              type="button"
              onClick={() => handleCopy(medicalId, 'medId')}
              className="rounded-lg bg-white px-2 py-1 text-[11px] font-semibold text-teal-700 ring-1 ring-teal-200 hover:bg-teal-100"
            >
              {copiedKey === 'medId' ? (
                <span className="flex items-center gap-1"><Check className="h-3 w-3" /> Copied</span>
              ) : (
                <span className="flex items-center gap-1"><Copy className="h-3 w-3" /> Copy ID</span>
              )}
            </button>
          </div>
          <p className="mt-1 text-xs text-teal-900/80">
            Firestore root: <code className="font-mono font-semibold">medicals/{medicalId}/...</code> • Mode:{' '}
            <strong>{isFirebaseConfigured ? 'Live Firebase Connected' : 'Local Demo Persistence (Add .env keys for live Firestore)'}</strong>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={syncingToCloud}
            onClick={handleSyncLocalToFirebase}
            className="flex items-center gap-1.5 rounded-xl bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-60"
          >
            <CloudUpload className="h-3.5 w-3.5" />
            {syncingToCloud ? 'Syncing...' : 'Sync to Firebase'}
          </button>
          <button
            type="button"
            onClick={resetDemoData}
            className="flex items-center gap-1.5 rounded-xl border border-teal-300 bg-white px-3.5 py-2 text-xs font-semibold text-teal-800 hover:bg-teal-100"
          >
            <RefreshCcw className="h-3.5 w-3.5" />
            Reset Demo Data
          </button>
        </div>
      </section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        {/* Store Profile & Printer */}
        <section className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
            <Store className="h-4 w-4 text-teal-600" />
            <h2 className="text-sm font-bold text-slate-900">Medical Store Profile & Printer</h2>
          </div>

          <div className="space-y-3 text-xs">
            <div>
              <label className="mb-1 block font-semibold text-slate-600">Store Name</label>
              <input
                value={tenant.profile.storeName}
                onChange={(e) =>
                  updateTenant((prev) => ({
                    ...prev,
                    profile: { ...prev.profile, storeName: e.target.value },
                  }))
                }
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-semibold text-slate-600">Drug License No</label>
                <input
                  value={tenant.profile.drugLicenseNo}
                  onChange={(e) =>
                    updateTenant((prev) => ({
                      ...prev,
                      profile: { ...prev.profile, drugLicenseNo: e.target.value },
                    }))
                  }
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-600">GSTIN</label>
                <input
                  value={tenant.profile.gstin}
                  onChange={(e) =>
                    updateTenant((prev) => ({
                      ...prev,
                      profile: { ...prev.profile, gstin: e.target.value },
                    }))
                  }
                  className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs outline-none focus:border-teal-500"
                />
              </div>
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-600">Store Address</label>
              <input
                value={tenant.profile.address}
                onChange={(e) =>
                  updateTenant((prev) => ({
                    ...prev,
                    profile: { ...prev.profile, address: e.target.value },
                  }))
                }
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-teal-500"
              />
            </div>

            <div className="pt-2">
              <label className="mb-2 flex items-center gap-1.5 font-semibold text-slate-700">
                <Printer className="h-3.5 w-3.5 text-teal-600" />
                Default Invoice Printer Layout
              </label>
              <div className="grid grid-cols-2 gap-2.5">
                {(
                  [
                    ['A4', 'A4 Laser / Inkjet', 'Full GST table with CGST/SGST'],
                    ['80mm_thermal', '80mm Thermal POS', 'Compact counter receipt roll'],
                  ] as Array<[PrinterType, string, string]>
                ).map(([type, title, desc]) => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => {
                      updateInvoiceFormat((prev) => ({ ...prev, layoutPreset: type }));
                      pushToast({ title: `Default printer set to ${title}`, tone: 'info' });
                    }}
                    className={`rounded-xl border p-3 text-left transition ${
                      invoiceFormat.layoutPreset === type
                        ? 'border-teal-600 bg-teal-50 ring-1 ring-teal-500/30'
                        : 'border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <div className="text-xs font-bold text-slate-900">{title}</div>
                    <div className="mt-0.5 text-[10px] text-slate-500">{desc}</div>
                  </button>
                ))}
              </div>
            </div>

            <div className="pt-2">
              <label className="mb-1 block font-semibold text-slate-600">
                Auto Refill Reminder Lead Days (default: 2)
              </label>
              <input
                type="number"
                min={1}
                max={10}
                value={tenant.agentSettings.autoReminderDaysBefore}
                onChange={(e) =>
                  updateTenant((prev) => ({
                    ...prev,
                    agentSettings: {
                      ...prev.agentSettings,
                      autoReminderDaysBefore: Math.max(1, Math.min(10, Number(e.target.value) || 2)),
                    },
                  }))
                }
                className="w-28 rounded-xl border border-slate-200 px-3 py-1.5 text-sm outline-none focus:border-teal-500"
              />
            </div>
          </div>
        </section>

        {/* WhatsApp Cloud API Credentials */}
        <section className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
          <div className="flex items-center gap-2 border-b border-slate-100 pb-3">
            <Webhook className="h-4 w-4 text-teal-600" />
            <h2 className="text-sm font-bold text-slate-900">WhatsApp Cloud API Setup</h2>
          </div>

          <div className="space-y-3 text-xs">
            <div>
              <label className="mb-1 block font-semibold text-slate-600">Phone Number ID</label>
              <input
                value={tenant.whatsappConfig.phoneNumberId}
                onChange={(e) =>
                  updateTenant((prev) => ({
                    ...prev,
                    whatsappConfig: { ...prev.whatsappConfig, phoneNumberId: e.target.value },
                  }))
                }
                className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs outline-none focus:border-teal-500"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-600">
                WhatsApp Business Account ID (WABA)
              </label>
              <input
                value={tenant.whatsappConfig.wabaId}
                onChange={(e) =>
                  updateTenant((prev) => ({
                    ...prev,
                    whatsappConfig: { ...prev.whatsappConfig, wabaId: e.target.value },
                  }))
                }
                className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs outline-none focus:border-teal-500"
              />
            </div>
            <div>
              <label className="mb-1 block font-semibold text-slate-600">
                Webhook Verify Token
              </label>
              <div className="flex gap-2">
                <input
                  value={tenant.whatsappConfig.webhookVerifyToken}
                  onChange={(e) =>
                    updateTenant((prev) => ({
                      ...prev,
                      whatsappConfig: {
                        ...prev.whatsappConfig,
                        webhookVerifyToken: e.target.value,
                      },
                    }))
                  }
                  className="flex-1 rounded-xl border border-slate-200 px-3 py-2 font-mono text-xs outline-none focus:border-teal-500"
                />
                <button
                  type="button"
                  onClick={() => handleCopy(tenant.whatsappConfig.webhookVerifyToken, 'tok')}
                  className="rounded-xl border border-slate-200 px-3 text-slate-600 hover:bg-slate-50"
                  aria-label="Copy webhook verify token"
                >
                  {copiedKey === 'tok' ? <Check className="h-4 w-4 text-emerald-600" /> : <Copy className="h-4 w-4" />}
                </button>
              </div>
            </div>
            <div>
              <label className="mb-1 flex items-center gap-1 font-semibold text-slate-600">
                <KeyRound className="h-3.5 w-3.5 text-amber-600" />
                System User Access Token (Server-side only)
              </label>
              <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 px-3 py-2 font-mono text-xs text-slate-500">
                {tenant.whatsappConfig.accessTokenMasked || 'Configured on server'} — stored via{' '}
                <span className="font-semibold">WHATSAPP_ACCESS_TOKEN</span> env secret
              </div>
            </div>
            <div className="rounded-xl bg-slate-900 p-3 font-mono text-[11px] text-teal-300">
              <div className="text-[10px] uppercase tracking-wider text-slate-400">
                Deployed Webhook Route
              </div>
              <div className="mt-0.5 break-all">/api/whatsapp-webhook</div>
            </div>
          </div>
        </section>
      </div>

      {/* Custom Bill Format Upload & Preview */}
      <section className="space-y-4 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-teal-600" />
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Bill PDF Format Studio & Upload
              </h2>
              <p className="text-xs text-slate-500">
                Upload a custom format JSON, attach a sample bill/PDF as reference, and preview PDF columns.
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={jsonInputRef}
              type="file"
              accept="application/json,.json"
              onChange={handleUploadFormatJson}
              className="hidden"
            />
            <input
              ref={sampleInputRef}
              type="file"
              accept="image/*,.pdf"
              onChange={handleReferenceSampleUpload}
              className="hidden"
            />
            <input
              ref={logoInputRef}
              type="file"
              accept="image/*"
              onChange={handleLogoUpload}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => jsonInputRef.current?.click()}
              className="flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Upload className="h-3.5 w-3.5" />
              Upload Format JSON
            </button>
            <button
              type="button"
              onClick={handleExportFormatJson}
              className="flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" />
              Export JSON
            </button>
            <button
              type="button"
              onClick={() => sampleInputRef.current?.click()}
              className="flex items-center gap-1.5 rounded-xl border border-teal-200 bg-teal-50 px-3 py-1.5 text-xs font-semibold text-teal-800 hover:bg-teal-100"
            >
              <Upload className="h-3.5 w-3.5" />
              Attach Sample Bill
            </button>
            <button
              type="button"
              onClick={() => logoInputRef.current?.click()}
              className="flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Logo
            </button>
            <button
              type="button"
              onClick={handleResetFormat}
              className="flex items-center gap-1.5 rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset Format
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 text-xs">
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="mb-1 block font-semibold text-slate-600">Accent Color</label>
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={invoiceFormat.accentColor}
                    onChange={(e) =>
                      updateInvoiceFormat((prev) => ({ ...prev, accentColor: e.target.value }))
                    }
                    className="h-9 w-12 cursor-pointer rounded border border-slate-200"
                  />
                  <span className="font-mono text-slate-600">{invoiceFormat.accentColor}</span>
                </div>
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-600">Reference Sample</label>
                <div className="truncate rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 font-mono text-[11px] text-slate-600">
                  {invoiceFormat.referenceSampleName || 'None uploaded'}
                </div>
              </div>
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-600">Header Note</label>
              <input
                value={invoiceFormat.headerNote}
                onChange={(e) =>
                  updateInvoiceFormat((prev) => ({ ...prev, headerNote: e.target.value }))
                }
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-teal-500"
              />
            </div>

            <div>
              <label className="mb-1 block font-semibold text-slate-600">Footer Note</label>
              <input
                value={invoiceFormat.footerNote}
                onChange={(e) =>
                  updateInvoiceFormat((prev) => ({ ...prev, footerNote: e.target.value }))
                }
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-xs outline-none focus:border-teal-500"
              />
            </div>

            <div className="grid grid-cols-2 gap-2 pt-1">
              {(
                [
                  ['showGstSplit', 'CGST / SGST Split'],
                  ['showHsn', 'HSN Code Column'],
                  ['showBatch', 'Batch No Column'],
                  ['showExpiry', 'Expiry Date Column'],
                  ['showMrp', 'MRP Column'],
                  ['showRefillNote', 'Refill Reminder Box'],
                ] as Array<[keyof InvoiceFormatConfig, string]>
              ).map(([key, label]) => (
                <label
                  key={key}
                  className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 font-medium text-slate-700 hover:bg-slate-50"
                >
                  <input
                    type="checkbox"
                    checked={Boolean(invoiceFormat[key])}
                    onChange={(e) =>
                      updateInvoiceFormat((prev) => ({ ...prev, [key]: e.target.checked }))
                    }
                    className="rounded border-slate-300 text-teal-600"
                  />
                  <span>{label}</span>
                </label>
              ))}
            </div>
          </div>

          {/* Live PDF Preview */}
          <div
            className={`rounded-2xl border border-slate-200 bg-slate-50 p-4 ${
              invoiceFormat.layoutPreset === '80mm_thermal' ? 'mx-auto w-full max-w-[300px]' : ''
            }`}
          >
            <div
              className="border-b pb-2.5"
              style={{ borderColor: invoiceFormat.accentColor }}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  {invoiceFormat.customLogoDataUrl && (
                    <img
                      src={invoiceFormat.customLogoDataUrl}
                      alt="Logo"
                      className="h-7 w-7 rounded object-contain"
                    />
                  )}
                  <div
                    className="text-sm font-bold"
                    style={{ color: invoiceFormat.accentColor }}
                  >
                    {tenant.profile.storeName}
                  </div>
                </div>
                <span className="rounded bg-white px-2 py-0.5 font-mono text-[10px] text-slate-600 ring-1 ring-slate-200">
                  {invoiceFormat.layoutPreset}
                </span>
              </div>
              <div className="mt-1 text-[10px] text-slate-500">{invoiceFormat.headerNote}</div>
              <div className="mt-0.5 font-mono text-[10px] text-slate-500">
                GSTIN: {tenant.profile.gstin} • DL: {tenant.profile.drugLicenseNo}
              </div>
            </div>

            <div className="mt-2.5 flex justify-between text-[10px] text-slate-600">
              <span>Bill: <strong>INV-2027-0105</strong></span>
              <span>Patient: <strong>Rakesh Rajak</strong></span>
            </div>

            <div className="mt-2 overflow-x-auto rounded-lg border border-slate-200 bg-white">
              <table className="w-full text-left text-[10px]">
                <thead className="bg-slate-100 text-slate-700">
                  <tr>
                    <th className="px-2 py-1.5">Item</th>
                    {invoiceFormat.showBatch && <th className="px-2 py-1.5">Batch</th>}
                    {invoiceFormat.showExpiry && <th className="px-2 py-1.5">Exp</th>}
                    {invoiceFormat.showHsn && <th className="px-2 py-1.5">HSN</th>}
                    <th className="px-2 py-1.5">Qty</th>
                    {invoiceFormat.showMrp && <th className="px-2 py-1.5">MRP</th>}
                    <th className="px-2 py-1.5 text-right">Amt</th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-t border-slate-100">
                    <td className="px-2 py-1.5 font-medium">Dolo 650 mg Tab</td>
                    {invoiceFormat.showBatch && <td className="px-2 py-1.5 font-mono">DL24018</td>}
                    {invoiceFormat.showExpiry && <td className="px-2 py-1.5">09/27</td>}
                    {invoiceFormat.showHsn && <td className="px-2 py-1.5 font-mono">3004</td>}
                    <td className="px-2 py-1.5">5</td>
                    {invoiceFormat.showMrp && <td className="px-2 py-1.5">30.50</td>}
                    <td className="px-2 py-1.5 text-right font-semibold">₹140.00</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <div className="mt-2.5 flex items-center justify-between text-[10px] text-slate-600">
              <span>
                {invoiceFormat.showGstSplit ? 'CGST 6% + SGST 6% included' : 'GST included'}
              </span>
              <span className="text-xs font-bold text-slate-900">Total: ₹156.80</span>
            </div>

            {invoiceFormat.showRefillNote && (
              <div className="mt-2 rounded-lg bg-teal-50 px-2.5 py-1.5 text-[10px] text-teal-900">
                Refill reminder scheduled automatically for chronic courses.
              </div>
            )}

            <div className="mt-2.5 border-t border-slate-200 pt-2 text-[10px] text-slate-500">
              {invoiceFormat.footerNote}
            </div>
          </div>
        </div>
      </section>

      {/* Allowed WhatsApp Numbers RBAC Manager */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
        <div className="border-b border-slate-100 pb-3">
          <h2 className="text-sm font-bold text-slate-900">
            Allowed WhatsApp Staff Numbers (RBAC Guard)
          </h2>
          <p className="text-xs text-slate-500">
            Only numbers listed below can send Purchase Bill photos (Workflow A) or Voice Billing commands (Workflow B) to WhatsAppAgent.
          </p>
        </div>

        <div className="mt-4 space-y-2.5">
          {tenant.allowedWhatsAppNumbers.map((entry) => (
            <div
              key={entry.phone}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 px-4 py-3"
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold text-slate-900">{entry.name}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      entry.role === 'OWNER'
                        ? 'bg-teal-100 text-teal-800'
                        : 'bg-slate-100 text-slate-700'
                    }`}
                  >
                    {entry.role}
                  </span>
                </div>
                <div className="font-mono text-xs text-slate-500">+{entry.phone}</div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {entry.permissions.map((perm) => (
                    <span
                      key={perm}
                      className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600"
                    >
                      {perm}
                    </span>
                  ))}
                </div>
              </div>
              {entry.role !== 'OWNER' && (
                <button
                  type="button"
                  onClick={() => removeAllowedNumber(entry.phone)}
                  className="rounded-lg p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                  title="Revoke access"
                  aria-label={`Revoke access for ${entry.name}`}
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              )}
            </div>
          ))}
        </div>

        <form onSubmit={handleAddStaff} className="mt-4 flex flex-wrap items-end gap-2.5 border-t border-slate-100 pt-4 text-xs">
          <div className="min-w-[160px] flex-1">
            <label className="mb-1 block font-semibold text-slate-600">Staff Name</label>
            <input
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Suresh Pharmacist"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"
            />
          </div>
          <div className="min-w-[170px] flex-1">
            <label className="mb-1 block font-semibold text-slate-600">WhatsApp Number (with 91)</label>
            <input
              required
              value={newPhone}
              onChange={(e) => setNewPhone(e.target.value)}
              placeholder="919820012345"
              className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-sm outline-none focus:border-teal-500"
            />
          </div>
          <div>
            <label className="mb-1 block font-semibold text-slate-600">Role</label>
            <select
              value={newRole}
              onChange={(e) => setNewRole(e.target.value as StaffRole)}
              className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm"
            >
              <option value="STAFF">STAFF</option>
              <option value="OWNER">OWNER</option>
            </select>
          </div>
          <button
            type="submit"
            className="flex items-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-teal-700"
          >
            <Plus className="h-4 w-4" />
            Authorize Number
          </button>
        </form>
      </section>
    </div>
  );
};
