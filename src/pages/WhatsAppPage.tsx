import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  CalendarClock,
  Check,
  CheckCheck,
  Download,
  FileText,
  Mic,
  PauseCircle,
  Play,
  PlayCircle,
  Printer,
  Search,
  Send,
  ShieldCheck,
  Smile,
  Sparkles,
  User,
  Wallet,
  X,
} from 'lucide-react';
import { useERP } from '../context/ERPContext';
import { daysUntilDate, REF_TODAY } from '../services/agentOrchestrator';
import type { ChatMessage, ParsedPurchasePayload } from '../types/erp';

type ChatFilter = 'ALL' | 'STAFF' | 'PATIENTS' | 'PENDING_AI';

const EMOJIS = ['🙏', '✅', '💊', '📄', '👍', '😊', '⏳', '📞', '❤️', '🔔', '🏥', '🧾'];

function formatTime(iso: string) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });
}

/**
 * Simple WhatsApp bold markdown (*text*) renderer
 */
function renderWaText(text: string) {
  const parts = text.split(/(\*[^*\n]+\*)/g);
  return parts.map((part, idx) =>
    part.startsWith('*') && part.endsWith('*') ? (
      <strong key={idx} className="font-semibold">
        {part.slice(1, -1)}
      </strong>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export const WhatsAppPage: React.FC = () => {
  const {
    dataset,
    sendChatMessage,
    toggleChatAiPaused,
    markChatRead,
    confirmPendingTask,
    rejectPendingTask,
    downloadBillPdf,
    triggerPrintBill,
    simulatePurchasePhotoWorkflow,
    simulateVoiceNoteBillingWorkflow,
    runRefillReminderSweep,
  } = useERP();

  const [selectedPhone, setSelectedPhone] = useState(dataset.chats[0]?.contactPhone || '');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<ChatFilter>('ALL');
  const [draft, setDraft] = useState('');
  const [showEmoji, setShowEmoji] = useState(false);
  const [sendAsInbound, setSendAsInbound] = useState(false);
  const [playingAudioId, setPlayingAudioId] = useState<string | null>(null);
  const [zoomImage, setZoomImage] = useState<string | null>(null);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const hasMountedScrollRef = useRef(false);

  const pendingTaskByPhone = useMemo(() => {
    const map = new Map<string, number>();
    dataset.pendingConfirmations
      .filter((t) => t.status === 'PENDING')
      .forEach((t) => {
        map.set(t.requestedByPhone, (map.get(t.requestedByPhone) || 0) + 1);
      });
    return map;
  }, [dataset.pendingConfirmations]);

  const filteredChats = useMemo(() => {
    const q = search.trim().toLowerCase();
    return dataset.chats
      .filter((c) => {
        const matchesQ =
          !q ||
          c.contactName.toLowerCase().includes(q) ||
          c.contactPhone.includes(q) ||
          c.lastMessage.toLowerCase().includes(q);
        if (!matchesQ) return false;
        if (filter === 'STAFF') return c.isAllowedStaff;
        if (filter === 'PATIENTS') return c.isPatient;
        if (filter === 'PENDING_AI') return (pendingTaskByPhone.get(c.contactPhone) || 0) > 0;
        return true;
      })
      .sort((a, b) => new Date(b.lastTimestamp).getTime() - new Date(a.lastTimestamp).getTime());
  }, [dataset.chats, filter, pendingTaskByPhone, search]);

  const activeChat = dataset.chats.find((c) => c.contactPhone === selectedPhone) || filteredChats[0];

  const activeLedger = useMemo(() => {
    if (!activeChat) return undefined;
    return dataset.ledgers.find(
      (l) => l.id === activeChat.linkedLedgerId || l.phone === activeChat.contactPhone
    );
  }, [activeChat, dataset.ledgers]);

  const activeBills = useMemo(() => {
    if (!activeChat) return [];
    return dataset.bills.filter((b) => b.patientPhone === activeChat.contactPhone);
  }, [activeChat, dataset.bills]);

  const activeRefills = useMemo(
    () => activeBills.filter((b) => b.refillReminderDate && !b.refillReminderSent),
    [activeBills]
  );

  const activePendingTasks = useMemo(() => {
    if (!activeChat) return [];
    return dataset.pendingConfirmations.filter(
      (t) => t.requestedByPhone === activeChat.contactPhone && t.status === 'PENDING'
    );
  }, [activeChat, dataset.pendingConfirmations]);

  useEffect(() => {
    const behavior = hasMountedScrollRef.current ? 'smooth' : 'auto';
    hasMountedScrollRef.current = true;
    messagesEndRef.current?.scrollIntoView({ behavior });
  }, [activeChat?.messages.length, activeChat?.contactPhone]);

  useEffect(() => {
    if (!zoomImage) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setZoomImage(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [zoomImage]);

  const handleConfirm = (taskId: string) => {
    if (busyTaskId) return;
    setBusyTaskId(taskId);
    try {
      confirmPendingTask(taskId);
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleReject = (taskId: string) => {
    if (busyTaskId) return;
    setBusyTaskId(taskId);
    try {
      rejectPendingTask(taskId);
    } finally {
      setBusyTaskId(null);
    }
  };

  const handleSelectChat = (phone: string) => {
    setSelectedPhone(phone);
    markChatRead(phone);
    setShowEmoji(false);
  };

  const handleSend = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeChat || !draft.trim()) return;
    sendChatMessage(activeChat.contactPhone, draft, sendAsInbound);
    setDraft('');
    setShowEmoji(false);
  };

  const renderStatusTicks = (status: ChatMessage['status']) => {
    if (status === 'read') return <CheckCheck className="h-3.5 w-3.5 text-sky-500" />;
    if (status === 'delivered') return <CheckCheck className="h-3.5 w-3.5 text-slate-400" />;
    return <Check className="h-3.5 w-3.5 text-slate-400" />;
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-white lg:flex-row">
      {/* LEFT PANEL: Searchable Chat List */}
      <aside className="flex w-full shrink-0 flex-col border-b border-slate-200 bg-white lg:w-72 lg:border-b-0 lg:border-r">
        <div className="space-y-2.5 border-b border-slate-200 p-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search chats or phone..."
              className="w-full rounded-xl bg-slate-100 py-2 pl-9 pr-3 text-xs outline-none transition focus:bg-white focus:ring-2 focus:ring-teal-500/30"
            />
          </div>
          <div className="flex flex-wrap gap-1">
            {(
              [
                ['ALL', 'All'],
                ['STAFF', 'Staff'],
                ['PATIENTS', 'Patients'],
                ['PENDING_AI', 'Pending AI'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setFilter(id)}
                className={`shrink-0 rounded-full px-2.5 py-1 text-[10px] font-semibold transition ${
                  filter === id
                    ? 'bg-teal-600 text-white'
                    : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Demo Workflow Triggers */}
        <div className="flex gap-1.5 border-b border-slate-100 bg-slate-50 px-3 py-2">
          <button
            type="button"
            onClick={simulatePurchasePhotoWorkflow}
            className="flex-1 rounded-lg bg-white px-2 py-1 text-[10px] font-semibold text-teal-800 ring-1 ring-slate-200 hover:bg-teal-50"
            title="Simulate Owner sending Purchase Bill Photo"
          >
            + Photo Bill
          </button>
          <button
            type="button"
            onClick={() => simulateVoiceNoteBillingWorkflow()}
            className="flex-1 rounded-lg bg-white px-2 py-1 text-[10px] font-semibold text-teal-800 ring-1 ring-slate-200 hover:bg-teal-50"
            title="Simulate Staff sending Voice Note Bill"
          >
            + Voice Bill
          </button>
          <button
            type="button"
            onClick={() => runRefillReminderSweep()}
            className="flex-1 rounded-lg bg-white px-2 py-1 text-[10px] font-semibold text-emerald-800 ring-1 ring-slate-200 hover:bg-emerald-50"
            title="Send due patient refill reminders"
          >
            + Refills
          </button>
        </div>

        {/* Chat Items */}
        <div className="max-h-56 flex-1 divide-y divide-slate-100 overflow-y-auto lg:max-h-none">
          {filteredChats.map((chat) => {
            const active = activeChat?.contactPhone === chat.contactPhone;
            const pCount = pendingTaskByPhone.get(chat.contactPhone) || 0;
            return (
              <button
                key={chat.contactPhone}
                type="button"
                onClick={() => handleSelectChat(chat.contactPhone)}
                className={`flex w-full items-start gap-3 px-3.5 py-3 text-left transition ${
                  active ? 'bg-teal-50/80' : 'hover:bg-slate-50'
                }`}
              >
                <div
                  className={`relative flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white ${
                    chat.isAllowedStaff ? 'bg-slate-800' : 'bg-teal-600'
                  }`}
                >
                  {chat.contactName
                    .split(' ')
                    .map((n) => n[0])
                    .slice(0, 2)
                    .join('')}
                  {chat.isAllowedStaff && (
                    <span className="absolute -bottom-0.5 -right-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500 ring-2 ring-white">
                      <ShieldCheck className="h-2.5 w-2.5 text-white" />
                    </span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-sm font-semibold text-slate-900">
                      {chat.contactName}
                    </span>
                    <span className="shrink-0 text-[10px] text-slate-400">
                      {formatTime(chat.lastTimestamp)}
                    </span>
                  </div>
                  <div className="mt-0.5 flex items-center gap-1.5">
                    {chat.isAllowedStaff && (
                      <span className="rounded bg-slate-200 px-1 py-0.5 text-[9px] font-bold uppercase text-slate-700">
                        {chat.staffRole}
                      </span>
                    )}
                    {chat.aiPaused && (
                      <span className="rounded bg-amber-100 px-1 py-0.5 text-[9px] font-bold text-amber-800">
                        Manual
                      </span>
                    )}
                    {pCount > 0 && (
                      <span className="rounded bg-teal-100 px-1 py-0.5 text-[9px] font-bold text-teal-800">
                        {pCount} pending
                      </span>
                    )}
                  </div>
                  <div className="mt-1 flex items-center justify-between gap-2">
                    <span className="truncate text-xs text-slate-500">{chat.lastMessage}</span>
                    {chat.unreadCount > 0 && (
                      <span className="flex h-4 min-w-[16px] items-center justify-center rounded-full bg-emerald-600 px-1 text-[10px] font-bold text-white">
                        {chat.unreadCount}
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
          })}
        </div>
      </aside>

      {/* MIDDLE PANEL: Real-time Chat Window */}
      <section className="flex min-h-0 flex-1 flex-col">
        {activeChat ? (
          <>
            {/* Chat Header */}
            <div className="flex shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 py-2.5">
              <div className="flex min-w-0 items-center gap-3">
                <div
                  className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white ${
                    activeChat.isAllowedStaff ? 'bg-slate-800' : 'bg-teal-600'
                  }`}
                >
                  {activeChat.contactName
                    .split(' ')
                    .map((n) => n[0])
                    .slice(0, 2)
                    .join('')}
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="truncate text-sm font-bold text-slate-900">
                      {activeChat.contactName}
                    </span>
                    {activeChat.isAllowedStaff && (
                      <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200">
                        Allowed {activeChat.staffRole}
                      </span>
                    )}
                  </div>
                  <div className="font-mono text-[11px] text-slate-500">
                    +{activeChat.contactPhone} •{' '}
                    <span className={activeChat.aiPaused ? 'text-amber-600' : 'text-teal-600'}>
                      {activeChat.aiPaused ? 'Manual Takeover Active' : 'AI Auto-Reply ON'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Pause/Resume AI Auto-Reply Toggle */}
              <button
                type="button"
                onClick={() => toggleChatAiPaused(activeChat.contactPhone)}
                className={`flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-semibold transition ${
                  activeChat.aiPaused
                    ? 'bg-amber-100 text-amber-900 ring-1 ring-amber-300 hover:bg-amber-200'
                    : 'bg-teal-50 text-teal-800 ring-1 ring-teal-200 hover:bg-teal-100'
                }`}
              >
                {activeChat.aiPaused ? (
                  <>
                    <PlayCircle className="h-3.5 w-3.5" />
                    Resume AI
                  </>
                ) : (
                  <>
                    <PauseCircle className="h-3.5 w-3.5" />
                    Pause AI
                  </>
                )}
              </button>
            </div>

            {/* Messages Surface */}
            <div className="wa-chat-bg flex-1 space-y-3 overflow-y-auto px-4 py-4">
              {activeChat.messages.map((msg) => {
                const isOutbound = msg.direction === 'outbound';
                const linkedTask = msg.linkedTaskId
                  ? dataset.pendingConfirmations.find((t) => t.id === msg.linkedTaskId)
                  : undefined;

                return (
                  <div
                    key={msg.id}
                    className={`flex ${isOutbound ? 'justify-end' : 'justify-start'}`}
                  >
                    <div
                      className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-[13px] shadow-xs sm:max-w-[72%] ${
                        isOutbound
                          ? 'rounded-tr-sm bg-[#d9fdd3] text-slate-900'
                          : 'rounded-tl-sm bg-white text-slate-900'
                      }`}
                    >
                      {/* AI Attribution Badge */}
                      {msg.isAiGenerated && (
                        <div className="mb-1 flex items-center gap-1 text-[10px] font-bold text-teal-800">
                          <Sparkles className="h-3 w-3" />
                          {msg.agentName || 'AI Agent'} • Automated
                        </div>
                      )}

                      {/* Image Attachment (Purchase Bill Photo) */}
                      {msg.mediaType === 'image' && msg.mediaUrl && (
                        <button
                          type="button"
                          onClick={() => setZoomImage(msg.mediaUrl!)}
                          className="mb-2 block overflow-hidden rounded-xl border border-slate-200/80 text-left transition hover:opacity-95"
                        >
                          <img
                            src={msg.mediaUrl}
                            alt={msg.fileName || 'Purchase bill attachment'}
                            className="max-h-72 w-full object-cover"
                          />
                        </button>
                      )}

                      {/* Voice Note Playback UI */}
                      {msg.mediaType === 'audio' && (
                        <div className="mb-2 flex items-center gap-2.5 rounded-xl bg-slate-900/5 px-3 py-2">
                          <button
                            type="button"
                            onClick={() =>
                              setPlayingAudioId(playingAudioId === msg.id ? null : msg.id)
                            }
                            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-teal-600 text-white hover:bg-teal-700"
                            aria-label={playingAudioId === msg.id ? 'Pause voice note' : 'Play voice note'}
                          >
                            {playingAudioId === msg.id ? (
                              <PauseCircle className="h-4 w-4" />
                            ) : (
                              <Play className="h-4 w-4 translate-x-0.5" />
                            )}
                          </button>
                          <div className="flex flex-1 items-center gap-0.5">
                            {[10, 16, 22, 12, 24, 18, 14, 22, 16, 12, 20, 10, 14, 18, 12].map(
                              (h, i) => (
                                <span
                                  key={i}
                                  style={{ height: `${h}px` }}
                                  className={`w-1 rounded-full transition-colors ${
                                    playingAudioId === msg.id && i < 8
                                      ? 'bg-teal-600'
                                      : 'bg-slate-400/60'
                                  }`}
                                />
                              )
                            )}
                          </div>
                          <span className="flex items-center gap-1 font-mono text-[10px] text-slate-600">
                            <Mic className="h-3 w-3" />0:0{msg.audioDurationSec || 7}
                          </span>
                        </div>
                      )}

                      {/* PDF Document Attachment */}
                      {msg.mediaType === 'document' && (
                        <div className="mb-2 flex items-center justify-between gap-3 rounded-xl bg-white/80 p-2.5 ring-1 ring-slate-200/80">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-rose-100 text-rose-700">
                              <FileText className="h-5 w-5" />
                            </div>
                            <div className="min-w-0">
                              <div className="truncate text-xs font-semibold text-slate-900">
                                {msg.fileName || 'GST_Invoice.pdf'}
                              </div>
                              <div className="text-[10px] text-slate-500">PDF • GST Compliant</div>
                            </div>
                          </div>
                          {msg.linkedBillId && (
                            <div className="flex shrink-0 gap-1">
                              <button
                                type="button"
                                onClick={() => downloadBillPdf(msg.linkedBillId!)}
                                className="rounded-lg bg-slate-100 p-1.5 text-slate-700 hover:bg-slate-200"
                                title="Download PDF"
                                aria-label="Download PDF"
                              >
                                <Download className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => triggerPrintBill(msg.linkedBillId!)}
                                className="rounded-lg bg-teal-600 p-1.5 text-white hover:bg-teal-700"
                                title="Instant Print"
                                aria-label="Instant Print"
                              >
                                <Printer className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Message Text */}
                      <div className="whitespace-pre-line leading-relaxed">{renderWaText(msg.text)}</div>

                      {/* Interactive Confirmation / Action Buttons */}
                      {msg.interactiveButtons && msg.interactiveButtons.length > 0 && (
                        <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-slate-300/60 pt-2">
                          {msg.interactiveButtons.map((btn) => {
                            const isTaskAction =
                              btn.action === 'CONFIRM_TASK' || btn.action === 'REJECT_TASK';
                            const isTaskBusy = Boolean(btn.targetId && busyTaskId === btn.targetId);
                            const disabled =
                              isTaskBusy ||
                              (isTaskAction && linkedTask && linkedTask.status !== 'PENDING');
                            return (
                              <button
                                key={btn.id}
                                type="button"
                                disabled={disabled}
                                onClick={() => {
                                  if (btn.action === 'CONFIRM_TASK' && btn.targetId) {
                                    handleConfirm(btn.targetId);
                                  } else if (btn.action === 'REJECT_TASK' && btn.targetId) {
                                    handleReject(btn.targetId);
                                  } else if (btn.action === 'PRINT_BILL' && btn.targetId) {
                                    triggerPrintBill(btn.targetId);
                                  }
                                }}
                                className={`flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[11px] font-semibold transition disabled:opacity-50 ${
                                  btn.action === 'REJECT_TASK'
                                    ? 'bg-white text-rose-700 ring-1 ring-rose-200 hover:bg-rose-50'
                                    : btn.action === 'PRINT_BILL'
                                      ? 'bg-slate-900 text-white hover:bg-slate-800'
                                      : 'bg-teal-700 text-white hover:bg-teal-800'
                                }`}
                              >
                                {btn.action === 'PRINT_BILL' && <Printer className="h-3 w-3" />}
                                {btn.action === 'CONFIRM_TASK' && <Check className="h-3 w-3" />}
                                {isTaskAction && linkedTask && linkedTask.status !== 'PENDING'
                                  ? `${linkedTask.status}`
                                  : btn.label}
                              </button>
                            );
                          })}
                        </div>
                      )}

                      {/* Timestamp & Status Ticks */}
                      <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-500">
                        <span>{formatTime(msg.timestamp)}</span>
                        {isOutbound && renderStatusTicks(msg.status)}
                      </div>
                    </div>
                  </div>
                );
              })}
              <div ref={messagesEndRef} />
            </div>

            {/* Composer Bar */}
            <div className="relative shrink-0 border-t border-slate-200 bg-slate-50 px-3 py-2.5">
              {showEmoji && (
                <div className="absolute bottom-16 left-3 z-20 flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
                  {EMOJIS.map((em) => (
                    <button
                      key={em}
                      type="button"
                      onClick={() => setDraft((d) => `${d}${em}`)}
                      className="rounded p-1.5 text-lg hover:bg-slate-100"
                    >
                      {em}
                    </button>
                  ))}
                </div>
              )}

              {activeChat.isAllowedStaff && (
                <div className="mb-1.5 flex items-center justify-between px-1 text-[11px]">
                  <label className="flex items-center gap-1.5 font-medium text-slate-600">
                    <input
                      type="checkbox"
                      checked={sendAsInbound}
                      onChange={(e) => setSendAsInbound(e.target.checked)}
                      className="h-3.5 w-3.5 rounded accent-teal-600"
                    />
                    Simulate inbound staff message (triggers AI parser!)
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      setSendAsInbound(true);
                      setDraft('Patient Rajesh, Dolo 650 5 qty, Amlodipine 15 qty (15 din BP ki dawai)');
                    }}
                    className="text-teal-700 hover:underline"
                  >
                    Fill voice billing example
                  </button>
                </div>
              )}

              <form onSubmit={handleSend} className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowEmoji((v) => !v)}
                  className="rounded-full p-2 text-slate-500 hover:bg-slate-200"
                  aria-label="Toggle emoji picker"
                >
                  <Smile className="h-5 w-5" />
                </button>
                <input
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder={
                    sendAsInbound
                      ? 'Type inbound Hinglish command for AI agent...'
                      : 'Type a WhatsApp reply...'
                  }
                  className="flex-1 rounded-full border border-slate-200 bg-white px-4 py-2 text-sm outline-none focus:border-teal-500"
                />
                <button
                  type="submit"
                  className="flex h-10 w-10 items-center justify-center rounded-full bg-teal-600 text-white shadow-xs transition hover:bg-teal-700"
                  aria-label="Send message"
                >
                  <Send className="h-4 w-4" />
                </button>
              </form>
            </div>
          </>
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-slate-400">
            Select a conversation to start messaging.
          </div>
        )}
      </section>

      {/* RIGHT PANEL: Contact Context Drawer */}
      <aside className="hidden w-72 shrink-0 flex-col overflow-y-auto border-l border-slate-200 bg-white p-4 xl:flex">
        {activeChat && (
          <div className="space-y-5">
            {/* Profile */}
            <div className="flex flex-col items-center border-b border-slate-100 pb-4 text-center">
              <div
                className={`flex h-14 w-14 items-center justify-center rounded-full text-lg font-bold text-white ${
                  activeChat.isAllowedStaff ? 'bg-slate-800' : 'bg-teal-600'
                }`}
              >
                {activeChat.isAllowedStaff ? (
                  <ShieldCheck className="h-6 w-6" />
                ) : (
                  <User className="h-6 w-6" />
                )}
              </div>
              <h2 className="mt-2.5 text-sm font-bold text-slate-900">{activeChat.contactName}</h2>
              <p className="font-mono text-xs text-slate-500">+{activeChat.contactPhone}</p>
              <div className="mt-2 flex gap-1.5">
                <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-bold text-slate-700">
                  {activeChat.isAllowedStaff ? `STAFF • ${activeChat.staffRole}` : 'PATIENT'}
                </span>
                <span
                  className={`flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                    activeChat.aiPaused
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-teal-50 text-teal-700'
                  }`}
                >
                  <Bot className="h-3 w-3" />
                  {activeChat.aiPaused ? 'AI Paused' : 'AI Active'}
                </span>
              </div>
            </div>

            {/* Pending AI Actions */}
            <div>
              <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Pending AI Actions ({activePendingTasks.length})
              </h3>
              {activePendingTasks.length === 0 ? (
                <div className="rounded-xl bg-slate-50 p-3 text-center text-xs text-slate-400">
                  No pending confirmations for this contact.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {activePendingTasks.map((task) => {
                    const isPurchase = task.actionType === 'PURCHASE_UPDATE';
                    const p = isPurchase ? (task.parsedPayload as ParsedPurchasePayload) : null;
                    const isBusy = busyTaskId === task.id;
                    return (
                      <div
                        key={task.id}
                        className="rounded-xl border border-amber-200 bg-amber-50/70 p-3 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-bold text-amber-900">{task.id}</span>
                          <span className="font-semibold text-amber-800">
                            {task.confidenceScore}% conf.
                          </span>
                        </div>
                        <p className="mt-1 text-[11px] text-amber-900/90">{task.summaryText}</p>
                        {p && typeof p.grandTotal === 'number' && (
                          <div className="mt-2 font-mono text-[11px] font-bold text-slate-900">
                            Total: ₹{p.grandTotal.toFixed(2)} ({p.items?.length || 0} batches)
                          </div>
                        )}
                        <div className="mt-2.5 flex gap-1.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleConfirm(task.id)}
                            className="flex flex-1 items-center justify-center gap-1 rounded-lg bg-teal-700 py-1.5 text-[11px] font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                          >
                            <Check className="h-3 w-3" />
                            Confirm
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleReject(task.id)}
                            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50"
                          >
                            Reject
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Linked Ledger Balance */}
            {activeLedger && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
                  <span className="flex items-center gap-1">
                    <Wallet className="h-3.5 w-3.5" />
                    Ledger Balance
                  </span>
                  <span>{activeLedger.type}</span>
                </div>
                <div className="mt-1 text-xl font-bold text-slate-900 tabular-nums">
                  ₹{activeLedger.balance.toFixed(2)}
                </div>
              </div>
            )}

            {/* Active Refill Reminders */}
            <div>
              <h3 className="mb-2 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                <CalendarClock className="h-3.5 w-3.5" />
                Active Refill Reminders
              </h3>
              {activeRefills.length === 0 ? (
                <div className="rounded-xl bg-slate-50 p-3 text-center text-xs text-slate-400">
                  No scheduled refills.
                </div>
              ) : (
                <div className="space-y-2">
                  {activeRefills.map((b) => {
                    const dLeft = daysUntilDate(b.refillReminderDate!, REF_TODAY);
                    return (
                      <div key={b.id} className="rounded-xl border border-sky-200 bg-sky-50/70 p-2.5 text-xs">
                        <div className="font-semibold text-sky-950">{b.refillCourseLabel}</div>
                        <div className="mt-0.5 text-[11px] text-sky-800">
                          Remind on <span className="font-mono">{b.refillReminderDate}</span> (
                          {dLeft <= 0 ? 'Due Today' : `In ${dLeft}d`})
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Recent Bills */}
            <div>
              <h3 className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                Recent Bills ({activeBills.length})
              </h3>
              <div className="space-y-2">
                {activeBills.slice(0, 4).map((bill) => (
                  <div
                    key={bill.id}
                    className="flex items-center justify-between rounded-xl border border-slate-200/80 p-2.5 text-xs"
                  >
                    <div>
                      <div className="font-mono font-bold text-slate-900">{bill.billNo}</div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        ₹{bill.grandTotal.toFixed(2)} • {bill.paymentMode}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => triggerPrintBill(bill.id)}
                      className="rounded-lg bg-slate-100 p-1.5 text-slate-700 hover:bg-teal-600 hover:text-white"
                      title="Print bill"
                      aria-label={`Print bill ${bill.billNo}`}
                    >
                      <Printer className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
                {activeBills.length === 0 && (
                  <div className="rounded-xl bg-slate-50 p-3 text-center text-xs text-slate-400">
                    No bills linked to this phone.
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </aside>

      {/* Lightbox for Purchase Bill Image Preview */}
      {zoomImage && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-xs"
          onClick={() => setZoomImage(null)}
        >
          <button
            type="button"
            onClick={() => setZoomImage(null)}
            className="absolute right-4 top-4 rounded-full bg-white/15 p-2 text-white hover:bg-white/25"
            aria-label="Close image preview"
          >
            <X className="h-6 w-6" />
          </button>
          <img
            src={zoomImage}
            alt="Full purchase bill preview"
            className="max-h-[90vh] max-w-[92vw] rounded-xl shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          />
        </div>
      )}
    </div>
  );
};
