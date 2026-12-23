import React, { useState, useMemo } from 'react';
import * as XLSX from 'xlsx';
import {
  Landmark, Plus, ArrowLeftRight, Edit3, Trash2, Download,
  CheckCircle2, AlertCircle, Wallet, X, Scale, RefreshCw, Search, FileText
} from 'lucide-react';
import { useSettingsStore } from '../store/useSettingsStore';
import { ensureAdminOtp } from '../utils/adminOtp';
import type { SalesTransaction } from '../types';
import type { OperationalExpense } from '../utils/expenses';
import {
  AUTO_PAYMENT_METHODS,
  ACCOUNT_COLORS,
  computeAccountsLedger,
  createCashAccountOnServer,
  updateCashAccountOnServer,
  deleteCashAccountOnServer,
  createCashEntryOnServer,
  deleteCashEntryOnServer,
  type CashAccount,
  type CashManualEntry,
} from '../utils/cashAccounts';

interface Props {
  accounts: CashAccount[];
  entries: CashManualEntry[];
  sales: SalesTransaction[];
  expenses: OperationalExpense[];
  onAccountsChange: (next: CashAccount[]) => void;
  onEntriesChange: (next: CashManualEntry[]) => void;
}

const formatIDR = (n: number) => 'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');

const formatLedgerDate = (ymd: string, timestamp?: number, source?: string) => {
  const tsValid = typeof timestamp === 'number' && Number.isFinite(timestamp) && timestamp > 0 && source !== 'SALDO_AWAL';
  const d = tsValid ? new Date(timestamp!) : new Date(`${ymd}T00:00:00`);
  if (isNaN(d.getTime())) return { dateLabel: ymd, timeLabel: '' };
  const dateLabel = d.toLocaleDateString('id-ID', { day: '2-digit', month: 'short', year: 'numeric' });
  const timeLabel = tsValid && (d.getHours() !== 0 || d.getMinutes() !== 0)
    ? `${d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' })} WIB`
    : '';
  return { dateLabel, timeLabel };
};

