import React, { useEffect, useMemo, useState } from 'react';
import {
  ClipboardCheck, Copy, Check, RefreshCw, CheckCircle2,
  Printer, Smartphone, Eye, RotateCcw, ExternalLink,
  Shuffle, Users, Lock, Unlock, X, UserCheck
} from 'lucide-react';
import {
  fetchSoReportsFromServer,
  loadLocalSoReports,
  reviewSoReportOnServer,
  fetchSoAssignmentsFromServer,
  loadLocalSoAssignments,
  createSoAssignmentBatchOnServer,
  reassignSoTaskOnServer,
  clearSoAssignmentsOnServer,
  generateRandomSoTasks,
  type SoReport,
  type SoAssignmentsState,
  type SoAssignmentStrategy,
  type SoEmployeeTask,
} from '../utils/soReports';
import { loadLocalRacks, fetchRacksFromServer, type RackState } from '../utils/racks';
import { getSocket } from '../utils/socket';
import { recordStockMutation, makeDocNo, type MutationLine } from '../utils/stockMutation';
import { useInventoryStore } from '../store/useInventoryStore';
import { useAuthStore } from '../store/useAuthStore';
import { useSettingsStore } from '../store/useSettingsStore';

interface Props {
  totalOmzetPeriod: number;
}

const formatIDR = (n: number) => 'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');

