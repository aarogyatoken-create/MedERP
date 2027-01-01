import React, { useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Bot,
  Check,
  CheckCircle2,
  Cpu,
  Plus,
  Power,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import { useERP } from '../context/ERPContext';
import { DYNAMIC_AGENT_TEMPLATES } from '../services/agentOrchestrator';
import type { ParsedBillPayload, ParsedPurchasePayload } from '../types/erp';

export const AgentsHubPage: React.FC = () => {
  const {
    dataset,
    confirmPendingTask,
    rejectPendingTask,
    toggleAgentStatus,
    hireNewAgent,
    removeDynamicAgent,
    runRefillReminderSweep,
  } = useERP();

  const [selectedAgentId, setSelectedAgentId] = useState(dataset.agents[0]?.id || '');
  const [showHireModal, setShowHireModal] = useState(false);
  const [submittingTaskId, setSubmittingTaskId] = useState<string | null>(null);
  const [customForm, setCustomForm] = useState({
    name: '',
    displayTitle: '',
    description: '',
    capabilities: '',
    model: 'gemini-2.5-flash',
  });

  const selectedAgent =
    dataset.agents.find((a) => a.id === selectedAgentId) || dataset.agents[0];
  const pendingTasks = dataset.pendingConfirmations.filter((p) => p.status === 'PENDING');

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

  const handleHireCustom = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customForm.name.trim()) return;
    hireNewAgent({
      name: customForm.name.trim(),
      displayTitle: customForm.displayTitle.trim() || customForm.name.trim(),
      description:
        customForm.description.trim() ||
        'Specialized autonomous sub-agent spawned by SupervisorAgent.',
      capabilities: customForm.capabilities
        .split(',')
        .map((c) => c.trim())
        .filter(Boolean),
      model: customForm.model,
    });
    setShowHireModal(false);
    setCustomForm({
      name: '',
      displayTitle: '',
      description: '',
      capabilities: '',
      model: 'gemini-2.5-flash',
    });
  };

  return (
    <div className="space-y-6">
      {/* Header Action Strip */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200/80 bg-white p-4 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-teal-600 text-white">
            <Cpu className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              SupervisorAgent Orchestrator • {dataset.agents.length} Agents Deployed
            </h2>
            <p className="text-xs text-slate-500">
              Live health monitor, confidence flags, human-in-the-loop approvals & dynamic hiring
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => runRefillReminderSweep()}
            className="rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Trigger Refill Check (C)
          </button>
          <button
            type="button"
            onClick={() => setShowHireModal(true)}
            className="flex items-center gap-1.5 rounded-xl bg-teal-600 px-4 py-2 text-xs font-semibold text-white shadow-xs hover:bg-teal-700"
          >
            <Plus className="h-4 w-4" />
            Hire New Agent
          </button>
        </div>
      </div>

      {/* Pending Confirmations Approval Queue */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-5 shadow-xs">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Pending Confirmations Queue ({pendingTasks.length})
            </h3>
            <p className="text-xs text-slate-500">
              OCR purchase bills & low-confidence parses require explicit approval before DB mutation
            </p>
          </div>
        </div>

        <div className="mt-4 space-y-3">
          {pendingTasks.length === 0 ? (
            <div className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-slate-200 bg-slate-50 py-6 text-xs font-medium text-slate-500">
              <CheckCircle2 className="h-4 w-4 text-emerald-500" />
              No tasks awaiting approval right now.
            </div>
          ) : (
            pendingTasks.map((task) => {
              const isPurchase = task.actionType === 'PURCHASE_UPDATE';
              const isBill = task.actionType === 'BILL_CREATE';
              const isBusy = submittingTaskId === task.id;
              const pur = isPurchase ? (task.parsedPayload as ParsedPurchasePayload) : null;
              const billPayload = isBill ? (task.parsedPayload as ParsedBillPayload) : null;

              return (
                <div
                  key={task.id}
                  className="rounded-xl border border-slate-200 bg-slate-50/60 p-4"
                >
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-[10px] font-bold text-white">
                          {task.id}
                        </span>
                        <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-bold text-teal-800">
                          {task.actionType}
                        </span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                            task.confidenceScore >= 90
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {task.confidenceScore}% confidence
                        </span>
                        <span className="text-[11px] text-slate-500">
                          by {task.requestedByName || task.requestedByPhone}
                        </span>
                      </div>
                      <p className="mt-2 text-xs leading-relaxed text-slate-700">
                        {task.summaryText}
                      </p>
                    </div>
                    <div className="flex shrink-0 gap-2">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleConfirm(task.id)}
                        className="flex items-center gap-1 rounded-lg bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-teal-700 disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Confirm & Execute
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleReject(task.id)}
                        className="flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                      >
                        <X className="h-3.5 w-3.5" />
                        Reject
                      </button>
                    </div>
                  </div>

                  {pur && Array.isArray(pur.items) && (
                    <div className="mt-3 flex flex-col gap-3 md:flex-row">
                      {pur.sourceImageUrl && (
                        <img
                          src={pur.sourceImageUrl}
                          alt="Scanned bill"
                          className="h-36 w-28 shrink-0 rounded-lg border border-slate-200 object-cover"
                        />
                      )}
                      <div className="flex-1 overflow-x-auto rounded-lg border border-slate-200 bg-white">
                        <table className="w-full text-left text-[11px]">
                          <thead className="bg-slate-50 text-[10px] font-semibold uppercase text-slate-500">
                            <tr>
                              <th className="px-3 py-1.5">Medicine</th>
                              <th className="px-3 py-1.5">Batch</th>
                              <th className="px-3 py-1.5">Exp</th>
                              <th className="px-3 py-1.5 text-right">Qty</th>
                              <th className="px-3 py-1.5 text-right">Rate</th>
                              <th className="px-3 py-1.5 text-right">Amount</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {pur.items.map((it, i) => (
                              <tr key={`${it.batchNo}-${it.name}-${i}`}>
                                <td className="px-3 py-1.5 font-medium text-slate-900">{it.name}</td>
                                <td className="px-3 py-1.5 font-mono text-slate-500">{it.batchNo}</td>
                                <td className="px-3 py-1.5 text-slate-500">{it.expiryDate.slice(0, 7)}</td>
                                <td className="px-3 py-1.5 text-right tabular-nums">{it.qty}</td>
                                <td className="px-3 py-1.5 text-right tabular-nums">₹{it.purchaseRate.toFixed(2)}</td>
                                <td className="px-3 py-1.5 text-right font-semibold tabular-nums">
                                  ₹{it.amount.toFixed(2)}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {billPayload && (
                    <div className="mt-3 rounded-lg border border-slate-200 bg-white p-3 text-xs text-slate-700">
                      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 font-medium">
                        <span>Patient: <strong className="text-slate-900">{billPayload.patientName}</strong></span>
                        <span>Mode: <strong className="text-slate-900">{billPayload.paymentMode}</strong></span>
                        {billPayload.doctorName && <span>Doctor: {billPayload.doctorName}</span>}
                      </div>
                      {billPayload.rawTranscript && (
                        <p className="mt-1.5 italic text-slate-500">"{billPayload.rawTranscript}"</p>
                      )}
                      {Array.isArray(billPayload.items) && billPayload.items.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {billPayload.items.map((it, idx) => (
                            <span
                              key={`${it.medicineId || it.name}-${idx}`}
                              className="rounded-md bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700"
                            >
                              {it.name} × {it.qty}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Agents Grid + Selected Log Inspector */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:col-span-7">
          {dataset.agents.map((ag) => {
            const selected = selectedAgent?.id === ag.id;
            return (
              <div
                key={ag.id}
                role="button"
                tabIndex={0}
                onClick={() => setSelectedAgentId(ag.id)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setSelectedAgentId(ag.id);
                  }
                }}
                className={`cursor-pointer rounded-2xl border bg-white p-4 shadow-xs transition focus:outline-none focus:ring-2 focus:ring-teal-500/30 ${
                  selected
                    ? 'border-teal-500 ring-2 ring-teal-500/15'
                    : 'border-slate-200/80 hover:border-teal-300'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2.5">
                    <div
                      className={`flex h-9 w-9 items-center justify-center rounded-xl ${
                        ag.isDynamic
                          ? 'bg-indigo-50 text-indigo-700'
                          : 'bg-teal-50 text-teal-700'
                      }`}
                    >
                      {ag.isDynamic ? <Sparkles className="h-4 w-4" /> : <Bot className="h-4 w-4" />}
                    </div>
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="text-sm font-bold text-slate-900">{ag.name}</span>
                        {ag.isDynamic && (
                          <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[9px] font-bold uppercase text-indigo-800">
                            Hired
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500">{ag.displayTitle}</div>
                    </div>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleAgentStatus(ag.id);
                      }}
                      className={`rounded-lg p-1.5 transition ${
                        ag.status === 'ACTIVE'
                          ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                          : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                      }`}
                      title="Toggle Active / Idle"
                    >
                      <Power className="h-3.5 w-3.5" />
                    </button>
                    {ag.isDynamic && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          removeDynamicAgent(ag.id);
                        }}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                        title="Remove hired sub-agent"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <p className="mt-2.5 text-xs leading-relaxed text-slate-600">{ag.description}</p>

                <div className="mt-3 flex flex-wrap gap-1">
                  {ag.capabilities.map((cap) => (
                    <span
                      key={cap}
                      className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600"
                    >
                      {cap}
                    </span>
                  ))}
                </div>

                <div className="mt-3.5 flex items-center justify-between border-t border-slate-100 pt-2.5 text-[11px] text-slate-500 tabular-nums">
                  <span className="flex items-center gap-1.5 font-semibold">
                    <span
                      className={`h-2 w-2 rounded-full ${
                        ag.status === 'ACTIVE' ? 'bg-emerald-500' : 'bg-slate-300'
                      }`}
                    />
                    {ag.status}
                  </span>
                  <span>
                    {ag.tasksCompleted} tasks • {ag.successRate}% ok • {ag.avgLatencyMs}ms
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Selected Agent Live Action Logs */}
        <section className="flex flex-col rounded-2xl border border-slate-200/80 bg-slate-900 p-4 text-slate-100 shadow-sm lg:col-span-5">
          {selectedAgent && (
            <>
              <div className="flex items-center justify-between border-b border-slate-800 pb-3">
                <div>
                  <div className="flex items-center gap-2">
                    <Activity className="h-4 w-4 text-teal-400" />
                    <h3 className="text-sm font-bold text-white">{selectedAgent.name} Logs</h3>
                  </div>
                  <div className="mt-0.5 font-mono text-[10px] text-slate-400">
                    model: {selectedAgent.model} • path: medicals/{dataset.tenant.medicalId}/ai_agents/{selectedAgent.id}/logs
                  </div>
                </div>
                <span className="rounded-full bg-teal-500/20 px-2 py-0.5 text-[10px] font-bold text-teal-300">
                  {selectedAgent.status}
                </span>
              </div>

              <div className="mt-3 flex-1 space-y-2.5 overflow-y-auto max-h-[460px] pr-1">
                {selectedAgent.logs.length === 0 ? (
                  <div className="rounded-xl bg-slate-800/60 p-4 text-center text-xs text-slate-400">
                    No execution logs recorded yet for {selectedAgent.name}.
                  </div>
                ) : (
                  selectedAgent.logs.map((log) => {
                    const color =
                      log.level === 'SUCCESS'
                        ? 'text-emerald-400'
                        : log.level === 'WARNING'
                          ? 'text-amber-400'
                          : log.level === 'ERROR'
                            ? 'text-rose-400'
                            : 'text-sky-400';
                    return (
                      <div
                        key={log.id}
                        className="rounded-xl bg-slate-800/80 p-3 font-mono text-[11px]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={`flex items-center gap-1 font-bold ${color}`}>
                            {log.level === 'WARNING' && <AlertTriangle className="h-3 w-3" />}
                            {log.level}
                          </span>
                          <span className="text-[10px] text-slate-400">
                            {new Date(log.timestamp).toLocaleTimeString('en-IN', {
                              hour: '2-digit',
                              minute: '2-digit',
                              second: '2-digit',
                            })}
                          </span>
                        </div>
                        <p className="mt-1 font-sans text-xs leading-relaxed text-slate-200">
                          {log.message}
                        </p>
                        {log.referenceId && (
                          <div className="mt-1 text-[10px] text-teal-400">ref: {log.referenceId}</div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}
        </section>
      </div>

      {/* Hire New Dynamic Sub-Agent Modal */}
      {showHireModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
          <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-slate-900">
                  + Hire Specialized Sub-Agent
                </h2>
                <p className="text-xs text-slate-500">
                  Dynamically register a new agent under SupervisorAgent in <span className="font-mono">ai_agents</span>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowHireModal(false)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* One-Click Presets */}
            <div className="mt-4">
              <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Recommended Pharmacy Specialists
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {DYNAMIC_AGENT_TEMPLATES.map((tpl) => {
                  const alreadyHired = dataset.agents.some((a) => a.name === tpl.name);
                  return (
                    <div
                      key={tpl.name}
                      className="flex flex-col justify-between rounded-xl border border-slate-200 p-3.5"
                    >
                      <div>
                        <div className="text-xs font-bold text-slate-900">{tpl.name}</div>
                        <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                          {tpl.description}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={alreadyHired}
                        onClick={() => {
                          hireNewAgent(tpl);
                          setShowHireModal(false);
                        }}
                        className="mt-3 rounded-lg bg-teal-600 py-1.5 text-xs font-semibold text-white hover:bg-teal-700 disabled:bg-slate-200 disabled:text-slate-500"
                      >
                        {alreadyHired ? 'Already Deployed' : `Hire ${tpl.name}`}
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Custom Sub-Agent Form */}
            <form onSubmit={handleHireCustom} className="mt-5 space-y-3 border-t border-slate-200 pt-4 text-xs">
              <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Or Configure Custom Sub-Agent
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block font-semibold text-slate-600">Agent ID / Name *</label>
                  <input
                    required
                    value={customForm.name}
                    onChange={(e) => setCustomForm({ ...customForm, name: e.target.value })}
                    placeholder="e.g. DiscountAuditAgent"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-slate-600">Model</label>
                  <select
                    value={customForm.model}
                    onChange={(e) => setCustomForm({ ...customForm, model: e.target.value })}
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm"
                  >
                    <option value="gemini-2.5-flash">gemini-2.5-flash</option>
                    <option value="gemini-2.5-pro">gemini-2.5-pro</option>
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block font-semibold text-slate-600">Mission / Prompt</label>
                  <textarea
                    rows={2}
                    value={customForm.description}
                    onChange={(e) => setCustomForm({ ...customForm, description: e.target.value })}
                    placeholder="Describe what this autonomous agent should monitor and automate..."
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="mb-1 block font-semibold text-slate-600">
                    Capabilities (comma-separated)
                  </label>
                  <input
                    value={customForm.capabilities}
                    onChange={(e) => setCustomForm({ ...customForm, capabilities: e.target.value })}
                    placeholder="Margin Check, WhatsApp Alert, Daily Report"
                    className="w-full rounded-lg border border-slate-200 px-3 py-2 text-sm outline-none focus:border-teal-500"
                  />
                </div>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowHireModal(false)}
                  className="rounded-lg border border-slate-200 px-4 py-2 font-semibold text-slate-600"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="rounded-lg bg-slate-900 px-4 py-2 font-semibold text-white hover:bg-slate-800"
                >
                  Spawn Custom Agent
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
