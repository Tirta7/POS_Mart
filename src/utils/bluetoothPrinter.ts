/**
 * Singleton Persistent Web Bluetooth Printer Manager (Mode Standby)
 *
 * Fitur utama:
 * - Menyimpan `activeDevice` & `activeCharacteristic` di level modul agar koneksi GATT
 *   tetap hidup saat berpindah halaman/rute (tidak pernah disconnect setelah selesai cetak).
 * - Menyimpan metadata perangkat terkunci `{ id, name, locked: true, paperSize: 58 | 80 }` di localStorage.
 * - Auto-reconnect di background ketika `gattserverdisconnected` terpicu secara tidak sengaja.
 * - `tryAutoReconnectBluetooth()` mendukung silent reconnect setelah refresh halaman
 *   via `navigator.bluetooth.getDevices()` tanpa popup pairing.
 * - Pengiriman ESC/POS menggunakan chunk ~180 byte dengan `writeValueWithoutResponse`
 *   (fallback `writeValue`) agar stabil di RPP02N / Xprinter / Panda / MPT-II.
 */

import { buildReceiptEscPos, buildTestReceiptBytes } from './escpos';
import type { SalesTransaction } from '../types';
import type { ReceiptOptions } from './receipt';

export const CHROME_BT_PERMISSIONS_FLAG_URL =
  'chrome://flags/#enable-web-bluetooth-new-permissions-backend';

export const LOCKED_PRINTER_STORAGE_KEY = 'pos_bt_locked_printer';
const LEGACY_DEVICE_NAME_KEY = 'pos_printer_device_name';
const LEGACY_DEVICE_ID_KEY = 'pos_printer_device_id';
const LEGACY_PAPER_WIDTH_KEY = 'pos_printer_width';
const AUTO_RECONNECT_KEY = 'pos_printer_autoreconnect';

// Layanan Bluetooth GATT standar yang digunakan printer thermal ESC/POS (RPP02N, Xprinter, Panda, PT-210, MPT-II, POS-58, dll)
export const THERMAL_PRINTER_SERVICES: string[] = [
  '000018f0-0000-1000-8000-00805f9b34fb', // Standard Printer Service
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2', // Pos-58 / VSC / Panda / MPT
  '49535343-fe7d-4ae5-8fa9-9fafd205e455', // ISSC Bluetooth Serial (Micro-printer)
  '0000ff00-0000-1000-8000-00805f9b34fb', // Custom vendor BLE / RPP02N / Xprinter
  '0000fee7-0000-1000-8000-00805f9b34fb', // Jerry / Bluetooth POS
  '0000ffe0-0000-1000-8000-00805f9b34fb', // HM-10 / CC2541 Serial
  '0000fff0-0000-1000-8000-00805f9b34fb', // Generic Thermal POS BLE
  '0000ae00-0000-1000-8000-00805f9b34fb', // Common 58mm Mobile POS
];

export type PaperSizeMm = 58 | 80;

export interface LockedBluetoothPrinterMeta {
  id: string;
  name: string;
  locked: boolean;
  paperSize: PaperSizeMm;
  serviceUuid?: string;
  characteristicUuid?: string;
}

export type BluetoothConnectionStatus = 'standby' | 'locked' | 'disconnected';

export interface BluetoothPrinterStatusSnapshot {
  isSupported: boolean;
  status: BluetoothConnectionStatus;
  isConnected: boolean;
  isConnecting: boolean;
  isLocked: boolean;
  deviceId: string | null;
  deviceName: string | null;
  paperSize: PaperSizeMm;
  paperWidth: '58mm' | '80mm';
  lastPrintedAt: string | null;
  error: string | null;
  disconnectAlert: string | null;
}

type StatusListener = (snapshot: BluetoothPrinterStatusSnapshot) => void;

// ============================================================================
// MODULE-LEVEL SINGLETON STATE (persists across route changes)
// ============================================================================
let activeDevice: any = null;
let activeCharacteristic: any = null;
let isConnectingNow = false;
let isReconnectingNow = false;
let manualDisconnectFlag = false;
let bgReconnectTimer: ReturnType<typeof setTimeout> | null = null;
let bgReconnectAttempts = 0;
let lastPrintedAt: string | null = null;
let lastError: string | null = null;
let lastDisconnectAlert: string | null = null;

const statusListeners = new Set<StatusListener>();
let boundDisconnectDevice: any = null;
let boundDisconnectHandler: (() => void) | null = null;

