import React, { useEffect, useRef, useState } from 'react';
import { Camera, X, Sparkles, Trash2, CheckCircle2, AlertCircle, Video } from 'lucide-react';
import { extractVisualSignature, captureFrameDataUrl } from '../utils/visionAi';

interface CapturedSample {
  id: string;
  thumb: string;
  signature: number[];
}

interface VisionCaptureModalProps {
  isOpen: boolean;
  productName: string;
  initialSignatures?: number[][];
  initialThumbnail?: string;
  onClose: () => void;
  onSave: (result: { thumbnail: string; signatures: number[][] }) => void;
}

export const VisionCaptureModal: React.FC<VisionCaptureModalProps> = ({
  isOpen,
  productName,
  initialSignatures = [],
  initialThumbnail,
  onClose,
  onSave,
}) => {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const burstTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const [cameraError, setCameraError] = useState<string>('');
  const [isReady, setIsReady] = useState<boolean>(false);
  const [isRecordingBurst, setIsRecordingBurst] = useState<boolean>(false);
  const [samples, setSamples] = useState<CapturedSample[]>([]);

  // Reset saat dibuka
  useEffect(() => {
    if (!isOpen) return;
    if (initialSignatures.length > 0 && initialThumbnail) {
      setSamples(
        initialSignatures.map((sig, idx) => ({
          id: `init-${idx}`,
          thumb: initialThumbnail,
          signature: sig,
        }))
      );
    } else {
      setSamples([]);
    }
  }, [isOpen]);

  // Boot kamera & cleanup bersih
  useEffect(() => {
    if (!isOpen) return;
    let active = true;
    setCameraError('');
    setIsReady(false);

    const startCam = async () => {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment', width: { ideal: 640 }, height: { ideal: 480 } },
          audio: false,
        });
        if (!active) {
          stream.getTracks().forEach(t => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play();
          if (active) setIsReady(true);
        }
      } catch (err: any) {
        if (!active) return;
        const msg = String(err || '');
        setCameraError(
          msg.includes('NotReadableError')
            ? 'Kamera sedang digunakan aplikasi lain. Tutup aplikasi lain lalu coba lagi.'
            : 'Gagal membuka kamera. Pastikan izin akses kamera diizinkan pada browser.'
        );
      }
    };

    startCam();

    return () => {
      active = false;
      if (burstTimerRef.current) {
        clearInterval(burstTimerRef.current);
        burstTimerRef.current = null;
      }
      setIsRecordingBurst(false);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach(t => t.stop());
        streamRef.current = null;
      }
    };
  }, [isOpen]);

  const playShutterBeep = () => {
    try {
      const audioCtx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.type = 'sine';
      osc.frequency.value = 920;
      gain.gain.setValueAtTime(0.35, audioCtx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.08);
      osc.start();
      osc.stop(audioCtx.currentTime + 0.08);
    } catch {
      // Abaikan
    }
  };

  const captureOneFrame = (): boolean => {
    const vid = videoRef.current;
    if (!vid || !vid.videoWidth) return false;
    const sig = extractVisualSignature(vid, 0.68);
    const thumb = captureFrameDataUrl(vid, 280, 0.65);
    if (!sig || !thumb) return false;

    playShutterBeep();
    setSamples(prev => {
      if (prev.length >= 10) return prev;
      return [...prev, { id: `smp-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`, thumb, signature: sig }];
    });
    return true;
  };

  const startAutoRecordBurst = () => {
    if (isRecordingBurst || !isReady) return;
    setIsRecordingBurst(true);
    let captured = 0;
    captureOneFrame();
    captured++;

    burstTimerRef.current = setInterval(() => {
      if (captured >= 5) {
        if (burstTimerRef.current) clearInterval(burstTimerRef.current);
        burstTimerRef.current = null;
        setIsRecordingBurst(false);
        return;
      }
      captureOneFrame();
      captured++;
      if (captured >= 5) {
        if (burstTimerRef.current) clearInterval(burstTimerRef.current);
        burstTimerRef.current = null;
        setIsRecordingBurst(false);
      }
    }, 650);
  };

  const handleConfirmSave = () => {
    if (samples.length === 0) {
      alert('Rekam minimal 1 sampel gambar produk terlebih dahulu (disarankan 3–5 sudut).');
      return;
    }
    onSave({
      thumbnail: samples[0].thumb,
      signatures: samples.map(s => s.signature),
    });
    onClose();
  };

  if (!isOpen) return null;

  return (
    <div
      onClick={onClose}
      style={{
        position: 'fixed', inset: 0, backgroundColor: 'rgba(15, 23, 42, 0.72)',
        backdropFilter: 'blur(3px)', display: 'flex', alignItems: 'center', justifyContent: 'center',
        zIndex: 100000, padding: '14px'
      }}
    >
      <div
        onClick={e => e.stopPropagation()}
        style={{
          width: '100%', maxWidth: '500px', maxHeight: '92vh',
          background: '#111827', color: '#ffffff', borderRadius: '20px',
          overflow: 'hidden', display: 'flex', flexDirection: 'column',
          border: '1px solid rgba(124, 58, 237, 0.4)', boxShadow: '0 24px 60px rgba(0,0,0,0.5)'
        }}
      >
        {/* Header */}
        <div style={{
          background: 'linear-gradient(135deg, #1e1b4b 0%, #4c1d95 100%)',
          padding: '14px 18px', display: 'flex', justifyContent: 'space-between', alignItems: 'center'
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
            <div style={{ width: '34px', height: '34px', borderRadius: '10px', background: 'rgba(255,255,255,0.14)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <Sparkles size={18} color="#fbbf24" />
            </div>
            <div>
              <div style={{ fontSize: '14px', fontWeight: 800 }}>Rekam Visual AI Produk</div>
              <div style={{ fontSize: '11px', color: '#ddd6fe', maxWidth: '300px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {productName || 'Produk Baru'} • Arahkan barang &amp; putar perlahan
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            style={{ background: 'rgba(255,255,255,0.12)', border: 'none', borderRadius: '8px', color: '#ffffff', width: '32px', height: '32px', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' }}
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px', overflowY: 'auto' }}>
          {/* Live Camera + YOLO-style Bounding Box */}
          <div style={{ position: 'relative', borderRadius: '14px', overflow: 'hidden', background: '#030712', aspectRatio: '4 / 3' }}>
            <video
              ref={videoRef}
              playsInline
              muted
              style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
            />

            {/* Target ROI Reticle (68% square) */}
            <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div style={{
                width: '68%', height: '76%', position: 'relative',
                border: isRecordingBurst ? '2px solid #a855f7' : '1.5px dashed rgba(255,255,255,0.55)',
                borderRadius: '12px',
                boxShadow: isRecordingBurst ? '0 0 24px rgba(168,85,247,0.45)' : 'none'
              }}>
                <span style={{
                  position: 'absolute', top: '-11px', left: '10px',
                  background: isRecordingBurst ? '#9333ea' : '#0f172a',
                  color: '#ffffff', fontSize: '10px', fontWeight: 800,
                  padding: '2px 8px', borderRadius: '6px', border: '1px solid rgba(255,255,255,0.2)'
                }}>
                  {isRecordingBurst ? '● MEREKAM SAMPEL AI...' : 'POSISIKAN PRODUK DI DALAM KOTAK'}
                </span>
              </div>
            </div>

            {cameraError && (
              <div style={{
                position: 'absolute', inset: 0, background: 'rgba(15,23,42,0.92)',
                display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
                padding: '20px', textAlign: 'center', gap: '8px', color: '#fca5a5', fontSize: '12.5px', fontWeight: 600
              }}>
                <AlertCircle size={28} color="#ef4444" />
                <span>{cameraError}</span>
              </div>
            )}
          </div>

          {/* Capture Controls */}
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
            <button
              type="button"
              disabled={!isReady || isRecordingBurst || samples.length >= 10}
              onClick={startAutoRecordBurst}
              style={{
                background: isRecordingBurst ? '#9333ea' : 'linear-gradient(135deg, #7c3aed, #6d28d9)',
                color: '#ffffff', border: 'none', padding: '10px 12px', borderRadius: '10px',
                fontSize: '12px', fontWeight: 800, cursor: !isReady || isRecordingBurst ? 'not-allowed' : 'pointer',
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
                opacity: !isReady || samples.length >= 10 ? 0.5 : 1
              }}
            >
              <Video size={15} />
              <span>{isRecordingBurst ? 'Merekam 5 Sudut...' : 'Rekam Otomatis (5×)'}</span>
            </button>

            <button
              type="button"
              disabled={!isReady || isRecordingBurst || samples.length >= 10}
              onClick={captureOneFrame}
              style={{
                background: '#1f2937', color: '#ffffff', border: '1px solid #374151',
                padding: '10px 12px', borderRadius: '10px', fontSize: '12px', fontWeight: 700,
                cursor: !isReady || isRecordingBurst ? 'not-allowed' : 'pointer',
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: '6px',
                opacity: !isReady || samples.length >= 10 ? 0.5 : 1
              }}
            >
              <Camera size={15} />
              <span>Jepret 1 Sudut</span>
            </button>
          </div>

          {/* Captured Samples Strip */}
          <div style={{ background: '#1f2937', borderRadius: '12px', padding: '10px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', fontSize: '11.5px' }}>
              <span style={{ fontWeight: 700, color: '#e5e7eb' }}>
                Sampel Visual Terkumpul ({samples.length}/10)
              </span>
              <span style={{ color: '#9ca3af', fontSize: '10.5px' }}>
                Disarankan 3–5 sudut berbeda
              </span>
            </div>

            {samples.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '14px 8px', color: '#9ca3af', fontSize: '11.5px' }}>
                Belum ada sampel. Pegang produk di dalam kotak lalu klik <b>Rekam Otomatis (5×)</b>.
              </div>
            ) : (
              <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: '2px' }}>
                {samples.map((s, idx) => (
                  <div key={s.id} style={{ position: 'relative', flexShrink: 0 }}>
                    <img
                      src={s.thumb}
                      alt={`Sampel ${idx + 1}`}
                      style={{ width: '58px', height: '58px', objectFit: 'cover', borderRadius: '8px', border: idx === 0 ? '2px solid #a855f7' : '1px solid #4b5563' }}
                    />
                    <button
                      type="button"
                      onClick={() => setSamples(prev => prev.filter(x => x.id !== s.id))}
                      style={{
                        position: 'absolute', top: '-5px', right: '-5px', width: '18px', height: '18px',
                        borderRadius: '50%', background: '#ef4444', color: '#ffffff', border: 'none',
                        display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', padding: 0
                      }}
                    >
                      <Trash2 size={10} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Footer Save */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px' }}>
            <button
              type="button"
              onClick={onClose}
              style={{
                background: 'transparent', color: '#9ca3af', border: '1px solid #374151',
                padding: '9px 14px', borderRadius: '9px', fontSize: '12px', fontWeight: 700, cursor: 'pointer'
              }}
            >
              Batal
            </button>
            <button
              type="button"
              disabled={samples.length === 0}
              onClick={handleConfirmSave}
              style={{
                background: '#16a34a', color: '#ffffff', border: 'none',
                padding: '9px 16px', borderRadius: '9px', fontSize: '12.5px', fontWeight: 800,
                cursor: samples.length === 0 ? 'not-allowed' : 'pointer',
                opacity: samples.length === 0 ? 0.5 : 1,
                display: 'inline-flex', alignItems: 'center', gap: '6px'
              }}
            >
              <CheckCircle2 size={15} />
              <span>Gunakan {samples.length} Sampel Visual AI</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
