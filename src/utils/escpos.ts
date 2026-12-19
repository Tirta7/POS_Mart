/**
 * ESC/POS Thermal Receipt Command Generator
 * Mendukung format struk thermal 58mm (32 karakter) dan 80mm (48 karakter).
 */

import type { SalesTransaction } from '../types';
import type { ReceiptOptions } from './receipt';
import { useSettingsStore, DEFAULT_INVOICE_FOOTER, defaultInvoiceHeader } from '../store/useSettingsStore';
import { useInventoryStore } from '../store/useInventoryStore';

// ESC/POS Command Constants
const ESC = 0x1B;
const GS = 0x1D;
const LF = 0x0A;

export interface EscPosOptions {
  paperWidth?: '58mm' | '80mm';
  autoCut?: boolean;
  copyLabel?: string;
}

export class EscPosBuilder {
  private buffer: number[] = [];
  private paperWidth: '58mm' | '80mm';
  private width: number;

  constructor(paperWidth: '58mm' | '80mm' = '58mm', compactFont: boolean = false) {
    this.paperWidth = paperWidth;
    this.width = compactFont
      ? (paperWidth === '80mm' ? 64 : 42)
      : (paperWidth === '80mm' ? 48 : 32);
    this.init();
    if (compactFont) {
      this.fontB(true);
    }
  }

  /**
   * Pilih Font B (9x17, lebih kecil & muat 42 char di 58mm / 64 char di 80mm)
   * atau Font A (12x24, standar 32 char di 58mm / 48 char di 80mm).
   */
  fontB(enable: boolean = true): this {
    this.buffer.push(ESC, 0x4D, enable ? 0x01 : 0x00);
    this.width = enable
      ? (this.paperWidth === '80mm' ? 64 : 42)
      : (this.paperWidth === '80mm' ? 48 : 32);
    return this;
  }

  /** Atur jarak antar baris lebih rapat (line spacing) agar struk compact & rapi */
  lineSpacing(dots: number = 22): this {
    this.buffer.push(ESC, 0x33, Math.max(16, Math.min(48, dots)));
    return this;
  }

  resetLineSpacing(): this {
    this.buffer.push(ESC, 0x32);
    return this;
  }

  getWidth(): number {
    return this.width;
  }

  appendRawBytes(bytes: number[] | Uint8Array): this {
    if (bytes instanceof Uint8Array) {
      for (let i = 0; i < bytes.length; i++) this.buffer.push(bytes[i]);
    } else {
      for (let i = 0; i < bytes.length; i++) this.buffer.push(bytes[i]);
    }
    return this;
  }

  init(): this {
    this.buffer.push(ESC, 0x40); // Initialize printer
    return this;
  }

  alignCenter(): this {
    this.buffer.push(ESC, 0x61, 0x01);
    return this;
  }

  alignLeft(): this {
    this.buffer.push(ESC, 0x61, 0x00);
    return this;
  }

  alignRight(): this {
    this.buffer.push(ESC, 0x61, 0x02);
    return this;
  }

  bold(enable: boolean = true): this {
    this.buffer.push(ESC, 0x45, enable ? 0x01 : 0x00);
    return this;
  }

  doubleSize(enable: boolean = true): this {
    this.buffer.push(GS, 0x21, enable ? 0x11 : 0x00);
    return this;
  }

  doubleHeight(enable: boolean = true): this {
    this.buffer.push(GS, 0x21, enable ? 0x01 : 0x00);
    return this;
  }

  newLine(count: number = 1): this {
    for (let i = 0; i < count; i++) {
      this.buffer.push(LF);
    }
    return this;
  }

