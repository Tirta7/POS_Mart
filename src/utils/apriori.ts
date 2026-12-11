/**
 * Mesin Data Mining Aturan Asosiasi (Algoritma Apriori & Pembanding FP-Growth)
 * untuk Market Basket Analysis pada Sistem Point of Sale (POS) Toko Velco Pro Shop.
 *
 * Fitur selaras metodologi Proposal Tugas Akhir S1 Informatika:
 * 1. Pra-pemrosesan: buang transaksi batal (void), buang transaksi 1-item, gabung varian ke produk induk.
 * 2. Pembagian data kronologis 80% Data Latih : 20% Data Uji (out-of-time validation).
 * 3. Evaluasi metrik Support (Pers. II.1), Confidence (Pers. II.2), dan syarat wajib Lift Ratio > 1 (Pers. II.3).
 * 4. Pengukuran waktu komputasi (execution time dalam ms) & benchmark empiris terhadap FP-Growth.
 * 5. Pemisahan jalur penambangan back-office & inferensi cepat layar kasir berbasis stok aktif.
 */

export interface AprioriItem {
  id: string;
  name: string;
}

export interface TransactionInput {
  id: string;
  date?: string;
  status?: string;
  paymentStatus?: string;
  items: { productId: string; variantId?: string; variantName?: string; name: string }[];
}

export interface FrequentItemset {
  items: string[];
  itemNames: string[];
  supportCount: number;
  support: number;
}

export interface AssociationRule {
  antecedent: string[];
  antecedentNames: string[];
  consequent: string[];
  consequentNames: string[];
  support: number;
  antecedentSupport: number;
  consequentSupport: number;
  confidence: number;
  lift: number;
  leverage?: number;
  conviction?: number;
  kulczynski?: number;
  imbalanceRatio?: number;
  interpretation: string;
  recommendationType: 'STRONG_POSITIVE' | 'MODERATE_POSITIVE' | 'INDEPENDENT' | 'NEGATIVE';
  // Metrik validasi pada 20% data uji kronologis (jika splitMode = 'chronological_80_20')
  testSupport?: number;
  testConfidence?: number;
  testLift?: number;
  testMatchCount?: number;
  validatedOnTest?: boolean;
}

export interface PreprocessingStats {
  rawTransactions: number;
  voidExcluded: number;
  singleItemExcluded: number;
  validBaskets: number;
  uniqueProducts: number;
  avgBasketSize: number;
  splitMode: 'all' | 'chronological_80_20';
  trainTransactions: number;
  testTransactions: number;
  trainDateRange?: string;
  testDateRange?: string;
}

export interface AprioriOptions {
  excludeSingleItem?: boolean;
  onlyPositiveLift?: boolean;
  splitMode?: 'all' | 'chronological_80_20';
  maxK?: number;
  minSupportCountOverride?: number;
  useTimeDecay?: boolean;
  recencyHalfLifeDays?: number;
}

export interface TopKMetrics {
  k: number;
  totalTestBaskets: number;
  triggeredBaskets: number;
  hitBaskets: number;
  hitRate: number;
  precision: number;
  recall: number;
  f1Score: number;
  coverage: number;
}

export interface TestReceiptEvalDetail {
  receiptIndex: number;
  queryItems: string[];
  queryNames: string[];
  targetItems: string[];
  targetNames: string[];
  recommendedItems: string[];
  recommendedNames: string[];
  hitItemsAt3: string[];
  hitNamesAt3: string[];
  isHitAt3: boolean;
  precisionAt3: number;
  recallAt3: number;
}

export interface TopKEvaluationSummary {
  totalTestBaskets: number;
  triggeredBaskets: number;
  byK: Record<number, TopKMetrics>;
  receiptDetails: TestReceiptEvalDetail[];
}

export interface ParameterTuningRow {
  minSupportPct: number;
  minConfidencePct: number;
  frequentItemsetsCount: number;
  validRulesCount: number;
  maxLift: number;
  triggeredTestBaskets: number;
  hitRate: number;
  precision: number;
  recall: number;
  f1Score: number;
}

export interface AprioriAnalysisResult {
  algorithm: 'APRIORI' | 'FP_GROWTH';
  totalTransactions: number;
  analyzedTransactions: number;
  minSupport: number;
  minConfidence: number;
  executionTimeMs: number;
  rejectedNonPositiveLiftCount: number;
  preprocessing: PreprocessingStats;
  frequentItemsetsByK: {
    k: number;
    itemsets: FrequentItemset[];
  }[];
  allFrequentItemsets: FrequentItemset[];
  rules: AssociationRule[];
  topRecommendations: AssociationRule[];
  testEvaluation?: TopKEvaluationSummary;
}

export interface BenchmarkComparisonResult {
  minSupport: number;
  minConfidence: number;
  analyzedTransactions: number;
  apriori: AprioriAnalysisResult;
  fpGrowth: AprioriAnalysisResult;
  ruleConsistencyPct: number;
  isRuleSetIdentical: boolean;
  speedupRatio: number;
  aprioriUnder1000ms: boolean;
}

export interface PublishedAprioriConfig {
  minSupportPct: number;
  minConfidencePct: number;
  splitMode: 'all' | 'chronological_80_20';
  publishedAt: string;
  analyzedTransactions: number;
  testTransactions?: number;
  evalK?: number;
  hitRateK?: number;
  precisionK?: number;
  recallK?: number;
  f1ScoreK?: number;
  startDate?: string;
  endDate?: string;
  syncedFromServer?: boolean;
  rules: AssociationRule[];
}

export interface AdoptionStats {
  addedCount: number;
  checkedOutCount: number;
  updatedAt?: string;
}

export interface CrossSellSuggestion {
  productId: string;
  productName: string;
  confidence: number;
  lift: number;
  support: number;
  triggeredByNames: string[];
  strategyType: 'BUNDLING' | 'CROSS_SELLING' | 'COLD_START';
  reason: string;
  sourceType?: 'APRIORI' | 'COLD_START';
  estimatedMargin?: number;
  hasWholesale?: boolean;
}

export interface ShelfGraphCluster {
  clusterId: number;
  anchorId: string;
  anchorName: string;
  companions: Array<{ id: string; name: string; lift: number; confidence: number; mutual: boolean }>;
  cohesionAvgLift: number;
  edgeCount: number;
}

export interface BundleProfitAnalysis {
  normalPrice: number;
  totalCost: number;
  normalMargin: number;
  promoPrice: number;
  discountAmount: number;
  netProfit: number;
  marginPct: number;
  maxSafeDiscountPct: number;
  isProfitable: boolean;
}

export const PUBLISHED_APRIORI_STORAGE_KEY = 'velco_published_apriori_v1';
export const PUBLISHED_APRIORI_EVENT = 'velco-apriori-updated';

function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function getCombinations<T>(arr: T[], size: number): T[][] {
  if (size === 0) return [[]];
  if (arr.length < size) return [];
  const [head, ...tail] = arr;
  const withHead = getCombinations(tail, size - 1).map(c => [head, ...c]);
  const withoutHead = getCombinations(tail, size);
  return [...withHead, ...withoutHead];
}

