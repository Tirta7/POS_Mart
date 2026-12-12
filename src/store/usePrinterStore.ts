import { create } from 'zustand';
import type { SalesTransaction } from '../types';
import type { ReceiptOptions } from '../utils/receipt';
import {
  connectAndLockBluetoothPrinter,
  disconnectBluetoothPrinter,
  getBluetoothPrinterStatus,
  subscribeBluetoothStatus,
  tryAutoReconnectBluetooth,
  sendEscPosBytesBluetooth,
  testPrintBluetooth,
  printReceiptViaBluetooth,
  setBluetoothPaperSize,
  clearBluetoothError,
  clearBluetoothDisconnectAlert,
  type BluetoothConnectionStatus,
  type PaperSizeMm,
} from '../utils/bluetoothPrinter';

interface PrinterState {
  isSupported: boolean;
  status: BluetoothConnectionStatus;
  isConnected: boolean;
  isConnecting: boolean;
  isLocked: boolean;
  deviceName: string | null;
  deviceId: string | null;
  paperSize: PaperSizeMm;
  paperWidth: '58mm' | '80mm';
  autoCut: boolean;
  autoPrintOnCheckout: boolean;
  autoReconnect: boolean;
  printDoubleCopies: boolean;
  lastPrintedAt: string | null;
  error: string | null;
  disconnectAlert: string | null;

  connect: () => Promise<boolean>;
  reconnectSavedDevice: (silent?: boolean) => Promise<boolean>;
  disconnect: (unlock?: boolean) => void;
  forgetDevice: () => void;
  sendBytes: (data: Uint8Array) => Promise<boolean>;
  testPrint: (storeName?: string) => Promise<boolean>;
  printReceiptBluetooth: (
    sale: SalesTransaction,
    options: ReceiptOptions,
    allowPickerFallback?: boolean
  ) => Promise<boolean>;
  setPaperWidth: (width: '58mm' | '80mm') => void;
  setPaperSize: (size: PaperSizeMm) => void;
  setAutoCut: (val: boolean) => void;
  setAutoPrintOnCheckout: (val: boolean) => void;
  setAutoReconnect: (val: boolean) => void;
  setPrintDoubleCopies: (val: boolean) => void;
  clearError: () => void;
  clearDisconnectAlert: () => void;
}

export const usePrinterStore = create<PrinterState>((set, get) => {
  const initialSnap = getBluetoothPrinterStatus();
  const savedAutoCut =
    typeof window !== 'undefined' && localStorage.getItem('pos_printer_autocut') === 'true';
  const savedAutoPrint =
    typeof window === 'undefined' || localStorage.getItem('pos_printer_autoprint') !== 'false';
  const savedAutoReconnect =
    typeof window === 'undefined' || localStorage.getItem('pos_printer_autoreconnect') !== 'false';
  const savedDoubleCopies =
    typeof window !== 'undefined' && localStorage.getItem('pos_printer_double_copies') === 'true';

  // Sinkronkan perubahan status real-time dari singleton bluetoothPrinter
  subscribeBluetoothStatus((snap) => {
    set({
      isSupported: snap.isSupported,
      status: snap.status,
      isConnected: snap.isConnected,
      isConnecting: snap.isConnecting,
      isLocked: snap.isLocked,
      deviceName: snap.deviceName,
      deviceId: snap.deviceId,
      paperSize: snap.paperSize,
      paperWidth: snap.paperWidth,
      lastPrintedAt: snap.lastPrintedAt,
      error: snap.error,
      disconnectAlert: snap.disconnectAlert,
    });
  });

  return {
    isSupported: initialSnap.isSupported,
    status: initialSnap.status,
    isConnected: initialSnap.isConnected,
    isConnecting: initialSnap.isConnecting,
    isLocked: initialSnap.isLocked,
    deviceName: initialSnap.deviceName,
    deviceId: initialSnap.deviceId,
    paperSize: initialSnap.paperSize,
    paperWidth: initialSnap.paperWidth,
    autoCut: savedAutoCut,
    autoPrintOnCheckout: savedAutoPrint,
    autoReconnect: savedAutoReconnect,
    printDoubleCopies: savedDoubleCopies,
    lastPrintedAt: initialSnap.lastPrintedAt,
    error: initialSnap.error,
    disconnectAlert: initialSnap.disconnectAlert,

    clearError: () => clearBluetoothError(),
    clearDisconnectAlert: () => clearBluetoothDisconnectAlert(),

    setPaperSize: (size) => {
      setBluetoothPaperSize(size);
    },

    setPaperWidth: (width) => {
      setBluetoothPaperSize(width === '80mm' ? 80 : 58);
    },

    setAutoCut: (val) => {
      if (typeof window !== 'undefined') {
        localStorage.setItem('pos_printer_autocut', String(val));
      }
      set({ autoCut: val });
    },

    setAutoPrintOnCheckout: (val) => {
      if (typeof window !== 'undefined') {
        localStorage.setItem('pos_printer_autoprint', String(val));
      }
      set({ autoPrintOnCheckout: val });
    },

    setAutoReconnect: (val) => {
      if (typeof window !== 'undefined') {
        localStorage.setItem('pos_printer_autoreconnect', String(val));
      }
      set({ autoReconnect: val });
    },

    setPrintDoubleCopies: (val) => {
      if (typeof window !== 'undefined') {
        localStorage.setItem('pos_printer_double_copies', String(val));
      }
      set({ printDoubleCopies: val });
    },

    connect: async () => {
      return await connectAndLockBluetoothPrinter();
    },

    reconnectSavedDevice: async (silent = false) => {
      return await tryAutoReconnectBluetooth({
        silent,
        allowPicker: !silent,
      });
    },

    disconnect: (unlock = false) => {
      disconnectBluetoothPrinter({ unlock });
    },

    forgetDevice: () => {
      disconnectBluetoothPrinter({ unlock: true });
    },

    sendBytes: async (data: Uint8Array) => {
      return await sendEscPosBytesBluetooth(data);
    },

    testPrint: async (storeName = 'POS MART') => {
      return await testPrintBluetooth(storeName, {
        autoCut: get().autoCut,
      });
    },

    printReceiptBluetooth: async (
      sale: SalesTransaction,
      options: ReceiptOptions,
      allowPickerFallback = true
    ) => {
      const state = get();
      return await printReceiptViaBluetooth(sale, options, {
        autoCut: state.autoCut,
        printDoubleCopies: state.printDoubleCopies,
        allowPickerFallback,
      });
    },
  };
});