export const CashAccountsTab: React.FC<Props> = ({
  accounts,
  entries,
  sales,
  expenses,
  onAccountsChange,
  onEntriesChange,
}) => {
  const todayStr = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })();

  // Filter buku mutasi
  const [selectedAccountId, setSelectedAccountId] = useState<string>('ALL');
  const [selectedSourceFilter, setSelectedSourceFilter] = useState<string>('ALL');
  const [ledgerSearch, setLedgerSearch] = useState<string>('');
  const [ledgerStartDate, setLedgerStartDate] = useState<string>('');
  const [ledgerEndDate, setLedgerEndDate] = useState<string>('');
  const [syncingAccountId, setSyncingAccountId] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  // Rekonsiliasi (Cek Saldo m-Banking per rekening)
  const [reconcileInputs, setReconcileInputs] = useState<Record<string, string>>({});

  // Form Tambah / Edit Rekening
  const [showAccForm, setShowAccForm] = useState<boolean>(accounts.length === 0);
  const [editingAccId, setEditingAccId] = useState<string | null>(null);
  const [accName, setAccName] = useState('');
  const [accType, setAccType] = useState<'CASH' | 'BANK' | 'EWALLET'>('BANK');
  const [accBankName, setAccBankName] = useState('');
  const [accNumber, setAccNumber] = useState('');
  const [accInitial, setAccInitial] = useState('');
  const [accStartDate, setAccStartDate] = useState(todayStr);
  const [accAutoMethods, setAccAutoMethods] = useState<string[]>(['QRIS', 'TRANSFER']);
  const [accColor, setAccColor] = useState('#2563eb');
  const [isSavingAcc, setIsSavingAcc] = useState(false);

  // Form Mutasi Manual (Transfer / Setor Modal / Tarik Prive)
  const [entryType, setEntryType] = useState<'TRANSFER' | 'DEPOSIT' | 'WITHDRAW'>('TRANSFER');
  const [entryFromId, setEntryFromId] = useState<string>('');
  const [entryToId, setEntryToId] = useState<string>('');
  const [entryAmount, setEntryAmount] = useState<string>('');
  const [entryDate, setEntryDate] = useState<string>(todayStr);
  const [entryTitle, setEntryTitle] = useState<string>('');
  const [entryNote, setEntryNote] = useState<string>('');
  const [isSavingEntry, setIsSavingEntry] = useState(false);

  const { summaries, ledgerRows, totalBalanceAll } = useMemo(
    () => computeAccountsLedger(accounts, entries, sales, expenses),
    [accounts, entries, sales, expenses]
  );

  const visibleLedger = useMemo(() => {
    const q = ledgerSearch.trim().toLowerCase();
    return ledgerRows.filter(r => {
      if (selectedAccountId !== 'ALL' && r.accountId !== selectedAccountId) return false;
      if (selectedSourceFilter !== 'ALL' && r.source !== selectedSourceFilter) return false;
      if (ledgerStartDate && r.date < ledgerStartDate) return false;
      if (ledgerEndDate && r.date > ledgerEndDate) return false;
      if (q) {
        const hay = `${r.accountName} ${r.title} ${r.note || ''} ${r.source}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [ledgerRows, selectedAccountId, selectedSourceFilter, ledgerStartDate, ledgerEndDate, ledgerSearch]);

  const filteredTotals = useMemo(() => {
    let totalIn = 0;
    let totalOut = 0;
    for (const r of visibleLedger) {
      if (r.source === 'SALDO_AWAL') continue;
      totalIn += Number(r.credit || 0);
      totalOut += Number(r.debit || 0);
    }
    return { totalIn, totalOut, net: totalIn - totalOut };
  }, [visibleLedger]);

  // Sinkronisasi 1-klik: buat mutasi penyesuaian otomatis agar saldo sistem = saldo aktual m-Banking / fisik laci
  const handleSyncBalance = async (acc: CashAccount, currentBalance: number, actualNum: number) => {
    const diff = actualNum - currentBalance;
    if (diff === 0) return;
    const otpOk = await ensureAdminOtp({
      scope: 'DATA_MUTATION',
      actionLabel: `Sinkronisasi Saldo Rekening ${acc.name} (${formatIDR(actualNum)})`,
    });
    if (!otpOk) return;
    const isCash = acc.type === 'CASH';
    const confirmMsg = diff > 0
      ? `Saldo ${isCash ? 'fisik laci' : 'm-Banking'} ${acc.name} lebih besar ${formatIDR(diff)}.\n\nCatat mutasi MASUK penyesuaian +${formatIDR(diff)} agar saldo langsung 100% sama (${formatIDR(actualNum)})?`
      : `Saldo ${isCash ? 'fisik laci' : 'm-Banking'} ${acc.name} lebih kecil ${formatIDR(Math.abs(diff))} (mis. biaya admin bank / selisih laci).\n\nCatat mutasi KELUAR penyesuaian −${formatIDR(Math.abs(diff))} agar saldo langsung 100% sama (${formatIDR(actualNum)})?`;
    if (!confirm(confirmMsg)) return;

    setSyncingAccountId(acc.id);
    try {
      const next = await createCashEntryOnServer({
        date: todayStr,
        type: diff > 0 ? 'DEPOSIT' : 'WITHDRAW',
        fromAccountId: diff < 0 ? acc.id : null,
        toAccountId: diff > 0 ? acc.id : null,
        amount: Math.abs(diff),
        title: `Penyesuaian Saldo ${isCash ? 'Fisik Laci' : 'm-Banking'} (${acc.name})`,
        note: `Sinkronisasi saldo dari ${formatIDR(currentBalance)} menjadi ${formatIDR(actualNum)}`,
      });
      onEntriesChange(next);
      setReconcileInputs(prev => ({ ...prev, [acc.id]: '' }));
      showToast(`Saldo "${acc.name}" berhasil disinkronkan menjadi ${formatIDR(actualNum)} (100% sama)!`);
    } finally {
      setSyncingAccountId(null);
    }
  };

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  };

  const resetAccForm = () => {
    setEditingAccId(null);
    setAccName('');
    setAccType('BANK');
    setAccBankName('');
    setAccNumber('');
    setAccInitial('');
    setAccStartDate(todayStr);
    setAccAutoMethods([]);
    setAccColor('#2563eb');
  };

  const handleEditAcc = async (acc: CashAccount) => {
    const otpOk = await ensureAdminOtp({
      scope: 'DATA_MUTATION',
      actionLabel: `Edit Rekening / Kas: ${acc.name}`,
    });
    if (!otpOk) return;
    setEditingAccId(acc.id);
    setAccName(acc.name);
    setAccType(acc.type);
    setAccBankName(acc.bankName || '');
    setAccNumber(acc.accountNumber || '');
    setAccInitial(String(Math.round(acc.initialBalance || 0)));
    setAccStartDate(acc.startDate || todayStr);
    setAccAutoMethods(Array.isArray(acc.autoMethods) ? acc.autoMethods : []);
    setAccColor(acc.color || '#2563eb');
    setShowAccForm(true);
  };

  const toggleAutoMethod = (m: string) => {
    setAccAutoMethods(prev => (prev.includes(m) ? prev.filter(x => x !== m) : [...prev, m]));
  };

  const handleSaveAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!accName.trim()) {
      alert('Nama rekening wajib diisi (mis. BCA Usaha / Kas Laci Tunai).');
      return;
    }
    setIsSavingAcc(true);
    try {
      const payload = {
        name: accName.trim(),
        type: accType,
        bankName: accBankName.trim(),
        accountNumber: accNumber.trim(),
        initialBalance: Number(String(accInitial).replace(/[^\d]/g, '')) || 0,
        startDate: accStartDate || todayStr,
        autoMethods: accAutoMethods,
        color: accColor,
      };
      if (editingAccId) {
        const next = await updateCashAccountOnServer(editingAccId, payload);
        onAccountsChange(next);
        showToast(`Rekening "${payload.name}" berhasil diperbarui!`);
      } else {
        const next = await createCashAccountOnServer(payload);
        onAccountsChange(next);
        showToast(`Rekening "${payload.name}" (Saldo Awal ${formatIDR(payload.initialBalance)}) ditambahkan!`);
      }
      resetAccForm();
      setShowAccForm(false);
    } finally {
      setIsSavingAcc(false);
    }
  };

  const handleDeleteAcc = async (acc: CashAccount) => {
    const otpOk = await ensureAdminOtp({
      scope: 'DATA_MUTATION',
      actionLabel: `Hapus Rekening / Kas: ${acc.name}`,
    });
    if (!otpOk) return;
    if (!confirm(`Hapus rekening "${acc.name}"? (Data penjualan/pengeluaran tidak akan terhapus).`)) return;
    const next = await deleteCashAccountOnServer(acc.id);
    onAccountsChange(next);
    if (selectedAccountId === acc.id) setSelectedAccountId('ALL');
  };

  const handleSaveEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(String(entryAmount).replace(/[^\d]/g, '')) || 0;
    if (amt <= 0) {
      alert('Nominal harus lebih dari Rp 0.');
      return;
    }
    const fromId = entryFromId || accounts[0]?.id || '';
    const toId = entryToId || accounts[1]?.id || accounts[0]?.id || '';

    if (entryType === 'TRANSFER') {
      if (!fromId || !toId || fromId === toId) {
        alert('Pilih 2 rekening yang berbeda untuk Transfer / Pindah Buku.');
        return;
      }
    } else if (entryType === 'DEPOSIT' && !toId) {
      alert('Pilih rekening tujuan setor modal.');
      return;
    } else if (entryType === 'WITHDRAW' && !fromId) {
      alert('Pilih rekening sumber tarik pribadi.');
      return;
    }

    setIsSavingEntry(true);
    try {
      const next = await createCashEntryOnServer({
        date: entryDate || todayStr,
        type: entryType,
        fromAccountId: entryType === 'DEPOSIT' ? null : fromId,
        toAccountId: entryType === 'WITHDRAW' ? null : toId,
        amount: amt,
        title: entryTitle.trim() || (entryType === 'TRANSFER' ? 'Pindah Buku / Setor Tunai' : entryType === 'DEPOSIT' ? 'Setor Modal Usaha' : 'Tarik Pribadi (Prive)'),
        note: entryNote.trim(),
      });
      onEntriesChange(next);
      setEntryAmount('');
      setEntryTitle('');
      setEntryNote('');
      showToast('Mutasi rekening berhasil dicatat & saldo otomatis diperbarui!');
    } finally {
      setIsSavingEntry(false);
    }
  };

  const handleDeleteEntry = async (entryId: string) => {
    const otpOk = await ensureAdminOtp({
      scope: 'DATA_MUTATION',
      actionLabel: 'Hapus Catatan Mutasi Manual Rekening',
    });
    if (!otpOk) return;
    if (!confirm('Hapus catatan mutasi manual ini?')) return;
    const next = await deleteCashEntryOnServer(entryId);
    onEntriesChange(next);
  };

  const handleExportExcel = () => {
    const wb = XLSX.utils.book_new();
    const sumRows = summaries.map((s, idx) => ({
      No: idx + 1,
      'Nama Rekening': s.account.name,
      Jenis: s.account.type,
      'Bank / No. Rek': `${s.account.bankName || '-'} ${s.account.accountNumber || ''}`.trim(),
      'Auto Metode POS': (s.account.autoMethods || []).join(', ') || 'Manual',
      'Mulai Tanggal': s.account.startDate,
      'Saldo Awal (Rp)': s.account.initialBalance,
      'Total Masuk (Rp)': s.totalIn,
      'Total Keluar (Rp)': s.totalOut,
      'Saldo Akhir (Rp)': s.currentBalance,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sumRows.length ? sumRows : [{ Info: 'Belum ada rekening' }]), 'Ringkasan Rekening');

    const mutRows = visibleLedger.map((r, idx) => ({
      No: idx + 1,
      Tanggal: r.date,
      Rekening: r.accountName,
      Sumber: r.source,
      Keterangan: r.title,
      'Masuk (Rp)': r.credit,
      'Keluar (Rp)': r.debit,
      'Saldo Berjalan (Rp)': r.runningBalance,
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(mutRows.length ? mutRows : [{ Info: 'Belum ada mutasi' }]), 'Buku Mutasi');
    XLSX.writeFile(wb, `Buku_Kas_Rekening_${todayStr}.xlsx`);
  };

  // Preset rentang tanggal cepat untuk filter Buku Mutasi
  const applyDatePreset = (preset: 'ALL' | 'TODAY' | '7D' | 'MONTH') => {
    const now = new Date();
    const toYmd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    if (preset === 'ALL') {
      setLedgerStartDate('');
      setLedgerEndDate('');
    } else if (preset === 'TODAY') {
      const t = toYmd(now);
      setLedgerStartDate(t);
      setLedgerEndDate(t);
    } else if (preset === '7D') {
      const start = new Date(now);
      start.setDate(start.getDate() - 6);
      setLedgerStartDate(toYmd(start));
      setLedgerEndDate(toYmd(now));
    } else if (preset === 'MONTH') {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      setLedgerStartDate(toYmd(start));
      setLedgerEndDate(toYmd(now));
    }
  };

  // Download / Cetak PDF A4 hasil filter Buku Mutasi Rekening
  const handleDownloadPDF = () => {
    const esc = (s: string) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const storeName = useSettingsStore.getState().appName || 'POS MART';
    const accLabel = selectedAccountId === 'ALL'
      ? `Semua Rekening (${accounts.length} Aktif)`
      : (() => {
          const a = accounts.find(x => x.id === selectedAccountId);
          return a ? `${a.name}${a.bankName ? ` — ${a.bankName}` : ''}${a.accountNumber ? ` (${a.accountNumber})` : ''}` : selectedAccountId;
        })();
    const periodLabel = (ledgerStartDate || ledgerEndDate)
      ? `${ledgerStartDate || 'Awal'} s/d ${ledgerEndDate || 'Sekarang'}`
      : 'Semua Periode';
    const sourceLabels: Record<string, string> = {
      ALL: 'Semua Jenis Mutasi',
      PENJUALAN: 'Penjualan POS',
      PENGELUARAN: 'Pengeluaran Operasional',
      TRANSFER: 'Transfer / Pindah Buku',
      MODAL: 'Setor Modal / Penyesuaian (+)',
      PRIVE: 'Tarik / Belanja PO / Penyesuaian (−)',
    };
    const printedAt = new Date().toLocaleString('id-ID');

    const rowsHtml = visibleLedger.length === 0
      ? `<tr><td colspan="7" style="text-align:center;padding:24px;color:#64748b;">Tidak ada mutasi rekening pada rentang filter ini.</td></tr>`
      : visibleLedger.map((r, i) => `
        <tr style="background:${i % 2 === 1 ? '#f8fafc' : '#ffffff'};">
          <td style="white-space:nowrap;">${esc(r.date)}</td>
          <td style="font-weight:700;">${esc(r.accountName)}</td>
          <td><span class="badge">${esc(r.source)}</span></td>
          <td>
            <div style="font-weight:700;">${esc(r.title)}</div>
            ${r.note ? `<div style="font-size:9px;color:#64748b;">${esc(r.note)}</div>` : ''}
          </td>
          <td style="text-align:right;font-weight:700;color:#15803d;white-space:nowrap;">${r.credit > 0 ? `+${formatIDR(r.credit)}` : '—'}</td>
          <td style="text-align:right;font-weight:700;color:#b91c1c;white-space:nowrap;">${r.debit > 0 ? `−${formatIDR(r.debit)}` : '—'}</td>
          <td style="text-align:right;font-weight:800;white-space:nowrap;">${formatIDR(r.runningBalance)}</td>
        </tr>`).join('');

    const html = `<!DOCTYPE html>
<html lang="id">
<head>
  <meta charset="UTF-8" />
  <title>Laporan Mutasi Rekening - ${esc(storeName)} (${esc(periodLabel)})</title>
  <style>
    @page { size: A4 portrait; margin: 12mm; }
    * { box-sizing: border-box; }
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; color: #0f172a; margin: 0; font-size: 11px; }
    .header { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #0f172a; padding-bottom: 10px; margin-bottom: 12px; }
    .title { font-size: 17px; font-weight: 900; letter-spacing: -0.3px; margin: 0; }
    .sub { font-size: 11px; color: #475569; margin-top: 2px; }
    .meta { text-align: right; font-size: 10px; color: #475569; line-height: 1.5; }
    .cards { display: grid; grid-template-columns: repeat(4, 1fr); gap: 8px; margin-bottom: 12px; }
    .card { border: 1px solid #cbd5e1; border-radius: 8px; padding: 8px 10px; background: #f8fafc; }
    .card-lbl { font-size: 9px; font-weight: 800; color: #64748b; text-transform: uppercase; }
    .card-val { font-size: 13px; font-weight: 900; margin-top: 2px; }
    table { width: 100%; border-collapse: collapse; font-size: 10px; }
    th { background: #0f172a; color: #ffffff; text-align: left; padding: 7px 6px; font-size: 9.5px; text-transform: uppercase; }
    td { padding: 6px; border-bottom: 1px solid #e2e8f0; vertical-align: top; }
    .badge { display: inline-block; background: #e2e8f0; color: #334155; padding: 1px 5px; border-radius: 4px; font-size: 8.5px; font-weight: 800; }
    .footer { margin-top: 14px; display: flex; justify-content: space-between; font-size: 9.5px; color: #64748b; border-top: 1px solid #e2e8f0; padding-top: 6px; }
  </style>
</head>
<body>
  <div class="header">
    <div>
      <div class="title">LAPORAN MUTASI REKENING (REKENING KORAN)</div>
      <div class="sub"><strong>${esc(storeName)}</strong> • ${esc(accLabel)}</div>
    </div>
    <div class="meta">
      <div><strong>Periode:</strong> ${esc(periodLabel)}</div>
      <div><strong>Jenis:</strong> ${esc(sourceLabels[selectedSourceFilter] || selectedSourceFilter)}</div>
      ${ledgerSearch ? `<div><strong>Pencarian:</strong> "${esc(ledgerSearch)}"</div>` : ''}
      <div>Dicetak: ${esc(printedAt)}</div>
    </div>
  </div>

  <div class="cards">
    <div class="card">
      <div class="card-lbl">Total Saldo Aktif</div>
      <div class="card-val">${formatIDR(selectedAccountId === 'ALL' ? totalBalanceAll : (summaries.find(s => s.account.id === selectedAccountId)?.currentBalance || 0))}</div>
    </div>
    <div class="card">
      <div class="card-lbl">Total Masuk (Filter)</div>
      <div class="card-val" style="color:#15803d;">+${formatIDR(filteredTotals.totalIn)}</div>
    </div>
    <div class="card">
      <div class="card-lbl">Total Keluar (Filter)</div>
      <div class="card-val" style="color:#b91c1c;">−${formatIDR(filteredTotals.totalOut)}</div>
    </div>
    <div class="card">
      <div class="card-lbl">Mutasi Bersih (Filter)</div>
      <div class="card-val" style="color:${filteredTotals.net >= 0 ? '#0f172a' : '#b91c1c'};">${filteredTotals.net >= 0 ? '+' : ''}${formatIDR(filteredTotals.net)}</div>
    </div>
  </div>

  <table>
    <thead>
      <tr>
        <th style="width:11%;">Tanggal</th>
        <th style="width:16%;">Rekening</th>
        <th style="width:11%;">Jenis</th>
        <th style="width:29%;">Keterangan</th>
        <th style="width:11%;text-align:right;">Masuk (+)</th>
        <th style="width:11%;text-align:right;">Keluar (−)</th>
        <th style="width:11%;text-align:right;">Saldo</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>

  <div class="footer">
    <div>Total Baris Mutasi: ${visibleLedger.length} transaksi</div>
    <div>Dokumen dihasilkan otomatis oleh sistem POS ${esc(storeName)}</div>
  </div>
</body>
</html>`;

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
    const win = iframe.contentWindow;
    setTimeout(() => {
      win.focus();
      win.print();
      setTimeout(() => document.body.contains(iframe) && document.body.removeChild(iframe), 2000);
    }, 250);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '14px', flex: 1, minHeight: 0, overflowY: 'auto', paddingRight: '2px' }}>
      {toast && (
        <div style={{
          background: '#ecfdf5', border: '1px solid #86efac', color: '#065f46',
          borderRadius: '10px', padding: '10px 14px', fontSize: '12.5px', fontWeight: 700,
          display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0
        }}>
          <CheckCircle2 size={16} color="#059669" />
          <span>{toast}</span>
        </div>
      )}

      {/* HEADER TOTAL SALDO GABUNGAN SEMUA REKENING */}
      <div style={{
        background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', color: '#ffffff',
        borderRadius: '14px', padding: '16px 20px',
        display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', flexShrink: 0
      }}>
        <div>
          <div style={{ fontSize: '11px', fontWeight: 700, color: '#94a3b8', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
            TOTAL SALDO GABUNGAN ({accounts.length} REKENING / DOMPET AKTIF)
          </div>
          <div style={{ fontSize: '26px', fontWeight: 900, marginTop: '3px', letterSpacing: '-0.5px' }}>
            {formatIDR(totalBalanceAll)}
          </div>
          <div style={{ fontSize: '11.5px', color: '#cbd5e1', marginTop: '3px' }}>
            Terkoneksi otomatis dengan Transaksi Kasir POS, Pengeluaran Operasional, Transfer Antar Rekening &amp; Cek Balance m-Banking.
          </div>
        </div>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => { resetAccForm(); setShowAccForm(v => !v); }}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: '6px',
              background: '#2563eb', color: '#fff', border: 'none', borderRadius: '9px',
              padding: '9px 14px', fontSize: '12.5px', fontWeight: 800, cursor: 'pointer'
            }}
          >
            <Plus size={15} /> {showAccForm ? 'Tutup Form Rekening' : 'Tambah Rekening'}
          </button>
          <button
            type="button"
            onClick={handleExportExcel}
            style={{
              display: 'inline-flex', alignItems: 'center', gap: '6px',
              background: '#16a34a', color: '#fff', border: 'none', borderRadius: '9px',
              padding: '9px 14px', fontSize: '12.5px', fontWeight: 800, cursor: 'pointer'
            }}
          >
            <Download size={14} /> Ekspor Excel
          </button>
        </div>
      </div>

      {/* BANNER PINTAR: TAWARKAN BUAT KAS LACI TUNAI 1-KLIK BILA BELUM ADA AKUN CASH */}
      {!accounts.some(a => a.type === 'CASH') && (
        <div style={{
          background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '12px',
          padding: '10px 14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          flexWrap: 'wrap', gap: '10px', flexShrink: 0
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '12px', color: '#92400e', fontWeight: 600 }}>
            <AlertCircle size={16} color="#d97706" style={{ flexShrink: 0 }} />
            <span>
              Belum ada akun <strong>Kas Laci Tunai</strong>. Pisahkan uang tunai laci kasir dari saldo rekening bank agar pencocokan m-Banking selalu akurat.
            </span>
          </div>
          <button
            type="button"
            onClick={async () => {
              const today = new Date();
              const ymd = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
              const next = await createCashAccountOnServer({
                name: 'Kas Laci Tunai',
                type: 'CASH',
                bankName: 'Laci Kasir',
                accountNumber: '',
                initialBalance: 0,
                startDate: ymd,
                autoMethods: ['TUNAI'],
                color: '#16a34a',
              });
              onAccountsChange(next);
            }}
            style={{
              background: '#16a34a', color: '#fff', border: 'none', borderRadius: '8px',
              padding: '6px 12px', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer',
              display: 'inline-flex', alignItems: 'center', gap: '5px', flexShrink: 0
            }}
          >
            <Wallet size={13} /> Buat Kas Laci Tunai (1-Klik)
          </button>
        </div>
      )}

      {/* FORM TAMBAH / EDIT REKENING (BISA TAMBAH 5+ REKENING BERBEDA) */}
      {showAccForm && (
        <form
          onSubmit={handleSaveAccount}
          style={{
            background: '#ffffff', border: '1.5px solid #bfdbfe', borderRadius: '14px', padding: '16px',
            display: 'flex', flexDirection: 'column', gap: '12px', flexShrink: 0
          }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <h4 style={{ margin: 0, fontSize: '14px', fontWeight: 800, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '7px' }}>
              <Landmark size={16} color="#2563eb" />
              {editingAccId ? 'Edit Rekening / Dompet' : 'Tambah Rekening / Dompet Usaha Baru (Bisa Lebih dari 5 Rekening)'}
            </h4>
            <button type="button" onClick={() => { resetAccForm(); setShowAccForm(false); }} style={{ border: 'none', background: '#f1f5f9', borderRadius: '6px', padding: '4px 8px', cursor: 'pointer', fontSize: '11.5px', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
              <X size={13} /> Tutup
            </button>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>NAMA REKENING *</label>
              <input
                type="text"
                required
                placeholder="Contoh: BCA Usaha / Kas Laci"
                value={accName}
                onChange={e => setAccName(e.target.value)}
                style={{ width: '100%', height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '12.5px' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>JENIS</label>
              <select
                value={accType}
                onChange={e => {
                  const nextType = e.target.value as 'CASH' | 'BANK' | 'EWALLET';
                  setAccType(nextType);
                  if (!editingAccId) {
                    if (nextType === 'CASH') {
                      setAccAutoMethods(['TUNAI']);
                      setAccBankName('');
                      setAccNumber('');
                    } else if (nextType === 'BANK') {
                      setAccAutoMethods(['QRIS', 'TRANSFER']);
                    } else if (nextType === 'EWALLET') {
                      setAccAutoMethods(['QRIS']);
                    }
                  }
                }}
                style={{ width: '100%', height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 8px', fontSize: '12.5px', background: '#fff' }}
              >
                <option value="BANK">🏦 Rekening Bank</option>
                <option value="CASH">💵 Kas Laci Tunai</option>
                <option value="EWALLET">📱 E-Wallet (DANA/GoPay/OVO)</option>
              </select>
            </div>
            {accType !== 'CASH' && (
              <>
                <div>
                  <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>BANK / PENYEDIA</label>
                  <input
                    type="text"
                    placeholder="BCA / BRI / Mandiri / DANA"
                    value={accBankName}
                    onChange={e => setAccBankName(e.target.value)}
                    style={{ width: '100%', height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '12.5px' }}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>NO. REKENING (OPSIONAL)</label>
                  <input
                    type="text"
                    placeholder="1234567890"
                    value={accNumber}
                    onChange={e => setAccNumber(e.target.value)}
                    style={{ width: '100%', height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '12.5px' }}
                  />
                </div>
              </>
            )}
            <div>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>SALDO AWAL (Rp) *</label>
              <input
                type="number"
                min={0}
                placeholder="5000000"
                value={accInitial}
                onChange={e => setAccInitial(e.target.value)}
                style={{ width: '100%', height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '13px', fontWeight: 800, color: '#16a34a' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>MULAI HITUNG TRANSAKSI</label>
              <input
                type="date"
                value={accStartDate}
                onChange={e => setAccStartDate(e.target.value)}
                style={{ width: '100%', height: '36px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 8px', fontSize: '12px' }}
              />
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
            <div>
              <div style={{ fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '5px' }}>
                OTOMATIS TERIMA TRANSAKSI PENJUALAN KASIR DARI METODE:
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                {AUTO_PAYMENT_METHODS.map(m => {
                  const checked = accAutoMethods.includes(m.id);
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => toggleAutoMethod(m.id)}
                      style={{
                        border: '1.5px solid',
                        borderColor: checked ? '#2563eb' : '#cbd5e1',
                        background: checked ? '#eff6ff' : '#ffffff',
                        color: checked ? '#1d4ed8' : '#475569',
                        borderRadius: '7px', padding: '4px 10px', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer'
                      }}
                    >
                      {checked ? '✓ ' : ''}{m.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
              <div style={{ display: 'flex', gap: '4px' }}>
                {ACCOUNT_COLORS.map(c => (
                  <button
                    key={c}
                    type="button"
                    onClick={() => setAccColor(c)}
                    style={{
                      width: '20px', height: '20px', borderRadius: '50%', background: c,
                      border: accColor === c ? '2.5px solid #0f172a' : '2px solid transparent', cursor: 'pointer'
                    }}
                  />
                ))}
              </div>
              <button
                type="submit"
                disabled={isSavingAcc}
                style={{
                  background: '#2563eb', color: '#fff', border: 'none', borderRadius: '8px',
                  padding: '9px 16px', fontSize: '12.5px', fontWeight: 800, cursor: 'pointer'
                }}
              >
                {isSavingAcc ? 'Menyimpan...' : (editingAccId ? 'Simpan Rekening' : 'Simpan Rekening Baru')}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* KARTU PER REKENING (BISA 1, 2, 5, ATAU LEBIH REKENING) */}
      {summaries.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '12px', flexShrink: 0 }}>
          {summaries.map(({ account, totalIn, totalOut, currentBalance }) => {
            const isSelected = selectedAccountId === account.id;
            const actualStr = reconcileInputs[account.id] ?? '';
            const actualNum = actualStr !== '' ? (Number(actualStr.replace(/[^\d-]/g, '')) || 0) : null;
            const diff = actualNum !== null ? actualNum - currentBalance : null;

            return (
              <div
                key={account.id}
                onClick={() => setSelectedAccountId(isSelected ? 'ALL' : account.id)}
                style={{
                  background: '#ffffff',
                  border: isSelected ? `2px solid ${account.color || '#2563eb'}` : '1px solid #e2e8f0',
                  borderTop: `4px solid ${account.color || '#2563eb'}`,
                  borderRadius: '14px', padding: '14px 16px', cursor: 'pointer',
                  boxShadow: isSelected ? '0 4px 12px rgba(37,99,235,0.12)' : '0 1px 3px rgba(0,0,0,0.03)',
                  display: 'flex', flexDirection: 'column', gap: '8px'
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '6px' }}>
                  <div>
                    <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a' }}>{account.name}</div>
                    <div style={{ fontSize: '11px', color: '#64748b' }}>
                      {account.bankName || account.type}{account.accountNumber ? ` • ${account.accountNumber}` : ''}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: '4px' }} onClick={e => e.stopPropagation()}>
                    <button type="button" onClick={() => handleEditAcc(account)} title="Edit Rekening" style={{ border: '1px solid #cbd5e1', background: '#fff', borderRadius: '6px', padding: '4px 6px', cursor: 'pointer', color: '#334155' }}>
                      <Edit3 size={12} />
                    </button>
                    <button type="button" onClick={() => handleDeleteAcc(account)} title="Hapus Rekening" style={{ border: '1px solid #fecaca', background: '#fef2f2', borderRadius: '6px', padding: '4px 6px', cursor: 'pointer', color: '#dc2626' }}>
                      <Trash2 size={12} />
                    </button>
                  </div>
                </div>

                <div style={{ fontSize: '21px', fontWeight: 900, color: currentBalance >= 0 ? '#0f172a' : '#dc2626' }}>
                  {formatIDR(currentBalance)}
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: '#475569', background: '#f8fafc', borderRadius: '8px', padding: '6px 8px' }}>
                  <span>Awal: <b>{formatIDR(account.initialBalance)}</b></span>
                  <span style={{ color: '#16a34a' }}>+{formatIDR(totalIn)}</span>
                  <span style={{ color: '#dc2626' }}>−{formatIDR(totalOut)}</span>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px' }}>
                  {(account.autoMethods || []).length > 0 ? (
                    account.autoMethods.map(m => (
                      <span key={m} style={{ background: '#eff6ff', color: '#1d4ed8', fontSize: '10px', fontWeight: 800, padding: '2px 6px', borderRadius: '5px' }}>
                        Auto POS: {m}
                      </span>
                    ))
                  ) : (
                    <span style={{ background: '#f1f5f9', color: '#64748b', fontSize: '10px', fontWeight: 700, padding: '2px 6px', borderRadius: '5px' }}>
                      Mutasi Manual / Pengeluaran
                    </span>
                  )}
                </div>

                {/* Cek Rekonsiliasi Balance m-Banking / Fisik Laci + Tombol Sinkron 1-Klik */}
                <div onClick={e => e.stopPropagation()} style={{ borderTop: '1px dashed #e2e8f0', paddingTop: '7px', marginTop: '2px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Scale size={12} color="#64748b" />
                    <input
                      type="number"
                      placeholder={account.type === 'CASH' ? 'Cek fisik uang laci...' : 'Cek saldo m-Banking...'}
                      value={actualStr}
                      onChange={e => setReconcileInputs(prev => ({ ...prev, [account.id]: e.target.value }))}
                      style={{ flex: 1, height: '28px', borderRadius: '6px', border: '1px solid #cbd5e1', padding: '0 8px', fontSize: '11px' }}
                    />
                  </div>
                  {diff !== null && (
                    <div style={{
                      marginTop: '5px', fontSize: '11px', fontWeight: 800,
                      color: diff === 0 ? '#16a34a' : '#dc2626',
                      display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', flexWrap: 'wrap'
                    }}>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                        {diff === 0 ? (
                          <><CheckCircle2 size={12} /> ✓ BALANCE 100% SAMA!</>
                        ) : (
                          <><AlertCircle size={12} /> Selisih: {diff > 0 ? '+' : ''}{formatIDR(diff)}</>
                        )}
                      </span>
                      {diff !== 0 && actualNum !== null && (
                        <button
                          type="button"
                          disabled={syncingAccountId === account.id}
                          onClick={() => handleSyncBalance(account, currentBalance, actualNum)}
                          style={{
                            display: 'inline-flex', alignItems: 'center', gap: '4px',
                            background: '#2563eb', color: '#ffffff', border: 'none', borderRadius: '6px',
                            padding: '3px 8px', fontSize: '10.5px', fontWeight: 800, cursor: 'pointer'
                          }}
                        >
                          <RefreshCw size={10} /> {syncingAccountId === account.id ? 'Menyinkron...' : 'Sinkronkan Saldo'}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* FORM MUTASI MANUAL (PINDAH BUKU / SETOR MODAL / TARIK PRIVE) + BUKU MUTASI */}
      {accounts.length > 0 && (
        <div style={{ display: 'grid', gridTemplateColumns: 'minmax(290px, 340px) 1fr', gap: '14px', alignItems: 'start' }}>
          {/* Form Mutasi */}
          <form
            onSubmit={handleSaveEntry}
            style={{
              background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', padding: '15px',
              display: 'flex', flexDirection: 'column', gap: '10px'
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
              <ArrowLeftRight size={16} color="#2563eb" />
              <h4 style={{ margin: 0, fontSize: '13.5px', fontWeight: 800, color: '#0f172a' }}>Mutasi &amp; Pindah Buku</h4>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '4px', background: '#f1f5f9', padding: '3px', borderRadius: '8px' }}>
              {([
                { id: 'TRANSFER', lbl: '⇄ Transfer' },
                { id: 'DEPOSIT', lbl: '+ Modal' },
                { id: 'WITHDRAW', lbl: '− Prive' },
              ] as const).map(t => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setEntryType(t.id)}
                  style={{
                    border: 'none', borderRadius: '6px', padding: '6px 4px', fontSize: '11px', fontWeight: 800, cursor: 'pointer',
                    background: entryType === t.id ? '#ffffff' : 'transparent',
                    color: entryType === t.id ? '#2563eb' : '#64748b',
                    boxShadow: entryType === t.id ? '0 1px 2px rgba(0,0,0,0.08)' : 'none'
                  }}
                >
                  {t.lbl}
                </button>
              ))}
            </div>

            {(entryType === 'TRANSFER' || entryType === 'WITHDRAW') && (
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>DARI REKENING</label>
                <select
                  value={entryFromId || accounts[0]?.id || ''}
                  onChange={e => setEntryFromId(e.target.value)}
                  style={{ width: '100%', height: '35px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 8px', fontSize: '12px', background: '#fff' }}
                >
                  {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </div>
            )}

            {(entryType === 'TRANSFER' || entryType === 'DEPOSIT') && (
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>KE REKENING TUJUAN</label>
                <select
                  value={entryToId || accounts[1]?.id || accounts[0]?.id || ''}
                  onChange={e => setEntryToId(e.target.value)}
                  style={{ width: '100%', height: '35px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 8px', fontSize: '12px', background: '#fff' }}
                >
                  {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>NOMINAL (Rp) *</label>
                <input
                  type="number"
                  min={1}
                  required
                  placeholder="1000000"
                  value={entryAmount}
                  onChange={e => setEntryAmount(e.target.value)}
                  style={{ width: '100%', height: '35px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '13px', fontWeight: 800 }}
                />
                {Number(entryAmount) > 0 && (
                  <div style={{ fontSize: '10.5px', color: '#0284c7', fontWeight: 700, marginTop: '3px' }}>
                    = {formatIDR(Number(entryAmount))}
                  </div>
                )}
              </div>
              <div>
                <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>TANGGAL</label>
                <input
                  type="date"
                  value={entryDate}
                  onChange={e => setEntryDate(e.target.value)}
                  style={{ width: '100%', height: '35px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 8px', fontSize: '12px' }}
                />
              </div>
            </div>

            <div>
              <label style={{ display: 'block', fontSize: '11px', fontWeight: 800, color: '#475569', marginBottom: '4px' }}>KETERANGAN</label>
              <input
                type="text"
                placeholder={entryType === 'TRANSFER' ? 'Setor tunai laci ke BCA' : entryType === 'DEPOSIT' ? 'Tambah modal usaha' : 'Tarik keperluan pribadi'}
                value={entryTitle}
                onChange={e => setEntryTitle(e.target.value)}
                style={{ width: '100%', height: '35px', borderRadius: '8px', border: '1px solid #cbd5e1', padding: '0 10px', fontSize: '12px' }}
              />
            </div>

            <button
              type="submit"
              disabled={isSavingEntry}
              style={{
                height: '38px', borderRadius: '8px', border: 'none',
                background: '#0f172a', color: '#fff', fontSize: '12.5px', fontWeight: 800, cursor: 'pointer'
              }}
            >
              {isSavingEntry ? 'Menyimpan...' : 'Simpan Mutasi Rekening'}
            </button>
          </form>

          {/* Buku Mutasi Rekening */}
          <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '14px', overflow: 'hidden' }}>
            <div style={{ padding: '11px 14px', borderBottom: '1px solid #f1f5f9', display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '7px' }}>
                  <Wallet size={15} color="#0f172a" />
                  <span style={{ fontSize: '13px', fontWeight: 800, color: '#0f172a' }}>
                    Buku Mutasi Rekening ({visibleLedger.length} baris)
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                  <select
                    value={selectedAccountId}
                    onChange={e => setSelectedAccountId(e.target.value)}
                    style={{ height: '30px', borderRadius: '7px', border: '1px solid #cbd5e1', padding: '0 8px', fontSize: '11.5px', fontWeight: 700, background: '#fff' }}
                  >
                    <option value="ALL">Semua Rekening ({accounts.length})</option>
                    {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                  <select
                    value={selectedSourceFilter}
                    onChange={e => setSelectedSourceFilter(e.target.value)}
                    style={{ height: '30px', borderRadius: '7px', border: '1px solid #cbd5e1', padding: '0 8px', fontSize: '11.5px', fontWeight: 700, background: '#fff' }}
                  >
                    <option value="ALL">Semua Jenis Mutasi</option>
                    <option value="PENJUALAN">Penjualan POS</option>
                    <option value="PENGELUARAN">Pengeluaran Ops</option>
                    <option value="TRANSFER">Transfer / Pindah Buku</option>
                    <option value="MODAL">Setor Modal / Penyesuaian (+)</option>
                    <option value="PRIVE">Tarik / Belanja PO / Penyesuaian (−)</option>
                  </select>
                  <button
                    type="button"
                    onClick={handleDownloadPDF}
                    title="Download hasil filter mutasi ini ke PDF (Rekening Koran)"
                    style={{
                      height: '30px', borderRadius: '7px', border: 'none', background: '#dc2626', color: '#ffffff',
                      padding: '0 10px', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer',
                      display: 'inline-flex', alignItems: 'center', gap: '5px', whiteSpace: 'nowrap'
                    }}
                  >
                    <FileText size={12} /> Download PDF
                  </button>
                </div>
              </div>

              {/* Filter Tanggal, Preset Cepat, Pencarian & Ringkasan Mutasi Terfilter */}
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '6px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '5px', flexWrap: 'wrap' }}>
                  <div style={{ display: 'inline-flex', gap: '3px', background: '#f1f5f9', padding: '2px', borderRadius: '7px' }}>
                    {([
                      { id: 'ALL', lbl: 'Semua' },
                      { id: 'TODAY', lbl: 'Hari Ini' },
                      { id: '7D', lbl: '7 Hari' },
                      { id: 'MONTH', lbl: 'Bulan Ini' },
                    ] as const).map(p => (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => applyDatePreset(p.id)}
                        style={{
                          border: 'none', borderRadius: '5px', padding: '3px 7px', fontSize: '10.5px', fontWeight: 700, cursor: 'pointer',
                          background: (p.id === 'ALL' && !ledgerStartDate && !ledgerEndDate) ? '#ffffff' : 'transparent',
                          color: (p.id === 'ALL' && !ledgerStartDate && !ledgerEndDate) ? '#0f172a' : '#475569',
                        }}
                      >
                        {p.lbl}
                      </button>
                    ))}
                  </div>
                  <div style={{ position: 'relative' }}>
                    <Search size={12} color="#94a3b8" style={{ position: 'absolute', left: '8px', top: '50%', transform: 'translateY(-50%)' }} />
                    <input
                      type="text"
                      placeholder="Cari keterangan / invoice..."
                      value={ledgerSearch}
                      onChange={e => setLedgerSearch(e.target.value)}
                      style={{ height: '28px', width: '165px', borderRadius: '7px', border: '1px solid #cbd5e1', padding: '0 8px 0 24px', fontSize: '11px' }}
                    />
                  </div>
                  <input
                    type="date"
                    value={ledgerStartDate}
                    onChange={e => setLedgerStartDate(e.target.value)}
                    title="Dari Tanggal"
                    style={{ height: '28px', borderRadius: '7px', border: '1px solid #cbd5e1', padding: '0 6px', fontSize: '11px' }}
                  />
                  <span style={{ fontSize: '11px', color: '#94a3b8' }}>s/d</span>
                  <input
                    type="date"
                    value={ledgerEndDate}
                    onChange={e => setLedgerEndDate(e.target.value)}
                    title="Sampai Tanggal"
                    style={{ height: '28px', borderRadius: '7px', border: '1px solid #cbd5e1', padding: '0 6px', fontSize: '11px' }}
                  />
                  {(ledgerSearch || ledgerStartDate || ledgerEndDate || selectedSourceFilter !== 'ALL') && (
                    <button
                      type="button"
                      onClick={() => { setLedgerSearch(''); setLedgerStartDate(''); setLedgerEndDate(''); setSelectedSourceFilter('ALL'); }}
                      style={{ height: '28px', border: 'none', background: '#f1f5f9', color: '#475569', borderRadius: '6px', padding: '0 8px', fontSize: '10.5px', fontWeight: 700, cursor: 'pointer' }}
                    >
                      Reset
                    </button>
                  )}
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '11px', fontWeight: 800 }}>
                  <span style={{ color: '#16a34a' }}>Masuk: +{formatIDR(filteredTotals.totalIn)}</span>
                  <span style={{ color: '#dc2626' }}>Keluar: −{formatIDR(filteredTotals.totalOut)}</span>
                  <span style={{ color: filteredTotals.net >= 0 ? '#0f172a' : '#dc2626', background: '#f1f5f9', padding: '2px 7px', borderRadius: '6px' }}>
                    Bersih: {filteredTotals.net >= 0 ? '+' : ''}{formatIDR(filteredTotals.net)}
                  </span>
                </div>
              </div>
            </div>

            <div style={{ overflowX: 'auto', maxHeight: '420px', overflowY: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '11.5px' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#64748b', fontSize: '10.5px', textTransform: 'uppercase', position: 'sticky', top: 0 }}>
                    <th style={{ padding: '9px 10px', textAlign: 'left' }}>Tanggal</th>
                    <th style={{ padding: '9px 10px', textAlign: 'left' }}>Rekening</th>
                    <th style={{ padding: '9px 10px', textAlign: 'left' }}>Jenis</th>
                    <th style={{ padding: '9px 10px', textAlign: 'left' }}>Keterangan</th>
                    <th style={{ padding: '9px 10px', textAlign: 'right' }}>Masuk (+)</th>
                    <th style={{ padding: '9px 10px', textAlign: 'right' }}>Keluar (−)</th>
                    <th style={{ padding: '9px 10px', textAlign: 'right' }}>Saldo</th>
                    <th style={{ padding: '9px 8px', textAlign: 'center', width: '36px' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {visibleLedger.length === 0 ? (
                    <tr>
                      <td colSpan={8} style={{ textAlign: 'center', padding: '28px 12px', color: '#94a3b8', fontSize: '12px' }}>
                        Tidak ada mutasi rekening yang cocok dengan filter saat ini.
                      </td>
                    </tr>
                  ) : visibleLedger.map((r, idx) => {
                    const badgeStyle =
                      r.source === 'PENJUALAN' ? { bg: '#dcfce7', color: '#15803d', label: 'PENJUALAN' }
                      : r.source === 'PENGELUARAN' ? { bg: '#fee2e2', color: '#b91c1c', label: 'BIAYA OPS' }
                      : r.source === 'TRANSFER' ? { bg: '#dbeafe', color: '#1d4ed8', label: 'TRANSFER' }
                      : r.source === 'MODAL' ? { bg: '#f3e8ff', color: '#7e22ce', label: 'MASUK/SYNC' }
                      : r.source === 'PRIVE' ? { bg: '#ffedd5', color: '#c2410c', label: 'KELUAR/PO' }
                      : { bg: '#f1f5f9', color: '#475569', label: 'SALDO AWAL' };
                    return (
                    <tr key={r.id} style={{ borderBottom: '1px solid #f1f5f9', background: idx % 2 === 0 ? '#ffffff' : '#fafafa' }}>
                      <td style={{ padding: '8px 10px', whiteSpace: 'nowrap', color: '#475569', fontWeight: 600 }}>
                        {(() => {
                          const fd = formatLedgerDate(r.date, r.timestamp, r.source);
                          return (
                            <>
                              <div style={{ fontWeight: 700, color: '#0f172a' }}>{fd.dateLabel}</div>
                              {fd.timeLabel && <div style={{ fontSize: '10px', color: '#94a3b8' }}>{fd.timeLabel}</div>}
                            </>
                          );
                        })()}
                      </td>
                      <td style={{ padding: '8px 10px', fontWeight: 700, color: '#0f172a', whiteSpace: 'nowrap' }}>{r.accountName}</td>
                      <td style={{ padding: '8px 10px', whiteSpace: 'nowrap' }}>
                        <span style={{ background: badgeStyle.bg, color: badgeStyle.color, fontSize: '9.5px', fontWeight: 800, padding: '2px 6px', borderRadius: '5px' }}>
                          {badgeStyle.label}
                        </span>
                      </td>
                      <td style={{ padding: '8px 10px' }}>
                        <div style={{ fontWeight: 700, color: '#0f172a' }}>{r.title}</div>
                        {r.note && <div style={{ fontSize: '10px', color: '#64748b' }}>{r.note}</div>}
                      </td>
                      <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 800, color: '#16a34a', whiteSpace: 'nowrap' }}>
                        {r.credit > 0 ? `+${formatIDR(r.credit)}` : '—'}
                      </td>
                      <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 800, color: '#dc2626', whiteSpace: 'nowrap' }}>
                        {r.debit > 0 ? `−${formatIDR(r.debit)}` : '—'}
                      </td>
                      <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: 800, color: '#0f172a', whiteSpace: 'nowrap' }}>
                        {formatIDR(r.runningBalance)}
                      </td>
                      <td style={{ padding: '8px 8px', textAlign: 'center' }}>
                        {r.manualEntryId && (
                          <button
                            type="button"
                            onClick={() => handleDeleteEntry(r.manualEntryId!)}
                            title="Hapus mutasi manual"
                            style={{ border: 'none', background: 'transparent', color: '#dc2626', cursor: 'pointer', padding: '2px' }}
                          >
                            <Trash2 size={12} />
                          </button>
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
      )}
    </div>
  );
};
