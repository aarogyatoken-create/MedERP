import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Minus,
  PackagePlus,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { useERP } from '../context/ERPContext';
import { daysUntilDate, getExpiryAlerts, REF_TODAY } from '../services/agentOrchestrator';
import type { MedicineItem } from '../types/erp';

type StockFilter = 'ALL' | 'LOW_STOCK' | 'EXP_30' | 'EXP_60' | 'EXP_90' | 'CHRONIC';

export const InventoryPage: React.FC = () => {
  const { dataset, adjustStock, upsertMedicine, pushToast } = useERP();
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<StockFilter>('ALL');
  const [showAdd, setShowAdd] = useState(false);

  const suppliers = useMemo(
    () => dataset.ledgers.filter((l) => l.type === 'SUPPLIER'),
    [dataset.ledgers]
  );

  const [form, setForm] = useState({
    name: '',
    salt: '',
    batchNo: '',
    expiryDate: '2028-06-30',
    hsnCode: '30049099',
    mrp: 100,
    purchaseRate: 70,
    sellingRate: 92,
    gstPercent: 12 as 0 | 5 | 12 | 18,
    stockQty: 50,
    reorderLevel: 20,
    supplierId: suppliers[0]?.id || 'led-apollo',
    isChronic: false,
    defaultCourseDays: 30,
  });

  const alerts = useMemo(() => getExpiryAlerts(dataset.inventory, REF_TODAY), [dataset.inventory]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return dataset.inventory.filter((m) => {
      const matchesQ =
        !q ||
        m.name.toLowerCase().includes(q) ||
        m.salt.toLowerCase().includes(q) ||
        m.batchNo.toLowerCase().includes(q) ||
        m.hsnCode.toLowerCase().includes(q);
      if (!matchesQ) return false;

      const d = daysUntilDate(m.expiryDate, REF_TODAY);
      if (filter === 'LOW_STOCK') return m.stockQty <= m.reorderLevel;
      if (filter === 'EXP_30') return d <= 30;
      if (filter === 'EXP_60') return d > 30 && d <= 60;
      if (filter === 'EXP_90') return d > 60 && d <= 90;
      if (filter === 'CHRONIC') return Boolean(m.isChronic);
      return true;
    });
  }, [dataset.inventory, filter, query]);

  const tabs: Array<{ id: StockFilter; label: string; count: number }> = [
    { id: 'ALL', label: 'All Stock', count: dataset.inventory.length },
    { id: 'LOW_STOCK', label: 'Low Stock', count: alerts.lowStock.length },
    { id: 'EXP_30', label: 'Exp ≤30d', count: alerts.expiring30.length + alerts.expired.length },
    { id: 'EXP_60', label: 'Exp 31–60d', count: alerts.expiring60.length },
    { id: 'EXP_90', label: 'Exp 61–90d', count: alerts.expiring90.length },
    { id: 'CHRONIC', label: 'Chronic', count: dataset.inventory.filter((m) => m.isChronic).length },
  ];

  const handleSaveNew = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = form.name.trim();
    const cleanBatch = form.batchNo.trim().toUpperCase();
    if (!cleanName || !cleanBatch) return;

    if (Number(form.sellingRate) <= 0 || Number(form.mrp) <= 0) {
      pushToast({
        title: 'Invalid pricing',
        description: 'MRP and Selling Rate must be greater than 0',
        tone: 'error',
      });
      return;
    }

    const item: MedicineItem = {
      id: `med-${Date.now()}`,
      name: cleanName,
      salt: form.salt.trim() || 'Standard Formulation',
      batchNo: cleanBatch,
      expiryDate: form.expiryDate,
      hsnCode: form.hsnCode.trim() || '30049099',
      mrp: Math.max(0, Number(form.mrp) || 0),
      purchaseRate: Math.max(0, Number(form.purchaseRate) || 0),
      sellingRate: Math.max(0, Number(form.sellingRate) || 0),
      gstPercent: form.gstPercent,
      stockQty: Math.max(0, Number(form.stockQty) || 0),
      reorderLevel: Math.max(0, Number(form.reorderLevel) || 0),
      supplierId: form.supplierId || suppliers[0]?.id || 'led-apollo',
      isChronic: form.isChronic,
      defaultCourseDays: form.isChronic ? Math.max(1, Number(form.defaultCourseDays) || 30) : undefined,
    };
    upsertMedicine(item);
    setShowAdd(false);
    setForm((prev) => ({ ...prev, name: '', salt: '', batchNo: '' }));
  };

  return (
    <div className="space-y-5">
      {/* Alert Banner */}
      {(alerts.expiring30.length > 0 || alerts.expired.length > 0 || alerts.lowStock.length > 0) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs text-amber-900">
          <div className="flex items-center gap-2 font-medium">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
            <span>
              <strong>StockAgent Alert:</strong> {alerts.expiring30.length + alerts.expired.length} batch(es)
              expired or expiring within 30 days ({alerts.expired.length} expired) and{' '}
              {alerts.lowStock.length} medicine(s) below reorder threshold.
            </span>
          </div>
          <button
            type="button"
            onClick={() => setFilter('EXP_30')}
            className="font-semibold text-amber-800 underline hover:text-amber-950"
          >
            Inspect expiring
          </button>
        </div>
      )}

      {/* Toolbar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative max-w-md flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search medicine, salt, batch, or HSN..."
            className="w-full rounded-xl border border-slate-200 bg-white py-2.5 pl-9 pr-3 text-sm outline-none transition focus:border-teal-500 focus:ring-2 focus:ring-teal-500/20"
          />
        </div>
        <button
          type="button"
          onClick={() => setShowAdd(true)}
          className="flex items-center justify-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2.5 text-sm font-semibold text-white shadow-xs transition hover:bg-teal-700"
        >
          <PackagePlus className="h-4 w-4" />
          Add Medicine Batch
        </button>
      </div>

      {/* Filter Tabs */}
      <div className="flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setFilter(t.id)}
            className={`rounded-full px-3.5 py-1.5 text-xs font-semibold transition ${
              filter === t.id
                ? 'bg-slate-900 text-white shadow-xs'
                : 'border border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
            }`}
          >
            {t.label}{' '}
            <span className={`ml-1 tabular-nums ${filter === t.id ? 'text-teal-300' : 'text-slate-400'}`}>
              {t.count}
            </span>
          </button>
        ))}
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <th className="px-4 py-3">Medicine & Salt</th>
                <th className="px-4 py-3">Batch / HSN</th>
                <th className="px-4 py-3">Expiry</th>
                <th className="px-4 py-3 text-right">MRP / Rate</th>
                <th className="px-4 py-3 text-right">GST</th>
                <th className="px-4 py-3 text-center">Stock Qty</th>
                <th className="px-4 py-3 text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((med) => {
                const daysLeft = daysUntilDate(med.expiryDate, REF_TODAY);
                const isLow = med.stockQty <= med.reorderLevel;
                const isExpired = daysLeft < 0;
                const expSoon = daysLeft <= 30;
                return (
                  <tr key={med.id} className="hover:bg-slate-50/70">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-900">{med.name}</span>
                        {med.isChronic && (
                          <span className="rounded bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-700 ring-1 ring-sky-200/60">
                            Chronic{med.defaultCourseDays ? ` · ${med.defaultCourseDays}d` : ''}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500">{med.salt}</div>
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-slate-600">
                      <div className="font-semibold text-slate-800">{med.batchNo}</div>
                      <div className="text-[11px] text-slate-400">HSN {med.hsnCode}</div>
                    </td>
                    <td className="px-4 py-3 text-xs tabular-nums">
                      <div className={expSoon ? 'font-bold text-rose-600' : 'text-slate-700'}>
                        {med.expiryDate}
                      </div>
                      <div className={`text-[11px] ${expSoon ? 'text-rose-500' : 'text-slate-400'}`}>
                        {isExpired ? 'Expired' : `${daysLeft}d left`}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right text-xs tabular-nums">
                      <div className="font-semibold text-slate-900">₹{med.sellingRate.toFixed(2)}</div>
                      <div className="text-[11px] text-slate-400">MRP ₹{med.mrp.toFixed(2)}</div>
                    </td>
                    <td className="px-4 py-3 text-right text-xs font-medium text-slate-600 tabular-nums">
                      {med.gstPercent}%
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => adjustStock(med.id, -1, 'Manual decrement')}
                          className="rounded-md border border-slate-200 p-1 text-slate-500 hover:bg-slate-100"
                          title="Decrease stock"
                          aria-label={`Decrease stock for ${med.name}`}
                        >
                          <Minus className="h-3 w-3" />
                        </button>
                        <span
                          className={`min-w-[2.5rem] text-center font-mono text-sm font-bold tabular-nums ${
                            isLow ? 'text-amber-700' : 'text-slate-900'
                          }`}
                        >
                          {med.stockQty}
                        </span>
                        <button
                          type="button"
                          onClick={() => adjustStock(med.id, 10, 'Manual restock +10')}
                          className="rounded-md border border-slate-200 p-1 text-slate-500 hover:bg-teal-50 hover:text-teal-700"
                          title="Add 10 units"
                          aria-label={`Add 10 units for ${med.name}`}
                        >
                          <Plus className="h-3 w-3" />
                        </button>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {isExpired ? (
                        <span className="inline-flex rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
                          Expired
                        </span>
                      ) : expSoon ? (
                        <span className="inline-flex rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-700">
                          Expiring Soon
                        </span>
                      ) : isLow ? (
                        <span className="inline-flex rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
                          Low Stock
                        </span>
                      ) : (
                        <span className="inline-flex rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">
                          Healthy
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-400">
                    No medicines match this filter.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Add Medicine Modal */}
      {showAdd && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-lg rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Add Medicine Batch</h2>
              <button
                type="button"
                onClick={() => setShowAdd(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
                aria-label="Close modal"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleSaveNew} className="mt-4 grid grid-cols-2 gap-3 text-xs">
              <div className="col-span-2">
                <label className="mb-1 block font-semibold text-slate-600">Medicine Name *</label>
                <input
                  required
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g. Crocin Advance 500mg"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"
                />
              </div>
              <div className="col-span-2">
                <label className="mb-1 block font-semibold text-slate-600">Salt / Composition</label>
                <input
                  value={form.salt}
                  onChange={(e) => setForm({ ...form, salt: e.target.value })}
                  placeholder="Paracetamol 500mg"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-600">Batch No *</label>
                <input
                  required
                  value={form.batchNo}
                  onChange={(e) => setForm({ ...form, batchNo: e.target.value })}
                  placeholder="CR27001"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-600">Expiry Date</label>
                <input
                  type="date"
                  value={form.expiryDate}
                  onChange={(e) => setForm({ ...form, expiryDate: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-600">Supplier</label>
                <select
                  value={form.supplierId}
                  onChange={(e) => setForm({ ...form, supplierId: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-teal-500"
                >
                  {suppliers.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.partyName}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-600">HSN Code</label>
                <input
                  value={form.hsnCode}
                  onChange={(e) => setForm({ ...form, hsnCode: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-600">MRP (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  value={form.mrp}
                  onChange={(e) => setForm({ ...form, mrp: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-600">Purchase Rate (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  value={form.purchaseRate}
                  onChange={(e) => setForm({ ...form, purchaseRate: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-600">Selling Rate (₹)</label>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  value={form.sellingRate}
                  onChange={(e) => setForm({ ...form, sellingRate: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-600">Opening Qty</label>
                <input
                  type="number"
                  min={0}
                  value={form.stockQty}
                  onChange={(e) => setForm({ ...form, stockQty: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-600">Reorder Level</label>
                <input
                  type="number"
                  min={0}
                  value={form.reorderLevel}
                  onChange={(e) => setForm({ ...form, reorderLevel: Number(e.target.value) })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-600">GST %</label>
                <select
                  value={form.gstPercent}
                  onChange={(e) =>
                    setForm({ ...form, gstPercent: Number(e.target.value) as 0 | 5 | 12 | 18 })
                  }
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm outline-none focus:border-teal-500"
                >
                  <option value={0}>0%</option>
                  <option value={5}>5%</option>
                  <option value={12}>12%</option>
                  <option value={18}>18%</option>
                </select>
              </div>
              <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 pt-1">
                <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
                  <input
                    id="chk-chronic"
                    type="checkbox"
                    checked={form.isChronic}
                    onChange={(e) => setForm({ ...form, isChronic: e.target.checked })}
                    className="h-4 w-4 rounded accent-teal-600"
                  />
                  Chronic medicine (auto-schedule patient refill reminders)
                </label>
                {form.isChronic && (
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] text-slate-500">Course:</span>
                    <input
                      type="number"
                      min={1}
                      max={365}
                      value={form.defaultCourseDays}
                      onChange={(e) =>
                        setForm({ ...form, defaultCourseDays: Math.max(1, Number(e.target.value) || 30) })
                      }
                      className="w-16 rounded-lg border border-slate-200 px-2 py-1 text-center text-xs"
                    />
                    <span className="text-[11px] text-slate-500">days</span>
                  </div>
                )}
              </div>
              <div className="col-span-2 mt-2 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAdd(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-700"
                >
                  Save Batch
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
