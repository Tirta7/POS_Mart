import React, { useMemo, useState, useEffect } from 'react';
import { MapPin, Package } from 'lucide-react';
import { formatRackCode, parseRackCode, type RackConfig } from '../utils/racks';

interface RackVisualDiagramProps {
  config: RackConfig;
  /** Kode rak yang sedang disorot / dipilih, mis. "A2-T3" atau "A1-ATAS" */
  highlightedCode?: string | null;
  /** Map productId -> rackCode untuk menampilkan jumlah barang di tiap slot */
  assignments?: Record<string, string>;
  /** Callback saat user klik salah satu slot rak (untuk mode interaktif) */
  onSelectSlot?: (code: string) => void;
  /** Mode ringkas (misalnya saat muncul di popup bawah) */
  compact?: boolean;
  /** Mode mini-radar ultra-rapi untuk di dalam popup scan kamera (tanpa scroll, muat di HP) */
  mini?: boolean;
  /** Nama produk yang sedang ditampilkan (opsional, untuk header locator) */
  productName?: string;
}

export const RackVisualDiagram: React.FC<RackVisualDiagramProps> = ({
  config,
  highlightedCode,
  assignments,
  onSelectSlot,
  compact = false,
  mini = false,
  productName,
}) => {
  const parsedHighlight = useMemo(() => parseRackCode(highlightedCode), [highlightedCode]);
  const [activeAisle, setActiveAisle] = useState<string>(() => parsedHighlight?.aisle || config.aisles[0] || 'A');

  useEffect(() => {
    if (parsedHighlight?.aisle && config.aisles.includes(parsedHighlight.aisle)) {
      setActiveAisle(parsedHighlight.aisle);
    } else if (!config.aisles.includes(activeAisle) && config.aisles[0]) {
      setActiveAisle(config.aisles[0]);
    }
  }, [parsedHighlight?.aisle, config.aisles]);

  // Hitung jumlah produk di tiap slot & tiap lorong
  const { slotCounts, aisleCounts } = useMemo(() => {
    const sc: Record<string, number> = {};
    const ac: Record<string, number> = {};
    if (assignments) {
      for (const code of Object.values(assignments)) {
        if (!code) continue;
        const norm = String(code).trim().toUpperCase();
        sc[norm] = (sc[norm] || 0) + 1;
        const p = parseRackCode(norm);
        if (p) ac[p.aisle] = (ac[p.aisle] || 0) + 1;
      }
    }
    return { slotCounts: sc, aisleCounts: ac };
  }, [assignments]);

  const sectionList = useMemo(() => Array.from({ length: config.sections }, (_, i) => i + 1), [config.sections]);
  const tierList = useMemo(() => {
    const arr: { id: string; label: string; isTop: boolean }[] = [];
    if (config.includeTop) arr.push({ id: 'ATAS', label: 'ATAS (DUS)', isTop: true });
    for (let t = config.tiers; t >= 1; t--) {
      arr.push({ id: `T${t}`, label: `Susun ${t}`, isTop: false });
    }
    return arr;
  }, [config.tiers, config.includeTop]);

  // MODE MINI-RADAR: Proporsional, ultra-rapi, muat di layar HP 360px & popup kamera tanpa scroll!
  if (mini && parsedHighlight) {
    const targetAisle = parsedHighlight.aisle;
    return (
      <div style={{
        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px',
        background: 'linear-gradient(135deg, #fef2f2 0%, #fff7ed 100%)',
        border: '1.5px solid #fca5a5', borderRadius: '11px', padding: '8px 10px',
      }}>
        {/* Info Posisi Kiri */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', minWidth: 0, flex: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
            <span style={{
              background: '#dc2626', color: '#ffffff', fontFamily: 'monospace',
              fontWeight: 900, fontSize: '12.5px', padding: '2px 8px', borderRadius: '6px',
              display: 'inline-flex', alignItems: 'center', gap: '3px', letterSpacing: '0.4px',
            }}>
              <MapPin size={11} color="#fef08a" /> {parsedHighlight.raw}
            </span>
            <span style={{ fontSize: '10px', fontWeight: 800, color: '#991b1b', textTransform: 'uppercase' }}>
              {config.aisleLabels?.[targetAisle] || `Lorong ${targetAisle}`}
            </span>
          </div>
          <div style={{ fontSize: '11px', fontWeight: 700, color: '#7f1d1d', lineHeight: 1.25 }}>
            {parsedHighlight.isTop
              ? `Seksi ${parsedHighlight.section} • Tumpukan Dus Atas`
              : `Seksi ${parsedHighlight.section} • Susun ke-${parsedHighlight.tierNum} (dari bawah)`}
          </div>
        </div>

        {/* Mini Denah Visual Rak Kanan (Proporsional & Tanpa Scroll) */}
        <div style={{
          background: '#0f172a', borderRadius: '8px', padding: '5px 6px',
          border: '1.5px solid #334155', flexShrink: 0,
          display: 'flex', flexDirection: 'column', gap: '2.5px',
          width: `${Math.min(138, Math.max(82, config.sections * 22 + 12))}px`,
        }}>
          <div style={{
            display: 'grid', gridTemplateColumns: `repeat(${config.sections}, 1fr)`, gap: '2px',
            fontSize: '7.5px', fontWeight: 800, color: '#94a3b8', textAlign: 'center',
          }}>
            {sectionList.map((s) => (
              <span key={s} style={{ color: parsedHighlight.section === s ? '#fde047' : '#64748b' }}>
                {targetAisle}{s}
              </span>
            ))}
          </div>
          {tierList.map((tier) => (
            <div
              key={tier.id}
              style={{
                display: 'grid', gridTemplateColumns: `repeat(${config.sections}, 1fr)`, gap: '2px',
                borderBottom: tier.isTop ? '1.5px solid #64748b' : 'none',
                paddingBottom: tier.isTop ? '2px' : 0,
              }}
            >
              {sectionList.map((sec) => {
                const code = formatRackCode(targetAisle, sec, tier.id);
                const isHit = parsedHighlight.raw === code;
                return (
                  <div
                    key={code}
                    title={code}
                    style={{
                      height: tier.isTop ? '8px' : '9px',
                      borderRadius: '2px',
                      background: isHit
                        ? '#ef4444'
                        : tier.isTop
                          ? '#334155'
                          : '#1e293b',
                      border: isHit ? '1.5px solid #fef08a' : '1px solid #334155',
                      boxShadow: isHit ? '0 0 6px rgba(239,68,68,0.9)' : 'none',
                    }}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: compact ? '8px' : '10px' }}>
      {/* Header Lokasi Produk (bila dalam mode Locator / Scan) */}
      {parsedHighlight && (
        <div style={{
          display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px',
          background: 'linear-gradient(135deg, #fef2f2 0%, #fff7ed 100%)',
          border: '1.5px solid #fca5a5', borderRadius: '10px', padding: compact ? '7px 10px' : '9px 12px',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', minWidth: 0 }}>
            <div style={{
              width: compact ? '28px' : '32px', height: compact ? '28px' : '32px', borderRadius: '8px',
              background: '#dc2626', color: '#ffffff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0,
            }}>
              <MapPin size={compact ? 15 : 17} />
            </div>
            <div style={{ minWidth: 0 }}>
              {productName && (
                <div style={{ fontSize: compact ? '11.5px' : '12.5px', fontWeight: 800, color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {productName}
                </div>
              )}
              <div style={{ fontSize: compact ? '11px' : '12px', fontWeight: 700, color: '#b91c1c' }}>
                {parsedHighlight.humanLabel}
              </div>
            </div>
          </div>
          <span style={{
            background: '#dc2626', color: '#ffffff', fontFamily: 'monospace',
            fontWeight: 900, fontSize: compact ? '13px' : '15px', padding: '3px 10px', borderRadius: '7px', letterSpacing: '0.5px',
          }}>
            {parsedHighlight.raw}
          </span>
        </div>
      )}

      {/* Denah Lorong (Tampak Atas / Pilih Baris Rak) */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
        <span style={{ fontSize: '10.5px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase', marginRight: '2px' }}>
          Lorong:
        </span>
        {config.aisles.map((aisle) => {
          const isCurrent = activeAisle === aisle;
          const isTargetAisle = parsedHighlight?.aisle === aisle;
          const count = aisleCounts[aisle] || 0;
          return (
            <button
              key={aisle}
              type="button"
              onClick={() => setActiveAisle(aisle)}
              style={{
                display: 'inline-flex', alignItems: 'center', gap: '5px',
                padding: compact ? '4px 9px' : '5px 11px',
                borderRadius: '8px',
                border: isCurrent ? '1.5px solid #0f172a' : isTargetAisle ? '1.5px solid #dc2626' : '1px solid #cbd5e1',
                background: isCurrent ? '#0f172a' : isTargetAisle ? '#fef2f2' : '#ffffff',
                color: isCurrent ? '#ffffff' : isTargetAisle ? '#dc2626' : '#334155',
                fontSize: compact ? '11px' : '12px', fontWeight: 800, cursor: 'pointer',
              }}
            >
              {isTargetAisle && <MapPin size={11} color={isCurrent ? '#fca5a5' : '#dc2626'} />}
              <span>{config.aisleLabels?.[aisle] || `Lorong ${aisle}`}</span>
              {!compact && count > 0 && (
                <span style={{
                  fontSize: '10px', fontWeight: 800, padding: '1px 5px', borderRadius: '999px',
                  background: isCurrent ? 'rgba(255,255,255,0.18)' : '#e2e8f0',
                  color: isCurrent ? '#ffffff' : '#475569',
                }}>
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* Ilustrasi Tampak Depan Rak Besi / Gondola */}
      <div style={{
        background: '#1e293b',
        borderRadius: '12px',
        padding: compact ? '8px' : '12px',
        border: '2px solid #334155',
        overflowX: 'auto',
      }}>
        {/* Header Kolom Seksi */}
        <div style={{
          display: 'grid',
          gridTemplateColumns: `${compact ? '52px' : '76px'} repeat(${config.sections}, minmax(${compact ? '42px' : '64px'}, 1fr))`,
          gap: '4px',
          marginBottom: '6px',
        }}>
          <div style={{ fontSize: '9.5px', fontWeight: 800, color: '#94a3b8', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            TINGKAT
          </div>
          {sectionList.map((sec) => (
            <div key={sec} style={{
              textAlign: 'center', fontSize: compact ? '10px' : '11px', fontWeight: 800,
              color: parsedHighlight?.aisle === activeAisle && parsedHighlight?.section === sec ? '#fde047' : '#cbd5e1',
              background: '#0f172a', borderRadius: '6px', padding: '3px 4px',
            }}>
              Seksi {activeAisle}{sec}
            </div>
          ))}
        </div>

        {/* Baris Susun Rak (ATAS -> T5 -> ... -> T1) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '4px' }}>
          {tierList.map((tier) => (
            <div
              key={tier.id}
              style={{
                display: 'grid',
                gridTemplateColumns: `${compact ? '52px' : '76px'} repeat(${config.sections}, minmax(${compact ? '42px' : '64px'}, 1fr))`,
                gap: '4px',
                borderBottom: tier.isTop ? '3px solid #64748b' : '2px solid #475569',
                paddingBottom: '4px',
              }}
            >
              {/* Label Susun di Kiri */}
              <div style={{
                display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center',
                fontSize: compact ? '9px' : '10px', fontWeight: 800,
                color: tier.isTop ? '#fbbf24' : '#cbd5e1',
                background: tier.isTop ? 'rgba(251,191,36,0.12)' : 'rgba(255,255,255,0.05)',
                borderRadius: '6px', padding: '4px 3px',
              }}>
                {tier.isTop ? '📦 ATAS' : tier.label}
              </div>

              {/* Kotak-Kotak Slot di Seksi 1..N */}
              {sectionList.map((sec) => {
                const code = formatRackCode(activeAisle, sec, tier.id);
                const isHit = parsedHighlight?.raw === code;
                const itemCount = slotCounts[code] || 0;
                const clickable = Boolean(onSelectSlot);
                return (
                  <button
                    key={code}
                    type="button"
                    disabled={!clickable}
                    onClick={() => onSelectSlot?.(code)}
                    style={{
                      position: 'relative',
                      minHeight: compact ? '34px' : '48px',
                      borderRadius: '7px',
                      border: isHit
                        ? '2px solid #fef08a'
                        : tier.isTop
                          ? '1px dashed #94a3b8'
                          : '1px solid #475569',
                      background: isHit
                        ? 'linear-gradient(135deg, #dc2626 0%, #ef4444 100%)'
                        : itemCount > 0
                          ? (tier.isTop ? '#3b2f1c' : '#273549')
                          : (tier.isTop ? '#1e2430' : '#0f172a'),
                      color: isHit ? '#ffffff' : itemCount > 0 ? '#e2e8f0' : '#64748b',
                      cursor: clickable ? 'pointer' : 'default',
                      display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                      gap: '2px', padding: '3px',
                      boxShadow: isHit ? '0 0 0 3px rgba(239,68,68,0.45)' : 'none',
                      transition: 'all 0.14s ease',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: '3px', fontFamily: 'monospace', fontWeight: 900, fontSize: compact ? '10px' : '11px' }}>
                      {isHit && <MapPin size={compact ? 11 : 12} color="#fef08a" />}
                      <span>{code}</span>
                    </div>
                    {!compact && (
                      <div style={{ fontSize: '9.5px', fontWeight: 700, opacity: isHit ? 0.95 : 0.78, display: 'flex', alignItems: 'center', gap: '2px' }}>
                        {isHit ? (
                          <span>POSISI ITEM</span>
                        ) : itemCount > 0 ? (
                          <><Package size={9} /> {itemCount} item</>
                        ) : (
                          <span>Kosong</span>
                        )}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        {/* Kaki Bawah / Lantai */}
        <div style={{
          marginTop: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '4px',
          fontSize: '10px', color: '#94a3b8', fontWeight: 700, padding: '0 4px',
        }}>
          <span>⬛ LANTAI TOKO ({config.aisleLabels?.[activeAisle] || `Lorong ${activeAisle}`})</span>
          <span>T1 = Bawah • T{config.tiers} = Atas{config.includeTop ? ' • ATAS = Tumpukan Dus' : ''}</span>
        </div>
      </div>
    </div>
  );
};
