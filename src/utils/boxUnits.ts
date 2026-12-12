export const BOX_UNIT_PRESETS = [
  'Dus',
  'Slop',
  'Bal',
  'Pack',
  'Karung',
  'Sak',
  'Krat',
  'Lusin',
  'Renceng',
  'Box',
] as const;

export const BOX_UNITS_STORAGE_KEY = 'pos_mart_box_units_v1';
export const BOX_UNITS_UPDATED_EVENT = 'pos_mart_box_units_updated';

function getHeaders(): Record<string, string> {
  const token = typeof localStorage !== 'undefined' ? localStorage.getItem('pos_token') : null;
  const tenantId = typeof localStorage !== 'undefined' ? localStorage.getItem('pos_tenant_id') : null;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-tenant-id': tenantId || 'TID-DEMO-123',
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  return headers;
}

export function loadLocalBoxUnits(): Record<string, string> {
  try {
    const raw = localStorage.getItem(BOX_UNITS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function saveLocalBoxUnits(map: Record<string, string>) {
  try {
    localStorage.setItem(BOX_UNITS_STORAGE_KEY, JSON.stringify(map));
    window.dispatchEvent(new CustomEvent(BOX_UNITS_UPDATED_EVENT, { detail: map }));
  } catch {
    // ignore storage errors
  }
}

export async function fetchBoxUnitsFromServer(): Promise<Record<string, string>> {
  try {
    const res = await fetch('/api/saas/products/box-units', { headers: getHeaders() });
    if (!res.ok) return loadLocalBoxUnits();
    const data = await res.json();
    const map = data?.boxUnits && typeof data.boxUnits === 'object' ? data.boxUnits : {};
    saveLocalBoxUnits(map);
    return map;
  } catch {
    return loadLocalBoxUnits();
  }
}

export async function saveBoxUnitsOnServer(updates: Record<string, string | null>): Promise<Record<string, string>> {
  const current = loadLocalBoxUnits();
  const next = { ...current };
  for (const [pid, label] of Object.entries(updates)) {
    const cleaned = label ? String(label).trim() : '';
    if (!cleaned || cleaned.toLowerCase() === 'dus') {
      delete next[pid];
    } else {
      next[pid] = cleaned;
    }
  }
  saveLocalBoxUnits(next);
  try {
    const res = await fetch('/api/saas/products/box-units', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ updates }),
    });
    if (res.ok) {
      const data = await res.json();
      if (data?.boxUnits && typeof data.boxUnits === 'object') {
        saveLocalBoxUnits(data.boxUnits);
        return data.boxUnits;
      }
    }
  } catch {
    // keep optimistic local state
  }
  return next;
}

/**
 * Menentukan label satuan kemasan besar untuk sebuah produk secara fleksibel:
 * 1. Jika user sudah menyimpan label kustom (mis. Slop, Bal, Karung, Pack) di boxUnitsMap -> pakai langsung.
 * 2. Jika midUnitName diatur & kapasitasnya sama persis dengan boxCapacity -> pakai midUnitName.
 * 3. Smart default: kategori "Rokok" dengan isi kemasan 10 -> otomatis tampil "Slop".
 * 4. Selain itu -> default "Dus".
 */
export function getBoxUnitLabel(
  product: { id?: string; category?: string; boxCapacity?: number; midUnitName?: string; midCapacity?: number; boxUnitName?: string } | null | undefined,
  boxUnitsMap?: Record<string, string>
): string {
  if (!product) return 'Dus';
  if (product.boxUnitName && product.boxUnitName.trim()) return product.boxUnitName.trim();
  if (product.id && boxUnitsMap && boxUnitsMap[product.id]) {
    return boxUnitsMap[product.id];
  }
  const boxCap = Number(product.boxCapacity || 0);
  const midCap = Number(product.midCapacity || 0);
  if (product.midUnitName && midCap > 0 && boxCap > 0 && midCap === boxCap) {
    return product.midUnitName.split('(')[0].trim() || 'Slop';
  }
  const catLower = String(product.category || '').toLowerCase();
  if (catLower.includes('rokok') && boxCap === 10) {
    return 'Slop';
  }
  return 'Dus';
}