// ============================================================================
// STORAGE HELPERS
// ============================================================================
function isWebBluetoothSupported(): boolean {
  return typeof navigator !== 'undefined' && 'bluetooth' in navigator;
}

export function loadLockedPrinterMeta(): LockedBluetoothPrinterMeta | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem(LOCKED_PRINTER_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const paperSize: PaperSizeMm = parsed.paperSize === 80 ? 80 : 58;
        if (parsed.id || parsed.name) {
          return {
            id: String(parsed.id || ''),
            name: String(parsed.name || 'Printer Bluetooth'),
            locked: parsed.locked !== false,
            paperSize,
            serviceUuid: typeof parsed.serviceUuid === 'string' ? parsed.serviceUuid : undefined,
            characteristicUuid: typeof parsed.characteristicUuid === 'string' ? parsed.characteristicUuid : undefined,
          };
        }
      }
    }
  } catch {
    // ignore malformed JSON
  }

  // Migrasi otomatis dari format key lama (pos_printer_device_id / pos_printer_device_name)
  const legacyId = localStorage.getItem(LEGACY_DEVICE_ID_KEY);
  const legacyName = localStorage.getItem(LEGACY_DEVICE_NAME_KEY);
  const legacyWidth = localStorage.getItem(LEGACY_PAPER_WIDTH_KEY);
  if (legacyId || legacyName) {
    const migrated: LockedBluetoothPrinterMeta = {
      id: legacyId || '',
      name: legacyName || 'Printer Bluetooth',
      locked: true,
      paperSize: legacyWidth === '80mm' ? 80 : 58,
    };
    saveLockedPrinterMeta(migrated);
    return migrated;
  }

  return null;
}

export function saveLockedPrinterMeta(meta: LockedBluetoothPrinterMeta): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(LOCKED_PRINTER_STORAGE_KEY, JSON.stringify(meta));
    localStorage.setItem(LEGACY_DEVICE_NAME_KEY, meta.name);
    if (meta.id) {
      localStorage.setItem(LEGACY_DEVICE_ID_KEY, meta.id);
    }
    localStorage.setItem(LEGACY_PAPER_WIDTH_KEY, meta.paperSize === 80 ? '80mm' : '58mm');
  } catch {
    // ignore storage quota errors
  }
}

export function clearLockedPrinterMeta(): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.removeItem(LOCKED_PRINTER_STORAGE_KEY);
    localStorage.removeItem(LEGACY_DEVICE_NAME_KEY);
    localStorage.removeItem(LEGACY_DEVICE_ID_KEY);
  } catch {
    // ignore
  }
}

export function getSavedPaperSize(): PaperSizeMm {
  const meta = loadLockedPrinterMeta();
  if (meta) return meta.paperSize;
  if (typeof window !== 'undefined') {
    return localStorage.getItem(LEGACY_PAPER_WIDTH_KEY) === '80mm' ? 80 : 58;
  }
  return 58;
}

export function setBluetoothPaperSize(size: PaperSizeMm): void {
  if (typeof window !== 'undefined') {
    localStorage.setItem(LEGACY_PAPER_WIDTH_KEY, size === 80 ? '80mm' : '58mm');
  }
  const meta = loadLockedPrinterMeta();
  if (meta) {
    saveLockedPrinterMeta({ ...meta, paperSize: size });
  }
  emitStatus();
}

// ============================================================================
// STATUS & SUBSCRIPTION
// ============================================================================
export function getBluetoothPrinterStatus(): BluetoothPrinterStatusSnapshot {
  const meta = loadLockedPrinterMeta();
  const isConnected = Boolean(activeDevice?.gatt?.connected && activeCharacteristic);
  const isLocked = Boolean(meta?.locked && (meta.id || meta.name));
  const paperSize = getSavedPaperSize();
  const deviceName = activeDevice?.name || meta?.name || null;
  const deviceId = activeDevice?.id || meta?.id || null;

  const status: BluetoothConnectionStatus = isConnected
    ? 'standby'
    : isLocked
    ? 'locked'
    : 'disconnected';

  return {
    isSupported: isWebBluetoothSupported(),
    status,
    isConnected,
    isConnecting: isConnectingNow || isReconnectingNow,
    isLocked,
    deviceId,
    deviceName,
    paperSize,
    paperWidth: paperSize === 80 ? '80mm' : '58mm',
    lastPrintedAt,
    error: lastError,
    disconnectAlert: lastDisconnectAlert,
  };
}

