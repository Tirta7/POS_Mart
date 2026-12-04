import React, { useState, useEffect, useMemo } from 'react';
import {
  X, Plus, Minus, Trash2, Sparkles, Package, Search,
  CheckCircle2, AlertTriangle, Edit2, Save, Eye, EyeOff
} from 'lucide-react';
import type { Product } from '../types';
import {
  type ProductBundle,
  type BundleComponentItem,
  computeBundleMetrics,
  saveBundlesToServer,
} from '../utils/bundles';

export interface BundlePrefillDraft {
  name: string;
  description?: string;
  items: BundleComponentItem[];
  bundlePrice?: number;
  discountPct?: number;
  source?: 'AI_APRIORI' | 'MANUAL';
  aiLift?: number;
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  products: Product[];
  bundles: ProductBundle[];
  onBundlesChanged: (next: ProductBundle[]) => void;
  initialDraft?: BundlePrefillDraft | null;
}

function formatIDR(val: number): string {
  return 'Rp ' + Math.round(val).toLocaleString('id-ID');
}

export const BundleManagerModal: React.FC<Props> = ({
  isOpen,
  onClose,
  products,
  bundles,
  onBundlesChanged,
  initialDraft,
}) => {
  const [editingBundleId, setEditingBundleId] = useState<string | null>(null);
  const [name, setName] = useState<string>('');
  const [description, setDescription] = useState<string>('');
  const [items, setItems] = useState<BundleComponentItem[]>([]);
  const [bundlePriceStr, setBundlePriceStr] = useState<string>('');
  const [source, setSource] = useState<'AI_APRIORI' | 'MANUAL'>('MANUAL');
  const [aiLift, setAiLift] = useState<number | undefined>(undefined);
  const [prodSearch, setProdSearch] = useState<string>('');
  const [prodCategory, setProdCategory] = useState<string>('all');
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const activeProducts = useMemo(
    () => products.filter(p => p.isActive !== false),
    [products]
  );

  // Sync prefill when modal opens
  useEffect(() => {
    if (!isOpen) return;
    if (initialDraft && initialDraft.items.length > 0) {
      setEditingBundleId(null);
      setName(initialDraft.name);
      setDescription(initialDraft.description || '');
      setItems(initialDraft.items);
      setSource(initialDraft.source || 'AI_APRIORI');
      setAiLift(initialDraft.aiLift);
      if (initialDraft.bundlePrice !== undefined) {
        setBundlePriceStr(String(Math.round(initialDraft.bundlePrice)));
      } else {
        const baseMetrics = computeBundleMetrics({ items: initialDraft.items, bundlePrice: 0 }, products);
        const pct = initialDraft.discountPct ?? 10;
        const suggested = Math.max(0, Math.round(baseMetrics.normalPrice * (1 - pct / 100)));
        setBundlePriceStr(String(suggested));
      }
    } else {
      resetForm();
    }
  }, [isOpen, initialDraft]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const resetForm = () => {
    setEditingBundleId(null);
    setName('');
    setDescription('');
    setItems([]);
    setBundlePriceStr('');
    setSource('MANUAL');
    setAiLift(undefined);
    setProdSearch('');
    setProdCategory('all');
  };

  const liveMetrics = useMemo(() => {
    const rawPrice = Number(bundlePriceStr.replace(/\D/g, '')) || 0;
    return computeBundleMetrics({ items, bundlePrice: rawPrice }, products);
  }, [items, bundlePriceStr, products]);

  const applyDiscountPct = (pct: number) => {
    if (liveMetrics.normalPrice <= 0) return;
    const target = Math.max(0, Math.round(liveMetrics.normalPrice * (1 - pct / 100)));
    setBundlePriceStr(String(target));
  };

  const handleAddComponent = (p: Product) => {
    setItems(prev => {
      const existing = prev.find(i => i.productId === p.id);
      if (existing) {
        return prev.map(i => i.productId === p.id ? { ...i, qty: i.qty + 1 } : i);
      }
      const next = [...prev, { productId: p.id, productName: p.name, qty: 1 }];
      const m = computeBundleMetrics({ items: next, bundlePrice: 0 }, products);
      if (!bundlePriceStr || prev.length === 0) {
        setBundlePriceStr(String(Math.round(m.normalPrice * 0.9)));
      } else {
        const curPrice = Number(bundlePriceStr.replace(/\D/g, '')) || 0;
        const unitP = Number(p.sellingPrice || p.variants?.[0]?.sellingPrice) || 0;
        setBundlePriceStr(String(curPrice + Math.round(unitP * 0.9)));
      }
      return next;
    });
  };

  const handleQtyChange = (productId: string, delta: number) => {
    setItems(prev =>
      prev
        .map(i => (i.productId === productId ? { ...i, qty: Math.max(0, i.qty + delta) } : i))
        .filter(i => i.qty > 0)
    );
  };

  const handleSaveBundle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      alert('Masukkan nama paket bundle terlebih dahulu.');
      return;
    }
    if (items.length < 2) {
      alert('Paket bundle minimal harus terdiri dari 2 produk komponen.');
      return;
    }
    const priceNum = Math.round(Number(bundlePriceStr.replace(/\D/g, '')) || 0);
    if (priceNum <= 0) {
      alert('Masukkan harga jual paket bundle yang valid.');
      return;
    }
    if (!liveMetrics.isProfitable && !window.confirm(`Peringatan: Harga paket (${formatIDR(priceNum)}) lebih rendah dari Modal HPP (${formatIDR(liveMetrics.totalCost)}). Tetap simpan?`)) {
      return;
    }

    setIsSaving(true);
    const now = new Date().toISOString();
    let nextBundles: ProductBundle[];

    if (editingBundleId) {
      nextBundles = bundles.map(b =>
        b.id === editingBundleId
          ? {
              ...b,
              name: name.trim(),
              description: description.trim() || undefined,
              items,
              bundlePrice: priceNum,
              normalPrice: liveMetrics.normalPrice,
              discountPct: liveMetrics.discountPct,
              source,
              aiLift,
              updatedAt: now,
            }
          : b
      );
    } else {
      const created: ProductBundle = {
        id: 'BND-' + Date.now().toString(36).toUpperCase(),
        name: name.trim(),
        description: description.trim() || undefined,
        items,
        bundlePrice: priceNum,
        normalPrice: liveMetrics.normalPrice,
        discountPct: liveMetrics.discountPct,
        isActive: true,
        source,
        aiLift,
        createdAt: now,
        updatedAt: now,
      };
      nextBundles = [created, ...bundles];
    }

    const res = await saveBundlesToServer(nextBundles);
    onBundlesChanged(res.bundles);
    setIsSaving(false);
    setToastMsg(
      res.syncedFromServer
        ? 'Paket Bundle tersimpan ke PostgreSQL & aktif real-time di semua Kasir!'
        : 'Paket Bundle tersimpan lokal (mode offline).'
    );
    setTimeout(() => setToastMsg(null), 3500);
    resetForm();
  };

  const handleToggleBundleActive = async (bundleId: string) => {
    const next = bundles.map(b =>
      b.id === bundleId ? { ...b, isActive: !b.isActive, updatedAt: new Date().toISOString() } : b
    );
    const res = await saveBundlesToServer(next);
    onBundlesChanged(res.bundles);
  };

  const handleDeleteBundle = async (bundle: ProductBundle) => {
    if (!window.confirm(`Hapus paket "${bundle.name}"?`)) return;
    const next = bundles.filter(b => b.id !== bundle.id);
    const res = await saveBundlesToServer(next);
    onBundlesChanged(res.bundles);
    if (editingBundleId === bundle.id) resetForm();
  };

  const startEditBundle = (b: ProductBundle) => {
    setEditingBundleId(b.id);
    setName(b.name);
    setDescription(b.description || '');
    setItems(b.items);
    setBundlePriceStr(String(b.bundlePrice));
    setSource(b.source || 'MANUAL');
    setAiLift(b.aiLift);
  };

  if (!isOpen) return null;

  const catalogCategories = Array.from(
    new Set(activeProducts.map(p => p.category).filter(Boolean))
  ).sort();

  const q = prodSearch.trim().toLowerCase();
  const filteredCatalog = activeProducts.filter(p => {
    if (prodCategory !== 'all' && p.category !== prodCategory) return false;
    if (!q) return true;
    return (
      p.name.toLowerCase().includes(q) ||
      (p.sku || '').toLowerCase().includes(q) ||
      (p.barcode || '').toLowerCase().includes(q)
    );
  });

  const getStock = (p: Product): number =>
    p.variants && p.variants.length > 0
      ? p.variants.reduce((s, v) => s + Math.max(0, (Number(v.stock) || 0) - (Number(v.reserved) || 0)), 0)
      : Math.max(0, (Number(p.stock) || 0) - (Number(p.reserved) || 0));

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, backgroundColor: 'rgba(15, 23, 42, 0.65)',
        backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 9999, padding: '14px'
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          background: '#ffffff', borderRadius: '18px', width: '100%', maxWidth: '940px',
          maxHeight: '92vh', display: 'flex', flexDirection: 'column', overflow: 'hidden',
          boxShadow: '0 24px 60px rgba(0,0,0,0.28)', border: '1px solid #e2e8f0'
        }}
      >
        {/* Header */}
        <div style={{
          background: 'linear-gradient(135deg, #0f172a 0%, #312e81 100%)',
          color: '#ffffff', padding: '14px 20px',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{ width: '34px', height: '34px', borderRadius: '10px', background: 'rgba(255,255,255,0.14)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Package size={18} color="#fbbf24" />
            </div>
            <div>
              <div style={{ fontSize: '15px', fontWeight: 800 }}>
                Manajemen Paket Bundle Promo ({bundles.filter(b => b.isActive).length} Aktif)
              </div>
              <div style={{ fontSize: '11.5px', color: '#cbd5e1' }}>
                Buat paket hemat resmi dari saran AI Apriori maupun manual — stok komponen &amp; profit HPP otomatis terhubung ke Kasir
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'rgba(255,255,255,0.12)', border: 'none', borderRadius: '8px', color: '#ffffff', width: '32px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '18px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {toastMsg && (
            <div style={{
              background: '#f0fdf4', border: '1px solid #86efac', color: '#166534',
              padding: '9px 14px', borderRadius: '10px', fontSize: '12px', fontWeight: 700,
              display: 'flex', alignItems: 'center', gap: '8px'
            }}>
              <CheckCircle2 size={16} color="#16a34a" />
              <span>{toastMsg}</span>
            </div>
          )}

          {/* Dual Columns: Form Builder + Active Bundles */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '16px', alignItems: 'start' }}>
            {/* LEFT: Builder Form */}
            <form
              onSubmit={handleSaveBundle}
              style={{
                background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '14px',
                padding: '15px', display: 'flex', flexDirection: 'column', gap: '12px'
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Sparkles size={15} color="#7c3aed" />
                  {editingBundleId ? 'Edit Paket Bundle' : 'Buat Paket Bundle Baru'}
                </span>
                {source === 'AI_APRIORI' && (
                  <span style={{ fontSize: '10px', fontWeight: 800, background: '#f3e8ff', color: '#6d28d9', padding: '2px 8px', borderRadius: '999px' }}>
                    Saran AI{aiLift ? ` • Lift ${aiLift.toFixed(2)}x` : ''}
                  </span>
                )}
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 700, color: '#475569', marginBottom: '4px' }}>
                  Nama Paket Bundle *
                </label>
                <input
                  type="text"
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder="Contoh: Paket Sarapan Hemat / Paket Starter"
                  style={{
                    width: '100%', padding: '8px 11px', borderRadius: '8px',
                    border: '1px solid #cbd5e1', fontSize: '12.5px', fontWeight: 600, background: '#ffffff'
                  }}
                />
              </div>

              {/* Product Selector (List View + Filter Kategori, nyaman untuk ratusan item) */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '5px' }}>
                  <span style={{ fontSize: '11px', fontWeight: 700, color: '#475569' }}>
                    Pilih Produk Komponen ({items.length} terpilih)
                  </span>
                  <span style={{ fontSize: '10.5px', color: '#94a3b8', fontWeight: 600 }}>
                    {filteredCatalog.length} dari {activeProducts.length} produk
                  </span>
                </div>

                <div style={{ position: 'relative', marginBottom: '6px' }}>
                  <Search size={13} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                  <input
                    type="text"
                    value={prodSearch}
                    onChange={e => setProdSearch(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        if (filteredCatalog.length > 0) {
                          handleAddComponent(filteredCatalog[0]);
                          setProdSearch('');
                        }
                      }
                    }}
                    placeholder="Cari nama / SKU / barcode, tekan Enter untuk tambah..."
                    style={{
                      width: '100%', padding: '7px 30px 7px 28px', borderRadius: '8px',
                      border: '1px solid #cbd5e1', fontSize: '12px', background: '#ffffff'
                    }}
                  />
                  {prodSearch && (
                    <button
                      type="button"
                      onClick={() => setProdSearch('')}
                      style={{ position: 'absolute', right: '6px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: '2px', display: 'flex' }}
                    >
                      <X size={13} />
                    </button>
                  )}
                </div>

                {catalogCategories.length > 1 && (
                  <div style={{ display: 'flex', gap: '4px', overflowX: 'auto', paddingBottom: '5px', marginBottom: '2px' }}>
                    {['all', ...catalogCategories].map(cat => {
                      const active = prodCategory === cat;
                      return (
                        <button
                          key={cat}
                          type="button"
                          onClick={() => setProdCategory(cat)}
                          style={{
                            flexShrink: 0, border: '1px solid', borderColor: active ? '#7c3aed' : '#e2e8f0',
                            background: active ? '#7c3aed' : '#ffffff', color: active ? '#ffffff' : '#475569',
                            fontSize: '10.5px', fontWeight: 700, padding: '3px 9px', borderRadius: '999px', cursor: 'pointer'
                          }}
                        >
                          {cat === 'all' ? 'Semua' : cat}
                        </button>
                      );
                    })}
                  </div>
                )}

                <div style={{
                  maxHeight: '230px', overflowY: 'auto', background: '#ffffff',
                  border: '1px solid #e2e8f0', borderRadius: '9px'
                }}>
                  {filteredCatalog.length === 0 ? (
                    <div style={{ padding: '20px', textAlign: 'center', fontSize: '11.5px', color: '#94a3b8' }}>
                      Produk tidak ditemukan.
                    </div>
                  ) : (
                    filteredCatalog.map((p, idx) => {
                      const price = Number(p.sellingPrice || p.variants?.[0]?.sellingPrice) || 0;
                      const stock = getStock(p);
                      const inBundle = items.find(i => i.productId === p.id);
                      return (
                        <div
                          key={p.id}
                          onClick={() => handleAddComponent(p)}
                          style={{
                            display: 'flex', alignItems: 'center', gap: '8px',
                            padding: '7px 10px', cursor: 'pointer',
                            borderBottom: idx < filteredCatalog.length - 1 ? '1px solid #f1f5f9' : 'none',
                            background: inBundle ? '#faf5ff' : '#ffffff',
                            transition: 'background 0.12s'
                          }}
                          onMouseEnter={e => { if (!inBundle) e.currentTarget.style.background = '#f8fafc'; }}
                          onMouseLeave={e => { e.currentTarget.style.background = inBundle ? '#faf5ff' : '#ffffff'; }}
                        >
                          <div style={{
                            width: '20px', height: '20px', borderRadius: '6px', flexShrink: 0,
                            border: '1.5px solid', borderColor: inBundle ? '#7c3aed' : '#cbd5e1',
                            background: inBundle ? '#7c3aed' : '#ffffff',
                            display: 'flex', alignItems: 'center', justifyContent: 'center',
                            color: '#ffffff', fontSize: '10px', fontWeight: 800
                          }}>
                            {inBundle ? inBundle.qty : ''}
                          </div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{
                              fontSize: '12px', fontWeight: 700, color: inBundle ? '#5b21b6' : '#0f172a',
                              whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis'
                            }}>
                              {p.name}
                            </div>
                            <div style={{ fontSize: '10px', color: '#94a3b8', display: 'flex', gap: '6px' }}>
                              {p.category && <span>{p.category}</span>}
                              <span style={{ color: stock <= 0 ? '#dc2626' : '#16a34a', fontWeight: 700 }}>
                                Stok {stock} {p.unit || 'Pcs'}
                              </span>
                            </div>
                          </div>
                          <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#0f172a', flexShrink: 0 }}>
                            {formatIDR(price)}
                          </div>
                          <Plus size={14} color={inBundle ? '#7c3aed' : '#94a3b8'} style={{ flexShrink: 0 }} />
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Selected Component Rows */}
              {items.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '5px' }}>
                  {items.map(it => (
                    <div key={it.productId} style={{
                      display: 'flex', justifyContent: 'space-between', alignItems: 'center',
                      background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '8px',
                      padding: '6px 10px', fontSize: '12px'
                    }}>
                      <span style={{ fontWeight: 700, color: '#0f172a', flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', paddingRight: '8px' }}>
                        {it.productName}
                      </span>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                        <button type="button" onClick={() => handleQtyChange(it.productId, -1)} style={{ width: '22px', height: '22px', borderRadius: '5px', border: '1px solid #cbd5e1', background: '#f8fafc', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          <Minus size={11} />
                        </button>
                        <span style={{ fontWeight: 800, minWidth: '18px', textAlign: 'center' }}>{it.qty}</span>
                        <button type="button" onClick={() => handleQtyChange(it.productId, 1)} style={{ width: '22px', height: '22px', borderRadius: '5px', border: '1px solid #cbd5e1', background: '#f8fafc', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          <Plus size={11} />
                        </button>
                        <button type="button" title="Hapus dari paket" onClick={() => handleQtyChange(it.productId, -it.qty)} style={{ width: '22px', height: '22px', borderRadius: '5px', border: '1px solid #fecaca', background: '#fef2f2', color: '#dc2626', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', marginLeft: '2px' }}>
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* Pricing & Guardrail Anti-Rugi */}
              <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '11px', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                  <label style={{ fontSize: '11.5px', fontWeight: 800, color: '#0f172a' }}>Harga Jual Paket (Rp):</label>
                  <div style={{ display: 'flex', gap: '4px' }}>
                    {[5, 10, 15].map(pct => (
                      <button
                        key={pct}
                        type="button"
                        onClick={() => applyDiscountPct(pct)}
                        style={{
                          border: '1px solid #ddd6fe', background: '#faf5ff', color: '#6d28d9',
                          fontSize: '10.5px', fontWeight: 800, padding: '2px 7px', borderRadius: '5px', cursor: 'pointer'
                        }}
                      >
                        -{pct}%
                      </button>
                    ))}
                  </div>
                </div>

                <input
                  type="text"
                  value={bundlePriceStr}
                  onChange={e => setBundlePriceStr(e.target.value.replace(/\D/g, ''))}
                  placeholder="Masukkan harga paket (angka)"
                  style={{
                    width: '100%', padding: '8px 11px', borderRadius: '8px',
                    border: '1.5px solid #c4b5fd', fontSize: '14px', fontWeight: 900, color: '#6d28d9'
                  }}
                />

                {items.length > 0 && (
                  <div style={{ fontSize: '11px', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', color: '#475569', background: '#f8fafc', padding: '8px', borderRadius: '8px' }}>
                    <div>Normal: <b style={{ color: '#0f172a' }}>{formatIDR(liveMetrics.normalPrice)}</b></div>
                    <div>Modal HPP: <b style={{ color: '#0f172a' }}>{formatIDR(liveMetrics.totalCost)}</b></div>
                    <div>Hemat Pembeli: <b style={{ color: '#0284c7' }}>{formatIDR(liveMetrics.savingsAmount)} ({liveMetrics.discountPct}%)</b></div>
                    <div>
                      Laba Bersih:{' '}
                      <b style={{ color: liveMetrics.isProfitable ? '#15803d' : '#dc2626' }}>
                        {liveMetrics.netProfit >= 0 ? '+' : ''}{formatIDR(liveMetrics.netProfit)} ({liveMetrics.marginPct}%)
                      </b>
                    </div>
                  </div>
                )}

                {items.length > 0 && !liveMetrics.isProfitable && (
                  <div style={{
                    background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c',
                    padding: '7px 10px', borderRadius: '8px', fontSize: '11px', fontWeight: 700,
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px'
                  }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                      <AlertTriangle size={14} /> Harga di bawah Modal HPP! Max diskon aman: {liveMetrics.maxSafeDiscountPct}%
                    </span>
                    {liveMetrics.maxSafeDiscountPct > 0 && (
                      <button
                        type="button"
                        onClick={() => applyDiscountPct(Math.max(1, liveMetrics.maxSafeDiscountPct - 2))}
                        style={{ background: '#dc2626', color: '#ffffff', border: 'none', borderRadius: '5px', padding: '3px 7px', fontSize: '10px', fontWeight: 800, cursor: 'pointer', whiteSpace: 'nowrap' }}
                      >
                        Sesuaikan Aman
                      </button>
                    )}
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                {editingBundleId && (
                  <button
                    type="button"
                    onClick={resetForm}
                    style={{
                      background: '#ffffff', color: '#475569', border: '1px solid #cbd5e1',
                      padding: '8px 12px', borderRadius: '8px', fontSize: '12px', fontWeight: 700, cursor: 'pointer'
                    }}
                  >
                    Batal Edit
                  </button>
                )}
                <button
                  type="submit"
                  disabled={isSaving || items.length < 2}
                  style={{
                    background: '#7c3aed', color: '#ffffff', border: 'none',
                    padding: '9px 16px', borderRadius: '9px', fontSize: '12.5px', fontWeight: 800,
                    cursor: isSaving || items.length < 2 ? 'not-allowed' : 'pointer',
                    opacity: items.length < 2 ? 0.55 : 1,
                    display: 'inline-flex', alignItems: 'center', gap: '6px'
                  }}
                >
                  <Save size={14} />
                  <span>{isSaving ? 'Menyimpan...' : editingBundleId ? 'Simpan Perubahan' : 'Aktifkan Paket ke Kasir'}</span>
                </button>
              </div>
            </form>

            {/* RIGHT: Saved Bundles List */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a' }}>
                  Daftar Paket Bundle Resmi ({bundles.length})
                </span>
                <span style={{ fontSize: '11px', color: '#64748b' }}>Otomatis sinkron ke POS</span>
              </div>

              {bundles.length === 0 ? (
                <div style={{
                  background: '#f8fafc', border: '1px dashed #cbd5e1', borderRadius: '14px',
                  padding: '38px 18px', textAlign: 'center', color: '#64748b', fontSize: '12px'
                }}>
                  Belum ada paket bundle tersimpan. Buat paket baru di sebelah kiri atau klik tombol <b>Jadikan Paket</b> pada saran AI Apriori!
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '9px', maxHeight: '460px', overflowY: 'auto', paddingRight: '2px' }}>
                  {bundles.map(b => {
                    const m = computeBundleMetrics(b, products);
                    return (
                      <div key={b.id} style={{
                        background: b.isActive ? '#ffffff' : '#f8fafc',
                        border: '1px solid', borderColor: b.isActive ? '#ddd6fe' : '#e2e8f0',
                        borderRadius: '12px', padding: '12px', opacity: b.isActive ? 1 : 0.72,
                        display: 'flex', flexDirection: 'column', gap: '7px'
                      }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                          <div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                              <span style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a' }}>{b.name}</span>
                              {b.source === 'AI_APRIORI' && (
                                <span style={{ fontSize: '9.5px', fontWeight: 800, background: '#f3e8ff', color: '#6d28d9', padding: '1px 6px', borderRadius: '999px' }}>
                                  AI{b.aiLift ? ` ${b.aiLift.toFixed(2)}x` : ''}
                                </span>
                              )}
                              <span style={{
                                fontSize: '9.5px', fontWeight: 800, padding: '1px 6px', borderRadius: '999px',
                                background: m.availableStock > 0 ? '#dcfce7' : '#fee2e2',
                                color: m.availableStock > 0 ? '#166534' : '#b91c1c'
                              }}>
                                Stok: {m.availableStock} Paket
                              </span>
                            </div>
                          </div>

                          <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexShrink: 0 }}>
                            <button
                              type="button"
                              title={b.isActive ? 'Nonaktifkan sementara' : 'Aktifkan paket'}
                              onClick={() => handleToggleBundleActive(b.id)}
                              style={{
                                border: '1px solid #cbd5e1', background: b.isActive ? '#ecfdf5' : '#f1f5f9',
                                color: b.isActive ? '#047857' : '#64748b', borderRadius: '6px', padding: '4px 7px',
                                fontSize: '10.5px', fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '3px'
                              }}
                            >
                              {b.isActive ? <Eye size={12} /> : <EyeOff size={12} />}
                              <span>{b.isActive ? 'Aktif' : 'Nonaktif'}</span>
                            </button>
                            <button
                              type="button"
                              title="Edit paket"
                              onClick={() => startEditBundle(b)}
                              style={{ border: '1px solid #cbd5e1', background: '#ffffff', color: '#334155', borderRadius: '6px', padding: '4px 6px', cursor: 'pointer' }}
                            >
                              <Edit2 size={12} />
                            </button>
                            <button
                              type="button"
                              title="Hapus paket"
                              onClick={() => handleDeleteBundle(b)}
                              style={{ border: '1px solid #fecaca', background: '#fef2f2', color: '#dc2626', borderRadius: '6px', padding: '4px 6px', cursor: 'pointer' }}
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>

                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                          {b.items.map(it => (
                            <span key={it.productId} style={{
                              fontSize: '10.5px', fontWeight: 600, background: '#f1f5f9', color: '#334155',
                              padding: '2px 7px', borderRadius: '5px'
                            }}>
                              {it.qty}× {it.productName}
                            </span>
                          ))}
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '11.5px', paddingTop: '4px', borderTop: '1px dashed #e2e8f0' }}>
                          <div>
                            <span style={{ color: '#94a3b8', textDecoration: 'line-through', marginRight: '6px' }}>{formatIDR(m.normalPrice)}</span>
                            <b style={{ color: '#7c3aed', fontSize: '13px' }}>{formatIDR(m.bundlePrice)}</b>
                            <span style={{ color: '#0284c7', fontSize: '10.5px', fontWeight: 700, marginLeft: '6px' }}>(-{m.discountPct}%)</span>
                          </div>
                          {m.totalCost > 0 && (
                            <span style={{ fontWeight: 800, color: m.isProfitable ? '#15803d' : '#dc2626' }}>
                              Laba: {m.netProfit >= 0 ? '+' : ''}{formatIDR(m.netProfit)}
                            </span>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
