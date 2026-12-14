import React, { useState, useMemo, useEffect } from 'react';
import type { SalesTransaction, Product } from '../types';
import {
  runApriori,
  runParameterTuningSweep,
  savePublishedAprioriConfig,
  loadPublishedAprioriConfig,
  fetchServerAssociationAnalysis,
  fetchServerParameterTuning,
  publishAprioriToServer,
  getCrossSellingSuggestions,
  buildShelfGraphClusters,
  analyzeBundleProfitability,
  type AssociationRule,
  type AprioriAnalysisResult,
  type ParameterTuningRow,
  type PublishedAprioriConfig,
  type AdoptionStats,
  type ShelfGraphCluster,
} from '../utils/apriori';
import { getSocket } from '../utils/socket';
import { BundleManagerModal, type BundlePrefillDraft } from './BundleManagerModal';
import {
  loadLocalBundles,
  fetchBundlesFromServer,
  saveLocalBundles,
  BUNDLES_UPDATED_EVENT,
  type ProductBundle,
} from '../utils/bundles';
import {
  Sparkles, TrendingUp, Layers, ShoppingBag,
  ArrowRight, Download, CheckCircle2, AlertCircle, Info,
  Lightbulb, Search, X, Eye, Sliders, ChevronDown, ChevronUp,
  Gauge, ShieldCheck, Send,
  Package, Copy, Check, Server
} from 'lucide-react';
import * as XLSX from 'xlsx';

interface Props {
  sales: SalesTransaction[];
  products: Product[];
}

function getProductTotalStock(p: Product): number {
  if (p.variants && p.variants.length > 0) {
    return p.variants.reduce((sum, v) => sum + (Number(v.stock) || 0), 0);
  }
  return Number(p.stock) || 0;
}

function formatIDR(val: number): string {
  return 'Rp ' + Math.round(val).toLocaleString('id-ID');
}

const APRIORI_UI_PARAMS_KEY = 'pos_apriori_ui_params_v1';

function loadSavedAprioriUiParams(): { minSupportPct: number; minConfidencePct: number } {
  try {
    const raw = localStorage.getItem(APRIORI_UI_PARAMS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      const sup = Number(parsed?.minSupportPct);
      const conf = Number(parsed?.minConfidencePct);
      if (Number.isFinite(sup) && sup >= 1 && sup <= 30 && Number.isFinite(conf) && conf >= 10 && conf <= 90) {
        return { minSupportPct: sup, minConfidencePct: conf };
      }
    }
  } catch {
    // ignore
  }
  const pub = loadPublishedAprioriConfig();
  if (pub && Number.isFinite(pub.minSupportPct) && Number.isFinite(pub.minConfidencePct)) {
    return { minSupportPct: pub.minSupportPct, minConfidencePct: pub.minConfidencePct };
  }
  return { minSupportPct: 3, minConfidencePct: 30 };
}