function isVoidTransaction(tx: TransactionInput): boolean {
  const s = `${tx.status || ''} ${tx.paymentStatus || ''}`.toLowerCase();
  return s.includes('void') || s.includes('cancel') || s.includes('batal') || s.includes('refund');
}

function formatShortDate(d?: string): string {
  if (!d) return '-';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return '-';
  return dt.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
}

interface PreparedData {
  trainBaskets: string[][];
  trainWeights: number[];
  effectiveWeightSum: number;
  useTimeDecay: boolean;
  testBaskets: string[][];
  nameLookup: Record<string, string>;
  preprocessing: PreprocessingStats;
}

/**
 * Tahap Pra-Pemrosesan Data & Pembagian Kronologis 80:20
 */
export function preprocessTransactions(
  transactions: TransactionInput[],
  productNameMap: Record<string, string> = {},
  options: AprioriOptions = {}
): PreparedData {
  const excludeSingleItem = options.excludeSingleItem ?? true;
  const splitMode = options.splitMode ?? 'all';
  const useTimeDecay = Boolean(options.useTimeDecay);
  const halfLifeDays = Math.max(1, Number(options.recencyHalfLifeDays ?? 30));
  const nameLookup: Record<string, string> = { ...productNameMap };

  let voidExcluded = 0;
  let singleItemExcluded = 0;

  const validTimedBaskets: { time: number; dateStr?: string; items: string[] }[] = [];
  const uniqueProductSet = new Set<string>();
  let totalItemSlots = 0;

  for (const tx of transactions) {
    if (isVoidTransaction(tx)) {
      voidExcluded++;
      continue;
    }
    if (!tx.items || tx.items.length === 0) {
      singleItemExcluded++;
      continue;
    }

    // Penggabungan varian ke produk induk berdasarkan productId
    const uniqueIds = Array.from(
      new Set(
        tx.items.map(i => {
          const parentKey = i.productId || i.name;
          if (i.productId && !nameLookup[i.productId] && i.name) {
            nameLookup[i.productId] = i.name;
          }
          return parentKey;
        })
      )
    ).sort();

    if (excludeSingleItem && uniqueIds.length < 2) {
      singleItemExcluded++;
      continue;
    }
    if (uniqueIds.length === 0) {
      singleItemExcluded++;
      continue;
    }

    const parsedTime = tx.date ? new Date(tx.date).getTime() : 0;
    validTimedBaskets.push({
      time: Number.isNaN(parsedTime) ? 0 : parsedTime,
      dateStr: tx.date,
      items: uniqueIds,
    });

    totalItemSlots += uniqueIds.length;
    for (const id of uniqueIds) uniqueProductSet.add(id);
  }

  // Urutkan kronologis dari transaksi terlama -> terbaru
  validTimedBaskets.sort((a, b) => a.time - b.time);

  const validCount = validTimedBaskets.length;
  let trainSlice = validTimedBaskets;
  let testSlice: typeof validTimedBaskets = [];

  if (splitMode === 'chronological_80_20' && validCount >= 5) {
    const splitIdx = Math.max(1, Math.floor(validCount * 0.8));
    trainSlice = validTimedBaskets.slice(0, splitIdx);
    testSlice = validTimedBaskets.slice(splitIdx);
  }

  const trainDateRange =
    trainSlice.length > 0
      ? `${formatShortDate(trainSlice[0].dateStr)} – ${formatShortDate(trainSlice[trainSlice.length - 1].dateStr)}`
      : undefined;
  const testDateRange =
    testSlice.length > 0
      ? `${formatShortDate(testSlice[0].dateStr)} – ${formatShortDate(testSlice[testSlice.length - 1].dateStr)}`
      : undefined;

  let trainWeights = trainSlice.map(() => 1);
  if (useTimeDecay && trainSlice.length > 0) {
    const refTime = Math.max(...trainSlice.map(b => b.time), 1);
    trainWeights = trainSlice.map(b => {
      if (b.time <= 0 || refTime <= 0) return 1;
      const ageDays = Math.max(0, (refTime - b.time) / (1000 * 60 * 60 * 24));
      return Math.exp(-Math.LN2 * (ageDays / halfLifeDays));
    });
  }
  const effectiveWeightSum = trainWeights.reduce((acc, w) => acc + w, 0);

  return {
    trainBaskets: trainSlice.map(b => b.items),
    trainWeights,
    effectiveWeightSum,
    useTimeDecay,
    testBaskets: testSlice.map(b => b.items),
    nameLookup,
    preprocessing: {
      rawTransactions: transactions.length,
      voidExcluded,
      singleItemExcluded,
      validBaskets: validCount,
      uniqueProducts: uniqueProductSet.size,
      avgBasketSize: validCount > 0 ? totalItemSlots / validCount : 0,
      splitMode,
      trainTransactions: trainSlice.length,
      testTransactions: testSlice.length,
      trainDateRange,
      testDateRange,
    },
  };
}

/**
 * Menghitung evaluasi aturan pada 20% data uji kronologis
 */
function attachTestValidation(rules: AssociationRule[], testBaskets: string[][]): void {
  const nTest = testBaskets.length;
  if (nTest === 0 || rules.length === 0) return;

  const basketSets = testBaskets.map(b => new Set(b));

  for (const rule of rules) {
    let antCount = 0;
    let conCount = 0;
    let bothCount = 0;

    for (const bSet of basketSets) {
      const hasAnt = rule.antecedent.every(id => bSet.has(id));
      const hasCon = rule.consequent.every(id => bSet.has(id));
      if (hasAnt) antCount++;
      if (hasCon) conCount++;
      if (hasAnt && hasCon) bothCount++;
    }

    const testSupport = bothCount / nTest;
    const testConfidence = antCount > 0 ? bothCount / antCount : 0;
    const testConSupport = conCount / nTest;
    const testLift = testConSupport > 0 ? testConfidence / testConSupport : 0;

    rule.testSupport = testSupport;
    rule.testConfidence = testConfidence;
    rule.testLift = testLift;
    rule.testMatchCount = bothCount;
    rule.validatedOnTest = bothCount > 0 && testLift > 1.0;
  }
}

/**
 * Pembentukan aturan asosiasi dari frequent itemsets (dipakai bersama Apriori & FP-Growth agar 100% adil)
 */
