import { useState, useEffect, useRef, useCallback, useMemo, lazy, Suspense } from 'react';
import { createPortal } from 'react-dom';
import { 
  Search, Printer, ShoppingBag, Truck, Package, ShoppingCart,
  CreditCard, QrCode, Banknote, Ticket, Trash2, PauseCircle,
  LayoutGrid, Plus, Minus, X, LogOut, Camera, ChevronUp, Settings2,
  Grid, List, Tag, Edit3, Check,
  AlertCircle, RefreshCw, ChevronDown, CheckCircle2, Layers,
  Clock, Monitor, Sparkles, Landmark, Wallet, MapPin
} from 'lucide-react';
import './index.css';
import { useNavigate, Link } from 'react-router-dom';

import { useSettingsStore } from './store/useSettingsStore';
import { useInventoryStore } from './store/useInventoryStore';
import { useCustomerStore } from './store/useCustomerStore';
import { useHoldStore } from './store/useHoldStore';
import { useSalesStore } from './store/useSalesStore';
import { useAuthStore } from './store/useAuthStore';
import { usePrinterStore } from './store/usePrinterStore';
import { tryAutoReconnectBluetooth } from './utils/bluetoothPrinter';
import { getSavedPpnMode } from './utils/taxEngine';
import { sendSaleNotification } from './utils/pushNotification';
import ReceiptModal from './components/ReceiptModal';
import type { SalesTransaction } from './types';
import ShiftLabel from './components/ShiftLabel';
import type { ReceiptOptions } from './utils/receipt';
import { getProductImage, handleProductImageError } from './utils/defaultProductImage';
import { sound } from './utils/audioFeedback';
import UnregisteredProductModal from './components/UnregisteredProductModal';
import QuickRestockModal from './components/QuickRestockModal';

const BarcodeScannerCamera = lazy(() => import('./components/BarcodeScannerCamera'));
const ShiftDrawerModal = lazy(() => import('./components/ShiftDrawerModal'));
const BarcodeLabelModal = lazy(() => import('./components/BarcodeLabelModal'));
import { ensureAdminOtp, revokeBackofficeOtp } from './utils/adminOtp';
import { sendCfdUpdate, subscribeCfd } from './utils/cfdSync';
import CfdLauncherModal from './components/CfdLauncherModal';
import DeliveryPosView from './components/DeliveryPosView';
import { getSocket } from './utils/socket';
import {
  runApriori,
  getCrossSellingSuggestions,
  getColdStartSuggestions,
  loadPublishedAprioriConfig,
  savePublishedAprioriConfig,
  fetchPublishedAprioriFromServer,
  trackAprioriAdoption,
  PUBLISHED_APRIORI_EVENT,
  type PublishedAprioriConfig,
  type CrossSellSuggestion,
} from './utils/apriori';
import {
  loadLocalBundles,
  fetchBundlesFromServer,
  saveLocalBundles,
  computeBundleMetrics,
  BUNDLES_UPDATED_EVENT,
  type ProductBundle,
} from './utils/bundles';
import {
  fetchCashDataFromServer,
  loadLocalCashData,
  saveLocalCashData,
  type CashAccount,
} from './utils/cashAccounts';
import {
  EXPENSE_CATEGORIES,
  createExpenseOnServer,
} from './utils/expenses';
import {
  loadLocalRacks,
  fetchRacksFromServer,
  saveLocalRacks,
  type RackState,
} from './utils/racks';
import {
  loadLocalBoxUnits,
  fetchBoxUnitsFromServer,
  saveLocalBoxUnits,
  getBoxUnitLabel,
} from './utils/boxUnits';
import { RackVisualDiagram } from './components/RackVisualDiagram';

/** Tanggal & jam real-time (mengikuti jam perangkat), diperbarui tiap detik. */
function LiveClock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(t);
  }, []);
  const date = now.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
  const time = now.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false }).replace(/\./g, ':');
  return <>{date}, {time}</>;
}

