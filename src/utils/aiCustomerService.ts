/**
 * Super-Smart Hybrid AI Customer Service Engine untuk POS Mart
 * 1. Live Store Data-Aware: bisa membaca omzet hari ini, stok menipis, cek harga/stok produk, produk terlaris, & aset modal secara real-time.
 * 2. Typo-Tolerant Indonesian NLP + Direct Menu Action Buttons (1-klik buka halaman terkait).
 * 3. Optional Live Generative LLM (Gemini 2.0 Flash / Groq / OpenAI) via /api/saas/ai-cs dengan fallback instan 100% offline-ready.
 */

export interface AiCsAction {
  label: string;
  to: string;
}

export interface AiCsAnswer {
  title: string;
  reply: string;
  followUps: string[];
  action?: AiCsAction;
  showWaButton?: boolean;
  engineBadge?: 'GEMINI_LIVE' | 'GROQ_LIVE' | 'OPENAI_LIVE' | 'SMART_DATA' | 'PANDUAN_INSTAN';
}

export interface StoreLiveContext {
  appName: string;
  isLoggedIn: boolean;
  products: Array<{
    id: string;
    name: string;
    sku?: string;
    barcode?: string;
    category?: string;
    unit?: string;
    stock: number;
    minStock?: number;
    purchasePrice: number;
    sellingPrice: number;
    wholesalePrice?: number;
    boxPrice?: number;
    boxCapacity?: number;
    isActive?: boolean;
  }>;
  sales: Array<{
    id: string;
    date: string;
    total: number;
    status?: string;
    paymentMethod?: string;
    items?: Array<{ productId: string; name: string; qty: number; price: number; subtotal: number }>;
  }>;
  employees: Array<{ id: string; name: string; role?: string; shift?: string; isActive?: boolean }>;
  rackAssignments?: Record<string, string>;
}

const formatIDR = (n: number) => 'Rp ' + Math.round(Number(n) || 0).toLocaleString('id-ID');

export const QUICK_QUESTIONS: string[] = [
  'Berapa omzet & stok menipis hari ini?',
  'Cara input stok barang baru',
  'Cara atur harga Dus, Slop & Ecer',
  'Cara setting printer Bluetooth',
  'Cara Blind SO & Acak Rak karyawan',
  'Harga paket & uji coba POS Mart',
];

// Normalisasi slang/singkatan/typo umum kasir Indonesia
const SLANG_MAP: Record<string, string> = {
  gmna: 'bagaimana', gmn: 'bagaimana', gimana: 'bagaimana', bgmn: 'bagaimana',
  stoc: 'stok', stock: 'stok', brg: 'barang', brng: 'barang',
  hrg: 'harga', hrga: 'harga', hrganya: 'harga',
  prnter: 'printer', printr: 'printer', blutut: 'bluetooth', bt: 'bluetooth',
  opnam: 'opname', opnme: 'opname', pjak: 'pajak', pjk: 'pajak',
  rekning: 'rekening', rek: 'rekening', omset: 'omzet',
  krywn: 'karyawan', ksr: 'kasir', trnsksi: 'transaksi',
  dobel: 'double', dble: 'double', eksel: 'excel', exel: 'excel',
};

function normalizeIndonesian(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s/-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => SLANG_MAP[w] || w)
    .join(' ');
}

function editDistance1(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1 || a.length < 4 || b.length < 4) return false;
  let i = 0;
  let j = 0;
  let diffs = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else {
      diffs++;
      if (diffs > 1) return false;
      if (a.length > b.length) i++;
      else if (b.length > a.length) j++;
      else { i++; j++; }
    }
  }
  return diffs + (a.length - i) + (b.length - j) <= 1;
}

interface KnowledgeTopic {
  id: string;
  title: string;
  keywords: string[];
  synonyms: string[];
  answer: string;
  followUps: string[];
  action?: AiCsAction;
  showWaButton?: boolean;
}

