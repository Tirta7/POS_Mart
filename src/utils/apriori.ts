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
  strategyType: 'BUNDLING' | 'CROSS_SELLING';
  reason: string;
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

  return {
    trainBaskets: trainSlice.map(b => b.items),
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
  const { trainBaskets, testBaskets, nameLookup, preprocessing } = prepared;
  const N = trainBaskets.length;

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

  const baseCount = Math.max(1, Math.ceil(minSupport * N));
  const minSupportCount = options.minSupportCountOverride
    ? Math.max(options.minSupportCountOverride, baseCount)
    : baseCount;
  const frequentItemsetsByK: { k: number; itemsets: FrequentItemset[] }[] = [];
  const allFrequentMap = new Map<string, FrequentItemset>();

  // TAHAP 1: Frequent 1-Itemset (L1)
  const itemCounts = new Map<string, number>();
  for (const basket of trainBaskets) {
    for (const item of basket) {
      itemCounts.set(item, (itemCounts.get(item) || 0) + 1);
    }
  }

  const L1: FrequentItemset[] = [];
  for (const [item, count] of itemCounts.entries()) {
    if (count >= minSupportCount) {
      const itemset: FrequentItemset = {
        items: [item],
        itemNames: [nameLookup[item] || item],
        supportCount: count,
        support: count / N,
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
    for (const basket of trainBaskets) {
      const basketSet = new Set(basket);
      for (const cand of candidates) {
        if (cand.every(c => basketSet.has(c))) {
          const key = cand.join('|');
          candidateCounts.set(key, (candidateCounts.get(key) || 0) + 1);
        }
      }
    }

    const Lk: FrequentItemset[] = [];
    const nextPrevFrequent: string[][] = [];

    for (const cand of candidates) {
      const key = cand.join('|');
      const count = candidateCounts.get(key) || 0;
      if (count >= minSupportCount) {
        const itemset: FrequentItemset = {
          items: cand,
          itemNames: cand.map(id => nameLookup[id] || id),
          supportCount: count,
          support: count / N,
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
    N,
    minConfidence,
    onlyPositiveLift,
    nameLookup
  );

  const executionTimeMs = Number((nowMs() - t0).toFixed(3));

  // Validasi pada 20% data uji kronologis jika aktif
  if (testBaskets.length > 0) {
    attachTestValidation(rules, testBaskets);
  }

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
  };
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
    if (count >= minSupportCount) {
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
  const { trainBaskets, testBaskets, nameLookup, preprocessing } = prepared;
  const N = trainBaskets.length;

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

  const baseCount = Math.max(1, Math.ceil(minSupport * N));
  const minSupportCount = options.minSupportCountOverride
    ? Math.max(options.minSupportCountOverride, baseCount)
    : baseCount;
  const weighted = trainBaskets.map(items => ({ items, count: 1 }));

  const itemCounts = new Map<string, number>();
  for (const basket of trainBaskets) {
    for (const item of basket) {
      itemCounts.set(item, (itemCounts.get(item) || 0) + 1);
    }
  }

  // Konstruksi FP-Tree & penambangan rekursif Conditional Pattern Base
  const { headerTable } = buildFPTree(weighted, minSupportCount);
  const collected = new Map<string, { items: string[]; count: number }>();
  mineFPTree(headerTable, minSupportCount, [], maxK, collected);

  const byKMap = new Map<number, FrequentItemset[]>();
  const allFrequentMap = new Map<string, FrequentItemset>();

  for (const [key, entry] of collected.entries()) {
    const fi: FrequentItemset = {
      items: entry.items,
      itemNames: entry.items.map(id => nameLookup[id] || id),
      supportCount: entry.count,
      support: entry.count / N,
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
    N,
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
  splitMode: 'all' | 'chronological_80_20';
  onlyPositiveLift: boolean;
  minOccurrences: number;
}): Promise<{
  source: string;
  apriori: AprioriAnalysisResult;
  fpGrowth: AprioriAnalysisResult;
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
    });
    const res = await fetch(`/api/analytics/association?${qs.toString()}`, {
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
  dismissedProductIds?: Set<string>
): CrossSellSuggestion[] {
  if (currentCartProductIds.length === 0 || rules.length === 0) return [];

  const cartSet = new Set(currentCartProductIds);
  const suggestionsMap = new Map<string, CrossSellSuggestion>();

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
      if (!existing || rule.confidence > existing.confidence || (rule.confidence === existing.confidence && rule.lift > existing.lift)) {
        suggestionsMap.set(conId, {
          productId: conId,
          productName: conName,
          confidence: rule.confidence,
          lift: rule.lift,
          support: rule.support,
          triggeredByNames: rule.antecedentNames,
          strategyType: rule.lift >= 1.5 ? 'BUNDLING' : 'CROSS_SELLING',
          reason: `Karena beli ${rule.antecedentNames.join(' + ')} (${(rule.confidence * 100).toFixed(0)}%, Lift ${rule.lift.toFixed(2)}x)`,
        });
      }
    }
  }

  return Array.from(suggestionsMap.values())
    .sort((a, b) => {
      if (b.confidence !== a.confidence) return b.confidence - a.confidence;
      return b.lift - a.lift;
    })
    .slice(0, limit);
}
