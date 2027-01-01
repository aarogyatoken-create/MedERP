import React, { useEffect, useState } from 'react';
import { Layout } from './components/Layout';
import { ERPProvider } from './context/ERPContext';
import { AgentsHubPage } from './pages/AgentsHubPage';
import { BillingPage } from './pages/BillingPage';
import { DashboardPage } from './pages/DashboardPage';
import { InventoryPage } from './pages/InventoryPage';
import { LedgersPage } from './pages/LedgersPage';
import { SettingsPage } from './pages/SettingsPage';
import { WhatsAppPage } from './pages/WhatsAppPage';
import type { AppRoute } from './types/erp';

const VALID_ROUTES: AppRoute[] = [
  'dashboard',
  'billing',
  'inventory',
  'ledgers',
  'whatsapp',
  'agents',
  'settings',
];

function isValidRoute(value: string): value is AppRoute {
  return (VALID_ROUTES as string[]).includes(value);
}

function resolveInitialRoute(): AppRoute {
  const firstPathSeg = window.location.pathname
    .replace(/^\/+|\/+$/g, '')
    .split('/')[0]
    ?.toLowerCase();
  if (firstPathSeg && isValidRoute(firstPathSeg)) return firstPathSeg;

  const hashSeg = window.location.hash
    .replace(/^#\/?/, '')
    .split('/')[0]
    ?.toLowerCase();
  if (hashSeg && isValidRoute(hashSeg)) return hashSeg;

  return 'dashboard';
}

interface ErrorBoundaryState {
  hasError: boolean;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-screen items-center justify-center bg-slate-50 p-6">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 text-center shadow-sm">
            <h1 className="text-base font-bold text-slate-900">Something went wrong</h1>
            <p className="mt-1 text-xs text-slate-500">
              A rendering error occurred in MedERP. Reload to restore the workspace.
            </p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="mt-4 rounded-xl bg-teal-600 px-4 py-2 text-xs font-semibold text-white hover:bg-teal-700"
            >
              Reload App
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function AppShell() {
  const [route, setRoute] = useState<AppRoute>(resolveInitialRoute);

  const handleNavigate = (next: AppRoute) => {
    setRoute(next);
    const targetPath = next === 'dashboard' ? '/' : `/${next}`;
    const nextUrl = `${targetPath}${window.location.search}`;
    if (`${window.location.pathname}${window.location.search}` !== nextUrl) {
      window.history.pushState({}, '', nextUrl);
    }
  };

  useEffect(() => {
    const onPop = () => setRoute(resolveInitialRoute());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const renderPage = () => {
    switch (route) {
      case 'billing':
        return <BillingPage />;
      case 'inventory':
        return <InventoryPage />;
      case 'ledgers':
        return <LedgersPage />;
      case 'whatsapp':
        return <WhatsAppPage />;
      case 'agents':
        return <AgentsHubPage />;
      case 'settings':
        return <SettingsPage />;
      case 'dashboard':
      default:
        return <DashboardPage onNavigate={handleNavigate} />;
    }
  };

  return (
    <Layout activeRoute={route} onNavigate={handleNavigate}>
      {renderPage()}
    </Layout>
  );
}

export function App() {
  return (
    <AppErrorBoundary>
      <ERPProvider>
        <AppShell />
      </ERPProvider>
    </AppErrorBoundary>
  );
}

export default App;