function emitStatus(): void {
  const snapshot = getBluetoothPrinterStatus();
  statusListeners.forEach((fn) => {
    try {
      fn(snapshot);
    } catch {
      // ignore listener error
    }
  });
}

export function subscribeBluetoothStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  listener(getBluetoothPrinterStatus());
  return () => {
    statusListeners.delete(listener);
  };
}

export function clearBluetoothError(): void {
  lastError = null;
  emitStatus();
}

export function clearBluetoothDisconnectAlert(): void {
  lastDisconnectAlert = null;
  emitStatus();
}

// ============================================================================
// GATT CONNECTION & BACKGROUND AUTO-RECONNECT
// ============================================================================
function cancelBackgroundReconnect(): void {
  if (bgReconnectTimer) {
    clearTimeout(bgReconnectTimer);
    bgReconnectTimer = null;
  }
  bgReconnectAttempts = 0;
}

function detachDisconnectListener(): void {
  if (boundDisconnectDevice && boundDisconnectHandler) {
    try {
      boundDisconnectDevice.removeEventListener('gattserverdisconnected', boundDisconnectHandler);
    } catch {
      // ignore
    }
  }
  boundDisconnectDevice = null;
  boundDisconnectHandler = null;
}

function scheduleBackgroundReconnect(): void {
  if (manualDisconnectFlag) return;
  const meta = loadLockedPrinterMeta();
  if (!meta?.locked) return;
  if (typeof window !== 'undefined' && localStorage.getItem(AUTO_RECONNECT_KEY) === 'false') {
    return;
  }
  if (bgReconnectAttempts >= 4) return;

  const delays = [1200, 2500, 4500, 7000];
  const delay = delays[bgReconnectAttempts] ?? 5000;
  bgReconnectAttempts += 1;

  if (bgReconnectTimer) clearTimeout(bgReconnectTimer);
  bgReconnectTimer = setTimeout(async () => {
    bgReconnectTimer = null;
    if (manualDisconnectFlag) return;
    const snap = getBluetoothPrinterStatus();
    if (snap.isConnected) {
      bgReconnectAttempts = 0;
      return;
    }
    const ok = await tryAutoReconnectBluetooth({ silent: true, allowPicker: false });
    if (ok) {
      bgReconnectAttempts = 0;
    } else if (!manualDisconnectFlag && bgReconnectAttempts < 4) {
      scheduleBackgroundReconnect();
    }
  }, delay);
}

async function resolveWriteCharacteristic(
  server: any,
  cached?: { serviceUuid?: string; characteristicUuid?: string }
): Promise<{ characteristic: any; serviceUuid?: string; characteristicUuid?: string }> {
  // 0. FAST PATH: Langsung ambil UUID service & characteristic yang sudah di-cache (<100ms)
  if (cached?.serviceUuid && cached?.characteristicUuid) {
    try {
      const svc = await server.getPrimaryService(cached.serviceUuid);
      const ch = await svc.getCharacteristic(cached.characteristicUuid);
      if (ch && (ch.properties?.writeWithoutResponse || ch.properties?.write)) {
        return {
          characteristic: ch,
          serviceUuid: cached.serviceUuid,
          characteristicUuid: cached.characteristicUuid,
        };
      }
    } catch {
      // Cache invalid, lanjut ke pencarian standar
    }
  }

  let writeChar: any = null;
  let foundServiceUuid: string | undefined;

  // 1. Coba enumerasi semua primary services jika browser mengizinkan
  try {
    const services = await server.getPrimaryServices();
    if (services && services.length > 0) {
      for (const service of services) {
        try {
          const characteristics = await service.getCharacteristics();
          const fastChar = characteristics.find((c: any) => c.properties?.writeWithoutResponse);
          const stdChar = characteristics.find((c: any) => c.properties?.write);
          if (fastChar || stdChar) {
            writeChar = fastChar || stdChar;
            foundServiceUuid = service.uuid;
            break;
          }
        } catch {
          // continue
        }
      }
    }
  } catch {
    // getPrimaryServices tanpa filter dapat dibatasi Chrome; lanjut fallback per UUID
  }

  // 2. Fallback paralel per UUID layanan thermal printer standar (jauh lebih cepat daripada serial)
  if (!writeChar) {
    const results = await Promise.allSettled(
      THERMAL_PRINTER_SERVICES.map(async (uuid) => {
        const service = await server.getPrimaryService(uuid);
        const characteristics = await service.getCharacteristics();
        const fastChar = characteristics.find((c: any) => c.properties?.writeWithoutResponse);
        const stdChar = characteristics.find((c: any) => c.properties?.write);
        const picked = fastChar || stdChar;
        if (!picked) throw new Error('No writable char');
        return { characteristic: picked, serviceUuid: service.uuid || uuid, characteristicUuid: picked.uuid };
      })
    );
    const hit = results.find((r): r is PromiseFulfilledResult<any> => r.status === 'fulfilled');
    if (hit) {
      return hit.value;
    }
  }

  if (!writeChar) {
    throw new Error(
      'Karakteristik pengiriman data printer tidak ditemukan. Pastikan printer mendukung mode ESC/POS.'
    );
  }

  return {
    characteristic: writeChar,
    serviceUuid: foundServiceUuid,
    characteristicUuid: writeChar.uuid,
  };
}

