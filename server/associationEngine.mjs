/**
 * Server-side Association Rule Mining Engine (Apriori & FP-Growth)
 * Dijalankan di Node.js + Express + Prisma ORM langsung dari PostgreSQL
 * sesuai arsitektur Three-Tier pada Gambar III.3 Proposal Tugas Akhir.
 */

function nowMs() {
  return Number(process.hrtime.bigint()) / 1e6;
}

function getCombinations(arr, size) {
  if (size === 0) return [[]];
  if (arr.length < size) return [];
  const [head, ...tail] = arr;
  const withHead = getCombinations(tail, size - 1).map(c => [head, ...c]);
  const withoutHead = getCombinations(tail, size);
  return [...withHead, ...withoutHead];
}

function isVoidTransaction(tx) {
  const s = `${tx.status || ''} ${tx.paymentStatus || tx.payment_status || ''}`.toLowerCase();
  return s.includes('void') || s.includes('cancel') || s.includes('batal') || s.includes('refund');
}

function formatShortDate(d) {
  if (!d) return '-';
  const dt = new Date(d);
  if (Number.isNaN(dt.getTime())) return '-';
  return dt.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function preprocessTransactions(transactions, productNameMap = {}, options = {}) {
  const excludeSingleItem = options.excludeSingleItem ?? true;
  const splitMode = options.splitMode ?? 'chronological_80_20';
  const useTimeDecay = Boolean(options.useTimeDecay);
  const halfLifeDays = Math.max(1, Number(options.recencyHalfLifeDays ?? 30));
  const nameLookup = { ...productNameMap };

  let voidExcluded = 0;
  let singleItemExcluded = 0;
  const validTimedBaskets = [];
  const uniqueProductSet = new Set();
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

    const uniqueIds = Array.from(
      new Set(
        tx.items.map(i => {
          const parentKey = i.productId || i.product_id || i.name;
          const nm = i.name || i.product?.name;
          if ((i.productId || i.product_id) && !nameLookup[parentKey] && nm) {
            nameLookup[parentKey] = nm;
          }
          return parentKey;
        }).filter(Boolean)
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

    const rawDate = tx.date || tx.created_at;
    const parsedTime = rawDate ? new Date(rawDate).getTime() : 0;
    validTimedBaskets.push({
      time: Number.isNaN(parsedTime) ? 0 : parsedTime,
      dateStr: rawDate ? new Date(rawDate).toISOString() : undefined,
      items: uniqueIds,
    });

    totalItemSlots += uniqueIds.length;
    for (const id of uniqueIds) uniqueProductSet.add(id);
  }

  validTimedBaskets.sort((a, b) => a.time - b.time);

  const validCount = validTimedBaskets.length;
  let trainSlice = validTimedBaskets;
  let testSlice = [];

  if (splitMode === 'chronological_80_20' && validCount >= 5) {
    const splitIdx = Math.max(1, Math.floor(validCount * 0.8));
    trainSlice = validTimedBaskets.slice(0, splitIdx);
    testSlice = validTimedBaskets.slice(splitIdx);
  }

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
      trainDateRange: trainSlice.length > 0 ? `${formatShortDate(trainSlice[0].dateStr)} – ${formatShortDate(trainSlice[trainSlice.length - 1].dateStr)}` : undefined,
      testDateRange: testSlice.length > 0 ? `${formatShortDate(testSlice[0].dateStr)} – ${formatShortDate(testSlice[testSlice.length - 1].dateStr)}` : undefined,
    },
  };
}

