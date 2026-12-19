import React, { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ShieldCheck, CheckCircle2, XCircle, Smartphone, Layers, Landmark,
  Printer, Sparkles, Calculator, MessageCircle, ArrowRight, Store,
  Lock, FileSpreadsheet, ChevronDown, ChevronUp
} from 'lucide-react';

const formatIDR = (n: number) => 'Rp ' + Math.round(n).toLocaleString('id-ID');

const FAQS = [
  {
    q: 'Ribet tidak input ribuan barang di awal?',
    a: 'Tidak perlu input dari nol. POS Mart sudah dilengkapi Template Excel 981 SKU Ritel Indonesia (100% barcode pabrik & foto asli) yang bisa langsung di-import 1 klik, ditambah fitur Scan Barcode HP & Draft Produk sambil jualan berjalan.'
  },
  {
    q: 'Saya tidak paham IT, apakah instalasinya rumit?',
    a: 'Sama sekali tidak rumit. Anda bisa pilih Paket Terima Beres (perangkat kasir sudah siap pakai, tinggal colok listrik & printer langsung transaksi) atau akses langsung lewat browser di HP/Tablet/Laptop.'
  },
  {
    q: 'Bagaimana kalau internet ruko tiba-tiba lemot atau putus saat antrean ramai?',
    a: 'POS Mart dirancang super responsif tanpa delay dan dilengkapi 4-Lapis Pengaman Anti-Double-Payment serta Auto-Backup Keranjang, sehingga tombol bayar tidak akan pernah membuat transaksi dobel dan keranjang tidak pernah hilang.'
  },
  {
    q: 'Bagaimana cara kerja Blind SO untuk 10+ karyawan?',
    a: 'Cukup 1 link /so yang sama untuk semua karyawan. Tiap karyawan login pakai akunnya di HP masing-masing. Admin klik 1 tombol "Acak Tugas SO", sistem otomatis membagi rak secara acak (anti-kolusi), stok sistem disembunyikan (•••), dan hasil selisih/NBH langsung masuk real-time ke layar Owner.'
  },
];

const SALES_WA_NUMBER = '628999964538'; // 08999964538

