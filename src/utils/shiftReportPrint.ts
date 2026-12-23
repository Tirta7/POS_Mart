import type { ShiftSession } from './shiftAttendance';

const idr = (n: number) => 'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');
const esc = (s: string) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c] as string));

/** Cetak / simpan PDF Laporan Tutup Buku Per Shift */
export function printShiftReport(session: ShiftSession, storeName: string): void {
  const s = session.summary;
  const win = window.open('', '_blank', 'width=820,height=900');
  if (!win) {
    alert('Izinkan pop-up browser untuk mencetak laporan tutup buku shift.');
    return;
  }
  const methodRows = Object.entries(s?.methodBreakdown || {})
    .map(([m, v]) => `<tr><td>${esc(m)}</td><td style="text-align:right">${idr(v)}</td></tr>`)
    .join('');
  const varColor = !s || s.cashVariance === 0 ? '#16a34a' : '#dc2626';
  win.document.write(`<!DOCTYPE html><html lang="id"><head><meta charset="utf-8"/>
<title>Tutup Buku ${esc(session.docNo)}</title>
<style>
  @page { size: A4 portrait; margin: 14mm; }
  body { font-family: -apple-system, 'Segoe UI', Arial, sans-serif; color:#0f172a; font-size:12px; }
  h2 { margin:0 0 2px; font-size:18px; }
  .head { border-bottom:2px solid #0f172a; padding-bottom:8px; margin-bottom:12px; }
  table { width:100%; border-collapse:collapse; margin-bottom:12px; }
  td, th { padding:6px 8px; border-bottom:1px solid #e2e8f0; text-align:left; }
  th { background:#0f172a; color:#fff; }
  .tot td { font-weight:800; background:#f1f5f9; }
  .sign { display:grid; grid-template-columns:1fr 1fr; gap:40px; margin-top:36px; text-align:center; }
  .line { margin-top:56px; border-top:1px solid #0f172a; padding-top:4px; font-weight:700; }
</style></head><body>
<div class="head">
  <h2>LAPORAN TUTUP BUKU SHIFT</h2>
  <div><strong>${esc(storeName)}</strong> &nbsp;|&nbsp; No: <strong>${esc(session.docNo)}</strong> &nbsp;|&nbsp; ${esc(session.shiftLabel)}</div>
  <div>Kasir: <strong>${esc(session.employeeName)}</strong> &nbsp;|&nbsp; Buka: ${new Date(session.openedAt).toLocaleString('id-ID')} &nbsp;|&nbsp; Tutup: ${session.closedAt ? new Date(session.closedAt).toLocaleString('id-ID') : '-'}</div>
</div>
<table>
  <tr><th colspan="2">Rekonsiliasi Kas Laci</th></tr>
  <tr><td>Kas Fisik Awal${session.skipCashInput ? ' (dilewati)' : ''}</td><td style="text-align:right">${idr(s?.openingCash || 0)}</td></tr>
  <tr><td>(+) Penjualan Tunai</td><td style="text-align:right">${idr(s?.cashSales || 0)}</td></tr>
  <tr><td>(−) Pengeluaran Tunai</td><td style="text-align:right">${idr(s?.cashExpenses || 0)}</td></tr>
  <tr class="tot"><td>Kas Seharusnya</td><td style="text-align:right">${idr(s?.expectedCash || 0)}</td></tr>
  <tr><td>Kas Fisik Hasil Hitung</td><td style="text-align:right">${idr(s?.actualCash || 0)}</td></tr>
  <tr class="tot"><td>Selisih Kas</td><td style="text-align:right;color:${varColor}">${(s?.cashVariance || 0) > 0 ? '+' : ''}${idr(s?.cashVariance || 0)}</td></tr>
</table>
<table>
  <tr><th colspan="2">Ringkasan Penjualan Shift</th></tr>
  <tr><td>Jumlah Transaksi / Void</td><td style="text-align:right">${s?.transactionCount || 0} / ${s?.voidCount || 0}</td></tr>
  <tr><td>Total Penjualan</td><td style="text-align:right">${idr(s?.totalSales || 0)}</td></tr>
  <tr><td>Penjualan Non-Tunai</td><td style="text-align:right">${idr(s?.nonCashSales || 0)}</td></tr>
  <tr><td>Total Diskon</td><td style="text-align:right">${idr(s?.totalDiscount || 0)}</td></tr>
</table>
${methodRows ? `<table><tr><th>Metode Bayar</th><th style="text-align:right">Nominal</th></tr>${methodRows}</table>` : ''}
${session.closeNote ? `<div><strong>Catatan:</strong> ${esc(session.closeNote)}</div>` : ''}
<div class="sign">
  <div>Kasir<div class="line">${esc(session.closedBy || session.employeeName)}</div></div>
  <div>Mengetahui (Admin / Owner)<div class="line">&nbsp;</div></div>
</div>
<script>window.onload=()=>{window.print();};</script>
</body></html>`);
  win.document.close();
}