async function establishGattSession(
  device: any,
  cached?: { serviceUuid?: string; characteristicUuid?: string }
): Promise<{ device: any; characteristic: any; serviceUuid?: string; characteristicUuid?: string }> {
  let server = device?.gatt;
  if (!server) {
    throw new Error('GATT server tidak tersedia pada perangkat Bluetooth ini.');
  }

  // Jika sudah tersambung & karakteristik masih valid, langsung pakai (Standby reuse)
  if (server.connected && activeDevice === device && activeCharacteristic) {
    return {
      device,
      characteristic: activeCharacteristic,
      serviceUuid: cached?.serviceUuid,
      characteristicUuid: cached?.characteristicUuid,
    };
  }

  // Sambungkan GATT jika belum connected (tanpa memutus paksa bila sudah connected!)
  let attempts = 0;
  while (!server.connected && attempts < 3) {
    try {
      attempts += 1;
      server = await device.gatt.connect();
      break;
    } catch (err) {
      if (attempts >= 3) throw err;
      await new Promise((r) => setTimeout(r, 150));
    }
  }

  const resolved = await resolveWriteCharacteristic(server, cached);

  // Pasang listener gattserverdisconnected untuk auto-reconnect di background
  detachDisconnectListener();
  const handleDisconnected = () => {
    activeCharacteristic = null;
    // Jangan hapus activeDevice agar kita bisa langsung gatt.connect() ulang di background!
    const name = device?.name || loadLockedPrinterMeta()?.name || 'Printer Bluetooth';
    if (!manualDisconnectFlag) {
      lastDisconnectAlert = `Printer Bluetooth (${name}) terputus sementara. Mencoba menyambung ulang otomatis...`;
      emitStatus();
      scheduleBackgroundReconnect();
    } else {
      activeDevice = null;
      emitStatus();
    }
  };

  device.addEventListener('gattserverdisconnected', handleDisconnected);
  boundDisconnectDevice = device;
  boundDisconnectHandler = handleDisconnected;

  // Aktifkan watchAdvertisements secara non-blocking (fire-and-forget) agar TIDAK memperlambat koneksi!
  if (typeof device.watchAdvertisements === 'function' && !device._posMartAdvBound) {
    try {
      device._posMartAdvBound = true;
      device.addEventListener('advertisementreceived', () => {
        if (!manualDisconnectFlag && !(activeDevice?.gatt?.connected && activeCharacteristic)) {
          void tryAutoReconnectBluetooth({ silent: true, allowPicker: false });
        }
      });
      void device.watchAdvertisements().catch(() => {});
    } catch {
      // Tidak semua platform mendukung watchAdvertisements
    }
  }

  return {
    device,
    characteristic: resolved.characteristic,
    serviceUuid: resolved.serviceUuid,
    characteristicUuid: resolved.characteristicUuid,
  };
}

// ============================================================================
// PUBLIC API
// ============================================================================

/**
 * Menghubungkan & mengunci printer Bluetooth baru (membuka picker Bluetooth 1x saja).
 */
