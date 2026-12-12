import React, { useEffect, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { X, Camera, CheckCircle, AlertCircle, Sparkles, ScanLine, Plus, Zap } from 'lucide-react';
import {
  loadLocalVisionProfiles,
  fetchVisionProfilesFromServer,
  extractVisualSignature,
  captureFrameDataUrl,
  matchFrameAgainstProfiles,
  detectProductWithCloudVision,
  cosineSimilarity,
  type VisionProductProfile,
  type VisionMatchCandidate,
} from '../utils/visionAi';
import {
  loadLocalRacks,
  fetchRacksFromServer,
  type RackState,
} from '../utils/racks';
import { RackVisualDiagram } from './RackVisualDiagram';

interface CatalogProductLite {
  id: string;
  name: string;
  category?: string;
  type?: string;
  price?: number;
  availableStock?: number;
}

interface BarcodeScannerCameraProps {
  onScan: (decodedText: string) => string | null | undefined | void;
  onClose: () => void;
  enableVisionMode?: boolean;
  products?: CatalogProductLite[];
  onVisionSelect?: (productId: string) => string | null | undefined | void;
}

function playBeep(freq: number = 820) {
  try {
    const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
    const oscillator = audioCtx.createOscillator();
    const gainNode = audioCtx.createGain();
    oscillator.connect(gainNode);
    gainNode.connect(audioCtx.destination);
    oscillator.type = 'sine';
    oscillator.frequency.value = freq;
    gainNode.gain.setValueAtTime(0.6, audioCtx.currentTime);
    gainNode.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.1);
    oscillator.start(audioCtx.currentTime);
    oscillator.stop(audioCtx.currentTime + 0.1);
  } catch {
    // Abaikan bila audio belum diizinkan
  }
}