function generateRulesFromFrequentItemsets(
  frequentItemsetsByK: { k: number; itemsets: FrequentItemset[] }[],
  allFrequentMap: Map<string, FrequentItemset>,
  itemCounts: Map<string, number>,
  N: number,
  minConfidence: number,
  onlyPositiveLift: boolean,
  nameLookup: Record<string, string>
): { rules: AssociationRule[]; rejectedNonPositiveLiftCount: number } {
  const rules: AssociationRule[] = [];
  let rejectedNonPositiveLiftCount = 0;

  const multiItemsets = frequentItemsetsByK
    .filter(group => group.k >= 2)
    .flatMap(group => group.itemsets);

  for (const itemset of multiItemsets) {
    const items = itemset.items;
    const itemsetSize = items.length;
    const jointSupport = itemset.support;

    for (let antSize = 1; antSize < itemsetSize; antSize++) {
      const antecedentCombos = getCombinations(items, antSize);

      for (const antecedent of antecedentCombos) {
        const antecedentSorted = [...antecedent].sort();
        const consequent = items.filter(it => !antecedentSorted.includes(it)).sort();

        const antKey = antecedentSorted.join('|');
        const conKey = consequent.join('|');

        const antItemset = allFrequentMap.get(antKey);
        const conItemset = allFrequentMap.get(conKey);

        if (!antItemset) continue;

        const antSupport = antItemset.support;
        const conSupport = conItemset
          ? conItemset.support
          : (consequent.length === 1 ? (itemCounts.get(consequent[0]) || 1) / N : 0);

        if (antSupport <= 0 || conSupport <= 0) continue;

        const confidence = jointSupport / antSupport;

        if (confidence >= minConfidence) {
          const lift = confidence / conSupport;

          if (lift <= 1.0) {
            rejectedNonPositiveLiftCount++;
            if (onlyPositiveLift) {
              continue; // Syarat wajib Lift Ratio > 1 (Persamaan II.3)
            }
          }

          const antLabel = antecedentSorted.map(id => nameLookup[id] || id).join(' + ');
          const conLabel = consequent.map(id => nameLookup[id] || id).join(' + ');

          let interpretation = '';
          let recommendationType: AssociationRule['recommendationType'] = 'INDEPENDENT';

          if (lift >= 1.5) {
            recommendationType = 'STRONG_POSITIVE';
            interpretation = `Korelasi Sangat Kuat (Lift ${lift.toFixed(2)}x > 1): Pelanggan yang membeli ${antLabel} memiliki peluang ${lift.toFixed(2)}x lebih tinggi untuk juga membeli ${conLabel}. Sangat layak untuk paket bundling promo & penataan rak berdampingan.`;
          } else if (lift > 1.0) {
            recommendationType = 'MODERATE_POSITIVE';
            interpretation = `Korelasi Positif (Lift ${lift.toFixed(2)}x > 1): Pembelian ${antLabel} meningkatkan kecenderungan pembelian ${conLabel} sebesar ${lift.toFixed(2)}x dari acak. Cocok untuk saran kasir (cross-selling).`;
          } else if (Math.abs(lift - 1.0) <= 0.01) {
            recommendationType = 'INDEPENDENT';
            interpretation = `Independen (Lift ${lift.toFixed(2)}x ≈ 1): Kemunculan bersama bersifat kebetulan. Tidak direkomendasikan di kasir.`;
          } else {
            recommendationType = 'NEGATIVE';
            interpretation = `Korelasi Negatif / Jebakan (Lift ${lift.toFixed(2)}x < 1): Meskipun confidence ${(confidence * 100).toFixed(1)}%, produk ${conLabel} dibeli lebih jarang oleh pembeli ${antLabel} dibanding rata-rata toko (${(conSupport * 100).toFixed(1)}%). Ditolak dari rekomendasi kasir.`;
          }

          const leverage = jointSupport - antSupport * conSupport;
          const conviction = confidence >= 0.9999 ? 99.9 : (1 - conSupport) / Math.max(1e-9, 1 - confidence);
          const revConf = jointSupport / conSupport;
          const kulczynski = 0.5 * (confidence + revConf);
          const irDenom = antSupport + conSupport - jointSupport;
          const imbalanceRatio = irDenom > 0 ? Math.abs(antSupport - conSupport) / irDenom : 0;

          rules.push({
            antecedent: antecedentSorted,
            antecedentNames: antecedentSorted.map(id => nameLookup[id] || id),
            consequent,
            consequentNames: consequent.map(id => nameLookup[id] || id),
            support: jointSupport,
            antecedentSupport: antSupport,
            consequentSupport: conSupport,
            confidence,
            lift,
            leverage: Number(leverage.toFixed(4)),
            conviction: Number(Math.min(99.9, Math.max(0, conviction)).toFixed(3)),
            kulczynski: Number(kulczynski.toFixed(4)),
            imbalanceRatio: Number(imbalanceRatio.toFixed(4)),
            interpretation,
            recommendationType,
          });
        }
      }
    }
  }

  rules.sort((a, b) => {
    if (b.lift !== a.lift) return b.lift - a.lift;
    if (b.confidence !== a.confidence) return b.confidence - a.confidence;
    return b.support - a.support;
  });

  return { rules, rejectedNonPositiveLiftCount };
}

/**
 * Menjalankan Algoritma Apriori pada data transaksi POS
 */
