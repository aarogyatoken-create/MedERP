import React, { useMemo, useState } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  Download,
  FileText,
  Plus,
  Printer,
  Trash2,
} from 'lucide-react';
import { useERP } from '../context/ERPContext';
import {
  calculateBillTotals,
  computeRefillSchedule,
  REF_TODAY,
} from '../services/agentOrchestrator';
import type { BillLineItem, BillRecord, PrinterType } from '../types/erp';

export const BillingPage: React.FC = () => {
  const { dataset, createSaleBill, downloadBillPdf, triggerPrintBill, pushToast } = useERP();
  const [format, setFormat] = useState<PrinterType>(dataset.tenant.profile.printerType);
  const [patientName, setPatientName] = useState('');
  const [patientPhone, setPatientPhone] = useState('');
  const [doctorName, setDoctorName] = useState('');
  const [paymentMode, setPaymentMode] = useState<BillRecord['paymentMode']>('UPI');
  const [sendToWa, setSendToWa] = useState(true);
  const [selectedMedId, setSelectedMedId] = useState(dataset.inventory[0]?.id || '');
  const [addQty, setAddQty] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const [lines, setLines] = useState<BillLineItem[]>([]);

  const [previewBill, setPreviewBill] = useState<BillRecord | null>(null);

  const totals = useMemo(() => calculateBillTotals(lines), [lines]);
  const refillPreview = useMemo(
    () =>
      computeRefillSchedule(
        lines,
        dataset.tenant.agentSettings.autoReminderDaysBefore,
        REF_TODAY
      ),
    [lines, dataset.tenant.agentSettings.autoReminderDaysBefore]
  );

  const saleSeq = useMemo(
    () => dataset.bills.filter((b) => b.type === 'SALE').length + 101,
    [dataset.bills]
  );

  const activePreview: BillRecord = previewBill || {
    id: 'draft-preview',
    billNo: `INV-2027-${String(saleSeq).padStart(4, '0')} (Draft)`,
    type: 'SALE',
    patientName: patientName.trim() || 'Walk-in Patient',
    patientPhone: patientPhone.replace(/\D/g, '') || '—',
    doctorName: doctorName.trim() || undefined,
    items: lines,
    subtotal: totals.subtotal,
    gstTotal: totals.gstTotal,
    grandTotal: totals.grandTotal,
    paymentMode,
    refillReminderDate: refillPreview.refillReminderDate,
    refillCourseLabel: refillPreview.refillCourseLabel,
    createdByAgent: 'BillingAgent',
    createdAt: new Date().toISOString(),
  };

  const handlePrefillSamplePatient = () => {
    setPreviewBill(null);
    setPatientName('Rajesh Patel');
    setPatientPhone('919819223344');
    setDoctorName('Dr. A. Kulkarni');
    setPaymentMode('UPI');

    const dolo = dataset.inventory.find((m) => m.id === 'med-dolo-650');
    const amlo = dataset.inventory.find((m) => m.id === 'med-amlo-5');
    const nextLines: BillLineItem[] = [];

    if (dolo && dolo.stockQty >= 2) {
      const amount = Number((dolo.sellingRate * 2).toFixed(2));
      nextLines.push({
        medicineId: dolo.id,
        name: dolo.name,
        batchNo: dolo.batchNo,
        expiry: dolo.expiryDate,
        hsnCode: dolo.hsnCode,
        qty: 2,
        mrp: dolo.mrp,
        rate: dolo.sellingRate,
        gstPercent: dolo.gstPercent,
        amount,
        gstAmount: Number(((amount * dolo.gstPercent) / 100).toFixed(2)),
      });
    }
    if (amlo && amlo.stockQty >= 1) {
      nextLines.push({
        medicineId: amlo.id,
        name: amlo.name,
        batchNo: amlo.batchNo,
        expiry: amlo.expiryDate,
        hsnCode: amlo.hsnCode,
        qty: 1,
        mrp: amlo.mrp,
        rate: amlo.sellingRate,
        gstPercent: amlo.gstPercent,
        amount: amlo.sellingRate,
        gstAmount: Number(((amlo.sellingRate * amlo.gstPercent) / 100).toFixed(2)),
        isChronic: true,
        courseDays: amlo.defaultCourseDays || 15,
      });
    }
    setLines(nextLines);
  };

  const handleAddLine = () => {
    const med = dataset.inventory.find((m) => m.id === selectedMedId);
    if (!med || addQty <= 0) return;

    const existingQty = lines.find((l) => l.medicineId === med.id)?.qty || 0;
    const requestedTotal = existingQty + addQty;

    if (med.stockQty <= 0) {
      pushToast({
        title: `${med.name} is out of stock`,
        description: `Batch ${med.batchNo} has 0 qty`,
        tone: 'error',
      });
      return;
    }

    if (requestedTotal > med.stockQty) {
      pushToast({
        title: `Insufficient stock for ${med.name}`,
        description: `Available: ${med.stockQty}, requested: ${requestedTotal}`,
        tone: 'warning',
      });
      return;
    }

    setPreviewBill(null);
    setLines((prev) => {
      const existing = prev.find((l) => l.medicineId === med.id);
      if (existing) {
        const nextQty = existing.qty + addQty;
        const amount = Number((med.sellingRate * nextQty).toFixed(2));
        return prev.map((l) =>
          l.medicineId === med.id
            ? {
                ...l,
                qty: nextQty,
                amount,
                gstAmount: Number(((amount * med.gstPercent) / 100).toFixed(2)),
              }
            : l
        );
      }
      const amount = Number((med.sellingRate * addQty).toFixed(2));
      return [
        ...prev,
        {
          medicineId: med.id,
          name: med.name,
          batchNo: med.batchNo,
          expiry: med.expiryDate,
          hsnCode: med.hsnCode,
          qty: addQty,
          mrp: med.mrp,
          rate: med.sellingRate,
          gstPercent: med.gstPercent,
          amount,
          gstAmount: Number(((amount * med.gstPercent) / 100).toFixed(2)),
          isChronic: med.isChronic,
          courseDays: med.isChronic ? med.defaultCourseDays || 30 : undefined,
        },
      ];
    });
    setAddQty(1);
  };

  const handleGenerateBill = () => {
    if (lines.length === 0 || submitting) return;

    const overStockItem = lines.find((line) => {
      const med = dataset.inventory.find((m) => m.id === line.medicineId);
      return !med || line.qty > med.stockQty;
    });
    if (overStockItem) {
      pushToast({
        title: `Stock check failed for ${overStockItem.name}`,
        description: 'Adjust quantities to match available inventory before billing',
        tone: 'error',
      });
      return;
    }

    setSubmitting(true);
    try {
      const created = createSaleBill({
        patientName,
        patientPhone,
        doctorName,
        paymentMode,
        items: lines,
        createdByAgent: 'BillingAgent',
        sendToWhatsApp: sendToWa,
      });
      setPreviewBill(created);
      setLines([]);
      setPatientName('');
      setPatientPhone('');
      setDoctorName('');
    } finally {
      setSubmitting(false);
    }
  };

  const handleBrowserPrint = () => {
    window.print();
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 xl:grid-cols-12">
        {/* Left: Bill Composer */}
        <section className="no-print space-y-4 rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs xl:col-span-6">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Create GST Invoice</h2>
              <p className="text-xs text-slate-500">Live batch lookup, GST breakup & chronic course detection</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handlePrefillSamplePatient}
                className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-semibold text-slate-600 hover:bg-slate-50"
              >
                Sample Patient
              </button>
              <div className="flex rounded-lg border border-slate-200 p-0.5 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setFormat('A4')}
                  className={`rounded-md px-2.5 py-1 transition ${
                    format === 'A4' ? 'bg-teal-600 text-white' : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  A4 GST
                </button>
                <button
                  type="button"
                  onClick={() => setFormat('80mm_thermal')}
                  className={`rounded-md px-2.5 py-1 transition ${
                    format === '80mm_thermal' ? 'bg-teal-600 text-white' : 'text-slate-600 hover:bg-slate-50'
                  }`}
                >
                  80mm Thermal
                </button>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Patient Name</label>
              <input
                value={patientName}
                placeholder="Walk-in Patient"
                onChange={(e) => {
                  setPreviewBill(null);
                  setPatientName(e.target.value);
                }}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">WhatsApp Phone</label>
              <input
                value={patientPhone}
                placeholder="9198XXXXXXXX"
                onChange={(e) => setPatientPhone(e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 font-mono text-sm outline-none focus:border-teal-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Doctor Name</label>
              <input
                value={doctorName}
                placeholder="Optional"
                onChange={(e) => setDoctorName(e.target.value)}
                className="w-full rounded-xl border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-600">Payment Mode</label>
              <select
                value={paymentMode}
                onChange={(e) => setPaymentMode(e.target.value as BillRecord['paymentMode'])}
                className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-teal-500"
              >
                <option value="UPI">UPI</option>
                <option value="CASH">Cash</option>
                <option value="CARD">Card</option>
                <option value="CREDIT">Credit (Udhari)</option>
              </select>
            </div>
          </div>

          {/* Add Medicine Row */}
          <div className="flex flex-wrap items-end gap-2 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-200/70">
            <div className="min-w-[180px] flex-1">
              <label className="mb-1 block text-[11px] font-semibold text-slate-600">
                Select Medicine (Live Batch)
              </label>
              <select
                value={selectedMedId}
                onChange={(e) => setSelectedMedId(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs outline-none"
              >
                {dataset.inventory.map((m) => (
                  <option key={m.id} value={m.id} disabled={m.stockQty <= 0}>
                    {m.name} — ₹{m.sellingRate} (Stock: {m.stockQty}, B: {m.batchNo})
                  </option>
                ))}
              </select>
            </div>
            <div className="w-20">
              <label className="mb-1 block text-[11px] font-semibold text-slate-600">Qty</label>
              <input
                type="number"
                min={1}
                value={addQty}
                onChange={(e) => setAddQty(Math.max(1, Number(e.target.value)))}
                className="w-full rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs outline-none"
              />
            </div>
            <button
              type="button"
              onClick={handleAddLine}
              className="flex items-center gap-1 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <Plus className="h-3.5 w-3.5" />
              Add
            </button>
          </div>

          {/* Line Items */}
          <div className="space-y-2">
            {lines.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 py-6 text-center text-xs text-slate-500">
                No medicines added yet. Select a batch above or click <strong>Sample Patient</strong>.
              </div>
            ) : (
              lines.map((item) => (
                <div
                  key={item.medicineId}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/90 px-3 py-2.5 text-xs"
                >
                  <div className="min-w-[160px] flex-1">
                    <div className="font-semibold text-slate-900">{item.name}</div>
                    <div className="font-mono text-[10px] text-slate-500">
                      B:{item.batchNo} • Exp:{item.expiry.slice(0, 7)} • HSN:{item.hsnCode} • GST:{item.gstPercent}%
                    </div>
                  </div>
                  {item.isChronic && (
                    <div className="flex items-center gap-1 rounded-lg bg-sky-50 px-2 py-1 text-[10px] font-semibold text-sky-800">
                      <CalendarClock className="h-3 w-3" />
                      <input
                        type="number"
                        min={3}
                        max={180}
                        value={item.courseDays || 15}
                        onChange={(e) =>
                          setLines((prev) =>
                            prev.map((l) =>
                              l.medicineId === item.medicineId
                                ? { ...l, courseDays: Math.max(3, Number(e.target.value) || 15) }
                                : l
                            )
                          )
                        }
                        className="w-10 rounded border border-sky-200 bg-white px-1 text-center"
                      />
                      d course
                    </div>
                  )}
                  <div className="text-right font-mono tabular-nums">
                    <div className="font-bold text-slate-900">
                      ₹{(item.amount + item.gstAmount).toFixed(2)}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {item.qty} × ₹{item.rate.toFixed(2)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLines((prev) => prev.filter((l) => l.medicineId !== item.medicineId))}
                    className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                    aria-label={`Remove ${item.name}`}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))
            )}
          </div>

          {refillPreview.refillReminderDate && (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900">
              <CalendarClock className="h-4 w-4 shrink-0 text-emerald-700" />
              <span>
                <strong>Auto Refill Scheduled:</strong> WhatsApp reminder on{' '}
                <strong className="font-mono">{refillPreview.refillReminderDate}</strong> (
                {dataset.tenant.agentSettings.autoReminderDaysBefore} days before course ends)
              </span>
            </div>
          )}

          <div className="flex items-center justify-between border-t border-slate-100 pt-3">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={sendToWa}
                onChange={(e) => setSendToWa(e.target.checked)}
                className="h-4 w-4 rounded accent-teal-600"
              />
              Send PDF invoice to patient WhatsApp
            </label>
            <div className="text-right">
              <div className="text-[11px] text-slate-500">Grand Total (incl. GST)</div>
              <div className="text-xl font-bold text-teal-700 tabular-nums">
                ₹{totals.grandTotal.toFixed(2)}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={handleGenerateBill}
              disabled={lines.length === 0 || submitting}
              className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-teal-700 disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" />
              {submitting ? 'Saving Bill...' : 'Save GST Bill & Deduct Stock'}
            </button>
            <button
              type="button"
              onClick={handleBrowserPrint}
              className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Printer className="h-4 w-4" />
              Print
            </button>
          </div>
        </section>

        {/* Right: Live Printable Invoice Preview (A4 or 80mm Thermal) */}
        <section className="xl:col-span-6">
          <div className="no-print mb-2 flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Live {format === '80mm_thermal' ? '80mm Thermal' : 'A4 GST'} Preview
            </span>
            {previewBill && (
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => downloadBillPdf(previewBill.id, format)}
                  className="flex items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-semibold text-teal-700 ring-1 ring-teal-200 hover:bg-teal-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  Download PDF
                </button>
              </div>
            )}
          </div>

          <div
            id="printable-invoice"
            className={`mx-auto rounded-2xl border border-slate-200 bg-white p-6 shadow-sm ${
              format === '80mm_thermal' ? 'thermal-80mm max-w-[320px] font-mono text-[11px]' : 'w-full text-xs'
            }`}
          >
            {/* Header */}
            <div
              className={
                format === '80mm_thermal'
                  ? 'border-b border-dashed border-slate-300 pb-3 text-center'
                  : 'flex items-start justify-between border-b border-slate-200 pb-4'
              }
            >
              <div>
                <div
                  className={
                    format === '80mm_thermal'
                      ? 'text-sm font-bold text-slate-900'
                      : 'text-lg font-bold text-slate-900'
                  }
                >
                  {dataset.tenant.profile.storeName}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500">{dataset.tenant.profile.address}</div>
                <div className="mt-1 text-[10px] font-medium text-slate-600">
                  DL: {dataset.tenant.profile.drugLicenseNo} | GSTIN: {dataset.tenant.profile.gstin}
                </div>
              </div>
              <div className={format === '80mm_thermal' ? 'mt-2 text-center' : 'text-right'}>
                <div className="text-xs font-bold uppercase tracking-wider text-teal-700">
                  GST Tax Invoice
                </div>
                <div className="mt-1 font-mono font-bold text-slate-900">{activePreview.billNo}</div>
                <div className="text-[11px] text-slate-500">
                  {new Date(activePreview.createdAt).toLocaleDateString('en-IN', {
                    day: '2-digit',
                    month: 'short',
                    year: 'numeric',
                  })}
                </div>
              </div>
            </div>

            {/* Patient */}
            <div className="mt-3 flex flex-wrap justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2 text-[11px]">
              <div>
                <span className="text-slate-400">Patient:</span>{' '}
                <strong className="text-slate-900">{activePreview.patientName}</strong>
                {activePreview.patientPhone !== '—' && ` (+${activePreview.patientPhone})`}
              </div>
              <div>
                <span className="text-slate-400">Mode:</span>{' '}
                <strong className="text-slate-900">{activePreview.paymentMode}</strong>
              </div>
            </div>

            {/* Table */}
            <div className="mt-4 overflow-x-auto">
              <table className="w-full text-left text-[11px]">
                <thead>
                  <tr className="border-b border-slate-200 text-[10px] font-bold uppercase text-slate-500">
                    <th className="py-1.5">Medicine / Batch</th>
                    {format === 'A4' && <th className="py-1.5">HSN</th>}
                    {format === 'A4' && <th className="py-1.5">Exp</th>}
                    <th className="py-1.5 text-right">Qty</th>
                    <th className="py-1.5 text-right">GST</th>
                    <th className="py-1.5 text-right">Amt</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activePreview.items.map((it, idx) => (
                    <tr key={`${it.medicineId}-${idx}`}>
                      <td className="py-2 pr-2">
                        <div className="font-semibold text-slate-900">{it.name}</div>
                        <div className="text-[10px] text-slate-400">B: {it.batchNo}</div>
                      </td>
                      {format === 'A4' && <td className="py-2 font-mono text-slate-500">{it.hsnCode}</td>}
                      {format === 'A4' && <td className="py-2 text-slate-500">{it.expiry.slice(0, 7)}</td>}
                      <td className="py-2 text-right tabular-nums">{it.qty}</td>
                      <td className="py-2 text-right tabular-nums">{it.gstPercent}%</td>
                      <td className="py-2 text-right font-semibold text-slate-900 tabular-nums">
                        ₹{(it.amount + it.gstAmount).toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Totals */}
            <div className="mt-4 space-y-1 border-t border-slate-200 pt-3 text-[11px] tabular-nums">
              <div className="flex justify-between text-slate-600">
                <span>Taxable Subtotal</span>
                <span>₹{activePreview.subtotal.toFixed(2)}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>CGST + SGST</span>
                <span>₹{activePreview.gstTotal.toFixed(2)}</span>
              </div>
              <div className="flex justify-between border-t border-dashed border-slate-300 pt-2 text-sm font-bold text-slate-900">
                <span>Grand Total</span>
                <span className="text-teal-700">₹{activePreview.grandTotal.toFixed(2)}</span>
              </div>
            </div>

            {activePreview.refillReminderDate && (
              <div className="mt-3 whitespace-nowrap rounded-lg bg-teal-50 px-2.5 py-1.5 text-center text-[10px] font-semibold text-teal-800">
                Refill Reminder: {activePreview.refillReminderDate}
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Recent Bills Table */}
      <section className="no-print overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs">
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2">
            <FileText className="h-4 w-4 text-teal-600" />
            <h2 className="text-sm font-bold text-slate-900">Recent Bills & Print Queue</h2>
          </div>
          <span className="text-xs text-slate-500">{dataset.bills.length} total records</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="px-4 py-2.5">Bill No</th>
                <th className="px-4 py-2.5">Type</th>
                <th className="px-4 py-2.5">Patient / Supplier</th>
                <th className="px-4 py-2.5">Created By</th>
                <th className="px-4 py-2.5">Refill Date</th>
                <th className="px-4 py-2.5 text-right">Total (₹)</th>
                <th className="px-4 py-2.5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {dataset.bills.map((bill) => (
                <tr key={bill.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-mono font-bold text-slate-900">{bill.billNo}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        bill.type === 'SALE'
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-indigo-50 text-indigo-700'
                      }`}
                    >
                      {bill.type}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-semibold text-slate-900">{bill.patientName}</div>
                    <div className="text-[11px] text-slate-400">{bill.paymentMode}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                      {bill.createdByAgent}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-mono text-slate-600">
                    {bill.refillReminderDate ? (
                      <span className={bill.refillReminderSent ? 'text-emerald-600' : 'text-amber-700'}>
                        {bill.refillReminderDate} {bill.refillReminderSent ? '✓' : '•'}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="px-4 py-3 text-right font-mono font-bold text-slate-900 tabular-nums">
                    ₹{bill.grandTotal.toFixed(2)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => downloadBillPdf(bill.id, format)}
                        className="rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                        title="Download PDF"
                      >
                        <Download className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => triggerPrintBill(bill.id, format)}
                        className="flex items-center gap-1 rounded-lg bg-teal-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-teal-700"
                        title="One-Click Print"
                      >
                        <Printer className="h-3.5 w-3.5" />
                        Print
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