const PromoLandingPage: React.FC = () => {
  const [monthlyRevenueJt, setMonthlyRevenueJt] = useState<number>(150); // Rp 150 Juta / bln
  const [staffCount, setStaffCount] = useState<number>(5);
  const [openFaq, setOpenFaq] = useState<number | null>(0);

  const calc = useMemo(() => {
    const omzet = monthlyRevenueJt * 1_000_000;
    // Estimasi rata-rata shrinkage toko tanpa Blind SO: 0.65% base + 0.05% per karyawan (maks 1.5%)
    const estShrinkagePct = Math.min(1.5, 0.65 + Math.max(0, staffCount - 1) * 0.05);
    const monthlyLeak = Math.round(omzet * (estShrinkagePct / 100));
    const yearlyLeak = monthlyLeak * 12;
    const proCost = 299_000;
    // Asumsi POS Mart menekan kebocoran minimal 70%
    const monthlySavings = Math.round(monthlyLeak * 0.7);
    const roiMultiple = proCost > 0 ? Math.max(1, Math.round(monthlySavings / proCost)) : 1;
    return { omzet, estShrinkagePct, monthlyLeak, yearlyLeak, monthlySavings, roiMultiple, proCost };
  }, [monthlyRevenueJt, staffCount]);

  const buildWaLink = (paket: string) => {
    const text = encodeURIComponent(
      `Halo Tim POS Mart! Saya tertarik dengan ${paket}.\n` +
      `Profil toko saya: Omzet ~Rp ${monthlyRevenueJt} Juta/bln, ${staffCount} karyawan.\n` +
      `Boleh kirimkan demo gratis 14 hari?`
    );
    return `https://wa.me/${SALES_WA_NUMBER}?text=${text}`;
  };

  return (
    <div style={{
      position: 'fixed', inset: 0, overflowY: 'auto', overflowX: 'hidden',
      WebkitOverflowScrolling: 'touch', background: '#f8fafc', color: '#0f172a',
      fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif'
    }}>
      {/* STICKY NAVBAR */}
      <header style={{
        position: 'sticky', top: 0, zIndex: 50,
        background: 'rgba(255,255,255,0.92)', backdropFilter: 'blur(12px)',
        borderBottom: '1px solid #e2e8f0'
      }}>
        <div style={{ maxWidth: '1120px', margin: '0 auto', padding: '12px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: 'linear-gradient(135deg, #da291c 0%, #991b1b 100%)', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 900, fontSize: '18px' }}>
              P
            </div>
            <div>
              <div style={{ fontWeight: 900, fontSize: '16px', letterSpacing: '-0.3px', color: '#0f172a' }}>POS MART</div>
              <div style={{ fontSize: '10.5px', fontWeight: 700, color: '#64748b' }}>Anti-Fraud Retail &amp; Grosir OS</div>
            </div>
          </div>

          <nav style={{ display: 'flex', alignItems: 'center', gap: '16px', flexWrap: 'wrap', fontSize: '13px', fontWeight: 700 }}>
            <a href="#kalkulator" style={{ color: '#334155', textDecoration: 'none' }}>Kalkulator Kebocoran</a>
            <a href="#fitur" style={{ color: '#334155', textDecoration: 'none' }}>Keunggulan</a>
            <a href="#bandingkan" style={{ color: '#334155', textDecoration: 'none' }}>Perbandingan</a>
            <a href="#harga" style={{ color: '#334155', textDecoration: 'none' }}>Harga</a>
            <Link to="/login" style={{ padding: '7px 14px', borderRadius: '9px', border: '1px solid #cbd5e1', color: '#0f172a', textDecoration: 'none', background: '#fff' }}>
              Masuk Aplikasi
            </Link>
            <a
              href={buildWaLink('Uji Coba Gratis 14 Hari')}
              target="_blank"
              rel="noreferrer"
              style={{
                padding: '8px 16px', borderRadius: '9px', background: '#da291c', color: '#fff',
                textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px',
                boxShadow: '0 4px 12px rgba(218,41,28,0.28)'
              }}
            >
              <MessageCircle size={15} /> Demo Gratis 14 Hari
            </a>
          </nav>
        </div>
      </header>

      {/* HERO SECTION */}
      <section style={{ background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 55%, #3b0a0a 100%)', color: '#fff', padding: '64px 20px 72px' }}>
        <div style={{ maxWidth: '1120px', margin: '0 auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '36px', alignItems: 'center' }}>
          <div>
            <div style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', background: 'rgba(220,38,38,0.2)', border: '1px solid rgba(248,113,113,0.4)', color: '#fca5a5', padding: '5px 12px', borderRadius: '999px', fontSize: '12px', fontWeight: 800, marginBottom: '16px' }}>
              <ShieldCheck size={15} /> KHUSUS MINIMARKET MANDIRI, AGEN SEMBAKO &amp; GROSIR
            </div>
            <h1 style={{ fontSize: 'clamp(28px, 4.2vw, 46px)', fontWeight: 900, lineHeight: 1.15, margin: '0 0 16px', letterSpacing: '-0.5px' }}>
              Stop Kebocoran Stok &amp; Selisih Kasir dengan Sistem <span style={{ color: '#f87171' }}>Audit ala Indomaret</span>.
            </h1>
            <p style={{ fontSize: '16px', color: '#cbd5e1', lineHeight: 1.65, margin: '0 0 26px' }}>
              Bukan sekadar aplikasi cetak struk. POS Mart menggabungkan <strong>Kasir Multi-Satuan (Dus/Slop/Ecer)</strong>, <strong>Blind Stock Opname di HP Karyawan</strong>, <strong>Buku Kas Multi-Rekening</strong>, dan <strong>e-Tax Otomatis</strong> agar stok fisik &amp; uang rekening Anda selalu cocok 100%.
            </p>
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
              <a
                href={buildWaLink('Paket Pro Anti-Bocor (Uji Coba 14 Hari)')}
                target="_blank"
                rel="noreferrer"
                style={{
                  padding: '14px 24px', borderRadius: '12px', background: '#da291c', color: '#fff',
                  fontWeight: 800, fontSize: '15px', textDecoration: 'none',
                  display: 'inline-flex', alignItems: 'center', gap: '8px',
                  boxShadow: '0 8px 24px rgba(218,41,28,0.4)'
                }}
              >
                <MessageCircle size={18} /> Coba Gratis 14 Hari <ArrowRight size={16} />
              </a>
              <a
                href="#kalkulator"
                style={{
                  padding: '14px 22px', borderRadius: '12px', background: 'rgba(255,255,255,0.1)',
                  border: '1px solid rgba(255,255,255,0.25)', color: '#fff', fontWeight: 800, fontSize: '15px',
                  textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '8px'
                }}
              >
                <Calculator size={18} /> Hitung Kebocoran Toko Saya
              </a>
            </div>
            <div style={{ marginTop: '20px', fontSize: '12.5px', color: '#94a3b8', display: 'flex', gap: '16px', flexWrap: 'wrap' }}>
              <span>✓ Tanpa potongan per transaksi</span>
              <span>✓ Super cepat tanpa delay di PC, Tablet &amp; HP</span>
              <span>✓ Garansi setup 1 hari</span>
            </div>
          </div>

          {/* LIVE HIGHLIGHT CARD */}
          <div style={{ background: 'rgba(255,255,255,0.06)', border: '1px solid rgba(255,255,255,0.14)', borderRadius: '20px', padding: '24px', backdropFilter: 'blur(8px)' }}>
            <div style={{ fontSize: '12px', fontWeight: 800, color: '#38bdf8', textTransform: 'uppercase', letterSpacing: '0.6px', marginBottom: '12px' }}>
              KENAPA PEMILIK TOKO PINDAH KE POS MART?
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {[
                { title: 'Blind SO & Acak Rak 10+ Karyawan', desc: 'Stok sistem disembunyikan (•••) di HP karyawan, selisih & NBH langsung masuk real-time ke Owner.' },
                { title: 'Multi-Satuan Dus • Slop • Renceng • Ecer', desc: 'Beli kardusan, jual ecer atau grosir — HPP & potongan stok dihitung otomatis tanpa kalkulator.' },
                { title: '4-Lapis Anti-Double-Payment', desc: 'Internet lemot tidak akan pernah membuat nota dobel atau menghapus keranjang kasir.' },
                { title: 'Saldo Rekening & e-Tax Otomatis', desc: 'Cocokkan m-Banking BCA/BRI/QRIS + hitung PPh Final UMKM 0,5% (PP 55/2022) & PKP otomatis.' },
              ].map((item, idx) => (
                <div key={idx} style={{ background: 'rgba(15,23,42,0.55)', border: '1px solid rgba(255,255,255,0.1)', borderRadius: '12px', padding: '12px 14px', display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
                  <CheckCircle2 size={18} color="#4ade80" style={{ flexShrink: 0, marginTop: '2px' }} />
                  <div>
                    <div style={{ fontWeight: 800, fontSize: '13.5px', color: '#fff' }}>{item.title}</div>
                    <div style={{ fontSize: '12px', color: '#cbd5e1', marginTop: '2px', lineHeight: 1.45 }}>{item.desc}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* KALKULATOR KEBOCORAN TOKO (INTERAKTIF) */}
      <section id="kalkulator" style={{ maxWidth: '1120px', margin: '0 auto', padding: '56px 20px' }}>
        <div style={{ textAlign: 'center', maxWidth: '680px', margin: '0 auto 30px' }}>
          <span style={{ fontSize: '11.5px', fontWeight: 800, color: '#dc2626', background: '#fee2e2', padding: '4px 12px', borderRadius: '999px' }}>
            SIMULATOR KERUGIAN TERSEMBUNYI
          </span>
          <h2 style={{ fontSize: 'clamp(24px, 3vw, 34px)', fontWeight: 900, margin: '10px 0 8px' }}>
            Berapa Rupiah Kebocoran Stok di Toko Anda Setiap Tahun?
          </h2>
          <p style={{ color: '#475569', fontSize: '14.5px', margin: 0 }}>
            Geser omzet dan jumlah karyawan toko Anda. Ritel tanpa sistem Blind SO rata-rata kehilangan 0,65% – 1,5% omzet diam-diam setiap bulan.
          </p>
        </div>

        <div style={{ background: '#fff', borderRadius: '20px', border: '1px solid #e2e8f0', boxShadow: '0 12px 32px rgba(15,23,42,0.06)', padding: '28px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '28px', alignItems: 'center' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800, fontSize: '14px', marginBottom: '8px' }}>
                <span>Omzet Bulanan Toko</span>
                <span style={{ color: '#da291c' }}>{formatIDR(calc.omzet)}</span>
              </div>
              <input
                type="range"
                min={30}
                max={2000}
                step={10}
                value={monthlyRevenueJt}
                onChange={(e) => setMonthlyRevenueJt(Number(e.target.value))}
                style={{ width: '100%', accentColor: '#da291c', cursor: 'pointer' }}
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: '#94a3b8' }}>
                <span>Rp 30 Juta</span>
                <span>Rp 500 Juta</span>
                <span>Rp 2 Miliar</span>
              </div>
            </div>

            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontWeight: 800, fontSize: '14px', marginBottom: '8px' }}>
                <span>Jumlah Karyawan / Kasir</span>
                <span style={{ color: '#2563eb' }}>{staffCount} Orang</span>
              </div>
              <input
                type="range"
                min={1}
                max={25}
                step={1}
                value={staffCount}
                onChange={(e) => setStaffCount(Number(e.target.value))}
                style={{ width: '100%', accentColor: '#2563eb', cursor: 'pointer' }}
              />
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '11px', color: '#94a3b8' }}>
                <span>1 Orang</span>
                <span>10 Orang</span>
                <span>25 Orang</span>
              </div>
            </div>

            <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '12px 14px', fontSize: '12.5px', color: '#475569', lineHeight: 1.5 }}>
              <strong style={{ color: '#0f172a' }}>Butuh konsultasi langsung?</strong> Hubungi WhatsApp resmi POS Mart di{' '}
              <a href={buildWaLink('Konsultasi POS Mart')} target="_blank" rel="noreferrer" style={{ color: '#16a34a', fontWeight: 800, textDecoration: 'none' }}>
                0899-9964-538
              </a>{' '}
              untuk demo gratis 14 hari di toko Anda.
            </div>
          </div>

          <div style={{ background: 'linear-gradient(135deg, #fef2f2 0%, #fff1f2 100%)', border: '1.5px solid #fecaca', borderRadius: '16px', padding: '22px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ fontSize: '12px', fontWeight: 800, color: '#991b1b', textTransform: 'uppercase' }}>
              ESTIMASI KEBOCORAN TANPA BLIND SO ({calc.estShrinkagePct.toFixed(2)}% OMZET)
            </div>
            <div style={{ fontSize: '32px', fontWeight: 900, color: '#dc2626', lineHeight: 1.1 }}>
              {formatIDR(calc.monthlyLeak)} <span style={{ fontSize: '14px', fontWeight: 700 }}>/ bulan</span>
            </div>
            <div style={{ fontSize: '14px', fontWeight: 800, color: '#7f1d1d' }}>
              Atau <strong>{formatIDR(calc.yearlyLeak)} hilang per tahun!</strong>
            </div>
            <div style={{ height: '1px', background: '#fecaca', margin: '4px 0' }} />
            <div style={{ background: '#ecfdf5', border: '1px solid #86efac', borderRadius: '12px', padding: '12px 14px' }}>
              <div style={{ fontSize: '11.5px', fontWeight: 800, color: '#065f46' }}>POTENSI PENGHEMATAN DENGAN POS MART PRO</div>
              <div style={{ fontSize: '20px', fontWeight: 900, color: '#059669', marginTop: '2px' }}>
                +{formatIDR(calc.monthlySavings)} / bulan ({calc.roiMultiple}x lipat biaya langganan!)
              </div>
            </div>
            <a
              href={buildWaLink(`Konsultasi Anti-Bocor (Est. Hemat ${formatIDR(calc.monthlySavings)}/bln)`)}
              target="_blank"
              rel="noreferrer"
              style={{
                padding: '12px 16px', borderRadius: '10px', background: '#0f172a', color: '#fff',
                fontWeight: 800, fontSize: '13.5px', textDecoration: 'none', textAlign: 'center',
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '8px'
              }}
            >
              <MessageCircle size={16} /> Selamatkan Uang Toko Saya Sekarang
            </a>
          </div>
        </div>
      </section>

      {/* 6 PILAR KEUNGGULAN */}
      <section id="fitur" style={{ background: '#fff', borderTop: '1px solid #e2e8f0', borderBottom: '1px solid #e2e8f0', padding: '56px 20px' }}>
        <div style={{ maxWidth: '1120px', margin: '0 auto' }}>
          <div style={{ textAlign: 'center', maxWidth: '660px', margin: '0 auto 34px' }}>
            <h2 style={{ fontSize: 'clamp(24px, 3vw, 32px)', fontWeight: 900, margin: '0 0 8px' }}>
              6 Senjata Utama POS Mart untuk Mengalahkan Pesaing
            </h2>
            <p style={{ color: '#64748b', fontSize: '14.5px', margin: 0 }}>
              Dibangun dari masalah nyata kasir ritel &amp; grosir di lapangan — bukan sekadar fitur pajangan.
            </p>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '16px' }}>
            {[
              { icon: <Smartphone size={22} color="#dc2626" />, bg: '#fef2f2', title: 'Blind SO & Acak Rak 10+ Karyawan', desc: 'Karyawan hitung fisik lewat HP (/so) tanpa bisa mengintip stok sistem. Rak dibagi acak anti-kolusi & NBH terhitung otomatis.' },
              { icon: <Layers size={22} color="#2563eb" />, bg: '#eff6ff', title: 'Multi-Satuan Dus, Slop, Renceng & Ecer', desc: 'Scan 1 barang langsung keluar popup harga Ecer, Grosir, Slop/Renceng, hingga Dus. HPP modal terbagi presisi.' },
              { icon: <Lock size={22} color="#059669" />, bg: '#ecfdf5', title: '4-Lapis Anti-Double-Payment', desc: 'Internet lemot? Tombol bayar terkunci otomatis + validasi anti-duplikat + Auto-Backup keranjang. Nol transaksi dobel.' },
              { icon: <Landmark size={22} color="#7c3aed" />, bg: '#f5f3ff', title: 'Buku Kas Multi-Rekening & e-Tax', desc: 'Pisahkan Kas Laci Tunai, BCA, BRI, QRIS otomatis + kalkulator PPh Final UMKM 0,5% (PP 55/2022) & PKP siap lapor DJP.' },
              { icon: <Sparkles size={22} color="#d97706" />, bg: '#fffbeb', title: 'AI Apriori & Simulator 100 Pembeli', desc: 'Deteksi pola belanja pelanggan otomatis + uji ide promo bundling ke 100 pembeli simulasi sebelum pasang diskon.' },
              { icon: <Printer size={22} color="#0284c7" />, bg: '#f0f9ff', title: 'Bluetooth Standby & Denah Lokasi Rak', desc: 'Printer thermal selalu standby tanpa pairing ulang, plus denah visual rak agar karyawan baru langsung hafal posisi barang.' },
            ].map((f, i) => (
              <div key={i} style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '16px', padding: '20px' }}>
                <div style={{ width: '44px', height: '44px', borderRadius: '12px', background: f.bg, display: 'flex', alignItems: 'center', justifyContent: 'center', marginBottom: '12px' }}>
                  {f.icon}
                </div>
                <h3 style={{ margin: '0 0 6px', fontSize: '16px', fontWeight: 900 }}>{f.title}</h3>
                <p style={{ margin: 0, fontSize: '13.5px', color: '#475569', lineHeight: 1.55 }}>{f.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* TABEL PERBANDINGAN */}
      <section id="bandingkan" style={{ maxWidth: '1000px', margin: '0 auto', padding: '56px 20px' }}>
        <h2 style={{ textAlign: 'center', fontSize: 'clamp(22px, 3vw, 30px)', fontWeight: 900, margin: '0 0 24px' }}>
          POS Mart vs Aplikasi Kasir Biasa
        </h2>
        <div style={{ background: '#fff', borderRadius: '16px', border: '1px solid #e2e8f0', overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '13.5px', minWidth: '580px' }}>
            <thead>
              <tr style={{ background: '#0f172a', color: '#fff' }}>
                <th style={{ padding: '14px 16px', textAlign: 'left' }}>Fitur Kritis Toko Ritel</th>
                <th style={{ padding: '14px 16px', textAlign: 'center', background: '#da291c' }}>POS MART</th>
                <th style={{ padding: '14px 16px', textAlign: 'center' }}>Aplikasi Kasir Biasa</th>
              </tr>
            </thead>
            <tbody>
              {[
                ['Multi-Satuan Bertingkat (Dus / Slop / Renceng / Ecer)', true, false],
                ['Blind Stock Opname HP Karyawan + Acak Rak Anti-Kolusi', true, false],
                ['Rumus NBH & Shrinkage Rate ala Indomaret Real-Time', true, false],
                ['4-Lapis Anti-Double-Payment & Auto-Backup Keranjang', true, false],
                ['Performa Super Cepat Tanpa Delay & Tetap Stabil di Jam Ramai', true, false],
                ['AI Apriori Cross-Sell + Simulator 100 Pembeli', true, false],
                ['Kalkulator e-Tax UMKM PP 55/2022 & PKP Otomatis', true, false],
              ].map(([label, ours, theirs], idx) => (
                <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9', background: idx % 2 === 0 ? '#fff' : '#f8fafc' }}>
                  <td style={{ padding: '12px 16px', fontWeight: 700 }}>{label as string}</td>
                  <td style={{ padding: '12px 16px', textAlign: 'center' }}>
                    {ours ? <CheckCircle2 size={20} color="#16a34a" style={{ margin: '0 auto' }} /> : <XCircle size={20} color="#dc2626" style={{ margin: '0 auto' }} />}
                  </td>
                  <td style={{ padding: '12px 16px', textAlign: 'center' }}>
                    {theirs ? <CheckCircle2 size={20} color="#16a34a" style={{ margin: '0 auto' }} /> : <XCircle size={20} color="#cbd5e1" style={{ margin: '0 auto' }} />}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* PAKET HARGA */}
      <section id="harga" style={{ background: '#0f172a', color: '#fff', padding: '60px 20px' }}>
        <div style={{ maxWidth: '1120px', margin: '0 auto' }}>
          <div style={{ textAlign: 'center', maxWidth: '720px', margin: '0 auto 36px' }}>
            <div style={{
              display: 'inline-flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', justifyContent: 'center',
              fontSize: '11.5px', fontWeight: 900, background: 'rgba(220,38,38,0.22)',
              border: '1px solid rgba(248,113,113,0.45)', color: '#fecaca',
              padding: '5px 14px', borderRadius: '999px', letterSpacing: '0.3px'
            }}>
              <span>🔥 PROMO LAUNCHING TERBATAS</span>
              <span>•</span>
              <span style={{ color: '#fde047' }}>KUOTA HANYA 10 TOKO BULAN INI (TERSISA 4 SLOT)</span>
            </div>
            <h2 style={{ fontSize: 'clamp(24px, 3vw, 35px)', fontWeight: 900, margin: '12px 0 8px' }}>
              Pilih Paket yang Paling Cocok untuk Toko Anda
            </h2>
            <p style={{ color: '#94a3b8', fontSize: '14.5px', margin: 0 }}>
              Semua paket langsung dapat <strong style={{ color: '#fff' }}>Template 981 SKU Ritel Indonesia (100% Barcode Pabrik &amp; Foto Asli)</strong> + Garansi Uji Coba 14 Hari.
            </p>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(295px, 1fr))', gap: '20px', alignItems: 'stretch' }}>
            {[
              {
                id: 'starter',
                name: 'Starter UMKM',
                badge: staffCount <= 2 && monthlyRevenueJt < 80 ? '⭐ PALING COCOK UNTUK TOKO ANDA' : 'COCOK UNTUK TOKO 1–2 KASIR',
                saveBadge: 'HEMAT 40%',
                normalPrice: 'Rp 250.000',
                price: 'Rp 149.000',
                unit: '/ bulan',
                dailyNote: 'Cuma Rp 4.900/hari — lebih murah dari 1 gelas es teh!',
                bonusNote: '🎁 Bonus: Template 981 SKU + Panduan Video Kasir',
                ctaText: 'Ambil Promo Starter',
                highlight: false,
                features: [
                  'Kasir POS Multi-Satuan (Dus, Slop & Ecer)',
                  'Manajemen Stok, HPP & Margin Otomatis',
                  '4-Lapis Anti-Double-Payment & Auto-Backup',
                  'Printer Bluetooth Mode Standby',
                  'Laporan Laba Rugi & Export Excel/PDF',
                ],
              },
              {
                id: 'pro',
                name: 'Pro Anti-Bocor',
                badge: '🔥 PALING LARIS • PALING COCOK UNTUK ANDA',
                saveBadge: 'HEMAT 40% • TERBATAS',
                normalPrice: 'Rp 499.000',
                price: 'Rp 299.000',
                unit: '/ bulan',
                dailyNote: 'Cuma Rp 9.900/hari untuk selamatkan jutaan rupiah/bulan!',
                bonusNote: '🎁 BONUS BULAN INI: Gratis Setup 981 SKU + Training Kasir (Senilai Rp 1,5 Juta)',
                ctaText: 'Ambil Promo Terbatas Sekarang',
                highlight: true,
                features: [
                  'Semua Fitur Starter UMKM',
                  'Blind SO HP Karyawan (/so) + Acak Rak 10+ Orang',
                  'Papan Audit NBH & Shrinkage Rate Indomaret',
                  'Buku Kas Multi-Rekening Auto-Sync',
                  'AI Apriori + Simulator Promo 100 Pembeli',
                  'Kalkulator e-Tax UMKM PP 55 & PKP',
                ],
              },
              {
                id: 'vip',
                name: 'Paket Terima Beres VIP',
                badge: '👑 KHUSUS OWNER ANTI RIBET • SISA 3 SLOT',
                saveBadge: 'HEMAT Rp 2 JUTA',
                normalPrice: 'Rp 7.500.000',
                price: 'Rp 5.500.000',
                unit: 'sekali bayar',
                dailyNote: 'Beli putus sekali bayar, langsung colok & jualan hari ini!',
                bonusNote: '🎁 BONUS VIP: Gratis Instalasi + Support Prioritas 6 Bulan',
                ctaText: 'Klaim Slot VIP Terbatas',
                highlight: false,
                features: [
                  'Perangkat Mini PC Kasir Siap Pakai (Pre-Installed POS Mart Pro)',
                  'Printer Thermal + Barcode Scanner',
                  'Bantuan Setup & Import 981 SKU Awal',
                  'Training Kasir & Owner Sampai Bisa',
                  'Garansi Perangkat & Support Prioritas 6 Bulan',
                ],
              },
            ].map((p) => (
              <div
                key={p.id}
                style={{
                  position: 'relative',
                  background: p.highlight ? 'linear-gradient(180deg, #ffffff 0%, #fff5f5 100%)' : '#1e293b',
                  color: p.highlight ? '#0f172a' : '#fff',
                  borderRadius: '20px',
                  padding: '26px',
                  border: p.highlight ? '3px solid #da291c' : '1px solid #334155',
                  boxShadow: p.highlight ? '0 20px 48px rgba(218,41,28,0.35)' : 'none',
                  transform: p.highlight ? 'translateY(-4px)' : 'none',
                  display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: '16px'
                }}
              >
                <div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                    <span style={{
                      fontSize: '10px', fontWeight: 900, padding: '4px 10px', borderRadius: '999px',
                      background: p.highlight ? '#da291c' : 'rgba(250,204,21,0.16)',
                      color: p.highlight ? '#fff' : '#fde047',
                      letterSpacing: '0.2px'
                    }}>
                      {p.badge}
                    </span>
                    <span style={{
                      fontSize: '10px', fontWeight: 900, padding: '3px 8px', borderRadius: '6px',
                      background: p.highlight ? '#fef08a' : 'rgba(74,222,128,0.16)',
                      color: p.highlight ? '#854d0e' : '#4ade80'
                    }}>
                      {p.saveBadge}
                    </span>
                  </div>

                  <h3 style={{ margin: '14px 0 6px', fontSize: '21px', fontWeight: 900 }}>{p.name}</h3>

                  <div style={{ fontSize: '13px', textDecoration: 'line-through', color: p.highlight ? '#94a3b8' : '#64748b', fontWeight: 700 }}>
                    Harga Normal: {p.normalPrice}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'baseline', gap: '6px', marginTop: '2px' }}>
                    <span style={{ fontSize: '32px', fontWeight: 900, color: p.highlight ? '#da291c' : '#38bdf8', letterSpacing: '-0.5px' }}>{p.price}</span>
                    <span style={{ fontSize: '13px', color: p.highlight ? '#64748b' : '#94a3b8', fontWeight: 700 }}>{p.unit}</span>
                  </div>
                  <div style={{ fontSize: '11.5px', fontWeight: 700, color: p.highlight ? '#059669' : '#93c5fd', marginTop: '4px', marginBottom: '12px' }}>
                    {p.dailyNote}
                  </div>

                  <div style={{
                    background: p.highlight ? '#fef2f2' : 'rgba(255,255,255,0.06)',
                    border: p.highlight ? '1px dashed #f87171' : '1px dashed rgba(255,255,255,0.2)',
                    borderRadius: '10px', padding: '8px 10px', fontSize: '11.5px', fontWeight: 800,
                    color: p.highlight ? '#991b1b' : '#fde68a', marginBottom: '14px', lineHeight: 1.4
                  }}>
                    {p.bonusNote}
                  </div>

                  <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: '9px', fontSize: '13px' }}>
                    {p.features.map((ft, j) => (
                      <li key={j} style={{ display: 'flex', alignItems: 'flex-start', gap: '8px' }}>
                        <CheckCircle2 size={16} color={p.highlight ? '#16a34a' : '#4ade80'} style={{ flexShrink: 0, marginTop: '2px' }} />
                        <span>{ft}</span>
                      </li>
                    ))}
                  </ul>
                </div>

                <a
                  href={buildWaLink(`Promo Terbatas ${p.name} (${p.price} ${p.unit})`)}
                  target="_blank"
                  rel="noreferrer"
                  style={{
                    padding: '13px 16px', borderRadius: '12px', textAlign: 'center', textDecoration: 'none',
                    fontWeight: 900, fontSize: '14px',
                    background: p.highlight ? 'linear-gradient(135deg, #da291c 0%, #b91c1c 100%)' : '#334155',
                    color: '#fff',
                    boxShadow: p.highlight ? '0 8px 20px rgba(218,41,28,0.35)' : 'none',
                    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '7px'
                  }}
                >
                  <MessageCircle size={16} /> {p.ctaText}
                </a>
              </div>
            ))}
          </div>

          {/* GARANSI TANPA RISIKO */}
          <div style={{
            marginTop: '28px', background: 'rgba(16,185,129,0.12)', border: '1px solid rgba(52,211,153,0.35)',
            borderRadius: '14px', padding: '14px 20px', textAlign: 'center', fontSize: '13px', color: '#d1fae5', fontWeight: 700
          }}>
            🛡️ <strong>Garansi 100% Tanpa Risiko (14 Hari):</strong> Coba langsung di toko Anda. Jika tidak terasa membantu mencegah kebocoran stok &amp; mempercepat kasir, tidak perlu lanjut bayar sepeser pun!
          </div>
        </div>
      </section>

      {/* FAQ */}
      <section style={{ maxWidth: '820px', margin: '0 auto', padding: '56px 20px' }}>
        <h2 style={{ textAlign: 'center', fontSize: '26px', fontWeight: 900, margin: '0 0 22px' }}>
          Pertanyaan yang Sering Ditanyakan Pemilik Toko
        </h2>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {FAQS.map((f, idx) => {
            const open = openFaq === idx;
            return (
              <div key={idx} style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: '14px', overflow: 'hidden' }}>
                <button
                  type="button"
                  onClick={() => setOpenFaq(open ? null : idx)}
                  style={{
                    width: '100%', textAlign: 'left', padding: '16px 18px', border: 'none', background: '#fff',
                    display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px',
                    cursor: 'pointer', fontSize: '14.5px', fontWeight: 800, color: '#0f172a'
                  }}
                >
                  <span>{f.q}</span>
                  {open ? <ChevronUp size={18} color="#64748b" /> : <ChevronDown size={18} color="#64748b" />}
                </button>
                {open && (
                  <div style={{ padding: '0 18px 16px', fontSize: '13.5px', color: '#475569', lineHeight: 1.6 }}>
                    {f.a}
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {/* BONUS DOWNLOAD TEMPLATE SKU */}
        <div style={{ marginTop: '36px', background: 'linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%)', border: '1.5px solid #93c5fd', borderRadius: '16px', padding: '20px 22px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '14px' }}>
          <div>
            <div style={{ fontSize: '15px', fontWeight: 900, color: '#1e3a8a', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <FileSpreadsheet size={18} color="#2563eb" /> Bonus Gratis: Template Master 981 SKU Ritel Indonesia (100% Barcode Pabrik &amp; Foto Asli)
            </div>
            <div style={{ fontSize: '13px', color: '#334155', marginTop: '3px' }}>
              Berisi daftar rokok, mie instan, sembako, kopi, dan minuman terlaris lengkap dengan konversi Dus/Slop/Renceng.
            </div>
          </div>
          <a
            href="/Template_Master_SKU_Ritel_Indonesia_POSMart.xlsx"
            download
            style={{
              padding: '10px 16px', borderRadius: '10px', background: '#2563eb', color: '#fff',
              fontWeight: 800, fontSize: '13px', textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: '6px'
            }}
          >
            <FileSpreadsheet size={15} /> Download Excel Gratis
          </a>
        </div>
      </section>

      {/* FOOTER */}
      <footer style={{ background: '#0f172a', color: '#94a3b8', padding: '28px 20px', textAlign: 'center', fontSize: '12.5px' }}>
        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', color: '#fff', fontWeight: 800, marginBottom: '4px' }}>
          <Store size={15} color="#f87171" /> POS MART — Sistem Kasir &amp; Audit Anti-Bocor Ritel Indonesia
        </div>
        <div>© {new Date().getFullYear()} POS Mart. Dibangun untuk Minimarket Mandiri, Agen Sembako &amp; Grosir.</div>
      </footer>
    </div>
  );
};

export default PromoLandingPage;
