import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useEffect, lazy, Suspense } from 'react';
import { useSettingsStore } from './store/useSettingsStore';
import { useInventoryStore } from './store/useInventoryStore';
import { useAuthStore } from './store/useAuthStore';
import { useCustomerStore } from './store/useCustomerStore';
import { useSalesStore } from './store/useSalesStore';
import { useHoldStore } from './store/useHoldStore';
import { useSupplierStore } from './store/useSupplierStore';
import { useDraftStore } from './store/useDraftStore';
import { getSocket } from './utils/socket';
import GlobalNotification from './components/GlobalNotification';
import BroadcastToast from './components/BroadcastToast';
import UpdateWatcher from './components/UpdateWatcher';
import LicenseLockScreen from './components/LicenseLockScreen';
import AiCustomerServiceWidget from './components/AiCustomerServiceWidget';
import AdminOtpGateModal from './components/AdminOtpGateModal';
import AdminOtpInboxToast from './components/AdminOtpInboxToast';

// Retry wrapper untuk lazy route jika koneksi sempat putus atau server baru saja restart
function lazyWithRetry<T extends React.ComponentType<any>>(
  factory: () => Promise<{ default: T }>
): React.LazyExoticComponent<T> {
  return lazy(() =>
    factory().catch(() =>
      new Promise<{ default: T }>((resolve, reject) => {
        setTimeout(() => {
          factory().then(resolve).catch(reject);
        }, 600);
      })
    )
  );
}

// Code-splitting via lazy loading untuk SELURUH halaman agar bundle awal 4x lebih ringan
const Pos = lazyWithRetry(() => import('./Pos'));
const BackofficeLayout = lazyWithRetry(() => import('./pages/backoffice/Layout'));
const StockManagement = lazyWithRetry(() => import('./pages/backoffice/StockManagement'));
const StockMutation = lazyWithRetry(() => import('./pages/backoffice/StockMutation'));
const Purchases = lazyWithRetry(() => import('./pages/backoffice/Purchases'));
const SupplierData = lazyWithRetry(() => import('./pages/backoffice/SupplierData'));
const EmployeeData = lazyWithRetry(() => import('./pages/backoffice/EmployeeData'));
const Settings = lazyWithRetry(() => import('./pages/backoffice/Settings'));
const CustomerData = lazyWithRetry(() => import('./pages/backoffice/CustomerData'));
const Reports = lazyWithRetry(() => import('./pages/backoffice/Reports'));
const LoginPage = lazyWithRetry(() => import('./pages/LoginPage'));
const CustomerFacingDisplay = lazyWithRetry(() => import('./pages/CustomerFacingDisplay'));
const EmployeeStockOpname = lazyWithRetry(() => import('./pages/EmployeeStockOpname'));
const PromoLandingPage = lazyWithRetry(() => import('./pages/PromoLandingPage'));
const EmployeeAttendanceQrPage = lazyWithRetry(() => import('./pages/EmployeeAttendanceQrPage'));
const AttendanceQrMonitorPage = lazyWithRetry(() => import('./pages/AttendanceQrMonitorPage'));

// Fallback spinner saat transisi antar halaman
const RouteLoading = () => (
  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100vh', width: '100vw', background: '#f8fafc', gap: '12px' }}>
    <div style={{ width: '36px', height: '36px', border: '3px solid #e2e8f0', borderTopColor: '#da291c', borderRadius: '50%', animation: 'spin 0.7s linear infinite' }} />
    <span style={{ fontSize: '13px', fontWeight: 600, color: '#64748b' }}>Memuat halaman...</span>
  </div>
);

// Route guard — jika belum login, redirect ke /login (simpan tujuan awal mis. /absensi atau /so)
const RequireAuth = ({ children }: { children: React.ReactNode }) => {
  const { currentUser } = useAuthStore();
  const location = useLocation();
  if (!currentUser) return <Navigate to="/login" state={{ from: location.pathname }} replace />;
  return <>{children}</>;
};

const LoginRouteSlot = () => {
  const { currentUser } = useAuthStore();
  const location = useLocation();
  const from = (location.state as any)?.from;
  if (currentUser) {
    const dest = typeof from === 'string' && from.startsWith('/') && !from.startsWith('/login') ? from : '/';
    return <Navigate to={dest} replace />;
  }
  return <LoginPage onLogin={() => { /* handled by store */ }} />;
};