export async function connectAndLockBluetoothPrinter(): Promise<boolean> {
  const nav = navigator as any;
  if (!nav?.bluetooth) {
    lastError = 'Browser Anda tidak mendukung Web Bluetooth. Gunakan Google Chrome atau Microsoft Edge.';
    emitStatus();
    return false;
  }

  cancelBackgroundReconnect();
  manualDisconnectFlag = false;
  isConnectingNow = true;
  lastError = null;
  emitStatus();

  try {
    const device = await nav.bluetooth.requestDevice({
      acceptAllDevices: true,
      optionalServices: THERMAL_PRINTER_SERVICES,
    });

    if (!device) {
      throw new Error('Tidak ada perangkat printer yang dipilih.');
    }

    // Jika sebelumnya ada perangkat lain yang terhubung, putuskan bersih
    if (activeDevice && activeDevice !== device && activeDevice.gatt?.connected) {
      try {
        manualDisconnectFlag = true;
        activeDevice.gatt.disconnect();
      } catch {
        // ignore
      }
      manualDisconnectFlag = false;
    }

    const { characteristic, serviceUuid, characteristicUuid } = await establishGattSession(device);
    activeDevice = device;
    activeCharacteristic = characteristic;

    const effectiveName = device.name || 'Printer Bluetooth';
    saveLockedPrinterMeta({
      id: device.id || '',
      name: effectiveName,
      locked: true,
      paperSize: getSavedPaperSize(),
      serviceUuid,
      characteristicUuid,
    });

    isConnectingNow = false;
    lastError = null;
    lastDisconnectAlert = null;
    emitStatus();
    return true;
  } catch (err: any) {
    isConnectingNow = false;
    lastError =
      err?.name === 'NotFoundError'
        ? 'Pencarian dibatalkan atau printer tidak dipilih.'
        : err?.message || 'Gagal menyambungkan ke printer Bluetooth.';
    emitStatus();
    return false;
  }
}

/**
 * Auto-reconnect Mode Standby:
 * a) Pakai langsung `activeDevice` jika masih ada di memori (tanpa scan ulang).
 * b) Jika halaman habis di-refresh, cari perangkat yang sudah diizinkan lewat
 *    `navigator.bluetooth.getDevices()` yang cocok dengan `id` / `name` terkunci.
 * c) Hanya buka `requestDevice()` jika `allowPicker: true` dan perangkat tidak ditemukan.
 */
export async function tryAutoReconnectBluetooth(options?: {
  silent?: boolean;
  allowPicker?: boolean;
}): Promise<boolean> {
  const silent = options?.silent ?? true;
  const allowPicker = options?.allowPicker ?? false;

  const nav = navigator as any;
  if (!nav?.bluetooth) {
    if (!silent) {
      lastError = 'Browser Anda tidak mendukung Web Bluetooth. Gunakan Chrome atau Edge.';
      emitStatus();
    }
    return false;
  }

  // a.1) Sudah standby & karakteristik aktif
  if (activeDevice?.gatt?.connected && activeCharacteristic) {
    lastError = null;
    lastDisconnectAlert = null;
    emitStatus();
    return true;
  }

  const meta = loadLockedPrinterMeta();
  if (!meta && !activeDevice) {
    if (allowPicker) {
      return await connectAndLockBluetoothPrinter();
    }
    if (!silent) {
      lastError = 'Belum ada printer Bluetooth yang dikunci. Hubungkan di Pengaturan terlebih dahulu.';
      emitStatus();
    }
    return false;
  }

  if (isReconnectingNow || isConnectingNow) {
    return false;
  }

  manualDisconnectFlag = false;
  isReconnectingNow = true;
  if (!silent) {
    lastError = null;
  }
  emitStatus();

  try {
    let targetDevice: any = activeDevice;

    // b) Jika halaman baru di-refresh (activeDevice belum di memori), cek getDevices()
    if (!targetDevice && typeof nav.bluetooth.getDevices === 'function') {
      try {
        const devices: any[] = await nav.bluetooth.getDevices();
        if (devices && devices.length > 0) {
          const savedId = meta?.id?.trim();
          const savedName = meta?.name?.trim().toLowerCase();
          targetDevice =
            devices.find((d) => savedId && d.id === savedId) ||
            devices.find(
              (d) =>
                savedName &&
                d.name &&
                (d.name.trim().toLowerCase() === savedName ||
                  d.name.toLowerCase().includes(savedName))
            ) ||
            devices[0];
        }
      } catch (e) {
        console.warn('navigator.bluetooth.getDevices() tidak tersedia / dibatasi:', e);
      }
    }

    // c) Jika tidak ketemu lewat memori maupun getDevices()
    if (!targetDevice) {
      isReconnectingNow = false;
      emitStatus();
      if (allowPicker) {
        return await connectAndLockBluetoothPrinter();
      }
      if (!silent) {
        lastError = `Browser belum mengizinkan auto-reconnect untuk ${meta?.name || 'printer'}. Klik "Hubungkan & Kunci Printer BT" atau aktifkan flag Chrome Web Bluetooth.`;
        emitStatus();
      }
      return false;
    }

    const { device, characteristic, serviceUuid, characteristicUuid } = await establishGattSession(
      targetDevice,
      meta ? { serviceUuid: meta.serviceUuid, characteristicUuid: meta.characteristicUuid } : undefined
    );
    activeDevice = device;
    activeCharacteristic = characteristic;

    const effectiveName = device.name || meta?.name || 'Printer Bluetooth';
    saveLockedPrinterMeta({
      id: device.id || meta?.id || '',
      name: effectiveName,
      locked: true,
      paperSize: meta?.paperSize || getSavedPaperSize(),
      serviceUuid: serviceUuid || meta?.serviceUuid,
      characteristicUuid: characteristicUuid || meta?.characteristicUuid,
    });

    isReconnectingNow = false;
    lastError = null;
    lastDisconnectAlert = null;
    cancelBackgroundReconnect();
    emitStatus();
    return true;
  } catch (err: any) {
    console.warn('Auto-reconnect Bluetooth gagal:', err);
    isReconnectingNow = false;
    if (!silent) {
      lastError = `Gagal menyambungkan ke ${meta?.name || 'printer'}. Pastikan printer menyala dan dalam jangkauan Bluetooth.`;
    }
    emitStatus();
    return false;
  }
}

