import React, { useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  Bot,
  Check,
  IndianRupee,
  MessageSquareText,
  Package,
  Send,
  ShieldAlert,
  X,
} from 'lucide-react';
import { useERP } from '../context/ERPContext';
import { WEEKLY_SALES_DATA } from '../data/mockData';
import { daysUntilDate, getExpiryAlerts, REF_TODAY } from '../services/agentOrchestrator';
import type { AppRoute, ParsedPurchasePayload } from '../types/erp';

interface DashboardPageProps {
  onNavigate: (route: AppRoute) => void;
}

export const DashboardPage: React.FC<DashboardPageProps> = ({ onNavigate }) => {
  const {
    dataset,
    confirmPendingTask,
    rejectPendingTask,
    runRefillReminderSweep,
    simulatePurchasePhotoWorkflow,
    simulateVoiceNoteBillingWorkflow,
  } = useERP();

  const [submittingTaskId, setSubmittingTaskId] = useState<string | null>(null);

  const saleBills = dataset.bills.filter((b) => b.type === 'SALE');
  const totalRevenue = saleBills.reduce((sum, b) => sum + b.grandTotal, 0);
  const pendingTasks = dataset.pendingConfirmations.filter((p) => p.status === 'PENDING');
  const alerts = getExpiryAlerts(dataset.inventory);
  const upcomingRefills = dataset.bills.filter(
    (b) =>
      b.type === 'SALE' &&
      b.refillReminderDate &&
      !b.refillReminderSent &&
      daysUntilDate(b.refillReminderDate, REF_TODAY) <= 5
  );
  const activeAgents = dataset.agents.filter((a) => a.status === 'ACTIVE').length;

  const handleConfirm = (taskId: string) => {
    if (submittingTaskId) return;
    setSubmittingTaskId(taskId);
    try {
      confirmPendingTask(taskId);
    } finally {
      setSubmittingTaskId(null);
    }
  };

  const handleReject = (taskId: string) => {
    if (submittingTaskId) return;
    setSubmittingTaskId(taskId);
    try {
      rejectPendingTask(taskId);
    } finally {
      setSubmittingTaskId(null);
    }
  };

  const kpis = [
    {
      label: 'Total Sales (All Active)',
      value: `₹${totalRevenue.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`,
      sub: `${saleBills.length} GST invoices`,
      icon: IndianRupee,
      tint: 'bg-teal-50 text-teal-700',
      onClick: () => onNavigate('billing'),
    },
    {
      label: 'Pending AI Confirmations',
      value: String(pendingTasks.length),
      sub: pendingTasks.length > 0 ? 'Needs approval' : 'Queues clear',
      icon: ShieldAlert,
      tint: pendingTasks.length > 0 ? 'bg-amber-50 text-amber-700' : 'bg-emerald-50 text-emerald-700',
      onClick: () => onNavigate('agents'),
    },
    {
      label: 'Low Stock / Exp <30d',
      value: `${alerts.lowStock.length} / ${alerts.expiring30.length}`,
      sub: `${alerts.expiring60.length} more in 60d`,
      icon: Package,
      tint: 'bg-rose-50 text-rose-700',
      onClick: () => onNavigate('inventory'),
    },
    {
      label: 'Upcoming Refills',
      value: String(upcomingRefills.length),
      sub: `${dataset.tenant.agentSettings.autoReminderDaysBefore}d before end`,
      icon: BellRing,
      tint: 'bg-sky-50 text-sky-700',
      onClick: () => onNavigate('whatsapp'),
    },
    {
      label: 'Active AI Agents',
      value: `${activeAgents} / ${dataset.agents.length}`,
      sub: 'Supervisor live',
      icon: Bot,
      tint: 'bg-emerald-50 text-emerald-700',
      onClick: () => onNavigate('agents'),
    },
  ];

  return (
    <div className="space-y-6">
      {/* Quick AI Workflow Trigger Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-teal-200/70 bg-gradient-to-r from-teal-700 via-teal-600 to-emerald-600 p-4 text-white shadow-sm">
        <div>
          <div className="text-sm font-bold">Zero Data-Entry Automation Console</div>
          <p className="mt-0.5 text-xs text-teal-50/90">
            Test the 3 core WhatsApp AI workflows live on <span className="font-mono">{dataset.tenant.medicalId}</span>
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              simulatePurchasePhotoWorkflow();
              onNavigate('whatsapp');
            }}
            className="rounded-lg bg-white/15 px-3 py-1.5 text-xs font-semibold text-white ring-1 ring-white/25 transition hover:bg-white/25"
          >
            Simulate Purchase Photo (A)
          </button>
          <button
            type="button"
            onClick={() => {
              simulateVoiceNoteBillingWorkflow();
              onNavigate('whatsapp');
            }}
            className="rounded-lg bg-white/15 px-3 py-1.5 text-xs font-semibold text-white ring-1 ring-white/25 transition hover:bg-white/25"
          >
            Simulate Voice Billing (B)
          </button>
          <button
            type="button"
            onClick={() => runRefillReminderSweep()}
            className="flex items-center gap-1.5 rounded-lg bg-white px-3 py-1.5 text-xs font-semibold text-teal-800 shadow-xs transition hover:bg-teal-50"
          >
            <Send className="h-3.5 w-3.5" />
            Run Refill Sweep (C)
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {kpis.map((kpi) => {
          const Icon = kpi.icon;
          return (
            <button
              key={kpi.label}
              type="button"
              onClick={kpi.onClick}
              className="group flex flex-col justify-between rounded-2xl border border-slate-200/80 bg-white p-4 text-left shadow-xs transition hover:-translate-y-0.5 hover:border-teal-300 hover:shadow-md"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-slate-500">{kpi.label}</span>
                <div className={`flex h-8 w-8 items-center justify-center rounded-xl ${kpi.tint}`}>
                  <Icon className="h-4 w-4" />
                </div>
              </div>
              <div className="mt-3 text-2xl font-bold tracking-tight text-slate-900 tabular-nums">
                {kpi.value}
              </div>
              <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                <span className="truncate">{kpi.sub}</span>
                <ArrowRight className="h-3.5 w-3.5 shrink-0 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-teal-600" />
              </div>
            </button>
          );
        })}
      </div>

      {/* Main Grid: Chart + Pending Confirmations */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* Sales Trend */}
        <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs lg:col-span-7">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900">7-Day Pharmacy Sales Revenue</h2>
              <p className="text-xs text-slate-500">Combined counter + WhatsApp AI-billed GST invoices</p>
            </div>
            <span className="rounded-full bg-emerald-50 px-2.5 py-1 text-[11px] font-semibold text-emerald-700">
              +18.4% vs last week
            </span>
          </div>
          <div className="mt-4 h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={WEEKLY_SALES_DATA} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="salesFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#0d9488" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="#0d9488" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                <XAxis dataKey="day" tick={{ fontSize: 12, fill: '#64748b' }} axisLine={false} tickLine={false} />
                <YAxis
                  tick={{ fontSize: 11, fill: '#64748b' }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) => `₹${(v / 1000).toFixed(0)}k`}
                />
                <Tooltip
                  formatter={(value: unknown) => [`₹${Number(value).toLocaleString('en-IN')}`, 'Sales']}
                  contentStyle={{
                    borderRadius: 12,
                    border: '1px solid #e2e8f0',
                    boxShadow: '0 4px 12px rgba(15,23,42,0.08)',
                    fontSize: 12,
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="sales"
                  stroke="#0d9488"
                  strokeWidth={2.5}
                  fillOpacity={1}
                  fill="url(#salesFill)"
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>

        {/* Pending AI Confirmations */}
        <section className="flex flex-col rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs lg:col-span-5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Pending AI Confirmations</h2>
              <p className="text-xs text-slate-500">Human-in-the-loop gate before DB writes</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('agents')}
              className="text-xs font-semibold text-teal-700 hover:underline"
            >
              Open Hub
            </button>
          </div>

          <div className="mt-4 flex-1 space-y-3">
            {pendingTasks.length === 0 ? (
              <div className="flex h-48 flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50 text-center">
                <Check className="h-7 w-7 text-emerald-500" />
                <div className="mt-2 text-sm font-semibold text-slate-800">All caught up!</div>
                <p className="mt-0.5 text-xs text-slate-500">
                  No pending purchase bills or low-confidence tasks.
                </p>
              </div>
            ) : (
              pendingTasks.map((task) => {
                const isPurchase = task.actionType === 'PURCHASE_UPDATE';
                const p = isPurchase ? (task.parsedPayload as ParsedPurchasePayload) : null;
                const isBusy = submittingTaskId === task.id;
                return (
                  <div
                    key={task.id}
                    className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[10px] font-bold text-amber-800">
                            {task.id}
                          </span>
                          <span className="text-[11px] font-semibold text-slate-700">
                            {isPurchase ? 'Purchase OCR' : 'Voice Bill'}
                          </span>
                        </div>
                        <p className="mt-1.5 text-xs leading-relaxed text-slate-600">
                          {task.summaryText}
                        </p>
                      </div>
                      <span
                        className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold tabular-nums ${
                          task.confidenceScore >= 90
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {task.confidenceScore}%
                      </span>
                    </div>
                    {p && typeof p.grandTotal === 'number' && (
                      <div className="mt-2 flex items-center justify-between rounded-lg bg-white px-2.5 py-1.5 text-[11px] ring-1 ring-slate-200/70">
                        <span className="text-slate-500">{p.items?.length || 0} batches • {p.invoiceNo}</span>
                        <span className="font-bold text-slate-900 tabular-nums">
                          ₹{p.grandTotal.toFixed(2)}
                        </span>
                      </div>
                    )}
                    <div className="mt-3 flex gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleConfirm(task.id)}
                        className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-teal-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-teal-700 disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Confirm & Update DB
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleReject(task.id)}
                        className="flex items-center justify-center rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600 transition hover:bg-rose-50 hover:text-rose-700 disabled:opacity-50"
                        title="Reject task"
                        aria-label={`Reject task ${task.id}`}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      </div>

      {/* Bottom Row: Refill Reminders + AI Agent Health */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs lg:col-span-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Upcoming Refill Reminders</h2>
              <p className="text-xs text-slate-500">Chronic courses detected automatically by BillingAgent</p>
            </div>
            <button
              type="button"
              onClick={() => runRefillReminderSweep()}
              className="flex items-center gap-1 rounded-lg bg-teal-50 px-2.5 py-1.5 text-xs font-semibold text-teal-700 transition hover:bg-teal-100"
            >
              <MessageSquareText className="h-3.5 w-3.5" />
              Send Due Reminders
            </button>
          </div>
          <div className="mt-4 space-y-2.5">
            {upcomingRefills.length === 0 ? (
              <div className="rounded-xl bg-slate-50 p-4 text-center text-xs text-slate-500">
                All due patient reminders have been dispatched on WhatsApp.
              </div>
            ) : (
              upcomingRefills.map((bill) => {
                const dLeft = daysUntilDate(bill.refillReminderDate!, REF_TODAY);
                return (
                  <div
                    key={bill.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-200/80 px-3.5 py-3"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900">{bill.patientName}</span>
                        <span className="font-mono text-[10px] text-slate-500">{bill.billNo}</span>
                      </div>
                      <div className="truncate text-xs text-slate-500">
                        {bill.refillCourseLabel || 'Chronic medicine course'}
                      </div>
                    </div>
                    <span
                      className={`shrink-0 rounded-full px-2.5 py-1 text-[11px] font-semibold tabular-nums ${
                        dLeft <= 0
                          ? 'bg-rose-100 text-rose-700'
                          : 'bg-amber-100 text-amber-800'
                      }`}
                    >
                      {dLeft <= 0 ? 'Due Today' : `In ${dLeft} day${dLeft > 1 ? 's' : ''}`}
                    </span>
                  </div>
                );
              })
            )}
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs lg:col-span-6">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Autonomous AI Fleet</h2>
              <p className="text-xs text-slate-500">5 core agents + dynamically hired specialists</p>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('agents')}
              className="text-xs font-semibold text-teal-700 hover:underline"
            >
              Manage Agents
            </button>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {dataset.agents.map((ag) => (
              <button
                key={ag.id}
                type="button"
                onClick={() => onNavigate('agents')}
                className="flex items-center justify-between rounded-xl border border-slate-200/80 px-3 py-2.5 text-left transition hover:border-teal-300 hover:bg-slate-50"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        ag.status === 'ACTIVE'
                          ? 'bg-emerald-500'
                          : ag.status === 'ERROR'
                            ? 'bg-rose-500'
                            : 'bg-slate-300'
                      }`}
                    />
                    <span className="truncate text-xs font-bold text-slate-900">{ag.name}</span>
                  </div>
                  <div className="mt-0.5 truncate text-[11px] text-slate-500 tabular-nums">
                    {ag.tasksCompleted} tasks • {ag.successRate}% ok
                  </div>
                </div>
                {ag.status === 'ERROR' && <AlertTriangle className="h-4 w-4 shrink-0 text-rose-500" />}
              </button>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
};
