import React, { useState } from 'react';
import {
  Activity,
  Bot,
  BookOpen,
  CheckCircle2,
  AlertTriangle,
  Info,
  LayoutDashboard,
  Menu,
  MessageSquareText,
  Package,
  ReceiptText,
  Settings,
  ShieldCheck,
  X,
} from 'lucide-react';
import { useERP } from '../context/ERPContext';
import type { AppRoute } from '../types/erp';

interface LayoutProps {
  activeRoute: AppRoute;
  onNavigate: (route: AppRoute) => void;
  children: React.ReactNode;
}

const getInitials = (name?: string): string => {
  if (!name) return 'ME';
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'ME';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
};

export const Layout: React.FC<LayoutProps> = ({ activeRoute, onNavigate, children }) => {
  const { medicalId, dataset, toasts, dismissToast } = useERP();
  const [mobileOpen, setMobileOpen] = useState(false);

  const pendingConfirmations = dataset?.pendingConfirmations ?? [];
  const chats = dataset?.chats ?? [];
  const inventory = dataset?.inventory ?? [];
  const agents = dataset?.agents ?? [];

  const profile = dataset?.tenant?.profile;
  const whatsappConfig = dataset?.tenant?.whatsappConfig;

  const storeName = profile?.storeName ?? 'Loading Store...';
  const ownerInitials = getInitials(profile?.ownerName);
  const isWhatsAppConfigured = Boolean(
    whatsappConfig?.phoneNumberId && whatsappConfig?.wabaId
  );

  const pendingCount = pendingConfirmations.filter((p) => p.status === 'PENDING').length;
  const unreadWa = chats.reduce((sum, c) => sum + (c.unreadCount ?? 0), 0);
  const lowStockCount = inventory.filter((m) => m.stockQty <= m.reorderLevel).length;
  const activeAgentsCount = agents.filter((a) => a.status === 'ACTIVE').length;

  const navItems: Array<{
    id: AppRoute;
    label: string;
    icon: React.FC<{ className?: string }>;
    badge?: number;
    badgeTone?: string;
  }> = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'billing', label: 'GST Billing', icon: ReceiptText },
    {
      id: 'inventory',
      label: 'Inventory / Stock',
      icon: Package,
      badge: lowStockCount > 0 ? lowStockCount : undefined,
      badgeTone: 'bg-amber-100 text-amber-800',
    },
    { id: 'ledgers', label: 'Ledgers', icon: BookOpen },
    {
      id: 'whatsapp',
      label: 'WhatsApp',
      icon: MessageSquareText,
      badge: unreadWa > 0 ? unreadWa : undefined,
      badgeTone: 'bg-emerald-600 text-white',
    },
    {
      id: 'agents',
      label: 'AI Agents Hub',
      icon: Bot,
      badge: pendingCount > 0 ? pendingCount : undefined,
      badgeTone: 'bg-teal-600 text-white',
    },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const routeMeta: Record<AppRoute, { title: string; subtitle: string }> = {
    dashboard: {
      title: 'Pharmacy Operations',
      subtitle: 'Live overview of sales, stock health, refills & 5 autonomous agents',
    },
    billing: {
      title: 'GST Billing & Invoices',
      subtitle: 'Create A4 or 80mm thermal GST invoices with automatic refill scheduling',
    },
    inventory: {
      title: 'Batch Inventory & Expiry',
      subtitle: 'Track HSN, batches, 30/60/90-day expiry buckets, and reorder thresholds',
    },
    ledgers: {
      title: 'Party Ledgers',
      subtitle: 'Supplier payables, customer udhari balances & immutable transaction history',
    },
    whatsapp: {
      title: 'WhatsApp Command Center',
      subtitle: 'Full WhatsApp Web experience synced with AI agents & purchase confirmations',
    },
    agents: {
      title: 'AI Agents Hub',
      subtitle: 'Monitor the 5 autonomous agents, approve tasks & hire specialized sub-agents',
    },
    settings: {
      title: 'Tenant & API Settings',
      subtitle: `Configure store profile, allowed WhatsApp staff & Cloud API for ${medicalId}`,
    },
  };

  const handleNavigate = (route: AppRoute) => {
    onNavigate(route);
    setMobileOpen(false);
  };

  const renderSidebarContent = () => (
    <div className="flex h-full flex-col bg-slate-900 text-slate-100">
      {/* Brand Header */}
      <div className="flex items-center justify-between border-b border-slate-800/90 px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-teal-500 to-emerald-600 text-white shadow-sm">
            <Activity className="h-5 w-5" />
          </div>
          <div>
            <div className="text-sm font-bold tracking-tight text-white">MedAgent ERP</div>
            <div className="text-[11px] font-medium text-teal-400">AI Pharmacy Suite</div>
          </div>
        </div>
        <button
          onClick={() => setMobileOpen(false)}
          className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white lg:hidden"
          aria-label="Close sidebar"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Tenant Badge */}
      <div className="mx-3 mt-4 rounded-xl border border-slate-800 bg-slate-800/60 px-3 py-2.5">
        <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
          Isolated Tenant
        </div>
        <div className="mt-1 truncate text-xs font-semibold text-white">{storeName}</div>
        <div className="mt-0.5 font-mono text-[10px] text-teal-400">
          medicals/{medicalId}
        </div>
      </div>

      {/* Navigation */}
      <nav className="mt-4 flex-1 space-y-1 px-3" aria-label="Main navigation">
        {navItems.map((item) => {
          const Icon = item.icon;
          const active = activeRoute === item.id;
          return (
            <button
              key={item.id}
              id={`nav-${item.id}`}
              onClick={() => handleNavigate(item.id)}
              className={`group flex w-full items-center justify-between rounded-xl px-3 py-2.5 text-sm font-medium transition-all ${
                active
                  ? 'bg-teal-600/20 text-teal-300 ring-1 ring-teal-500/30'
                  : 'text-slate-300 hover:bg-slate-800/80 hover:text-white'
              }`}
            >
              <span className="flex items-center gap-3">
                <Icon
                  className={`h-[18px] w-[18px] transition-colors ${
                    active ? 'text-teal-400' : 'text-slate-400 group-hover:text-slate-200'
                  }`}
                />
                {item.label}
              </span>
              {item.badge !== undefined && (
                <span
                  className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${item.badgeTone}`}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Live Agent Status Footer */}
      <div className="border-t border-slate-800/90 p-3">
        <button
          onClick={() => handleNavigate('agents')}
          className="flex w-full items-center justify-between rounded-xl bg-slate-800/70 px-3 py-2.5 text-left transition hover:bg-slate-800"
        >
          <div>
            <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
              <span className="h-2 w-2 rounded-full bg-emerald-400" />
              {activeAgentsCount}/{agents.length} Agents Online
            </div>
            <div className="mt-0.5 text-[10px] text-slate-400">
              {pendingCount > 0
                ? `${pendingCount} confirmation${pendingCount > 1 ? 's' : ''} waiting`
                : 'All queues healthy'}
            </div>
          </div>
          <Bot className="h-4 w-4 text-teal-400" />
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex h-screen overflow-hidden bg-slate-50">
      {/* Desktop Sidebar */}
      <aside className="hidden w-64 shrink-0 lg:block">{renderSidebarContent()}</aside>

      {/* Mobile Sidebar Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/50 backdrop-blur-xs"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 w-64 max-w-[82vw]">{renderSidebarContent()}</aside>
        </div>
      )}

      {/* Main Content Area */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Bar (compact on WhatsApp route so chat gets full height) */}
        <header className="no-print flex shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4 py-3 lg:px-6">
          <div className="flex min-w-0 items-center gap-3">
            <button
              onClick={() => setMobileOpen(true)}
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="Open menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="min-w-0">
              <h1 className="truncate text-base font-bold tracking-tight text-slate-900 lg:text-lg">
                {routeMeta[activeRoute].title}
              </h1>
              <p className="hidden truncate text-xs text-slate-500 sm:block">
                {routeMeta[activeRoute].subtitle}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            {pendingCount > 0 && activeRoute !== 'agents' && (
              <button
                onClick={() => onNavigate('agents')}
                className="hidden items-center gap-1.5 rounded-full bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 ring-1 ring-amber-200 transition hover:bg-amber-100 sm:flex"
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                {pendingCount} Pending AI
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('settings')}
              className={`hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium ring-1 transition md:flex ${
                isWhatsAppConfigured
                  ? 'bg-emerald-50 text-emerald-800 ring-emerald-200/80 hover:bg-emerald-100'
                  : 'bg-amber-50 text-amber-800 ring-amber-200/80 hover:bg-amber-100'
              }`}
            >
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  isWhatsAppConfigured ? 'bg-emerald-500' : 'bg-amber-500'
                }`}
              />
              {isWhatsAppConfigured ? 'WhatsApp API Ready' : 'WhatsApp API Pending'}
            </button>
            <div
              title={profile?.ownerName ?? 'Store Owner'}
              className="flex h-8 w-8 items-center justify-center rounded-full bg-teal-700 text-xs font-bold text-white"
            >
              {ownerInitials}
            </div>
          </div>
        </header>

        {/* Scrollable Page Container */}
        <main
          className={`flex-1 ${
            activeRoute === 'whatsapp'
              ? 'overflow-hidden'
              : 'overflow-y-auto px-4 py-5 lg:px-6 lg:py-6'
          }`}
        >
          {children}
        </main>
      </div>

      {/* Floating Toasts */}
      <div
        role="status"
        aria-live="polite"
        className="no-print pointer-events-none fixed bottom-4 right-4 z-50 flex w-full max-w-sm flex-col gap-2 px-4 sm:px-0"
      >
        {toasts.map((toast) => {
          const iconMap = {
            success: <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />,
            info: <Info className="h-4 w-4 shrink-0 text-teal-600" />,
            warning: <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />,
            error: <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />,
          };
          return (
            <div
              key={toast.id}
              className="animate-fade-in-up pointer-events-auto flex items-start gap-2.5 rounded-xl border border-slate-200 bg-white p-3.5 shadow-lg shadow-slate-900/10"
            >
              <div className="mt-0.5">{iconMap[toast.tone]}</div>
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-slate-900">{toast.title}</div>
                {toast.description && (
                  <div className="mt-0.5 text-xs text-slate-500">{toast.description}</div>
                )}
              </div>
              <button
                onClick={() => dismissToast(toast.id)}
                className="rounded p-0.5 text-slate-400 hover:bg-slate-100 hover:text-slate-600"
                aria-label="Dismiss notification"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
};