/**
 * Memutus koneksi Bluetooth.
 * - `unlock: true` (default untuk "Putuskan & Lepas Kunci"): memutus GATT & menghapus kunci di localStorage.
 * - `unlock: false`: memutus GATT sementara tetapi tetap menyimpan kunci perangkat.
 */
export function disconnectBluetoothPrinter(options?: { unlock?: boolean }): void {
  const unlock = options?.unlock ?? false;
  manualDisconnectFlag = true;
  cancelBackgroundReconnect();
  detachDisconnectListener();

  try {
    if (activeDevice?.gatt?.connected) {
      activeDevice.gatt.disconnect();
    }
  } catch (e) {
    console.warn('Error saat disconnect GATT:', e);
  }

  activeDevice = null;
  activeCharacteristic = null;
  lastDisconnectAlert = null;
  lastError = null;

  if (unlock) {
    clearLockedPrinterMeta();
  }

  emitStatus();
}

/**
 * Mengirim data ESC/POS mentah ke printer Bluetooth dalam chunk ~180 byte.
 * TIDAK memanggil `device.gatt.disconnect()` setelah selesai agar tetap Standby!
 */
export async function sendEscPosBytesBluetooth(data: Uint8Array): Promise<boolean> {
  if (!activeCharacteristic || !activeDevice?.gatt?.connected) {
    const ok = await tryAutoReconnectBluetooth({ silent: true, allowPicker: false });
    if (!ok || !activeCharacteristic) {
      lastError = 'Printer Bluetooth belum terhubung. Klik tombol Sambungkan atau hubungkan di Pengaturan.';
      emitStatus();
      return false;
    }
  }

  try {
    const CHUNK_SIZE = 180;
    for (let i = 0; i < data.length; i += CHUNK_SIZE) {
      const chunk = data.slice(i, i + CHUNK_SIZE);
      if (
        activeCharacteristic.properties?.writeWithoutResponse &&
        typeof activeCharacteristic.writeValueWithoutResponse === 'function'
      ) {
        await activeCharacteristic.writeValueWithoutResponse(chunk);
      } else if (typeof activeCharacteristic.writeValueWithResponse === 'function') {
        await activeCharacteristic.writeValueWithResponse(chunk);
      } else if (typeof activeCharacteristic.writeValue === 'function') {
        await activeCharacteristic.writeValue(chunk);
      } else {
        throw new Error('Karakteristik Bluetooth tidak mendukung operasi tulis.');
      }
      // Jeda mikro agar buffer printer thermal (RPP02N / Xprinter / Panda) tidak overflow
      await new Promise((r) => setTimeout(r, 20));
    }

    lastPrintedAt = new Date().toISOString();
    lastError = null;
    emitStatus();
    return true;
  } catch (err: any) {
    console.error('Gagal mengirim data cetak ESC/POS:', err);
    lastError = `Gagal mengirim data cetak: ${err?.message || err}`;
    emitStatus();
    return false;
  }
}