  text(str: string): this {
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      this.buffer.push(code < 128 ? code : 0x20); // Fallback non-ASCII to space
    }
    return this;
  }

  textLine(str: string): this {
    return this.text(str).newLine();
  }

  divider(char: string = '-'): this {
    return this.alignLeft().textLine(char.repeat(this.width));
  }

  doubleDivider(): this {
    return this.divider('=');
  }

  /**
   * Word-wrap pintar agar teks panjang tidak terpotong di tengah kata.
   */
  wrapText(str: string, maxLen: number = this.width): string[] {
    const clean = String(str || '').replace(/\s+/g, ' ').trim();
    if (!clean) return [];
    if (clean.length <= maxLen) return [clean];

    const words = clean.split(' ');
    const lines: string[] = [];
    let current = '';

    for (const word of words) {
      if (!current) {
        if (word.length <= maxLen) {
          current = word;
        } else {
          // Pecah kata yang lebih panjang dari lebar kolom
          for (let i = 0; i < word.length; i += maxLen) {
            const slice = word.slice(i, i + maxLen);
            if (slice.length === maxLen) lines.push(slice);
            else current = slice;
          }
        }
      } else if (current.length + 1 + word.length <= maxLen) {
        current += ' ' + word;
      } else {
        lines.push(current);
        if (word.length <= maxLen) {
          current = word;
        } else {
          current = '';
          for (let i = 0; i < word.length; i += maxLen) {
            const slice = word.slice(i, i + maxLen);
            if (slice.length === maxLen) lines.push(slice);
            else current = slice;
          }
        }
      }
    }
    if (current) lines.push(current);
    return lines;
  }

  /** Cetak teks dengan word-wrap rapi (mendukung rata kiri / tengah) */
  wrappedLines(str: string, maxLen: number = this.width): this {
    const lines = this.wrapText(str, maxLen);
    for (const line of lines) {
      this.textLine(line);
    }
    return this;
  }

  /**
   * Baris 2 kolom: Rata kiri dan Rata kanan pas di batas kertas
   * Contoh: "Indomie Goreng                 3.500"
   */
  twoColumns(left: string, right: string): this {
    const r = right.trim();
    const availableLeft = Math.max(4, this.width - r.length - 1);
    let l = left.trim();
    if (l.length > availableLeft) {
      l = l.slice(0, availableLeft);
    }
    const spaces = Math.max(1, this.width - l.length - r.length);
    return this.textLine(l + ' '.repeat(spaces) + r);
  }

  /**
   * Baris item dengan nominal TEPAT di samping kanan nama item.
   * Jika nama item panjang, baris pertama memuat awal nama + nominal rata kanan,
   * dan sisa nama di-wrap rapi di baris berikutnya tanpa memotong kata.
   */
  itemWithAmount(leftTitle: string, rightAmount: string, indent: string = '   '): this {
    const r = rightAmount.trim();
    const firstLineMax = Math.max(10, this.width - r.length - 2);
    const wrapped = this.wrapText(leftTitle, firstLineMax);
    if (wrapped.length === 0) {
      return this.twoColumns('', r);
    }
    const first = wrapped[0];
    const spaces = Math.max(1, this.width - first.length - r.length);
    this.textLine(first + ' '.repeat(spaces) + r);

    if (wrapped.length > 1) {
      const restText = wrapped.slice(1).join(' ');
      const restLines = this.wrapText(restText, Math.max(10, this.width - indent.length));
      for (const line of restLines) {
        this.textLine(indent + line);
      }
    }
    return this;
  }

  cut(full: boolean = false): this {
    this.newLine(3);
    this.buffer.push(GS, 0x56, full ? 0x00 : 0x01); // Cut command
    return this;
  }

  getUint8Array(): Uint8Array {
    return new Uint8Array(this.buffer);
  }
}

/**
 * Format angka ke format Rupiah standar struk (tanpa simbol Rp agar hemat kolom)
 */
const fmtNum = (n: number | undefined): string => {
  return Number(n || 0).toLocaleString('id-ID');
};

/**
 * Mengonversi gambar URL/Base64 ke ESC/POS Raster Bit Image (GS v 0 0)
 * Diposisikan di tengah (Center Aligned) dan dikonversi ke monokrom hitam-putih murni.
 */
