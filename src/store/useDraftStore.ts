import { create } from 'zustand';

interface DraftState {
  drafts: any[];
  isLoading: boolean;
  fetchDrafts: () => Promise<void>;
  saveDrafts: (drafts: any[]) => Promise<void>;
  upsertDraftItem: (item: any) => Promise<void>;
  removeDraftItems: (itemIds: string[]) => Promise<void>;
  applyRemoteUpsertItem: (item: any) => void;
  applyRemoteRemoveItems: (itemIds: string[]) => void;
}

const getStoredDrafts = (): any[] => {
  try {
    const raw = localStorage.getItem('grDrafts');
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const persistLocalDrafts = (drafts: any[]) => {
  try {
    localStorage.setItem('grDrafts', JSON.stringify(drafts));
  } catch (e) {
    // Jika kuota localStorage penuh karena banyak foto base64 draf, simpan versi ringan tanpa base64 gambar di localStorage
    try {
      const light = drafts.map(d => ({
        ...d,
        items: Array.isArray(d.items)
          ? d.items.map(({ image, ...rest }: any) => rest)
          : [],
      }));
      localStorage.setItem('grDrafts', JSON.stringify(light));
    } catch {
      console.error('Failed to write drafts to localStorage:', e);
    }
  }
};

function mergeItemIntoDrafts(drafts: any[], item: any): any[] {
  if (!item || !item.id) return drafts;
  const now = new Date().toISOString();
  if (!Array.isArray(drafts) || drafts.length === 0) {
    return [{ grNumber: 'GLOBAL-DRAFT', savedAt: now, draftId: 'DRAFT-GLOBAL', items: [item] }];
  }
  let replaced = false;
  const next = drafts.map((d) => {
    const list = Array.isArray(d.items) ? [...d.items] : [];
    const idx = list.findIndex((it: any) => String(it.id) === String(item.id));
    if (idx >= 0) {
      list[idx] = item;
      replaced = true;
      return { ...d, savedAt: now, items: list };
    }
    return d;
  });
  if (!replaced) {
    const first = next[0];
    next[0] = {
      ...first,
      savedAt: now,
      items: [...(Array.isArray(first.items) ? first.items : []), item],
    };
  }
  return next;
}

function removeItemsFromDrafts(drafts: any[], itemIds: string[]): any[] {
  if (!Array.isArray(itemIds) || itemIds.length === 0) return drafts;
  const idSet = new Set(itemIds.map(String));
  return (Array.isArray(drafts) ? drafts : [])
    .map((d) => ({
      ...d,
      items: (Array.isArray(d.items) ? d.items : []).filter((it: any) => !idSet.has(String(it.id))),
    }))
    .filter((d) => d.items.length > 0);
}

export const useDraftStore = create<DraftState>((set, get) => ({
  drafts: getStoredDrafts(),
  isLoading: false,

  fetchDrafts: async () => {
    set({ isLoading: true });
    try {
      const res = await fetch('/api/saas/drafts/grDrafts', {
        headers: { 'x-tenant-id': 'TID-DEMO-123' }
      });
      if (res.ok) {
        const data = await res.json();
        const normalized = Array.isArray(data) ? data : [];
        // Percayai data server sebagai sumber kebenaran agar draf yang sudah diposting di perangkat lain tidak muncul lagi
        set({ drafts: normalized, isLoading: false });
        persistLocalDrafts(normalized);
        return;
      }
    } catch (err) {
      console.error('Fetch drafts error:', err);
    }

    // Fallback offline murni (hanya saat gagal menghubungi server)
    const local = getStoredDrafts();
    set({ drafts: local, isLoading: false });
  },

  saveDrafts: async (draftsArray) => {
    const safeArray = Array.isArray(draftsArray) ? draftsArray : [];
    set({ drafts: safeArray });
    persistLocalDrafts(safeArray);

    try {
      const res = await fetch('/api/saas/drafts/grDrafts', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': 'TID-DEMO-123'
        },
        body: JSON.stringify(safeArray)
      });
      if (!res.ok) {
        console.error('Failed to save drafts to DB');
      }
    } catch (err) {
      console.error('Error saving drafts to server:', err);
    }
  },

  upsertDraftItem: async (item) => {
    if (!item || !item.id) return;
    // 1. Optimistic update seketika di perangkat sendiri
    const next = mergeItemIntoDrafts(get().drafts, item);
    set({ drafts: next });
    persistLocalDrafts(next);

    // 2. Kirim HANYA 1 item ini ke server (50KB vs 10MB -> sinkron < 0.5 detik ke semua perangkat!)
    try {
      const res = await fetch('/api/saas/drafts/grDrafts/upsert-item', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': 'TID-DEMO-123'
        },
        body: JSON.stringify({ item })
      });
      if (!res.ok) {
        console.error('Failed to upsert draft item to DB');
      }
    } catch (err) {
      console.error('Error upserting draft item:', err);
    }
  },

  removeDraftItems: async (itemIds) => {
    if (!Array.isArray(itemIds) || itemIds.length === 0) return;
    const next = removeItemsFromDrafts(get().drafts, itemIds);
    set({ drafts: next });
    persistLocalDrafts(next);

    try {
      const res = await fetch('/api/saas/drafts/grDrafts/remove-items', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-tenant-id': 'TID-DEMO-123'
        },
        body: JSON.stringify({ itemIds })
      });
      if (!res.ok) {
        console.error('Failed to remove draft items from DB');
      }
    } catch (err) {
      console.error('Error removing draft items:', err);
    }
  },

  applyRemoteUpsertItem: (item) => {
    if (!item || !item.id) return;
    const next = mergeItemIntoDrafts(get().drafts, item);
    set({ drafts: next });
    persistLocalDrafts(next);
  },

  applyRemoteRemoveItems: (itemIds) => {
    if (!Array.isArray(itemIds) || itemIds.length === 0) return;
    const next = removeItemsFromDrafts(get().drafts, itemIds);
    set({ drafts: next });
    persistLocalDrafts(next);
  },
}));
