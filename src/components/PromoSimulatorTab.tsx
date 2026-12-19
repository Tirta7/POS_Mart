import React, { useEffect, useMemo, useState } from 'react';
import {
  Users, CheckCircle2, XCircle,
  Briefcase, RefreshCw, Plus, Trash2, ExternalLink
} from 'lucide-react';
import { useInventoryStore } from '../store/useInventoryStore';
import { useSalesStore } from '../store/useSalesStore';

type PromoType = 'BUNDLING' | 'QTY_DISCOUNT' | 'PRICE_TEST';
type BuyerSegment = 'IRT_HEMAT' | 'PEKERJA_PRAKTIS' | 'WARUNG_GROSIR' | 'IMPULSIF';

interface SimulatedBuyer {
  id: number;
  name: string;
  segment: BuyerSegment;
  segmentLabel: string;
  monthlyBudget: number;
  habit: string;
  bought: boolean;
  reason: string;
}

const formatIDR = (n: number) => 'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');

const FIRST_NAMES = [
  'Ibu Siti', 'Ibu Rina', 'Pak Budi', 'Mbak Dewi', 'Mas Andi', 'Ibu Yanti', 'Pak Agus', 'Mbak Putri',
  'Mas Rizky', 'Ibu Sri', 'Pak Hendra', 'Mbak Nisa', 'Mas Fajar', 'Ibu Lestari', 'Pak Wahyu', 'Mbak Ayu',
  'Mas Dimas', 'Ibu Nur', 'Pak Slamet', 'Mbak Fitri', 'Mas Bayu', 'Ibu Wati', 'Pak Bambang', 'Mbak Sari',
  'Mas Arif', 'Ibu Ani', 'Pak Eko', 'Mbak Tari', 'Mas Yoga', 'Ibu Ratna', 'Pak Dedi', 'Mbak Indah',
  'Mas Ilham', 'Ibu Murni', 'Pak Joko', 'Mbak Nia', 'Mas Reza', 'Ibu Tuti', 'Pak Herman', 'Mbak Lina',
  'Mas Bagas', 'Ibu Endang', 'Pak Rudi', 'Mbak Vera', 'Mas Gilang', 'Ibu Kartini', 'Pak Yanto', 'Mbak Mega',
  'Mas Kevin', 'Ibu Sulastri'
];

const SEGMENT_META: Record<BuyerSegment, { label: string; count: number; color: string; bg: string; habit: string }> = {
  IRT_HEMAT: {
    label: 'Ibu Rumah Tangga Hemat',
    count: 35,
    color: '#059669',
    bg: '#ecfdf5',
    habit: 'Bandingkan harga & cari hemat belanja harian',
  },
  PEKERJA_PRAKTIS: {
    label: 'Pekerja & Anak Kos',
    count: 25,
    color: '#2563eb',
    bg: '#eff6ff',
    habit: 'Cari paket cepat, praktis, langsung bayar',
  },
  WARUNG_GROSIR: {
    label: 'Pemilik Warung / Reseller',
    count: 20,
    color: '#7c3aed',
    bg: '#f5f3ff',
    habit: 'Beli jumlah banyak jika selisih margin cukup untuk dijual lagi',
  },
  IMPULSIF: {
    label: 'Pembeli Harian / Impulsif',
    count: 20,
    color: '#d97706',
    bg: '#fffbeb',
    habit: 'Tergoda promo yang terpajang jelas di kasir/rak depan',
  },
};

function seededRandom(seed: number): () => number {
  let s = seed % 2147483647;
  if (s <= 0) s += 2147483646;
  return () => {
    s = (s * 16807) % 2147483647;
    return (s - 1) / 2147483646;
  };
}