function attachTestValidation(rules, testBaskets) {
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

function generateRulesFromFrequentItemsets(frequentItemsetsByK, allFrequentMap, itemCounts, N, minConfidence, onlyPositiveLift, nameLookup) {
  const rules = [];
  let rejectedNonPositiveLiftCount = 0;

  const multiItemsets = frequentItemsetsByK.filter(g => g.k >= 2).flatMap(g => g.itemsets);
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
            if (onlyPositiveLift) continue;
          }

          const antLabel = antecedentSorted.map(id => nameLookup[id] || id).join(' + ');
          const conLabel = consequent.map(id => nameLookup[id] || id).join(' + ');

          let interpretation = '';
          let recommendationType = 'INDEPENDENT';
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

export function runAprioriServer(transactions, minSupport = 0.03, minConfidence = 0.3, productNameMap = {}, options = {}) {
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
  const frequentItemsetsByK = [];
  const allFrequentMap = new Map();

  const itemCounts = new Map();
  for (let bIdx = 0; bIdx < trainBaskets.length; bIdx++) {
    const w = trainWeights[bIdx] ?? 1;
    for (const item of trainBaskets[bIdx]) itemCounts.set(item, (itemCounts.get(item) || 0) + w);
  }

  const L1 = [];
  for (const [item, count] of itemCounts.entries()) {
    if (count + 1e-9 >= minSupportCount) {
      const sc = useTimeDecay ? Number(count.toFixed(2)) : count;
      const fi = { items: [item], itemNames: [nameLookup[item] || item], supportCount: sc, support: count / W };
      L1.push(fi);
      allFrequentMap.set(item, fi);
    }
  }
  L1.sort((a, b) => b.supportCount - a.supportCount);
  if (L1.length > 0) frequentItemsetsByK.push({ k: 1, itemsets: L1 });

  let prevFrequent = L1.map(l => l.items);
  let k = 2;

  while (prevFrequent.length > 0 && k <= maxK) {
    const prevKeySet = new Set(prevFrequent.map(pf => pf.join('|')));
    const candidateSet = new Set();
    const candidates = [];

    for (let i = 0; i < prevFrequent.length; i++) {
      for (let j = i + 1; j < prevFrequent.length; j++) {
        const A = prevFrequent[i];
        const B = prevFrequent[j];
        let canJoin = true;
        for (let m = 0; m < k - 2; m++) {
          if (A[m] !== B[m]) { canJoin = false; break; }
        }
        if (canJoin) {
          const union = Array.from(new Set([...A, ...B])).sort();
          if (union.length === k) {
            const key = union.join('|');
            if (!candidateSet.has(key)) {
              candidateSet.add(key);
              const subs = getCombinations(union, k - 1);
              if (subs.every(s => prevKeySet.has(s.join('|')))) candidates.push(union);
            }
          }
        }
      }
    }

    if (candidates.length === 0) break;

    const candidateCounts = new Map();
    for (let bIdx = 0; bIdx < trainBaskets.length; bIdx++) {
      const w = trainWeights[bIdx] ?? 1;
      const bSet = new Set(trainBaskets[bIdx]);
      for (const cand of candidates) {
        if (cand.every(c => bSet.has(c))) {
          const key = cand.join('|');
          candidateCounts.set(key, (candidateCounts.get(key) || 0) + w);
        }
      }
    }

    const Lk = [];
    const nextPrev = [];
    for (const cand of candidates) {
      const key = cand.join('|');
      const count = candidateCounts.get(key) || 0;
      if (count + 1e-9 >= minSupportCount) {
        const sc = useTimeDecay ? Number(count.toFixed(2)) : count;
        const fi = { items: cand, itemNames: cand.map(id => nameLookup[id] || id), supportCount: sc, support: count / W };
        Lk.push(fi);
        nextPrev.push(cand);
        allFrequentMap.set(key, fi);
      }
    }
    Lk.sort((a, b) => b.supportCount - a.supportCount);
    if (Lk.length > 0) {
      frequentItemsetsByK.push({ k, itemsets: Lk });
      prevFrequent = nextPrev;
      k++;
    } else break;
  }

  const { rules, rejectedNonPositiveLiftCount } = generateRulesFromFrequentItemsets(
    frequentItemsetsByK, allFrequentMap, itemCounts, W, minConfidence, onlyPositiveLift, nameLookup
  );
  const executionTimeMs = Number((nowMs() - t0).toFixed(3));
  if (testBaskets.length > 0) attachTestValidation(rules, testBaskets);
  const testEvaluation = evaluateTopKOnTestBaskets(rules, testBaskets, nameLookup, [1, 3, 5]);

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
    allFrequentItemsets: frequentItemsetsByK.flatMap(g => g.itemsets),
    rules,
    topRecommendations: rules.filter(r => r.lift > 1.0).slice(0, 10),
    testEvaluation,
  };
}

