import React, { useEffect, useMemo, useState } from 'react';
import { X, TrendingUp, TrendingDown, Search, CheckCircle2, AlertTriangle, RefreshCw, Layers } from 'lucide-react';
import type { Product } from '../types';

interface BulkPriceUpdateModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: Product[];
  categories: string[];
  initialCategory?: string;
  onSuccess: (updatedCount: number, updatedIds: string[]) => Promise<void> | void;
}

type Direction = 'up' | 'down';
type AdjustMode = 'amount' | 'percent';
type RoundStep = 1 | 100 | 500 | 1000;
type RoundDir = 'ceil' | 'round';

interface PricePreviewRow {
  product: Product;
  oldPurchase: number;
  newPurchase: number;
  oldBoxPurchase: number;
  newBoxPurchase: number;
  oldSelling: number;
  newSelling: number;
  oldWholesale: number;
  newWholesale: number;
  oldBox: number;
  newBox: number;
  oldMid: number;
  newMid: number;
  updatedVariants: Array<{
    id: string;
    purchasePrice?: number;
    sellingPrice?: number;
    wholesalePrice?: number;
  }>;
  changed: boolean;
  isBelowCost: boolean;
  newMarginPct: number;
}

const formatIDR = (val: number) =>
  `Rp ${Math.round(val || 0).toLocaleString('id-ID')}`;

function applyAdjustment(
  baseValue: number,
  direction: Direction,
  mode: AdjustMode,
  rawInput: number,
  roundStep: RoundStep,
  roundDir: RoundDir,
  multiplier: number = 1
): number {
  if (baseValue <= 0 || rawInput <= 0) return baseValue;
  const sign = direction === 'up' ? 1 : -1;
  let next = baseValue;
  if (mode === 'amount') {
    next = baseValue + sign * rawInput * multiplier;
  } else {
    next = baseValue * (1 + (sign * rawInput) / 100);
  }
  if (next < 0) next = 0;
  if (roundStep > 1 && next > 0) {
    next = roundDir === 'ceil'
      ? Math.ceil(next / roundStep) * roundStep
      : Math.round(next / roundStep) * roundStep;
  } else {
    next = Math.round(next);
  }
  return Math.max(0, next);
}

