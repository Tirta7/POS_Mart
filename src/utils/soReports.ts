/**
 * Client API & Helpers untuk Sistem Blind Stock Opname (SO) Real-Time ala Indomaret
 */

export type SoMode = 'ASSIGNED' | 'HIGH_RISK' | 'RANDOM_SPOT' | 'RACK' | 'FULL';
export type SoReportStatus = 'PENDING_REVIEW' | 'APPROVED_ADJUSTED' | 'REVIEWED' | 'RECOUNT_REQUESTED';
export type SoAssignmentStrategy = 'RACK_SECTION' | 'RACK_SLOT' | 'EQUAL_ITEMS';

export interface SoEmployeeTask {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeRole?: string;
  shift?: string;
  label: string;
  rackCodes: string[];
  productIds: string[];
  status: 'PENDING' | 'SUBMITTED';
  submittedReportId?: string;
  submittedDocNo?: string;
  submittedAt?: string;
  minusCount?: number;
  minusValueHpp?: number;
}

export interface SoAssignmentBatch {
  id: string;
  dateStr: string;
  createdAt: string;
  createdBy: string;
  strategy: SoAssignmentStrategy;
  lockMode: boolean;
  tasks: SoEmployeeTask[];
}

export interface SoAssignmentsState {
  activeBatch: SoAssignmentBatch | null;
  history: SoAssignmentBatch[];
}

export interface SoReportItem {
  productId: string;
  name: string;
  sku?: string;
  barcode?: string;
  unit: string;
  rackCode?: string;
  systemQty: number;
  physicalQty: number;
  varianceQty: number;
  purchasePrice: number;
  sellingPrice: number;
  varianceHpp: number;
  varianceRetail: number;
  note?: string;
}

export interface SoReport {
  id: string;
  docNo: string;
  mode: SoMode;
  modeLabel: string;
  rackFilter?: string;
  blindMode: boolean;
  employeeId: string;
  employeeName: string;
  shiftLabel?: string;
  startedAt: string;
  submittedAt: string;
  note?: string;
  status: SoReportStatus;
  reviewedAt?: string;
  reviewerName?: string;
  reviewNote?: string;
  adjustmentDocNo?: string;
  summary: {
    totalItems: number;
    matchedCount: number;
    minusCount: number;
    plusCount: number;
    minusQtyTotal: number;
    plusQtyTotal: number;
    minusValueHpp: number;
    minusValueRetail: number;
    plusValueHpp: number;
    netValueHpp: number;
  };
  items: SoReportItem[];
}

const LOCAL_SO_REPORTS_KEY = 'pos_so_audit_reports_cache_v1';
const TENANT_HEADERS = {
  'Content-Type': 'application/json',
  'x-tenant-id': 'TID-DEMO-123',
};