/**
 * Evaluasi Kinerja Rekomendasi pada 20% Data Uji Kronologis (Persamaan II.4 - II.7):
 * Protokol basket-split / next-item evaluation:
 * - Untuk setiap nota uji t dengan >= 2 item:
 *   cari antecedent aturan valid (lift > 1) yang merupakan subset sejati dari t (X ⊂ t).
 *   Kumpulkan rekomendasi consequent (tidak termasuk X), urutkan berdasarkan confidence & lift tertinggi,
 *   ambil Top-K list L_t(K), lalu bandingkan terhadap item aktual sisa R_t = t \ X.
 * - Hitung Hit Rate@K, Precision@K, Recall@K, dan F1-Score@K.
 */
export function evaluateTopKOnTestBaskets(rules, testBaskets, nameLookup = {}, kValues = [1, 3, 5]) {
  const validRules = (rules || []).filter(r => r.lift > 1.0);
  const totalTestBaskets = (testBaskets || []).length;
  const byK = {};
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
  const receiptDetails = [];
  if (totalTestBaskets === 0 || validRules.length === 0) {
    return { totalTestBaskets, triggeredBaskets: 0, byK, receiptDetails };
  }

  const maxK = Math.max(...kValues);
  for (let idx = 0; idx < testBaskets.length; idx++) {
    const basket = Array.from(new Set(testBaskets[idx]));
    if (basket.length < 2) continue;
    const basketSet = new Set(basket);

    // Pilih antecedent aturan valid yang cocok dan merupakan subset sejati dari basket (menyisakan minimal 1 item target R_t)
    const matchingRules = validRules.filter(
      r => r.antecedent.length > 0 && r.antecedent.length < basket.length && r.antecedent.every(a => basketSet.has(a))
    );
    if (matchingRules.length === 0) continue;

    // Pilih himpunan pemicu (query basket X) dari aturan terkuat yang terpicu (confidence lalu lift tertinggi)
    const bestAnchorRule = [...matchingRules].sort((a, b) => (b.confidence - a.confidence) || (b.lift - a.lift))[0];
    const querySet = new Set(bestAnchorRule.antecedent);
    const targetItems = basket.filter(item => !querySet.has(item));
    if (targetItems.length === 0) continue;
    const targetSet = new Set(targetItems);

    // Kumpulkan semua kandidat rekomendasi consequent dari seluruh aturan valid yang antecedent-nya terpenuhi oleh querySet
    const scoreMap = new Map();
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
 * Pengujian Penentuan Parameter (Min. Support 2%-10% x Min. Confidence 30%-70%) pada Server PostgreSQL
 */
export function runParameterTuningSweepServer(
  transactions,
  supportPcts = [2, 3, 5, 8, 10],
  confidencePcts = [30, 50, 70],
  productNameMap = {},
  options = {},
  evalK = 3
) {
  const rows = [];
  for (const supPct of supportPcts) {
    for (const confPct of confidencePcts) {
      const res = runAprioriServer(transactions, supPct / 100, confPct / 100, productNameMap, {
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

class FPNode {
  constructor(item, count, parent) {
    this.item = item;
    this.count = count;
    this.parent = parent;
    this.children = new Map();
    this.nodeLink = null;
  }
}

function buildFPTree(weightedTransactions, minSupportCount) {
  const counts = new Map();
  for (const tx of weightedTransactions) {
    for (const it of tx.items) counts.set(it, (counts.get(it) || 0) + tx.count);
  }
  const headerTable = new Map();
  for (const [item, count] of counts.entries()) {
    if (count + 1e-9 >= minSupportCount) headerTable.set(item, { count, head: null });
  }
  const root = new FPNode(null, 0, null);
  if (headerTable.size === 0) return { root, headerTable };

  const headerTails = new Map();
  for (const tx of weightedTransactions) {
    const filtered = tx.items
      .filter(it => headerTable.has(it))
      .sort((a, b) => (headerTable.get(b).count - headerTable.get(a).count) || a.localeCompare(b));
    let cur = root;
    for (const item of filtered) {
      let child = cur.children.get(item);
      if (child) {
        child.count += tx.count;
      } else {
        child = new FPNode(item, tx.count, cur);
        cur.children.set(item, child);
        const entry = headerTable.get(item);
        if (!entry.head) entry.head = child;
        else headerTails.get(item).nodeLink = child;
        headerTails.set(item, child);
      }
      cur = child;
    }
  }
  return { root, headerTable };
}

function mineFPTree(headerTable, minSupportCount, prefix, maxK, collected) {
  const sortedItems = Array.from(headerTable.entries()).sort((a, b) => (a[1].count - b[1].count) || a[0].localeCompare(b[0]));
  for (const [item, info] of sortedItems) {
    const newPattern = [...prefix, item].sort();
    if (newPattern.length > maxK) continue;
    collected.set(newPattern.join('|'), { items: newPattern, count: info.count });
    if (newPattern.length >= maxK) continue;

    const condPatterns = [];
    let node = info.head;
    while (node) {
      const path = [];
      let parent = node.parent;
      while (parent && parent.item !== null) {
        path.push(parent.item);
        parent = parent.parent;
      }
      if (path.length > 0) condPatterns.push({ items: path, count: node.count });
      node = node.nodeLink;
    }
    if (condPatterns.length > 0) {
      const { headerTable: condHeader } = buildFPTree(condPatterns, minSupportCount);
      if (condHeader.size > 0) mineFPTree(condHeader, minSupportCount, newPattern, maxK, collected);
    }
  }
}

export function runFPGrowthServer(transactions, minSupport = 0.03, minConfidence = 0.3, productNameMap = {}, options = {}) {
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
  const itemCounts = new Map();
  for (let bIdx = 0; bIdx < trainBaskets.length; bIdx++) {
    const w = trainWeights[bIdx] ?? 1;
    for (const item of trainBaskets[bIdx]) itemCounts.set(item, (itemCounts.get(item) || 0) + w);
  }

  const { headerTable } = buildFPTree(weighted, minSupportCount);
  const collected = new Map();
  mineFPTree(headerTable, minSupportCount, [], maxK, collected);

  const byKMap = new Map();
  const allFrequentMap = new Map();
  for (const [key, entry] of collected.entries()) {
    const sc = useTimeDecay ? Number(entry.count.toFixed(2)) : entry.count;
    const fi = { items: entry.items, itemNames: entry.items.map(id => nameLookup[id] || id), supportCount: sc, support: entry.count / W };
    allFrequentMap.set(key, fi);
    const k = entry.items.length;
    if (!byKMap.has(k)) byKMap.set(k, []);
    byKMap.get(k).push(fi);
  }

  const frequentItemsetsByK = Array.from(byKMap.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([k, itemsets]) => ({ k, itemsets: itemsets.sort((a, b) => b.supportCount - a.supportCount) }));

  const { rules, rejectedNonPositiveLiftCount } = generateRulesFromFrequentItemsets(
    frequentItemsetsByK, allFrequentMap, itemCounts, W, minConfidence, onlyPositiveLift, nameLookup
  );
  const executionTimeMs = Number((nowMs() - t0).toFixed(3));
  if (testBaskets.length > 0) attachTestValidation(rules, testBaskets);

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
    allFrequentItemsets: frequentItemsetsByK.flatMap(g => g.itemsets),
    rules,
    topRecommendations: rules.filter(r => r.lift > 1.0).slice(0, 10),
  };
}