const KNOWLEDGE_BASE: KnowledgeTopic[] = [
  {
    id: 'input_stok',
    title: 'Cara Input Stok Barang Baru',
    keywords: ['input', 'tambah', 'stok', 'barang', 'produk', 'katalog', 'baru', 'masukkan', 'upload'],
    synonyms: ['nambah barang', 'input produk', 'masuk stok', 'tambah item', 'cara input', 'upload produk', 'draft'],
    answer:
      'Ada **3 cara mudah** untuk input stok barang di POS Mart:\n\n' +
      '**1. Input Manual 1-per-1:**\n' +
      '• Buka **Back-Office → Stock → Manajemen Stok** → klik **+ Tambah Produk**.\n' +
      '• Isi Nama, Kategori, Barcode, Satuan, HPP, Harga Jual, dan Stok Awal → **Simpan**.\n\n' +
      '**2. Input Cepat Massal via Draf:**\n' +
      '• Klik tombol **Draf** untuk menampung banyak barang sambil scan barcode, lalu klik **Posting ke Katalog**.\n\n' +
      '**3. Import Sekaligus dari Excel (981 SKU Asli):**\n' +
      '• Buka **Pengaturan → Export / Import Data**, download **Template 981 SKU Ritel Indonesia**, sesuaikan harga/stok, lalu **Import Master Excel**.',
    followUps: ['Cara atur harga Dus, Slop & Ecer', 'Cara atur posisi rak barang', 'Barang apa yang stoknya menipis?'],
    action: { label: 'Buka Manajemen Stok →', to: '/backoffice/stock' },
  },
  {
    id: 'multi_satuan',
    title: 'Cara Atur Harga Dus, Slop/Renceng, Grosir & Ecer',
    keywords: ['dus', 'slop', 'renceng', 'ecer', 'grosir', 'satuan', 'kemasan', 'hpp', 'modal', 'kardus', 'partai'],
    synonyms: ['beli dus jual ecer', 'multi satuan', 'harga bertingkat', 'konversi dus', 'satuan menengah'],
    answer:
      'POS Mart mendukung **4 level harga sekaligus** dalam 1 produk:\n\n' +
      '1. Buka **Manajemen Stok → Edit** (atau Tambah Produk).\n' +
      '2. Isi **Isi per 1 Dus** (contoh: Rokok `80`, Mie `40`, Kopi `12`) dan **Harga Beli per Dus** → **HPP per satuan otomatis terhitung**.\n' +
      '3. Isi **Harga Jual Eceran**, **Harga Grosir + Minimal Qty**, dan **Harga Jual 1 Dus**.\n' +
      '4. Untuk kemasan menengah (**Slop = 10 Bks** / **Lusin = 12 Pcs**), centang **Aktifkan Satuan Menengah**.\n' +
      '5. Saat kasir scan barcode di POS, popup **Pilih Level Kemasan** otomatis muncul dan potongan stok selalu presisi.',
    followUps: ['Cara input stok barang baru', 'Cara restock / pembelian ke supplier'],
    action: { label: 'Buka Manajemen Stok →', to: '/backoffice/stock' },
  },
  {
    id: 'printer_bluetooth',
    title: 'Cara Setting Printer Thermal Bluetooth (Mode Standby)',
    keywords: ['printer', 'bluetooth', 'cetak', 'struk', 'thermal', 'print', 'kertas', '58mm', '80mm', 'putus', 'pairing'],
    synonyms: ['sambung printer', 'tidak bisa print', 'printer putus', 'rpp02n', 'xprinter', 'panda'],
    answer:
      'Agar printer Bluetooth selalu **Standby** tanpa popup pairing berulang:\n\n' +
      '1. Nyalakan printer thermal Bluetooth Anda.\n' +
      '2. Buka **Back-Office → Pengaturan → Printer & Struk**.\n' +
      '3. Pilih ukuran kertas (**58mm** / **80mm**) → klik **Hubungkan & Kunci Printer BT** (pilih printer 1x saja) → **Test Print**.\n' +
      '4. **Tips Tahan Refresh Chrome:** Aktifkan `chrome://flags/#enable-web-bluetooth-new-permissions-backend` (**Enabled**) lalu restart Chrome.\n' +
      '5. Indikator hijau **● Nama Printer** akan tampil di header Kasir POS.',
    followUps: ['Cara transaksi di kasir POS', 'Cara cetak preview nota sementara'],
    action: { label: 'Buka Pengaturan Printer →', to: '/backoffice/settings' },
  },
  {
    id: 'blind_so',
    title: 'Cara Blind Stock Opname (SO) HP Karyawan & Acak Rak',
    keywords: ['so', 'opname', 'blind', 'nbh', 'hilang', 'curang', 'audit', 'shrinkage', 'acak'],
    synonyms: ['stock opname', 'stok opname', 'cek barang hilang', 'anti curang', 'indomaret', 'bagi tugas rak'],
    answer:
      'Sistem **Blind SO (SO Buta) Real-Time ala Indomaret** di POS Mart:\n\n' +
      '**Langkah Admin:**\n' +
      '1. Buka **Laporan & Analitik → Audit SO & NBH**.\n' +
      '2. Klik **Acak Tugas SO Karyawan**, centang karyawan masuk (bisa 10+ orang), pilih metode acak (**Per Rak / Per Slot / Bagi Rata**) → **Bagikan**.\n' +
      '3. Bagikan 1 link **`/so`** ke grup WA toko.\n\n' +
      '**Langkah Karyawan di HP:**\n' +
      '1. Buka `/so` dan login pakai akun masing-masing.\n' +
      '2. Daftar otomatis terkunci pada rak tugasnya dan **stok sistem disembunyikan (`•••`)**.\n' +
      '3. Hitung fisik → **Kirim Laporan SO** → hasil selisih, **Shrinkage Rate (%)**, & **NBH** langsung masuk real-time ke Admin.',
    followUps: ['Cara tambah akun karyawan & PIN', 'Cara atur posisi rak barang'],
    action: { label: 'Buka Audit SO & NBH →', to: '/backoffice/reports' },
  },
  {
    id: 'kasir_pos',
    title: 'Cara Transaksi Kasir POS, Pembayaran & Preview Nota',
    keywords: ['kasir', 'pos', 'bayar', 'pembayaran', 'transaksi', 'kembalian', 'tunai', 'qris', 'transfer', 'tempo', 'preview', 'double'],
    synonyms: ['cara jualan', 'cara checkout', 'nota sementara', 'transaksi double', 'keranjang hilang'],
    answer:
      'Cara memproses transaksi di **Kasir POS**:\n\n' +
      '1. **Tambah Barang:** Klik produk, scan barcode USB/BT, atau klik **Kamera / AI**.\n' +
      '2. **Preview Nota (Opsional):** Klik **Preview** untuk cetak estimasi ber-watermark *NOTA PREVIEW* tanpa memotong stok.\n' +
      '3. **Pembayaran:** Pilih metode (**TUNAI, QRIS, DEBIT/EDC, TRANSFER, TEMPO**), pilih **Rekening Tujuan**, lalu klik **BAYAR & CETAK STRUK**.\n\n' +
      '✅ Dilengkapi **4-Lapis Anti-Double-Payment** & **Auto-Backup Keranjang** sehingga tidak akan dobel transaksi walau internet lambat.',
    followUps: ['Berapa omzet & stok menipis hari ini?', 'Cara setting printer Bluetooth'],
    action: { label: 'Buka Kasir POS →', to: '/' },
  },
  {
    id: 'kas_rekening',
    title: 'Cara Kelola Kas & Multi-Rekening Bank + Pengeluaran',
    keywords: ['kas', 'rekening', 'bank', 'bca', 'bri', 'bni', 'mandiri', 'saldo', 'mutasi', 'pengeluaran', 'biaya', 'listrik', 'parkir', 'balance'],
    synonyms: ['uang masuk', 'cocokkan m-banking', 'pindah buku', 'tarik tunai', 'prive'],
    answer:
      'Agar laci tunai & rekening bank selalu **balance 100%**:\n\n' +
      '1. Buka **Laporan & Analitik → Kas & Rekening**.\n' +
      '2. Tambah rekening (BCA/BRI/Kas Laci Tunai) beserta saldo awalnya (bisa 5+ rekening).\n' +
      '3. Aktifkan **Auto-Sync POS** agar setiap transaksi kasir otomatis menambah saldo rekening terkait.\n' +
      '4. Catat biaya listrik, parkir, gaji via **+ Catat Pengeluaran** (otomatis potong Laba Bersih & saldo rekening).\n' +
      '5. Gunakan **Mutasi & Pindah Buku** untuk setor tunai ke bank & cetak **PDF Buku Mutasi**.',
    followUps: ['Cara hitung pajak otomatis (e-Tax)', 'Berapa omzet & stok menipis hari ini?'],
    action: { label: 'Buka Laporan & Kas →', to: '/backoffice/reports' },
  },
  {
    id: 'posisi_rak',
    title: 'Cara Atur Posisi Rak & Denah Lokasi Barang',
    keywords: ['rak', 'denah', 'lokasi', 'posisi', 'lorong', 'tingkat', 'slot'],
    synonyms: ['atur rak massal', 'peta rak', 'barang dimana'],
    answer:
      'Atur posisi ratusan barang sekaligus tanpa edit satu-per-satu:\n\n' +
      '1. Buka **Stock → Manajemen Stok** → klik tombol **Posisi Rak**.\n' +
      '2. Pilih kode rak (misal `A1-T1`), lalu centang banyak produk sekaligus atau scan barcode → **Simpan**.\n' +
      '3. Kode rak & denah visual akan otomatis tampil saat scan di Kasir POS maupun saat Blind SO.',
    followUps: ['Cara Blind SO & Acak Rak karyawan', 'Cara input stok barang baru'],
    action: { label: 'Buka Manajemen Stok →', to: '/backoffice/stock' },
  },
  {
    id: 'pembelian_po',
    title: 'Cara Restock PO Pembelian & Hutang Supplier',
    keywords: ['beli', 'pembelian', 'po', 'restock', 'supplier', 'distributor', 'kulakan', 'hutang', 'faktur'],
    synonyms: ['tambah stok kulakan', 'bayar supplier', 'nota pembelian'],
    answer:
      'Untuk mencatat kulakan / restock dari distributor:\n\n' +
      '1. Buka **Back-Office → Pembelian** (atau klik tombol merah **RESTOCK** di Kasir POS).\n' +
      '2. Pilih **Supplier**, tambahkan barang (satuan Dus/Ecer), dan masukkan harga beli faktur.\n' +
      '3. Pilih **Lunas** (potong rekening) atau **Tempo/Hutang** (masuk tab Hutang Supplier) → **Simpan**.',
    followUps: ['Barang apa yang stoknya menipis?', 'Cara catat Kas & Rekening bank'],
    action: { label: 'Buka Pembelian / PO →', to: '/backoffice/purchases' },
  },
  {
    id: 'pajak_etax',
    title: 'Cara Hitung Pajak Otomatis (e-Tax UMKM & PKP)',
    keywords: ['pajak', 'tax', 'etax', 'ppn', 'pph', 'umkm', 'pkp', 'npwp', 'ntpn', 'coretax', 'djp'],
    synonyms: ['pajak 0.5', 'pp 55', 'bebas pajak', 'lapor pajak'],
    answer:
      'POS Mart mendukung perpajakan **UMKM (PP 55/2022)** sekaligus **Perusahaan PKP (UU HPP)**:\n\n' +
      '1. Buka **Laporan & Analitik → Pajak & e-Tax**.\n' +
      '2. Pilih profil: **UMKM Orang Pribadi** (otomatis lacak kuota bebas pajak Rp 500 Juta/thn, selebihnya 0,5%), **UMKM Badan (0,5%)**, atau **PKP** (PPN Keluaran/Masukan + PPh 31E).\n' +
      '3. Catat bukti setor **NTPN**, cek **Panel Audit Zero-Fraud**, & download **Rekap PDF / Excel Pajak 3 Sheet**.',
    followUps: ['Cara catat Kas & Rekening bank', 'Cara export & import Excel'],
    action: { label: 'Buka Pajak & e-Tax →', to: '/backoffice/reports' },
  },
  {
    id: 'ai_apriori_sim',
    title: 'Cara Pakai AI Apriori & Simulator Promo 100 Pembeli',
    keywords: ['apriori', 'rekomendasi', 'bundling', 'promo', 'simulator', '100', 'ai', 'cross-sell', 'support', 'confidence', 'lift'],
    synonyms: ['pola pembelian', 'uji promo', 'dewan direksi', 'saran kasir'],
    answer:
      'Gunakan **2 mesin AI Analitik** di **Laporan & Analitik**:\n\n' +
      '1. **Pola Pembelian (AI Apriori):** Menemukan pasangan produk yang sering dibeli bersamaan → klik **Terapkan ke Kasir** untuk saran *cross-sell* otomatis.\n' +
      '2. **Simulator 100 Pembeli:** Uji ide promo bundling & diskon ke **100 calon pembeli simulasi** + penilaian **Dewan Direksi** lengkap dengan proyeksi laba bersih berdasarkan HPP asli toko.',
    followUps: ['Produk apa yang paling laris?', 'Berapa omzet & stok menipis hari ini?'],
    action: { label: 'Buka Laporan & Analitik →', to: '/backoffice/reports' },
  },
  {
    id: 'karyawan_akun',
    title: 'Cara Tambah Akun Karyawan, PIN & Shift',
    keywords: ['karyawan', 'user', 'akun', 'login', 'pin', 'password', 'shift', 'role', 'akses'],
    synonyms: ['tambah kasir', 'buat akun', 'ganti password'],
    answer:
      'Untuk menambah akun kasir/karyawan:\n\n' +
      '1. Buka **Back-Office → Data Karyawan** → klik **+ Tambah Karyawan**.\n' +
      '2. Isi Nama, Username, Password, PIN Cepat, Shift (**A / B / C**), dan Role.\n' +
      '3. Akun langsung bisa digunakan di Kasir POS maupun halaman **Blind SO (`/so`)** dari HP mereka.',
    followUps: ['Siapa saja karyawan aktif?', 'Cara Blind SO & Acak Rak karyawan'],
    action: { label: 'Buka Data Karyawan →', to: '/backoffice/employees' },
  },
  {
    id: 'export_backup',
    title: 'Cara Export, Import Excel & Backup Penuh (Termasuk Foto)',
    keywords: ['export', 'import', 'excel', 'backup', 'restore', 'pindah', 'foto', 'gambar', 'template', 'sku'],
    synonyms: ['cadangkan data', 'pindah komputer', 'download excel'],
    answer:
      'Untuk backup & import massal:\n\n' +
      '1. Buka **Pengaturan → Export / Import Data**.\n' +
      '2. **Backup Penuh:** Klik **Download Backup Penuh (`.posbackup.gz`)** — semua database, transaksi, rekening, rak, & foto produk tersimpan aman.\n' +
      '3. **Import Massal:** Download **Template 981 SKU Ritel Indonesia** (barcode pabrik & foto asli) lalu klik **Import Master Excel**.',
    followUps: ['Cara input stok barang baru', 'Cara atur posisi rak barang'],
    action: { label: 'Buka Export / Import →', to: '/backoffice/settings' },
  },
  {
    id: 'harga_paket',
    title: 'Promo Launching POS Mart & Uji Coba Gratis 14 Hari',
    keywords: ['harga', 'paket', 'biaya', 'langganan', 'beli', 'promo', 'gratis', 'demo', 'trial', 'wa', 'whatsapp', 'cs', 'kontak'],
    synonyms: ['berapa harganya', 'cara berlangganan', 'hubungi admin', 'sales'],
    answer:
      '🔥 **Promo Launching Terbatas POS Mart** *(Garansi Uji Coba 14 Hari + Bonus Template 981 SKU)*:\n\n' +
      '• **Starter UMKM:** ~~Rp 250rb~~ → **Rp 149.000/bln** *(HEMAT 40%)*.\n' +
      '• **Pro Anti-Bocor (Paling Laris):** ~~Rp 499rb~~ → **Rp 299.000/bln** *(lengkap Blind SO, Acak Rak, NBH, Multi-Rekening, AI Apriori, Simulator 100 Pembeli & e-Tax)*.\n' +
      '• **Paket Terima Beres VIP:** ~~Rp 7,5jt~~ → **Rp 5.500.000** *(Mini PC Siap Pakai + Printer + Scanner + Training)*.\n\n' +
      'Klik tombol **Hubungi CS WhatsApp (`0899-9964-538`)** di bawah untuk klaim slot promo!',
    followUps: ['Cara input stok barang baru', 'Cara Blind SO & Acak Rak karyawan'],
    action: { label: 'Lihat Halaman Promo →', to: '/promo' },
    showWaButton: true,
  },
];