export async function imageToEscPosRaster(
  imgUrl: string,
  maxWidthPx: number = 240,
  maxHeightPx: number = 140
): Promise<number[]> {
  return new Promise((resolve) => {
    if (!imgUrl) return resolve([]);

    const img = new Image();
    img.crossOrigin = 'Anonymous';

    img.onload = () => {
      try {
        let w = img.naturalWidth || img.width || 200;
        let h = img.naturalHeight || img.height || 100;

        // Skala proporsional
        const ratio = Math.min(maxWidthPx / w, maxHeightPx / h, 1);
        w = Math.max(8, Math.round(w * ratio));
        h = Math.max(8, Math.round(h * ratio));

        // Lebar kelipatan 8 bit (1 byte)
        w = Math.ceil(w / 8) * 8;

        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return resolve([]);

        // Latar putih
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);

        const imgData = ctx.getImageData(0, 0, w, h);
        const pixels = imgData.data;
        const widthBytes = w / 8;
        const bytes: number[] = [];

        // Center command
        bytes.push(0x1B, 0x61, 0x01); // ESC a 1

        // GS v 0 0 xL xH yL yH
        bytes.push(
          0x1D, 0x76, 0x30, 0x00,
          widthBytes & 0xFF,
          (widthBytes >> 8) & 0xFF,
          h & 0xFF,
          (h >> 8) & 0xFF
        );

        for (let y = 0; y < h; y++) {
          for (let xByte = 0; xByte < widthBytes; xByte++) {
            let b = 0;
            for (let bit = 0; bit < 8; bit++) {
              const x = xByte * 8 + bit;
              const idx = (y * w + x) * 4;
              const r = pixels[idx];
              const g = pixels[idx + 1];
              const bPixel = pixels[idx + 2];
              const a = pixels[idx + 3];

              // Luminance grayscale
              const lum = 0.299 * r + 0.587 * g + 0.114 * bPixel;
              // Pixel gelap (< 175) dan tidak transparan -> bit 1 (hitam)
              if (a > 50 && lum < 175) {
                b |= (0x80 >> bit);
              }
            }
            bytes.push(b);
          }
        }

        // Line feed kecil setelah logo
        bytes.push(0x0A);
        resolve(bytes);
      } catch (e) {
        console.warn('Gagal memproses raster logo ESC/POS:', e);
        resolve([]);
      }
    };

    img.onerror = () => {
      resolve([]);
    };

    img.src = imgUrl;
  });
}

/**
 * Generate binary ESC/POS untuk Struk Uji Coba Printer Bluetooth
 */
export const buildTestReceiptBytes = async (storeName: string, options: EscPosOptions = {}): Promise<Uint8Array> => {
  const pWidth = options.paperWidth || '58mm';
  const builder = new EscPosBuilder(pWidth);
  const settings = useSettingsStore.getState();

  // 0. Cetak Logo Toko jika tersedia
  if (settings.appLogo) {
    const maxW = pWidth === '80mm' ? 180 : 130;
    const maxH = pWidth === '80mm' ? 90 : 65;
    const logoBytes = await imageToEscPosRaster(settings.appLogo, maxW, maxH);
    if (logoBytes.length > 0) {
      builder.appendRawBytes(logoBytes);
    }
  }

  builder
    .alignCenter()
    .bold(true)
    .doubleSize(true)
    .textLine(storeName || 'POS MART')
    .doubleSize(false)
    .textLine('UJI COBA PRINTER BLUETOOTH')
    .bold(false)
    .divider('-')
    .alignLeft()
    .twoColumns('Koneksi', 'Bluetooth ESC/POS')
    .twoColumns('Mode', 'Standby Auto-Reconnect')
    .twoColumns('Lebar Kertas', pWidth)
    .twoColumns('Status', 'STANDBY TERHUBUNG')
    .twoColumns('Waktu', new Date().toLocaleTimeString('id-ID'))
    .twoColumns('Tanggal', new Date().toLocaleDateString('id-ID'))
    .divider('-')
    .alignCenter()
    .bold(true)
    .textLine('*** PRINTER SIAP DIGUNAKAN ***')
    .bold(false)
    .textLine('Terima kasih telah menggunakan')
    .textLine('Sistem POS Swalayan Pintar')
    .newLine(2);

  if (options.autoCut) {
    builder.cut();
  } else {
    builder.newLine(3);
  }

  return builder.getUint8Array();
};

/**
 * Generate binary ESC/POS lengkap dari data transaksi penjualan
 */
