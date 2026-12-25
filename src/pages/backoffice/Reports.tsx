import React, { useState, useMemo, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useSalesStore } from '../../store/useSalesStore';
import { useInventoryStore } from '../../store/useInventoryStore';
import { useCustomerStore } from '../../store/useCustomerStore';
import { useSettingsStore } from '../../store/useSettingsStore';
import { useSupplierStore } from '../../store/useSupplierStore';
import ReceiptModal from '../../components/ReceiptModal';
import type { SalesTransaction } from '../../types';
import type { ReceiptOptions } from '../../utils/receipt';
import { 
  TrendingUp, AlertTriangle, DollarSign, Search, 
  CreditCard, CheckCircle2, Printer, Copy, Download, 
  FileSpreadsheet, RefreshCw, X, MessageSquare,
  Package, Check, Tag, Eye, Info, Truck, FileText,
  RotateCcw, Edit3, Trash2, Calendar, Clock, Sparkles, Wallet, Landmark, ShieldCheck, ClipboardCheck
} from 'lucide-react';
import EditInvoiceModal from '../../components/EditInvoiceModal';
import SalesReturnModal from '../../components/SalesReturnModal';
import InstallmentPaymentModal from '../../components/InstallmentPaymentModal';
import VoidTransactionModal from '../../components/VoidTransactionModal';
import { AprioriAnalyticsTab } from '../../components/AprioriAnalyticsTab';
import { OperationalExpensesTab } from '../../components/OperationalExpensesTab';
import { CashAccountsTab } from '../../components/CashAccountsTab';
import { TaxAnalyticsTab } from '../../components/TaxAnalyticsTab';
import { SoAuditAdminTab } from '../../components/SoAuditAdminTab';
import { PromoSimulatorTab } from '../../components/PromoSimulatorTab';
import { AttendanceShiftAdminTab } from '../../components/AttendanceShiftAdminTab';
import {
  fetchExpensesFromServer,
  loadLocalExpenses,
  saveLocalExpenses,
  type OperationalExpense,
} from '../../utils/expenses';
import {
  fetchCashDataFromServer,
  loadLocalCashData,
  saveLocalCashData,
  type CashAccount,
  type CashManualEntry,
} from '../../utils/cashAccounts';
import { getSocket } from '../../utils/socket';
import { ensureAdminOtp } from '../../utils/adminOtp';