function App() {
  const { appName } = useSettingsStore();
  const { currentUser, fetchEmployees } = useAuthStore();

  const { fetchProducts, fetchTransactions, fetchCategories } = useInventoryStore();
  const { fetchSales } = useSalesStore();
  const { fetchSettings } = useSettingsStore();
  const { fetchCustomers } = useCustomerStore();
  const { fetchSuppliers } = useSupplierStore();
  const { fetchDrafts } = useDraftStore();
  const { fetchHeldOrders } = useHoldStore();

  useEffect(() => {
    document.title = appName;
  }, [appName]);

  // Initial fetch for settings and employees (skip on public /promo landing page)
  useEffect(() => {
    if (typeof window !== 'undefined' && window.location.pathname.startsWith('/promo')) return;
    fetchSettings();
    fetchEmployees();
  }, []);

  // Refresh seluruh data API otomatis saat lisensi terbuka tanpa perlu reload halaman manual
  useEffect(() => {
    const handleLicenseUnlocked = () => {
      fetchSettings();
      fetchEmployees();
      if (useAuthStore.getState().currentUser) {
        fetchProducts();
        fetchCategories();
        fetchTransactions();
        fetchSales();
        fetchCustomers();
        fetchSuppliers();
        fetchDrafts();
        fetchHeldOrders();
      }
    };
    window.addEventListener('voc:license-unlocked', handleLicenseUnlocked);
    return () => window.removeEventListener('voc:license-unlocked', handleLicenseUnlocked);
  }, []);

  // Fetch data dari API ketika user sudah login (Fase SaaS)
  useEffect(() => {
    if (currentUser) {
      fetchProducts();
      fetchCategories();
      fetchSales();
      fetchCustomers();
      fetchSuppliers();
      fetchDrafts();
      fetchHeldOrders();
    }
  }, [currentUser]);

  // Real-time cross-tab synchronization untuk Auth / Sesi (karena masih pakai persist localStorage)
  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key === 'auth-storage') useAuthStore.persist.rehydrate();
    };
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);



  // WebSockets Real-time Database Sync (Redis/Socket.IO)
  useEffect(() => {
    if (!currentUser) return;
    
    const socket = getSocket();
    const debounceTimers: Record<string, ReturnType<typeof setTimeout>> = {};
    const scheduleRefresh = (key: string, fn: () => void, delayMs: number = 600) => {
      if (debounceTimers[key]) clearTimeout(debounceTimers[key]);
      debounceTimers[key] = setTimeout(() => {
        delete debounceTimers[key];
        fn();
      }, delayMs);
    };
    
    const handleDataUpdated = (entity: string) => {
      // Debounce 600ms per entitas agar bulk posting 50+ item draf tidak memicu 50x fetchProducts() beruntun!
      if (!entity || entity === 'products' || entity === 'transactions' || entity === 'stock-transactions' || entity === 'sales') {
        scheduleRefresh('products', fetchProducts, 600);
      }
      if (!entity || entity === 'categories') {
        scheduleRefresh('categories', fetchCategories, 600);
      }
      if (!entity || entity === 'transactions' || entity === 'stock-transactions' || entity === 'sales') {
        scheduleRefresh('transactions', fetchTransactions, 600);
      }
      if (!entity || entity === 'sales' || entity === 'transactions') {
        scheduleRefresh('sales', fetchSales, 600);
      }
      if (!entity || entity === 'customers' || entity === 'sales' || entity === 'transactions') {
        scheduleRefresh('customers', fetchCustomers, 600);
      }
      if (!entity || entity === 'suppliers') {
        scheduleRefresh('suppliers', fetchSuppliers, 600);
      }
      if (!entity || entity === 'settings') {
        scheduleRefresh('settings', fetchSettings, 600);
      }
      if (!entity || entity === 'users') {
        scheduleRefresh('employees', fetchEmployees, 600);
      }
    };

    const handleSaleCompleted = () => {
      scheduleRefresh('transactions', fetchTransactions, 350);
      scheduleRefresh('products', fetchProducts, 350);
      scheduleRefresh('sales', fetchSales, 350);
      scheduleRefresh('customers', fetchCustomers, 350);
    };

    const handleStockMutation = () => {
      scheduleRefresh('transactions', fetchTransactions, 500);
      scheduleRefresh('products', fetchProducts, 500);
    };

    const handleCustomerOrdersUpdated = () => {
      scheduleRefresh('customers', fetchCustomers, 400);
    };

    const handleGrDrafts = (payload: any) => {
      if (payload && payload.__reload) {
        scheduleRefresh('grDrafts', () => useDraftStore.getState().fetchDrafts(), 250);
        return;
      }
      if (Array.isArray(payload)) {
        useDraftStore.setState({ drafts: payload });
      }
    };

    const handleGrDraftItemUpserted = (payload: any) => {
      if (payload?.item) {
        useDraftStore.getState().applyRemoteUpsertItem(payload.item);
      } else {
        scheduleRefresh('grDrafts', () => useDraftStore.getState().fetchDrafts(), 250);
      }
    };

    const handleGrDraftItemsRemoved = (payload: any) => {
      if (Array.isArray(payload?.itemIds)) {
        useDraftStore.getState().applyRemoteRemoveItems(payload.itemIds);
      } else {
        scheduleRefresh('grDrafts', () => useDraftStore.getState().fetchDrafts(), 250);
      }
    };

    const handleSocketReconnect = () => {
      scheduleRefresh('grDrafts', () => useDraftStore.getState().fetchDrafts(), 300);
    };

    const handlePosHold = (heldArr: any) => {
      if (heldArr && heldArr.__reload) {
        scheduleRefresh('posHold', () => useHoldStore.getState().fetchHeldOrders(), 250);
        return;
      }
      useHoldStore.setState({ heldOrders: Array.isArray(heldArr) ? heldArr : [] });
    };

    socket.on('data_updated', handleDataUpdated);
    socket.on('sale_completed', handleSaleCompleted);
    socket.on('stock_mutation_updated', handleStockMutation);
    socket.on('customer_orders_updated', handleCustomerOrdersUpdated);
    socket.on('draft_updated_grDrafts', handleGrDrafts);
    socket.on('draft_item_upserted_grDrafts', handleGrDraftItemUpserted);
    socket.on('draft_items_removed_grDrafts', handleGrDraftItemsRemoved);
    socket.on('draft_updated_posHold', handlePosHold);
    socket.on('connect', handleSocketReconnect);

    return () => {
      Object.values(debounceTimers).forEach((t) => clearTimeout(t));
      socket.off('data_updated', handleDataUpdated);
      socket.off('sale_completed', handleSaleCompleted);
      socket.off('stock_mutation_updated', handleStockMutation);
      socket.off('customer_orders_updated', handleCustomerOrdersUpdated);
      socket.off('draft_updated_grDrafts', handleGrDrafts);
      socket.off('draft_item_upserted_grDrafts', handleGrDraftItemUpserted);
      socket.off('draft_items_removed_grDrafts', handleGrDraftItemsRemoved);
      socket.off('draft_updated_posHold', handlePosHold);
      socket.off('connect', handleSocketReconnect);
    };
  }, [currentUser]);


  return (
    <Router>
      <Suspense fallback={<RouteLoading />}>
        <Routes>
          {/* Login Route */}
          <Route path="/login" element={<LoginRouteSlot />} />

          {/* Customer Facing Display (CFD) - Layar Pelanggan Bebas Akses Tanpa Login */}
          <Route path="/cfd" element={<CustomerFacingDisplay />} />

          {/* Layar Kiosk / Monitor QR Absensi Dinamis (Terpisah dari Back-Office) */}
          <Route path="/qr-absensi" element={<AttendanceQrMonitorPage />} />

          {/* Landing Page Penjualan POS Mart (Publik Tanpa Login) */}
          <Route path="/promo" element={<PromoLandingPage />} />

          {/* Halaman Mobile Absensi QR Dinamis Karyawan */}
          <Route
            path="/absensi"
            element={
              <RequireAuth>
                <EmployeeAttendanceQrPage />
              </RequireAuth>
            }
          />

          {/* Halaman Mobile Blind Stock Opname (SO) Khusus Karyawan */}
          <Route
            path="/so"
            element={
              <RequireAuth>
                <EmployeeStockOpname />
              </RequireAuth>
            }
          />

          {/* POS Route */}
          <Route
            path="/"
            element={
              <RequireAuth>
                <Pos />
              </RequireAuth>
            }
          />

          {/* Back-Office Routes */}
          <Route
            path="/backoffice"
            element={
              <RequireAuth>
                <BackofficeLayout />
              </RequireAuth>
            }
          >
            <Route index element={<Navigate to="/backoffice/stock" replace />} />
            <Route path="stock" element={<StockManagement />} />
            <Route path="stock-mutation" element={<StockMutation />} />
            <Route path="purchases" element={<Purchases />} />
            <Route path="customers" element={<CustomerData />} />
            <Route path="suppliers" element={<SupplierData />} />
            <Route path="employees" element={<EmployeeData />} />
            <Route path="reports" element={<Reports />} />
            <Route path="settings" element={<Settings />} />
          </Route>

          {/* Catch all */}
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      <GlobalNotification />
      <AdminOtpInboxToast />
      <AdminOtpGateModal />
      <BroadcastToast />
      <UpdateWatcher />
      <LicenseLockScreen />
      <AiCustomerServiceWidget />
    </Router>
  );
}

export default App;