export function runApriori(
  transactions: TransactionInput[],
  minSupport: number = 0.03,
  minConfidence: number = 0.3,
  productNameMap: Record<string, string> = {},
  options: AprioriOptions = {}
): AprioriAnalysisResult {
  const onlyPositiveLift = options.onlyPositiveLift ?? true;
  const maxK = options.maxK ?? 4;

  const prepared = preprocessTransactions(transactions, productNameMap, options);
  const { trainBaskets, trainWeights, effectiveWeightSum, useTimeDecay, testBaskets, nameLookup, preprocessing } = prepared;
  const N = trainBaskets.length;
  const W = effectiveWeightSum > 0 ? effectiveWeightSum : N;

  const t0 = nowMs();

  if (N === 0) {
    return {
      algorithm: 'APRIORI',
      totalTransactions: transactions.length,
      analyzedTransactions: 0,
      minSupport,
      minConfidence,
      executionTimeMs: Number((nowMs() - t0).toFixed(3)),
      rejectedNonPositiveLiftCount: 0,
      preprocessing,
      frequentItemsetsByK: [],
      allFrequentItemsets: [],
      rules: [],
      topRecommendations: [],
    };
  }

  const avgW = W / N;
  const minSupportCount = useTimeDecay
    ? Math.max(options.minSupportCountOverride ? options.minSupportCountOverride * avgW : 1e-6, minSupport * W)
    : (options.minSupportCountOverride
        ? Math.max(options.minSupportCountOverride, Math.max(1, Math.ceil(minSupport * N)))
        : Math.max(1, Math.ceil(minSupport * N)));
  const frequentItemsetsByK: { k: number; itemsets: FrequentItemset[] }[] = [];
  const allFrequentMap = new Map<string, FrequentItemset>();

  // TAHAP 1: Frequent 1-Itemset (L1)
  const itemCounts = new Map<string, number>();
  for (let bIdx = 0; bIdx < trainBaskets.length; bIdx++) {
    const w = trainWeights[bIdx] ?? 1;
    for (const item of trainBaskets[bIdx]) {
      itemCounts.set(item, (itemCounts.get(item) || 0) + w);
    }
  }

  const L1: FrequentItemset[] = [];
  for (const [item, count] of itemCounts.entries()) {
    if (count + 1e-9 >= minSupportCount) {
      const sc = useTimeDecay ? Number(count.toFixed(2)) : count;
      const itemset: FrequentItemset = {
        items: [item],
        itemNames: [nameLookup[item] || item],
        supportCount: sc,
        support: count / W,
      };
      L1.push(itemset);
      allFrequentMap.set(item, itemset);
    }
  }

  L1.sort((a, b) => b.supportCount - a.supportCount);
  if (L1.length > 0) {
    frequentItemsetsByK.push({ k: 1, itemsets: L1 });
  }

  // TAHAP 2: Iterasi K-Itemset (L2, L3, ..., maxK) dengan Join & Prune
  let prevFrequent: string[][] = L1.map(l => l.items);
  let k = 2;

  while (prevFrequent.length > 0 && k <= maxK) {
    const prevKeySet = new Set(prevFrequent.map(pf => pf.join('|')));
    const candidateSet = new Set<string>();
    const candidates: string[][] = [];

    for (let i = 0; i < prevFrequent.length; i++) {
      for (let j = i + 1; j < prevFrequent.length; j++) {
        const itemsetA = prevFrequent[i];
        const itemsetB = prevFrequent[j];

        let canJoin = true;
        for (let m = 0; m < k - 2; m++) {
          if (itemsetA[m] !== itemsetB[m]) {
            canJoin = false;
            break;
          }
        }

        if (canJoin) {
          const union = Array.from(new Set([...itemsetA, ...itemsetB])).sort();
          if (union.length === k) {
            const key = union.join('|');
            if (!candidateSet.has(key)) {
              candidateSet.add(key);
              const subCombinations = getCombinations(union, k - 1);
              const allSubsetsFrequent = subCombinations.every(sub => prevKeySet.has(sub.join('|')));
              if (allSubsetsFrequent) {
                candidates.push(union);
              }
            }
          }
        }
      }
    }

    if (candidates.length === 0) break;

    const candidateCounts = new Map<string, number>();
    for (let bIdx = 0; bIdx < trainBaskets.length; bIdx++) {
      const w = trainWeights[bIdx] ?? 1;
      const basketSet = new Set(trainBaskets[bIdx]);
      for (const cand of candidates) {
        if (cand.every(c => basketSet.has(c))) {
          const key = cand.join('|');
          candidateCounts.set(key, (candidateCounts.get(key) || 0) + w);
        }
      }
    }

    const Lk: FrequentItemset[] = [];
    const nextPrevFrequent: string[][] = [];

    for (const cand of candidates) {
      const key = cand.join('|');
      const count = candidateCounts.get(key) || 0;
      if (count + 1e-9 >= minSupportCount) {
        const sc = useTimeDecay ? Number(count.toFixed(2)) : count;
        const itemset: FrequentItemset = {
          items: cand,
          itemNames: cand.map(id => nameLookup[id] || id),
          supportCount: sc,
          support: count / W,
        };
        Lk.push(itemset);
        nextPrevFrequent.push(cand);
        allFrequentMap.set(key, itemset);
      }
    }

    Lk.sort((a, b) => b.supportCount - a.supportCount);
    if (Lk.length > 0) {
      frequentItemsetsByK.push({ k, itemsets: Lk });
      prevFrequent = nextPrevFrequent;
      k++;
    } else {
      break;
    }
  }

  // TAHAP 3: Pembentukan Aturan Asosiasi (Support, Confidence, Lift > 1)
  const { rules, rejectedNonPositiveLiftCount } = generateRulesFromFrequentItemsets(
    frequentItemsetsByK,
    allFrequentMap,
    itemCounts,
    W,
    minConfidence,
    onlyPositiveLift,
    nameLookup
  );

  const executionTimeMs = Number((nowMs() - t0).toFixed(3));

  // Validasi pada 20% data uji kronologis jika aktif
  if (testBaskets.length > 0) {
    attachTestValidation(rules, testBaskets);
  }

  const testEvaluation = evaluateTopKOnTestBaskets(rules, testBaskets, nameLookup, [1, 3, 5]);
  const allFrequentItemsets = frequentItemsetsByK.flatMap(g => g.itemsets);

  return {
    algorithm: 'APRIORI',
    totalTransactions: transactions.length,
    analyzedTransactions: N,
    minSupport,
    minConfidence,
    executionTimeMs,
    rejectedNonPositiveLiftCount,
    preprocessing,
    frequentItemsetsByK,
    allFrequentItemsets,
    rules,
    topRecommendations: rules.filter(r => r.lift > 1.0).slice(0, 10),
    testEvaluation,
  };
}

/**
 * Evaluasi Kinerja Rekomendasi Top-K pada 20% Data Uji Kronologis (Persamaan II.4 - II.7):
 * Menghitung Hit Rate@K, Precision@K, Recall@K, dan F1-Score@K.
 */
export function evaluateTopKOnTestBaskets(
  rules: AssociationRule[],
  testBaskets: string[][],
  nameLookup: Record<string, string> = {},
  kValues: number[] = [1, 3, 5]
): TopKEvaluationSummary {
  const validRules = (rules || []).filter(r => r.lift > 1.0);
  const totalTestBaskets = (testBaskets || []).length;
  const byK: Record<number, TopKMetrics> = {};
  for (const K of kValues) {
    byK[K] = {
      k: K,
      totalTestBaskets,
      triggeredBaskets: 0,
      hitBaskets: 0,
      hitRate: 0,
      precision: 0,
      recall: 0,
      f1Score: 0,
      coverage: 0,
    };
  }
  const receiptDetails: TestReceiptEvalDetail[] = [];
  if (totalTestBaskets === 0 || validRules.length === 0) {
    return { totalTestBaskets, triggeredBaskets: 0, byK, receiptDetails };
  }

  const maxK = Math.max(...kValues);
  for (let idx = 0; idx < testBaskets.length; idx++) {
    const basket = Array.from(new Set(testBaskets[idx]));
    if (basket.length < 2) continue;
    const basketSet = new Set(basket);

    const matchingRules = validRules.filter(
      r => r.antecedent.length > 0 && r.antecedent.length < basket.length && r.antecedent.every(a => basketSet.has(a))
    );
    if (matchingRules.length === 0) continue;

    const bestAnchorRule = [...matchingRules].sort((a, b) => (b.confidence - a.confidence) || (b.lift - a.lift))[0];
    const querySet = new Set(bestAnchorRule.antecedent);
    const targetItems = basket.filter(item => !querySet.has(item));
    if (targetItems.length === 0) continue;
    const targetSet = new Set(targetItems);

    const scoreMap = new Map<string, { id: string; confidence: number; lift: number }>();
    for (const r of validRules) {
      if (r.antecedent.every(a => querySet.has(a))) {
        for (const c of r.consequent) {
          if (querySet.has(c)) continue;
          const prev = scoreMap.get(c);
          if (!prev || r.confidence > prev.confidence || (r.confidence === prev.confidence && r.lift > prev.lift)) {
            scoreMap.set(c, { id: c, confidence: r.confidence, lift: r.lift });
          }
        }
      }
    }
    if (scoreMap.size === 0) continue;

    const rankedRecs = Array.from(scoreMap.values())
      .sort((a, b) => (b.confidence - a.confidence) || (b.lift - a.lift))
      .map(x => x.id);

    for (const K of kValues) {
      const topK = rankedRecs.slice(0, K);
      const hits = topK.filter(id => targetSet.has(id));
      const stat = byK[K];
      stat.triggeredBaskets += 1;
      if (hits.length > 0) stat.hitBaskets += 1;
      stat.precision += hits.length / K;
      stat.recall += hits.length / targetItems.length;
    }

    const topMax = rankedRecs.slice(0, maxK);
    const hitsAt3 = rankedRecs.slice(0, 3).filter(id => targetSet.has(id));
    receiptDetails.push({
      receiptIndex: idx + 1,
      queryItems: Array.from(querySet),
      queryNames: Array.from(querySet).map(id => nameLookup[id] || id),
      targetItems,
      targetNames: targetItems.map(id => nameLookup[id] || id),
      recommendedItems: topMax,
      recommendedNames: topMax.map(id => nameLookup[id] || id),
      hitItemsAt3: hitsAt3,
      hitNamesAt3: hitsAt3.map(id => nameLookup[id] || id),
      isHitAt3: hitsAt3.length > 0,
      precisionAt3: Number((hitsAt3.length / 3).toFixed(4)),
      recallAt3: Number((hitsAt3.length / targetItems.length).toFixed(4)),
    });
  }

  for (const K of kValues) {
    const stat = byK[K];
    if (stat.triggeredBaskets > 0) {
      stat.hitRate = stat.hitBaskets / stat.triggeredBaskets;
      stat.precision = stat.precision / stat.triggeredBaskets;
      stat.recall = stat.recall / stat.triggeredBaskets;
      stat.f1Score = (stat.precision + stat.recall) > 0
        ? (2 * stat.precision * stat.recall) / (stat.precision + stat.recall)
        : 0;
      stat.coverage = stat.triggeredBaskets / totalTestBaskets;
    }
  }

  return {
    totalTestBaskets,
    triggeredBaskets: byK[kValues[0]]?.triggeredBaskets || 0,
    byK,
    receiptDetails,
  };
}