function getLocalDateStr(val?: string | Date): string {
  const d = val ? new Date(val) : new Date();
  if (isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Bangun ringkasan teks singkat kondisi live toko untuk dikirim ke LLM (Gemini/Groq/OpenAI) */
export function buildStoreContextSummary(ctx: StoreLiveContext): string {
  if (!ctx.isLoggedIn) return `Pengunjung belum login (sedang melihat halaman publik / promo POS Mart).`;
  const activeProds = ctx.products.filter((p) => p.isActive !== false);
  const lowStock = activeProds.filter((p) => Number(p.stock) <= Number(p.minStock || 5));
  const todayStr = getLocalDateStr();
  const validSales = ctx.sales.filter((s) => s.status !== 'VOID');
  const todaySales = validSales.filter((s) => getLocalDateStr(s.date) === todayStr);
  const todayOmzet = todaySales.reduce((sum, s) => sum + (Number(s.total) || 0), 0);
  const totalOmzet = validSales.reduce((sum, s) => sum + (Number(s.total) || 0), 0);
  const totalAsset = activeProds.reduce((sum, p) => sum + (Number(p.stock) || 0) * (Number(p.purchasePrice) || 0), 0);

  const lowSample = lowStock.slice(0, 8).map((p) => `${p.name} (sisa ${p.stock} ${p.unit || 'Pcs'})`).join(', ');
  const prodSample = activeProds.slice(0, 15).map((p) => `${p.name}: stok ${p.stock}, ecer ${formatIDR(p.sellingPrice)}, hpp ${formatIDR(p.purchasePrice)}`).join('; ');

  return [
    `Nama Toko: ${ctx.appName}`,
    `Total Produk Aktif: ${activeProds.length} item | Nilai Aset Modal: ${formatIDR(totalAsset)}`,
    `Transaksi Hari Ini (${todayStr}): ${todaySales.length} nota, Omzet ${formatIDR(todayOmzet)}`,
    `Total Transaksi Tercatat: ${validSales.length} nota, Total Omzet ${formatIDR(totalOmzet)}`,
    `Stok Menipis/Habis (${lowStock.length} item): ${lowSample || 'Tidak ada'}`,
    `Karyawan Aktif: ${ctx.employees.filter((e) => e.isActive !== false).map((e) => `${e.name} (${e.role}, Shift ${e.shift || 'A'})`).join(', ')}`,
    `Contoh Produk Katalog: ${prodSample}`,
  ].join('\n');
}

/** Jawab pertanyaan berbasis DATA LIVE TOKO secara instan (tanpa butuh API key pun tetap super pintar!) */
function tryAnswerFromLiveStoreData(qNorm: string, raw: string, ctx: StoreLiveContext): AiCsAnswer | null {
  if (!ctx.isLoggedIn) return null;
  const activeProds = ctx.products.filter((p) => p.isActive !== false);
  const validSales = ctx.sales.filter((s) => s.status !== 'VOID');

  // 1. Cek Omzet / Penjualan / Ringkasan Hari Ini
  if (/(omzet|penjualan|pendapatan|nota|laku|ringkasan).*(hari ini|sekarang|total|toko)|berapa omzet|laporan hari ini/.test(qNorm)) {
    const todayStr = getLocalDateStr();
    const todaySales = validSales.filter((s) => getLocalDateStr(s.date) === todayStr);
    const todayOmzet = todaySales.reduce((sum, s) => sum + (Number(s.total) || 0), 0);
    const totalOmzet = validSales.reduce((sum, s) => sum + (Number(s.total) || 0), 0);
    const lowCount = activeProds.filter((p) => Number(p.stock) <= Number(p.minStock || 5)).length;

    return {
      title: `Ringkasan Live ${ctx.appName}`,
      reply:
        `📊 **Data Real-Time Toko Anda Saat Ini:**\n\n` +
        `• **Omzet Hari Ini:** **${formatIDR(todayOmzet)}** (${todaySales.length} nota)\n` +
        `• **Total Omzet Tercatat:** **${formatIDR(totalOmzet)}** (${validSales.length} nota valid)\n` +
        `• **Produk Aktif:** **${activeProds.length} item**\n` +
        `• **Peringatan Stok Menipis/Habis:** **${lowCount} item**\n\n` +
        `Ingin cek rincian barang yang menipis atau produk paling laris?`,
      followUps: ['Barang apa yang stoknya menipis?', 'Produk apa yang paling laris?', 'Berapa total nilai aset modal?'],
      action: { label: 'Buka Laporan & Analitik →', to: '/backoffice/reports' },
      engineBadge: 'SMART_DATA',
    };
  }

  // 2. Cek Stok Menipis / Habis
  if (/(stok|barang|produk).*(menipis|tipis|habis|kosong|kurang|restock)|peringatan stok/.test(qNorm)) {
    const outOfStock = activeProds.filter((p) => Number(p.stock) <= 0);
    const lowStock = activeProds.filter((p) => Number(p.stock) > 0 && Number(p.stock) <= Number(p.minStock || 5));
    const combined = [...outOfStock, ...lowStock].slice(0, 8);

    if (combined.length === 0) {
      return {
        title: 'Status Stok Toko Aman',
        reply: `✅ Kabar bagus! Dari **${activeProds.length} produk aktif**, saat ini **tidak ada barang yang stoknya habis atau di bawah batas minimum**.`,
        followUps: ['Berapa omzet & stok menipis hari ini?', 'Produk apa yang paling laris?'],
        action: { label: 'Buka Manajemen Stok →', to: '/backoffice/stock' },
        engineBadge: 'SMART_DATA',
      };
    }

    const lines = combined.map((p) => {
      const rk = ctx.rackAssignments?.[p.id] ? ` \`📍 ${ctx.rackAssignments[p.id]}\`` : '';
      const status = Number(p.stock) <= 0 ? 'HABIS' : `sisa ${p.stock} ${p.unit || 'Pcs'}`;
      return `• **${p.name}**${rk} — **${status}**`;
    });

    return {
      title: `Peringatan Stok (${outOfStock.length} Habis, ${lowStock.length} Menipis)`,
      reply:
        `⚠️ Berikut barang yang perlu segera di-restock:\n\n` +
        lines.join('\n') +
        (outOfStock.length + lowStock.length > 8 ? `\n• *...dan ${outOfStock.length + lowStock.length - 8} item lainnya.*` : ''),
      followUps: ['Cara restock / pembelian ke supplier', 'Berapa total nilai aset modal?'],
      action: { label: 'Buka Pembelian / Restock →', to: '/backoffice/purchases' },
      engineBadge: 'SMART_DATA',
    };
  }

  // 3. Cek Produk Paling Laris
  if (/(paling laris|terlaris|bestseller|sering dibeli|laku keras)/.test(qNorm)) {
    const freq = new Map<string, { name: string; qty: number; rev: number }>();
    validSales.forEach((tx) => {
      (tx.items || []).forEach((it) => {
        const cur = freq.get(it.productId) || { name: it.name, qty: 0, rev: 0 };
        cur.qty += Number(it.qty) || 0;
        cur.rev += Number(it.subtotal) || 0;
        freq.set(it.productId, cur);
      });
    });
    const top5 = Array.from(freq.values()).sort((a, b) => b.qty - a.qty).slice(0, 5);
    if (top5.length === 0) {
      return {
        title: 'Belum Ada Data Produk Terlaris',
        reply: 'Belum ada transaksi penjualan yang tercatat. Setelah transaksi berjalan, saya bisa langsung meranking produk terlaris toko Anda.',
        followUps: ['Cara transaksi di kasir POS', 'Cara pakai AI Apriori & Simulator'],
        engineBadge: 'SMART_DATA',
      };
    }
    return {
      title: 'Top 5 Produk Paling Laris di Toko Anda',
      reply:
        `🏆 **Produk Paling Laris (Real-Time):**\n\n` +
        top5.map((p, i) => `${i + 1}. **${p.name}** — terjual **${p.qty}** unit (${formatIDR(p.rev)})`).join('\n') +
        `\n\n💡 *Tips:* Pasangkan produk terlaris ini di tab **Simulator 100 Pembeli** untuk bikin promo bundling!`,
      followUps: ['Cara pakai AI Apriori & Simulator', 'Barang apa yang stoknya menipis?'],
      action: { label: 'Buka Simulator 100 Pembeli →', to: '/backoffice/reports' },
      engineBadge: 'SMART_DATA',
    };
  }

  // 4. Cek Total Nilai Aset Modal / Jumlah Produk
  if (/(aset|nilai modal|total stok|berapa produk|jumlah barang)/.test(qNorm)) {
    const totalUnits = activeProds.reduce((s, p) => s + Math.max(0, Number(p.stock) || 0), 0);
    const totalModal = activeProds.reduce((s, p) => s + Math.max(0, Number(p.stock) || 0) * (Number(p.purchasePrice) || 0), 0);
    const totalPotensi = activeProds.reduce((s, p) => s + Math.max(0, Number(p.stock) || 0) * (Number(p.sellingPrice) || 0), 0);
    return {
      title: 'Nilai Aset & Inventaris Toko',
      reply:
        `📦 **Ringkasan Aset Stok Saat Ini:**\n\n` +
        `• **Total Produk Aktif:** **${activeProds.length} SKU** (${totalUnits.toLocaleString('id-ID')} unit fisik)\n` +
        `• **Total Nilai Aset (Modal HPP):** **${formatIDR(totalModal)}**\n` +
        `• **Potensi Omzet Eceran:** **${formatIDR(totalPotensi)}**\n` +
        `• **Estimasi Potensi Laba Kotor:** **+${formatIDR(Math.max(0, totalPotensi - totalModal))}**`,
      followUps: ['Barang apa yang stoknya menipis?', 'Berapa omzet & stok menipis hari ini?'],
      action: { label: 'Buka Manajemen Stok →', to: '/backoffice/stock' },
      engineBadge: 'SMART_DATA',
    };
  }

  // 5. Cek Daftar Karyawan Aktif
  if (/(siapa.*karyawan|daftar karyawan|jumlah karyawan|karyawan aktif)/.test(qNorm)) {
    const activeEmps = ctx.employees.filter((e) => e.isActive !== false);
    return {
      title: `Daftar Karyawan Aktif (${activeEmps.length} Orang)`,
      reply:
        activeEmps.length === 0
          ? 'Belum ada data karyawan aktif. Anda bisa menambahkannya di menu **Data Karyawan**.'
          : activeEmps.map((e, i) => `${i + 1}. **${e.name}** — ${e.role || 'Staff'} (Shift ${e.shift || 'A'})`).join('\n'),
      followUps: ['Cara Blind SO & Acak Rak karyawan', 'Cara tambah akun karyawan & PIN'],
      action: { label: 'Buka Data Karyawan →', to: '/backoffice/employees' },
      engineBadge: 'SMART_DATA',
    };
  }

  // 6. Pencarian Langsung Produk di Katalog (misal: "stok sampoerna", "harga indomie", "cek teh botol")
  if (/(cek|cari|berapa|stok|harga|rak|dimana)/.test(qNorm)) {
    const cleanTerms = qNorm
      .replace(/\b(cek|cari|berapa|stok|harga|jual|beli|modal|hpp|rak|dimana|posisi|tinggal|sisa|produk|barang|item|yang|di|toko|saya|ini|ada)\b/g, ' ')
      .trim()
      .split(/\s+/)
      .filter((w) => w.length >= 3);

    if (cleanTerms.length > 0) {
      const matched = activeProds
        .filter((p) => {
          const hay = `${p.name} ${p.sku || ''} ${p.barcode || ''} ${p.category || ''}`.toLowerCase();
          return cleanTerms.every((t) => hay.includes(t));
        })
        .slice(0, 4);

      if (matched.length > 0) {
        const details = matched.map((p) => {
          const rk = ctx.rackAssignments?.[p.id] ? ` • \`📍 Rak ${ctx.rackAssignments[p.id]}\`` : '';
          const dusInfo = p.boxPrice && p.boxCapacity && p.boxCapacity > 1
            ? ` | Dus (${p.boxCapacity}): **${formatIDR(p.boxPrice)}**`
            : '';
          return (
            `• **${p.name}**${rk}\n` +
            `  Stok: **${p.stock} ${p.unit || 'Pcs'}** | HPP: ${formatIDR(p.purchasePrice)} | Ecer: **${formatIDR(p.sellingPrice)}**${dusInfo}`
          );
        });
        return {
          title: `Hasil Cek Katalog (${matched.length} Produk Ditemukan)`,
          reply: details.join('\n\n'),
          followUps: ['Barang apa yang stoknya menipis?', 'Cara atur harga Dus, Slop & Ecer'],
          action: { label: 'Buka Manajemen Stok →', to: '/backoffice/stock' },
          engineBadge: 'SMART_DATA',
        };
      }
    }
  }

  // Hindari warning unused raw
  void raw;
  return null;
}

export function askPosMartAiCsLocal(question: string, ctx?: StoreLiveContext): AiCsAnswer {
  const raw = (question || '').trim();
  const qNorm = normalizeIndonesian(raw);
  const qWords = qNorm.split(/\s+/).filter(Boolean);

  // Sapaan umum
  if (/^(halo|hai|hi|hello|assalamualaikum|selamat (pagi|siang|sore|malam)|p|permisi)\b/.test(qNorm) && qNorm.length < 35) {
    return {
      title: 'Halo! Saya AI CS POS Mart',
      reply:
        'Selamat datang di **AI Customer Service POS Mart** 👋\n\n' +
        'Sekarang saya lebih pintar! Selain menjawab panduan aplikasi, saya juga bisa **membaca data live toko Anda** — coba tanyakan:\n' +
        '• *"Berapa omzet hari ini?"*\n' +
        '• *"Barang apa yang stoknya menipis?"*\n' +
        '• *"Cek stok & harga Indomie"*\n' +
        '• *"Cara Blind SO & Acak Rak karyawan"*',
      followUps: QUICK_QUESTIONS.slice(0, 4),
      engineBadge: 'PANDUAN_INSTAN',
    };
  }

  // 1. Prioritaskan jawaban Live Store Data jika user menanyakan data tokonya
  if (ctx) {
    const liveAns = tryAnswerFromLiveStoreData(qNorm, raw, ctx);
    if (liveAns) return liveAns;
  }

  // 2. Pencocokan Knowledge Base dengan toleransi typo (Levenshtein distance <= 1)
  let bestTopic: KnowledgeTopic | null = null;
  let bestScore = 0;

  for (const topic of KNOWLEDGE_BASE) {
    let score = 0;
    for (const syn of topic.synonyms) {
      if (qNorm.includes(syn)) score += 7;
    }
    for (const kw of topic.keywords) {
      if (qNorm.includes(kw)) {
        score += kw.length >= 5 ? 3.5 : 2;
      } else if (qWords.some((w) => editDistance1(w, kw))) {
        score += 2.5;
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestTopic = topic;
    }
  }

  if (bestTopic && bestScore >= 2) {
    return {
      title: bestTopic.title,
      reply: bestTopic.answer,
      followUps: bestTopic.followUps,
      action: bestTopic.action,
      showWaButton: bestTopic.showWaButton,
      engineBadge: 'PANDUAN_INSTAN',
    };
  }

  return {
    title: 'Butuh Bantuan Lebih Lanjut?',
    reply:
      `Saya belum menemukan panduan persis untuk *"${raw}"*, tapi Anda bisa menanyakan:\n\n` +
      '• **Data Live Toko:** *"Omzet hari ini"*, *"Stok menipis"*, *"Produk terlaris"*, atau *"Cek harga [nama barang]"*.\n' +
      '• **Panduan Fitur:** Input stok, harga Dus/Slop/Ecer, Printer Bluetooth, Blind SO karyawan, Kas Rekening, & Pajak e-Tax.\n' +
      '• **Mode AI Generatif (Gemini):** Klik ikon ⚙️ di kanan atas chat ini untuk menghubungkan API Key Gemini gratis agar AI bisa menjawab pertanyaan bebas apa pun!',
    followUps: QUICK_QUESTIONS.slice(0, 4),
    showWaButton: true,
    engineBadge: 'PANDUAN_INSTAN',
  };
}

/** Entry point utama: coba Live LLM (Gemini/Groq/OpenAI) jika tersedia, lalu fallback super cepat ke Smart Data-Aware Local Engine */
export async function askPosMartAiCsSmart(params: {
  question: string;
  history: Array<{ sender: 'ai' | 'user'; text: string }>;
  storeContext: StoreLiveContext;
  customApiKey?: string;
}): Promise<AiCsAnswer> {
  const { question, history, storeContext, customApiKey } = params;
  const localFallback = askPosMartAiCsLocal(question, storeContext);

  // Jika ada API key tersimpan di browser atau kemungkinan ada di server .env, coba panggil /api/saas/ai-cs
  try {
    const controller = new AbortController();
    const t = window.setTimeout(() => controller.abort(), 9000);
    try {
      const res = await fetch('/api/saas/ai-cs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': 'TID-DEMO-123',
        },
        body: JSON.stringify({
          question,
          history: history.slice(-6),
          storeContext: buildStoreContextSummary(storeContext),
          customApiKey: customApiKey || '',
        }),
        signal: controller.signal,
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.ok && data?.reply) {
          return {
            title: localFallback.engineBadge === 'SMART_DATA' ? localFallback.title : 'AI POS Mart (Live)',
            reply: data.reply,
            followUps: localFallback.followUps,
            action: localFallback.action,
            showWaButton: localFallback.showWaButton,
            engineBadge: data.mode || 'GEMINI_LIVE',
          };
        }
      }
    } finally {
      window.clearTimeout(t);
    }
  } catch {
    // Fallback diam-diam ke Smart Local Engine
  }

  return localFallback;
}