/**
 * Cetak struk uji coba langsung melalui koneksi Bluetooth Standby.
 */
export async function testPrintBluetooth(
  storeName: string = 'POS MART',
  options?: { autoCut?: boolean }
): Promise<boolean> {
  if (!activeCharacteristic || !activeDevice?.gatt?.connected) {
    const ok = await tryAutoReconnectBluetooth({ silent: false, allowPicker: true });
    if (!ok) return false;
  }

  const paperWidth = getSavedPaperSize() === 80 ? '80mm' : '58mm';
  const bytes = await buildTestReceiptBytes(storeName, {
    paperWidth,
    autoCut: options?.autoCut ?? false,
  });

  return await sendEscPosBytesBluetooth(bytes);
}

/**
 * Cetak struk transaksi penjualan lengkap melalui koneksi Bluetooth Standby.
 */
export async function printReceiptViaBluetooth(
  sale: SalesTransaction,
  receiptOptions: ReceiptOptions,
  printerOptions?: {
    autoCut?: boolean;
    printDoubleCopies?: boolean;
    allowPickerFallback?: boolean;
  }
): Promise<boolean> {
  if (!activeCharacteristic || !activeDevice?.gatt?.connected) {
    const ok = await tryAutoReconnectBluetooth({
      silent: !printerOptions?.allowPickerFallback,
      allowPicker: printerOptions?.allowPickerFallback ?? true,
    });
    if (!ok) return false;
  }

  const paperWidth = getSavedPaperSize() === 80 ? '80mm' : '58mm';
  const isDouble = receiptOptions.isPreview ? false : Boolean(printerOptions?.printDoubleCopies);
  const copies = isDouble ? 2 : 1;

  for (let c = 0; c < copies; c++) {
    const copyLabel = isDouble
      ? c === 0
        ? 'LEMBAR PELANGGAN'
        : 'LEMBAR TOKO / ARSIP'
      : undefined;

    const bytes = await buildReceiptEscPos(sale, receiptOptions, {
      paperWidth,
      autoCut: printerOptions?.autoCut ?? false,
      copyLabel,
    });

    const ok = await sendEscPosBytesBluetooth(bytes);
    if (!ok) {
      return false;
    }

    if (c < copies - 1) {
      await new Promise((resolve) => setTimeout(resolve, 750));
    }
  }

  return true;
}

// ============================================================================
// AUTO-RECONNECT BOOTSTRAP (saat halaman dibuka / refresh / tab fokus kembali)
// ============================================================================
if (typeof window !== 'undefined') {
  const triggerBootReconnect = () => {
    const meta = loadLockedPrinterMeta();
    const autoRec = localStorage.getItem(AUTO_RECONNECT_KEY) !== 'false';
    if (!meta?.locked || !autoRec || manualDisconnectFlag) return;
    const snap = getBluetoothPrinterStatus();
    if (!snap.isConnected && !snap.isConnecting) {
      void tryAutoReconnectBluetooth({ silent: true, allowPicker: false });
    }
  };

  // Lepaskan sesi GATT dengan bersih tepat sebelum halaman di-refresh/ditutup
  // agar printer BLE (RPP02N/Xprinter) langsung siap menerima koneksi baru dalam <100ms
  const releaseOnUnload = () => {
    try {
      if (activeDevice?.gatt?.connected) {
        manualDisconnectFlag = true;
        activeDevice.gatt.disconnect();
      }
    } catch {
      // ignore
    }
  };
  window.addEventListener('pagehide', releaseOnUnload);
  window.addEventListener('beforeunload', releaseOnUnload);

  // Langsung coba reconnect seketika tanpa menunggu 450ms
  void triggerBootReconnect();
  setTimeout(triggerBootReconnect, 700);
  setTimeout(triggerBootReconnect, 2200);

  window.addEventListener('focus', () => {
    setTimeout(triggerBootReconnect, 300);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      setTimeout(triggerBootReconnect, 300);
    }
  });

  // Fallback user gesture pertama jika browser menunda GATT connect sebelum interaksi
  const onFirstGesture = () => {
    triggerBootReconnect();
  };
  window.addEventListener('pointerdown', onFirstGesture, { once: true, passive: true });
  window.addEventListener('keydown', onFirstGesture, { once: true, passive: true });
  window.addEventListener('touchstart', onFirstGesture, { once: true, passive: true });
}