/**
 * Pengujian Penentuan Parameter (Min. Support 2%–10% × Min. Confidence) & Evaluasi Top-K (Tabel III.2 & III.3)
 */
export function runParameterTuningSweep(
  transactions: TransactionInput[],
  supportPcts: number[] = [2, 3, 5, 8, 10],
  confidencePcts: number[] = [30, 50, 70],
  productNameMap: Record<string, string> = {},
  options: AprioriOptions = {},
  evalK: number = 3
): ParameterTuningRow[] {
  const rows: ParameterTuningRow[] = [];
  for (const supPct of supportPcts) {
    for (const confPct of confidencePcts) {
      const res = runApriori(transactions, supPct / 100, confPct / 100, productNameMap, {
        ...options,
        onlyPositiveLift: true,
        splitMode: 'chronological_80_20',
      });
      const validRules = res.rules.filter(r => r.lift > 1.0);
      const maxLift = validRules.length > 0 ? Math.max(...validRules.map(r => r.lift)) : 0;
      const m = res.testEvaluation?.byK?.[evalK];
      rows.push({
        minSupportPct: supPct,
        minConfidencePct: confPct,
        frequentItemsetsCount: res.allFrequentItemsets.length,
        validRulesCount: validRules.length,
        maxLift,
        triggeredTestBaskets: m?.triggeredBaskets || 0,
        hitRate: m?.hitRate || 0,
        precision: m?.precision || 0,
        recall: m?.recall || 0,
        f1Score: m?.f1Score || 0,
      });
    }
  }
  return rows;
}

// =========================================================================
// ALGORITMA PEMBANDING: FP-GROWTH (FREQUENT PATTERN TREE)
// =========================================================================

class FPNode {
  item: string | null;
  count: number;
  parent: FPNode | null;
  children: Map<string, FPNode> = new Map();
  nodeLink: FPNode | null = null;

  constructor(item: string | null, count: number, parent: FPNode | null) {
    this.item = item;
    this.count = count;
    this.parent = parent;
  }
}

function buildFPTree(
  weightedTransactions: { items: string[]; count: number }[],
  minSupportCount: number
): { root: FPNode; headerTable: Map<string, { count: number; head: FPNode | null }> } {
  const counts = new Map<string, number>();
  for (const tx of weightedTransactions) {
    for (const it of tx.items) {
      counts.set(it, (counts.get(it) || 0) + tx.count);
    }
  }

  const headerTable = new Map<string, { count: number; head: FPNode | null }>();
  for (const [item, count] of counts.entries()) {
    if (count + 1e-9 >= minSupportCount) {
      headerTable.set(item, { count, head: null });
    }
  }

  const root = new FPNode(null, 0, null);
  if (headerTable.size === 0) return { root, headerTable };

  const headerTails = new Map<string, FPNode>();

  for (const tx of weightedTransactions) {
    const filtered = tx.items
      .filter(it => headerTable.has(it))
      .sort((a, b) => {
        const diff = (headerTable.get(b)!.count) - (headerTable.get(a)!.count);
        return diff !== 0 ? diff : a.localeCompare(b);
      });

    let currentNode = root;
    for (const item of filtered) {
      let child = currentNode.children.get(item);
      if (child) {
        child.count += tx.count;
      } else {
        child = new FPNode(item, tx.count, currentNode);
        currentNode.children.set(item, child);
        const entry = headerTable.get(item)!;
        if (!entry.head) {
          entry.head = child;
        } else {
          headerTails.get(item)!.nodeLink = child;
        }
        headerTails.set(item, child);
      }
      currentNode = child;
    }
  }

  return { root, headerTable };
}

function mineFPTree(
  headerTable: Map<string, { count: number; head: FPNode | null }>,
  minSupportCount: number,
  prefix: string[],
  maxK: number,
  collected: Map<string, { items: string[]; count: number }>
): void {
  // Urutkan item dari frekuensi terendah ke tertinggi (bottom-up mining)
  const sortedItems = Array.from(headerTable.entries()).sort((a, b) => {
    const diff = a[1].count - b[1].count;
    return diff !== 0 ? diff : a[0].localeCompare(b[0]);
  });

  for (const [item, info] of sortedItems) {
    const newPattern = [...prefix, item].sort();
    if (newPattern.length > maxK) continue;

    const key = newPattern.join('|');
    collected.set(key, { items: newPattern, count: info.count });

    if (newPattern.length >= maxK) continue;

    // Ekstraksi Conditional Pattern Base
    const condPatterns: { items: string[]; count: number }[] = [];
    let node = info.head;
    while (node) {
      const path: string[] = [];
      let parent = node.parent;
      while (parent && parent.item !== null) {
        path.push(parent.item);
        parent = parent.parent;
      }
      if (path.length > 0) {
        condPatterns.push({ items: path, count: node.count });
      }
      node = node.nodeLink;
    }

    if (condPatterns.length > 0) {
      const { headerTable: condHeader } = buildFPTree(condPatterns, minSupportCount);
      if (condHeader.size > 0) {
        mineFPTree(condHeader, minSupportCount, newPattern, maxK, collected);
      }
    }
  }
}

/**
 * Menjalankan Algoritma Pembanding FP-Growth pada dataset & parameter identik
 */
