/**
 * Vision AI Product Recognition Engine (Client-Side Feature Descriptor + Optional Cloud Vision API)
 * Mendukung perekaman multi-sudut produk saat tambah/edit produk di Manajemen Stok
 * dan pencocokan real-time pada Kamera Scanner POS.
 */

export interface VisionProductProfile {
  productId: string;
  productName: string;
  /** Kumpulan vektor fitur visual (128-dimensi, L2-normalized) dari berbagai sudut rekaman */
  signatures: number[][];
  /** Thumbnail referensi pertama untuk preview */
  thumbnail?: string;
  updatedAt: string;
}

export interface VisionMatchCandidate {
  productId: string;
  productName: string;
  score: number; // 0.0 - 1.0
  matchedSamples: number;
  thumbnail?: string;
}

export const VISION_PROFILES_STORAGE_KEY = 'velco_vision_profiles_v1';
export const VISION_PROFILES_EVENT = 'velco-vision-profiles-updated';

function getApiHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'x-tenant-id': 'TID-DEMO-123',
  };
}

export function loadLocalVisionProfiles(): VisionProductProfile[] {
  try {
    const raw = localStorage.getItem(VISION_PROFILES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLocalVisionProfiles(profiles: VisionProductProfile[]): void {
  try {
    localStorage.setItem(VISION_PROFILES_STORAGE_KEY, JSON.stringify(profiles));
    window.dispatchEvent(new CustomEvent(VISION_PROFILES_EVENT, { detail: profiles }));
  } catch {
    // Abaikan bila quota localStorage penuh
  }
}

export async function fetchVisionProfilesFromServer(): Promise<{
  profiles: VisionProductProfile[];
  hasCloudVision: boolean;
}> {
  try {
    const res = await fetch('/api/analytics/vision/profiles', { headers: getApiHeaders() });
    if (!res.ok) {
      return { profiles: loadLocalVisionProfiles(), hasCloudVision: false };
    }
    const data = await res.json();
    const profiles: VisionProductProfile[] = Array.isArray(data?.profiles) ? data.profiles : [];
    saveLocalVisionProfiles(profiles);
    return { profiles, hasCloudVision: Boolean(data?.hasCloudVision) };
  } catch {
    return { profiles: loadLocalVisionProfiles(), hasCloudVision: false };
  }
}

export async function saveVisionProfilesToServer(profiles: VisionProductProfile[]): Promise<{
  profiles: VisionProductProfile[];
  syncedFromServer: boolean;
}> {
  saveLocalVisionProfiles(profiles);
  try {
    const res = await fetch('/api/analytics/vision/profiles', {
      method: 'POST',
      headers: getApiHeaders(),
      body: JSON.stringify({ profiles }),
    });
    if (res.ok) {
      const data = await res.json();
      const saved = Array.isArray(data?.profiles) ? data.profiles : profiles;
      saveLocalVisionProfiles(saved);
      return { profiles: saved, syncedFromServer: true };
    }
  } catch {
    // Fallback offline
  }
  return { profiles, syncedFromServer: false };
}

export async function upsertVisionProfile(
  profile: VisionProductProfile
): Promise<VisionProductProfile[]> {
  return upsertManyVisionProfiles([profile]);
}

export async function upsertManyVisionProfiles(
  incomingProfiles: VisionProductProfile[]
): Promise<VisionProductProfile[]> {
  if (!incomingProfiles || incomingProfiles.length === 0) {
    return loadLocalVisionProfiles();
  }
  let next = [...loadLocalVisionProfiles()];
  for (const profile of incomingProfiles) {
    if (!profile.signatures || profile.signatures.length === 0) continue;
    const pNameLower = profile.productName.trim().toLowerCase();
    const idx = next.findIndex(
      p =>
        String(p.productId) === String(profile.productId) ||
        (pNameLower.length > 0 && p.productName.trim().toLowerCase() === pNameLower)
    );
    if (idx >= 0) {
      next = next.map((p, i) => (i === idx ? profile : p));
    } else {
      next = [profile, ...next];
    }
  }
  const res = await saveVisionProfilesToServer(next);
  return res.profiles;
}

export async function deleteVisionProfile(productId: string): Promise<VisionProductProfile[]> {
  const existing = loadLocalVisionProfiles();
  const next = existing.filter(p => String(p.productId) !== String(productId));
  const res = await saveVisionProfilesToServer(next);
  return res.profiles;
}

/**
 * Ekstraksi Vektor Fitur Visual 128-Dimensi dari area bidik tengah (64% ROI):
 * - 36 dim: Histogram Warna HSV (tahan perubahan pencahayaan)
 * - 27 dim: Spatial Grid 3x3 Mean RGB (tata letak warna kemasan)
 * - 64 dim: Mini-HOG 4x4 blok x 4 orientasi tepi (bentuk & kepadatan teks kemasan)
 * - 1 dim: Rasio kontras pusat vs tepi
 */
export function extractVisualSignature(
  source: HTMLVideoElement | HTMLImageElement | HTMLCanvasElement,
  roiRatio: number = 0.68
): number[] | null {
  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.width;
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.height;
  if (!srcW || !srcH) return null;

  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  const side = Math.min(srcW, srcH) * roiRatio;
  const sx = (srcW - side) / 2;
  const sy = (srcH - side) / 2;
  ctx.drawImage(source, sx, sy, side, side, 0, 0, size, size);

  const imgData = ctx.getImageData(0, 0, size, size).data;

  // 1) HSV Color Histogram (12 Hue bins x 3 Sat/Val tiers = 36 dims)
  const hsvHist = new Float32Array(36);
  // 2) 3x3 Spatial RGB Grid (9 cells x 3 channels = 27 dims)
  const gridSum = new Float32Array(27);
  const gridCnt = new Float32Array(9);
  // Grayscale buffer untuk Mini-HOG
  const gray = new Float32Array(size * size);

  let centerLum = 0;
  let centerCnt = 0;
  let borderLum = 0;
  let borderCnt = 0;

  for (let y = 0; y < size; y++) {
    const gy = Math.min(2, Math.floor((y / size) * 3));
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const r = imgData[idx] / 255;
      const g = imgData[idx + 1] / 255;
      const b = imgData[idx + 2] / 255;

      const lum = 0.299 * r + 0.587 * g + 0.114 * b;
      gray[y * size + x] = lum;

      if (x >= 16 && x < 48 && y >= 16 && y < 48) {
        centerLum += lum;
        centerCnt++;
      } else {
        borderLum += lum;
        borderCnt++;
      }

      // Spatial 3x3 RGB
      const gx = Math.min(2, Math.floor((x / size) * 3));
      const cell = gy * 3 + gx;
      gridSum[cell * 3] += r;
      gridSum[cell * 3 + 1] += g;
      gridSum[cell * 3 + 2] += b;
      gridCnt[cell] += 1;

      // RGB -> HSV
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const d = max - min;
      const v = max;
      const s = max === 0 ? 0 : d / max;
      let h = 0;
      if (d !== 0) {
        if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
        else if (max === g) h = ((b - r) / d + 2) / 6;
        else h = ((r - g) / d + 4) / 6;
      }

      const hBin = Math.min(11, Math.floor(h * 12));
      const svTier = s < 0.2 ? 0 : v < 0.45 ? 1 : 2;
      hsvHist[hBin * 3 + svTier] += 1;
    }
  }

  // Normalisasi HSV histogram
  const totalPx = size * size;
  const hsvVec: number[] = [];
  for (let i = 0; i < 36; i++) hsvVec.push((hsvHist[i] / totalPx) * 2.2);

  // Normalisasi Spatial 3x3
  const gridVec: number[] = [];
  for (let c = 0; c < 9; c++) {
    const cnt = Math.max(1, gridCnt[c]);
    gridVec.push((gridSum[c * 3] / cnt) * 0.9);
    gridVec.push((gridSum[c * 3 + 1] / cnt) * 0.9);
    gridVec.push((gridSum[c * 3 + 2] / cnt) * 0.9);
  }

  // 3) Mini-HOG: 4x4 blok (masing-masing 16x16 px) x 4 orientasi tepi = 64 dims
  const hog = new Float32Array(64);
  for (let y = 1; y < size - 1; y++) {
    const by = Math.min(3, Math.floor(y / 16));
    for (let x = 1; x < size - 1; x++) {
      const bx = Math.min(3, Math.floor(x / 16));
      const gxVal = gray[y * size + (x + 1)] - gray[y * size + (x - 1)];
      const gyVal = gray[(y + 1) * size + x] - gray[(y - 1) * size + x];
      const mag = Math.hypot(gxVal, gyVal);
      if (mag < 0.04) continue;
      let angle = Math.atan2(gyVal, gxVal); // -PI..PI
      if (angle < 0) angle += Math.PI; // 0..PI (unsigned orientation)
      const oBin = Math.min(3, Math.floor((angle / Math.PI) * 4));
      hog[(by * 4 + bx) * 4 + oBin] += mag;
    }
  }
  let hogNorm = 0;
  for (let i = 0; i < 64; i++) hogNorm += hog[i] * hog[i];
  hogNorm = Math.sqrt(hogNorm) || 1;
  const hogVec: number[] = [];
  for (let i = 0; i < 64; i++) hogVec.push((hog[i] / hogNorm) * 1.35);

  const contrastRatio = (centerLum / Math.max(1, centerCnt)) - (borderLum / Math.max(1, borderCnt));

  const rawVec = [...hsvVec, ...gridVec, ...hogVec, contrastRatio * 0.5];
  let norm = 0;
  for (const val of rawVec) norm += val * val;
  norm = Math.sqrt(norm) || 1;

  return rawVec.map(v => Number((v / norm).toFixed(4)));
}

/**
 * Mengambil snapshot JPEG terkompresi dari frame video untuk thumbnail & Cloud Vision AI
 */
export function captureFrameDataUrl(
  video: HTMLVideoElement,
  maxSize: number = 320,
  quality: number = 0.65
): string | null {
  if (!video.videoWidth || !video.videoHeight) return null;
  const side = Math.min(video.videoWidth, video.videoHeight) * 0.8;
  const sx = (video.videoWidth - side) / 2;
  const sy = (video.videoHeight - side) / 2;

  const canvas = document.createElement('canvas');
  canvas.width = maxSize;
  canvas.height = maxSize;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(video, sx, sy, side, side, 0, 0, maxSize, maxSize);
  return canvas.toDataURL('image/jpeg', quality);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? Math.max(0, Math.min(1, dot / denom)) : 0;
}

function sliceCosine(a: number[], b: number[], start: number, end: number): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const lim = Math.min(end, a.length, b.length);
  for (let i = start; i < lim; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? Math.max(0, Math.min(1, dot / denom)) : 0;
}

/**
 * Pearson correlation (mean-centered) pada potongan fitur agar latar belakang acak
 * tidak ikut mendapat skor tinggi seperti cosine pada vektor positif biasa.
 */
function slicePearsonNormalized(a: number[], b: number[], start: number, end: number): number {
  const lim = Math.min(end, a.length, b.length);
  const n = lim - start;
  if (n <= 1) return 0;
  let meanA = 0;
  let meanB = 0;
  for (let i = start; i < lim; i++) {
    meanA += a[i];
    meanB += b[i];
  }
  meanA /= n;
  meanB /= n;

  let cov = 0;
  let varA = 0;
  let varB = 0;
  for (let i = start; i < lim; i++) {
    const da = a[i] - meanA;
    const db = b[i] - meanB;
    cov += da * db;
    varA += da * da;
    varB += db * db;
  }
  const denom = Math.sqrt(varA * varB);
  if (denom < 1e-6) return 0;
  const corr = Math.max(-1, Math.min(1, cov / denom)); // -1..1
  return Math.max(0, corr); // hanya korelasi positif yang bernilai > 0
}

/**
 * Membalik secara horizontal potongan Spatial 3x3 RGB (36..62) dan Mini-HOG 4x4x4 (63..126)
 * agar produk yang direkam dari kamera depan laptop (mirrored) tetap cocok saat dipindai
 * memakai kamera belakang HP iOS / Android / Tablet (non-mirrored), maupun sebaliknya.
 */
function mirrorVisualVectorHorizontal(vec: number[]): number[] {
  if (vec.length < 127) return vec;
  const out = [...vec];
  // Mirror 3x3 RGB grid (kolom 0 <-> 2)
  for (let row = 0; row < 3; row++) {
    for (let col = 0; col < 3; col++) {
      const mCol = 2 - col;
      const srcBase = 36 + (row * 3 + mCol) * 3;
      const dstBase = 36 + (row * 3 + col) * 3;
      out[dstBase] = vec[srcBase];
      out[dstBase + 1] = vec[srcBase + 1];
      out[dstBase + 2] = vec[srcBase + 2];
    }
  }
  // Mirror 4x4 HOG grid (kolom 0<->3, 1<->2; orientasi diagonal 1<->3)
  for (let by = 0; by < 4; by++) {
    for (let bx = 0; bx < 4; bx++) {
      const mBx = 3 - bx;
      const srcBase = 63 + (by * 4 + mBx) * 4;
      const dstBase = 63 + (by * 4 + bx) * 4;
      out[dstBase] = vec[srcBase];
      out[dstBase + 1] = vec[srcBase + 3];
      out[dstBase + 2] = vec[srcBase + 2];
      out[dstBase + 3] = vec[srcBase + 1];
    }
  }
  return out;
}

function evalStrictChannelSimilarity(frameVec: number[], sampleVec: number[]): number {
  const hsvSim = sliceCosine(frameVec, sampleVec, 0, 36);
  const rgbCorr = slicePearsonNormalized(frameVec, sampleVec, 36, 63);
  const hogCorr = slicePearsonNormalized(frameVec, sampleVec, 63, 127);
  const fullCos = cosineSimilarity(frameVec, sampleVec);

  let combined = hsvSim * 0.36 + rgbCorr * 0.27 + hogCorr * 0.25 + fullCos * 0.12;

  // Penalti ketat jika warna, tata letak warna, atau struktur tepi tidak cocok (mencegah deteksi tembok/latar acak)
  if (hsvSim < 0.62 || rgbCorr < 0.44 || hogCorr < 0.34) {
    combined *= 0.68;
  }
  return Math.max(0, Math.min(1, combined));
}

/**
 * Skor kemiripan multi-kanal ketat untuk vektor 128-dimensi (kompatibel penuh dengan sampel lama + lintas kamera HP/Laptop):
 * - 0..35  : HSV Color Histogram
 * - 36..62 : Spatial 3x3 Mean RGB (mean-centered Pearson)
 * - 63..126: Mini-HOG 4x4x4 Edges (mean-centered Pearson)
 */
function strictVisualSimilarity(frameVec: number[], sampleVec: number[]): number {
  if (frameVec.length < 127 || sampleVec.length < 127) {
    return cosineSimilarity(frameVec, sampleVec);
  }
  const direct = evalStrictChannelSimilarity(frameVec, sampleVec);
  const mirrored = evalStrictChannelSimilarity(mirrorVisualVectorHorizontal(frameVec), sampleVec);
  return Math.max(direct, mirrored);
}

/**
 * Mencocokkan vektor frame kamera live terhadap seluruh profil produk yang sudah direkam Visual AI.
 */
export function matchFrameAgainstProfiles(
  frameVector: number[],
  profiles: VisionProductProfile[],
  catalogProducts: Array<{ id: string; name: string }>
): VisionMatchCandidate[] {
  if (!frameVector || frameVector.length === 0 || profiles.length === 0) return [];

  const matches: VisionMatchCandidate[] = [];
  for (const prof of profiles) {
    if (!prof.signatures || prof.signatures.length === 0) continue;
    const catProd = catalogProducts.find(
      p =>
        String(p.id) === String(prof.productId) ||
        p.name.trim().toLowerCase() === prof.productName.trim().toLowerCase()
    );
    if (!catProd) continue;

    const scores = prof.signatures
      .map(sig => strictVisualSimilarity(frameVector, sig))
      .sort((a, b) => b - a);

    // Gunakan rata-rata top-2 sudut terbaik agar stabil terhadap rotasi/pantulan cahaya
    const bestScore = scores.length >= 2 ? (scores[0] * 0.65 + scores[1] * 0.35) : scores[0];
    matches.push({
      productId: catProd.id,
      productName: catProd.name,
      score: bestScore,
      matchedSamples: prof.signatures.length,
      thumbnail: prof.thumbnail,
    });
  }

  return matches.sort((a, b) => b.score - a.score);
}

/**
 * Opsional: Deteksi Cerdas via Cloud Vision AI (Gemini Vision) di server backend
 */
export async function detectProductWithCloudVision(
  imageBase64: string,
  catalog: Array<{ id: string; name: string; category?: string }>
): Promise<{
  configured: boolean;
  matchedProductId?: string | null;
  productName?: string | null;
  confidence?: number;
  reason?: string;
  message?: string;
  error?: string;
}> {
  try {
    const res = await fetch('/api/analytics/vision/detect', {
      method: 'POST',
      headers: getApiHeaders(),
      body: JSON.stringify({ imageBase64, catalog }),
    });
    return await res.json();
  } catch (err: any) {
    return { configured: false, error: err?.message || 'Gagal menghubungi server Vision AI' };
  }
}
