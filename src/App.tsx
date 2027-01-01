import { useEffect, useState } from 'react';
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

function resolveInitialRoute(): AppRoute {
  const pathSeg = window.location.pathname.replace(/^\/+|\/+$/g, '').toLowerCase();
  if (VALID_ROUTES.includes(pathSeg as AppRoute)) return pathSeg as AppRoute;
  const hashSeg = window.location.hash.replace(/^#\/?/, '').toLowerCase();
  if (VALID_ROUTES.includes(hashSeg as AppRoute)) return hashSeg as AppRoute;
  return 'dashboard';
}

function AppShell() {
  const [route, setRoute] = useState<AppRoute>(resolveInitialRoute);

  const handleNavigate = (next: AppRoute) => {
    setRoute(next);
    const targetPath = next === 'dashboard' ? '/' : `/${next}`;
    if (window.location.pathname !== targetPath) {
      window.history.pushState({}, '', targetPath);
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
    <ERPProvider>
      <AppShell />
    </ERPProvider>
  );
}

export default App;