export function runFPGrowth(
  transactions: TransactionInput[],
  minSupport: number = 0.03,
  minConfidence: number = 0.3,
  productNameMap: Record<string, string> = {},
  options: AprioriOptions = {}
): AprioriAnalysisResult {
  const onlyPositiveLift = options.onlyPositiveLift ?? true;
  const maxK = options.maxK ?? 4;

  const prepared = preprocessTransactions(transactions, productNameMap, options);
  const { trainBaskets, trainWeights, effectiveWeightSum, useTimeDecay, testBaskets, nameLookup, preprocessing } = prepared;
  const N = trainBaskets.length;
  const W = effectiveWeightSum > 0 ? effectiveWeightSum : N;

  const t0 = nowMs();

  if (N === 0) {
    return {
      algorithm: 'FP_GROWTH',
      totalTransactions: transactions.length,
      analyzedTransactions: 0,
      minSupport,
      minConfidence,
      executionTimeMs: Number((nowMs() - t0).toFixed(3)),
      rejectedNonPositiveLiftCount: 0,
      preprocessing,
      frequentItemsetsByK: [],
      allFrequentItemsets: [],
      rules: [],
      topRecommendations: [],
    };
  }

  const avgW = W / N;
  const minSupportCount = useTimeDecay
    ? Math.max(options.minSupportCountOverride ? options.minSupportCountOverride * avgW : 1e-6, minSupport * W)
    : (options.minSupportCountOverride
        ? Math.max(options.minSupportCountOverride, Math.max(1, Math.ceil(minSupport * N)))
        : Math.max(1, Math.ceil(minSupport * N)));
  const weighted = trainBaskets.map((items, idx) => ({ items, count: trainWeights[idx] ?? 1 }));

  const itemCounts = new Map<string, number>();
  for (let bIdx = 0; bIdx < trainBaskets.length; bIdx++) {
    const w = trainWeights[bIdx] ?? 1;
    for (const item of trainBaskets[bIdx]) {
      itemCounts.set(item, (itemCounts.get(item) || 0) + w);
    }
  }

  // Konstruksi FP-Tree & penambangan rekursif Conditional Pattern Base
  const { headerTable } = buildFPTree(weighted, minSupportCount);
  const collected = new Map<string, { items: string[]; count: number }>();
  mineFPTree(headerTable, minSupportCount, [], maxK, collected);

  const byKMap = new Map<number, FrequentItemset[]>();
  const allFrequentMap = new Map<string, FrequentItemset>();

  for (const [key, entry] of collected.entries()) {
    const sc = useTimeDecay ? Number(entry.count.toFixed(2)) : entry.count;
    const fi: FrequentItemset = {
      items: entry.items,
      itemNames: entry.items.map(id => nameLookup[id] || id),
      supportCount: sc,
      support: entry.count / W,
    };
    allFrequentMap.set(key, fi);
    const k = entry.items.length;
    if (!byKMap.has(k)) byKMap.set(k, []);
    byKMap.get(k)!.push(fi);
  }

  const frequentItemsetsByK = Array.from(byKMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([k, itemsets]) => ({
      k,
      itemsets: itemsets.sort((a, b) => b.supportCount - a.supportCount),
    }));

  const { rules, rejectedNonPositiveLiftCount } = generateRulesFromFrequentItemsets(
    frequentItemsetsByK,
    allFrequentMap,
    itemCounts,
    W,
    minConfidence,
    onlyPositiveLift,
    nameLookup
  );

  const executionTimeMs = Number((nowMs() - t0).toFixed(3));

  if (testBaskets.length > 0) {
    attachTestValidation(rules, testBaskets);
  }

  const allFrequentItemsets = frequentItemsetsByK.flatMap(g => g.itemsets);

  return {
    algorithm: 'FP_GROWTH',
    totalTransactions: transactions.length,
    analyzedTransactions: N,
    minSupport,
    minConfidence,
    executionTimeMs,
    rejectedNonPositiveLiftCount,
    preprocessing,
    frequentItemsetsByK,
    allFrequentItemsets,
    rules,
    topRecommendations: rules.filter(r => r.lift > 1.0).slice(0, 10),
  };
}

/**
 * Menjalankan perbandingan empiris Apriori vs FP-Growth (sesuai Tabel III.4)
 */
export function runAlgorithmBenchmark(
  transactions: TransactionInput[],
  minSupport: number,
  minConfidence: number,
  productNameMap: Record<string, string> = {},
  options: AprioriOptions = {}
): BenchmarkComparisonResult {
  const apriori = runApriori(transactions, minSupport, minConfidence, productNameMap, options);
  const fpGrowth = runFPGrowth(transactions, minSupport, minConfidence, productNameMap, options);

  const ruleKey = (r: AssociationRule) => `${r.antecedent.join(',')}->${r.consequent.join(',')}`;
  const setA = new Set(apriori.rules.map(ruleKey));
  const setF = new Set(fpGrowth.rules.map(ruleKey));

  const unionSize = new Set([...setA, ...setF]).size;
  let interSize = 0;
  for (const k of setA) {
    if (setF.has(k)) interSize++;
  }

  const ruleConsistencyPct = unionSize === 0 ? 100 : (interSize / unionSize) * 100;
  const speedupRatio = fpGrowth.executionTimeMs > 0 ? apriori.executionTimeMs / fpGrowth.executionTimeMs : 1;

  return {
    minSupport,
    minConfidence,
    analyzedTransactions: apriori.analyzedTransactions,
    apriori,
    fpGrowth,
    ruleConsistencyPct,
    isRuleSetIdentical: interSize === unionSize,
    speedupRatio,
    aprioriUnder1000ms: apriori.executionTimeMs < 1000,
  };
}

/**
 * Menjalankan uji variasi parameter otomatis (Min. Support 2%–10% sesuai Tabel III.2 & III.3)
 */
export function runSensitivitySweep(
  transactions: TransactionInput[],
  supportPcts: number[] = [2, 4, 6, 8, 10],
  minConfidencePct: number = 30,
  productNameMap: Record<string, string> = {},
  options: AprioriOptions = {}
): BenchmarkComparisonResult[] {
  return supportPcts.map(supPct =>
    runAlgorithmBenchmark(transactions, supPct / 100, minConfidencePct / 100, productNameMap, options)
  );
}

/**
 * Simpan & Muat aturan asosiasi aktif yang dipublikasikan dari Back-Office ke Layar Kasir
 */
export function savePublishedAprioriConfig(config: PublishedAprioriConfig): void {
  try {
    localStorage.setItem(PUBLISHED_APRIORI_STORAGE_KEY, JSON.stringify(config));
    window.dispatchEvent(new CustomEvent(PUBLISHED_APRIORI_EVENT, { detail: config }));
  } catch {
    // Abaikan jika storage penuh/tidak tersedia
  }
}