export const buildReceiptEscPos = async (
  sale: SalesTransaction,
  receiptOpts: ReceiptOptions,
  printerOpts: EscPosOptions = {}
): Promise<Uint8Array> => {
  const pWidth = printerOpts.paperWidth || '58mm';
  const builder = new EscPosBuilder(pWidth, false);

  const settings = useSettingsStore.getState();
  const isPreview = Boolean(receiptOpts.isPreview);
  const headerRaw = (settings.invoiceHeader || '').trim() || defaultInvoiceHeader(receiptOpts.storeName || settings.appName || 'POS MART');
  const footerRaw = (settings.invoiceFooter || '').trim() || DEFAULT_INVOICE_FOOTER;

  // 0a. Watermark Header jika mode Nota Preview (sementara / belum dibayar)
  if (isPreview) {
    builder
      .divider('=')
      .alignCenter()
      .bold(true)
      .textLine('*** NOTA PREVIEW / SEMENTARA ***')
      .textLine('***      BELUM DIBAYAR       ***')
      .bold(false)
      .divider('=');
  }

  // 0. Cetak Logo Toko jika tersedia (Raster Image GS v 0)
  if (settings.appLogo) {
    const maxW = pWidth === '80mm' ? 180 : 130;
    const maxH = pWidth === '80mm' ? 90 : 65;
    const logoBytes = await imageToEscPosRaster(settings.appLogo, maxW, maxH);
    if (logoBytes.length > 0) {
      builder.appendRawBytes(logoBytes);
    }
  }

  // 1. Header Toko (Font A standar, rapi dengan word-wrap)
  const headerLines = headerRaw.split('\n').map((s: string) => s.trim()).filter(Boolean);

  builder.alignCenter().bold(true);
  if (headerLines.length > 0) {
    builder.doubleHeight(true).textLine(headerLines[0]).doubleHeight(false);
    builder.bold(false);
    for (let i = 1; i < headerLines.length; i++) {
      builder.wrappedLines(headerLines[i]);
    }
  }
  builder.bold(true);
  if (isPreview) {
    builder.textLine('[ NOTA PREVIEW - SEMENTARA ]');
  } else if (printerOpts.copyLabel) {
    builder.textLine(`[ ${printerOpts.copyLabel} ]`);
  } else {
    builder.textLine('STRUK PEMBELIAN');
  }
  builder.bold(false);

  // 2. Info Transaksi (Nota, Waktu, Kasir, Pelanggan)
  builder.divider('-');
  builder.alignLeft();
  builder.twoColumns('No. Nota', isPreview ? sale.id : sale.id.replace('INV-', ''));
  const dateFormatted = new Date(sale.date).toLocaleString('id-ID', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit'
  });
  builder.twoColumns('Waktu', dateFormatted);
  if (sale.employeeName || sale.employeeId) {
    builder.twoColumns('Kasir', sale.employeeName || sale.employeeId || 'Kasir');
  }
  const custName = receiptOpts.customerName || sale.customerName;
  if (custName && custName !== 'Retail' && custName !== 'Umum') {
    builder.twoColumns('Pelanggan', custName);
  }
  builder.divider('-');
  builder.bold(true).twoColumns('ITEM', 'TOTAL (Rp)').bold(false);
  builder.divider('-');

  // 3. Daftar Item (Nominal tepat di samping kanan nama item, qty x harga di baris bawah)
  builder.alignLeft();
  const products = useInventoryStore.getState().products;
  let totalQty = 0;
  for (let idx = 0; idx < sale.items.length; idx++) {
    const item = sale.items[idx];
    totalQty += Number(item.qty || 0);
    const p = products.find(x => x.id === item.productId);
    const unit = item.tierUnit || p?.unit || 'Pcs';

    // Tier badge ringkas agar tidak memenuhi lebar struk
    let tierBadge = '';
    if (item.tierType === 'BOX') {
      tierBadge = ' [DUS]';
    } else if (item.tierType === 'MID') {
      tierBadge = ` [${(item.tierUnit || 'SLOP').toUpperCase()}]`;
    } else if (item.tierType === 'WHOLESALE') {
      tierBadge = ' [GROSIR]';
    } else if (item.tierType === 'RETAIL') {
      tierBadge = ' [ECER]';
    } else if (item.tierUnit && p?.unit && item.tierUnit.toLowerCase() !== p.unit.toLowerCase()) {
      tierBadge = ` [${item.tierUnit.toUpperCase()}]`;
    }

    const itemTitle = `${idx + 1}. ${item.name}${tierBadge}`;
    const subtotalStr = fmtNum(item.subtotal);
    builder.bold(true).itemWithAmount(itemTitle, subtotalStr, '   ').bold(false);

    if (item.variantName && !item.variantName.startsWith('[')) {
      builder.wrappedLines(`   Varian: ${item.variantName}`);
    }

    const isCustom = Boolean(item.isCustomPrice || (item.originalPrice && item.originalPrice !== item.price));
    if (isCustom) {
      const customLabel = item.customPriceNote ? `*${item.customPriceNote}` : '*Harga Khusus';
      const origNote = (item.originalPrice && item.originalPrice !== item.price) ? ` (Normal: ${fmtNum(item.originalPrice)})` : '';
      builder.wrappedLines(`   ${customLabel}${origNote}`);
    }

    const qtyLine = `   ${item.qty} ${unit} x ${fmtNum(item.price)}`;
    builder.textLine(qtyLine);
  }

  // 4. Perhitungan Finansial
  builder.divider('-');
  builder.twoColumns('Total Item', `${sale.items.length} jenis / ${totalQty} qty`);
  builder.twoColumns('Subtotal', fmtNum(sale.subtotal || sale.total));

  if (sale.discount && sale.discount > 0) {
    builder.twoColumns('Diskon', `-${fmtNum(sale.discount)}`);
  }

  if (sale.shippingCost && sale.shippingCost > 0) {
    builder.twoColumns('Ongkir', `+${fmtNum(sale.shippingCost)}`);
  }

  if (sale.tax && sale.tax > 0) {
    builder.twoColumns(`PPN (${receiptOpts.taxRate || settings.taxRate || 11}%)`, fmtNum(sale.tax));
  }

  if (sale.rounding && sale.rounding !== 0) {
    builder.twoColumns('Pembulatan', fmtNum(sale.rounding));
  }

  builder.divider('=');
  builder.bold(true).doubleHeight(true);
  builder.twoColumns('TOTAL', `Rp ${fmtNum(sale.total)}`);
  builder.doubleHeight(false).bold(false);
  builder.divider('=');

  // 5. Pembayaran & Kembalian (atau Watermark Belum Dibayar untuk Nota Preview)
  if (isPreview) {
    builder.alignCenter().bold(true);
    builder.textLine('STATUS: BELUM DIBAYAR (PREVIEW)');
    builder.textLine('* BUKAN BUKTI PEMBAYARAN SAH *');
    builder.bold(false).alignLeft();
  } else {
    const payMethod = (sale.paymentMethod || 'TUNAI').toUpperCase();
    builder.twoColumns('Metode Bayar', payMethod);
    const isCash = payMethod === 'TUNAI';
    const isTempo = payMethod === 'TEMPO' || (sale.paymentStatus && sale.paymentStatus !== 'PAID');

    if (isTempo) {
      const paid = Number(sale.paidAmount || 0);
      const remain = sale.remainingAmount != null ? Number(sale.remainingAmount) : Math.max(0, Number(sale.total || 0) - paid);
      builder.twoColumns('Status', sale.paymentStatus === 'PARTIAL' ? 'CICILAN' : 'TEMPO');
      if (paid > 0) builder.twoColumns('DP / Terbayar', fmtNum(paid));
      builder.bold(true).twoColumns('Sisa Tagihan', fmtNum(remain)).bold(false);
    } else if (isCash) {
      const tendered = Number(sale.tendered || sale.total || 0);
      const change = Math.max(0, sale.change != null ? Number(sale.change) : (tendered - Number(sale.total || 0)));
      builder.twoColumns('Bayar (Tunai)', fmtNum(tendered));
      builder.bold(true).twoColumns('Kembalian', fmtNum(change)).bold(false);
    } else {
      builder.twoColumns('Dibayar', fmtNum(sale.total));
      builder.bold(true).twoColumns('Status', 'LUNAS').bold(false);
    }
  }

  if (sale.notes) {
    const cleanEscNote = String(sale.notes)
      .replace(/\[(?:DISCOUNT|DISKON):\d+\]/gi, '')
      .replace(/\[(?:SHIPPING|ONGKIR):\d+\]/gi, '')
      .replace(/\[(?:TENDERED|CHANGE|BAYAR|KEMBALIAN|TAX|DPP):\d+\]/gi, '')
      .replace(/\[ACC:[^\]]+\]/gi, '')
      .split('|')
      .map(s => s.trim())
      .filter(Boolean)
      .join(' - ');
    if (cleanEscNote) {
      builder.divider('-');
      builder.wrappedLines(`Catatan: ${cleanEscNote}`);
    }
  }

  builder.divider('-');

  // 6. Footer Struk (word-wrap rata tengah agar tidak patah kata)
  const footerLines = footerRaw.split('\n').map((s: string) => s.trim()).filter(Boolean);

  builder.alignCenter();
  for (const line of footerLines) {
    builder.wrappedLines(line);
  }
  if (isPreview) {
    builder.bold(true).textLine('=== AKHIR NOTA PREVIEW ===').bold(false);
  }

  // 7. Selesai & Potong Kertas
  if (printerOpts.autoCut) {
    builder.cut();
  } else {
    builder.newLine(4);
  }

  return builder.getUint8Array();
};