export const SoAuditAdminTab: React.FC<Props> = ({ totalOmzetPeriod }) => {
  const { appName } = useSettingsStore();
  const { currentUser, employees, fetchEmployees } = useAuthStore();
  const { products, fetchProducts } = useInventoryStore();

  const [reports, setReports] = useState<SoReport[]>(() => loadLocalSoReports());
  const [assignState, setAssignState] = useState<SoAssignmentsState>(() => loadLocalSoAssignments());
  const [rackState, setRackState] = useState<RackState>(() => loadLocalRacks());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tolerancePct, setTolerancePct] = useState<number>(() => {
    const saved = Number(localStorage.getItem('pos_so_nbh_tolerance_pct'));
    return Number.isFinite(saved) && saved >= 0 ? saved : 0.2;
  });
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [liveBanner, setLiveBanner] = useState<string | null>(null);
  const [isActionLoading, setIsActionLoading] = useState(false);
  const [reviewNoteInput, setReviewNoteInput] = useState('');

  // Modal Acak Penugasan SO Multi-Karyawan
  const [assignModalOpen, setAssignModalOpen] = useState(false);
  const [selectedEmpIds, setSelectedEmpIds] = useState<string[]>([]);
  const [assignStrategy, setAssignStrategy] = useState<SoAssignmentStrategy>('RACK_SECTION');
  const [assignLockMode, setAssignLockMode] = useState(true);
  const [previewTasks, setPreviewTasks] = useState<SoEmployeeTask[]>([]);
  const [isSavingAssign, setIsSavingAssign] = useState(false);
  const [reassignTaskId, setReassignTaskId] = useState<string | null>(null);

  const employeeSoUrl = typeof window !== 'undefined' ? `${window.location.origin}/so` : '/so';

  const activeEmployees = useMemo(
    () => employees.filter((e) => e.isActive !== false),
    [employees]
  );

  const refreshReports = async () => {
    const [list, assign] = await Promise.all([
      fetchSoReportsFromServer(),
      fetchSoAssignmentsFromServer(),
    ]);
    setReports(list);
    setAssignState(assign);
    if (!selectedId && list.length > 0) {
      setSelectedId(list[0].id);
    }
  };

  useEffect(() => {
    void refreshReports();
    void fetchEmployees();
    void fetchProducts();
    fetchRacksFromServer().then((st) => {
      if (st) setRackState(st);
    }).catch(() => {});

    const socket = getSocket();
    const onSoUpdate = (payload: any) => {
      if (Array.isArray(payload?.reports)) {
        setReports(payload.reports);
      } else {
        void refreshReports();
      }
      if (payload?.latestReport) {
        const lr: SoReport = payload.latestReport;
        setLiveBanner(`Laporan SO baru masuk real-time dari ${lr.employeeName} (${lr.docNo} • ${lr.summary.totalItems} item)`);
        setTimeout(() => setLiveBanner(null), 6000);
      }
    };
    const onAssignUpdate = (payload: any) => {
      if (payload && ('activeBatch' in payload)) {
        setAssignState({
          activeBatch: payload.activeBatch || null,
          history: Array.isArray(payload.history) ? payload.history : [],
        });
      }
    };
    socket.on('so_reports_updated', onSoUpdate);
    socket.on('so_assignments_updated', onAssignUpdate);
    return () => {
      socket.off('so_reports_updated', onSoUpdate);
      socket.off('so_assignments_updated', onAssignUpdate);
    };
  }, []);

  const openAssignModal = () => {
    const defaultIds = activeEmployees.map((e) => e.id);
    setSelectedEmpIds(defaultIds);
    const prevBatch = assignState.activeBatch || assignState.history[0] || null;
    const generated = generateRandomSoTasks({
      employees: activeEmployees,
      products,
      rackAssignments: rackState.assignments || {},
      strategy: assignStrategy,
      previousBatch: prevBatch,
    });
    setPreviewTasks(generated);
    setAssignModalOpen(true);
  };

  const regeneratePreview = (
    nextEmpIds: string[] = selectedEmpIds,
    nextStrategy: SoAssignmentStrategy = assignStrategy
  ) => {
    const chosen = activeEmployees.filter((e) => nextEmpIds.includes(e.id));
    const prevBatch = assignState.activeBatch || assignState.history[0] || null;
    const generated = generateRandomSoTasks({
      employees: chosen,
      products,
      rackAssignments: rackState.assignments || {},
      strategy: nextStrategy,
      previousBatch: prevBatch,
    });
    setPreviewTasks(generated);
  };

  const handlePublishAssignments = async () => {
    if (previewTasks.length === 0) {
      alert('Pilih minimal 1 karyawan dan pastikan sudah ada produk aktif.');
      return;
    }
    setIsSavingAssign(true);
    const res = await createSoAssignmentBatchOnServer({
      createdBy: currentUser?.name || 'Administrator',
      strategy: assignStrategy,
      lockMode: assignLockMode,
      tasks: previewTasks,
    });
    setIsSavingAssign(false);
    if (!res.ok) {
      alert(res.error || 'Gagal membagikan tugas SO.');
      return;
    }
    if (res.state) setAssignState(res.state);
    setAssignModalOpen(false);
    setLiveBanner(`Tugas SO Acak berhasil dibagikan ke ${previewTasks.length} karyawan secara real-time!`);
    setTimeout(() => setLiveBanner(null), 6000);
  };

  const handleReassignEmployee = async (taskId: string, newEmpId: string) => {
    const emp = activeEmployees.find((e) => e.id === newEmpId);
    if (!emp) return;
    const res = await reassignSoTaskOnServer(taskId, {
      employeeId: emp.id,
      employeeName: emp.name,
      employeeRole: emp.role,
      shift: emp.shift,
    });
    if (res.ok && res.state) {
      setAssignState(res.state);
      setLiveBanner(`Tugas berhasil dialihkan ke ${emp.name}.`);
      setTimeout(() => setLiveBanner(null), 4000);
    }
    setReassignTaskId(null);
  };

  const handleCloseAssignmentBatch = async () => {
    if (!window.confirm('Tutup sesi penugasan SO aktif? Karyawan akan kembali bisa memilih mode SO bebas.')) return;
    const res = await clearSoAssignmentsOnServer();
    if (res.ok && res.state) {
      setAssignState(res.state);
      setLiveBanner('Sesi penugasan SO aktif telah ditutup.');
      setTimeout(() => setLiveBanner(null), 4000);
    }
  };

  const selectedReport = useMemo(
    () => reports.find((r) => r.id === selectedId) || reports[0] || null,
    [reports, selectedId]
  );

  // KPI Keseluruhan & Rumus Shrinkage Rate ala Indomaret
  const stats = useMemo(() => {
    const pendingCount = reports.filter((r) => r.status === 'PENDING_REVIEW').length;
    const totalMinusHpp = reports.reduce((s, r) => s + (r.summary?.minusValueHpp || 0), 0);
    const totalMinusRetail = reports.reduce((s, r) => s + (r.summary?.minusValueRetail || 0), 0);
    const totalPlusHpp = reports.reduce((s, r) => s + (r.summary?.plusValueHpp || 0), 0);
    const shrinkagePct = totalOmzetPeriod > 0 ? (totalMinusHpp / totalOmzetPeriod) * 100 : 0;
    const toleranceAllowance = Math.round(totalOmzetPeriod * (tolerancePct / 100));
    const nbhChargeable = Math.max(0, totalMinusHpp - toleranceAllowance);
    const healthLevel: 'SEHAT' | 'WASPADA' | 'BAHAYA' =
      shrinkagePct <= 0.3 ? 'SEHAT' : shrinkagePct <= 0.8 ? 'WASPADA' : 'BAHAYA';
    return {
      pendingCount,
      totalMinusHpp,
      totalMinusRetail,
      totalPlusHpp,
      shrinkagePct,
      toleranceAllowance,
      nbhChargeable,
      healthLevel,
    };
  }, [reports, totalOmzetPeriod, tolerancePct]);

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(employeeSoUrl);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 3000);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = employeeSoUrl;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
      setCopiedUrl(true);
      setTimeout(() => setCopiedUrl(false), 3000);
    }
  };

  const handleApproveAndAdjustStock = async (rep: SoReport) => {
    const diffItems = rep.items.filter((it) => Math.abs(it.varianceQty) > 0.0001);
    const okConfirm = window.confirm(
      diffItems.length > 0
        ? `Setujui laporan ${rep.docNo} (${rep.employeeName}) dan sesuaikan stok sistem untuk ${diffItems.length} item yang berselisih?`
        : `Setujui laporan ${rep.docNo} (${rep.employeeName})? Semua stok sudah cocok 100%.`
    );
    if (!okConfirm) return;

    setIsActionLoading(true);
    try {
      let adjDocNo: string | undefined;
      if (diffItems.length > 0) {
        adjDocNo = makeDocNo('OPN');
        const lines: MutationLine[] = diffItems.map((it) => ({
          productId: it.productId,
          name: it.name,
          unit: it.unit,
          qty: it.varianceQty,
          purchasePrice: it.purchasePrice,
        }));
        await recordStockMutation(
          'ADJUSTMENT',
          adjDocNo,
          lines,
          `Audit SO ${rep.docNo} oleh ${rep.employeeName} (Disetujui ${currentUser?.name || 'Admin'})`
        );
        await fetchProducts();
      }
      const res = await reviewSoReportOnServer(rep.id, {
        status: 'APPROVED_ADJUSTED',
        reviewerName: currentUser?.name || 'Administrator',
        reviewNote: reviewNoteInput.trim() || 'Disetujui & stok sistem telah disesuaikan.',
        adjustmentDocNo: adjDocNo,
      });
      if (res.reports) setReports(res.reports);
      setReviewNoteInput('');
      setLiveBanner(`Laporan ${rep.docNo} disetujui${adjDocNo ? ` & Mutasi Penyesuaian ${adjDocNo} tercatat` : ''}!`);
      setTimeout(() => setLiveBanner(null), 5000);
    } catch (err: any) {
      alert(err?.message || 'Gagal menyetujui laporan SO.');
    } finally {
      setIsActionLoading(false);
    }
  };

  const handleMarkStatus = async (rep: SoReport, status: 'REVIEWED' | 'RECOUNT_REQUESTED') => {
    setIsActionLoading(true);
    const res = await reviewSoReportOnServer(rep.id, {
      status,
      reviewerName: currentUser?.name || 'Administrator',
      reviewNote:
        reviewNoteInput.trim() ||
        (status === 'RECOUNT_REQUESTED' ? 'Diminta hitung ulang fisik pada item berselisih.' : 'Sudah diperiksa Admin tanpa perubahan stok.'),
    });
    if (res.reports) setReports(res.reports);
    setReviewNoteInput('');
    setIsActionLoading(false);
  };

  const handlePrintBeritaAcara = (rep: SoReport) => {
    const win = window.open('', '_blank', 'width=960,height=720');
    if (!win) {
      alert('Izinkan pop-up browser untuk mencetak PDF Berita Acara SO.');
      return;
    }
    const rowsHtml = rep.items
      .map(
        (it, i) => `
      <tr>
        <td style="text-align:center">${i + 1}</td>
        <td><strong>${it.name}</strong>${it.rackCode ? ` <small>[Rak ${it.rackCode}]</small>` : ''}${it.note ? `<br/><small style="color:#64748b">Ket: ${it.note}</small>` : ''}</td>
        <td style="text-align:center">${it.systemQty} ${it.unit}</td>
        <td style="text-align:center"><strong>${it.physicalQty} ${it.unit}</strong></td>
        <td style="text-align:center;font-weight:800;color:${it.varianceQty < 0 ? '#dc2626' : it.varianceQty > 0 ? '#2563eb' : '#16a34a'}">
          ${it.varianceQty > 0 ? '+' : ''}${it.varianceQty}
        </td>
        <td style="text-align:right;font-weight:700;color:${it.varianceHpp < 0 ? '#dc2626' : '#0f172a'}">${formatIDR(it.varianceHpp)}</td>
        <td style="text-align:center">${it.varianceQty < 0 ? 'MINUS (NBH)' : it.varianceQty > 0 ? 'PLUS' : 'SESUAI'}</td>
      </tr>`
      )
      .join('');

    win.document.write(`<!DOCTYPE html>
<html lang="id"><head><meta charset="utf-8"/>
<title>Berita Acara SO & NBH — ${rep.docNo}</title>
<style>
  @page { size: A4 portrait; margin: 14mm; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif; color: #0f172a; font-size: 11px; }
  h2 { margin: 0 0 4px 0; font-size: 16px; }
  .head { display: flex; justify-content: space-between; border-bottom: 2px solid #0f172a; padding-bottom: 8px; margin-bottom: 12px; }
  .grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 12px; }
  .box { border: 1px solid #cbd5e1; border-radius: 6px; padding: 8px; background: #f8fafc; }
  .box .k { font-size: 9.5px; color: #64748b; font-weight: 700; text-transform: uppercase; }
  .box .v { font-size: 14px; font-weight: 900; margin-top: 2px; }
  table { width: 100%; border-collapse: collapse; font-size: 10.5px; }
  th { background: #0f172a; color: #fff; padding: 6px; text-align: left; }
  td { border-bottom: 1px solid #e2e8f0; padding: 5px 6px; }
  .sign { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; margin-top: 32px; text-align: center; }
  .line { margin-top: 56px; border-top: 1px solid #0f172a; padding-top: 4px; font-weight: 700; }
</style></head><body>
  <div class="head">
    <div>
      <h2>BERITA ACARA STOCK OPNAME (BLIND SO) &amp; NBH</h2>
      <div><strong>${appName || 'POS MART'}</strong> &nbsp;|&nbsp; No. Dokumen: <strong>${rep.docNo}</strong></div>
      <div>Mode: ${rep.modeLabel} &nbsp;|&nbsp; Petugas: <strong>${rep.employeeName}</strong> (${rep.shiftLabel || '-'})</div>
    </div>
    <div style="text-align:right">
      <div>Waktu Submit: ${new Date(rep.submittedAt).toLocaleString('id-ID')}</div>
      <div>Status: <strong>${rep.status}</strong></div>
    </div>
  </div>
  <div class="grid">
    <div class="box"><div class="k">Total Item Dicek</div><div class="v">${rep.summary.totalItems} item</div></div>
    <div class="box"><div class="k">Sesuai / Plus / Minus</div><div class="v">${rep.summary.matchedCount} / ${rep.summary.plusCount} / ${rep.summary.minusCount}</div></div>
    <div class="box"><div class="k">Total Minus (HPP / NBH)</div><div class="v" style="color:#dc2626">${formatIDR(rep.summary.minusValueHpp)}</div></div>
    <div class="box"><div class="k">Total Minus (Harga Jual)</div><div class="v" style="color:#b45309">${formatIDR(rep.summary.minusValueRetail)}</div></div>
  </div>
  <table>
    <thead><tr>
      <th style="text-align:center;width:30px">No</th><th>Nama Produk</th><th style="text-align:center">Stok Sistem</th>
      <th style="text-align:center">Stok Fisik</th><th style="text-align:center">Selisih</th><th style="text-align:right">Nilai HPP</th><th style="text-align:center">Status</th>
    </tr></thead>
    <tbody>${rowsHtml}</tbody>
  </table>
  <div class="sign">
    <div>
      <div>Pelaksana Stock Opname,</div>
      <div class="line">${rep.employeeName}</div>
    </div>
    <div>
      <div>Mengetahui / Pemeriksa (Owner / Admin),</div>
      <div class="line">${rep.reviewerName || currentUser?.name || 'Administrator'}</div>
    </div>
  </div>
  <script>window.onload = () => { window.print(); };</script>
</body></html>`);
    win.document.close();
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: '4px', paddingBottom: '28px' }}>
      {liveBanner && (
        <div style={{ background: '#ecfdf5', border: '1.5px solid #86efac', color: '#065f46', padding: '10px 14px', borderRadius: '10px', fontSize: '12.5px', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
          <CheckCircle2 size={16} color="#059669" />
          <span>{liveBanner}</span>
        </div>
      )}

      {/* BANNER LINK HP KARYAWAN (/so) */}
      <div style={{
        background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)',
        borderRadius: '14px', padding: '16px 20px', color: '#fff',
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', flexShrink: 0
      }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <span style={{ fontSize: '10.5px', fontWeight: 800, background: '#dc2626', padding: '2px 8px', borderRadius: '999px' }}>
              LIVE BLIND SO • ALA INDOMARET
            </span>
            <span style={{ fontSize: '11px', color: '#94a3b8' }}>Stok sistem tersembunyi di HP karyawan, laporan masuk real-time ke Admin</span>
          </div>
          <h3 style={{ margin: '6px 0 3px', fontSize: '17px', fontWeight: 900 }}>
            Audit Stock Opname &amp; NBH (Nota Barang Hilang)
          </h3>
          <div style={{ fontSize: '12px', color: '#cbd5e1', display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
            <Smartphone size={14} color="#38bdf8" />
            <span>Link HP Karyawan:</span>
            <code style={{ background: 'rgba(255,255,255,0.1)', padding: '2px 8px', borderRadius: '6px', color: '#38bdf8', fontWeight: 700 }}>
              {employeeSoUrl}
            </code>
          </div>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={openAssignModal}
            style={{
              height: '36px', padding: '0 14px', borderRadius: '9px', border: 'none',
              background: '#dc2626', color: '#fff', fontSize: '12px', fontWeight: 800,
              cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px',
              boxShadow: '0 2px 10px rgba(220,38,38,0.35)'
            }}
          >
            <Shuffle size={14} />
            <span>Acak Tugas SO Karyawan</span>
          </button>
          <button
            type="button"
            onClick={handleCopyUrl}
            style={{
              height: '36px', padding: '0 13px', borderRadius: '9px', border: 'none',
              background: copiedUrl ? '#16a34a' : '#2563eb', color: '#fff', fontSize: '12px', fontWeight: 800,
              cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px'
            }}
          >
            {copiedUrl ? <Check size={14} /> : <Copy size={14} />}
            <span>{copiedUrl ? 'Link Tersalin!' : 'Salin Link HP Karyawan'}</span>
          </button>
          <a
            href="/so"
            target="_blank"
            rel="noreferrer"
            style={{
              height: '36px', padding: '0 13px', borderRadius: '9px', border: '1px solid #475569',
              background: '#334155', color: '#fff', fontSize: '12px', fontWeight: 700,
              textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px'
            }}
          >
            <ExternalLink size={14} /> Buka Halaman SO
          </a>
          <button
            type="button"
            onClick={() => void refreshReports()}
            style={{
              height: '36px', padding: '0 12px', borderRadius: '9px', border: '1px solid #475569',
              background: '#1e293b', color: '#fff', fontSize: '12px', fontWeight: 700,
              cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '5px'
            }}
          >
            <RefreshCw size={13} /> Segarkan
          </button>
        </div>
      </div>

      {/* 4 KARTU KPI SHRINKAGE & NBH ALA INDOMARET */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px', flexShrink: 0 }}>
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px 16px' }}>
          <div style={{ fontSize: '11px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>LAPORAN SO MASUK</div>
          <div style={{ fontSize: '22px', fontWeight: 900, color: '#0f172a', marginTop: '4px' }}>{reports.length} Sesi</div>
          <div style={{ fontSize: '11.5px', color: stats.pendingCount > 0 ? '#d97706' : '#059669', fontWeight: 700, marginTop: '3px' }}>
            {stats.pendingCount > 0 ? `${stats.pendingCount} menunggu review Admin` : 'Semua laporan sudah direview'}
          </div>
        </div>

        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px 16px' }}>
          <div style={{ fontSize: '11px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>TOTAL MINUS / BARANG HILANG</div>
          <div style={{ fontSize: '21px', fontWeight: 900, color: stats.totalMinusHpp > 0 ? '#dc2626' : '#059669', marginTop: '4px' }}>
            {formatIDR(stats.totalMinusHpp)}
          </div>
          <div style={{ fontSize: '11px', color: '#64748b', marginTop: '3px' }}>
            Nilai Ecer: <strong>{formatIDR(stats.totalMinusRetail)}</strong> • Plus: <strong style={{ color: '#2563eb' }}>+{formatIDR(stats.totalPlusHpp)}</strong>
          </div>
        </div>

        <div style={{
          background: stats.healthLevel === 'SEHAT' ? '#ecfdf5' : stats.healthLevel === 'WASPADA' ? '#fffbeb' : '#fef2f2',
          border: `1.5px solid ${stats.healthLevel === 'SEHAT' ? '#a7f3d0' : stats.healthLevel === 'WASPADA' ? '#fde68a' : '#fecaca'}`,
          borderRadius: '14px', padding: '14px 16px'
        }}>
          <div style={{ fontSize: '11px', fontWeight: 800, color: '#475569', textTransform: 'uppercase' }}>SHRINKAGE RATE (RUMUS RITEL)</div>
          <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px', marginTop: '4px' }}>
            <span style={{ fontSize: '22px', fontWeight: 900, color: stats.healthLevel === 'SEHAT' ? '#059669' : stats.healthLevel === 'WASPADA' ? '#d97706' : '#dc2626' }}>
              {stats.shrinkagePct.toFixed(2)}%
            </span>
            <span style={{
              fontSize: '10px', fontWeight: 800, padding: '2px 7px', borderRadius: '999px',
              background: stats.healthLevel === 'SEHAT' ? '#16a34a' : stats.healthLevel === 'WASPADA' ? '#d97706' : '#dc2626',
              color: '#fff'
            }}>
              {stats.healthLevel}
            </span>
          </div>
          <div style={{ fontSize: '10.5px', color: '#64748b', marginTop: '3px' }}>
            Sehat ≤ 0,3% • Waspada 0,3–0,8% • Bahaya &gt; 0,8%
          </div>
        </div>

        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '14px 16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontSize: '11px', fontWeight: 800, color: '#64748b', textTransform: 'uppercase' }}>NBH DI ATAS TOLERANSI</span>
            <label style={{ fontSize: '10.5px', color: '#475569', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '4px' }}>
              Tol:
              <input
                type="number"
                step="0.1"
                min={0}
                max={5}
                value={tolerancePct}
                onChange={(e) => {
                  const v = Math.max(0, Number(e.target.value) || 0);
                  setTolerancePct(v);
                  localStorage.setItem('pos_so_nbh_tolerance_pct', String(v));
                }}
                style={{ width: '58px', height: '22px', borderRadius: '5px', border: '1px solid #cbd5e1', textAlign: 'center', fontSize: '11px', fontWeight: 800 }}
              />%
            </label>
          </div>
          <div style={{ fontSize: '21px', fontWeight: 900, color: stats.nbhChargeable > 0 ? '#dc2626' : '#059669', marginTop: '4px' }}>
            {formatIDR(stats.nbhChargeable)}
          </div>
          <div style={{ fontSize: '11px', color: '#64748b', marginTop: '3px' }}>
            Batas toleransi ({tolerancePct}% omzet): <strong>{formatIDR(stats.toleranceAllowance)}</strong>
          </div>
        </div>
      </div>

      {/* PAPAN MONITORING PENUGASAN SO ACAK HARI INI (LIVE MULTI-KARYAWAN) */}
      {assignState.activeBatch && (
        <div style={{ background: '#fff', border: '1.5px solid #cbd5e1', borderRadius: '14px', padding: '14px 16px', flexShrink: 0 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '12px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '13.5px', fontWeight: 900, color: '#0f172a', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                  <Users size={16} color="#dc2626" /> Papan Penugasan SO Acak Aktif ({assignState.activeBatch.dateStr})
                </span>
                <span style={{ fontSize: '10.5px', fontWeight: 800, padding: '2px 8px', borderRadius: '999px', background: '#eff6ff', color: '#1d4ed8' }}>
                  {assignState.activeBatch.tasks.filter((t) => t.status === 'SUBMITTED').length} / {assignState.activeBatch.tasks.length} Karyawan Selesai
                </span>
                <span style={{ fontSize: '10.5px', fontWeight: 800, padding: '2px 8px', borderRadius: '999px', background: assignState.activeBatch.lockMode ? '#fef2f2' : '#f1f5f9', color: assignState.activeBatch.lockMode ? '#b91c1c' : '#475569', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                  {assignState.activeBatch.lockMode ? <><Lock size={10} /> HP Karyawan Terkunci</> : <><Unlock size={10} /> Mode Bebas</>}
                </span>
              </div>
              <div style={{ fontSize: '11.5px', color: '#64748b', marginTop: '2px' }}>
                Dibagikan oleh <strong>{assignState.activeBatch.createdBy}</strong> • Otomatis tampil di HP masing-masing karyawan saat membuka <code>/so</code>.
              </div>
            </div>
            <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={openAssignModal}
                style={{ height: '30px', padding: '0 10px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#fff', color: '#0f172a', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
              >
                <Shuffle size={12} /> Acak Ulang
              </button>
              <button
                type="button"
                onClick={handleCloseAssignmentBatch}
                style={{ height: '30px', padding: '0 10px', borderRadius: '8px', border: '1px solid #fecaca', background: '#fff1f2', color: '#dc2626', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer' }}
              >
                Tutup Sesi Tugas
              </button>
            </div>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: '8px' }}>
            {assignState.activeBatch.tasks.map((task) => {
              const isDone = task.status === 'SUBMITTED';
              return (
                <div
                  key={task.id}
                  onClick={() => {
                    if (task.submittedReportId) setSelectedId(task.submittedReportId);
                  }}
                  style={{
                    borderRadius: '11px',
                    padding: '10px 12px',
                    border: isDone ? '1.5px solid #86efac' : '1px solid #e2e8f0',
                    background: isDone ? '#f0fdf4' : '#f8fafc',
                    cursor: task.submittedReportId ? 'pointer' : 'default',
                    display: 'flex', flexDirection: 'column', gap: '5px'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontWeight: 800, fontSize: '12.5px', color: '#0f172a' }}>
                      {task.employeeName}
                    </span>
                    <span style={{
                      fontSize: '9.5px', fontWeight: 800, padding: '2px 7px', borderRadius: '999px',
                      background: isDone ? '#16a34a' : '#e2e8f0',
                      color: isDone ? '#fff' : '#475569'
                    }}>
                      {isDone ? '✓ SELESAI' : 'BELUM SUBMIT'}
                    </span>
                  </div>
                  <div style={{ fontSize: '11.5px', fontWeight: 700, color: '#0284c7' }}>
                    📍 {task.label} ({task.productIds.length} produk)
                  </div>
                  {isDone ? (
                    <div style={{ fontSize: '11px', color: (task.minusCount || 0) > 0 ? '#dc2626' : '#15803d', fontWeight: 700 }}>
                      {task.submittedDocNo} • {(task.minusCount || 0) > 0 ? `▼ ${task.minusCount} Minus (${formatIDR(task.minusValueHpp || 0)})` : 'Semua Cocok 100%'}
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginTop: '2px' }} onClick={(e) => e.stopPropagation()}>
                      {reassignTaskId === task.id ? (
                        <select
                          autoFocus
                          defaultValue={task.employeeId}
                          onChange={(e) => handleReassignEmployee(task.id, e.target.value)}
                          onBlur={() => setReassignTaskId(null)}
                          style={{ width: '100%', height: '26px', borderRadius: '6px', border: '1px solid #2563eb', fontSize: '11px', fontWeight: 700 }}
                        >
                          {activeEmployees.map((emp) => (
                            <option key={emp.id} value={emp.id}>{emp.name} (Shift {emp.shift || 'A'})</option>
                          ))}
                        </select>
                      ) : (
                        <>
                          <span style={{ fontSize: '10.5px', color: '#64748b' }}>Shift {task.shift || '-'}</span>
                          <button
                            type="button"
                            onClick={() => setReassignTaskId(task.id)}
                            style={{ border: 'none', background: 'transparent', color: '#2563eb', fontSize: '11px', fontWeight: 800, cursor: 'pointer', padding: 0 }}
                          >
                            Tukar Karyawan
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* MASTER-DETAIL DAFTAR LAPORAN SO & RINCIAN PER ITEM */}
      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(280px, 0.9fr) minmax(0, 1.6fr)', gap: '14px', flexShrink: 0 }}>
        {/* KIRI: DAFTAR LAPORAN MASUK */}
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '14px', overflow: 'hidden', display: 'flex', flexDirection: 'column', maxHeight: '520px' }}>
          <div style={{ padding: '11px 14px', borderBottom: '1px solid #f1f5f9', fontWeight: 800, fontSize: '13px', color: '#0f172a', background: '#fafbfc', display: 'flex', justifyContent: 'space-between' }}>
            <span>Riwayat Laporan SO Karyawan</span>
            <span style={{ color: '#64748b', fontSize: '11.5px' }}>{reports.length}</span>
          </div>
          <div style={{ overflowY: 'auto', flex: 1 }}>
            {reports.length === 0 ? (
              <div style={{ padding: '28px 16px', textAlign: 'center', color: '#94a3b8', fontSize: '12.5px' }}>
                <ClipboardCheck size={28} style={{ margin: '0 auto 8px', opacity: 0.5 }} />
                <div>Belum ada laporan SO masuk.</div>
                <div style={{ fontSize: '11.5px', marginTop: '4px' }}>Bagikan link <strong>/so</strong> ke HP karyawan untuk mulai Blind SO harian.</div>
              </div>
            ) : reports.map((r) => {
              const active = selectedReport?.id === r.id;
              const statusCfg =
                r.status === 'APPROVED_ADJUSTED' ? { bg: '#dcfce7', color: '#15803d', label: 'DISETUJUI & DISESUAIKAN' }
                : r.status === 'REVIEWED' ? { bg: '#dbeafe', color: '#1d4ed8', label: 'DIPERIKSA' }
                : r.status === 'RECOUNT_REQUESTED' ? { bg: '#fee2e2', color: '#b91c1c', label: 'HITUNG ULANG' }
                : { bg: '#fef3c7', color: '#b45309', label: 'BARU • PERLU AUDIT' };
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setSelectedId(r.id)}
                  style={{
                    width: '100%', textAlign: 'left', padding: '12px 14px', border: 'none',
                    borderBottom: '1px solid #f1f5f9', cursor: 'pointer',
                    background: active ? '#eff6ff' : '#ffffff',
                    borderLeft: active ? '4px solid #2563eb' : '4px solid transparent'
                  }}
                >
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px' }}>
                    <span style={{ fontFamily: 'monospace', fontWeight: 800, fontSize: '12px', color: '#0f172a' }}>{r.docNo}</span>
                    <span style={{ fontSize: '9.5px', fontWeight: 800, padding: '2px 7px', borderRadius: '999px', background: statusCfg.bg, color: statusCfg.color }}>
                      {statusCfg.label}
                    </span>
                  </div>
                  <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#1e293b', marginTop: '4px' }}>
                    {r.employeeName} <span style={{ fontWeight: 600, color: '#64748b', fontSize: '11px' }}>• {r.shiftLabel || 'Shift'}</span>
                  </div>
                  <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>
                    {new Date(r.submittedAt).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })} • {r.summary.totalItems} item
                  </div>
                  <div style={{ display: 'flex', gap: '8px', marginTop: '5px', fontSize: '11px', fontWeight: 800 }}>
                    <span style={{ color: '#16a34a' }}>✓ {r.summary.matchedCount}</span>
                    {r.summary.minusCount > 0 && <span style={{ color: '#dc2626' }}>▼ {r.summary.minusCount} Minus ({formatIDR(r.summary.minusValueHpp)})</span>}
                    {r.summary.plusCount > 0 && <span style={{ color: '#2563eb' }}>▲ {r.summary.plusCount} Plus</span>}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* KANAN: DETAIL AUDIT LAPORAN TERPILIH */}
        <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '14px', overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          {!selectedReport ? (
            <div style={{ padding: '48px 20px', textAlign: 'center', color: '#94a3b8', fontSize: '13px' }}>
              Pilih salah satu laporan SO di sebelah kiri untuk melihat perbandingan Stok Sistem vs Fisik.
            </div>
          ) : (
            <>
              <div style={{ padding: '12px 16px', borderBottom: '1px solid #f1f5f9', background: '#fafbfc', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <div>
                  <div style={{ fontWeight: 900, fontSize: '14px', color: '#0f172a' }}>
                    Detail Audit {selectedReport.docNo} — {selectedReport.employeeName}
                  </div>
                  <div style={{ fontSize: '11.5px', color: '#64748b' }}>
                    {selectedReport.modeLabel} • Submit: {new Date(selectedReport.submittedAt).toLocaleString('id-ID')}
                    {selectedReport.note ? ` • Catatan: "${selectedReport.note}"` : ''}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => handlePrintBeritaAcara(selectedReport)}
                  style={{
                    height: '32px', padding: '0 12px', borderRadius: '8px', border: '1px solid #cbd5e1',
                    background: '#fff', color: '#0f172a', fontSize: '11.5px', fontWeight: 800,
                    cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '5px'
                  }}
                >
                  <Printer size={13} /> Cetak PDF Berita Acara
                </button>
              </div>

              <div style={{ overflowX: 'auto', maxHeight: '340px', overflowY: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '12px' }}>
                  <thead>
                    <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b', fontSize: '10.5px', textTransform: 'uppercase', position: 'sticky', top: 0 }}>
                      <th style={{ padding: '9px 12px', textAlign: 'left' }}>Produk</th>
                      <th style={{ padding: '9px 10px', textAlign: 'center' }}>Stok Sistem</th>
                      <th style={{ padding: '9px 10px', textAlign: 'center' }}>Fisik (HP)</th>
                      <th style={{ padding: '9px 10px', textAlign: 'center' }}>Selisih</th>
                      <th style={{ padding: '9px 12px', textAlign: 'right' }}>Nilai HPP</th>
                      <th style={{ padding: '9px 10px', textAlign: 'center' }}>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedReport.items.map((it) => {
                      const isMinus = it.varianceQty < 0;
                      const isPlus = it.varianceQty > 0;
                      return (
                        <tr key={it.productId} style={{ borderBottom: '1px solid #f1f5f9', background: isMinus ? '#fff5f5' : isPlus ? '#f0f9ff' : '#fff' }}>
                          <td style={{ padding: '8px 12px' }}>
                            <div style={{ fontWeight: 700, color: '#0f172a' }}>{it.name}</div>
                            <div style={{ fontSize: '10px', color: '#64748b' }}>
                              {it.rackCode ? `📍 Rak ${it.rackCode} • ` : ''}{it.sku || it.barcode || ''}
                              {it.note ? ` • "${it.note}"` : ''}
                            </div>
                          </td>
                          <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 700, color: '#475569' }}>{it.systemQty} {it.unit}</td>
                          <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 900, color: '#0f172a' }}>{it.physicalQty} {it.unit}</td>
                          <td style={{ padding: '8px 10px', textAlign: 'center', fontWeight: 900, color: isMinus ? '#dc2626' : isPlus ? '#2563eb' : '#16a34a' }}>
                            {it.varianceQty > 0 ? '+' : ''}{it.varianceQty}
                          </td>
                          <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: 800, color: isMinus ? '#dc2626' : isPlus ? '#2563eb' : '#64748b', whiteSpace: 'nowrap' }}>
                            {it.varianceHpp === 0 ? 'Rp 0' : `${it.varianceHpp > 0 ? '+' : ''}${formatIDR(it.varianceHpp)}`}
                          </td>
                          <td style={{ padding: '8px 10px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                            <span style={{
                              fontSize: '10px', fontWeight: 800, padding: '2px 7px', borderRadius: '999px',
                              background: isMinus ? '#fee2e2' : isPlus ? '#dbeafe' : '#dcfce7',
                              color: isMinus ? '#b91c1c' : isPlus ? '#1d4ed8' : '#15803d'
                            }}>
                              {isMinus ? 'MINUS (NBH)' : isPlus ? 'PLUS' : 'SESUAI'}
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* AKSI REVIEW ADMIN */}
              <div style={{ padding: '12px 16px', borderTop: '1px solid #e2e8f0', background: '#f8fafc', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {selectedReport.status === 'PENDING_REVIEW' ? (
                  <>
                    <input
                      type="text"
                      value={reviewNoteInput}
                      onChange={(e) => setReviewNoteInput(e.target.value)}
                      placeholder="Catatan Admin / keputusan NBH (opsional)..."
                      style={{ width: '100%', height: '34px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '12px', background: '#fff', boxSizing: 'border-box' }}
                    />
                    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        disabled={isActionLoading}
                        onClick={() => handleApproveAndAdjustStock(selectedReport)}
                        style={{
                          padding: '8px 14px', borderRadius: '9px', border: 'none',
                          background: '#059669', color: '#fff', fontSize: '12px', fontWeight: 800,
                          cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px'
                        }}
                      >
                        <CheckCircle2 size={14} /> Setujui &amp; Sesuaikan Stok Sistem
                      </button>
                      <button
                        type="button"
                        disabled={isActionLoading}
                        onClick={() => handleMarkStatus(selectedReport, 'REVIEWED')}
                        style={{
                          padding: '8px 12px', borderRadius: '9px', border: '1px solid #cbd5e1',
                          background: '#fff', color: '#334155', fontSize: '12px', fontWeight: 700,
                          cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '5px'
                        }}
                      >
                        <Eye size={13} /> Tandai Diperiksa Saja
                      </button>
                      <button
                        type="button"
                        disabled={isActionLoading}
                        onClick={() => handleMarkStatus(selectedReport, 'RECOUNT_REQUESTED')}
                        style={{
                          padding: '8px 12px', borderRadius: '9px', border: '1px solid #fecaca',
                          background: '#fff1f2', color: '#dc2626', fontSize: '12px', fontWeight: 700,
                          cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '5px'
                        }}
                      >
                        <RotateCcw size={13} /> Minta Hitung Ulang
                      </button>
                    </div>
                  </>
                ) : (
                  <div style={{ fontSize: '12px', color: '#334155', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                    <div>
                      <strong>Status:</strong> {selectedReport.status} • Diperiksa oleh <strong>{selectedReport.reviewerName || 'Admin'}</strong>
                      {selectedReport.adjustmentDocNo ? <> • Dok. Mutasi: <code style={{ fontWeight: 800 }}>{selectedReport.adjustmentDocNo}</code></> : null}
                      {selectedReport.reviewNote ? <div style={{ color: '#64748b', marginTop: '2px' }}>Catatan: "{selectedReport.reviewNote}"</div> : null}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      </div>

      {/* MODAL ACAK PENUGASAN SO MULTI-KARYAWAN */}
      {assignModalOpen && (
        <div
          style={{
            position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(15,23,42,0.6)',
            display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px'
          }}
          onClick={() => setAssignModalOpen(false)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            style={{
              background: '#fff', borderRadius: '18px', maxWidth: '760px', width: '100%',
              maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden',
              boxShadow: '0 20px 50px rgba(15,23,42,0.3)'
            }}
          >
            <div style={{ padding: '16px 20px', borderBottom: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#0f172a', color: '#fff' }}>
              <div>
                <div style={{ fontSize: '15px', fontWeight: 900, display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Shuffle size={17} color="#f87171" /> Acak Penugasan SO Multi-Karyawan (Anti-Kolusi)
                </div>
                <div style={{ fontSize: '11.5px', color: '#94a3b8', marginTop: '2px' }}>
                  Sistem otomatis membagi rak/produk ke semua karyawan hadir tanpa bentrok &amp; menghindari rak sesi sebelumnya.
                </div>
              </div>
              <button type="button" onClick={() => setAssignModalOpen(false)} style={{ border: 'none', background: 'rgba(255,255,255,0.12)', color: '#fff', width: '32px', height: '32px', borderRadius: '8px', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <X size={16} />
              </button>
            </div>

            <div style={{ padding: '16px 20px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {/* 1. PILIH KARYAWAN HADIR */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '6px' }}>
                  <span style={{ fontSize: '12.5px', fontWeight: 800, color: '#0f172a' }}>
                    1. Pilih Karyawan Masuk ({selectedEmpIds.length} / {activeEmployees.length} dipilih)
                  </span>
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    <button
                      type="button"
                      onClick={() => {
                        const all = activeEmployees.map((e) => e.id);
                        setSelectedEmpIds(all);
                        regeneratePreview(all, assignStrategy);
                      }}
                      style={{ padding: '4px 9px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#f8fafc', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}
                    >
                      Pilih Semua
                    </button>
                    {(['A', 'B', 'C'] as const).map((sh) => (
                      <button
                        key={sh}
                        type="button"
                        onClick={() => {
                          const byShift = activeEmployees.filter((e) => (e.shift || 'A') === sh).map((e) => e.id);
                          setSelectedEmpIds(byShift);
                          regeneratePreview(byShift, assignStrategy);
                        }}
                        style={{ padding: '4px 9px', borderRadius: '6px', border: '1px solid #cbd5e1', background: '#fff', fontSize: '11px', fontWeight: 700, cursor: 'pointer' }}
                      >
                        Shift {sh}
                      </button>
                    ))}
                  </div>
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: '6px', maxHeight: '150px', overflowY: 'auto', padding: '2px' }}>
                  {activeEmployees.map((emp) => {
                    const checked = selectedEmpIds.includes(emp.id);
                    return (
                      <label
                        key={emp.id}
                        style={{
                          display: 'flex', alignItems: 'center', gap: '8px', padding: '7px 10px',
                          borderRadius: '9px', cursor: 'pointer', fontSize: '12px', fontWeight: 700,
                          border: checked ? '1.5px solid #2563eb' : '1px solid #e2e8f0',
                          background: checked ? '#eff6ff' : '#fff', color: '#0f172a'
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            const next = checked
                              ? selectedEmpIds.filter((id) => id !== emp.id)
                              : [...selectedEmpIds, emp.id];
                            setSelectedEmpIds(next);
                            regeneratePreview(next, assignStrategy);
                          }}
                        />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{emp.name}</div>
                          <div style={{ fontSize: '10px', color: '#64748b', fontWeight: 600 }}>{emp.role} • Shift {emp.shift || 'A'}</div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* 2. METODE PEMBAGIAN ACAK */}
              <div>
                <div style={{ fontSize: '12.5px', fontWeight: 800, color: '#0f172a', marginBottom: '8px' }}>
                  2. Metode Pembagian Acak
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '8px' }}>
                  {([
                    { id: 'RACK_SECTION' as SoAssignmentStrategy, title: 'Acak Per Rak Utama', desc: 'Bagi per rak (A1, A2, B1). Jika karyawan > rak, otomatis dipecah merata.' },
                    { id: 'RACK_SLOT' as SoAssignmentStrategy, title: 'Acak Per Tingkat / Slot', desc: 'Bagi per tingkat rak (A1-T1, A1-T2). Cocok untuk 10+ karyawan.' },
                    { id: 'EQUAL_ITEMS' as SoAssignmentStrategy, title: 'Bagi Rata Semua Produk', desc: 'Acak seluruh produk aktif & bagi rata tanpa bentrok.' },
                  ]).map((opt) => {
                    const active = assignStrategy === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => {
                          setAssignStrategy(opt.id);
                          regeneratePreview(selectedEmpIds, opt.id);
                        }}
                        style={{
                          textAlign: 'left', padding: '10px 12px', borderRadius: '10px', cursor: 'pointer',
                          border: active ? '2px solid #dc2626' : '1px solid #cbd5e1',
                          background: active ? '#fef2f2' : '#fff'
                        }}
                      >
                        <div style={{ fontSize: '12.5px', fontWeight: 800, color: active ? '#b91c1c' : '#0f172a' }}>{opt.title}</div>
                        <div style={{ fontSize: '11px', color: '#64748b', marginTop: '2px' }}>{opt.desc}</div>
                      </button>
                    );
                  })}
                </div>

                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '10px', fontSize: '12px', fontWeight: 700, color: '#334155', cursor: 'pointer' }}>
                  <input type="checkbox" checked={assignLockMode} onChange={(e) => setAssignLockMode(e.target.checked)} />
                  <span>Kunci tampilan HP karyawan (<code>/so</code>) hanya pada rak/produk yang ditugaskan hari ini</span>
                </label>
              </div>

              {/* 3. PREVIEW HASIL ACAK */}
              <div>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <span style={{ fontSize: '12.5px', fontWeight: 800, color: '#0f172a' }}>
                    3. Preview Hasil Pengacakan ({previewTasks.length} karyawan kebagian tugas)
                  </span>
                  <button
                    type="button"
                    onClick={() => regeneratePreview(selectedEmpIds, assignStrategy)}
                    style={{ padding: '5px 10px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#fff', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '5px' }}
                  >
                    <Shuffle size={12} /> Kocok Ulang
                  </button>
                </div>
                {previewTasks.length === 0 ? (
                  <div style={{ padding: '18px', borderRadius: '10px', background: '#f8fafc', border: '1px dashed #cbd5e1', textAlign: 'center', color: '#64748b', fontSize: '12px' }}>
                    Pilih minimal 1 karyawan di atas untuk melihat pembagian tugas.
                  </div>
                ) : (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: '7px', maxHeight: '190px', overflowY: 'auto' }}>
                    {previewTasks.map((t) => (
                      <div key={t.id} style={{ padding: '8px 10px', borderRadius: '9px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                        <div style={{ fontSize: '12px', fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '5px' }}>
                          <UserCheck size={13} color="#16a34a" /> {t.employeeName}
                        </div>
                        <div style={{ fontSize: '11px', color: '#0284c7', fontWeight: 700, marginTop: '2px' }}>
                          📍 {t.label}
                        </div>
                        <div style={{ fontSize: '10.5px', color: '#64748b' }}>
                          {t.productIds.length} produk wajib dihitung
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div style={{ padding: '12px 20px', borderTop: '1px solid #e2e8f0', background: '#f8fafc', display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
              <button
                type="button"
                onClick={() => setAssignModalOpen(false)}
                style={{ padding: '9px 14px', borderRadius: '9px', border: '1px solid #cbd5e1', background: '#fff', color: '#334155', fontSize: '12.5px', fontWeight: 700, cursor: 'pointer' }}
              >
                Batal
              </button>
              <button
                type="button"
                disabled={isSavingAssign || previewTasks.length === 0}
                onClick={handlePublishAssignments}
                style={{
                  padding: '9px 18px', borderRadius: '9px', border: 'none',
                  background: previewTasks.length === 0 ? '#94a3b8' : '#dc2626', color: '#fff',
                  fontSize: '12.5px', fontWeight: 800, cursor: previewTasks.length === 0 ? 'not-allowed' : 'pointer',
                  display: 'inline-flex', alignItems: 'center', gap: '6px'
                }}
              >
                <Shuffle size={14} /> {isSavingAssign ? 'Membagikan...' : `Bagikan ke ${previewTasks.length} Karyawan (Real-Time)`}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default SoAuditAdminTab;