function App() {
  const { appName, appLogo, taxEnabled, taxRate, roundingUnit } = useSettingsStore();
  const { products: storeProducts, categories, reserveStock, releaseReservedStock } = useInventoryStore();
  const { addSale, sales } = useSalesStore();
  const todayTxCount = sales.filter(s => new Date(s.date).toDateString() === new Date().toDateString()).length;
  const { currentUser, logout } = useAuthStore();
  const navigate = useNavigate();

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  // State & kontrol Printer Kasir (Mode Standby)
  const {
    isConnected: isPrinterConnected,
    isConnecting: isPrinterConnecting,
    isLocked: isPrinterLocked,
    deviceName: printerDeviceName,
    paperWidth: printerPaperWidth,
    reconnectSavedDevice,
    disconnect: disconnectPrinter,
    testPrint: testPrintPrinter,
    disconnectAlert,
    clearDisconnectAlert
  } = usePrinterStore();

  const [printerMenuOpen, setPrinterMenuOpen] = useState(false);
  const [cashierPrinterNotice, setCashierPrinterNotice] = useState<{
    type: 'error' | 'warning' | 'success';
    message: string;
  } | null>(null);
  const [isTestPrinting, setIsTestPrinting] = useState(false);
  const printerMenuRef = useRef<HTMLDivElement>(null);
  const prevConnectedRef = useRef(isPrinterConnected);

  // Pantau perubahan koneksi printer & berikan notifikasi kasir real-time
  useEffect(() => {
    if (prevConnectedRef.current && !isPrinterConnected) {
      setCashierPrinterNotice({
        type: 'error',
        message: `Koneksi printer kasir (${printerDeviceName || 'Thermal'}) terputus! Periksa daya printer atau klik tombol Sambungkan.`
      });
    } else if (!prevConnectedRef.current && isPrinterConnected) {
      setCashierPrinterNotice({
        type: 'success',
        message: `Printer kasir (${printerDeviceName || 'Thermal'}) berhasil terhubung!`
      });
      const timer = setTimeout(() => {
        setCashierPrinterNotice(prev => prev?.type === 'success' ? null : prev);
      }, 3500);
      return () => clearTimeout(timer);
    }
    prevConnectedRef.current = isPrinterConnected;
  }, [isPrinterConnected, printerDeviceName]);

  // Pantau disconnectAlert dari usePrinterStore
  useEffect(() => {
    if (disconnectAlert) {
      setCashierPrinterNotice({
        type: 'error',
        message: disconnectAlert
      });
    }
  }, [disconnectAlert]);

  // Auto-reconnect printer kasir (Mode Standby) saat halaman POS dibuka / direfresh
  useEffect(() => {
    const autoRec = localStorage.getItem('pos_printer_autoreconnect') !== 'false';
    if (!autoRec) return;
    if (!usePrinterStore.getState().isConnected && usePrinterStore.getState().isLocked) {
      void tryAutoReconnectBluetooth({ silent: true, allowPicker: false });
      const timer = setTimeout(() => {
        if (!usePrinterStore.getState().isConnected && usePrinterStore.getState().isLocked) {
          void tryAutoReconnectBluetooth({ silent: true, allowPicker: false });
        }
      }, 1500);
      return () => clearTimeout(timer);
    }
  }, []);

  // Click-outside listener untuk menutup menu popover printer
  useEffect(() => {
    const handleOutsideClick = (e: MouseEvent) => {
      if (printerMenuRef.current && !printerMenuRef.current.contains(e.target as Node)) {
        setPrinterMenuOpen(false);
      }
    };
    if (printerMenuOpen) {
      document.addEventListener('mousedown', handleOutsideClick);
    }
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
    };
  }, [printerMenuOpen]);


  
  const [activeCat, setActiveCat] = useState('all');
  const [orderType, setOrderType] = useState('DINE_IN');
  const [deliveryStep, setDeliveryStep] = useState<'catalog' | 'checkout'>('catalog');
  const [deliveryAddressDetail, setDeliveryAddressDetail] = useState('');
  const [deliveryNote, setDeliveryNote] = useState('');
  const [cart, setCart] = useState<any[]>(() => {
    try {
      const saved = localStorage.getItem('pos_active_cart_draft_v1');
      if (!saved) return [];
      const parsed = JSON.parse(saved);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });

  // Auto-simpan keranjang ke localStorage agar tidak hilang bila gagal bayar / halaman di-refresh saat jaringan bermasalah
  useEffect(() => {
    try {
      if (cart.length > 0) {
        localStorage.setItem('pos_active_cart_draft_v1', JSON.stringify(cart));
      } else {
        localStorage.removeItem('pos_active_cart_draft_v1');
      }
    } catch {
      // ignore storage quota errors
    }
  }, [cart]);
  const [selectedCustomer, setSelectedCustomer] = useState<any>(null);
  const [customerSelectPopupOpen, setCustomerSelectPopupOpen] = useState(false);
  const { customers } = useCustomerStore();
  const { heldOrders, holdOrder, removeHeldOrder } = useHoldStore();
  const [paymentMethod, setPaymentMethod] = useState('TUNAI');
  const [rackState, setRackState] = useState<RackState>(() => loadLocalRacks());
  const [boxUnitsMap, setBoxUnitsMap] = useState<Record<string, string>>(() => loadLocalBoxUnits());
  const [scannedRackPopup, setScannedRackPopup] = useState<{ productName: string; code: string } | null>(null);
  const rackPopupTimerRef = useRef<number | null>(null);

  const showRackMapForProduct = useCallback((product: { id: string; name: string }, autoHideMs = 10000) => {
    const code = rackState.assignments[product.id];
    if (!code) return;
    setScannedRackPopup({ productName: product.name, code });
    if (rackPopupTimerRef.current) window.clearTimeout(rackPopupTimerRef.current);
    if (autoHideMs > 0) {
      rackPopupTimerRef.current = window.setTimeout(() => {
        setScannedRackPopup(null);
      }, autoHideMs);
    }
  }, [rackState.assignments]);

  // Sinkronisasi posisi rak & denah secara real-time
  useEffect(() => {
    let active = true;
    fetchRacksFromServer().then((st) => {
      if (active) setRackState(st);
    });
    fetchBoxUnitsFromServer().then((bu) => {
      if (active) setBoxUnitsMap(bu);
    });
    const socket = getSocket();
    const onRacksUpdated = (payload: any) => {
      if (payload?.config && payload?.assignments) {
        saveLocalRacks(payload);
        setRackState(payload);
      }
    };
    const onBoxUnitsUpdated = (payload: any) => {
      if (payload?.boxUnits && typeof payload.boxUnits === 'object') {
        saveLocalBoxUnits(payload.boxUnits);
        setBoxUnitsMap(payload.boxUnits);
      }
    };
    socket.on('racks_updated', onRacksUpdated);
    socket.on('box_units_updated', onBoxUnitsUpdated);
    return () => {
      active = false;
      socket.off('racks_updated', onRacksUpdated);
      socket.off('box_units_updated', onBoxUnitsUpdated);
    };
  }, []);
  const [cashAccounts, setCashAccounts] = useState<CashAccount[]>(() => loadLocalCashData().accounts);
  const [selectedAccountId, setSelectedAccountId] = useState<string>('');
  const [isQuickExpenseOpen, setIsQuickExpenseOpen] = useState(false);
  const [quickExpCategory, setQuickExpCategory] = useState<string>(EXPENSE_CATEGORIES[0].id);
  const [quickExpTitle, setQuickExpTitle] = useState('');
  const [quickExpAmount, setQuickExpAmount] = useState('');
  const [quickExpAccountId, setQuickExpAccountId] = useState('');
  const [quickExpSaving, setQuickExpSaving] = useState(false);

  // Sinkronisasi daftar rekening kas & bank dari server (real-time via Socket.IO)
  useEffect(() => {
    let active = true;
    fetchCashDataFromServer().then((data) => {
      if (active && Array.isArray(data?.accounts)) {
        setCashAccounts(data.accounts);
      }
    });
    const socket = getSocket();
    const onCashUpdated = (payload: any) => {
      if (Array.isArray(payload?.accounts)) {
        saveLocalCashData(payload.accounts);
        setCashAccounts(payload.accounts);
      }
    };
    socket.on('cash_accounts_updated', onCashUpdated);
    return () => {
      active = false;
      socket.off('cash_accounts_updated', onCashUpdated);
    };
  }, []);

  // Auto-pilih rekening tujuan sesuai metode pembayaran yang dipilih kasir
  useEffect(() => {
    if (cashAccounts.length === 0) {
      setSelectedAccountId('');
      return;
    }
    const methodKey = paymentMethod === 'EDC' ? 'DEBIT' : paymentMethod;
    const matched = cashAccounts.find((a) => Array.isArray(a.autoMethods) && a.autoMethods.includes(methodKey));
    if (matched) {
      setSelectedAccountId(matched.id);
    } else if (!selectedAccountId || !cashAccounts.some((a) => a.id === selectedAccountId)) {
      setSelectedAccountId(cashAccounts[0].id);
    }
  }, [paymentMethod, cashAccounts]);

  const handleSaveQuickExpense = async () => {
    const num = Number(quickExpAmount.replace(/\D/g, ''));
    if (!(num > 0)) {
      sound.playScanError();
      setToastNotice({ type: 'info', message: 'Masukkan nominal pengeluaran yang valid.' });
      return;
    }
    const catMeta = EXPENSE_CATEGORIES.find((c) => c.id === quickExpCategory);
    const finalTitle = quickExpTitle.trim() || (catMeta ? catMeta.label : 'Pengeluaran Kasir');
    const now = new Date();
    const todayYmd = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const chosenAccId = quickExpAccountId || cashAccounts[0]?.id || 'TUNAI';
    setQuickExpSaving(true);
    try {
      await createExpenseOnServer({
        date: todayYmd,
        category: quickExpCategory,
        title: finalTitle,
        amount: num,
        paymentMethod: chosenAccId,
        note: 'Dicatat dari Kasir POS',
        picName: currentUser?.name || 'Kasir',
      });
      setIsQuickExpenseOpen(false);
      setQuickExpTitle('');
      setQuickExpAmount('');
      sound.playScanSuccess?.();
      setToastNotice({ type: 'success', message: `Pengeluaran "${finalTitle}" (Rp ${num.toLocaleString('id-ID')}) tersimpan.` });
    } catch {
      sound.playScanError();
      setToastNotice({ type: 'info', message: 'Gagal menyimpan pengeluaran. Coba lagi.' });
    } finally {
      setQuickExpSaving(false);
    }
  };
  const [tenderedStr, setTenderedStr] = useState('');
  const [shippingCostStr, setShippingCostStr] = useState('');
  const [overallDiscountStr, setOverallDiscountStr] = useState('');
  const [orderNote, setOrderNote] = useState('');
  const [holdListOpen, setHoldListOpen] = useState(false);
  const [orderCounter, setOrderCounter] = useState(52);
  const [cfdModalOpen, setCfdModalOpen] = useState(false);

  // Wholesale / Tempo State
  const [tempoType, setTempoType] = useState<'ZERO_DP' | 'DP'>('ZERO_DP');
  const [tempoDpStr, setTempoDpStr] = useState<string>('');
  const [tempoDueDate, setTempoDueDate] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  });
  const [tempoNotes, setTempoNotes] = useState<string>('Pelunasan saat barang sampai');
  
  // Weight Popup State
  const [weightPopupOpen, setWeightPopupOpen] = useState(false);
  const [weightProduct, setWeightProduct] = useState<any>(null);
  const [weightInput, setWeightInput] = useState<number | string>('');

  // Variant Popup State (produk dengan varian: pilih varian dulu sebelum masuk keranjang)
  const [variantProduct, setVariantProduct] = useState<any>(null);

  // Multi-tier Modal State (Dus, Lusin/Renceng/Slop, Eceran)
  const [tierModalProduct, setTierModalProduct] = useState<{
    product: any;
    customQty: number;
  } | null>(null);

  // Payment Popup State & 4-Layer Anti-Double-Payment Lock
  const [shiftModalOpen, setShiftModalOpen] = useState(false);
  const [shiftForceOpen, setShiftForceOpen] = useState(false);
  const [activeShiftDocNo, setActiveShiftDocNo] = useState<string | null>(null);
  const [requireShiftClosingReport, setRequireShiftClosingReport] = useState(true);

  // Cek status shift saat POS dimuat: jika toko mewajibkan kas awal & belum ada shift aktif -> paksa buka shift
  useEffect(() => {
    let cancelled = false;
    import('./utils/shiftAttendance').then(async (m) => {
      const data = await m.fetchShiftsFromServer();
      if (cancelled) return;
      setActiveShiftDocNo(data.activeShift ? data.activeShift.docNo : null);
      setRequireShiftClosingReport(Boolean(data.config.requireClosingReport));
      if (!data.activeShift && data.config.requireOpeningCash) {
        setShiftForceOpen(true);
        setShiftModalOpen(true);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const [paymentPopupOpen, setPaymentPopupOpen] = useState(false);
  const [isProcessingPayment, setIsProcessingPayment] = useState(false);
  const [paymentErrorMsg, setPaymentErrorMsg] = useState<string | null>(null);
  const paymentSubmitLockRef = useRef(false);
  const pendingSaleIdRef = useRef<string | null>(null);

  // Reset idempotency key & error setiap kali modal pembayaran ditutup
  useEffect(() => {
    if (!paymentPopupOpen) {
      pendingSaleIdRef.current = null;
      setPaymentErrorMsg(null);
    }
  }, [paymentPopupOpen]);

  // Struk yang baru dicetak (pratinjau + cetak ulang)
  const [receipt, setReceipt] = useState<{ sale: SalesTransaction; options: ReceiptOptions; autoPrint?: boolean } | null>(null);

  // Camera Scanner State
  const [cameraScannerOpen, setCameraScannerOpen] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [visibleCatalogCount, setVisibleCatalogCount] = useState<number>(60);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setVisibleCatalogCount(60);
  }, [activeCat, searchQuery]);

  // View Mode: 'grid' (standar foto), 'compact' (ringkas hemat ruang), 'list' (daftar cepat)
  const [viewMode, setViewMode] = useState<'grid' | 'compact' | 'list'>(() => {
    try {
      return (localStorage.getItem('pos_view_mode') as 'grid' | 'compact' | 'list') || 'grid';
    } catch {
      return 'grid';
    }
  });

  const handleViewModeChange = (mode: 'grid' | 'compact' | 'list') => {
    setViewMode(mode);
    try {
      localStorage.setItem('pos_view_mode', mode);
    } catch {}
  };

  // State Ubah Harga Manual (Harga Khusus)
  const [customPriceModalOpen, setCustomPriceModalOpen] = useState(false);
  const [editingCartItem, setEditingCartItem] = useState<any>(null);
  const [customPriceInput, setCustomPriceInput] = useState<string>('');
  const [customPriceNoteInput, setCustomPriceNoteInput] = useState<string>('');
  const [customPriceApplyQty, setCustomPriceApplyQty] = useState<'all' | 'split'>('all');

  const openCustomPriceModal = (item: any) => {
    setEditingCartItem(item);
    setCustomPriceInput(String(item.price || 0));
    setCustomPriceNoteInput(item.customPriceNote || (item.isCustomPrice ? 'Harga Khusus' : ''));
    setCustomPriceApplyQty('all');
    setCustomPriceModalOpen(true);
  };

  const handleSaveCustomPrice = async () => {
    if (!editingCartItem) return;
    const newPrice = Math.max(0, parseInt(customPriceInput.replace(/\D/g, '') || '0', 10));
    const origPrice = editingCartItem.originalPrice != null ? editingCartItem.originalPrice : editingCartItem.price;
    const isDifferent = newPrice !== origPrice;

    // PROTEKSI ANTI-HUMAN-ERROR KASIR: Cegah salah ketik harga khusus di bawah Modal HPP (wajib OTP Admin!)
    const masterProd = storeProducts.find((p) => p.id === editingCartItem.id);
    const baseUnitCost = Number(masterProd?.purchasePrice ?? editingCartItem.purchasePrice ?? 0);
    const tierMult = Number(editingCartItem.tierMultiplier) || 1;
    const minModalLinePrice = Math.round(baseUnitCost * tierMult);
    if (minModalLinePrice > 0 && newPrice < minModalLinePrice) {
      const proceed = window.confirm(
        `⚠️ PERINGATAN HARGA DI BAWAH MODAL HPP!\n\n` +
        `Produk: ${editingCartItem.name}\n` +
        `Modal HPP: ${formatIDR(minModalLinePrice)}\n` +
        `Harga yang Anda ketik: ${formatIDR(newPrice)} (Rugi -${formatIDR(minModalLinePrice - newPrice)}/unit)\n\n` +
        `Periksa apakah Anda kurang mengetik angka nol! Jika tetap ingin memberikan harga di bawah HPP, wajib verifikasi Kode OTP Administrator.`
      );
      if (!proceed) return;
      const otpOk = await ensureAdminOtp({
        scope: 'DATA_MUTATION',
        actionLabel: `Harga Khusus di Bawah HPP (${editingCartItem.name}: ${formatIDR(newPrice)} < Modal ${formatIDR(minModalLinePrice)})`,
      });
      if (!otpOk) return;
    }

    setCart(prev => {
      // Jika user memilih untuk memisahkan 1 pcs (saat qty > 1)
      if (customPriceApplyQty === 'split' && editingCartItem.qty > 1 && isDifferent) {
        const remainingQty = Math.round((editingCartItem.qty - 1) * 1000) / 1000;
        
        // Cek apakah sudah ada baris harga normal lain untuk produk & varian ini
        const existingNormal = prev.find(i => 
          i.cartId !== editingCartItem.cartId && 
          sameLine(i, editingCartItem) && 
          !i.isCustomPrice && 
          i.price === origPrice
        );

        let nextCart = prev.map(item => {
          if (item.cartId === editingCartItem.cartId) {
            return {
              ...item,
              qty: 1,
              price: newPrice,
              originalPrice: origPrice,
              isCustomPrice: true,
              customPriceNote: customPriceNoteInput.trim() || 'Harga Khusus'
            };
          }
          if (existingNormal && item.cartId === existingNormal.cartId) {
            return {
              ...item,
              qty: Math.round((item.qty + remainingQty) * 1000) / 1000
            };
          }
          return item;
        });

        if (!existingNormal) {
          nextCart.push({
            ...editingCartItem,
            cartId: Date.now().toString() + Math.random().toString(36).slice(2, 6),
            qty: remainingQty,
            price: origPrice,
            originalPrice: origPrice,
            isCustomPrice: false,
            customPriceNote: ''
          });
        }

        return nextCart;
      }

      // Terapkan ke seluruh kuantitas di baris ini
      return prev.map(item => {
        if (item.cartId === editingCartItem.cartId) {
          return {
            ...item,
            price: newPrice,
            originalPrice: origPrice,
            isCustomPrice: isDifferent,
            customPriceNote: isDifferent ? (customPriceNoteInput.trim() || 'Harga Khusus') : ''
          };
        }
        return item;
      });
    });

    setCustomPriceModalOpen(false);
    setEditingCartItem(null);
  };

  const handleResetCustomPrice = () => {
    if (!editingCartItem) return;
    const storeItem = storeProducts.find(p => p.id === editingCartItem.id);
    const standardPrice = storeItem ? resolvePrice(storeItem, editingCartItem.variantId, orderType) : (editingCartItem.originalPrice || editingCartItem.price);

    setCart(prev => {
      // Cek apakah sudah ada baris harga normal lain untuk produk ini
      const existingNormalLine = prev.find(i => 
        i.cartId !== editingCartItem.cartId && 
        sameLine(i, editingCartItem) && 
        !i.isCustomPrice && 
        i.price === standardPrice
      );

      if (existingNormalLine) {
        // Gabungkan ke baris normal yang sudah ada
        return prev
          .filter(i => i.cartId !== editingCartItem.cartId)
          .map(i => i.cartId === existingNormalLine.cartId 
            ? { ...i, qty: Math.round((i.qty + editingCartItem.qty) * 1000) / 1000 } 
            : i
          );
      }

      return prev.map(item => {
        if (item.cartId === editingCartItem.cartId) {
          return {
            ...item,
            price: standardPrice,
            originalPrice: standardPrice,
            isCustomPrice: false,
            customPriceNote: ''
          };
        }
        return item;
      });
    });

    setCustomPriceModalOpen(false);
    setEditingCartItem(null);
  };




  // Mobile: keranjang tampil sebagai bottom sheet (gaya iOS)
  const [cartSheetOpen, setCartSheetOpen] = useState(false);
  // Perangkat sentuh (HP/tablet): jangan auto-focus search agar keyboard tidak langsung muncul
  const isTouchDevice = typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches;

  // Tutup sheet otomatis jika keranjang kosong (setelah bayar / hold / hapus semua)
  useEffect(() => {
    if (cart.length === 0) setCartSheetOpen(false);
  }, [cart.length]);

  // Varian multiplier saat discan dengan perkalian (misal 5*kode)
  const [pendingVariantQty, setPendingVariantQty] = useState<number>(1);

  // Floating Dynamic Island Toast notification
  const toastSeqRef = useRef(0);
  const [toastNotice, setToastNoticeState] = useState<{ id: number; type: 'success' | 'error' | 'info'; message: string } | null>(null);
  const setToastNotice = useCallback((next: { type: 'success' | 'error' | 'info'; message: string } | null) => {
    if (!next) {
      setToastNoticeState(null);
      return;
    }
    toastSeqRef.current += 1;
    setToastNoticeState({ ...next, id: toastSeqRef.current });
  }, []);

  // Point 7: Modal Pendaftaran Produk Baru saat Barcode tak ditemukan (Form Lengkap)
  const [quickRegModalOpen, setQuickRegModalOpen] = useState(false);
  const [quickRegBarcode, setQuickRegBarcode] = useState('');
  const [quickRegQty, setQuickRegQty] = useState<number>(1);
  const [restockModalOpen, setRestockModalOpen] = useState(false);

  // Point 8: Modal Cetak Label Stiker Bluetooth / Browser (Single & Bulk)
  const [labelModalProduct, setLabelModalProduct] = useState<any | null>(null);
  const [labelModalProducts, setLabelModalProducts] = useState<any[] | null>(null);
  const [labelPickerOpen, setLabelPickerOpen] = useState(false);
  const [labelPickerSearch, setLabelPickerSearch] = useState('');
  const [labelPickerCategory, setLabelPickerCategory] = useState('ALL');
  const [selectedLabelProductIds, setSelectedLabelProductIds] = useState<string[]>([]);

  // Auto-dismiss toast notice
  useEffect(() => {
    if (toastNotice) {
      const timer = setTimeout(() => setToastNotice(null), 2600);
      return () => clearTimeout(timer);
    }
  }, [toastNotice, setToastNotice]);

  const [licenseInfo, setLicenseInfo] = useState<{
    allowed: boolean;
    status: string;
    expiresAt?: string | null;
    remainingDays?: number | null;
    trial?: { is_trial?: boolean; quota?: number; used?: number; remaining?: number } | null;
  } | null>(null);

  useEffect(() => {
    const applyLicense = (data: any) => {
      if (!data) return;
      const status = data.status || (data.allowed ? 'active' : 'locked');
      const remDays = data.remainingDays ?? data.daysLeft ?? null;
      setLicenseInfo({
        allowed: Boolean(data.allowed),
        status,
        expiresAt: data.expiresAt || null,
        remainingDays: remDays,
        trial: data.trial || null,
      });
    };

    fetch('/api/license/status')
      .then((r) => r.json())
      .then(applyLicense)
      .catch(() => {});

    const handleLicenseChange = (e: any) => applyLicense(e.detail);
    const handleLicenseLocked = () => {
      setLicenseInfo((prev) => ({
        ...(prev || { status: 'locked' }),
        allowed: false,
        status: 'locked',
      }));
      setPaymentPopupOpen(false);
    };
    const handleLicenseUnlocked = (e: any) => applyLicense(e.detail?.license || e.detail);

    window.addEventListener('voc:license-changed', handleLicenseChange);
    window.addEventListener('voc:license-locked', handleLicenseLocked);
    window.addEventListener('voc:license-unlocked', handleLicenseUnlocked);
    window.addEventListener('voc:license-updated', handleLicenseChange);

    return () => {
      window.removeEventListener('voc:license-changed', handleLicenseChange);
      window.removeEventListener('voc:license-locked', handleLicenseLocked);
      window.removeEventListener('voc:license-unlocked', handleLicenseUnlocked);
      window.removeEventListener('voc:license-updated', handleLicenseChange);
    };
  }, []);

  const [productBundles, setProductBundles] = useState<ProductBundle[]>(() => loadLocalBundles());
  const activeBundles = useMemo(
    () => productBundles.filter(b => b.isActive && b.items.length >= 2),
    [productBundles]
  );

  const CATEGORIES = [
    { id: 'all', name: 'SEMUA (ALL)', icon: <LayoutGrid size={16} /> },
    ...(activeBundles.length > 0
      ? [{ id: '__bundles__', name: `PAKET BUNDLE (${activeBundles.length})`, icon: <Sparkles size={16} /> }]
      : []),
    ...categories.map(cat => ({
      id: cat.toLowerCase(),
      name: cat.toUpperCase(),
      icon: <Package size={16} />
    }))
  ];

  // Harga efektif: harga varian jika diisi, jika kosong ikut harga produk induk.
  // Tipe GROSIR memakai harga grosir (varian -> induk), lainnya memakai harga jual.
  const resolvePrice = (p: any, variantId: string | undefined | null, type: string) => {
    const v = variantId ? (p.variants || []).find((x: any) => x.id === variantId) : null;
    const sell = v?.sellingPrice && v.sellingPrice > 0 ? v.sellingPrice : p.sellingPrice;
    let wholesale = v?.wholesalePrice && v.wholesalePrice > 0 ? v.wholesalePrice : p.wholesalePrice;
    // Fallback cerdas: jika produk belum memiliki wholesalePrice tapi memiliki boxPrice saat boxCapacity <= 1
    if ((!wholesale || wholesale <= 0) && Number(p.boxPrice) > 0 && (!p.boxCapacity || p.boxCapacity <= 1)) {
      wholesale = p.boxPrice;
    }
    return type === 'TAKEAWAY' && wholesale ? wholesale : sell;
  };

  // Helper penentu harga efektif satuan, status tier (GROSIR vs ECERAN), dan catatan harga otomatis
  const getEffectiveUnitPrice = (
    item: any,
    qty: number,
    type: string
  ): { price: number; tierType: 'BOX' | 'MID' | 'RETAIL' | 'WHOLESALE'; note: string; originalPrice: number } => {
    // 1. Jika harga khusus manual supervisor (custom price), kunci harga tersebut
    if (item.isCustomPrice) {
      return {
        price: item.price,
        tierType: item.tierType || 'RETAIL',
        note: item.customPriceNote || '',
        originalPrice: item.originalPrice || item.price
      };
    }

    // 2. Jika kemasan fisik Dus (BOX), harga adalah harga 1 Dus utuh (tidak boleh tertimpa harga 1 pcs)
    if (item.tierType === 'BOX') {
      const bPrice = Number(item.boxPrice) > 0 
        ? Number(item.boxPrice) 
        : (Number(item.retailPrice || item.originalPrice || item.price) * (Number(item.boxCapacity || item.tierMultiplier) || 1));
      return {
        price: bPrice,
        tierType: 'BOX',
        note: '',
        originalPrice: bPrice
      };
    }

    // 3. Jika kemasan fisik Menengah (MID / Renceng / Slop)
    if (item.tierType === 'MID') {
      const mPrice = Number(item.midPrice) > 0 
        ? Number(item.midPrice) 
        : (Number(item.retailPrice || item.originalPrice || item.price) * (Number(item.midCapacity || item.tierMultiplier) || 1));
      return {
        price: mPrice,
        tierType: 'MID',
        note: '',
        originalPrice: mPrice
      };
    }

    // 4. Untuk Eceran / Grosir Satuan:
    const normalRetail = Number(item.retailPrice || item.originalPrice || item.price);
    const wholesaleP = Number(item.wholesalePrice) || 0;
    const minW = Number(item.minWholesaleQty) || 0;

    // A. Mode GROSIR / PARTAI aktif di kasir
    if (type === 'TAKEAWAY' && wholesaleP > 0) {
      return {
        price: wholesaleP,
        tierType: 'WHOLESALE',
        note: 'Grosir / Partai',
        originalPrice: normalRetail
      };
    }

    // B. Mode REGULER: Auto-switch Grosir berdasarkan kuantitas minimal (Poin 2 & Poin 3)
    if (wholesaleP > 0 && minW > 0 && wholesaleP < normalRetail) {
      // Jika kuantitas memenuhi atau melebihi batas minimal pembelian grosir (Poin 3)
      if (qty >= minW) {
        return {
          price: wholesaleP,
          tierType: 'WHOLESALE',
          note: `Harga Grosir (Min ${minW} ${item.unit || 'Pcs'})`,
          originalPrice: normalRetail
        };
      } else {
        // Jika kuantitas di bawah minimal grosir (Poin 2) -> Kembali ke Eceran Normal!
        return {
          price: normalRetail,
          tierType: 'RETAIL',
          note: '',
          originalPrice: normalRetail
        };
      }
    }

    // Default Eceran
    return {
      price: normalRetail,
      tierType: 'RETAIL',
      note: '',
      originalPrice: normalRetail
    };
  };

  // Available stock = physical stock - reserved
  const PRODUCTS = storeProducts.filter(p => p.isActive !== false).map((p, i) => {
    const availableStock = p.stock - (p.reserved || 0);
    const minStock = p.minStock ?? 10;
    const isLowStock = availableStock <= minStock;
    const isBoxValid = Boolean(p.boxCapacity && p.boxCapacity > 1);
    const boxPriceVal = Number(p.boxPrice) || 0;
    const effectiveWholesalePrice = (p.wholesalePrice && p.wholesalePrice > 0)
      ? p.wholesalePrice
      : (!isBoxValid && boxPriceVal > 0 ? boxPriceVal : 0);
    const effectiveBoxPrice = isBoxValid ? boxPriceVal : 0;
    const effectiveBoxCapacity = isBoxValid ? (p.boxCapacity || 1) : 1;

    const variants = (p.variants || []).map(v => ({
      id: v.id,
      name: v.name,
      barcode: v.barcode || '',
      sku: v.sku || '',
      image: v.image || '',
      price: resolvePrice(p, v.id, orderType),
      wholesalePrice: v.wholesalePrice && v.wholesalePrice > 0 ? v.wholesalePrice : (effectiveWholesalePrice || 0),
      minWholesaleQty: v.minWholesaleQty && v.minWholesaleQty > 0 ? v.minWholesaleQty : (p.minWholesaleQty || 0),
      availableStock: v.stock - (v.reserved || 0),
    }));
    
    return {
      id: p.id,
      sku: p.sku || '',
      barcode: p.barcode || p.sku || '',
      name: p.name,
      price: resolvePrice(p, null, orderType),
      wholesalePrice: effectiveWholesalePrice,
      purchasePrice: Number(p.purchasePrice) || 0,
      minWholesaleQty: p.minWholesaleQty || 0,
      type: p.category,
      unit: p.unit || 'Pcs',
      badge: (i + 1).toString().padStart(2, '0'),
      img: getProductImage(p.image),
      tag: availableStock <= 0 ? 'STOK HABIS' : (isLowStock ? 'STOK TIPIS' : (i === 0 ? 'BESTSELLER' : '')),
      tagColor: availableStock <= 0 ? 'out' : (isLowStock ? 'promo' : ''),
      availableStock: availableStock,  // actual available stock
      rawStock: p.stock,
      variants,
      boxBarcode: isBoxValid ? (p.boxBarcode || '') : '',
      boxCapacity: effectiveBoxCapacity,
      boxPrice: effectiveBoxPrice,
      midUnitName: p.midUnitName || '',
      midBarcode: p.midBarcode || '',
      midCapacity: (p.midCapacity && p.midCapacity > 1) ? p.midCapacity : 0,
      midPrice: (p.midCapacity && p.midCapacity > 1) ? (p.midPrice || 0) : 0,
      retailBarcode: p.retailBarcode || '',
    };
  });

  // Automatically update prices in the cart if the order type changes (kecuali item dengan harga khusus manual)
  useEffect(() => {
    setCart(prev => prev.map(item => {
      if (item.isCustomPrice) return item;
      // JANGAN ubah harga Dus (BOX) atau Menengah (MID) menjadi harga 1 pcs eceran
      if (item.tierType === 'BOX' || item.tierType === 'MID') return item;

      const storeItem = storeProducts.find(p => p.id === item.id);
      const retailP = storeItem ? (storeItem.sellingPrice || item.retailPrice || item.originalPrice) : (item.retailPrice || item.originalPrice);
      const wholesaleP = storeItem ? (storeItem.wholesalePrice || item.wholesalePrice || 0) : (item.wholesalePrice || 0);
      const minW = storeItem ? (storeItem.minWholesaleQty || item.minWholesaleQty || 0) : (item.minWholesaleQty || 0);

      const eff = getEffectiveUnitPrice({
        ...item,
        retailPrice: retailP,
        wholesalePrice: wholesaleP,
        minWholesaleQty: minW
      }, item.qty, orderType);

      return {
        ...item,
        price: eff.price,
        tierType: eff.tierType,
        customPriceNote: eff.note,
        originalPrice: eff.originalPrice,
        retailPrice: retailP,
        wholesalePrice: wholesaleP,
        minWholesaleQty: minW
      };
    }));
  }, [orderType, storeProducts]);

  const subtotal = cart.reduce((sum, item) => sum + (Math.round(item.price * item.qty)), 0);
  const overallDiscount = Math.max(0, parseInt(overallDiscountStr.replace(/\D/g, '') || '0', 10));
  const shippingCost = Math.max(0, parseInt(shippingCostStr.replace(/\D/g, '') || '0', 10));
  const discountedSubtotal = Math.max(0, subtotal - overallDiscount);
  const ppnMode = getSavedPpnMode();
  const isPpnInclusive = taxEnabled && ppnMode === 'INCLUSIVE' && taxRate > 0;
  const tax = taxEnabled
    ? (isPpnInclusive
        ? Math.max(0, discountedSubtotal - Math.round(discountedSubtotal / (1 + taxRate / 100)))
        : Math.round(discountedSubtotal * (taxRate / 100)))
    : 0;
  const totalBeforeRounding = subtotal > 0
    ? (isPpnInclusive ? (discountedSubtotal + shippingCost) : (discountedSubtotal + tax + shippingCost))
    : 0;
  const total = roundingUnit > 0 ? Math.ceil(totalBeforeRounding / roundingUnit) * roundingUnit : totalBeforeRounding;
  const rounding = total - totalBeforeRounding;
  const tendered = parseInt(tenderedStr || '0', 10);
  const change = tendered - total;

  const formatIDR = (num: number) => {
    return 'Rp ' + num.toLocaleString('id-ID');
  };

  // Aturan Apriori tersimpan dari Back-Office & PostgreSQL Server (sesuai Gambar III.3)
  const [publishedApriori, setPublishedApriori] = useState<PublishedAprioriConfig | null>(() => loadPublishedAprioriConfig());
  const [dismissedSuggestionIds, setDismissedSuggestionIds] = useState<string[]>([]);
  const [aiAdoptedProductIds, setAiAdoptedProductIds] = useState<string[]>([]);
  const [showAllSuggestions, setShowAllSuggestions] = useState<boolean>(false);
  const [aiCardCollapsed, setAiCardCollapsed] = useState<boolean>(false);
  const [prioritizeProfit, setPrioritizeProfit] = useState<boolean>(false);

  useEffect(() => {
    const onRulesUpdated = (e: Event) => {
      const custom = e as CustomEvent<PublishedAprioriConfig>;
      setPublishedApriori(custom.detail || loadPublishedAprioriConfig());
    };
    window.addEventListener(PUBLISHED_APRIORI_EVENT, onRulesUpdated);

    // Sinkron awal dari server PostgreSQL (/api/analytics/association/published & /api/analytics/bundles)
    fetchPublishedAprioriFromServer().then((res) => {
      if (res?.publishedConfig) {
        setPublishedApriori(res.publishedConfig);
      }
    });
    fetchBundlesFromServer().then(setProductBundles);

    const onBundlesEvent = (e: Event) => {
      const custom = e as CustomEvent<ProductBundle[]>;
      if (Array.isArray(custom.detail)) setProductBundles(custom.detail);
    };
    window.addEventListener(BUNDLES_UPDATED_EVENT, onBundlesEvent);

    // Real-time update lintas terminal via Socket.IO
    const socket = getSocket();
    const handleSocketRulesUpdated = (cfg: PublishedAprioriConfig) => {
      if (cfg && Array.isArray(cfg.rules)) {
        savePublishedAprioriConfig(cfg);
        setPublishedApriori(cfg);
      }
    };
    const handleSocketBundlesUpdated = (bundles: ProductBundle[]) => {
      if (Array.isArray(bundles)) {
        saveLocalBundles(bundles);
        setProductBundles(bundles);
      }
    };
    socket.on('association_rules_updated', handleSocketRulesUpdated);
    socket.on('product_bundles_updated', handleSocketBundlesUpdated);

    return () => {
      window.removeEventListener(PUBLISHED_APRIORI_EVENT, onRulesUpdated);
      window.removeEventListener(BUNDLES_UPDATED_EVENT, onBundlesEvent);
      socket.off('association_rules_updated', handleSocketRulesUpdated);
      socket.off('product_bundles_updated', handleSocketBundlesUpdated);
    };
  }, []);

  // Reset status saran ter-dismiss & adopsi saat keranjang dikosongkan
  useEffect(() => {
    if (cart.length === 0) {
      if (dismissedSuggestionIds.length > 0) setDismissedSuggestionIds([]);
      if (aiAdoptedProductIds.length > 0) setAiAdoptedProductIds([]);
      if (showAllSuggestions) setShowAllSuggestions(false);
    }
  }, [cart.length]);

  // Apriori AI Rules untuk Rekomendasi Cross-Selling Realtime (Wajib Lift > 1, selaras Back-Office)
  const aprioriRules = useMemo(() => {
    if (publishedApriori && publishedApriori.rules.length > 0) {
      return publishedApriori.rules.filter(r => r.lift > 1.0);
    }
    if (!sales || sales.length === 0) return [];
    const prodMap: Record<string, string> = {};
    for (const p of storeProducts) {
      prodMap[p.id] = p.name;
    }
    let res = runApriori(sales, 0.03, 0.3, prodMap, {
      excludeSingleItem: true,
      onlyPositiveLift: true,
      splitMode: 'chronological_80_20',
      minSupportCountOverride: 2,
    });
    // Jika dataset lokal masih < 5 nota valid sehingga belum menghasilkan aturan min 2x, izinkan min 1x
    if (res.rules.length === 0 && res.preprocessing.validBaskets > 0 && res.preprocessing.validBaskets < 5) {
      res = runApriori(sales, 0.03, 0.3, prodMap, {
        excludeSingleItem: true,
        onlyPositiveLift: true,
        splitMode: 'chronological_80_20',
        minSupportCountOverride: 1,
      });
    }
    return res.rules.filter(r => r.lift > 1.0);
  }, [publishedApriori, sales, storeProducts]);

  // Rekomendasi Cross-Selling berbasis Apriori (+ Profit-Weighted Ranking & Cold-Start Fallback)
  const { cashierSuggestions, cashierStockMap, recommendedProductMap, isColdStartMode } = useMemo(() => {
    const stockMap: Record<string, number> = {};
    const marginMap: Record<string, number> = {};
    const wholesaleMap: Record<string, boolean> = {};
    for (const p of PRODUCTS) {
      stockMap[p.id] = p.variants && p.variants.length > 0
        ? p.variants.reduce((sum, v) => sum + Math.max(0, Number(v.availableStock) || 0), 0)
        : Math.max(0, Number(p.availableStock) || 0);
      marginMap[p.id] = Math.max(0, (Number(p.price) || 0) - (Number(p.purchasePrice) || 0));
      wholesaleMap[p.id] = Number(p.wholesalePrice) > 0;
    }
    if (cart.length === 0) {
      return {
        cashierSuggestions: [] as CrossSellSuggestion[],
        cashierStockMap: stockMap,
        recommendedProductMap: new Map<string, CrossSellSuggestion>(),
        isColdStartMode: false,
      };
    }
    const cartProductIds = cart.map(i => String(i.id));
    const dismissedSet = new Set(dismissedSuggestionIds);
    let list = aprioriRules.length > 0
      ? getCrossSellingSuggestions(cartProductIds, aprioriRules, 8, stockMap, dismissedSet, {
          marginMap,
          prioritizeProfit,
          wholesaleMap,
        })
      : [];
    let coldStart = false;
    if (list.length === 0) {
      list = getColdStartSuggestions(cartProductIds, PRODUCTS, sales, 2, stockMap, dismissedSet, marginMap);
      coldStart = list.length > 0;
    }
    const recMap = new Map<string, CrossSellSuggestion>();
    for (const item of list) recMap.set(item.productId, item);
    return {
      cashierSuggestions: list,
      cashierStockMap: stockMap,
      recommendedProductMap: recMap,
      isColdStartMode: coldStart,
    };
  }, [cart, aprioriRules, PRODUCTS, sales, dismissedSuggestionIds, prioritizeProfit]);

  // Paket Bundle aktif yang komponennya bersinggungan dengan isi keranjang saat ini (upsell Hemat Paket!)
  const matchingBundleUpsells = useMemo(() => {
    if (cart.length === 0 || activeBundles.length === 0) return [];
    const cartProductIds = new Set(cart.map(i => String(i.id)));
    return activeBundles
      .map(b => ({ bundle: b, metrics: computeBundleMetrics(b, PRODUCTS) }))
      .filter(({ bundle, metrics }) => {
        if (metrics.availableStock <= 0 || metrics.missingProducts.length > 0) return false;
        const alreadyFullBundle = cart.some(ci => String(ci.customPriceNote || '') === `Paket: ${bundle.name}`);
        if (alreadyFullBundle) return false;
        return bundle.items.some(it => cartProductIds.has(String(it.productId)));
      })
      .slice(0, 2);
  }, [cart, activeBundles, PRODUCTS]);

  // Tambah Paket Bundle ke keranjang (memvalidasi stok seluruh komponen & membagi harga promo proporsional ke tiap SKU agar HPP/stok akurat)
  const handleAddBundleToCart = (bundle: ProductBundle, replaceMatchingSingles: boolean = false) => {
    const metrics = computeBundleMetrics(bundle, PRODUCTS);
    if (metrics.missingProducts.length > 0) {
      sound.playScanError();
      alert(`Produk komponen paket (${metrics.missingProducts.join(', ')}) tidak ditemukan di katalog aktif.`);
      return;
    }

    const preparedComponents: Array<{
      prod: any;
      chosenVar: any | null;
      qty: number;
      normalUnitPrice: number;
    }> = [];

    for (const bItem of bundle.items) {
      const prod = PRODUCTS.find(p => String(p.id) === String(bItem.productId));
      if (!prod) {
        sound.playScanError();
        alert(`Produk "${bItem.productName}" tidak tersedia.`);
        return;
      }
      const needQty = Math.max(1, Number(bItem.qty) || 1);
      const chosenVar = prod.variants && prod.variants.length > 0
        ? (prod.variants.find((v: any) => Number(v.availableStock) >= needQty) || prod.variants[0])
        : null;
      const avail = chosenVar ? Number(chosenVar.availableStock) || 0 : Number(prod.availableStock) || 0;

      const existingBaseQty = cart
        .filter(i => i.id === prod.id && (i.variantId || null) === (chosenVar?.id || null))
        .reduce((sum, i) => sum + (i.qty * (i.tierMultiplier || 1)), 0);

      const replaceableQty = replaceMatchingSingles
        ? Math.min(
            needQty,
            cart
              .filter(i => i.id === prod.id && !i.isCustomPrice && i.tierType !== 'BOX' && i.tierType !== 'MID')
              .reduce((sum, i) => sum + i.qty, 0)
          )
        : 0;

      if (existingBaseQty - replaceableQty + needQty > avail) {
        sound.playScanError();
        alert(`Stok "${prod.name}" tidak mencukupi untuk Paket ${bundle.name} (tersedia ${avail} ${prod.unit || 'Pcs'}).`);
        return;
      }

      preparedComponents.push({
        prod,
        chosenVar,
        qty: needQty,
        normalUnitPrice: chosenVar ? (Number(chosenVar.price) || Number(prod.price) || 0) : (Number(prod.price) || 0),
      });
    }

    const totalNormal = preparedComponents.reduce((s, c) => s + c.normalUnitPrice * c.qty, 0);
    const targetTotal = Math.round(Number(bundle.bundlePrice) || totalNormal);
    const ratio = totalNormal > 0 ? targetTotal / totalNormal : 1;
    let allocated = 0;

    setCart(prev => {
      let nextCart = [...prev];

      // Jika mode Upgrade/Lengkapi Paket, kurangi item eceran tunggal yang digabung ke paket agar tidak dobel tagih
      if (replaceMatchingSingles) {
        for (const comp of preparedComponents) {
          let toDeduct = comp.qty;
          nextCart = nextCart
            .map(line => {
              if (
                toDeduct > 0 &&
                line.id === comp.prod.id &&
                !line.isCustomPrice &&
                line.tierType !== 'BOX' &&
                line.tierType !== 'MID'
              ) {
                const take = Math.min(toDeduct, line.qty);
                toDeduct -= take;
                const rem = line.qty - take;
                return rem > 0 ? { ...line, qty: rem } : null;
              }
              return line;
            })
            .filter(Boolean) as any[];
        }
      }

      const bundleStamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      const addedLines = preparedComponents.map((comp, idx) => {
        const isLast = idx === preparedComponents.length - 1;
        let bundleUnitPrice: number;
        if (!isLast) {
          bundleUnitPrice = Math.max(0, Math.round(comp.normalUnitPrice * ratio));
          allocated += bundleUnitPrice * comp.qty;
        } else {
          const remainingTotal = Math.max(0, targetTotal - allocated);
          bundleUnitPrice = comp.qty > 1 ? Math.round(remainingTotal / comp.qty) : remainingTotal;
        }

        return {
          ...comp.prod,
          cartId: `BND-${bundle.id}-${comp.prod.id}-${bundleStamp}-${idx}`,
          variantId: comp.chosenVar?.id || undefined,
          variantName: comp.chosenVar?.name || undefined,
          qty: comp.qty,
          price: bundleUnitPrice,
          originalPrice: comp.normalUnitPrice,
          retailPrice: comp.normalUnitPrice,
          wholesalePrice: Number(comp.prod.wholesalePrice) || 0,
          minWholesaleQty: Number(comp.prod.minWholesaleQty) || 0,
          isCustomPrice: true,
          customPriceNote: `Paket: ${bundle.name}`,
          tierType: 'RETAIL',
          tierUnit: comp.prod.unit || 'Pcs',
          tierMultiplier: 1,
        };
      });

      return [...nextCart, ...addedLines];
    });

    sound.playScanSuccess();
    setToastNotice({
      type: 'success',
      message: `Paket "${bundle.name}" masuk keranjang (Hemat ${formatIDR(metrics.savingsAmount)})`
    });
  };

  // Synchronize state with Customer Facing Display (CFD) in real-time
  const emitCfdState = useCallback((override?: any) => {
    const cfdItems = cart.map(item => ({
      id: String(item.id),
      cartId: item.cartId || `${item.id}-${item.selectedVariant?.id || 'std'}`,
      name: item.name,
      variantName: item.variantName || item.selectedVariant?.name || '',
      barcode: item.barcode || '',
      sku: item.sku || '',
      price: item.price,
      originalPrice: item.originalPrice,
      qty: item.qty,
      unit: item.unit || 'Pcs',
      subtotal: Math.round(item.price * item.qty),
      img: item.img || null,
      isCustomPrice: item.isCustomPrice,
      customPriceNote: item.customPriceNote,
    }));

    const totalQty = cart.reduce((sum, item) => sum + (item.qty || 1), 0);

    const payload = {
      tenantId: 'TID-DEMO-123',
      storeName: appName,
      storeLogo: appLogo,
      cashierName: currentUser?.name || 'Kasir',
      orderNumber: orderCounter,
      orderType,
      customerName: selectedCustomer?.name || null,
      items: cfdItems,
      itemCount: cfdItems.length,
      totalQty,
      subtotal,
      discount: overallDiscount,
      shippingCost,
      tax,
      taxRate,
      taxEnabled,
      rounding,
      total,
      paymentState: {
        isOpen: paymentPopupOpen,
        method: paymentMethod,
        tendered: tendered,
        change: change,
        tempoType,
        tempoDp: Math.max(0, parseInt(tempoDpStr.replace(/\D/g, '') || '0', 10)),
        tempoDueDate,
        isCompleted: false,
        ...(override?.paymentState || {}),
      },
      lastUpdated: Date.now(),
      ...override,
    };

    sendCfdUpdate(payload);
  }, [cart, appName, appLogo, currentUser, orderCounter, orderType, selectedCustomer, subtotal, overallDiscount, shippingCost, tax, taxRate, taxEnabled, rounding, total, paymentPopupOpen, paymentMethod, tendered, change, tempoType, tempoDpStr, tempoDueDate]);

  // Synchronize CFD on every state change
  useEffect(() => {
    emitCfdState();
  }, [emitCfdState]);

  // Respond when customer tablet connects or requests sync
  useEffect(() => {
    const unsubscribe = subscribeCfd(
      () => {},
      () => {
        emitCfdState();
      }
    );
    return () => unsubscribe();
  }, [emitCfdState]);

  const handleNumpad = (val: string) => {
    if (val === 'C') {
      setTenderedStr('');
    } else {
      setTenderedStr(prev => prev === '0' ? val : prev + val);
    }
  };

  const updateQty = (cartId: string, delta: number) => {
    setCart(prev => {
      const targetItem = prev.find(i => i.cartId === cartId);
      if (!targetItem) return prev;

      const newQty = Math.max(0.01, Math.round((targetItem.qty + delta) * 1000) / 1000);
      
      // Total stok fisik produk ini yang terpakai di baris-baris LAIN di keranjang
      const otherLinesBaseUnits = prev
        .filter(i => i.id === targetItem.id && (i.variantId || null) === (targetItem.variantId || null) && i.cartId !== cartId)
        .reduce((sum, i) => sum + (i.qty * (i.tierMultiplier || 1)), 0);

      const thisMultiplier = targetItem.tierMultiplier || 1;
      if (otherLinesBaseUnits + (newQty * thisMultiplier) > targetItem.availableStock) {
        sound.playScanError();
        alert(`Stok tidak mencukupi! Total di keranjang setara ${Math.round((otherLinesBaseUnits + (newQty * thisMultiplier)) * 1000) / 1000} ${targetItem.unit || 'Pcs'}, melebihi stok tersedia (${targetItem.availableStock} ${targetItem.unit || 'Pcs'}).`);
        return prev;
      }

      // Hitung harga efektif otomatis (Auto-Wholesale jika mencapai minWholesaleQty, atau Auto-Retail jika di bawah minWholesaleQty)
      const eff = getEffectiveUnitPrice(targetItem, newQty, orderType);

      // Notifikasi toast jika harga berubah
      if (!targetItem.isCustomPrice && eff.price !== targetItem.price && (targetItem.tierType === 'RETAIL' || targetItem.tierType === 'WHOLESALE')) {
        if (eff.price < targetItem.price) {
          sound.playScanSuccess();
          setToastNotice({
            type: 'success',
            message: `🎉 Harga Grosir ${formatIDR(eff.price)} otomatis aktif untuk ${targetItem.name} (${newQty} ${targetItem.unit || 'Pcs'})`
          });
        } else if (eff.price > targetItem.price) {
          setToastNotice({
            type: 'info',
            message: `Jumlah ${newQty} ${targetItem.unit || 'Pcs'} di bawah minimal grosir, ${targetItem.name} kembali ke harga eceran ${formatIDR(eff.price)}`
          });
        }
      }

      return prev.map(item => item.cartId === cartId ? {
        ...item,
        qty: newQty,
        price: eff.price,
        tierType: eff.tierType,
        customPriceNote: eff.note,
        originalPrice: eff.originalPrice
      } : item);
    });
  };

  const setQtyValue = (cartId: string, value: number) => {
    setCart(prev => {
      const targetItem = prev.find(i => i.cartId === cartId);
      if (!targetItem) return prev;

      const safeVal = Math.max(0.01, value);
      const otherLinesBaseUnits = prev
        .filter(i => i.id === targetItem.id && (i.variantId || null) === (targetItem.variantId || null) && i.cartId !== cartId)
        .reduce((sum, i) => sum + (i.qty * (i.tierMultiplier || 1)), 0);

      const thisMultiplier = targetItem.tierMultiplier || 1;
      if (otherLinesBaseUnits + (safeVal * thisMultiplier) > targetItem.availableStock) {
        sound.playScanError();
        alert(`Stok tidak mencukupi! Hanya tersedia ${targetItem.availableStock} ${targetItem.unit || 'Pcs'}`);
        return prev;
      }

      // Hitung harga efektif otomatis (Auto-Wholesale jika mencapai minWholesaleQty, atau Auto-Retail jika di bawah minWholesaleQty)
      const eff = getEffectiveUnitPrice(targetItem, safeVal, orderType);

      // Notifikasi toast jika harga berubah
      if (!targetItem.isCustomPrice && eff.price !== targetItem.price && (targetItem.tierType === 'RETAIL' || targetItem.tierType === 'WHOLESALE')) {
        if (eff.price < targetItem.price) {
          sound.playScanSuccess();
          setToastNotice({
            type: 'success',
            message: `🎉 Harga Grosir ${formatIDR(eff.price)} otomatis aktif untuk ${targetItem.name} (${safeVal} ${targetItem.unit || 'Pcs'})`
          });
        } else if (eff.price > targetItem.price) {
          setToastNotice({
            type: 'info',
            message: `Jumlah ${safeVal} ${targetItem.unit || 'Pcs'} di bawah minimal grosir, ${targetItem.name} kembali ke harga eceran ${formatIDR(eff.price)}`
          });
        }
      }

      return prev.map(item => item.cartId === cartId ? {
        ...item,
        qty: safeVal,
        price: eff.price,
        tierType: eff.tierType,
        customPriceNote: eff.note,
        originalPrice: eff.originalPrice
      } : item);
    });
  };

  const removeRow = (cartId: string) => {
    setCart(prev => prev.filter(item => item.cartId !== cartId));
  };

  const handleDecrementDeliveryProduct = (productId: string) => {
    const matchingLines = cart.filter(i => i.id === productId);
    const targetLine = matchingLines[matchingLines.length - 1];
    if (!targetLine) return;
    if (targetLine.qty <= 1) {
      removeRow(targetLine.cartId);
    } else {
      updateQty(targetLine.cartId, -1);
    }
  };

  const sameLine = (a: any, b: any) =>
    a.id === b.id &&
    (a.variantId || null) === (b.variantId || null) &&
    (a.tierType || 'RETAIL') === (b.tierType || 'RETAIL');

  const addTierToCart = (product: any, tier: 'BOX' | 'MID' | 'RETAIL' | 'WHOLESALE', customQty: number = 1) => {
    let tierMultiplier = 1;
    let tierUnit = product.unit || 'Pcs';
    let tierPrice = product.price;
    let tierBarcode = product.retailBarcode || product.barcode;

    const retailP = Number(product.price || product.sellingPrice) || 0;
    const wholesaleP = Number(product.wholesalePrice) || 0;
    const minW = Number(product.minWholesaleQty) || 0;

    if (tier === 'BOX') {
      tierMultiplier = product.boxCapacity && product.boxCapacity > 1 ? product.boxCapacity : 1;
      tierUnit = 'Dus';
      tierPrice = product.boxPrice && Number(product.boxPrice) > 0 ? Number(product.boxPrice) : (retailP * tierMultiplier);
      tierBarcode = product.boxBarcode || product.barcode;
    } else if (tier === 'MID') {
      tierMultiplier = product.midCapacity && product.midCapacity > 1 ? product.midCapacity : 1;
      tierUnit = product.midUnitName || 'Paket';
      tierPrice = product.midPrice && Number(product.midPrice) > 0 ? Number(product.midPrice) : (retailP * tierMultiplier);
      tierBarcode = product.midBarcode || product.barcode;
    } else if (tier === 'WHOLESALE') {
      tierMultiplier = 1;
      tierUnit = product.unit || 'Pcs';
      tierPrice = wholesaleP > 0 ? wholesaleP : retailP;
      tierBarcode = product.retailBarcode || product.barcode;
    } else {
      // RETAIL
      tierMultiplier = 1;
      tierUnit = product.unit || 'Pcs';
      tierPrice = retailP;
      tierBarcode = product.retailBarcode || product.barcode;
    }

    setCart(prev => {
      const otherLinesBaseUnits = prev
        .filter(i => i.id === product.id && (i.variantId || null) === (product.variantId || null))
        .reduce((sum, i) => sum + (i.qty * (i.tierMultiplier || 1)), 0);

      if (otherLinesBaseUnits + (customQty * tierMultiplier) > product.availableStock) {
        sound.playScanError();
        alert(`Stok tidak mencukupi! Tersedia ${product.availableStock} ${product.unit || 'Pcs'}, di keranjang sudah terpakai setara ${otherLinesBaseUnits} ${product.unit || 'Pcs'}. Permintaan ini butuh ${(customQty * tierMultiplier)} ${product.unit || 'Pcs'}.`);
        return prev;
      }

      // Cari baris yang SAMA: produk sama, varian sama, tier sama, bukan harga khusus manual
      const existingLine = prev.find(i =>
        i.id === product.id &&
        (i.variantId || null) === (product.variantId || null) &&
        (i.tierType || 'RETAIL') === tier &&
        !i.isCustomPrice
      );

      if (existingLine) {
        const nextQty = Math.round((existingLine.qty + customQty) * 1000) / 1000;
        const eff = getEffectiveUnitPrice(existingLine, nextQty, orderType);
        return prev.map(i => i.cartId === existingLine.cartId ? { 
          ...i, 
          qty: nextQty,
          price: eff.price,
          tierType: eff.tierType,
          customPriceNote: eff.note,
          originalPrice: eff.originalPrice
        } : i);
      }

      const newCartId = Date.now().toString() + Math.random().toString(36).slice(2, 6);

      // Hitung harga awal dengan helper getEffectiveUnitPrice
      const initialCandidate = {
        ...product,
        price: tierPrice,
        originalPrice: (tier === 'BOX' || tier === 'MID') ? tierPrice : retailP,
        retailPrice: retailP,
        wholesalePrice: wholesaleP,
        minWholesaleQty: minW,
        tierType: tier,
        tierUnit: tierUnit,
        unit: product.unit || 'Pcs',
        boxPrice: Number(product.boxPrice) || 0,
        boxCapacity: product.boxCapacity || 1,
        midPrice: Number(product.midPrice) || 0,
        midCapacity: product.midCapacity || 0
      };
      const eff = getEffectiveUnitPrice(initialCandidate, customQty, orderType);

      return [
        ...prev,
        {
          ...product,
          cartId: newCartId,
          qty: customQty,
          price: eff.price,
          originalPrice: eff.originalPrice,
          retailPrice: retailP,
          barcode: tierBarcode,
          tierType: eff.tierType,
          tierUnit: tierUnit,
          tierMultiplier: tierMultiplier,
          wholesalePrice: wholesaleP,
          minWholesaleQty: minW,
          boxPrice: Number(product.boxPrice) || 0,
          boxCapacity: product.boxCapacity || 1,
          midPrice: Number(product.midPrice) || 0,
          midCapacity: product.midCapacity || 0,
          isCustomPrice: false,
          customPriceNote: eff.note
        }
      ];
    });

    const tierLabel = tier === 'BOX' ? 'DUS' : (tier === 'MID' ? (tierUnit || 'PAKET').toUpperCase() : (tier === 'WHOLESALE' ? 'GROSIR' : 'ECERAN'));
    sound.playScanSuccess();
    setToastNotice({
      type: 'success',
      message: `${customQty > 1 ? `${customQty}x ` : ''}${product.name} [${tierLabel}] masuk keranjang`
    });
  };

  const addToCart = (product: any, customQty?: number) => {
    const qtyToAdd = customQty !== undefined ? customQty : 1;
    
    setCart(prev => {
      // 1. Validasi total stok fisik produk di keranjang (menjumlahkan seluruh baris dengan produk & varian yang sama)
      const currentBaseInCart = prev
        .filter(i => i.id === product.id && (i.variantId || null) === (product.variantId || null))
        .reduce((sum, i) => sum + (i.qty * (i.tierMultiplier || 1)), 0);

      const multiplier = product.tierMultiplier || 1;
      if (currentBaseInCart + (qtyToAdd * multiplier) > product.availableStock) {
        sound.playScanError();
        alert(`Stok tidak mencukupi! Hanya tersedia ${product.availableStock} ${product.unit || 'Pcs'}`);
        return prev;
      }

      // 2. Cari baris yang SAMA: produk sama, varian sama, bukan kemasan fisik Dus/Mid, bukan harga khusus manual
      const existsNormalLine = prev.find(i => 
        sameLine(i, product) && !i.isCustomPrice && i.tierType !== 'BOX' && i.tierType !== 'MID'
      );

      if (existsNormalLine) {
        const nextQty = Math.round((existsNormalLine.qty + qtyToAdd) * 1000) / 1000;
        const eff = getEffectiveUnitPrice(existsNormalLine, nextQty, orderType);

        if (eff.price !== existsNormalLine.price) {
          if (eff.price < existsNormalLine.price) {
            sound.playScanSuccess();
            setToastNotice({
              type: 'success',
              message: `🎉 Harga Grosir ${formatIDR(eff.price)} otomatis aktif untuk ${existsNormalLine.name} (${nextQty} ${existsNormalLine.unit || 'Pcs'})`
            });
          }
        }

        return prev.map(i => 
          i.cartId === existsNormalLine.cartId 
            ? { 
                ...i, 
                qty: nextQty,
                price: eff.price,
                tierType: eff.tierType,
                customPriceNote: eff.note,
                originalPrice: eff.originalPrice
              } 
            : i
        );
      }
      
      // 3. Masukkan sebagai baris item baru
      const newCartId = Date.now().toString() + Math.random().toString(36).slice(2, 6);
      const retailP = Number(product.price || product.sellingPrice) || 0;
      const wholesaleP = Number(product.wholesalePrice) || 0;
      const minW = Number(product.minWholesaleQty) || 0;

      const candidateItem = {
        ...product,
        price: retailP,
        originalPrice: retailP,
        retailPrice: retailP,
        wholesalePrice: wholesaleP,
        minWholesaleQty: minW,
        tierType: product.tierType || 'RETAIL',
        unit: product.unit || 'Pcs'
      };

      const eff = getEffectiveUnitPrice(candidateItem, qtyToAdd, orderType);

      return [
        ...prev,
        {
          ...product,
          cartId: newCartId,
          qty: qtyToAdd,
          price: eff.price,
          originalPrice: eff.originalPrice,
          retailPrice: retailP,
          wholesalePrice: wholesaleP,
          minWholesaleQty: minW,
          boxPrice: Number(product.boxPrice) || 0,
          boxCapacity: product.boxCapacity || 1,
          midPrice: Number(product.midPrice) || 0,
          midCapacity: product.midCapacity || 0,
          isCustomPrice: false,
          customPriceNote: eff.note,
          tierType: eff.tierType,
          tierUnit: product.tierUnit || product.unit || 'Pcs',
          tierMultiplier: product.tierMultiplier || 1
        }
      ];
    });
  };

  // Tambah ke keranjang (cek satuan berat -> popup jumlah, selain itu langsung +qty)
  const proceedAdd = (product: any, customQty: number = 1) => {
    const u = (product.unit || '').toLowerCase();
    if (u === 'kg' || u === 'gram' || u === 'liter') {
      setWeightProduct(product);
      setWeightInput(customQty !== 1 ? String(customQty) : '');
      setWeightPopupOpen(true);
    } else {
      addToCart(product, customQty);
    }
  };

  const checkHasPackagingTier = (prod: any) => {
    const hasBoxTier = Boolean(prod.boxCapacity && prod.boxCapacity > 1 && prod.boxPrice && prod.boxPrice > 0);
    const hasMidTier = Boolean(prod.midCapacity && prod.midCapacity > 1 && prod.midPrice && prod.midPrice > 0);
    const hasWholesaleTier = Boolean(prod.wholesalePrice && prod.wholesalePrice > 0 && prod.wholesalePrice !== prod.price);
    return hasBoxTier || hasMidTier || hasWholesaleTier;
  };

  const handleProductClick = (product: any, customQty: number = 1) => {
    // 1. Produk bervarian: tampilkan popup pilih varian dulu
    if (product.variants && product.variants.length > 0) {
      setPendingVariantQty(customQty);
      setVariantProduct(product);
      return;
    }

    // 2. Produk multi-tier (Dus / Lusin / Renceng / Grosir / Eceran): tampilkan dialog level kemasan & harga
    if (checkHasPackagingTier(product)) {
      setTierModalProduct({ product, customQty });
      return;
    }

    proceedAdd(product, customQty);
    sound.playScanSuccess();
  };

  const handlePickVariant = (variant: any) => {
    if (!variantProduct) return;
    if (variant.availableStock <= 0) {
      sound.playScanError();
      alert(`Stok varian "${variant.name}" habis!`);
      return;
    }
    const { variants: _omit, ...base } = variantProduct;
    const qty = pendingVariantQty || 1;
    const pickedProduct = {
      ...base,
      variantId: variant.id,
      variantName: variant.name,
      barcode: variant.barcode || base.barcode,
      sku: variant.sku || base.sku,
      price: variant.price,
      wholesalePrice: variant.wholesalePrice && variant.wholesalePrice > 0 ? variant.wholesalePrice : (base.wholesalePrice || 0),
      minWholesaleQty: variant.minWholesaleQty && variant.minWholesaleQty > 0 ? variant.minWholesaleQty : (base.minWholesaleQty || 0),
      img: variant.image ? getProductImage(variant.image) : base.img,
      availableStock: variant.availableStock,
      unit: variantProduct.unit || 'Pcs',
    };
    setPendingVariantQty(1);
    setVariantProduct(null);

    // Jika produk bervarian ini juga punya level kemasan (Dus / Lusin / Grosir / Eceran), tampilkan popup Pilih Level Kemasan & Harga!
    if (checkHasPackagingTier(pickedProduct)) {
      setTierModalProduct({ product: pickedProduct, customQty: qty });
      sound.playScanSuccess();
      return;
    }

    proceedAdd(pickedProduct, qty);
    sound.playScanSuccess();
    setToastNotice({
      type: 'success',
      message: `${qty > 1 ? `${qty}x ` : ''}${variantProduct.name} (${variant.name}) masuk keranjang`
    });
  };

  /**
   * PROSES BARCODE SCANNER UTAMA (Point 1, 2, 3, 7)
   * Mendukung perkalian kuantitas prefix: "5*899990812345" atau "10xROKOK"
   */
  const handleBarcodeProcess = (rawInput: string) => {
    const trimmed = rawInput.trim();
    if (!trimmed) return;

    // Point 3: Multi-Qty Prefix Scan ("5*899990812345" atau "10xROKOK" atau "2.5*BERAS")
    let multiplier = 1;
    let code = trimmed;
    const match = trimmed.match(/^(\d+(?:\.\d+)?)\s*[*xX]\s*(.+)$/);
    if (match) {
      multiplier = Math.max(0.001, parseFloat(match[1]) || 1);
      code = match[2].trim();
    }

    const q = code.toLowerCase();

    // 0. MULTI-TIER BARCODES: Cari produk berdasarkan barcode Dus, Kemasan Menengah, atau Eceran
    // Jika produk punya pilihan kemasan/harga (Dus/Menengah/Grosir), tampilkan popup Pilih Level Kemasan & Harga dulu (sama seperti klik manual).
    const matchedTierBarcodeProduct = PRODUCTS.find(
      (p) =>
        (p.boxBarcode && p.boxBarcode.toLowerCase() === q) ||
        (p.midBarcode && p.midBarcode.toLowerCase() === q) ||
        (p.retailBarcode && p.retailBarcode.toLowerCase() === q)
    );
    if (matchedTierBarcodeProduct) {
      if (matchedTierBarcodeProduct.variants && matchedTierBarcodeProduct.variants.length > 0) {
        setPendingVariantQty(multiplier);
        setVariantProduct(matchedTierBarcodeProduct);
        sound.playScanSuccess();
        return;
      }
      if (matchedTierBarcodeProduct.availableStock <= 0) {
        sound.playScanError();
        alert(`Stok produk "${matchedTierBarcodeProduct.name}" habis!`);
        return;
      }
      if (checkHasPackagingTier(matchedTierBarcodeProduct)) {
        setTierModalProduct({ product: matchedTierBarcodeProduct, customQty: multiplier });
        sound.playScanSuccess();
        return;
      }
      proceedAdd(matchedTierBarcodeProduct, multiplier);
      sound.playScanSuccess();
      setToastNotice({
        type: 'success',
        message: `${multiplier > 1 ? `${multiplier}x ` : ''}${matchedTierBarcodeProduct.name} masuk keranjang`
      });
      return;
    }

    // 1. PRIORITAS UTAMA: Cari apakah barcode yang di-scan cocok dengan BARCODE KHUSUS VARIAN
    let matchedProduct: any = null;
    let matchedVariant: any = null;

    for (const p of PRODUCTS) {
      if (p.variants && p.variants.length > 0) {
        const v = p.variants.find((vx: any) =>
          (vx.barcode && vx.barcode.toLowerCase() === q) ||
          (vx.sku && vx.sku.toLowerCase() === q)
        );
        if (v) {
          matchedProduct = p;
          matchedVariant = v;
          break;
        }
      }
    }

    // 2. Jika bukan barcode khusus varian, cari exact match produk utama (barcode, SKU, ID)
    if (!matchedProduct) {
      matchedProduct = PRODUCTS.find(p =>
        (p.barcode && p.barcode.toLowerCase() === q) ||
        (p.sku && p.sku.toLowerCase() === q) ||
        p.id.toLowerCase() === q
      );
    }

    // 3. Fallback: cari berdasarkan ID varian atau nama varian persis
    if (!matchedProduct) {
      for (const p of PRODUCTS) {
        if (p.variants && p.variants.length > 0) {
          const v = p.variants.find((vx: any) =>
            vx.id.toLowerCase() === q ||
            vx.name.toLowerCase() === q
          );
          if (v) {
            matchedProduct = p;
            matchedVariant = v;
            break;
          }
        }
      }
    }

    if (matchedProduct) {
      if (matchedVariant) {
        // Varian spesifik langsung cocok dari scan barcode varian
        if (matchedVariant.availableStock <= 0) {
          sound.playScanError();
          alert(`Stok varian "${matchedVariant.name}" habis!`);
          return;
        }
        const { variants: _omit, ...base } = matchedProduct;
        proceedAdd({
          ...base,
          variantId: matchedVariant.id,
          variantName: matchedVariant.name,
          barcode: matchedVariant.barcode || base.barcode,
          sku: matchedVariant.sku || base.sku,
          price: matchedVariant.price,
          wholesalePrice: matchedVariant.wholesalePrice && matchedVariant.wholesalePrice > 0 ? matchedVariant.wholesalePrice : (base.wholesalePrice || 0),
          minWholesaleQty: matchedVariant.minWholesaleQty && matchedVariant.minWholesaleQty > 0 ? matchedVariant.minWholesaleQty : (base.minWholesaleQty || 0),
          img: matchedVariant.image ? getProductImage(matchedVariant.image) : base.img,
          availableStock: matchedVariant.availableStock,
          unit: matchedProduct.unit || 'Pcs',
        }, multiplier);
        sound.playScanSuccess();
        setToastNotice({
          type: 'success',
          message: `${multiplier > 1 ? `${multiplier}x ` : ''}${matchedProduct.name} (${matchedVariant.name}) masuk keranjang`
        });
      } else if (matchedProduct.variants && matchedProduct.variants.length > 0) {
        // Produk punya beberapa varian tapi scan barcode induk -> munculkan dialog pilihan varian
        setPendingVariantQty(multiplier);
        setVariantProduct(matchedProduct);
        sound.playScanSuccess();
      } else {
        // Produk tunggal
        if (matchedProduct.availableStock <= 0) {
          sound.playScanError();
          alert(`Stok produk "${matchedProduct.name}" habis!`);
          return;
        }

        if (checkHasPackagingTier(matchedProduct)) {
          setTierModalProduct({ product: matchedProduct, customQty: multiplier });
          sound.playScanSuccess();
          return;
        }

        proceedAdd(matchedProduct, multiplier);
        sound.playScanSuccess();
        setToastNotice({
          type: 'success',
          message: `${multiplier > 1 ? `${multiplier}x ` : ''}${matchedProduct.name} masuk keranjang`
        });
      }
    } else {
      // 3. BARCODE TIDAK DITEMUKAN -> Dialog Tambah Stok Lengkap (Sesuai Backoffice)
      sound.playScanError();
      setQuickRegBarcode(code);
      setQuickRegQty(multiplier);
      setQuickRegModalOpen(true);
    }
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      const q = searchQuery.trim();
      if (!q) return;
      handleBarcodeProcess(q);
      setSearchQuery('');
    }
  };

  // Buffer global scanner hardware (Point 1)
  const barcodeBufferRef = useRef<string>('');
  const lastKeyTimeRef = useRef<number>(0);

  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      // 1. Shortcut F2: Selalu fokus ke search bar
      if (e.key === 'F2') {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.select();
        return;
      }

      // Jangan intercept jika ada modal penting yang sedang terbuka
      if (
        paymentPopupOpen ||
        receipt ||
        quickRegModalOpen ||
        customPriceModalOpen ||
        customerSelectPopupOpen ||
        holdListOpen ||
        weightPopupOpen ||
        variantProduct ||
        cameraScannerOpen ||
        labelModalProduct ||
        labelPickerOpen
      ) {
        return;
      }

      const activeEl = document.activeElement;
      const isInputActive = activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA');

      const now = Date.now();
      const diff = now - lastKeyTimeRef.current;
      lastKeyTimeRef.current = now;

      // Reset buffer jika jeda antar tombol > 75ms (karena ketukan manual manusia jauh lebih lambat)
      if (diff > 75) {
        barcodeBufferRef.current = '';
      }

      // Jika tombol Enter ditekan
      if (e.key === 'Enter') {
        const buffered = barcodeBufferRef.current.trim();
        barcodeBufferRef.current = '';

        // Jika kasir sedang fokus di search input, biarkan handleSearchKeyDown yang mengeksekusi
        if (activeEl === searchRef.current) {
          return;
        }

        // Jika terdeteksi input dari buffer scanner (kecepatan tinggi)
        if (buffered.length >= 2) {
          e.preventDefault();
          handleBarcodeProcess(buffered);
        }
        return;
      }

      // Kumpulkan karakter yang printable (panjang 1, bukan tombol sistem)
      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        // Jika sedang fokus di input lain, jangan rekam kecuali kecepatannya seperti scanner (< 50ms)
        if (isInputActive && activeEl !== searchRef.current) {
          if (diff > 50) return;
        }
        barcodeBufferRef.current += e.key;
      }
    };

    window.addEventListener('keydown', handleGlobalKeyDown);
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown);
    };
  }, [
    paymentPopupOpen,
    receipt,
    quickRegModalOpen,
    customPriceModalOpen,
    customerSelectPopupOpen,
    holdListOpen,
    weightPopupOpen,
    variantProduct,
    cameraScannerOpen,
    labelModalProduct,
    labelPickerOpen,
    PRODUCTS,
    cart,
    orderType,
  ]);

  // Handler Sukses Pendaftaran Produk Baru dari Scan Barcode
  const handleSuccessQuickRegister = (created: any, qty: number) => {
    sound.playSuccessChime();
    setToastNotice({
      type: 'success',
      message: `⚡ "${created.name}" (x${qty}) berhasil didaftarkan dan masuk ke keranjang!`
    });

    if (created.variants && created.variants.length > 0) {
      setPendingVariantQty(qty);
      setVariantProduct(created);
    } else {
      proceedAdd({
        id: created.id,
        sku: created.sku || created.id,
        barcode: created.barcode || created.id,
        name: created.name,
        price: resolvePrice(created, null, orderType),
        type: created.category,
        unit: created.unit || 'Pcs',
        badge: 'NEW',
        img: getProductImage(''),
        tag: '',
        tagColor: '',
        availableStock: created.stock,
        rawStock: created.stock,
        variants: []
      }, qty);
    }
  };

  const handlePreviewReceipt = () => {
    if (cart.length === 0) {
      setToastNotice({ type: 'info', message: 'Keranjang masih kosong. Tambahkan minimal 1 produk untuk melihat Preview Nota.' });
      return;
    }
    const previewId = `PREVIEW-#${orderCounter.toString().padStart(3, '0')}`;
    const previewSale: SalesTransaction = {
      id: previewId,
      date: new Date().toISOString(),
      subtotal,
      discount: overallDiscount > 0 ? overallDiscount : 0,
      shippingCost: shippingCost > 0 ? shippingCost : 0,
      tax,
      rounding,
      total,
      paymentMethod: 'BELUM DIBAYAR',
      tendered: 0,
      change: 0,
      customerName: selectedCustomer?.name,
      employeeId: currentUser?.id,
      employeeName: currentUser?.name || 'Kasir',
      items: cart.map((item) => ({
        productId: item.id,
        name: item.name,
        variantId: item.variantId,
        variantName: item.variantName,
        qty: item.qty,
        price: item.price,
        originalPrice: item.originalPrice,
        isCustomPrice: item.isCustomPrice,
        customPriceNote: item.customPriceNote,
        subtotal: Math.round(item.price * item.qty),
        tierType: item.tierType,
        tierUnit: item.tierUnit || item.unit,
        tierMultiplier: item.tierMultiplier,
      })),
    };
    setReceipt({
      sale: previewSale,
      autoPrint: false,
      options: {
        storeName: appName,
        customerName: selectedCustomer?.name,
        orderType,
        taxEnabled,
        taxRate,
        isPreview: true,
      },
    });
  };

  const handleHold = () => {
    if (cart.length === 0) return;
    const now = new Date();
    const holdId = 'HOLD-' + Date.now();
    holdOrder({
      holdId,
      orderNumber: orderCounter.toString().padStart(3, '0'),
      savedAt: now.toISOString(),
      cart,
      orderType,
      selectedCustomer,
    });
    // Reserve stock for each item in the hold
    cart.forEach(item => {
      reserveStock(item.id, item.qty, item.variantId);
    });
    // Clear current order
    setCart([]);
    setOrderType('DINE_IN');
    setSelectedCustomer(null);
    setTenderedStr('');
    setOrderCounter(prev => prev + 1);
  };

  const handleRestoreHold = (held: any) => {
    // Save current cart to hold if it has items
    if (cart.length > 0) {
      handleHold();
    }
    // Release reservation for the restored hold (it goes back into active cart)
    held.cart.forEach((item: any) => {
      releaseReservedStock(item.id, item.qty, item.variantId);
    });
    setCart(held.cart);
    setOrderType(held.orderType);
    setSelectedCustomer(held.selectedCustomer);
    removeHeldOrder(held.holdId);
    setHoldListOpen(false);
  };

  const formatTime = (iso: string) => {
    const d = new Date(iso);
    return d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', hour12: false });
  };

  const submitWeightPopup = (e: React.FormEvent) => {
    e.preventDefault();
    const qty = Number(weightInput);
    if (qty > 0 && weightProduct) {
      if (qty > weightProduct.availableStock) {
        alert(`Stok tidak mencukupi! Hanya tersedia ${weightProduct.availableStock} ${weightProduct.unit}`);
        return;
      }
      addToCart(weightProduct, qty);
      setWeightPopupOpen(false);
      setWeightProduct(null);
    }
  };

  return (
    <div className="app-container">
      {orderType === 'DRIVETHRU' ? (
        <DeliveryPosView
          appName={appName}
          appLogo={appLogo}
          step={deliveryStep}
          onStepChange={(nextStep) => {
            if (nextStep === 'checkout') setToastNotice(null);
            setDeliveryStep(nextStep);
          }}
          onExitDelivery={() => {
            setDeliveryStep('catalog');
            setOrderType('DINE_IN');
          }}
          products={PRODUCTS}
          categories={CATEGORIES}
          activeCat={activeCat}
          onSelectCat={setActiveCat}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          onOpenCameraScanner={() => setCameraScannerOpen(true)}
          cart={cart}
          total={total}
          selectedCustomer={selectedCustomer}
          onOpenCustomerSelect={() => setCustomerSelectPopupOpen(true)}
          deliveryAddressDetail={deliveryAddressDetail}
          onChangeAddressDetail={setDeliveryAddressDetail}
          deliveryNote={deliveryNote}
          onChangeDeliveryNote={setDeliveryNote}
          onProductAdd={(product) => handleProductClick(product, 1)}
          onDecrementProduct={handleDecrementDeliveryProduct}
          onUpdateCartQty={updateQty}
          onRemoveCartRow={removeRow}
          paymentMethod={paymentMethod}
          onSelectPaymentMethod={setPaymentMethod}
          onProceedPayment={() => {
            if (cart.length === 0 || total <= 0) {
              sound.playScanError();
              setToastNotice({ type: 'info', message: 'Keranjang belanja kosong! Silakan pilih/scan produk terlebih dahulu.' });
              return;
            }
            setPaymentPopupOpen(true);
          }}
        />
      ) : (
        <>
      {/* TOP NAVBAR */}
      <div className="top-navbar">
        <div className="logo-section">
          <div className="logo-icon" style={{ overflow: 'hidden', padding: appLogo ? '0' : undefined, backgroundColor: appLogo ? 'transparent' : undefined }}>
            {appLogo ? (
              <img src={appLogo} alt="Logo" style={{ width: '100%', height: '100%', objectFit: 'contain' }} />
            ) : (
              appName.charAt(0)
            )}
          </div>
          <div>
            <div className="logo-title" style={{fontWeight: 800, color: 'var(--primary)', letterSpacing: '-0.5px'}}>{appName}</div>
            <div className="text-xs text-muted">Terminal #01 • Counter Utama</div>
          </div>
        </div>

        <div className="status-pills">
          <div className="pill"><span className="pill-dot"></span> SERVER ONLINE</div>
          {licenseInfo?.status === 'trial' && licenseInfo?.trial?.is_trial && (
            <div
              className="pill"
              style={{
                background: '#eff6ff',
                color: '#1d4ed8',
                borderColor: '#bfdbfe',
                fontWeight: 800,
                letterSpacing: '0.02em',
                padding: '2px 8px',
              }}
              title="Sisa kuota transaksi trial gratis"
            >
              ⭐ TRIAL: SISA {licenseInfo.trial.remaining ?? 0} TRANSAKSI
            </div>
          )}
          {licenseInfo?.allowed && licenseInfo?.status !== 'trial' && (
            <div
              className="pill"
              style={{
                background: (licenseInfo.remainingDays ?? 30) <= 7 ? '#fef3c7' : '#ecfdf5',
                color: (licenseInfo.remainingDays ?? 30) <= 7 ? '#b45309' : '#047857',
                borderColor: (licenseInfo.remainingDays ?? 30) <= 7 ? '#fde68a' : '#a7f3d0',
                fontWeight: 700,
                letterSpacing: '0.01em',
                padding: '2px 8px',
              }}
              title={`Lisensi aktif${licenseInfo.expiresAt ? ` s/d ${licenseInfo.expiresAt}` : ''}`}
            >
              🛡️ {licenseInfo.remainingDays != null ? `${licenseInfo.remainingDays} HARI LAGI` : (licenseInfo.expiresAt || 'AKTIF')}
            </div>
          )}
          {licenseInfo && !licenseInfo.allowed && (
            <div
              className="pill"
              style={{
                background: '#fef2f2',
                color: '#b91c1c',
                borderColor: '#fecaca',
                fontWeight: 800,
                letterSpacing: '0.02em',
                padding: '2px 8px',
              }}
            >
              ⚠️ LISENSI TERKUNCI
            </div>
          )}
          <div className="pill" style={{borderLeft: '1px solid #d1d5db', borderRadius: 0}}><ShiftLabel /></div>
          <div className="pill" style={{borderLeft: '1px solid #d1d5db', borderRadius: 0, fontVariantNumeric: 'tabular-nums'}}><LiveClock /></div>
        </div>

        <div className="nav-links">
          <button 
            className="nav-btn active hide-mobile"
            onClick={async () => {
              const ok = await ensureAdminOtp({
                scope: 'DATA_MUTATION',
                actionLabel: 'Restock Barang Cepat dari Halaman Kasir POS',
              });
              if (ok) setRestockModalOpen(true);
            }}
            title="Restock Barang Cepat (Wajib Kode OTP Administrator)"
            style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
          >
            <Package size={15} />
            <span>RESTOCK</span>
          </button>
          <button className="nav-btn" onClick={() => setHoldListOpen(true)} style={{ position: 'relative' }}>
            <PauseCircle size={15} className="show-mobile" />
            <span className="btn-label"><span className="hide-mobile">Active </span>Tickets</span>
            {heldOrders.length > 0 && (
              <span style={{ position: 'absolute', top: '-6px', right: '-6px', backgroundColor: 'var(--primary)', color: 'white', borderRadius: '50%', width: '18px', height: '18px', fontSize: '10px', fontWeight: 'bold', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                {heldOrders.length}
              </span>
            )}
          </button>
          <button
            className="nav-btn"
            onClick={() => { setShiftForceOpen(false); setShiftModalOpen(true); }}
            title="Buka / Tutup Shift & Laporan Tutup Buku Kas Laci"
            style={activeShiftDocNo ? { color: '#047857', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '5px' } : { display: 'flex', alignItems: 'center', gap: '5px' }}
          >
            <Clock size={15} color={activeShiftDocNo ? '#047857' : '#475569'} />
            <span className="btn-label">{activeShiftDocNo ? 'Shift Aktif' : 'Shift'}</span>
          </button>
          <Link
            to="/qr-absensi"
            className="nav-btn"
            title="Tampilkan Layar QR Absensi Dinamis Karyawan (Tanpa Masuk Back-Office)"
            style={{ textDecoration: 'none', display: 'flex', alignItems: 'center', gap: '5px', color: '#0f172a', fontWeight: 700 }}
          >
            <QrCode size={15} color="#059669" />
            <span className="btn-label">QR Absen</span>
          </Link>
          <button
            className="nav-btn"
            onClick={() => {
              setQuickExpAccountId(cashAccounts.find((a) => a.type === 'CASH' || a.autoMethods?.includes('TUNAI'))?.id || cashAccounts[0]?.id || 'TUNAI');
              setIsQuickExpenseOpen(true);
            }}
            title="Catat Pengeluaran Operasional Cepat (Parkir, Listrik, Plastik, dll)"
            style={{ display: 'flex', alignItems: 'center', gap: '5px', color: '#dc2626', borderColor: '#fecaca', background: '#fef2f2' }}
          >
            <Wallet size={15} color="#dc2626" />
            <span className="btn-label" style={{ color: '#dc2626', fontWeight: 700 }}>Keluar Kas</span>
          </button>
          <button 
            className="nav-btn" 
            onClick={() => setCfdModalOpen(true)}
            title="Hubungkan Layar Pelanggan (CFD Tablet / Second Screen)"
            style={{ display: 'flex', alignItems: 'center', gap: '5px' }}
          >
            <Monitor size={15} color="#0284c7" />
            <span className="btn-label" style={{ color: '#0369a1', fontWeight: 600 }}>Layar CFD</span>
          </button>
          <Link to="/backoffice/stock" className="nav-btn" style={{ textDecoration: 'none' }}>
            <Settings2 size={15} className="show-mobile" />
            <span className="btn-label">Back-Office</span>
          </Link>
        </div>

        <div className="user-profile">
          <div className="user-text">
            <div className="font-bold text-sm">{currentUser?.name}</div>
            <div className="text-xs text-muted">ID: #{currentUser?.id?.toUpperCase()} • {currentUser?.role}</div>
          </div>
          <img src="https://i.pravatar.cc/100?img=5" alt="Avatar" className="avatar" />
          <button
            className="pos-logout-btn"
            onClick={() => {
              if (activeShiftDocNo && requireShiftClosingReport) {
                const openClosing = window.confirm(
                  `Shift ${activeShiftDocNo} masih AKTIF dan wajib Laporan Tutup Buku saat shift selesai.\n\nKlik OK untuk membuka Laporan Tutup Buku Shift sekarang, atau Batal jika hanya ingin keluar akun sementara.`
                );
                if (openClosing) {
                  setShiftForceOpen(false);
                  setShiftModalOpen(true);
                  return;
                }
              }
              revokeBackofficeOtp();
              handleLogout();
            }}
            title="Logout"
            style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#9ca3af', padding: '4px', display: 'flex', alignItems: 'center' }}
          >
            <LogOut size={16} />
          </button>
        </div>
      </div>

      {/* SUB NAVBAR */}
      <div className="sub-navbar">
        <div className="order-types">
          <button 
            className={`type-btn ${orderType === 'DINE_IN' ? 'active' : ''}`}
            onClick={() => {
              setOrderType('DINE_IN');
            }}
          >
            <ShoppingCart size={16} /> REGULER
          </button>
          <button 
            className={`type-btn ${orderType === 'TAKEAWAY' ? 'active' : ''}`}
            onClick={() => {
              setOrderType('TAKEAWAY');
              setCustomerSelectPopupOpen(true);
            }}
          >
            <ShoppingBag size={16} /> GROSIR / PARTAI
          </button>
          <button 
            className={`type-btn ${orderType === 'DRIVETHRU' ? 'active' : ''}`}
            onClick={() => {
              setDeliveryStep('catalog');
              setOrderType('DRIVETHRU');
            }}
          >
            <Truck size={16} /> DELIVERY
          </button>
        </div>

        <div className="search-container" style={{ display: 'flex', gap: '8px', padding: 0, backgroundColor: 'transparent', border: 'none' }}>
          <div style={{ position: 'relative', flex: 1, display: 'flex', alignItems: 'center' }}>
            <Search size={18} className="search-icon" style={{ position: 'absolute', left: '12px', color: '#9ca3af' }} />
            <input 
              type="text" 
              className="search-input" 
              placeholder="Cari menu, SKU atau scan barcode... [F2]"
              ref={searchRef}
              value={searchQuery}
              onChange={(e) => {
                const val = e.target.value;
                setSearchQuery(val);
                const trimmed = val.trim();
                // Jika kasir menembakkan barcode langsung tanpa Enter dan bukan format perkalian
                if (trimmed && !trimmed.includes('*') && !trimmed.includes('x') && !trimmed.includes('X')) {
                  const q = trimmed.toLowerCase();
                  const exactMatch = PRODUCTS.find(p => 
                    (p.barcode && p.barcode.toLowerCase() === q) || 
                    (p.sku && p.sku.toLowerCase() === q) || 
                    p.id.toLowerCase() === q ||
                    (p.variants && p.variants.some((v: any) => (v.barcode && v.barcode.toLowerCase() === q) || (v.sku && v.sku.toLowerCase() === q)))
                  );
                  if (exactMatch) {
                    handleBarcodeProcess(trimmed);
                    setTimeout(() => setSearchQuery(''), 0);
                  }
                }
              }}
              onKeyDown={handleSearchKeyDown}
              autoFocus={!isTouchDevice}
              style={{ width: '100%', padding: '12px 16px 12px 40px', borderRadius: '8px', border: '1px solid #e5e7eb', outline: 'none', transition: 'all 0.2s' }}
            />
            <span className="search-shortcut" style={{ position: 'absolute', right: '12px', background: '#f3f4f6', padding: '2px 6px', borderRadius: '4px', fontSize: '11px', color: '#6b7280', fontWeight: 'bold' }}>F2</span>
          </div>
          
          <button 
            type="button"
            className="camera-scan-btn"
            onClick={() => setCameraScannerOpen(true)}
            aria-label="Kamera Scan"
            style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '0 16px', backgroundColor: '#f0fdf4', color: '#166534', border: '1px solid #bbf7d0', borderRadius: '8px', cursor: 'pointer', fontWeight: 'bold', fontSize: '13px', whiteSpace: 'nowrap' }}
          >
            <Camera size={16} /> <span className="hide-mobile">Kamera / AI</span>
          </button>

          <button 
            type="button"
            className="label-print-quick-btn"
            onClick={() => setLabelPickerOpen(true)}
            aria-label="Cetak Label Barcode"
            style={{ display: 'flex', alignItems: 'center', gap: '6px', padding: '0 14px', backgroundColor: '#eff6ff', color: '#1e40af', border: '1px solid #bfdbfe', borderRadius: '8px', cursor: 'pointer', fontWeight: 'bold', fontSize: '13px', whiteSpace: 'nowrap' }}
            title="Cetak label barcode / stiker harga rak via Bluetooth atau Browser"
          >
            <Tag size={16} /> <span className="hide-mobile">Cetak Label</span>
          </button>
        </div>

        <div className="status-indicators">
          <div className="flex items-center gap-2" style={{background: '#fef3c7', padding: '0.4rem 0.75rem', borderRadius: '6px', color: '#b45309'}}>
            <Ticket size={16} /> Total Transaksi: <strong>{todayTxCount} Nota</strong>
          </div>

          {/* INDIKATOR STATUS SINGKAT PRINTER BT STANDBY (Hanya muncul jika printer sudah di-lock di Settings) */}
          {isPrinterLocked && (
          <div className="relative" ref={printerMenuRef} style={{ position: 'relative' }}>
            {isPrinterConnected ? (
              // 1. STANDBY TERHUBUNG (HIJAU)
              <button
                type="button"
                onClick={() => setPrinterMenuOpen(!printerMenuOpen)}
                className="flex items-center gap-1.5 cursor-pointer select-none"
                style={{
                  background: '#dcfce7',
                  border: '1px solid #86efac',
                  padding: '0.32rem 0.7rem',
                  borderRadius: '999px',
                  color: '#166534',
                  fontSize: '12px',
                  fontWeight: 700,
                  boxShadow: '0 1px 2px rgba(22, 101, 52, 0.08)',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease'
                }}
                title={`Printer Bluetooth Standby (${printerPaperWidth}). Klik untuk Test Print atau opsi cepat.`}
              >
                <span style={{ color: '#16a34a', fontSize: '11px', lineHeight: 1 }}>●</span>
                <span>{printerDeviceName || 'Printer BT'}</span>
                <ChevronDown size={12} style={{ opacity: 0.65, transform: printerMenuOpen ? 'rotate(180deg)' : 'none', transition: 'transform 0.15s' }} />
              </button>
            ) : isPrinterConnecting ? (
              // 2. SEDANG MENYAMBUNG (KUNING/AMBER)
              <div
                className="flex items-center gap-1.5 select-none"
                style={{
                  background: '#fef9c3',
                  border: '1px solid #fde047',
                  padding: '0.32rem 0.7rem',
                  borderRadius: '999px',
                  color: '#854d0e',
                  fontSize: '12px',
                  fontWeight: 700
                }}
              >
                <RefreshCw size={12} className="animate-spin" />
                <span>MENYAMBUNG BT...</span>
              </div>
            ) : (
              // 3. TERPUTUS • KLIK 1X UNTUK SAMBUNG LANGSUNG (KUNING)
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => reconnectSavedDevice(false)}
                  className="flex items-center gap-1.5 cursor-pointer select-none"
                  style={{
                    background: '#fef3c7',
                    border: '1px solid #f59e0b',
                    padding: '0.32rem 0.72rem',
                    borderRadius: '999px',
                    color: '#92400e',
                    fontSize: '12px',
                    fontWeight: 800,
                    boxShadow: '0 1px 3px rgba(245, 158, 11, 0.18)',
                    cursor: 'pointer'
                  }}
                  title={`Klik 1x untuk menyambungkan kembali ${printerDeviceName || 'Printer BT'} tanpa pindah ke Pengaturan`}
                >
                  <span>↻ BT TERPUTUS • SAMBUNG</span>
                </button>
                <button
                  type="button"
                  onClick={() => setPrinterMenuOpen(!printerMenuOpen)}
                  style={{
                    background: '#fef3c7',
                    border: '1px solid #f59e0b',
                    borderRadius: '999px',
                    color: '#92400e',
                    cursor: 'pointer',
                    padding: '0.32rem 0.4rem',
                    display: 'flex',
                    alignItems: 'center'
                  }}
                  title="Opsi printer"
                >
                  <ChevronDown size={12} style={{ transform: printerMenuOpen ? 'rotate(180deg)' : 'none' }} />
                </button>
              </div>
            )}

            {/* QUICK POPOVER / DROPDOWN MENU KASIR */}
            {printerMenuOpen && (
              <div
                style={{
                  position: 'absolute',
                  top: 'calc(100% + 6px)',
                  right: 0,
                  width: '240px',
                  backgroundColor: '#ffffff',
                  borderRadius: '8px',
                  boxShadow: '0 10px 25px -5px rgba(0,0,0,0.15), 0 8px 10px -6px rgba(0,0,0,0.1)',
                  border: '1px solid #e2e8f0',
                  padding: '8px',
                  zIndex: 1000,
                  fontSize: '12px',
                  color: '#1e293b'
                }}
              >
                {/* Header status */}
                <div style={{ padding: '6px 8px', borderBottom: '1px solid #f1f5f9', marginBottom: '6px' }}>
                  <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 600 }}>STATUS PRINTER KASIR</div>
                  <div style={{ fontWeight: 700, fontSize: '13px', display: 'flex', alignItems: 'center', gap: '6px', marginTop: '2px' }}>
                    <span style={{ width: 8, height: 8, borderRadius: '50%', backgroundColor: isPrinterConnected ? '#22c55e' : '#ef4444' }}></span>
                    {isPrinterConnected ? `${printerDeviceName || 'Thermal Printer'}` : `${printerDeviceName || 'Printer'} (Terputus)`}
                  </div>
                  <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                    Kertas Thermal: {printerPaperWidth}
                  </div>
                </div>

                {/* Quick actions */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  {isPrinterConnected ? (
                    <>
                      <button
                        type="button"
                        disabled={isTestPrinting}
                        onClick={async () => {
                          setIsTestPrinting(true);
                          const ok = await testPrintPrinter(appName);
                          setIsTestPrinting(false);
                          if (ok) {
                            setCashierPrinterNotice({ type: 'success', message: 'Tes cetak struk berhasil dikirim ke printer!' });
                            setTimeout(() => setCashierPrinterNotice(null), 3000);
                          } else {
                            setCashierPrinterNotice({ type: 'error', message: 'Tes cetak gagal. Pastikan kertas terpasang dan printer siap.' });
                          }
                          setPrinterMenuOpen(false);
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                          padding: '7px 10px',
                          borderRadius: '6px',
                          border: 'none',
                          background: '#f8fafc',
                          color: '#0f172a',
                          fontWeight: 600,
                          cursor: 'pointer',
                          textAlign: 'left'
                        }}
                        onMouseEnter={(e) => e.currentTarget.style.background = '#f1f5f9'}
                        onMouseLeave={(e) => e.currentTarget.style.background = '#f8fafc'}
                      >
                        <Printer size={14} className="text-blue-600" />
                        <span>{isTestPrinting ? 'Mencetak...' : 'Tes Cetak Struk'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          disconnectPrinter();
                          setPrinterMenuOpen(false);
                          setCashierPrinterNotice({ type: 'warning', message: 'Printer kasir diputuskan sementara.' });
                        }}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                          padding: '7px 10px',
                          borderRadius: '6px',
                          border: 'none',
                          background: '#f8fafc',
                          color: '#dc2626',
                          fontWeight: 600,
                          cursor: 'pointer',
                          textAlign: 'left'
                        }}
                        onMouseEnter={(e) => e.currentTarget.style.background = '#fee2e2'}
                        onMouseLeave={(e) => e.currentTarget.style.background = '#f8fafc'}
                      >
                        <X size={14} />
                        <span>Putuskan Koneksi</span>
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setPrinterMenuOpen(false);
                        reconnectSavedDevice(false);
                      }}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '8px',
                        padding: '7px 10px',
                        borderRadius: '6px',
                        border: 'none',
                        background: '#dc2626',
                        color: '#ffffff',
                        fontWeight: 700,
                        cursor: 'pointer',
                        textAlign: 'left'
                      }}
                    >
                      <RefreshCw size={14} />
                      <span>Sambungkan Sekarang</span>
                    </button>
                  )}

                  <Link
                    to="/backoffice/settings"
                    onClick={() => setPrinterMenuOpen(false)}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      padding: '7px 10px',
                      borderRadius: '6px',
                      color: '#475569',
                      textDecoration: 'none',
                      fontWeight: 600,
                      background: '#ffffff'
                    }}
                    onMouseEnter={(e) => e.currentTarget.style.background = '#f1f5f9'}
                    onMouseLeave={(e) => e.currentTarget.style.background = '#ffffff'}
                  >
                    <Settings2 size={14} className="text-slate-600" />
                    <span>Pengaturan Printer Lengkap</span>
                  </Link>
                </div>
              </div>
            )}
          </div>
          )}
        </div>
      </div>

      {/* MAIN CONTENT */}
      <div className="main-content">
        
        {/* LEFT PANEL */}
        <div className="left-panel">
          <div className="categories-header-row">
            <div className="categories-bar">
              {CATEGORIES.map(cat => (
                <button 
                  key={cat.id} 
                  className={`cat-btn ${activeCat === cat.id ? 'active' : ''}`}
                  onClick={() => setActiveCat(cat.id)}
                >
                  {cat.icon} {cat.name}
                </button>
              ))}
            </div>

            <div className="view-mode-controls" aria-label="Pilih Mode Tampilan">
              <button 
                type="button"
                className={`view-mode-btn ${viewMode === 'grid' ? 'active' : ''}`}
                onClick={() => handleViewModeChange('grid')}
                title="Tampilan Grid Standar"
              >
                <LayoutGrid size={14} />
                <span className="hide-mobile">Grid</span>
              </button>
              <button 
                type="button"
                className={`view-mode-btn ${viewMode === 'compact' ? 'active' : ''}`}
                onClick={() => handleViewModeChange('compact')}
                title="Tampilan Ringkas (Muat Lebih Banyak)"
              >
                <Grid size={14} />
                <span className="hide-mobile">Ringkas</span>
              </button>
              <button 
                type="button"
                className={`view-mode-btn ${viewMode === 'list' ? 'active' : ''}`}
                onClick={() => handleViewModeChange('list')}
                title="Tampilan Daftar / List"
              >
                <List size={14} />
                <span className="hide-mobile">List</span>
              </button>
            </div>
          </div>

          <div className={`product-grid ${viewMode === 'compact' ? 'mode-compact' : viewMode === 'list' ? 'mode-list' : ''}`}>
            {activeCat === '__bundles__' ? (
              activeBundles
                .filter(b => {
                  const q = searchQuery.trim().toLowerCase();
                  if (!q) return true;
                  return b.name.toLowerCase().includes(q) || b.items.some(it => it.productName.toLowerCase().includes(q));
                })
                .map(b => {
                  const m = computeBundleMetrics(b, PRODUCTS);
                  const outOfStock = m.availableStock <= 0 || m.missingProducts.length > 0;
                  return (
                    <div
                      key={b.id}
                      className="product-card"
                      onClick={() => !outOfStock && handleAddBundleToCart(b, false)}
                      style={{
                        borderColor: outOfStock ? '#fecaca' : '#c4b5fd',
                        background: outOfStock ? '#fff5f5' : 'linear-gradient(180deg, #faf5ff 0%, #ffffff 55%)',
                        opacity: outOfStock ? 0.72 : 1,
                        cursor: outOfStock ? 'not-allowed' : 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        justifyContent: 'space-between',
                        padding: '12px'
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px', marginBottom: '6px' }}>
                        <span style={{
                          fontSize: '10px', fontWeight: 800, background: '#7c3aed', color: '#ffffff',
                          padding: '2px 7px', borderRadius: '999px', display: 'inline-flex', alignItems: 'center', gap: '3px'
                        }}>
                          <Sparkles size={10} /> PAKET -{m.discountPct}%
                        </span>
                        <span style={{
                          fontSize: '10px', fontWeight: 700, padding: '2px 6px', borderRadius: '5px',
                          background: outOfStock ? '#fee2e2' : '#dcfce7',
                          color: outOfStock ? '#991b1b' : '#166534'
                        }}>
                          {outOfStock ? 'Stok Habis' : `${m.availableStock} Paket`}
                        </span>
                      </div>

                      <div className="product-info" style={{ padding: 0 }}>
                        <div className="product-title" style={{ marginBottom: '6px', color: '#0f172a' }}>{b.name}</div>
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px', marginBottom: '8px' }}>
                          {b.items.map(it => (
                            <span key={it.productId} style={{
                              fontSize: '10px', fontWeight: 600, background: '#f1f5f9', color: '#334155',
                              padding: '1px 6px', borderRadius: '4px'
                            }}>
                              {it.qty}× {it.productName}
                            </span>
                          ))}
                        </div>
                        <div className="product-bottom" style={{ borderTop: '1px dashed #e9d5ff', paddingTop: '6px' }}>
                          <span style={{ fontSize: '10.5px', color: '#94a3b8', textDecoration: 'line-through' }}>
                            {formatIDR(m.normalPrice)}
                          </span>
                          <span className="product-price" style={{ color: '#7c3aed', fontWeight: 900 }}>
                            {formatIDR(m.bundlePrice)}
                          </span>
                        </div>
                      </div>
                    </div>
                  );
                })
            ) : (() => {
              const filteredList = PRODUCTS.filter(p => {
                const catMatch = activeCat === 'all' || p.type.toLowerCase() === activeCat.toLowerCase();
                const isSearching = searchQuery.trim().length > 0;
                if (isSearching) {
                  const q = searchQuery.toLowerCase();
                  const textMatch = p.name.toLowerCase().includes(q) || 
                                    p.sku.toLowerCase().includes(q) || 
                                    (p.barcode && p.barcode.toLowerCase().includes(q)) ||
                                    (p.variants || []).some((v: any) => String(v.name || '').toLowerCase().includes(q)) ||
                                    p.id.toLowerCase().includes(q);
                  return catMatch && textMatch;
                }
                return catMatch;
              });
              const displayedList = filteredList.slice(0, visibleCatalogCount);
              const remainingCount = filteredList.length - displayedList.length;
              return (
                <>
                  {displayedList.map(product => {
              if (viewMode === 'list') {
                return (
                  <div key={product.id} className="product-list-row" onClick={() => handleProductClick(product)}>
                    <span className="product-list-num">#{product.badge}</span>
                    <img 
                      src={product.img} 
                      alt={product.name} 
                      className="product-list-img"
                      loading="lazy"
                      decoding="async"
                      onError={handleProductImageError}
                    />
                    <div className="product-list-main">
                      <div className="product-list-name" title={product.name}>{product.name}</div>
                      <div className="product-list-meta">
                        <span>{product.sku || product.barcode || product.type}</span>
                        <span>•</span>
                        {product.variants.length > 0 && (
                          <span className="tag" style={{ backgroundColor: '#ede9fe', color: '#5b21b6', fontWeight: 'bold' }}>
                            {product.variants.length} Varian
                          </span>
                        )}
                        <span 
                          className="tag" 
                          style={{ 
                            backgroundColor: product.availableStock <= 0 ? '#fee2e2' : '#dcfce7', 
                            color: product.availableStock <= 0 ? '#991b1b' : '#166534', 
                            fontWeight: 'bold' 
                          }}
                        >
                          Stok: {product.availableStock} {product.unit}
                        </span>
                      </div>
                    </div>
                    <div className="product-list-right">
                      <div className="product-list-price">
                        {formatIDR(product.price)}
                        <div style={{ fontSize: '10px', color: '#94a3b8', fontWeight: 'normal' }}>/{product.unit}</div>
                      </div>
                      <button
                        type="button"
                        className="product-list-label-btn"
                        title="Cetak Stiker Label Barcode / Rak"
                        onClick={(e) => {
                          e.stopPropagation();
                          setLabelModalProduct({
                            id: product.id,
                            name: product.name,
                            barcode: product.barcode,
                            sku: product.sku,
                            sellingPrice: product.price,
                            unit: product.unit,
                          });
                        }}
                        style={{
                          padding: '6px 8px',
                          borderRadius: '6px',
                          background: '#eff6ff',
                          border: '1px solid #bfdbfe',
                          color: '#1d4ed8',
                          display: 'flex',
                          alignItems: 'center',
                          cursor: 'pointer',
                        }}
                      >
                        <Tag size={14} />
                      </button>
                      <button className="product-list-add-btn" title="Tambah ke keranjang">
                        <Plus size={16} />
                      </button>
                    </div>
                  </div>
                );
              }

              // Standard Grid & Compact Grid
              const aiRec = recommendedProductMap.get(String(product.id));
              return (
                <div
                  key={product.id}
                  className="product-card"
                  onClick={() => handleProductClick(product)}
                  style={
                    product.availableStock <= 0
                      ? { opacity: 0.72 }
                      : aiRec
                      ? {
                          borderColor: '#f59e0b',
                          boxShadow: '0 0 0 2px rgba(245, 158, 11, 0.18)',
                          background: 'linear-gradient(180deg, #fffdf5 0%, #ffffff 42%)'
                        }
                      : undefined
                  }
                >
                  <img 
                    src={product.img} 
                    alt={product.name} 
                    className="product-img" 
                    loading="lazy"
                    decoding="async"
                    onError={handleProductImageError}
                  />
                  {product.badge && <div className="product-num">#{product.badge}</div>}
                  {aiRec ? (
                    <div
                      className="product-badge"
                      title={aiRec.reason}
                      style={{
                        background: aiRec.sourceType === 'COLD_START'
                          ? '#0284c7'
                          : aiRec.strategyType === 'BUNDLING'
                          ? '#7c3aed'
                          : '#d97706',
                        color: '#ffffff',
                        fontSize: '10px',
                        fontWeight: 800,
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '3px',
                        zIndex: 3
                      }}
                    >
                      {aiRec.sourceType === 'COLD_START'
                        ? '★ Populer Sekategori'
                        : `★ Saran AI ${(aiRec.confidence * 100).toFixed(0)}%`}
                    </div>
                  ) : product.tag && (
                    <div
                      className={`product-badge ${product.tagColor === 'promo' ? 'promo' : ''}`}
                      style={product.tagColor === 'out' ? { background: '#dc2626', color: '#ffffff' } : undefined}
                    >
                      {product.tag}
                    </div>
                  )}
                  <button
                    type="button"
                    className="product-card-label-btn"
                    title="Cetak Stiker Label Barcode"
                    onClick={(e) => {
                      e.stopPropagation();
                      setLabelModalProduct({
                        id: product.id,
                        name: product.name,
                        barcode: product.barcode,
                        sku: product.sku,
                        sellingPrice: product.price,
                        unit: product.unit,
                      });
                    }}
                    style={{
                      position: 'absolute',
                      top: '8px',
                      right: '8px',
                      width: '26px',
                      height: '26px',
                      borderRadius: '6px',
                      background: 'rgba(255,255,255,0.92)',
                      border: '1px solid rgba(0,0,0,0.1)',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: '#4b5563',
                      cursor: 'pointer',
                      zIndex: 3,
                      boxShadow: '0 1px 3px rgba(0,0,0,0.1)',
                    }}
                  >
                    <Tag size={13} />
                  </button>
                  <div className="product-info">
                    <div className="product-title" title={product.name}>{product.name}</div>
                    <div className="product-tags">
                      {product.variants.length > 0 && (
                        <span className="tag" style={{ backgroundColor: '#ede9fe', color: '#5b21b6', fontWeight: 'bold' }}>
                          {product.variants.length} Varian
                        </span>
                      )}
                      {product.type && <span className="tag">{product.type}</span>}
                      {rackState.assignments[product.id] && (
                        <span
                          className="tag"
                          onClick={(e) => {
                            e.stopPropagation();
                            showRackMapForProduct({ id: product.id, name: product.name }, 0);
                          }}
                          title={`Posisi Rak ${rackState.assignments[product.id]} — klik untuk lihat denah rak`}
                          style={{
                            backgroundColor: '#fef2f2',
                            color: '#dc2626',
                            border: '1px solid #fca5a5',
                            fontFamily: 'monospace',
                            fontWeight: 900,
                            cursor: 'pointer',
                          }}
                        >
                          📍 {rackState.assignments[product.id]}
                        </span>
                      )}
                      <span 
                        className="tag" 
                        style={{ 
                          backgroundColor: product.availableStock <= 0 ? '#fee2e2' : '#dcfce7', 
                          color: product.availableStock <= 0 ? '#991b1b' : '#166534', 
                          fontWeight: 'bold' 
                        }}
                      >
                        Stok: {product.availableStock} {product.unit}
                      </span>
                    </div>
                    <div className="product-bottom" style={{ justifyContent: product.wholesalePrice > 0 ? 'space-between' : 'flex-end' }}>
                      {product.wholesalePrice > 0 && (
                        <span style={{ fontSize: '9.5px', fontWeight: 700, color: '#0284c7', background: '#e0f2fe', padding: '1px 5px', borderRadius: '4px', whiteSpace: 'nowrap' }}>
                          Grosir
                        </span>
                      )}
                      <span className="product-price">
                        {formatIDR(product.price)}
                        <span style={{ fontSize: '10px', color: '#94a3b8', fontWeight: 'normal' }}>/{product.unit}</span>
                      </span>
                    </div>
                  </div>
                </div>
              );
                  })}
                  {remainingCount > 0 && (
                    <div style={{ gridColumn: '1 / -1', display: 'flex', justifyContent: 'center', alignItems: 'center', gap: '10px', padding: '14px 8px' }}>
                      <button
                        type="button"
                        onClick={() => setVisibleCatalogCount((c) => c + 60)}
                        style={{
                          padding: '9px 18px', borderRadius: '10px', border: '1px solid #cbd5e1',
                          background: '#ffffff', color: '#0f172a', fontWeight: 800, fontSize: '12.5px',
                          cursor: 'pointer', boxShadow: '0 2px 6px rgba(15,23,42,0.06)'
                        }}
                      >
                        Muat 60 Produk Berikutnya ({remainingCount} tersisa)
                      </button>
                      <button
                        type="button"
                        onClick={() => setVisibleCatalogCount(filteredList.length)}
                        style={{
                          padding: '9px 14px', borderRadius: '10px', border: 'none',
                          background: '#f1f5f9', color: '#475569', fontWeight: 700, fontSize: '12px',
                          cursor: 'pointer'
                        }}
                      >
                        Tampilkan Semua ({filteredList.length})
                      </button>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </div>

        {/* RIGHT PANEL (desktop: panel kanan, mobile: bottom sheet) */}
        <div className={`right-panel ${cartSheetOpen ? 'sheet-open' : ''}`}>
          {/* Header sheet khusus mobile (grabber gaya iOS) */}
          <div className="sheet-header">
            <div className="sheet-grabber" onClick={() => setCartSheetOpen(false)} />
            <div className="sheet-title-row">
              <span className="sheet-title">Keranjang</span>
              <button className="sheet-close" onClick={() => setCartSheetOpen(false)} aria-label="Tutup keranjang">
                <X size={18} />
              </button>
            </div>
          </div>
          <div className="order-header">
            <div className="flex items-center">
              <div className="order-number">{orderCounter}</div>
              <div className="order-info">
                <h2>Pesanan #{orderCounter.toString().padStart(3, '0')} <span className="order-type-badge">{orderType === 'TAKEAWAY' ? 'GROSIR / PARTAI' : 'REGULER'}</span></h2>
                <div className="order-meta">
                  {cart.length} Item • Kasir: {currentUser?.name || 'Kasir'}
                  {selectedCustomer ? (
                    <span style={{ color: 'var(--primary)', fontWeight: 'bold', marginLeft: '8px' }}>
                      • Plg: {selectedCustomer.name}{' '}
                      <button
                        type="button"
                        onClick={(e) => { e.stopPropagation(); setSelectedCustomer(null); }}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#ef4444', fontSize: '11px', textDecoration: 'underline', padding: '0 2px' }}
                      >
                        (Ganti)
                      </button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setCustomerSelectPopupOpen(true)}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--primary)', fontWeight: 'bold', marginLeft: '8px', fontSize: '12px' }}
                    >
                      • + Pilih Pelanggan
                    </button>
                  )}
                </div>
              </div>
            </div>
            <div className="order-actions">
              <button className="icon-btn" title="Kosongkan Keranjang" onClick={() => {
                setCart([]);
              }}><Trash2 size={16} /></button>
              <button
                type="button"
                className="hold-btn"
                onClick={handlePreviewReceipt}
                disabled={cart.length === 0}
                title="Preview & cetak nota sementara (dengan watermark NOTA PREVIEW, tanpa simpan transaksi)"
                style={{
                  opacity: cart.length === 0 ? 0.5 : 1,
                  whiteSpace: 'nowrap',
                  background: cart.length > 0 ? '#fffbeb' : undefined,
                  borderColor: cart.length > 0 ? '#f59e0b' : undefined,
                  color: cart.length > 0 ? '#b45309' : undefined,
                }}
              >
                <Printer size={15} /> Preview
              </button>
              <button className="hold-btn" onClick={handleHold} disabled={cart.length === 0} style={{ opacity: cart.length === 0 ? 0.5 : 1, whiteSpace: 'nowrap' }}><PauseCircle size={16} /> Hold<span className="hide-mobile"> [F5]</span></button>
            </div>
          </div>

          <div className="cart-list">
            {cart.length === 0 && (
              <div style={{
                height: '100%', minHeight: '220px', display: 'flex', flexDirection: 'column',
                alignItems: 'center', justifyContent: 'center', textAlign: 'center',
                padding: '24px 18px', gap: '10px', color: '#94a3b8'
              }}>
                <div style={{
                  width: '54px', height: '54px', borderRadius: '16px',
                  background: '#f8fafc', border: '1px solid #e2e8f0',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#cbd5e1'
                }}>
                  <ShoppingCart size={26} />
                </div>
                <div>
                  <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#475569' }}>
                    Keranjang Masih Kosong
                  </div>
                  <div style={{ fontSize: '11.5px', color: '#94a3b8', marginTop: '3px', lineHeight: 1.45 }}>
                    Pilih produk di kiri, scan barcode, atau gunakan Deteksi Visual AI.
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center', marginTop: '4px' }}>
                  <button
                    type="button"
                    onClick={() => setCameraScannerOpen(true)}
                    style={{
                      background: '#faf5ff', color: '#6d28d9', border: '1px solid #ddd6fe',
                      padding: '6px 11px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 700,
                      cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '5px'
                    }}
                  >
                    <Camera size={13} /> <span>Scan / Visual AI</span>
                  </button>
                  {activeBundles.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setActiveCat('__bundles__')}
                      style={{
                        background: '#fffbeb', color: '#b45309', border: '1px solid #fde68a',
                        padding: '6px 11px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 700,
                        cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '5px'
                      }}
                    >
                      <Sparkles size={13} /> <span>Paket Bundle ({activeBundles.length})</span>
                    </button>
                  )}
                </div>
              </div>
            )}
            {cart.map(item => (
              <div key={item.cartId} className="cart-item">
                <div className="item-details">
                  <div className="item-title">
                    {item.name}
                    {item.variantName && (
                      <span style={{ marginLeft: '6px', fontSize: '11px', fontWeight: 700, backgroundColor: '#ede9fe', color: '#5b21b6', padding: '1px 8px', borderRadius: '999px' }}>
                        {item.variantName}
                      </span>
                    )}
                    {item.tierType === 'BOX' && (
                      <span style={{ marginLeft: '6px', fontSize: '10.5px', fontWeight: 800, backgroundColor: '#fef3c7', color: '#92400e', border: '1px solid #fde68a', padding: '1px 7px', borderRadius: '4px' }}>
                        {getBoxUnitLabel(item, boxUnitsMap).toUpperCase()} ({item.tierMultiplier} {item.unit || 'pcs'})
                      </span>
                    )}
                    {item.tierType === 'MID' && (
                      <span style={{ marginLeft: '6px', fontSize: '10.5px', fontWeight: 800, backgroundColor: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd', padding: '1px 7px', borderRadius: '4px' }}>
                        {(item.tierUnit || 'MID').toUpperCase()} ({item.tierMultiplier} pcs)
                      </span>
                    )}
                    {item.tierType === 'WHOLESALE' && (
                      <span style={{ marginLeft: '6px', fontSize: '10.5px', fontWeight: 800, backgroundColor: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '1px 7px', borderRadius: '4px' }}>
                        GROSIR
                      </span>
                    )}
                    {item.tierType === 'RETAIL' && (
                      <span style={{ marginLeft: '6px', fontSize: '10.5px', fontWeight: 700, backgroundColor: '#f1f5f9', color: '#475569', border: '1px solid #e2e8f0', padding: '1px 7px', borderRadius: '4px' }}>
                        ECER
                      </span>
                    )}
                    {rackState.assignments[item.id] && (
                      <button
                        type="button"
                        onClick={() => showRackMapForProduct({ id: item.id, name: item.name }, 0)}
                        title={`Posisi Rak ${rackState.assignments[item.id]} — klik untuk tampilkan gambar denah rak`}
                        style={{
                          marginLeft: '6px', fontSize: '10px', fontWeight: 900, fontFamily: 'monospace',
                          backgroundColor: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5',
                          padding: '1px 6px', borderRadius: '999px', cursor: 'pointer',
                        }}
                      >
                        📍 {rackState.assignments[item.id]}
                      </button>
                    )}
                  </div>

                  {/* Harga satuan & Tombol Ubah Harga Manual */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '3px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: '11.5px', color: '#64748b', fontWeight: 600 }}>
                      @{formatIDR(item.price)}
                    </span>
                    {item.isCustomPrice && item.customPriceNote?.toLowerCase().includes('grosir') ? (
                      <button 
                        type="button"
                        onClick={() => openCustomPriceModal(item)}
                        style={{
                          border: '1px solid #bae6fd',
                          background: '#e0f2fe',
                          color: '#0369a1',
                          padding: '1px 7px',
                          borderRadius: '4px',
                          fontSize: '10.5px',
                          fontWeight: 800,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '3px'
                        }}
                        title="Harga Grosir Aktif (Klik untuk ubah)"
                      >
                        <Package size={10} />
                        Grosir
                      </button>
                    ) : (
                      <button 
                        type="button"
                        onClick={() => openCustomPriceModal(item)}
                        style={{
                          border: item.isCustomPrice ? '1px solid #fde68a' : '1px solid #e2e8f0',
                          background: item.isCustomPrice ? '#fef3c7' : '#f8fafc',
                          color: item.isCustomPrice ? '#b45309' : '#475569',
                          padding: '1px 7px',
                          borderRadius: '4px',
                          fontSize: '10.5px',
                          fontWeight: 700,
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: '3px',
                          transition: 'all 0.15s ease'
                        }}
                        title="Ubah harga satuan secara manual (Harga Khusus)"
                      >
                        <Edit3 size={10} />
                        {item.isCustomPrice ? 'Harga Khusus' : 'Ubah Harga'}
                      </button>
                    )}
                    {item.isCustomPrice && item.originalPrice && item.originalPrice !== item.price && (
                      <span style={{ fontSize: '10.5px', textDecoration: 'line-through', color: '#94a3b8' }}>
                        {formatIDR(item.originalPrice)}
                      </span>
                    )}
                  </div>

                  {item.isCustomPrice && item.customPriceNote && (
                    <div style={{
                      fontSize: '10.5px',
                      color: item.customPriceNote.toLowerCase().includes('grosir') ? '#0284c7' : '#b45309',
                      fontWeight: 700,
                      marginTop: '2px'
                    }}>
                      * {item.customPriceNote}
                    </div>
                  )}

                  {item.note && <div className="item-note">{item.note}</div>}
                </div>

                <div className="item-price">
                  {formatIDR(Math.round(item.price * item.qty))}
                </div>

                <div className="item-controls">
                  <div className="item-qty-group" style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <div className="qty-wrapper" style={{ display: 'flex', alignItems: 'center' }}>
                      <button className="qty-btn" onClick={() => updateQty(item.cartId, -1)}><Minus size={14}/></button>
                      <input 
                        type="text" 
                        inputMode="decimal"
                        value={item.qty}
                        onChange={(e) => {
                          const val = e.target.value.replace(/[^0-9.]/g, '');
                          if (val.split('.').length <= 2) {
                            setQtyValue(item.cartId, Number(val));
                          }
                        }}
                        style={{ width: '55px', minWidth: '40px', textAlign: 'center', fontWeight: 'bold', border: 'none', background: 'transparent', outline: 'none', padding: '0 4px' }}
                      />
                      <button className="qty-btn" onClick={() => updateQty(item.cartId, 1)}><Plus size={14}/></button>
                    </div>
                    <span className="item-unit-label" style={{ fontSize: '11px', color: '#888', minWidth: '28px', width: 'auto', textAlign: 'left', marginLeft: '4px' }}>
                      {item.tierUnit || item.unit}
                    </span>
                  </div>
                  <button className="remove-btn" onClick={() => removeRow(item.cartId)} style={{ marginLeft: 'auto' }} aria-label="Hapus item"><X size={16}/></button>
                </div>
              </div>
            ))}
          </div>

          <div className="payment-section">
            {/* Smart Bundle Upsell Banner saat isi keranjang cocok dengan Paket Bundle resmi */}
            {matchingBundleUpsells.length > 0 && (
              <div style={{
                margin: '0 0 8px 0', padding: '8px 10px',
                background: 'linear-gradient(135deg, #faf5ff 0%, #f3e8ff 100%)',
                borderRadius: '10px', border: '1px solid #d8b4fe',
                display: 'flex', flexDirection: 'column', gap: '5px'
              }}>
                {matchingBundleUpsells.map(({ bundle, metrics }) => (
                  <div key={bundle.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: '11px', fontWeight: 800, color: '#5b21b6', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        🎁 Upgrade ke {bundle.name}
                      </div>
                      <div style={{ fontSize: '10px', color: '#6d28d9', fontWeight: 600 }}>
                        {formatIDR(metrics.bundlePrice)} • Hemat {formatIDR(metrics.savingsAmount)} ({metrics.discountPct}%)
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => handleAddBundleToCart(bundle, true)}
                      style={{
                        background: '#7c3aed', color: '#ffffff', border: 'none',
                        padding: '4px 8px', borderRadius: '6px', fontSize: '10px', fontWeight: 800,
                        cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0
                      }}
                    >
                      Pakai Paket
                    </button>
                  </div>
                ))}
              </div>
            )}

            {/* Real-time AI Cross-Selling Suggestion Card (Top-2 + Expandable + Collapsible) */}
            {cashierSuggestions.length > 0 && (() => {
              const visibleSuggestions = showAllSuggestions ? cashierSuggestions : cashierSuggestions.slice(0, 2);
              const hiddenCount = Math.max(0, cashierSuggestions.length - 2);
              return (
                <div style={{
                  margin: '0 0 10px 0',
                  padding: '9px 11px',
                  background: 'linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%)',
                  borderRadius: '12px',
                  border: '1px solid #fde68a',
                  boxShadow: '0 1px 3px rgba(245, 158, 11, 0.08)'
                }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: aiCardCollapsed ? '0' : '6px', gap: '6px' }}>
                    <button
                      type="button"
                      onClick={() => setAiCardCollapsed(prev => !prev)}
                      title={aiCardCollapsed ? 'Buka daftar Saran AI' : 'Perkecil agar daftar keranjang lebih lega'}
                      style={{
                        background: 'none', border: 'none', padding: 0, cursor: 'pointer',
                        display: 'flex', alignItems: 'center', gap: '5px', fontSize: '11px', fontWeight: 800, color: '#92400e',
                        minWidth: 0
                      }}
                    >
                      <Sparkles size={13} className="text-amber-500" style={{ flexShrink: 0 }} />
                      <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        Saran AI Kasir ({cashierSuggestions.length})
                      </span>
                      {aiCardCollapsed ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                    </button>

                    <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                      {!isColdStartMode && !aiCardCollapsed && (
                        <button
                          type="button"
                          onClick={() => setPrioritizeProfit(prev => !prev)}
                          title="Prioritaskan saran dengan kontribusi laba (margin) lebih besar"
                          style={{
                            background: prioritizeProfit ? '#15803d' : '#ffffff',
                            color: prioritizeProfit ? '#ffffff' : '#475569',
                            border: '1px solid', borderColor: prioritizeProfit ? '#15803d' : '#cbd5e1',
                            borderRadius: '5px', padding: '1px 6px', fontSize: '9.5px', fontWeight: 800, cursor: 'pointer'
                          }}
                        >
                          {prioritizeProfit ? '★ Laba ON' : 'Utamakan Laba'}
                        </button>
                      )}
                      {hiddenCount > 0 && !aiCardCollapsed && (
                        <button
                          type="button"
                          onClick={() => setShowAllSuggestions(prev => !prev)}
                          style={{
                            background: '#ffffff', color: '#b45309', border: '1px solid #fcd34d',
                            borderRadius: '5px', padding: '1px 6px', fontSize: '9.5px', fontWeight: 800, cursor: 'pointer'
                          }}
                        >
                          {showAllSuggestions ? 'Ringkas (2)' : `Lihat ${cashierSuggestions.length}`}
                        </button>
                      )}
                      <span style={{
                        fontSize: '9.5px',
                        background: isColdStartMode ? '#0284c7' : publishedApriori?.syncedFromServer ? '#0f172a' : '#f59e0b',
                        color: '#ffffff', fontWeight: 700, padding: '1px 6px', borderRadius: '4px'
                      }}>
                        {isColdStartMode ? 'Cold-Start' : publishedApriori?.syncedFromServer ? 'Apriori • Synced' : 'Apriori'}
                      </span>
                    </div>
                  </div>

                  {!aiCardCollapsed && (
                    <>
                      <div style={{
                        display: 'flex', flexDirection: 'column', gap: '6px',
                        maxHeight: showAllSuggestions ? '185px' : 'none',
                        overflowY: showAllSuggestions ? 'auto' : 'visible',
                        paddingRight: showAllSuggestions ? '2px' : 0
                      }}>
                        {visibleSuggestions.map((sug: CrossSellSuggestion) => {
                          const matchedProd = PRODUCTS.find(p => p.id === sug.productId);
                          if (!matchedProd) return null;
                          const remStock = cashierStockMap[sug.productId] ?? matchedProd.availableStock ?? 0;
                          const isBundle = sug.strategyType === 'BUNDLING';
                          const isCold = sug.sourceType === 'COLD_START';
                          return (
                            <div key={sug.productId} style={{
                              display: 'flex', alignItems: 'center', justifyContent: 'space-between',
                              background: '#ffffff', padding: '7px 9px', borderRadius: '9px',
                              border: '1px solid #fef08a', gap: '6px'
                            }}>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '5px', marginBottom: '2px' }}>
                                  <span style={{
                                    fontSize: '9px', fontWeight: 800, padding: '1px 5px', borderRadius: '4px',
                                    background: isCold ? '#e0f2fe' : isBundle ? '#f3e8ff' : '#dcfce7',
                                    color: isCold ? '#0369a1' : isBundle ? '#6b21a8' : '#166534',
                                    whiteSpace: 'nowrap', flexShrink: 0
                                  }}>
                                    {isCold ? 'Populer' : isBundle ? 'Bundling' : 'Cross-Sell'}
                                  </span>
                                  <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#1e293b', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                    {matchedProd.name}
                                  </div>
                                </div>
                                <div style={{ fontSize: '10px', color: '#64748b', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', marginBottom: '2px' }}>
                                  {sug.reason}
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', fontSize: '10px', color: '#d97706', fontWeight: 600 }}>
                                  <span>{formatIDR(matchedProd.price)}</span>
                                  {!isCold && (
                                    <>
                                      <span>• Conf {(sug.confidence * 100).toFixed(0)}%</span>
                                      <span>• Lift {sug.lift.toFixed(2)}x</span>
                                    </>
                                  )}
                                  {orderType === 'TAKEAWAY' && sug.hasWholesale && (
                                    <span style={{ fontSize: '9.5px', fontWeight: 800, background: '#ede9fe', color: '#6d28d9', padding: '0 4px', borderRadius: '3px' }}>
                                      Grosir
                                    </span>
                                  )}
                                  {prioritizeProfit && (sug.estimatedMargin || 0) > 0 && (
                                    <span style={{ fontSize: '9.5px', fontWeight: 800, color: '#15803d' }}>
                                      • Laba +{formatIDR(sug.estimatedMargin || 0)}
                                    </span>
                                  )}
                                  <span style={{
                                    fontSize: '9.5px', fontWeight: 700, padding: '0px 5px', borderRadius: '4px',
                                    background: remStock <= 3 ? '#fee2e2' : '#f0fdf4',
                                    color: remStock <= 3 ? '#b91c1c' : '#15803d'
                                  }}>
                                    Stok: {remStock}
                                  </span>
                                </div>
                              </div>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (!isCold) {
                                      setAiAdoptedProductIds(prev => prev.includes(matchedProd.id) ? prev : [...prev, matchedProd.id]);
                                      trackAprioriAdoption({ addedIncrement: 1 });
                                    }
                                    handleProductClick(matchedProd);
                                  }}
                                  style={{
                                    background: '#d97706', color: '#ffffff', border: 'none',
                                    padding: '5px 8px', borderRadius: '6px', fontSize: '10.5px',
                                    fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '3px'
                                  }}
                                >
                                  <Plus size={11} /> Tambah
                                </button>
                                <button
                                  type="button"
                                  title="Abaikan saran ini untuk transaksi sekarang"
                                  onClick={() => setDismissedSuggestionIds(prev => prev.includes(sug.productId) ? prev : [...prev, sug.productId])}
                                  style={{
                                    background: '#f8fafc', color: '#94a3b8', border: '1px solid #e2e8f0',
                                    width: '22px', height: '24px', borderRadius: '6px', cursor: 'pointer',
                                    display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 0
                                  }}
                                >
                                  <X size={11} />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      {hiddenCount > 0 && !showAllSuggestions && (
                        <button
                          type="button"
                          onClick={() => setShowAllSuggestions(true)}
                          style={{
                            width: '100%', marginTop: '6px', padding: '4px 8px',
                            background: 'rgba(255,255,255,0.72)', border: '1px dashed #f59e0b',
                            borderRadius: '7px', fontSize: '10.5px', fontWeight: 700,
                            color: '#b45309', cursor: 'pointer'
                          }}
                        >
                          + Lihat {hiddenCount} rekomendasi lainnya
                        </button>
                      )}
                    </>
                  )}
                </div>
              );
            })()}

            <div className="totals-row">
              <span>Subtotal Pesanan</span>
              <span>{formatIDR(subtotal)}</span>
            </div>
            {overallDiscount > 0 && (
              <div className="totals-row" style={{ color: '#dc2626', fontWeight: 600 }}>
                <span>Diskon Keseluruhan</span>
                <span>- {formatIDR(overallDiscount)}</span>
              </div>
            )}
            {shippingCost > 0 && (
              <div className="totals-row" style={{ color: '#0284c7', fontWeight: 600 }}>
                <span>Biaya Ongkir</span>
                <span>+ {formatIDR(shippingCost)}</span>
              </div>
            )}
            {taxEnabled && (
              <div className="totals-row">
                <span>PPN ({taxRate}%) ⓘ</span>
                <span>{formatIDR(tax)}</span>
              </div>
            )}
            {rounding > 0 && (
              <div className="totals-row">
                <span style={{ color: '#9ca3af', fontSize: '12px' }}>Pembulatan</span>
                <span style={{ color: '#9ca3af', fontSize: '12px' }}>+ {formatIDR(rounding)}</span>
              </div>
            )}
            <div className="totals-row grand-total">
              <span className="grand-total-label">TOTAL TAGIHAN</span>
              <span className="grand-total-value">{formatIDR(total)}</span>
            </div>

            <div className="payment-methods" style={{ gridTemplateColumns: 'repeat(3, 1fr)' }}>
              <button 
                className={`method-btn ${paymentMethod === 'TUNAI' ? 'active' : ''}`} 
                disabled={cart.length === 0 || total <= 0}
                style={{ opacity: (cart.length === 0 || total <= 0) ? 0.45 : 1, cursor: (cart.length === 0 || total <= 0) ? 'not-allowed' : 'pointer' }}
                onClick={() => { 
                  if (cart.length === 0 || total <= 0) {
                    sound.playScanError();
                    setToastNotice({ type: 'info', message: 'Keranjang belanja kosong! Silakan pilih/scan produk terlebih dahulu.' });
                    return;
                  }
                  setPaymentMethod('TUNAI'); 
                  setPaymentPopupOpen(true); 
                }}
              >
                <Banknote /> TUNAI
              </button>
              <button 
                className={`method-btn ${paymentMethod === 'QRIS' ? 'active' : ''}`} 
                disabled={cart.length === 0 || total <= 0}
                style={{ opacity: (cart.length === 0 || total <= 0) ? 0.45 : 1, cursor: (cart.length === 0 || total <= 0) ? 'not-allowed' : 'pointer' }}
                onClick={() => { 
                  if (cart.length === 0 || total <= 0) {
                    sound.playScanError();
                    setToastNotice({ type: 'info', message: 'Keranjang belanja kosong! Silakan pilih/scan produk terlebih dahulu.' });
                    return;
                  }
                  setPaymentMethod('QRIS'); 
                  setPaymentPopupOpen(true); 
                }}
              >
                <QrCode /> QRIS
              </button>
              <button 
                className={`method-btn ${paymentMethod === 'EDC' ? 'active' : ''}`} 
                disabled={cart.length === 0 || total <= 0}
                style={{ opacity: (cart.length === 0 || total <= 0) ? 0.45 : 1, cursor: (cart.length === 0 || total <= 0) ? 'not-allowed' : 'pointer' }}
                onClick={() => { 
                  if (cart.length === 0 || total <= 0) {
                    sound.playScanError();
                    setToastNotice({ type: 'info', message: 'Keranjang belanja kosong! Silakan pilih/scan produk terlebih dahulu.' });
                    return;
                  }
                  setPaymentMethod('EDC'); 
                  setPaymentPopupOpen(true); 
                }}
              >
                <CreditCard /> DEBIT/EDC
              </button>
              <button 
                className={`method-btn ${paymentMethod === 'TRANSFER' ? 'active' : ''}`} 
                disabled={cart.length === 0 || total <= 0}
                style={{ opacity: (cart.length === 0 || total <= 0) ? 0.45 : 1, cursor: (cart.length === 0 || total <= 0) ? 'not-allowed' : 'pointer' }}
                onClick={() => { 
                  if (cart.length === 0 || total <= 0) {
                    sound.playScanError();
                    setToastNotice({ type: 'info', message: 'Keranjang belanja kosong! Silakan pilih/scan produk terlebih dahulu.' });
                    return;
                  }
                  setPaymentMethod('TRANSFER'); 
                  setPaymentPopupOpen(true); 
                }}
              >
                <Landmark /> TRANSFER
              </button>
              <button 
                className={`method-btn ${paymentMethod === 'KUPON' ? 'active' : ''}`} 
                disabled={cart.length === 0 || total <= 0}
                style={{ opacity: (cart.length === 0 || total <= 0) ? 0.45 : 1, cursor: (cart.length === 0 || total <= 0) ? 'not-allowed' : 'pointer' }}
                onClick={() => { 
                  if (cart.length === 0 || total <= 0) {
                    sound.playScanError();
                    setToastNotice({ type: 'info', message: 'Keranjang belanja kosong! Silakan pilih/scan produk terlebih dahulu.' });
                    return;
                  }
                  setPaymentMethod('KUPON'); 
                  setPaymentPopupOpen(true); 
                }}
              >
                <Ticket /> KUPON
              </button>
              <button 
                className={`method-btn ${paymentMethod === 'TEMPO' ? 'active' : ''}`} 
                disabled={cart.length === 0 || total <= 0}
                style={{ opacity: (cart.length === 0 || total <= 0) ? 0.45 : 1, cursor: (cart.length === 0 || total <= 0) ? 'not-allowed' : 'pointer' }}
                onClick={() => { 
                  if (cart.length === 0 || total <= 0) {
                    sound.playScanError();
                    setToastNotice({ type: 'info', message: 'Keranjang belanja kosong! Silakan pilih/scan produk terlebih dahulu.' });
                    return;
                  }
                  setPaymentMethod('TEMPO'); 
                  setPaymentPopupOpen(true); 
                }}
              >
                <Clock /> TEMPO (GROSIR)
              </button>
            </div>

            <button 
              className={`checkout-btn ${(cart.length === 0 || total <= 0 || (licenseInfo && !licenseInfo.allowed)) ? 'disabled' : ''}`}
              disabled={cart.length === 0 || total <= 0 || (licenseInfo ? !licenseInfo.allowed : false)}
              onClick={() => {
                if (licenseInfo && !licenseInfo.allowed) {
                  sound.playScanError();
                  alert('Aplikasi terkunci. Silakan perpanjang lisensi untuk melanjutkan transaksi.');
                  return;
                }
                if (cart.length === 0 || total <= 0) {
                  sound.playScanError();
                  setToastNotice({ type: 'info', message: 'Keranjang belanja kosong! Silakan pilih/scan produk terlebih dahulu.' });
                  return;
                }
                setPaymentPopupOpen(true);
              }}
              style={{ marginTop: 'auto' }}
            >
              <div className="flex items-center gap-2">
                <CreditCard size={20} />
                PEMBAYARAN
              </div>
              <div className="flex items-center gap-2">
                {formatIDR(total)} <span className="enter-badge">ENTER</span>
              </div>
            </button>
          </div>
        </div>
      </div>

      {/* MOBILE: backdrop bottom sheet + floating cart bar */}
      <div
        className={`sheet-backdrop ${cartSheetOpen ? 'open' : ''}`}
        onClick={() => setCartSheetOpen(false)}
        aria-hidden="true"
      />
      {cart.length > 0 && !cartSheetOpen && (
        <button className="mobile-cart-bar" onClick={() => setCartSheetOpen(true)}>
          <span className="mcb-count"><ShoppingCart size={16} />{cart.length}</span>
          <span className="mcb-label">
            <small>Pesanan #{orderCounter.toString().padStart(3, '0')}</small>
            <strong>Lihat Keranjang</strong>
          </span>
          <span className="mcb-total">{formatIDR(total)} <ChevronUp size={18} /></span>
        </button>
      )}
        </>
      )}

      {/* RECEIPT PREVIEW / PRINT */}
      {receipt && (
        <ReceiptModal
          sale={receipt.sale}
          options={receipt.options}
          autoPrint={receipt.autoPrint ?? true}
          onClose={() => setReceipt(null)}
        />
      )}

      {/* PAYMENT MODAL POPUP */}
      {paymentPopupOpen && (
        <div className="modal-overlay" style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.6)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 }}>
          <div className="modal-content pay-modal" style={{ backgroundColor: 'white', borderRadius: '16px', padding: '28px', width: '520px', maxWidth: '95vw', maxHeight: '90vh', overflowY: 'auto', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
              <div>
                <h3 style={{ fontSize: '22px', fontWeight: 'bold', margin: 0, color: '#0f172a' }}>
                  {paymentMethod === 'TEMPO' ? 'Pembayaran Tempo / Grosir' : 'Pembayaran Kasir'}
                </h3>
                <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>
                  Metode: <strong style={{ color: paymentMethod === 'TEMPO' ? '#d97706' : '#2563eb' }}>{paymentMethod}</strong>
                </div>
              </div>
              <button
                disabled={isProcessingPayment}
                onClick={() => { if (!isProcessingPayment) setPaymentPopupOpen(false); }}
                style={{ background: 'none', border: 'none', cursor: isProcessingPayment ? 'not-allowed' : 'pointer', opacity: isProcessingPayment ? 0.35 : 1 }}
              >
                <X size={26} color="#666" />
              </button>
            </div>

            <div style={{ backgroundColor: '#f9fafb', padding: '16px', borderRadius: '12px', marginBottom: '14px', textAlign: 'center', border: '1px solid #f1f5f9' }}>
              <div style={{ fontSize: '13px', color: '#64748b', fontWeight: 600, marginBottom: '2px' }}>TOTAL TAGIHAN</div>
              <div style={{ fontSize: '32px', fontWeight: 900, color: 'var(--primary)' }}>{formatIDR(total)}</div>
              {(overallDiscount > 0 || shippingCost > 0) && (
                <div style={{ display: 'flex', justifyContent: 'center', gap: '12px', marginTop: '6px', fontSize: '12px', color: '#64748b' }}>
                  <span>Subtotal: <strong>{formatIDR(subtotal)}</strong></span>
                  {overallDiscount > 0 && <span style={{ color: '#dc2626', fontWeight: 700 }}>Diskon: -{formatIDR(overallDiscount)}</span>}
                  {shippingCost > 0 && <span style={{ color: '#0284c7', fontWeight: 700 }}>Ongkir: +{formatIDR(shippingCost)}</span>}
                </div>
              )}
            </div>

            {/* PILIH REKENING TUJUAN MASUK (TERKONEKSI BUKU KAS & BANK) */}
            {cashAccounts.length > 0 && paymentMethod !== 'KUPON' && (paymentMethod !== 'TEMPO' || tempoType === 'DP') && (
              <div style={{
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                borderRadius: '12px',
                padding: '10px 12px',
                marginBottom: '12px',
                display: 'flex',
                flexDirection: 'column',
                gap: '8px',
              }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11.5px', fontWeight: 800, color: '#334155', textTransform: 'uppercase', letterSpacing: '0.3px' }}>
                    <Landmark size={14} color="#2563eb" />
                    <span>Masuk ke Rekening / Kas</span>
                  </div>
                  <span style={{ fontSize: '10px', fontWeight: 700, color: '#2563eb', background: '#eff6ff', border: '1px solid #bfdbfe', padding: '2px 7px', borderRadius: '999px' }}>
                    Auto-Sync Kas
                  </span>
                </div>

                {cashAccounts.length <= 6 ? (
                  <div style={{
                    display: 'grid',
                    gridTemplateColumns: cashAccounts.length === 1 ? '1fr' : 'repeat(2, minmax(0, 1fr))',
                    gap: '7px',
                  }}>
                    {cashAccounts.map((acc) => {
                      const active = selectedAccountId === acc.id;
                      const accent = acc.color || '#2563eb';
                      const typeIcon = acc.type === 'CASH' ? '💵' : acc.type === 'EWALLET' ? '📱' : '🏦';
                      return (
                        <button
                          key={acc.id}
                          type="button"
                          onClick={() => setSelectedAccountId(acc.id)}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: '8px',
                            padding: '8px 10px',
                            borderRadius: '9px',
                            border: active ? `1.5px solid ${accent}` : '1px solid #cbd5e1',
                            background: active ? '#eff6ff' : '#ffffff',
                            cursor: 'pointer',
                            textAlign: 'left',
                            transition: 'all 0.12s ease',
                            minWidth: 0,
                          }}
                        >
                          <span style={{ fontSize: '15px', lineHeight: 1, flexShrink: 0 }}>{typeIcon}</span>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{
                              fontSize: '11.5px',
                              fontWeight: 800,
                              color: active ? '#1e3a8a' : '#0f172a',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}>
                              {acc.name}
                            </div>
                            <div style={{
                              fontSize: '10px',
                              color: '#64748b',
                              whiteSpace: 'nowrap',
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                            }}>
                              {acc.type === 'CASH' ? 'Kas Laci Tunai' : (acc.bankName || acc.type)}{acc.accountNumber ? ` • ${acc.accountNumber}` : ''}
                            </div>
                          </div>
                          {active && (
                            <span style={{
                              width: '18px',
                              height: '18px',
                              borderRadius: '50%',
                              background: accent,
                              color: '#ffffff',
                              display: 'inline-flex',
                              alignItems: 'center',
                              justifyContent: 'center',
                              flexShrink: 0,
                            }}>
                              <Check size={11} strokeWidth={3} />
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <select
                    value={selectedAccountId}
                    onChange={(e) => setSelectedAccountId(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '8px 10px',
                      borderRadius: '8px',
                      border: '1px solid #93c5fd',
                      background: '#ffffff',
                      color: '#0f172a',
                      fontSize: '12.5px',
                      fontWeight: 700,
                      outline: 'none',
                      cursor: 'pointer',
                    }}
                  >
                    {cashAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name}{acc.bankName ? ` (${acc.bankName})` : ''}
                      </option>
                    ))}
                  </select>
                )}
              </div>
            )}

            {/* BIAYA TAMBAHAN ONGKIR, DISKON TRANSAKSI & CATATAN INVOICE (OPSIONAL) */}
            <div style={{
              background: '#f8fafc',
              border: '1px solid #e2e8f0',
              borderRadius: '12px',
              padding: '12px 14px',
              marginBottom: '16px',
              display: 'flex',
              flexDirection: 'column',
              gap: '10px'
            }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                <div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', fontWeight: 700, color: '#334155', marginBottom: '3px' }}>
                    <span>🚚 Biaya Ongkir</span>
                    <span style={{ fontSize: '10px', color: '#94a3b8', fontWeight: 500 }}>(Opsional)</span>
                  </label>
                  <div style={{ position: 'relative' }}>
                    <span style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', fontSize: '12px', fontWeight: 700, color: '#94a3b8' }}>Rp</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={shippingCostStr ? Number(shippingCostStr.replace(/\D/g, '')).toLocaleString('id-ID') : ''}
                      onChange={e => setShippingCostStr(e.target.value.replace(/\D/g, ''))}
                      placeholder="0"
                      style={{
                        width: '100%',
                        padding: '7px 8px 7px 32px',
                        borderRadius: '8px',
                        border: shippingCost > 0 ? '1.5px solid #0284c7' : '1px solid #cbd5e1',
                        fontSize: '13px',
                        fontWeight: 700,
                        color: '#0f172a',
                        backgroundColor: '#ffffff'
                      }}
                    />
                  </div>
                </div>

                <div>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', fontWeight: 700, color: '#334155', marginBottom: '3px' }}>
                    <span>🏷️ Diskon Keseluruhan</span>
                    <span style={{ fontSize: '10px', color: '#94a3b8', fontWeight: 500 }}>(Opsional)</span>
                  </label>
                  <div style={{ position: 'relative' }}>
                    <span style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', fontSize: '12px', fontWeight: 700, color: '#94a3b8' }}>Rp</span>
                    <input
                      type="text"
                      inputMode="numeric"
                      value={overallDiscountStr ? Number(overallDiscountStr.replace(/\D/g, '')).toLocaleString('id-ID') : ''}
                      onChange={e => setOverallDiscountStr(e.target.value.replace(/\D/g, ''))}
                      placeholder="0"
                      style={{
                        width: '100%',
                        padding: '7px 8px 7px 32px',
                        borderRadius: '8px',
                        border: overallDiscount > 0 ? '1.5px solid #dc2626' : '1px solid #cbd5e1',
                        fontSize: '13px',
                        fontWeight: 700,
                        color: '#0f172a',
                        backgroundColor: '#ffffff'
                      }}
                    />
                  </div>
                </div>
              </div>

              <div>
                <label style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '11px', fontWeight: 700, color: '#334155', marginBottom: '3px' }}>
                  <span>📝 Catatan Invoice</span>
                  <span style={{ fontSize: '10px', color: '#94a3b8', fontWeight: 500 }}>(Opsional, ikut tercetak di struk / invoice)</span>
                </label>
                <input
                  type="text"
                  value={orderNote}
                  onChange={e => setOrderNote(e.target.value)}
                  placeholder="Contoh: Titip satpam, packing kardus tebal, kirim sore..."
                  style={{
                    width: '100%',
                    padding: '7px 10px',
                    borderRadius: '8px',
                    border: orderNote.trim() ? '1.5px solid #6366f1' : '1px solid #cbd5e1',
                    fontSize: '12px',
                    color: '#0f172a',
                    backgroundColor: '#ffffff'
                  }}
                />
              </div>
            </div>

            {/* JIKA PEMBAYARAN TEMPO / CICILAN GROSIR */}
            {paymentMethod === 'TEMPO' ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', marginBottom: '20px' }}>
                {/* Customer indicator / Selector */}
                <div style={{
                  background: selectedCustomer ? '#ecfdf5' : '#fffbeb',
                  border: selectedCustomer ? '1px solid #a7f3d0' : '1px solid #fde68a',
                  borderRadius: '12px', padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center'
                }}>
                  <div>
                    <div style={{ fontSize: '11px', color: selectedCustomer ? '#065f46' : '#92400e', fontWeight: 700 }}>
                      {selectedCustomer ? 'Pelanggan Grosir Terpilih:' : '⚠️ Rekomendasi Kasir:'}
                    </div>
                    <div style={{ fontSize: '13px', fontWeight: 800, color: selectedCustomer ? '#065f46' : '#b45309' }}>
                      {selectedCustomer ? `${selectedCustomer.name} (${selectedCustomer.phone || 'Tanpa No. HP'})` : 'Pilih Pelanggan agar piutang tercatat rapi'}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setCustomerSelectPopupOpen(true)}
                    style={{
                      background: '#ffffff', border: '1px solid #cbd5e1', padding: '5px 12px',
                      borderRadius: '8px', fontSize: '11.5px', fontWeight: 700, color: '#334155', cursor: 'pointer'
                    }}
                  >
                    {selectedCustomer ? 'Ganti' : 'Pilih Pelanggan'}
                  </button>
                </div>

                {/* Skema DP vs 0 DP */}
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                    Skema Pembayaran Tempo:
                  </label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                    <button
                      type="button"
                      onClick={() => { setTempoType('ZERO_DP'); setTempoDpStr('0'); }}
                      style={{
                        padding: '10px', borderRadius: '10px', fontSize: '12px', fontWeight: 800,
                        border: tempoType === 'ZERO_DP' ? '2px solid #2563eb' : '1px solid #cbd5e1',
                        background: tempoType === 'ZERO_DP' ? '#eff6ff' : '#ffffff',
                        color: tempoType === 'ZERO_DP' ? '#2563eb' : '#475569',
                        cursor: 'pointer', textAlign: 'center'
                      }}
                    >
                      📦 Bayar Saat Barang Tiba (DP Rp 0)
                    </button>

                    <button
                      type="button"
                      onClick={() => { setTempoType('DP'); setTempoDpStr(Math.round(total * 0.3).toString()); }}
                      style={{
                        padding: '10px', borderRadius: '10px', fontSize: '12px', fontWeight: 800,
                        border: tempoType === 'DP' ? '2px solid #059669' : '1px solid #cbd5e1',
                        background: tempoType === 'DP' ? '#ecfdf5' : '#ffffff',
                        color: tempoType === 'DP' ? '#059669' : '#475569',
                        cursor: 'pointer', textAlign: 'center'
                      }}
                    >
                      💵 Uang Muka / DP Sebagian
                    </button>
                  </div>
                </div>

                {/* Input DP jika mode DP */}
                {tempoType === 'DP' && (
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                      <label style={{ fontSize: '12px', fontWeight: 700, color: '#334155' }}>
                        Nominal Uang Muka (DP Diterima Sekarang):
                      </label>
                      <div style={{ display: 'flex', gap: '4px' }}>
                        {[10, 25, 50].map(pct => (
                          <button
                            key={pct}
                            type="button"
                            onClick={() => setTempoDpStr(Math.round(total * (pct / 100)).toString())}
                            style={{
                              background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '6px',
                              padding: '2px 8px', fontSize: '11px', fontWeight: 700, color: '#475569', cursor: 'pointer'
                            }}
                          >
                            {pct}%
                          </button>
                        ))}
                      </div>
                    </div>
                    <input
                      type="number"
                      value={tempoDpStr}
                      onChange={e => setTempoDpStr(e.target.value)}
                      placeholder="Masukkan jumlah DP..."
                      style={{
                        width: '100%', padding: '10px 12px', borderRadius: '8px', border: '1.5px solid #059669',
                        fontSize: '16px', fontWeight: 800, color: '#0f172a'
                      }}
                    />
                  </div>
                )}

                {/* Ringkasan Piutang */}
                {(() => {
                  const dpAmt = tempoType === 'ZERO_DP' ? 0 : (parseFloat(tempoDpStr) || 0);
                  const remainingDebt = Math.max(0, total - dpAmt);
                  return (
                    <div style={{
                      background: '#f8fafc', borderRadius: '12px', padding: '12px 16px',
                      border: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: '6px'
                    }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12.5px', color: '#64748b' }}>
                        <span>Total Nilai Belanja:</span>
                        <span style={{ fontWeight: 800, color: '#0f172a' }}>{formatIDR(total)}</span>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12.5px', color: '#64748b' }}>
                        <span>Uang Muka (DP) Sekarang:</span>
                        <span style={{ fontWeight: 800, color: '#16a34a' }}>{formatIDR(dpAmt)}</span>
                      </div>
                      <div style={{
                        display: 'flex', justifyContent: 'space-between', fontSize: '14px',
                        borderTop: '1px solid #e2e8f0', paddingTop: '6px', marginTop: '2px'
                      }}>
                        <span style={{ fontWeight: 800, color: '#b91c1c' }}>Sisa Piutang Tempo:</span>
                        <span style={{ fontWeight: 900, color: '#dc2626', fontSize: '16px' }}>{formatIDR(remainingDebt)}</span>
                      </div>
                    </div>
                  );
                })()}

                {/* Jatuh Tempo & Catatan */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                      Jatuh Tempo:
                    </label>
                    <input
                      type="date"
                      value={tempoDueDate}
                      onChange={e => setTempoDueDate(e.target.value)}
                      style={{ width: '100%', padding: '8px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                      Catatan Pengiriman / Invoice:
                    </label>
                    <input
                      type="text"
                      value={tempoNotes}
                      onChange={e => setTempoNotes(e.target.value)}
                      placeholder="Mis: Pelunasan saat barang tiba..."
                      style={{ width: '100%', padding: '8px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12px' }}
                    />
                  </div>
                </div>
              </div>
            ) : (
              /* REGULAR CASH / QRIS / EDC NUMPAD */
              <>
                <div className="quick-cash" style={{ marginBottom: '16px' }}>
                  <button 
                    className="qcash-btn highlight" 
                    disabled={total <= 0}
                    style={{ opacity: total <= 0 ? 0.45 : 1, cursor: total <= 0 ? 'not-allowed' : 'pointer' }}
                    onClick={() => { if (total > 0) setTenderedStr(total.toString()); }}
                  >
                    UANG PAS
                  </button>
                  <button className="qcash-btn" onClick={() => setTenderedStr('160000')}>160.000</button>
                  <button className="qcash-btn" onClick={() => setTenderedStr('170000')}>170.000</button>
                  <button className="qcash-btn" onClick={() => setTenderedStr('200000')}>200.000</button>
                </div>

                <div className="numpad-area" style={{ marginBottom: '24px' }}>
                  <div className="numpad">
                    {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(num => (
                      <button key={num} className="num-btn" onClick={() => handleNumpad(num.toString())}>{num}</button>
                    ))}
                    <button className="num-btn red" onClick={() => handleNumpad('C')}>C</button>
                    <button className="num-btn" onClick={() => handleNumpad('0')}>0</button>
                    <button className="num-btn" onClick={() => handleNumpad('000')}>000</button>
                  </div>
                  <div className="amounts-display">
                    <div className="amount-box">
                      <div className="amount-label text-muted">UANG DITERIMA</div>
                      <div className="amount-value" style={{ fontSize: '20px' }}>{tendered ? formatIDR(tendered) : '-'}</div>
                    </div>
                    <div className={`amount-box ${change >= 0 && tendered > 0 ? 'green' : ''}`}>
                      <div className="amount-label">KEMBALIAN</div>
                      <div className="amount-value" style={{ fontSize: '20px' }}>{change >= 0 && tendered > 0 ? formatIDR(change) : '-'}</div>
                    </div>
                  </div>
                </div>
              </>
            )}

            {paymentErrorMsg && (
              <div style={{
                background: '#fef2f2', border: '1.5px solid #fecaca', color: '#991b1b',
                borderRadius: '10px', padding: '10px 12px', marginBottom: '12px',
                fontSize: '12.5px', fontWeight: 700, lineHeight: 1.4
              }}>
                ⚠️ {paymentErrorMsg}
              </div>
            )}

            <button 
              className={`checkout-btn ${(isProcessingPayment || cart.length === 0 || total <= 0 || (licenseInfo && !licenseInfo.allowed) || (tendered < total && paymentMethod === 'TUNAI') || (paymentMethod === 'TEMPO' && tempoType === 'DP' && (parseFloat(tempoDpStr) || 0) <= 0)) ? 'disabled' : ''}`}
              disabled={isProcessingPayment || (cart.length === 0 || total <= 0) || (licenseInfo ? !licenseInfo.allowed : false) || (tendered < total && paymentMethod === 'TUNAI') || (paymentMethod === 'TEMPO' && tempoType === 'DP' && (parseFloat(tempoDpStr) || 0) <= 0)}
              onClick={async () => {
                // LAYER 1: Synchronous Ref Lock — cegah klik berulang bahkan dalam hitungan milidetik
                if (paymentSubmitLockRef.current || isProcessingPayment) return;

                if (licenseInfo && !licenseInfo.allowed) {
                  sound.playScanError();
                  alert('Aplikasi terkunci. Silakan selesaikan perpanjangan lisensi terlebih dahulu.');
                  setPaymentPopupOpen(false);
                  return;
                }
                if (!cart || cart.length === 0 || total <= 0) {
                  sound.playScanError();
                  alert('Keranjang belanja kosong atau total tagihan Rp 0. Tidak dapat memproses transaksi.');
                  setPaymentPopupOpen(false);
                  return;
                }

                paymentSubmitLockRef.current = true;
                setIsProcessingPayment(true);
                setPaymentErrorMsg(null);

                try {
                  const retailCustomer = customers.find(c => (c.name || '').trim().toLowerCase() === 'retail');
                  const effectiveCustomer = selectedCustomer || retailCustomer;

                  // LAYER 2: Idempotency Key — pertahankan nomor invoice yang sama jika terjadi retry karena jaringan lambat
                  if (!pendingSaleIdRef.current) {
                    pendingSaleIdRef.current = 'INV-' + Date.now();
                  }
                  const saleId = pendingSaleIdRef.current;

                  const isTempo = paymentMethod === 'TEMPO';
                  const dpNum = isTempo ? (tempoType === 'ZERO_DP' ? 0 : (parseFloat(tempoDpStr) || 0)) : (tendered || total);
                  const effPaymentStatus = isTempo ? (dpNum >= total ? 'PAID' : (dpNum > 0 ? 'PARTIAL' : 'UNPAID')) : 'PAID';
                  const effPaidAmount = isTempo ? dpNum : total;
                  const effRemaining = isTempo ? Math.max(0, total - dpNum) : 0;

                  // Add to Global Sales
                  const sale: SalesTransaction = {
                    id: saleId,
                    date: new Date().toISOString(),
                    total: total,
                    subtotal: subtotal,
                    discount: overallDiscount > 0 ? overallDiscount : undefined,
                    shippingCost: shippingCost > 0 ? shippingCost : undefined,
                    tax: tax,
                    rounding: rounding,
                    paymentMethod: paymentMethod,
                    paymentStatus: effPaymentStatus,
                    paidAmount: effPaidAmount,
                    remainingAmount: effRemaining,
                    dueDate: isTempo ? tempoDueDate : undefined,
                    notes: (() => {
                      const parts: string[] = [];
                      if (orderNote.trim()) parts.push(orderNote.trim());
                      if (overallDiscount > 0) parts.push(`[DISCOUNT:${overallDiscount}]`);
                      if (shippingCost > 0) parts.push(`[SHIPPING:${shippingCost}]`);
                      if (selectedAccountId && effPaidAmount > 0 && paymentMethod !== 'KUPON') {
                        parts.push(`[ACC:${selectedAccountId}]`);
                      }
                      if (orderType === 'DRIVETHRU') {
                        if (selectedCustomer?.address) parts.push(`Alamat: ${selectedCustomer.address}`);
                        if (deliveryAddressDetail.trim()) parts.push(`Detail: ${deliveryAddressDetail.trim()}`);
                        if (deliveryNote.trim()) parts.push(`Catatan Delivery: ${deliveryNote.trim()}`);
                      }
                      if (isTempo && tempoNotes.trim()) parts.push(`Tempo: ${tempoNotes.trim()}`);
                      return parts.length > 0 ? parts.join(' | ') : undefined;
                    })(),
                    tendered: isTempo ? dpNum : tendered,
                    change: isTempo ? 0 : change,
                    customerId: effectiveCustomer?.id || undefined,
                    customerName: effectiveCustomer?.name || (orderType === 'TAKEAWAY' ? 'Grosir' : orderType === 'DRIVETHRU' ? 'Delivery' : 'Retail'),
                    employeeId: currentUser?.id,
                    employeeName: currentUser?.name,
                    items: cart.map(item => ({
                      productId: item.id,
                      variantId: item.variantId,
                      variantName: item.variantName,
                      name: item.name,
                      qty: item.qty,
                      price: item.price,
                      subtotal: Math.round(item.price * item.qty),
                      originalPrice: item.originalPrice != null ? item.originalPrice : item.price,
                      isCustomPrice: Boolean(item.isCustomPrice),
                      customPriceNote: item.customPriceNote || (item.isCustomPrice ? 'Harga Khusus' : ''),
                      tierType: item.tierType,
                      tierUnit: item.tierUnit,
                      tierMultiplier: item.tierMultiplier || 1,
                      unitCostAtTime: (() => {
                        const mp = storeProducts.find((p) => p.id === item.id);
                        return mp?.purchasePrice ? Number(mp.purchasePrice) : undefined;
                      })()
                    }))
                  };

                  const saveRes = await addSale(sale);
                  if (!saveRes.ok) {
                    sound.playScanError();
                    setPaymentErrorMsg(saveRes.error || 'Gagal menyimpan transaksi. Periksa koneksi lalu coba klik lagi.');
                    return;
                  }

                  // Sukses tersimpan (atau sudah terverifikasi masuk di server) -> reset idempotency key
                  pendingSaleIdRef.current = null;

                  // Catat adopsi rekomendasi AI Apriori bila ada item saran kasir yang ikut di-checkout
                  const checkedOutAiCount = new Set(
                    cart.filter(i => aiAdoptedProductIds.includes(i.id)).map(i => i.id)
                  ).size;
                  if (checkedOutAiCount > 0) {
                    trackAprioriAdoption({ checkedOutIncrement: checkedOutAiCount });
                  }
                  setAiAdoptedProductIds([]);
                  setDismissedSuggestionIds([]);

                  // Web Push "Uang Masuk" ke semua device yang mengaktifkan notifikasi
                  if (!saveRes.duplicate) {
                    sendSaleNotification(sale, selectedCustomer?.name, currentUser?.name);
                  }

                  // Tampilkan struk & buka dialog cetak
                  setReceipt({
                    sale,
                    options: {
                      storeName: appName,
                      customerName: selectedCustomer?.name,
                      orderType,
                      taxEnabled,
                      taxRate,
                    },
                  });

                  // Broadcast payment completion to customer CFD screen
                  emitCfdState({
                    paymentState: {
                      isOpen: false,
                      method: paymentMethod,
                      tendered: tendered,
                      change: change,
                      isCompleted: true,
                      completedAt: new Date().toISOString(),
                      receiptSaleId: sale.id,
                    }
                  });

                  setPaymentPopupOpen(false);
                  setCartSheetOpen(false);
                  setCart([]);
                  setTenderedStr('');
                  setShippingCostStr('');
                  setOverallDiscountStr('');
                  setOrderNote('');
                  setSelectedCustomer(null);
                  setDeliveryStep('catalog');
                  setDeliveryAddressDetail('');
                  setDeliveryNote('');
                  setOrderType('DINE_IN');
                  setSearchQuery('');
                } finally {
                  paymentSubmitLockRef.current = false;
                  setIsProcessingPayment(false);
                }
              }}
              style={{
                width: '100%', padding: '16px', fontSize: '18px',
                cursor: isProcessingPayment ? 'wait' : undefined,
                opacity: isProcessingPayment ? 0.78 : undefined
              }}
            >
              <div className="flex items-center gap-2" style={{ justifyContent: 'center', width: '100%' }}>
                {isProcessingPayment ? (
                  <>
                    <RefreshCw size={22} className="animate-spin" />
                    <span>MEMPROSES PEMBAYARAN...</span>
                  </>
                ) : (
                  <>
                    <Printer size={24} />
                    {paymentMethod === 'TEMPO' ? 'PROSES TEMPO & CETAK STRUK' : 'BAYAR & CETAK STRUK'}
                  </>
                )}
              </div>
            </button>
          </div>
        </div>
      )}
      
      {/* CUSTOMER SELECT POPUP */}
      {customerSelectPopupOpen && (
        <div className="modal-overlay" style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.5)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 }}>
          <div className="modal-content" style={{ backgroundColor: 'white', borderRadius: '12px', padding: '24px', width: '500px', boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
              <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 'bold' }}>
                {orderType === 'DRIVETHRU' ? 'Pilih Lokasi / Pelanggan Delivery' : 'Pilih Pelanggan Grosir / Partai'}
              </h3>
              <button
                onClick={() => {
                  setCustomerSelectPopupOpen(false);
                  if (orderType !== 'DRIVETHRU') {
                    setOrderType('DINE_IN');
                  }
                }}
                style={{ background: 'none', border: 'none', cursor: 'pointer' }}
              >
                <X size={20} color="#666" />
              </button>
            </div>
            
            <div style={{ maxHeight: '300px', overflowY: 'auto' }}>
              {customers.length === 0 ? (
                <div style={{ textAlign: 'center', color: '#888', padding: '20px' }}>Belum ada data pelanggan.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {customers.map(customer => (
                    <button 
                      key={customer.id} 
                      onClick={() => {
                        setSelectedCustomer(customer);
                        setCustomerSelectPopupOpen(false);
                      }}
                      style={{
                        padding: '12px',
                        border: '1px solid #e5e7eb',
                        borderRadius: '8px',
                        background: 'white',
                        textAlign: 'left',
                        cursor: 'pointer',
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center'
                      }}
                      onMouseOver={(e) => e.currentTarget.style.borderColor = 'var(--primary)'}
                      onMouseOut={(e) => e.currentTarget.style.borderColor = '#e5e7eb'}
                    >
                      <div>
                        <div style={{ fontWeight: 'bold', color: '#111' }}>{customer.name}</div>
                        <div style={{ fontSize: '12px', color: '#666', marginTop: '2px' }}>{customer.phone} - {customer.address}</div>
                      </div>
                      <div style={{ fontSize: '12px', color: 'var(--primary)', fontWeight: 'bold' }}>
                        {customer.orders.length} Order
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div style={{ marginTop: '20px', display: 'flex', gap: '12px' }}>
              <button type="button" onClick={() => { setCustomerSelectPopupOpen(false); setOrderType('DINE_IN'); }} style={{ flex: 1, padding: '12px', backgroundColor: '#f3f4f6', color: '#374151', border: 'none', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer' }}>
                Batal
              </button>
            </div>
          </div>
        </div>
      )}

      {/* WEIGHT MODAL POPUP */}
      {weightPopupOpen && weightProduct && (
        <div className="modal-overlay" style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999 }}>
          <div className="modal-content" style={{ backgroundColor: '#ffffff', borderRadius: '16px', padding: '20px', width: '340px', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 'bold', margin: 0, color: '#1f2937' }}>Input Jumlah</h3>
              <button onClick={() => setWeightPopupOpen(false)} style={{ background: '#f3f4f6', border: 'none', borderRadius: '50%', width: '28px', height: '28px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#6b7280' }}><X size={16} /></button>
            </div>
            
            <div style={{ display: 'flex', gap: '12px', marginBottom: '16px', backgroundColor: '#f9fafb', padding: '10px', borderRadius: '12px', border: '1px solid #f3f4f6' }}>
              <img src={getProductImage(weightProduct.img)} onError={handleProductImageError} style={{ width: '50px', height: '50px', objectFit: 'cover', borderRadius: '8px', boxShadow: '0 2px 4px rgba(0,0,0,0.05)' }} />
              <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                <div style={{ fontWeight: 'bold', fontSize: '14px', color: '#111827', lineHeight: '1.2', marginBottom: '4px' }}>{weightProduct.name}</div>
                <div style={{ color: 'var(--primary)', fontWeight: 'bold', fontSize: '13px' }}>{formatIDR(weightProduct.price)} <span style={{ fontSize: '11px', color: '#6b7280', fontWeight: 'normal' }}>/ {weightProduct.unit}</span></div>
              </div>
            </div>

            <form onSubmit={submitWeightPopup}>
              <div style={{ marginBottom: '16px' }}>
                <div style={{ position: 'relative' }}>
                  <input 
                    type="text" 
                    inputMode="decimal"
                    autoFocus
                    required
                    value={weightInput}
                    onChange={(e) => {
                      const val = e.target.value.replace(/[^0-9.]/g, '');
                      if (val.split('.').length <= 2) {
                        setWeightInput(val);
                      }
                    }}
                    placeholder="0"
                    style={{ width: '100%', padding: '12px 45px 12px 12px', fontSize: '22px', fontWeight: '800', textAlign: 'right', border: '2px solid #e5e7eb', borderRadius: '12px', outline: 'none', color: '#1f2937', transition: 'border-color 0.2s' }}
                    onFocus={(e) => e.target.style.borderColor = 'var(--primary)'}
                    onBlur={(e) => e.target.style.borderColor = '#e5e7eb'}
                  />
                  <span style={{ position: 'absolute', right: '16px', top: '50%', transform: 'translateY(-50%)', fontWeight: 'bold', color: '#9ca3af', fontSize: '14px' }}>{weightProduct.unit.toUpperCase()}</span>
                </div>
              </div>

              {/* TOUCHSCREEN NUMPAD FOR WEIGHT */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px', marginBottom: '16px' }}>
                {[1, 2, 3, 4, 5, 6, 7, 8, 9].map(num => (
                  <button key={num} type="button" onClick={() => setWeightInput(prev => prev.toString() + num)} style={{ padding: '10px', fontSize: '16px', fontWeight: 'bold', backgroundColor: '#f9fafb', color: '#374151', border: '1px solid #f3f4f6', borderRadius: '8px', cursor: 'pointer', transition: 'background 0.1s' }} onMouseDown={e => e.currentTarget.style.backgroundColor = '#e5e7eb'} onMouseUp={e => e.currentTarget.style.backgroundColor = '#f9fafb'}>
                    {num}
                  </button>
                ))}
                <button type="button" onClick={() => setWeightInput(prev => prev.toString().includes('.') ? prev : prev.toString() + '.')} style={{ padding: '10px', fontSize: '18px', fontWeight: 'bold', backgroundColor: '#f9fafb', color: '#374151', border: '1px solid #f3f4f6', borderRadius: '8px', cursor: 'pointer' }}>
                  .
                </button>
                <button type="button" onClick={() => setWeightInput(prev => prev.toString() + '0')} style={{ padding: '10px', fontSize: '16px', fontWeight: 'bold', backgroundColor: '#f9fafb', color: '#374151', border: '1px solid #f3f4f6', borderRadius: '8px', cursor: 'pointer' }}>
                  0
                </button>
                <button type="button" onClick={() => setWeightInput(prev => prev.toString().slice(0, -1))} style={{ padding: '10px', fontSize: '16px', fontWeight: 'bold', backgroundColor: '#fff1f2', color: '#e11d48', border: '1px solid #ffe4e6', borderRadius: '8px', cursor: 'pointer' }}>
                  ⌫
                </button>
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', padding: '0 4px' }}>
                <span style={{ fontSize: '13px', color: '#6b7280', fontWeight: '500' }}>Subtotal</span>
                <span style={{ fontSize: '18px', fontWeight: '900', color: '#111827' }}>
                  {formatIDR((Number(weightInput) || 0) * weightProduct.price)}
                </span>
              </div>

              <div style={{ display: 'flex', gap: '8px' }}>
                <button type="submit" style={{ flex: 1, padding: '12px', backgroundColor: 'var(--primary)', color: 'white', border: 'none', borderRadius: '10px', fontWeight: 'bold', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', fontSize: '14px', boxShadow: '0 4px 6px -1px rgba(218, 41, 28, 0.2)' }}>
                  <Plus size={16} /> Tambah
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* VARIANT PICKER POPUP */}
      {variantProduct && (
        <div className="modal-overlay" onClick={() => setVariantProduct(null)} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100050 }}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ backgroundColor: '#ffffff', borderRadius: '16px', padding: '20px', width: '420px', maxWidth: '94vw', maxHeight: '90vh', display: 'flex', flexDirection: 'column', boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <h3 style={{ fontSize: '16px', fontWeight: 'bold', margin: 0, color: '#1f2937' }}>Pilih Varian</h3>
              <button onClick={() => setVariantProduct(null)} aria-label="Tutup" style={{ background: '#f3f4f6', border: 'none', borderRadius: '50%', width: '28px', height: '28px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#6b7280' }}><X size={16} /></button>
            </div>
            <div style={{ display: 'flex', gap: '12px', marginBottom: '14px', backgroundColor: '#f9fafb', padding: '10px', borderRadius: '12px', border: '1px solid #f3f4f6' }}>
              <img src={getProductImage(variantProduct.img)} onError={handleProductImageError} style={{ width: '48px', height: '48px', objectFit: 'cover', borderRadius: '8px' }} />
              <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center' }}>
                <div style={{ fontWeight: 'bold', fontSize: '14px', color: '#111827', lineHeight: 1.2 }}>{variantProduct.name}</div>
                <div style={{ fontSize: '12px', color: '#6b7280', marginTop: '2px' }}>{variantProduct.variants.length} varian tersedia</div>
              </div>
            </div>
            <div style={{ overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {variantProduct.variants.map((v: any, vIdx: number) => {
                const out = v.availableStock <= 0;
                const inCart = cart.find(c => c.id === variantProduct.id && c.variantId === v.id)?.qty || 0;
                const vBarcode = v.barcode || (variantProduct.barcode ? `${variantProduct.barcode}-${vIdx + 1}` : '');
                return (
                  <button
                    key={v.id || vIdx}
                    type="button"
                    disabled={out}
                    onClick={() => handlePickVariant(v)}
                    style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', padding: '10px 14px', border: '1.5px solid #e5e7eb', borderRadius: '12px', background: out ? '#f9fafb' : 'white', cursor: out ? 'not-allowed' : 'pointer', opacity: out ? 0.55 : 1, textAlign: 'left', transition: 'border-color 0.15s, box-shadow 0.15s' }}
                    onMouseOver={(e) => { if (!out) { e.currentTarget.style.borderColor = 'var(--primary)'; e.currentTarget.style.boxShadow = '0 2px 8px rgba(218,41,28,0.12)'; } }}
                    onMouseOut={(e) => { e.currentTarget.style.borderColor = '#e5e7eb'; e.currentTarget.style.boxShadow = 'none'; }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                      <img
                        src={getProductImage(v.image || variantProduct.img)}
                        onError={handleProductImageError}
                        alt={v.name}
                        style={{ width: '42px', height: '42px', objectFit: 'cover', borderRadius: '8px', flexShrink: 0, border: '1px solid #e5e7eb' }}
                      />
                      <div>
                        <div style={{ fontWeight: 700, fontSize: '15px', color: '#111827', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                          <span>{v.name}</span>
                          {vBarcode && (
                            <span style={{
                              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
                              fontSize: '11px',
                              fontWeight: 700,
                              background: '#f5f3ff',
                              color: '#6d28d9',
                              padding: '1px 6px',
                              borderRadius: '4px',
                              border: '1px solid #ddd6fe',
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '3px'
                            }}>
                              <span>|||</span> {vBarcode}
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: '12px', marginTop: '2px', fontWeight: 600, color: out ? '#991b1b' : '#166534' }}>
                          {out ? 'Stok habis' : `Stok: ${v.availableStock} ${variantProduct.unit}`}
                          {inCart > 0 && <span style={{ color: '#6b7280', fontWeight: 500 }}> • di keranjang: {inCart}</span>}
                        </div>
                      </div>
                    </div>
                    <div style={{ fontWeight: 800, fontSize: '15px', color: 'var(--primary)', whiteSpace: 'nowrap' }}>{formatIDR(v.price)}</div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* MULTI-TIER & PACKAGING SELECTION MODAL (DUS, RENCENG/LUSIN, GROSIR, ECERAN) */}
      {tierModalProduct && (() => {
        const p = tierModalProduct.product;
        const q = tierModalProduct.customQty || 1;
        const retailUnit = p.unit || 'Pcs';
        const retailStock = p.availableStock;
        const retailP = p.price;

        const isTakeaway = orderType === 'TAKEAWAY';
        const wholesaleP = Number(p.wholesalePrice) || 0;
        const minWholesaleQtyVal = Number(p.minWholesaleQty) || 1;

        // Box: hanya valid jika kapasitasnya > 1
        const boxUnitLabel = getBoxUnitLabel(p, boxUnitsMap);
        const hasBox = Boolean(p.boxCapacity && p.boxCapacity > 1 && (p.boxPrice > 0 || p.boxBarcode));
        const boxCap = hasBox ? p.boxCapacity : 1;
        const boxP = hasBox ? (p.boxPrice && p.boxPrice > 0 ? p.boxPrice : (retailP * boxCap)) : 0;
        const boxStock = hasBox ? Math.floor(p.availableStock / boxCap) : 0;

        // Kemasan Menengah (Renceng / Lusin / Slop)
        const hasMid = Boolean(
          (p.midPrice && p.midPrice > 0 && p.midCapacity && p.midCapacity > 1) ||
          (p.midUnitName && p.midCapacity && p.midCapacity > 1 && (p.midPrice > 0 || p.midBarcode))
        );
        const midCap = hasMid && p.midCapacity && p.midCapacity > 0 ? p.midCapacity : 1;
        const midP = hasMid && p.midPrice && p.midPrice > 0 ? p.midPrice : (retailP * midCap);
        const midStock = hasMid ? Math.floor(p.availableStock / midCap) : 0;
        const midUnit = p.midUnitName || 'Kemasan Menengah';

        // Opsi grosir satuan terpisah jika produk memiliki harga grosir
        const hasWholesaleCard = !isTakeaway && wholesaleP > 0 && wholesaleP !== retailP;

        // Hitung jumlah kolom grid
        const activeCardsCount = (hasBox ? 1 : 0) + (hasMid ? 1 : 0) + (hasWholesaleCard ? 1 : 0) + 1;
        const modalWidth = activeCardsCount >= 4 ? '920px' : (activeCardsCount === 3 ? '760px' : '580px');

        return (
          <div className="modal-overlay" onClick={() => setTierModalProduct(null)} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(6px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 100050 }}>
            <div className="modal-content tier-modal" onClick={(e) => e.stopPropagation()} style={{ backgroundColor: '#ffffff', borderRadius: '20px', padding: '24px', width: modalWidth, maxWidth: '95vw', maxHeight: '92vh', display: 'flex', flexDirection: 'column', boxShadow: '0 25px 60px -15px rgba(0, 0, 0, 0.3)', border: '1px solid #e2e8f0', overflowY: 'auto' }}>
              
              {/* Header Modal */}
              <div className="tier-modal-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '16px', gap: '12px' }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                    <span style={{ background: '#eff6ff', color: '#1d4ed8', padding: '3px 10px', borderRadius: '6px', fontSize: '11px', fontWeight: 800 }}>
                      PILIH LEVEL KEMASAN & HARGA
                    </span>
                    <span style={{ fontSize: '12px', color: '#64748b' }}>
                      (Kuantitas: {q}x)
                    </span>
                    {isTakeaway && (
                      <span style={{ background: '#fef2f2', color: '#b91c1c', border: '1px solid #fecaca', padding: '2px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 800 }}>
                        Mode Aktif: GROSIR / PARTAI
                      </span>
                    )}
                  </div>
                  <h3 style={{ fontSize: '18px', fontWeight: 800, margin: '6px 0 2px 0', color: '#0f172a', lineHeight: 1.25 }}>
                    {p.name}
                  </h3>
                  <div style={{ fontSize: '12px', color: '#64748b', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    <span>Stok Fisik Tersedia: <strong style={{ color: p.availableStock <= 0 ? '#dc2626' : '#16a34a' }}>{p.availableStock} {retailUnit}</strong></span>
                    {hasBox && (
                      <>
                        <span>•</span>
                        <span>Setara <strong>{boxStock} {boxUnitLabel}</strong></span>
                      </>
                    )}
                  </div>
                </div>
                <button 
                  onClick={() => setTierModalProduct(null)} 
                  aria-label="Tutup" 
                  style={{ background: '#f1f5f9', border: 'none', borderRadius: '50%', width: '32px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: '#475569', transition: 'all 0.15s ease', flexShrink: 0 }}
                >
                  <X size={18} />
                </button>
              </div>

              {/* Grid Kartu Kemasan */}
              <div className="tier-modal-grid" style={{ '--tier-cols': activeCardsCount } as React.CSSProperties}>
                
                {/* 1. KEMASAN DUS / KARTON (Hanya jika boxCap > 1) */}
                {hasBox && (
                  <div 
                    className="tier-card tier-card-box"
                    onClick={() => {
                      if (boxStock <= 0) {
                        sound.playScanError();
                        alert(`Stok fisik tidak mencukupi untuk 1 ${boxUnitLabel}!`);
                        return;
                      }
                      addTierToCart(p, 'BOX', q);
                      setTierModalProduct(null);
                    }}
                    style={{
                      border: '2px solid #fbbf24',
                      background: 'linear-gradient(180deg, #fffdf5 0%, #fffbeb 100%)',
                      borderRadius: '16px',
                      padding: '16px 14px',
                      display: 'flex',
                      flexDirection: 'column',
                      cursor: boxStock > 0 ? 'pointer' : 'not-allowed',
                      opacity: boxStock > 0 ? 1 : 0.5,
                      position: 'relative',
                      transition: 'all 0.18s ease',
                      boxShadow: '0 4px 12px rgba(251, 191, 36, 0.12)'
                    }}
                    onMouseOver={(e) => { if (boxStock > 0) e.currentTarget.style.transform = 'translateY(-2px)'; }}
                    onMouseOut={(e) => { e.currentTarget.style.transform = 'none'; }}
                  >
                    <div className="tier-card-main">
                      <div className="tier-card-info">
                        <div className="tier-card-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', background: '#fef3c7', color: '#92400e', padding: '2px 8px', borderRadius: '6px', fontSize: '10.5px', fontWeight: 800, width: 'fit-content', marginBottom: '8px', whiteSpace: 'nowrap' }}>
                          <Package size={12} />
                          {boxUnitLabel.toUpperCase()}
                        </div>
                        <div className="tier-card-title" style={{ fontSize: '13px', fontWeight: 700, color: '#1e293b' }}>
                          Kemasan {boxUnitLabel}
                        </div>
                        <div className="tier-card-sub" style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                          Isi: <strong>{boxCap} {retailUnit}</strong>
                        </div>
                      </div>
                      
                      <div className="tier-card-pricing">
                        <div className="tier-card-price-label" style={{ fontSize: '10.5px', color: '#92400e', fontWeight: 700 }}>Harga Jual / {boxUnitLabel}:</div>
                        <div className="tier-card-price" style={{ fontSize: '16px', fontWeight: 900, color: '#b45309', whiteSpace: 'nowrap' }}>
                          {formatIDR(boxP)}
                        </div>
                        <div className="tier-card-meta" style={{ fontSize: '10px', color: '#78350f', marginTop: '1px' }}>
                          @{formatIDR(Math.round(boxP / boxCap))}/{retailUnit}
                          {retailP > boxP / boxCap && <strong style={{ color: '#16a34a' }}> • Hemat {formatIDR(Math.round(retailP - boxP / boxCap))}/{retailUnit}</strong>}
                        </div>
                        {Number(p.purchasePrice) > 0 && boxP / boxCap < Number(p.purchasePrice) && (
                          <div style={{ fontSize: '10px', color: '#b91c1c', fontWeight: 800, marginTop: '2px' }}>
                            ⚠ Di bawah modal ({formatIDR(Number(p.purchasePrice))}/{retailUnit}) — cek harga Dus
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="tier-card-footer" style={{ borderTop: '1px dashed #fde68a' }}>
                      <span className="tier-card-stock" style={{ fontSize: '11px', fontWeight: 700, color: boxStock > 0 ? '#16a34a' : '#dc2626' }}>
                        Tersedia: {boxStock} {boxUnitLabel}
                      </span>

                      <button
                        type="button"
                        className="tier-card-btn"
                        style={{
                          background: '#d97706',
                          color: 'white',
                          border: 'none',
                          borderRadius: '8px',
                          padding: '8px 10px',
                          fontWeight: 800,
                          fontSize: '12px',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '4px',
                          whiteSpace: 'nowrap'
                        }}
                      >
                        <Check size={14} /> Beli {boxUnitLabel}
                      </button>
                    </div>
                  </div>
                )}

                {/* 2. KEMASAN MENENGAH (RENCENG / LUSIN / SLOP) */}
                {hasMid && (
                  <div 
                    className="tier-card tier-card-mid"
                    onClick={() => {
                      if (midStock <= 0) {
                        sound.playScanError();
                        alert(`Stok fisik tidak mencukupi untuk 1 ${midUnit}!`);
                        return;
                      }
                      addTierToCart(p, 'MID', q);
                      setTierModalProduct(null);
                    }}
                    style={{
                      border: '2px solid #38bdf8',
                      background: 'linear-gradient(180deg, #f0f9ff 0%, #e0f2fe 100%)',
                      borderRadius: '16px',
                      padding: '16px 14px',
                      display: 'flex',
                      flexDirection: 'column',
                      cursor: midStock > 0 ? 'pointer' : 'not-allowed',
                      opacity: midStock > 0 ? 1 : 0.5,
                      position: 'relative',
                      transition: 'all 0.18s ease',
                      boxShadow: '0 4px 12px rgba(56, 189, 248, 0.12)'
                    }}
                    onMouseOver={(e) => { if (midStock > 0) e.currentTarget.style.transform = 'translateY(-2px)'; }}
                    onMouseOut={(e) => { e.currentTarget.style.transform = 'none'; }}
                  >
                    <div className="tier-card-main">
                      <div className="tier-card-info">
                        <div className="tier-card-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', background: '#bae6fd', color: '#0369a1', padding: '2px 8px', borderRadius: '6px', fontSize: '10.5px', fontWeight: 800, width: 'fit-content', marginBottom: '8px', whiteSpace: 'nowrap' }}>
                          <Layers size={12} />
                          {midUnit.toUpperCase()}
                        </div>
                        <div className="tier-card-title" style={{ fontSize: '13px', fontWeight: 700, color: '#1e293b' }}>
                          Kemasan Menengah
                        </div>
                        <div className="tier-card-sub" style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                          Isi: <strong>{midCap} {retailUnit}</strong>
                        </div>
                      </div>

                      <div className="tier-card-pricing">
                        <div className="tier-card-price-label" style={{ fontSize: '10.5px', color: '#0369a1', fontWeight: 700 }}>Harga Jual /{midUnit}:</div>
                        <div className="tier-card-price" style={{ fontSize: '16px', fontWeight: 900, color: '#0284c7', whiteSpace: 'nowrap' }}>
                          {formatIDR(midP)}
                        </div>
                        <div className="tier-card-meta" style={{ fontSize: '10px', color: '#075985', marginTop: '1px' }}>
                          @{formatIDR(Math.round(midP / midCap))}/{retailUnit}
                          {retailP > midP / midCap && <strong style={{ color: '#16a34a' }}> • Hemat {formatIDR(Math.round(retailP - midP / midCap))}/{retailUnit}</strong>}
                        </div>
                        {Number(p.purchasePrice) > 0 && midP / midCap < Number(p.purchasePrice) && (
                          <div style={{ fontSize: '10px', color: '#b91c1c', fontWeight: 800, marginTop: '2px' }}>
                            ⚠ Di bawah modal ({formatIDR(Number(p.purchasePrice))}/{retailUnit}) — cek harga {midUnit}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="tier-card-footer" style={{ borderTop: '1px dashed #bae6fd' }}>
                      <span className="tier-card-stock" style={{ fontSize: '11px', fontWeight: 700, color: midStock > 0 ? '#16a34a' : '#dc2626' }}>
                        Tersedia: {midStock} {midUnit}
                      </span>

                      <button
                        type="button"
                        className="tier-card-btn"
                        style={{
                          background: '#0284c7',
                          color: 'white',
                          border: 'none',
                          borderRadius: '8px',
                          padding: '8px 10px',
                          fontWeight: 800,
                          fontSize: '12px',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '4px',
                          whiteSpace: 'nowrap'
                        }}
                      >
                        <Check size={14} /> Beli {midUnit}
                      </button>
                    </div>
                  </div>
                )}

                {/* 3. OPSIONAL: GROSIR / PARTAI SATUAN (Jika kasir Reguler & produk memiliki harga grosir) */}
                {hasWholesaleCard && (
                  <div 
                    className="tier-card tier-card-wholesale"
                    onClick={() => {
                      if (retailStock <= 0) {
                        sound.playScanError();
                        alert('Stok fisik produk habis!');
                        return;
                      }
                      addTierToCart(p, 'WHOLESALE', Math.max(q, minWholesaleQtyVal));
                      setTierModalProduct(null);
                    }}
                    style={{
                      border: '2px solid #60a5fa',
                      background: 'linear-gradient(180deg, #f0f7ff 0%, #e0edff 100%)',
                      borderRadius: '16px',
                      padding: '16px 14px',
                      display: 'flex',
                      flexDirection: 'column',
                      cursor: retailStock > 0 ? 'pointer' : 'not-allowed',
                      opacity: retailStock > 0 ? 1 : 0.5,
                      position: 'relative',
                      transition: 'all 0.18s ease',
                      boxShadow: '0 4px 12px rgba(96, 165, 250, 0.15)'
                    }}
                    onMouseOver={(e) => { if (retailStock > 0) e.currentTarget.style.transform = 'translateY(-2px)'; }}
                    onMouseOut={(e) => { e.currentTarget.style.transform = 'none'; }}
                  >
                    <div className="tier-card-main">
                      <div className="tier-card-info">
                        <div className="tier-card-badge" style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', background: '#dbeafe', color: '#1d4ed8', padding: '2px 8px', borderRadius: '6px', fontSize: '10.5px', fontWeight: 800, width: 'fit-content', marginBottom: '8px', whiteSpace: 'nowrap' }}>
                          <Tag size={12} />
                          GROSIR / PARTAI
                        </div>
                        <div className="tier-card-title" style={{ fontSize: '13px', fontWeight: 700, color: '#1e293b' }}>
                          Satuan Grosir
                        </div>
                        <div className="tier-card-sub" style={{ fontSize: '11px', color: '#1d4ed8', marginTop: '2px', fontWeight: 600 }}>
                          Min: <strong>{minWholesaleQtyVal} {retailUnit}</strong>
                        </div>
                      </div>

                      <div className="tier-card-pricing">
                        <div className="tier-card-price-label" style={{ fontSize: '10.5px', color: '#1d4ed8', fontWeight: 700 }}>Harga Jual / Grosir:</div>
                        <div className="tier-card-price" style={{ fontSize: '16px', fontWeight: 900, color: '#1d4ed8', whiteSpace: 'nowrap' }}>
                          {formatIDR(wholesaleP)}
                        </div>
                        <div className="tier-card-meta" style={{ fontSize: '10px', color: '#16a34a', marginTop: '1px', fontWeight: 700 }}>
                          Hemat {formatIDR(retailP - wholesaleP)}/{retailUnit}
                        </div>
                      </div>
                    </div>

                    <div className="tier-card-footer" style={{ borderTop: '1px dashed #bfdbfe' }}>
                      <span className="tier-card-stock" style={{ fontSize: '11px', fontWeight: 700, color: retailStock > 0 ? '#16a34a' : '#dc2626' }}>
                        Tersedia: {retailStock} {retailUnit}
                      </span>

                      <button
                        type="button"
                        className="tier-card-btn"
                        style={{
                          background: '#2563eb',
                          color: 'white',
                          border: 'none',
                          borderRadius: '8px',
                          padding: '8px 10px',
                          fontWeight: 800,
                          fontSize: '12px',
                          cursor: 'pointer',
                          display: 'inline-flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '4px',
                          whiteSpace: 'nowrap'
                        }}
                      >
                        <Check size={14} /> Beli Grosir (≥{minWholesaleQtyVal})
                      </button>
                    </div>
                  </div>
                )}

                {/* 4. KEMASAN SATUAN (ECERAN ATAU GROSIR SESUAI MODE KASIR) */}
                <div 
                  className="tier-card tier-card-retail"
                  onClick={() => {
                    if (retailStock <= 0) {
                      sound.playScanError();
                      alert('Stok fisik produk habis!');
                      return;
                    }
                    if (isTakeaway && wholesaleP > 0) {
                      addTierToCart(p, 'WHOLESALE', q);
                    } else {
                      addTierToCart(p, 'RETAIL', q);
                    }
                    setTierModalProduct(null);
                  }}
                  style={{
                    border: isTakeaway ? '2px solid #ef4444' : '2px solid #cbd5e1',
                    background: isTakeaway ? 'linear-gradient(180deg, #fff7f7 0%, #fee2e2 100%)' : 'linear-gradient(180deg, #ffffff 0%, #f8fafc 100%)',
                    borderRadius: '16px',
                    padding: '16px 14px',
                    display: 'flex',
                    flexDirection: 'column',
                    cursor: retailStock > 0 ? 'pointer' : 'not-allowed',
                    opacity: retailStock > 0 ? 1 : 0.5,
                    position: 'relative',
                    transition: 'all 0.18s ease',
                    boxShadow: '0 4px 12px rgba(0, 0, 0, 0.05)'
                  }}
                  onMouseOver={(e) => { if (retailStock > 0) e.currentTarget.style.transform = 'translateY(-2px)'; }}
                  onMouseOut={(e) => { e.currentTarget.style.transform = 'none'; }}
                >
                  <div className="tier-card-main">
                    <div className="tier-card-info">
                      <div className="tier-card-badge" style={{ 
                        display: 'inline-flex', 
                        alignItems: 'center', 
                        gap: '5px', 
                        background: isTakeaway ? '#fee2e2' : '#f1f5f9', 
                        color: isTakeaway ? '#b91c1c' : '#475569', 
                        padding: '2px 8px', 
                        borderRadius: '6px', 
                        fontSize: '10.5px', 
                        fontWeight: 800, 
                        width: 'fit-content', 
                        marginBottom: '8px',
                        whiteSpace: 'nowrap'
                      }}>
                        <ShoppingBag size={12} />
                        {isTakeaway ? 'GROSIR / PARTAI' : 'ECERAN'}
                      </div>
                      <div className="tier-card-title" style={{ fontSize: '13px', fontWeight: 700, color: '#1e293b' }}>
                        {isTakeaway ? 'Satuan Grosir / Partai' : 'Satuan Ecer / Loose'}
                      </div>
                      <div className="tier-card-sub" style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                        Isi: <strong>1 {retailUnit}</strong>
                      </div>
                    </div>

                    <div className="tier-card-pricing">
                      <div className="tier-card-price-label" style={{ fontSize: '10.5px', color: isTakeaway ? '#b91c1c' : '#475569', fontWeight: 700 }}>
                        {isTakeaway ? 'Harga Grosir Aktif:' : 'Harga Jual / Ecer:'}
                      </div>
                      <div className="tier-card-price" style={{ fontSize: '16px', fontWeight: 900, color: isTakeaway ? '#b91c1c' : '#0f172a', whiteSpace: 'nowrap' }}>
                        {formatIDR(isTakeaway && wholesaleP > 0 ? wholesaleP : retailP)}
                      </div>
                      <div className="tier-card-meta" style={{ fontSize: '10px', color: '#64748b', marginTop: '1px' }}>
                        {isTakeaway ? 'Otomatis mode grosir aktif' : 'Satuan eceran standar'}
                      </div>
                    </div>
                  </div>

                  <div className="tier-card-footer" style={{ borderTop: isTakeaway ? '1px dashed #fca5a5' : '1px dashed #e2e8f0' }}>
                    <span className="tier-card-stock" style={{ fontSize: '11px', fontWeight: 700, color: retailStock > 0 ? '#16a34a' : '#dc2626' }}>
                      Tersedia: {retailStock} {retailUnit}
                    </span>

                    <button
                      type="button"
                      className="tier-card-btn"
                      style={{
                        background: isTakeaway ? '#dc2626' : '#475569',
                        color: 'white',
                        border: 'none',
                        borderRadius: '8px',
                        padding: '8px 10px',
                        fontWeight: 800,
                        fontSize: '12px',
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '4px',
                        whiteSpace: 'nowrap'
                      }}
                    >
                      <Check size={14} /> {isTakeaway ? 'Beli Satuan Grosir' : 'Beli Eceran'}
                    </button>
                  </div>
                </div>

              </div>

              {/* Barcode Info Footer */}
              <div className="tier-modal-tips" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11.5px', color: '#64748b', background: '#f8fafc', padding: '10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0', flexWrap: 'wrap', gap: '8px' }}>
                <div>
                  💡 <em>Tips: Scan langsung barcode kemasan Dus atau Eceran untuk input cepat tanpa dialog ini.</em>
                </div>
                {p.boxBarcode && hasBox && (
                  <div style={{ fontFamily: 'monospace', fontWeight: 700, color: '#b45309' }}>
                    Dus: {p.boxBarcode}
                  </div>
                )}
              </div>

            </div>
          </div>
        );
      })()}
      {/* HOLD ORDERS LIST PANEL */}
      {holdListOpen && (
        <div className="modal-overlay" style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.55)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'flex-start', justifyContent: 'flex-end', zIndex: 9999, padding: '0' }}>
          <div className="r-drawer" style={{ backgroundColor: 'white', height: '100%', width: '420px', boxShadow: '-10px 0 40px rgba(0,0,0,0.15)', display: 'flex', flexDirection: 'column' }}>
            {/* Header */}
            <div style={{ padding: '20px 24px', borderBottom: '1px solid #e5e7eb', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: 'linear-gradient(135deg, #1a1a2e 0%, #16213e 100%)' }}>
              <div>
                <h3 style={{ margin: 0, color: 'white', fontSize: '18px', fontWeight: 'bold' }}>🎫 Active Tickets (HOLD)</h3>
                <p style={{ margin: '4px 0 0', color: '#94a3b8', fontSize: '13px' }}>{heldOrders.length} pesanan sedang ditunda</p>
              </div>
              <button onClick={() => setHoldListOpen(false)} style={{ background: 'rgba(255,255,255,0.1)', border: 'none', borderRadius: '50%', width: '36px', height: '36px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', color: 'white' }}>
                <X size={18} />
              </button>
            </div>

            {/* Body */}
            <div style={{ flex: 1, overflowY: 'auto', padding: '16px' }}>
              {heldOrders.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '60px 20px', color: '#9ca3af' }}>
                  <PauseCircle size={48} style={{ marginBottom: '12px', opacity: 0.4 }} />
                  <p style={{ fontSize: '16px', fontWeight: 'bold', margin: '0 0 4px' }}>Belum ada pesanan ditahan</p>
                  <p style={{ fontSize: '13px', margin: 0 }}>Klik tombol Hold [F5] untuk menunda pesanan</p>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  {heldOrders.map((held) => (
                    <div
                      key={held.holdId}
                      style={{ border: '1px solid #e5e7eb', borderRadius: '12px', overflow: 'hidden', boxShadow: '0 1px 3px rgba(0,0,0,0.06)' }}
                    >
                      {/* Hold card header */}
                      <div style={{ padding: '12px 16px', background: '#f9fafb', display: 'flex', justifyContent: 'space-between', alignItems: 'center', borderBottom: '1px solid #f3f4f6' }}>
                        <div>
                          <span style={{ fontWeight: 'bold', fontSize: '15px', color: '#111' }}>Pesanan #{held.orderNumber}</span>
                          <span style={{ marginLeft: '8px', fontSize: '11px', backgroundColor: held.orderType === 'TAKEAWAY' ? '#fef3c7' : '#dbeafe', color: held.orderType === 'TAKEAWAY' ? '#92400e' : '#1e40af', padding: '2px 8px', borderRadius: '999px', fontWeight: 'bold' }}>
                            {held.orderType === 'TAKEAWAY' ? 'GROSIR' : 'REGULER'}
                          </span>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <div style={{ fontSize: '12px', color: '#6b7280' }}>Ditahan pukul</div>
                          <div style={{ fontSize: '13px', fontWeight: 'bold', color: '#374151' }}>{formatTime(held.savedAt)}</div>
                        </div>
                      </div>

                      {/* Items preview */}
                      <div style={{ padding: '10px 16px' }}>
                        {held.selectedCustomer && (
                          <div style={{ fontSize: '12px', color: 'var(--primary)', fontWeight: 'bold', marginBottom: '6px' }}>
                            👤 {held.selectedCustomer.name}
                          </div>
                        )}
                        {held.cart.slice(0, 3).map((item: any) => (
                          <div key={item.cartId} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#374151', padding: '2px 0' }}>
                            <span>{item.name} <span style={{ color: '#9ca3af' }}>x{item.qty}</span></span>
                            <span style={{ fontWeight: 'bold' }}>{formatIDR(Math.round(item.price * item.qty))}</span>
                          </div>
                        ))}
                        {held.cart.length > 3 && (
                          <div style={{ fontSize: '12px', color: '#9ca3af', marginTop: '4px' }}>+{held.cart.length - 3} item lainnya...</div>
                        )}
                        <div style={{ borderTop: '1px solid #f3f4f6', marginTop: '8px', paddingTop: '8px', display: 'flex', justifyContent: 'space-between', fontWeight: 'bold', fontSize: '14px' }}>
                          <span style={{ color: '#374151' }}>{held.cart.length} Item • Total</span>
                          <span style={{ color: 'var(--primary)' }}>{formatIDR(held.cart.reduce((s: number, i: any) => s + Math.round(i.price * i.qty), 0))}</span>
                        </div>
                      </div>

                      {/* Actions */}
                      <div style={{ padding: '10px 16px', borderTop: '1px solid #f3f4f6', display: 'flex', gap: '8px' }}>
                        <button
                          onClick={() => handleRestoreHold(held)}
                          style={{ flex: 1, padding: '8px', backgroundColor: 'var(--primary)', color: 'white', border: 'none', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer', fontSize: '13px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
                        >
                          <ShoppingCart size={14} /> Lanjutkan Pesanan
                        </button>
                        <button
                          onClick={() => {
                            if(window.confirm('Hapus pesanan ini?')) {
                              // Release reservation for all items in this hold
                              held.cart.forEach((item: any) => {
                                releaseReservedStock(item.id, item.qty, item.variantId);
                              });
                              removeHeldOrder(held.holdId);
                            }
                          }}
                          style={{ padding: '8px 12px', backgroundColor: '#fff1f2', color: '#e11d48', border: '1px solid #fecdd3', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer', fontSize: '13px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Footer */}
            <div style={{ padding: '16px 24px', borderTop: '1px solid #e5e7eb' }}>
              <button
                onClick={() => setHoldListOpen(false)}
                style={{ width: '100%', padding: '12px', backgroundColor: '#f3f4f6', color: '#374151', border: 'none', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer', fontSize: '14px' }}
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL UBAH HARGA MANUAL / SPECIAL PRICE */}
      {customPriceModalOpen && editingCartItem && (
        <div 
          className="modal-overlay" 
          onClick={() => setCustomPriceModalOpen(false)}
          style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}
        >
          <div 
            className="modal-content" 
            onClick={(e) => e.stopPropagation()}
            style={{ width: '100%', maxWidth: '420px', background: 'white', borderRadius: '16px', overflow: 'hidden', boxShadow: '0 20px 25px -5px rgba(0,0,0,0.2)' }}
          >
            <div style={{ padding: '16px 20px', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <div style={{ width: '32px', height: '32px', borderRadius: '8px', background: '#fef3c7', color: '#b45309', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Tag size={18} />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '15px', fontWeight: 800, color: '#0f172a' }}>Ubah Harga Khusus (Manual)</h3>
                  <p style={{ margin: 0, fontSize: '11.5px', color: '#64748b' }}>Atur harga satuan khusus untuk pelanggan</p>
                </div>
              </div>
              <button 
                type="button" 
                onClick={() => setCustomPriceModalOpen(false)}
                style={{ border: 'none', background: 'transparent', cursor: 'pointer', color: '#64748b', padding: '4px' }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {/* Product Info Summary */}
              <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                <div style={{ fontWeight: 800, fontSize: '13.5px', color: '#0f172a' }}>{editingCartItem.name}</div>
                {editingCartItem.variantName && (
                  <div style={{ fontSize: '11px', color: '#5b21b6', fontWeight: 700, marginTop: '2px' }}>
                    Varian: {editingCartItem.variantName}
                  </div>
                )}
                <div style={{ display: 'flex', gap: '16px', marginTop: '8px', fontSize: '12px', color: '#64748b' }}>
                  <div>Harga Normal: <strong style={{ color: '#0f172a' }}>{formatIDR(editingCartItem.originalPrice || editingCartItem.price)}</strong></div>
                  {editingCartItem.wholesalePrice > 0 && (
                    <div>Harga Grosir: <strong style={{ color: '#0284c7' }}>{formatIDR(editingCartItem.wholesalePrice)}</strong></div>
                  )}
                </div>
              </div>

              {/* Opsi Penerapan jika Kuantitas > 1 */}
              {editingCartItem.qty > 1 && (
                <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px' }}>
                  <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#334155', marginBottom: '8px' }}>
                    Terapkan Harga Khusus ke:
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                    <button
                      type="button"
                      onClick={() => setCustomPriceApplyQty('all')}
                      style={{
                        padding: '8px 10px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer', textAlign: 'center',
                        border: customPriceApplyQty === 'all' ? '2px solid #2563eb' : '1px solid #cbd5e1',
                        background: customPriceApplyQty === 'all' ? '#eff6ff' : 'white',
                        color: customPriceApplyQty === 'all' ? '#1d4ed8' : '#475569',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      Semua ({editingCartItem.qty} {editingCartItem.unit || 'Pcs'})
                    </button>
                    <button
                      type="button"
                      onClick={() => setCustomPriceApplyQty('split')}
                      style={{
                        padding: '8px 10px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer', textAlign: 'center',
                        border: customPriceApplyQty === 'split' ? '2px solid #2563eb' : '1px solid #cbd5e1',
                        background: customPriceApplyQty === 'split' ? '#eff6ff' : 'white',
                        color: customPriceApplyQty === 'split' ? '#1d4ed8' : '#475569',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      Hanya 1 {editingCartItem.unit || 'Pcs'} (Pisahkan)
                    </button>
                  </div>
                  {customPriceApplyQty === 'split' && (
                    <div style={{ fontSize: '11px', color: '#0369a1', marginTop: '8px', background: '#e0f2fe', padding: '6px 10px', borderRadius: '6px', lineHeight: 1.4 }}>
                      💡 <strong>1 {editingCartItem.unit || 'Pcs'}</strong> diberi harga khusus, dan sisa <strong>{Math.round((editingCartItem.qty - 1) * 1000) / 1000} {editingCartItem.unit || 'Pcs'}</strong> otomatis dipisah menjadi baris tersendiri dengan harga normal.
                    </div>
                  )}
                </div>
              )}

              {/* Price Input */}
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  Harga Khusus Baru (per {editingCartItem.unit || 'item'}):
                </label>
                <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                  <span style={{ position: 'absolute', left: '12px', fontWeight: 800, color: '#64748b', fontSize: '14px' }}>Rp</span>
                  <input 
                    type="text" 
                    inputMode="numeric"
                    autoFocus
                    value={customPriceInput ? Number(customPriceInput.replace(/\D/g, '')).toLocaleString('id-ID') : ''}
                    onChange={(e) => {
                      const raw = e.target.value.replace(/\D/g, '');
                      setCustomPriceInput(raw);
                    }}
                    placeholder="Contoh: 35000"
                    style={{
                      width: '100%',
                      padding: '10px 12px 10px 40px',
                      fontSize: '16px',
                      fontWeight: 800,
                      color: '#0f172a',
                      border: '2px solid #cbd5e1',
                      borderRadius: '8px',
                      outline: 'none',
                      transition: 'border-color 0.2s'
                    }}
                    onFocus={(e) => e.target.style.borderColor = 'var(--primary)'}
                    onBlur={(e) => e.target.style.borderColor = '#cbd5e1'}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSaveCustomPrice();
                    }}
                  />
                </div>
              </div>

              {/* Note / Reason Input */}
              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 700, color: '#334155', marginBottom: '6px' }}>
                  Keterangan / Alasan (Dicetak di struk & laporan):
                </label>
                <input 
                  type="text" 
                  value={customPriceNoteInput}
                  onChange={(e) => setCustomPriceNoteInput(e.target.value)}
                  placeholder="Misal: Diskon Langganan, Harga Teman, Promo Khusus"
                  style={{
                    width: '100%',
                    padding: '8px 12px',
                    fontSize: '12.5px',
                    border: '1px solid #cbd5e1',
                    borderRadius: '8px',
                    outline: 'none'
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSaveCustomPrice();
                  }}
                />
              </div>

              {/* Quick Preset Buttons */}
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {editingCartItem.wholesalePrice > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setCustomPriceInput(String(editingCartItem.wholesalePrice));
                      setCustomPriceNoteInput('Pakai Harga Grosir');
                    }}
                    style={{ fontSize: '11px', padding: '4px 8px', borderRadius: '6px', border: '1px solid #bae6fd', background: '#f0f9ff', color: '#0369a1', cursor: 'pointer', fontWeight: 600 }}
                  >
                    Gunakan Grosir ({formatIDR(editingCartItem.wholesalePrice)})
                  </button>
                )}
                {editingCartItem.originalPrice && (
                  <button
                    type="button"
                    onClick={() => {
                      const disc = Math.round(editingCartItem.originalPrice * 0.9);
                      setCustomPriceInput(String(disc));
                      setCustomPriceNoteInput('Diskon Khusus 10%');
                    }}
                    style={{ fontSize: '11px', padding: '4px 8px', borderRadius: '6px', border: '1px solid #e2e8f0', background: '#f8fafc', color: '#475569', cursor: 'pointer', fontWeight: 600 }}
                  >
                    Diskon 10% ({formatIDR(Math.round(editingCartItem.originalPrice * 0.9))})
                  </button>
                )}
              </div>
            </div>

            {/* Modal Actions */}
            <div style={{ padding: '14px 20px', background: '#f8fafc', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              {editingCartItem.isCustomPrice ? (
                <button
                  type="button"
                  onClick={handleResetCustomPrice}
                  style={{ border: 'none', background: 'transparent', color: '#dc2626', fontSize: '12px', fontWeight: 700, cursor: 'pointer', padding: '6px 8px' }}
                >
                  Reset Harga Normal
                </button>
              ) : <div />}

              <div style={{ display: 'flex', gap: '8px' }}>
                <button
                  type="button"
                  onClick={() => setCustomPriceModalOpen(false)}
                  style={{ border: '1px solid #cbd5e1', background: 'white', color: '#475569', borderRadius: '8px', padding: '8px 14px', fontSize: '12.5px', fontWeight: 700, cursor: 'pointer' }}
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleSaveCustomPrice}
                  style={{ border: 'none', background: 'var(--primary)', color: 'white', borderRadius: '8px', padding: '8px 16px', fontSize: '12.5px', fontWeight: 700, cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}
                >
                  <Check size={16} /> Terapkan Harga
                </button>
              </div>
            </div>
          </div>
        </div>
      )}



      {/* CAMERA SCANNER MODAL (Barcode + Deteksi Visual AI) */}
      {cameraScannerOpen && (
        <Suspense fallback={null}>
        <BarcodeScannerCamera 
          enableVisionMode={true}
          products={PRODUCTS}
          onVisionSelect={(productId) => {
            const matched = PRODUCTS.find(p => String(p.id) === String(productId));
            if (!matched) return null;
            if (matched.variants && matched.variants.length > 0) {
              setPendingVariantQty(1);
              setVariantProduct(matched);
              sound.playScanSuccess();
              return `${matched.name} (Pilih varian)`;
            }
            if (matched.availableStock <= 0) {
              sound.playScanError();
              return null;
            }
            if (checkHasPackagingTier(matched)) {
              setTierModalProduct({ product: matched, customQty: 1 });
              sound.playScanSuccess();
              return `${matched.name} (Pilih kemasan / harga)`;
            }
            proceedAdd(matched, 1);
            sound.playScanSuccess();
            return rackState.assignments[matched.id] ? `${matched.name} [📍 ${rackState.assignments[matched.id]}]` : matched.name;
          }}
          onScan={(decodedText) => {
            const raw = decodedText.trim();
            if (!raw) return null;

            let multiplier = 1;
            let code = raw;
            const match = raw.match(/^(\d+(?:\.\d+)?)\s*[*xX]\s*(.+)$/);
            if (match) {
              multiplier = Math.max(0.001, parseFloat(match[1]) || 1);
              code = match[2].trim();
            }

            const q = code.toLowerCase();
            const exactMatch = PRODUCTS.find(p => 
              (p.barcode && p.barcode.toLowerCase() === q) || 
              (p.boxBarcode && p.boxBarcode.toLowerCase() === q) ||
              (p.midBarcode && p.midBarcode.toLowerCase() === q) ||
              (p.retailBarcode && p.retailBarcode.toLowerCase() === q) ||
              (p.sku && p.sku.toLowerCase() === q) || 
              p.id.toLowerCase() === q
            );

            if (exactMatch) {
              if (exactMatch.variants && exactMatch.variants.length > 0) {
                setPendingVariantQty(multiplier);
                setVariantProduct(exactMatch);
                sound.playScanSuccess();
                return `${exactMatch.name} (Pilih varian)`;
              }
              if (exactMatch.availableStock <= 0) {
                sound.playScanError();
                return null;
              }
              if (checkHasPackagingTier(exactMatch)) {
                setTierModalProduct({ product: exactMatch, customQty: multiplier });
                sound.playScanSuccess();
                return `${exactMatch.name} (Pilih kemasan / harga)`;
              }
              proceedAdd(exactMatch, multiplier);
              sound.playScanSuccess();
              return `${multiplier > 1 ? `${multiplier}x ` : ''}${exactMatch.name}${rackState.assignments[exactMatch.id] ? ` [📍 ${rackState.assignments[exactMatch.id]}]` : ''}`;
            } else {
              sound.playScanError();
              setTimeout(() => {
                setCameraScannerOpen(false);
                setQuickRegBarcode(code);
                setQuickRegQty(multiplier);
                setQuickRegModalOpen(true);
              }, 400);
              return null;
            }
          }} 
          onClose={() => setCameraScannerOpen(false)} 
        />
        </Suspense>
      )}

      {/* FLOATING CASHIER PRINTER NOTIFICATION BANNER */}
      {cashierPrinterNotice && (
        <div 
          style={{
            position: 'fixed',
            top: '64px',
            right: '24px',
            zIndex: 99999,
            maxWidth: '420px',
            display: 'flex',
            alignItems: 'flex-start',
            gap: '12px',
            padding: '12px 16px',
            borderRadius: '10px',
            boxShadow: '0 12px 28px -4px rgba(0,0,0,0.18), 0 6px 12px -4px rgba(0,0,0,0.12)',
            backgroundColor: cashierPrinterNotice.type === 'error' ? '#fef2f2' : (cashierPrinterNotice.type === 'success' ? '#f0fdf4' : '#fffbeb'),
            border: `1.5px solid ${cashierPrinterNotice.type === 'error' ? '#fca5a5' : (cashierPrinterNotice.type === 'success' ? '#86efac' : '#fde68a')}`,
            color: cashierPrinterNotice.type === 'error' ? '#991b1b' : (cashierPrinterNotice.type === 'success' ? '#166534' : '#92400e')
          }}
        >
          {cashierPrinterNotice.type === 'error' ? (
            <AlertCircle size={22} className="text-red-600 flex-shrink-0 mt-0.5 animate-pulse" />
          ) : (
            <CheckCircle2 size={22} className="text-emerald-600 flex-shrink-0 mt-0.5" />
          )}
          <div style={{ flex: 1, fontSize: '13px', lineHeight: 1.45 }}>
            <div style={{ fontWeight: 'bold', fontSize: '13.5px', marginBottom: '2px' }}>
              {cashierPrinterNotice.type === 'error' ? '⚠️ Pemberitahuan Kasir: Printer Terputus' : '✅ Pemberitahuan Kasir: Printer Terhubung'}
            </div>
            <div>{cashierPrinterNotice.message}</div>
            {cashierPrinterNotice.type === 'error' && (
              <div style={{ marginTop: '8px', display: 'flex', gap: '8px', alignItems: 'center' }}>
                <button
                  type="button"
                  onClick={() => {
                    reconnectSavedDevice(false);
                  }}
                  style={{
                    backgroundColor: '#dc2626',
                    color: 'white',
                    border: 'none',
                    padding: '4px 12px',
                    borderRadius: '5px',
                    fontSize: '12px',
                    fontWeight: 'bold',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px'
                  }}
                >
                  <RefreshCw size={12} /> Sambungkan Sekarang
                </button>
                <Link
                  to="/backoffice/printer-settings"
                  onClick={() => setCashierPrinterNotice(null)}
                  style={{
                    fontSize: '12px',
                    color: '#4b5563',
                    textDecoration: 'underline',
                    fontWeight: 600
                  }}
                >
                  Buka Pengaturan
                </Link>
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              setCashierPrinterNotice(null);
              clearDisconnectAlert();
            }}
            style={{
              background: 'none',
              border: 'none',
              cursor: 'pointer',
              color: '#6b7280',
              padding: '2px',
              display: 'flex',
              alignItems: 'center'
            }}
            aria-label="Tutup notifikasi"
          >
            <X size={16} />
          </button>
        </div>
      )}

      {/* FORMULIR TAMBAH STOK LENGKAP SAAT SCAN TIDAK DITEMUKAN (SESUAI BACKOFFICE) */}
      <UnregisteredProductModal
        isOpen={quickRegModalOpen}
        initialBarcode={quickRegBarcode}
        initialQty={quickRegQty}
        appName={appName}
        onClose={() => setQuickRegModalOpen(false)}
        onSuccess={handleSuccessQuickRegister}
      />

      {/* MODAL RESTOCK CEPAT VIA SCANNER KEMASAN (DUS/SLOP/PCS) */}
      <QuickRestockModal
        isOpen={restockModalOpen}
        onClose={() => setRestockModalOpen(false)}
        onOpenQuickRegister={(barcode) => {
          setQuickRegBarcode(barcode);
          setQuickRegQty(1);
          setQuickRegModalOpen(true);
        }}
      />

      {/* MODAL PENGHUBUNG LAYAR PELANGGAN (CFD) */}
      <CfdLauncherModal
        isOpen={cfdModalOpen}
        onClose={() => setCfdModalOpen(false)}
      />

      {/* MODAL PICKER CETAK LABEL BARCODE (POINT 8) */}
      {labelPickerOpen && (
        <div
          className="modal-overlay"
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(15, 23, 42, 0.55)',
            backdropFilter: 'blur(4px)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 10000,
            padding: '16px',
            animation: 'fadeIn 0.2s ease-out',
          }}
          onClick={() => setLabelPickerOpen(false)}
        >
          <div
            className="modal-content label-picker-modal"
            onClick={(e) => e.stopPropagation()}
            style={{
              backgroundColor: 'white',
              borderRadius: '20px',
              padding: '24px',
              width: '100%',
              maxWidth: '520px',
              maxHeight: '85vh',
              display: 'flex',
              flexDirection: 'column',
              boxShadow: '0 20px 50px rgba(0,0,0,0.3)',
            }}
          >
            <div className="label-picker-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '14px', gap: '12px' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <h3 style={{ margin: 0, fontSize: '18px', fontWeight: 800, color: '#111827', display: 'flex', alignItems: 'center', gap: '8px', lineHeight: 1.25 }}>
                  <Tag size={19} color="var(--primary, #dc2626)" style={{ flexShrink: 0 }} />
                  <span>Cetak Label &amp; Barcode Produk</span>
                </h3>
                <div style={{ fontSize: '12px', color: '#6b7280', marginTop: '3px', lineHeight: 1.35 }}>
                  Pilih produk satuan atau cetak masal keseluruhan katalog
                </div>
              </div>
              <button
                type="button"
                aria-label="Tutup"
                onClick={() => {
                  setLabelPickerOpen(false);
                  setSelectedLabelProductIds([]);
                }}
                style={{ width: '32px', height: '32px', borderRadius: '50%', background: '#f3f4f6', border: 'none', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
              >
                <X size={18} color="#6b7280" />
              </button>
            </div>

            {/* Filter Kategori & Pencarian */}
            <div className="label-picker-filters" style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: '8px', marginBottom: '10px' }}>
              <div style={{ position: 'relative' }}>
                <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: '#9ca3af', pointerEvents: 'none' }} />
                <input
                  type="text"
                  autoFocus
                  placeholder="Cari produk / barcode / SKU..."
                  value={labelPickerSearch}
                  onChange={(e) => setLabelPickerSearch(e.target.value)}
                  style={{ width: '100%', boxSizing: 'border-box', padding: '9px 12px 9px 36px', borderRadius: '10px', border: '1px solid #d1d5db', fontSize: '13px', outline: 'none' }}
                />
              </div>

              <select
                value={labelPickerCategory}
                onChange={(e) => setLabelPickerCategory(e.target.value)}
                style={{ width: '100%', boxSizing: 'border-box', padding: '9px 12px', borderRadius: '10px', border: '1px solid #d1d5db', fontSize: '13px', background: 'white' }}
              >
                <option value="ALL">Semua Kategori ({PRODUCTS.length})</option>
                {categories.map((c) => (
                  <option key={c} value={c}>
                    {c} ({PRODUCTS.filter(p => (p.type || '').toLowerCase() === c.toLowerCase()).length})
                  </option>
                ))}
              </select>
            </div>

            {/* Panel Aksi Cetak Masal / Keseluruhan */}
            {(() => {
              const filteredProds = PRODUCTS.filter((p) => {
                const catMatch = labelPickerCategory === 'ALL' || (p.type || '').toLowerCase() === labelPickerCategory.toLowerCase();
                if (!labelPickerSearch.trim()) return catMatch;
                const q = labelPickerSearch.toLowerCase();
                return catMatch && (p.name.toLowerCase().includes(q) || (p.barcode && p.barcode.toLowerCase().includes(q)) || p.sku.toLowerCase().includes(q));
              });

              const allFilteredSelected = filteredProds.length > 0 && filteredProds.every(p => selectedLabelProductIds.includes(p.id));
              const selectedCount = selectedLabelProductIds.length;

              return (
                <>
                  <div
                    className="label-picker-bulk"
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      background: '#f8fafc',
                      padding: '10px 12px',
                      borderRadius: '12px',
                      border: '1px solid #e2e8f0',
                      marginBottom: '12px',
                      gap: '8px',
                      flexWrap: 'wrap'
                    }}
                  >
                    <label style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '12.5px', fontWeight: 700, color: '#334155', cursor: 'pointer' }}>
                      <input
                        type="checkbox"
                        checked={allFilteredSelected}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedLabelProductIds(Array.from(new Set([...selectedLabelProductIds, ...filteredProds.map(p => p.id)])));
                          } else {
                            const uncheckIds = new Set(filteredProds.map(p => p.id));
                            setSelectedLabelProductIds(selectedLabelProductIds.filter(id => !uncheckIds.has(id)));
                          }
                        }}
                      />
                      <span>Pilih Semua ({filteredProds.length})</span>
                    </label>

                    <div className="label-picker-bulk-actions" style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap' }}>
                      {selectedCount > 0 ? (
                        <button
                          type="button"
                          onClick={() => {
                            const picked = PRODUCTS.filter(p => selectedLabelProductIds.includes(p.id)).map(p => ({
                              id: p.id,
                              name: p.name,
                              barcode: p.retailBarcode || p.barcode,
                              sku: p.sku,
                              sellingPrice: p.price,
                              unit: p.unit,
                              stock: p.availableStock,
                              boxBarcode: p.boxBarcode,
                              boxCapacity: p.boxCapacity,
                              boxPrice: p.boxPrice,
                              retailBarcode: p.retailBarcode,
                              midUnitName: p.midUnitName,
                              midBarcode: p.midBarcode,
                              midCapacity: p.midCapacity,
                              midPrice: p.midPrice,
                            }));
                            setLabelPickerOpen(false);
                            setLabelModalProducts(picked);
                          }}
                          style={{
                            padding: '7px 12px',
                            borderRadius: '8px',
                            background: '#2563eb',
                            color: 'white',
                            border: 'none',
                            fontWeight: 800,
                            fontSize: '12px',
                            display: 'flex',
                            alignItems: 'center',
                            gap: '5px',
                            cursor: 'pointer',
                            boxShadow: '0 2px 6px rgba(37,99,235,0.25)',
                          }}
                        >
                          <Printer size={13} /> Cetak ({selectedCount}) Terpilih
                        </button>
                      ) : null}

                      <button
                        type="button"
                        onClick={() => {
                          const bulkList = filteredProds.map(p => ({
                            id: p.id,
                            name: p.name,
                            barcode: p.retailBarcode || p.barcode,
                            sku: p.sku,
                            sellingPrice: p.price,
                            unit: p.unit,
                            stock: p.availableStock,
                            boxBarcode: p.boxBarcode,
                            boxCapacity: p.boxCapacity,
                            boxPrice: p.boxPrice,
                            retailBarcode: p.retailBarcode,
                            midUnitName: p.midUnitName,
                            midBarcode: p.midBarcode,
                            midCapacity: p.midCapacity,
                            midPrice: p.midPrice,
                          }));
                          setLabelPickerOpen(false);
                          setLabelModalProducts(bulkList);
                        }}
                        style={{
                          padding: '7px 14px',
                          borderRadius: '8px',
                          background: 'var(--primary, #dc2626)',
                          color: 'white',
                          border: 'none',
                          fontWeight: 800,
                          fontSize: '12px',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          gap: '6px',
                          cursor: 'pointer',
                          boxShadow: '0 2px 8px rgba(220,38,38,0.25)',
                        }}
                      >
                        <Layers size={14} /> Cetak Keseluruhan Barcode ({filteredProds.length})
                      </button>
                    </div>
                  </div>

                  <div className="label-picker-list" style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '8px', paddingRight: '2px' }}>
                    {filteredProds.length === 0 ? (
                      <div style={{ textAlign: 'center', padding: '30px 10px', color: '#94a3b8', fontSize: '13px' }}>
                        Tidak ada produk yang cocok dengan pencarian / filter kategori.
                      </div>
                    ) : (
                      filteredProds.map((p) => {
                        const isSelected = selectedLabelProductIds.includes(p.id);
                        return (
                          <div
                            key={p.id}
                            className="label-picker-item"
                            onClick={() => {
                              setSelectedLabelProductIds(prev =>
                                isSelected ? prev.filter(id => id !== p.id) : [...prev, p.id]
                              );
                            }}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              padding: '10px 12px',
                              borderRadius: '12px',
                              border: `1.5px solid ${isSelected ? '#3b82f6' : '#e5e7eb'}`,
                              background: isSelected ? '#f0f7ff' : '#fcfcfd',
                              cursor: 'pointer',
                              transition: 'all 0.15s',
                              gap: '10px',
                            }}
                          >
                            <div className="label-picker-item-left" style={{ display: 'flex', alignItems: 'center', gap: '10px', flex: 1, minWidth: 0 }}>
                              <input
                                type="checkbox"
                                checked={isSelected}
                                onChange={(e) => {
                                  e.stopPropagation();
                                  setSelectedLabelProductIds(prev =>
                                    isSelected ? prev.filter(id => id !== p.id) : [...prev, p.id]
                                  );
                                }}
                                style={{ width: '17px', height: '17px', cursor: 'pointer', flexShrink: 0 }}
                              />
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div className="label-picker-item-name" style={{ fontSize: '13.5px', fontWeight: 700, color: '#111827', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                  {p.name}
                                </div>
                                <div className="label-picker-item-meta" style={{ fontSize: '11.5px', color: '#6b7280', marginTop: '3px', display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                                  <span style={{ whiteSpace: 'nowrap' }}>Barcode: <code style={{ fontFamily: 'monospace' }}>{p.barcode || p.sku || p.id}</code></span>
                                  <span className="lp-dot">•</span>
                                  <span style={{ fontWeight: 700, color: '#059669', whiteSpace: 'nowrap' }}>Rp {p.price.toLocaleString('id-ID')}</span>
                                  <span className="lp-dot">•</span>
                                  <span style={{ color: '#64748b', whiteSpace: 'nowrap' }}>Stok: {p.availableStock} {p.unit}</span>
                                </div>
                              </div>
                            </div>
                            <button
                              type="button"
                              className="label-picker-item-btn"
                              onClick={(e) => {
                                e.stopPropagation();
                                setLabelPickerOpen(false);
                                setLabelModalProduct({
                                  id: p.id,
                                  name: p.name,
                                  barcode: p.barcode,
                                  sku: p.sku,
                                  sellingPrice: p.price,
                                  unit: p.unit,
                                  stock: p.availableStock,
                                  boxBarcode: p.boxBarcode,
                                  boxCapacity: p.boxCapacity,
                                  boxPrice: p.boxPrice,
                                  retailBarcode: p.retailBarcode,
                                  midUnitName: p.midUnitName,
                                  midBarcode: p.midBarcode,
                                  midCapacity: p.midCapacity,
                                  midPrice: p.midPrice,
                                });
                              }}
                              style={{
                                padding: '6px 12px',
                                borderRadius: '8px',
                                background: '#eff6ff',
                                color: '#1e40af',
                                border: '1px solid #bfdbfe',
                                fontWeight: 700,
                                fontSize: '12px',
                                cursor: 'pointer',
                                whiteSpace: 'nowrap',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '5px',
                                flexShrink: 0,
                              }}
                            >
                              <Tag size={13} /> Cetak Stiker
                            </button>
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* MODAL BUKA / TUTUP SHIFT & KAS LACI */}
      {shiftModalOpen && (
        <Suspense fallback={null}>
          <ShiftDrawerModal
            open={shiftModalOpen}
            forceOpenShift={shiftForceOpen}
            onClose={() => setShiftModalOpen(false)}
            onShiftChanged={(s) => {
              setActiveShiftDocNo(s ? s.docNo : null);
              if (s) setShiftForceOpen(false);
            }}
          />
        </Suspense>
      )}

      {/* MODAL CETAK LABEL STIKER BLUETOOTH / BROWSER (SINGLE & BULK) */}
      {(labelModalProduct || labelModalProducts) && (
        <Suspense fallback={null}>
          <BarcodeLabelModal
            product={labelModalProduct}
            products={labelModalProducts || undefined}
            onClose={() => {
              setLabelModalProduct(null);
              setLabelModalProducts(null);
            }}
          />
        </Suspense>
      )}

      {/* FLOATING DYNAMIC ISLAND NOTIFICATION KASIR (iOS & Desktop) */}
      {toastNotice && typeof document !== 'undefined' && createPortal(
        (() => {
          const accent =
            toastNotice.type === 'success'
              ? '#22c55e'
              : toastNotice.type === 'error'
              ? '#ef4444'
              : '#3b82f6';
          const microLabel =
            toastNotice.type === 'success'
              ? 'MASUK KERANJANG'
              : toastNotice.type === 'error'
              ? 'PERHATIAN'
              : 'INFO KASIR';

          return (
            <>
              <div
                key={toastNotice.id}
                role="status"
                aria-live="polite"
                data-has-cart={cart.length > 0 ? 'true' : 'false'}
                data-delivery-checkout={orderType === 'DRIVETHRU' && deliveryStep === 'checkout' ? 'true' : 'false'}
                onClick={() => setToastNotice(null)}
                className="pos-dynamic-island"
                style={{
                  position: 'fixed',
                  top: '14px',
                  left: '50%',
                  transform: 'translateX(-50%)',
                  transformOrigin: 'top center',
                  zIndex: 999999,
                  backgroundColor: '#000000',
                  border: '1px solid rgba(255, 255, 255, 0.14)',
                  borderRadius: '9999px',
                  padding: '6px 14px 6px 6px',
                  boxShadow: 'none',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '10px',
                  width: 'max-content',
                  maxWidth: 'min(430px, calc(100vw - 24px))',
                  cursor: 'pointer',
                  pointerEvents: 'auto',
                  animation: 'posDynamicIslandIn 0.38s cubic-bezier(0.22, 1.28, 0.36, 1) forwards',
                  WebkitTapHighlightColor: 'transparent',
                }}
              >
                <div
                  style={{
                    width: '28px',
                    height: '28px',
                    borderRadius: '50%',
                    backgroundColor: accent,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                  }}
                >
                  {toastNotice.type === 'success' ? (
                    <CheckCircle2 size={15} color="#ffffff" strokeWidth={2.5} />
                  ) : (
                    <AlertCircle size={15} color="#ffffff" strokeWidth={2.5} />
                  )}
                </div>
                <div style={{ minWidth: 0, flex: 1, fontFamily: '-apple-system, BlinkMacSystemFont, "SF Pro Text", system-ui, sans-serif' }}>
                  <div style={{ fontSize: '9.5px', fontWeight: 800, letterSpacing: '0.55px', color: accent, lineHeight: 1.15, textTransform: 'uppercase' }}>
                    {microLabel}
                  </div>
                  <div
                    style={{
                      fontSize: '12.5px',
                      fontWeight: 600,
                      color: '#f8fafc',
                      lineHeight: 1.3,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {toastNotice.message}
                  </div>
                </div>
              </div>
              <style>{`
                @keyframes posDynamicIslandIn {
                  0% {
                    opacity: 0;
                    transform: translateX(-50%) scaleX(0.32) scaleY(0.6);
                  }
                  68% {
                    opacity: 1;
                    transform: translateX(-50%) scaleX(1.03) scaleY(1.02);
                  }
                  100% {
                    opacity: 1;
                    transform: translateX(-50%) scaleX(1) scaleY(1);
                  }
                }
              `}</style>
            </>
          );
        })(),
        document.body
      )}

      {/* POPUP DENAH VISUAL POSISI RAK SAAT BARANG DI-SCAN / DIKLIK */}
      {scannedRackPopup && createPortal(
        <div
          style={{
            position: 'fixed', bottom: '14px', left: '14px', zIndex: 10080,
            width: '440px', maxWidth: 'calc(100vw - 28px)',
            background: '#ffffff', borderRadius: '14px', padding: '12px',
            border: '2px solid #fca5a5',
            boxShadow: '0 22px 45px -10px rgba(15, 23, 42, 0.35)',
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '12.5px', fontWeight: 900, color: '#0f172a' }}>
              <MapPin size={15} color="#dc2626" />
              <span>Denah Posisi Rak Item Terdeteksi</span>
            </div>
            <button
              type="button"
              onClick={() => setScannedRackPopup(null)}
              style={{ border: 'none', background: '#f1f5f9', borderRadius: '6px', padding: '4px', cursor: 'pointer', color: '#475569' }}
            >
              <X size={15} />
            </button>
          </div>
          <RackVisualDiagram
            config={rackState.config}
            highlightedCode={scannedRackPopup.code}
            assignments={rackState.assignments}
            productName={scannedRackPopup.productName}
            compact={true}
          />
        </div>,
        document.body
      )}

      {/* MODAL CATAT PENGELUARAN KASIR CEPAT */}
      {isQuickExpenseOpen && (
        <div
          className="modal-overlay"
          style={{ position: 'fixed', inset: 0, backgroundColor: 'rgba(15, 23, 42, 0.55)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10050, padding: '16px' }}
          onClick={() => !quickExpSaving && setIsQuickExpenseOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{ backgroundColor: '#ffffff', borderRadius: '16px', padding: '22px', width: '430px', maxWidth: '95vw', boxShadow: '0 25px 50px -12px rgba(0,0,0,0.28)' }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <div style={{ width: '34px', height: '34px', borderRadius: '10px', background: '#fef2f2', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Wallet size={18} color="#dc2626" />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '16px', fontWeight: 800, color: '#0f172a' }}>Catat Pengeluaran Kasir</h3>
                  <div style={{ fontSize: '11.5px', color: '#64748b' }}>Otomatis memotong saldo rekening &amp; laba bersih</div>
                </div>
              </div>
              <button onClick={() => setIsQuickExpenseOpen(false)} style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748b' }}>
                <X size={20} />
              </button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>Kategori Pengeluaran</label>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' }}>
                  {EXPENSE_CATEGORIES.slice(0, 9).map((cat) => {
                    const active = quickExpCategory === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        onClick={() => setQuickExpCategory(cat.id)}
                        style={{
                          padding: '7px 6px',
                          borderRadius: '8px',
                          border: active ? `1.5px solid ${cat.color}` : '1px solid #e2e8f0',
                          background: active ? `${cat.color}14` : '#f8fafc',
                          color: active ? cat.color : '#334155',
                          fontSize: '11px',
                          fontWeight: 700,
                          cursor: 'pointer',
                          textAlign: 'center',
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {cat.emoji} {cat.label.split(' ')[0]}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>Keterangan Singkat</label>
                <input
                  type="text"
                  value={quickExpTitle}
                  onChange={(e) => setQuickExpTitle(e.target.value)}
                  placeholder="Contoh: Parkir supplier, beli plastik, token listrik..."
                  style={{ width: '100%', padding: '9px 11px', borderRadius: '9px', border: '1px solid #cbd5e1', fontSize: '13px', outline: 'none' }}
                />
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>Nominal (Rp)</label>
                <div style={{ position: 'relative' }}>
                  <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', fontSize: '13px', fontWeight: 800, color: '#64748b' }}>Rp</span>
                  <input
                    type="text"
                    inputMode="numeric"
                    value={quickExpAmount ? Number(quickExpAmount.replace(/\D/g, '')).toLocaleString('id-ID') : ''}
                    onChange={(e) => setQuickExpAmount(e.target.value.replace(/\D/g, ''))}
                    placeholder="0"
                    style={{ width: '100%', padding: '9px 12px 9px 36px', borderRadius: '9px', border: '1.5px solid #fca5a5', fontSize: '16px', fontWeight: 800, color: '#dc2626', outline: 'none' }}
                  />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '11.5px', fontWeight: 700, color: '#334155', marginBottom: '4px' }}>Sumber Dana / Rekening</label>
                <select
                  value={quickExpAccountId}
                  onChange={(e) => setQuickExpAccountId(e.target.value)}
                  style={{ width: '100%', padding: '9px 11px', borderRadius: '9px', border: '1px solid #cbd5e1', fontSize: '13px', fontWeight: 600, background: '#fff', outline: 'none' }}
                >
                  {cashAccounts.length > 0 ? (
                    cashAccounts.map((acc) => (
                      <option key={acc.id} value={acc.id}>
                        {acc.name}{acc.bankName ? ` (${acc.bankName})` : ''}
                      </option>
                    ))
                  ) : (
                    <>
                      <option value="TUNAI">Kas Laci (Tunai)</option>
                      <option value="TRANSFER">Transfer Bank</option>
                      <option value="QRIS">QRIS / Dompet Digital</option>
                    </>
                  )}
                </select>
              </div>

              <div style={{ display: 'flex', gap: '8px', marginTop: '6px' }}>
                <button
                  type="button"
                  onClick={() => setIsQuickExpenseOpen(false)}
                  disabled={quickExpSaving}
                  style={{ flex: 1, padding: '10px', borderRadius: '10px', border: '1px solid #e2e8f0', background: '#f8fafc', color: '#475569', fontWeight: 700, fontSize: '13px', cursor: 'pointer' }}
                >
                  Batal
                </button>
                <button
                  type="button"
                  onClick={handleSaveQuickExpense}
                  disabled={quickExpSaving}
                  style={{ flex: 2, padding: '10px', borderRadius: '10px', border: 'none', background: '#dc2626', color: '#ffffff', fontWeight: 800, fontSize: '13px', cursor: quickExpSaving ? 'wait' : 'pointer', opacity: quickExpSaving ? 0.7 : 1 }}
                >
                  {quickExpSaving ? 'Menyimpan...' : 'Simpan Pengeluaran'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}

export default App;
