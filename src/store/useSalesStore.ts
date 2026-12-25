import { create } from 'zustand';
import type { SalesTransaction } from '../types';

import { useAuthStore } from './useAuthStore';
import { useInventoryStore } from './useInventoryStore';

import { useCustomerStore } from './useCustomerStore';

export interface AddSaleResult {
  ok: boolean;
  duplicate?: boolean;
  error?: string;
}

const inFlightSaleIds = new Set<string>();

interface SalesState {
  sales: SalesTransaction[];
  fetchSales: () => Promise<void>;
  addSale: (sale: SalesTransaction) => Promise<AddSaleResult>;
  updateSale: (id: string, payload: any) => Promise<boolean>;
  updateSaleItemHpp: (saleId: string, productId: string, unitCostAtTime: number) => Promise<boolean>;
  recordPayment: (id: string, payload: { amount: number; payment_method: string; cashier_id?: string; cashier_name?: string; note?: string }) => Promise<boolean>;
  recordReturn: (id: string, payload: { items: any[]; refund_method: string; reason?: string; employee_id?: string; employee_name?: string }) => Promise<boolean>;
  voidSale: (id: string, payload: { reason?: string; employee_id?: string; employee_name?: string }) => Promise<boolean>;
  clearSales: () => void;
}

export const useSalesStore = create<SalesState>()(
  (set, get) => ({
      sales: [],
      fetchSales: async () => {
        try {
          const res = await fetch('/api/saas/transactions', {
            headers: {
              'Content-Type': 'application/json',
              'x-tenant-id': 'TID-DEMO-123'
            }
          });
          if (res.ok) {
            const data = await res.json();
            if (Array.isArray(data)) {
              const employees = useAuthStore.getState().employees;
              const mapped = data.map((t: any) => {
                const localEmp = employees.find((e: any) => e.id === t.cashier_id);
                const itemsSubtotal = (t.items || []).reduce((acc: number, item: any) => acc + (item.subtotal || 0), 0);
                
                let parsedDiscount: number | undefined = t.discount != null ? Number(t.discount) : undefined;
                let parsedShipping: number | undefined = t.shipping_cost != null ? Number(t.shipping_cost) : undefined;
                let parsedTendered: number | undefined = t.tendered != null ? Number(t.tendered) : undefined;
                let parsedChange: number | undefined = t.change != null ? Number(t.change) : undefined;
                let parsedTax: number | undefined = t.tax != null ? Number(t.tax) : undefined;

                // Ekstrak metadata diskon, ongkir, uang diterima, kembalian & pajak jika tersimpan dalam notes
                if (t.notes) {
                  const notesStr = String(t.notes);
                  const dMatch = notesStr.match(/\[(?:DISCOUNT|DISKON):(\d+)\]/i);
                  if (dMatch) parsedDiscount = Number(dMatch[1]);
                  const sMatch = notesStr.match(/\[(?:SHIPPING|ONGKIR):(\d+)\]/i);
                  if (sMatch) parsedShipping = Number(sMatch[1]);
                  const tMatch = notesStr.match(/\[(?:TENDERED|BAYAR):(\d+)\]/i);
                  if (tMatch) parsedTendered = Number(tMatch[1]);
                  const cMatch = notesStr.match(/\[(?:CHANGE|KEMBALIAN):(\d+)\]/i);
                  if (cMatch) parsedChange = Number(cMatch[1]);
                  const txMatch = notesStr.match(/\[TAX:(\d+)\]/i);
                  if (txMatch) parsedTax = Number(txMatch[1]);
                }

                // Fallback cerdas: jika belum ada diskon dan itemsSubtotal > total_amount
                const totalNum = Number(t.total_amount) || 0;
                if (parsedDiscount === undefined && itemsSubtotal > totalNum) {
                  parsedDiscount = itemsSubtotal - totalNum;
                }
                const effectiveTendered = parsedTendered != null ? parsedTendered : totalNum;
                const effectiveChange = parsedChange != null
                  ? parsedChange
                  : Math.max(0, effectiveTendered - totalNum);

                return {
                  id: t.receipt_number,
                  date: t.created_at,
                  total: totalNum,
                  subtotal: itemsSubtotal || totalNum,
                  discount: parsedDiscount,
                  shippingCost: parsedShipping,
                  tax: parsedTax != null ? parsedTax : 0, 
                  rounding: t.rounding != null ? Number(t.rounding) : 0,
                  paymentMethod: t.payment_method,
                  tendered: effectiveTendered, 
                  change: effectiveChange,
                  customerId: t.customer_id,
                  customerName: t.customer_name || 'Umum (Guest)',
                  employeeId: t.cashier_id,
                  employeeName: localEmp?.name || t.cashier_name || t.cashier_id,
                  status: t.status || 'COMPLETED',
                  paymentStatus: t.payment_status || 'PAID',
                  paidAmount: t.paid_amount != null ? Number(t.paid_amount) : totalNum,
                  remainingAmount: t.remaining_amount != null ? Number(t.remaining_amount) : Math.max(0, totalNum - (t.paid_amount || 0)),
                  dueDate: t.due_date || undefined,
                  notes: t.notes || undefined,
                  payments: t.payments || [],
                  returns: t.returns || [],
                  items: (t.items || []).map((i: any) => {
                    const rawItemNote = String(i.custom_price_note || '');
                    const hppMatch = rawItemNote.match(/\[HPP:([\d.]+)\]/i);
                    const parsedUnitCost = hppMatch ? Number(hppMatch[1]) : undefined;
                    const cleanedItemNote = rawItemNote
                      .replace(/\s*\|?\s*\[HPP:[\d.]+\]/gi, '')
                      .replace(/^\|\s*|\s*\|$/g, '')
                      .trim();
                    return {
                      id: i.id,
                      productId: i.product_id,
                      variantId: i.variant_id || undefined,
                      variantName: i.variant_name || undefined,
                      name: i.product?.name || 'Unknown',
                      qty: i.quantity,
                      price: i.price_at_time,
                      subtotal: i.subtotal,
                      originalPrice: i.original_price != null ? Number(i.original_price) : undefined,
                      isCustomPrice: Boolean(i.is_custom_price),
                      customPriceNote: cleanedItemNote || undefined,
                      tierType: i.tier_type || undefined,
                      tierUnit: i.tier_unit || undefined,
                      tierMultiplier: i.tier_multiplier || 1,
                      unitCostAtTime: parsedUnitCost && parsedUnitCost > 0 ? parsedUnitCost : undefined,
                    };
                  })
                };
              });
              set({ sales: mapped });
            }
          }
        } catch (error) {
          console.error("Gagal mengambil data transaksi:", error);
        }
      },
      addSale: async (sale) => {
        // Guard anti-double-submit di level store (blokir request bersamaan dengan ID sama)
        if (inFlightSaleIds.has(sale.id)) {
          return { ok: false, duplicate: true, error: 'Transaksi sedang diproses...' };
        }
        inFlightSaleIds.add(sale.id);

        try {
          // Sisipkan metadata [TENDERED:xxx], [CHANGE:xxx], [TAX:xxx], [DPP:xxx] ke notes agar persisten di PostgreSQL tanpa migrasi skema
          const baseNotes = (sale.notes || '')
            .replace(/\[(?:TENDERED|CHANGE|BAYAR|KEMBALIAN|TAX|DPP):\d+\]/gi, '')
            .trim();
          const payMetaTags: string[] = [];
          const tenderedVal = sale.tendered != null ? Math.round(Number(sale.tendered)) : null;
          const changeVal = sale.change != null ? Math.max(0, Math.round(Number(sale.change))) : null;
          const taxVal = sale.tax != null ? Math.max(0, Math.round(Number(sale.tax))) : 0;
          const dppVal = Math.max(0, Math.round(Number(sale.total || 0)) - taxVal);
          if (tenderedVal != null && tenderedVal >= 0) payMetaTags.push(`[TENDERED:${tenderedVal}]`);
          if (changeVal != null && changeVal >= 0) payMetaTags.push(`[CHANGE:${changeVal}]`);
          if (taxVal > 0) {
            payMetaTags.push(`[TAX:${taxVal}]`);
            payMetaTags.push(`[DPP:${dppVal}]`);
          }
          const combinedNotes = [baseNotes, ...payMetaTags].filter(Boolean).join(' | ') || null;

          const apiPayload = {
            receipt_number: sale.id,
            total_amount: sale.total,
            payment_method: sale.paymentMethod,
            payment_status: sale.paymentStatus || (sale.paymentMethod === 'TEMPO' ? 'UNPAID' : 'PAID'),
            paid_amount: sale.paidAmount != null ? sale.paidAmount : (sale.paymentMethod === 'TEMPO' ? 0 : sale.total),
            due_date: sale.dueDate || null,
            notes: combinedNotes,
            cashier_id: sale.employeeId || 'cashier-1',
            cashier_name: sale.employeeName || 'Unknown',
            customer_id: sale.customerId || null,
            customer_name: sale.customerName || null,
            items: sale.items.map(item => ({
              product_id: item.productId,
              variant_id: item.variantId || null,
              variant_name: item.variantName || null,
              quantity: item.qty,
              price: item.price,
              subtotal: item.subtotal,
              original_price: item.originalPrice != null ? item.originalPrice : item.price,
              is_custom_price: Boolean(item.isCustomPrice),
              custom_price_note: item.customPriceNote || (item.isCustomPrice ? 'Harga Khusus' : null),
              tier_type: item.tierType || null,
              tier_unit: item.tierUnit || null,
              tier_multiplier: item.tierMultiplier || 1
            }))
          };

          const controller = new AbortController();
          const timeoutId = window.setTimeout(() => controller.abort(), 20000);
          let res: Response;
          try {
            res = await fetch('/api/saas/transactions', {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'x-tenant-id': 'TID-DEMO-123'
              },
              body: JSON.stringify(apiPayload),
              signal: controller.signal
            });
          } finally {
            window.clearTimeout(timeoutId);
          }

          const resData = await res.json().catch(() => ({}));
          if (res.ok) {
            const isDuplicate = Boolean(resData?.duplicate);
            // Simpan ke local state hanya sekali (cegah duplikat ID)
            set((state) => ({
              sales: state.sales.some((s) => s.id === sale.id)
                ? state.sales
                : [...state.sales, sale]
            }));

            // Hubungkan ke store pelanggan (hindari duplikat order)
            if (!isDuplicate) {
              try {
                const custStore = useCustomerStore.getState();
                const retailCust = custStore.customers.find(c => (c.name || '').trim().toLowerCase() === 'retail');
                const targetCustId = sale.customerId || (sale.customerName?.toLowerCase() === 'retail' || sale.customerName === 'Umum (Guest)' || !sale.customerName ? retailCust?.id : null);
                if (targetCustId) {
                  custStore.addOrderToCustomer(targetCustId, {
                    orderId: sale.id,
                    date: sale.date,
                    total: sale.total,
                    items: sale.items.map(item => ({
                      productId: item.productId,
                      variantId: item.variantId,
                      variantName: item.variantName,
                      name: item.name,
                      qty: item.qty,
                      price: item.price,
                      subtotal: item.subtotal,
                      originalPrice: item.originalPrice,
                      isCustomPrice: item.isCustomPrice,
                      customPriceNote: item.customPriceNote,
                      tierType: item.tierType,
                      tierUnit: item.tierUnit,
                      tierMultiplier: item.tierMultiplier || 1
                    }))
                  });
                }
              } catch (e) {
                console.error("Gagal link order ke customer lokal:", e);
              }
            }

            // Refresh prioritas utama (stok & penjualan) paralel, tunda sinkronisasi sekunder 800ms agar kasir langsung siap tanpa lag
            void useInventoryStore.getState().fetchProducts();
            void get().fetchSales();
            window.setTimeout(() => {
              void useInventoryStore.getState().fetchTransactions();
              void useCustomerStore.getState().fetchCustomers();
            }, 800);
            return { ok: true, duplicate: isDuplicate };
          } else {
            const errMsg = resData?.error || `Server gagal menyimpan transaksi (HTTP ${res.status})`;
            console.error("Gagal sinkronisasi transaksi ke server:", resData);
            return { ok: false, error: errMsg };
          }
        } catch (error: any) {
          console.error("Gagal sinkronisasi transaksi ke server:", error);
          const isTimeout = error?.name === 'AbortError';
          return {
            ok: false,
            error: isTimeout
              ? 'Koneksi ke server lambat / timeout (20 detik). Klik BAYAR lagi untuk cek ulang secara aman (anti-dobel).'
              : 'Koneksi internet / server terputus. Periksa jaringan lalu klik BAYAR lagi (aman dari transaksi dobel).'
          };
        } finally {
          inFlightSaleIds.delete(sale.id);
        }
      },
      updateSale: async (id, payload) => {
        try {
          const res = await fetch(`/api/saas/transactions/${id}`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'x-tenant-id': 'TID-DEMO-123'
            },
            body: JSON.stringify(payload)
          });
          if (res.ok) {
            await get().fetchSales();
            useInventoryStore.getState().fetchTransactions();
            useInventoryStore.getState().fetchProducts();
            useCustomerStore.getState().fetchCustomers();
            return true;
          } else {
            const errData = await res.json().catch(() => ({}));
            alert(`Gagal memperbarui transaksi: ${errData.error || 'Terjadi kesalahan'}`);
            return false;
          }
        } catch (err: any) {
          console.error("Gagal update invoice:", err);
          alert(`Koneksi server gagal: ${err.message}`);
          return false;
        }
      },
      updateSaleItemHpp: async (saleId, productId, unitCostAtTime) => {
        try {
          const res = await fetch(`/api/saas/transactions/${encodeURIComponent(saleId)}/item-hpp`, {
            method: 'PATCH',
            headers: {
              'Content-Type': 'application/json',
              'x-tenant-id': 'TID-DEMO-123',
            },
            body: JSON.stringify({ product_id: productId, unit_cost_at_time: unitCostAtTime }),
          });
          if (!res.ok) {
            const errData = await res.json().catch(() => ({}));
            alert(errData.error || 'Gagal memperbarui HPP historis nota.');
            return false;
          }
          await get().fetchSales();
          return true;
        } catch (err: any) {
          alert(`Koneksi gagal: ${err?.message || 'Error'}`);
          return false;
        }
      },
      recordPayment: async (id, payload) => {
        try {
          const res = await fetch(`/api/saas/transactions/${id}/payments`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-tenant-id': 'TID-DEMO-123'
            },
            body: JSON.stringify(payload)
          });
          if (res.ok) {
            await get().fetchSales();
            useCustomerStore.getState().fetchCustomers();
            return true;
          } else {
            const errData = await res.json().catch(() => ({}));
            alert(`Gagal mencatat pembayaran: ${errData.error || 'Terjadi kesalahan'}`);
            return false;
          }
        } catch (err: any) {
          console.error("Gagal catat pembayaran:", err);
          alert(`Koneksi server gagal: ${err.message}`);
          return false;
        }
      },
      recordReturn: async (id, payload) => {
        try {
          const res = await fetch(`/api/saas/transactions/${id}/returns`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-tenant-id': 'TID-DEMO-123'
            },
            body: JSON.stringify(payload)
          });
          if (res.ok) {
            await get().fetchSales();
            useInventoryStore.getState().fetchTransactions();
            useInventoryStore.getState().fetchProducts();
            useCustomerStore.getState().fetchCustomers();
            return true;
          } else {
            const errData = await res.json().catch(() => ({}));
            alert(`Gagal memproses retur: ${errData.error || 'Terjadi kesalahan'}`);
            return false;
          }
        } catch (err: any) {
          console.error("Gagal catat retur:", err);
          alert(`Koneksi server gagal: ${err.message}`);
          return false;
        }
      },
      voidSale: async (id, payload) => {
        try {
          const res = await fetch(`/api/saas/transactions/${id}/void`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-tenant-id': 'TID-DEMO-123'
            },
            body: JSON.stringify(payload)
          });
          if (res.ok) {
            await get().fetchSales();
            useInventoryStore.getState().fetchTransactions();
            useInventoryStore.getState().fetchProducts();
            useCustomerStore.getState().fetchCustomers();
            return true;
          } else {
            const errData = await res.json().catch(() => ({}));
            alert(`Gagal membatalkan transaksi: ${errData.error || 'Terjadi kesalahan'}`);
            return false;
          }
        } catch (err: any) {
          console.error("Gagal void transaksi:", err);
          alert(`Koneksi server gagal: ${err.message}`);
          return false;
        }
      },
      clearSales: () => set({ sales: [] }),
    })
);

