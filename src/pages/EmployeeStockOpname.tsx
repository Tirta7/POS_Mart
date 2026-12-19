import React, { useEffect, useMemo, useState, lazy, Suspense } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Camera, Search, CheckCircle2, Send, LogOut, Lock,
  Flame, Shuffle, MapPin, Package, ShieldAlert, ArrowLeft, Plus, Minus, RefreshCw
} from 'lucide-react';
import { useInventoryStore } from '../store/useInventoryStore';
import { useAuthStore } from '../store/useAuthStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { loadLocalRacks, fetchRacksFromServer, type RackState } from '../utils/racks';
import {
  submitEmployeeSoReport,
  fetchSoAssignmentsFromServer,
  loadLocalSoAssignments,
  type SoMode,
  type SoAssignmentsState,
} from '../utils/soReports';
import { getSocket } from '../utils/socket';
const BarcodeScannerCamera = lazy(() => import('../components/BarcodeScannerCamera'));

function getCurrentShiftLabel(): string {
  const h = new Date().getHours();
  if (h >= 6 && h < 14) return 'Shift A (Pagi)';
  if (h >= 14 && h < 22) return 'Shift B (Siang)';
  return 'Shift C (Malam)';
}

/** Deterministic daily shuffle berdasarkan tanggal hari ini + seed agar SO Acak konsisten di hari yang sama */
function seededShuffle<T>(arr: T[], seedNum: number): T[] {
  const copy = [...arr];
  let s = seedNum || 1;
  for (let i = copy.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) % 4294967296;
    const j = s % (i + 1);
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

const EmployeeStockOpname: React.FC = () => {
  const navigate = useNavigate();
  const { products, fetchProducts } = useInventoryStore();
  const { currentUser, logout } = useAuthStore();
  const { appName } = useSettingsStore();

  const [rackState, setRackState] = useState<RackState>(() => loadLocalRacks());
  const [assignState, setAssignState] = useState<SoAssignmentsState>(() => loadLocalSoAssignments());
  const [mode, setMode] = useState<SoMode>('HIGH_RISK');
  const [selectedRack, setSelectedRack] = useState<string>('');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [counts, setCounts] = useState<Record<string, string>>({});
  const [itemNotes, setItemNotes] = useState<Record<string, string>>({});
  const [sessionNote, setSessionNote] = useState<string>('');
  const [startedAt] = useState<string>(() => new Date().toISOString());
  const [randomSeed, setRandomSeed] = useState<number>(() => {
    const d = new Date();
    return d.getFullYear() * 10000 + (d.getMonth() + 1) * 100 + d.getDate();
  });

  const [scannerOpen, setScannerOpen] = useState(false);
  const [scanFeedback, setScanFeedback] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [submittedDoc, setSubmittedDoc] = useState<{ docNo: string; count: number; submittedAt: string } | null>(null);

  useEffect(() => {
    fetchProducts();
    fetchRacksFromServer().then((st: RackState) => {
      if (st) setRackState(st);
    }).catch(() => {});
    fetchSoAssignmentsFromServer().then((st) => {
      if (st) setAssignState(st);
    }).catch(() => {});

    const socket = getSocket();
    const onAssignUpdate = (payload: any) => {
      if (payload && 'activeBatch' in payload) {
        setAssignState({
          activeBatch: payload.activeBatch || null,
          history: Array.isArray(payload.history) ? payload.history : [],
        });
      }
    };
    socket.on('so_assignments_updated', onAssignUpdate);
    return () => {
      socket.off('so_assignments_updated', onAssignUpdate);
    };
  }, []);

  // Cek apakah karyawan yg sedang login mendapat Tugas SO Acak dari Admin hari ini
  const activeBatch = assignState.activeBatch;
  const myTask = useMemo(() => {
    if (!activeBatch?.tasks || !currentUser) return null;
    return (
      activeBatch.tasks.find(
        (t) =>
          t.employeeId === currentUser.id ||
          (t.employeeName && t.employeeName.toLowerCase() === (currentUser.name || '').toLowerCase())
      ) || null
    );
  }, [activeBatch, currentUser]);

  const isLockedToTask = Boolean(activeBatch?.lockMode && myTask && myTask.status === 'PENDING');

  useEffect(() => {
    if (isLockedToTask) {
      setMode('ASSIGNED');
    } else if (mode === 'ASSIGNED' && !myTask) {
      setMode('HIGH_RISK');
    }
  }, [isLockedToTask, myTask]);

  const activeProducts = useMemo(
    () => products.filter((p) => p.isActive !== false),
    [products]
  );

  // Daftar kode rak yang sudah terisi barang
  const availableRacks = useMemo(() => {
    const set = new Set<string>();
    Object.values(rackState.assignments || {}).forEach((code) => {
      if (code) set.add(code);
    });
    return Array.from(set).sort();
  }, [rackState]);

  useEffect(() => {
    if (mode === 'RACK' && !selectedRack && availableRacks.length > 0) {
      setSelectedRack(availableRacks[0]);
    }
  }, [mode, selectedRack, availableRacks]);

  // Target daftar item berdasarkan Mode SO
  const targetProducts = useMemo(() => {
    let list = activeProducts;
    if ((isLockedToTask || mode === 'ASSIGNED') && myTask) {
      const idSet = new Set(myTask.productIds || []);
      list = activeProducts.filter((p) => idSet.has(p.id));
    } else if (mode === 'HIGH_RISK') {
      // Prioritaskan Rokok & barang dengan harga jual tertinggi (rawan hilang)
      const highRisk = [...activeProducts].sort((a, b) => {
        const aRok = (a.category || '').toUpperCase().includes('ROKOK') ? 1 : 0;
        const bRok = (b.category || '').toUpperCase().includes('ROKOK') ? 1 : 0;
        if (aRok !== bRok) return bRok - aRok;
        return (Number(b.sellingPrice) || 0) - (Number(a.sellingPrice) || 0);
      });
      list = highRisk.slice(0, 25);
    } else if (mode === 'RANDOM_SPOT') {
      list = seededShuffle(activeProducts, randomSeed).slice(0, 15);
    } else if (mode === 'RACK' && selectedRack) {
      list = activeProducts.filter((p) => rackState.assignments[p.id] === selectedRack);
    }

    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      list = list.filter(
        (p) =>
          (p.name || '').toLowerCase().includes(q) ||
          (p.sku || '').toLowerCase().includes(q) ||
          (p.barcode || '').toLowerCase().includes(q) ||
          (p.boxBarcode || '').toLowerCase().includes(q) ||
          (p.retailBarcode || '').toLowerCase().includes(q) ||
          (p.category || '').toLowerCase().includes(q)
      );
    }
    return list;
  }, [activeProducts, mode, isLockedToTask, myTask, randomSeed, selectedRack, rackState, searchQuery]);

  const countedIds = useMemo(
    () => Object.keys(counts).filter((id) => counts[id] !== '' && !isNaN(Number(counts[id]))),
    [counts]
  );

  const setQtyFor = (productId: string, val: string) => {
    const cleaned = val.replace(/[^0-9.]/g, '');
    setCounts((prev) => ({ ...prev, [productId]: cleaned }));
  };

  const bumpQty = (productId: string, delta: number) => {
    setCounts((prev) => {
      const cur = prev[productId] === '' || prev[productId] === undefined ? 0 : Number(prev[productId]) || 0;
      const next = Math.max(0, cur + delta);
      return { ...prev, [productId]: String(next) };
    });
  };

  const handleBarcodeScanned = (rawCode: string): string | null => {
    const q = rawCode.trim().toLowerCase();
    const matched = activeProducts.find(
      (p) =>
        (p.barcode && p.barcode.toLowerCase() === q) ||
        (p.boxBarcode && p.boxBarcode.toLowerCase() === q) ||
        (p.retailBarcode && p.retailBarcode.toLowerCase() === q) ||
        (p.midBarcode && p.midBarcode.toLowerCase() === q) ||
        (p.sku && p.sku.toLowerCase() === q)
    );
    if (!matched) {
      setScanFeedback(`Barcode "${rawCode}" tidak ditemukan di katalog.`);
      setTimeout(() => setScanFeedback(null), 3000);
      return null;
    }
    // Pindah ke mode FULL jika barang tidak ada di subset saat ini (kecuali jika HP terkunci ke tugas rak Admin)
    if (!targetProducts.some((p) => p.id === matched.id)) {
      if (isLockedToTask) {
        setScanFeedback(`Barang "${matched.name}" bukan termasuk rak tugas SO Anda hari ini (${myTask?.label}).`);
        setTimeout(() => setScanFeedback(null), 3500);
        setScannerOpen(false);
        return null;
      }
      setMode('FULL');
    }
    setSearchQuery(matched.name);
    bumpQty(matched.id, 1);
    setScanFeedback(`✓ ${matched.name} (+1 fisik tercatat)`);
    setTimeout(() => setScanFeedback(null), 3000);
    setScannerOpen(false);
    return matched.name;
  };

  const modeLabelMap: Record<SoMode, string> = {
    ASSIGNED: `Tugas SO Acak (${myTask?.label || 'Rak Ditugaskan'})`,
    HIGH_RISK: 'SO Harian Rawan Hilang (Rokok & High-Value)',
    RANDOM_SPOT: 'SO Acak 15 Item (Blind Spot-Check)',
    RACK: `SO Per Rak (${selectedRack || 'Semua'})`,
    FULL: 'SO Menyeluruh / Kustom',
  };

  const handleSubmitSo = async () => {
    if (countedIds.length === 0) {
      setErrorMsg('Isi minimal 1 jumlah fisik produk sebelum mengirim laporan SO ke Admin.');
      return;
    }
    setErrorMsg(null);
    setIsSubmitting(true);

    const itemsPayload = countedIds
      .map((pid) => {
        const prod = activeProducts.find((p) => p.id === pid);
        if (!prod) return null;
        return {
          productId: prod.id,
          name: prod.name,
          sku: prod.sku,
          barcode: prod.barcode,
          unit: prod.unit || 'Pcs',
          rackCode: rackState.assignments[prod.id],
          physicalQty: Math.max(0, Number(counts[pid]) || 0),
          systemQtyFallback: Number(prod.stock) || 0,
          purchasePrice: Number(prod.purchasePrice) || 0,
          sellingPrice: Number(prod.sellingPrice) || 0,
          note: itemNotes[pid] || undefined,
        };
      })
      .filter(Boolean) as any[];

    const res = await submitEmployeeSoReport({
      mode: isLockedToTask ? 'ASSIGNED' : mode,
      modeLabel: modeLabelMap[isLockedToTask ? 'ASSIGNED' : mode],
      rackFilter: mode === 'RACK' ? selectedRack : (myTask?.rackCodes?.join(', ') || undefined),
      assignmentTaskId: (isLockedToTask || mode === 'ASSIGNED') ? myTask?.id : undefined,
      blindMode: true,
      employeeId: currentUser?.id || 'STAFF',
      employeeName: currentUser?.name || 'Karyawan',
      shiftLabel: getCurrentShiftLabel(),
      startedAt,
      note: sessionNote.trim() || undefined,
      items: itemsPayload,
    });

    setIsSubmitting(false);
    if (!res.ok || !res.report) {
      setErrorMsg(res.error || 'Gagal mengirim laporan SO ke server.');
      return;
    }

    setSubmittedDoc({
      docNo: res.report.docNo,
      count: itemsPayload.length,
      submittedAt: res.report.submittedAt,
    });
    setCounts({});
    setItemNotes({});
    setSessionNote('');
  };

  if (submittedDoc) {
    return (
      <div style={{ position: 'fixed', inset: 0, overflowY: 'auto', WebkitOverflowScrolling: 'touch', background: '#f8fafc', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}>
        <div style={{ background: '#fff', borderRadius: '20px', maxWidth: '420px', width: '100%', padding: '28px 22px', textAlign: 'center', boxShadow: '0 12px 32px rgba(15,23,42,0.08)', border: '1px solid #e2e8f0' }}>
          <div style={{ width: '64px', height: '64px', borderRadius: '50%', background: '#dcfce7', color: '#16a34a', display: 'flex', alignItems: 'center', justifyContent: 'center', margin: '0 auto 14px' }}>
            <CheckCircle2 size={36} />
          </div>
          <h2 style={{ margin: '0 0 6px', fontSize: '20px', fontWeight: 900, color: '#0f172a' }}>
            Laporan SO Terkirim!
          </h2>
          <p style={{ margin: '0 0 16px', fontSize: '13px', color: '#64748b', lineHeight: 1.5 }}>
            Hasil hitung fisik Anda sudah masuk secara <strong>real-time</strong> ke halaman Audit Admin / Pemilik Toko.
          </p>
          <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '12px', fontSize: '12.5px', textAlign: 'left', display: 'flex', flexDirection: 'column', gap: '6px', marginBottom: '18px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: '#64748b' }}>No. Dokumen SO</span>
              <strong style={{ color: '#0f172a', fontFamily: 'monospace' }}>{submittedDoc.docNo}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: '#64748b' }}>Petugas</span>
              <strong style={{ color: '#0f172a' }}>{currentUser?.name || 'Karyawan'}</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: '#64748b' }}>Total Item Dihitung</span>
              <strong style={{ color: '#059669' }}>{submittedDoc.count} produk</strong>
            </div>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <span style={{ color: '#64748b' }}>Status</span>
              <strong style={{ color: '#d97706' }}>Menunggu Audit Admin</strong>
            </div>
          </div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <button
              type="button"
              onClick={() => setSubmittedDoc(null)}
              style={{ width: '100%', padding: '12px', borderRadius: '12px', border: 'none', background: '#0f172a', color: '#fff', fontWeight: 800, fontSize: '13.5px', cursor: 'pointer' }}
            >
              Mulai Sesi SO Baru
            </button>
            <Link
              to="/"
              style={{ width: '100%', padding: '11px', borderRadius: '12px', border: '1px solid #cbd5e1', background: '#fff', color: '#334155', fontWeight: 700, fontSize: '13px', textDecoration: 'none', display: 'block', boxSizing: 'border-box' }}
            >
              Kembali ke Kasir POS
            </Link>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div style={{ position: 'fixed', inset: 0, overflowY: 'auto', overflowX: 'hidden', WebkitOverflowScrolling: 'touch', overscrollBehaviorY: 'contain', background: '#f1f5f9', fontFamily: 'system-ui, -apple-system, sans-serif' }}>
      {/* TOP MOBILE HEADER */}
      <div style={{ position: 'sticky', top: 0, zIndex: 40, background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', color: '#fff', padding: '12px 14px', boxShadow: '0 4px 14px rgba(15,23,42,0.18)' }}>
        <div style={{ maxWidth: '680px', margin: '0 auto', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
            <Link to="/" style={{ width: '34px', height: '34px', borderRadius: '10px', background: 'rgba(255,255,255,0.12)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }} title="Ke Kasir POS">
              <ArrowLeft size={17} />
            </Link>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: '14px', fontWeight: 900, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                Lapor Stock Opname (Blind SO)
              </div>
              <div style={{ fontSize: '11px', color: '#94a3b8' }}>
                {appName} • <strong>{currentUser?.name || 'Karyawan'}</strong> • {getCurrentShiftLabel()}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => { logout(); navigate('/login'); }}
            title="Keluar Akun"
            style={{ border: '1px solid rgba(255,255,255,0.2)', background: 'rgba(255,255,255,0.08)', color: '#f8fafc', borderRadius: '9px', padding: '6px 10px', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
          >
            <LogOut size={13} /> Keluar
          </button>
        </div>
      </div>

      {/* BODY */}
      <div style={{ maxWidth: '680px', margin: '0 auto', padding: '12px 12px 120px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        {/* KARTU TUGAS SO ACAK DARI ADMIN (JIKA ADA) */}
        {myTask && (
          <div style={{
            background: myTask.status === 'SUBMITTED' ? '#ecfdf5' : 'linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%)',
            border: myTask.status === 'SUBMITTED' ? '1.5px solid #86efac' : '1.5px solid #60a5fa',
            borderRadius: '14px', padding: '12px 14px', display: 'flex', flexDirection: 'column', gap: '6px'
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '12px', fontWeight: 900, color: myTask.status === 'SUBMITTED' ? '#065f46' : '#1e3a8a', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                {myTask.status === 'SUBMITTED' ? <CheckCircle2 size={15} color="#059669" /> : <Lock size={14} color="#2563eb" />}
                {myTask.status === 'SUBMITTED' ? 'Tugas SO Hari Ini Sudah Selesai!' : 'Tugas SO Acak Anda Hari Ini (Dari Admin)'}
              </span>
              <span style={{
                fontSize: '10px', fontWeight: 800, padding: '2px 8px', borderRadius: '999px',
                background: myTask.status === 'SUBMITTED' ? '#16a34a' : '#2563eb', color: '#fff'
              }}>
                {myTask.status === 'SUBMITTED' ? `✓ ${myTask.submittedDocNo || 'SELESAI'}` : `${myTask.productIds.length} PRODUK`}
              </span>
            </div>
            <div style={{ fontSize: '13.5px', fontWeight: 900, color: '#0f172a' }}>
              📍 {myTask.label}
            </div>
            <div style={{ fontSize: '11.5px', color: '#475569' }}>
              {myTask.status === 'SUBMITTED'
                ? 'Laporan tugas Anda sudah terkirim real-time ke Admin. Anda juga masih bisa membuat SO tambahan di bawah bila diperlukan.'
                : isLockedToTask
                  ? 'Halaman dikunci otomatis pada rak/produk tugas Anda. Hitung semua barang di daftar ini lalu klik Kirim Laporan SO.'
                  : 'Anda dapat langsung menghitung daftar tugas ini atau memilih mode lain.'}
            </div>
          </div>
        )}

        {/* BLIND SO INFO BANNER */}
        <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '12px', padding: '10px 12px', display: 'flex', gap: '8px', alignItems: 'flex-start', fontSize: '12px', color: '#92400e' }}>
          <ShieldAlert size={17} color="#d97706" style={{ flexShrink: 0, marginTop: '1px' }} />
          <div>
            <strong>Mode Blind SO (SO Buta) Aktif:</strong> Stok sistem disembunyikan. Hitung barang fisik di rak apa adanya, lalu klik <strong>Kirim Laporan ke Admin</strong>.
          </div>
        </div>

        {/* 4 MODE SO SELECTOR (SEMBUNYIKAN JIKA TERKUNCI KE TUGAS ADMIN) */}
        {!isLockedToTask && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '8px' }}>
          {([
            { id: 'HIGH_RISK' as SoMode, icon: <Flame size={15} />, label: 'Rawan Hilang (25)', color: '#dc2626' },
            { id: 'RANDOM_SPOT' as SoMode, icon: <Shuffle size={15} />, label: 'Acak 15 Item', color: '#7c3aed' },
            { id: 'RACK' as SoMode, icon: <MapPin size={15} />, label: 'SO Per Rak', color: '#0284c7' },
            { id: 'FULL' as SoMode, icon: <Package size={15} />, label: 'Semua Barang', color: '#0f172a' },
          ]).map((m) => {
            const active = mode === m.id;
            return (
              <button
                key={m.id}
                type="button"
                onClick={() => setMode(m.id)}
                style={{
                  padding: '10px 12px', borderRadius: '11px', cursor: 'pointer',
                  border: active ? `2px solid ${m.color}` : '1px solid #cbd5e1',
                  background: active ? '#ffffff' : '#f8fafc',
                  color: active ? m.color : '#475569',
                  fontWeight: 800, fontSize: '12.5px',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
                  boxShadow: active ? '0 2px 8px rgba(15,23,42,0.08)' : 'none'
                }}
              >
                {m.icon} <span>{m.label}</span>
              </button>
            );
          })}
        </div>
        )}

        {/* SUB-CONTROL PER MODE */}
        {mode === 'RACK' && (
          <div style={{ background: '#fff', borderRadius: '12px', padding: '10px 12px', border: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '12px', fontWeight: 800, color: '#334155' }}>Pilih Kode Rak:</span>
            {availableRacks.length === 0 ? (
              <span style={{ fontSize: '12px', color: '#94a3b8' }}>Belum ada posisi rak diatur oleh Admin.</span>
            ) : (
              availableRacks.map((rk) => (
                <button
                  key={rk}
                  type="button"
                  onClick={() => setSelectedRack(rk)}
                  style={{
                    padding: '5px 11px', borderRadius: '999px', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer',
                    border: selectedRack === rk ? 'none' : '1px solid #cbd5e1',
                    background: selectedRack === rk ? '#0284c7' : '#f8fafc',
                    color: selectedRack === rk ? '#fff' : '#334155'
                  }}
                >
                  📍 {rk}
                </button>
              ))
            )}
          </div>
        )}

        {mode === 'RANDOM_SPOT' && (
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#faf5ff', border: '1px solid #e9d5ff', borderRadius: '10px', padding: '8px 12px', fontSize: '11.5px', color: '#6b21a8' }}>
            <span>15 item acak hari ini telah diundi sistem.</span>
            <button
              type="button"
              onClick={() => setRandomSeed((s) => s + 1)}
              style={{ border: '1px solid #d8b4fe', background: '#fff', color: '#7c3aed', borderRadius: '7px', padding: '4px 8px', fontSize: '11px', fontWeight: 800, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
            >
              <RefreshCw size={11} /> Acak Ulang
            </button>
          </div>
        )}

        {/* SEARCH + SCAN BARCODE KAMERA */}
        <div style={{ display: 'flex', gap: '8px' }}>
          <div style={{ position: 'relative', flex: 1 }}>
            <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Cari nama barang / barcode / SKU..."
              style={{ width: '100%', height: '42px', borderRadius: '11px', border: '1px solid #cbd5e1', padding: '0 12px 0 36px', fontSize: '13px', background: '#fff', boxSizing: 'border-box' }}
            />
          </div>
          <button
            type="button"
            onClick={() => setScannerOpen(true)}
            style={{
              height: '42px', padding: '0 14px', borderRadius: '11px', border: 'none',
              background: '#2563eb', color: '#fff', fontWeight: 800, fontSize: '12.5px',
              cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px', flexShrink: 0
            }}
          >
            <Camera size={16} /> Scan
          </button>
        </div>

        {scanFeedback && (
          <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', color: '#065f46', padding: '8px 12px', borderRadius: '10px', fontSize: '12px', fontWeight: 700 }}>
            {scanFeedback}
          </div>
        )}

        {errorMsg && (
          <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#991b1b', padding: '10px 12px', borderRadius: '10px', fontSize: '12.5px', fontWeight: 700 }}>
            {errorMsg}
          </div>
        )}

        {/* PROGRESS BAR */}
        <div style={{ background: '#fff', borderRadius: '12px', padding: '10px 14px', border: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px' }}>
          <span style={{ color: '#475569', fontWeight: 700 }}>
            Daftar Tampil: <strong>{targetProducts.length}</strong> produk
          </span>
          <span style={{ color: '#059669', fontWeight: 800 }}>
            Sudah Dihitung: {countedIds.length} produk
          </span>
        </div>

        {/* PRODUCT CARDS (BLIND COUNT — TANPA STOK SISTEM!) */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
          {targetProducts.map((p) => {
            const val = counts[p.id] ?? '';
            const isCounted = val !== '';
            const rackCode = rackState.assignments[p.id];
            return (
              <div
                key={p.id}
                style={{
                  background: '#fff',
                  borderRadius: '14px',
                  padding: '12px 14px',
                  border: isCounted ? '1.5px solid #16a34a' : '1px solid #e2e8f0',
                  boxShadow: '0 1px 3px rgba(15,23,42,0.04)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: '8px'
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px' }}>
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a', lineHeight: 1.3 }}>
                      {p.name}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', marginTop: '4px', fontSize: '11px', color: '#64748b' }}>
                      <span>{p.category || 'Umum'}</span>
                      {rackCode && (
                        <span style={{ background: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5', padding: '0 6px', borderRadius: '999px', fontWeight: 800 }}>
                          📍 {rackCode}
                        </span>
                      )}
                      <span style={{ background: '#f1f5f9', color: '#475569', padding: '0 6px', borderRadius: '999px', fontWeight: 700 }}>
                        Stok Sistem: •••
                      </span>
                    </div>
                  </div>
                  {isCounted && (
                    <span style={{ background: '#dcfce7', color: '#15803d', fontSize: '10.5px', fontWeight: 800, padding: '2px 8px', borderRadius: '999px', flexShrink: 0 }}>
                      ✓ Terhitung
                    </span>
                  )}
                </div>

                {/* INPUT QTY FISIK BESAR UNTUK JEMPOL HP */}
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <button
                    type="button"
                    onClick={() => bumpQty(p.id, -1)}
                    style={{ width: '40px', height: '40px', borderRadius: '10px', border: '1px solid #cbd5e1', background: '#f8fafc', color: '#0f172a', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0 }}
                  >
                    <Minus size={17} />
                  </button>
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder={`Jumlah fisik (${p.unit || 'Pcs'})`}
                    value={val}
                    onChange={(e) => setQtyFor(p.id, e.target.value)}
                    style={{
                      flex: 1, height: '40px', borderRadius: '10px',
                      border: isCounted ? '1.5px solid #16a34a' : '1px solid #cbd5e1',
                      textAlign: 'center', fontSize: '16px', fontWeight: 900, color: '#0f172a', background: '#fff'
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => bumpQty(p.id, 1)}
                    style={{ width: '40px', height: '40px', borderRadius: '10px', border: 'none', background: '#0f172a', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', flexShrink: 0 }}
                  >
                    <Plus size={17} />
                  </button>
                  <span style={{ fontSize: '12px', fontWeight: 700, color: '#64748b', minWidth: '38px' }}>
                    {p.unit || 'Pcs'}
                  </span>
                </div>

                {isCounted && (
                  <input
                    type="text"
                    placeholder="Catatan item (opsional, mis. kemasan penyok / kedaluwarsa)"
                    value={itemNotes[p.id] || ''}
                    onChange={(e) => setItemNotes((prev) => ({ ...prev, [p.id]: e.target.value }))}
                    style={{ width: '100%', height: '32px', borderRadius: '8px', border: '1px solid #e2e8f0', padding: '0 10px', fontSize: '11.5px', color: '#334155', boxSizing: 'border-box', background: '#f8fafc' }}
                  />
                )}
              </div>
            );
          })}
        </div>

        {/* CATATAN SESI */}
        <div style={{ background: '#fff', borderRadius: '12px', padding: '12px 14px', border: '1px solid #e2e8f0' }}>
          <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>
            CATATAN LAPORAN SO (OPSIONAL)
          </label>
          <input
            type="text"
            value={sessionNote}
            onChange={(e) => setSessionNote(e.target.value)}
            placeholder="Contoh: SO tutup shift siang, semua rak rokok sudah dicek"
            style={{ width: '100%', height: '38px', borderRadius: '9px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '12.5px', boxSizing: 'border-box' }}
          />
        </div>
      </div>

      {/* FIXED BOTTOM SUBMIT BAR */}
      <div style={{ position: 'fixed', left: 0, right: 0, bottom: 0, zIndex: 45, background: '#ffffff', borderTop: '1px solid #e2e8f0', padding: '12px 14px', boxShadow: '0 -6px 20px rgba(15,23,42,0.08)' }}>
        <div style={{ maxWidth: '680px', margin: '0 auto', display: 'flex', alignItems: 'center', gap: '10px' }}>
          <div style={{ flex: 1 }}>
            <div style={{ fontSize: '11px', color: '#64748b', fontWeight: 700 }}>SIAP DIKIRIM KE ADMIN</div>
            <div style={{ fontSize: '15px', fontWeight: 900, color: '#0f172a' }}>{countedIds.length} Produk Dihitung</div>
          </div>
          <button
            type="button"
            disabled={countedIds.length === 0 || isSubmitting}
            onClick={handleSubmitSo}
            style={{
              height: '46px', padding: '0 20px', borderRadius: '12px', border: 'none',
              background: countedIds.length > 0 ? 'linear-gradient(135deg, #059669 0%, #047857 100%)' : '#cbd5e1',
              color: '#fff', fontWeight: 800, fontSize: '13.5px',
              cursor: countedIds.length > 0 && !isSubmitting ? 'pointer' : 'not-allowed',
              display: 'inline-flex', alignItems: 'center', gap: '8px',
              boxShadow: countedIds.length > 0 ? '0 4px 12px rgba(5,150,105,0.3)' : 'none'
            }}
          >
            <Send size={16} />
            <span>{isSubmitting ? 'Mengirim...' : 'Kirim Laporan SO'}</span>
          </button>
        </div>
      </div>

      {/* SCANNER KAMERA */}
      {scannerOpen && (
        <Suspense fallback={null}>
          <BarcodeScannerCamera
            onScan={handleBarcodeScanned}
            onClose={() => setScannerOpen(false)}
          />
        </Suspense>
      )}
    </div>
  );
};

export default EmployeeStockOpname;
