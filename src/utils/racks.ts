export interface RackConfig {
  aisles: string[]; // e.g. ['A', 'B', 'C', 'D']
  sections: number; // e.g. 5 (kolom 1..5 per lorong)
  tiers: number;    // e.g. 5 (T1 bawah .. T5 atas)
  includeTop: boolean; // Tumpukan Dus ATAS
  aisleLabels?: Record<string, string>;
}

export interface RackState {
  config: RackConfig;
  assignments: Record<string, string>; // productId -> "A2-T3" | "A1-ATAS"
}

export const DEFAULT_RACK_CONFIG: RackConfig = {
  aisles: ['A', 'B', 'C', 'D'],
  sections: 5,
  tiers: 5,
  includeTop: true,
  aisleLabels: {
    A: 'Lorong A',
    B: 'Lorong B',
    C: 'Lorong C',
    D: 'Lorong D',
  },
};

export const RACKS_STORAGE_KEY = 'pos_mart_rack_locations_v1';
export const RACKS_UPDATED_EVENT = 'pos_mart_racks_updated';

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

export function loadLocalRacks(): RackState {
  try {
    const raw = localStorage.getItem(RACKS_STORAGE_KEY);
    if (!raw) return { config: { ...DEFAULT_RACK_CONFIG }, assignments: {} };
    const parsed = JSON.parse(raw);
    return {
      config: { ...DEFAULT_RACK_CONFIG, ...(parsed?.config || {}) },
      assignments: parsed?.assignments && typeof parsed.assignments === 'object' ? parsed.assignments : {},
    };
  } catch {
    return { config: { ...DEFAULT_RACK_CONFIG }, assignments: {} };
  }
}

export function saveLocalRacks(state: RackState) {
  try {
    localStorage.setItem(RACKS_STORAGE_KEY, JSON.stringify(state));
    window.dispatchEvent(new CustomEvent(RACKS_UPDATED_EVENT, { detail: state }));
  } catch {
    // ignore storage quota errors
  }
}

export async function fetchRacksFromServer(): Promise<RackState> {
  try {
    const res = await fetch('/api/saas/racks', { headers: getHeaders() });
    if (!res.ok) return loadLocalRacks();
    const data = await res.json();
    const state: RackState = {
      config: { ...DEFAULT_RACK_CONFIG, ...(data?.config || {}) },
      assignments: data?.assignments && typeof data.assignments === 'object' ? data.assignments : {},
    };
    saveLocalRacks(state);
    return state;
  } catch {
    return loadLocalRacks();
  }
}

export async function saveRackConfigOnServer(config: RackConfig): Promise<RackState> {
  const current = loadLocalRacks();
  const optimistic: RackState = { config, assignments: current.assignments };
  saveLocalRacks(optimistic);
  try {
    const res = await fetch('/api/saas/racks/config', {
      method: 'PUT',
      headers: getHeaders(),
      body: JSON.stringify(config),
    });
    if (res.ok) {
      const data = await res.json();
      const next: RackState = { config: data.config || config, assignments: data.assignments || current.assignments };
      saveLocalRacks(next);
      return next;
    }
  } catch {
    // fallback to optimistic
  }
  return optimistic;
}

export async function assignRacksOnServer(updates: Record<string, string | null>): Promise<RackState> {
  const current = loadLocalRacks();
  const nextMap = { ...current.assignments };
  for (const [pid, code] of Object.entries(updates)) {
    const cleaned = code ? String(code).trim().toUpperCase() : '';
    if (!cleaned) delete nextMap[pid];
    else nextMap[pid] = cleaned;
  }
  const optimistic: RackState = { config: current.config, assignments: nextMap };
  saveLocalRacks(optimistic);
  try {
    const res = await fetch('/api/saas/racks/assign', {
      method: 'POST',
      headers: getHeaders(),
      body: JSON.stringify({ assignments: updates }),
    });
    if (res.ok) {
      const data = await res.json();
      const next: RackState = { config: data.config || current.config, assignments: data.assignments || nextMap };
      saveLocalRacks(next);
      return next;
    }
  } catch {
    // fallback to optimistic
  }
  return optimistic;
}

export interface ParsedRack {
  raw: string;
  aisle: string;
  section: number;
  tier: string; // 'T1'..'T5' | 'ATAS'
  isTop: boolean;
  tierNum: number;
  humanLabel: string;
}

export function formatRackCode(aisle: string, section: number, tier: string): string {
  return `${aisle.toUpperCase()}${section}-${tier.toUpperCase()}`;
}

export function parseRackCode(code?: string | null): ParsedRack | null {
  if (!code) return null;
  const raw = String(code).trim().toUpperCase();
  if (!raw) return null;
  const m = raw.match(/^([A-Z]+)(\d+)-(ATAS|T(\d+))$/);
  if (!m) {
    return {
      raw,
      aisle: raw.charAt(0) || 'A',
      section: 1,
      tier: 'T1',
      isTop: false,
      tierNum: 1,
      humanLabel: `Rak ${raw}`,
    };
  }
  const aisle = m[1];
  const section = Number(m[2]) || 1;
  const isTop = m[3] === 'ATAS';
  const tierNum = isTop ? 99 : Number(m[4]) || 1;
  return {
    raw,
    aisle,
    section,
    tier: m[3],
    isTop,
    tierNum,
    humanLabel: isTop
      ? `Lorong ${aisle} • Seksi ${section} • Tumpukan Dus Atas`
      : `Lorong ${aisle} • Seksi ${section} • Susun ke-${tierNum}`,
  };
}

export function getAllRackCodes(config: RackConfig): string[] {
  const codes: string[] = [];
  for (const aisle of config.aisles) {
    for (let sec = 1; sec <= config.sections; sec++) {
      if (config.includeTop) codes.push(formatRackCode(aisle, sec, 'ATAS'));
      for (let t = config.tiers; t >= 1; t--) {
        codes.push(formatRackCode(aisle, sec, `T${t}`));
      }
    }
  }
  return codes;
}
