import React, { useMemo, useState } from 'react';
import {
  ArrowDownLeft,
  ArrowUpRight,
  Building2,
  Plus,
  Search,
  User,
  Wallet,
  X,
} from 'lucide-react';
import { useERP } from '../context/ERPContext';
import type { LedgerTransaction, LedgerType } from '../types/erp';

export const LedgersPage: React.FC = () => {
  const { dataset, recordLedgerPayment, addLedgerParty } = useERP();
  const [tab, setTab] = useState<'ALL' | LedgerType>('ALL');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>(dataset.ledgers[0]?.id || '');
  const [payAmount, setPayAmount] = useState('');
  const [payMode, setPayMode] = useState<LedgerTransaction['mode']>('UPI');
  const [payNote, setPayNote] = useState('');
  const [postingPayment, setPostingPayment] = useState(false);
  const [showAddParty, setShowAddParty] = useState(false);
  const [partyForm, setPartyForm] = useState({
    partyName: '',
    type: 'SUPPLIER' as LedgerType,
    phone: '',
    gstin: '',
    address: '',
  });

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return dataset.ledgers.filter((l) => {
      if (tab !== 'ALL' && l.type !== tab) return false;
      return !q || l.partyName.toLowerCase().includes(q) || l.phone.includes(q);
    });
  }, [dataset.ledgers, query, tab]);

  const activeLedger = dataset.ledgers.find((l) => l.id === selectedId) || filtered[0];

  const totalPayable = dataset.ledgers
    .filter((l) => l.type === 'SUPPLIER')
    .reduce((s, l) => s + Math.max(0, l.balance), 0);
  const totalReceivable = dataset.ledgers
    .filter((l) => l.type === 'CUSTOMER')
    .reduce((s, l) => s + Math.max(0, l.balance), 0);

  const handlePayment = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeLedger || postingPayment) return;
    const amt = Number(payAmount);
    if (!Number.isFinite(amt) || amt <= 0) return;

    setPostingPayment(true);
    try {
      recordLedgerPayment(activeLedger.id, amt, payMode, payNote.trim() || undefined);
      setPayAmount('');
      setPayNote('');
    } finally {
      setPostingPayment(false);
    }
  };

  const handleAddParty = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = partyForm.partyName.trim();
    const cleanPhone = partyForm.phone.replace(/\D/g, '');
    if (!cleanName || !cleanPhone) return;
    addLedgerParty({
      partyName: cleanName,
      type: partyForm.type,
      phone: cleanPhone,
      gstin: partyForm.gstin.trim() || undefined,
      address: partyForm.address.trim() || undefined,
    });
    setShowAddParty(false);
    setPartyForm({ partyName: '', type: 'SUPPLIER', phone: '', gstin: '', address: '' });
  };

  return (
    <div className="space-y-5">
      {/* Summary Strip */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            Supplier Payables
            <ArrowUpRight className="h-4 w-4 text-rose-500" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
            ₹{totalPayable.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
          </div>
        </div>
        <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            Customer Receivables (Udhari)
            <ArrowDownLeft className="h-4 w-4 text-emerald-600" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
            ₹{totalReceivable.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
          </div>
        </div>
        <div className="flex items-center justify-between rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
          <div>
            <div className="text-xs font-medium text-slate-500">Total Accounts</div>
            <div className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
              {dataset.ledgers.length}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setShowAddParty(true)}
            className="flex items-center gap-1.5 rounded-xl bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-700"
          >
            <Plus className="h-4 w-4" />
            New Party
          </button>
        </div>
      </div>

      {/* Split Panel */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Left List */}
        <div className="rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs lg:col-span-5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search supplier or customer..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm outline-none focus:border-teal-500 focus:bg-white"
            />
          </div>
          <div className="mt-3 flex gap-1.5">
            {(['ALL', 'SUPPLIER', 'CUSTOMER'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setTab(t)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  tab === t
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {t === 'ALL' ? 'All' : t === 'SUPPLIER' ? 'Suppliers' : 'Customers'}
              </button>
            ))}
          </div>

          <div className="mt-3 space-y-2">
            {filtered.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 py-8 text-center text-xs text-slate-500">
                No matching ledger accounts found.
              </div>
            ) : (
              filtered.map((party) => {
                const selected = activeLedger?.id === party.id;
                return (
                  <button
                    key={party.id}
                    type="button"
                    onClick={() => setSelectedId(party.id)}
                    className={`flex w-full items-center justify-between rounded-xl border p-3 text-left transition ${
                      selected
                        ? 'border-teal-500 bg-teal-50/70 ring-1 ring-teal-500/20'
                        : 'border-slate-200/80 hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <div
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                          party.type === 'SUPPLIER'
                            ? 'bg-indigo-50 text-indigo-700'
                            : 'bg-emerald-50 text-emerald-700'
                        }`}
                      >
                        {party.type === 'SUPPLIER' ? (
                          <Building2 className="h-4 w-4" />
                        ) : (
                          <User className="h-4 w-4" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="truncate text-sm font-semibold text-slate-900">
                          {party.partyName}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500">+{party.phone}</div>
                      </div>
                    </div>
                    <div className="ml-2 text-right">
                      <div
                        className={`text-sm font-bold tabular-nums ${
                          party.balance > 0
                            ? party.type === 'SUPPLIER'
                              ? 'text-rose-600'
                              : 'text-amber-700'
                            : 'text-emerald-600'
                        }`}
                      >
                        ₹{party.balance.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
                      </div>
                      <div className="text-[10px] font-medium uppercase text-slate-400">
                        {party.balance === 0
                          ? 'Settled'
                          : party.type === 'SUPPLIER'
                            ? 'Payable'
                            : 'Udhari'}
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right Detail */}
        <div className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs lg:col-span-7">
          {activeLedger ? (
            <div className="space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4 border-b border-slate-100 pb-4">
                <div>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider ${
                      activeLedger.type === 'SUPPLIER'
                        ? 'bg-indigo-50 text-indigo-700'
                        : 'bg-emerald-50 text-emerald-700'
                    }`}
                  >
                    {activeLedger.type}
                  </span>
                  <h2 className="mt-1.5 text-lg font-bold text-slate-900">
                    {activeLedger.partyName}
                  </h2>
                  <p className="text-xs text-slate-500">
                    +{activeLedger.phone}
                    {activeLedger.gstin ? ` • GSTIN: ${activeLedger.gstin}` : ''}
                  </p>
                  {activeLedger.address && (
                    <p className="mt-0.5 text-xs text-slate-400">{activeLedger.address}</p>
                  )}
                </div>
                <div className="rounded-xl bg-slate-50 px-4 py-3 text-right ring-1 ring-slate-200/80">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                    Current Balance
                  </div>
                  <div className="mt-0.5 text-2xl font-bold text-slate-900 tabular-nums">
                    ₹{activeLedger.balance.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
                  </div>
                </div>
              </div>

              {/* Record Payment */}
              <form
                onSubmit={handlePayment}
                className="flex flex-wrap items-end gap-2.5 rounded-xl bg-teal-50/60 p-3.5 ring-1 ring-teal-200/60"
              >
                <div className="min-w-[120px] flex-1">
                  <label className="mb-1 block text-[11px] font-semibold text-teal-900">
                    Record {activeLedger.type === 'SUPPLIER' ? 'Payout' : 'Receipt'} (₹)
                  </label>
                  <input
                    type="number"
                    min="1"
                    step="0.01"
                    required
                    value={payAmount}
                    onChange={(e) => setPayAmount(e.target.value)}
                    placeholder="Amount"
                    className="w-full rounded-lg border border-teal-200 bg-white px-3 py-1.5 text-sm outline-none focus:border-teal-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold text-teal-900">Mode</label>
                  <select
                    value={payMode}
                    onChange={(e) => setPayMode(e.target.value as LedgerTransaction['mode'])}
                    className="rounded-lg border border-teal-200 bg-white px-3 py-1.5 text-sm outline-none"
                  >
                    <option value="UPI">UPI</option>
                    <option value="CASH">CASH</option>
                    <option value="BANK_TRANSFER">NEFT / Bank</option>
                    <option value="CARD">Card</option>
                  </select>
                </div>
                <div className="min-w-[140px] flex-1">
                  <label className="mb-1 block text-[11px] font-semibold text-teal-900">Note</label>
                  <input
                    value={payNote}
                    onChange={(e) => setPayNote(e.target.value)}
                    placeholder="Ref / UTR number"
                    className="w-full rounded-lg border border-teal-200 bg-white px-3 py-1.5 text-sm outline-none focus:border-teal-500"
                  />
                </div>
                <button
                  type="submit"
                  disabled={postingPayment}
                  className="flex items-center gap-1.5 rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-50"
                >
                  <Wallet className="h-3.5 w-3.5" />
                  {postingPayment ? 'Posting...' : 'Post Entry'}
                </button>
              </form>

              {/* Transaction History */}
              <div>
                <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">
                  Transaction Audit Log
                </h3>
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="bg-slate-50 text-[11px] font-semibold text-slate-500">
                        <th className="px-3 py-2">Date</th>
                        <th className="px-3 py-2">Ref / Note</th>
                        <th className="px-3 py-2">Mode</th>
                        <th className="px-3 py-2 text-right">Debit (₹)</th>
                        <th className="px-3 py-2 text-right">Credit (₹)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {activeLedger.transactions.map((tx) => (
                        <tr key={tx.id}>
                          <td className="px-3 py-2.5 text-slate-500 tabular-nums">
                            {new Date(tx.date).toLocaleDateString('en-IN', {
                              day: '2-digit',
                              month: 'short',
                              year: 'numeric',
                            })}
                          </td>
                          <td className="px-3 py-2.5">
                            <div className="font-mono font-semibold text-slate-800">{tx.billRef}</div>
                            {tx.note && <div className="text-[11px] text-slate-500">{tx.note}</div>}
                          </td>
                          <td className="px-3 py-2.5">
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                              {tx.mode}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-medium text-rose-700 tabular-nums">
                            {tx.debit > 0 ? tx.debit.toFixed(2) : '—'}
                          </td>
                          <td className="px-3 py-2.5 text-right font-mono font-medium text-emerald-700 tabular-nums">
                            {tx.credit > 0 ? tx.credit.toFixed(2) : '—'}
                          </td>
                        </tr>
                      ))}
                      {activeLedger.transactions.length === 0 && (
                        <tr>
                          <td colSpan={5} className="px-3 py-8 text-center text-slate-400">
                            No transactions recorded yet.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          ) : (
            <div className="flex h-64 items-center justify-center text-sm text-slate-400">
              Select a party to view ledger history.
            </div>
          )}
        </div>
      </div>

      {/* Add Party Modal */}
      {showAddParty && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-slate-900">Create Ledger Account</h2>
              <button
                type="button"
                onClick={() => setShowAddParty(false)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100"
                aria-label="Close modal"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleAddParty} className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-semibold text-slate-600">Party Type</label>
                <select
                  value={partyForm.type}
                  onChange={(e) => setPartyForm({ ...partyForm, type: e.target.value as LedgerType })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                >
                  <option value="SUPPLIER">Supplier / Wholesaler</option>
                  <option value="CUSTOMER">Customer / Patient</option>
                </select>
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-600">Party Name *</label>
                <input
                  required
                  value={partyForm.partyName}
                  onChange={(e) => setPartyForm({ ...partyForm, partyName: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-600">Phone (with 91) *</label>
                <input
                  required
                  value={partyForm.phone}
                  onChange={(e) => setPartyForm({ ...partyForm, phone: e.target.value })}
                  placeholder="919820001122"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-600">GSTIN (optional)</label>
                <input
                  value={partyForm.gstin}
                  onChange={(e) => setPartyForm({ ...partyForm, gstin: e.target.value })}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-slate-600">Address (optional)</label>
                <input
                  value={partyForm.address}
                  onChange={(e) => setPartyForm({ ...partyForm, address: e.target.value })}
                  placeholder="Shop / area / city"
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddParty(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-semibold text-slate-600"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-teal-600 px-4 py-2 font-semibold text-white hover:bg-teal-700"
                >
                  Create Ledger
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