export const PromoSimulatorTab: React.FC = () => {
  const { products, fetchProducts } = useInventoryStore();
  const { sales } = useSalesStore();

  const activeProducts = useMemo(
    () => products.filter((p) => p.isActive !== false && Number(p.sellingPrice) > 0),
    [products]
  );

  const [promoType, setPromoType] = useState<PromoType>('BUNDLING');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [discountPct, setDiscountPct] = useState<number>(8);
  const [minQty, setMinQty] = useState<number>(3);
  const [promoName, setPromoName] = useState<string>('Paket Hemat Harian');
  const [simSeed, setSimSeed] = useState<number>(101);
  const [buyerFilter, setBuyerFilter] = useState<'ALL' | 'BOUGHT' | 'REJECTED'>('ALL');
  const [segmentFilter, setSegmentFilter] = useState<BuyerSegment | 'ALL'>('ALL');

  useEffect(() => {
    if (products.length === 0) void fetchProducts();
  }, []);

  // Auto pilih 2 produk pertama saat katalog siap agar bisa langsung tes 1 klik
  useEffect(() => {
    if (selectedIds.length === 0 && activeProducts.length > 0) {
      setSelectedIds(activeProducts.slice(0, Math.min(2, activeProducts.length)).map((p) => p.id));
    }
  }, [activeProducts, selectedIds.length]);

  const selectedProducts = useMemo(
    () => selectedIds.map((id) => activeProducts.find((p) => p.id === id)).filter(Boolean) as typeof activeProducts,
    [selectedIds, activeProducts]
  );

  // Hitung metrik finansial & jalankan simulasi 100 calon pembeli (Founder Skill Engine)
  const simulation = useMemo(() => {
    if (selectedProducts.length === 0) return null;

    const multiplier = promoType === 'QTY_DISCOUNT' ? Math.max(2, minQty) : 1;
    const baseProducts = promoType === 'QTY_DISCOUNT' ? [selectedProducts[0]] : selectedProducts;

    const normalPrice = baseProducts.reduce((s, p) => s + (Number(p.sellingPrice) || 0) * multiplier, 0);
    const totalHpp = baseProducts.reduce((s, p) => s + (Number(p.purchasePrice) || 0) * multiplier, 0);
    const promoPrice = Math.max(0, Math.round(normalPrice * (1 - discountPct / 100)));
    const savingsRp = Math.max(0, normalPrice - promoPrice);
    const profitPerUnit = promoPrice - totalHpp;
    const marginPct = promoPrice > 0 ? (profitPerUnit / promoPrice) * 100 : 0;

    // Cek historis popularitas produk dari transaksi asli toko
    const salesFreqMap = new Map<string, number>();
    sales.forEach((tx) => {
      if (tx.status === 'VOID') return;
      (tx.items || []).forEach((it) => {
        salesFreqMap.set(it.productId, (salesFreqMap.get(it.productId) || 0) + (Number(it.qty) || 1));
      });
    });
    const historicalDemand = baseProducts.reduce((s, p) => s + (salesFreqMap.get(p.id) || 0), 0);
    const popularityBonus = Math.min(0.14, historicalDemand * 0.006);

    const hasDailyNeed = baseProducts.some((p) =>
      /sembako|beras|minyak|mie|telur|gula|minuman|kopi|rokok|sabun/i.test(`${p.category || ''} ${p.name || ''}`)
    );

    const rand = seededRandom(simSeed + Math.round(promoPrice) + discountPct * 31 + baseProducts.length * 17);
    const buyers: SimulatedBuyer[] = [];
    let counter = 1;

    (Object.keys(SEGMENT_META) as BuyerSegment[]).forEach((seg) => {
      const meta = SEGMENT_META[seg];
      for (let i = 0; i < meta.count; i++) {
        const fname = FIRST_NAMES[(counter * 7 + i * 3) % FIRST_NAMES.length];
        const name = `${fname} #${counter}`;
        const r = rand();

        // Hitung probabilitas beli realistis per segmen
        let prob = 0.25 + popularityBonus + (hasDailyNeed ? 0.1 : 0);
        let budget = 25000 + Math.round(rand() * 120000);

        if (seg === 'IRT_HEMAT') {
          budget = 40000 + Math.round(rand() * 160000);
          prob += discountPct >= 10 ? 0.34 : discountPct >= 5 ? 0.18 : -0.12;
          if (promoType === 'BUNDLING' && baseProducts.length >= 2) prob += 0.08;
          if (promoPrice > budget) prob -= 0.35;
        } else if (seg === 'PEKERJA_PRAKTIS') {
          budget = 25000 + Math.round(rand() * 85000);
          prob += promoPrice <= 50000 ? 0.24 : -0.18;
          prob += discountPct >= 5 ? 0.14 : 0.02;
          if (promoType === 'QTY_DISCOUNT' && minQty >= 5) prob -= 0.28;
        } else if (seg === 'WARUNG_GROSIR') {
          budget = 150000 + Math.round(rand() * 850000);
          prob += promoType === 'QTY_DISCOUNT' ? 0.22 : 0.05;
          prob += discountPct >= 8 ? 0.32 : discountPct >= 5 ? 0.12 : -0.25;
        } else {
          // IMPULSIF
          budget = 20000 + Math.round(rand() * 70000);
          prob += savingsRp >= 2000 ? 0.28 : savingsRp >= 1000 ? 0.15 : -0.1;
          if (promoPrice > 75000) prob -= 0.22;
        }

        prob = Math.max(0.05, Math.min(0.92, prob));
        const bought = r < prob;

        // Alasan realistis & spesifik per segmen
        let reason = '';
        if (bought) {
          if (seg === 'IRT_HEMAT') {
            reason = `Hemat ${formatIDR(savingsRp)} (${discountPct}%), cocok untuk stok kebutuhan rumah.`;
          } else if (seg === 'PEKERJA_PRAKTIS') {
            reason = `Harga paket ${formatIDR(promoPrice)} praktis & langsung masuk budget harian.`;
          } else if (seg === 'WARUNG_GROSIR') {
            reason = `Potongan ${discountPct}% cukup menyisakan margin untuk dijual ulang.`;
          } else {
            reason = `Tertarik potongan ${formatIDR(savingsRp)} saat melihat promo di kasir.`;
          }
        } else {
          if (promoPrice > budget) {
            reason = `Total paket ${formatIDR(promoPrice)} di atas budget belanja hari ini (${formatIDR(budget)}).`;
          } else if (discountPct < 5) {
            reason = `Diskon ${discountPct}% terlalu kecil, terasa sama saja dengan harga normal.`;
          } else if (promoType === 'QTY_DISCOUNT' && seg === 'PEKERJA_PRAKTIS') {
            reason = `Minimal beli ${minQty} terlalu banyak untuk kebutuhan pribadi.`;
          } else if (seg === 'WARUNG_GROSIR') {
            reason = `Masih menunggu diskon minimal 8–10% agar menguntungkan untuk kulakan.`;
          } else {
            reason = `Sedang tidak butuh semua item dalam paket promo ini hari ini.`;
          }
        }

        buyers.push({
          id: counter,
          name,
          segment: seg,
          segmentLabel: meta.label,
          monthlyBudget: budget,
          habit: meta.habit,
          bought,
          reason,
        });
        counter += 1;
      }
    });

    const boughtCount = buyers.filter((b) => b.bought).length;
    const projectedRevenue = boughtCount * promoPrice;
    const projectedProfit = boughtCount * profitPerUnit;

    // Vonis Dewan Direksi
    const verdict: 'UNTUNG' | 'WASPADA' | 'RUGI' =
      profitPerUnit <= 0 ? 'RUGI' : boughtCount >= 40 && marginPct >= 8 ? 'UNTUNG' : 'WASPADA';

    const score = Math.max(
      10,
      Math.min(
        99,
        Math.round(
          (profitPerUnit <= 0 ? 15 : 40) +
          Math.min(35, boughtCount * 0.55) +
          Math.min(24, Math.max(0, marginPct) * 1.1)
        )
      )
    );

    const board = [
      {
        director: 'Alex Hormozi (Nilai & Margin)',
        tone: profitPerUnit <= 0 ? '#dc2626' : marginPct < 8 ? '#d97706' : '#059669',
        comment:
          profitPerUnit <= 0
            ? `STOP! Harga promo ${formatIDR(promoPrice)} di bawah/pas HPP modal (${formatIDR(totalHpp)}). Turunkan diskon maksimal ke ${Math.max(1, Math.floor(((normalPrice - totalHpp) / normalPrice) * 100) - 3)}%.`
            : marginPct < 8
              ? `Promo menarik (${boughtCount}/100 beli), tapi margin tipis (${marginPct.toFixed(1)}%). Pastikan promo ini hanya untuk tarik pelanggan agar beli item margin tinggi lainnya.`
              : `Penawaran kuat! Pembeli hemat ${formatIDR(savingsRp)} dan toko tetap untung bersih ${formatIDR(profitPerUnit)}/paket (margin ${marginPct.toFixed(1)}%).`,
      },
      {
        director: 'Peter Thiel (Diferensiasi Toko)',
        tone: '#2563eb',
        comment:
          promoType === 'BUNDLING' && baseProducts.length >= 2
            ? `Bundling ${baseProducts.map((p) => p.name).join(' + ')} membuat harga sulit dibandingkan langsung dengan warung sebelah — strategi anti-perang harga yang cerdas.`
            : `Diskon tunggal mudah ditiru pesaing. Pertimbangkan gabungkan dengan 1 produk komplementer dari tab AI Apriori agar promo jadi eksklusif di toko Anda.`,
      },
      {
        director: 'Steve Jobs (Kesederhanaan Eksekusi)',
        tone: '#7c3aed',
        comment:
          promoPrice % 500 === 0
            ? `Harga promo ${formatIDR(promoPrice)} bulat dan mudah diingat kasir maupun pembeli dalam 3 detik. Siap pasang di banner kasir!`
            : `Bulatkan harga promo dari ${formatIDR(promoPrice)} ke ${formatIDR(Math.floor(promoPrice / 500) * 500)} agar terlihat lebih bersih di mata pembeli dan cepat saat kembalian.`,
      },
    ];

    const segmentSummary = (Object.keys(SEGMENT_META) as BuyerSegment[]).map((seg) => {
      const segBuyers = buyers.filter((b) => b.segment === seg);
      const segBought = segBuyers.filter((b) => b.bought).length;
      return {
        seg,
        ...SEGMENT_META[seg],
        total: segBuyers.length,
        bought: segBought,
        pct: Math.round((segBought / segBuyers.length) * 100),
      };
    });

    return {
      normalPrice,
      totalHpp,
      promoPrice,
      savingsRp,
      profitPerUnit,
      marginPct,
      boughtCount,
      projectedRevenue,
      projectedProfit,
      verdict,
      score,
      board,
      segmentSummary,
      buyers,
    };
  }, [selectedProducts, promoType, discountPct, minQty, sales, simSeed]);

  const filteredBuyers = useMemo(() => {
    if (!simulation) return [];
    return simulation.buyers.filter((b) => {
      if (buyerFilter === 'BOUGHT' && !b.bought) return false;
      if (buyerFilter === 'REJECTED' && b.bought) return false;
      if (segmentFilter !== 'ALL' && b.segment !== segmentFilter) return false;
      return true;
    });
  }, [simulation, buyerFilter, segmentFilter]);

  const toggleProduct = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.length > 1 ? prev.filter((x) => x !== id) : prev;
      if (promoType === 'QTY_DISCOUNT') return [id];
      return prev.length >= 3 ? [...prev.slice(1), id] : [...prev, id];
    });
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: '4px', paddingBottom: '28px' }}>
      {/* HEADER BANNER */}
      <div style={{
        background: 'linear-gradient(135deg, #0f172a 0%, #312e81 100%)',
        borderRadius: '14px', padding: '16px 20px', color: '#fff',
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', flexShrink: 0
      }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '10.5px', fontWeight: 800, background: '#7c3aed', padding: '2px 9px', borderRadius: '999px' }}>
              FOUNDER SKILL ENGINE • SIMULATOR 100 PEMBELI
            </span>
            <span style={{ fontSize: '11px', color: '#c7d2fe' }}>Uji ide promo/bundling dengan HPP asli toko sebelum pasang diskon</span>
          </div>
          <h3 style={{ margin: '6px 0 3px', fontSize: '17px', fontWeight: 900 }}>
            AI Simulator Promo, Dewan Direksi &amp; 100 Calon Pembeli
          </h3>
          <div style={{ fontSize: '12px', color: '#cbd5e1' }}>
            Terkoneksi langsung dengan katalog produk, HPP modal, &amp; riwayat penjualan toko Anda.
          </div>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setSimSeed((s) => s + 17)}
            style={{
              height: '36px', padding: '0 14px', borderRadius: '9px', border: 'none',
              background: '#7c3aed', color: '#fff', fontSize: '12px', fontWeight: 800,
              cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px'
            }}
          >
            <RefreshCw size={14} /> Simulasi Ulang 100 Pembeli
          </button>
          <a
            href="/promo"
            target="_blank"
            rel="noreferrer"
            style={{
              height: '36px', padding: '0 13px', borderRadius: '9px', border: '1px solid #6366f1',
              background: 'rgba(255,255,255,0.1)', color: '#fff', fontSize: '12px', fontWeight: 700,
              textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px'
            }}
          >
            <ExternalLink size={14} /> Buka Landing Page POS Mart
          </a>
        </div>
      </div>

      {/* PANEL KONFIGURASI SKENARIO PROMO */}
      <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px', flexShrink: 0, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(290px, 1fr))', gap: '16px' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#0f172a' }}>1. Pilih Jenis Ide Promo &amp; Diskon</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '6px' }}>
            {([
              { id: 'BUNDLING' as PromoType, label: 'Paket Bundling' },
              { id: 'QTY_DISCOUNT' as PromoType, label: 'Beli Banyak' },
              { id: 'PRICE_TEST' as PromoType, label: 'Uji Diskon 1 Item' },
            ]).map((pt) => (
              <button
                key={pt.id}
                type="button"
                onClick={() => {
                  setPromoType(pt.id);
                  if (pt.id === 'QTY_DISCOUNT' && selectedIds.length > 1) {
                    setSelectedIds([selectedIds[0]]);
                  }
                }}
                style={{
                  padding: '8px 6px', borderRadius: '9px', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer',
                  border: promoType === pt.id ? '2px solid #7c3aed' : '1px solid #cbd5e1',
                  background: promoType === pt.id ? '#f5f3ff' : '#fff',
                  color: promoType === pt.id ? '#6d28d9' : '#475569'
                }}
              >
                {pt.label}
              </button>
            ))}
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: promoType === 'QTY_DISCOUNT' ? '1fr 1fr' : '1fr', gap: '8px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '3px' }}>
                Nama Ide Promo
              </label>
              <input
                type="text"
                value={promoName}
                onChange={(e) => setPromoName(e.target.value)}
                style={{ width: '100%', height: '34px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '12.5px', fontWeight: 700, boxSizing: 'border-box' }}
              />
            </div>
            {promoType === 'QTY_DISCOUNT' && (
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '3px' }}>
                  Minimal Beli (Qty)
                </label>
                <input
                  type="number"
                  min={2}
                  max={24}
                  value={minQty}
                  onChange={(e) => setMinQty(Math.max(2, Number(e.target.value) || 2))}
                  style={{ width: '100%', height: '34px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '12.5px', fontWeight: 800, boxSizing: 'border-box' }}
                />
              </div>
            )}
          </div>

          <div>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '12px', fontWeight: 800, marginBottom: '4px' }}>
              <span>Persentase Diskon Promo</span>
              <span style={{ color: '#dc2626' }}>{discountPct}%</span>
            </div>
            <input
              type="range"
              min={0}
              max={35}
              step={1}
              value={discountPct}
              onChange={(e) => setDiscountPct(Number(e.target.value))}
              style={{ width: '100%', accentColor: '#7c3aed', cursor: 'pointer' }}
            />
          </div>
        </div>

        {/* PILIH PRODUK DARI KATALOG ASLI */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#0f172a' }}>
            2. Pilih Produk dari Katalog Anda ({selectedProducts.length} dipilih{promoType === 'BUNDLING' ? ', maks 3' : ''})
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', maxHeight: '140px', overflowY: 'auto', padding: '2px' }}>
            {activeProducts.length === 0 ? (
              <span style={{ fontSize: '12px', color: '#94a3b8' }}>Belum ada produk aktif di katalog.</span>
            ) : activeProducts.slice(0, 30).map((p) => {
              const active = selectedIds.includes(p.id);
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => toggleProduct(p.id)}
                  style={{
                    padding: '5px 10px', borderRadius: '999px', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer',
                    border: active ? '1.5px solid #7c3aed' : '1px solid #cbd5e1',
                    background: active ? '#f5f3ff' : '#f8fafc',
                    color: active ? '#6d28d9' : '#334155',
                    display: 'inline-flex', alignItems: 'center', gap: '4px'
                  }}
                >
                  {active ? <Trash2 size={11} /> : <Plus size={11} />}
                  <span>{p.name} ({formatIDR(Number(p.sellingPrice) || 0)})</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* HASIL SIMULASI */}
      {simulation && (
        <>
          {/* 4 KARTU VONIS & PROYEKSI FINANSIAL */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '12px', flexShrink: 0 }}>
            <div style={{
              background: simulation.verdict === 'UNTUNG' ? '#ecfdf5' : simulation.verdict === 'WASPADA' ? '#fffbeb' : '#fef2f2',
              border: `1.5px solid ${simulation.verdict === 'UNTUNG' ? '#86efac' : simulation.verdict === 'WASPADA' ? '#fde68a' : '#fecaca'}`,
              borderRadius: '14px', padding: '14px 16px'
            }}>
              <div style={{ fontSize: '11px', fontWeight: 800, color: '#475569' }}>VONIS KELAYAKAN PROMO</div>
              <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', marginTop: '4px' }}>
                <span style={{ fontSize: '22px', fontWeight: 900, color: simulation.verdict === 'UNTUNG' ? '#059669' : simulation.verdict === 'WASPADA' ? '#d97706' : '#dc2626' }}>
                  {simulation.verdict}
                </span>
                <span style={{ fontSize: '12px', fontWeight: 800, color: '#475569' }}>Skor {simulation.score}/100</span>
              </div>
              <div style={{ fontSize: '11px', color: '#64748b', marginTop: '3px' }}>
                Harga Promo: <strong>{formatIDR(simulation.promoPrice)}</strong> (Normal {formatIDR(simulation.normalPrice)})
              </div>
            </div>

            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px 16px' }}>
              <div style={{ fontSize: '11px', fontWeight: 800, color: '#64748b' }}>HASIL 100 CALON PEMBELI</div>
              <div style={{ fontSize: '22px', fontWeight: 900, color: '#2563eb', marginTop: '4px' }}>
                {simulation.boughtCount} / 100 Beli ({simulation.boughtCount}%)
              </div>
              <div style={{ fontSize: '11px', color: '#64748b', marginTop: '3px' }}>
                {100 - simulation.boughtCount} orang pergi/menolak • Hemat {formatIDR(simulation.savingsRp)}
              </div>
            </div>

            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px 16px' }}>
              <div style={{ fontSize: '11px', fontWeight: 800, color: '#64748b' }}>PROYEKSI OMZET (PER 100 PENGUNJUNG)</div>
              <div style={{ fontSize: '21px', fontWeight: 900, color: '#0f172a', marginTop: '4px' }}>
                {formatIDR(simulation.projectedRevenue)}
              </div>
              <div style={{ fontSize: '11px', color: '#64748b', marginTop: '3px' }}>
                HPP Modal Paket: <strong>{formatIDR(simulation.totalHpp)}</strong>
              </div>
            </div>

            <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px 16px' }}>
              <div style={{ fontSize: '11px', fontWeight: 800, color: '#64748b' }}>PROYEKSI LABA BERSIH</div>
              <div style={{ fontSize: '21px', fontWeight: 900, color: simulation.projectedProfit > 0 ? '#059669' : '#dc2626', marginTop: '4px' }}>
                {simulation.projectedProfit >= 0 ? '+' : ''}{formatIDR(simulation.projectedProfit)}
              </div>
              <div style={{ fontSize: '11px', color: '#64748b', marginTop: '3px' }}>
                Laba/paket: <strong>{formatIDR(simulation.profitPerUnit)}</strong> (Margin {simulation.marginPct.toFixed(1)}%)
              </div>
            </div>
          </div>

          {/* PENILAIAN DEWAN DIREKSI (HORMOZI, THIEL, JOBS) */}
          <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '16px', flexShrink: 0 }}>
            <div style={{ fontSize: '13.5px', fontWeight: 900, color: '#0f172a', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
              <Briefcase size={16} color="#7c3aed" /> Penilaian Dewan Direksi AI untuk "{promoName}"
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: '10px' }}>
              {simulation.board.map((b, idx) => (
                <div key={idx} style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderLeft: `4px solid ${b.tone}`, borderRadius: '10px', padding: '11px 13px' }}>
                  <div style={{ fontSize: '12px', fontWeight: 900, color: b.tone, marginBottom: '4px' }}>{b.director}</div>
                  <div style={{ fontSize: '12px', color: '#334155', lineHeight: 1.5 }}>{b.comment}</div>
                </div>
              ))}
            </div>
          </div>

          {/* KONVERSI PER 4 SEGMEN PEMBELI */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: '10px', flexShrink: 0 }}>
            {simulation.segmentSummary.map((seg) => (
              <button
                key={seg.seg}
                type="button"
                onClick={() => setSegmentFilter(segmentFilter === seg.seg ? 'ALL' : seg.seg)}
                style={{
                  textAlign: 'left', background: segmentFilter === seg.seg ? seg.bg : '#fff',
                  border: segmentFilter === seg.seg ? `2px solid ${seg.color}` : '1px solid #e2e8f0',
                  borderRadius: '12px', padding: '12px 14px', cursor: 'pointer'
                }}
              >
                <div style={{ fontSize: '11.5px', fontWeight: 800, color: seg.color }}>{seg.label}</div>
                <div style={{ fontSize: '18px', fontWeight: 900, color: '#0f172a', marginTop: '3px' }}>
                  {seg.bought} / {seg.total} Beli ({seg.pct}%)
                </div>
                <div style={{ height: '6px', background: '#e2e8f0', borderRadius: '999px', overflow: 'hidden', marginTop: '6px' }}>
                  <div style={{ width: `${seg.pct}%`, height: '100%', background: seg.color }} />
                </div>
              </button>
            ))}
          </div>

          {/* TABEL 100 CALON PEMBELI SIMULASI */}
          <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '14px', overflow: 'hidden', flexShrink: 0 }}>
            <div style={{ padding: '12px 16px', borderBottom: '1px solid #f1f5f9', background: '#fafbfc', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
              <div style={{ fontWeight: 900, fontSize: '13px', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Users size={15} color="#2563eb" /> Rincian 100 Calon Pembeli Simulasi ({filteredBuyers.length} tampil)
              </div>
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {([
                  { id: 'ALL' as const, label: 'Semua (100)' },
                  { id: 'BOUGHT' as const, label: `Yang Beli (${simulation.boughtCount})` },
                  { id: 'REJECTED' as const, label: `Yang Menolak (${100 - simulation.boughtCount})` },
                ]).map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setBuyerFilter(f.id)}
                    style={{
                      padding: '5px 10px', borderRadius: '8px', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer',
                      border: buyerFilter === f.id ? 'none' : '1px solid #cbd5e1',
                      background: buyerFilter === f.id ? '#0f172a' : '#fff',
                      color: buyerFilter === f.id ? '#fff' : '#334155'
                    }}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>
            <div style={{ maxHeight: '320px', overflowY: 'auto', overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px', minWidth: '640px' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b', fontSize: '10.5px', textTransform: 'uppercase', position: 'sticky', top: 0 }}>
                    <th style={{ padding: '9px 12px', textAlign: 'left' }}>Calon Pembeli</th>
                    <th style={{ padding: '9px 10px', textAlign: 'left' }}>Segmen</th>
                    <th style={{ padding: '9px 10px', textAlign: 'right' }}>Budget Harian</th>
                    <th style={{ padding: '9px 10px', textAlign: 'center' }}>Keputusan</th>
                    <th style={{ padding: '9px 12px', textAlign: 'left' }}>Alasan Beli / Menolak</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredBuyers.map((b) => (
                    <tr key={b.id} style={{ borderBottom: '1px solid #f1f5f9', background: b.bought ? '#f0fdf4' : '#fff' }}>
                      <td style={{ padding: '8px 12px', fontWeight: 800, color: '#0f172a' }}>{b.name}</td>
                      <td style={{ padding: '8px 10px', color: '#475569', fontWeight: 600 }}>{b.segmentLabel}</td>
                      <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 700, whiteSpace: 'nowrap' }}>{formatIDR(b.monthlyBudget)}</td>
                      <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                        <span style={{
                          display: 'inline-flex', alignItems: 'center', gap: '4px',
                          fontSize: '10px', fontWeight: 800, padding: '2px 8px', borderRadius: '999px',
                          background: b.bought ? '#dcfce7' : '#fee2e2',
                          color: b.bought ? '#15803d' : '#b91c1c'
                        }}>
                          {b.bought ? <><CheckCircle2 size={11} /> BELI</> : <><XCircle size={11} /> TOLAK</>}
                        </span>
                      </td>
                      <td style={{ padding: '8px 12px', color: '#334155' }}>{b.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export default PromoSimulatorTab;