const Reports: React.FC = () => {
  const navigate = useNavigate();
  const { sales, fetchSales, updateSaleItemHpp } = useSalesStore();
  const { products, fetchProducts } = useInventoryStore();
  const { suppliers, fetchSuppliers, paySupplierDebt } = useSupplierStore();
  const { customers } = useCustomerStore();
  const { appName, taxEnabled, taxRate } = useSettingsStore();

  // Screen detection: strictly separate Desktop mode from Mobile mode
  const [isMobileScreen, setIsMobileScreen] = useState(() => typeof window !== 'undefined' && window.innerWidth <= 768);

  useEffect(() => {
    const handleResize = () => setIsMobileScreen(window.innerWidth <= 768);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  useEffect(() => {
    fetchSales();
    fetchProducts();
    fetchSuppliers();
  }, [fetchSales, fetchProducts, fetchSuppliers]);

  const [activeTab, setActiveTab] = useState<'sales' | 'expenses' | 'cash-accounts' | 'tax' | 'so-audit' | 'promo-sim' | 'attendance-shift' | 'low-stock' | 'supplier-debts' | 'apriori'>('sales');
  const [expenses, setExpenses] = useState<OperationalExpense[]>(() => loadLocalExpenses());
  const [cashAccounts, setCashAccounts] = useState<CashAccount[]>(() => loadLocalCashData().accounts);
  const [cashEntries, setCashEntries] = useState<CashManualEntry[]>(() => loadLocalCashData().entries);

  // Navigasi ke Form PO Pembelian dengan produk yang sudah otomatis terisi
  const handleCreateRestockPO = (targetProducts: any[]) => {
    if (!targetProducts || targetProducts.length === 0) return;
    const restockItems: any[] = [];
    for (const p of targetProducts) {
      const targetMin = Math.max(1, Number(p.minStock || 5));
      const basePurchasePrice = Number(p.purchasePrice || 0);
      const baseSellingPrice = Number(p.price || p.sellingPrice || 0);
      const unitLabel = p.unit || 'Pcs';

      if (Array.isArray(p.variants) && p.variants.length > 0) {
        const lowVariants = p.variants.filter((v: any) => Number(v.stock || 0) <= targetMin);
        const variantsToAdd = lowVariants.length > 0 ? lowVariants : [p.variants[0]];
        for (const v of variantsToAdd) {
          const curStock = Number(v.stock || 0);
          const suggestedQty = Math.max(1, targetMin * 2 - Math.max(0, curStock));
          const pPrice = Number(v.purchasePrice ?? basePurchasePrice);
          const sPrice = Number(v.price ?? baseSellingPrice);
          restockItems.push({
            productId: p.id,
            name: p.name,
            variantId: v.id,
            variantName: v.name,
            currentStock: curStock,
            qty: suggestedQty,
            purchasePrice: pPrice,
            sellingPrice: sPrice,
            unit: unitLabel,
          });
        }
      } else {
        const curStock = Number(p.stock || 0);
        const suggestedQty = Math.max(1, targetMin * 2 - Math.max(0, curStock));
        restockItems.push({
          productId: p.id,
          name: p.name,
          currentStock: curStock,
          qty: suggestedQty,
          purchasePrice: basePurchasePrice,
          sellingPrice: baseSellingPrice,
          unit: unitLabel,
        });
      }
    }
    navigate('/backoffice/purchases', {
      state: {
        restockItems,
        source: targetProducts.length > 1 ? 'massal' : 'single',
      },
    });
  };

  useEffect(() => {
    fetchExpensesFromServer().then(setExpenses);
    fetchCashDataFromServer().then(d => {
      setCashAccounts(d.accounts);
      setCashEntries(d.entries);
    });
    const socket = getSocket();
    const onExpensesUpdated = (list: OperationalExpense[]) => {
      if (Array.isArray(list)) {
        saveLocalExpenses(list);
        setExpenses(list);
      }
    };
    const onCashUpdated = (payload: { accounts?: CashAccount[]; entries?: CashManualEntry[] }) => {
      if (Array.isArray(payload?.accounts)) {
        saveLocalCashData(payload.accounts);
        setCashAccounts(payload.accounts);
      }
      if (Array.isArray(payload?.entries)) {
        saveLocalCashData(undefined, payload.entries);
        setCashEntries(payload.entries);
      }
    };
    socket.on('expenses_updated', onExpensesUpdated);
    socket.on('cash_accounts_updated', onCashUpdated);
    return () => {
      socket.off('expenses_updated', onExpensesUpdated);
      socket.off('cash_accounts_updated', onCashUpdated);
    };
  }, []);
  const [reprint, setReprint] = useState<{ sale: SalesTransaction; options: ReceiptOptions } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Local date helper to avoid UTC timezone off-by-one errors
  const toLocalDateStr = (val?: string | Date | number) => {
    if (!val) return '';
    const d = new Date(val);
    if (isNaN(d.getTime())) return '';
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  };

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const todayStr = toLocalDateStr(new Date());
  const [startDate, setStartDate] = useState(todayStr);
  const [endDate, setEndDate] = useState(todayStr);
  const [paymentMethod, setPaymentMethod] = useState('ALL');
  const [sortBy, setSortBy] = useState<'latest' | 'oldest'>('latest');
  const [specialPriceOnly, setSpecialPriceOnly] = useState(false);
  const [wholesaleOnly, setWholesaleOnly] = useState(false);
  const [lossOnly, setLossOnly] = useState(false);
  const [visibleSalesLimit, setVisibleSalesLimit] = useState(120);

  useEffect(() => {
    setVisibleSalesLimit(120);
  }, [searchQuery, startDate, endDate, paymentMethod, sortBy, specialPriceOnly, wholesaleOnly, lossOnly]);

  // Detail Modal for Sales / Custom Price
  const [selectedSaleDetail, setSelectedSaleDetail] = useState<any | null>(null);

  // Modal states for Invoice Editing, Returns, Installment Payment, and Void
  const [editingInvoiceSale, setEditingInvoiceSale] = useState<SalesTransaction | null>(null);
  const [returnSale, setReturnSale] = useState<SalesTransaction | null>(null);
  const [paymentSale, setPaymentSale] = useState<SalesTransaction | null>(null);
  const [voidSaleTarget, setVoidSaleTarget] = useState<SalesTransaction | null>(null);
  const [salesStatusFilter, setSalesStatusFilter] = useState<'ALL' | 'PAID' | 'TEMPO' | 'RETURN' | 'VOID'>('ALL');

  // Supplier Debt modal
  const [isDebtModalOpen, setIsDebtModalOpen] = useState(false);
  const [selectedDebtSupplier, setSelectedDebtSupplier] = useState<any | null>(null);
  const [debtAmount, setDebtAmount] = useState<number>(0);
  const [debtMethod, setDebtMethod] = useState<string>('Transfer Bank (BCA)');
  const [debtNote, setDebtNote] = useState<string>('');
  const [isPayingDebt, setIsPayingDebt] = useState(false);

  // Export choice modal
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);

  const formatIDR = (n: number) => {
    const rounded = Math.round(Number(n) || 0);
    return (rounded < 0 ? '-Rp ' : 'Rp ') + Math.abs(rounded).toLocaleString('id-ID');
  };

  const formatSignedIDR = (n: number) => {
    const rounded = Math.round(Number(n) || 0);
    if (rounded > 0) return '+Rp ' + rounded.toLocaleString('id-ID');
    if (rounded < 0) return '-Rp ' + Math.abs(rounded).toLocaleString('id-ID');
    return 'Rp 0';
  };

  const requestEditInvoice = async (sale: SalesTransaction) => {
    const ok = await ensureAdminOtp({
      scope: 'DATA_MUTATION',
      actionLabel: `Edit / Koreksi Invoice Penjualan ${sale.id}`,
    });
    if (ok) setEditingInvoiceSale(sale);
  };

  const requestReturnInvoice = async (sale: SalesTransaction) => {
    const ok = await ensureAdminOtp({
      scope: 'DATA_MUTATION',
      actionLabel: `Retur Barang Penjualan ${sale.id}`,
    });
    if (ok) setReturnSale(sale);
  };

  const requestVoidInvoice = async (sale: SalesTransaction) => {
    const ok = await ensureAdminOtp({
      scope: 'DATA_MUTATION',
      actionLabel: `Batalkan (VOID) Transaksi ${sale.id}`,
    });
    if (ok) setVoidSaleTarget(sale);
  };

  const cleanNotes = (rawNotes?: string | null): string => {
    if (!rawNotes) return '';
    return rawNotes
      .replace(/\[(?:DISCOUNT|DISKON|SHIPPING|ONGKIR|TENDERED|CHANGE|BAYAR|KEMBALIAN|TAX|DPP):\d+\]/gi, '')
      .replace(/\[ACC:[^\]]+\]/gi, '')
      .split('|')
      .map(s => s.trim())
      .filter(Boolean)
      .join(' • ');
  };

  const copyToClipboard = (text: string) => {
    navigator.clipboard.writeText(text);
    setCopiedId(text);
    setTimeout(() => setCopiedId(null), 2000);
  };

  const setPresetRange = (preset: 'ALL' | 'TODAY' | '7D' | '30D') => {
    const today = toLocalDateStr(new Date());
    if (preset === 'ALL') {
      setStartDate('');
      setEndDate('');
    } else if (preset === 'TODAY') {
      setStartDate(today);
      setEndDate(today);
    } else if (preset === '7D') {
      const d = new Date();
      d.setDate(d.getDate() - 7);
      setStartDate(toLocalDateStr(d));
      setEndDate(today);
    } else if (preset === '30D') {
      const d = new Date();
      d.setDate(d.getDate() - 30);
      setStartDate(toLocalDateStr(d));
      setEndDate(today);
    }
  };

  // Compute enriched sales with Customer Name and Profit Margin
  const enrichedSales = useMemo(() => {
    const customerMap = new Map(customers.map(c => [c.id, c.name]));
    const customerPhoneMap = new Map(customers.map(c => [c.id, c.phone]));
    const productMap = new Map(products.map(p => [p.id, p]));

    return sales.map(sale => {
      const customerName = sale.customerId 
        ? customerMap.get(sale.customerId) || sale.customerName || 'Umum (Guest)' 
        : sale.customerName || 'Umum (Guest)';

      const customerPhone = sale.customerId ? customerPhoneMap.get(sale.customerId) || '' : '';

      let totalPurchasePrice = 0;
      const lossItemNames: string[] = [];
      const enrichedItems = (sale.items || []).map(item => {
        const product = productMap.get(item.productId);
        const multiplier = Number(item.tierMultiplier) || 1;
        const totalUnits = (Number(item.qty) || 1) * multiplier;
        const hasLockedSnap = item.unitCostAtTime != null && Number(item.unitCostAtTime) > 0;

        let resolvedBaseUnitCost = 0;
        if (hasLockedSnap) {
          // Utamakan Snapshot HPP Historis saat transaksi terjadi (kenaikan modal baru tidak mengubah nota lama!)
          resolvedBaseUnitCost = Number(item.unitCostAtTime);
        } else if (product) {
          const boxCap = Number(product.boxCapacity) || 1;
          const boxBuy = Number(product.boxPurchasePrice) || 0;
          const unitCost = Number(product.purchasePrice) || 0;
          const useBoxPrecision = boxCap > 1 && boxBuy > 0 && (unitCost <= 0 || Math.abs((boxBuy / boxCap) - unitCost) <= 2);
          resolvedBaseUnitCost = useBoxPrecision ? (boxBuy / boxCap) : unitCost;
        }

        const itemCost = resolvedBaseUnitCost * totalUnits;
        totalPurchasePrice += itemCost;

        const itemRev = Number(item.subtotal) || (Number(item.price || 0) * Number(item.qty || 1));
        const itemProfit = Math.round(itemRev - itemCost);
        if (sale.status !== 'VOID' && itemCost > itemRev + 1) {
          lossItemNames.push(item.name || product?.name || 'Produk');
        }
        return {
          ...item,
          resolvedBaseUnitCost,
          itemCost: Math.round(itemCost),
          itemProfit,
          isHppSnapshotLocked: hasLockedSnap,
          baseUnitLabel: product?.unit || item.tierUnit || 'Pcs',
        };
      });

      const netSaleRevenue = Math.max(0, (Number(sale.total || sale.subtotal) || 0) - (Number(sale.tax) || 0));
      const profitMargin = sale.status === 'VOID' ? 0 : Math.round(netSaleRevenue - totalPurchasePrice);

      const hasSpecialPrice = (sale.items || []).some(it => it.isCustomPrice);
      const specialPriceCount = (sale.items || []).filter(it => it.isCustomPrice).length;
      const totalSpecialSavings = (sale.items || []).reduce((acc, it) => {
        if (it.isCustomPrice && it.originalPrice && it.originalPrice > it.price) {
          return acc + ((it.originalPrice - it.price) * (it.qty || 1));
        }
        return acc;
      }, 0);

      const isWholesaleItem = (it: any) =>
        it.tierType === 'BOX' ||
        it.tierType === 'MID' ||
        it.customPriceNote?.toLowerCase().includes('grosir') ||
        (it.tierUnit && (it.tierUnit.toLowerCase().includes('dus') || it.tierUnit.toLowerCase().includes('renceng') || it.tierUnit.toLowerCase().includes('lusin')));

      const hasWholesale = (sale.items || []).some(isWholesaleItem);
      const wholesaleCount = (sale.items || []).filter(isWholesaleItem).length;
      const totalWholesaleSavings = (sale.items || []).reduce((acc, it) => {
        if (isWholesaleItem(it) && it.originalPrice && it.originalPrice > it.price) {
          return acc + ((it.originalPrice - it.price) * (it.qty || 1));
        }
        return acc;
      }, 0);
      const totalWholesaleAmount = (sale.items || []).reduce((acc, it) => {
        if (isWholesaleItem(it)) {
          return acc + ((it.price || 0) * (it.qty || 1));
        }
        return acc;
      }, 0);

      return {
        ...sale,
        items: enrichedItems,
        customerName,
        customerPhone,
        profitMargin,
        totalPurchasePrice,
        hasSpecialPrice,
        specialPriceCount,
        totalSpecialSavings,
        hasWholesale,
        wholesaleCount,
        totalWholesaleSavings,
        totalWholesaleAmount,
        lossItemNames
      };
    });
  }, [sales, customers, products]);

  // Total transactions containing negative profit (HPP > Harga Jual)
  const totalLossTx = useMemo(() => {
    return enrichedSales.filter(s => s.status !== 'VOID' && s.profitMargin < 0).length;
  }, [enrichedSales]);

  // Sinkronkan modal Detail Transaksi jika data HPP nota diperbarui secara live
  useEffect(() => {
    if (!selectedSaleDetail) return;
    const latest = enrichedSales.find((s) => s.id === selectedSaleDetail.id);
    if (latest && latest !== selectedSaleDetail) {
      setSelectedSaleDetail(latest);
    }
  }, [enrichedSales, selectedSaleDetail]);

  const handleQuickEditHistoricalHpp = async (saleId: string, item: any) => {
    const otpOk = await ensureAdminOtp({
      scope: 'DATA_MUTATION',
      actionLabel: `Koreksi HPP Historis Nota ${saleId} (${item.name})`,
    });
    if (!otpOk) return;
    const curUnitCost = Math.round(Number(item.resolvedBaseUnitCost) || 0);
    const unitLabel = item.baseUnitLabel || 'Satuan';
    const raw = window.prompt(
      `Koreksi Modal HPP Historis pada Nota ${saleId}\n` +
      `Produk: ${item.name}\n` +
      `(Hanya mengunci HPP pada nota lama ini — TIDAK mengubah HPP Master Stok hari ini)\n\n` +
      `Masukkan Modal HPP per 1 ${unitLabel} saat transaksi ini terjadi (Rp):`,
      String(curUnitCost)
    );
    if (raw === null) return;
    const cleaned = Number(String(raw).replace(/[^\d.]/g, ''));
    if (!Number.isFinite(cleaned) || cleaned <= 0) {
      alert('Masukkan angka HPP lebih besar dari 0.');
      return;
    }
    await updateSaleItemHpp(saleId, item.productId, cleaned);
  };

  // Total transactions containing special prices and wholesale
  const totalSpecialPriceTx = useMemo(() => {
    return enrichedSales.filter(s => s.hasSpecialPrice).length;
  }, [enrichedSales]);

  const totalWholesaleTx = useMemo(() => {
    return enrichedSales.filter(s => s.hasWholesale).length;
  }, [enrichedSales]);

  // Apply filters
  const filteredSales = useMemo(() => {
    let result = [...enrichedSales];
    
    if (searchQuery.trim() !== '') {
      const lowerQuery = searchQuery.toLowerCase();
      result = result.filter(sale => 
        sale.id.toLowerCase().includes(lowerQuery) || 
        (sale.customerName && sale.customerName.toLowerCase().includes(lowerQuery)) ||
        (sale.employeeName && sale.employeeName.toLowerCase().includes(lowerQuery)) ||
        (sale.items || []).some(it => (it.name && it.name.toLowerCase().includes(lowerQuery)) || (it.variantName && it.variantName.toLowerCase().includes(lowerQuery)) || (it.customPriceNote && it.customPriceNote.toLowerCase().includes(lowerQuery)))
      );
    }
    
    if (startDate) {
      result = result.filter(sale => {
        const saleDateStr = toLocalDateStr(sale.date);
        return saleDateStr >= startDate;
      });
    }
    
    if (endDate) {
      result = result.filter(sale => {
        const saleDateStr = toLocalDateStr(sale.date);
        return saleDateStr <= endDate;
      });
    }

    if (paymentMethod !== 'ALL') {
      result = result.filter(sale => sale.paymentMethod === paymentMethod);
    }

    if (specialPriceOnly) {
      result = result.filter(sale => sale.hasSpecialPrice);
    }

    if (wholesaleOnly) {
      result = result.filter(sale => sale.hasWholesale);
    }

    if (lossOnly) {
      result = result.filter(sale => sale.status !== 'VOID' && sale.profitMargin < 0);
    }

    if (salesStatusFilter === 'PAID') {
      result = result.filter(sale => sale.paymentStatus === 'PAID' && sale.status !== 'VOID');
    } else if (salesStatusFilter === 'TEMPO') {
      result = result.filter(sale => (sale.paymentStatus === 'PARTIAL' || sale.paymentStatus === 'UNPAID') && sale.status !== 'VOID');
    } else if (salesStatusFilter === 'RETURN') {
      result = result.filter(sale => (sale.returns && sale.returns.length > 0) || sale.status === 'RETURNED' || sale.status === 'PARTIAL_RETURN');
    } else if (salesStatusFilter === 'VOID') {
      result = result.filter(sale => sale.status === 'VOID');
    }

    result.sort((a, b) => {
      const dateA = new Date(a.date).getTime();
      const dateB = new Date(b.date).getTime();
      return sortBy === 'latest' ? dateB - dateA : dateA - dateB;
    });

    return result;
  }, [enrichedSales, searchQuery, startDate, endDate, paymentMethod, specialPriceOnly, wholesaleOnly, lossOnly, salesStatusFilter, sortBy]);

  // Piutang Pelanggan / Grosir (Tempo & Cicilan)
  const totalCustomerReceivables = useMemo(() => {
    return enrichedSales.reduce((acc, s) => {
      if (s.status === 'VOID') return acc;
      return acc + (s.remainingAmount || (s.paymentStatus === 'PAID' ? 0 : Math.max(0, (s.total || 0) - (s.paidAmount || 0))));
    }, 0);
  }, [enrichedSales]);

  const tempoSalesCount = useMemo(() => {
    return enrichedSales.filter(s => (s.paymentStatus === 'PARTIAL' || s.paymentStatus === 'UNPAID') && s.status !== 'VOID').length;
  }, [enrichedSales]);

  // Summaries mengikuti filter PERIODE & pencarian aktif agar Kartu KPI atas 100% sinkron dengan Ringkasan Sesi bawah
  const activePeriodSales = useMemo(() => filteredSales.filter(s => s.status !== 'VOID'), [filteredSales]);
  const totalRevenue = activePeriodSales.reduce((sum, sale) => sum + (sale.total || sale.subtotal || 0), 0);
  const totalTransactions = activePeriodSales.length;
  const totalProfit = activePeriodSales.reduce((sum, sale) => sum + sale.profitMargin, 0);
  const totalSubtotal = activePeriodSales.reduce((sum, sale) => sum + (sale.subtotal || sale.total || 0), 0);
  const avgPerNota = totalTransactions ? Math.round(totalRevenue / totalTransactions) : 0;
  const totalAllExpenses = useMemo(
    () =>
      expenses
        .filter((e) => {
          const d = (e.date || '').slice(0, 10);
          if (startDate && d < startDate) return false;
          if (endDate && d > endDate) return false;
          return true;
        })
        .reduce((sum, e) => sum + (Number(e.amount) || 0), 0),
    [expenses, startDate, endDate]
  );
  const netProfitAfterExpenses = totalProfit - totalAllExpenses;
  const marginPct = totalSubtotal > 0 ? (netProfitAfterExpenses / totalSubtotal) * 100 : 0;

  const date7Str = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return toLocalDateStr(d);
  }, []);
  const date30Str = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() - 30);
    return toLocalDateStr(d);
  }, []);

  // Helper resolusi nama rekening / kas tujuan dari tag [ACC:id] atau default akun berdasarkan metode bayar
  const resolveSaleAccountLabel = (sale: any): string => {
    const notesStr = String(sale.notes || '');
    const accMatch = notesStr.match(/\[ACC:([^\]]+)\]/i);
    if (accMatch) {
      const accId = accMatch[1].trim();
      const found = cashAccounts.find(a => a.id === accId || a.name.toLowerCase() === accId.toLowerCase());
      if (found) return found.name;
      return accId;
    }
    const method = (sale.paymentMethod || 'TUNAI').toUpperCase();
    if (method === 'TUNAI') {
      const cashAcc = cashAccounts.find(a => a.type === 'CASH') || cashAccounts[0];
      return cashAcc ? cashAcc.name : 'Kas Laci Tunai';
    }
    if (method === 'QRIS' || method === 'TRANSFER' || method === 'DEBIT' || method === 'DEBIT/EDC') {
      const bankAcc = cashAccounts.find(a => a.type === 'BANK') || cashAccounts.find(a => a.type === 'EWALLET') || cashAccounts[0];
      return bankAcc ? bankAcc.name : 'Rekening Bank';
    }
    return '-';
  };

  // Filtered Totals for Table Footer (termasuk rekap metode bayar, modal HPP, tunai diterima & kembalian)
  const filteredTotals = useMemo(() => {
    const rev = filteredSales.reduce((sum, s) => sum + (s.status === 'VOID' ? 0 : (s.total || s.subtotal || 0)), 0);
    const prof = filteredSales.reduce((sum, s) => sum + (s.status === 'VOID' ? 0 : s.profitMargin), 0);
    const totalCost = Math.round(filteredSales.reduce((sum, s) => sum + (s.status === 'VOID' ? 0 : (s.totalPurchasePrice || 0)), 0));
    let totalTenderedCash = 0;
    let totalChangeCash = 0;
    let cashCount = 0;
    const byMethod: Record<string, { total: number; count: number }> = {};

    for (const s of filteredSales) {
      if (s.status === 'VOID') continue;
      const effTotal = s.total || s.subtotal || 0;
      const methodKey = (s.paymentMethod || 'TUNAI').toUpperCase();
      if (!byMethod[methodKey]) byMethod[methodKey] = { total: 0, count: 0 };
      byMethod[methodKey].total += effTotal;
      byMethod[methodKey].count += 1;

      if (methodKey === 'TUNAI' && s.paymentStatus !== 'UNPAID') {
        const tendered = s.tendered != null ? Number(s.tendered) : effTotal;
        const change = s.change != null ? Math.max(0, Number(s.change)) : Math.max(0, tendered - effTotal);
        totalTenderedCash += tendered;
        totalChangeCash += change;
        cashCount += 1;
      }
    }
    const netCashIn = Math.max(0, totalTenderedCash - totalChangeCash);
    return { rev, prof, totalCost, totalTenderedCash, totalChangeCash, netCashIn, cashCount, byMethod };
  }, [filteredSales]);

  // Low Stock Items
  const lowStockItems = useMemo(() => {
    return products
      .filter(p => {
        const available = p.stock - (p.reserved || 0);
        const min = p.minStock ?? 1;
        return available <= min;
      })
      .sort((a, b) => (a.stock - (a.reserved || 0)) - (b.stock - (b.reserved || 0)));
  }, [products]);

  const topLowStockItem = lowStockItems.length > 0 ? lowStockItems[0] : null;

  // Suppliers with Debt
  const suppliersWithDebt = useMemo(() => {
    return suppliers.filter(s => (s.totalPayable || 0) > 0);
  }, [suppliers]);

  const totalSupplierDebt = useMemo(() => {
    return suppliersWithDebt.reduce((sum, s) => sum + (s.totalPayable || 0), 0);
  }, [suppliersWithDebt]);

  const initials = (name: string) => name.trim().split(/\s+/).slice(0, 2).map(s => s[0]?.toUpperCase() || '').join('') || 'A';

  // Export Excel Function
  const handleExportData = () => {
    setIsExportModalOpen(true);
  };

  const handleDownloadExcel = async () => {
    const { exportMasterExcel } = await import('../../utils/excelExportImport');
    exportMasterExcel({
      storeName: appName || 'HERO PRO SHOP',
      exportedAt: new Date().toISOString(),
      analytics: {
        totalSalesAmount: totalRevenue,
        totalTransactions: totalTransactions,
        averageBasketSize: avgPerNota,
        estimatedProfitValue: totalProfit,
        totalSupplierDebt: totalSupplierDebt
      },
      products,
      transactions: sales,
      suppliers
    });
    setIsExportModalOpen(false);
  };

  // Pay Debt Submit
  const handlePayDebtSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDebtSupplier) return;
    if (debtAmount <= 0) {
      alert("Masukkan nominal pembayaran yang valid!");
      return;
    }
    const otpOk = await ensureAdminOtp({
      scope: 'DATA_MUTATION',
      actionLabel: `Bayar Hutang Supplier ${selectedDebtSupplier.name} (${formatIDR(debtAmount)})`,
    });
    if (!otpOk) return;

    setIsPayingDebt(true);
    try {
      await paySupplierDebt(
        selectedDebtSupplier.id,
        debtAmount,
        `${debtMethod}: ${debtNote || 'Pelunasan Faktur Supplier'}`
      );
      alert(`Pembayaran hutang ke ${selectedDebtSupplier.name} sebesar ${formatIDR(debtAmount)} berhasil dicatat!`);
      setIsDebtModalOpen(false);
      setSelectedDebtSupplier(null);
      setDebtAmount(0);
      setDebtNote('');
      fetchSuppliers();
    } catch (err) {
      console.error(err);
      alert("Gagal mencatat pembayaran hutang.");
    } finally {
      setIsPayingDebt(false);
    }
  };

  return (
    <div 
      className="bo-container" 
      style={isMobileScreen ? {
        overflowY: 'auto', padding: '16px 14px 110px 14px', maxWidth: '780px', margin: '0 auto'
      } : {
        display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden'
      }}
    >
      
      {/* =====================================================================
          1. PAGE HEADER SECTION
          ===================================================================== */}
      <div className="bo-page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '14px', marginBottom: '14px', flexShrink: 0 }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <h1 className="bo-page-title" style={{ fontSize: isMobileScreen ? '20px' : '24px', fontWeight: 800, color: '#0f172a', margin: 0, letterSpacing: '-0.4px' }}>
              Laporan & Analitik
            </h1>
            <span style={{
              background: '#ecfdf5', border: '1px solid #bbf7d0', color: '#16a34a',
              padding: '3px 10px', borderRadius: '999px', fontSize: '11.5px', fontWeight: 700,
              display: 'inline-flex', alignItems: 'center', gap: '5px'
            }}>
              <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: '#10b981' }} />
              Live Synced
            </span>
          </div>
          <p className="bo-page-subtitle" style={{ fontSize: '13px', color: '#64748b', margin: '4px 0 0 0' }}>
            Pantau performa penjualan, pergerakan stok, dan keuntungan toko Anda secara real-time.
          </p>
        </div>

        {/* Action buttons on desktop */}
        {!isMobileScreen && (
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <button
              type="button"
              onClick={() => setActiveTab('cash-accounts')}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '6px',
                background: '#2563eb', color: '#ffffff', border: 'none',
                borderRadius: '10px', padding: '8px 13px', fontSize: '12.5px', fontWeight: 800,
                cursor: 'pointer', boxShadow: '0 2px 6px rgba(37,99,235,0.22)'
              }}
            >
              <Landmark size={15} />
              <span>Kas &amp; Rekening</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('expenses')}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '6px',
                background: '#dc2626', color: '#ffffff', border: 'none',
                borderRadius: '10px', padding: '8px 14px', fontSize: '12.5px', fontWeight: 800,
                cursor: 'pointer', boxShadow: '0 2px 6px rgba(220,38,38,0.22)'
              }}
            >
              <Wallet size={15} />
              <span>+ Catat Pengeluaran</span>
            </button>
            <button
              type="button"
              onClick={() => { fetchSales(); fetchProducts(); fetchSuppliers(); fetchExpensesFromServer().then(setExpenses); }}
              style={{
                background: '#ffffff', border: '1px solid #cbd5e1', color: '#334155',
                padding: '8px 14px', borderRadius: '10px', fontSize: '12.5px', fontWeight: 700,
                display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer',
                boxShadow: '0 1px 2px rgba(0,0,0,0.03)'
              }}
            >
              <RefreshCw size={13} />
              Segarkan
            </button>

            <button
              type="button"
              onClick={handleExportData}
              style={{
                background: '#0f172a', color: '#ffffff', border: 'none',
                borderRadius: '10px', padding: '8px 16px', fontSize: '12.5px', fontWeight: 700,
                display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer',
                boxShadow: '0 2px 8px rgba(15,23,42,0.2)'
              }}
            >
              <Download size={14} />
              Ekspor Laporan (Excel/PDF)
            </button>
          </div>
        )}
      </div>

      {/* =====================================================================
          2. ANALYTICS KPI CARDS (HANYA UNTUK LAPORAN PENJUALAN & HUTANG)
          ===================================================================== */}
      {activeTab !== 'apriori' && activeTab !== 'tax' && activeTab !== 'so-audit' && activeTab !== 'promo-sim' && activeTab !== 'attendance-shift' && (
        <div style={{
          display: 'grid',
          gridTemplateColumns: isMobileScreen ? 'repeat(2, 1fr)' : 'repeat(4, 1fr)',
          gap: isMobileScreen ? '10px' : '14px',
          marginBottom: '14px',
          flexShrink: 0
        }}>
          {/* Card 1: TOTAL PENDAPATAN */}
          <div style={{
            background: '#ffffff', borderRadius: '16px', padding: isMobileScreen ? '14px' : '16px',
            border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
            display: 'flex', flexDirection: 'column'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
              <span style={{ fontSize: '11px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
                TOTAL PENDAPATAN
              </span>
              <div style={{
                width: '36px', height: '36px', borderRadius: '10px',
                background: '#ecfdf5', display: 'flex', alignItems: 'center', justifyContent: 'center',
                color: '#10b981'
              }}>
                <TrendingUp size={18} />
              </div>
            </div>
            <div style={{ fontSize: isMobileScreen ? '18px' : '22px', fontWeight: 900, color: '#0f172a', lineHeight: 1.1 }}>
              {formatIDR(totalRevenue)}
            </div>
            <span style={{ fontSize: '11.5px', color: '#64748b', marginTop: '6px' }}>
              rata-rata: <strong>{formatIDR(avgPerNota)}</strong> / nota
            </span>
          </div>

          {/* Card 2: TOTAL LABA BERSIH */}
          <div style={{
            background: '#ffffff', borderRadius: '16px', padding: isMobileScreen ? '14px' : '16px',
            border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
            display: 'flex', flexDirection: 'column'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
              <span style={{ fontSize: '11px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
                TOTAL LABA BERSIH
              </span>
              <div style={{
                width: '36px', height: '36px', borderRadius: '10px',
                background: '#fffbeb', display: 'flex', alignItems: 'center', justifyContent: 'center',
                color: '#d97706'
              }}>
                <DollarSign size={18} />
              </div>
            </div>
            <div style={{ fontSize: isMobileScreen ? '18px' : '22px', fontWeight: 900, color: netProfitAfterExpenses >= 0 ? '#16a34a' : '#dc2626', lineHeight: 1.1 }}>
              {formatIDR(netProfitAfterExpenses)}
            </div>
            <span style={{ fontSize: '11px', color: '#64748b', marginTop: '6px' }}>
              {totalAllExpenses > 0 ? (
                <>
                  Kotor: <strong>{formatIDR(totalProfit)}</strong> • Ops: <strong style={{ color: '#dc2626' }}>−{formatIDR(totalAllExpenses)}</strong>
                </>
              ) : (
                <>
                  Margin Bersih: <strong style={{ color: marginPct >= 0 ? '#16a34a' : '#dc2626' }}>{marginPct.toFixed(1)}%</strong>
                </>
              )}
            </span>
          </div>

          {/* Card 3: TOTAL TRANSAKSI */}
          <div style={{
            background: '#ffffff', borderRadius: '16px', padding: isMobileScreen ? '14px' : '16px',
            border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
            display: 'flex', flexDirection: 'column'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
              <span style={{ fontSize: '11px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
                TOTAL TRANSAKSI
              </span>
              <div style={{
                width: '36px', height: '36px', borderRadius: '10px',
                background: '#eff6ff', display: 'flex', alignItems: 'center', justifyContent: 'center',
                color: '#3b82f6'
              }}>
                <CheckCircle2 size={18} />
              </div>
            </div>
            <div style={{ fontSize: isMobileScreen ? '18px' : '22px', fontWeight: 900, color: '#0f172a', lineHeight: 1.1 }}>
              {totalTransactions} <span style={{ fontSize: '13px', fontWeight: 600, color: '#64748b' }}>Nota</span>
            </div>
            {tempoSalesCount > 0 ? (
              <span style={{ fontSize: '11.5px', color: '#d97706', marginTop: '6px', fontWeight: 700 }}>
                ● {tempoSalesCount} Piutang Grosir ({formatIDR(totalCustomerReceivables)})
              </span>
            ) : (
              <span style={{ fontSize: '11.5px', color: '#16a34a', marginTop: '6px', fontWeight: 700 }}>
                ● 100% Lunas Terverifikasi
              </span>
            )}
          </div>

          {/* Card 4: KEWAJIBAN HUTANG SUPPLIER */}
          <div style={{
            background: '#ffffff', borderRadius: '16px', padding: isMobileScreen ? '14px' : '16px',
            border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
            display: 'flex', flexDirection: 'column'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
              <span style={{ fontSize: '11px', fontWeight: 800, color: '#e11d48', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
                HUTANG SUPPLIER
              </span>
              <div style={{
                width: '36px', height: '36px', borderRadius: '10px',
                background: '#fff1f2', display: 'flex', alignItems: 'center', justifyContent: 'center',
                color: '#e11d48'
              }}>
                <CreditCard size={18} />
              </div>
            </div>
            <div style={{ fontSize: isMobileScreen ? '18px' : '22px', fontWeight: 900, color: '#dc2626', lineHeight: 1.1 }}>
              {formatIDR(totalSupplierDebt)}
            </div>
            <span style={{ fontSize: '11.5px', color: '#94a3b8', marginTop: '6px' }}>
              {suppliersWithDebt.length} Vendor jatuh tempo
            </span>
          </div>
        </div>
      )}

      {/* =====================================================================
          3. SEGMENTED TABS (PENJUALAN, PERINGATAN STOK, HUTANG SUPPLIER)
          ===================================================================== */}
      <div style={{
        background: '#f1f5f9', padding: '4px', borderRadius: '12px',
        display: isMobileScreen ? 'flex' : 'inline-flex', gap: '4px', marginBottom: '14px', flexShrink: 0
      }}>
        {/* Tab 1: Laporan Penjualan */}
        <button
          type="button"
          onClick={() => setActiveTab('sales')}
          style={{
            flex: isMobileScreen ? 1.2 : 'initial', border: 'none',
            background: activeTab === 'sales' ? '#ffffff' : 'transparent',
            color: activeTab === 'sales' ? '#dc2626' : '#475569',
            borderRadius: '9px', padding: '7px 16px',
            fontSize: '12.5px', fontWeight: activeTab === 'sales' ? 800 : 600,
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
            cursor: 'pointer',
            boxShadow: activeTab === 'sales' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            transition: 'all 0.15s'
          }}
        >
          <span>Laporan Penjualan</span>
          <span style={{
            background: activeTab === 'sales' ? '#dc2626' : '#e2e8f0',
            color: activeTab === 'sales' ? '#ffffff' : '#64748b',
            borderRadius: '999px', padding: '1px 7px', fontSize: '10.5px', fontWeight: 700
          }}>
            {filteredSales.length}
          </span>
        </button>

        {/* Tab 1B: Pengeluaran Operasional */}
        <button
          type="button"
          onClick={() => setActiveTab('expenses')}
          style={{
            flex: isMobileScreen ? 1.1 : 'initial', border: 'none',
            background: activeTab === 'expenses' ? '#ffffff' : 'transparent',
            color: activeTab === 'expenses' ? '#dc2626' : '#475569',
            borderRadius: '9px', padding: '7px 16px',
            fontSize: '12.5px', fontWeight: activeTab === 'expenses' ? 800 : 600,
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
            cursor: 'pointer',
            boxShadow: activeTab === 'expenses' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            transition: 'all 0.15s'
          }}
        >
          <Wallet size={14} />
          <span>Pengeluaran</span>
          {expenses.length > 0 && (
            <span style={{
              background: activeTab === 'expenses' ? '#dc2626' : '#fee2e2',
              color: activeTab === 'expenses' ? '#ffffff' : '#dc2626',
              borderRadius: '999px', padding: '1px 7px', fontSize: '10.5px', fontWeight: 800
            }}>
              {expenses.length}
            </span>
          )}
        </button>

        {/* Tab 1C: Buku Kas & Multi-Rekening */}
        <button
          type="button"
          onClick={() => setActiveTab('cash-accounts')}
          style={{
            flex: isMobileScreen ? 1.1 : 'initial', border: 'none',
            background: activeTab === 'cash-accounts' ? '#ffffff' : 'transparent',
            color: activeTab === 'cash-accounts' ? '#2563eb' : '#475569',
            borderRadius: '9px', padding: '7px 15px',
            fontSize: '12.5px', fontWeight: activeTab === 'cash-accounts' ? 800 : 600,
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
            cursor: 'pointer',
            boxShadow: activeTab === 'cash-accounts' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            transition: 'all 0.15s'
          }}
        >
          <Landmark size={14} />
          <span>Kas &amp; Rekening</span>
          {cashAccounts.length > 0 && (
            <span style={{
              background: activeTab === 'cash-accounts' ? '#2563eb' : '#dbeafe',
              color: activeTab === 'cash-accounts' ? '#ffffff' : '#1d4ed8',
              borderRadius: '999px', padding: '1px 7px', fontSize: '10.5px', fontWeight: 800
            }}>
              {cashAccounts.length}
            </span>
          )}
        </button>

        {/* Tab 2: Peringatan Stok */}
        <button
          type="button"
          onClick={() => setActiveTab('low-stock')}
          style={{
            flex: isMobileScreen ? 1.1 : 'initial', border: 'none',
            background: activeTab === 'low-stock' ? '#ffffff' : 'transparent',
            color: activeTab === 'low-stock' ? '#dc2626' : '#475569',
            borderRadius: '9px', padding: '7px 16px',
            fontSize: '12.5px', fontWeight: activeTab === 'low-stock' ? 800 : 600,
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
            cursor: 'pointer',
            boxShadow: activeTab === 'low-stock' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            transition: 'all 0.15s'
          }}
        >
          <span>Peringatan Stok</span>
          {lowStockItems.length > 0 && (
            <span style={{
              background: '#fee2e2', color: '#dc2626',
              borderRadius: '999px', padding: '1px 7px', fontSize: '10.5px', fontWeight: 800
            }}>
              {lowStockItems.length}
            </span>
          )}
        </button>

        {/* Tab 3: Hutang Supplier */}
        <button
          type="button"
          onClick={() => setActiveTab('supplier-debts')}
          style={{
            flex: isMobileScreen ? 1.1 : 'initial', border: 'none',
            background: activeTab === 'supplier-debts' ? '#ffffff' : 'transparent',
            color: activeTab === 'supplier-debts' ? '#dc2626' : '#475569',
            borderRadius: '9px', padding: '7px 16px',
            fontSize: '12.5px', fontWeight: activeTab === 'supplier-debts' ? 800 : 600,
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
            cursor: 'pointer',
            boxShadow: activeTab === 'supplier-debts' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            transition: 'all 0.15s'
          }}
        >
          <span>Hutang Supplier</span>
          {suppliersWithDebt.length > 0 && (
            <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: '#dc2626' }} />
          )}
        </button>

        {/* Tab 4: Pola Pembelian (AI Apriori) */}
        <button
          type="button"
          onClick={() => setActiveTab('apriori')}
          style={{
            flex: isMobileScreen ? 1.2 : 'initial', border: 'none',
            background: activeTab === 'apriori' ? '#ffffff' : 'transparent',
            color: activeTab === 'apriori' ? '#dc2626' : '#475569',
            borderRadius: '9px', padding: '7px 16px',
            fontSize: '12.5px', fontWeight: activeTab === 'apriori' ? 800 : 600,
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
            cursor: 'pointer',
            boxShadow: activeTab === 'apriori' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            transition: 'all 0.15s'
          }}
        >
          <Sparkles size={14} className={activeTab === 'apriori' ? 'text-amber-500' : 'text-slate-400'} />
          <span>Pola Pembelian (AI)</span>
          <span style={{
            fontSize: '10px', fontWeight: 800, padding: '1px 6px', borderRadius: '999px',
            background: activeTab === 'apriori' ? '#fef3c7' : '#f1f5f9',
            color: activeTab === 'apriori' ? '#b45309' : '#64748b'
          }}>
            Apriori
          </span>
        </button>

        {/* Tab 5: Pajak & e-Tax (UMKM PP 55/2022 & Korporasi PKP + Audit Zero-Fraud) */}
        <button
          type="button"
          onClick={() => setActiveTab('tax')}
          style={{
            flex: isMobileScreen ? 1.2 : 'initial', border: 'none',
            background: activeTab === 'tax' ? '#ffffff' : 'transparent',
            color: activeTab === 'tax' ? '#059669' : '#475569',
            borderRadius: '9px', padding: '7px 14px',
            fontSize: '12.5px', fontWeight: activeTab === 'tax' ? 800 : 600,
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
            cursor: 'pointer',
            boxShadow: activeTab === 'tax' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            transition: 'all 0.15s'
          }}
        >
          <ShieldCheck size={14} color={activeTab === 'tax' ? '#059669' : '#64748b'} />
          <span>Pajak &amp; e-Tax</span>
        </button>

        {/* Tab 6: Audit Blind SO & NBH Real-Time */}
        <button
          type="button"
          onClick={() => setActiveTab('so-audit')}
          style={{
            flex: isMobileScreen ? 1.2 : 'initial', border: 'none',
            background: activeTab === 'so-audit' ? '#ffffff' : 'transparent',
            color: activeTab === 'so-audit' ? '#dc2626' : '#475569',
            borderRadius: '9px', padding: '7px 14px',
            fontSize: '12.5px', fontWeight: activeTab === 'so-audit' ? 800 : 600,
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
            cursor: 'pointer',
            boxShadow: activeTab === 'so-audit' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            transition: 'all 0.15s'
          }}
        >
          <ClipboardCheck size={14} color={activeTab === 'so-audit' ? '#dc2626' : '#64748b'} />
          <span>Audit SO &amp; NBH</span>
        </button>

        {/* Tab 7: AI Simulator Promo & 100 Pembeli (Founder Skill) */}
        <button
          type="button"
          onClick={() => setActiveTab('promo-sim')}
          style={{
            flex: isMobileScreen ? 1.2 : 'initial', border: 'none',
            background: activeTab === 'promo-sim' ? '#ffffff' : 'transparent',
            color: activeTab === 'promo-sim' ? '#7c3aed' : '#475569',
            borderRadius: '9px', padding: '7px 14px',
            fontSize: '12.5px', fontWeight: activeTab === 'promo-sim' ? 800 : 600,
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
            cursor: 'pointer',
            boxShadow: activeTab === 'promo-sim' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            transition: 'all 0.15s'
          }}
        >
          <Sparkles size={14} color={activeTab === 'promo-sim' ? '#7c3aed' : '#64748b'} />
          <span>Simulator 100 Pembeli</span>
        </button>

        {/* Tab 8: Absensi QR & Laporan Per Shift */}
        <button
          type="button"
          onClick={() => setActiveTab('attendance-shift')}
          style={{
            flex: isMobileScreen ? 1.2 : 'initial', border: 'none',
            background: activeTab === 'attendance-shift' ? '#ffffff' : 'transparent',
            color: activeTab === 'attendance-shift' ? '#0369a1' : '#475569',
            borderRadius: '9px', padding: '7px 14px',
            fontSize: '12.5px', fontWeight: activeTab === 'attendance-shift' ? 800 : 600,
            display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
            cursor: 'pointer',
            boxShadow: activeTab === 'attendance-shift' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
            transition: 'all 0.15s'
          }}
        >
          <Wallet size={14} color={activeTab === 'attendance-shift' ? '#0369a1' : '#64748b'} />
          <span>Absensi &amp; Shift</span>
        </button>
      </div>

      {/* =====================================================================
          TAB 1: LAPORAN PENJUALAN
          ===================================================================== */}
      {activeTab === 'sales' && (
        !isMobileScreen ? (
          /* -----------------------------------------------------------------
             DESKTOP VIEW: FULL-WIDTH COMPREHENSIVE DATA TABLE (MODE DESKTOP)
             ----------------------------------------------------------------- */
          <div className="desktop-table-view" style={{
            background: '#ffffff', borderRadius: '16px', border: '1px solid #e2e8f0',
            boxShadow: '0 2px 8px rgba(0,0,0,0.03)', overflow: 'hidden',
            display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0
          }}>
            {/* Desktop Table Toolbar */}
            <div style={{
              padding: '12px 18px', borderBottom: '1px solid #f1f5f9', background: '#ffffff',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', flexShrink: 0
            }}>
              {/* Search input */}
              <div style={{ position: 'relative', width: '280px', maxWidth: '100%' }}>
                <Search size={15} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                <input
                  type="text"
                  placeholder="Cari invoice, pelanggan, kasir..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  style={{
                    width: '100%', paddingLeft: '34px', paddingRight: searchQuery ? '30px' : '10px',
                    height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1',
                    fontSize: '12.5px', color: '#0f172a', background: '#ffffff'
                  }}
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              {/* Date Presets */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '11px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>Periode</span>
                <div style={{ display: 'flex', background: '#f1f5f9', padding: '2px', borderRadius: '8px', gap: '2px' }}>
                  <button
                    type="button"
                    onClick={() => setPresetRange('ALL')}
                    style={{
                      border: 'none', padding: '4px 10px', borderRadius: '6px', fontSize: '11.5px',
                      fontWeight: !startDate && !endDate ? 800 : 600, cursor: 'pointer',
                      background: !startDate && !endDate ? '#ffffff' : 'transparent',
                      color: !startDate && !endDate ? '#dc2626' : '#64748b'
                    }}
                  >
                    Semua
                  </button>
                  <button
                    type="button"
                    onClick={() => setPresetRange('TODAY')}
                    style={{
                      border: 'none', padding: '4px 10px', borderRadius: '6px', fontSize: '11.5px',
                      fontWeight: startDate === todayStr && endDate === todayStr ? 800 : 600, cursor: 'pointer',
                      background: startDate === todayStr && endDate === todayStr ? '#ffffff' : 'transparent',
                      color: startDate === todayStr && endDate === todayStr ? '#dc2626' : '#64748b'
                    }}
                  >
                    Hari Ini
                  </button>
                  <button
                    type="button"
                    onClick={() => setPresetRange('7D')}
                    style={{
                      border: 'none', padding: '4px 10px', borderRadius: '6px', fontSize: '11.5px',
                      fontWeight: startDate === date7Str && endDate === todayStr ? 800 : 600, cursor: 'pointer',
                      background: startDate === date7Str && endDate === todayStr ? '#ffffff' : 'transparent',
                      color: startDate === date7Str && endDate === todayStr ? '#dc2626' : '#64748b'
                    }}
                  >
                    7 Hari
                  </button>
                  <button
                    type="button"
                    onClick={() => setPresetRange('30D')}
                    style={{
                      border: 'none', padding: '4px 10px', borderRadius: '6px', fontSize: '11.5px',
                      fontWeight: startDate === date30Str && endDate === todayStr ? 800 : 600, cursor: 'pointer',
                      background: startDate === date30Str && endDate === todayStr ? '#ffffff' : 'transparent',
                      color: startDate === date30Str && endDate === todayStr ? '#dc2626' : '#64748b'
                    }}
                  >
                    30 Hari
                  </button>
                </div>
              </div>

              {/* Custom Date Inputs */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  style={{
                    border: '1px solid #cbd5e1', borderRadius: '8px',
                    height: '34px', padding: '0 8px', fontSize: '12px', color: '#0f172a'
                  }}
                />
                <span style={{ color: '#94a3b8', fontSize: '12px' }}>—</span>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  style={{
                    border: '1px solid #cbd5e1', borderRadius: '8px',
                    height: '34px', padding: '0 8px', fontSize: '12px', color: '#0f172a'
                  }}
                />
              </div>

              {/* Special Price Filter Button */}
              <button
                type="button"
                onClick={() => setSpecialPriceOnly(!specialPriceOnly)}
                style={{
                  border: specialPriceOnly ? '1.5px solid #f59e0b' : '1px solid #cbd5e1',
                  borderRadius: '8px',
                  height: '34px',
                  padding: '0 11px',
                  fontSize: '12px',
                  fontWeight: 700,
                  background: specialPriceOnly ? '#fef3c7' : '#ffffff',
                  color: specialPriceOnly ? '#b45309' : '#475569',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease'
                }}
                title="Filter transaksi dengan Special Price / Input Manual"
              >
                <Tag size={13} color={specialPriceOnly ? '#b45309' : '#64748b'} />
                <span>Special Price ({totalSpecialPriceTx})</span>
              </button>

              {totalLossTx > 0 && (
                <button
                  type="button"
                  onClick={() => setLossOnly(!lossOnly)}
                  style={{
                    border: lossOnly ? '1.5px solid #dc2626' : '1px solid #fca5a5',
                    borderRadius: '8px',
                    height: '34px',
                    padding: '0 11px',
                    fontSize: '12px',
                    fontWeight: 800,
                    background: lossOnly ? '#dc2626' : '#fef2f2',
                    color: lossOnly ? '#ffffff' : '#b91c1c',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '5px',
                    cursor: 'pointer',
                  }}
                  title="Tampilkan nota yang HPP/Modal produknya tertulis lebih tinggi dari Harga Jual"
                >
                  <AlertTriangle size={13} />
                  <span>Cek HPP / Minus ({totalLossTx})</span>
                </button>
              )}

              {/* Wholesale Filter Button */}
              <button
                type="button"
                onClick={() => setWholesaleOnly(!wholesaleOnly)}
                style={{
                  border: wholesaleOnly ? '1.5px solid #0284c7' : '1px solid #cbd5e1',
                  borderRadius: '8px',
                  height: '34px',
                  padding: '0 11px',
                  fontSize: '12px',
                  fontWeight: 700,
                  background: wholesaleOnly ? '#e0f2fe' : '#ffffff',
                  color: wholesaleOnly ? '#0369a1' : '#475569',
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '6px',
                  cursor: 'pointer',
                  transition: 'all 0.15s ease'
                }}
                title="Filter transaksi dengan Penjualan Grosir / Kartonan"
              >
                <Package size={13} color={wholesaleOnly ? '#0369a1' : '#64748b'} />
                <span>Grosir ({totalWholesaleTx})</span>
              </button>

              {/* Status Filter */}
              <select
                value={salesStatusFilter}
                onChange={(e) => setSalesStatusFilter(e.target.value as any)}
                style={{
                  border: '1px solid #cbd5e1', borderRadius: '8px',
                  height: '34px', padding: '0 10px', fontSize: '12px', background: '#ffffff', color: '#1e293b', fontWeight: 600
                }}
              >
                <option value="ALL">Semua Status Nota</option>
                <option value="PAID">Lunas Saja</option>
                <option value="TEMPO">Tempo / Cicilan (Piutang)</option>
                <option value="RETURN">Ada Retur</option>
                <option value="VOID">Dibatalkan (VOID)</option>
              </select>

              {/* Payment Method filter */}
              <select
                value={paymentMethod}
                onChange={(e) => setPaymentMethod(e.target.value)}
                style={{
                  border: '1px solid #cbd5e1', borderRadius: '8px',
                  height: '34px', padding: '0 10px', fontSize: '12px', background: '#ffffff', color: '#1e293b'
                }}
              >
                <option value="ALL">Semua Metode Bayar</option>
                <option value="TUNAI">TUNAI</option>
                <option value="QRIS">QRIS</option>
                <option value="EDC">DEBIT / EDC</option>
                <option value="TEMPO">TEMPO / GROSIR</option>
                <option value="KUPON">KUPON</option>
              </select>

              {/* Sort by */}
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as 'latest' | 'oldest')}
                style={{
                  border: '1px solid #cbd5e1', borderRadius: '8px',
                  height: '34px', padding: '0 10px', fontSize: '12px', background: '#ffffff', color: '#1e293b'
                }}
              >
                <option value="latest">Terbaru (Desc)</option>
                <option value="oldest">Terlama (Asc)</option>
              </select>

              {/* Counter Badge */}
              <span style={{
                background: '#f8fafc', color: '#64748b', border: '1px solid #e2e8f0',
                borderRadius: '999px', padding: '4px 12px', fontSize: '11.5px', fontWeight: 700
              }}>
                {filteredSales.length} Nota Terbit
              </span>
            </div>

            {/* Desktop Table View */}
            <div
              onScroll={(e) => {
                const el = e.currentTarget;
                if (el.scrollTop + el.clientHeight >= el.scrollHeight - 260) {
                  setVisibleSalesLimit((prev) => (prev < filteredSales.length ? prev + 120 : prev));
                }
              }}
              style={{ width: '100%', flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}
            >
              <table style={{ width: '100%', minWidth: '1200px', borderCollapse: 'collapse', textAlign: 'left' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', position: 'sticky', top: 0, zIndex: 10 }}>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', width: '170px' }}>NO. INVOICE</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', width: '150px' }}>TANGGAL & WAKTU</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', width: '150px' }}>KASIR</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', width: '170px' }}>PELANGGAN</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px' }}>ITEMS DIBELI</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', textAlign: 'center', width: '120px' }}>METODE</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', textAlign: 'right', width: '190px' }}>TOTAL & PEMBAYARAN</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', textAlign: 'right', width: '150px' }}>LABA BERSIH</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', textAlign: 'center', width: '90px' }}>STATUS</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', textAlign: 'center', width: '130px' }}>AKSI</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredSales.length === 0 ? (
                    <tr>
                      <td colSpan={10} style={{ textAlign: 'center', padding: '60px 20px', color: '#64748b' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '8px' }}>
                          <FileSpreadsheet size={44} style={{ opacity: 0.2 }} />
                          <div style={{ fontSize: '15px', fontWeight: 700, color: '#334155' }}>Data Penjualan Tidak Ditemukan</div>
                          <div style={{ fontSize: '13px', color: '#94a3b8' }}>Tidak ada transaksi penjualan yang cocok dengan filter atau rentang tanggal saat ini.</div>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    <>
                    {filteredSales.slice(0, visibleSalesLimit).map((sale, idx) => {
                      const cashier = sale.employeeName || 'Administrator';
                      const marginPercent = sale.subtotal ? (sale.profitMargin / sale.subtotal) * 100 : 0;
                      const itemCount = (sale.items || []).reduce((acc, it) => acc + (it.qty || 1), 0);

                      const methodColor = 
                        sale.paymentMethod === 'TUNAI' ? { bg: '#ecfdf5', text: '#059669', border: '#a7f3d0' } :
                        sale.paymentMethod === 'QRIS' ? { bg: '#f5f3ff', text: '#7c3aed', border: '#ddd6fe' } :
                        { bg: '#eff6ff', text: '#2563eb', border: '#bfdbfe' };

                      return (
                        <tr
                          key={sale.id}
                          style={{
                            borderBottom: '1px solid #f1f5f9',
                            background: idx % 2 === 1 ? '#fafbfc' : 'transparent',
                            transition: 'background-color 0.15s ease'
                          }}
                          onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = '#f1f5f9')}
                          onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = idx % 2 === 1 ? '#fafbfc' : 'transparent')}
                        >
                          {/* No. Invoice */}
                          <td style={{ padding: '12px 16px', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', background: '#f8fafc', padding: '3px 8px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
                              <span 
                                onClick={() => setSelectedSaleDetail(sale)}
                                style={{ fontFamily: 'monospace', fontWeight: 800, color: '#0f172a', fontSize: '12px', cursor: 'pointer', textDecoration: 'underline' }}
                                title="Klik untuk lihat detail transaksi"
                              >
                                {sale.id}
                              </span>
                              <button
                                type="button"
                                onClick={() => copyToClipboard(sale.id)}
                                title="Salin No. Invoice"
                                style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8', padding: '2px' }}
                              >
                                {copiedId === sale.id ? <Check size={12} color="#16a34a" /> : <Copy size={12} />}
                              </button>
                            </div>
                            <div style={{ fontSize: '10.5px', color: '#94a3b8', marginTop: '3px' }}>
                              {itemCount} unit item
                            </div>
                          </td>

                          {/* Tanggal & Waktu */}
                          <td style={{ padding: '12px 16px', whiteSpace: 'nowrap' }}>
                            <div style={{ fontWeight: 700, color: '#0f172a', fontSize: '12.5px' }}>
                              {new Date(sale.date).toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' })}
                            </div>
                            <div style={{ fontSize: '11px', color: '#94a3b8', marginTop: '2px' }}>
                              {new Date(sale.date).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} WIB
                            </div>
                          </td>

                          {/* Kasir (ringkas tanpa UUID panjang agar kolom Aksi tidak terpotong) */}
                          <td style={{ padding: '12px 12px', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
                              <div style={{
                                width: '24px', height: '24px', borderRadius: '50%',
                                background: '#e0e7ff', color: '#4338ca', fontWeight: 800, fontSize: '10.5px',
                                display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
                              }}>
                                {initials(cashier)}
                              </div>
                              <div style={{ fontWeight: 700, fontSize: '12px', color: '#0f172a', maxWidth: '115px', overflow: 'hidden', textOverflow: 'ellipsis' }} title={`${cashier}${sale.employeeId ? ` (${sale.employeeId})` : ''}`}>
                                {cashier}
                              </div>
                            </div>
                          </td>

                          {/* Pelanggan */}
                          <td style={{ padding: '12px 16px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                              <div style={{
                                width: '26px', height: '26px', borderRadius: '50%',
                                background: sale.customerName && sale.customerName !== 'Umum (Guest)' ? '#fef3c7' : '#f1f5f9',
                                color: sale.customerName && sale.customerName !== 'Umum (Guest)' ? '#b45309' : '#64748b',
                                fontWeight: 800, fontSize: '11px', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
                              }}>
                                {initials(sale.customerName || 'U')}
                              </div>
                              <div style={{ minWidth: 0 }}>
                                <div style={{ fontWeight: 700, fontSize: '12.5px', color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '140px' }}>
                                  {sale.customerName || 'Umum (Guest)'}
                                </div>
                                <div style={{ fontSize: '10.5px', color: '#94a3b8' }}>
                                  {sale.customerPhone || (sale.customerId ? `ID: ${sale.customerId.slice(0, 8)}...` : 'Tanpa Member')}
                                </div>
                              </div>
                            </div>
                          </td>

                          {/* Items Dibeli */}
                          <td style={{ padding: '12px 16px' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
                              {(sale.items || []).slice(0, 2).map((it, i) => (
                                <div key={i} style={{ fontSize: '12px', color: '#334155' }}>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                    <span style={{ fontWeight: 800, color: '#0f172a' }}>{it.qty}x</span>
                                    <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', maxWidth: '170px' }}>
                                      {it.name}{it.variantName ? ` - ${it.variantName}` : ''}
                                    </span>
                                    {it.isCustomPrice && (
                                      <span style={{
                                        background: '#fef3c7', color: '#b45309', border: '1px solid #fde68a',
                                        borderRadius: '4px', padding: '1px 5px', fontSize: '9.5px', fontWeight: 800,
                                        display: 'inline-flex', alignItems: 'center', gap: '2px', flexShrink: 0
                                      }}>
                                        <Tag size={9} /> Special
                                      </span>
                                    )}
                                  </div>
                                  {it.isCustomPrice && (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: '5px', fontSize: '10.5px', marginTop: '1px', paddingLeft: '18px' }}>
                                      {it.originalPrice && it.originalPrice !== it.price && (
                                        <span style={{ textDecoration: 'line-through', color: '#94a3b8' }}>
                                          {formatIDR(it.originalPrice)}
                                        </span>
                                      )}
                                      <span style={{ color: '#b45309', fontWeight: 700 }}>
                                        {formatIDR(it.price)}
                                      </span>
                                      {it.customPriceNote && (
                                        <span style={{ color: '#78350f', fontStyle: 'italic', fontSize: '10px' }}>
                                          ({it.customPriceNote})
                                        </span>
                                      )}
                                    </div>
                                  )}
                                </div>
                              ))}
                              {(sale.items || []).length > 2 && (
                                <button
                                  type="button"
                                  onClick={() => setSelectedSaleDetail(sale)}
                                  style={{
                                    border: 'none', background: 'none', padding: 0,
                                    fontSize: '11px', color: '#2563eb', fontWeight: 600,
                                    cursor: 'pointer', textAlign: 'left'
                                  }}
                                >
                                  +{(sale.items || []).length - 2} produk lainnya...
                                </button>
                              )}
                              {sale.hasWholesale && (
                                <div style={{
                                  display: 'inline-flex', alignItems: 'center', gap: '4px',
                                  background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd',
                                  borderRadius: '4px', padding: '1px 6px', fontSize: '10px', fontWeight: 800, width: 'fit-content'
                                }}>
                                  <Package size={10} /> Transaksi Grosir
                                </div>
                              )}
                              {sale.hasSpecialPrice && !sale.hasWholesale && (
                                <div style={{
                                  display: 'inline-flex', alignItems: 'center', gap: '4px',
                                  background: '#fffbeb', color: '#b45309', border: '1px dashed #fcd34d',
                                  borderRadius: '4px', padding: '1px 6px', fontSize: '10px', fontWeight: 700, width: 'fit-content'
                                }}>
                                  <Tag size={10} /> Ada Item Harga Manual
                                </div>
                              )}
                            </div>
                          </td>

                          {/* Metode Bayar + Tujuan Rekening / Kas */}
                          <td style={{ padding: '12px 12px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '3px' }}>
                              <span style={{
                                background: methodColor.bg, color: methodColor.text, border: `1px solid ${methodColor.border}`,
                                padding: '3px 10px', borderRadius: '999px', fontSize: '11px', fontWeight: 800
                              }}>
                                {sale.paymentMethod || 'TUNAI'}
                              </span>
                              {sale.status !== 'VOID' && (sale.paymentMethod || '').toUpperCase() !== 'TEMPO' && (
                                <span style={{ fontSize: '10px', color: '#64748b', fontWeight: 600, maxWidth: '110px', overflow: 'hidden', textOverflow: 'ellipsis' }} title={`Masuk ke: ${resolveSaleAccountLabel(sale)}`}>
                                  → {resolveSaleAccountLabel(sale)}
                                </span>
                              )}
                            </div>
                          </td>

                          {/* Total Omzet & Rincian Bayar / Kembalian */}
                          <td style={{ padding: '12px 16px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                            {(() => {
                              const effTotal = sale.total || sale.subtotal || 0;
                              const isCashSale = (sale.paymentMethod || 'TUNAI').toUpperCase() === 'TUNAI';
                              const tenderedVal = sale.tendered != null ? Number(sale.tendered) : effTotal;
                              const changeVal = sale.change != null ? Math.max(0, Number(sale.change)) : Math.max(0, tenderedVal - effTotal);
                              return (
                                <>
                                  <div style={{ fontWeight: 900, fontSize: '13.5px', color: '#0f172a' }}>
                                    {formatIDR(effTotal)}
                                  </div>
                                  {sale.status !== 'VOID' && isCashSale && sale.paymentStatus !== 'UNPAID' && (
                                    <div style={{ fontSize: '10.5px', color: '#475569', marginTop: '2px', display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '1px' }}>
                                      <span>Diterima: <strong style={{ color: '#0f172a' }}>{formatIDR(tenderedVal)}</strong></span>
                                      {changeVal > 0 ? (
                                        <span style={{ color: '#d97706', fontWeight: 800 }}>
                                          Kembali: {formatIDR(changeVal)}
                                        </span>
                                      ) : (
                                        <span style={{ color: '#16a34a', fontWeight: 700 }}>Uang Pas (Rp 0)</span>
                                      )}
                                    </div>
                                  )}
                                  {sale.status !== 'VOID' && !isCashSale && sale.paymentStatus !== 'UNPAID' && sale.paymentStatus !== 'PARTIAL' && (
                                    <div style={{ fontSize: '10.5px', color: '#0284c7', fontWeight: 700, marginTop: '2px' }}>
                                      Dibayar Penuh
                                    </div>
                                  )}
                                </>
                              );
                            })()}
                          </td>

                          {/* Laba Bersih & Modal (HPP) */}
                          <td style={{ padding: '12px 14px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                            {(() => {
                              const profVal = Math.round(sale.profitMargin || 0);
                              const isLoss = profVal < 0;
                              const hppCost = Math.round(sale.totalPurchasePrice ?? Math.max(0, (sale.total || sale.subtotal || 0) - profVal));
                              return (
                                <>
                                  <div style={{ fontWeight: 900, fontSize: '13px', color: isLoss ? '#dc2626' : '#16a34a' }}>
                                    {formatSignedIDR(profVal)}
                                  </div>
                                  <div style={{ fontSize: '10px', color: isLoss ? '#b91c1c' : '#059669', fontWeight: 700 }}>
                                    Margin {marginPercent.toFixed(1)}%
                                  </div>
                                  <div style={{ fontSize: '10px', color: '#64748b', fontWeight: 600 }}>
                                    Modal: {formatIDR(hppCost)}
                                  </div>
                                  {isLoss && (sale as any).lossItemNames?.length > 0 && (
                                    <div
                                      style={{
                                        marginTop: '3px',
                                        fontSize: '9.5px',
                                        fontWeight: 800,
                                        color: '#b91c1c',
                                        background: '#fef2f2',
                                        border: '1px solid #fecaca',
                                        borderRadius: '4px',
                                        padding: '1px 5px',
                                        maxWidth: '150px',
                                        overflow: 'hidden',
                                        textOverflow: 'ellipsis',
                                        marginLeft: 'auto',
                                      }}
                                      title={`HPP produk lebih besar dari Harga Jual: ${(sale as any).lossItemNames.join(', ')}`}
                                    >
                                      ⚠️ Cek HPP: {(sale as any).lossItemNames[0]}
                                    </div>
                                  )}
                                </>
                              );
                            })()}
                          </td>

                          {/* Status */}
                          <td style={{ padding: '12px 16px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                            {sale.status === 'VOID' ? (
                              <span style={{
                                background: '#fee2e2', color: '#dc2626', border: '1px solid #fecaca',
                                fontSize: '11px', fontWeight: 800, padding: '2px 8px', borderRadius: '6px'
                              }}>
                                BATAL (VOID)
                              </span>
                            ) : sale.paymentStatus === 'PARTIAL' ? (
                              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px' }}>
                                <span style={{
                                  background: '#fef3c7', color: '#b45309', border: '1px solid #fde68a',
                                  fontSize: '10.5px', fontWeight: 800, padding: '2px 8px', borderRadius: '6px'
                                }}>
                                  CICILAN
                                </span>
                                <span style={{ fontSize: '10px', color: '#dc2626', fontWeight: 700 }}>
                                  Sisa: {formatIDR(sale.remainingAmount != null ? sale.remainingAmount : Math.max(0, (sale.total || 0) - (sale.paidAmount || 0)))}
                                </span>
                              </div>
                            ) : sale.paymentStatus === 'UNPAID' ? (
                              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '2px' }}>
                                <span style={{
                                  background: '#fee2e2', color: '#b91c1c', border: '1px solid #fca5a5',
                                  fontSize: '10.5px', fontWeight: 800, padding: '2px 8px', borderRadius: '6px'
                                }}>
                                  TEMPO
                                </span>
                                <span style={{ fontSize: '10px', color: '#dc2626', fontWeight: 700 }}>
                                  Sisa: {formatIDR(sale.remainingAmount != null ? sale.remainingAmount : Math.max(0, (sale.total || 0) - (sale.paidAmount || 0)))}
                                </span>
                              </div>
                            ) : (
                              <span style={{
                                background: '#dcfce7', color: '#15803d', fontSize: '11px', fontWeight: 800,
                                padding: '2px 8px', borderRadius: '6px'
                              }}>
                                LUNAS
                              </span>
                            )}
                            {sale.returns && sale.returns.length > 0 && (
                              <div style={{
                                marginTop: '3px', fontSize: '9.5px', fontWeight: 800,
                                background: '#f3e8ff', color: '#7e22ce', padding: '1px 6px', borderRadius: '4px'
                              }}>
                                RETUR ({sale.returns.length})
                              </div>
                            )}
                          </td>

                          {/* Aksi: Detail, Edit, Retur, Cicil, Cetak */}
                          <td style={{ padding: '12px 16px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px' }}>
                              <button
                                type="button"
                                onClick={() => setSelectedSaleDetail(sale)}
                                style={{
                                  background: '#f8fafc', border: '1px solid #cbd5e1', color: '#0f172a',
                                  borderRadius: '8px', padding: '5px 8px', fontSize: '11.5px', fontWeight: 700,
                                  display: 'inline-flex', alignItems: 'center', gap: '4px', cursor: 'pointer'
                                }}
                                title="Lihat Detail Transaksi"
                              >
                                <Eye size={13} /> Detail
                              </button>

                              {sale.status !== 'VOID' && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => void requestEditInvoice(sale)}
                                    style={{
                                      background: '#eff6ff', border: '1px solid #bfdbfe', color: '#2563eb',
                                      borderRadius: '8px', padding: '5px 7px', fontSize: '11.5px', fontWeight: 700,
                                      display: 'inline-flex', alignItems: 'center', cursor: 'pointer'
                                    }}
                                    title="Edit Invoice / Koreksi Transaksi (Wajib OTP Admin)"
                                  >
                                    <Edit3 size={13} />
                                  </button>

                                  <button
                                    type="button"
                                    onClick={() => void requestReturnInvoice(sale)}
                                    style={{
                                      background: '#fff7ed', border: '1px solid #fdba74', color: '#c2410c',
                                      borderRadius: '8px', padding: '5px 7px', fontSize: '11.5px', fontWeight: 700,
                                      display: 'inline-flex', alignItems: 'center', cursor: 'pointer'
                                    }}
                                    title="Retur Barang (Wajib OTP Admin)"
                                  >
                                    <RotateCcw size={13} />
                                  </button>

                                  {(sale.paymentStatus === 'PARTIAL' || sale.paymentStatus === 'UNPAID') && (
                                    <button
                                      type="button"
                                      onClick={() => setPaymentSale(sale)}
                                      style={{
                                        background: '#ecfdf5', border: '1px solid #a7f3d0', color: '#059669',
                                        borderRadius: '8px', padding: '5px 7px', fontSize: '11.5px', fontWeight: 700,
                                        display: 'inline-flex', alignItems: 'center', cursor: 'pointer'
                                      }}
                                      title="Bayar Cicilan / Pelunasan"
                                    >
                                      <CreditCard size={13} />
                                    </button>
                                  )}
                                </>
                              )}

                              <button
                                type="button"
                                onClick={() => setReprint({ sale, options: { storeName: appName, customerName: sale.customerName, taxEnabled, taxRate } })}
                                style={{
                                  background: '#f8fafc', border: '1px solid #cbd5e1', color: '#0f172a',
                                  borderRadius: '8px', padding: '5px 7px', fontSize: '11.5px', fontWeight: 700,
                                  display: 'inline-flex', alignItems: 'center', cursor: 'pointer'
                                }}
                                title="Cetak Ulang Struk"
                              >
                                <Printer size={13} />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                    {filteredSales.length > visibleSalesLimit && (
                      <tr>
                        <td colSpan={10} style={{ textAlign: 'center', padding: '14px', background: '#f8fafc' }}>
                          <button
                            type="button"
                            onClick={() => setVisibleSalesLimit((prev) => prev + 120)}
                            style={{
                              background: '#ffffff', border: '1px solid #cbd5e1', color: '#334155',
                              padding: '6px 14px', borderRadius: '8px', fontSize: '12px', fontWeight: 700, cursor: 'pointer', marginRight: '8px'
                            }}
                          >
                            Muat 120 Nota Lagi ({filteredSales.length - visibleSalesLimit} tersisa)
                          </button>
                          <button
                            type="button"
                            onClick={() => setVisibleSalesLimit(filteredSales.length)}
                            style={{
                              background: '#0f172a', border: 'none', color: '#ffffff',
                              padding: '6px 14px', borderRadius: '8px', fontSize: '12px', fontWeight: 700, cursor: 'pointer'
                            }}
                          >
                            Tampilkan Semua ({filteredSales.length} Nota)
                          </button>
                        </td>
                      </tr>
                    )}
                    </>
                  )}
                </tbody>
              </table>
            </div>

            {/* Desktop Table Summary Footer: Omzet, Modal, Laba, Arus Kas Tunai, & Pecahan Metode Bayar */}
            {filteredSales.length > 0 && (
              <div style={{
                padding: '12px 18px', borderTop: '1px solid #e2e8f0', background: '#f8fafc',
                display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '12px', color: '#64748b'
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 800, color: '#0f172a' }}>Ringkasan Sesi:</span>
                    <span>Total Omzet: <strong style={{ color: '#0f172a' }}>{formatIDR(filteredTotals.rev)}</strong></span>
                    <span>Total Modal (HPP): <strong style={{ color: '#475569' }}>{formatIDR(filteredTotals.totalCost)}</strong></span>
                    <span>Total Laba: <strong style={{ color: filteredTotals.prof >= 0 ? '#16a34a' : '#dc2626' }}>{formatSignedIDR(filteredTotals.prof)}</strong></span>
                    {filteredTotals.cashCount > 0 && (
                      <>
                        <span style={{ color: '#cbd5e1' }}>|</span>
                        <span>Tunai Diterima: <strong style={{ color: '#0f172a' }}>{formatIDR(filteredTotals.totalTenderedCash)}</strong></span>
                        <span>Kembalian: <strong style={{ color: '#d97706' }}>{formatIDR(filteredTotals.totalChangeCash)}</strong></span>
                        <span>Kas Tunai Bersih: <strong style={{ color: '#0284c7' }}>{formatIDR(filteredTotals.netCashIn)}</strong></span>
                      </>
                    )}
                  </div>
                  <span style={{ fontWeight: 700, color: '#334155' }}>
                    {filteredSales.length} Transaksi Selesai
                  </span>
                </div>

                {/* Pecahan Rekap per Metode Bayar (agar selisih Omzet vs Tunai 100% transparan) */}
                {Object.keys(filteredTotals.byMethod).length > 0 && (
                  <div style={{
                    display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap',
                    paddingTop: '6px', borderTop: '1px dashed #e2e8f0'
                  }}>
                    <span style={{ fontSize: '11px', fontWeight: 800, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.3px' }}>
                      Rekap per Metode:
                    </span>
                    {Object.entries(filteredTotals.byMethod).map(([method, info]) => (
                      <span
                        key={method}
                        style={{
                          display: 'inline-flex', alignItems: 'center', gap: '5px',
                          background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '999px',
                          padding: '2px 10px', fontSize: '11px', color: '#334155', fontWeight: 600
                        }}
                      >
                        <strong style={{ color: '#0f172a' }}>{method}</strong>
                        <span>({info.count} nota):</span>
                        <strong style={{ color: method === 'TUNAI' ? '#059669' : '#2563eb' }}>{formatIDR(info.total)}</strong>
                      </span>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : (
          /* -----------------------------------------------------------------
             MOBILE VIEW: NATIVE CARDS FEED & FILTER ACCORDION (MODE MOBILE)
             ----------------------------------------------------------------- */
          <div className="mobile-cards-view" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            
            {/* Search & Filter Controls Card */}
            <div style={{
              background: '#ffffff', borderRadius: '16px', padding: '14px',
              border: '1px solid #f1f5f9', boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
              display: 'flex', flexDirection: 'column', gap: '10px'
            }}>
              {/* Search Input */}
              <div style={{ position: 'relative' }}>
                <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                <input
                  type="text"
                  placeholder="Cari nama pelanggan atau ID Transaksi..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  style={{
                    width: '100%', background: '#ffffff', border: '1px solid #e2e8f0',
                    borderRadius: '10px', height: '42px', paddingLeft: '38px', paddingRight: '12px',
                    fontSize: '13px', color: '#0f172a'
                  }}
                />
              </div>

              {/* Date Range Picker with Clear button */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <input
                  type="date"
                  value={startDate}
                  onChange={(e) => setStartDate(e.target.value)}
                  style={{
                    flex: 1, border: '1px solid #e2e8f0', borderRadius: '10px',
                    height: '38px', padding: '0 8px', fontSize: '12.5px', color: '#0f172a'
                  }}
                />
                <span style={{ color: '#94a3b8', fontSize: '13px' }}>—</span>
                <input
                  type="date"
                  value={endDate}
                  onChange={(e) => setEndDate(e.target.value)}
                  style={{
                    flex: 1, border: '1px solid #e2e8f0', borderRadius: '10px',
                    height: '38px', padding: '0 8px', fontSize: '12.5px', color: '#0f172a'
                  }}
                />
                {(startDate || endDate) && (
                  <button
                    type="button"
                    onClick={() => { setStartDate(''); setEndDate(''); }}
                    style={{
                      background: '#fff1f2', border: '1px solid #fecaca', color: '#e11d48',
                      borderRadius: '10px', padding: '8px 14px', fontSize: '12px', fontWeight: 700, cursor: 'pointer'
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>

              {/* Dropdown Filters (2 Kolom) */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                <select
                  value={paymentMethod}
                  onChange={(e) => setPaymentMethod(e.target.value)}
                  style={{
                    width: '100%', border: '1px solid #e2e8f0', borderRadius: '10px',
                    height: '38px', padding: '0 10px', fontSize: '13px', background: '#ffffff', color: '#1e293b'
                  }}
                >
                  <option value="ALL">Semua Metode</option>
                  <option value="TUNAI">TUNAI</option>
                  <option value="QRIS">QRIS</option>
                  <option value="KARTU KREDIT">KARTU KREDIT</option>
                  <option value="KARTU DEBIT">KARTU DEBIT</option>
                </select>

                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as 'latest' | 'oldest')}
                  style={{
                    width: '100%', border: '1px solid #e2e8f0', borderRadius: '10px',
                    height: '38px', padding: '0 10px', fontSize: '13px', background: '#ffffff', color: '#1e293b'
                  }}
                >
                  <option value="latest">Terbaru (Desc)</option>
                  <option value="oldest">Terlama (Asc)</option>
                </select>
              </div>

              {/* Mobile Special Price Filter Button */}
              <button
                type="button"
                onClick={() => setSpecialPriceOnly(!specialPriceOnly)}
                style={{
                  border: specialPriceOnly ? '1.5px solid #f59e0b' : '1px solid #e2e8f0',
                  borderRadius: '10px',
                  height: '38px',
                  padding: '0 12px',
                  fontSize: '12px',
                  fontWeight: 700,
                  background: specialPriceOnly ? '#fef3c7' : '#f8fafc',
                  color: specialPriceOnly ? '#b45309' : '#475569',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  cursor: 'pointer'
                }}
              >
                <Tag size={13} color={specialPriceOnly ? '#b45309' : '#64748b'} />
                <span>Hanya Special Price ({totalSpecialPriceTx} transaksi)</span>
              </button>

              {/* Mobile Wholesale Filter Button */}
              <button
                type="button"
                onClick={() => setWholesaleOnly(!wholesaleOnly)}
                style={{
                  border: wholesaleOnly ? '1.5px solid #0284c7' : '1px solid #e2e8f0',
                  borderRadius: '10px',
                  height: '38px',
                  padding: '0 12px',
                  fontSize: '12px',
                  fontWeight: 700,
                  background: wholesaleOnly ? '#e0f2fe' : '#f8fafc',
                  color: wholesaleOnly ? '#0369a1' : '#475569',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  gap: '6px',
                  cursor: 'pointer'
                }}
              >
                <Package size={13} color={wholesaleOnly ? '#0369a1' : '#64748b'} />
                <span>Hanya Transaksi Grosir ({totalWholesaleTx} transaksi)</span>
              </button>
            </div>

            {/* Restock Alert Banner */}
            {topLowStockItem && (
              <div style={{
                background: '#fff8f6', border: '1px solid #fee2e2', borderRadius: '14px',
                padding: '12px 14px', display: 'flex', alignItems: 'flex-start', gap: '12px'
              }}>
                <div style={{
                  width: '36px', height: '36px', borderRadius: '10px',
                  background: '#e11d48', display: 'flex', alignItems: 'center', justifyContent: 'center',
                  color: '#ffffff', flexShrink: 0
                }}>
                  <AlertTriangle size={18} />
                </div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a' }}>
                      {lowStockItems.length} Produk Perlu Restock
                    </span>
                    <span style={{
                      background: '#dc2626', color: '#ffffff', fontSize: '10px', fontWeight: 800,
                      padding: '2px 8px', borderRadius: '4px'
                    }}>
                      {topLowStockItem.stock <= 0 ? 'STOK HABIS' : 'STOK TIPIS'}
                    </span>
                  </div>
                  <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>
                    {topLowStockItem.name} (Sisa: <strong style={{ color: '#dc2626' }}>{topLowStockItem.stock} {topLowStockItem.unit}</strong>)
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '8px' }}>
                    <button
                      type="button"
                      onClick={() => handleCreateRestockPO([topLowStockItem])}
                      style={{
                        background: '#ffffff', border: '1px solid #fecaca', color: '#dc2626',
                        borderRadius: '999px', padding: '4px 12px', fontSize: '11.5px', fontWeight: 700,
                        cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap'
                      }}
                    >
                      Buat PO Restock →
                    </button>
                    <span style={{ fontSize: '11px', color: '#94a3b8' }}>
                      Min. stok: {topLowStockItem.minStock || 1} {topLowStockItem.unit}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* Mobile Cards List */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {filteredSales.length === 0 ? (
                <div style={{
                  background: '#ffffff', borderRadius: '16px', padding: '36px 16px',
                  border: '1px solid #f1f5f9', textAlign: 'center'
                }}>
                  <div style={{ color: '#64748b', fontWeight: 700, fontSize: '14px' }}>Data penjualan tidak ditemukan</div>
                  <div style={{ fontSize: '12px', color: '#94a3b8', marginTop: '4px' }}>
                    Coba ubah rentang tanggal atau kata kunci pencarian.
                  </div>
                </div>
              ) : (
                <>
                {filteredSales.slice(0, visibleSalesLimit).map((sale) => {
                  const cashier = sale.employeeName || 'Administrator';
                  const pct = sale.subtotal ? (sale.profitMargin / sale.subtotal) * 100 : 0;

                  return (
                    <div key={sale.id} style={{
                      background: '#ffffff', borderRadius: '16px', border: '1px solid #e2e8f0',
                      boxShadow: '0 2px 8px rgba(0,0,0,0.02)', overflow: 'hidden', display: 'flex', flexDirection: 'column'
                    }}>
                      {/* Card Header with Invoice ID */}
                      <div style={{
                        padding: '12px 14px', borderBottom: '1px solid #f8fafc',
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#fafbfc'
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <span 
                            onClick={() => setSelectedSaleDetail(sale)}
                            style={{ fontWeight: 800, fontSize: '13.5px', fontFamily: 'monospace', color: '#0f172a', cursor: 'pointer', textDecoration: 'underline' }}
                          >
                            {sale.id}
                          </span>
                          <button
                            type="button"
                            onClick={() => copyToClipboard(sale.id)}
                            style={{ background: 'none', border: 'none', padding: '2px', cursor: 'pointer', color: '#94a3b8' }}
                            title="Salin No. Transaksi"
                          >
                            {copiedId === sale.id ? <Check size={13} color="#16a34a" /> : <Copy size={13} />}
                          </button>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <span style={{
                            background: '#dcfce7', color: '#15803d', fontSize: '10.5px', fontWeight: 800,
                            padding: '2px 8px', borderRadius: '6px'
                          }}>
                            LUNAS
                          </span>
                          <span style={{ fontSize: '11.5px', color: '#94a3b8' }}>
                            {new Date(sale.date).toLocaleDateString('id-ID', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
                          </span>
                        </div>
                      </div>

                      {/* Card Body: Kasir & Pelanggan */}
                      <div style={{ padding: '12px 14px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px' }}>
                        <div>
                          <span style={{ fontSize: '10px', fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', display: 'block', marginBottom: '4px' }}>
                            KASIR
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <div style={{
                              width: '26px', height: '26px', borderRadius: '50%',
                              background: '#dbeafe', color: '#2563eb', fontWeight: 700, fontSize: '11px',
                              display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
                            }}>
                              {initials(cashier)}
                            </div>
                            <div>
                              <div style={{ fontWeight: 700, fontSize: '12.5px', color: '#0f172a' }}>{cashier}</div>
                              <div style={{ fontSize: '10.5px', color: '#94a3b8' }}>{sale.employeeId || 'dd242b65'}</div>
                            </div>
                          </div>
                        </div>

                        <div>
                          <span style={{ fontSize: '10px', fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', display: 'block', marginBottom: '4px' }}>
                            PELANGGAN
                          </span>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <div style={{
                              width: '26px', height: '26px', borderRadius: '50%',
                              background: '#fef3c7', color: '#b45309', fontWeight: 700, fontSize: '11px',
                              display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
                            }}>
                              {initials(sale.customerName || 'U')}
                            </div>
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 700, fontSize: '12.5px', color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {sale.customerName}
                              </div>
                              <div style={{ fontSize: '10.5px', color: '#94a3b8' }}>
                                {sale.customerPhone || 'Tanpa Kontak'}
                              </div>
                            </div>
                          </div>
                        </div>
                      </div>

                      {/* Items List */}
                      <div style={{ padding: '0 14px 12px 14px' }}>
                        <div style={{ background: '#f8fafc', borderRadius: '10px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                          {(sale.items || []).map((it, idx2) => (
                            <div key={idx2} style={{ display: 'flex', flexDirection: 'column', gap: '2px', borderBottom: idx2 < (sale.items || []).length - 1 ? '1px dashed #e2e8f0' : 'none', paddingBottom: idx2 < (sale.items || []).length - 1 ? '6px' : 0 }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', fontSize: '12px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: 1, minWidth: 0 }}>
                                  <span style={{ fontWeight: 700, color: '#0f172a' }}>{it.qty}x</span>
                                  <span style={{ color: '#334155', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {it.name}{it.variantName ? ` - ${it.variantName}` : ''}
                                  </span>
                                  {it.isCustomPrice && (
                                    <span style={{
                                      background: '#fef3c7', color: '#b45309', border: '1px solid #fde68a',
                                      borderRadius: '4px', padding: '1px 5px', fontSize: '9px', fontWeight: 800, flexShrink: 0
                                    }}>
                                      Special
                                    </span>
                                  )}
                                </div>
                                <span style={{ fontWeight: 700, color: '#0f172a', marginLeft: '8px' }}>
                                  {formatIDR(it.subtotal || it.price * it.qty)}
                                </span>
                              </div>
                              {it.isCustomPrice && (
                                <div style={{ fontSize: '11px', display: 'flex', alignItems: 'center', gap: '6px', paddingLeft: '18px', color: '#b45309' }}>
                                  {it.originalPrice && it.originalPrice !== it.price && (
                                    <span style={{ textDecoration: 'line-through', color: '#94a3b8' }}>
                                      {formatIDR(it.originalPrice)}
                                    </span>
                                  )}
                                  <span style={{ fontWeight: 700 }}>
                                    {formatIDR(it.price)}/unit
                                  </span>
                                  {it.customPriceNote && (
                                    <span style={{ color: '#78350f', fontStyle: 'italic', fontSize: '10.5px' }}>
                                      • "{it.customPriceNote}"
                                    </span>
                                  )}
                                </div>
                              )}
                            </div>
                          ))}
                          {sale.hasWholesale && (
                            <div style={{
                              display: 'inline-flex', alignItems: 'center', gap: '4px',
                              background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd',
                              borderRadius: '6px', padding: '3px 8px', fontSize: '10.5px', fontWeight: 800, marginTop: '2px', width: 'fit-content'
                            }}>
                              <Package size={11} /> Penjualan Grosir
                            </div>
                          )}
                          {sale.hasSpecialPrice && !sale.hasWholesale && (
                            <div style={{
                              display: 'inline-flex', alignItems: 'center', gap: '4px',
                              background: '#fffbeb', color: '#b45309', border: '1px dashed #fcd34d',
                              borderRadius: '6px', padding: '3px 8px', fontSize: '10.5px', fontWeight: 700, marginTop: '2px', width: 'fit-content'
                            }}>
                              <Tag size={11} /> Menggunakan Harga Khusus (Manual)
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Card Footer: Total, Margin, & Action */}
                      <div style={{
                        padding: '12px 14px', borderTop: '1px solid #f1f5f9',
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#ffffff'
                      }}>
                        <div>
                          <div style={{ fontSize: '10.5px', color: '#64748b', fontWeight: 600 }}>
                            {sale.paymentMethod || 'TUNAI'} • Margin: <strong style={{ color: sale.profitMargin >= 0 ? '#16a34a' : '#dc2626' }}>{pct.toFixed(1)}% ({formatSignedIDR(sale.profitMargin)})</strong>
                          </div>
                          <div style={{ fontSize: '16px', fontWeight: 900, color: '#0f172a', marginTop: '2px' }}>
                            {formatIDR(sale.total || sale.subtotal)}
                          </div>
                          {sale.status !== 'VOID' && (sale.paymentMethod || 'TUNAI').toUpperCase() === 'TUNAI' && sale.paymentStatus !== 'UNPAID' && (() => {
                            const effT = sale.total || sale.subtotal || 0;
                            const tend = sale.tendered != null ? Number(sale.tendered) : effT;
                            const chg = sale.change != null ? Math.max(0, Number(sale.change)) : Math.max(0, tend - effT);
                            return (
                              <div style={{ fontSize: '10.5px', color: '#475569', marginTop: '2px' }}>
                                Diterima: <strong>{formatIDR(tend)}</strong> •{' '}
                                <strong style={{ color: chg > 0 ? '#d97706' : '#16a34a' }}>
                                  Kembali: {formatIDR(chg)}
                                </strong>
                              </div>
                            );
                          })()}
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <button
                            type="button"
                            onClick={() => setSelectedSaleDetail(sale)}
                            style={{
                              background: '#f8fafc', border: '1px solid #cbd5e1', color: '#0f172a',
                              borderRadius: '8px', padding: '7px 10px', fontSize: '12px', fontWeight: 700,
                              display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer'
                            }}
                          >
                            <Eye size={13} /> Detail
                          </button>
                          <button
                            type="button"
                            onClick={() => setReprint({ sale, options: { storeName: appName, customerName: sale.customerName, taxEnabled, taxRate } })}
                            style={{
                              background: '#f8fafc', border: '1px solid #cbd5e1', color: '#0f172a',
                              borderRadius: '8px', padding: '7px 12px', fontSize: '12px', fontWeight: 700,
                              display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer'
                            }}
                          >
                            <Printer size={13} /> Struk
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
                {filteredSales.length > visibleSalesLimit && (
                  <div style={{ display: 'flex', gap: '8px', justifyContent: 'center', padding: '8px 0' }}>
                    <button
                      type="button"
                      onClick={() => setVisibleSalesLimit((prev) => prev + 120)}
                      style={{
                        background: '#ffffff', border: '1px solid #cbd5e1', color: '#334155',
                        padding: '8px 14px', borderRadius: '10px', fontSize: '12.5px', fontWeight: 700, cursor: 'pointer'
                      }}
                    >
                      Muat 120 Lagi ({filteredSales.length - visibleSalesLimit} tersisa)
                    </button>
                    <button
                      type="button"
                      onClick={() => setVisibleSalesLimit(filteredSales.length)}
                      style={{
                        background: '#0f172a', border: 'none', color: '#ffffff',
                        padding: '8px 14px', borderRadius: '10px', fontSize: '12.5px', fontWeight: 700, cursor: 'pointer'
                      }}
                    >
                      Semua ({filteredSales.length})
                    </button>
                  </div>
                )}
                </>
              )}
            </div>

            {/* Mobile Fixed Sticky Bottom Action Bar */}
            <div style={{
              position: 'fixed', bottom: 0, left: 0, right: 0,
              background: '#ffffff', borderTop: '1px solid #f1f5f9',
              boxShadow: '0 -4px 16px rgba(0,0,0,0.06)', padding: '12px 16px',
              zIndex: 100, display: 'flex', justifyContent: 'space-between', alignItems: 'center'
            }}>
              <div>
                <span style={{ fontSize: '10px', fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.2px' }}>
                  RINGKASAN SESI
                </span>
                <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>
                  {filteredSales.length} Transaksi Diproses
                </div>
              </div>

              <button
                type="button"
                onClick={handleExportData}
                style={{
                  background: '#0f172a', color: '#ffffff', border: 'none',
                  borderRadius: '10px', padding: '10px 18px', fontSize: '13px', fontWeight: 700,
                  display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer',
                  boxShadow: '0 2px 8px rgba(15,23,42,0.2)'
                }}
              >
                <Download size={14} /> Ekspor PDF/Excel
              </button>
            </div>
          </div>
        )
      )}

      {/* =====================================================================
          TAB 2: PERINGATAN STOK
          ===================================================================== */}
      {activeTab === 'low-stock' && (
        !isMobileScreen ? (
          /* Desktop Low-Stock Table */
          <div className="desktop-table-view" style={{
            background: '#ffffff', borderRadius: '16px', border: '1px solid #e2e8f0',
            boxShadow: '0 2px 8px rgba(0,0,0,0.03)', overflow: 'hidden',
            display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0
          }}>
            {/* Header info */}
            <div style={{
              padding: '14px 18px', borderBottom: '1px solid #f1f5f9', background: '#fff8f6',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <AlertTriangle size={18} color="#e11d48" />
                <span style={{ fontWeight: 800, fontSize: '14px', color: '#0f172a' }}>
                  Daftar Produk Di Bawah Batas Minimum Stok ({lowStockItems.length} Produk)
                </span>
              </div>
              <button
                type="button"
                disabled={lowStockItems.length === 0}
                onClick={() => handleCreateRestockPO(lowStockItems)}
                style={{
                  background: lowStockItems.length === 0 ? '#94a3b8' : '#dc2626', color: '#ffffff', border: 'none', borderRadius: '8px', padding: '7px 14px',
                  fontSize: '12px', fontWeight: 700, cursor: lowStockItems.length === 0 ? 'not-allowed' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px', whiteSpace: 'nowrap'
                }}
              >
                <Package size={14} /> Buat PO Pembelian Massal ({lowStockItems.length})
              </button>
            </div>

            {/* Table */}
            <div style={{ width: '100%', flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: '950px', borderCollapse: 'collapse', textAlign: 'left' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', position: 'sticky', top: 0, zIndex: 10 }}>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', width: '160px' }}>SKU / BARCODE</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px' }}>NAMA PRODUK</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', width: '160px' }}>KATEGORI</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', textAlign: 'center', width: '120px' }}>SISA STOK</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', textAlign: 'center', width: '110px' }}>MIN. STOK</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', textAlign: 'right', width: '140px' }}>HARGA BELI (HPP)</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', textAlign: 'center', width: '130px' }}>STATUS</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', textAlign: 'center', width: '150px' }}>AKSI</th>
                  </tr>
                </thead>
                <tbody>
                  {lowStockItems.length === 0 ? (
                    <tr>
                      <td colSpan={8} style={{ textAlign: 'center', padding: '50px 20px', color: '#64748b' }}>
                        <CheckCircle2 size={40} color="#16a34a" style={{ margin: '0 auto 8px auto' }} />
                        <div style={{ fontSize: '15px', fontWeight: 800, color: '#0f172a' }}>Kondisi Stok Aman</div>
                        <div style={{ fontSize: '12.5px', color: '#94a3b8' }}>Tidak ada produk yang berada di bawah batas minimum persediaan.</div>
                      </td>
                    </tr>
                  ) : (
                    lowStockItems.map((p, idx) => {
                      const isOutOfStock = p.stock <= 0;
                      return (
                        <tr
                          key={p.id}
                          style={{
                            borderBottom: '1px solid #f1f5f9',
                            background: idx % 2 === 1 ? '#fafbfc' : 'transparent',
                            transition: 'background-color 0.15s ease'
                          }}
                          onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = '#f1f5f9')}
                          onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = idx % 2 === 1 ? '#fafbfc' : 'transparent')}
                        >
                          <td style={{ padding: '12px 16px', fontFamily: 'monospace', fontWeight: 800, fontSize: '12px', color: '#0f172a' }}>
                            {p.sku || p.barcode || p.id.slice(0, 10)}
                          </td>
                          <td style={{ padding: '12px 16px', fontWeight: 700, fontSize: '13px', color: '#0f172a' }}>
                            {p.name}
                          </td>
                          <td style={{ padding: '12px 16px', fontSize: '12.5px', color: '#64748b' }}>
                            {p.category || '-'}
                          </td>
                          <td style={{ padding: '12px 16px', textAlign: 'center' }}>
                            <span style={{
                              fontWeight: 900, fontSize: '13px',
                              color: isOutOfStock ? '#dc2626' : '#b45309',
                              background: isOutOfStock ? '#fee2e2' : '#fef3c7',
                              padding: '3px 10px', borderRadius: '6px'
                            }}>
                              {p.stock} {p.unit || 'Pcs'}
                            </span>
                          </td>
                          <td style={{ padding: '12px 16px', textAlign: 'center', fontSize: '12.5px', color: '#64748b', fontWeight: 600 }}>
                            {p.minStock ?? 1} {p.unit || 'Pcs'}
                          </td>
                          <td style={{ padding: '12px 16px', textAlign: 'right', fontWeight: 700, fontSize: '12.5px', color: '#334155' }}>
                            {formatIDR(p.purchasePrice || 0)}
                          </td>
                          <td style={{ padding: '12px 16px', textAlign: 'center' }}>
                            <span style={{
                              background: isOutOfStock ? '#dc2626' : '#f59e0b',
                              color: '#ffffff', fontSize: '10.5px', fontWeight: 800,
                              padding: '2px 8px', borderRadius: '4px'
                            }}>
                              {isOutOfStock ? 'STOK HABIS' : 'STOK MENIPIS'}
                            </span>
                          </td>
                          <td style={{ padding: '12px 16px', textAlign: 'center' }}>
                            <button
                              type="button"
                              onClick={() => handleCreateRestockPO([p])}
                              style={{
                                background: '#ffffff', border: '1px solid #fecaca', color: '#dc2626',
                                borderRadius: '8px', padding: '6px 12px', fontSize: '11.5px', fontWeight: 700,
                                cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap'
                              }}
                            >
                              Buat PO Restock →
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          /* Mobile Low-Stock Cards */
          <div className="mobile-cards-view" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            {lowStockItems.length === 0 ? (
              <div style={{
                background: '#ffffff', borderRadius: '16px', padding: '36px 16px',
                border: '1px solid #f1f5f9', textAlign: 'center'
              }}>
                <CheckCircle2 size={36} color="#16a34a" style={{ margin: '0 auto 8px auto' }} />
                <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>Kondisi Stok Aman</div>
                <div style={{ fontSize: '12px', color: '#64748b' }}>Tidak ada produk di bawah batas minimum stok.</div>
              </div>
            ) : (
              lowStockItems.map(p => (
                <div key={p.id} style={{
                  background: '#ffffff', borderRadius: '14px', padding: '14px',
                  border: '1px solid #fee2e2', boxShadow: '0 1px 4px rgba(0,0,0,0.02)',
                  display: 'flex', flexDirection: 'column', gap: '8px'
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <div style={{ fontWeight: 800, fontSize: '14px', color: '#0f172a' }}>{p.name}</div>
                      <div style={{ fontSize: '11.5px', color: '#94a3b8', fontFamily: 'monospace' }}>SKU: {p.sku || p.barcode || p.id}</div>
                    </div>
                    <span style={{
                      background: p.stock <= 0 ? '#dc2626' : '#f59e0b',
                      color: 'white', fontSize: '10px', fontWeight: 800,
                      padding: '2px 8px', borderRadius: '4px'
                    }}>
                      {p.stock <= 0 ? 'HABIS' : 'MENIPIS'}
                    </span>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#fff8f6', padding: '8px 10px', borderRadius: '8px' }}>
                    <span style={{ fontSize: '12px', color: '#64748b' }}>
                      Sisa: <strong style={{ color: '#dc2626', fontSize: '13.5px' }}>{p.stock} {p.unit || 'Pcs'}</strong> (Min: {p.minStock ?? 1})
                    </span>
                    <span style={{ fontSize: '12px', fontWeight: 700, color: '#0f172a' }}>
                      HPP: {formatIDR(p.purchasePrice || 0)}
                    </span>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '4px' }}>
                    <button
                      type="button"
                      onClick={() => handleCreateRestockPO([p])}
                      style={{
                        background: '#dc2626', color: 'white', border: 'none',
                        borderRadius: '8px', padding: '6px 14px', fontSize: '12px', fontWeight: 700,
                        cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px', whiteSpace: 'nowrap'
                      }}
                    >
                      <Package size={13} /> Buat PO Pembelian
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        )
      )}

      {/* =====================================================================
          TAB 3: HUTANG SUPPLIER
          ===================================================================== */}
      {activeTab === 'supplier-debts' && (
        !isMobileScreen ? (
          /* Desktop Supplier Debts Table */
          <div className="desktop-table-view" style={{
            background: '#ffffff', borderRadius: '16px', border: '1px solid #e2e8f0',
            boxShadow: '0 2px 8px rgba(0,0,0,0.03)', overflow: 'hidden',
            display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0
          }}>
            {/* Dark Hero Header Banner */}
            <div style={{
              background: 'linear-gradient(135deg, #0b0f19 0%, #1e1b4b 55%, #3b0712 100%)',
              padding: '16px 20px', color: '#ffffff', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0
            }}>
              <div>
                <span style={{ fontSize: '11px', fontWeight: 800, letterSpacing: '0.4px', color: '#cbd5e1', textTransform: 'uppercase' }}>
                  TOTAL KEWAJIBAN HUTANG DAGANG (ACCOUNTS PAYABLE)
                </span>
                <div style={{ fontSize: '26px', fontWeight: 900, color: '#ffffff', margin: '4px 0 2px 0' }}>
                  {formatIDR(totalSupplierDebt)}
                </div>
                <div style={{ fontSize: '12px', color: '#cbd5e1' }}>
                  Kewajiban pembayaran aktif kepada {suppliersWithDebt.length} vendor supplier.
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{
                  background: 'rgba(239, 68, 68, 0.25)', color: '#fca5a5', border: '1px solid rgba(239,68,68,0.3)',
                  padding: '5px 12px', borderRadius: '999px', fontSize: '12px', fontWeight: 700
                }}>
                  {suppliersWithDebt.length} Tagihan Aktif
                </span>
              </div>
            </div>

            {/* Debts Table */}
            <div style={{ width: '100%', flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: '950px', borderCollapse: 'collapse', textAlign: 'left' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', position: 'sticky', top: 0, zIndex: 10 }}>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px' }}>NAMA SUPPLIER / VENDOR</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', width: '150px' }}>TERMIN JATUH TEMPO</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', width: '220px' }}>KONTAK & PIC</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', textAlign: 'right', width: '170px' }}>TOTAL HUTANG (RP)</th>
                    <th style={{ padding: '12px 16px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.5px', textAlign: 'center', width: '240px' }}>AKSI</th>
                  </tr>
                </thead>
                <tbody>
                  {suppliersWithDebt.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ textAlign: 'center', padding: '50px 20px', color: '#64748b' }}>
                        <CheckCircle2 size={40} color="#16a34a" style={{ margin: '0 auto 8px auto' }} />
                        <div style={{ fontSize: '15px', fontWeight: 800, color: '#0f172a' }}>Semua Tagihan Supplier Lunas</div>
                        <div style={{ fontSize: '12.5px', color: '#94a3b8' }}>Tidak ada hutang supplier yang jatuh tempo saat ini.</div>
                      </td>
                    </tr>
                  ) : (
                    suppliersWithDebt.map((supp, idx) => (
                      <tr
                        key={supp.id}
                        style={{
                          borderBottom: '1px solid #f1f5f9',
                          background: idx % 2 === 1 ? '#fafbfc' : 'transparent',
                          transition: 'background-color 0.15s ease'
                        }}
                        onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = '#f1f5f9')}
                        onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = idx % 2 === 1 ? '#fafbfc' : 'transparent')}
                      >
                        <td style={{ padding: '12px 16px' }}>
                          <div style={{ fontWeight: 800, fontSize: '13.5px', color: '#0f172a' }}>{supp.name}</div>
                          <div style={{ fontSize: '11px', color: '#94a3b8' }}>ID: {supp.id}</div>
                        </td>
                        <td style={{ padding: '12px 16px' }}>
                          <span style={{
                            background: '#fff1f2', color: '#e11d48',
                            fontSize: '11px', fontWeight: 700, padding: '3px 8px', borderRadius: '6px'
                          }}>
                            Tempo {supp.paymentTermDays || 14} Hari
                          </span>
                        </td>
                        <td style={{ padding: '12px 16px' }}>
                          <div style={{ fontWeight: 700, fontSize: '12.5px', color: '#334155' }}>
                            PIC: {supp.contact || 'Petugas Vendor'}
                          </div>
                          <div style={{ fontSize: '11px', color: '#64748b' }}>
                            Telp: {supp.phone || '-'}
                          </div>
                        </td>
                        <td style={{ padding: '12px 16px', textAlign: 'right' }}>
                          <div style={{ fontWeight: 900, fontSize: '15px', color: '#dc2626' }}>
                            {formatIDR(supp.totalPayable || 0)}
                          </div>
                        </td>
                        <td style={{ padding: '12px 16px', textAlign: 'center' }}>
                          <div style={{ display: 'inline-flex', gap: '8px' }}>
                            <a
                              href={`https://wa.me/${(supp.phone || '').replace(/[^0-9]/g, '')}?text=Halo%20${encodeURIComponent(supp.name)},%20kami%20dari%20toko%20ingin%20konfirmasi%20pembayaran%20faktur...`}
                              target="_blank"
                              rel="noreferrer"
                              style={{
                                background: '#ffffff', border: '1px solid #cbd5e1', color: '#1e293b',
                                borderRadius: '8px', padding: '6px 12px', fontSize: '12px', fontWeight: 700,
                                textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '5px'
                              }}
                            >
                              <MessageSquare size={13} color="#16a34a" /> Chat WA
                            </a>

                            <button
                              type="button"
                              onClick={() => {
                                setSelectedDebtSupplier(supp);
                                debtAmount || setDebtAmount(supp.totalPayable || 0);
                                setIsDebtModalOpen(true);
                              }}
                              style={{
                                background: '#dc2626', color: '#ffffff', border: 'none',
                                borderRadius: '8px', padding: '6px 12px', fontSize: '12px', fontWeight: 700,
                                cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '5px'
                              }}
                            >
                              <CreditCard size={13} /> Catat Pelunasan
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        ) : (
          /* Mobile Supplier Debts Cards */
          <div className="mobile-cards-view" style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
            <div style={{
              background: 'linear-gradient(135deg, #0b0f19 0%, #1e1b4b 55%, #3b0712 100%)',
              borderRadius: '16px', padding: '16px 18px', color: '#ffffff',
              boxShadow: '0 4px 20px rgba(0,0,0,0.15)'
            }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '10.5px', fontWeight: 700, letterSpacing: '0.3px', color: '#cbd5e1', textTransform: 'uppercase' }}>
                  TOTAL KEWAJIBAN HUTANG (ACCOUNTS PAYABLE)
                </span>
                <span style={{
                  background: 'rgba(239, 68, 68, 0.25)', color: '#fca5a5',
                  padding: '3px 10px', borderRadius: '999px', fontSize: '11px', fontWeight: 700
                }}>
                  {suppliersWithDebt.length} Tagihan Aktif
                </span>
              </div>

              <div style={{ fontSize: '26px', fontWeight: 900, color: '#ffffff', margin: '6px 0 2px 0' }}>
                {formatIDR(totalSupplierDebt)}
              </div>

              <div style={{ fontSize: '11.5px', color: '#cbd5e1' }}>
                Dari total {suppliersWithDebt.length} vendor dengan faktur yang mendekati jatuh tempo.
              </div>

              <div style={{
                display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                borderTop: '0.5px solid rgba(255,255,255,0.15)', paddingTop: '10px', marginTop: '12px'
              }}>
                <span
                  onClick={() => fetchSuppliers()}
                  style={{ fontSize: '11px', color: '#cbd5e1', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '4px' }}
                >
                  <RefreshCw size={11} /> Segarkan Data
                </span>
                <span style={{ fontSize: '11px', color: '#94a3b8' }}>
                  Sinkron: Real-time
                </span>
              </div>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {suppliersWithDebt.length === 0 ? (
                <div style={{
                  background: '#ffffff', borderRadius: '16px', padding: '36px 16px',
                  border: '1px solid #f1f5f9', textAlign: 'center'
                }}>
                  <CheckCircle2 size={36} color="#16a34a" style={{ margin: '0 auto 8px auto' }} />
                  <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>Semua Tagihan Lunas</div>
                  <div style={{ fontSize: '12px', color: '#64748b' }}>Tidak ada hutang supplier yang jatuh tempo.</div>
                </div>
              ) : (
                suppliersWithDebt.map(supp => (
                  <div
                    key={supp.id}
                    style={{
                      background: '#ffffff', borderRadius: '16px', padding: '16px',
                      border: '1px solid #fee2e2', boxShadow: '0 2px 8px rgba(239,68,68,0.04)',
                      display: 'flex', flexDirection: 'column', gap: '12px'
                    }}
                  >
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                      <div>
                        <span style={{
                          background: '#fff1f2', color: '#e11d48',
                          fontSize: '11px', fontWeight: 700, padding: '2px 8px', borderRadius: '6px'
                        }}>
                          Tempo {supp.paymentTermDays || 14} Hari
                        </span>
                        <div style={{ fontSize: '15px', fontWeight: 800, color: '#0f172a', marginTop: '6px' }}>
                          {supp.name}
                        </div>
                        <div style={{ fontSize: '12px', color: '#64748b', marginTop: '2px' }}>
                          PIC: {supp.contact || 'Petugas Vendor'} • Telp: {supp.phone || '-'}
                        </div>
                      </div>

                      <div style={{ textAlign: 'right' }}>
                        <span style={{ fontSize: '10px', fontWeight: 700, color: '#64748b', display: 'block' }}>
                          TOTAL HUTANG
                        </span>
                        <span style={{ fontSize: '18px', fontWeight: 900, color: '#dc2626' }}>
                          {formatIDR(supp.totalPayable || 0)}
                        </span>
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: '10px' }}>
                      <a
                        href={`https://wa.me/${(supp.phone || '').replace(/[^0-9]/g, '')}?text=Halo%20${encodeURIComponent(supp.name)},%20kami%20dari%20toko%20ingin%20konfirmasi%20pembayaran%20faktur...`}
                        target="_blank"
                        rel="noreferrer"
                        style={{
                          flex: 1, background: '#ffffff', border: '1px solid #cbd5e1',
                          color: '#1e293b', borderRadius: '999px', padding: '10px 14px',
                          fontSize: '13px', fontWeight: 700, textDecoration: 'none',
                          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px'
                        }}
                      >
                        <MessageSquare size={15} color="#16a34a" /> Chat PIC
                      </a>

                      <button
                        type="button"
                        onClick={() => {
                          setSelectedDebtSupplier(supp);
                          setDebtAmount(supp.totalPayable || 0);
                          setIsDebtModalOpen(true);
                        }}
                        style={{
                          flex: 1, background: '#dc2626', color: '#ffffff', border: 'none',
                          borderRadius: '999px', padding: '10px 14px',
                          fontSize: '13px', fontWeight: 700, cursor: 'pointer',
                          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
                          boxShadow: '0 4px 12px rgba(220,38,38,0.2)'
                        }}
                      >
                        <CreditCard size={15} color="#ffffff" /> Catat Pelunasan
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        )
      )}

      {/* =====================================================================
          TAB 1B: PENGELUARAN OPERASIONAL (TERKONEKSI KE LABA BERSIH)
          ===================================================================== */}
      {activeTab === 'expenses' && (
        <OperationalExpensesTab
          expenses={expenses}
          onExpensesChange={setExpenses}
          accounts={cashAccounts}
          grossSalesProfit={totalProfit}
          totalRevenue={totalRevenue}
          startDate=""
          endDate=""
          defaultPicName="Administrator"
        />
      )}

      {/* =====================================================================
          TAB 1C: BUKU KAS & MULTI-REKENING USAHA
          ===================================================================== */}
      {activeTab === 'cash-accounts' && (
        <CashAccountsTab
          accounts={cashAccounts}
          entries={cashEntries}
          sales={sales}
          expenses={expenses}
          onAccountsChange={setCashAccounts}
          onEntriesChange={setCashEntries}
        />
      )}

      {/* =====================================================================
          TAB 4: POLA PEMBELIAN (AI APRIORI MARKET BASKET ANALYSIS)
          ===================================================================== */}
      {activeTab === 'apriori' && (
        <AprioriAnalyticsTab sales={sales} products={products} />
      )}

      {/* =====================================================================
          TAB 5: PAJAK & e-TAX (UMKM PP 55/2022 & PERUSAHAAN BESAR / PKP)
          ===================================================================== */}
      {activeTab === 'tax' && (
        <TaxAnalyticsTab sales={sales} products={products} expenses={expenses} />
      )}

      {/* =====================================================================
          TAB 6: AUDIT BLIND STOCK OPNAME (SO) & NBH REAL-TIME ALA INDOMARET
          ===================================================================== */}
      {activeTab === 'so-audit' && (
        <SoAuditAdminTab totalOmzetPeriod={totalRevenue} />
      )}

      {activeTab === 'promo-sim' && (
        <PromoSimulatorTab />
      )}

      {activeTab === 'attendance-shift' && (
        <AttendanceShiftAdminTab />
      )}

      {/* =====================================================================
          MODAL: PILIHAN EKSPOR PDF / EXCEL
          ===================================================================== */}
      {isExportModalOpen && (
        <div style={{
          position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.5)',
          backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center',
          zIndex: 9998, padding: '16px'
        }}>
          <div style={{
            background: 'white', borderRadius: '16px', width: '100%', maxWidth: '420px',
            overflow: 'hidden', boxShadow: '0 20px 50px rgba(0,0,0,0.2)'
          }}>
            <div style={{
              background: '#0f172a', color: 'white', padding: '16px 20px',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center'
            }}>
              <div style={{ fontWeight: 800, fontSize: '15px' }}>Ekspor Laporan & Analitik</div>
              <button
                type="button"
                onClick={() => setIsExportModalOpen(false)}
                style={{ background: 'none', border: 'none', color: 'white', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <p style={{ fontSize: '13px', color: '#64748b', margin: 0 }}>
                Pilih format dokumen untuk mengekspor data performa toko Anda:
              </p>

              <button
                type="button"
                onClick={handleDownloadExcel}
                style={{
                  background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '12px',
                  padding: '12px 14px', display: 'flex', alignItems: 'center', gap: '12px',
                  cursor: 'pointer', textAlign: 'left'
                }}
              >
                <div style={{
                  width: '36px', height: '36px', borderRadius: '8px',
                  background: '#ecfdf5', color: '#059669', display: 'flex', alignItems: 'center', justifyContent: 'center'
                }}>
                  <FileSpreadsheet size={20} />
                </div>
                <div>
                  <div style={{ fontWeight: 700, fontSize: '13.5px', color: '#0f172a' }}>Microsoft Excel (.xlsx)</div>
                  <div style={{ fontSize: '11px', color: '#64748b' }}>Lengkap dengan sheet penjualan, stok & analitik</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => {
                  setIsExportModalOpen(false);
                  window.print();
                }}
                style={{
                  background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '12px',
                  padding: '12px 14px', display: 'flex', alignItems: 'center', gap: '12px',
                  cursor: 'pointer', textAlign: 'left'
                }}
              >
                <div style={{
                  width: '36px', height: '36px', borderRadius: '8px',
                  background: '#fee2e2', color: '#dc2626', display: 'flex', alignItems: 'center', justifyContent: 'center'
                }}>
                  <Printer size={20} />
                </div>
                <div>
                  <div style={{ fontWeight: 700, fontSize: '13.5px', color: '#0f172a' }}>Cetak PDF / Print Ringkasan</div>
                  <div style={{ fontSize: '11px', color: '#64748b' }}>Simpan format dokumen cetak siap arsip</div>
                </div>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          MODAL: CATAT PELUNASAN HUTANG SUPPLIER
          ===================================================================== */}
      {isDebtModalOpen && selectedDebtSupplier && (
        <div style={{
          position: 'fixed', inset: 0, backgroundColor: 'rgba(0,0,0,0.5)',
          backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center',
          zIndex: 9998, padding: '16px'
        }}>
          <div style={{
            background: 'white', borderRadius: '16px', width: '100%', maxWidth: '440px',
            overflow: 'hidden', boxShadow: '0 20px 50px rgba(0,0,0,0.2)'
          }}>
            <div style={{
              background: '#1e1b4b', padding: '16px 20px', color: 'white',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center'
            }}>
              <div style={{ fontWeight: 800, fontSize: '15px' }}>Catat Pembayaran Hutang</div>
              <button
                type="button"
                onClick={() => setIsDebtModalOpen(false)}
                style={{ background: 'none', border: 'none', color: 'white', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handlePayDebtSubmit} style={{ padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <span style={{ fontSize: '11px', color: '#64748b', fontWeight: 600 }}>SUPPLIER:</span>
                <div style={{ fontSize: '16px', fontWeight: 800, color: '#0f172a' }}>{selectedDebtSupplier.name}</div>
                <div style={{ fontSize: '12px', color: '#dc2626', fontWeight: 700, marginTop: '2px' }}>
                  Sisa Hutang: {formatIDR(selectedDebtSupplier.totalPayable || 0)}
                </div>
              </div>

              <div>
                <label style={{ fontSize: '11px', fontWeight: 700, color: '#64748b' }}>NOMINAL PEMBAYARAN (RP)</label>
                <input
                  type="number"
                  min="1"
                  max={selectedDebtSupplier.totalPayable || 999999999}
                  value={debtAmount}
                  onChange={e => setDebtAmount(Number(e.target.value))}
                  required
                  style={{ width: '100%', border: '1px solid #e2e8f0', borderRadius: '8px', height: '40px', padding: '0 10px', fontSize: '15px', fontWeight: 700 }}
                />
              </div>

              <div>
                <label style={{ fontSize: '11px', fontWeight: 700, color: '#64748b' }}>METODE PEMBAYARAN</label>
                <select
                  value={debtMethod}
                  onChange={e => setDebtMethod(e.target.value)}
                  style={{ width: '100%', border: '1px solid #e2e8f0', borderRadius: '8px', height: '40px', padding: '0 10px', fontSize: '13.5px' }}
                >
                  <option value="Transfer Bank (BCA)">Transfer Bank (BCA)</option>
                  <option value="Transfer Bank (Mandiri)">Transfer Bank (Mandiri)</option>
                  <option value="Transfer Bank (BRI)">Transfer Bank (BRI)</option>
                  <option value="Tunai / Kas Toko">Tunai / Kas Toko</option>
                  <option value="Cek / Bilyet Giro">Cek / Bilyet Giro</option>
                </select>
              </div>

              <div>
                <label style={{ fontSize: '11px', fontWeight: 700, color: '#64748b' }}>CATATAN / NO. REFERENSI</label>
                <input
                  type="text"
                  placeholder="Contoh: Ref TRF-BCA-10293"
                  value={debtNote}
                  onChange={e => setDebtNote(e.target.value)}
                  style={{ width: '100%', border: '1px solid #e2e8f0', borderRadius: '8px', height: '40px', padding: '0 10px', fontSize: '13.5px' }}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '10px' }}>
                <button
                  type="button"
                  onClick={() => setIsDebtModalOpen(false)}
                  style={{ background: '#f1f5f9', border: 'none', borderRadius: '8px', padding: '8px 14px', fontSize: '13px', fontWeight: 600, cursor: 'pointer' }}
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={isPayingDebt}
                  style={{ background: '#dc2626', color: 'white', border: 'none', borderRadius: '8px', padding: '8px 16px', fontSize: '13px', fontWeight: 700, cursor: 'pointer' }}
                >
                  {isPayingDebt ? 'Menyimpan...' : 'Konfirmasi Pelunasan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* =====================================================================
          MODAL: DETAIL TRANSAKSI & ANALISIS HARGA KHUSUS
          ===================================================================== */}
      {selectedSaleDetail && (
        <div style={{
          position: 'fixed', inset: 0, backgroundColor: 'rgba(15, 23, 42, 0.65)',
          backdropFilter: 'blur(5px)', display: 'flex', alignItems: 'center', justifyContent: 'center',
          zIndex: 9999, padding: '16px'
        }}>
          <div style={{
            background: '#ffffff', borderRadius: '20px', width: '100%', maxWidth: '780px',
            maxHeight: '90vh', display: 'flex', flexDirection: 'column',
            boxShadow: '0 25px 60px rgba(15, 23, 42, 0.3)', overflow: 'hidden'
          }}>
            {/* Modal Header */}
            <div style={{
              padding: '18px 24px', borderBottom: '1px solid #f1f5f9', background: '#fafbfc',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <div style={{
                  width: '40px', height: '40px', borderRadius: '12px',
                  background: selectedSaleDetail.hasSpecialPrice ? '#fef3c7' : '#eff6ff',
                  color: selectedSaleDetail.hasSpecialPrice ? '#d97706' : '#2563eb',
                  display: 'flex', alignItems: 'center', justifyContent: 'center'
                }}>
                  {selectedSaleDetail.hasSpecialPrice ? <Tag size={20} /> : <Eye size={20} />}
                </div>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 800, color: '#0f172a' }}>
                      Detail Transaksi
                    </h3>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#e2e8f0', padding: '2px 8px', borderRadius: '6px' }}>
                      <span style={{ fontFamily: 'monospace', fontSize: '12px', fontWeight: 800, color: '#1e293b' }}>
                        {selectedSaleDetail.id}
                      </span>
                      <button
                        type="button"
                        onClick={() => copyToClipboard(selectedSaleDetail.id)}
                        style={{ background: 'none', border: 'none', cursor: 'pointer', padding: '1px', display: 'flex', alignItems: 'center', color: '#64748b' }}
                        title="Salin No. Invoice"
                      >
                        {copiedId === selectedSaleDetail.id ? <Check size={12} color="#16a34a" /> : <Copy size={12} />}
                      </button>
                    </div>
                    {selectedSaleDetail.status === 'VOID' ? (
                      <span style={{
                        background: '#fee2e2', color: '#dc2626', fontSize: '11px', fontWeight: 800,
                        padding: '2px 8px', borderRadius: '6px'
                      }}>
                        BATAL (VOID)
                      </span>
                    ) : selectedSaleDetail.paymentStatus === 'PARTIAL' ? (
                      <span style={{
                        background: '#fef3c7', color: '#b45309', fontSize: '11px', fontWeight: 800,
                        padding: '2px 8px', borderRadius: '6px'
                      }}>
                        CICILAN
                      </span>
                    ) : selectedSaleDetail.paymentStatus === 'UNPAID' ? (
                      <span style={{
                        background: '#fee2e2', color: '#b91c1c', fontSize: '11px', fontWeight: 800,
                        padding: '2px 8px', borderRadius: '6px'
                      }}>
                        TEMPO (BELUM LUNAS)
                      </span>
                    ) : (
                      <span style={{
                        background: '#dcfce7', color: '#15803d', fontSize: '11px', fontWeight: 800,
                        padding: '2px 8px', borderRadius: '6px'
                      }}>
                        LUNAS
                      </span>
                    )}
                  </div>
                  <p style={{ margin: '2px 0 0 0', fontSize: '12px', color: '#64748b' }}>
                    {new Date(selectedSaleDetail.date).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} • {new Date(selectedSaleDetail.date).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} WIB
                  </p>
                </div>
              </div>

              <button
                type="button"
                onClick={() => setSelectedSaleDetail(null)}
                style={{
                  background: '#f1f5f9', border: 'none', borderRadius: '10px',
                  width: '34px', height: '34px', display: 'flex', alignItems: 'center',
                  justifyContent: 'center', cursor: 'pointer', color: '#64748b'
                }}
              >
                <X size={18} />
              </button>
            </div>

            {/* Modal Body */}
            <div style={{ padding: '20px 24px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {/* Special Price Highlight Alert Banner */}
              {selectedSaleDetail.hasWholesale && (
                <div style={{
                  background: 'linear-gradient(135deg, #f0f9ff 0%, #e0f2fe 100%)',
                  border: '1.5px solid #bae6fd', borderRadius: '14px', padding: '14px 18px',
                  display: 'flex', alignItems: 'flex-start', gap: '14px'
                }}>
                  <div style={{
                    width: '36px', height: '36px', borderRadius: '10px', background: '#0284c7',
                    color: '#ffffff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
                  }}>
                    <Package size={18} />
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: '14px', fontWeight: 800, color: '#0369a1' }}>
                      Transaksi Memuat Penjualan Grosir / Kartonan
                    </div>
                    <div style={{ fontSize: '12.5px', color: '#0284c7', marginTop: '2px', lineHeight: 1.4 }}>
                      Terdapat <strong>{selectedSaleDetail.wholesaleCount} item grosir</strong> dengan total nilai transaksi grosir <strong>{formatIDR(selectedSaleDetail.totalWholesaleAmount || 0)}</strong>.
                      {selectedSaleDetail.totalWholesaleSavings > 0 && (
                        <span> Total hemat grosir pelanggan: <strong style={{ textDecoration: 'underline' }}>{formatIDR(selectedSaleDetail.totalWholesaleSavings)}</strong>.</span>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {selectedSaleDetail.hasSpecialPrice && !selectedSaleDetail.hasWholesale && (
                <div style={{
                  background: 'linear-gradient(135deg, #fffbeb 0%, #fef3c7 100%)',
                  border: '1.5px solid #fde68a', borderRadius: '14px', padding: '14px 18px',
                  display: 'flex', alignItems: 'flex-start', gap: '14px'
                }}>
                  <div style={{
                    width: '36px', height: '36px', borderRadius: '10px', background: '#f59e0b',
                    color: '#ffffff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
                  }}>
                    <Tag size={18} />
                  </div>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: '14px', fontWeight: 800, color: '#92400e' }}>
                      Transaksi Memuat Harga Khusus (Input Manual Kasir)
                    </div>
                    <div style={{ fontSize: '12.5px', color: '#b45309', marginTop: '2px', lineHeight: 1.4 }}>
                      Ditemukan <strong>{selectedSaleDetail.specialPriceCount} item</strong> yang diberikan penyesuaian harga manual oleh kasir di luar harga standar master.
                      {selectedSaleDetail.totalSpecialSavings > 0 && (
                        <span> Total selisih hemat/potongan khusus untuk pelanggan: <strong style={{ textDecoration: 'underline' }}>{formatIDR(selectedSaleDetail.totalSpecialSavings)}</strong>.</span>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {/* Transaction Key Info Grid */}
              <div style={{
                display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '12px'
              }}>
                <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Pelanggan</div>
                  <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a', marginTop: '2px' }}>
                    {selectedSaleDetail.customerName || 'Umum (Guest)'}
                  </div>
                  <div style={{ fontSize: '11px', color: '#94a3b8' }}>{selectedSaleDetail.customerPhone || 'Tanpa Kontak'}</div>
                </div>

                <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Kasir Bertugas</div>
                  <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a', marginTop: '2px' }}>
                    {selectedSaleDetail.employeeName || 'Administrator'}
                  </div>
                  <div style={{ fontSize: '11px', color: '#94a3b8' }}>ID: {selectedSaleDetail.employeeId || '-'}</div>
                </div>

                <div style={{ background: '#f8fafc', padding: '12px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Metode Pembayaran</div>
                  <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a', marginTop: '2px' }}>
                    {selectedSaleDetail.paymentMethod || 'TUNAI'}
                  </div>
                  <div style={{ fontSize: '11px', color: '#16a34a', fontWeight: 700 }}>● Terverifikasi</div>
                </div>

                <div style={{ background: (selectedSaleDetail.profitMargin || 0) < 0 ? '#fef2f2' : '#f8fafc', padding: '12px', borderRadius: '12px', border: `1px solid ${(selectedSaleDetail.profitMargin || 0) < 0 ? '#fecaca' : '#e2e8f0'}` }}>
                  <div style={{ fontSize: '11px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>Estimasi Laba Transaksi</div>
                  <div style={{ fontSize: '13.5px', fontWeight: 800, color: (selectedSaleDetail.profitMargin || 0) < 0 ? '#dc2626' : '#16a34a', marginTop: '2px' }}>
                    {formatSignedIDR(selectedSaleDetail.profitMargin || 0)}
                  </div>
                  <div style={{ fontSize: '11px', color: (selectedSaleDetail.profitMargin || 0) < 0 ? '#b91c1c' : '#059669', fontWeight: 700 }}>
                    Margin {selectedSaleDetail.subtotal ? ((selectedSaleDetail.profitMargin / selectedSaleDetail.subtotal) * 100).toFixed(1) : 0}%
                  </div>
                </div>
              </div>

              {/* Items Breakdown Table */}
              <div>
                <div style={{ fontSize: '13px', fontWeight: 800, color: '#334155', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <span>Daftar Produk & Rincian Harga</span>
                  <span style={{ fontSize: '11px', background: '#f1f5f9', color: '#64748b', padding: '1px 8px', borderRadius: '999px', fontWeight: 700 }}>
                    {(selectedSaleDetail.items || []).length} jenis item
                  </span>
                </div>

                <div style={{ border: '1px solid #e2e8f0', borderRadius: '12px', overflow: 'hidden' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: '12.5px' }}>
                    <thead>
                      <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase' }}>
                        <th style={{ padding: '10px 14px' }}>Item / Produk</th>
                        <th style={{ padding: '10px 14px', textAlign: 'center' }}>Qty</th>
                        <th style={{ padding: '10px 14px' }}>Skema Harga</th>
                        <th style={{ padding: '10px 14px', textAlign: 'right' }}>Harga Normal</th>
                        <th style={{ padding: '10px 14px', textAlign: 'right' }}>Harga Dikenakan</th>
                        <th style={{ padding: '10px 14px', textAlign: 'right' }}>Modal HPP &amp; Laba</th>
                        <th style={{ padding: '10px 14px', textAlign: 'right' }}>Subtotal</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(selectedSaleDetail.items || []).map((it: any, idx: number) => {
                        const isSpecial = Boolean(it.isCustomPrice);
                        const hasDiff = isSpecial && it.originalPrice && it.originalPrice !== it.price;
                        const diffPerUnit = hasDiff ? (it.originalPrice - it.price) : 0;

                        return (
                          <tr key={idx} style={{
                            borderBottom: idx < (selectedSaleDetail.items || []).length - 1 ? '1px solid #f1f5f9' : 'none',
                            background: isSpecial ? '#fffdf7' : 'transparent'
                          }}>
                            {/* Nama Produk */}
                            <td style={{ padding: '12px 14px' }}>
                              <div style={{ fontWeight: 700, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                                <span>{it.name}</span>
                                {it.tierType === 'BOX' && (
                                  <span style={{ fontSize: '10.5px', fontWeight: 800, background: '#fef3c7', color: '#92400e', border: '1px solid #fde68a', padding: '1px 6px', borderRadius: '4px' }}>
                                    DUS ({it.tierMultiplier || 1} pcs)
                                  </span>
                                )}
                                {it.tierType === 'MID' && (
                                  <span style={{ fontSize: '10.5px', fontWeight: 800, background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd', padding: '1px 6px', borderRadius: '4px' }}>
                                    {(it.tierUnit || 'MID').toUpperCase()} ({it.tierMultiplier || 1} pcs)
                                  </span>
                                )}
                                {it.tierType === 'RETAIL' && (
                                  <span style={{ fontSize: '10px', fontWeight: 700, background: '#f1f5f9', color: '#475569', border: '1px solid #e2e8f0', padding: '1px 6px', borderRadius: '4px' }}>
                                    ECER
                                  </span>
                                )}
                              </div>
                              {it.variantName && !it.variantName.startsWith('[') && (
                                <div style={{ fontSize: '11px', color: '#64748b' }}>
                                  Varian: {it.variantName}
                                </div>
                              )}
                              {isSpecial && it.customPriceNote && (
                                <div style={{
                                  fontSize: '11px', color: '#92400e', background: '#fef3c7',
                                  padding: '2px 8px', borderRadius: '4px', width: 'fit-content',
                                  marginTop: '4px', fontStyle: 'italic', display: 'flex', alignItems: 'center', gap: '4px'
                                }}>
                                  <Info size={11} /> Catatan Kasir: "{it.customPriceNote}"
                                </div>
                              )}
                            </td>

                            {/* Qty */}
                            <td style={{ padding: '12px 14px', textAlign: 'center', fontWeight: 800, color: '#0f172a' }}>
                              {it.qty} <span style={{ fontSize: '11px', color: '#64748b', fontWeight: 600 }}>{it.tierUnit || 'Pcs'}</span>
                              {it.tierMultiplier && it.tierMultiplier > 1 && (
                                <div style={{ fontSize: '10px', color: '#94a3b8', fontWeight: 500 }}>
                                  ({it.qty * it.tierMultiplier} pcs)
                                </div>
                              )}
                            </td>

                            {/* Skema Harga */}
                            <td style={{ padding: '12px 14px' }}>
                              {isSpecial ? (
                                it.customPriceNote?.toLowerCase().includes('grosir') ? (
                                  <span style={{
                                    background: '#e0f2fe', color: '#0369a1', border: '1px solid #bae6fd',
                                    borderRadius: '6px', padding: '3px 8px', fontSize: '11px', fontWeight: 800,
                                    display: 'inline-flex', alignItems: 'center', gap: '4px'
                                  }}>
                                    <Package size={11} /> GROSIR
                                  </span>
                                ) : (
                                  <span style={{
                                    background: '#fef3c7', color: '#b45309', border: '1px solid #fde68a',
                                    borderRadius: '6px', padding: '3px 8px', fontSize: '11px', fontWeight: 800,
                                    display: 'inline-flex', alignItems: 'center', gap: '4px'
                                  }}>
                                    <Tag size={11} /> SPECIAL (Manual)
                                  </span>
                                )
                              ) : (
                                <span style={{
                                  background: '#f1f5f9', color: '#64748b',
                                  borderRadius: '6px', padding: '3px 8px', fontSize: '11px', fontWeight: 700
                                }}>
                                  Standard POS
                                </span>
                              )}
                            </td>

                            {/* Harga Normal */}
                            <td style={{ padding: '12px 14px', textAlign: 'right', color: '#64748b' }}>
                              {formatIDR(it.originalPrice || it.price)}
                            </td>

                            {/* Harga Dikenakan */}
                            <td style={{ padding: '12px 14px', textAlign: 'right' }}>
                              <div style={{ fontWeight: 800, color: isSpecial ? '#b45309' : '#0f172a' }}>
                                {formatIDR(it.price)}
                              </div>
                              {hasDiff && (
                                <div style={{ fontSize: '10.5px', color: diffPerUnit > 0 ? '#16a34a' : '#dc2626', fontWeight: 700 }}>
                                  {diffPerUnit > 0 ? `Hemat ${formatIDR(diffPerUnit)}/unit` : `Markup +${formatIDR(Math.abs(diffPerUnit))}`}
                                </div>
                              )}
                            </td>

                            {/* Modal HPP & Laba per Item + Koreksi Cepat */}
                            <td style={{ padding: '12px 14px', textAlign: 'right' }}>
                              {(() => {
                                const lineCost = Math.round(Number(it.itemCost) || 0);
                                const lineSub = Math.round(Number(it.subtotal || it.price * it.qty) || 0);
                                const lineProf = lineSub - lineCost;
                                const isItemLoss = lineProf < 0;
                                return (
                                  <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: '2px' }}>
                                    <div style={{ fontWeight: 800, fontSize: '12px', color: isItemLoss ? '#dc2626' : '#16a34a' }}>
                                      {formatSignedIDR(lineProf)}
                                    </div>
                                    <div style={{ fontSize: '10.5px', color: '#64748b' }}>
                                      Modal: {formatIDR(lineCost)}{' '}
                                      <span
                                        style={{
                                          fontSize: '9.5px',
                                          fontWeight: 700,
                                          padding: '0 4px',
                                          borderRadius: '4px',
                                          background: it.isHppSnapshotLocked ? '#dcfce7' : '#f1f5f9',
                                          color: it.isHppSnapshotLocked ? '#166534' : '#64748b',
                                        }}
                                        title={it.isHppSnapshotLocked ? 'HPP historis saat transaksi sudah terkunci' : 'Menggunakan HPP Master Stok saat ini (nota sebelum fitur snapshot)'}
                                      >
                                        {it.isHppSnapshotLocked ? '🔒 Terkunci' : 'Master'}
                                      </span>
                                    </div>
                                    <div style={{ display: 'flex', gap: '4px', marginTop: '3px' }}>
                                      <button
                                        type="button"
                                        onClick={() => void handleQuickEditHistoricalHpp(selectedSaleDetail.id, it)}
                                        style={{
                                          border: isItemLoss ? '1px solid #fca5a5' : '1px solid #cbd5e1',
                                          background: isItemLoss ? '#fef2f2' : '#ffffff',
                                          color: isItemLoss ? '#b91c1c' : '#334155',
                                          borderRadius: '5px',
                                          padding: '2px 6px',
                                          fontSize: '10px',
                                          fontWeight: 800,
                                          cursor: 'pointer',
                                        }}
                                        title="Koreksi HPP historis khusus di nota lama ini (tanpa mengubah HPP Master Stok hari ini)"
                                      >
                                        ✏️ Set HPP Nota
                                      </button>
                                      {isItemLoss && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            setSelectedSaleDetail(null);
                                            navigate(`/backoffice/stock?editSearch=${encodeURIComponent(it.name)}`);
                                          }}
                                          style={{
                                            border: '1px solid #bfdbfe',
                                            background: '#eff6ff',
                                            color: '#1d4ed8',
                                            borderRadius: '5px',
                                            padding: '2px 6px',
                                            fontSize: '10px',
                                            fontWeight: 800,
                                            cursor: 'pointer',
                                          }}
                                          title="Buka produk ini di Manajemen Stok untuk memeriksa HPP Master Stok"
                                        >
                                          📦 Stok
                                        </button>
                                      )}
                                    </div>
                                  </div>
                                );
                              })()}
                            </td>

                            {/* Subtotal */}
                            <td style={{ padding: '12px 14px', textAlign: 'right', fontWeight: 800, color: '#0f172a' }}>
                              {formatIDR(it.subtotal || it.price * it.qty)}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* VOID Banner */}
              {selectedSaleDetail.status === 'VOID' && (
                <div style={{
                  background: '#fee2e2', border: '1.5px solid #fca5a5', borderRadius: '14px', padding: '14px 18px',
                  display: 'flex', alignItems: 'center', gap: '12px', color: '#991b1b'
                }}>
                  <AlertTriangle size={24} color="#dc2626" />
                  <div>
                    <div style={{ fontWeight: 800, fontSize: '14px' }}>Transaksi Telah Dibatalkan (VOID)</div>
                    <div style={{ fontSize: '12px', marginTop: '2px' }}>
                      {selectedSaleDetail.notes || 'Seluruh item transaksi ini telah dikembalikan ke stok gudang/rak.'}
                    </div>
                  </div>
                </div>
              )}

              {/* Wholesale Tempo / Installment Status Card */}
              {(selectedSaleDetail.paymentStatus === 'PARTIAL' || selectedSaleDetail.paymentStatus === 'UNPAID') && selectedSaleDetail.status !== 'VOID' && (
                <div style={{
                  background: '#fffbeb', border: '1.5px solid #fde68a', borderRadius: '14px', padding: '16px',
                  display: 'flex', flexDirection: 'column', gap: '10px'
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <Clock size={18} color="#d97706" />
                      <span style={{ fontSize: '13.5px', fontWeight: 800, color: '#92400e' }}>
                        Status Pembayaran: {selectedSaleDetail.paymentStatus === 'PARTIAL' ? 'SEBAGIAN / CICILAN' : 'TEMPO / BELUM LUNAS'}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setPaymentSale(selectedSaleDetail);
                        setSelectedSaleDetail(null);
                      }}
                      style={{
                        background: '#059669', color: '#ffffff', border: 'none', borderRadius: '8px',
                        padding: '6px 14px', fontSize: '12px', fontWeight: 800, cursor: 'pointer',
                        display: 'inline-flex', alignItems: 'center', gap: '6px'
                      }}
                    >
                      <CreditCard size={14} /> Bayar Cicilan / Pelunasan
                    </button>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '10px', background: '#ffffff', padding: '10px 14px', borderRadius: '10px', border: '1px solid #fef3c7' }}>
                    <div>
                      <div style={{ fontSize: '11px', color: '#64748b' }}>Total Tagihan:</div>
                      <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>{formatIDR(selectedSaleDetail.total)}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: '11px', color: '#64748b' }}>Sudah Dibayar:</div>
                      <div style={{ fontSize: '14px', fontWeight: 800, color: '#16a34a' }}>{formatIDR(selectedSaleDetail.paidAmount || 0)}</div>
                    </div>
                    <div>
                      <div style={{ fontSize: '11px', color: '#b91c1c' }}>Sisa Piutang:</div>
                      <div style={{ fontSize: '15px', fontWeight: 900, color: '#dc2626' }}>
                        {formatIDR(selectedSaleDetail.remainingAmount != null ? selectedSaleDetail.remainingAmount : Math.max(0, selectedSaleDetail.total - (selectedSaleDetail.paidAmount || 0)))}
                      </div>
                    </div>
                  </div>

                  {selectedSaleDetail.dueDate && (
                    <div style={{ fontSize: '12px', color: '#92400e', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Calendar size={13} />
                      <span>Jatuh Tempo: <strong>{new Date(selectedSaleDetail.dueDate).toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</strong></span>
                    </div>
                  )}
                  {selectedSaleDetail.notes && (
                    <div style={{ fontSize: '11.5px', color: '#78350f', background: '#fef3c7', padding: '6px 10px', borderRadius: '6px' }}>
                      Catatan: "{selectedSaleDetail.notes}"
                    </div>
                  )}
                </div>
              )}

              {/* Riwayat Pembayaran Cicilan */}
              {selectedSaleDetail.payments && selectedSaleDetail.payments.length > 0 && (
                <div style={{ background: '#f8fafc', borderRadius: '12px', padding: '12px 16px', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#334155', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Clock size={14} /> Riwayat Pembayaran Masuk ({selectedSaleDetail.payments.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {selectedSaleDetail.payments.map((p: any, idx: number) => (
                      <div key={idx} style={{
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                        background: '#ffffff', padding: '8px 12px', borderRadius: '8px', border: '1px solid #e2e8f0', fontSize: '12px'
                      }}>
                        <div>
                          <span style={{ fontWeight: 700, color: '#0f172a' }}>{new Date(p.payment_date).toLocaleDateString('id-ID')} • {new Date(p.payment_date).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })}</span>
                          <span style={{ color: '#64748b', marginLeft: '6px' }}>({p.payment_method})</span>
                          {p.note && <div style={{ fontSize: '11px', color: '#94a3b8' }}>{p.note}</div>}
                        </div>
                        <div style={{ fontWeight: 800, color: '#16a34a' }}>
                          +{formatIDR(p.amount)}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Riwayat Retur Penjualan */}
              {selectedSaleDetail.returns && selectedSaleDetail.returns.length > 0 && (
                <div style={{ background: '#fef2f2', borderRadius: '12px', padding: '12px 16px', border: '1px solid #fecaca' }}>
                  <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#991b1b', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <RotateCcw size={14} /> Riwayat Retur Penjualan ({selectedSaleDetail.returns.length})
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    {selectedSaleDetail.returns.map((ret: any, idx: number) => (
                      <div key={idx} style={{
                        background: '#ffffff', padding: '8px 12px', borderRadius: '8px', border: '1px solid #fed7d7', fontSize: '12px'
                      }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span style={{ fontWeight: 700, color: '#0f172a' }}>No. Retur: {ret.return_number}</span>
                          <span style={{ fontWeight: 800, color: '#dc2626' }}>Refund: -{formatIDR(ret.total_refund)}</span>
                        </div>
                        <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                          Alasan: {ret.reason || 'Barang Diretur'} • Metode: {ret.refund_method === 'CASH' ? 'Pengembalian Uang Kas' : 'Potong Tagihan'}
                        </div>
                        {ret.items && ret.items.length > 0 && (
                          <div style={{ marginTop: '4px', fontSize: '11px', color: '#334155', borderTop: '1px dashed #e2e8f0', paddingTop: '4px' }}>
                            Item diretur: {ret.items.map((i: any) => `${i.quantity}x ${i.product?.name || 'Produk'} (${i.return_to_stock ? 'Masuk Stok' : 'Rusak/Afkir'})`).join(', ')}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Hitung Rincian Finansial & Catatan */}
              {(() => {
                const effSubtotal = Number(selectedSaleDetail.subtotal || selectedSaleDetail.total) || 0;
                const effTotal = Number(selectedSaleDetail.total || selectedSaleDetail.subtotal) || 0;
                let effDiscount = selectedSaleDetail.discount != null ? Number(selectedSaleDetail.discount) : 0;
                let effShipping = selectedSaleDetail.shippingCost != null ? Number(selectedSaleDetail.shippingCost) : 0;

                // Ekstrak dari notes jika tersimpan dalam tag
                if (!effDiscount && selectedSaleDetail.notes) {
                  const dMatch = String(selectedSaleDetail.notes).match(/\[(?:DISCOUNT|DISKON):(\d+)\]/i);
                  if (dMatch) effDiscount = Number(dMatch[1]);
                }
                if (!effShipping && selectedSaleDetail.notes) {
                  const sMatch = String(selectedSaleDetail.notes).match(/\[(?:SHIPPING|ONGKIR):(\d+)\]/i);
                  if (sMatch) effShipping = Number(sMatch[1]);
                }

                // Fallback cerdas jika subtotal > total dan diskon masih 0
                if (!effDiscount && effSubtotal > effTotal) {
                  effDiscount = Math.max(0, effSubtotal - effTotal - (selectedSaleDetail.tax || 0) + effShipping);
                }

                const cleanedNote = cleanNotes(selectedSaleDetail.notes);

                return (
                  <>
                    {/* Kotak Catatan Transaksi Khusus (Jika ada) */}
                    {cleanedNote && (
                      <div style={{
                        background: '#fffbeb', border: '1.5px dashed #f59e0b', borderRadius: '14px',
                        padding: '12px 16px', display: 'flex', alignItems: 'flex-start', gap: '12px'
                      }}>
                        <div style={{
                          width: '32px', height: '32px', borderRadius: '10px', background: '#fef3c7',
                          color: '#d97706', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0
                        }}>
                          <FileText size={18} />
                        </div>
                        <div style={{ flex: 1 }}>
                          <div style={{ fontSize: '11px', fontWeight: 800, color: '#b45309', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                            Catatan Khusus Transaksi / Invoice:
                          </div>
                          <div style={{ fontSize: '13px', fontWeight: 600, color: '#78350f', marginTop: '2px', lineHeight: 1.4 }}>
                            "{cleanedNote}"
                          </div>
                        </div>
                      </div>
                    )}

                    {/* Financial Calculation Summary */}
                    <div style={{
                      background: '#f8fafc', borderRadius: '14px', padding: '18px 20px',
                      border: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: '9px'
                    }}>
                      <div style={{ fontSize: '11px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.5px', marginBottom: '2px' }}>
                        Rincian Perhitungan Finansial
                      </div>

                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#475569' }}>
                        <span>Subtotal Belanja (Item Produk)</span>
                        <span style={{ fontWeight: 700, color: '#0f172a' }}>{formatIDR(effSubtotal)}</span>
                      </div>

                      {selectedSaleDetail.hasSpecialPrice && selectedSaleDetail.totalSpecialSavings > 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#b45309', fontWeight: 700 }}>
                          <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                            <Tag size={13} /> Hemat Harga Khusus / Grosir
                          </span>
                          <span>-{formatIDR(selectedSaleDetail.totalSpecialSavings)}</span>
                        </div>
                      )}

                      {effDiscount > 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#dc2626', fontWeight: 700 }}>
                          <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                            <Tag size={13} /> Diskon Keseluruhan Transaksi
                          </span>
                          <span style={{ fontSize: '13.5px' }}>-{formatIDR(effDiscount)}</span>
                        </div>
                      )}

                      {effShipping > 0 && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#0284c7', fontWeight: 700 }}>
                          <span style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                            <Truck size={13} /> Biaya Ongkir / Pengiriman
                          </span>
                          <span style={{ fontSize: '13.5px' }}>+{formatIDR(effShipping)}</span>
                        </div>
                      )}

                      {selectedSaleDetail.tax ? (
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#475569' }}>
                          <span>Pajak (PB1 / PPN)</span>
                          <span style={{ fontWeight: 700, color: '#0f172a' }}>+{formatIDR(selectedSaleDetail.tax)}</span>
                        </div>
                      ) : null}

                      {selectedSaleDetail.rounding ? (
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '13px', color: '#64748b' }}>
                          <span>Pembulatan</span>
                          <span style={{ fontWeight: 700 }}>+{formatIDR(selectedSaleDetail.rounding)}</span>
                        </div>
                      ) : null}

                      <div style={{
                        borderTop: '2px solid #e2e8f0', paddingTop: '12px', marginTop: '4px',
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center'
                      }}>
                        <div>
                          <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#0f172a' }}>TOTAL AKHIR TRANSAKSI</div>
                          <div style={{ fontSize: '11px', color: '#64748b' }}>
                            Metode: <strong>{selectedSaleDetail.paymentMethod || 'TUNAI'}</strong>
                            {selectedSaleDetail.status !== 'VOID' && (selectedSaleDetail.paymentMethod || '').toUpperCase() !== 'TEMPO' && (
                              <> • Masuk ke: <strong style={{ color: '#0284c7' }}>{resolveSaleAccountLabel(selectedSaleDetail)}</strong></>
                            )}
                          </div>
                        </div>
                        <div style={{ textAlign: 'right' }}>
                          <div style={{ fontSize: '24px', fontWeight: 900, color: '#0f172a' }}>
                            {formatIDR(effTotal)}
                          </div>
                          <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 600 }}>
                            Modal (HPP): <strong>{formatIDR(selectedSaleDetail.totalPurchasePrice ?? Math.max(0, effTotal - (selectedSaleDetail.profitMargin || 0)))}</strong> • Laba: <strong style={{ color: (selectedSaleDetail.profitMargin || 0) < 0 ? '#dc2626' : '#16a34a' }}>{formatSignedIDR(selectedSaleDetail.profitMargin || 0)}</strong>
                          </div>
                        </div>
                      </div>

                      {/* Rincian Arus Kas & Pembayaran Detail */}
                      {selectedSaleDetail.status !== 'VOID' && selectedSaleDetail.paymentStatus !== 'UNPAID' && (() => {
                        const isCashDetail = (selectedSaleDetail.paymentMethod || 'TUNAI').toUpperCase() === 'TUNAI';
                        const tenderedDetail = isCashDetail
                          ? (selectedSaleDetail.tendered != null ? Number(selectedSaleDetail.tendered) : effTotal)
                          : effTotal;
                        const changeDetail = isCashDetail
                          ? (selectedSaleDetail.change != null ? Math.max(0, Number(selectedSaleDetail.change)) : Math.max(0, tenderedDetail - effTotal))
                          : 0;
                        const netInDetail = Math.max(0, tenderedDetail - changeDetail);
                        return (
                          <div style={{
                            borderTop: '1px dashed #cbd5e1',
                            paddingTop: '12px',
                            marginTop: '6px',
                            display: 'grid',
                            gridTemplateColumns: 'repeat(3, 1fr)',
                            gap: '10px'
                          }}>
                            <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '10px 12px' }}>
                              <div style={{ fontSize: '10.5px', fontWeight: 700, color: '#64748b', textTransform: 'uppercase' }}>
                                {isCashDetail ? 'Uang Tunai Diterima' : 'Nominal Dibayar'}
                              </div>
                              <div style={{ fontSize: '16px', fontWeight: 900, color: '#0f172a', marginTop: '2px' }}>
                                {formatIDR(tenderedDetail)}
                              </div>
                            </div>
                            <div style={{ background: changeDetail > 0 ? '#fffbeb' : '#f8fafc', border: `1px solid ${changeDetail > 0 ? '#fde68a' : '#e2e8f0'}`, borderRadius: '10px', padding: '10px 12px' }}>
                              <div style={{ fontSize: '10.5px', fontWeight: 700, color: changeDetail > 0 ? '#b45309' : '#64748b', textTransform: 'uppercase' }}>
                                Uang Kembalian
                              </div>
                              <div style={{ fontSize: '16px', fontWeight: 900, color: changeDetail > 0 ? '#d97706' : '#16a34a', marginTop: '2px' }}>
                                {formatIDR(changeDetail)}
                              </div>
                            </div>
                            <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '10px', padding: '10px 12px' }}>
                              <div style={{ fontSize: '10.5px', fontWeight: 700, color: '#047857', textTransform: 'uppercase' }}>
                                Kas Bersih Masuk
                              </div>
                              <div style={{ fontSize: '16px', fontWeight: 900, color: '#059669', marginTop: '2px' }}>
                                {formatIDR(netInDetail)}
                              </div>
                            </div>
                          </div>
                        );
                      })()}
                    </div>
                  </>
                );
              })()}
            </div>

            {/* Modal Footer Actions */}
            <div style={{
              padding: '14px 24px', borderTop: '1px solid #f1f5f9', background: '#fafbfc',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px'
            }}>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                <button
                  type="button"
                  onClick={() => setSelectedSaleDetail(null)}
                  style={{
                    background: '#f1f5f9', border: '1px solid #cbd5e1', borderRadius: '10px',
                    padding: '9px 18px', fontSize: '13px', fontWeight: 700, color: '#475569', cursor: 'pointer'
                  }}
                >
                  Tutup
                </button>

                {selectedSaleDetail.status !== 'VOID' && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = selectedSaleDetail;
                      setSelectedSaleDetail(null);
                      void requestVoidInvoice(target);
                    }}
                    style={{
                      background: '#fff1f2', border: '1px solid #fecdd3', borderRadius: '10px',
                      padding: '9px 14px', fontSize: '12px', fontWeight: 700, color: '#e11d48',
                      display: 'inline-flex', alignItems: 'center', gap: '5px', cursor: 'pointer'
                    }}
                    title="Batalkan transaksi ini dan kembalikan stok"
                  >
                    <Trash2 size={13} /> Void Nota
                  </button>
                )}
              </div>

              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                {selectedSaleDetail.status !== 'VOID' && (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const target = selectedSaleDetail;
                        setSelectedSaleDetail(null);
                        void requestEditInvoice(target);
                      }}
                      style={{
                        background: '#ffffff', border: '1.5px solid #2563eb', borderRadius: '10px',
                        padding: '9px 15px', fontSize: '13px', fontWeight: 800, color: '#2563eb',
                        display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer'
                      }}
                    >
                      <Edit3 size={14} /> Edit Invoice
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const target = selectedSaleDetail;
                        setSelectedSaleDetail(null);
                        void requestReturnInvoice(target);
                      }}
                      style={{
                        background: '#fff7ed', border: '1.5px solid #fdba74', borderRadius: '10px',
                        padding: '9px 15px', fontSize: '13px', fontWeight: 800, color: '#c2410c',
                        display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer'
                      }}
                    >
                      <RotateCcw size={14} /> Retur Barang
                    </button>

                    {Boolean(selectedSaleDetail.paymentStatus === 'PARTIAL' || selectedSaleDetail.paymentStatus === 'UNPAID' || (selectedSaleDetail.remainingAmount && selectedSaleDetail.remainingAmount > 0)) && (
                      <button
                        type="button"
                        onClick={() => {
                          setPaymentSale(selectedSaleDetail);
                          setSelectedSaleDetail(null);
                        }}
                        style={{
                          background: '#059669', border: 'none', borderRadius: '10px',
                          padding: '9px 16px', fontSize: '13px', fontWeight: 800, color: '#ffffff',
                          display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer',
                          boxShadow: '0 2px 4px rgba(5, 150, 105, 0.25)'
                        }}
                      >
                        <CreditCard size={14} /> Bayar Cicilan
                      </button>
                    )}
                  </>
                )}

                <button
                  type="button"
                  onClick={() => {
                    const saleToReprint = selectedSaleDetail;
                    setSelectedSaleDetail(null);
                    setReprint({
                      sale: saleToReprint,
                      options: { storeName: appName, customerName: saleToReprint.customerName, taxEnabled, taxRate }
                    });
                  }}
                  style={{
                    background: '#0f172a', border: 'none', borderRadius: '10px',
                    padding: '9px 18px', fontSize: '13px', fontWeight: 700, color: '#ffffff',
                    display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer'
                  }}
                >
                  <Printer size={14} /> Cetak Struk
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* =====================================================================
          RECEIPT MODAL (CETAK ULANG STRUK)
          ===================================================================== */}
      {reprint && (
        <ReceiptModal
          sale={reprint.sale}
          options={reprint.options}
          autoPrint={false}
          title="Cetak Ulang Struk"
          onClose={() => setReprint(null)}
        />
      )}

      {/* =====================================================================
          EDIT INVOICE MODAL
          ===================================================================== */}
      {editingInvoiceSale && (
        <EditInvoiceModal
          sale={editingInvoiceSale}
          onClose={() => setEditingInvoiceSale(null)}
          onSuccess={() => fetchSales()}
        />
      )}

      {/* =====================================================================
          SALES RETURN MODAL
          ===================================================================== */}
      {returnSale && (
        <SalesReturnModal
          sale={returnSale}
          onClose={() => setReturnSale(null)}
          onSuccess={() => fetchSales()}
        />
      )}

      {/* =====================================================================
          INSTALLMENT PAYMENT MODAL
          ===================================================================== */}
      {paymentSale && (
        <InstallmentPaymentModal
          sale={paymentSale}
          onClose={() => setPaymentSale(null)}
          onSuccess={() => fetchSales()}
        />
      )}

      {/* =====================================================================
          VOID TRANSACTION MODAL
          ===================================================================== */}
      {voidSaleTarget && (
        <VoidTransactionModal
          sale={voidSaleTarget}
          onClose={() => setVoidSaleTarget(null)}
          onSuccess={() => fetchSales()}
        />
      )}

    </div>
  );
};

export default Reports;
