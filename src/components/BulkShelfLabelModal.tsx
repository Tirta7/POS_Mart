import React, { useEffect, useMemo, useState } from 'react';
import { X, Printer, Search, Tag } from 'lucide-react';
import type { Product } from '../types';

interface BulkShelfLabelModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: Product[];
  categories: string[];
  storeName?: string;
  initialCategory?: string;
  initialSelectedIds?: string[];
}

const formatIDR = (v: number) => `Rp ${Math.round(v || 0).toLocaleString('id-ID')}`;

export const BulkShelfLabelModal: React.FC<BulkShelfLabelModalProps> = ({
  isOpen,
  onClose,
  products,
  categories,
  storeName = 'POS MART',
  initialCategory = 'Semua',
  initialSelectedIds,
}) => {
  const [selectedCategory, setSelectedCategory] = useState<string>('Semua');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [layoutCols, setLayoutCols] = useState<3 | 4>(3);
  const [showWholesale, setShowWholesale] = useState<boolean>(true);
  const [showBoxPrice, setShowBoxPrice] = useState<boolean>(true);
  const [showSkuCode, setShowSkuCode] = useState<boolean>(true);

  const activeProducts = useMemo(() => products.filter(p => p.isActive !== false), [products]);

  useEffect(() => {
    if (!isOpen) return;
    const initCat = initialCategory && initialCategory !== 'all' ? initialCategory : 'Semua';
    setSelectedCategory(initCat);
    setSearchQuery('');
    if (initialSelectedIds && initialSelectedIds.length > 0) {
      setSelectedIds(new Set(initialSelectedIds));
    } else {
      const matching = activeProducts.filter(p => initCat === 'Semua' || p.category === initCat);
      setSelectedIds(new Set(matching.map(p => p.id)));
    }
  }, [isOpen, initialCategory, initialSelectedIds]);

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

  const selectedList = useMemo(
    () => activeProducts.filter(p => selectedIds.has(p.id)),
    [activeProducts, selectedIds]
  );

  const allFilteredChecked = filteredProducts.length > 0 && filteredProducts.every(p => selectedIds.has(p.id));

  const toggleAll = () => {
    const next = new Set(selectedIds);
    if (allFilteredChecked) {
      filteredProducts.forEach(p => next.delete(p.id));
    } else {
      filteredProducts.forEach(p => next.add(p.id));
    }
    setSelectedIds(next);
  };

  const toggleOne = (id: string) => {
    const next = new Set(selectedIds);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelectedIds(next);
  };

  const handlePrint = () => {
    if (selectedList.length === 0) return;
    const win = window.open('', '_blank', 'width=960,height=740');
    if (!win) {
      alert('Popup diblokir browser. Izinkan popup untuk mencetak label harga rak.');
      return;
    }

    const esc = (s: string) =>
      String(s || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');

    const dateStr = new Date().toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric' });
    const cardsHtml = selectedList.map((p) => {
      const code = p.retailBarcode || p.barcode || p.boxBarcode || p.sku || p.id;
      const wsHtml = showWholesale && p.wholesalePrice && p.wholesalePrice > 0
        ? `<div class="sub-price">Grosir: <b>${formatIDR(p.wholesalePrice)}</b>${p.minWholesaleQty ? ` (≥${p.minWholesaleQty})` : ''}</div>`
        : '';
      const boxHtml = showBoxPrice && p.boxPrice && p.boxPrice > 0
        ? `<div class="sub-price">Dus (${p.boxCapacity || 1} ${esc(p.unit || 'Pcs')}): <b>${formatIDR(p.boxPrice)}</b></div>`
        : '';
      return `
        <div class="tag-card">
          <div class="tag-top">
            <span class="store">${esc(storeName)}</span>
            <span class="date">${dateStr}</span>
          </div>
          <div class="prod-name">${esc(p.name)}</div>
          <div class="main-price">${formatIDR(p.sellingPrice)}<span class="unit">/${esc(p.unit || 'Pcs')}</span></div>
          <div class="sub-wrap">${wsHtml}${boxHtml}</div>
          ${showSkuCode ? `<div class="code-line">${esc(code)}</div>` : ''}
        </div>
      `;
    }).join('');

    win.document.write(`<!DOCTYPE html>
<html lang="id">
<head>
<meta charset="UTF-8" />
<title>Cetak Label Harga Rak (${selectedList.length} Produk)</title>
<style>
  @page { size: A4; margin: 8mm; }
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Arial, sans-serif; margin: 0; padding: 0; color: #0f172a; }
  .grid {
    display: grid;
    grid-template-columns: repeat(${layoutCols}, 1fr);
    gap: 4mm;
  }
  .tag-card {
    border: 1.5px solid #0f172a;
    border-radius: 5px;
    padding: ${layoutCols === 3 ? '7px 9px' : '5px 7px'};
    break-inside: avoid;
    page-break-inside: avoid;
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    min-height: ${layoutCols === 3 ? '36mm' : '29mm'};
  }
  .tag-top {
    display: flex; justify-content: space-between; align-items: center;
    border-bottom: 1px dashed #cbd5e1; padding-bottom: 2px; margin-bottom: 3px;
    font-size: 7pt; color: #475569; font-weight: 700; text-transform: uppercase;
  }
  .prod-name {
    font-size: ${layoutCols === 3 ? '9.2pt' : '8pt'};
    font-weight: 800; line-height: 1.2;
    max-height: 2.4em; overflow: hidden;
    margin-bottom: 3px;
  }
  .main-price {
    font-size: ${layoutCols === 3 ? '15pt' : '12.5pt'};
    font-weight: 900; color: #b91c1c; line-height: 1.1;
    margin: 2px 0;
  }
  .unit { font-size: 8pt; font-weight: 700; color: #475569; margin-left: 2px; }
  .sub-wrap { display: flex; flex-direction: column; gap: 1px; margin-top: 2px; }
  .sub-price { font-size: ${layoutCols === 3 ? '7.5pt' : '6.8pt'}; color: #1e293b; }
  .code-line {
    margin-top: 3px; padding-top: 2px; border-top: 1px solid #e2e8f0;
    font-family: ui-monospace, Menlo, monospace; font-size: 7pt; color: #64748b;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
</style>
</head>
<body>
  <div class="grid">${cardsHtml}</div>
  <script>window.onload = function() { setTimeout(function() { window.print(); }, 250); };</script>
</body>
</html>`);
    win.document.close();
  };

  if (!isOpen) return null;

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, zIndex: 9999,
        backgroundColor: 'rgba(15,23,42,0.62)', backdropFilter: 'blur(3px)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px'
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: '#ffffff', borderRadius: '16px', width: '100%', maxWidth: '860px',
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
              width: '34px', height: '34px', borderRadius: '9px', background: '#d97706',
              display: 'flex', alignItems: 'center', justifyContent: 'center'
            }}>
              <Tag size={18} />
            </div>
            <div>
              <div style={{ fontSize: '15px', fontWeight: 800 }}>Cetak Label Harga Rak Massal (Shelf Price Tag)</div>
              <div style={{ fontSize: '11.5px', color: '#94a3b8' }}>
                Cetak puluhan label harga etalase siap gunting pada kertas A4 setelah update harga massal.
              </div>
            </div>
          </div>
          <button type="button" onClick={onClose} style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer' }}>
            <X size={20} />
          </button>
        </div>

        {/* Filter & Options Bar */}
        <div style={{
          padding: '12px 18px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0',
          display: 'flex', flexDirection: 'column', gap: '10px', flexShrink: 0
        }}>
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <select
              value={selectedCategory}
              onChange={(e) => {
                const c = e.target.value;
                setSelectedCategory(c);
                const m = activeProducts.filter(p => c === 'Semua' || p.category === c);
                setSelectedIds(new Set(m.map(p => p.id)));
              }}
              style={{ padding: '7px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12.5px', fontWeight: 700, background: '#ffffff' }}
            >
              <option value="Semua">Semua Kategori ({activeProducts.length})</option>
              {categories.map(c => {
                const cnt = activeProducts.filter(p => p.category === c).length;
                if (cnt === 0) return null;
                return <option key={c} value={c}>{c} ({cnt})</option>;
              })}
            </select>
            <div style={{ position: 'relative', flex: 1, minWidth: '180px' }}>
              <Search size={14} color="#64748b" style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)' }} />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Cari produk..."
                style={{ width: '100%', padding: '7px 10px 7px 30px', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '12.5px' }}
              />
            </div>
            <button
              type="button"
              onClick={toggleAll}
              style={{ padding: '7px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#ffffff', fontSize: '12px', fontWeight: 700, cursor: 'pointer' }}
            >
              {allFilteredChecked ? 'Batal Pilih' : `Pilih Semua (${filteredProducts.length})`}
            </button>
          </div>

          <div style={{ display: 'flex', gap: '14px', flexWrap: 'wrap', alignItems: 'center', fontSize: '12px', color: '#334155' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
              <b>Kolom A4:</b>
              <button
                type="button"
                onClick={() => setLayoutCols(3)}
                style={{
                  padding: '3px 9px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer',
                  border: layoutCols === 3 ? '1.5px solid #0f172a' : '1px solid #cbd5e1',
                  background: layoutCols === 3 ? '#0f172a' : '#ffffff', color: layoutCols === 3 ? '#ffffff' : '#475569'
                }}
              >
                3 Kolom (Besar)
              </button>
              <button
                type="button"
                onClick={() => setLayoutCols(4)}
                style={{
                  padding: '3px 9px', borderRadius: '6px', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer',
                  border: layoutCols === 4 ? '1.5px solid #0f172a' : '1px solid #cbd5e1',
                  background: layoutCols === 4 ? '#0f172a' : '#ffffff', color: layoutCols === 4 ? '#ffffff' : '#475569'
                }}
              >
                4 Kolom (Kompak)
              </button>
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer' }}>
              <input type="checkbox" checked={showWholesale} onChange={(e) => setShowWholesale(e.target.checked)} />
              Tampilkan Grosir
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer' }}>
              <input type="checkbox" checked={showBoxPrice} onChange={(e) => setShowBoxPrice(e.target.checked)} />
              Tampilkan Harga Dus
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: '5px', cursor: 'pointer' }}>
              <input type="checkbox" checked={showSkuCode} onChange={(e) => setShowSkuCode(e.target.checked)} />
              Tampilkan Kode/Barcode
            </label>
          </div>
        </div>

        {/* Product Checklist */}
        <div style={{ flex: 1, overflowY: 'auto', padding: '12px 18px', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(235px, 1fr))', gap: '8px', alignContent: 'start' }}>
          {filteredProducts.map((p) => {
            const checked = selectedIds.has(p.id);
            return (
              <div
                key={p.id}
                onClick={() => toggleOne(p.id)}
                style={{
                  border: checked ? '1.5px solid #d97706' : '1px solid #e2e8f0',
                  background: checked ? '#fffbeb' : '#ffffff',
                  borderRadius: '10px', padding: '9px 11px', cursor: 'pointer',
                  display: 'flex', gap: '8px', alignItems: 'flex-start'
                }}
              >
                <input type="checkbox" checked={checked} onChange={() => {}} style={{ marginTop: '3px' }} />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: '12px', fontWeight: 800, color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {p.name}
                  </div>
                  <div style={{ fontSize: '14px', fontWeight: 900, color: '#b91c1c', marginTop: '2px' }}>
                    {formatIDR(p.sellingPrice)}<span style={{ fontSize: '10px', color: '#64748b', fontWeight: 600 }}>/{p.unit}</span>
                  </div>
                  <div style={{ fontSize: '10px', color: '#64748b', marginTop: '2px' }}>
                    {p.wholesalePrice && p.wholesalePrice > 0 ? `Grosir ${formatIDR(p.wholesalePrice)}` : ''}
                    {p.wholesalePrice && p.boxPrice ? ' • ' : ''}
                    {p.boxPrice && p.boxPrice > 0 ? `Dus ${formatIDR(p.boxPrice)}` : ''}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Footer */}
        <div style={{
          padding: '12px 20px', borderTop: '1px solid #e2e8f0', background: '#f8fafc',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0
        }}>
          <div style={{ fontSize: '12.5px', color: '#475569' }}>
            Terpilih: <b style={{ color: '#0f172a' }}>{selectedList.length} label harga rak</b>
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            <button type="button" onClick={onClose} style={{ padding: '8px 16px', borderRadius: '9px', border: '1px solid #cbd5e1', background: '#ffffff', fontWeight: 700, fontSize: '12.5px', cursor: 'pointer' }}>
              Tutup
            </button>
            <button
              type="button"
              disabled={selectedList.length === 0}
              onClick={handlePrint}
              style={{
                padding: '8px 18px', borderRadius: '9px', border: 'none',
                background: selectedList.length === 0 ? '#94a3b8' : '#d97706',
                color: '#ffffff', fontWeight: 800, fontSize: '12.5px',
                cursor: selectedList.length === 0 ? 'not-allowed' : 'pointer',
                display: 'inline-flex', alignItems: 'center', gap: '6px'
              }}
            >
              <Printer size={15} /> Cetak {selectedList.length} Label Rak
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
