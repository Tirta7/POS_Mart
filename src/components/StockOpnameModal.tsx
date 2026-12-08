import React, { useEffect, useMemo, useState } from 'react';
import { X, ClipboardCheck, Search, CheckCircle2, RefreshCw } from 'lucide-react';
import type { Product } from '../types';
import { recordStockMutation, makeDocNo, type MutationLine } from '../utils/stockMutation';

interface StockOpnameModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: Product[];
  categories: string[];
  initialCategory?: string;
  onCompleted: (adjustedCount: number, docNo: string) => Promise<void> | void;
}

const formatIDR = (v: number) => `Rp ${Math.round(v || 0).toLocaleString('id-ID')}`;

export const StockOpnameModal: React.FC<StockOpnameModalProps> = ({
  isOpen,
  onClose,
  products,
  categories,
  initialCategory = 'Semua',
  onCompleted,
}) => {
  const [selectedCategory, setSelectedCategory] = useState<string>('Semua');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [physicalMap, setPhysicalMap] = useState<Record<string, string>>({});
  const [note, setNote] = useState<string>('Stok Opname Fisik');
  const [confirmStep, setConfirmStep] = useState<boolean>(false);
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');

  // Produk aktif tanpa varian (produk bervarian bisa diopname via edit varian agar presisi per ukuran/warna)
  const opnameProducts = useMemo(
    () => products.filter(p => p.isActive !== false && (!p.variants || p.variants.length === 0)),
    [products]
  );

  useEffect(() => {
    if (!isOpen) return;
    setSelectedCategory(initialCategory && initialCategory !== 'all' ? initialCategory : 'Semua');
    setSearchQuery('');
    setPhysicalMap({});
    setConfirmStep(false);
    setErrorMsg('');
    setIsSaving(false);
  }, [isOpen, initialCategory]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return opnameProducts.filter(p => {
      if (selectedCategory !== 'Semua' && p.category !== selectedCategory) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        (p.sku || '').toLowerCase().includes(q) ||
        (p.barcode || '').toLowerCase().includes(q) ||
        (p.boxBarcode || '').toLowerCase().includes(q) ||
        (p.retailBarcode || '').toLowerCase().includes(q)
      );
    });
  }, [opnameProducts, selectedCategory, searchQuery]);

  const diffs = useMemo(() => {
    const rows: Array<{ product: Product; systemQty: number; physicalQty: number; delta: number; valueDelta: number }> = [];
    for (const p of opnameProducts) {
      const raw = physicalMap[p.id];
      if (raw === undefined || raw.trim() === '') continue;
      const phys = Number(raw);
      if (!Number.isFinite(phys) || phys < 0) continue;
      const sys = Number(p.stock) || 0;
      const delta = phys - sys;
      if (delta !== 0) {
        rows.push({
          product: p,
          systemQty: sys,
          physicalQty: phys,
          delta,
          valueDelta: delta * (Number(p.purchasePrice) || 0),
        });
      }
    }
    return rows;
  }, [opnameProducts, physicalMap]);

  const summary = useMemo(() => {
    let plusQty = 0;
    let minusQty = 0;
    let netValue = 0;
    for (const d of diffs) {
      if (d.delta > 0) plusQty += d.delta;
      else minusQty += Math.abs(d.delta);
      netValue += d.valueDelta;
    }
    return { plusQty, minusQty, netValue };
  }, [diffs]);

  const handleApplyOpname = async () => {
    if (diffs.length === 0 || isSaving) return;
    setErrorMsg('');
    setIsSaving(true);
    try {
      const docNo = makeDocNo('OPN');
      const lines: MutationLine[] = diffs.map(d => ({
        productId: d.product.id,
        name: d.product.name,
        unit: d.product.unit,
        qty: d.delta,
        purchasePrice: Number(d.product.purchasePrice) || 0,
      }));
      await recordStockMutation('ADJUSTMENT', docNo, lines, note.trim() || 'Stok Opname Fisik');
      await onCompleted(diffs.length, docNo);
      onClose();
    } catch (err: any) {
      setErrorMsg(err?.message || 'Gagal menyimpan penyesuaian stok opname.');
    } finally {
      setIsSaving(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      onClick={() => !isSaving && onClose()}
      style={{
        position: 'fixed', inset: 0, zIndex: 9999,
        backgroundColor: 'rgba(15,23,42,0.62)', backdropFilter: 'blur(3px)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px'
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: '#ffffff', borderRadius: '16px', width: '100%', maxWidth: '940px',
          maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden',
          boxShadow: '0 24px 54px rgba(0,0,0,0.32)', border: 'none'
        }}
      >
        {/* Header */}
        <div style={{
          background: '#0f172a', color: '#ffffff', padding: '14px 20px',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{
              width: '34px', height: '34px', borderRadius: '9px', background: '#2563eb',
              display: 'flex', alignItems: 'center', justifyContent: 'center'
            }}>
              <ClipboardCheck size={18} />
            </div>
            <div>
              <div style={{ fontSize: '15px', fontWeight: 800 }}>Stok Opname Cepat (Cek Fisik vs Sistem)</div>
              <div style={{ fontSize: '11.5px', color: '#94a3b8' }}>
                Isi jumlah fisik aktual pada produk yang dicek — selisih otomatis tercatat sebagai Mutasi Penyesuaian (ADJUSTMENT).
              </div>
            </div>
          </div>
          <button type="button" disabled={isSaving} onClick={onClose} style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}>
            <X size={20} />
          </button>
        </div>

        {/* Summary & Filter */}
        <div style={{
          padding: '12px 18px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0',
          display: 'flex', flexDirection: 'column', gap: '10px', flexShrink: 0
        }}>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value)}
              style={{ padding: '7px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12.5px', fontWeight: 700, background: '#ffffff' }}
            >
              <option value="Semua">Semua Kategori ({opnameProducts.length})</option>
              {categories.map(c => {
                const cnt = opnameProducts.filter(p => p.category === c).length;
                if (cnt === 0) return null;
                return <option key={c} value={c}>{c} ({cnt})</option>;
              })}
            </select>
            <div style={{ position: 'relative', flex: 1, minWidth: '200px' }}>
              <Search size={14} color="#64748b" style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)' }} />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Scan barcode atau cari nama produk..."
                style={{ width: '100%', padding: '7px 10px 7px 30px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12.5px' }}
              />
            </div>
            <input
              type="text"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Catatan opname..."
              style={{ width: '190px', padding: '7px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12px' }}
            />
          </div>

          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', fontSize: '11.5px' }}>
            <span style={{ background: '#eff6ff', color: '#1d4ed8', padding: '3px 10px', borderRadius: '999px', fontWeight: 800 }}>
              {diffs.length} produk berselisih
            </span>
            <span style={{ background: '#f0fdf4', color: '#15803d', padding: '3px 10px', borderRadius: '999px', fontWeight: 700 }}>
              Lebih: +{summary.plusQty} unit
            </span>
            <span style={{ background: '#fef2f2', color: '#b91c1c', padding: '3px 10px', borderRadius: '999px', fontWeight: 700 }}>
              Kurang: -{summary.minusQty} unit
            </span>
            <span style={{
              background: summary.netValue >= 0 ? '#f0fdf4' : '#fef2f2',
              color: summary.netValue >= 0 ? '#15803d' : '#b91c1c',
              padding: '3px 10px', borderRadius: '999px', fontWeight: 800
            }}>
              Selisih Aset: {summary.netValue >= 0 ? '+' : '-'}{formatIDR(Math.abs(summary.netValue))}
            </span>
          </div>
        </div>

        {errorMsg && (
          <div style={{ background: '#fef2f2', color: '#b91c1c', padding: '8px 18px', fontSize: '12px', fontWeight: 700, borderBottom: '1px solid #fecaca' }}>
            {errorMsg}
          </div>
        )}

        {/* Table */}
        <div style={{ flex: 1, overflowY: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12.5px' }}>
            <thead style={{ position: 'sticky', top: 0, background: '#f1f5f9', zIndex: 2 }}>
              <tr style={{ borderBottom: '1px solid #cbd5e1', textAlign: 'left', color: '#475569', fontSize: '10.5px', textTransform: 'uppercase' }}>
                <th style={{ padding: '9px 14px' }}>Produk</th>
                <th style={{ padding: '9px 10px', textAlign: 'center', whiteSpace: 'nowrap' }}>Stok Sistem</th>
                <th style={{ padding: '9px 10px', textAlign: 'center', whiteSpace: 'nowrap', width: '140px' }}>Stok Fisik Aktual</th>
                <th style={{ padding: '9px 10px', textAlign: 'center', whiteSpace: 'nowrap' }}>Selisih</th>
                <th style={{ padding: '9px 14px', textAlign: 'right', whiteSpace: 'nowrap' }}>Nilai Selisih</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((p) => {
                const raw = physicalMap[p.id] ?? '';
                const hasInput = raw.trim() !== '' && Number.isFinite(Number(raw));
                const phys = hasInput ? Number(raw) : p.stock;
                const delta = hasInput ? phys - p.stock : 0;
                const valDelta = delta * (Number(p.purchasePrice) || 0);
                return (
                  <tr
                    key={p.id}
                    style={{
                      borderBottom: '1px solid #f1f5f9',
                      background: delta < 0 ? '#fef2f2' : delta > 0 ? '#f0fdf4' : '#ffffff'
                    }}
                  >
                    <td style={{ padding: '8px 14px' }}>
                      <div style={{ fontWeight: 700, color: '#0f172a' }}>{p.name}</div>
                      <div style={{ fontSize: '10.5px', color: '#64748b' }}>
                        {p.category} • {p.sku || p.barcode || p.id}
                      </div>
                    </td>
                    <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 700, color: '#334155', whiteSpace: 'nowrap' }}>
                      {p.stock} {p.unit}
                    </td>
                    <td style={{ padding: '8px 10px', textAlign: 'center' }}>
                      <input
                        type="number"
                        min={0}
                        value={raw}
                        placeholder={String(p.stock)}
                        onChange={(e) => {
                          setConfirmStep(false);
                          setPhysicalMap(prev => ({ ...prev, [p.id]: e.target.value }));
                        }}
                        style={{
                          width: '96px', padding: '5px 8px', borderRadius: '7px', textAlign: 'center',
                          border: hasInput && delta !== 0 ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                          fontWeight: 800, fontSize: '13px', background: '#ffffff'
                        }}
                      />
                    </td>
                    <td style={{ padding: '8px 10px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                      {delta !== 0 ? (
                        <span style={{
                          fontSize: '11.5px', fontWeight: 800, padding: '2px 8px', borderRadius: '6px',
                          background: delta > 0 ? '#dcfce7' : '#fee2e2',
                          color: delta > 0 ? '#15803d' : '#b91c1c'
                        }}>
                          {delta > 0 ? `+${delta}` : delta} {p.unit}
                        </span>
                      ) : (
                        <span style={{ color: '#94a3b8', fontSize: '11px' }}>Sesuai</span>
                      )}
                    </td>
                    <td style={{ padding: '8px 14px', textAlign: 'right', whiteSpace: 'nowrap', fontWeight: 700, color: delta > 0 ? '#15803d' : delta < 0 ? '#b91c1c' : '#94a3b8' }}>
                      {delta !== 0 ? `${valDelta >= 0 ? '+' : '-'}${formatIDR(Math.abs(valDelta))}` : '-'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Footer */}
        <div style={{
          padding: '12px 20px', borderTop: '1px solid #e2e8f0', background: '#f8fafc',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0
        }}>
          <div style={{ fontSize: '12px', color: '#475569' }}>
            Hanya produk dengan selisih (<b>{diffs.length} produk</b>) yang akan dibuatkan mutasi penyesuaian.
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              disabled={isSaving}
              onClick={() => confirmStep ? setConfirmStep(false) : onClose()}
              style={{ padding: '8px 16px', borderRadius: '9px', border: '1px solid #cbd5e1', background: '#ffffff', fontWeight: 700, fontSize: '12.5px', cursor: 'pointer' }}
            >
              {confirmStep ? 'Kembali' : 'Batal'}
            </button>
            {!confirmStep ? (
              <button
                type="button"
                disabled={isSaving || diffs.length === 0}
                onClick={() => setConfirmStep(true)}
                style={{
                  padding: '8px 18px', borderRadius: '9px', border: 'none',
                  background: diffs.length === 0 ? '#94a3b8' : '#2563eb',
                  color: '#ffffff', fontWeight: 800, fontSize: '12.5px',
                  cursor: diffs.length === 0 ? 'not-allowed' : 'pointer',
                  display: 'inline-flex', alignItems: 'center', gap: '6px'
                }}
              >
                <CheckCircle2 size={15} /> Simpan Opname ({diffs.length} Produk)
              </button>
            ) : (
              <button
                type="button"
                disabled={isSaving}
                onClick={handleApplyOpname}
                style={{
                  padding: '8px 18px', borderRadius: '9px', border: 'none',
                  background: '#0f172a', color: '#ffffff', fontWeight: 800, fontSize: '12.5px',
                  cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px'
                }}
              >
                {isSaving ? <RefreshCw size={15} className="animate-spin" /> : <CheckCircle2 size={15} color="#4ade80" />}
                <span>{isSaving ? 'Menyimpan Mutasi...' : `Ya, Sesuaikan Stok (${diffs.length} Produk)`}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
