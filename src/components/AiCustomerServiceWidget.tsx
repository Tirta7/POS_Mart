import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Bot, X, Send, MessageCircle, Sparkles, RotateCcw, Settings2, ArrowRight, Check } from 'lucide-react';
import {
  askPosMartAiCsSmart,
  QUICK_QUESTIONS,
  type AiCsAction,
  type AiCsAnswer,
} from '../utils/aiCustomerService';
import { useInventoryStore } from '../store/useInventoryStore';
import { useSalesStore } from '../store/useSalesStore';
import { useAuthStore } from '../store/useAuthStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { loadLocalRacks } from '../utils/racks';

interface ChatMessage {
  id: string;
  sender: 'ai' | 'user';
  title?: string;
  text: string;
  followUps?: string[];
  action?: AiCsAction;
  showWaButton?: boolean;
  engineBadge?: AiCsAnswer['engineBadge'];
  time: string;
}

const CS_WA_NUMBER = '628999964538';
const CUSTOM_KEY_STORAGE = 'pos_ai_cs_custom_api_key_v1';

function getTimeLabel(): string {
  return new Date().toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
}

function renderFormattedText(text: string): React.ReactNode {
  return text.split('\n').map((line, lineIdx) => {
    const tokens = line.split(/(\*\*[^*]+\*\*|~~[^~]+~~|`[^`]+`|\*[^*]+\*)/g);
    return (
      <div key={lineIdx} style={{ minHeight: line.trim() === '' ? '7px' : undefined }}>
        {tokens.map((tok, i) => {
          if (tok.startsWith('**') && tok.endsWith('**')) {
            return <strong key={i} style={{ fontWeight: 800, color: '#0f172a' }}>{tok.slice(2, -2)}</strong>;
          }
          if (tok.startsWith('~~') && tok.endsWith('~~')) {
            return <span key={i} style={{ textDecoration: 'line-through', color: '#94a3b8' }}>{tok.slice(2, -2)}</span>;
          }
          if (tok.startsWith('`') && tok.endsWith('`')) {
            return (
              <code key={i} style={{ background: '#e2e8f0', color: '#0f172a', padding: '1px 5px', borderRadius: '4px', fontSize: '11.5px', fontWeight: 700 }}>
                {tok.slice(1, -1)}
              </code>
            );
          }
          if (tok.startsWith('*') && tok.endsWith('*') && tok.length > 2) {
            return <em key={i} style={{ color: '#475569' }}>{tok.slice(1, -1)}</em>;
          }
          return <React.Fragment key={i}>{tok}</React.Fragment>;
        })}
      </div>
    );
  });
}

const WELCOME_MSG: ChatMessage = {
  id: 'welcome',
  sender: 'ai',
  title: 'AI Assistant POS Mart (Live Data)',
  text:
    'Halo! Saya **AI CS POS Mart** 🤖\n' +
    'Saya bisa menjawab **panduan aplikasi** sekaligus **membaca data live toko Anda** (omzet hari ini, stok menipis, produk terlaris, & cek harga barang).\n\n' +
    'Ketik pertanyaan Anda atau pilih cepat di bawah:',
  followUps: QUICK_QUESTIONS,
  engineBadge: 'SMART_DATA',
  time: getTimeLabel(),
};

const AiCustomerServiceWidget: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { products } = useInventoryStore();
  const { sales } = useSalesStore();
  const { currentUser, employees } = useAuthStore();
  const { appName } = useSettingsStore();

  const [open, setOpen] = useState(false);
  const [isMobile, setIsMobile] = useState<boolean>(() => typeof window !== 'undefined' && window.innerWidth < 640);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [customApiKey, setCustomApiKey] = useState<string>(() => {
    try {
      return localStorage.getItem(CUSTOM_KEY_STORAGE) || '';
    } catch {
      return '';
    }
  });
  const [keyDraft, setKeyDraft] = useState<string>(customApiKey);
  const [keySavedToast, setKeySavedToast] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([WELCOME_MSG]);
  const [input, setInput] = useState('');
  const [isTyping, setIsTyping] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  const hidden =
    location.pathname.startsWith('/cfd') ||
    location.pathname.startsWith('/so') ||
    location.pathname.startsWith('/absensi') ||
    location.pathname.startsWith('/qr-absensi');
  const isPosPage = location.pathname === '/';

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 640);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  useEffect(() => {
    if (open) {
      endRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [messages, isTyping, open]);

  if (hidden) return null;

  const sendQuestion = async (rawText: string) => {
    const text = rawText.trim();
    if (!text || isTyping) return;

    const userMsg: ChatMessage = {
      id: `u-${Date.now()}`,
      sender: 'user',
      text,
      time: getTimeLabel(),
    };
    const nextHistory = [...messages, userMsg];
    setMessages(nextHistory);
    setInput('');
    setIsTyping(true);

    const racks = loadLocalRacks();
    const res = await askPosMartAiCsSmart({
      question: text,
      history: nextHistory.map((m) => ({ sender: m.sender, text: m.text })),
      storeContext: {
        appName: appName || 'POS Mart',
        isLoggedIn: Boolean(currentUser),
        products,
        sales,
        employees,
        rackAssignments: racks?.assignments || {},
      },
      customApiKey,
    });

    const aiMsg: ChatMessage = {
      id: `a-${Date.now()}`,
      sender: 'ai',
      title: res.title,
      text: res.reply,
      followUps: res.followUps,
      action: res.action,
      showWaButton: res.showWaButton,
      engineBadge: res.engineBadge,
      time: getTimeLabel(),
    };
    setMessages((prev) => [...prev, aiMsg]);
    setIsTyping(false);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void sendQuestion(input);
  };

  const handleSaveApiKey = () => {
    const trimmed = keyDraft.trim();
    setCustomApiKey(trimmed);
    try {
      if (trimmed) localStorage.setItem(CUSTOM_KEY_STORAGE, trimmed);
      else localStorage.removeItem(CUSTOM_KEY_STORAGE);
    } catch {
      // ignore
    }
    setKeySavedToast(true);
    setTimeout(() => {
      setKeySavedToast(false);
      setSettingsOpen(false);
    }, 900);
  };

  const waUrl = (topic?: string) =>
    `https://wa.me/${CS_WA_NUMBER}?text=${encodeURIComponent(
      `Halo CS POS Mart, saya butuh bantuan${topic ? ` terkait: ${topic}` : ' penggunaan aplikasi POS Mart'}.`
    )}`;

  const anchorPos: React.CSSProperties = isPosPage
    ? { left: '14px', bottom: '16px' }
    : { right: isMobile ? '14px' : '20px', bottom: isMobile ? '16px' : '20px' };

  const badgeLabel = (b?: AiCsAnswer['engineBadge']) => {
    if (b === 'GEMINI_LIVE') return { text: 'GEMINI AI LIVE', bg: '#dbeafe', color: '#1d4ed8' };
    if (b === 'GROQ_LIVE') return { text: 'GROQ AI LIVE', bg: '#f3e8ff', color: '#7e22ce' };
    if (b === 'OPENAI_LIVE') return { text: 'GPT AI LIVE', bg: '#dcfce7', color: '#15803d' };
    if (b === 'SMART_DATA') return { text: 'DATA LIVE TOKO', bg: '#ecfdf5', color: '#047857' };
    return { text: 'PANDUAN INSTAN', bg: '#f1f5f9', color: '#475569' };
  };

  return (
    <>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          title="Tanya AI Customer Service POS Mart"
          style={{
            position: 'fixed',
            ...anchorPos,
            zIndex: 45,
            height: isMobile ? '44px' : '48px',
            width: isMobile ? '44px' : undefined,
            padding: isMobile ? '0' : '0 16px',
            borderRadius: '999px',
            border: 'none',
            background: 'linear-gradient(135deg, #0f172a 0%, #da291c 100%)',
            color: '#fff',
            fontWeight: 800,
            fontSize: '13px',
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '8px',
            boxShadow: '0 8px 22px rgba(15,23,42,0.28)',
          }}
        >
          <Bot size={isMobile ? 20 : 19} />
          {!isMobile && <span>Tanya AI CS</span>}
          {!isMobile && <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#4ade80' }} />}
        </button>
      )}

      {open && (
        <div
          style={{
            position: 'fixed',
            ...anchorPos,
            zIndex: 9300,
            width: 'min(400px, calc(100vw - 24px))',
            height: 'min(580px, calc(100dvh - 36px))',
            background: '#ffffff',
            borderRadius: '18px',
            border: '1px solid #cbd5e1',
            boxShadow: '0 22px 54px rgba(15,23,42,0.28)',
            display: 'flex',
            flexDirection: 'column',
            overflow: 'hidden',
            fontFamily: 'system-ui, -apple-system, sans-serif',
          }}
        >
          {/* HEADER */}
          <div style={{
            background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 65%, #7f1d1d 100%)',
            color: '#fff',
            padding: '13px 14px',
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: '8px',
            flexShrink: 0,
          }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
              <div style={{ width: '36px', height: '36px', borderRadius: '11px', background: 'rgba(255,255,255,0.14)', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                <Sparkles size={19} color="#fde047" />
              </div>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 900, fontSize: '13.5px', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  AI Customer Service POS Mart
                </div>
                <div style={{ fontSize: '11px', color: '#86efac', fontWeight: 700, display: 'flex', alignItems: 'center', gap: '5px' }}>
                  <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: '#4ade80', display: 'inline-block' }} />
                  {customApiKey ? 'Mode AI Generatif Aktif' : 'Smart Live Data • Online 24 Jam'}
                </div>
              </div>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
              <button
                type="button"
                title="Hubungkan API Key Gemini / Groq / OpenAI (Opsional)"
                onClick={() => { setKeyDraft(customApiKey); setSettingsOpen((v) => !v); }}
                style={{ width: '30px', height: '30px', borderRadius: '8px', border: 'none', background: settingsOpen ? '#da291c' : 'rgba(255,255,255,0.1)', color: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              >
                <Settings2 size={14} />
              </button>
              <button
                type="button"
                title="Reset Percakapan"
                onClick={() => setMessages([{ ...WELCOME_MSG, time: getTimeLabel() }])}
                style={{ width: '30px', height: '30px', borderRadius: '8px', border: 'none', background: 'rgba(255,255,255,0.1)', color: '#e2e8f0', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              >
                <RotateCcw size={14} />
              </button>
              <button
                type="button"
                title="Tutup Chat"
                onClick={() => setOpen(false)}
                style={{ width: '30px', height: '30px', borderRadius: '8px', border: 'none', background: 'rgba(255,255,255,0.14)', color: '#fff', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
              >
                <X size={16} />
              </button>
            </div>
          </div>

          {/* PANEL OPSIONAL: AKTIFKAN OTAK AI GENERATIF (GEMINI / GROQ / OPENAI) */}
          {settingsOpen && (
            <div style={{ padding: '12px 14px', background: '#eff6ff', borderBottom: '1px solid #bfdbfe', fontSize: '12px', display: 'flex', flexDirection: 'column', gap: '8px', flexShrink: 0 }}>
              <div style={{ fontWeight: 900, color: '#1e3a8a' }}>
                Upgrade ke AI Generatif Penuh (Gemini / Groq / OpenAI)
              </div>
              <div style={{ color: '#334155', lineHeight: 1.45, fontSize: '11.5px' }}>
                Tempel API Key <strong>Google Gemini / Vertex AI</strong> (<code>AIza...</code> atau <code>AQ....</code>), <strong>Groq</strong> (<code>gsk_...</code>), atau <strong>OpenAI</strong> (<code>sk-...</code>). Kosongkan untuk pakai Mode Smart Lokal gratis.
              </div>
              <div style={{ display: 'flex', gap: '6px' }}>
                <input
                  type="password"
                  value={keyDraft}
                  onChange={(e) => setKeyDraft(e.target.value)}
                  placeholder="Tempel AIza... / AQ.... / gsk_... / sk-..."
                  style={{ flex: 1, height: '34px', borderRadius: '8px', border: '1px solid #93c5fd', padding: '0 10px', fontSize: '12px', background: '#fff' }}
                />
                <button
                  type="button"
                  onClick={handleSaveApiKey}
                  style={{ height: '34px', padding: '0 12px', borderRadius: '8px', border: 'none', background: keySavedToast ? '#16a34a' : '#2563eb', color: '#fff', fontWeight: 800, fontSize: '12px', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                >
                  {keySavedToast ? <><Check size={13} /> Tersimpan</> : 'Simpan'}
                </button>
              </div>
            </div>
          )}

          {/* MESSAGES BODY */}
          <div style={{
            flex: 1,
            minHeight: 0,
            overflowY: 'auto',
            WebkitOverflowScrolling: 'touch',
            padding: '12px',
            background: '#f8fafc',
            display: 'flex',
            flexDirection: 'column',
            gap: '10px',
          }}>
            {messages.map((m) => {
              const badge = m.sender === 'ai' ? badgeLabel(m.engineBadge) : null;
              return (
                <div
                  key={m.id}
                  style={{
                    alignSelf: m.sender === 'user' ? 'flex-end' : 'flex-start',
                    maxWidth: m.sender === 'user' ? '82%' : '94%',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                  }}
                >
                  <div
                    style={{
                      background: m.sender === 'user' ? '#da291c' : '#ffffff',
                      color: m.sender === 'user' ? '#ffffff' : '#334155',
                      border: m.sender === 'user' ? 'none' : '1px solid #e2e8f0',
                      borderRadius: m.sender === 'user' ? '14px 14px 4px 14px' : '14px 14px 14px 4px',
                      padding: '10px 12px',
                      fontSize: '12.5px',
                      lineHeight: 1.5,
                      boxShadow: '0 1px 3px rgba(15,23,42,0.05)',
                    }}
                  >
                    {m.sender === 'ai' && (m.title || badge) && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '6px', marginBottom: '5px', flexWrap: 'wrap' }}>
                        {m.title && <span style={{ fontSize: '12px', fontWeight: 900, color: '#da291c' }}>{m.title}</span>}
                        {badge && (
                          <span style={{ fontSize: '9.5px', fontWeight: 800, padding: '1px 6px', borderRadius: '999px', background: badge.bg, color: badge.color }}>
                            {badge.text}
                          </span>
                        )}
                      </div>
                    )}
                    <div>{m.sender === 'ai' ? renderFormattedText(m.text) : m.text}</div>
                    <div style={{ fontSize: '10px', opacity: 0.65, textAlign: 'right', marginTop: '4px' }}>
                      {m.time}
                    </div>
                  </div>

                  {/* TOMBOL AKSI 1-KLIK BUKA MENU */}
                  {m.sender === 'ai' && m.action && (currentUser || m.action.to === '/promo') && (
                    <button
                      type="button"
                      onClick={() => {
                        navigate(m.action!.to);
                        setOpen(false);
                      }}
                      style={{
                        alignSelf: 'flex-start',
                        padding: '7px 12px',
                        borderRadius: '9px',
                        border: 'none',
                        background: '#0f172a',
                        color: '#fff',
                        fontSize: '11.5px',
                        fontWeight: 800,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                      }}
                    >
                      <span>{m.action.label}</span>
                      <ArrowRight size={13} />
                    </button>
                  )}

                  {m.sender === 'ai' && m.showWaButton && (
                    <a
                      href={waUrl(m.title)}
                      target="_blank"
                      rel="noreferrer"
                      style={{
                        alignSelf: 'flex-start',
                        padding: '8px 12px',
                        borderRadius: '10px',
                        background: '#16a34a',
                        color: '#fff',
                        fontSize: '12px',
                        fontWeight: 800,
                        textDecoration: 'none',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '6px',
                      }}
                    >
                      <MessageCircle size={14} /> Hubungi CS WhatsApp (0899-9964-538)
                    </a>
                  )}

                  {m.sender === 'ai' && m.followUps && m.followUps.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '5px' }}>
                      {m.followUps.map((fq, idx) => (
                        <button
                          key={idx}
                          type="button"
                          onClick={() => void sendQuestion(fq)}
                          style={{
                            padding: '5px 10px',
                            borderRadius: '999px',
                            border: '1px solid #cbd5e1',
                            background: '#fff',
                            color: '#1e293b',
                            fontSize: '11px',
                            fontWeight: 700,
                            cursor: 'pointer',
                          }}
                        >
                          {fq}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}

            {isTyping && (
              <div style={{ alignSelf: 'flex-start', background: '#fff', border: '1px solid #e2e8f0', borderRadius: '12px', padding: '8px 12px', fontSize: '12px', color: '#64748b', fontWeight: 700 }}>
                AI sedang menganalisis...
              </div>
            )}
            <div ref={endRef} />
          </div>

          {/* INPUT BAR */}
          <form
            onSubmit={handleSubmit}
            style={{
              padding: '10px 12px',
              borderTop: '1px solid #e2e8f0',
              background: '#fff',
              display: 'flex',
              gap: '8px',
              alignItems: 'center',
              flexShrink: 0,
            }}
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Tanya omzet, stok Indomie, printer, SO..."
              style={{
                flex: 1,
                height: '38px',
                borderRadius: '10px',
                border: '1px solid #cbd5e1',
                padding: '0 12px',
                fontSize: '12.5px',
                color: '#0f172a',
                background: '#f8fafc',
              }}
            />
            <button
              type="submit"
              disabled={!input.trim() || isTyping}
              style={{
                width: '38px',
                height: '38px',
                borderRadius: '10px',
                border: 'none',
                background: input.trim() ? '#da291c' : '#cbd5e1',
                color: '#fff',
                cursor: input.trim() ? 'pointer' : 'not-allowed',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                flexShrink: 0,
              }}
            >
              <Send size={16} />
            </button>
          </form>
        </div>
      )}
    </>
  );
};

export default AiCustomerServiceWidget;