export function loadLocalSoReports(): SoReport[] {
  try {
    const raw = localStorage.getItem(LOCAL_SO_REPORTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLocalSoReports(reports: SoReport[]): void {
  try {
    localStorage.setItem(LOCAL_SO_REPORTS_KEY, JSON.stringify(reports.slice(0, 120)));
  } catch {
    // ignore
  }
}

export async function fetchSoReportsFromServer(): Promise<SoReport[]> {
  try {
    const res = await fetch('/api/saas/so-reports', { headers: TENANT_HEADERS });
    if (res.ok) {
      const data = await res.json();
      const list: SoReport[] = Array.isArray(data?.reports) ? data.reports : [];
      saveLocalSoReports(list);
      return list;
    }
  } catch (err) {
    console.warn('Gagal mengambil laporan SO dari server:', err);
  }
  return loadLocalSoReports();
}

export async function submitEmployeeSoReport(payload: {
  mode: SoMode;
  modeLabel: string;
  rackFilter?: string;
  assignmentTaskId?: string;
  blindMode: boolean;
  employeeId: string;
  employeeName: string;
  shiftLabel?: string;
  startedAt: string;
  note?: string;
  items: Array<{
    productId: string;
    name: string;
    sku?: string;
    barcode?: string;
    unit?: string;
    rackCode?: string;
    physicalQty: number;
    systemQtyFallback?: number;
    purchasePrice?: number;
    sellingPrice?: number;
    note?: string;
  }>;
}): Promise<{ ok: boolean; report?: SoReport; error?: string }> {
  try {
    const res = await fetch('/api/saas/so-reports', {
      method: 'POST',
      headers: TENANT_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || `Gagal mengirim laporan SO (HTTP ${res.status})` };
    }
    if (Array.isArray(data?.reports)) {
      saveLocalSoReports(data.reports);
    }
    return { ok: true, report: data?.report };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Koneksi ke server terputus.' };
  }
}

export async function reviewSoReportOnServer(
  id: string,
  payload: {
    status: SoReportStatus;
    reviewerName: string;
    reviewNote?: string;
    adjustmentDocNo?: string;
  }
): Promise<{ ok: boolean; reports?: SoReport[]; error?: string }> {
  try {
    const res = await fetch(`/api/saas/so-reports/${encodeURIComponent(id)}/review`, {
      method: 'PATCH',
      headers: TENANT_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || 'Gagal menyimpan status review SO.' };
    }
    if (Array.isArray(data?.reports)) {
      saveLocalSoReports(data.reports);
      return { ok: true, reports: data.reports };
    }
    return { ok: true };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Gagal menghubungi server.' };
  }
}

// =========================================================================
// PENUGASAN SO RAK ACAK MULTI-KARYAWAN (ANTI-KOLUSI / ROTASI)
// =========================================================================
const LOCAL_SO_ASSIGNMENTS_KEY = 'pos_so_assignments_cache_v1';

export function loadLocalSoAssignments(): SoAssignmentsState {
  try {
    const raw = localStorage.getItem(LOCAL_SO_ASSIGNMENTS_KEY);
    if (!raw) return { activeBatch: null, history: [] };
    const parsed = JSON.parse(raw);
    return {
      activeBatch: parsed?.activeBatch || null,
      history: Array.isArray(parsed?.history) ? parsed.history : [],
    };
  } catch {
    return { activeBatch: null, history: [] };
  }
}

export function saveLocalSoAssignments(state: SoAssignmentsState): void {
  try {
    localStorage.setItem(LOCAL_SO_ASSIGNMENTS_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

export async function fetchSoAssignmentsFromServer(): Promise<SoAssignmentsState> {
  try {
    const res = await fetch('/api/saas/so-assignments', { headers: TENANT_HEADERS });
    if (res.ok) {
      const data = await res.json();
      const state: SoAssignmentsState = {
        activeBatch: data?.activeBatch || null,
        history: Array.isArray(data?.history) ? data.history : [],
      };
      saveLocalSoAssignments(state);
      return state;
    }
  } catch (err) {
    console.warn('Gagal mengambil penugasan SO dari server:', err);
  }
  return loadLocalSoAssignments();
}

export async function createSoAssignmentBatchOnServer(payload: {
  createdBy: string;
  strategy: SoAssignmentStrategy;
  lockMode: boolean;
  tasks: Array<{
    id?: string;
    employeeId: string;
    employeeName: string;
    employeeRole?: string;
    shift?: string;
    label: string;
    rackCodes: string[];
    productIds: string[];
  }>;
}): Promise<{ ok: boolean; state?: SoAssignmentsState; error?: string }> {
  try {
    const res = await fetch('/api/saas/so-assignments', {
      method: 'POST',
      headers: TENANT_HEADERS,
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || 'Gagal menyimpan penugasan SO.' };
    }
    const state: SoAssignmentsState = {
      activeBatch: data?.activeBatch || null,
      history: Array.isArray(data?.history) ? data.history : [],
    };
    saveLocalSoAssignments(state);
    return { ok: true, state };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Gagal menghubungi server.' };
  }
}

export async function reassignSoTaskOnServer(
  taskId: string,
  employee: { employeeId: string; employeeName: string; employeeRole?: string; shift?: string }
): Promise<{ ok: boolean; state?: SoAssignmentsState; error?: string }> {
  try {
    const res = await fetch(`/api/saas/so-assignments/task/${encodeURIComponent(taskId)}`, {
      method: 'PATCH',
      headers: TENANT_HEADERS,
      body: JSON.stringify(employee),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || 'Gagal menukar karyawan.' };
    }
    const state: SoAssignmentsState = {
      activeBatch: data?.activeBatch || null,
      history: Array.isArray(data?.history) ? data.history : [],
    };
    saveLocalSoAssignments(state);
    return { ok: true, state };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Gagal menghubungi server.' };
  }
}

export async function clearSoAssignmentsOnServer(): Promise<{ ok: boolean; state?: SoAssignmentsState; error?: string }> {
  try {
    const res = await fetch('/api/saas/so-assignments', {
      method: 'DELETE',
      headers: TENANT_HEADERS,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, error: data?.error || 'Gagal menutup sesi penugasan SO.' };
    }
    const state: SoAssignmentsState = {
      activeBatch: data?.activeBatch || null,
      history: Array.isArray(data?.history) ? data.history : [],
    };
    saveLocalSoAssignments(state);
    return { ok: true, state };
  } catch (err: any) {
    return { ok: false, error: err?.message || 'Gagal menghubungi server.' };
  }
}

function fisherYatesShuffle<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Algoritma Pembagian Tugas SO Acak (Multi-Karyawan 1..50+ orang) + Anti-Pengulangan
 * - RACK_SECTION: Acak per Rak Utama (A1, A2, B1, ...) + hindari rak yg sama dgn sesi sebelumnya.
 *   Jika jumlah karyawan > jumlah rak, otomatis dipecah ke slot / dibagi rata agar semua karyawan kebagian.
 * - RACK_SLOT: Acak per Tingkat/Slot Rak (A1-T1, A1-T2, ...).
 * - EQUAL_ITEMS: Acak semua produk aktif dan bagi rata 100% merata tanpa overlap.
 */
export function generateRandomSoTasks(params: {
  employees: Array<{ id: string; name: string; role?: string; shift?: string }>;
  products: Array<{ id: string; isActive?: boolean }>;
  rackAssignments: Record<string, string>;
  strategy: SoAssignmentStrategy;
  previousBatch?: SoAssignmentBatch | null;
}): SoEmployeeTask[] {
  const { employees, products, rackAssignments, strategy, previousBatch } = params;
  const activeProducts = products.filter((p) => p.isActive !== false);
  if (employees.length === 0 || activeProducts.length === 0) return [];

  const shuffledEmployees = fisherYatesShuffle(employees);

  // Peta rak yang didapat tiap karyawan pada sesi sebelumnya (untuk anti-pengulangan)
  const prevRacksByEmp = new Map<string, Set<string>>();
  if (previousBatch?.tasks) {
    previousBatch.tasks.forEach((t) => {
      prevRacksByEmp.set(t.employeeId, new Set(t.rackCodes || []));
    });
  }

  // Helper: bagi rata daftar produk tanpa overlap
  const distributeProductsEqually = () => {
    const shuffledProds = fisherYatesShuffle(activeProducts);
    const buckets: Array<{ rackSet: Set<string>; productIds: string[] }> = shuffledEmployees.map(() => ({
      rackSet: new Set<string>(),
      productIds: [],
    }));
    shuffledProds.forEach((p, idx) => {
      const b = buckets[idx % shuffledEmployees.length];
      b.productIds.push(p.id);
      const rk = rackAssignments[p.id];
      if (rk) b.rackSet.add(rk);
    });
    return shuffledEmployees.map((emp, idx) => {
      const b = buckets[idx];
      const racks = Array.from(b.rackSet).sort();
      return {
        id: `SOT-${Date.now()}-${idx}`,
        employeeId: emp.id,
        employeeName: emp.name,
        employeeRole: emp.role,
        shift: emp.shift,
        label: racks.length > 0 && racks.length <= 3
          ? `Acak (${racks.join(', ')}) • ${b.productIds.length} Item`
          : `Tugas Acak Merata • ${b.productIds.length} Item`,
        rackCodes: racks,
        productIds: b.productIds,
        status: 'PENDING' as const,
      };
    }).filter((t) => t.productIds.length > 0);
  };

  if (strategy === 'EQUAL_ITEMS') {
    return distributeProductsEqually();
  }

  // Kelompokkan produk berdasarkan Rak Utama (A1) atau Slot (A1-T3)
  const groupMap = new Map<string, { groupKey: string; rackCodes: Set<string>; productIds: string[] }>();
  const unRackedProductIds: string[] = [];

  activeProducts.forEach((p) => {
    const fullRack = rackAssignments[p.id];
    if (!fullRack) {
      unRackedProductIds.push(p.id);
      return;
    }
    const groupKey = strategy === 'RACK_SECTION' ? fullRack.split('-')[0] || fullRack : fullRack;
    if (!groupMap.has(groupKey)) {
      groupMap.set(groupKey, { groupKey, rackCodes: new Set<string>(), productIds: [] });
    }
    const entry = groupMap.get(groupKey)!;
    entry.rackCodes.add(fullRack);
    entry.productIds.push(p.id);
  });

  // Jika produk yang belum punya rak ada, jadikan grup "Non-Rak" atau sebar
  if (unRackedProductIds.length > 0) {
    groupMap.set('NON-RAK', {
      groupKey: 'Non-Rak',
      rackCodes: new Set<string>(['Non-Rak']),
      productIds: unRackedProductIds,
    });
  }

  const groups = fisherYatesShuffle(Array.from(groupMap.values()));

  // Jika jumlah grup rak lebih sedikit daripada jumlah karyawan, fallback pintar:
  // coba pecah ke RACK_SLOT dulu, jika masih kurang dari jumlah karyawan -> bagi rata item!
  if (groups.length < shuffledEmployees.length) {
    if (strategy === 'RACK_SECTION') {
      const slotGroups = generateRandomSoTasks({
        employees,
        products,
        rackAssignments,
        strategy: 'RACK_SLOT',
        previousBatch,
      });
      if (slotGroups.length >= shuffledEmployees.length) {
        return slotGroups;
      }
    }
    return distributeProductsEqually();
  }

  // Distribusi grup rak ke karyawan dengan anti-pengulangan (prioritaskan karyawan yg belum pernah pegang rak tsb)
  const empBuckets = shuffledEmployees.map((emp) => ({
    emp,
    groupKeys: [] as string[],
    rackCodes: new Set<string>(),
    productIds: [] as string[],
  }));

  // Urutkan grup terbesar dulu agar beban item seimbang
  groups.sort((a, b) => b.productIds.length - a.productIds.length);

  groups.forEach((grp) => {
    // Cari bucket dengan jumlah item paling sedikit; beri penalti jika karyawan tsb baru saja pegang rak ini
    let bestIdx = 0;
    let bestScore = Infinity;
    empBuckets.forEach((b, idx) => {
      const prevSet = prevRacksByEmp.get(b.emp.id);
      let repeated = false;
      if (prevSet) {
        grp.rackCodes.forEach((rc) => {
          if (prevSet.has(rc)) repeated = true;
        });
      }
      const score = b.productIds.length * 10 + b.groupKeys.length * 5 + (repeated ? 500 : 0);
      if (score < bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    });

    const target = empBuckets[bestIdx];
    target.groupKeys.push(grp.groupKey);
    grp.rackCodes.forEach((rc) => target.rackCodes.add(rc));
    target.productIds.push(...grp.productIds);
  });

  return empBuckets
    .filter((b) => b.productIds.length > 0)
    .map((b, idx) => {
      const sortedKeys = [...b.groupKeys].sort();
      const labelPrefix = strategy === 'RACK_SLOT' ? 'Slot' : 'Rak';
      const label =
        sortedKeys.length <= 4
          ? `${labelPrefix} ${sortedKeys.join(', ')}`
          : `${labelPrefix} ${sortedKeys.slice(0, 3).join(', ')} +${sortedKeys.length - 3} lainnya`;
      return {
        id: `SOT-${Date.now()}-${idx}`,
        employeeId: b.emp.id,
        employeeName: b.emp.name,
        employeeRole: b.emp.role,
        shift: b.emp.shift,
        label,
        rackCodes: Array.from(b.rackCodes).sort(),
        productIds: b.productIds,
        status: 'PENDING' as const,
      };
    });
}
