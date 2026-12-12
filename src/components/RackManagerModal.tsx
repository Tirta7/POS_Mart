import React, { useState, useMemo, useRef, lazy, Suspense } from 'react';
import {
  X, MapPin, Layers, ScanBarcode, Printer, Settings2, Check, Search,
  Trash2, Camera, CheckCircle2, Package
} from 'lucide-react';
import type { Product } from '../types';
import {
  assignRacksOnServer,
  saveRackConfigOnServer,
  formatRackCode,
  getAllRackCodes,
  parseRackCode,
  type RackState,
} from '../utils/racks';
import { RackVisualDiagram } from './RackVisualDiagram';
import { sound } from '../utils/audioFeedback';

const BarcodeScannerCamera = lazy(() => import('./BarcodeScannerCamera'));

interface RackManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  products: Product[];
  rackState: RackState;
  onRackStateChange: (next: RackState) => void;
  initialTab?: 'MAP' | 'SCAN' | 'LABELS';
  initialSlot?: string;
}

export const RackManagerModal: React.FC<RackManagerModalProps> = ({
  isOpen,
  onClose,
  products,
  rackState,
  onRackStateChange,
  initialTab = 'MAP',
  initialSlot,
}) => {
  const [tab, setTab] = useState<'MAP' | 'SCAN' | 'LABELS'>(initialTab);
  const [selectedSlot, setSelectedSlot] = useState<string>(
    initialSlot || formatRackCode(rackState.config.aisles[0] || 'A', 1, 'T1')
  );
  const [showLayoutSettings, setShowLayoutSettings] = useState(false);

  // Config form
  const [aislesInput, setAislesInput] = useState(() => rackState.config.aisles.join(', '));
  const [sectionsInput, setSectionsInput] = useState(() => rackState.config.sections);
  const [tiersInput, setTiersInput] = useState(() => rackState.config.tiers);
  const [includeTopInput, setIncludeTopInput] = useState(() => rackState.config.includeTop);
  const [savingConfig, setSavingConfig] = useState(false);

  // Bulk assign state
  const [bulkCategory, setBulkCategory] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState('');
  const [onlyUnassigned, setOnlyUnassigned] = useState(false);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [isAssigning, setIsAssigning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  // Scan-to-rack state
  const [scanInput, setScanInput] = useState('');
  const [isCameraOpen, setIsCameraOpen] = useState(false);
  const [scanHistory, setScanHistory] = useState<Array<{ productName: string; code: string; time: string }>>([]);
  const scanInputRef = useRef<HTMLInputElement>(null);

  const showToast = (msg: string) => {
    setNotice(msg);
    setTimeout(() => setNotice(null), 4000);
  };

  const categories = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of products) {
      const cat = p.category || 'Lainnya';
      map.set(cat, (map.get(cat) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  }, [products]);

  const productsInSelectedSlot = useMemo(() => {
    return products.filter((p) => (rackState.assignments[p.id] || '').toUpperCase() === selectedSlot.toUpperCase());
  }, [products, rackState.assignments, selectedSlot]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      const assigned = rackState.assignments[p.id];
      if (onlyUnassigned && assigned) return false;
      if (bulkCategory && (p.category || 'Lainnya') !== bulkCategory) return false;
      if (q) {
        const hay = `${p.name} ${p.sku || ''} ${p.barcode || ''} ${p.category || ''} ${assigned || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [products, rackState.assignments, onlyUnassigned, bulkCategory, searchQuery]);

  const assignedCount = useMemo(() => Object.keys(rackState.assignments).length, [rackState.assignments]);

  if (!isOpen) return null;

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const aisles = aislesInput
      .split(/[,\s]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (aisles.length === 0) {
      alert('Minimal isi 1 lorong (mis. A, B, C, D).');
      return;
    }
    setSavingConfig(true);
    try {
      const aisleLabels: Record<string, string> = {};
      for (const a of aisles) aisleLabels[a] = `Lorong ${a}`;
      const next = await saveRackConfigOnServer({
        aisles,
        sections: Math.max(1, Math.min(20, Number(sectionsInput) || 5)),
        tiers: Math.max(1, Math.min(10, Number(tiersInput) || 5)),
        includeTop: includeTopInput,
        aisleLabels,
      });
      onRackStateChange(next);
      setShowLayoutSettings(false);
      showToast('Konfigurasi denah rak toko berhasil disimpan!');
    } finally {
      setSavingConfig(false);
    }
  };

  const handleAssignSelectedProducts = async (ids: string[], targetCode: string | null) => {
    if (ids.length === 0) return;
    setIsAssigning(true);
    try {
      const updates: Record<string, string | null> = {};
      for (const id of ids) updates[id] = targetCode;
      const next = await assignRacksOnServer(updates);
      onRackStateChange(next);
      setCheckedIds(new Set());
      sound.playScanSuccess?.();
      showToast(
        targetCode
          ? `${ids.length} produk berhasil ditempatkan di rak ${targetCode}!`
          : `Posisi rak pada ${ids.length} produk berhasil dikosongkan.`
      );
    } finally {
      setIsAssigning(false);
    }
  };

  const handleAssignWholeCategory = async () => {
    if (!bulkCategory) {
      alert('Pilih kategori terlebih dahulu.');
      return;
    }
    const targets = products.filter((p) => (p.category || 'Lainnya') === bulkCategory);
    if (targets.length === 0) return;
    if (!confirm(`Tempatkan SEMUA ${targets.length} produk kategori "${bulkCategory}" ke rak ${selectedSlot}?`)) return;
    await handleAssignSelectedProducts(targets.map((p) => p.id), selectedSlot);
  };

  const processBarcodeToRack = async (rawCode: string) => {
    const clean = rawCode.trim();
    if (!clean) return;
    const found = products.find(
      (p) =>
        p.barcode === clean ||
        p.sku === clean ||
        p.boxBarcode === clean ||
        p.midBarcode === clean ||
        p.variants?.some((v) => v.barcode === clean || v.sku === clean)
    );
    if (!found) {
      sound.playScanError?.();
      showToast(`Barcode "${clean}" tidak ditemukan di katalog produk.`);
      return;
    }
    const next = await assignRacksOnServer({ [found.id]: selectedSlot });
    onRackStateChange(next);
    sound.playScanSuccess?.();
    const nowTime = new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    setScanHistory((prev) => [{ productName: found.name, code: selectedSlot, time: nowTime }, ...prev.slice(0, 29)]);
    showToast(`✓ "${found.name}" masuk ke rak ${selectedSlot}`);
  };

  const handlePrintRackLabels = (aisleFilter?: string) => {
    const allCodes = getAllRackCodes(rackState.config).filter((c) => {
      if (!aisleFilter || aisleFilter === 'ALL') return true;
      return parseRackCode(c)?.aisle === aisleFilter;
    });
    const labelsHtml = allCodes
      .map((code) => {
        const p = parseRackCode(code);
        return `
          <div class="lbl">
            <div class="sub">${p?.isTop ? 'TUMPUKAN DUS ATAS' : `LORONG ${p?.aisle} • SEKSI ${p?.section}`}</div>
            <div class="code">${code}</div>
            <div class="foot">${p?.isTop ? `Seksi ${p.aisle}${p.section}` : `Susun ke-${p?.tierNum}`}</div>
          </div>`;
      })
      .join('');
    const html = `<!DOCTYPE html>
<html lang="id"><head><meta charset="UTF-8"><title>Stiker Kode Rak</title>
<style>
  @page { size: A4 portrait; margin: 10mm; }
  body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; }
  .lbl { border: 2px solid #0f172a; border-radius: 8px; padding: 10px 6px; text-align: center; page-break-inside: avoid; }
  .sub { font-size: 9px; font-weight: 800; color: #475569; letter-spacing: 0.4px; }
  .code { font-size: 24px; font-weight: 900; font-family: monospace; color: #dc2626; margin: 4px 0; }
  .foot { font-size: 10px; font-weight: 700; color: #0f172a; background: #f1f5f9; border-radius: 4px; padding: 2px 6px; display: inline-block; }
</style></head><body><div class="grid">${labelsHtml}</div></body></html>`;

    const iframe = document.createElement('iframe');
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
    document.body.appendChild(iframe);
    const doc = iframe.contentDocument || iframe.contentWindow?.document;
    if (!doc || !iframe.contentWindow) {
      document.body.removeChild(iframe);
      return;
    }
    doc.open();
    doc.write(html);
    doc.close();
    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      setTimeout(() => document.body.contains(iframe) && document.body.removeChild(iframe), 2000);
    }, 250);
  };

  const parsedSelected = parseRackCode(selectedSlot);

  return (
    <div
      style={{
        position: 'fixed', inset: 0, backgroundColor: 'rgba(15, 23, 42, 0.6)',
        display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 10040, padding: '14px',
      }}
      onClick={onClose}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          backgroundColor: '#ffffff', borderRadius: '16px', width: '1040px', maxWidth: '98vw',
          maxHeight: '92vh', display: 'flex', flexDirection: 'column', overflow: 'hidden',
          boxShadow: '0 25px 50px -12px rgba(0,0,0,0.32)',
        }}
      >
        {/* Header */}
        <div style={{
          padding: '15px 20px', borderBottom: '1px solid #e2e8f0',
          display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{
              width: '38px', height: '38px', borderRadius: '10px', background: '#fef2f2',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
            }}>
              <MapPin size={20} color="#dc2626" />
            </div>
            <div>
              <h3 style={{ margin: 0, fontSize: '16.5px', fontWeight: 900, color: '#0f172a' }}>
                Posisi Rak &amp; Denah Lokasi Barang
              </h3>
              <div style={{ fontSize: '12px', color: '#64748b' }}>
                {assignedCount} dari {products.length} produk sudah memiliki posisi rak • Format [Lorong][Seksi]-[Susun]
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <button
              type="button"
              onClick={() => setShowLayoutSettings((v) => !v)}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '5px',
                border: '1px solid #cbd5e1', background: showLayoutSettings ? '#0f172a' : '#f8fafc',
                color: showLayoutSettings ? '#ffffff' : '#334155',
                borderRadius: '8px', padding: '7px 11px', fontSize: '12px', fontWeight: 700, cursor: 'pointer',
              }}
            >
              <Settings2 size={14} /> Atur Denah Toko
            </button>
            <button
              type="button"
              onClick={onClose}
              style={{ border: 'none', background: '#f1f5f9', borderRadius: '8px', padding: '7px', cursor: 'pointer', color: '#475569' }}
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Sub-navigasi Tab */}
        <div style={{
          padding: '10px 20px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px',
        }}>
          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
            {([
              { id: 'MAP', label: 'Denah & Atur Massal', icon: Layers },
              { id: 'SCAN', label: 'Mode Scan-to-Rack (Keliling Rak)', icon: ScanBarcode },
              { id: 'LABELS', label: 'Cetak Stiker Kode Rak', icon: Printer },
            ] as const).map((t) => {
              const Icon = t.icon;
              const active = tab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id)}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: '6px',
                    border: active ? '1.5px solid #dc2626' : '1px solid #cbd5e1',
                    background: active ? '#dc2626' : '#ffffff',
                    color: active ? '#ffffff' : '#334155',
                    borderRadius: '9px', padding: '7px 13px', fontSize: '12px', fontWeight: 800, cursor: 'pointer',
                  }}
                >
                  <Icon size={14} /> {t.label}
                </button>
              );
            })}
          </div>
          {notice && (
            <div style={{
              display: 'inline-flex', alignItems: 'center', gap: '6px',
              background: '#ecfdf5', border: '1px solid #86efac', color: '#065f46',
              borderRadius: '8px', padding: '5px 10px', fontSize: '11.5px', fontWeight: 700,
            }}>
              <CheckCircle2 size={14} /> {notice}
            </div>
          )}
        </div>

        {/* Body */}
        <div style={{ padding: '16px 20px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {/* Panel Pengaturan Jumlah Lorong / Seksi / Susun */}
          {showLayoutSettings && (
            <form
              onSubmit={handleSaveConfig}
              style={{
                background: '#eff6ff', border: '1.5px solid #93c5fd', borderRadius: '12px', padding: '14px',
                display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '10px', alignItems: 'end',
              }}
            >
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#1e3a8a', marginBottom: '4px' }}>
                  NAMA LORONG (PISAH KOMA)
                </label>
                <input
                  type="text"
                  value={aislesInput}
                  onChange={(e) => setAislesInput(e.target.value)}
                  placeholder="A, B, C, D, KASIR"
                  style={{ width: '100%', height: '35px', borderRadius: '8px', border: '1px solid #93c5fd', padding: '0 10px', fontSize: '12.5px', fontWeight: 700 }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#1e3a8a', marginBottom: '4px' }}>
                  JUMLAH SEKSI / LORONG
                </label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={sectionsInput}
                  onChange={(e) => setSectionsInput(Number(e.target.value))}
                  style={{ width: '100%', height: '35px', borderRadius: '8px', border: '1px solid #93c5fd', padding: '0 10px', fontSize: '12.5px', fontWeight: 700 }}
                />
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#1e3a8a', marginBottom: '4px' }}>
                  JUMLAH TINGKAT / SUSUN
                </label>
                <input
                  type="number"
                  min={1}
                  max={10}
                  value={tiersInput}
                  onChange={(e) => setTiersInput(Number(e.target.value))}
                  style={{ width: '100%', height: '35px', borderRadius: '8px', border: '1px solid #93c5fd', padding: '0 10px', fontSize: '12.5px', fontWeight: 700 }}
                />
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: '7px', fontSize: '12px', fontWeight: 700, color: '#1e3a8a', height: '35px', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={includeTopInput}
                  onChange={(e) => setIncludeTopInput(e.target.checked)}
                  style={{ width: '16px', height: '16px' }}
                />
                Ada Tumpukan Dus ATAS
              </label>
              <button
                type="submit"
                disabled={savingConfig}
                style={{
                  height: '35px', borderRadius: '8px', border: 'none', background: '#2563eb', color: '#ffffff',
                  fontWeight: 800, fontSize: '12.5px', cursor: 'pointer',
                }}
              >
                {savingConfig ? 'Menyimpan...' : 'Simpan Denah'}
              </button>
            </form>
          )}

          {/* TAB 1: DENAH VISUAL & ATUR MASSAL */}
          {tab === 'MAP' && (
            <>
              <RackVisualDiagram
                config={rackState.config}
                highlightedCode={selectedSlot}
                assignments={rackState.assignments}
                onSelectSlot={(code) => setSelectedSlot(code)}
              />

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '14px' }}>
                {/* Panel Kiri: Atur Massal ke Slot Terpilih */}
                <div style={{ border: '1px solid #e2e8f0', borderRadius: '12px', padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a' }}>
                      ⚡ Atur Massal ke Rak <span style={{ color: '#dc2626', fontFamily: 'monospace' }}>{selectedSlot}</span>
                    </div>
                    <span style={{ fontSize: '11px', color: '#64748b' }}>
                      {parsedSelected?.humanLabel}
                    </span>
                  </div>

                  {/* Cara 1: 1 Klik per Kategori */}
                  <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '10px', display: 'flex', flexDirection: 'column', gap: '7px' }}>
                    <div style={{ fontSize: '11px', fontWeight: 800, color: '#334155' }}>
                      CARA 1 — 1 KLIK SEMUA ITEM DALAM 1 KATEGORI:
                    </div>
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <select
                        value={bulkCategory}
                        onChange={(e) => setBulkCategory(e.target.value)}
                        style={{ flex: 1, height: '34px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 8px', fontSize: '12px', fontWeight: 700, background: '#fff' }}
                      >
                        <option value="">-- Pilih Kategori Produk --</option>
                        {categories.map(([cat, cnt]) => (
                          <option key={cat} value={cat}>{cat} ({cnt} produk)</option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={!bulkCategory || isAssigning}
                        onClick={handleAssignWholeCategory}
                        style={{
                          height: '34px', borderRadius: '8px', border: 'none',
                          background: bulkCategory ? '#dc2626' : '#cbd5e1', color: '#fff',
                          padding: '0 12px', fontSize: '11.5px', fontWeight: 800, cursor: bulkCategory ? 'pointer' : 'not-allowed', whiteSpace: 'nowrap',
                        }}
                      >
                        Masukkan ke {selectedSlot}
                      </button>
                    </div>
                  </div>

                  {/* Cara 2: Cari & Centang Produk */}
                  <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                    <div style={{ position: 'relative', flex: 1 }}>
                      <Search size={13} color="#94a3b8" style={{ position: 'absolute', left: '9px', top: '50%', transform: 'translateY(-50%)' }} />
                      <input
                        type="text"
                        placeholder="Cari nama produk / barcode / SKU..."
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        style={{ width: '100%', height: '32px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 8px 0 28px', fontSize: '12px' }}
                      />
                    </div>
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', fontSize: '11px', fontWeight: 700, color: '#475569', whiteSpace: 'nowrap', cursor: 'pointer' }}>
                      <input type="checkbox" checked={onlyUnassigned} onChange={(e) => setOnlyUnassigned(e.target.checked)} />
                      Belum ber-rak
                    </label>
                  </div>

                  <div style={{ maxHeight: '220px', overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
                    {filteredProducts.slice(0, 120).map((p) => {
                      const checked = checkedIds.has(p.id);
                      const curRack = rackState.assignments[p.id];
                      return (
                        <label
                          key={p.id}
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px',
                            padding: '6px 10px', borderBottom: '1px solid #f1f5f9', cursor: 'pointer',
                            background: checked ? '#eff6ff' : '#ffffff', fontSize: '12px',
                          }}
                        >
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => {
                                setCheckedIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(p.id)) next.delete(p.id);
                                  else next.add(p.id);
                                  return next;
                                });
                              }}
                            />
                            <div style={{ minWidth: 0 }}>
                              <div style={{ fontWeight: 700, color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {p.name}
                              </div>
                              <div style={{ fontSize: '10px', color: '#64748b' }}>{p.category || '-'} • Stok: {p.stock}</div>
                            </div>
                          </div>
                          {curRack ? (
                            <span style={{ background: '#fee2e2', color: '#b91c1c', fontFamily: 'monospace', fontWeight: 800, fontSize: '10.5px', padding: '2px 6px', borderRadius: '5px', flexShrink: 0 }}>
                              {curRack}
                            </span>
                          ) : (
                            <span style={{ fontSize: '10px', color: '#94a3b8', flexShrink: 0 }}>Belum diatur</span>
                          )}
                        </label>
                      );
                    })}
                    {filteredProducts.length === 0 && (
                      <div style={{ textAlign: 'center', padding: '20px', color: '#94a3b8', fontSize: '12px' }}>
                        Tidak ada produk ditemukan.
                      </div>
                    )}
                  </div>

                  {checkedIds.size > 0 && (
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <button
                        type="button"
                        disabled={isAssigning}
                        onClick={() => handleAssignSelectedProducts(Array.from(checkedIds), selectedSlot)}
                        style={{
                          flex: 1, height: '36px', borderRadius: '8px', border: 'none', background: '#2563eb', color: '#fff',
                          fontWeight: 800, fontSize: '12px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
                        }}
                      >
                        <Check size={14} /> Simpan {checkedIds.size} Produk ke {selectedSlot}
                      </button>
                      <button
                        type="button"
                        disabled={isAssigning}
                        onClick={() => handleAssignSelectedProducts(Array.from(checkedIds), null)}
                        style={{
                          height: '36px', borderRadius: '8px', border: '1px solid #fecaca', background: '#fef2f2', color: '#dc2626',
                          fontWeight: 700, fontSize: '11.5px', padding: '0 10px', cursor: 'pointer',
                        }}
                      >
                        Kosongkan Rak
                      </button>
                    </div>
                  )}
                </div>

                {/* Panel Kanan: Daftar Isi Slot Terpilih */}
                <div style={{ border: '1px solid #e2e8f0', borderRadius: '12px', padding: '14px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <div style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Package size={15} color="#2563eb" />
                      Isi Rak <span style={{ fontFamily: 'monospace', color: '#dc2626' }}>{selectedSlot}</span> ({productsInSelectedSlot.length} item)
                    </div>
                  </div>
                  <div style={{ flex: 1, maxHeight: '340px', overflowY: 'auto', border: '1px solid #f1f5f9', borderRadius: '8px' }}>
                    {productsInSelectedSlot.length === 0 ? (
                      <div style={{ textAlign: 'center', padding: '32px 16px', color: '#94a3b8', fontSize: '12px' }}>
                        Belum ada produk di slot <strong>{selectedSlot}</strong>.<br />
                        Pilih kategori / centang produk di kiri, atau pakai <b>Mode Scan-to-Rack</b>.
                      </div>
                    ) : (
                      productsInSelectedSlot.map((p) => (
                        <div
                          key={p.id}
                          style={{
                            display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px',
                            padding: '8px 10px', borderBottom: '1px solid #f1f5f9', fontSize: '12px',
                          }}
                        >
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 700, color: '#0f172a' }}>{p.name}</div>
                            <div style={{ fontSize: '10.5px', color: '#64748b' }}>
                              {p.sku || p.barcode || '-'} • Stok: <strong>{p.stock} {p.unit || 'Pcs'}</strong>
                            </div>
                          </div>
                          <button
                            type="button"
                            title="Keluarkan dari rak ini"
                            onClick={() => handleAssignSelectedProducts([p.id], null)}
                            style={{ border: 'none', background: '#fef2f2', color: '#dc2626', borderRadius: '6px', padding: '5px', cursor: 'pointer' }}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </>
          )}

          {/* TAB 2: MODE SCAN-TO-RACK (KELILING RAK) */}
          {tab === 'SCAN' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <RackVisualDiagram
                config={rackState.config}
                highlightedCode={selectedSlot}
                assignments={rackState.assignments}
                onSelectSlot={(code) => {
                  setSelectedSlot(code);
                  scanInputRef.current?.focus();
                }}
              />

              <div style={{
                background: '#f8fafc', border: '1.5px solid #cbd5e1', borderRadius: '12px', padding: '14px',
                display: 'flex', flexDirection: 'column', gap: '10px',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                  <div>
                    <div style={{ fontSize: '13.5px', fontWeight: 900, color: '#0f172a' }}>
                      📷 Scan Barcode → Langsung Masuk ke <span style={{ color: '#dc2626', fontFamily: 'monospace' }}>{selectedSlot}</span>
                    </div>
                    <div style={{ fontSize: '11.5px', color: '#64748b' }}>
                      Klik kotak rak di denah atas untuk ganti susun/seksi, lalu scan barang secara beruntun!
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setIsCameraOpen(true)}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: '6px',
                      background: '#2563eb', color: '#ffffff', border: 'none', borderRadius: '9px',
                      padding: '9px 14px', fontSize: '12.5px', fontWeight: 800, cursor: 'pointer',
                    }}
                  >
                    <Camera size={15} /> Buka Kamera HP / Tablet
                  </button>
                </div>

                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await processBarcodeToRack(scanInput);
                    setScanInput('');
                    scanInputRef.current?.focus();
                  }}
                  style={{ display: 'flex', gap: '8px' }}
                >
                  <input
                    ref={scanInputRef}
                    type="text"
                    autoFocus
                    value={scanInput}
                    onChange={(e) => setScanInput(e.target.value)}
                    placeholder={`Scan barcode pakai scanner USB / ketik SKU lalu tekan Enter untuk masuk ke ${selectedSlot}...`}
                    style={{
                      flex: 1, height: '40px', borderRadius: '9px', border: '1.5px solid #2563eb',
                      padding: '0 12px', fontSize: '13px', fontWeight: 700, background: '#ffffff',
                    }}
                  />
                  <button
                    type="submit"
                    style={{
                      height: '40px', borderRadius: '9px', border: 'none', background: '#0f172a', color: '#ffffff',
                      padding: '0 16px', fontSize: '12.5px', fontWeight: 800, cursor: 'pointer',
                    }}
                  >
                    Masukkan
                  </button>
                </form>

                {scanHistory.length > 0 && (
                  <div style={{ maxHeight: '160px', overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px', background: '#ffffff' }}>
                    {scanHistory.map((h, i) => (
                      <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '7px 10px', borderBottom: '1px solid #f1f5f9', fontSize: '12px' }}>
                        <span style={{ fontWeight: 700, color: '#0f172a' }}>✓ {h.productName}</span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                          <span style={{ background: '#fee2e2', color: '#dc2626', fontFamily: 'monospace', fontWeight: 900, padding: '1px 7px', borderRadius: '5px' }}>{h.code}</span>
                          <span style={{ color: '#94a3b8', fontSize: '11px' }}>{h.time}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: CETAK STIKER KODE RAK */}
          {tab === 'LABELS' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
                <div>
                  <div style={{ fontSize: '14px', fontWeight: 800, color: '#0f172a' }}>
                    Cetak Stiker Label Kode Rak (Siap Tempel di Bibir Besi Rak)
                  </div>
                  <div style={{ fontSize: '12px', color: '#64748b' }}>
                    Total {getAllRackCodes(rackState.config).length} label kode rak ({rackState.config.aisles.length} lorong × {rackState.config.sections} seksi × {rackState.config.tiers + (rackState.config.includeTop ? 1 : 0)} tingkat).
                  </div>
                </div>
                <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => handlePrintRackLabels('ALL')}
                    style={{
                      display: 'inline-flex', alignItems: 'center', gap: '6px',
                      background: '#dc2626', color: '#ffffff', border: 'none', borderRadius: '9px',
                      padding: '9px 15px', fontSize: '12.5px', fontWeight: 800, cursor: 'pointer',
                    }}
                  >
                    <Printer size={15} /> Cetak Semua Lorong
                  </button>
                  {rackState.config.aisles.map((a) => (
                    <button
                      key={a}
                      type="button"
                      onClick={() => handlePrintRackLabels(a)}
                      style={{
                        border: '1px solid #cbd5e1', background: '#ffffff', color: '#0f172a',
                        borderRadius: '9px', padding: '8px 12px', fontSize: '12px', fontWeight: 700, cursor: 'pointer',
                      }}
                    >
                      Cetak Lorong {a}
                    </button>
                  ))}
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))', gap: '8px' }}>
                {getAllRackCodes(rackState.config).slice(0, 48).map((code) => {
                  const p = parseRackCode(code);
                  return (
                    <div key={code} style={{ border: '1.5px solid #0f172a', borderRadius: '8px', padding: '8px 6px', textAlign: 'center', background: '#ffffff' }}>
                      <div style={{ fontSize: '9px', fontWeight: 800, color: '#64748b' }}>
                        {p?.isTop ? 'DUS ATAS' : `LORONG ${p?.aisle} • SEKSI ${p?.section}`}
                      </div>
                      <div style={{ fontSize: '17px', fontWeight: 900, fontFamily: 'monospace', color: '#dc2626', margin: '2px 0' }}>
                        {code}
                      </div>
                      <div style={{ fontSize: '9.5px', fontWeight: 700, color: '#334155', background: '#f1f5f9', borderRadius: '4px', padding: '1px 5px', display: 'inline-block' }}>
                        {p?.isTop ? `Seksi ${p.aisle}${p.section}` : `Susun ${p?.tierNum}`}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Kamera Scanner untuk Mode Scan-to-Rack */}
      {isCameraOpen && (
        <Suspense fallback={null}>
          <BarcodeScannerCamera
            onScan={(code: string) => {
              processBarcodeToRack(code);
              return `Masuk ke ${selectedSlot}`;
            }}
            onClose={() => setIsCameraOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
};