export const AprioriAnalyticsTab: React.FC<Props> = ({ sales, products }) => {
  // Parameter State (persisten di localStorage & sinkron dengan konfigurasi aktif PostgreSQL)
  const initialUiParams = useMemo(() => loadSavedAprioriUiParams(), []);
  const [minSupportPct, setMinSupportPct] = useState<number>(initialUiParams.minSupportPct);
  const [minConfidencePct, setMinConfidencePct] = useState<number>(initialUiParams.minConfidencePct);
  const hydratedFromServerRef = React.useRef<boolean>(Boolean(localStorage.getItem(APRIORI_UI_PARAMS_KEY)));

  useEffect(() => {
    try {
      localStorage.setItem(APRIORI_UI_PARAMS_KEY, JSON.stringify({ minSupportPct, minConfidencePct }));
    } catch {
      // ignore
    }
  }, [minSupportPct, minConfidencePct]);
  const [timeFilter, setTimeFilter] = useState<'all' | '30' | '7'>('all');
  const [cutoffStart, setCutoffStart] = useState<string>('');
  const [cutoffEnd, setCutoffEnd] = useState<string>('');
  const [splitMode, setSplitMode] = useState<'all' | 'chronological_80_20'>('chronological_80_20');
  const [disabledRuleKeys, setDisabledRuleKeys] = useState<Set<string>>(() => new Set());
  const [serverTuningRows, setServerTuningRows] = useState<ParameterTuningRow[] | null>(null);
  const [onlyPositiveLift, setOnlyPositiveLift] = useState<boolean>(true);
  const [minTwoOccurrences, setMinTwoOccurrences] = useState<boolean>(true);
  const [useTimeDecay, setUseTimeDecay] = useState<boolean>(false);
  const [showParameters, setShowParameters] = useState<boolean>(true);

  // Navigation State (5 Tab: Rules, Etalase & Bundling, Tahapan, Evaluasi Data Uji 20%, Simulator Kasir)
  const [activeSubTab, setActiveSubTab] = useState<'rules' | 'etalase' | 'steps' | 'evaluation' | 'simulator'>('rules');
  const [evalK, setEvalK] = useState<1 | 3 | 5>(3);

  // Table Filter & Search State
  const [ruleSearch, setRuleSearch] = useState<string>('');
  const [ruleStrengthFilter, setRuleStrengthFilter] = useState<'all' | 'strong' | 'moderate' | 'rejected'>('all');
  const [ruleSortBy, setRuleSortBy] = useState<'lift' | 'confidence' | 'support'>('lift');

  // Selected Rule for Detail Modal & Scatter Hover
  const [selectedRule, setSelectedRule] = useState<AssociationRule | null>(null);
  const [hoveredScatterIdx, setHoveredScatterIdx] = useState<number | null>(null);

  useEffect(() => {
    if (!selectedRule) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSelectedRule(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedRule]);

  // Bundling Discount Calculator, Promo Copy & Bundle Manager State
  const [bundleDiscountPct, setBundleDiscountPct] = useState<number>(10);
  const [copiedPromoIdx, setCopiedPromoIdx] = useState<number | null>(null);
  const [officialBundles, setOfficialBundles] = useState<ProductBundle[]>(() => loadLocalBundles());
  const [isBundleModalOpen, setIsBundleModalOpen] = useState<boolean>(false);
  const [bundlePrefillDraft, setBundlePrefillDraft] = useState<BundlePrefillDraft | null>(null);

  // Simulator State
  const [simCart, setSimCart] = useState<string[]>([]);
  const [simSearch, setSimSearch] = useState<string>('');

  // Published Config & Server Sync State (Arsitektur Three-Tier Gambar III.3)
  const [publishedInfo, setPublishedInfo] = useState<PublishedAprioriConfig | null>(() => loadPublishedAprioriConfig());
  const [publishNotice, setPublishNotice] = useState<string | null>(null);
  const [serverAnalysis, setServerAnalysis] = useState<{
    apriori: AprioriAnalysisResult;
    source: string;
  } | null>(null);
  const [isLoadingServer, setIsLoadingServer] = useState<boolean>(false);
  const [adoptionStats, setAdoptionStats] = useState<AdoptionStats>({ addedCount: 0, checkedOutCount: 0 });
  const [serverRefreshTick, setServerRefreshTick] = useState<number>(0);

  // Mapping lookup nama, stok, harga jual & harga modal produk induk
  const { productNameMap, productStockMap, productPriceMap, productCostMap } = useMemo(() => {
    const nameMap: Record<string, string> = {};
    const stockMap: Record<string, number> = {};
    const priceMap: Record<string, number> = {};
    const costMap: Record<string, number> = {};
    for (const p of products) {
      nameMap[p.id] = p.name;
      stockMap[p.id] = getProductTotalStock(p);
      priceMap[p.id] = Number(p.sellingPrice || p.variants?.[0]?.sellingPrice) || 0;
      costMap[p.id] = Number(p.purchasePrice || p.variants?.[0]?.purchasePrice) || 0;
    }
    return { productNameMap: nameMap, productStockMap: stockMap, productPriceMap: priceMap, productCostMap: costMap };
  }, [products]);

  // Fetch analitik langsung dari Backend Node.js + PostgreSQL (/api/analytics/association)
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(async () => {
      setIsLoadingServer(true);
      const res = await fetchServerAssociationAnalysis({
        minSupport: minSupportPct / 100,
        minConfidence: minConfidencePct / 100,
        days: timeFilter,
        startDate: cutoffStart || undefined,
        endDate: cutoffEnd || undefined,
        splitMode,
        onlyPositiveLift,
        minOccurrences: minTwoOccurrences ? 2 : 1,
        useTimeDecay,
      });
      if (!active) return;
      setIsLoadingServer(false);
      if (res && res.apriori) {
        // Gunakan hasil server bila backend DB punya data atau store lokal memang kosong
        if (res.apriori.preprocessing.rawTransactions > 0 || sales.length === 0) {
          setServerAnalysis({
            apriori: res.apriori,
            source: res.source || 'postgresql_server',
          });
        } else {
          setServerAnalysis(null);
        }
        if (res.publishedConfig) {
          setPublishedInfo(res.publishedConfig);
          savePublishedAprioriConfig(res.publishedConfig);
          if (!hydratedFromServerRef.current) {
            hydratedFromServerRef.current = true;
            const pSup = Number(res.publishedConfig.minSupportPct);
            const pConf = Number(res.publishedConfig.minConfidencePct);
            if (Number.isFinite(pSup) && pSup >= 1 && pSup <= 30) setMinSupportPct(pSup);
            if (Number.isFinite(pConf) && pConf >= 10 && pConf <= 90) setMinConfidencePct(pConf);
          }
        }
        if (res.adoptionStats) {
          setAdoptionStats(res.adoptionStats);
        }
      } else {
        setServerAnalysis(null);
      }
    }, 150);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [minSupportPct, minConfidencePct, timeFilter, cutoffStart, cutoffEnd, splitMode, onlyPositiveLift, minTwoOccurrences, useTimeDecay, serverRefreshTick, sales.length]);

  // Fetch matriks tuning parameter langsung dari Backend PostgreSQL saat tab Evaluasi aktif
  useEffect(() => {
    if (activeSubTab !== 'evaluation') return;
    let active = true;
    fetchServerParameterTuning({
      days: timeFilter,
      startDate: cutoffStart || undefined,
      endDate: cutoffEnd || undefined,
      minOccurrences: minTwoOccurrences ? 2 : 1,
      useTimeDecay,
      evalK,
    }).then(res => {
      if (!active) return;
      if (res && Array.isArray(res.rows)) {
        setServerTuningRows(res.rows);
      } else {
        setServerTuningRows(null);
      }
    });
    return () => { active = false; };
  }, [activeSubTab, timeFilter, cutoffStart, cutoffEnd, minTwoOccurrences, useTimeDecay, evalK, serverRefreshTick]);

  // Listen real-time Socket.IO events (checkout baru, rules dipublikasikan, adopsi kasir AI, paket bundle)
  useEffect(() => {
    fetchBundlesFromServer().then(setOfficialBundles);
    const onBundlesEvent = (e: Event) => {
      const custom = e as CustomEvent<ProductBundle[]>;
      if (Array.isArray(custom.detail)) setOfficialBundles(custom.detail);
    };
    window.addEventListener(BUNDLES_UPDATED_EVENT, onBundlesEvent);

    const socket = getSocket();
    const onRulesUpdated = (cfg: PublishedAprioriConfig) => {
      if (cfg && Array.isArray(cfg.rules)) {
        setPublishedInfo(cfg);
        savePublishedAprioriConfig(cfg);
      }
    };
    const onAdoptionUpdated = (stats: AdoptionStats) => {
      if (stats) setAdoptionStats(stats);
    };
    const onSaleCompleted = () => {
      setServerRefreshTick(t => t + 1);
    };
    const onBundlesSocket = (bundles: ProductBundle[]) => {
      if (Array.isArray(bundles)) {
        saveLocalBundles(bundles);
        setOfficialBundles(bundles);
      }
    };
    socket.on('association_rules_updated', onRulesUpdated);
    socket.on('association_adoption_updated', onAdoptionUpdated);
    socket.on('sale_completed', onSaleCompleted);
    socket.on('product_bundles_updated', onBundlesSocket);
    return () => {
      window.removeEventListener(BUNDLES_UPDATED_EVENT, onBundlesEvent);
      socket.off('association_rules_updated', onRulesUpdated);
      socket.off('association_adoption_updated', onAdoptionUpdated);
      socket.off('sale_completed', onSaleCompleted);
      socket.off('product_bundles_updated', onBundlesSocket);
    };
  }, []);

  // Filter transaksi lokal (fallback offline / mode client)
  const filteredSales = useMemo(() => {
    if (cutoffStart || cutoffEnd) {
      const sMs = cutoffStart ? new Date(`${cutoffStart}T00:00:00`).getTime() : -Infinity;
      const eMs = cutoffEnd ? new Date(`${cutoffEnd}T23:59:59`).getTime() : Infinity;
      return sales.filter(s => {
        const t = new Date(s.date).getTime();
        return t >= sMs && t <= eMs;
      });
    }
    if (timeFilter === 'all') return sales;
    const now = new Date().getTime();
    const days = timeFilter === '30' ? 30 : 7;
    const threshold = now - days * 24 * 60 * 60 * 1000;
    return sales.filter(s => new Date(s.date).getTime() >= threshold);
  }, [sales, timeFilter, cutoffStart, cutoffEnd]);

  // Eksekusi Algoritma Apriori Client (fallback instan bila server DB offline)
  const clientAprioriResult: AprioriAnalysisResult = useMemo(() => {
    return runApriori(filteredSales, minSupportPct / 100, minConfidencePct / 100, productNameMap, {
      excludeSingleItem: true,
      onlyPositiveLift,
      splitMode,
      minSupportCountOverride: minTwoOccurrences ? 2 : 1,
      useTimeDecay,
      recencyHalfLifeDays: 30,
    });
  }, [filteredSales, minSupportPct, minConfidencePct, productNameMap, onlyPositiveLift, splitMode, minTwoOccurrences, useTimeDecay]);

  // Prioritaskan hasil Server PostgreSQL (Gambar III.3), fallback otomatis ke client jika offline
  const aprioriResult: AprioriAnalysisResult = serverAnalysis?.apriori ?? clientAprioriResult;
  const usingServerEngine = Boolean(serverAnalysis);

  // Pengujian penentuan parameter (prioritaskan hasil PostgreSQL Server, fallback otomatis ke lokal)
  const localTuningRows: ParameterTuningRow[] = useMemo(() => {
    if (activeSubTab !== 'evaluation' || serverTuningRows) return [];
    return runParameterTuningSweep(filteredSales, [2, 3, 5, 8, 10], [30, 50, 70], productNameMap, {
      excludeSingleItem: true,
      onlyPositiveLift: true,
      splitMode: 'chronological_80_20',
      minSupportCountOverride: minTwoOccurrences ? 2 : 1,
      useTimeDecay,
      recencyHalfLifeDays: 30,
    }, evalK);
  }, [activeSubTab, serverTuningRows, filteredSales, productNameMap, minTwoOccurrences, useTimeDecay, evalK]);

  const parameterTuningRows: ParameterTuningRow[] = serverTuningRows ?? localTuningRows;
  const bestTuningF1 = useMemo(() => {
    const valid = parameterTuningRows.filter(r => r.validRulesCount > 0 && r.f1Score > 0);
    return valid.length > 0 ? Math.max(...valid.map(r => r.f1Score)) : 0;
  }, [parameterTuningRows]);

  const getRuleKey = (r: AssociationRule) => `${r.antecedent.join('|')}=>${r.consequent.join('|')}`;
  const toggleRuleActive = (r: AssociationRule) => {
    const key = getRuleKey(r);
    setDisabledRuleKeys(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const activeTopKStats = aprioriResult.testEvaluation?.byK?.[evalK];
  const top3Stats = aprioriResult.testEvaluation?.byK?.[3];

  // Filter & Sort Aturan
  const processedRules = useMemo(() => {
    let result = [...aprioriResult.rules];

    if (ruleSearch.trim()) {
      const q = ruleSearch.toLowerCase();
      result = result.filter(
        r =>
          r.antecedentNames.some(n => n.toLowerCase().includes(q)) ||
          r.consequentNames.some(n => n.toLowerCase().includes(q))
      );
    }

    if (ruleStrengthFilter === 'strong') {
      result = result.filter(r => r.lift >= 1.5);
    } else if (ruleStrengthFilter === 'moderate') {
      result = result.filter(r => r.lift > 1.0 && r.lift < 1.5);
    } else if (ruleStrengthFilter === 'rejected') {
      result = result.filter(r => r.lift <= 1.0);
    }

    result.sort((a, b) => {
      if (ruleSortBy === 'lift') return b.lift - a.lift;
      if (ruleSortBy === 'confidence') return b.confidence - a.confidence;
      return b.support - a.support;
    });

    return result;
  }, [aprioriResult.rules, ruleSearch, ruleStrengthFilter, ruleSortBy]);

  // Publikasikan aturan valid (Lift > 1) yang aktif ke Server PostgreSQL + semua Layar Kasir POS
  const handlePublishToCashier = async () => {
    const activeValidRules = aprioriResult.rules.filter(r => r.lift > 1.0 && !disabledRuleKeys.has(getRuleKey(r)));
    const activeEval = aprioriResult.testEvaluation?.byK?.[evalK];
    const payload: PublishedAprioriConfig = {
      minSupportPct,
      minConfidencePct,
      splitMode,
      publishedAt: new Date().toLocaleString('id-ID', {
        day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
      }),
      analyzedTransactions: aprioriResult.analyzedTransactions,
      testTransactions: aprioriResult.preprocessing.testTransactions,
      evalK,
      hitRateK: activeEval?.hitRate || 0,
      precisionK: activeEval?.precision || 0,
      recallK: activeEval?.recall || 0,
      f1ScoreK: activeEval?.f1Score || 0,
      startDate: cutoffStart || undefined,
      endDate: cutoffEnd || undefined,
      rules: activeValidRules,
    };
    const saved = await publishAprioriToServer(payload);
    setPublishedInfo(saved);
    setPublishNotice(
      saved.syncedFromServer
        ? `${activeValidRules.length} aturan aktif (Lift > 1) tersimpan di PostgreSQL & aktif real-time di semua Layar Kasir!`
        : `${activeValidRules.length} aturan aktif (Lift > 1) diaktifkan di Layar Kasir lokal (mode offline).`
    );
    setTimeout(() => setPublishNotice(null), 4500);
  };

  // Ekspor hasil aturan asosiasi ke Excel
  const handleExportExcel = () => {
    if (aprioriResult.rules.length === 0) {
      alert('Belum ada aturan asosiasi yang memenuhi ambang batas untuk diekspor.');
      return;
    }

    const dataRows = aprioriResult.rules.map((rule, idx) => ({
      No: idx + 1,
      'Premis / Jika Membeli (Antecedent)': rule.antecedentNames.join(' + '),
      'Maka Membeli (Consequent)': rule.consequentNames.join(' + '),
      'Support P(A∪B)': (rule.support * 100).toFixed(2) + '%',
      'Confidence P(B|A)': (rule.confidence * 100).toFixed(2) + '%',
      'Lift Ratio': rule.lift.toFixed(3),
      'Leverage': rule.leverage !== undefined ? rule.leverage.toFixed(4) : '-',
      'Conviction': rule.conviction !== undefined ? rule.conviction.toFixed(3) : '-',
      'Kulczynski': rule.kulczynski !== undefined ? rule.kulczynski.toFixed(3) : '-',
      'Imbalance Ratio': rule.imbalanceRatio !== undefined ? rule.imbalanceRatio.toFixed(3) : '-',
      'Kategori Korelasi':
        rule.recommendationType === 'STRONG_POSITIVE'
          ? 'Sangat Kuat (Lift ≥ 1.5)'
          : rule.recommendationType === 'MODERATE_POSITIVE'
          ? 'Korelasi Positif (1 < Lift < 1.5)'
          : rule.recommendationType === 'INDEPENDENT'
          ? 'Independen (Lift ≈ 1)'
          : 'Korelasi Negatif / Ditolak (Lift < 1)',
      ...(splitMode === 'chronological_80_20'
        ? {
            'Validasi Uji 20%': rule.validatedOnTest ? 'Terbukti (Lift > 1)' : 'Belum Muncul / Lemah',
            'Lift Data Uji': rule.testLift !== undefined ? rule.testLift.toFixed(2) + 'x' : '-',
          }
        : {}),
      'Interpretasi Bisnis': rule.interpretation,
    }));

    const ws = XLSX.utils.json_to_sheet(dataRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Aturan Asosiasi Apriori');
    XLSX.writeFile(wb, `Hasil_Apriori_VelcoProShop_${Date.now()}.xlsx`);
  };

  // Ekspor hasil pengujian parameter & evaluasi data uji 20% (Hit Rate@K, Precision@K, Recall@K, F1-Score@K) ke Excel (siap pakai Bab IV TA2!)
  const handleExportEvaluationExcel = () => {
    const wb = XLSX.utils.book_new();
    const tuningData = parameterTuningRows.map((row, idx) => ({
      No: idx + 1,
      'Min. Support': `${row.minSupportPct}%`,
      'Min. Confidence': `${row.minConfidencePct}%`,
      'Frequent Itemsets': row.frequentItemsetsCount,
      'Aturan Valid (Lift > 1)': row.validRulesCount,
      'Lift Tertinggi': row.maxLift > 0 ? `${row.maxLift.toFixed(2)}x` : '-',
      'Nota Uji Terpicu': row.triggeredTestBaskets,
      [`Hit Rate@${evalK}`]: `${(row.hitRate * 100).toFixed(1)}%`,
      [`Precision@${evalK}`]: `${(row.precision * 100).toFixed(1)}%`,
      [`Recall@${evalK}`]: `${(row.recall * 100).toFixed(1)}%`,
      [`F1-Score@${evalK}`]: `${(row.f1Score * 100).toFixed(1)}%`,
    }));
    const ws1 = XLSX.utils.json_to_sheet(tuningData.length > 0 ? tuningData : [{ Info: 'Belum ada data pengujian' }]);
    XLSX.utils.book_append_sheet(wb, ws1, `Tuning & Evaluasi Top-${evalK}`);

    const details = (aprioriResult.testEvaluation?.receiptDetails || []).map((d, idx) => ({
      No: idx + 1,
      'Nota Uji #': d.receiptIndex,
      'Item Pemicu (Antecedent X)': d.queryNames.join(' + '),
      'Rekomendasi Top-3': d.recommendedNames.slice(0, 3).join(', '),
      'Item Aktual Sisa (Target R_t)': d.targetNames.join(', '),
      'Item Tepat (Hit)': d.hitNamesAt3.join(', ') || '-',
      'Status (HR@3)': d.isHitAt3 ? 'HIT (Tepat)' : 'MISS',
      'Precision@3': `${(d.precisionAt3 * 100).toFixed(1)}%`,
      'Recall@3': `${(d.recallAt3 * 100).toFixed(1)}%`,
    }));
    if (details.length > 0) {
      const ws2 = XLSX.utils.json_to_sheet(details);
      XLSX.utils.book_append_sheet(wb, ws2, 'Detail Nota Uji 20%');
    }
    XLSX.writeFile(wb, `Evaluasi_Apriori_Top${evalK}_VelcoProShop_${Date.now()}.xlsx`);
  };

  // Hitung rekomendasi simulator kasir (mengukur waktu inferensi < 1 ms & cek stok!)
  const simulatorResult = useMemo(() => {
    if (simCart.length === 0) return { suggestions: [], inferMs: 0 };
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const suggestions = getCrossSellingSuggestions(simCart, aprioriResult.rules, 6, productStockMap);
    const inferMs = Number(((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0).toFixed(3));
    return { suggestions, inferMs };
  }, [simCart, aprioriResult.rules, productStockMap]);

  const validPositiveRules = aprioriResult.rules.filter(r => r.lift > 1.0);
  const maxLift =
    validPositiveRules.length > 0
      ? Math.max(...validPositiveRules.map(r => r.lift)).toFixed(2)
      : '0.00';
  const strongCount = validPositiveRules.filter(r => r.lift >= 1.5).length;
  const validatedTestCount = validPositiveRules.filter(r => r.validatedOnTest).length;
  const prep = aprioriResult.preprocessing;

  // Data Olahan Tab "Etalase & Bundling":
  // 1) Graph Co-Occurrence Clustering untuk penataan etalase & rak berdampingan (avgLift kohesi graf)
  const shelfClusters: ShelfGraphCluster[] = useMemo(() => {
    return buildShelfGraphClusters(validPositiveRules, 8);
  }, [validPositiveRules]);

  // 2) Rancangan Paket Bundling Promo (Deduplikasi permutasi itemset identik + Analisis Profitabilitas)
  const bundlingPackages = useMemo(() => {
    const sorted = [...validPositiveRules].sort((a, b) => (b.lift * b.confidence) - (a.lift * a.confidence));
    const uniqueCandidates: Array<{ rule: AssociationRule; itemIds: string[] }> = [];
    const seenKeys = new Set<string>();

    for (const rule of sorted) {
      const itemIds = Array.from(new Set([...rule.antecedent, ...rule.consequent])).sort();
      const key = itemIds.join('|');
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      uniqueCandidates.push({ rule, itemIds });
      if (uniqueCandidates.length >= 6) break;
    }

    return uniqueCandidates.map(({ rule, itemIds }, idx) => {
      const itemNames = itemIds.map(id => productNameMap[id] || id);
      const profit = analyzeBundleProfitability(itemIds, productPriceMap, productCostMap, bundleDiscountPct);
      const allInStock = itemIds.every(id => (productStockMap[id] ?? 0) > 0);
      return {
        idx,
        rule,
        itemIds,
        itemNames,
        ...profit,
        allInStock,
      };
    });
  }, [validPositiveRules, productNameMap, productPriceMap, productCostMap, productStockMap, bundleDiscountPct]);

  const adoptionConversionPct = adoptionStats.addedCount > 0
    ? Math.round((adoptionStats.checkedOutCount / adoptionStats.addedCount) * 100)
    : 0;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: '2px' }}>
      {/* Notification Toast when rules published to POS Cashier */}
      {publishNotice && (
        <div style={{
          background: '#f0fdf4', border: '1px solid #86efac', color: '#166534',
          borderRadius: '10px', padding: '9px 14px', fontSize: '12.5px', fontWeight: 700,
          display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0,
        }}>
          <CheckCircle2 size={16} color="#16a34a" />
          <span>{publishNotice}</span>
        </div>
      )}

      {/* Small-Sample Academic Warning Banner when local dev DB has < 15 valid multi-item baskets */}
      {prep.validBaskets < 15 && (
        <div style={{
          background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e',
          borderRadius: '10px', padding: '8px 14px', fontSize: '12px', fontWeight: 600,
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexShrink: 0,
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <AlertCircle size={15} color="#d97706" style={{ flexShrink: 0 }} />
            <span>
              <b>Sampel Keranjang Terbatas ({prep.validBaskets} nota multi-item valid dari {prep.rawTransactions} nota):</b>{' '}
              Data lokal masih didominasi nota 1-item ({prep.singleItemExcluded} nota). {minTwoOccurrences ? 'Filter "Min. ≥ 2× Beli" aktif mencegah aturan kebetulan dari 1 struk tunggal.' : 'Hati-hati: aturan dari 1× kemunculan dapat memicu Confidence 100% semu.'}
            </span>
          </div>
          {aprioriResult.rules.length === 0 && minTwoOccurrences && (
            <button
              type="button"
              onClick={() => setMinTwoOccurrences(false)}
              style={{
                background: '#d97706', color: '#ffffff', border: 'none', borderRadius: '7px',
                padding: '4px 10px', fontSize: '11px', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap'
              }}
            >
              Izinkan Min. 1× (Mode Demo)
            </button>
          )}
        </div>
      )}

      {/* =====================================================================
          1. TOP 4 APRIORI KPI CARDS (TRANSPARANSI DATA CLEANING + TIMING)
          ===================================================================== */}
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
        gap: '12px',
        flexShrink: 0
      }}>
        {/* Card 1: TRANSAKSI VALID & PRA-PEMROSESAN */}
        <div style={{
          background: '#ffffff', borderRadius: '16px', padding: '14px 18px',
          border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
          display: 'flex', flexDirection: 'column'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <span style={{ fontSize: '11px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
              {splitMode === 'chronological_80_20' ? 'DATA LATIH (80% KRONOLOGIS)' : 'KERANJANG VALID DIANALISIS'}
            </span>
            <div style={{
              width: '34px', height: '34px', borderRadius: '10px',
              background: '#f1f5f9', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#475569'
            }}>
              <ShoppingBag size={17} />
            </div>
          </div>
          <div style={{ fontSize: '22px', fontWeight: 900, color: '#0f172a', lineHeight: 1.1 }}>
            {aprioriResult.analyzedTransactions} <span style={{ fontSize: '13px', fontWeight: 600, color: '#64748b' }}>Nota</span>
            {splitMode === 'chronological_80_20' && prep.testTransactions > 0 && (
              <span style={{ fontSize: '11px', fontWeight: 700, color: '#2563eb', marginLeft: '6px', background: '#eff6ff', padding: '2px 7px', borderRadius: '6px' }}>
                +{prep.testTransactions} Uji (20%)
              </span>
            )}
          </div>
          <span style={{ fontSize: '11px', color: '#64748b', marginTop: '5px', fontWeight: 600 }}>
            Dari {prep.rawTransactions} nota • <span style={{ color: '#dc2626' }}>−{prep.voidExcluded} void</span> • <span style={{ color: '#d97706' }}>−{prep.singleItemExcluded} (1-item)</span>
          </span>
        </div>

        {/* Card 2: FREQUENT ITEMSETS */}
        <div style={{
          background: '#ffffff', borderRadius: '16px', padding: '14px 18px',
          border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
          display: 'flex', flexDirection: 'column'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <span style={{ fontSize: '11px', fontWeight: 800, color: '#0284c7', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
              FREQUENT ITEMSETS
            </span>
            <div style={{
              width: '34px', height: '34px', borderRadius: '10px',
              background: '#e0f2fe', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#0284c7'
            }}>
              <Layers size={17} />
            </div>
          </div>
          <div style={{ fontSize: '22px', fontWeight: 900, color: '#0284c7', lineHeight: 1.1, display: 'flex', alignItems: 'baseline', gap: '8px' }}>
            <span>{aprioriResult.allFrequentItemsets.length} <span style={{ fontSize: '13px', fontWeight: 600, color: '#64748b' }}>Pola</span></span>
            {prep.validBaskets < 100 && (
              <span style={{
                fontSize: '10.5px', fontWeight: 800, background: '#fffbeb', color: '#b45309',
                border: '1px solid #fde68a', padding: '2px 7px', borderRadius: '6px'
              }}>
                Target &gt;100 nota ({prep.validBaskets}/100)
              </span>
            )}
          </div>
          <span style={{ fontSize: '11px', color: '#64748b', marginTop: '5px', fontWeight: 600 }}>
            {aprioriResult.frequentItemsetsByK.map(g => `L${g.k}:${g.itemsets.length}`).join(' | ') || '0 pola'} • {prep.uniqueProducts} produk induk
          </span>
        </div>

        {/* Card 3: ATURAN ASOSIASI VALID (LIFT > 1) */}
        <div style={{
          background: '#ffffff', borderRadius: '16px', padding: '14px 18px',
          border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
          display: 'flex', flexDirection: 'column'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <span style={{ fontSize: '11px', fontWeight: 800, color: '#16a34a', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
              ATURAN VALID (LIFT &gt; 1)
            </span>
            <div style={{
              width: '34px', height: '34px', borderRadius: '10px',
              background: '#dcfce7', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#16a34a'
            }}>
              <ShieldCheck size={17} />
            </div>
          </div>
          <div style={{ fontSize: '22px', fontWeight: 900, color: '#16a34a', lineHeight: 1.1 }}>
            {validPositiveRules.length} <span style={{ fontSize: '13px', fontWeight: 600, color: '#64748b' }}>Rules</span>
            {splitMode === 'chronological_80_20' && validPositiveRules.length > 0 && (
              <span style={{ fontSize: '11px', fontWeight: 700, color: '#0369a1', marginLeft: '6px' }}>
                ({validatedTestCount} teruji)
              </span>
            )}
          </div>
          <span style={{ fontSize: '11px', color: '#15803d', marginTop: '5px', fontWeight: 700 }}>
            ● {strongCount} Sangat Kuat
            {aprioriResult.rejectedNonPositiveLiftCount > 0 && (
              <span style={{ color: '#dc2626', marginLeft: '6px' }}>
                • {aprioriResult.rejectedNonPositiveLiftCount} Lift ≤ 1 disaring
              </span>
            )}
          </span>
        </div>

        {/* Card 4: KORELASI TERTINGGI, SYNC STATUS & ADOPSI KASIR AI */}
        <div style={{
          background: '#ffffff', borderRadius: '16px', padding: '14px 18px',
          border: '1px solid #e2e8f0', boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
          display: 'flex', flexDirection: 'column'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
            <span style={{ fontSize: '11px', fontWeight: 800, color: '#7c3aed', textTransform: 'uppercase', letterSpacing: '0.4px' }}>
              KORELASI &amp; ADOPSI AI KASIR
            </span>
            <div style={{
              width: '34px', height: '34px', borderRadius: '10px',
              background: '#ede9fe', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#7c3aed'
            }}>
              <TrendingUp size={17} />
            </div>
          </div>
          <div style={{ fontSize: '22px', fontWeight: 900, color: '#7c3aed', lineHeight: 1.1, display: 'flex', alignItems: 'baseline', gap: '8px', flexWrap: 'wrap' }}>
            <span>{maxLift}x <span style={{ fontSize: '13px', fontWeight: 600, color: '#64748b' }}>Lift</span></span>
            {splitMode === 'chronological_80_20' && top3Stats && top3Stats.triggeredBaskets > 0 && (
              <span style={{ fontSize: '11px', fontWeight: 800, background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '2px 7px', borderRadius: '6px' }}>
                HR@3: {(top3Stats.hitRate * 100).toFixed(0)}% • F1@3: {(top3Stats.f1Score * 100).toFixed(0)}%
              </span>
            )}
            {adoptionStats.addedCount > 0 && (
              <span style={{ fontSize: '11px', fontWeight: 800, background: '#fdf4ff', color: '#a21caf', border: '1px solid #f5d0fe', padding: '2px 7px', borderRadius: '6px' }}>
                Adopsi: {adoptionStats.checkedOutCount}/{adoptionStats.addedCount} ({adoptionConversionPct}%)
              </span>
            )}
          </div>
          <span style={{ fontSize: '11px', color: publishedInfo ? '#15803d' : '#64748b', marginTop: '5px', fontWeight: 600 }}>
            {publishedInfo
              ? `● Aktif (${publishedInfo.rules.length} rules${publishedInfo.syncedFromServer ? ' • PostgreSQL' : ''})`
              : 'Belum dipublikasikan ke Kasir'}
          </span>
        </div>
      </div>

      {/* =====================================================================
          2. WORKSPACE UTAMA (RESPONSIF UNTUK DESKTOP, TABLET & MOBILE)
          ===================================================================== */}
      <div style={{
        background: '#ffffff', borderRadius: '16px', border: '1px solid #e2e8f0',
        boxShadow: '0 2px 8px rgba(0,0,0,0.03)', overflow: 'hidden',
        display: 'flex', flexDirection: 'column', flex: 1, minHeight: '460px'
      }}>
        {/* ROW 1: HEADER & ACTION CONTROLS */}
        <div style={{
          padding: '10px 16px', borderBottom: '1px solid #f1f5f9', background: '#ffffff',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', flexShrink: 0
        }}>
          {/* Sub-Tabs Switcher (5 Tabs) */}
          <div style={{ display: 'flex', background: '#f1f5f9', padding: '3px', borderRadius: '9px', gap: '3px', flexWrap: 'wrap' }}>
            {[
              { id: 'rules', label: 'Aturan Asosiasi', icon: <TrendingUp size={13} />, count: aprioriResult.rules.length },
              { id: 'etalase', label: 'Etalase & Bundling', icon: <Package size={13} />, count: bundlingPackages.length },
              { id: 'steps', label: 'Tahapan Apriori', icon: <Layers size={13} /> },
              { id: 'evaluation', label: 'Evaluasi Data Uji (20%)', icon: <Gauge size={13} /> },
              { id: 'simulator', label: 'Simulator Kasir', icon: <Lightbulb size={13} /> },
            ].map(tab => {
              const active = activeSubTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveSubTab(tab.id as any)}
                  style={{
                    border: 'none',
                    background: active ? '#ffffff' : 'transparent',
                    color: active ? '#dc2626' : '#475569',
                    borderRadius: '7px', padding: '6px 12px',
                    fontSize: '12px', fontWeight: active ? 800 : 600,
                    display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer',
                    boxShadow: active ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
                    transition: 'all 0.15s'
                  }}
                >
                  {tab.icon}
                  <span>{tab.label}</span>
                  {tab.count !== undefined && (
                    <span style={{
                      fontSize: '10px', fontWeight: 800, padding: '1px 6px', borderRadius: '999px',
                      background: active ? '#fee2e2' : '#e2e8f0',
                      color: active ? '#dc2626' : '#64748b'
                    }}>
                      {tab.count}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Right Action Tools */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            {/* Status Sumber Engine (Server PostgreSQL vs Client Fallback sesuai Gambar III.3) */}
            <span
              title={usingServerEngine ? 'Analitik dihitung server Node.js dari PostgreSQL' : 'Menggunakan fallback komputasi lokal browser'}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '4px',
                background: usingServerEngine ? '#ecfdf5' : '#f8fafc',
                color: usingServerEngine ? '#047857' : '#64748b',
                border: '1px solid', borderColor: usingServerEngine ? '#a7f3d0' : '#cbd5e1',
                fontSize: '10.5px', fontWeight: 700, padding: '4px 8px', borderRadius: '7px'
              }}
            >
              <Server size={11} />
              <span>{isLoadingServer ? 'Menghitung...' : usingServerEngine ? 'PostgreSQL API' : 'Mode Lokal'}</span>
            </span>

            {/* Mode Split 80:20 vs Semua Data */}
            <div style={{ display: 'flex', background: '#eff6ff', padding: '2px', borderRadius: '8px', border: '1px solid #bfdbfe', gap: '2px' }}>
              <button
                type="button"
                onClick={() => setSplitMode('chronological_80_20')}
                title="Pembagian kronologis 80% Data Latih & 20% Data Uji (Subbab 3.3.3)"
                style={{
                  border: 'none',
                  background: splitMode === 'chronological_80_20' ? '#2563eb' : 'transparent',
                  color: splitMode === 'chronological_80_20' ? '#ffffff' : '#1d4ed8',
                  fontSize: '11px', fontWeight: 700, padding: '4px 9px', borderRadius: '6px', cursor: 'pointer'
                }}
              >
                Split 80:20
              </button>
              <button
                type="button"
                onClick={() => setSplitMode('all')}
                title="Gunakan 100% keranjang valid tanpa pemisahan uji"
                style={{
                  border: 'none',
                  background: splitMode === 'all' ? '#2563eb' : 'transparent',
                  color: splitMode === 'all' ? '#ffffff' : '#1d4ed8',
                  fontSize: '11px', fontWeight: 700, padding: '4px 9px', borderRadius: '6px', cursor: 'pointer'
                }}
              >
                100% Data
              </button>
            </div>

            {/* Periode filter + Cut-Off Tanggal Eksperimen */}
            <div style={{ display: 'flex', background: '#f1f5f9', padding: '2px', borderRadius: '8px', gap: '2px' }}>
              {(['all', '30', '7'] as const).map(tf => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => { setTimeFilter(tf); setCutoffStart(''); setCutoffEnd(''); }}
                  style={{
                    border: 'none', background: (!cutoffStart && !cutoffEnd && timeFilter === tf) ? '#ffffff' : 'transparent',
                    color: (!cutoffStart && !cutoffEnd && timeFilter === tf) ? '#dc2626' : '#64748b',
                    fontSize: '11px', fontWeight: (!cutoffStart && !cutoffEnd && timeFilter === tf) ? 800 : 600,
                    padding: '4px 9px', borderRadius: '6px', cursor: 'pointer',
                    boxShadow: (!cutoffStart && !cutoffEnd && timeFilter === tf) ? '0 1px 2px rgba(0,0,0,0.06)' : 'none'
                  }}
                >
                  {tf === 'all' ? 'Semua' : `${tf} Hr`}
                </button>
              ))}
            </div>

            <div title="Periode Cut-Off Dataset untuk pengujian Bab IV TA2" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '8px', padding: '2px 6px' }}>
              <span style={{ fontSize: '10px', fontWeight: 800, color: '#475569' }}>Cut-Off:</span>
              <input
                type="date"
                value={cutoffStart}
                onChange={e => setCutoffStart(e.target.value)}
                style={{ border: 'none', background: 'transparent', fontSize: '11px', fontWeight: 600, color: '#0f172a', width: '108px', outline: 'none' }}
              />
              <span style={{ fontSize: '10px', color: '#94a3b8' }}>–</span>
              <input
                type="date"
                value={cutoffEnd}
                onChange={e => setCutoffEnd(e.target.value)}
                style={{ border: 'none', background: 'transparent', fontSize: '11px', fontWeight: 600, color: '#0f172a', width: '108px', outline: 'none' }}
              />
              {(cutoffStart || cutoffEnd) && (
                <button
                  type="button"
                  onClick={() => { setCutoffStart(''); setCutoffEnd(''); }}
                  title="Reset Cut-Off Tanggal"
                  style={{ border: 'none', background: '#fee2e2', color: '#dc2626', borderRadius: '4px', width: '18px', height: '18px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', padding: 0 }}
                >
                  <X size={11} />
                </button>
              )}
            </div>

            {/* Toggle Parameter Panel Button */}
            <button
              type="button"
              onClick={() => setShowParameters(!showParameters)}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '5px',
                background: showParameters ? '#fee2e2' : '#f8fafc',
                color: showParameters ? '#dc2626' : '#334155',
                border: '1px solid', borderColor: showParameters ? '#fca5a5' : '#cbd5e1',
                padding: '5px 10px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer'
              }}
            >
              <Sliders size={13} />
              <span>Sup {minSupportPct}% | Conf {minConfidencePct}%</span>
              {showParameters ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>

            {/* Publish to Cashier Button (Gambar III.3) */}
            <button
              type="button"
              onClick={handlePublishToCashier}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '5px',
                background: '#0f172a', color: '#ffffff', border: 'none',
                padding: '6px 11px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer'
              }}
            >
              <Send size={12} />
              <span>Aktifkan ke Kasir</span>
            </button>

            {/* Export Excel Button */}
            <button
              type="button"
              onClick={activeSubTab === 'evaluation' ? handleExportEvaluationExcel : handleExportExcel}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '5px',
                background: '#16a34a', color: '#ffffff', border: 'none',
                padding: '6px 11px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer'
              }}
            >
              <Download size={13} />
              <span>Ekspor Excel</span>
            </button>
          </div>
        </div>

        {/* COLLAPSIBLE PARAMETER STRIP */}
        {showParameters && (
          <div style={{
            background: '#fafafa', borderBottom: '1px solid #f1f5f9',
            padding: '10px 18px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: '16px', alignItems: 'center', flexShrink: 0
          }}>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                <span style={{ fontSize: '11.5px', fontWeight: 700, color: '#334155' }}>
                  Minimum Support P(A ∪ B) — Rentang Uji 2%–10%:
                </span>
                <span style={{ background: '#fee2e2', color: '#b91c1c', fontSize: '11px', fontWeight: 800, padding: '1px 6px', borderRadius: '4px' }}>
                  {minSupportPct}% (Min. {Math.max(minTwoOccurrences ? 2 : 1, Math.ceil((minSupportPct / 100) * aprioriResult.analyzedTransactions))} nota)
                </span>
              </div>
              <input
                type="range" min="1" max="30" value={minSupportPct}
                onChange={(e) => setMinSupportPct(Number(e.target.value))}
                style={{ width: '100%', height: '5px', accentColor: '#dc2626', cursor: 'pointer' }}
              />
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                <span style={{ fontSize: '11.5px', fontWeight: 700, color: '#334155' }}>
                  Minimum Confidence P(B | A) — Rentang Uji 20%–80%:
                </span>
                <span style={{ background: '#fef3c7', color: '#b45309', fontSize: '11px', fontWeight: 800, padding: '1px 6px', borderRadius: '4px' }}>
                  {minConfidencePct}% Peluang
                </span>
              </div>
              <input
                type="range" min="10" max="90" step="5" value={minConfidencePct}
                onChange={(e) => setMinConfidencePct(Number(e.target.value))}
                style={{ width: '100%', height: '5px', accentColor: '#d97706', cursor: 'pointer' }}
              />
            </div>

            {/* Syarat Wajib Lift > 1 & Anti-Noise Min >= 2x Toggle */}
            <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              <label style={{
                display: 'flex', alignItems: 'center', gap: '7px', cursor: 'pointer',
                background: minTwoOccurrences ? '#eff6ff' : '#f8fafc',
                border: '1px solid', borderColor: minTwoOccurrences ? '#93c5fd' : '#cbd5e1',
                padding: '7px 10px', borderRadius: '10px', fontSize: '11.5px', fontWeight: 800,
                color: minTwoOccurrences ? '#1d4ed8' : '#475569', whiteSpace: 'nowrap'
              }} title="Mencegah aturan semu yang hanya terjadi pada 1 nota tunggal">
                <input
                  type="checkbox"
                  checked={minTwoOccurrences}
                  onChange={(e) => setMinTwoOccurrences(e.target.checked)}
                  style={{ accentColor: '#2563eb', width: '14px', height: '14px', cursor: 'pointer' }}
                />
                <span>Min. ≥ 2× Beli</span>
              </label>

              <label style={{
                display: 'flex', alignItems: 'center', gap: '7px', cursor: 'pointer',
                background: onlyPositiveLift ? '#f0fdf4' : '#fef2f2',
                border: '1px solid', borderColor: onlyPositiveLift ? '#86efac' : '#fca5a5',
                padding: '7px 10px', borderRadius: '10px', fontSize: '11.5px', fontWeight: 800,
                color: onlyPositiveLift ? '#166534' : '#991b1b', whiteSpace: 'nowrap'
              }}>
                <input
                  type="checkbox"
                  checked={onlyPositiveLift}
                  onChange={(e) => setOnlyPositiveLift(e.target.checked)}
                  style={{ accentColor: '#16a34a', width: '14px', height: '14px', cursor: 'pointer' }}
                />
                <span>Wajib Lift &gt; 1 (Pers. II.3)</span>
              </label>

              <label style={{
                display: 'flex', alignItems: 'center', gap: '7px', cursor: 'pointer',
                background: useTimeDecay ? '#faf5ff' : '#f8fafc',
                border: '1px solid', borderColor: useTimeDecay ? '#c4b5fd' : '#cbd5e1',
                padding: '7px 10px', borderRadius: '10px', fontSize: '11.5px', fontWeight: 800,
                color: useTimeDecay ? '#6d28d9' : '#475569', whiteSpace: 'nowrap'
              }} title="Pembobotan eksponensial (half-life 30 hari) agar transaksi terbaru lebih diprioritaskan">
                <input
                  type="checkbox"
                  checked={useTimeDecay}
                  onChange={(e) => setUseTimeDecay(e.target.checked)}
                  style={{ accentColor: '#7c3aed', width: '14px', height: '14px', cursor: 'pointer' }}
                />
                <span>Tren Terbaru</span>
              </label>
            </div>
          </div>
        )}

        {/* =====================================================================
            SUB-TAB 1: TABEL ATURAN ASOSIASI (WITH STRICT LIFT LABELS & STOCK!)
            ===================================================================== */}
        {activeSubTab === 'rules' && (
          <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
            {/* Table Filter Toolbar */}
            <div style={{
              padding: '10px 18px', borderBottom: '1px solid #f1f5f9', background: '#ffffff',
              display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', flexShrink: 0
            }}>
              <div style={{ position: 'relative', width: '260px', maxWidth: '100%' }}>
                <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                <input
                  type="text"
                  placeholder="Cari nama barang di aturan..."
                  value={ruleSearch}
                  onChange={(e) => setRuleSearch(e.target.value)}
                  style={{
                    width: '100%', paddingLeft: '32px', paddingRight: ruleSearch ? '28px' : '10px',
                    height: '34px', borderRadius: '8px', border: '1px solid #cbd5e1',
                    fontSize: '12px', color: '#0f172a', background: '#ffffff'
                  }}
                />
                {ruleSearch && (
                  <button
                    type="button"
                    onClick={() => setRuleSearch('')}
                    style={{ position: 'absolute', right: '8px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <select
                  value={ruleStrengthFilter}
                  onChange={(e) => setRuleStrengthFilter(e.target.value as any)}
                  style={{
                    border: '1px solid #cbd5e1', borderRadius: '8px',
                    height: '34px', padding: '0 10px', fontSize: '12px', background: '#ffffff', color: '#1e293b'
                  }}
                >
                  <option value="all">Semua Derajat Korelasi</option>
                  <option value="strong">Sangat Kuat (Lift ≥ 1.5)</option>
                  <option value="moderate">Korelasi Positif (1.0 &lt; Lift &lt; 1.5)</option>
                  {!onlyPositiveLift && <option value="rejected">Ditolak / Negatif (Lift ≤ 1.0)</option>}
                </select>

                <select
                  value={ruleSortBy}
                  onChange={(e) => setRuleSortBy(e.target.value as any)}
                  style={{
                    border: '1px solid #cbd5e1', borderRadius: '8px',
                    height: '34px', padding: '0 10px', fontSize: '12px', background: '#ffffff', color: '#1e293b'
                  }}
                >
                  <option value="lift">Urutkan: Lift Tertinggi</option>
                  <option value="confidence">Urutkan: Confidence Tertinggi</option>
                  <option value="support">Urutkan: Support Tertinggi</option>
                </select>

                <span style={{
                  background: '#f8fafc', color: '#64748b', border: '1px solid #e2e8f0',
                  borderRadius: '999px', padding: '4px 12px', fontSize: '11.5px', fontWeight: 700
                }}>
                  {processedRules.length} Aturan Ditampilkan
                </span>
              </div>
            </div>

            {/* Table Data View */}
            <div style={{ width: '100%', flex: 1, minHeight: 0, overflowY: 'auto', overflowX: 'auto', WebkitOverflowScrolling: 'touch' }}>
              <table style={{ width: '100%', minWidth: '1180px', borderCollapse: 'collapse', textAlign: 'left' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', position: 'sticky', top: 0, zIndex: 10 }}>
                    <th style={{ padding: '12px 12px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', width: '44px', textAlign: 'center' }}>NO</th>
                    <th style={{ padding: '12px 14px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', width: '270px' }}>JIKA MEMBELI (PREMIS A)</th>
                    <th style={{ padding: '12px 4px', width: '36px', textAlign: 'center' }}></th>
                    <th style={{ padding: '12px 14px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', width: '280px' }}>MAKA MEMBELI (KONSEKUENSI B &amp; STOK)</th>
                    <th style={{ padding: '12px 12px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', textAlign: 'center', width: '95px' }}>SUPPORT</th>
                    <th style={{ padding: '12px 12px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', textAlign: 'center', width: '105px' }}>CONFIDENCE</th>
                    <th style={{ padding: '12px 12px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', textAlign: 'center', width: '135px' }}>LIFT RATIO</th>
                    {splitMode === 'chronological_80_20' && (
                      <th style={{ padding: '12px 12px', color: '#1d4ed8', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', textAlign: 'center', width: '130px' }}>UJI 20%</th>
                    )}
                    <th style={{ padding: '12px 14px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', width: '185px' }}>STRATEGI REKOMENDASI</th>
                    <th style={{ padding: '12px 10px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', textAlign: 'center', width: '92px' }}>AKTIF KASIR</th>
                    <th style={{ padding: '12px 12px', color: '#64748b', fontSize: '11px', fontWeight: 800, textTransform: 'uppercase', textAlign: 'center', width: '82px' }}>RUMUS</th>
                  </tr>
                </thead>
                <tbody>
                  {processedRules.length === 0 ? (
                    <tr>
                      <td colSpan={splitMode === 'chronological_80_20' ? 11 : 10} style={{ textAlign: 'center', padding: '60px 20px', color: '#64748b' }}>
                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px', maxWidth: '560px', margin: '0 auto' }}>
                          <AlertCircle size={42} style={{ opacity: 0.45, color: '#f59e0b' }} />
                          <div style={{ fontSize: '15px', fontWeight: 800, color: '#334155' }}>
                            {onlyPositiveLift && aprioriResult.rejectedNonPositiveLiftCount > 0
                              ? `${aprioriResult.rejectedNonPositiveLiftCount} Aturan Disaring Karena Lift ≤ 1 (Tidak Berkorelasi Positif)`
                              : 'Tidak Ada Aturan Asosiasi Valid (Lift > 1)'}
                          </div>
                          <div style={{ fontSize: '12.5px', color: '#64748b', lineHeight: 1.5 }}>
                            {onlyPositiveLift && aprioriResult.rejectedNonPositiveLiftCount > 0 ? (
                              <>
                                Dari <b>{aprioriResult.analyzedTransactions}</b> nota keranjang multi-item, terbentuk <b>{aprioriResult.rejectedNonPositiveLiftCount}</b> aturan pada <b>L<sub>2</sub></b>, tetapi semuanya bernilai <b>Lift ≤ 1</b> (kemunculan acak/produk terlalu umum di hampir semua nota). Sistem otomatis menyembunyikannya sesuai <b>Persamaan (II.3)</b>.
                              </>
                            ) : (
                              <>
                                Cobalah turunkan nilai Minimum Support / Minimum Confidence pada panel kontrol di atas, atau tambahkan transaksi multi-item pada toko.
                              </>
                            )}
                          </div>
                          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'center', marginTop: '4px' }}>
                            {minTwoOccurrences && prep.validBaskets < 15 && (
                              <button
                                type="button"
                                onClick={() => setMinTwoOccurrences(false)}
                                style={{
                                  background: '#2563eb', color: '#ffffff', border: 'none', borderRadius: '8px',
                                  padding: '7px 14px', fontSize: '12px', fontWeight: 700, cursor: 'pointer'
                                }}
                              >
                                Izinkan Min. 1× Beli (Mode Demo Sampel Kecil)
                              </button>
                            )}
                            {onlyPositiveLift && aprioriResult.rejectedNonPositiveLiftCount > 0 && (
                              <button
                                type="button"
                                onClick={() => setOnlyPositiveLift(false)}
                                style={{
                                  background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1', borderRadius: '8px',
                                  padding: '7px 14px', fontSize: '12px', fontWeight: 700, cursor: 'pointer'
                                }}
                              >
                                Lihat {aprioriResult.rejectedNonPositiveLiftCount} Aturan Lift ≤ 1 (Inspeksi)
                              </button>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  ) : (
                    processedRules.map((rule, idx) => {
                      const isStrong = rule.recommendationType === 'STRONG_POSITIVE';
                      const isPositive = rule.recommendationType === 'MODERATE_POSITIVE';
                      const isIndependent = rule.recommendationType === 'INDEPENDENT';
                      const isNegative = rule.recommendationType === 'NEGATIVE';

                      const liftBg = isStrong ? '#ede9fe' : isPositive ? '#e0f2fe' : isIndependent ? '#f1f5f9' : '#fee2e2';
                      const liftColor = isStrong ? '#6d28d9' : isPositive ? '#0369a1' : isIndependent ? '#475569' : '#dc2626';
                      const liftLabel = isStrong
                        ? 'Sangat Kuat'
                        : isPositive
                        ? 'Korelasi Positif'
                        : isIndependent
                        ? 'Independen (≈1)'
                        : 'Negatif / Ditolak';

                      return (
                        <tr
                          key={idx}
                          style={{
                            borderBottom: '1px solid #f1f5f9',
                            background: isNegative ? '#fff5f5' : idx % 2 === 0 ? '#ffffff' : '#fafafa',
                            transition: 'background 0.15s'
                          }}
                        >
                          <td style={{ padding: '12px', textAlign: 'center', fontSize: '12px', fontWeight: 700, color: '#94a3b8' }}>
                            {idx + 1}
                          </td>

                          {/* Antecedent A */}
                          <td style={{ padding: '12px 14px' }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                              {rule.antecedentNames.map((name, i) => (
                                <span key={i} style={{
                                  background: '#fff1f2', color: '#be123c', border: '1px solid #fecdd3',
                                  borderRadius: '8px', padding: '4px 9px', fontSize: '12px', fontWeight: 700,
                                  display: 'inline-flex', alignItems: 'center'
                                }}>
                                  {name}
                                </span>
                              ))}
                            </div>
                          </td>

                          {/* Arrow */}
                          <td style={{ padding: '12px 4px', textAlign: 'center' }}>
                            <div style={{
                              width: '24px', height: '24px', borderRadius: '50%', background: '#f1f5f9',
                              display: 'inline-flex', alignItems: 'center', justifyContent: 'center'
                            }}>
                              <ArrowRight size={13} color="#64748b" />
                            </div>
                          </td>

                          {/* Consequent B + Real-Time Stock Badge */}
                          <td style={{ padding: '12px 14px' }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
                              {rule.consequent.map((conId, i) => {
                                const name = rule.consequentNames[i] || conId;
                                const stock = productStockMap[conId];
                                const outOfStock = stock !== undefined && stock <= 0;
                                return (
                                  <span key={i} style={{
                                    background: outOfStock ? '#fef2f2' : '#f0fdf4',
                                    color: outOfStock ? '#b91c1c' : '#15803d',
                                    border: `1px solid ${outOfStock ? '#fecaca' : '#bbf7d0'}`,
                                    borderRadius: '8px', padding: '4px 9px', fontSize: '12px', fontWeight: 800,
                                    display: 'inline-flex', alignItems: 'center', gap: '6px'
                                  }}>
                                    <span>{name}</span>
                                    {stock !== undefined && (
                                      <span style={{
                                        fontSize: '10px', fontWeight: 800, padding: '1px 5px', borderRadius: '4px',
                                        background: outOfStock ? '#dc2626' : '#dcfce7',
                                        color: outOfStock ? '#ffffff' : '#166534'
                                      }}>
                                        {outOfStock ? 'Habis' : `Stok: ${stock}`}
                                      </span>
                                    )}
                                  </span>
                                );
                              })}
                            </div>
                          </td>

                          {/* Support */}
                          <td style={{ padding: '12px', textAlign: 'center' }}>
                            <div style={{ fontSize: '13px', fontWeight: 800, color: '#1e293b' }}>
                              {(rule.support * 100).toFixed(1)}%
                            </div>
                            <div style={{ fontSize: '10px', color: '#94a3b8' }}>P(A∪B)</div>
                          </td>

                          {/* Confidence */}
                          <td style={{ padding: '12px', textAlign: 'center' }}>
                            <span style={{
                              background: rule.confidence >= 0.7 ? '#fef3c7' : '#f1f5f9',
                              color: rule.confidence >= 0.7 ? '#b45309' : '#475569',
                              padding: '4px 9px', borderRadius: '7px', fontSize: '12px', fontWeight: 800
                            }}>
                              {(rule.confidence * 100).toFixed(1)}%
                            </span>
                          </td>

                          {/* Lift Ratio (FIXED: Strictly Distinguishes > 1 vs <= 1!) */}
                          <td style={{ padding: '12px', textAlign: 'center' }}>
                            <div style={{
                              background: liftBg, color: liftColor,
                              padding: '4px 10px', borderRadius: '7px', fontSize: '12.5px', fontWeight: 900,
                              display: 'inline-flex', alignItems: 'center', gap: '4px'
                            }}>
                              <span>{rule.lift.toFixed(2)}x</span>
                            </div>
                            <div style={{ fontSize: '10.5px', fontWeight: 700, color: liftColor, marginTop: '3px' }}>
                              {liftLabel}
                            </div>
                          </td>

                          {/* Validasi Uji 20% (Kronologis) */}
                          {splitMode === 'chronological_80_20' && (
                            <td style={{ padding: '12px', textAlign: 'center' }}>
                              {rule.validatedOnTest ? (
                                <div>
                                  <span style={{
                                    background: '#dcfce7', color: '#166534', fontSize: '10.5px', fontWeight: 800,
                                    padding: '3px 7px', borderRadius: '6px', display: 'inline-block'
                                  }}>
                                    ✓ Terbukti ({rule.testLift?.toFixed(2)}x)
                                  </span>
                                  <div style={{ fontSize: '10px', color: '#64748b', marginTop: '2px' }}>
                                    {rule.testMatchCount} nota uji
                                  </div>
                                </div>
                              ) : (
                                <div>
                                  <span style={{
                                    background: '#f1f5f9', color: '#64748b', fontSize: '10.5px', fontWeight: 700,
                                    padding: '3px 7px', borderRadius: '6px', display: 'inline-block'
                                  }}>
                                    {rule.testMatchCount ? `Lift ${rule.testLift?.toFixed(2)}x` : '0 nota uji'}
                                  </span>
                                </div>
                              )}
                            </td>
                          )}

                          {/* Strategi Rekomendasi Badge */}
                          <td style={{ padding: '12px 14px' }}>
                            {isNegative || isIndependent ? (
                              <span style={{
                                background: '#fee2e2', color: '#b91c1c', border: '1px solid #fecaca',
                                fontSize: '11px', fontWeight: 800, padding: '3px 9px', borderRadius: '6px',
                                display: 'inline-flex', alignItems: 'center', gap: '4px'
                              }}>
                                ✗ Ditolak (Lift ≤ 1)
                              </span>
                            ) : (
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '3px' }}>
                                {isStrong ? (
                                  <span style={{
                                    background: '#fdf4ff', color: '#a21caf', border: '1px solid #f5d0fe',
                                    fontSize: '11px', fontWeight: 700, padding: '3px 9px', borderRadius: '6px',
                                    display: 'inline-flex', alignItems: 'center', gap: '4px', width: 'fit-content'
                                  }}>
                                    📦 Paket Bundling Promo
                                  </span>
                                ) : (
                                  <span style={{
                                    background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0',
                                    fontSize: '11px', fontWeight: 700, padding: '3px 9px', borderRadius: '6px',
                                    display: 'inline-flex', alignItems: 'center', gap: '4px', width: 'fit-content'
                                  }}>
                                    🛍️ Cross-Selling Kasir
                                  </span>
                                )}
                                <span style={{ fontSize: '10.5px', color: '#64748b' }}>Rak Berdampingan</span>
                              </div>
                            )}
                          </td>

                          {/* Info Detail Button */}
                          {/* Sakelar Aktif per Aturan (is_active_pos) */}
                          <td style={{ padding: '12px 10px', textAlign: 'center' }}>
                            {rule.lift > 1.0 ? (
                              <button
                                type="button"
                                onClick={() => toggleRuleActive(rule)}
                                style={{
                                  border: '1px solid',
                                  borderColor: disabledRuleKeys.has(getRuleKey(rule)) ? '#cbd5e1' : '#86efac',
                                  background: disabledRuleKeys.has(getRuleKey(rule)) ? '#f8fafc' : '#dcfce7',
                                  color: disabledRuleKeys.has(getRuleKey(rule)) ? '#64748b' : '#166534',
                                  padding: '4px 9px', borderRadius: '7px', fontSize: '11px', fontWeight: 800,
                                  cursor: 'pointer', whiteSpace: 'nowrap'
                                }}
                              >
                                {disabledRuleKeys.has(getRuleKey(rule)) ? 'Nonaktif' : '✓ Aktif'}
                              </button>
                            ) : (
                              <span style={{ fontSize: '11px', color: '#94a3b8' }}>—</span>
                            )}
                          </td>

                          <td style={{ padding: '12px', textAlign: 'center' }}>
                            <button
                              type="button"
                              onClick={() => setSelectedRule(rule)}
                              style={{
                                background: '#ffffff', border: '1px solid #cbd5e1', color: '#334155',
                                padding: '5px 10px', borderRadius: '7px', fontSize: '11.5px', fontWeight: 700,
                                cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px'
                              }}
                            >
                              <Eye size={13} /> Info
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
        )}

        {/* =====================================================================
            SUB-TAB 1B: VISUAL ETALASE (SCATTER PLOT + RAK + PAKET BUNDLING PROMO)
            ===================================================================== */}
        {activeSubTab === 'etalase' && (
          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '18px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
              {aprioriResult.rules.length === 0 ? (
                <div style={{
                  background: '#f8fafc', border: '1px dashed #cbd5e1', borderRadius: '14px',
                  padding: '44px 20px', textAlign: 'center', color: '#64748b'
                }}>
                  <Package size={36} style={{ opacity: 0.45, marginBottom: '8px' }} />
                  <div style={{ fontSize: '14px', fontWeight: 800, color: '#334155' }}>
                    Belum Ada Aturan Valid untuk Peta Etalase &amp; Bundling
                  </div>
                  <p style={{ fontSize: '12px', marginTop: '4px' }}>
                    Turunkan parameter Support/Confidence di atas atau izinkan &quot;Min. 1× Beli&quot; pada sampel kecil untuk memvisualisasikan peta asosiasi.
                  </p>
                </div>
              ) : (
                <>
                  {/* ROW 1: SCATTER PLOT (SUPPORT vs CONFIDENCE) & PETA PENATAAN RAK */}
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '16px' }}>
                    {/* Left: Interactive SVG Scatter Plot */}
                    <div style={{
                      background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px',
                      padding: '16px', display: 'flex', flexDirection: 'column', gap: '10px'
                    }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                        <div>
                          <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a' }}>
                            Peta Distribusi Aturan: Support vs Confidence
                          </div>
                          <div style={{ fontSize: '11px', color: '#64748b' }}>
                            Ukuran &amp; warna titik mewakili kekuatan Lift Ratio (Sentuh titik untuk rincian)
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: '8px', fontSize: '10.5px', fontWeight: 700 }}>
                          <span style={{ color: '#7c3aed', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                            <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#7c3aed', display: 'inline-block' }} /> Bundling (≥1.5x)
                          </span>
                          <span style={{ color: '#0284c7', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                            <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#0284c7', display: 'inline-block' }} /> Positif (&gt;1x)
                          </span>
                        </div>
                      </div>

                      {(() => {
                        const scatterRules = aprioriResult.rules.slice(0, 60);
                        const maxSupPct = Math.max(20, Math.ceil(Math.max(...scatterRules.map(r => r.support * 100), minSupportPct) * 1.15));
                        const chartW = 520;
                        const chartH = 230;
                        const padL = 44;
                        const padR = 16;
                        const padT = 16;
                        const padB = 34;
                        const plotW = chartW - padL - padR;
                        const plotH = chartH - padT - padB;
                        const xPos = (supPct: number) => padL + (Math.min(supPct, maxSupPct) / maxSupPct) * plotW;
                        const yPos = (confPct: number) => padT + plotH - (Math.min(Math.max(confPct, 0), 100) / 100) * plotH;
                        const activeRule = hoveredScatterIdx !== null ? scatterRules[hoveredScatterIdx] : scatterRules[0];

                        return (
                          <>
                            <div style={{ width: '100%', overflowX: 'auto' }}>
                              <svg viewBox={`0 0 ${chartW} ${chartH}`} style={{ width: '100%', height: 'auto', minHeight: '200px', background: '#f8fafc', borderRadius: '10px', border: '1px solid #f1f5f9' }}>
                                {/* Horizontal Grid (Confidence 0%, 25%, 50%, 75%, 100%) */}
                                {[0, 25, 50, 75, 100].map(pct => {
                                  const y = yPos(pct);
                                  return (
                                    <g key={pct}>
                                      <line x1={padL} y1={y} x2={chartW - padR} y2={y} stroke="#e2e8f0" strokeWidth="1" />
                                      <text x={padL - 6} y={y + 3} textAnchor="end" fontSize="9.5" fill="#64748b" fontWeight="600">{pct}%</text>
                                    </g>
                                  );
                                })}

                                {/* Min Support & Min Confidence Threshold Guides */}
                                <line x1={xPos(minSupportPct)} y1={padT} x2={xPos(minSupportPct)} y2={padT + plotH} stroke="#dc2626" strokeWidth="1" strokeDasharray="4 3" />
                                <line x1={padL} y1={yPos(minConfidencePct)} x2={chartW - padR} y2={yPos(minConfidencePct)} stroke="#d97706" strokeWidth="1" strokeDasharray="4 3" />

                                {/* Axis Labels */}
                                <text x={padL + plotW / 2} y={chartH - 7} textAnchor="middle" fontSize="10" fill="#475569" fontWeight="700">
                                  Support P(A ∪ B) [0% – {maxSupPct}%]
                                </text>

                                {/* Data Points */}
                                {scatterRules.map((rule, i) => {
                                  const cx = xPos(rule.support * 100);
                                  const cy = yPos(rule.confidence * 100);
                                  const r = Math.max(5, Math.min(13, 4 + rule.lift * 2.1));
                                  const fill = rule.lift >= 1.5 ? '#7c3aed' : rule.lift > 1.0 ? '#0284c7' : '#dc2626';
                                  const isHovered = hoveredScatterIdx === i;
                                  return (
                                    <circle
                                      key={i}
                                      cx={cx}
                                      cy={cy}
                                      r={isHovered ? r + 2.5 : r}
                                      fill={fill}
                                      fillOpacity={isHovered ? 0.95 : 0.72}
                                      stroke={isHovered ? '#0f172a' : '#ffffff'}
                                      strokeWidth={isHovered ? 2 : 1.2}
                                      style={{ cursor: 'pointer', transition: 'all 0.12s' }}
                                      onMouseEnter={() => setHoveredScatterIdx(i)}
                                      onClick={() => setSelectedRule(rule)}
                                    />
                                  );
                                })}
                              </svg>
                            </div>

                            {activeRule && (
                              <div style={{
                                background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '9px',
                                padding: '8px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px'
                              }}>
                                <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#0f172a' }}>
                                  <span style={{ color: '#be123c' }}>{activeRule.antecedentNames.join(' + ')}</span>
                                  {' → '}
                                  <span style={{ color: '#15803d' }}>{activeRule.consequentNames.join(' + ')}</span>
                                </div>
                                <div style={{ fontSize: '11px', fontWeight: 700, color: '#475569' }}>
                                  Sup: <b>{(activeRule.support * 100).toFixed(1)}%</b> • Conf: <b>{(activeRule.confidence * 100).toFixed(0)}%</b> • Lift: <b style={{ color: '#7c3aed' }}>{activeRule.lift.toFixed(2)}x</b>
                                </div>
                              </div>
                            )}
                          </>
                        );
                      })()}
                    </div>

                    {/* Right: Zona Penataan Rak Berdampingan (Co-Placement Clusters) */}
                    <div style={{
                      background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px',
                      padding: '16px', display: 'flex', flexDirection: 'column', gap: '10px',
                      justifyContent: 'space-between'
                    }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px', flexShrink: 0 }}>
                        <div>
                          <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a' }}>
                            Rekomendasi Penataan Etalase &amp; Rak Berdampingan
                          </div>
                          <div style={{ fontSize: '11px', color: '#64748b' }}>
                            Produk jangkar dan pasangan belanja terkuat (Lift &gt; 1) untuk tata letak toko fisik
                          </div>
                        </div>
                        {shelfClusters.length > 0 && (
                          <span style={{
                            fontSize: '10.5px', fontWeight: 800, background: '#f1f5f9', color: '#334155',
                            padding: '3px 8px', borderRadius: '999px', whiteSpace: 'nowrap', flexShrink: 0
                          }}>
                            {shelfClusters.length} Zona Rak
                          </span>
                        )}
                      </div>

                      {shelfClusters.length === 0 ? (
                        <div style={{ fontSize: '12px', color: '#64748b', padding: '32px 0', textAlign: 'center', flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          Belum ada klaster rak Lift &gt; 1 pada parameter saat ini.
                        </div>
                      ) : (
                        <div style={{
                          display: 'flex', flexDirection: 'column', gap: '8px',
                          flex: '1 1 auto', minHeight: 0, maxHeight: '345px', overflowY: 'auto', paddingRight: '3px'
                        }}>
                          {shelfClusters.map((cluster, idx) => (
                            <div key={cluster.anchorId} style={{
                              background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px',
                              padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '6px', flexShrink: 0
                            }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                                <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#0f172a' }}>
                                  Zona Rak #{idx + 1}: <span style={{ color: '#dc2626' }}>{cluster.anchorName}</span>
                                </span>
                                <span style={{ fontSize: '10px', fontWeight: 700, background: '#fee2e2', color: '#b91c1c', padding: '2px 7px', borderRadius: '999px', flexShrink: 0 }}>
                                  Kohesi {cluster.cohesionAvgLift.toFixed(2)}x
                                </span>
                              </div>
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', alignItems: 'center' }}>
                                <span style={{ fontSize: '10.5px', color: '#64748b', fontWeight: 600 }}>Dekatkan dengan:</span>
                                {cluster.companions.map(comp => (
                                  <span key={comp.id} style={{
                                    fontSize: '11px', fontWeight: 700, background: '#ecfdf5', color: '#047857',
                                    border: '1px solid #a7f3d0', padding: '2px 8px', borderRadius: '6px'
                                  }}>
                                    {comp.mutual ? '↔ ' : ''}{comp.name} ({comp.lift.toFixed(2)}x)
                                  </span>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      )}

                      {shelfClusters.length > 0 && (
                        <div style={{
                          background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '9px',
                          padding: '8px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                          flexWrap: 'wrap', gap: '6px', fontSize: '11px', color: '#475569', flexShrink: 0
                        }}>
                          <span>
                            💡 <b>Saran Tata Letak:</b> Letakkan pasangan di rak bersebelahan atau area kasir.
                          </span>
                          <span style={{ fontWeight: 700, color: '#047857' }}>
                            Scroll daftar untuk semua zona
                          </span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* ROW 2: KALKULATOR & GENERATOR PAKET BUNDLING PROMO */}
                  <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
                      <div>
                        <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <Sparkles size={15} color="#7c3aed" />
                          <span>Rekomendasi Paket Bundling Promo Otomatis</span>
                        </div>
                        <div style={{ fontSize: '11.5px', color: '#64748b' }}>
                          Simulasi harga paket hemat dari aturan dengan Lift tertinggi &amp; stok tersedia
                        </div>
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#f1f5f9', padding: '4px 8px', borderRadius: '9px' }}>
                          <span style={{ fontSize: '11px', fontWeight: 700, color: '#475569' }}>Diskon Paket:</span>
                          {[5, 10, 15].map(pct => (
                            <button
                              key={pct}
                              type="button"
                              onClick={() => setBundleDiscountPct(pct)}
                              style={{
                                border: 'none',
                                background: bundleDiscountPct === pct ? '#7c3aed' : '#ffffff',
                                color: bundleDiscountPct === pct ? '#ffffff' : '#334155',
                                fontSize: '11px', fontWeight: 800, padding: '4px 9px', borderRadius: '6px', cursor: 'pointer'
                              }}
                            >
                              {pct}%
                            </button>
                          ))}
                        </div>
                        <button
                          type="button"
                          onClick={() => { setBundlePrefillDraft(null); setIsBundleModalOpen(true); }}
                          style={{
                            background: '#7c3aed', color: '#ffffff', border: 'none',
                            padding: '6px 12px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 800,
                            cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '5px'
                          }}
                        >
                          <Package size={13} />
                          <span>Kelola Paket Bundle ({officialBundles.filter(b => b.isActive).length})</span>
                        </button>
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px' }}>
                      {bundlingPackages.map(pkg => {
                        const promoText = `PAKET HEMAT (${pkg.rule.lift.toFixed(2)}x Korelasi): ${pkg.itemNames.join(' + ')} hanya ${formatIDR(pkg.promoPrice)} (Hemat ${bundleDiscountPct}% / ${formatIDR(pkg.discountAmount)} dari harga normal ${formatIDR(pkg.normalPrice)})!`;
                        const isCopied = copiedPromoIdx === pkg.idx;
                        const safeTargetPrice = !pkg.isProfitable && pkg.maxSafeDiscountPct > 0
                          ? Math.round(pkg.normalPrice * (1 - Math.max(1, pkg.maxSafeDiscountPct - 2) / 100))
                          : pkg.promoPrice;
                        return (
                          <div key={pkg.idx} style={{
                            background: 'linear-gradient(180deg, #faf5ff 0%, #ffffff 100%)',
                            border: '1px solid #e9d5ff', borderRadius: '12px', padding: '14px',
                            display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '10px'
                          }}>
                            <div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                                <span style={{ fontSize: '10.5px', fontWeight: 800, background: '#7c3aed', color: '#ffffff', padding: '2px 8px', borderRadius: '999px' }}>
                                  Lift {pkg.rule.lift.toFixed(2)}x • Conf {(pkg.rule.confidence * 100).toFixed(0)}%
                                </span>
                                <span style={{
                                  fontSize: '10px', fontWeight: 700, padding: '2px 7px', borderRadius: '6px',
                                  background: pkg.allInStock ? '#dcfce7' : '#fee2e2',
                                  color: pkg.allInStock ? '#166534' : '#b91c1c'
                                }}>
                                  {pkg.allInStock ? 'Stok Siap' : 'Cek Stok'}
                                </span>
                              </div>
                              <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#0f172a', lineHeight: 1.4 }}>
                                {pkg.itemNames.join(' + ')}
                              </div>
                            </div>

                            <div style={{ borderTop: '1px dashed #e9d5ff', paddingTop: '8px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: '8px' }}>
                                <div>
                                  <div style={{ fontSize: '10.5px', color: '#94a3b8', textDecoration: 'line-through' }}>
                                    Normal: {formatIDR(pkg.normalPrice)}
                                  </div>
                                  <div style={{ fontSize: '15px', fontWeight: 900, color: '#7c3aed' }}>
                                    {formatIDR(pkg.promoPrice)}
                                  </div>
                                  {pkg.totalCost > 0 && (
                                    <div style={{
                                      fontSize: '10px', fontWeight: 800, marginTop: '2px',
                                      color: pkg.isProfitable ? '#15803d' : '#dc2626'
                                    }}>
                                      {pkg.isProfitable
                                        ? `Laba Paket: +${formatIDR(pkg.netProfit)} (${pkg.marginPct}%)`
                                        : `⚠ Margin Minus! Aman max ${pkg.maxSafeDiscountPct}%`}
                                    </div>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    navigator.clipboard?.writeText(promoText).catch(() => {});
                                    setCopiedPromoIdx(pkg.idx);
                                    setTimeout(() => setCopiedPromoIdx(null), 2000);
                                  }}
                                  style={{
                                    background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1',
                                    padding: '5px 8px', borderRadius: '7px', fontSize: '10.5px', fontWeight: 700,
                                    cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px'
                                  }}
                                >
                                  {isCopied ? <Check size={11} color="#16a34a" /> : <Copy size={11} />}
                                  <span>{isCopied ? 'Tersalin' : 'Salin'}</span>
                                </button>
                              </div>

                              <button
                                type="button"
                                onClick={() => {
                                  setBundlePrefillDraft({
                                    name: `Paket ${pkg.itemNames.slice(0, 2).join(' + ')}${pkg.itemNames.length > 2 ? ' + Lainnya' : ''}`,
                                    items: pkg.itemIds.map(id => ({
                                      productId: id,
                                      productName: productNameMap[id] || id,
                                      qty: 1,
                                    })),
                                    bundlePrice: safeTargetPrice,
                                    discountPct: bundleDiscountPct,
                                    source: 'AI_APRIORI',
                                    aiLift: pkg.rule.lift,
                                  });
                                  setIsBundleModalOpen(true);
                                }}
                                style={{
                                  width: '100%', background: '#7c3aed', color: '#ffffff', border: 'none',
                                  padding: '7px 10px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 800,
                                  cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '5px'
                                }}
                              >
                                <Sparkles size={12} />
                                <span>Jadikan Paket Resmi Kasir</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {/* =====================================================================
            SUB-TAB 2: TAHAPAN ALGORITMA APRIORI (CLEANING + L1, L2, L3)
            ===================================================================== */}
        {activeSubTab === 'steps' && (
          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '18px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            {/* Ringkasan Pra-Pemrosesan & Split Kronologis */}
            <div style={{
              background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '12px',
              padding: '12px 16px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '10px'
            }}>
              <div>
                <div style={{ fontSize: '10.5px', fontWeight: 800, color: '#64748b' }}>1. TOTAL MENTAH</div>
                <div style={{ fontSize: '16px', fontWeight: 900, color: '#0f172a' }}>{prep.rawTransactions} Nota</div>
              </div>
              <div>
                <div style={{ fontSize: '10.5px', fontWeight: 800, color: '#dc2626' }}>2. BUANG VOID &amp; 1-ITEM</div>
                <div style={{ fontSize: '16px', fontWeight: 900, color: '#dc2626' }}>−{prep.voidExcluded + prep.singleItemExcluded} Nota</div>
              </div>
              <div>
                <div style={{ fontSize: '10.5px', fontWeight: 800, color: '#16a34a' }}>3. KERANJANG VALID</div>
                <div style={{ fontSize: '16px', fontWeight: 900, color: '#16a34a' }}>{prep.validBaskets} Nota</div>
              </div>
              <div>
                <div style={{ fontSize: '10.5px', fontWeight: 800, color: '#2563eb' }}>4. DATA LATIH ({splitMode === 'chronological_80_20' ? '80%' : '100%'})</div>
                <div style={{ fontSize: '16px', fontWeight: 900, color: '#2563eb' }}>{prep.trainTransactions} Nota</div>
              </div>
              <div>
                <div style={{ fontSize: '10.5px', fontWeight: 800, color: '#7c3aed' }}>5. DATA UJI ({splitMode === 'chronological_80_20' ? '20%' : '0%'})</div>
                <div style={{ fontSize: '16px', fontWeight: 900, color: '#7c3aed' }}>{prep.testTransactions} Nota</div>
              </div>
            </div>

            <div style={{
              background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: '12px',
              padding: '12px 16px', display: 'flex', alignItems: 'flex-start', gap: '12px', fontSize: '12.5px', color: '#0369a1'
            }}>
              <Info size={18} style={{ flexShrink: 0, marginTop: '2px' }} />
              <div>
                <div style={{ fontWeight: 800, marginBottom: '2px' }}>Prinsip Apriori (Join &amp; Prune — Han et al., 2022):</div>
                Seluruh himpunan bagian (<i>subset</i>) dari <i>frequent itemset</i> pasti juga berstatus <i>frequent</i>. Di bawah ini adalah rincian kandidat <b>L<sub>k</sub></b> yang lolos ambang batas <i>minimum support</i> <b>≥ {minSupportPct}%</b> (minimal {Math.max(1, Math.ceil((minSupportPct / 100) * aprioriResult.analyzedTransactions))} transaksi) dalam waktu komputasi <b>{aprioriResult.executionTimeMs.toFixed(2)} ms</b>.
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '16px' }}>
              {aprioriResult.frequentItemsetsByK.map((group) => (
                <div key={group.k} style={{
                  background: '#ffffff', borderRadius: '12px', border: '1px solid #e2e8f0',
                  overflow: 'hidden', boxShadow: '0 1px 3px rgba(0,0,0,0.03)'
                }}>
                  <div style={{
                    background: '#f8fafc', padding: '12px 16px', borderBottom: '1px solid #e2e8f0',
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center'
                  }}>
                    <div style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{
                        background: '#dc2626', color: '#ffffff', width: '22px', height: '22px',
                        borderRadius: '50%', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: '11px', fontWeight: 800
                      }}>
                        {group.k}
                      </span>
                      <span>Frequent {group.k}-Itemset (L<sub>{group.k}</sub>)</span>
                    </div>
                    <span style={{ fontSize: '11.5px', fontWeight: 700, color: '#64748b' }}>
                      {group.itemsets.length} Pola
                    </span>
                  </div>

                  <div style={{ maxHeight: '340px', overflowY: 'auto', padding: '10px' }}>
                    {group.itemsets.map((itemset, i) => (
                      <div key={i} style={{
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                        padding: '8px 12px', borderRadius: '8px', background: i % 2 === 0 ? '#ffffff' : '#f8fafc',
                        fontSize: '12px', borderBottom: '1px solid #f1f5f9'
                      }}>
                        <div style={{ fontWeight: 600, color: '#1e293b', flex: 1, paddingRight: '8px' }}>
                          {itemset.itemNames.join(' + ')}
                        </div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                          <span style={{ color: '#64748b', fontSize: '11px' }}>{itemset.supportCount}x beli</span>
                          <span style={{
                            background: '#fee2e2', color: '#b91c1c', fontWeight: 800,
                            padding: '2px 8px', borderRadius: '5px', fontSize: '11px'
                          }}>
                            {(itemset.support * 100).toFixed(1)}%
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            </div>
          </div>
        )}

        {/* =====================================================================
            SUB-TAB 3: BENCHMARK APRIORI VS FP-GROWTH (TABEL III.2 – III.4!)
            ===================================================================== */}
        {activeSubTab === 'evaluation' && (
          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '18px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {/* Header + Pemilih Top-K */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                <div>
                  <h3 style={{ fontSize: '15.5px', fontWeight: 800, color: '#0f172a', margin: '0 0 3px 0', display: 'flex', alignItems: 'center', gap: '7px' }}>
                    <Gauge size={18} color="#dc2626" />
                    Evaluasi Kinerja Rekomendasi pada Data Uji 20% (Persamaan II.4–II.7)
                  </h3>
                  <p style={{ fontSize: '12px', color: '#64748b', margin: 0 }}>
                    Menguji kemampuan aturan asosiasi Apriori (dari 80% data latih) menebak item pelengkap aktual pada 20% data uji kronologis ({prep.testTransactions} nota uji).
                  </p>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', background: '#f1f5f9', padding: '4px', borderRadius: '9px' }}>
                  <span style={{ fontSize: '11px', fontWeight: 800, color: '#475569', padding: '0 6px' }}>Evaluasi Top-K:</span>
                  {([1, 3, 5] as const).map(kVal => (
                    <button
                      key={kVal}
                      type="button"
                      onClick={() => setEvalK(kVal)}
                      style={{
                        border: 'none',
                        background: evalK === kVal ? '#dc2626' : '#ffffff',
                        color: evalK === kVal ? '#ffffff' : '#334155',
                        borderRadius: '6px', padding: '5px 11px', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer'
                      }}
                    >
                      K = {kVal}
                    </button>
                  ))}
                </div>
              </div>

              {splitMode !== 'chronological_80_20' && (
                <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', color: '#1e40af', borderRadius: '10px', padding: '10px 14px', fontSize: '12px', fontWeight: 600, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                  <span>Mode saat ini memakai 100% data. Aktifkan <b>Split 80:20</b> untuk mengukur metrik data uji 20% secara langsung pada konfigurasi aktif.</span>
                  <button
                    type="button"
                    onClick={() => setSplitMode('chronological_80_20')}
                    style={{ background: '#2563eb', color: '#fff', border: 'none', borderRadius: '7px', padding: '5px 12px', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer', whiteSpace: 'nowrap' }}
                  >
                    Aktifkan Split 80:20
                  </button>
                </div>
              )}

              {/* 4 KPI Metrik Evaluasi Data Uji 20% */}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: '12px' }}>
                <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '12px', padding: '14px' }}>
                  <div style={{ fontSize: '10.5px', fontWeight: 800, color: '#15803d', textTransform: 'uppercase' }}>Hit Rate@{evalK} (Pers. II.4)</div>
                  <div style={{ fontSize: '24px', fontWeight: 900, color: '#166534', marginTop: '4px' }}>
                    {activeTopKStats ? `${(activeTopKStats.hitRate * 100).toFixed(1)}%` : '0.0%'}
                  </div>
                  <div style={{ fontSize: '11px', color: '#15803d', marginTop: '3px', fontWeight: 600 }}>
                    {activeTopKStats ? `${activeTopKStats.hitBaskets} tepat dari ${activeTopKStats.triggeredBaskets} nota terpicu` : 'Belum ada nota terpicu'}
                  </div>
                </div>
                <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '12px', padding: '14px' }}>
                  <div style={{ fontSize: '10.5px', fontWeight: 800, color: '#1d4ed8', textTransform: 'uppercase' }}>Precision@{evalK} (Pers. II.5)</div>
                  <div style={{ fontSize: '24px', fontWeight: 900, color: '#1e3a8a', marginTop: '4px' }}>
                    {activeTopKStats ? `${(activeTopKStats.precision * 100).toFixed(1)}%` : '0.0%'}
                  </div>
                  <div style={{ fontSize: '11px', color: '#1d4ed8', marginTop: '3px', fontWeight: 600 }}>
                    Ketepatan item pada {evalK} rekomendasi teratas
                  </div>
                </div>
                <div style={{ background: '#faf5ff', border: '1px solid #e9d5ff', borderRadius: '12px', padding: '14px' }}>
                  <div style={{ fontSize: '10.5px', fontWeight: 800, color: '#7e22ce', textTransform: 'uppercase' }}>Recall@{evalK} (Pers. II.6)</div>
                  <div style={{ fontSize: '24px', fontWeight: 900, color: '#581c87', marginTop: '4px' }}>
                    {activeTopKStats ? `${(activeTopKStats.recall * 100).toFixed(1)}%` : '0.0%'}
                  </div>
                  <div style={{ fontSize: '11px', color: '#7e22ce', marginTop: '3px', fontWeight: 600 }}>
                    Cakupan item aktual nota uji yang tertebak
                  </div>
                </div>
                <div style={{ background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: '12px', padding: '14px' }}>
                  <div style={{ fontSize: '10.5px', fontWeight: 800, color: '#c2410c', textTransform: 'uppercase' }}>F1-Score@{evalK} (Pers. II.7)</div>
                  <div style={{ fontSize: '24px', fontWeight: 900, color: '#9a3412', marginTop: '4px' }}>
                    {activeTopKStats ? `${(activeTopKStats.f1Score * 100).toFixed(1)}%` : '0.0%'}
                  </div>
                  <div style={{ fontSize: '11px', color: '#c2410c', marginTop: '3px', fontWeight: 600 }}>
                    Rata-rata harmonik Precision &amp; Recall
                  </div>
                </div>
              </div>

              {/* Grafik Perbandingan Metrik Top-K (K = 1, 3, 5) siap untuk visualisasi Bab IV TA2 */}
              <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '14px 16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                  <span style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a' }}>
                    Grafik Perbandingan Kinerja Top-K (K = 1, 3, 5) pada Data Uji 20%
                  </span>
                  <div style={{ display: 'flex', gap: '10px', fontSize: '11px', fontWeight: 700 }}>
                    <span style={{ color: '#16a34a' }}>■ Hit Rate</span>
                    <span style={{ color: '#2563eb' }}>■ Precision</span>
                    <span style={{ color: '#9333ea' }}>■ Recall</span>
                    <span style={{ color: '#ea580c' }}>■ F1-Score</span>
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '14px' }}>
                  {([1, 3, 5] as const).map(kItem => {
                    const m = aprioriResult.testEvaluation?.byK?.[kItem];
                    const bars = [
                      { lbl: 'HR', val: (m?.hitRate || 0) * 100, col: '#16a34a' },
                      { lbl: 'Prec', val: (m?.precision || 0) * 100, col: '#2563eb' },
                      { lbl: 'Rec', val: (m?.recall || 0) * 100, col: '#9333ea' },
                      { lbl: 'F1', val: (m?.f1Score || 0) * 100, col: '#ea580c' },
                    ];
                    return (
                      <div key={kItem} style={{ background: evalK === kItem ? '#fef2f2' : '#f8fafc', border: '1px solid', borderColor: evalK === kItem ? '#fecaca' : '#e2e8f0', borderRadius: '10px', padding: '10px 12px' }}>
                        <div style={{ fontSize: '11.5px', fontWeight: 800, color: evalK === kItem ? '#b91c1c' : '#334155', marginBottom: '8px', textAlign: 'center' }}>
                          Top-{kItem} (K = {kItem})
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                          {bars.map(b => (
                            <div key={b.lbl} style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span style={{ width: '32px', fontSize: '10.5px', fontWeight: 700, color: '#475569' }}>{b.lbl}</span>
                              <div style={{ flex: 1, height: '8px', background: '#e2e8f0', borderRadius: '999px', overflow: 'hidden' }}>
                                <div style={{ width: `${Math.min(100, Math.max(0, b.val))}%`, height: '100%', background: b.col, borderRadius: '999px', transition: 'width 0.3s' }} />
                              </div>
                              <span style={{ width: '40px', textAlign: 'right', fontSize: '10.5px', fontWeight: 800, color: '#0f172a' }}>{b.val.toFixed(0)}%</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Tabel Matriks Penentuan Parameter (Tabel III.2 & III.3) */}
              <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', overflow: 'hidden' }}>
                <div style={{
                  background: '#f8fafc', padding: '11px 16px', borderBottom: '1px solid #e2e8f0',
                  display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px'
                }}>
                  <span style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a' }}>
                    Pengujian Penentuan Parameter (Min. Support 2%–10% × Min. Confidence 30%–70%) — Evaluasi Top-{evalK}
                  </span>
                  <span style={{ fontSize: '11px', color: '#64748b', fontWeight: 600 }}>
                    Klik &quot;Ekspor Excel&quot; di kanan atas untuk rekapitulasi Bab IV TA2
                  </span>
                </div>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                    <thead>
                      <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b', fontSize: '11px', textTransform: 'uppercase' }}>
                        <th style={{ padding: '9px 10px', textAlign: 'center' }}>Min. Sup</th>
                        <th style={{ padding: '9px 10px', textAlign: 'center' }}>Min. Conf</th>
                        <th style={{ padding: '9px 10px', textAlign: 'center' }}>Itemsets</th>
                        <th style={{ padding: '9px 10px', textAlign: 'center' }}>Rules (Lift&gt;1)</th>
                        <th style={{ padding: '9px 10px', textAlign: 'center' }}>Max Lift</th>
                        <th style={{ padding: '9px 10px', textAlign: 'center' }}>Hit Rate@{evalK}</th>
                        <th style={{ padding: '9px 10px', textAlign: 'center' }}>Precision@{evalK}</th>
                        <th style={{ padding: '9px 10px', textAlign: 'center' }}>Recall@{evalK}</th>
                        <th style={{ padding: '9px 10px', textAlign: 'center' }}>F1-Score@{evalK}</th>
                        <th style={{ padding: '9px 10px', textAlign: 'center' }}>Aksi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {parameterTuningRows.map((row, idx) => {
                        const isCurrent = row.minSupportPct === minSupportPct && row.minConfidencePct === minConfidencePct;
                        const isOptimal = bestTuningF1 > 0 && row.validRulesCount > 0 && Math.abs(row.f1Score - bestTuningF1) < 1e-6;
                        return (
                          <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9', background: isCurrent ? '#fef2f2' : (isOptimal ? '#f0fdf4' : (idx % 2 === 0 ? '#ffffff' : '#fafafa')) }}>
                            <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 800, color: '#b91c1c' }}>
                              {row.minSupportPct}%
                              {isOptimal && (
                                <span style={{ display: 'inline-block', marginLeft: '5px', background: '#16a34a', color: '#fff', fontSize: '9.5px', fontWeight: 800, padding: '1px 5px', borderRadius: '4px' }}>
                                  ★ Optimal
                                </span>
                              )}
                            </td>
                            <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 700, color: '#0f172a' }}>{row.minConfidencePct}%</td>
                            <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 600 }}>{row.frequentItemsetsCount}</td>
                            <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 800, color: row.validRulesCount > 0 ? '#16a34a' : '#94a3b8' }}>{row.validRulesCount}</td>
                            <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 700, color: '#7c3aed' }}>{row.maxLift > 0 ? `${row.maxLift.toFixed(2)}x` : '-'}</td>
                            <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 800, color: '#166534' }}>{(row.hitRate * 100).toFixed(1)}%</td>
                            <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 700, color: '#1d4ed8' }}>{(row.precision * 100).toFixed(1)}%</td>
                            <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 700, color: '#7e22ce' }}>{(row.recall * 100).toFixed(1)}%</td>
                            <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 800, color: '#c2410c' }}>{(row.f1Score * 100).toFixed(1)}%</td>
                            <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                              <button
                                type="button"
                                onClick={() => { setMinSupportPct(row.minSupportPct); setMinConfidencePct(row.minConfidencePct); }}
                                style={{
                                  border: '1px solid #cbd5e1', background: isCurrent ? '#dc2626' : '#ffffff',
                                  color: isCurrent ? '#ffffff' : '#334155', borderRadius: '6px',
                                  padding: '3px 9px', fontSize: '11px', fontWeight: 700, cursor: 'pointer'
                                }}
                              >
                                {isCurrent ? 'Aktif' : 'Terapkan'}
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Tabel Rincian Evaluasi Per Nota Uji 20% */}
              <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '12px', overflow: 'hidden' }}>
                <div style={{ background: '#f8fafc', padding: '11px 16px', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a' }}>
                    Rincian Pengujian per Nota pada Data Uji 20% (Protokol Basket-Split)
                  </span>
                  <span style={{ fontSize: '11px', color: '#64748b', fontWeight: 700 }}>
                    {aprioriResult.testEvaluation?.receiptDetails?.length || 0} nota uji terpicu aturan
                  </span>
                </div>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11.5px' }}>
                    <thead>
                      <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b', fontSize: '10.5px', textTransform: 'uppercase' }}>
                        <th style={{ padding: '9px 10px', textAlign: 'center', width: '60px' }}>Nota</th>
                        <th style={{ padding: '9px 10px', textAlign: 'left' }}>Item Pemicu (Antecedent X)</th>
                        <th style={{ padding: '9px 10px', textAlign: 'left' }}>Rekomendasi Top-{evalK}</th>
                        <th style={{ padding: '9px 10px', textAlign: 'left' }}>Item Aktual Sisa (Target Rₜ)</th>
                        <th style={{ padding: '9px 10px', textAlign: 'center' }}>Hasil</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(aprioriResult.testEvaluation?.receiptDetails || []).length === 0 ? (
                        <tr>
                          <td colSpan={5} style={{ padding: '18px', textAlign: 'center', color: '#64748b' }}>
                            Belum ada nota pada 20% data uji yang cocok dengan aturan aktif. Coba turunkan ambang <i>Min. Support</i> / <i>Min. Confidence</i> atau pastikan mode Split 80:20 aktif.
                          </td>
                        </tr>
                      ) : (
                        (aprioriResult.testEvaluation?.receiptDetails || []).map((det, idx) => {
                          const topKRecs = det.recommendedItems.slice(0, evalK);
                          const topKNames = det.recommendedNames.slice(0, evalK);
                          const targetSet = new Set(det.targetItems);
                          const hitCount = topKRecs.filter(id => targetSet.has(id)).length;
                          const isHit = hitCount > 0;
                          return (
                            <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9', background: idx % 2 === 0 ? '#ffffff' : '#fafafa' }}>
                              <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 800, color: '#475569' }}>#{det.receiptIndex}</td>
                              <td style={{ padding: '8px 10px', fontWeight: 700, color: '#b91c1c' }}>{det.queryNames.join(' + ')}</td>
                              <td style={{ padding: '8px 10px', color: '#0f172a' }}>{topKNames.join(', ')}</td>
                              <td style={{ padding: '8px 10px', color: '#334155' }}>{det.targetNames.join(', ')}</td>
                              <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                                <span style={{
                                  background: isHit ? '#dcfce7' : '#fee2e2',
                                  color: isHit ? '#166534' : '#b91c1c',
                                  fontWeight: 800, fontSize: '10.5px', padding: '2px 8px', borderRadius: '6px'
                                }}>
                                  {isHit ? `✓ HIT (${hitCount})` : '✗ MISS'}
                                </span>
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* =====================================================================
            SUB-TAB 4: SIMULATOR REKOMENDASI KASIR REALTIME (STOCK-AWARE)
            ===================================================================== */}
        {activeSubTab === 'simulator' && (
          <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '18px' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <div>
                <h3 style={{ fontSize: '15.5px', fontWeight: 800, color: '#0f172a', margin: '0 0 3px 0', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Lightbulb size={18} color="#d97706" />
                  Simulator Uji Rekomendasi Kasir (Wajib Lift &gt; 1 &amp; Cek Stok Aktif)
                </h3>
                <p style={{ fontSize: '12px', color: '#64748b', margin: 0 }}>
                  Memilih produk di bawah mensimulasikan inferensi kasir (Gambar III.3 &amp; III.4): otomatis membuang barang yang sudah ada di keranjang &amp; stok habis.
                </p>
              </div>
              {simCart.length > 0 && (
                <span style={{
                  background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe',
                  padding: '4px 10px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 800
                }}>
                  {simulatorResult.suggestions.length} Rekomendasi Top-K Aktif
                </span>
              )}
            </div>

            {/* Search Simulator Products */}
            <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
              <div style={{ position: 'relative', width: '300px' }}>
                <Search size={14} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                <input
                  type="text"
                  placeholder="Cari produk katalog..."
                  value={simSearch}
                  onChange={(e) => setSimSearch(e.target.value)}
                  style={{
                    width: '100%', paddingLeft: '32px', paddingRight: '10px',
                    height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1',
                    fontSize: '12px', color: '#0f172a'
                  }}
                />
              </div>
              {simCart.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSimCart([])}
                  style={{
                    background: '#fee2e2', color: '#dc2626', border: 'none',
                    padding: '8px 14px', borderRadius: '8px', fontSize: '12px', fontWeight: 700, cursor: 'pointer'
                  }}
                >
                  Kosongkan Keranjang ({simCart.length})
                </button>
              )}
            </div>

            {/* Product Chips Selection */}
            <div style={{
              maxHeight: '170px', overflowY: 'auto', background: '#f8fafc',
              border: '1px solid #e2e8f0', borderRadius: '12px', padding: '12px',
              display: 'flex', flexWrap: 'wrap', gap: '8px'
            }}>
              {products
                .filter(p => !simSearch || p.name.toLowerCase().includes(simSearch.toLowerCase()))
                .map(p => {
                  const isSelected = simCart.includes(p.id);
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        if (isSelected) setSimCart(simCart.filter(id => id !== p.id));
                        else setSimCart([...simCart, p.id]);
                      }}
                      style={{
                        border: isSelected ? '1px solid #dc2626' : '1px solid #cbd5e1',
                        background: isSelected ? '#dc2626' : '#ffffff',
                        color: isSelected ? '#ffffff' : '#1e293b',
                        borderRadius: '8px', padding: '6px 12px', fontSize: '12px',
                        fontWeight: isSelected ? 800 : 600, cursor: 'pointer',
                        display: 'inline-flex', alignItems: 'center', gap: '6px', transition: 'all 0.15s'
                      }}
                    >
                      {isSelected && <CheckCircle2 size={13} color="#ffffff" />}
                      <span>{p.name}</span>
                    </button>
                  );
                })}
            </div>

            {/* Dual Panel Simulator View */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '16px' }}>
              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '16px' }}>
                <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase', marginBottom: '10px' }}>
                  Keranjang Belanja Pelanggan ({simCart.length} Item):
                </div>
                {simCart.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '30px 10px', color: '#94a3b8', fontSize: '12.5px' }}>
                    Keranjang masih kosong. Pilih produk di atas untuk memulai simulasi.
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {simCart.map(id => (
                      <div key={id} style={{
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                        background: '#ffffff', padding: '10px 14px', borderRadius: '8px', border: '1px solid #e2e8f0',
                        fontSize: '12.5px', fontWeight: 700, color: '#1e293b'
                      }}>
                        <span>{productNameMap[id] || id}</span>
                        <button
                          type="button"
                          onClick={() => setSimCart(simCart.filter(x => x !== id))}
                          style={{ border: 'none', background: 'none', color: '#dc2626', cursor: 'pointer', fontWeight: 700, fontSize: '11.5px' }}
                        >
                          Hapus
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '12px', padding: '16px' }}>
                <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#15803d', textTransform: 'uppercase', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Sparkles size={15} color="#16a34a" />
                  Rekomendasi Kasir Yang Otomatis Muncul (Lift &gt; 1 &amp; Tersedia):
                </div>
                {simulatorResult.suggestions.length === 0 ? (
                  <div style={{ textAlign: 'center', padding: '30px 10px', color: '#15803d', fontSize: '12.5px' }}>
                    {simCart.length === 0
                      ? 'Masukkan produk ke keranjang untuk memicu saran AI.'
                      : 'Belum ada aturan valid (Lift > 1 & stok tersedia) untuk kombinasi barang ini.'}
                  </div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {simulatorResult.suggestions.map((rec, i) => (
                      <div key={i} style={{
                        background: '#ffffff', border: '1px solid #86efac', borderRadius: '10px', padding: '12px 16px',
                        display: 'flex', justifyContent: 'space-between', alignItems: 'center'
                      }}>
                        <div>
                          <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a' }}>
                            ✨ {rec.productName}
                          </div>
                          <div style={{ fontSize: '11px', color: '#475569', marginTop: '2px' }}>
                            {rec.reason}
                          </div>
                          <div style={{ fontSize: '11.5px', color: '#15803d', marginTop: '3px' }}>
                            Keyakinan: <b>{(rec.confidence * 100).toFixed(0)}%</b> • Lift: <b>{rec.lift.toFixed(2)}x</b> • Stok: <b>{productStockMap[rec.productId] ?? '-'}</b>
                          </div>
                        </div>
                        <span style={{
                          background: rec.lift >= 1.5 ? '#f3e8ff' : '#dcfce7',
                          color: rec.lift >= 1.5 ? '#6b21a8' : '#166534',
                          fontSize: '11px', fontWeight: 800, padding: '4px 10px', borderRadius: '6px'
                        }}>
                          {rec.lift >= 1.5 ? 'Bundling Kuat' : 'Cross-Selling'}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
            </div>
          </div>
        )}
      </div>

      {/* =====================================================================
          MODAL DETAIL ATURAN ASOSIASI (PERSAMAAN II.1, II.2, II.3 + UJI 20%)
          ===================================================================== */}
      {selectedRule && (() => {
        const N = Math.max(1, aprioriResult.analyzedTransactions);
        const xyCount = Math.round(selectedRule.support * N);
        const xCount = Math.max(1, Math.round(selectedRule.antecedentSupport * N));
        const yCount = Math.max(1, Math.round(selectedRule.consequentSupport * N));
        const isStrong = selectedRule.lift >= 1.5;
        const isPositive = selectedRule.lift > 1.0;
        const xLabel = selectedRule.antecedent.map((id, i) => selectedRule.antecedentNames[i] || id).join(' + ');
        const yLabel = selectedRule.consequent.map((id, i) => selectedRule.consequentNames[i] || id).join(' + ');

        return (
          <div
            onClick={() => setSelectedRule(null)}
            style={{
              position: 'fixed', inset: 0, backgroundColor: 'rgba(15,23,42,0.62)',
              backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center',
              zIndex: 9999, padding: '16px'
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              style={{
                background: '#ffffff', borderRadius: '16px', width: '100%', maxWidth: '700px',
                maxHeight: '90vh', display: 'flex', flexDirection: 'column',
                overflow: 'hidden', boxShadow: '0 24px 48px rgba(0,0,0,0.30)', border: 'none'
              }}
            >
              {/* Modal Header */}
              <div style={{
                background: '#0f172a', color: '#ffffff', padding: '14px 18px',
                display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px', flexShrink: 0
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '14px', fontWeight: 800, flexWrap: 'wrap' }}>
                  <Sparkles size={16} color="#fbbf24" />
                  <span>Rincian Rumus Persamaan (II.1)–(II.3) &amp; Evaluasi</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
                  <span style={{
                    fontSize: '10.5px', fontWeight: 800, padding: '3px 9px', borderRadius: '999px',
                    background: isStrong ? '#7c3aed' : isPositive ? '#059669' : '#dc2626',
                    color: '#ffffff'
                  }}>
                    {isStrong ? 'Bundling Promo' : isPositive ? 'Cross-Selling' : 'Ditolak (Lift ≤ 1)'}
                  </span>
                  <button
                    type="button"
                    aria-label="Tutup modal"
                    onClick={() => setSelectedRule(null)}
                    style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: '2px', display: 'flex' }}
                  >
                    <X size={18} />
                  </button>
                </div>
              </div>

              {/* Scrollable Modal Body */}
              <div style={{ padding: '18px', display: 'flex', flexDirection: 'column', gap: '12px', overflowY: 'auto' }}>
                {/* Formulasi Aturan X -> Y dengan Harga & Stok */}
                <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                  <div style={{ fontSize: '10.5px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase', marginBottom: '8px' }}>
                    Formulasi Aturan Asosiasi (Jika Membeli X ⇒ Maka Membeli Y):
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                    {selectedRule.antecedent.map((id, i) => (
                      <span key={`ant-${id}-${i}`} style={{
                        background: '#fff1f2', color: '#be123c', border: '1px solid #fecdd3',
                        padding: '4px 9px', borderRadius: '7px', fontSize: '12px', fontWeight: 800,
                        display: 'inline-flex', alignItems: 'center', gap: '5px'
                      }}>
                        <span>{selectedRule.antecedentNames[i] || id}</span>
                        <span style={{ fontSize: '10px', fontWeight: 700, color: '#9f1239', opacity: 0.85 }}>
                          ({formatIDR(productPriceMap[id] || 0)})
                        </span>
                      </span>
                    ))}
                    <ArrowRight size={15} color="#475569" style={{ flexShrink: 0 }} />
                    {selectedRule.consequent.map((id, i) => {
                      const remStock = productStockMap[id] ?? 0;
                      return (
                        <span key={`con-${id}-${i}`} style={{
                          background: '#f0fdf4', color: '#15803d', border: '1px solid #bbf7d0',
                          padding: '4px 9px', borderRadius: '7px', fontSize: '12px', fontWeight: 800,
                          display: 'inline-flex', alignItems: 'center', gap: '6px'
                        }}>
                          <span>{selectedRule.consequentNames[i] || id}</span>
                          <span style={{
                            fontSize: '10px', fontWeight: 700, padding: '1px 5px', borderRadius: '4px',
                            background: remStock > 0 ? '#dcfce7' : '#fee2e2',
                            color: remStock > 0 ? '#166534' : '#b91c1c'
                          }}>
                            Stok: {remStock}
                          </span>
                        </span>
                      );
                    })}
                  </div>
                </div>

                {/* Asal Data Latih (N) agar Pembaca Paham Kenapa Pembaginya N Nota */}
                <div style={{
                  background: '#f1f5f9', padding: '9px 12px', borderRadius: '9px',
                  border: '1px solid #cbd5e1', fontSize: '11px', color: '#334155', lineHeight: 1.5
                }}>
                  <div style={{ fontWeight: 800, color: '#0f172a', marginBottom: '2px' }}>
                    Asal Data Latih (N = {N} nota multi-item):
                  </div>
                  <div>
                    Total <b>{prep.rawTransactions} nota</b> di database
                    {' → '}buang <b>{prep.voidExcluded} batal/void</b>
                    {' → '}buang <b>{prep.singleItemExcluded} nota 1-item</b> (tidak punya pasangan)
                    {' → '}sisa <b>{prep.validBaskets} nota valid</b>
                    {splitMode === 'chronological_80_20'
                      ? <> {' → '}dibagi <b>{N} nota latih (80%)</b> &amp; <b>{prep.testTransactions} nota uji (20%)</b>.</>
                      : <> {' → '}seluruh <b>{N} nota</b> dipakai sebagai data latih (100%).</>}
                  </div>
                </div>

                {/* 3 Main Equations with Symbolic Formula + Concrete Counts + Plain Explanation */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(185px, 1fr))', gap: '10px' }}>
                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', padding: '12px', borderRadius: '10px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <div style={{ fontSize: '10px', color: '#475569', fontWeight: 800, textAlign: 'center' }}>SUPPORT (PERS. II.1)</div>
                    <div style={{ fontSize: '20px', fontWeight: 900, color: '#0f172a', textAlign: 'center' }}>
                      {(selectedRule.support * 100).toFixed(2)}%
                    </div>
                    <div style={{ fontSize: '10px', color: '#64748b', fontWeight: 700, textAlign: 'center' }}>
                      P(X ∪ Y) = Count(X ∪ Y) ÷ N
                    </div>
                    <div style={{ fontSize: '10.5px', color: '#0f172a', fontWeight: 700, textAlign: 'center', background: '#e2e8f0', borderRadius: '6px', padding: '2px 6px' }}>
                      {xyCount} ÷ {N} nota latih
                    </div>
                    <div style={{ fontSize: '10.5px', color: '#475569', lineHeight: 1.4, marginTop: '3px' }}>
                      Dari <b>{N} nota latih</b>, ada <b>{xyCount} nota</b> yang membeli <b>{xLabel}</b> dan <b>{yLabel}</b> bersamaan.
                    </div>
                  </div>

                  <div style={{ background: '#fffbeb', border: '1px solid #fde68a', padding: '12px', borderRadius: '10px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                    <div style={{ fontSize: '10px', color: '#b45309', fontWeight: 800, textAlign: 'center' }}>CONFIDENCE (PERS. II.2)</div>
                    <div style={{ fontSize: '20px', fontWeight: 900, color: '#b45309', textAlign: 'center' }}>
                      {(selectedRule.confidence * 100).toFixed(2)}%
                    </div>
                    <div style={{ fontSize: '10px', color: '#92400e', fontWeight: 700, textAlign: 'center' }}>
                      P(Y | X) = Count(X ∪ Y) ÷ Count(X)
                    </div>
                    <div style={{ fontSize: '10.5px', color: '#92400e', fontWeight: 700, textAlign: 'center', background: '#fef3c7', borderRadius: '6px', padding: '2px 6px' }}>
                      {xyCount} ÷ {xCount} nota beli X ({(selectedRule.support * 100).toFixed(1)}% ÷ {(selectedRule.antecedentSupport * 100).toFixed(1)}%)
                    </div>
                    <div style={{ fontSize: '10.5px', color: '#78350f', lineHeight: 1.4, marginTop: '3px' }}>
                      Dari <b>{xCount} nota latih</b> yang membeli <b>{xLabel}</b>, sebanyak <b>{xyCount} nota</b> ikut membeli <b>{yLabel}</b>.
                    </div>
                  </div>

                  <div style={{
                    background: isPositive ? '#f5f3ff' : '#fef2f2',
                    border: `1px solid ${isPositive ? '#ddd6fe' : '#fecaca'}`,
                    padding: '12px', borderRadius: '10px', display: 'flex', flexDirection: 'column', gap: '4px'
                  }}>
                    <div style={{ fontSize: '10px', color: isPositive ? '#6d28d9' : '#dc2626', fontWeight: 800, textAlign: 'center' }}>
                      LIFT RATIO (PERS. II.3)
                    </div>
                    <div style={{ fontSize: '20px', fontWeight: 900, color: isPositive ? '#6d28d9' : '#dc2626', textAlign: 'center' }}>
                      {selectedRule.lift.toFixed(2)}x
                    </div>
                    <div style={{ fontSize: '10px', color: isPositive ? '#5b21b6' : '#991b1b', fontWeight: 700, textAlign: 'center' }}>
                      Lift = Conf(X ⇒ Y) ÷ P(Y)
                    </div>
                    <div style={{
                      fontSize: '10.5px', color: isPositive ? '#5b21b6' : '#991b1b', fontWeight: 700,
                      textAlign: 'center', background: isPositive ? '#ede9fe' : '#fee2e2', borderRadius: '6px', padding: '2px 6px'
                    }}>
                      {(selectedRule.confidence * 100).toFixed(1)}% ÷ {(selectedRule.consequentSupport * 100).toFixed(1)}% ({yCount}/{N} beli Y)
                    </div>
                    <div style={{ fontSize: '10.5px', color: isPositive ? '#4c1d95' : '#7f1d1d', lineHeight: 1.4, marginTop: '3px' }}>
                      Normalnya <b>{yLabel}</b> hanya ada di <b>{yCount}/{N} nota</b> ({(selectedRule.consequentSupport * 100).toFixed(1)}%), namun saat beli <b>{xLabel}</b> peluangnya jadi <b>{(selectedRule.confidence * 100).toFixed(1)}%</b> ({selectedRule.lift.toFixed(2)}× lipat).
                    </div>
                  </div>
                </div>

                {/* Small-sample overfitting caution when rule only occurred once */}
                {xyCount <= 1 && (
                  <div style={{
                    background: '#fffbeb', border: '1px solid #fcd34d', color: '#92400e',
                    padding: '9px 12px', borderRadius: '9px', fontSize: '11.5px', lineHeight: 1.45,
                    display: 'flex', alignItems: 'flex-start', gap: '8px'
                  }}>
                    <AlertCircle size={15} color="#d97706" style={{ flexShrink: 0, marginTop: '1px' }} />
                    <span>
                      <b>Catatan Sampel Kecil ({xyCount} kemunculan):</b> Aturan ini terbentuk dari 1 keranjang pada data latih sehingga <i>Confidence</i> 100% masih bersifat awal. Aktifkan filter <b>&quot;Min. ≥ 2× Beli&quot;</b> saat transaksi multi-item sudah mencukupi.
                    </span>
                  </div>
                )}

                {/* Metrik Evaluasi Lanjutan Anti-Bias (Leverage, Conviction, Kulczynski & IR) */}
                {(selectedRule.leverage !== undefined || selectedRule.conviction !== undefined) && (
                  <div style={{
                    background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px',
                    padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '8px'
                  }}>
                    <div style={{ fontSize: '10px', fontWeight: 800, color: '#475569', textTransform: 'uppercase' }}>
                      4 Metrik Validasi Lanjutan (Anti-Bias):
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(135px, 1fr))', gap: '8px' }}>
                      <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '7px 9px' }}>
                        <div style={{ fontSize: '9.5px', fontWeight: 800, color: '#64748b' }}>LEVERAGE</div>
                        <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a' }}>
                          {selectedRule.leverage !== undefined ? `${(selectedRule.leverage * 100).toFixed(2)}%` : '-'}
                        </div>
                        <div style={{ fontSize: '9.5px', color: '#64748b', lineHeight: 1.35, marginTop: '2px' }}>
                          Selisih nyata vs kebetulan (&gt; 0% berarti positif).
                        </div>
                      </div>
                      <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '7px 9px' }}>
                        <div style={{ fontSize: '9.5px', fontWeight: 800, color: '#64748b' }}>CONVICTION</div>
                        <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#7c3aed' }}>
                          {selectedRule.conviction !== undefined ? `${selectedRule.conviction.toFixed(2)}x` : '-'}
                        </div>
                        <div style={{ fontSize: '9.5px', color: '#64748b', lineHeight: 1.35, marginTop: '2px' }}>
                          Kekuatan arah X ⇒ Y (&gt; 1,0× makin bergantung).
                        </div>
                      </div>
                      <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '7px 9px' }}>
                        <div style={{ fontSize: '9.5px', fontWeight: 800, color: '#64748b' }}>KULCZYNSKI</div>
                        <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0284c7' }}>
                          {selectedRule.kulczynski !== undefined ? `${(selectedRule.kulczynski * 100).toFixed(1)}%` : '-'}
                        </div>
                        <div style={{ fontSize: '9.5px', color: '#64748b', lineHeight: 1.35, marginTop: '2px' }}>
                          Rata-rata 2 arah, kebal bias item jarang (≥ 50% kuat).
                        </div>
                      </div>
                      <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '7px 9px' }}>
                        <div style={{ fontSize: '9.5px', fontWeight: 800, color: '#64748b' }}>IMBALANCE (IR)</div>
                        <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#b45309' }}>
                          {selectedRule.imbalanceRatio !== undefined ? selectedRule.imbalanceRatio.toFixed(2) : '-'}
                        </div>
                        <div style={{ fontSize: '9.5px', color: '#64748b', lineHeight: 1.35, marginTop: '2px' }}>
                          Ketimpangan X vs Y (0 = seimbang, 1 = timpang).
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {/* 80:20 Test Set Validation Breakdown (Selalu Tampil Informatif saat Mode Split 80:20) */}
                {splitMode === 'chronological_80_20' && (
                  <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', padding: '11px 13px', borderRadius: '10px', fontSize: '12px', color: '#1e3a8a', display: 'flex', flexDirection: 'column', gap: '6px' }}>
                    <div style={{ fontWeight: 800, display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                      <span>Evaluasi Data Uji Kronologis 20% ({prep.testTransactions} nota terbaru):</span>
                      {prep.testTransactions > 0 && (
                        <span style={{
                          fontSize: '10.5px', fontWeight: 800, padding: '2px 8px', borderRadius: '999px',
                          background: selectedRule.validatedOnTest ? '#dcfce7' : '#e2e8f0',
                          color: selectedRule.validatedOnTest ? '#166534' : '#475569'
                        }}>
                          {selectedRule.validatedOnTest ? '✓ Terbukti di Data Uji' : 'Belum Muncul di Set Uji'}
                        </span>
                      )}
                    </div>
                    {prep.testTransactions === 0 ? (
                      <div style={{ fontSize: '11.5px', color: '#1d4ed8' }}>
                        Belum terbentuk partisi uji (0 nota) karena jumlah keranjang multi-item valid saat ini ({prep.validBaskets} nota) &lt; 5 nota. Tambahkan transaksi multi-item agar split 80:20 memiliki minimal 1 nota uji.
                      </div>
                    ) : selectedRule.testLift !== undefined ? (
                      <>
                        <div style={{ fontSize: '11.5px', lineHeight: 1.5 }}>
                          • <b>Pembelian Bersama di Data Uji:</b> <b>{selectedRule.testMatchCount ?? 0} dari {prep.testTransactions} nota uji</b> (Support Uji: <b>{((selectedRule.testSupport || 0) * 100).toFixed(1)}%</b>)<br />
                          • <b>Confidence Uji:</b> <b>{((selectedRule.testConfidence || 0) * 100).toFixed(1)}%</b> &nbsp;•&nbsp; <b>Lift Uji:</b> <b>{selectedRule.testLift.toFixed(2)}x</b> <i>(rasio korelasi di data uji, bukan jumlah pembelian)</i>
                        </div>
                        {(selectedRule.testMatchCount ?? 0) > 0 && (prep.testTransactions < 30 || (selectedRule.testMatchCount ?? 0) <= 2) && (
                          <div style={{
                            fontSize: '10.5px', color: '#1e40af', background: '#dbeafe',
                            padding: '6px 9px', borderRadius: '7px', lineHeight: 1.45
                          }}>
                            <b>Catatan Pembacaan Uji:</b> Nilai Lift Uji <b>{selectedRule.testLift.toFixed(2)}x</b> berasal dari <b>Confidence Uji ÷ Support Y Uji</b> pada <b>{prep.testTransactions} nota uji</b> ({selectedRule.testMatchCount} nota cocok). Karena sampel uji masih relatif kecil, nilai Lift uji dapat mencapai maksimal {prep.testTransactions}× dan akan makin stabil seiring bertambahnya transaksi.
                          </div>
                        )}
                      </>
                    ) : (
                      <div style={{ fontSize: '11.5px' }}>
                        Kecocokan pada 20% data uji: <b>0 dari {prep.testTransactions} nota uji</b> (belum muncul kembali pada periode uji terbaru).
                      </div>
                    )}
                  </div>
                )}

                {/* Interpretation Box */}
                <div style={{
                  background: isPositive ? '#f0fdf4' : '#fef2f2',
                  border: `1px solid ${isPositive ? '#bbf7d0' : '#fecaca'}`,
                  padding: '12px', borderRadius: '10px'
                }}>
                  <div style={{
                    fontSize: '11px', fontWeight: 800,
                    color: isPositive ? '#15803d' : '#b91c1c',
                    textTransform: 'uppercase', marginBottom: '4px'
                  }}>
                    Interpretasi &amp; Keputusan Sistem:
                  </div>
                  <p style={{ fontSize: '12px', color: isPositive ? '#166534' : '#991b1b', margin: 0, lineHeight: 1.5 }}>
                    {selectedRule.interpretation}
                  </p>
                </div>

                {/* Modal Footer Actions */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', paddingTop: '4px' }}>
                  <button
                    type="button"
                    onClick={() => {
                      setSimCart(selectedRule.antecedent);
                      setActiveSubTab('simulator');
                      setSelectedRule(null);
                    }}
                    style={{
                      background: '#fffbeb', color: '#b45309', border: '1px solid #fcd34d',
                      padding: '8px 14px', borderRadius: '8px', fontSize: '12px', fontWeight: 700,
                      cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px'
                    }}
                  >
                    <Lightbulb size={14} />
                    <span>Simulasikan di Kasir</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedRule(null)}
                    style={{
                      background: '#0f172a', color: '#ffffff', border: 'none',
                      padding: '8px 16px', borderRadius: '8px', fontSize: '12px', fontWeight: 700, cursor: 'pointer'
                    }}
                  >
                    Tutup Rincian
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Modal Manajemen Paket Bundle Resmi */}
      <BundleManagerModal
        isOpen={isBundleModalOpen}
        onClose={() => { setIsBundleModalOpen(false); setBundlePrefillDraft(null); }}
        products={products}
        bundles={officialBundles}
        onBundlesChanged={setOfficialBundles}
        initialDraft={bundlePrefillDraft}
      />
    </div>
  );
};