const BarcodeScannerCamera: React.FC<BarcodeScannerCameraProps> = ({
  onScan,
  onClose,
  enableVisionMode = false,
  products = [],
  onVisionSelect,
}) => {
  const [scanMode, setScanMode] = useState<'barcode' | 'vision'>('barcode');
  const [rackState, setRackState] = useState<RackState>(() => loadLocalRacks());
  useEffect(() => {
    let active = true;
    fetchRacksFromServer().then((st) => { if (active) setRackState(st); }).catch(() => {});
    return () => { active = false; };
  }, []);
  const [error, setError] = useState<string>('Meminta izin akses kamera...');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // Barcode refs
  const scannerRef = useRef<Html5Qrcode | null>(null);
  const barcodeStopPromiseRef = useRef<Promise<void>>(Promise.resolve());
  const lastScanRef = useRef<{ text: string; time: number }>({ text: '', time: 0 });
  const feedbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onScanRef = useRef(onScan);
  useEffect(() => { onScanRef.current = onScan; }, [onScan]);

  // Vision AI state & refs
  const onVisionSelectRef = useRef(onVisionSelect);
  useEffect(() => { onVisionSelectRef.current = onVisionSelect; }, [onVisionSelect]);
  const productsRef = useRef(products);
  useEffect(() => { productsRef.current = products; }, [products]);

  const visionVideoRef = useRef<HTMLVideoElement | null>(null);
  const visionStreamRef = useRef<MediaStream | null>(null);
  const visionIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const stableStreakRef = useRef<{ productId: string; count: number; lastAddedAt: number }>({
    productId: '',
    count: 0,
    lastAddedAt: 0,
  });
  const prevFrameVecRef = useRef<number[] | null>(null);
  const visionReadyAtRef = useRef<number>(0);

  const [visionProfiles, setVisionProfiles] = useState<VisionProductProfile[]>(() => loadLocalVisionProfiles());
  const [hasCloudVision, setHasCloudVision] = useState<boolean>(false);
  const [visionMatches, setVisionMatches] = useState<VisionMatchCandidate[]>([]);
  const [pendingVisionConfirm, setPendingVisionConfirm] = useState<VisionMatchCandidate | null>(null);
  const pendingConfirmRef = useRef<VisionMatchCandidate | null>(null);
  useEffect(() => { pendingConfirmRef.current = pendingVisionConfirm; }, [pendingVisionConfirm]);
  const [autoAddEnabled, setAutoAddEnabled] = useState<boolean>(false);
  const autoAddRef = useRef(autoAddEnabled);
  useEffect(() => { autoAddRef.current = autoAddEnabled; }, [autoAddEnabled]);
  const [isAnalyzingCloud, setIsAnalyzingCloud] = useState<boolean>(false);
  const [cloudVisionResult, setCloudVisionResult] = useState<{
    status: 'matched' | 'unmatched' | 'error';
    snapshot: string;
    matchedProductId?: string | null;
    productName?: string | null;
    confidence?: number;
    reason: string;
  } | null>(null);

  const showToastFeedback = (type: 'success' | 'error', message: string) => {
    if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
    setFeedback({ type, message });
    feedbackTimerRef.current = setTimeout(() => setFeedback(null), 1800);
  };

  // Muat profil Visual AI dari server saat mode vision tersedia
  useEffect(() => {
    if (!enableVisionMode) return;
    fetchVisionProfilesFromServer().then(res => {
      setVisionProfiles(res.profiles);
      setHasCloudVision(res.hasCloudVision);
    });
  }, [enableVisionMode]);

  const visionProfilesRef = useRef(visionProfiles);
  useEffect(() => { visionProfilesRef.current = visionProfiles; }, [visionProfiles]);

  // =========================================================================
  // EFFECT 1: BARCODE SCANNER (html5-qrcode)
  // =========================================================================
  useEffect(() => {
    if (scanMode !== 'barcode') return;
    let isMounted = true;
    let isInitializing = false;
    setError('Meminta izin akses kamera...');

    const startScanner = async () => {
      if (isInitializing) return;
      isInitializing = true;

      try {
        const container = document.getElementById('barcode-scanner-reader');
        if (container) container.innerHTML = '';

        const html5QrCode = new Html5Qrcode('barcode-scanner-reader', {
          experimentalFeatures: {
            useBarCodeDetectorIfSupported: true,
          },
          formatsToSupport: [
            Html5QrcodeSupportedFormats.EAN_13,
            Html5QrcodeSupportedFormats.EAN_8,
            Html5QrcodeSupportedFormats.UPC_A,
            Html5QrcodeSupportedFormats.UPC_E,
            Html5QrcodeSupportedFormats.CODE_128,
            Html5QrcodeSupportedFormats.CODE_39,
            Html5QrcodeSupportedFormats.QR_CODE,
          ],
        } as any);
        scannerRef.current = html5QrCode;

        await html5QrCode.start(
          { facingMode: 'environment' },
          {
            fps: 30,
            qrbox: { width: 300, height: 150 },
            aspectRatio: 1.0,
          },
          (decodedText) => {
            if (lastScanRef.current.text === 'PROCESSING') return;
            lastScanRef.current = { text: 'PROCESSING', time: Date.now() };

            if (scannerRef.current && scannerRef.current.getState() === 2) {
              scannerRef.current.pause(true);
            }

            playBeep(800);
            const productName = onScanRef.current(decodedText);

            if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
            setFeedback(
              productName
                ? { type: 'success', message: `${productName} ditambahkan!` }
                : { type: 'error', message: 'Barcode tidak ditemukan' }
            );

            feedbackTimerRef.current = setTimeout(() => {
              setFeedback(null);
              lastScanRef.current = { text: '', time: 0 };
              try {
                if (scannerRef.current && scannerRef.current.getState() === 3) {
                  scannerRef.current.resume();
                }
              } catch {}
            }, 1500);
          },
          () => {}
        );

        if (isMounted) {
          setError('');
        } else {
          try { html5QrCode.stop(); } catch {}
        }
      } catch (err: any) {
        if (isMounted) {
          const errString = err?.toString() || '';
          if (errString.includes('NotReadableError') || errString.includes('Device in use')) {
            setError('Kamera sedang digunakan oleh aplikasi lain (seperti Zoom, Google Meet, atau tab browser lain). Mohon tutup aplikasi tersebut lalu coba lagi.');
          } else {
            setError('Gagal mengakses kamera. Pastikan Anda memberikan izin akses kamera pada browser.');
          }
        }
      }
    };

    startScanner();

    return () => {
      isMounted = false;
      if (feedbackTimerRef.current) clearTimeout(feedbackTimerRef.current);
      if (scannerRef.current) {
        const inst = scannerRef.current;
        scannerRef.current = null;
        try {
          const state = inst.getState();
          if (state === 2 || state === 3) {
            barcodeStopPromiseRef.current = inst
              .stop()
              .then(() => { try { inst.clear(); } catch {} })
              .catch(() => { try { inst.clear(); } catch {} });
          } else {
            inst.clear();
            barcodeStopPromiseRef.current = Promise.resolve();
          }
        } catch {
          try { inst.clear(); } catch {}
          barcodeStopPromiseRef.current = Promise.resolve();
        }
      }
    };
  }, [scanMode]);

  // =========================================================================
  // EFFECT 2: DETEKSI VISUAL AI (YOLO-STYLE HUD + COSINE FEATURE MATCHING)
  // =========================================================================
  useEffect(() => {
    if (scanMode !== 'vision') return;
    let active = true;
    setError('Membuka kamera Visual AI...');
    setVisionMatches([]);

    const bootTimer = setTimeout(async () => {
      try {
        // Tunggu html5-qrcode benar-benar melepas kamera fisik (penting di iOS & Android!)
        await barcodeStopPromiseRef.current.catch(() => {});
        await new Promise((r) => setTimeout(r, 250));
        if (!active) return;

        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({
            video: { facingMode: { ideal: 'environment' }, width: { ideal: 640 }, height: { ideal: 480 } },
            audio: false,
          });
        } catch {
          // Fallback untuk beberapa tablet/HP jika constraint resolusi atau facingMode ditolak
          stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
        }
        if (!active) {
          stream.getTracks().forEach(t => t.stop());
          return;
        }
        visionStreamRef.current = stream;
        if (visionVideoRef.current) {
          const vidEl = visionVideoRef.current;
          vidEl.setAttribute('playsinline', 'true');
          vidEl.setAttribute('webkit-playsinline', 'true');
          vidEl.muted = true;
          vidEl.srcObject = stream;
          // Tunggu metadata video siap di iOS Safari agar videoWidth > 0 sebelum ekstraksi fitur
          if (vidEl.readyState < 2) {
            await new Promise<void>((resolve) => {
              const onMeta = () => {
                vidEl.removeEventListener('loadedmetadata', onMeta);
                resolve();
              };
              vidEl.addEventListener('loadedmetadata', onMeta);
              setTimeout(resolve, 1200);
            });
          }
          await vidEl.play().catch(() => {});
          if (!active) return;
          setError('');
          // Beri jeda 1.2 detik saat kamera baru terbuka agar tidak langsung salah scan
          visionReadyAtRef.current = Date.now() + 1200;
          prevFrameVecRef.current = null;
          stableStreakRef.current.count = 0;

          // Loop deteksi real-time (~3.5 fps agar super ringan di CPU)
          visionIntervalRef.current = setInterval(() => {
            const vid = visionVideoRef.current;
            if (!vid || !vid.videoWidth) return;
            // Saat popup konfirmasi sedang tampil, jeda deteksi baru tapi kamera tetap hidup
            if (pendingConfirmRef.current) return;
            const profiles = visionProfilesRef.current;
            if (profiles.length === 0) return;

            const vec = extractVisualSignature(vid, 0.68);
            if (!vec) return;

            const now = Date.now();
            // 1) Cek kestabilan kamera (anti salah scan saat kamera digerakkan ke sembarang tempat)
            const prevVec = prevFrameVecRef.current;
            prevFrameVecRef.current = vec;
            const frameStillness = prevVec ? cosineSimilarity(vec, prevVec) : 0;

            const ranked = matchFrameAgainstProfiles(vec, profiles, productsRef.current).slice(0, 3);
            setVisionMatches(ranked);

            // Tunggu masa warmup selesai & kamera benar-benar diam pada objek
            if (now < visionReadyAtRef.current || frameStillness < 0.965) {
              stableStreakRef.current.count = 0;
              return;
            }

            const top = ranked[0];
            const second = ranked[1];
            // 2) Wajib skor ketat >= 0.80 DAN unggul jelas >= 0.08 dari kandidat ke-2 (anti ambigu)
            const isClearWinner = !second || (top.score - second.score) >= 0.08;

            if (top && top.score >= 0.80 && isClearWinner) {
              if (stableStreakRef.current.productId === top.productId) {
                stableStreakRef.current.count += 1;
              } else {
                stableStreakRef.current.productId = top.productId;
                stableStreakRef.current.count = 1;
              }

              // 3) Wajib konsisten 4 frame diam berturut-turut (~1.1 detik) sebelum popup muncul
              if (stableStreakRef.current.count >= 4 && now - stableStreakRef.current.lastAddedAt > 2000) {
                if (autoAddRef.current && top.score >= 0.88) {
                  stableStreakRef.current.lastAddedAt = now;
                  stableStreakRef.current.count = 0;
                  handlePickVisionProduct(top.productId);
                } else if (!autoAddRef.current) {
                  // Munculkan popup konfirmasi Tambahkan | Scan Ulang (kamera tetap aktif di belakang)
                  stableStreakRef.current.count = 0;
                  playBeep(760);
                  setPendingVisionConfirm(top);
                }
              }
            } else {
              stableStreakRef.current.count = 0;
            }
          }, 280);
        }
      } catch (err: any) {
        if (!active) return;
        const errStr = String(err || '');
        setError(
          errStr.includes('NotReadableError')
            ? 'Kamera sedang digunakan aplikasi lain. Tutup aplikasi lain lalu coba lagi.'
            : 'Gagal mengakses kamera untuk Deteksi Visual AI.'
        );
      }
    }, 150);

    return () => {
      active = false;
      clearTimeout(bootTimer);
      if (visionIntervalRef.current) {
        clearInterval(visionIntervalRef.current);
        visionIntervalRef.current = null;
      }
      if (visionStreamRef.current) {
        visionStreamRef.current.getTracks().forEach(t => t.stop());
        visionStreamRef.current = null;
      }
    };
  }, [scanMode]);

  const handlePickVisionProduct = (productId: string) => {
    if (!onVisionSelectRef.current) return;
    playBeep(960);
    const addedName = onVisionSelectRef.current(productId);
    if (addedName) {
      showToastFeedback('success', `${addedName} ditambahkan via AI!`);
    } else {
      showToastFeedback('error', 'Stok habis atau produk tidak aktif');
    }
  };

  const handleConfirmAddFromPopup = () => {
    if (!pendingVisionConfirm) return;
    handlePickVisionProduct(pendingVisionConfirm.productId);
    stableStreakRef.current = { productId: '', count: 0, lastAddedAt: Date.now() };
    prevFrameVecRef.current = null;
    setPendingVisionConfirm(null);
  };

  const handleRescanFromPopup = () => {
    stableStreakRef.current = { productId: '', count: 0, lastAddedAt: Date.now() };
    prevFrameVecRef.current = null;
    setPendingVisionConfirm(null);
  };

  // Pintasan keyboard Enter (Tambahkan) saat popup konfirmasi aktif
  useEffect(() => {
    if (!pendingVisionConfirm) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        handleConfirmAddFromPopup();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pendingVisionConfirm]);

  const handleCloudVisionDetect = async () => {
    const vid = visionVideoRef.current;
    if (!vid || !vid.videoWidth || isAnalyzingCloud) return;
    const snap = captureFrameDataUrl(vid, 480, 0.72);
    if (!snap) return;

    setIsAnalyzingCloud(true);
    setCloudVisionResult(null);
    const catalog = productsRef.current.map(p => ({
      id: p.id,
      name: p.name,
      category: p.type || p.category,
    }));
    const res = await detectProductWithCloudVision(snap, catalog);
    setIsAnalyzingCloud(false);

    if (!res.configured) {
      setCloudVisionResult({
        status: 'error',
        snapshot: snap,
        reason: res.message || 'Cloud AI butuh GEMINI_API_KEY di Back-Office → Pengaturan → Umum.',
      });
      return;
    }
    if (res.error) {
      setCloudVisionResult({
        status: 'error',
        snapshot: snap,
        reason: res.error,
      });
      return;
    }
    if (res.matchedProductId) {
      playBeep(760);
      setCloudVisionResult({
        status: 'matched',
        snapshot: snap,
        matchedProductId: res.matchedProductId,
        productName: res.productName,
        confidence: typeof res.confidence === 'number' ? res.confidence : 0.9,
        reason: res.reason || 'Produk cocok dengan katalog toko.',
      });
    } else {
      setCloudVisionResult({
        status: 'unmatched',
        snapshot: snap,
        productName: res.productName || null,
        confidence: typeof res.confidence === 'number' ? res.confidence : 0,
        reason: res.reason || 'Barang pada gambar belum terdaftar di katalog toko.',
      });
    }
  };

  const topMatch = visionMatches[0];
  const topPct = topMatch ? Math.round(topMatch.score * 100) : 0;

  return (
    <div style={{
      position: 'fixed', top: 0, left: 0, right: 0, bottom: 0,
      backgroundColor: 'rgba(10,10,20,0.45)',
      display: 'flex', alignItems: 'center', justifyContent: 'center',
      zIndex: 99999,
      animation: 'fadeInOverlay 0.2s ease',
      padding: '12px'
    }}>
      <div style={{
        width: '100%', maxWidth: '480px', maxHeight: '94vh',
        borderRadius: '20px',
        overflow: 'hidden',
        boxShadow: '0 32px 64px rgba(0,0,0,0.55), 0 0 0 1px rgba(218,41,28,0.2)',
        animation: 'slideUpModal 0.25s cubic-bezier(0.34,1.56,0.64,1)',
        display: 'flex', flexDirection: 'column',
        background: '#111318'
      }}>

        {/* === HEADER === */}
        <div style={{
          background: scanMode === 'vision'
            ? 'linear-gradient(135deg, #1e1b4b 0%, #4c1d95 50%, #1e1b4b 100%)'
            : 'linear-gradient(135deg, #1a0a09 0%, #2d0f0b 50%, #1a0a09 100%)',
          padding: '16px 20px 14px',
          display: 'flex', alignItems: 'center', justifyContent: 'space-between',
          borderBottom: scanMode === 'vision' ? '1px solid rgba(168,85,247,0.35)' : '1px solid rgba(218,41,28,0.3)',
          flexShrink: 0
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '11px' }}>
            <div style={{
              width: '38px', height: '38px', borderRadius: '11px',
              background: scanMode === 'vision'
                ? 'linear-gradient(135deg, #9333ea, #6d28d9)'
                : 'linear-gradient(135deg, #da291c, #b91c1c)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              boxShadow: scanMode === 'vision' ? '0 4px 16px rgba(147,51,234,0.5)' : '0 4px 16px rgba(218,41,28,0.5)'
            }}>
              {scanMode === 'vision' ? <Sparkles size={19} color="white" /> : <Camera size={19} color="white" />}
            </div>
            <div>
              <div style={{ color: 'white', fontWeight: 800, fontSize: '15px', letterSpacing: '-0.3px' }}>
                {scanMode === 'vision' ? 'Deteksi Visual AI (YOLO HUD)' : 'Kamera Scanner'}
              </div>
              <div style={{ color: 'rgba(255,255,255,0.55)', fontSize: '11.5px', marginTop: '1px', display: 'flex', alignItems: 'center', gap: '5px' }}>
                <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#22c55e', display: 'inline-block', boxShadow: '0 0 6px #22c55e' }}></span>
                {scanMode === 'vision'
                  ? `${visionProfiles.length} produk terlatih siap dideteksi`
                  : 'Aktif — siap scan multi-barang'}
              </div>
            </div>
          </div>
          <button
            onClick={onClose}
            style={{
              background: 'rgba(255,255,255,0.08)',
              border: '1px solid rgba(255,255,255,0.12)',
              cursor: 'pointer', borderRadius: '10px',
              width: '34px', height: '34px',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              color: 'rgba(255,255,255,0.75)'
            }}
          >
            <X size={18} />
          </button>
        </div>

        {/* === MODE SWITCHER (Barcode vs Vision AI) === */}
        {enableVisionMode && (
          <div style={{ padding: '10px 16px 0', background: '#111318', flexShrink: 0 }}>
            <div style={{
              display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '6px',
              background: '#1c1f26', padding: '4px', borderRadius: '11px', border: '1px solid rgba(255,255,255,0.08)'
            }}>
              <button
                type="button"
                onClick={() => setScanMode('barcode')}
                style={{
                  border: 'none', borderRadius: '8px', padding: '7px 10px', cursor: 'pointer',
                  fontSize: '12px', fontWeight: 800,
                  background: scanMode === 'barcode' ? '#da291c' : 'transparent',
                  color: scanMode === 'barcode' ? '#ffffff' : '#9ca3af',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px'
                }}
              >
                <ScanLine size={14} />
                <span>Scan Barcode</span>
              </button>
              <button
                type="button"
                onClick={() => setScanMode('vision')}
                style={{
                  border: 'none', borderRadius: '8px', padding: '7px 10px', cursor: 'pointer',
                  fontSize: '12px', fontWeight: 800,
                  background: scanMode === 'vision' ? '#7c3aed' : 'transparent',
                  color: scanMode === 'vision' ? '#ffffff' : '#9ca3af',
                  display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px'
                }}
              >
                <Sparkles size={14} />
                <span>Deteksi Visual AI</span>
              </button>
            </div>
          </div>
        )}

        {/* === BODY === */}
        <div style={{ background: '#111318', padding: '12px 16px 16px', display: 'flex', flexDirection: 'column', gap: '12px', overflowY: 'auto' }}>

          {/* Feedback / Idle status bar */}
          <div style={{ minHeight: '36px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            {feedback ? (
              <div style={{
                display: 'flex', alignItems: 'center', gap: '8px',
                padding: '7px 16px', borderRadius: '999px',
                fontWeight: 700, fontSize: '13px',
                backgroundColor: feedback.type === 'success' ? 'rgba(34,197,94,0.16)' : 'rgba(218,41,28,0.16)',
                color: feedback.type === 'success' ? '#4ade80' : '#f87171',
                border: `1px solid ${feedback.type === 'success' ? 'rgba(34,197,94,0.35)' : 'rgba(218,41,28,0.35)'}`,
              }}>
                {feedback.type === 'success' ? <CheckCircle size={15} /> : <AlertCircle size={15} />}
                {feedback.message}
              </div>
            ) : (
              <div style={{ fontSize: '11.5px', color: 'rgba(255,255,255,0.45)', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ width: '5px', height: '5px', borderRadius: '50%', background: scanMode === 'vision' ? '#a855f7' : '#da291c', display: 'inline-block' }}></span>
                {scanMode === 'vision'
                  ? 'Tunjukkan barang tepat di tengah kotak bidik AI'
                  : 'Arahkan barcode ke area bidik di bawah'}
              </div>
            )}
          </div>

          {/* VIEWPORT: BARCODE OR VISION */}
          {scanMode === 'barcode' ? (
            <div style={{ position: 'relative', borderRadius: '14px', overflow: 'hidden', border: '1px solid rgba(218,41,28,0.25)', boxShadow: '0 0 0 4px rgba(218,41,28,0.06)' }}>
              <div id="barcode-scanner-reader" style={{ width: '100%', minHeight: '220px', backgroundColor: '#0d0d0d' }}></div>

              <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <div style={{ position: 'relative', width: '280px', height: '140px' }}>
                  {[
                    { top: 0, left: 0, borderTop: '3px solid #da291c', borderLeft: '3px solid #da291c' },
                    { top: 0, right: 0, borderTop: '3px solid #da291c', borderRight: '3px solid #da291c' },
                    { bottom: 0, left: 0, borderBottom: '3px solid #da291c', borderLeft: '3px solid #da291c' },
                    { bottom: 0, right: 0, borderBottom: '3px solid #da291c', borderRight: '3px solid #da291c' },
                  ].map((s, i) => (
                    <div key={i} style={{ position: 'absolute', width: '22px', height: '22px', borderRadius: '2px', ...s }} />
                  ))}
                  <div style={{
                    width: '100%', height: '2px',
                    background: 'linear-gradient(90deg, transparent, #da291c, #ff4433, #da291c, transparent)',
                    boxShadow: '0 0 10px #da291c, 0 0 20px rgba(218,41,28,0.5)',
                    position: 'absolute', left: 0,
                    animation: 'scanLaser 2s infinite alternate ease-in-out'
                  }} />
                </div>
              </div>

              {error && (
                <div style={{
                  position: 'absolute', inset: 0,
                  display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                  background: 'rgba(13,13,13,0.95)', color: '#f87171', fontSize: '13px', textAlign: 'center',
                  fontWeight: 600, padding: '24px', gap: '10px', zIndex: 10
                }}>
                  <AlertCircle size={32} color="#da291c" />
                  {error}
                </div>
              )}
            </div>
          ) : (
            <>
              {/* Vision AI Camera Viewport with YOLO-style HUD */}
              <div style={{ position: 'relative', borderRadius: '14px', overflow: 'hidden', border: '1px solid rgba(168,85,247,0.4)', background: '#05070d', aspectRatio: '4 / 3' }}>
                <video
                  ref={visionVideoRef}
                  autoPlay
                  playsInline
                  muted
                  style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                />

                {/* YOLO-style Target Bounding Box */}
                <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <div style={{
                    width: '68%', height: '76%', position: 'relative',
                    border: `2px solid ${topPct >= 80 ? '#22c55e' : topPct >= 65 ? '#f59e0b' : 'rgba(168,85,247,0.75)'}`,
                    borderRadius: '12px',
                    boxShadow: topPct >= 80 ? '0 0 22px rgba(34,197,94,0.35)' : '0 0 18px rgba(168,85,247,0.22)',
                    transition: 'border-color 0.2s'
                  }}>
                    <div style={{
                      position: 'absolute', top: '-12px', left: '8px', right: '8px',
                      display: 'flex', justifyContent: 'space-between', alignItems: 'center'
                    }}>
                      <span style={{
                        background: topPct >= 80 ? '#16a34a' : topPct >= 60 ? '#d97706' : '#7c3aed',
                        color: '#ffffff', fontSize: '10.5px', fontWeight: 800,
                        padding: '2px 8px', borderRadius: '6px',
                        maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'
                      }}>
                        {topMatch && topPct >= 55
                          ? `${topMatch.productName} • ${topPct}%`
                          : 'AI VISION SCANNING...'}
                      </span>
                    </div>
                  </div>
                </div>

                {error && (
                  <div style={{
                    position: 'absolute', inset: 0,
                    display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                    background: 'rgba(13,13,13,0.94)', color: '#fca5a5', fontSize: '12.5px', textAlign: 'center',
                    fontWeight: 600, padding: '20px', gap: '8px', zIndex: 10
                  }}>
                    <AlertCircle size={28} color="#a855f7" />
                    {error}
                  </div>
                )}

                {/* POPUP KONFIRMASI DETEKSI: TAMBAHKAN | SCAN ULANG (KAMERA TETAP AKTIF!) */}
                {pendingVisionConfirm && (() => {
                  const matchedProd = products.find(p => p.id === pendingVisionConfirm.productId);
                  const confPct = Math.round(pendingVisionConfirm.score * 100);
                  return (
                    <div style={{
                      position: 'absolute', inset: 0,
                      background: 'rgba(15, 23, 42, 0.78)',
                      backdropFilter: 'blur(3px)',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      padding: '16px', zIndex: 15, animation: 'fadeInOverlay 0.16s ease'
                    }}>
                      <div style={{
                        width: '100%', maxWidth: '340px',
                        background: '#ffffff', color: '#0f172a',
                        borderRadius: '16px', padding: '12px 14px',
                        boxShadow: '0 20px 44px rgba(0,0,0,0.45)',
                        display: 'flex', flexDirection: 'column', gap: '9px',
                        border: '2px solid #22c55e'
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px' }}>
                          <span style={{
                            fontSize: '10.5px', fontWeight: 800, background: '#dcfce7', color: '#166534',
                            padding: '2px 8px', borderRadius: '999px', display: 'inline-flex', alignItems: 'center', gap: '4px'
                          }}>
                            <CheckCircle size={12} /> Barang Terdeteksi • {confPct}%
                          </span>
                          <span style={{ fontSize: '10px', fontWeight: 700, color: '#64748b' }}>Enter = Tambah</span>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                          {pendingVisionConfirm.thumbnail && (
                            <img
                              src={pendingVisionConfirm.thumbnail}
                              alt={pendingVisionConfirm.productName}
                              style={{ width: '54px', height: '54px', borderRadius: '10px', objectFit: 'cover', border: '1px solid #e2e8f0', flexShrink: 0 }}
                            />
                          )}
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: '13.5px', fontWeight: 800, color: '#0f172a', lineHeight: 1.3 }}>
                              {pendingVisionConfirm.productName}
                            </div>
                            <div style={{ fontSize: '11.5px', color: '#475569', fontWeight: 700, marginTop: '3px', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                              {matchedProd?.price !== undefined && (
                                <span style={{ color: '#7c3aed' }}>Rp {Math.round(matchedProd.price).toLocaleString('id-ID')}</span>
                              )}
                              {matchedProd?.availableStock !== undefined && (
                                <span style={{ color: matchedProd.availableStock > 0 ? '#15803d' : '#dc2626' }}>
                                  Stok: {matchedProd.availableStock}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* Denah Visual Posisi Rak Produk Terdeteksi */}
                        {(() => {
                          const rCode = rackState.assignments[pendingVisionConfirm.productId];
                          if (rCode) {
                            return (
                              <RackVisualDiagram
                                config={rackState.config}
                                highlightedCode={rCode}
                                assignments={rackState.assignments}
                                mini={true}
                              />
                            );
                          }
                          return (
                            <div style={{
                              background: '#fffbeb', border: '1px dashed #fcd34d', borderRadius: '8px',
                              padding: '6px 10px', fontSize: '11px', fontWeight: 700, color: '#92400e',
                            }}>
                              📍 Posisi rak belum diatur — atur cepat di <b>Manajemen Stok → Posisi Rak</b>.
                            </div>
                          );
                        })()}

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginTop: '2px' }}>
                          <button
                            type="button"
                            onClick={handleRescanFromPopup}
                            style={{
                              background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1',
                              padding: '9px 10px', borderRadius: '10px', fontSize: '12px', fontWeight: 800,
                              cursor: 'pointer'
                            }}
                          >
                            ↻ Scan Ulang
                          </button>
                          <button
                            type="button"
                            onClick={handleConfirmAddFromPopup}
                            style={{
                              background: '#16a34a', color: '#ffffff', border: 'none',
                              padding: '9px 10px', borderRadius: '10px', fontSize: '12px', fontWeight: 800,
                              cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '4px',
                              boxShadow: '0 4px 12px rgba(22,163,74,0.35)'
                            }}
                          >
                            <Plus size={14} /> Tambahkan
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Vision Controls Strip */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11.5px', color: '#e5e7eb', fontWeight: 700, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={autoAddEnabled}
                    onChange={e => setAutoAddEnabled(e.target.checked)}
                    style={{ accentColor: '#22c55e', width: '14px', height: '14px' }}
                  />
                  <Zap size={13} color={autoAddEnabled ? '#4ade80' : '#9ca3af'} />
                  <span>Auto-Tambah (≥88%)</span>
                </label>

                <button
                  type="button"
                  disabled={isAnalyzingCloud || Boolean(error)}
                  onClick={handleCloudVisionDetect}
                  style={{
                    background: hasCloudVision ? '#7c3aed' : '#1f2937',
                    color: '#ffffff', border: '1px solid rgba(168,85,247,0.45)',
                    padding: '5px 10px', borderRadius: '8px', fontSize: '11px', fontWeight: 700,
                    cursor: isAnalyzingCloud ? 'wait' : 'pointer', display: 'inline-flex', alignItems: 'center', gap: '5px'
                  }}
                >
                  <Sparkles size={12} />
                  <span>{isAnalyzingCloud ? 'Menganalisa...' : 'Scan Cloud Vision AI'}</span>
                </button>
              </div>

              {/* Kartu Hasil Detail Cloud Vision AI (Tetap tampil sampai kasir klik Tambahkan / Scan Lagi) */}
              {cloudVisionResult && (() => {
                const matchedProd = cloudVisionResult.matchedProductId
                  ? products.find(p => String(p.id) === String(cloudVisionResult.matchedProductId))
                  : undefined;
                const isMatched = cloudVisionResult.status === 'matched' && Boolean(matchedProd);
                const isErr = cloudVisionResult.status === 'error';
                const pct = cloudVisionResult.confidence ? Math.round(cloudVisionResult.confidence * 100) : 0;
                return (
                  <div style={{
                    background: isMatched ? 'rgba(22,163,74,0.14)' : isErr ? 'rgba(220,38,38,0.14)' : 'rgba(245,158,11,0.14)',
                    border: `1.5px solid ${isMatched ? 'rgba(34,197,94,0.55)' : isErr ? 'rgba(248,113,113,0.5)' : 'rgba(251,191,36,0.55)'}`,
                    borderRadius: '12px', padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: '8px'
                  }}>
                    <div style={{ display: 'flex', gap: '10px', alignItems: 'flex-start' }}>
                      <img
                        src={cloudVisionResult.snapshot}
                        alt="Snapshot AI"
                        style={{
                          width: '52px', height: '52px', borderRadius: '8px', objectFit: 'cover', flexShrink: 0,
                          border: '1px solid rgba(255,255,255,0.18)'
                        }}
                      />
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '6px', marginBottom: '3px' }}>
                          <span style={{
                            fontSize: '10px', fontWeight: 800, padding: '2px 7px', borderRadius: '999px',
                            background: isMatched ? '#16a34a' : isErr ? '#dc2626' : '#d97706',
                            color: '#ffffff'
                          }}>
                            {isMatched
                              ? `✓ Cloud AI Cocok${pct > 0 ? ` ${pct}%` : ''}`
                              : isErr ? '⚠ Gangguan Cloud AI' : 'ℹ Belum Ada di Katalog'}
                          </span>
                          <button
                            type="button"
                            onClick={() => setCloudVisionResult(null)}
                            style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', padding: '2px', display: 'flex' }}
                            title="Tutup detail"
                          >
                            <X size={14} />
                          </button>
                        </div>
                        <div style={{ fontSize: '13px', fontWeight: 800, color: '#ffffff', lineHeight: 1.25 }}>
                          {isMatched && matchedProd
                            ? matchedProd.name
                            : (cloudVisionResult.productName || 'Hasil Analisis Cloud Vision AI')}
                        </div>
                        {isMatched && matchedProd && (
                          <div style={{ fontSize: '11px', color: '#86efac', fontWeight: 700, marginTop: '2px' }}>
                            Rp {Number(matchedProd.price || 0).toLocaleString('id-ID')}
                            {matchedProd.availableStock !== undefined ? ` • Stok: ${matchedProd.availableStock}` : ''}
                          </div>
                        )}
                        <div style={{ fontSize: '11.5px', color: '#e2e8f0', lineHeight: 1.4, marginTop: '4px' }}>
                          {cloudVisionResult.reason}
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                      <button
                        type="button"
                        onClick={() => setCloudVisionResult(null)}
                        style={{
                          padding: '6px 12px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.2)',
                          background: 'rgba(255,255,255,0.08)', color: '#e2e8f0', fontSize: '11.5px', fontWeight: 700, cursor: 'pointer'
                        }}
                      >
                        ↻ Scan Lagi
                      </button>
                      {isMatched && matchedProd && (
                        <button
                          type="button"
                          onClick={() => {
                            handlePickVisionProduct(matchedProd.id);
                            setCloudVisionResult(null);
                          }}
                          style={{
                            padding: '6px 14px', borderRadius: '8px', border: 'none',
                            background: '#16a34a', color: '#ffffff', fontSize: '11.5px', fontWeight: 800, cursor: 'pointer',
                            display: 'inline-flex', alignItems: 'center', gap: '4px'
                          }}
                        >
                          <Plus size={13} /> Tambahkan ke Keranjang
                        </button>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Top 3 Visual Match Results */}
              {visionProfiles.length === 0 ? (
                <div style={{
                  background: '#1c1f26', border: '1px dashed rgba(168,85,247,0.4)', borderRadius: '11px',
                  padding: '12px', fontSize: '11.5px', color: '#cbd5e1', lineHeight: 1.45, textAlign: 'center'
                }}>
                  Belum ada produk yang direkam dengan <b>Visual AI</b>.<br />
                  Buka <b>Back-Office → Manajemen Stok → Edit/Tambah Produk</b> lalu pilih opsi <b>🤖 Rekam Visual AI</b>.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {visionMatches.filter(m => m.score >= 0.48).length === 0 ? (
                    <div style={{
                      background: '#1c1f26', border: '1px solid rgba(255,255,255,0.08)', borderRadius: '10px',
                      padding: '10px 12px', fontSize: '11.5px', color: '#94a3b8', textAlign: 'center'
                    }}>
                      Arahkan &amp; tahan produk diam di dalam kotak bidik untuk mendeteksi...
                    </div>
                  ) : visionMatches.filter(m => m.score >= 0.48).map((m, idx) => {
                    const prod = products.find(p => p.id === m.productId);
                    const pct = Math.round(m.score * 100);
                    return (
                      <div key={m.productId} style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px',
                        background: idx === 0 && pct >= 80 ? 'rgba(34,197,94,0.12)' : '#1c1f26',
                        border: '1px solid', borderColor: idx === 0 && pct >= 80 ? 'rgba(34,197,94,0.4)' : 'rgba(255,255,255,0.08)',
                        borderRadius: '10px', padding: '7px 10px'
                      }}>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontSize: '12px', fontWeight: 800, color: '#ffffff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                            {m.productName}
                          </div>
                          <div style={{ fontSize: '10.5px', color: '#9ca3af', display: 'flex', gap: '8px' }}>
                            <span style={{ color: pct >= 75 ? '#4ade80' : '#fbbf24', fontWeight: 800 }}>Cocok {pct}%</span>
                            {prod?.price !== undefined && <span>Rp {Math.round(prod.price).toLocaleString('id-ID')}</span>}
                            {prod?.availableStock !== undefined && <span>Stok: {prod.availableStock}</span>}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handlePickVisionProduct(m.productId)}
                          style={{
                            background: '#7c3aed', color: '#ffffff', border: 'none',
                            padding: '6px 10px', borderRadius: '7px', fontSize: '11px', fontWeight: 800,
                            cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px', flexShrink: 0
                          }}
                        >
                          <Plus size={12} /> Tambah
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {/* Bottom hint */}
          <div style={{ textAlign: 'center', fontSize: '11px', color: 'rgba(255,255,255,0.28)', letterSpacing: '0.2px' }}>
            {scanMode === 'vision'
              ? 'Deteksi visual offline real-time • Klik Tambah atau aktifkan Auto-Tambah'
              : 'Scan berulang kali tanpa tutup kamera • Tekan ✕ untuk menutup'}
          </div>
        </div>
      </div>

      <style>{`
        @keyframes fadeInOverlay { from { opacity: 0; } to { opacity: 1; } }
        @keyframes slideUpModal { from { opacity: 0; transform: translateY(24px) scale(0.97); } to { opacity: 1; transform: translateY(0) scale(1); } }
        @keyframes scanLaser { 0% { top: 4%; opacity: 0; } 10% { opacity: 1; } 90% { opacity: 1; } 100% { top: 96%; opacity: 0; } }
      `}</style>
    </div>
  );
};

export default BarcodeScannerCamera;