export function loadPublishedAprioriConfig(): PublishedAprioriConfig | null {
  try {
    const raw = localStorage.getItem(PUBLISHED_APRIORI_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PublishedAprioriConfig;
    if (!parsed || !Array.isArray(parsed.rules)) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Sinkronisasi aturan & analitik dengan Backend Express + PostgreSQL (/api/analytics/association)
 * Sesuai arsitektur Three-Tier pada Gambar III.3 Proposal Tugas Akhir.
 */
function getApiHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'x-tenant-id': 'TID-DEMO-123',
  };
}

export async function fetchServerAssociationAnalysis(params: {
  minSupport: number;
  minConfidence: number;
  days: string;
  startDate?: string;
  endDate?: string;
  splitMode: 'all' | 'chronological_80_20';
  onlyPositiveLift: boolean;
  minOccurrences: number;
  useTimeDecay?: boolean;
}): Promise<{
  source: string;
  apriori: AprioriAnalysisResult;
  publishedConfig: PublishedAprioriConfig | null;
  adoptionStats: AdoptionStats;
} | null> {
  try {
    const qs = new URLSearchParams({
      minSupport: String(params.minSupport),
      minConfidence: String(params.minConfidence),
      days: String(params.days),
      splitMode: params.splitMode,
      onlyPositiveLift: String(params.onlyPositiveLift),
      minOccurrences: String(params.minOccurrences),
      useTimeDecay: String(Boolean(params.useTimeDecay)),
    });
    if (params.startDate) qs.set('startDate', params.startDate);
    if (params.endDate) qs.set('endDate', params.endDate);
    const res = await fetch(`/api/analytics/association?${qs.toString()}`, {
      headers: getApiHeaders(),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchServerParameterTuning(params: {
  days: string;
  startDate?: string;
  endDate?: string;
  minOccurrences: number;
  useTimeDecay?: boolean;
  evalK: number;
}): Promise<{ source: string; evalK: number; rows: ParameterTuningRow[] } | null> {
  try {
    const qs = new URLSearchParams({
      days: String(params.days),
      minOccurrences: String(params.minOccurrences),
      useTimeDecay: String(Boolean(params.useTimeDecay)),
      evalK: String(params.evalK),
    });
    if (params.startDate) qs.set('startDate', params.startDate);
    if (params.endDate) qs.set('endDate', params.endDate);
    const res = await fetch(`/api/analytics/association/tuning?${qs.toString()}`, {
      headers: getApiHeaders(),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

export async function fetchPublishedAprioriFromServer(): Promise<{
  publishedConfig: PublishedAprioriConfig | null;
  adoptionStats: AdoptionStats;
} | null> {
  try {
    const res = await fetch('/api/analytics/association/published', {
      headers: getApiHeaders(),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (data?.publishedConfig) {
      savePublishedAprioriConfig(data.publishedConfig);
    }
    return data;
  } catch {
    return null;
  }
}

export async function publishAprioriToServer(config: PublishedAprioriConfig): Promise<PublishedAprioriConfig> {
  savePublishedAprioriConfig(config);
  try {
    const res = await fetch('/api/analytics/association/publish', {
      method: 'POST',
      headers: getApiHeaders(),
      body: JSON.stringify(config),
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.publishedConfig) {
        savePublishedAprioriConfig(data.publishedConfig);
        return data.publishedConfig;
      }
    }
  } catch {
    // Fallback tetap tersimpan di localStorage jika offline
  }
  return config;
}

export async function trackAprioriAdoption(payload: { addedIncrement?: number; checkedOutIncrement?: number }): Promise<void> {
  try {
    await fetch('/api/analytics/association/track-adoption', {
      method: 'POST',
      headers: getApiHeaders(),
      body: JSON.stringify(payload),
    });
  } catch {
    // Abaikan error network agar transaksi kasir tetap cepat
  }
}

/**
 * Mendapatkan rekomendasi produk pelengkap (cross-selling) di layar kasir.
 * - Wajib Lift > 1.0
 * - Membuang produk yang sudah ada di keranjang atau dilewati (dismissed)
 * - Membuang produk yang stoknya habis (jika stockMap disediakan)
 * - Diurutkan berdasarkan Confidence lalu Lift Ratio tertinggi (Gambar III.3)
 */
export function getCrossSellingSuggestions(
  currentCartProductIds: string[],
  rules: AssociationRule[],
  limit: number = 3,
  stockMap?: Record<string, number>,
  dismissedProductIds?: Set<string>,
  options?: {
    marginMap?: Record<string, number>;
    prioritizeProfit?: boolean;
    wholesaleMap?: Record<string, boolean>;
  }
): CrossSellSuggestion[] {
  if (currentCartProductIds.length === 0 || rules.length === 0) return [];

  const cartSet = new Set(currentCartProductIds);
  const suggestionsMap = new Map<string, CrossSellSuggestion>();
  const marginMap = options?.marginMap;
  const wholesaleMap = options?.wholesaleMap;
  const prioritizeProfit = Boolean(options?.prioritizeProfit);

  for (const rule of rules) {
    if (rule.lift <= 1.0) continue; // Wajib korelasi positif (Lift > 1)

    const matchAntecedent = rule.antecedent.every(id => cartSet.has(id));
    if (!matchAntecedent) continue;

    for (let i = 0; i < rule.consequent.length; i++) {
      const conId = rule.consequent[i];
      const conName = rule.consequentNames[i] || conId;

      if (cartSet.has(conId)) continue;
      if (dismissedProductIds && dismissedProductIds.has(conId)) continue;
      if (stockMap && (stockMap[conId] ?? 0) <= 0) continue; // Jangan sarankan barang stok habis

      const existing = suggestionsMap.get(conId);
      const estMargin = marginMap ? Math.max(0, Number(marginMap[conId]) || 0) : undefined;
      if (!existing || rule.confidence > existing.confidence || (rule.confidence === existing.confidence && rule.lift > existing.lift)) {
        suggestionsMap.set(conId, {
          productId: conId,
          productName: conName,
          confidence: rule.confidence,
          lift: rule.lift,
          support: rule.support,
          triggeredByNames: rule.antecedentNames,
          strategyType: rule.lift >= 1.5 ? 'BUNDLING' : 'CROSS_SELLING',
          reason: `Karena beli: ${rule.antecedentNames.join(' + ')}`,
          sourceType: 'APRIORI',
          estimatedMargin: estMargin,
          hasWholesale: wholesaleMap ? Boolean(wholesaleMap[conId]) : false,
        });
      }
    }
  }

  return Array.from(suggestionsMap.values())
    .sort((a, b) => {
      if (prioritizeProfit) {
        const scoreA = a.confidence * a.lift * (1 + Math.log1p(Math.max(0, a.estimatedMargin || 0) / 1000) * 0.25);
        const scoreB = b.confidence * b.lift * (1 + Math.log1p(Math.max(0, b.estimatedMargin || 0) / 1000) * 0.25);
        if (Math.abs(scoreB - scoreA) > 1e-4) return scoreB - scoreA;
      }
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      return b.lift - a.lift;
    })
    .slice(0, limit);
}

/**
 * Cold-Start Fallback: Rekomendasi komplementer/populer berbasis kategori saat barang baru di keranjang
 * belum memiliki aturan Apriori (Lift > 1) yang terbentuk dari data historis.
 */
export function getColdStartSuggestions(
  currentCartProductIds: string[],
  catalogProducts: Array<{
    id: string;
    name: string;
    category?: string;
    type?: string;
    availableStock?: number;
    stock?: number;
    wholesalePrice?: number;
  }>,
  sales: TransactionInput[],
  limit: number = 2,
  stockMap?: Record<string, number>,
  dismissedProductIds?: Set<string>,
  marginMap?: Record<string, number>
): CrossSellSuggestion[] {
  if (currentCartProductIds.length === 0 || catalogProducts.length === 0) return [];
  const cartSet = new Set(currentCartProductIds);
  const cartCategories = new Set(
    catalogProducts
      .filter(p => cartSet.has(p.id))
      .map(p => (p.type || p.category || '').toLowerCase())
      .filter(Boolean)
  );

  // Hitung popularitas penjualan produk historis
  const freqMap = new Map<string, number>();
  for (const tx of sales) {
    if (isVoidTransaction(tx) || !tx.items) continue;
    for (const it of tx.items) {
      const pid = it.productId || it.name;
      if (pid) freqMap.set(pid, (freqMap.get(pid) || 0) + 1);
    }
  }

  const candidates = catalogProducts.filter(p => {
    if (cartSet.has(p.id)) return false;
    if (dismissedProductIds && dismissedProductIds.has(p.id)) return false;
    const stock = stockMap ? (stockMap[p.id] ?? 0) : (p.availableStock ?? p.stock ?? 0);
    return stock > 0;
  });

  candidates.sort((a, b) => {
    const aCat = (a.type || a.category || '').toLowerCase();
    const bCat = (b.type || b.category || '').toLowerCase();
    // Prioritaskan produk populer dari kategori pelengkap/berbeda, lalu frekuensi penjualan, lalu margin
    const aDiffCat = aCat && cartCategories.size > 0 && !cartCategories.has(aCat) ? 1 : 0;
    const bDiffCat = bCat && cartCategories.size > 0 && !cartCategories.has(bCat) ? 1 : 0;
    if (bDiffCat !== aDiffCat) return bDiffCat - aDiffCat;
    const freqDiff = (freqMap.get(b.id) || 0) - (freqMap.get(a.id) || 0);
    if (freqDiff !== 0) return freqDiff;
    return (marginMap?.[b.id] || 0) - (marginMap?.[a.id] || 0);
  });

  return candidates.slice(0, limit).map(p => {
    const catName = p.type || p.category || 'Toko';
    return {
      productId: p.id,
      productName: p.name,
      confidence: 0,
      lift: 1,
      support: 0,
      triggeredByNames: [],
      strategyType: 'COLD_START',
      sourceType: 'COLD_START',
      reason: `Cold-Start: Produk populer kategori ${catName}`,
      estimatedMargin: marginMap ? Math.max(0, Number(marginMap[p.id]) || 0) : undefined,
      hasWholesale: Number(p.wholesalePrice) > 0,
    };
  });
}

/**
 * Graph Co-Occurrence Clustering untuk Penataan Etalase & Rak Berdampingan:
 * Mengelompokkan pasangan berkorelasi kuat (Lift > 1) menjadi zona rak yang saling terkait
 * beserta skor kohesi graf rata-rata (avgLift) & penanda korelasi dua arah (mutual).
 */
export function buildShelfGraphClusters(rules: AssociationRule[], limit: number = 8): ShelfGraphCluster[] {
  const positiveRules = rules.filter(r => r.lift > 1.0 && r.antecedent.length > 0 && r.consequent.length > 0);
  if (positiveRules.length === 0) return [];

  const nameLookup: Record<string, string> = {};
  const edgeMap = new Map<string, Map<string, { lift: number; confidence: number }>>();
  const directedSet = new Set<string>();

  for (const r of positiveRules) {
    const a = r.antecedent[0];
    if (r.antecedentNames[0]) nameLookup[a] = r.antecedentNames[0];
    if (!edgeMap.has(a)) edgeMap.set(a, new Map());

    for (let i = 0; i < r.consequent.length; i++) {
      const b = r.consequent[i];
      if (a === b) continue;
      if (r.consequentNames[i]) nameLookup[b] = r.consequentNames[i];
      directedSet.add(`${a}->${b}`);

      const cur = edgeMap.get(a)!.get(b);
      if (!cur || r.lift > cur.lift) {
        edgeMap.get(a)!.set(b, { lift: r.lift, confidence: r.confidence });
      }
      if (!edgeMap.has(b)) edgeMap.set(b, new Map());
      const rev = edgeMap.get(b)!.get(a);
      if (!rev || r.lift > rev.lift) {
        edgeMap.get(b)!.set(a, { lift: r.lift, confidence: r.confidence });
      }
    }
  }

  // Urutkan node jangkar berdasarkan skor sentralitas graf berbobot (jumlah edge * rata-rata Lift)
  const anchors = Array.from(edgeMap.entries())
    .map(([anchorId, nbrs]) => {
      const list = Array.from(nbrs.entries()).map(([id, meta]) => ({
        id,
        name: nameLookup[id] || id,
        lift: meta.lift,
        confidence: meta.confidence,
        mutual: directedSet.has(`${anchorId}->${id}`) && directedSet.has(`${id}->${anchorId}`),
      }));
      list.sort((x, y) => (y.lift * (y.mutual ? 1.15 : 1)) - (x.lift * (x.mutual ? 1.15 : 1)));
      const cohesionAvgLift = list.length > 0 ? list.reduce((s, c) => s + c.lift, 0) / list.length : 0;
      const graphScore = cohesionAvgLift * (1 + Math.min(list.length, 4) * 0.25);
      return { anchorId, list, cohesionAvgLift, graphScore };
    })
    .filter(x => x.list.length > 0)
    .sort((a, b) => b.graphScore - a.graphScore);

  const clusters: ShelfGraphCluster[] = [];
  const seenSignatures = new Set<string>();

  for (const item of anchors) {
    const topCompanions = item.list.slice(0, 4);
    const sig = [item.anchorId, ...topCompanions.map(c => c.id)].sort().join('|');
    if (seenSignatures.has(sig)) continue;
    seenSignatures.add(sig);

    clusters.push({
      clusterId: clusters.length + 1,
      anchorId: item.anchorId,
      anchorName: nameLookup[item.anchorId] || item.anchorId,
      companions: topCompanions,
      cohesionAvgLift: Number(item.cohesionAvgLift.toFixed(2)),
      edgeCount: item.list.length,
    });
    if (clusters.length >= limit) break;
  }

  return clusters;
}

/**
 * Analisis Profitabilitas & Batas Aman Diskon Anti-Rugi untuk Paket Bundling Promo
 */
export function analyzeBundleProfitability(
  itemIds: string[],
  priceMap: Record<string, number>,
  costMap: Record<string, number>,
  discountPct: number
): BundleProfitAnalysis {
  const normalPrice = itemIds.reduce((sum, id) => sum + (Number(priceMap[id]) || 0), 0);
  const totalCost = itemIds.reduce((sum, id) => sum + (Number(costMap[id]) || 0), 0);
  const normalMargin = normalPrice - totalCost;
  const discountAmount = Math.round((normalPrice * discountPct) / 100);
  const promoPrice = Math.max(0, normalPrice - discountAmount);
  const netProfit = promoPrice - totalCost;
  const marginPct = promoPrice > 0 ? (netProfit / promoPrice) * 100 : 0;
  const maxSafeDiscountPct = normalPrice > 0 && normalMargin > 0
    ? Math.floor((normalMargin / normalPrice) * 100)
    : 0;

  return {
    normalPrice,
    totalCost,
    normalMargin,
    promoPrice,
    discountAmount,
    netProfit,
    marginPct: Number(marginPct.toFixed(1)),
    maxSafeDiscountPct,
    isProfitable: totalCost === 0 || netProfit > 0,
  };
}
