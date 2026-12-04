import type { Product } from '../types';

export interface BundleComponentItem {
  productId: string;
  productName: string;
  qty: number;
}

export interface ProductBundle {
  id: string;
  name: string;
  description?: string;
  items: BundleComponentItem[];
  bundlePrice: number;
  normalPrice: number;
  discountPct: number;
  isActive: boolean;
  source?: 'AI_APRIORI' | 'MANUAL';
  aiLift?: number;
  createdAt: string;
  updatedAt: string;
}

export interface LiveBundleMetrics {
  normalPrice: number;
  totalCost: number;
  normalMargin: number;
  bundlePrice: number;
  savingsAmount: number;
  discountPct: number;
  netProfit: number;
  marginPct: number;
  maxSafeDiscountPct: number;
  isProfitable: boolean;
  availableStock: number;
  limitingProductName?: string;
  missingProducts: string[];
}

export const BUNDLES_STORAGE_KEY = 'velco_product_bundles_v1';
export const BUNDLES_UPDATED_EVENT = 'velco-bundles-updated';

function getApiHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'x-tenant-id': 'TID-DEMO-123',
  };
}

export function loadLocalBundles(): ProductBundle[] {
  try {
    const raw = localStorage.getItem(BUNDLES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLocalBundles(bundles: ProductBundle[]): void {
  try {
    localStorage.setItem(BUNDLES_STORAGE_KEY, JSON.stringify(bundles));
    window.dispatchEvent(new CustomEvent(BUNDLES_UPDATED_EVENT, { detail: bundles }));
  } catch {
    // Abaikan jika storage penuh
  }
}

export async function fetchBundlesFromServer(): Promise<ProductBundle[]> {
  try {
    const res = await fetch('/api/analytics/bundles', { headers: getApiHeaders() });
    if (!res.ok) return loadLocalBundles();
    const data = await res.json();
    const bundles: ProductBundle[] = Array.isArray(data?.bundles) ? data.bundles : [];
    saveLocalBundles(bundles);
    return bundles;
  } catch {
    return loadLocalBundles();
  }
}

export async function saveBundlesToServer(bundles: ProductBundle[]): Promise<{ bundles: ProductBundle[]; syncedFromServer: boolean }> {
  saveLocalBundles(bundles);
  try {
    const res = await fetch('/api/analytics/bundles', {
      method: 'POST',
      headers: getApiHeaders(),
      body: JSON.stringify({ bundles }),
    });
    if (res.ok) {
      const data = await res.json();
      const saved = Array.isArray(data?.bundles) ? data.bundles : bundles;
      saveLocalBundles(saved);
      return { bundles: saved, syncedFromServer: true };
    }
  } catch {
    // Fallback offline
  }
  return { bundles, syncedFromServer: false };
}

function getAvailableStockForCatalogProduct(p: any): number {
  if (p.variants && p.variants.length > 0) {
    return p.variants.reduce((sum: number, v: any) => {
      const raw = v.availableStock !== undefined ? Number(v.availableStock) : (Number(v.stock) || 0) - (Number(v.reserved) || 0);
      return sum + Math.max(0, raw);
    }, 0);
  }
  const raw = p.availableStock !== undefined ? Number(p.availableStock) : (Number(p.stock) || 0) - (Number(p.reserved) || 0);
  return Math.max(0, raw);
}

/**
 * Menghitung profitabilitas riil, batas diskon aman anti-rugi, dan ketersediaan stok paket bundle.
 */
export function computeBundleMetrics(
  bundle: Pick<ProductBundle, 'items' | 'bundlePrice'>,
  products: Array<Product | any>
): LiveBundleMetrics {
  let normalPrice = 0;
  let totalCost = 0;
  let minPackages = Infinity;
  let limitingProductName: string | undefined;
  const missingProducts: string[] = [];

  for (const item of bundle.items) {
    const qty = Math.max(1, Number(item.qty) || 1);
    const matched = products.find(p => String(p.id) === String(item.productId));
    if (!matched) {
      missingProducts.push(item.productName || item.productId);
      minPackages = 0;
      limitingProductName = item.productName || item.productId;
      continue;
    }

    const unitSell = Number(matched.price ?? matched.sellingPrice ?? matched.variants?.[0]?.sellingPrice) || 0;
    const unitCost = Number(matched.purchasePrice ?? matched.variants?.[0]?.purchasePrice) || 0;
    normalPrice += unitSell * qty;
    totalCost += unitCost * qty;

    const avail = getAvailableStockForCatalogProduct(matched);
    const maxPacksForItem = Math.floor(avail / qty);
    if (maxPacksForItem < minPackages) {
      minPackages = maxPacksForItem;
      limitingProductName = matched.name;
    }
  }

  const availableStock = minPackages === Infinity ? 0 : Math.max(0, minPackages);
  const bundlePrice = Math.max(0, Math.round(Number(bundle.bundlePrice) || 0));
  const savingsAmount = Math.max(0, normalPrice - bundlePrice);
  const discountPct = normalPrice > 0 ? Number(((savingsAmount / normalPrice) * 100).toFixed(1)) : 0;
  const normalMargin = normalPrice - totalCost;
  const netProfit = bundlePrice - totalCost;
  const marginPct = bundlePrice > 0 ? Number(((netProfit / bundlePrice) * 100).toFixed(1)) : 0;
  const maxSafeDiscountPct = normalPrice > 0 && normalMargin > 0
    ? Math.floor((normalMargin / normalPrice) * 100)
    : 0;

  return {
    normalPrice,
    totalCost,
    normalMargin,
    bundlePrice,
    savingsAmount,
    discountPct,
    netProfit,
    marginPct,
    maxSafeDiscountPct,
    isProfitable: totalCost === 0 || netProfit > 0,
    availableStock,
    limitingProductName,
    missingProducts,
  };
}