export const BulkPriceUpdateModal: React.FC<BulkPriceUpdateModalProps> = ({
  isOpen,
  onClose,
  products,
  categories,
  initialCategory = 'Semua',
  onSuccess,
}) => {
  const [selectedCategory, setSelectedCategory] = useState<string>('Semua');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());

  const [direction, setDirection] = useState<Direction>('up');
  const [mode, setMode] = useState<AdjustMode>('amount');
  const [valueInput, setValueInput] = useState<string>('500');
  const [roundStep, setRoundStep] = useState<RoundStep>(100);
  const [roundDir, setRoundDir] = useState<RoundDir>('ceil');

  const [applySelling, setApplySelling] = useState<boolean>(true);
  const [applyWholesale, setApplyWholesale] = useState<boolean>(true);
  const [applyBox, setApplyBox] = useState<boolean>(true);
  const [scaleBoxByCapacity, setScaleBoxByCapacity] = useState<boolean>(true);
  const [applyMid, setApplyMid] = useState<boolean>(true);
  const [applyPurchase, setApplyPurchase] = useState<boolean>(false);
  const [applyVariants, setApplyVariants] = useState<boolean>(true);

  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [confirmStep, setConfirmStep] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');

  // Active products only (ignore archived/inactive)
  const activeProducts = useMemo(
    () => products.filter(p => p.isActive !== false),
    [products]
  );

  // Filtered list by category & search
  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return activeProducts.filter(p => {
      if (selectedCategory !== 'Semua' && p.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.sku || '').toLowerCase().includes(q) ||
        (p.barcode || '').toLowerCase().includes(q) ||
        (p.boxBarcode || '').toLowerCase().includes(q)
      );
    });
  }, [activeProducts, selectedCategory, searchQuery]);

  // Reset & pre-select matching category whenever modal opens
  useEffect(() => {
    if (!isOpen) return;
    const initCat = initialCategory && initialCategory !== 'ALL' ? initialCategory : 'Semua';
    setSelectedCategory(initCat);
    setSearchQuery('');
    setErrorMsg('');
    setIsSaving(false);
    setConfirmStep(false);

    const matching = activeProducts.filter(p => initCat === 'Semua' || p.category === initCat);
    setSelectedIds(new Set(matching.map(p => p.id)));
  }, [isOpen, initialCategory]);

  // Esc key to close
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isSaving) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, isSaving, onClose]);

  const numericValue = useMemo(() => {
    const cleaned = valueInput.replace(/,/g, '.').replace(/[^0-9.]/g, '');
    const parsed = parseFloat(cleaned);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }, [valueInput]);

  // Compute exact preview for every filtered product
  const previewRows: PricePreviewRow[] = useMemo(() => {
    const effectiveRound: RoundStep = mode === 'percent' ? roundStep : 1;
    return filteredProducts.map((p) => {
      const boxCap = Math.max(1, Number(p.boxCapacity) || 1);
      const midCap = Math.max(1, Number(p.midCapacity) || 1);

      const oldPurchase = Number(p.purchasePrice) || 0;
      const oldBoxPurchase = Number(p.boxPurchasePrice) || (boxCap > 1 ? Math.round(oldPurchase * boxCap) : 0);
      const oldSelling = Number(p.sellingPrice) || 0;
      const oldWholesale = Number(p.wholesalePrice) || 0;
      const oldBox = Number(p.boxPrice) || 0;
      const oldMid = Number(p.midPrice) || 0;

      const newPurchase = applyPurchase && oldPurchase > 0
        ? applyAdjustment(oldPurchase, direction, mode, numericValue, effectiveRound, roundDir, 1)
        : oldPurchase;

      const newBoxPurchase = applyPurchase && oldBoxPurchase > 0
        ? (boxCap > 1
            ? Math.round(newPurchase * boxCap)
            : applyAdjustment(oldBoxPurchase, direction, mode, numericValue, effectiveRound, roundDir, 1))
        : oldBoxPurchase;

      const newSelling = applySelling && oldSelling > 0
        ? applyAdjustment(oldSelling, direction, mode, numericValue, effectiveRound, roundDir, 1)
        : oldSelling;

      const newWholesale = applyWholesale && oldWholesale > 0
        ? applyAdjustment(oldWholesale, direction, mode, numericValue, effectiveRound, roundDir, 1)
        : oldWholesale;

      const boxMult = mode === 'amount' && scaleBoxByCapacity ? boxCap : 1;
      const newBox = applyBox && oldBox > 0
        ? applyAdjustment(oldBox, direction, mode, numericValue, effectiveRound, roundDir, boxMult)
        : oldBox;

      const midMult = mode === 'amount' && scaleBoxByCapacity ? midCap : 1;
      const newMid = applyMid && oldMid > 0
        ? applyAdjustment(oldMid, direction, mode, numericValue, effectiveRound, roundDir, midMult)
        : oldMid;

      const updatedVariants: PricePreviewRow['updatedVariants'] = [];
      if (applyVariants && Array.isArray(p.variants) && p.variants.length > 0) {
        for (const v of p.variants) {
          const vOldS = Number(v.sellingPrice) || 0;
          const vOldW = Number(v.wholesalePrice) || 0;
          const vOldP = Number(v.purchasePrice) || 0;
          const vNewS = applySelling && vOldS > 0 ? applyAdjustment(vOldS, direction, mode, numericValue, effectiveRound, roundDir, 1) : undefined;
          const vNewW = applyWholesale && vOldW > 0 ? applyAdjustment(vOldW, direction, mode, numericValue, effectiveRound, roundDir, 1) : undefined;
          const vNewP = applyPurchase && vOldP > 0 ? applyAdjustment(vOldP, direction, mode, numericValue, effectiveRound, roundDir, 1) : undefined;
          if (
            (vNewS !== undefined && vNewS !== vOldS) ||
            (vNewW !== undefined && vNewW !== vOldW) ||
            (vNewP !== undefined && vNewP !== vOldP)
          ) {
            updatedVariants.push({
              id: v.id,
              ...(vNewS !== undefined ? { sellingPrice: vNewS } : {}),
              ...(vNewW !== undefined ? { wholesalePrice: vNewW } : {}),
              ...(vNewP !== undefined ? { purchasePrice: vNewP } : {}),
            });
          }
        }
      }

      const changed =
        newSelling !== oldSelling ||
        newWholesale !== oldWholesale ||
        newBox !== oldBox ||
        newMid !== oldMid ||
        newPurchase !== oldPurchase ||
        newBoxPurchase !== oldBoxPurchase ||
        updatedVariants.length > 0;

      const isBelowCost = newPurchase > 0 && newSelling > 0 && newSelling < newPurchase;
      const newMarginPct = newPurchase > 0 && newSelling > 0
        ? ((newSelling - newPurchase) / newPurchase) * 100
        : 0;

      return {
        product: p,
        oldPurchase,
        newPurchase,
        oldBoxPurchase,
        newBoxPurchase,
        oldSelling,
        newSelling,
        oldWholesale,
        newWholesale,
        oldBox,
        newBox,
        oldMid,
        newMid,
        updatedVariants,
        changed,
        isBelowCost,
        newMarginPct,
      };
    });
  }, [
    filteredProducts,
    direction,
    mode,
    numericValue,
    roundStep,
    roundDir,
    applySelling,
    applyWholesale,
    applyBox,
    scaleBoxByCapacity,
    applyMid,
    applyPurchase,
    applyVariants,
  ]);

  const selectedChangedRows = useMemo(
    () => previewRows.filter(r => selectedIds.has(r.product.id) && r.changed),
    [previewRows, selectedIds]
  );

  const belowCostCount = useMemo(
    () => selectedChangedRows.filter(r => r.isBelowCost).length,
    [selectedChangedRows]
  );

  const handleCategoryChange = (cat: string) => {
    setSelectedCategory(cat);
    const matching = activeProducts.filter(p => cat === 'Semua' || p.category === cat);
    setSelectedIds(new Set(matching.map(p => p.id)));
  };

  const toggleSelectAllFiltered = () => {
    const allSelected = filteredProducts.length > 0 && filteredProducts.every(p => selectedIds.has(p.id));
    if (allSelected) {
      const next = new Set(selectedIds);
      filteredProducts.forEach(p => next.delete(p.id));
      setSelectedIds(next);
    } else {
      const next = new Set(selectedIds);
      filteredProducts.forEach(p => next.add(p.id));
      setSelectedIds(next);
    }
  };

  const toggleOne = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  // Reset 2-step confirmation whenever rules or selection change
  useEffect(() => {
    setConfirmStep(false);
  }, [
    selectedCategory, selectedIds, direction, mode, valueInput, roundStep, roundDir,
    applySelling, applyWholesale, applyBox, scaleBoxByCapacity, applyMid, applyPurchase, applyVariants
  ]);

  const activeFieldsSummary = useMemo(() => {
    const list: string[] = [];
    if (applySelling) list.push('Ecer');
    if (applyWholesale) list.push('Grosir');
    if (applyBox) list.push('Dus');
    if (applyMid) list.push('Menengah/Slop');
    if (applyPurchase) list.push('Modal');
    if (applyVariants) list.push('Varian');
    return list.join(', ') || 'Belum ada kolom dipilih';
  }, [applySelling, applyWholesale, applyBox, applyMid, applyPurchase, applyVariants]);

  const handleSave = async () => {
    if (selectedChangedRows.length === 0 || isSaving) return;
    setErrorMsg('');
    setIsSaving(true);
    try {
      const updates = selectedChangedRows.map((r) => {
        const entry: Record<string, any> = { id: r.product.id };
        if (r.newSelling !== r.oldSelling) entry.sellingPrice = r.newSelling;
        if (r.newWholesale !== r.oldWholesale) entry.wholesalePrice = r.newWholesale;
        if (r.newBox !== r.oldBox) entry.boxPrice = r.newBox;
        if (r.newMid !== r.oldMid) entry.midPrice = r.newMid;
        if (r.newPurchase !== r.oldPurchase) entry.purchasePrice = r.newPurchase;
        if (r.newBoxPurchase !== r.oldBoxPurchase && r.newBoxPurchase > 0) entry.boxPurchasePrice = r.newBoxPurchase;
        if (r.updatedVariants.length > 0) entry.variants = r.updatedVariants;
        return entry;
      });

      const res = await fetch('/api/saas/products/bulk-price', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': 'TID-DEMO-123',
        },
        body: JSON.stringify({ updates }),
      });

      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.success) {
        throw new Error(data.error || 'Gagal menyimpan perubahan harga massal ke database.');
      }

      await onSuccess(data.updatedCount || updates.length, Array.isArray(data.updatedIds) ? data.updatedIds : updates.map(u => u.id));
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Terjadi kesalahan saat menyimpan perubahan harga.');
    } finally {
      setIsSaving(false);
    }
  };

  if (!isOpen) return null;

  const allFilteredChecked = filteredProducts.length > 0 && filteredProducts.every(p => selectedIds.has(p.id));

  return (
    <div
      onClick={() => !isSaving && onClose()}
      style={{
        position: 'fixed', inset: 0, zIndex: 9999,
        backgroundColor: 'rgba(15, 23, 42, 0.62)', backdropFilter: 'blur(3px)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px'
      }}
    >
      <style>{`
        .bulk-price-body {
          display: grid;
          grid-template-columns: minmax(290px, 335px) 1fr;
          gap: 0;
          flex: 1;
          min-height: 0;
          overflow: hidden;
        }
        .bulk-price-left {
          padding: 16px;
          background: #f8fafc;
          border-right: 1px solid #e2e8f0;
          overflow-y: auto;
          display: flex;
          flex-direction: column;
          gap: 13px;
        }
        @media (max-width: 820px) {
          .bulk-price-body {
            grid-template-columns: 1fr;
            overflow-y: auto;
          }
          .bulk-price-left {
            border-right: none;
            border-bottom: 1px solid #e2e8f0;
            overflow-y: visible;
          }
        }
      `}</style>
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: '#ffffff', borderRadius: '16px', width: '100%', maxWidth: '1080px',
          maxHeight: '92vh', display: 'flex', flexDirection: 'column', overflow: 'hidden',
          boxShadow: '0 24px 54px rgba(0,0,0,0.32)', border: 'none'
        }}
      >
        {/* Header */}
        <div style={{
          background: '#0f172a', color: '#ffffff', padding: '14px 20px',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexShrink: 0
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{
              width: '34px', height: '34px', borderRadius: '9px',
              background: direction === 'up' ? '#16a34a' : '#dc2626',
              display: 'flex', alignItems: 'center', justifyContent: 'center'
            }}>
              {direction === 'up' ? <TrendingUp size={18} /> : <TrendingDown size={18} />}
            </div>
            <div>
              <div style={{ fontSize: '15px', fontWeight: 800 }}>Ubah Harga Massal (Presisi &amp; Atomik)</div>
              <div style={{ fontSize: '11.5px', color: '#94a3b8' }}>
                Perbarui harga puluhan/ratusan produk sekaligus — aman, tersimpan permanen di PostgreSQL tanpa menyentuh stok &amp; foto.
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={isSaving}
            onClick={onClose}
            style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: '4px', display: 'flex' }}
          >
            <X size={20} />
          </button>
        </div>

        {/* Body */}
        <div className="bulk-price-body">
          {/* Left Panel: Rules & Controls */}
          <div className="bulk-price-left">
            {/* 1. Target Category */}
            <div>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', textTransform: 'uppercase', marginBottom: '6px' }}>
                1. Pilih Kategori Target
              </label>
              <select
                value={selectedCategory}
                onChange={(e) => handleCategoryChange(e.target.value)}
                style={{
                  width: '100%', padding: '9px 10px', borderRadius: '9px',
                  border: '1px solid #cbd5e1', background: '#ffffff', fontSize: '13px', fontWeight: 700, color: '#0f172a'
                }}
              >
                <option value="Semua">Semua Kategori ({activeProducts.length} produk)</option>
                {categories.map((cat) => {
                  const cnt = activeProducts.filter(p => p.category === cat).length;
                  if (cnt === 0) return null;
                  return <option key={cat} value={cat}>{cat} ({cnt} produk)</option>;
                })}
              </select>
            </div>

            {/* 2. Direction & Mode */}
            <div>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', textTransform: 'uppercase', marginBottom: '6px' }}>
                2. Arah &amp; Metode Perubahan
              </label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', marginBottom: '8px' }}>
                <button
                  type="button"
                  onClick={() => setDirection('up')}
                  style={{
                    padding: '8px', borderRadius: '8px', fontSize: '12px', fontWeight: 800, cursor: 'pointer',
                    border: direction === 'up' ? '1.5px solid #16a34a' : '1px solid #cbd5e1',
                    background: direction === 'up' ? '#dcfce7' : '#ffffff',
                    color: direction === 'up' ? '#15803d' : '#475569',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px'
                  }}
                >
                  <TrendingUp size={14} /> Naik (+)
                </button>
                <button
                  type="button"
                  onClick={() => setDirection('down')}
                  style={{
                    padding: '8px', borderRadius: '8px', fontSize: '12px', fontWeight: 800, cursor: 'pointer',
                    border: direction === 'down' ? '1.5px solid #dc2626' : '1px solid #cbd5e1',
                    background: direction === 'down' ? '#fee2e2' : '#ffffff',
                    color: direction === 'down' ? '#b91c1c' : '#475569',
                    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '5px'
                  }}
                >
                  <TrendingDown size={14} /> Turun (-)
                </button>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px', marginBottom: '8px' }}>
                <button
                  type="button"
                  onClick={() => { setMode('amount'); setValueInput('500'); }}
                  style={{
                    padding: '7px', borderRadius: '8px', fontSize: '12px', fontWeight: 700, cursor: 'pointer',
                    border: mode === 'amount' ? '1.5px solid #0f172a' : '1px solid #cbd5e1',
                    background: mode === 'amount' ? '#0f172a' : '#ffffff',
                    color: mode === 'amount' ? '#ffffff' : '#475569'
                  }}
                >
                  Nominal (Rp)
                </button>
                <button
                  type="button"
                  onClick={() => { setMode('percent'); setValueInput('5'); }}
                  style={{
                    padding: '7px', borderRadius: '8px', fontSize: '12px', fontWeight: 700, cursor: 'pointer',
                    border: mode === 'percent' ? '1.5px solid #0f172a' : '1px solid #cbd5e1',
                    background: mode === 'percent' ? '#0f172a' : '#ffffff',
                    color: mode === 'percent' ? '#ffffff' : '#475569'
                  }}
                >
                  Persentase (%)
                </button>
              </div>

              {/* Input Nominal / Persen */}
              <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
                <span style={{
                  position: 'absolute', left: '11px', fontSize: '13px', fontWeight: 800,
                  color: direction === 'up' ? '#15803d' : '#b91c1c'
                }}>
                  {direction === 'up' ? '+' : '-'}{mode === 'amount' ? ' Rp' : ''}
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={valueInput}
                  onChange={(e) => setValueInput(e.target.value)}
                  placeholder={mode === 'amount' ? '500' : '5'}
                  style={{
                    width: '100%', padding: '9px 34px 9px 48px', borderRadius: '9px',
                    border: '1.5px solid #94a3b8', fontSize: '15px', fontWeight: 900, color: '#0f172a',
                    background: '#ffffff'
                  }}
                />
                {mode === 'percent' && (
                  <span style={{ position: 'absolute', right: '12px', fontSize: '13px', fontWeight: 800, color: '#475569' }}>%</span>
                )}
              </div>

              {/* Quick Presets */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px', marginTop: '7px' }}>
                {(mode === 'amount' ? ['500', '1000', '2000', '5000'] : ['2.5', '5', '10', '15']).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setValueInput(preset)}
                    style={{
                      padding: '3px 8px', borderRadius: '6px', fontSize: '11px', fontWeight: 700, cursor: 'pointer',
                      border: valueInput === preset ? '1px solid #0f172a' : '1px solid #cbd5e1',
                      background: valueInput === preset ? '#e2e8f0' : '#ffffff', color: '#0f172a'
                    }}
                  >
                    {mode === 'amount' ? `Rp ${Number(preset).toLocaleString('id-ID')}` : `${preset}%`}
                  </button>
                ))}
              </div>
            </div>

            {/* Rounding for Percentage Mode */}
            {mode === 'percent' && (
              <div style={{ background: '#ffffff', padding: '10px', borderRadius: '9px', border: '1px solid #e2e8f0' }}>
                <div style={{ fontSize: '10.5px', fontWeight: 800, color: '#475569', textTransform: 'uppercase', marginBottom: '6px' }}>
                  Pembulatan Harga Otomatis
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '4px', marginBottom: '6px' }}>
                  {([1, 100, 500, 1000] as RoundStep[]).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => setRoundStep(st)}
                      style={{
                        padding: '5px 4px', borderRadius: '6px', fontSize: '10.5px', fontWeight: 700, cursor: 'pointer',
                        border: roundStep === st ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                        background: roundStep === st ? '#eff6ff' : '#ffffff',
                        color: roundStep === st ? '#1d4ed8' : '#475569'
                      }}
                    >
                      {st === 1 ? 'Asli' : `Rp ${st}`}
                    </button>
                  ))}
                </div>
                {roundStep > 1 && (
                  <div style={{ display: 'flex', gap: '8px', fontSize: '11px', color: '#334155' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                      <input type="radio" checked={roundDir === 'ceil'} onChange={() => setRoundDir('ceil')} />
                      Ke Atas (Aman Margin)
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '4px', cursor: 'pointer' }}>
                      <input type="radio" checked={roundDir === 'round'} onChange={() => setRoundDir('round')} />
                      Terdekat
                    </label>
                  </div>
                )}
              </div>
            )}

            {/* 3. Target Price Columns */}
            <div style={{ background: '#ffffff', padding: '11px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '11px', fontWeight: 800, color: '#475569', textTransform: 'uppercase', marginBottom: '7px', display: 'flex', alignItems: 'center', gap: '5px' }}>
                <Layers size={13} /> 3. Kolom Harga yang Diubah
              </div>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '12px', color: '#0f172a' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '7px', cursor: 'pointer', fontWeight: 700 }}>
                  <input type="checkbox" checked={applySelling} onChange={(e) => setApplySelling(e.target.checked)} />
                  <span>Harga Ecer (Pcs / Satuan)</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '7px', cursor: 'pointer' }}>
                  <input type="checkbox" checked={applyWholesale} onChange={(e) => setApplyWholesale(e.target.checked)} />
                  <span>Harga Grosir / Partai</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '7px', cursor: 'pointer' }}>
                  <input type="checkbox" checked={applyBox} onChange={(e) => setApplyBox(e.target.checked)} />
                  <span>Harga Dus / Karton</span>
                </label>
                {applyBox && mode === 'amount' && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer', marginLeft: '20px', fontSize: '11px', color: '#1d4ed8', fontWeight: 600 }}>
                    <input type="checkbox" checked={scaleBoxByCapacity} onChange={(e) => setScaleBoxByCapacity(e.target.checked)} />
                    <span>Kalikan otomatis × Isi Dus (Presisi)</span>
                  </label>
                )}
                <label style={{ display: 'flex', alignItems: 'center', gap: '7px', cursor: 'pointer' }}>
                  <input type="checkbox" checked={applyMid} onChange={(e) => setApplyMid(e.target.checked)} />
                  <span>Harga Menengah (Slop/Pack)</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '7px', cursor: 'pointer' }}>
                  <input type="checkbox" checked={applyPurchase} onChange={(e) => setApplyPurchase(e.target.checked)} />
                  <span>Harga Beli / Modal (HPP &amp; Dus)</span>
                </label>
                <label style={{ display: 'flex', alignItems: 'center', gap: '7px', cursor: 'pointer' }}>
                  <input type="checkbox" checked={applyVariants} onChange={(e) => setApplyVariants(e.target.checked)} />
                  <span>Harga Khusus Varian Produk</span>
                </label>
              </div>
            </div>
          </div>

          {/* Right Panel: Live Preview Table */}
          <div style={{ display: 'flex', flexDirection: 'column', minHeight: 0, overflow: 'hidden' }}>
            {/* Search & Select All Toolbar */}
            <div style={{
              padding: '12px 16px', borderBottom: '1px solid #e2e8f0',
              display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap', flexShrink: 0
            }}>
              <div style={{ position: 'relative', flex: 1, minWidth: '200px' }}>
                <Search size={14} color="#64748b" style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)' }} />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Cari nama produk, SKU, atau barcode..."
                  style={{
                    width: '100%', padding: '7px 10px 7px 32px', borderRadius: '8px',
                    border: '1px solid #cbd5e1', fontSize: '12.5px', color: '#0f172a'
                  }}
                />
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <button
                  type="button"
                  onClick={toggleSelectAllFiltered}
                  style={{
                    padding: '6px 10px', borderRadius: '8px', border: '1px solid #cbd5e1',
                    background: '#f8fafc', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer', color: '#0f172a'
                  }}
                >
                  {allFilteredChecked ? 'Batal Pilih Semua' : `Pilih Semua (${filteredProducts.length})`}
                </button>
                <span style={{
                  fontSize: '11.5px', fontWeight: 800, padding: '4px 10px', borderRadius: '999px',
                  background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe'
                }}>
                  {selectedChangedRows.length} siap diubah
                </span>
              </div>
            </div>

            {/* Warning if any product drops below cost */}
            {belowCostCount > 0 && (
              <div style={{
                background: '#fef2f2', borderBottom: '1px solid #fecaca', color: '#b91c1c',
                padding: '8px 16px', fontSize: '11.5px', fontWeight: 700,
                display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0
              }}>
                <AlertTriangle size={15} />
                <span>
                  Peringatan: {belowCostCount} produk memiliki Harga Ecer baru di bawah Harga Beli (Modal). Cek baris bertanda merah sebelum menyimpan!
                </span>
              </div>
            )}

            {errorMsg && (
              <div style={{
                background: '#fef2f2', borderBottom: '1px solid #fecaca', color: '#b91c1c',
                padding: '8px 16px', fontSize: '12px', fontWeight: 700, flexShrink: 0
              }}>
                {errorMsg}
              </div>
            )}

            {/* Table */}
            <div style={{ flex: 1, overflowY: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                <thead style={{ position: 'sticky', top: 0, background: '#f1f5f9', zIndex: 2 }}>
                  <tr style={{ borderBottom: '1px solid #cbd5e1', textAlign: 'left', color: '#475569', fontSize: '10.5px', textTransform: 'uppercase' }}>
                    <th style={{ padding: '9px 10px', width: '34px' }}>
                      <input type="checkbox" checked={allFilteredChecked} onChange={toggleSelectAllFiltered} />
                    </th>
                    <th style={{ padding: '9px 8px' }}>Produk</th>
                    <th style={{ padding: '9px 8px', whiteSpace: 'nowrap' }}>Harga Ecer (Lama → Baru)</th>
                    <th style={{ padding: '9px 8px', whiteSpace: 'nowrap' }}>Grosir / Menengah / Dus</th>
                    <th style={{ padding: '9px 10px', textAlign: 'right', whiteSpace: 'nowrap' }}>Margin Baru</th>
                  </tr>
                </thead>
                <tbody>
                  {previewRows.length === 0 ? (
                    <tr>
                      <td colSpan={5} style={{ padding: '32px', textAlign: 'center', color: '#64748b' }}>
                        Tidak ada produk ditemukan untuk filter ini.
                      </td>
                    </tr>
                  ) : previewRows.map((row) => {
                    const checked = selectedIds.has(row.product.id);
                    const diffSelling = row.newSelling - row.oldSelling;
                    return (
                      <tr
                        key={row.product.id}
                        onClick={() => toggleOne(row.product.id)}
                        style={{
                          borderBottom: '1px solid #f1f5f9', cursor: 'pointer',
                          background: row.isBelowCost && checked
                            ? '#fef2f2'
                            : checked ? '#ffffff' : '#f8fafc',
                          opacity: checked ? 1 : 0.55
                        }}
                      >
                        <td style={{ padding: '8px 10px' }} onClick={(e) => e.stopPropagation()}>
                          <input type="checkbox" checked={checked} onChange={() => toggleOne(row.product.id)} />
                        </td>
                        <td style={{ padding: '9px 8px', maxWidth: '220px' }}>
                          <div style={{ fontWeight: 700, color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {row.product.name}
                          </div>
                          <div style={{ fontSize: '10.5px', color: '#64748b', display: 'flex', flexWrap: 'wrap', gap: '4px', alignItems: 'center', marginTop: '2px' }}>
                            <span>
                              {row.product.category}
                              {row.product.boxCapacity && row.product.boxCapacity > 1 ? ` • 1 Dus = ${row.product.boxCapacity} ${row.product.unit}` : ''}
                            </span>
                            {row.updatedVariants.length > 0 && (
                              <span style={{
                                fontSize: '9.5px', fontWeight: 800, padding: '1px 5px', borderRadius: '4px',
                                background: '#ede9fe', color: '#6d28d9'
                              }}>
                                {row.updatedVariants.length} varian ikut diubah
                              </span>
                            )}
                          </div>
                        </td>
                        <td style={{ padding: '9px 8px', whiteSpace: 'nowrap' }}>
                          {row.newSelling !== row.oldSelling ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                              <span style={{ textDecoration: 'line-through', color: '#94a3b8', fontSize: '11px' }}>
                                {formatIDR(row.oldSelling)}
                              </span>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                                <b style={{ color: diffSelling > 0 ? '#15803d' : '#dc2626', fontSize: '12.5px' }}>
                                  → {formatIDR(row.newSelling)}
                                </b>
                                <span style={{
                                  fontSize: '10px', fontWeight: 800, padding: '1px 5px', borderRadius: '4px',
                                  background: diffSelling > 0 ? '#dcfce7' : '#fee2e2',
                                  color: diffSelling > 0 ? '#166534' : '#991b1b'
                                }}>
                                  {diffSelling > 0 ? '+' : ''}{diffSelling.toLocaleString('id-ID')}
                                </span>
                              </div>
                            </div>
                          ) : (
                            <span style={{ color: '#475569' }}>{formatIDR(row.oldSelling)}</span>
                          )}
                          {row.newPurchase !== row.oldPurchase && (
                            <div style={{ fontSize: '10px', color: '#b45309', marginTop: '3px' }}>
                              Modal: {formatIDR(row.oldPurchase)} → <b>{formatIDR(row.newPurchase)}</b>
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '9px 8px', fontSize: '11px', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                            {row.oldWholesale > 0 && (
                              <div>
                                <span style={{ color: '#64748b' }}>Grosir: </span>
                                {row.newWholesale !== row.oldWholesale
                                  ? <><span style={{ textDecoration: 'line-through', color: '#94a3b8' }}>{formatIDR(row.oldWholesale)}</span> → <b style={{ color: '#1d4ed8' }}>{formatIDR(row.newWholesale)}</b></>
                                  : <span>{formatIDR(row.oldWholesale)}</span>}
                              </div>
                            )}
                            {row.oldMid > 0 && (
                              <div>
                                <span style={{ color: '#64748b' }}>{row.product.midUnitName || 'Slop'}: </span>
                                {row.newMid !== row.oldMid
                                  ? <><span style={{ textDecoration: 'line-through', color: '#94a3b8' }}>{formatIDR(row.oldMid)}</span> → <b style={{ color: '#7c3aed' }}>{formatIDR(row.newMid)}</b></>
                                  : <span>{formatIDR(row.oldMid)}</span>}
                              </div>
                            )}
                            {row.oldBox > 0 && (
                              <div>
                                <span style={{ color: '#64748b' }}>Dus: </span>
                                {row.newBox !== row.oldBox
                                  ? <><span style={{ textDecoration: 'line-through', color: '#94a3b8' }}>{formatIDR(row.oldBox)}</span> → <b style={{ color: '#b45309' }}>{formatIDR(row.newBox)}</b></>
                                  : <span>{formatIDR(row.oldBox)}</span>}
                              </div>
                            )}
                            {row.oldWholesale === 0 && row.oldMid === 0 && row.oldBox === 0 && (
                              <span style={{ color: '#94a3b8' }}>-</span>
                            )}
                          </div>
                        </td>
                        <td style={{ padding: '8px 10px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          {row.newPurchase > 0 ? (
                            <span style={{
                              fontSize: '11px', fontWeight: 800, padding: '2px 7px', borderRadius: '6px',
                              background: row.isBelowCost ? '#fee2e2' : '#f0fdf4',
                              color: row.isBelowCost ? '#b91c1c' : '#15803d'
                            }}>
                              {row.newMarginPct >= 0 ? '+' : ''}{row.newMarginPct.toFixed(1)}%
                            </span>
                          ) : (
                            <span style={{ color: '#94a3b8', fontSize: '11px' }}>-</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div style={{
          padding: '12px 20px', borderTop: '1px solid #e2e8f0', background: '#f8fafc',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap', flexShrink: 0
        }}>
          <div style={{ fontSize: '12px', color: '#475569', display: 'flex', flexDirection: 'column', gap: '2px' }}>
            <div>
              Ringkasan: <b style={{ color: direction === 'up' ? '#15803d' : '#dc2626' }}>
                {direction === 'up' ? 'Naik +' : 'Turun -'}{mode === 'amount' ? formatIDR(numericValue) : `${numericValue}%`}
              </b>
              {' • '}<b>{selectedChangedRows.length} produk</b>
              {numericValue <= 0 && <span style={{ color: '#dc2626', marginLeft: '8px', fontWeight: 700 }}>(Masukkan nilai &gt; 0)</span>}
            </div>
            <div style={{ fontSize: '10.5px', color: '#64748b' }}>
              Kolom aktif: <b>{activeFieldsSummary}</b>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              disabled={isSaving}
              onClick={() => confirmStep ? setConfirmStep(false) : onClose()}
              style={{
                padding: '9px 16px', borderRadius: '9px', border: '1px solid #cbd5e1',
                background: '#ffffff', color: '#334155', fontSize: '12.5px', fontWeight: 700, cursor: 'pointer'
              }}
            >
              {confirmStep ? 'Kembali' : 'Batal'}
            </button>
            {!confirmStep ? (
              <button
                type="button"
                disabled={isSaving || selectedChangedRows.length === 0}
                onClick={() => setConfirmStep(true)}
                style={{
                  padding: '9px 18px', borderRadius: '9px', border: 'none',
                  background: selectedChangedRows.length === 0 ? '#94a3b8' : (direction === 'up' ? '#16a34a' : '#dc2626'),
                  color: '#ffffff', fontSize: '12.5px', fontWeight: 800,
                  cursor: isSaving || selectedChangedRows.length === 0 ? 'not-allowed' : 'pointer',
                  display: 'inline-flex', alignItems: 'center', gap: '7px'
                }}
              >
                <CheckCircle2 size={15} />
                <span>Terapkan ke {selectedChangedRows.length} Produk</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={isSaving || selectedChangedRows.length === 0}
                onClick={handleSave}
                style={{
                  padding: '9px 18px', borderRadius: '9px', border: '2px solid #0f172a',
                  background: '#0f172a', color: '#ffffff', fontSize: '12.5px', fontWeight: 800,
                  cursor: isSaving ? 'not-allowed' : 'pointer',
                  display: 'inline-flex', alignItems: 'center', gap: '7px'
                }}
              >
                {isSaving ? <RefreshCw size={15} className="animate-spin" /> : <CheckCircle2 size={15} color="#4ade80" />}
                <span>
                  {isSaving
                    ? 'Menyimpan Permanen...'
                    : `Ya, Simpan Permanen (${selectedChangedRows.length} Produk)`}
                </span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
