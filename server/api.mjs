import 'dotenv/config';
import express from 'express';
import crypto from 'crypto';
import zlib from 'zlib';
import pkg from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import pg from 'pg';
import { getIo } from './socket.mjs';
import { broadcastPushNotification } from './pushApi.mjs';
import { runAprioriServer, runParameterTuningSweepServer } from './associationEngine.mjs';

const { PrismaClient } = pkg;
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const adapter = new PrismaPg(pool);
const prisma = new PrismaClient({ adapter });

const app = express();
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ limit: '10mb', extended: true }));

// Kompresi Gzip otomatis untuk respon JSON API (>= 1.5 KB) agar transfer 500-1000+ produk hemat bandwidth 75-85%
app.use((req, res, next) => {
  const acceptEnc = String(req.headers['accept-encoding'] || '');
  if (!acceptEnc.includes('gzip')) return next();
  const origJson = res.json.bind(res);
  res.json = (body) => {
    try {
      const str = JSON.stringify(body);
      if (str && str.length >= 1536) {
        const gz = zlib.gzipSync(Buffer.from(str, 'utf8'), { level: 5 });
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.setHeader('Content-Length', String(gz.length));
        return res.end(gz);
      }
    } catch {
      // fallback ke res.json normal
    }
    return origJson(body);
  };
  next();
});

const knownTenants = new Set();

// Bersihkan dummy/test tenant jika pernah dibuat saat testing agar database bersih
(async () => {
  try {
    await prisma.customer.deleteMany({
      where: { tenant_id: { in: ['TID-TEST-12345', 'TID-UNKNOWN'] } }
    }).catch(() => {});
    await prisma.tenant.deleteMany({
      where: { id: { in: ['TID-TEST-12345', 'TID-UNKNOWN'] } }
    }).catch(() => {});
  } catch (e) {}
})();

// In-Memory RAM Cache untuk produk & binary gambar (bekerja seperti Redis dengan latensi 0ms langsung di memori)
const productsCache = new Map();
const imageBinaryCache = new Map(); // key: 'prod:<id>' | 'var:<id>' -> { buffer, mime, etag }

const shortImgHash = (dataUrl) =>
  crypto.createHash('md5').update(dataUrl).digest('hex').slice(0, 8);

const parseDataUrlToBinary = (dataUrl) => {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) return null;
  return {
    mime: match[1],
    buffer: Buffer.from(match[2], 'base64'),
    etag: `"${shortImgHash(dataUrl)}"`,
  };
};

const putImageCache = (key, entry) => {
  if (imageBinaryCache.size >= 500) {
    const firstKey = imageBinaryCache.keys().next().value;
    if (firstKey) imageBinaryCache.delete(firstKey);
  }
  imageBinaryCache.set(key, entry);
};

// Ubah image_url base64 raksasa menjadi URL gambar ringan yang ter-cache di browser (payload JSON 200x lebih kecil!)
const toLightweightProduct = (p) => {
  if (!p) return p;
  let image_url = p.image_url;
  if (typeof image_url === 'string' && image_url.startsWith('data:image/')) {
    image_url = `/api/saas/products/${encodeURIComponent(p.id)}/image?v=${shortImgHash(image_url)}`;
  }
  const variants = Array.isArray(p.variants)
    ? p.variants.map((v) => {
        let vImg = v.image_url;
        if (typeof vImg === 'string' && vImg.startsWith('data:image/')) {
          vImg = `/api/saas/variants/${encodeURIComponent(v.id)}/image?v=${shortImgHash(vImg)}`;
        }
        return { ...v, image_url: vImg };
      })
    : p.variants;
  return { ...p, image_url, variants };
};

const notifyTenant = (tenantId, entity) => {
  if (entity === 'products') {
    productsCache.delete(tenantId);
  }
  const io = getIo();
  if (io) {
    io.to(tenantId).emit('data_updated', entity);
  }
};

// Produk selalu dikirim bersama kategori & daftar variannya
const PRODUCT_INCLUDE = {
  category: true,
  variants: { orderBy: { created_at: 'asc' } }
};

// Proyeksi produk ringan untuk riwayat transaksi (mencegah payload bengkak dari image_url base64)
const ITEM_PRODUCT_SELECT = {
  select: {
    id: true,
    name: true,
    unit: true,
    sku: true,
    barcode: true
  }
};

const optNum = (v) => (v === undefined || v === null || v === '' || Number(v) <= 0 ? null : Number(v));
// Qty boleh desimal (mis. 2,5 kg). Dibulatkan 3 angka di belakang koma agar tidak muncul sisa floating point.
const round3 = (n) => Math.round(Number(n || 0) * 1000) / 1000;

/**
 * Sinkronkan daftar varian sebuah produk (dipanggil di dalam transaksi DB).
 * - Varian dengan id yang sudah ada  -> nama & harga diperbarui (stok TIDAK diubah di sini;
 *   perubahan stok harus lewat Mutasi Stok agar tercatat).
 * - Varian baru                      -> dibuat dengan stok awal (umumnya 0, lalu diisi lewat mutasi IN).
 * - Varian yang tidak dikirim lagi   -> dihapus.
 * Setelah itu Product.stock = total stok semua varian.
 */
const syncProductVariants = async (tx, tenantId, productId, variants) => {
  const existing = await tx.productVariant.findMany({ where: { product_id: productId } });
  const existingIds = new Set(existing.map(v => v.id));
  const incomingIds = new Set();

  for (const v of variants) {
    const name = String(v.name || '').trim();
    if (!name) continue;
    const barcode = v.barcode ? String(v.barcode).trim() : null;
    const sku = v.sku ? String(v.sku).trim() : null;
    const rawImage = (v.image || v.image_url) ? String(v.image || v.image_url).trim() : null;
    const isProxyImageUrl = Boolean(rawImage && rawImage.startsWith('/api/saas/variants/'));
    const prices = {
      purchase_price: optNum(v.purchasePrice ?? v.purchase_price ?? v.harga_beli),
      selling_price: optNum(v.sellingPrice ?? v.selling_price ?? v.harga_jual),
      wholesale_price: optNum(v.wholesalePrice ?? v.wholesale_price ?? v.harga_grosir),
      min_wholesale_qty: optNum(v.minWholesaleQty ?? v.min_wholesale_qty),
      barcode,
      sku,
      ...(isProxyImageUrl ? {} : { image_url: rawImage }),
    };

    const matchByName = existing.find(e => e.name.toLowerCase() === name.toLowerCase());
    const vId = (v.id && existingIds.has(v.id)) ? v.id : (matchByName ? matchByName.id : null);

    if (vId && existingIds.has(vId)) {
      incomingIds.add(vId);
      const updateData = { name, ...prices };
      if (v.stock !== undefined && !isNaN(v.stock)) {
        updateData.stock = round3(v.stock);
      }
      await tx.productVariant.update({ where: { id: vId }, data: updateData });
      if (!isProxyImageUrl) imageBinaryCache.delete(`var:${vId}`);
    } else {
      const created = await tx.productVariant.create({
        data: {
          ...(v.id ? { id: v.id } : {}),
          tenant_id: tenantId,
          product_id: productId,
          name,
          stock: round3(v.stock || 0),
          ...prices
        }
      });
      incomingIds.add(created.id);
    }
  }

  const toDelete = existing.filter(v => !incomingIds.has(v.id)).map(v => v.id);
  if (toDelete.length > 0) {
    await tx.productVariant.deleteMany({ where: { id: { in: toDelete } } });
  }

  if (incomingIds.size > 0) {
    const agg = await tx.productVariant.aggregate({ where: { product_id: productId }, _sum: { stock: true } });
    await tx.product.update({ where: { id: productId }, data: { stock: agg._sum.stock || 0 } });
  }
  return incomingIds.size;
};

// Middleware CORS dan Auth (berlaku untuk seluruh endpoint /api/saas dan /api/analytics)
app.use(['/api/saas', '/api/analytics'], async (req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS, PUT, PATCH, DELETE');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, x-tenant-id');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const tenantId = req.headers['x-tenant-id'] || 'TID-DEMO-123';
  req.tenantId = tenantId;

  // Pastikan tenant selalu ada di database (Self-Healing saat database di-reset/kosong)
  try {
    const existing = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true }
    });

    if (!existing) {
      await prisma.tenant.upsert({
        where: { id: tenantId },
        update: {},
        create: { 
          id: tenantId, 
          name: tenantId === 'TID-DEMO-123' ? 'VOC POS' : tenantId 
        }
      });
      
      // Auto-seed admin user jika belum ada user sama sekali di tenant ini
      const userCount = await prisma.user.count({ where: { tenant_id: tenantId } }).catch(() => 0);
      if (userCount === 0) {
        await prisma.user.create({
          data: {
            tenant_id: tenantId,
            username: 'admin',
            password_hash: 'admin',
            role: 'Admin',
            name: 'Administrator',
            is_active: true
          }
        }).catch(() => {});
      }
    }
  } catch(err) {
    if (err.code !== 'P2002') {
      console.error("Gagal verifikasi/upsert tenant:", err.message);
    }
  }
  
  next();
});

// ==========================================
// ENDPOINT PENGATURAN (SETTINGS)
// ==========================================
app.get('/api/saas/settings', async (req, res) => {
  try {
    let tenant = await prisma.tenant.findUnique({
      where: { id: req.tenantId }
    });
    if (!tenant) {
      tenant = await prisma.tenant.upsert({
        where: { id: req.tenantId },
        update: {},
        create: {
          id: req.tenantId,
          name: req.tenantId === 'TID-DEMO-123' ? 'VOC POS' : req.tenantId
        }
      });
    }
    res.json({
      appName: tenant.name,
      taxEnabled: tenant.tax_enabled,
      taxRate: tenant.tax_rate,
      roundingUnit: tenant.rounding_unit,
      invoiceHeader: tenant.invoice_header,
      invoiceFooter: tenant.invoice_footer,
      appLogo: tenant.app_logo
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/saas/settings', async (req, res) => {
  try {
    const data = req.body;
    const tenant = await prisma.tenant.upsert({
      where: { id: req.tenantId },
      update: {
        name: data.appName !== undefined ? data.appName : undefined,
        tax_enabled: data.taxEnabled !== undefined ? data.taxEnabled : undefined,
        tax_rate: data.taxRate !== undefined ? Number(data.taxRate) : undefined,
        rounding_unit: data.roundingUnit !== undefined ? Number(data.roundingUnit) : undefined,
        invoice_header: data.invoiceHeader !== undefined ? data.invoiceHeader : undefined,
        invoice_footer: data.invoiceFooter !== undefined ? data.invoiceFooter : undefined,
        app_logo: data.appLogo !== undefined ? data.appLogo : undefined
      },
      create: {
        id: req.tenantId,
        name: data.appName || 'VOC POS',
        tax_enabled: data.taxEnabled !== undefined ? data.taxEnabled : true,
        tax_rate: data.taxRate !== undefined ? Number(data.taxRate) : 11,
        rounding_unit: data.roundingUnit !== undefined ? Number(data.roundingUnit) : 0,
        invoice_header: data.invoiceHeader || null,
        invoice_footer: data.invoiceFooter || null,
        app_logo: data.appLogo || null
      }
    });
    notifyTenant(req.tenantId, 'settings');
    res.json({ success: true, tenant });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// ENDPOINT GAMBAR PRODUK & VARIAN TER-CACHE (BINARY + BROWSER CACHE 7 HARI)
// ==========================================
app.get('/api/saas/products/:id/image', async (req, res) => {
  try {
    const cacheKey = `prod:${req.params.id}`;
    let entry = imageBinaryCache.get(cacheKey);
    if (!entry) {
      const prod = await prisma.product.findUnique({
        where: { id: req.params.id },
        select: { image_url: true }
      });
      if (!prod || !prod.image_url) return res.status(404).end();
      if (!prod.image_url.startsWith('data:image/')) {
        return res.redirect(prod.image_url);
      }
      entry = parseDataUrlToBinary(prod.image_url);
      if (!entry) return res.status(404).end();
      putImageCache(cacheKey, entry);
    }
    if (req.headers['if-none-match'] === entry.etag) {
      return res.status(304).end();
    }
    res.setHeader('Content-Type', entry.mime);
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    res.setHeader('ETag', entry.etag);
    return res.send(entry.buffer);
  } catch (err) {
    return res.status(500).end();
  }
});

app.get('/api/saas/variants/:id/image', async (req, res) => {
  try {
    const cacheKey = `var:${req.params.id}`;
    let entry = imageBinaryCache.get(cacheKey);
    if (!entry) {
      const variant = await prisma.productVariant.findUnique({
        where: { id: req.params.id },
        select: { image_url: true }
      });
      if (!variant || !variant.image_url) return res.status(404).end();
      if (!variant.image_url.startsWith('data:image/')) {
        return res.redirect(variant.image_url);
      }
      entry = parseDataUrlToBinary(variant.image_url);
      if (!entry) return res.status(404).end();
      putImageCache(cacheKey, entry);
    }
    if (req.headers['if-none-match'] === entry.etag) {
      return res.status(304).end();
    }
    res.setHeader('Content-Type', entry.mime);
    res.setHeader('Cache-Control', 'public, max-age=604800, immutable');
    res.setHeader('ETag', entry.etag);
    return res.send(entry.buffer);
  } catch (err) {
    return res.status(500).end();
  }
});

// ==========================================
// ENDPOINT PRODUK
// ==========================================
app.get('/api/saas/products', async (req, res) => {
  try {
    const cached = productsCache.get(req.tenantId);
    if (cached && Date.now() < cached.expiresAt) {
      return res.json(cached.data);
    }
    const products = await prisma.product.findMany({
      where: { tenant_id: req.tenantId, deleted_at: null },
      include: PRODUCT_INCLUDE,
      orderBy: { name: 'asc' }
    });
    const lightweight = products.map(toLightweightProduct);
    productsCache.set(req.tenantId, { data: lightweight, expiresAt: Date.now() + 60000 });
    res.json(lightweight);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/products', async (req, res) => {
  try {
    const data = req.body || {};
    if (!String(data.name || '').trim()) throw new ValidationError('Nama produk wajib diisi.');
    for (const [k, label] of [['purchasePrice', 'Harga beli'], ['sellingPrice', 'Harga jual'], ['wholesalePrice', 'Harga grosir'], ['stock', 'Stok'], ['minStock', 'Stok minimum']]) {
      if (data[k] !== undefined && data[k] !== null && data[k] !== '' && (!Number.isFinite(Number(data[k])) || Number(data[k]) < 0)) {
        throw new ValidationError(`${label} tidak valid.`);
      }
    }
    if (data.barcode) {
      const dupBarcode = await prisma.product.findFirst({ where: { tenant_id: req.tenantId, barcode: data.barcode, deleted_at: null } });
      if (dupBarcode) throw new ValidationError(`Barcode "${data.barcode}" sudah dipakai produk "${dupBarcode.name}".`);
    }
    let categoryId = null;
    
    // Jika ada nama kategori, cari atau buat kategori tersebut
    if (data.category) {
      const cat = await prisma.category.findFirst({
        where: { name: data.category, tenant_id: req.tenantId }
      });
      if (cat) {
        categoryId = cat.id;
      } else {
        const newCat = await prisma.category.create({
          data: { name: data.category, tenant_id: req.tenantId }
        });
        categoryId = newCat.id;
      }
    }

    const incomingVariants = Array.isArray(data.variants) ? data.variants.filter(v => v && String(v.name || '').trim()) : [];

    const product = await prisma.$transaction(async (tx) => {
      const created = await tx.product.create({
        data: {
          tenant_id: req.tenantId,
          sku: data.sku,
          barcode: data.barcode,
          name: data.name,
          category_id: categoryId,
          purchase_price: Number(data.purchasePrice || 0),
          selling_price: Number(data.sellingPrice || 0),
          wholesale_price: Number(data.wholesalePrice || 0),
          min_wholesale_qty: optNum(data.minWholesaleQty),
          stock: incomingVariants.length > 0 ? 0 : round3(data.stock),
          min_stock: Number(data.minStock || 0),
          unit: data.unit ? String(data.unit) : 'Pcs',
          image_url: data.image,
          box_barcode: data.boxBarcode ? String(data.boxBarcode).trim() : null,
          box_capacity: optNum(data.boxCapacity) || 1,
          box_price: optNum(data.boxPrice) || Number(data.wholesalePrice || 0),
          box_purchase_price: data.boxPurchasePrice !== undefined && data.boxPurchasePrice !== null && data.boxPurchasePrice !== '' ? Math.max(0, Number(data.boxPurchasePrice)) : null,
          mid_unit_name: data.midUnitName || null,
          mid_barcode: data.midBarcode || null,
          mid_capacity: optNum(data.midCapacity) || 0,
          mid_price: optNum(data.midPrice) || 0,
          retail_barcode: data.retailBarcode ? String(data.retailBarcode).trim() : (data.barcode ? String(data.barcode).trim() : null)
        }
      });
      if (incomingVariants.length > 0) {
        await syncProductVariants(tx, req.tenantId, created.id, incomingVariants);
      }
      return tx.product.findUnique({ where: { id: created.id }, include: PRODUCT_INCLUDE });
    });
    notifyTenant(req.tenantId, 'products');
    res.json(toLightweightProduct(product));
  } catch (err) {
    sendError(res, err);
  }
});

const handleUpdateProduct = async (req, res) => {
  try {
    const data = req.body || {};
    let existing = await prisma.product.findFirst({
      where: { id: req.params.id, tenant_id: req.tenantId }
    });
    if (!existing) {
      existing = await prisma.product.findUnique({
        where: { id: req.params.id }
      });
    }
    if (!existing) {
      return res.status(404).json({ error: 'Produk tidak ditemukan di database' });
    }

    const effectiveTenantId = existing.tenant_id || req.tenantId;

    // Helper untuk membaca nilai baik dalam camelCase, snake_case, maupun istilah bahasa Indonesia
    const getField = (...keys) => {
      for (const k of keys) {
        if (data[k] !== undefined) return data[k];
      }
      return undefined;
    };

    let categoryId = undefined;
    const catInput = getField('category', 'categoryId', 'category_id', 'kategori');
    if (catInput !== undefined && catInput !== null && catInput !== '') {
      let catName = '';
      if (typeof catInput === 'object') {
        catName = String(catInput.name || catInput.nama || '').trim();
        if (catInput.id) categoryId = catInput.id;
      } else if (typeof catInput === 'string') {
        const trimmed = catInput.trim();
        if (trimmed.length > 20 && !trimmed.includes(' ')) {
          const catById = await prisma.category.findUnique({ where: { id: trimmed } }).catch(() => null);
          if (catById) categoryId = catById.id;
          else catName = trimmed;
        } else {
          catName = trimmed;
        }
      }
      if (!categoryId && catName) {
        const cat = await prisma.category.findFirst({
          where: {
            tenant_id: effectiveTenantId,
            name: { equals: catName, mode: 'insensitive' }
          }
        });
        if (cat) {
          categoryId = cat.id;
        } else {
          const newCat = await prisma.category.create({
            data: { name: catName, tenant_id: effectiveTenantId }
          });
          categoryId = newCat.id;
        }
      }
    }

    // Jika daftar varian dikirim -> sinkronkan
    const variantsProvided = Array.isArray(data.variants);
    const incomingVariants = variantsProvided ? data.variants.filter(v => v && String(v.name || '').trim()) : [];
    const hasVariants = incomingVariants.length > 0;

    const updateData = {};
    const nameVal = getField('name', 'nama', 'product_name');
    if (nameVal !== undefined && String(nameVal).trim()) updateData.name = String(nameVal).trim();

    const skuVal = getField('sku', 'kode_sku');
    if (skuVal !== undefined) updateData.sku = skuVal ? String(skuVal).trim() : null;

    const barcodeVal = getField('barcode', 'kode_barcode');
    if (barcodeVal !== undefined) updateData.barcode = barcodeVal ? String(barcodeVal).trim() : null;

    if (categoryId !== undefined) updateData.category_id = categoryId;

    const purchasePriceVal = getField('purchasePrice', 'purchase_price', 'harga_beli', 'modal', 'hpp');
    if (purchasePriceVal !== undefined) updateData.purchase_price = Math.max(0, Number(purchasePriceVal) || 0);

    const sellingPriceVal = getField('sellingPrice', 'selling_price', 'harga_jual');
    if (sellingPriceVal !== undefined) updateData.selling_price = Math.max(0, Number(sellingPriceVal) || 0);

    const wholesalePriceVal = getField('wholesalePrice', 'wholesale_price', 'harga_grosir');
    if (wholesalePriceVal !== undefined) updateData.wholesale_price = Math.max(0, Number(wholesalePriceVal) || 0);

    const minWholesaleQtyVal = getField('minWholesaleQty', 'min_wholesale_qty', 'min_grosir');
    if (minWholesaleQtyVal !== undefined) updateData.min_wholesale_qty = optNum(minWholesaleQtyVal);

    const stockVal = getField('stock', 'stok', 'qty');
    if (stockVal !== undefined && !hasVariants) updateData.stock = Number(stockVal) || 0;

    const minStockVal = getField('minStock', 'min_stock', 'min_stok');
    if (minStockVal !== undefined) updateData.min_stock = Math.max(0, Number(minStockVal) || 0);

    const unitVal = getField('unit', 'satuan');
    if (unitVal !== undefined && unitVal) updateData.unit = String(unitVal).trim();

    const imageVal = getField('image', 'image_url', 'imageUrl', 'foto');
    if (imageVal !== undefined) {
      const imgStr = imageVal ? String(imageVal) : '';
      // Jangan timpa base64 asli di database jika client mengirim balik URL proxy gambar!
      if (!imgStr.startsWith('/api/saas/products/')) {
        updateData.image_url = imgStr ? imgStr : null;
        imageBinaryCache.delete(`prod:${existing.id}`);
      }
    }

    const boxBarcodeVal = getField('boxBarcode', 'box_barcode', 'barcode_dus');
    if (boxBarcodeVal !== undefined) updateData.box_barcode = boxBarcodeVal ? String(boxBarcodeVal).trim() : null;

    const boxCapacityVal = getField('boxCapacity', 'box_capacity', 'isi_dus');
    if (boxCapacityVal !== undefined) updateData.box_capacity = Math.max(1, Number(boxCapacityVal) || 1);

    const boxPriceVal = getField('boxPrice', 'box_price', 'harga_dus');
    if (boxPriceVal !== undefined) updateData.box_price = Math.max(0, Number(boxPriceVal) || 0);

    const boxPurchasePriceVal = getField('boxPurchasePrice', 'box_purchase_price', 'harga_beli_dus');
    if (boxPurchasePriceVal !== undefined) {
      updateData.box_purchase_price = (boxPurchasePriceVal === null || boxPurchasePriceVal === '') ? null : Math.max(0, Number(boxPurchasePriceVal) || 0);
    }

    const midUnitNameVal = getField('midUnitName', 'mid_unit_name', 'satuan_sedang');
    if (midUnitNameVal !== undefined) updateData.mid_unit_name = midUnitNameVal ? String(midUnitNameVal).trim() : null;

    const midBarcodeVal = getField('midBarcode', 'mid_barcode');
    if (midBarcodeVal !== undefined) updateData.mid_barcode = midBarcodeVal ? String(midBarcodeVal).trim() : null;

    const midCapacityVal = getField('midCapacity', 'mid_capacity', 'isi_sedang');
    if (midCapacityVal !== undefined) updateData.mid_capacity = Math.max(0, Number(midCapacityVal) || 0);

    const midPriceVal = getField('midPrice', 'mid_price', 'harga_sedang');
    if (midPriceVal !== undefined) updateData.mid_price = Math.max(0, Number(midPriceVal) || 0);

    const retailBarcodeVal = getField('retailBarcode', 'retail_barcode', 'barcode_eceran');
    if (retailBarcodeVal !== undefined) updateData.retail_barcode = retailBarcodeVal ? String(retailBarcodeVal).trim() : null;

    const product = await prisma.$transaction(async (tx) => {
      await tx.product.update({
        where: { id: existing.id },
        data: updateData
      });
      if (variantsProvided) {
        await syncProductVariants(tx, effectiveTenantId, existing.id, incomingVariants);
      }
      return tx.product.findUnique({ where: { id: existing.id }, include: PRODUCT_INCLUDE });
    });

    notifyTenant(effectiveTenantId, 'products');
    if (effectiveTenantId !== req.tenantId) {
      notifyTenant(req.tenantId, 'products');
    }
    res.json(product);
  } catch (err) {
    console.error('Error updating product:', err);
    res.status(500).json({ error: err.message });
  }
};

// ==========================================
// ENDPOINT UBAH HARGA MASSAL (ATOMIC TRANSACTIONAL)
// Hanya memperbarui kolom harga produk & varian tanpa menyentuh stok, foto, atau barcode.
// ==========================================
app.post('/api/saas/products/bulk-price', async (req, res) => {
  try {
    const updates = Array.isArray(req.body?.updates) ? req.body.updates : [];
    if (updates.length === 0) {
      return res.status(400).json({ error: 'Daftar perubahan harga kosong.' });
    }

    const toNonNeg = (v) => {
      if (v === undefined || v === null || v === '') return undefined;
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined;
    };

    // Validasi awal & filter ID milik tenant aktif
    const ids = updates.map(u => String(u?.id || '').trim()).filter(Boolean);
    const existingRows = await prisma.product.findMany({
      where: { id: { in: ids }, tenant_id: req.tenantId },
      select: { id: true }
    });
    const validIdSet = new Set(existingRows.map(r => r.id));

    const ops = [];
    const updatedIds = [];

    for (const item of updates) {
      const pid = String(item?.id || '').trim();
      if (!pid || !validIdSet.has(pid)) continue;

      const data = {};
      const sp = toNonNeg(item.sellingPrice);
      if (sp !== undefined) data.selling_price = sp;
      const wp = toNonNeg(item.wholesalePrice);
      if (wp !== undefined) data.wholesale_price = wp;
      const bp = toNonNeg(item.boxPrice);
      if (bp !== undefined) data.box_price = bp;
      const mp = toNonNeg(item.midPrice);
      if (mp !== undefined) data.mid_price = mp;
      const pp = toNonNeg(item.purchasePrice);
      if (pp !== undefined) data.purchase_price = pp;
      const bpp = toNonNeg(item.boxPurchasePrice);
      if (bpp !== undefined) data.box_purchase_price = bpp;

      if (Object.keys(data).length > 0) {
        ops.push(prisma.product.update({ where: { id: pid }, data }));
        updatedIds.push(pid);
      }

      if (Array.isArray(item.variants) && item.variants.length > 0) {
        for (const v of item.variants) {
          const vid = String(v?.id || '').trim();
          if (!vid) continue;
          const vData = {};
          const vsp = toNonNeg(v.sellingPrice);
          if (vsp !== undefined) vData.selling_price = vsp;
          const vwp = toNonNeg(v.wholesalePrice);
          if (vwp !== undefined) vData.wholesale_price = vwp;
          const vpp = toNonNeg(v.purchasePrice);
          if (vpp !== undefined) vData.purchase_price = vpp;
          if (Object.keys(vData).length > 0) {
            ops.push(prisma.productVariant.update({ where: { id: vid }, data: vData }));
          }
        }
      }
    }

    if (ops.length === 0) {
      return res.status(400).json({ error: 'Tidak ada perubahan harga valid yang bisa disimpan.' });
    }

    // Eksekusi atomik per chunk 50 operasi agar aman untuk ratusan produk sekaligus
    const CHUNK = 50;
    for (let i = 0; i < ops.length; i += CHUNK) {
      await prisma.$transaction(ops.slice(i, i + CHUNK));
    }

    invalidateProductsCache(req.tenantId);
    notifyTenant(req.tenantId, 'products');

    res.json({
      success: true,
      updatedCount: updatedIds.length,
      updatedIds,
    });
  } catch (err) {
    console.error('Error bulk updating prices:', err);
    res.status(500).json({ error: err.message || 'Gagal menyimpan perubahan harga massal' });
  }
});

// ==========================================
// ENDPOINT AKSI MASSAL PRODUK (PINDAH KATEGORI / AKTIF-NONAKTIF)
// ==========================================
app.post('/api/saas/products/bulk-action', async (req, res) => {
  try {
    const { action, productIds, categoryName, isActive } = req.body || {};
    const ids = Array.isArray(productIds) ? productIds.map(x => String(x || '').trim()).filter(Boolean) : [];
    if (ids.length === 0) {
      return res.status(400).json({ error: 'Pilih minimal 1 produk.' });
    }

    if (action === 'move_category') {
      const catName = String(categoryName || '').trim();
      if (!catName) return res.status(400).json({ error: 'Nama kategori tujuan wajib diisi.' });
      let cat = await prisma.category.findFirst({
        where: { tenant_id: req.tenantId, name: { equals: catName, mode: 'insensitive' } }
      });
      if (!cat) {
        cat = await prisma.category.create({ data: { tenant_id: req.tenantId, name: catName } });
      }
      const result = await prisma.product.updateMany({
        where: { id: { in: ids }, tenant_id: req.tenantId },
        data: { category_id: cat.id }
      });
      invalidateProductsCache(req.tenantId);
      notifyTenant(req.tenantId, 'products');
      notifyTenant(req.tenantId, 'categories');
      return res.json({ success: true, updatedCount: result.count, categoryName: cat.name });
    }

    if (action === 'set_active') {
      const activeFlag = Boolean(isActive);
      const result = await prisma.product.updateMany({
        where: { id: { in: ids }, tenant_id: req.tenantId },
        data: { is_active: activeFlag }
      });
      invalidateProductsCache(req.tenantId);
      notifyTenant(req.tenantId, 'products');
      return res.json({ success: true, updatedCount: result.count, isActive: activeFlag });
    }

    return res.status(400).json({ error: 'Aksi massal tidak dikenali.' });
  } catch (err) {
    console.error('Error bulk product action:', err);
    res.status(500).json({ error: err.message || 'Gagal menjalankan aksi massal' });
  }
});

// ==========================================
// ENDPOINT PELACAKAN TANGGAL KADALUARSA (EXPIRY DATE / FEFO)
// ==========================================
app.get('/api/saas/products/expiry', async (req, res) => {
  try {
    const draft = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: req.tenantId, key: 'product_expiry_dates' } }
    });
    const map = draft ? JSON.parse(draft.value) : {};
    res.json({ expiryMap: map && typeof map === 'object' ? map : {} });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/products/expiry', async (req, res) => {
  try {
    const updates = req.body?.updates;
    if (!updates || typeof updates !== 'object') {
      return res.status(400).json({ error: 'Data tanggal kadaluarsa tidak valid.' });
    }
    const existing = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: req.tenantId, key: 'product_expiry_dates' } }
    });
    const nextMap = existing ? JSON.parse(existing.value) : {};
    for (const [pid, dateStr] of Object.entries(updates)) {
      const clean = String(dateStr || '').trim();
      if (!clean) {
        delete nextMap[pid];
      } else {
        nextMap[pid] = clean;
      }
    }
    await prisma.draft.upsert({
      where: { tenant_id_key: { tenant_id: req.tenantId, key: 'product_expiry_dates' } },
      update: { value: JSON.stringify(nextMap) },
      create: { tenant_id: req.tenantId, key: 'product_expiry_dates', value: JSON.stringify(nextMap) }
    });
    res.json({ success: true, expiryMap: nextMap });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/saas/products/:id', handleUpdateProduct);
app.patch('/api/saas/products/:id', handleUpdateProduct);

app.delete('/api/saas/products/:id', async (req, res) => {
  try {
    const product = await prisma.product.findFirst({
      where: { id: req.params.id, tenant_id: req.tenantId }
    });
    if (!product) return res.status(404).json({ error: 'Produk tidak ditemukan', code: 'NOT_FOUND' });

    // Produk yang sudah pernah terjual / punya mutasi stok dihapus secara SOFT DELETE:
    // hilang dari daftar produk & Kasir, tetapi barisnya tetap ada sehingga laporan penjualan,
    // invoice & riwayat mutasi stok tetap utuh (nama produk tetap tampil di riwayat).
    const [saleCount, mutationCount] = await Promise.all([
      prisma.transactionItem.count({ where: { product_id: product.id } }),
      prisma.stockTransactionItem.count({ where: { product_id: product.id } })
    ]);
    if (saleCount > 0 || mutationCount > 0) {
      await prisma.product.update({
        where: { id: product.id },
        data: { deleted_at: new Date(), is_active: false }
      });
      notifyTenant(req.tenantId, 'products');
      return res.json({ success: true, archived: true, saleCount, mutationCount });
    }

    await prisma.product.delete({
      where: { id: product.id }
    });
    notifyTenant(req.tenantId, 'products');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Aktif/nonaktifkan produk (nonaktif = tidak tampil di Kasir POS, data & riwayat tetap utuh)
app.patch('/api/saas/products/:id/active', async (req, res) => {
  try {
    const active = !!req.body.active;
    const result = await prisma.product.updateMany({
      where: { id: req.params.id, tenant_id: req.tenantId },
      data: { is_active: active }
    });
    if (result.count === 0) return res.status(404).json({ error: 'Produk tidak ditemukan' });
    const product = await prisma.product.findUnique({ where: { id: req.params.id }, include: PRODUCT_INCLUDE });
    notifyTenant(req.tenantId, 'products');
    res.json(toLightweightProduct(product));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// ENDPOINT KATEGORI (CATEGORIES)
// ==========================================
app.get('/api/saas/categories', async (req, res) => {
  try {
    const categories = await prisma.category.findMany({
      where: { tenant_id: req.tenantId }
    });
    res.json(categories);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/categories', async (req, res) => {
  try {
    const data = req.body;
    const existing = await prisma.category.findFirst({
      where: { tenant_id: req.tenantId, name: data.name }
    });
    if (existing) return res.json(existing);
    
    const category = await prisma.category.create({
      data: { tenant_id: req.tenantId, name: data.name }
    });
    notifyTenant(req.tenantId, 'categories');
    res.json(category);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/saas/categories/by-name/:name', async (req, res) => {
  try {
    const data = req.body; // { newName: string }
    const oldName = req.params.name;
    
    // First find the category by name
    const category = await prisma.category.findFirst({
      where: { name: oldName, tenant_id: req.tenantId }
    });
    
    if (category) {
      await prisma.category.update({
        where: { id: category.id },
        data: { name: data.newName }
      });
    } else {
      // Create if it didn't exist
      await prisma.category.create({
        data: { tenant_id: req.tenantId, name: data.newName }
      });
    }
    
    notifyTenant(req.tenantId, 'categories');
    notifyTenant(req.tenantId, 'products');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/saas/categories/by-name/:name', async (req, res) => {
  try {
    const category = await prisma.category.findFirst({
      where: { name: req.params.name, tenant_id: req.tenantId }
    });
    
    if (category) {
      // First update products that have this category to null or 'Uncategorized'
      await prisma.product.updateMany({
        where: { category_id: category.id, tenant_id: req.tenantId },
        data: { category_id: null }
      });
      
      await prisma.category.delete({
        where: { id: category.id }
      });
    }
    
    notifyTenant(req.tenantId, 'categories');
    notifyTenant(req.tenantId, 'products');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// ENDPOINT PELANGGAN (CUSTOMERS)
// ==========================================
app.get('/api/saas/customers', async (req, res) => {
  try {
    let customers = await prisma.customer.findMany({
      where: { tenant_id: req.tenantId },
      orderBy: { name: 'asc' }
    });

    // Pastikan pelanggan default "Retail" selalu ada untuk menampung transaksi kasir reguler/eceran
    const hasRetail = customers.some(c => (c.name || '').trim().toLowerCase() === 'retail');
    if (!hasRetail) {
      try {
        const retailCust = await prisma.customer.create({
          data: {
            tenant_id: req.tenantId,
            name: 'Retail',
            phone: '0',
            address: 'Pelanggan Umum / Eceran Kasir'
          }
        });
        customers = [retailCust, ...customers];
      } catch (e) {
        console.error('Failed to auto-create Retail customer:', e);
      }
    }

    const transactions = await prisma.transaction.findMany({
      where: { tenant_id: req.tenantId },
      include: { items: { include: { product: ITEM_PRODUCT_SELECT } } },
      orderBy: { created_at: 'desc' }
    });

    const stockTransactions = await prisma.stockTransaction.findMany({
      where: { tenant_id: req.tenantId, type: 'OUT' },
      include: { items: { include: { product: ITEM_PRODUCT_SELECT } } },
      orderBy: { date: 'desc' }
    });

    // Gabungkan order dari tabel transaksi & mutasi keluar (deduplikasi berdasarkan nomor dokumen/nota)
    const txMap = new Map();
    for (const t of transactions) {
      const docNo = t.receipt_number;
      if (!docNo) continue;
      txMap.set(docNo, {
        orderId: docNo,
        date: t.created_at,
        total: Number(t.total_amount || 0),
        paymentMethod: t.payment_method || 'TUNAI',
        cashier: t.cashier_name || t.cashier_id || 'Kasir',
        customerId: t.customer_id,
        customerName: t.customer_name,
        items: (t.items || []).map(i => ({
          productId: i.product_id,
          variantId: i.variant_id || undefined,
          variantName: i.variant_name || undefined,
          name: i.product?.name || 'Produk',
          qty: i.quantity,
          price: Number(i.price_at_time || 0),
          subtotal: Number(i.subtotal || 0)
        }))
      });
    }

    for (const st of stockTransactions) {
      const docNo = st.document_no;
      if (!docNo || txMap.has(docNo)) continue;
      txMap.set(docNo, {
        orderId: docNo,
        date: st.date,
        total: Number(st.total_value || 0),
        paymentMethod: 'TUNAI',
        cashier: st.employee_id || 'Kasir',
        customerId: st.customer_id,
        customerName: st.customer_name,
        items: (st.items || []).map(i => ({
          productId: i.product_id,
          variantId: i.variant_id || undefined,
          variantName: i.variant_name || undefined,
          name: i.product?.name || 'Produk',
          qty: i.qty,
          price: Number(i.purchase_price || 0),
          subtotal: Number(i.subtotal || 0)
        }))
      });
    }

    const allOrders = Array.from(txMap.values());

    const customersWithOrders = customers.map(c => {
      const isRetail = (c.name || '').trim().toLowerCase() === 'retail';
      const custOrders = allOrders.filter(t => {
        if (t.customerId && t.customerId === c.id) return true;
        if (t.customerName && t.customerName.trim().toLowerCase() === (c.name || '').trim().toLowerCase()) return true;
        if (isRetail && (!t.customerId || t.customerName === 'Umum (Guest)' || (t.customerName || '').trim().toLowerCase() === 'retail')) {
          return true;
        }
        return false;
      });

      return {
        ...c,
        orders: custOrders,
        totalOrder: custOrders.length,
        totalSpent: custOrders.reduce((sum, o) => sum + (o.total || 0), 0)
      };
    });

    res.json(customersWithOrders);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/customers', async (req, res) => {
  try {
    const data = req.body;
    if (!data.name || !data.name.trim()) {
      return res.status(400).json({ error: 'Nama pelanggan wajib diisi.' });
    }

    // Pastikan tenant selalu ada di database untuk mencegah foreign key violation
    await prisma.tenant.upsert({
      where: { id: req.tenantId },
      update: {},
      create: {
        id: req.tenantId,
        name: req.tenantId === 'TID-DEMO-123' ? 'VOC POS' : req.tenantId
      }
    }).catch(() => {});

    const custId = (data.id && String(data.id).trim()) ? String(data.id).trim() : ('CUST-' + Date.now().toString());

    // Cek apakah ID sudah ada
    const existing = await prisma.customer.findUnique({
      where: { id: custId }
    });

    let customer;
    if (existing) {
      customer = await prisma.customer.update({
        where: { id: custId },
        data: {
          name: data.name.trim(),
          phone: data.phone ? String(data.phone).trim() : '',
          address: data.address ? String(data.address).trim() : ''
        }
      });
    } else {
      customer = await prisma.customer.create({
        data: {
          id: custId,
          tenant_id: req.tenantId,
          name: data.name.trim(),
          phone: data.phone ? String(data.phone).trim() : '',
          address: data.address ? String(data.address).trim() : ''
        }
      });
    }

    notifyTenant(req.tenantId, 'customers');
    res.json(customer);
  } catch (err) {
    console.error("Gagal tambah customer:", err);
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/saas/customers/:id', async (req, res) => {
  try {
    const data = req.body;
    const customer = await prisma.customer.update({
      where: { id: req.params.id },
      data: {
        name: data.name !== undefined ? String(data.name).trim() : undefined,
        phone: data.phone !== undefined ? String(data.phone).trim() : undefined,
        address: data.address !== undefined ? String(data.address).trim() : undefined
      }
    });
    notifyTenant(req.tenantId, 'customers');
    res.json(customer);
  } catch (err) {
    console.error("Gagal update customer:", err);
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/saas/customers/:id', async (req, res) => {
  try {
    await prisma.customer.delete({
      where: { id: req.params.id }
    });
    notifyTenant(req.tenantId, 'customers');
    res.json({ success: true });
  } catch (err) {
    console.error("Gagal delete customer:", err);
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// ENDPOINT TRANSAKSI (KASIR)
// ==========================================
app.get('/api/saas/transactions', async (req, res) => {
  try {
    const reqLimit = Number(req.query?.limit);
    const takeOpt = Number.isFinite(reqLimit) && reqLimit > 0 ? { take: Math.floor(reqLimit) } : {};
    const transactions = await prisma.transaction.findMany({
      where: { tenant_id: req.tenantId },
      include: { 
        items: { include: { product: ITEM_PRODUCT_SELECT } },
        payments: { orderBy: { payment_date: 'asc' } },
        returns: { include: { items: { include: { product: ITEM_PRODUCT_SELECT } } }, orderBy: { created_at: 'desc' } }
      },
      orderBy: { created_at: 'desc' },
      ...takeOpt
    });

    const result = transactions.map(t => {
      const isPaid = t.payment_status === 'PAID';
      const paidAmt = (t.paid_amount == null || t.paid_amount === 0) && isPaid ? t.total_amount : Number(t.paid_amount || 0);
      return {
        ...t,
        cashier_name: t.cashier_name || t.cashier_id,
        status: t.status || 'COMPLETED',
        payment_status: t.payment_status || 'PAID',
        paid_amount: paidAmt,
        remaining_amount: Math.max(0, Number(t.total_amount) - paidAmt)
      };
    });

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/saas/transactions/:id', async (req, res) => {
  try {
    const transaction = await prisma.transaction.findFirst({
      where: { 
        OR: [{ id: req.params.id }, { receipt_number: req.params.id }],
        tenant_id: req.tenantId 
      },
      include: { 
        items: { include: { product: ITEM_PRODUCT_SELECT } },
        payments: { orderBy: { payment_date: 'asc' } },
        returns: { include: { items: { include: { product: ITEM_PRODUCT_SELECT } } }, orderBy: { created_at: 'desc' } }
      }
    });
    if (!transaction) return res.status(404).json({ error: "Not found" });
    const isPaid = transaction.payment_status === 'PAID';
    const paidAmt = (transaction.paid_amount == null || transaction.paid_amount === 0) && isPaid ? transaction.total_amount : Number(transaction.paid_amount || 0);
    res.json({
      ...transaction,
      status: transaction.status || 'COMPLETED',
      payment_status: transaction.payment_status || 'PAID',
      paid_amount: paidAmt,
      remaining_amount: Math.max(0, Number(transaction.total_amount) - paidAmt)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

const inFlightReceipts = new Set();

app.post('/api/saas/transactions', async (req, res) => {
  let receiptLockKey = null;
  try {
    const data = req.body;
    const { 
      receipt_number, 
      total_amount, 
      payment_method, 
      cashier_id, 
      cashier_name, 
      items, 
      customer_id, 
      customer_name,
      payment_status,
      paid_amount,
      due_date,
      notes
    } = data;
    
    if (!receipt_number) throw new ValidationError('Nomor struk wajib diisi.');
    if (!Array.isArray(items) || items.length === 0) throw new ValidationError('Keranjang belanja kosong.');
    if (!Number.isFinite(Number(total_amount)) || Number(total_amount) <= 0) throw new ValidationError('Total tagihan transaksi harus lebih dari Rp 0.');
    if (!payment_method) throw new ValidationError('Metode pembayaran wajib diisi.');

    // LAYER 4: Server-Side Idempotency & Anti-Double-Payment Guard
    receiptLockKey = `${req.tenantId}:${receipt_number}`;
    if (inFlightReceipts.has(receiptLockKey)) {
      return res.status(409).json({
        error: 'Transaksi ini sedang diproses di server. Tunggu sebentar.',
        duplicate: true,
      });
    }
    inFlightReceipts.add(receiptLockKey);

    const existingTx = await prisma.transaction.findFirst({
      where: { tenant_id: req.tenantId, receipt_number },
      include: { items: true },
    });
    if (existingTx) {
      return res.status(200).json({ ...existingTx, duplicate: true });
    }
    for (const it of items) {
      if (!it || !it.product_id) throw new ValidationError('Ada item tanpa produk.');
      if (!Number.isFinite(Number(it.quantity)) || Number(it.quantity) <= 0) throw new ValidationError('Jumlah item harus lebih dari 0.');
    }
    const productIds = [...new Set(items.map(it => it.product_id))];
    const dbProducts = await prisma.product.findMany({
      where: { id: { in: productIds }, tenant_id: req.tenantId },
      select: { id: true, purchase_price: true, box_purchase_price: true, box_capacity: true }
    });
    if (dbProducts.length !== productIds.length) throw new ValidationError('Ada produk di keranjang yang tidak ditemukan. Muat ulang halaman lalu coba lagi.');
    const dbProdCostMap = new Map(dbProducts.map((p) => {
      const bCap = Number(p.box_capacity) || 1;
      const bBuy = Number(p.box_purchase_price) || 0;
      const uCost = Number(p.purchase_price) || 0;
      const useBox = bCap > 1 && bBuy > 0 && (uCost <= 0 || Math.abs((bBuy / bCap) - uCost) <= 2);
      const effUnitCost = useBox ? Number((bBuy / bCap).toFixed(4)) : uCost;
      return [p.id, effUnitCost];
    }));

    // Status pembayaran (PAID, PARTIAL, UNPAID)
    const isTempo = payment_method === 'TEMPO' || payment_method === 'CICILAN';
    const effPaidAmount = paid_amount != null ? Number(paid_amount) : (isTempo ? 0 : Number(total_amount));
    let effPaymentStatus = payment_status;
    if (!effPaymentStatus) {
      if (effPaidAmount >= Number(total_amount)) effPaymentStatus = 'PAID';
      else if (effPaidAmount > 0) effPaymentStatus = 'PARTIAL';
      else effPaymentStatus = 'UNPAID';
    }

    const transaction = await prisma.$transaction(async (tx) => {
      // 1. Buat Header Transaksi
      const newTx = await tx.transaction.create({
        data: {
          tenant_id: req.tenantId,
          cashier_id: cashier_id || 'cashier-1',
          cashier_name: cashier_name || 'Unknown',
          receipt_number,
          total_amount: Number(total_amount),
          payment_method,
          customer_id: customer_id || null,
          customer_name: customer_name || null,
          status: 'COMPLETED',
          payment_status: effPaymentStatus,
          paid_amount: effPaidAmount,
          due_date: due_date ? new Date(due_date) : null,
          notes: notes || null
        }
      });

      // Jika ada uang yang sudah dibayar (tunai/DP), catat di riwayat pembayaran
      if (effPaidAmount > 0) {
        await tx.transactionPayment.create({
          data: {
            tenant_id: req.tenantId,
            transaction_id: newTx.id,
            amount: effPaidAmount,
            payment_method: payment_method || 'TUNAI',
            cashier_id: cashier_id || 'cashier-1',
            cashier_name: cashier_name || 'Kasir',
            note: effPaymentStatus === 'PAID' ? 'Pembayaran Lunas Saat Transaksi' : 'Uang Muka (DP) Transaksi'
          }
        });
      }

      // 2. Masukkan Item Transaksi & Mutasi Stok (Atomic)
      const stockMutation = await tx.stockTransaction.create({
        data: {
          tenant_id: req.tenantId,
          type: 'OUT',
          document_no: receipt_number,
          employee_id: cashier_id || 'cashier-1',
          total_value: Number(total_amount),
          note: isTempo ? 'Penjualan Tempo / Grosir' : 'Penjualan Kasir',
          customer_id: customer_id || null,
          customer_name: customer_name || null
        }
      });

      for (const item of items) {
        // Validasi varian (jika item ini varian) & ambil nama varian sebagai snapshot
        let variantId = null;
        let variantName = null;
        if (item.variant_id) {
          const variant = await tx.productVariant.findFirst({
            where: { id: item.variant_id, product_id: item.product_id, tenant_id: req.tenantId }
          });
          if (!variant) throw new Error('Varian produk tidak ditemukan: ' + (item.variant_name || item.variant_id));
          variantId = variant.id;
          variantName = variant.name;
        }

        const stockDeduct = round3(item.stock_qty || (item.quantity * (Number(item.tier_multiplier || item.tierMultiplier) || 1)));
        const snapUnitCost = item.unit_cost_at_time != null && Number(item.unit_cost_at_time) > 0
          ? Number(item.unit_cost_at_time)
          : (dbProdCostMap.get(item.product_id) || 0);
        const rawCustomNote = String(item.custom_price_note || item.customPriceNote || (Boolean(item.is_custom_price || item.isCustomPrice) ? 'Harga Khusus' : ''))
          .replace(/\s*\|?\s*\[HPP:[\d.]+\]/gi, '')
          .trim();
        const noteWithHpp = snapUnitCost > 0
          ? (rawCustomNote ? `${rawCustomNote} | [HPP:${Number(snapUnitCost.toFixed(4))}]` : `[HPP:${Number(snapUnitCost.toFixed(4))}]`)
          : (rawCustomNote || null);

        // Record di Nota (beserta Snapshot HPP Historis [HPP:xxx] agar kenaikan HPP besok tidak mengubah laba nota hari ini!)
        await tx.transactionItem.create({
          data: {
            transaction_id: newTx.id,
            product_id: item.product_id,
            quantity: round3(item.quantity),
            price_at_time: item.price,
            subtotal: item.subtotal,
            variant_id: variantId,
            variant_name: variantName || (item.tier_unit ? `[${item.tier_unit}]` : null),
            original_price: item.original_price != null ? Number(item.original_price) : (item.originalPrice != null ? Number(item.originalPrice) : item.price),
            is_custom_price: Boolean(item.is_custom_price || item.isCustomPrice),
            custom_price_note: noteWithHpp,
            tier_type: item.tier_type || item.tierType || null,
            tier_unit: item.tier_unit || item.tierUnit || null,
            tier_multiplier: optNum(item.tier_multiplier || item.tierMultiplier) || 1
          }
        });

        // Record di Mutasi
        await tx.stockTransactionItem.create({
          data: {
            stock_transaction_id: stockMutation.id,
            product_id: item.product_id,
            qty: stockDeduct,
            purchase_price: item.price,
            subtotal: item.subtotal,
            variant_id: variantId,
            variant_name: variantName || (item.tier_unit ? `[${item.tier_unit}]` : null)
          }
        });

        // Kurangi stok varian (jika ada) secara ATOMIC
        let variantStockAfter = null;
        if (variantId) {
          const uv = await tx.productVariant.update({
            where: { id: variantId },
            data: { stock: { decrement: stockDeduct } }
          });
          variantStockAfter = uv.stock;
        }

        // Kurangi stok produk (total) secara ATOMIC (Mencegah Race Condition)
        const updatedProduct = await tx.product.update({
          where: { id: item.product_id },
          data: { stock: { decrement: stockDeduct } }
        });

        // Notify if stock is depleted
        const depleted = variantId ? variantStockAfter <= 0 : updatedProduct.stock <= 0;
        if (depleted) {
          const io = getIo();
          if (io) {
            io.to(req.tenantId).emit('stock_depleted', {
              productName: variantName ? `${updatedProduct.name} - ${variantName}` : updatedProduct.name,
              stock: variantId ? variantStockAfter : updatedProduct.stock
            });
          }
        }
      }

      return newTx;
    });

    notifyTenant(req.tenantId, 'transactions');
    notifyTenant(req.tenantId, 'sales');
    notifyTenant(req.tenantId, 'products');
    notifyTenant(req.tenantId, 'stock-transactions');
    notifyTenant(req.tenantId, 'customers');

    // Explicit notification for incoming sale & stock mutation
    const io = getIo();
    if (io) {
      io.to(req.tenantId).emit('sale_completed', {
        amount: Number(total_amount),
        cashier: cashier_name || 'Unknown',
        receiptNumber: receipt_number,
        paymentMethod: payment_method,
        customerId: customer_id || null,
        customerName: customer_name || null
      });
      io.to(req.tenantId).emit('stock_mutation_updated', {
        type: 'OUT',
        documentNo: receipt_number,
        totalValue: Number(total_amount),
        note: isTempo ? 'Penjualan Tempo / Grosir' : 'Penjualan Kasir'
      });
      io.to(req.tenantId).emit('customer_orders_updated', {
        customerId: customer_id || null,
        customerName: customer_name || null,
        receiptNumber: receipt_number
      });
    }

    res.json(transaction);
  } catch (err) {
    sendError(res, err);
  } finally {
    if (receiptLockKey) inFlightReceipts.delete(receiptLockKey);
  }
});

// ==========================================
// EDIT TRANSAKSI / INVOICE SELESAI
// Mengoreksi data transaksi, customer, metode bayar, & item dengan penyesuaian stok otomatis
// ==========================================
app.put('/api/saas/transactions/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const { 
      customer_id, 
      customer_name, 
      payment_method, 
      payment_status, 
      paid_amount, 
      due_date, 
      notes, 
      items 
    } = req.body;

    const existingTx = await prisma.transaction.findFirst({
      where: { 
        OR: [{ id }, { receipt_number: id }],
        tenant_id: req.tenantId 
      },
      include: { items: true, payments: true }
    });

    if (!existingTx) return res.status(404).json({ error: 'Transaksi tidak ditemukan.' });
    if (existingTx.status === 'VOID') return res.status(400).json({ error: 'Transaksi yang sudah VOID tidak dapat diedit.' });

    const updatedTx = await prisma.$transaction(async (tx) => {
      let newTotalAmount = existingTx.total_amount;

      // Jika items dikirim untuk diupdate
      if (Array.isArray(items) && items.length > 0) {
        // Map item lama berdasarkan product_id + variant_id (memperhitungkan kemasan bertingkat / tier_multiplier)
        const oldItemsMap = new Map();
        for (const it of existingTx.items) {
          const key = `${it.product_id}_${it.variant_id || 'none'}`;
          const multiplier = Number(it.tier_multiplier) || 1;
          oldItemsMap.set(key, (oldItemsMap.get(key) || 0) + (Number(it.quantity) * multiplier));
        }

        // Map item baru (memperhitungkan kemasan bertingkat / tier_multiplier)
        const newItemsMap = new Map();
        let calcTotal = 0;
        for (const it of items) {
          const key = `${it.product_id || it.productId}_${it.variant_id || it.variantId || 'none'}`;
          const qty = round3(it.quantity || it.qty || 1);
          const multiplier = Number(it.tier_multiplier || it.tierMultiplier) || 1;
          newItemsMap.set(key, (newItemsMap.get(key) || 0) + (qty * multiplier));
          const price = Number(it.price || it.price_at_time || 0);
          calcTotal += (price * qty);
        }
        newTotalAmount = calcTotal;

        // Hitung selisih stok untuk setiap produk/varian
        const allKeys = new Set([...oldItemsMap.keys(), ...newItemsMap.keys()]);
        for (const key of allKeys) {
          const [productId, variantIdStr] = key.split('_');
          const variantId = variantIdStr === 'none' ? null : variantIdStr;
          const oldQty = oldItemsMap.get(key) || 0;
          const newQty = newItemsMap.get(key) || 0;
          const diff = newQty - oldQty; // jika > 0 maka stok berkurang, jika < 0 maka stok bertambah

          if (diff !== 0) {
            if (variantId) {
              await tx.productVariant.update({
                where: { id: variantId },
                data: { stock: { decrement: round3(diff) } }
              });
            }
            await tx.product.update({
              where: { id: productId },
              data: { stock: { decrement: round3(diff) } }
            });
          }
        }

        // Catat mutasi penyesuaian stok koreksi invoice
        const adj = await tx.stockTransaction.create({
          data: {
            tenant_id: req.tenantId,
            type: 'ADJUSTMENT',
            document_no: existingTx.receipt_number,
            employee_id: existingTx.cashier_id,
            total_value: newTotalAmount,
            note: `Koreksi / Edit Invoice ${existingTx.receipt_number}`,
            customer_id: customer_id !== undefined ? customer_id : existingTx.customer_id,
            customer_name: customer_name !== undefined ? customer_name : existingTx.customer_name
          }
        });

        // Pertahankan snapshot [HPP:xxx] lama saat Edit Invoice bila item sudah ada sebelumnya
        const oldHppByProd = new Map();
        for (const oldIt of existingTx.items) {
          const m = String(oldIt.custom_price_note || '').match(/\[HPP:([\d.]+)\]/i);
          if (m) oldHppByProd.set(oldIt.product_id, Number(m[1]));
        }

        // Hapus item lama dan masukkan item baru
        await tx.transactionItem.deleteMany({ where: { transaction_id: existingTx.id } });
        for (const item of items) {
          const pId = item.product_id || item.productId;
          const vId = item.variant_id || item.variantId || null;
          const vName = item.variant_name || item.variantName || null;
          const qty = round3(item.quantity || item.qty);
          const price = Number(itOrPrice(item));
          function itOrPrice(x) { return x.price ?? x.price_at_time ?? 0; }
          const subtotal = Number(item.subtotal || price * qty);
          const origPrice = item.original_price != null ? Number(item.original_price) : (item.originalPrice != null ? Number(item.originalPrice) : price);
          const isSpecial = Boolean(item.is_custom_price || item.isCustomPrice);
          const cleanNote = String(item.custom_price_note || item.customPriceNote || (isSpecial ? 'Harga Khusus' : ''))
            .replace(/\s*\|?\s*\[HPP:[\d.]+\]/gi, '')
            .trim();
          let hppSnap = item.unitCostAtTime != null && Number(item.unitCostAtTime) > 0
            ? Number(item.unitCostAtTime)
            : (oldHppByProd.get(pId) || 0);
          if (!hppSnap) {
            const pRow = await tx.product.findUnique({ where: { id: pId }, select: { purchase_price: true } });
            hppSnap = Number(pRow?.purchase_price) || 0;
          }
          const note = hppSnap > 0
            ? (cleanNote ? `${cleanNote} | [HPP:${Number(hppSnap.toFixed(4))}]` : `[HPP:${Number(hppSnap.toFixed(4))}]`)
            : (cleanNote || null);

          await tx.transactionItem.create({
            data: {
              transaction_id: existingTx.id,
              product_id: pId,
              quantity: qty,
              price_at_time: price,
              subtotal,
              variant_id: vId,
              variant_name: vName,
              original_price: origPrice,
              is_custom_price: isSpecial,
              custom_price_note: note,
              tier_type: item.tier_type || item.tierType || null,
              tier_unit: item.tier_unit || item.tierUnit || null,
              tier_multiplier: optNum(item.tier_multiplier || item.tierMultiplier) || 1
            }
          });

          await tx.stockTransactionItem.create({
            data: {
              stock_transaction_id: adj.id,
              product_id: pId,
              qty: qty,
              purchase_price: price,
              subtotal,
              variant_id: vId,
              variant_name: vName
            }
          });
        }
      }

      // Update Header Transaksi
      let finalPaid = paid_amount !== undefined ? Number(paid_amount) : existingTx.paid_amount;
      let finalStatus = payment_status || existingTx.payment_status;
      if (finalStatus === 'PAID') {
        finalPaid = newTotalAmount;
      } else if (finalPaid >= newTotalAmount) {
        finalStatus = 'PAID';
      }

      const txUpdated = await tx.transaction.update({
        where: { id: existingTx.id },
        data: {
          customer_id: customer_id !== undefined ? customer_id : existingTx.customer_id,
          customer_name: customer_name !== undefined ? customer_name : existingTx.customer_name,
          payment_method: payment_method || existingTx.payment_method,
          payment_status: finalStatus,
          paid_amount: finalPaid,
          due_date: due_date !== undefined ? (due_date ? new Date(due_date) : null) : existingTx.due_date,
          notes: notes !== undefined ? notes : existingTx.notes,
          total_amount: newTotalAmount
        },
        include: {
          items: { include: { product: ITEM_PRODUCT_SELECT } },
          payments: { orderBy: { payment_date: 'asc' } },
          returns: { include: { items: { include: { product: ITEM_PRODUCT_SELECT } } } }
        }
      });

      return txUpdated;
    });

    notifyTenant(req.tenantId, 'transactions');
    notifyTenant(req.tenantId, 'sales');
    notifyTenant(req.tenantId, 'products');
    notifyTenant(req.tenantId, 'stock-transactions');
    notifyTenant(req.tenantId, 'customers');

    res.json(updatedTx);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Koreksi Snapshot HPP Historis pada Item Nota Lama (tanpa mengubah HPP Master Stok hari ini)
app.patch('/api/saas/transactions/:id/item-hpp', async (req, res) => {
  try {
    const { product_id, item_id, unit_cost_at_time } = req.body || {};
    const newUnitCost = Number(unit_cost_at_time);
    if (!Number.isFinite(newUnitCost) || newUnitCost < 0) {
      return res.status(400).json({ error: 'Nilai HPP historis tidak valid.' });
    }

    const txRow = await prisma.transaction.findFirst({
      where: {
        OR: [{ id: req.params.id }, { receipt_number: req.params.id }],
        tenant_id: req.tenantId,
      },
      include: { items: true },
    });
    if (!txRow) return res.status(404).json({ error: 'Nota transaksi tidak ditemukan.' });

    const matchedItems = txRow.items.filter((it) =>
      (item_id && it.id === item_id) || (!item_id && product_id && it.product_id === product_id)
    );
    if (matchedItems.length === 0) {
      return res.status(404).json({ error: 'Item produk pada nota ini tidak ditemukan.' });
    }

    await prisma.$transaction(
      matchedItems.map((it) => {
        const cleanNote = String(it.custom_price_note || '')
          .replace(/\s*\|?\s*\[HPP:[\d.]+\]/gi, '')
          .replace(/^\|\s*|\s*\|$/g, '')
          .trim();
        const nextNote = newUnitCost > 0
          ? (cleanNote ? `${cleanNote} | [HPP:${Number(newUnitCost.toFixed(4))}]` : `[HPP:${Number(newUnitCost.toFixed(4))}]`)
          : (cleanNote || null);
        return prisma.transactionItem.update({
          where: { id: it.id },
          data: { custom_price_note: nextNote },
        });
      })
    );

    notifyTenant(req.tenantId, 'transactions');
    notifyTenant(req.tenantId, 'sales');
    res.json({ ok: true, updatedCount: matchedItems.length, unitCostAtTime: newUnitCost });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// CATAT PEMBAYARAN CICILAN / PELUNASAN (GROSIR / TEMPO)
// ==========================================
app.post('/api/saas/transactions/:id/payments', async (req, res) => {
  try {
    const { id } = req.params;
    const { amount, payment_method, cashier_id, cashier_name, note } = req.body;
    const payAmt = Number(amount);
    if (!Number.isFinite(payAmt) || payAmt <= 0) {
      throw new ValidationError('Nominal pembayaran cicilan harus lebih dari 0.');
    }

    const txRecord = await prisma.transaction.findFirst({
      where: {
        OR: [{ id }, { receipt_number: id }],
        tenant_id: req.tenantId
      }
    });
    if (!txRecord) return res.status(404).json({ error: 'Transaksi tidak ditemukan.' });

    const result = await prisma.$transaction(async (tx) => {
      const payment = await tx.transactionPayment.create({
        data: {
          tenant_id: req.tenantId,
          transaction_id: txRecord.id,
          amount: payAmt,
          payment_method: payment_method || 'TUNAI',
          cashier_id: cashier_id || 'cashier-1',
          cashier_name: cashier_name || 'Kasir',
          note: note || 'Pembayaran Cicilan'
        }
      });

      const newPaidAmount = round3(Number(txRecord.paid_amount || 0) + payAmt);
      const isLunas = newPaidAmount >= txRecord.total_amount;
      const newStatus = isLunas ? 'PAID' : 'PARTIAL';

      const updated = await tx.transaction.update({
        where: { id: txRecord.id },
        data: {
          paid_amount: newPaidAmount,
          payment_status: newStatus
        },
        include: {
          items: { include: { product: ITEM_PRODUCT_SELECT } },
          payments: { orderBy: { payment_date: 'asc' } },
          returns: { include: { items: { include: { product: ITEM_PRODUCT_SELECT } } } }
        }
      });

      return { payment, transaction: updated };
    });

    notifyTenant(req.tenantId, 'transactions');
    notifyTenant(req.tenantId, 'sales');
    notifyTenant(req.tenantId, 'customers');

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// RETUR PENJUALAN / PENGEMBALIAN BARANG
// Mengembalikan stok fisik ke master produk & mencatat refund kas / potong piutang
// ==========================================
app.post('/api/saas/transactions/:id/returns', async (req, res) => {
  try {
    const { id } = req.params;
    const { items, refund_method, reason, employee_id, employee_name } = req.body;
    if (!Array.isArray(items) || items.length === 0) {
      throw new ValidationError('Pilih minimal 1 item yang akan diretur.');
    }

    const txRecord = await prisma.transaction.findFirst({
      where: {
        OR: [{ id }, { receipt_number: id }],
        tenant_id: req.tenantId
      },
      include: { items: true }
    });
    if (!txRecord) return res.status(404).json({ error: 'Transaksi tidak ditemukan.' });

    const returnNumber = 'RET-' + Date.now();

    const returnResult = await prisma.$transaction(async (tx) => {
      let totalRefund = 0;
      for (const it of items) {
        const qty = round3(it.quantity || it.qty || 1);
        const price = Number(it.refund_price || it.price || 0);
        totalRefund += (qty * price);
      }

      // Buat Master Retur
      const salesReturn = await tx.salesReturn.create({
        data: {
          tenant_id: req.tenantId,
          transaction_id: txRecord.id,
          return_number: returnNumber,
          total_refund: totalRefund,
          refund_method: refund_method || 'CASH',
          reason: reason || 'Retur Barang',
          employee_id: employee_id || 'cashier-1',
          employee_name: employee_name || 'Kasir'
        }
      });

      // Proses per item retur
      for (const it of items) {
        const pId = it.product_id || it.productId;
        const vId = it.variant_id || it.variantId || null;
        const vName = it.variant_name || it.variantName || null;
        const qty = round3(it.quantity || it.qty || 1);
        const price = Number(it.refund_price || it.price || 0);
        const returnToStock = it.return_to_stock !== false;

        await tx.salesReturnItem.create({
          data: {
            sales_return_id: salesReturn.id,
            product_id: pId,
            variant_id: vId,
            variant_name: vName,
            quantity: qty,
            refund_price: price,
            subtotal: qty * price,
            return_to_stock: returnToStock
          }
        });

        // Kembalikan ke stok jika kondisi layak jual (return_to_stock = true)
        if (returnToStock) {
          const multiplier = Number(it.tier_multiplier || it.tierMultiplier) || 1;
          const stockReturn = round3(qty * multiplier);

          if (vId) {
            await tx.productVariant.update({
              where: { id: vId },
              data: { stock: { increment: stockReturn } }
            });
          }
          await tx.product.update({
            where: { id: pId },
            data: { stock: { increment: stockReturn } }
          });

          // Catat mutasi stok IN
          const st = await tx.stockTransaction.create({
            data: {
              tenant_id: req.tenantId,
              type: 'IN',
              document_no: returnNumber,
              employee_id: employee_id || 'cashier-1',
              total_value: qty * price,
              note: `Retur Penjualan Nota ${txRecord.receipt_number}: ${reason || 'Barang Kembali ke Stok'}`,
              customer_id: txRecord.customer_id,
              customer_name: txRecord.customer_name
            }
          });

          await tx.stockTransactionItem.create({
            data: {
              stock_transaction_id: st.id,
              product_id: pId,
              qty: stockReturn,
              purchase_price: price,
              subtotal: qty * price,
              variant_id: vId,
              variant_name: vName
            }
          });
        }
      }

      // Jika potong piutang (untuk penjualan tempo / belum lunas)
      let updatedTx = txRecord;
      if (refund_method === 'POTONG_PIUTANG') {
        const newTotal = Math.max(0, round3(txRecord.total_amount - totalRefund));
        const newStatus = (txRecord.paid_amount >= newTotal) ? 'PAID' : txRecord.payment_status;
        updatedTx = await tx.transaction.update({
          where: { id: txRecord.id },
          data: {
            total_amount: newTotal,
            payment_status: newStatus
          },
          include: {
            items: { include: { product: true } },
            payments: { orderBy: { payment_date: 'asc' } },
            returns: { include: { items: { include: { product: true } } } }
          }
        });
      } else {
        updatedTx = await tx.transaction.findUnique({
          where: { id: txRecord.id },
          include: {
            items: { include: { product: true } },
            payments: { orderBy: { payment_date: 'asc' } },
            returns: { include: { items: { include: { product: true } } } }
          }
        });
      }

      return { returnRecord: salesReturn, transaction: updatedTx };
    });

    notifyTenant(req.tenantId, 'transactions');
    notifyTenant(req.tenantId, 'sales');
    notifyTenant(req.tenantId, 'products');
    notifyTenant(req.tenantId, 'stock-transactions');
    notifyTenant(req.tenantId, 'customers');

    res.json(returnResult);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// BATALKAN / VOID TRANSAKSI
// ==========================================
app.post('/api/saas/transactions/:id/void', async (req, res) => {
  try {
    const { id } = req.params;
    const { reason, employee_id, employee_name } = req.body;

    const txRecord = await prisma.transaction.findFirst({
      where: {
        OR: [{ id }, { receipt_number: id }],
        tenant_id: req.tenantId
      },
      include: { items: true }
    });
    if (!txRecord) return res.status(404).json({ error: 'Transaksi tidak ditemukan.' });
    if (txRecord.status === 'VOID') return res.status(400).json({ error: 'Transaksi ini sudah dibatalkan sebelumnya.' });

    const result = await prisma.$transaction(async (tx) => {
      // Kembalikan semua stok barang (memperhitungkan tier_multiplier jika Dus/Menengah)
      for (const it of txRecord.items) {
        const stockRestore = round3(Number(it.quantity) * (Number(it.tier_multiplier) || 1));
        if (it.variant_id) {
          await tx.productVariant.update({
            where: { id: it.variant_id },
            data: { stock: { increment: stockRestore } }
          });
        }
        await tx.product.update({
          where: { id: it.product_id },
          data: { stock: { increment: stockRestore } }
        });
      }

      // Catat mutasi IN (Batal Penjualan)
      const st = await tx.stockTransaction.create({
        data: {
          tenant_id: req.tenantId,
          type: 'IN',
          document_no: 'VOID-' + txRecord.receipt_number,
          employee_id: employee_id || 'cashier-1',
          total_value: txRecord.total_amount,
          note: `Pembatalan (VOID) Transaksi ${txRecord.receipt_number}: ${reason || 'Salah Input Kasir'}`,
          customer_id: txRecord.customer_id,
          customer_name: txRecord.customer_name
        }
      });

      for (const it of txRecord.items) {
        const stockRestore = round3(Number(it.quantity) * (Number(it.tier_multiplier) || 1));
        await tx.stockTransactionItem.create({
          data: {
            stock_transaction_id: st.id,
            product_id: it.product_id,
            qty: stockRestore,
            purchase_price: it.price_at_time,
            subtotal: it.subtotal,
            variant_id: it.variant_id,
            variant_name: it.variant_name
          }
        });
      }

      const updated = await tx.transaction.update({
        where: { id: txRecord.id },
        data: {
          status: 'VOID',
          notes: (txRecord.notes ? txRecord.notes + ' | ' : '') + `DIBATALKAN (VOID): ${reason || 'Salah input kasir'}`
        },
        include: {
          items: { include: { product: true } },
          payments: true,
          returns: true
        }
      });

      return updated;
    });

    notifyTenant(req.tenantId, 'transactions');
    notifyTenant(req.tenantId, 'sales');
    notifyTenant(req.tenantId, 'products');
    notifyTenant(req.tenantId, 'stock-transactions');
    notifyTenant(req.tenantId, 'customers');

    res.json(result);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// ENDPOINT STOCK TRANSACTIONS
// ==========================================
app.get('/api/saas/stock-transactions', async (req, res) => {
  try {
    const reqLimit = Number(req.query?.limit);
    const takeOpt = Number.isFinite(reqLimit) && reqLimit > 0 ? { take: Math.floor(reqLimit) } : {};
    const txs = await prisma.stockTransaction.findMany({
      where: { tenant_id: req.tenantId },
      include: { items: { include: { product: ITEM_PRODUCT_SELECT } } },
      orderBy: { date: 'desc' },
      ...takeOpt
    });
    res.json(txs);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

class ValidationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}
const sendError = (res, err) => {
  if (!(err instanceof ValidationError)) console.error('[API]', err);
  res.status(err.status || 500).json({ error: err.message });
};
const STOCK_TYPES = ['IN', 'OUT', 'ADJUSTMENT'];

app.post('/api/saas/stock-transactions', async (req, res) => {
  try {
    const data = req.body || {};
    const type = String(data.type || '').toUpperCase();
    if (!STOCK_TYPES.includes(type)) throw new ValidationError('Tipe transaksi tidak valid (IN / OUT / ADJUSTMENT).');

    const documentNo = String(data.documentNo || '').trim();
    if (!documentNo) throw new ValidationError('Nomor dokumen wajib diisi.');

    const items = Array.isArray(data.items) ? data.items : [];
    if (items.length === 0) throw new ValidationError('Minimal 1 barang harus diisi.');

    const supplierId = data.supplierId || null;
    const note = data.note || null;
    const onCredit = data.onCredit !== false; // default: pembelian dari supplier = hutang
    const skipStockUpdate = Boolean(data.skipStockUpdate); // true bila stok sudah diperbarui lewat updateProduct/addProduct sebelumnya (hanya catat log mutasi)

    const transaction = await prisma.$transaction(async (tx) => {
      // --- Validasi header ---
      if (supplierId) {
        const supp = await tx.supplier.findFirst({ where: { id: supplierId, tenant_id: req.tenantId } });
        if (!supp) throw new ValidationError('Supplier tidak ditemukan.');
        if (type === 'IN') {
          const dup = await tx.stockTransaction.findFirst({
            where: { tenant_id: req.tenantId, type: 'IN', supplier_id: { not: null }, document_no: documentNo }
          });
          if (dup) throw new ValidationError(`No. Faktur "${documentNo}" sudah pernah dipakai. Gunakan nomor lain.`);
        }
      }

      // --- Validasi & normalisasi setiap baris ---
      const seen = new Set();
      const productCache = new Map();
      const lines = [];
      for (let i = 0; i < items.length; i++) {
        const item = items[i] || {};
        const label = `Baris ${i + 1}`;
        if (!item.productId) throw new ValidationError(`${label}: produk belum dipilih.`);

        let product = productCache.get(item.productId);
        if (!product) {
          product = await tx.product.findFirst({
            where: { id: item.productId, tenant_id: req.tenantId, deleted_at: null },
            include: { variants: true }
          });
          if (!product) {
            product = await tx.product.findFirst({
              where: { id: item.productId, deleted_at: null },
              include: { variants: true }
            });
          }
          if (product) productCache.set(item.productId, product);
        }
        if (!product) throw new ValidationError(`${label}: produk tidak ditemukan / sudah dihapus.`);

        const qty = round3(item.qty);
        if (!Number.isFinite(qty) || qty === 0) throw new ValidationError(`${label} (${product.name}): jumlah harus diisi.`);
        if (type !== 'ADJUSTMENT' && qty < 0) throw new ValidationError(`${label} (${product.name}): jumlah tidak boleh negatif.`);

        const price = Number(item.purchasePrice || 0);
        if (!Number.isFinite(price) || price < 0) throw new ValidationError(`${label} (${product.name}): harga beli tidak valid.`);
        if (type === 'IN' && supplierId && price <= 0) throw new ValidationError(`${label} (${product.name}): harga beli wajib lebih dari 0 untuk faktur pembelian supplier.`);

        // --- Varian ---
        const hasVariants = product.variants.length > 0;
        const newVariantName = String(item.newVariantName || '').trim();
        let variant = null;
        let createVariantName = null;

        if (item.variantId) {
          variant = product.variants.find(v => v.id === item.variantId);
          if (!variant) throw new ValidationError(`${label} (${product.name}): varian tidak ditemukan.`);
        } else if (newVariantName) {
          if (type !== 'IN') throw new ValidationError(`${label} (${product.name}): varian baru hanya bisa dibuat saat barang masuk.`);
          // Nama sama dengan varian yang sudah ada -> pakai varian itu (tidak duplikat)
          variant = product.variants.find(v => v.name.trim().toLowerCase() === newVariantName.toLowerCase()) || null;
          if (!variant) {
            if (!hasVariants && product.stock > 0) {
              throw new ValidationError(`${label} (${product.name}): produk ini belum punya varian tetapi masih ada stok ${product.stock}. Atur varian terlebih dahulu di Manajemen Stok agar stok awal tidak hilang.`);
            }
            createVariantName = newVariantName;
          }
        } else if (hasVariants) {
          throw new ValidationError(`${label} (${product.name}): pilih varian (produk ini memiliki ${product.variants.length} varian).`);
        }

        const key = `${product.id}::${variant ? variant.id : createVariantName ? 'new:' + createVariantName.toLowerCase() : ''}`;
        if (seen.has(key)) throw new ValidationError(`${label} (${product.name}${variant ? ' - ' + variant.name : createVariantName ? ' - ' + createVariantName : ''}): barang sama muncul dua kali. Gabungkan jumlahnya.`);
        seen.add(key);

        let stockChange = qty;
        if (type === 'OUT') stockChange = -Math.abs(qty);
        else if (type === 'IN') stockChange = Math.abs(qty);

        if (type === 'OUT') {
          const available = variant ? variant.stock : product.stock;
          if (available < Math.abs(qty)) throw new ValidationError(`${label} (${product.name}): stok tidak cukup (tersedia ${available}).`);
        }

        lines.push({ item, product, variant, createVariantName, qty, price, stockChange });
      }

      // --- Header (total dihitung ulang di server) ---
      const totalValue = type === 'IN'
        ? lines.reduce((s, l) => s + Math.round(Math.abs(l.qty) * l.price), 0)
        : Number(data.totalValue || 0);

      const newTx = await tx.stockTransaction.create({
        data: {
          tenant_id: req.tenantId,
          type,
          ...(data.date && !isNaN(new Date(data.date).getTime()) ? { date: new Date(data.date) } : {}),
          document_no: documentNo,
          supplier_id: supplierId,
          employee_id: data.employeeId || 'cashier-1',
          total_value: totalValue,
          note,
          customer_id: data.customerId || null,
          customer_name: data.customerName || null,
          on_credit: onCredit
        }
      });

      // --- Eksekusi baris ---
      for (const l of lines) {
        let variantId = l.variant ? l.variant.id : null;
        let variantName = l.variant ? l.variant.name : null;

        if (l.createVariantName) {
          const created = await tx.productVariant.create({
            data: {
              tenant_id: req.tenantId,
              product_id: l.product.id,
              name: l.createVariantName,
              stock: 0,
              purchase_price: optNum(l.price),
              selling_price: optNum(l.item.sellingPrice)
            }
          });
          variantId = created.id;
          variantName = created.name;
        }

        await tx.stockTransactionItem.create({
          data: {
            stock_transaction_id: newTx.id,
            product_id: l.product.id,
            qty: l.qty,
            batch_no: l.item.batchNo || null,
            expiry_date: l.item.expiryDate || null,
            purchase_price: l.price,
            subtotal: Math.round(Math.abs(l.qty) * l.price),
            variant_id: variantId,
            variant_name: variantName
          }
        });

        if (!skipStockUpdate) {
          if (variantId) {
            await tx.productVariant.update({
              where: { id: variantId },
              data: { stock: { increment: l.stockChange } }
            });
          }

          const productUpdate = { stock: { increment: l.stockChange } };
          // Barang masuk dari pembelian -> HPP produk dihitung rata-rata tertimbang (weighted average)
          if (type === 'IN' && l.price > 0) {
            const oldQty = Math.max(0, l.product.stock);
            const newQty = oldQty + Math.abs(l.qty);
            const rawAvg = ((oldQty * (l.product.purchase_price || 0)) + (Math.abs(l.qty) * l.price)) / newQty;
            productUpdate.purchase_price = newQty > 0 ? Number(rawAvg.toFixed(4)) : l.price;
            const bCap = Number(l.product.box_capacity) || 1;
            if (bCap > 1 && Number(l.product.box_purchase_price) > 0) {
              productUpdate.box_purchase_price = Math.round(productUpdate.purchase_price * bCap);
            }
            // Jika user menyesuaikan Harga Jual Ecer baru langsung dari form PO saat modal naik
            if (Number(l.item.sellingPrice) > 0 && Number(l.item.sellingPrice) !== Number(l.product.selling_price)) {
              productUpdate.selling_price = Math.round(Number(l.item.sellingPrice));
            }
            // Produk dengan beberapa baris varian: stok awal baris berikutnya harus ikut yang terbaru
            l.product.stock = newQty;
            l.product.purchase_price = productUpdate.purchase_price;
          }
          await tx.product.update({
            where: { id: l.product.id },
            data: productUpdate
          });
        }
      }

      // --- Hutang supplier (satu transaksi DB dengan stok: gagal = rollback semua) ---
      if (type === 'IN' && supplierId && onCredit && totalValue > 0) {
        await tx.supplier.updateMany({
          where: { id: supplierId, tenant_id: req.tenantId },
          data: { payable: { increment: totalValue } }
        });
      }

      return tx.stockTransaction.findUnique({
        where: { id: newTx.id },
        include: { items: true }
      });
    });

    notifyTenant(req.tenantId, 'stock-transactions');
    notifyTenant(req.tenantId, 'transactions');
    notifyTenant(req.tenantId, 'products'); // Because stock changed
    if (type === 'IN' && supplierId) notifyTenant(req.tenantId, 'suppliers');
    const io = getIo();
    if (io) {
      io.to(req.tenantId).emit('stock_mutation_updated', {
        type,
        documentNo,
        totalValue: transaction.total_value,
        note
      });
    }
    res.json(transaction);
  } catch (err) {
    sendError(res, err);
  }
});

// Ubah / pindahkan supplier pada faktur pembelian (satu atau banyak). Hutang ikut berpindah otomatis.
app.patch('/api/saas/stock-transactions/supplier', async (req, res) => {
  try {
    const body = req.body || {};
    const list = Array.isArray(body.ids) ? [...new Set(body.ids.filter(Boolean))] : [];
    if (list.length === 0) throw new ValidationError('Pilih minimal 1 faktur.');
    const newSupplierId = body.supplierId || null;
    const onCredit = body.onCredit !== false;

    await prisma.$transaction(async (tx) => {
      if (newSupplierId) {
        const target = await tx.supplier.findFirst({ where: { id: newSupplierId, tenant_id: req.tenantId } });
        if (!target) throw new ValidationError('Supplier tujuan tidak ditemukan.');
      }
      const txs = await tx.stockTransaction.findMany({ where: { id: { in: list }, tenant_id: req.tenantId } });
      if (txs.length !== list.length) throw new ValidationError('Sebagian faktur tidak ditemukan.', 404);

      for (const t of txs) {
        if (t.type !== 'IN') throw new ValidationError(`Faktur ${t.document_no} bukan pembelian / barang masuk.`);
        const total = Number(t.total_value) || 0;

        // 1) Tarik hutang dari supplier lama (jika faktur ini dulu tercatat hutang)
        if (t.supplier_id && t.on_credit && total > 0) {
          const old = await tx.supplier.findFirst({ where: { id: t.supplier_id, tenant_id: req.tenantId } });
          if (old) {
            await tx.supplier.update({ where: { id: old.id }, data: { payable: Math.max(0, old.payable - total) } });
          }
        }
        // 2) Bebankan ke supplier baru (jika dicatat hutang)
        if (newSupplierId && onCredit && total > 0) {
          await tx.supplier.update({ where: { id: newSupplierId }, data: { payable: { increment: total } } });
        }
        await tx.stockTransaction.update({
          where: { id: t.id },
          data: { supplier_id: newSupplierId, on_credit: newSupplierId ? onCredit : false }
        });
      }
    });

    notifyTenant(req.tenantId, 'stock-transactions');
    notifyTenant(req.tenantId, 'suppliers');
    res.json({ success: true, count: list.length });
  } catch (err) {
    sendError(res, err);
  }
});

// Batalkan faktur pembelian (IN): stok & hutang dikembalikan. Mutasi lain (penjualan/koreksi) tidak boleh dihapus.
app.delete('/api/saas/stock-transactions/:id', async (req, res) => {
  try {
    const transactionId = req.params.id;

    const result = await prisma.$transaction(async (tx) => {
      const stockTx = await tx.stockTransaction.findFirst({
        where: { id: transactionId, tenant_id: req.tenantId },
        include: { items: true }
      });
      if (!stockTx) throw new ValidationError('Transaksi tidak ditemukan.', 404);
      if (stockTx.type !== 'IN') {
        throw new ValidationError('Hanya faktur pembelian / barang masuk yang dapat dibatalkan.');
      }

      // Validasi: stok saat ini harus cukup untuk ditarik kembali (jangan sampai stok minus)
      for (const item of stockTx.items) {
        const qty = Math.abs(round3(item.qty));
        const product = await tx.product.findFirst({ where: { id: item.product_id, tenant_id: req.tenantId } });
        if (!product) continue;
        const variant = item.variant_id ? await tx.productVariant.findUnique({ where: { id: item.variant_id } }) : null;
        const available = variant ? variant.stock : product.stock;
        if (available < qty) {
          const nm = variant ? `${product.name} - ${variant.name}` : product.name;
          throw new ValidationError(`Tidak bisa dibatalkan: stok "${nm}" tinggal ${available}, sedangkan faktur ini memasukkan ${qty}. Sebagian barang sudah terjual/terpakai.`);
        }
      }

      for (const item of stockTx.items) {
        const dec = Math.abs(round3(item.qty));
        if (item.variant_id) {
          const v = await tx.productVariant.findUnique({ where: { id: item.variant_id } });
          if (v) {
            await tx.productVariant.update({ where: { id: v.id }, data: { stock: { decrement: dec } } });
          }
        }
        await tx.product.update({
          where: { id: item.product_id },
          data: { stock: { decrement: dec } }
        });
      }

      // Hutang dikembalikan (tidak boleh minus) hanya jika faktur ini memang menambah hutang
      if (stockTx.on_credit && stockTx.total_value > 0) {
        const supp = await tx.supplier.findFirst({ where: { id: stockTx.supplier_id, tenant_id: req.tenantId } });
        if (supp) {
          await tx.supplier.update({
            where: { id: supp.id },
            data: { payable: Math.max(0, supp.payable - Number(stockTx.total_value)) }
          });
        }
      }

      await tx.stockTransactionItem.deleteMany({ where: { stock_transaction_id: transactionId } });
      await tx.stockTransaction.delete({ where: { id: transactionId } });
      return stockTx;
    });

    notifyTenant(req.tenantId, 'stock-transactions');
    notifyTenant(req.tenantId, 'transactions');
    notifyTenant(req.tenantId, 'products');
    notifyTenant(req.tenantId, 'suppliers');

    res.json({ success: true, message: 'Faktur pembelian dibatalkan, stok dan hutang telah dikembalikan.' });
  } catch (err) {
    sendError(res, err);
  }
});

// ==========================================
// ENDPOINT SUPPLIER
// ==========================================
app.get('/api/saas/suppliers', async (req, res) => {
  try {
    const suppliers = await prisma.supplier.findMany({
      where: { tenant_id: req.tenantId }
    });
    res.json(suppliers);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/suppliers', async (req, res) => {
  try {
    const data = req.body || {};
    const name = String(data.name || '').trim();
    if (!name) throw new ValidationError('Nama supplier wajib diisi.');
    const payable = Number(data.payable || 0);
    const term = Number(data.paymentTermDays || 0);
    if (!Number.isFinite(payable) || payable < 0) throw new ValidationError('Hutang awal tidak valid.');
    if (!Number.isFinite(term) || term < 0) throw new ValidationError('Tempo pembayaran tidak valid.');
    const dup = await prisma.supplier.findFirst({
      where: { tenant_id: req.tenantId, name: { equals: name, mode: 'insensitive' } }
    });
    if (dup) throw new ValidationError(`Supplier "${name}" sudah terdaftar.`);
    const supplier = await prisma.supplier.create({
      data: {
        tenant_id: req.tenantId,
        name,
        contact: data.contact,
        phone: data.phone,
        payment_term_days: term,
        payable
      }
    });
    notifyTenant(req.tenantId, 'suppliers');
    res.json(supplier);
  } catch (err) {
    sendError(res, err);
  }
});

app.put('/api/saas/suppliers/:id', async (req, res) => {
  try {
    const data = req.body || {};
    const existing = await prisma.supplier.findFirst({ where: { id: req.params.id, tenant_id: req.tenantId } });
    if (!existing) throw new ValidationError('Supplier tidak ditemukan.', 404);

    const updateData = {};
    if (data.name !== undefined) {
      const name = String(data.name).trim();
      if (!name) throw new ValidationError('Nama supplier wajib diisi.');
      updateData.name = name;
    }
    if (data.contact !== undefined) updateData.contact = data.contact;
    if (data.phone !== undefined) updateData.phone = data.phone;
    if (data.paymentTermDays !== undefined) {
      const term = Number(data.paymentTermDays);
      if (!Number.isFinite(term) || term < 0) throw new ValidationError('Tempo pembayaran tidak valid.');
      updateData.payment_term_days = term;
    }
    if (data.payable !== undefined) {
      const payable = Number(data.payable);
      if (!Number.isFinite(payable) || payable < 0) throw new ValidationError('Hutang tidak valid.');
      updateData.payable = payable;
    }

    const supplier = await prisma.supplier.update({
      where: { id: existing.id },
      data: updateData
    });
    notifyTenant(req.tenantId, 'suppliers');
    res.json(supplier);
  } catch (err) {
    sendError(res, err);
  }
});

app.delete('/api/saas/suppliers/:id', async (req, res) => {
  try {
    const existing = await prisma.supplier.findFirst({ where: { id: req.params.id, tenant_id: req.tenantId } });
    if (!existing) throw new ValidationError('Supplier tidak ditemukan.', 404);
    if (existing.payable > 0) throw new ValidationError('Supplier masih memiliki hutang. Lunasi dulu sebelum menghapus.', 409);
    const [paymentCount, purchaseCount] = await Promise.all([
      prisma.supplierPayment.count({ where: { supplier_id: existing.id } }),
      prisma.stockTransaction.count({ where: { tenant_id: req.tenantId, supplier_id: existing.id } })
    ]);
    if (paymentCount > 0 || purchaseCount > 0) {
      throw new ValidationError('Supplier sudah memiliki riwayat pembelian/pembayaran sehingga tidak dapat dihapus.', 409);
    }
    await prisma.supplier.delete({ where: { id: existing.id } });
    notifyTenant(req.tenantId, 'suppliers');
    res.json({ success: true });
  } catch (err) {
    sendError(res, err);
  }
});

// ==========================================
// ENDPOINT KARYAWAN (USERS)
// ==========================================
app.get('/api/saas/users', async (req, res) => {
  try {
    const users = await prisma.user.findMany({
      where: { tenant_id: req.tenantId }
    });
    res.json(users);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/users', async (req, res) => {
  try {
    const data = req.body;
    const user = await prisma.user.create({
      data: {
        tenant_id: req.tenantId,
        username: data.username,
        password_hash: data.password, // Ideally hashed, using plain for now as per legacy auth
        role: data.role || 'Cashier',
        name: data.name,
        pin: data.pin,
        shift: data.shift || "A",
        is_active: data.isActive !== undefined ? data.isActive : true,
        id: data.id // Optional explicit ID
      }
    });
    notifyTenant(req.tenantId, 'users');
    res.json(user);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/saas/users/:id', async (req, res) => {
  try {
    const data = req.body;
    const user = await prisma.user.update({
      where: { id: req.params.id, tenant_id: req.tenantId },
      data: {
        username: data.username !== undefined ? data.username : undefined,
        password_hash: data.password !== undefined ? data.password : undefined,
        role: data.role !== undefined ? data.role : undefined,
        name: data.name !== undefined ? data.name : undefined,
        pin: data.pin !== undefined ? data.pin : undefined,
        shift: data.shift !== undefined && data.shift ? data.shift : undefined,
        is_active: data.isActive !== undefined ? data.isActive : undefined
      }
    });
    notifyTenant(req.tenantId, 'users');
    res.json(user);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/saas/users/:id', async (req, res) => {
  try {
    await prisma.user.delete({
      where: { id: req.params.id, tenant_id: req.tenantId }
    });
    notifyTenant(req.tenantId, 'users');
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// ENDPOINT DRAFTS (Draft Tersimpan Realtime)
// ==========================================
app.get('/api/saas/drafts/:key', async (req, res) => {
  try {
    const draft = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: req.tenantId, key: req.params.key } }
    });
    res.json(draft ? JSON.parse(draft.value) : null);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// DELTA SYNC DRAF (RINGAN & REAL-TIME ANTAR HP <-> LAPTOP)
// Menghindari upload ulang puluhan foto Base64 & batas 1MB WebSocket Socket.IO
// ==========================================
app.post('/api/saas/drafts/grDrafts/upsert-item', async (req, res) => {
  try {
    const item = req.body?.item;
    if (!item || !item.id) {
      return res.status(400).json({ error: 'Item draf tidak valid.' });
    }
    const existing = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: req.tenantId, key: 'grDrafts' } }
    });
    let drafts = [];
    if (existing?.value) {
      try {
        const parsed = JSON.parse(existing.value);
        if (Array.isArray(parsed)) drafts = parsed;
      } catch {}
    }

    // Pastikan ada container GLOBAL-DRAFT
    if (drafts.length === 0) {
      drafts = [{
        grNumber: 'GLOBAL-DRAFT',
        savedAt: new Date().toISOString(),
        draftId: 'DRAFT-GLOBAL',
        items: [item]
      }];
    } else {
      let replaced = false;
      drafts = drafts.map((d) => {
        const list = Array.isArray(d.items) ? [...d.items] : [];
        const idx = list.findIndex((it) => String(it.id) === String(item.id));
        if (idx >= 0) {
          list[idx] = item;
          replaced = true;
          return { ...d, savedAt: new Date().toISOString(), items: list };
        }
        return d;
      });
      if (!replaced) {
        const first = drafts[0];
        drafts[0] = {
          ...first,
          savedAt: new Date().toISOString(),
          items: [...(Array.isArray(first.items) ? first.items : []), item]
        };
      }
    }

    await prisma.draft.upsert({
      where: { tenant_id_key: { tenant_id: req.tenantId, key: 'grDrafts' } },
      update: { value: JSON.stringify(drafts) },
      create: { tenant_id: req.tenantId, key: 'grDrafts', value: JSON.stringify(drafts) }
    });

    const io = getIo();
    if (io) {
      const itemJsonLen = JSON.stringify(item).length;
      if (itemJsonLen > 300_000) {
        io.to(req.tenantId).emit('draft_updated_grDrafts', { __reload: true });
      } else {
        io.to(req.tenantId).emit('draft_item_upserted_grDrafts', { item });
      }
    }
    const totalItems = drafts.reduce((sum, d) => sum + (Array.isArray(d.items) ? d.items.length : 0), 0);
    res.json({ success: true, totalItems });
  } catch (err) {
    console.error('Error upserting draft item:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/drafts/grDrafts/remove-items', async (req, res) => {
  try {
    const itemIds = Array.isArray(req.body?.itemIds) ? req.body.itemIds.map(String) : [];
    if (itemIds.length === 0) {
      return res.status(400).json({ error: 'Daftar ID item kosong.' });
    }
    const idSet = new Set(itemIds);
    const existing = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: req.tenantId, key: 'grDrafts' } }
    });
    let drafts = [];
    if (existing?.value) {
      try {
        const parsed = JSON.parse(existing.value);
        if (Array.isArray(parsed)) drafts = parsed;
      } catch {}
    }

    const nextDrafts = drafts
      .map((d) => ({
        ...d,
        savedAt: new Date().toISOString(),
        items: (Array.isArray(d.items) ? d.items : []).filter((it) => !idSet.has(String(it.id)))
      }))
      .filter((d) => d.items.length > 0);

    await prisma.draft.upsert({
      where: { tenant_id_key: { tenant_id: req.tenantId, key: 'grDrafts' } },
      update: { value: JSON.stringify(nextDrafts) },
      create: { tenant_id: req.tenantId, key: 'grDrafts', value: JSON.stringify(nextDrafts) }
    });

    const io = getIo();
    if (io) {
      io.to(req.tenantId).emit('draft_items_removed_grDrafts', { itemIds });
    }
    res.json({ success: true, removedCount: itemIds.length });
  } catch (err) {
    console.error('Error removing draft items:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/drafts/:key', async (req, res) => {
  try {
    const data = req.body; // should be JSON object/array
    const serialized = JSON.stringify(data);
    await prisma.draft.upsert({
      where: { tenant_id_key: { tenant_id: req.tenantId, key: req.params.key } },
      update: { value: serialized },
      create: { tenant_id: req.tenantId, key: req.params.key, value: serialized }
    });
    // Broadcast explicitly for this draft key — bila payload > 250KB, kirim sinyal reload ringan agar tidak menabrak limit WebSocket!
    const io = getIo();
    if (io) {
      if (serialized.length > 250_000) {
        io.to(req.tenantId).emit(`draft_updated_${req.params.key}`, { __reload: true });
      } else {
        io.to(req.tenantId).emit(`draft_updated_${req.params.key}`, data);
      }
    }
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});


// ==========================================
// ENDPOINT SUPPLIER PAYMENTS (PEMBAYARAN HUTANG)
// ==========================================
app.get('/api/saas/supplier-payments', async (req, res) => {
  try {
    const payments = await prisma.supplierPayment.findMany({
      where: { tenant_id: req.tenantId },
      include: { supplier: true },
      orderBy: { created_at: 'desc' }
    });
    res.json(payments);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/supplier-payments', async (req, res) => {
  try {
    const data = req.body || {};
    const amount = Number(data.amount);
    if (!data.supplierId) throw new ValidationError('Supplier wajib dipilih.');
    if (!Number.isFinite(amount) || amount <= 0) throw new ValidationError('Nominal pembayaran harus lebih dari 0.');

    const payment = await prisma.$transaction(async (tx) => {
      const supp = await tx.supplier.findFirst({ where: { id: data.supplierId, tenant_id: req.tenantId } });
      if (!supp) throw new ValidationError('Supplier tidak ditemukan.', 404);
      if (amount > supp.payable) {
        throw new ValidationError(`Nominal melebihi total hutang (${supp.payable}).`);
      }
      const created = await tx.supplierPayment.create({
        data: {
          tenant_id: req.tenantId,
          supplier_id: supp.id,
          amount,
          payment_method: data.paymentMethod || "CASH",
          note: data.note
        }
      });
      await tx.supplier.update({
        where: { id: supp.id },
        data: { payable: { decrement: amount } }
      });
      return created;
    });

    notifyTenant(req.tenantId, 'suppliers'); // Trigger refresh to frontend
    res.json(payment);
  } catch (err) {
    sendError(res, err);
  }
});

// ==========================================
// ENDPOINTS MULTI-REKENING / BUKU KAS & BANK (SALDO AWAL, TRANSFER, PRIVE, REKONSILIASI)
// ==========================================
async function loadTenantDraftArray(tenantId, key) {
  const draft = await prisma.draft.findUnique({
    where: { tenant_id_key: { tenant_id: tenantId, key } }
  });
  if (!draft?.value) return [];
  try {
    const parsed = JSON.parse(draft.value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveTenantDraftArray(tenantId, key, list) {
  await prisma.draft.upsert({
    where: { tenant_id_key: { tenant_id: tenantId, key } },
    update: { value: JSON.stringify(list) },
    create: { tenant_id: tenantId, key, value: JSON.stringify(list) }
  });
}

// =========================================================================
// LABEL SATUAN KEMASAN BESAR FLEKSIBEL (Dus / Slop / Bal / Karung / Pack / dll.)
// Disimpan di prisma.draft key 'product_box_units' (otomatis ikut Backup Penuh)
// =========================================================================
async function loadTenantBoxUnits(tenantId) {
  try {
    const row = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: tenantId, key: 'product_box_units' } },
    });
    if (!row || !row.value) return {};
    const parsed = JSON.parse(row.value);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

app.get('/api/saas/products/box-units', async (req, res) => {
  try {
    const boxUnits = await loadTenantBoxUnits(req.tenantId);
    res.json({ boxUnits });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/products/box-units', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const updates = req.body?.updates;
    if (!updates || typeof updates !== 'object') {
      return res.status(400).json({ error: 'Payload updates wajib berupa objek.' });
    }
    const current = await loadTenantBoxUnits(tenantId);
    const next = { ...current };
    for (const [pid, label] of Object.entries(updates)) {
      const cleaned = label ? String(label).trim() : '';
      if (!cleaned || cleaned.toLowerCase() === 'dus') {
        delete next[pid];
      } else {
        next[pid] = cleaned;
      }
    }
    await prisma.draft.upsert({
      where: { tenant_id_key: { tenant_id: tenantId, key: 'product_box_units' } },
      update: { value: JSON.stringify(next) },
      create: { tenant_id: tenantId, key: 'product_box_units', value: JSON.stringify(next) },
    });
    const io = getIo();
    if (io) io.to(tenantId).emit('box_units_updated', { boxUnits: next });
    res.json({ success: true, boxUnits: next });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// BLIND STOCK OPNAME (SO) REAL-TIME ALA INDOMARET & AUDIT NBH
// Disimpan di prisma.draft key 'so_audit_reports_v1' (Zero Schema Migration)
// =========================================================================
async function loadTenantSoReports(tenantId) {
  try {
    const row = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: tenantId, key: 'so_audit_reports_v1' } },
    });
    if (!row?.value) return [];
    const parsed = JSON.parse(row.value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveTenantSoReports(tenantId, reports) {
  const trimmed = Array.isArray(reports) ? reports.slice(0, 120) : [];
  await prisma.draft.upsert({
    where: { tenant_id_key: { tenant_id: tenantId, key: 'so_audit_reports_v1' } },
    update: { value: JSON.stringify(trimmed) },
    create: { tenant_id: tenantId, key: 'so_audit_reports_v1', value: JSON.stringify(trimmed) },
  });
  return trimmed;
}

async function loadTenantSoAssignments(tenantId) {
  try {
    const row = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: tenantId, key: 'so_assignments_v1' } },
    });
    if (!row?.value) return { activeBatch: null, history: [] };
    const parsed = JSON.parse(row.value);
    return {
      activeBatch: parsed?.activeBatch || null,
      history: Array.isArray(parsed?.history) ? parsed.history : [],
    };
  } catch {
    return { activeBatch: null, history: [] };
  }
}

async function saveTenantSoAssignments(tenantId, state) {
  const safeState = {
    activeBatch: state?.activeBatch || null,
    history: Array.isArray(state?.history) ? state.history.slice(0, 14) : [],
  };
  await prisma.draft.upsert({
    where: { tenant_id_key: { tenant_id: tenantId, key: 'so_assignments_v1' } },
    update: { value: JSON.stringify(safeState) },
    create: { tenant_id: tenantId, key: 'so_assignments_v1', value: JSON.stringify(safeState) },
  });
  return safeState;
}

app.get('/api/saas/so-reports', async (req, res) => {
  try {
    const reports = await loadTenantSoReports(req.tenantId);
    res.json({ reports });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/so-reports', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const body = req.body || {};
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) {
      return res.status(400).json({ error: 'Minimal 1 item harus dihitung sebelum mengirim laporan SO.' });
    }

    // ZERO-FRAUD SERVER-SIDE VERIFICATION: Ambil stok sistem & harga asli langsung dari PostgreSQL!
    const dbProducts = await prisma.product.findMany({
      where: { tenant_id: tenantId },
      select: {
        id: true,
        name: true,
        sku: true,
        barcode: true,
        unit: true,
        stock: true,
        purchase_price: true,
        selling_price: true,
      },
    });
    const prodMap = new Map(dbProducts.map((p) => [p.id, p]));

    let matchedCount = 0;
    let minusCount = 0;
    let plusCount = 0;
    let minusQtyTotal = 0;
    let plusQtyTotal = 0;
    let minusValueHpp = 0;
    let minusValueRetail = 0;
    let plusValueHpp = 0;
    let netValueHpp = 0;

    const evaluatedItems = rawItems.map((it) => {
      const dbP = prodMap.get(it.productId);
      const systemQty = Number(dbP?.stock ?? it.systemQtyFallback ?? 0);
      const physicalQty = Math.max(0, Number(it.physicalQty) || 0);
      const varianceQty = Number((physicalQty - systemQty).toFixed(3));
      const hppPrice = Number(dbP?.purchase_price ?? it.purchasePrice ?? 0);
      const retailPrice = Number(dbP?.selling_price ?? it.sellingPrice ?? 0);
      const varianceHpp = Math.round(varianceQty * hppPrice);
      const varianceRetail = Math.round(varianceQty * retailPrice);

      if (Math.abs(varianceQty) < 0.0001) {
        matchedCount += 1;
      } else if (varianceQty < 0) {
        minusCount += 1;
        minusQtyTotal += Math.abs(varianceQty);
        minusValueHpp += Math.abs(varianceHpp);
        minusValueRetail += Math.abs(varianceRetail);
      } else {
        plusCount += 1;
        plusQtyTotal += varianceQty;
        plusValueHpp += varianceHpp;
      }
      netValueHpp += varianceHpp;

      return {
        productId: String(it.productId),
        name: dbP?.name || String(it.name || 'Produk'),
        sku: dbP?.sku || String(it.sku || ''),
        barcode: dbP?.barcode || String(it.barcode || ''),
        unit: dbP?.unit || String(it.unit || 'Pcs'),
        rackCode: it.rackCode ? String(it.rackCode) : undefined,
        systemQty,
        physicalQty,
        varianceQty,
        purchasePrice: hppPrice,
        sellingPrice: retailPrice,
        varianceHpp,
        varianceRetail,
        note: it.note ? String(it.note).trim() : undefined,
      };
    });

    const now = new Date();
    const pad = (n, w = 2) => String(n).padStart(w, '0');
    const docNo = `SO-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(Math.floor(Math.random() * 900) + 100, 3)}`;

    const newReport = {
      id: `SOR-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      docNo,
      mode: String(body.mode || 'HIGH_RISK'), // HIGH_RISK | RANDOM_SPOT | RACK | FULL
      modeLabel: String(body.modeLabel || 'SO Parsial Harian'),
      rackFilter: body.rackFilter ? String(body.rackFilter) : undefined,
      blindMode: body.blindMode !== false,
      employeeId: String(body.employeeId || 'STAFF'),
      employeeName: String(body.employeeName || 'Karyawan'),
      shiftLabel: String(body.shiftLabel || ''),
      startedAt: body.startedAt || now.toISOString(),
      submittedAt: now.toISOString(),
      note: body.note ? String(body.note).trim() : '',
      status: 'PENDING_REVIEW', // PENDING_REVIEW | APPROVED_ADJUSTED | REVIEWED | RECOUNT_REQUESTED
      summary: {
        totalItems: evaluatedItems.length,
        matchedCount,
        minusCount,
        plusCount,
        minusQtyTotal: Number(minusQtyTotal.toFixed(3)),
        plusQtyTotal: Number(plusQtyTotal.toFixed(3)),
        minusValueHpp: Math.round(minusValueHpp),
        minusValueRetail: Math.round(minusValueRetail),
        plusValueHpp: Math.round(plusValueHpp),
        netValueHpp: Math.round(netValueHpp),
      },
      items: evaluatedItems,
    };

    const existing = await loadTenantSoReports(tenantId);
    const next = await saveTenantSoReports(tenantId, [newReport, ...existing]);

    // Sinkronkan status Penugasan SO Acak jika laporan berasal dari tugas aktif
    let updatedAssignments = null;
    try {
      const assignState = await loadTenantSoAssignments(tenantId);
      if (assignState.activeBatch && Array.isArray(assignState.activeBatch.tasks)) {
        const reqTaskId = body.assignmentTaskId ? String(body.assignmentTaskId) : null;
        let touched = false;
        const nextTasks = assignState.activeBatch.tasks.map((t) => {
          const isMatch =
            (reqTaskId && t.id === reqTaskId) ||
            (!reqTaskId &&
              t.status !== 'SUBMITTED' &&
              (t.employeeId === newReport.employeeId ||
                (t.employeeName && t.employeeName.toLowerCase() === newReport.employeeName.toLowerCase())));
          if (!isMatch) return t;
          touched = true;
          return {
            ...t,
            status: 'SUBMITTED',
            submittedReportId: newReport.id,
            submittedDocNo: newReport.docNo,
            submittedAt: newReport.submittedAt,
            minusCount: newReport.summary.minusCount,
            minusValueHpp: newReport.summary.minusValueHpp,
          };
        });
        if (touched) {
          updatedAssignments = await saveTenantSoAssignments(tenantId, {
            ...assignState,
            activeBatch: { ...assignState.activeBatch, tasks: nextTasks },
          });
        }
      }
    } catch (assignErr) {
      console.warn('Gagal update status tugas SO:', assignErr?.message);
    }

    const io = getIo();
    if (io) {
      io.to(tenantId).emit('so_reports_updated', { latestReport: newReport, reports: next });
      if (updatedAssignments) {
        io.to(tenantId).emit('so_assignments_updated', updatedAssignments);
      }
    }

    res.status(201).json({ success: true, report: newReport, reports: next, assignments: updatedAssignments });
  } catch (err) {
    console.error('Error creating SO report:', err);
    res.status(500).json({ error: err.message || 'Gagal menyimpan laporan SO.' });
  }
});

app.patch('/api/saas/so-reports/:id/review', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { id } = req.params;
    const { status, reviewerName, reviewNote, adjustmentDocNo } = req.body || {};
    const existing = await loadTenantSoReports(tenantId);
    let updatedReport = null;
    const next = existing.map((r) => {
      if (r.id !== id) return r;
      updatedReport = {
        ...r,
        status: status || 'REVIEWED',
        reviewedAt: new Date().toISOString(),
        reviewerName: reviewerName || 'Administrator',
        reviewNote: reviewNote != null ? String(reviewNote).trim() : r.reviewNote,
        adjustmentDocNo: adjustmentDocNo || r.adjustmentDocNo,
      };
      return updatedReport;
    });
    if (!updatedReport) {
      return res.status(404).json({ error: 'Laporan SO tidak ditemukan.' });
    }
    const saved = await saveTenantSoReports(tenantId, next);
    const io = getIo();
    if (io) {
      io.to(tenantId).emit('so_reports_updated', { latestReport: updatedReport, reports: saved });
    }
    res.json({ success: true, report: updatedReport, reports: saved });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// PENUGASAN SO RAK ACAK MULTI-KARYAWAN (ANTI-KOLUSI / ROTASI)
app.get('/api/saas/so-assignments', async (req, res) => {
  try {
    const state = await loadTenantSoAssignments(req.tenantId);
    res.json(state);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/so-assignments', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const body = req.body || {};
    const tasks = Array.isArray(body.tasks) ? body.tasks : [];
    if (tasks.length === 0) {
      return res.status(400).json({ error: 'Minimal 1 karyawan harus dipilih untuk pembagian tugas SO.' });
    }
    const existing = await loadTenantSoAssignments(tenantId);
    const nextHistory = existing.activeBatch
      ? [existing.activeBatch, ...(existing.history || [])].slice(0, 14)
      : existing.history || [];

    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

    const newBatch = {
      id: `SOB-${Date.now()}`,
      dateStr,
      createdAt: now.toISOString(),
      createdBy: String(body.createdBy || 'Administrator'),
      strategy: String(body.strategy || 'RACK_SECTION'),
      lockMode: body.lockMode !== false,
      tasks: tasks.map((t, idx) => ({
        id: String(t.id || `SOT-${Date.now()}-${idx}`),
        employeeId: String(t.employeeId),
        employeeName: String(t.employeeName || 'Karyawan'),
        employeeRole: t.employeeRole ? String(t.employeeRole) : undefined,
        shift: t.shift ? String(t.shift) : undefined,
        label: String(t.label || 'Tugas SO'),
        rackCodes: Array.isArray(t.rackCodes) ? t.rackCodes.map(String) : [],
        productIds: Array.isArray(t.productIds) ? t.productIds.map(String) : [],
        status: 'PENDING',
      })),
    };

    const saved = await saveTenantSoAssignments(tenantId, {
      activeBatch: newBatch,
      history: nextHistory,
    });

    const io = getIo();
    if (io) {
      io.to(tenantId).emit('so_assignments_updated', saved);
    }

    res.status(201).json({ success: true, ...saved });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/api/saas/so-assignments/task/:taskId', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { taskId } = req.params;
    const { employeeId, employeeName, employeeRole, shift } = req.body || {};
    const existing = await loadTenantSoAssignments(tenantId);
    if (!existing.activeBatch) {
      return res.status(404).json({ error: 'Tidak ada sesi penugasan SO aktif.' });
    }
    let found = false;
    const nextTasks = existing.activeBatch.tasks.map((t) => {
      if (t.id !== taskId) return t;
      found = true;
      return {
        ...t,
        employeeId: employeeId ? String(employeeId) : t.employeeId,
        employeeName: employeeName ? String(employeeName) : t.employeeName,
        employeeRole: employeeRole !== undefined ? String(employeeRole) : t.employeeRole,
        shift: shift !== undefined ? String(shift) : t.shift,
      };
    });
    if (!found) {
      return res.status(404).json({ error: 'Tugas karyawan tidak ditemukan.' });
    }
    const saved = await saveTenantSoAssignments(tenantId, {
      ...existing,
      activeBatch: { ...existing.activeBatch, tasks: nextTasks },
    });
    const io = getIo();
    if (io) {
      io.to(tenantId).emit('so_assignments_updated', saved);
    }
    res.json({ success: true, ...saved });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/saas/so-assignments', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const existing = await loadTenantSoAssignments(tenantId);
    const nextHistory = existing.activeBatch
      ? [existing.activeBatch, ...(existing.history || [])].slice(0, 14)
      : existing.history || [];
    const saved = await saveTenantSoAssignments(tenantId, {
      activeBatch: null,
      history: nextHistory,
    });
    const io = getIo();
    if (io) {
      io.to(tenantId).emit('so_assignments_updated', saved);
    }
    res.json({ success: true, ...saved });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// AI CUSTOMER SERVICE GENERATIF (Gemini / Groq / OpenAI + Fallback Lokal)
// =========================================================================
const POS_MART_SYSTEM_PROMPT = `Anda adalah Asisten AI Customer Service resmi aplikasi POS Mart (Sistem Kasir & Audit Ritel Indonesia).
Tugas Anda: menjawab pertanyaan pemilik toko, kasir, dan calon pelanggan secara ramah, jelas, ringkas, dan praktis dalam Bahasa Indonesia.

Pengetahuan Resmi POS Mart:
1. Input Stok Barang: Back-Office -> Stock -> Manajemen Stok -> "+ Tambah Produk", atau via "Draf" untuk input massal, atau "Pengaturan -> Export / Import Data" menggunakan Template 981 SKU Ritel Indonesia (100% barcode pabrik & foto asli).
2. Multi-Satuan (Dus, Slop/Renceng, Grosir, Ecer): Atur Isi per 1 Dus & Harga Beli Dus (HPP otomatis), plus Satuan Menengah (Slop/Lusin/Renceng). Saat scan di kasir POS, popup pilihan kemasan otomatis muncul.
3. Kasir POS & Pembayaran: Mendukung TUNAI, QRIS, DEBIT/EDC, TRANSFER, KUPON, TEMPO/GROSIR, Preview Nota (watermark sementara tanpa potong stok), dan 4-Lapis Anti-Double-Payment + Auto-Backup Keranjang.
4. Printer Thermal Bluetooth: Pengaturan -> Printer & Struk -> pilih 58mm/80mm -> Hubungkan & Kunci Printer BT (Mode Standby Auto-Reconnect). Tips tahan refresh Chrome: aktifkan chrome://flags/#enable-web-bluetooth-new-permissions-backend.
5. Blind Stock Opname (SO) & Audit NBH ala Indomaret: Back-Office -> Laporan & Analitik -> Audit SO & NBH -> klik "Acak Tugas SO Karyawan" (anti-kolusi untuk 10+ karyawan). Karyawan buka 1 link /so di HP masing-masing, login akun sendiri, stok sistem disembunyikan (•••), submit real-time ke Admin lengkap dengan Shrinkage Rate (%) & NBH.
6. Posisi Rak & Denah: Manajemen Stok -> tombol "Posisi Rak" untuk menetapkan banyak barang ke kode rak (misal A1-T1) sekaligus.
7. Kas & Multi-Rekening + Pengeluaran: Laporan & Analitik -> Kas & Rekening -> tambah rekening BCA/BRI/Kas Laci Tunai, Auto-Sync POS, catat pengeluaran operasional, pindah buku/mutasi, & download PDF.
8. Pajak & e-Tax Otomatis: Laporan & Analitik -> Pajak & e-Tax -> mendukung UMKM Orang Pribadi (PP 55/2022 bebas pajak s/d 500jt, di atas itu 0,5%), UMKM Badan (0,5%), dan PKP/Korporasi (PPN Eksklusif/Inklusif + PPh 31E).
9. AI Apriori & Simulator 100 Pembeli: Laporan & Analitik -> Pola Pembelian (AI) & Simulator 100 Pembeli untuk menguji ide promo bundling berdasarkan HPP asli toko.
10. Harga Promo Launching POS Mart: Starter UMKM Rp 149rb/bln, Pro Anti-Bocor Rp 299rb/bln (Paling Laris), Paket Terima Beres VIP Rp 5,5jt sekali bayar (Mini PC + Printer + Scanner + Training). Garansi uji coba 14 hari. Kontak WA CS resmi: 0899-9964-538.

ATURAN PENTING:
- Gunakan data ringkasan toko live yang diberikan jika pengguna bertanya soal omzet, stok menipis, atau harga produk di tokonya.
- JANGAN PERNAH menyebut Docker, container, atau arsitektur server internal.
- Jawab rapi dengan poin-poin singkat dan format **bold** untuk nama menu.`;

app.post('/api/saas/ai-cs', async (req, res) => {
  try {
    const { question, history = [], storeContext = '', customApiKey = '' } = req.body || {};
    if (!question || typeof question !== 'string') {
      return res.status(400).json({ error: 'Pertanyaan wajib diisi.' });
    }

    const cleanCustomKey = String(customApiKey || '').trim();
    const vertexKey = (cleanCustomKey.startsWith('AQ.') ? cleanCustomKey : '') || (String(process.env.GEMINI_API_KEY || '').startsWith('AQ.') ? process.env.GEMINI_API_KEY : '') || process.env.VERTEX_API_KEY || '';
    const geminiKey = (cleanCustomKey.startsWith('AIza') ? cleanCustomKey : '') || (String(process.env.GEMINI_API_KEY || '').startsWith('AIza') ? process.env.GEMINI_API_KEY : '');
    const groqKey = (cleanCustomKey.startsWith('gsk_') ? cleanCustomKey : '') || process.env.GROQ_API_KEY || '';
    const openaiKey = (cleanCustomKey.startsWith('sk-') ? cleanCustomKey : '') || process.env.OPENAI_API_KEY || '';

    const systemFull = storeContext
      ? `${POS_MART_SYSTEM_PROMPT}\n\nDATA LIVE TOKO SAAT INI:\n${String(storeContext).slice(0, 3500)}`
      : POS_MART_SYSTEM_PROMPT;

    const recentHistory = Array.isArray(history) ? history.slice(-6) : [];

    // 1A. Google Vertex AI Express Mode Key (AQ....)
    if (vertexKey) {
      const contents = [
        ...recentHistory.map((m) => ({
          role: m.sender === 'user' ? 'user' : 'model',
          parts: [{ text: String(m.text || '').slice(0, 1000) }],
        })),
        { role: 'user', parts: [{ text: question }] },
      ];
      const vertexModels = ['gemini-2.5-flash', 'gemini-2.0-flash'];
      for (const model of vertexModels) {
        const vRes = await fetch(
          `https://aiplatform.googleapis.com/v1/publishers/google/models/${model}:generateContent?key=${encodeURIComponent(vertexKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              systemInstruction: { role: 'system', parts: [{ text: systemFull }] },
              contents,
              generationConfig: { temperature: 0.4, maxOutputTokens: 650 },
            }),
          }
        );
        if (vRes.ok) {
          const vData = await vRes.json();
          const reply = vData?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
          if (reply) {
            return res.json({ ok: true, mode: 'GEMINI_LIVE', reply });
          }
        }
      }
    }

    // 1B. Google AI Studio Gemini API Key (AIza...)
    if (geminiKey) {
      const contents = [
        ...recentHistory.map((m) => ({
          role: m.sender === 'user' ? 'user' : 'model',
          parts: [{ text: String(m.text || '').slice(0, 1000) }],
        })),
        { role: 'user', parts: [{ text: question }] },
      ];
      const gRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemFull }] },
            contents,
            generationConfig: { temperature: 0.4, maxOutputTokens: 650 },
          }),
        }
      );
      if (gRes.ok) {
        const gData = await gRes.json();
        const reply = gData?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (reply) {
          return res.json({ ok: true, mode: 'GEMINI_LIVE', reply });
        }
      }
    }

    // 2. Groq / OpenAI Compatible API
    const compatKey = groqKey || openaiKey;
    if (compatKey) {
      const endpoint = groqKey
        ? 'https://api.groq.com/openai/v1/chat/completions'
        : 'https://api.openai.com/v1/chat/completions';
      const model = groqKey ? 'llama-3.3-70b-versatile' : 'gpt-4o-mini';
      const messages = [
        { role: 'system', content: systemFull },
        ...recentHistory.map((m) => ({
          role: m.sender === 'user' ? 'user' : 'assistant',
          content: String(m.text || '').slice(0, 1000),
        })),
        { role: 'user', content: question },
      ];
      const oRes = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${compatKey}`,
        },
        body: JSON.stringify({ model, messages, temperature: 0.4, max_tokens: 650 }),
      });
      if (oRes.ok) {
        const oData = await oRes.json();
        const reply = oData?.choices?.[0]?.message?.content?.trim();
        if (reply) {
          return res.json({ ok: true, mode: groqKey ? 'GROQ_LIVE' : 'OPENAI_LIVE', reply });
        }
      }
    }

    // Jika tidak ada API Key aktif, beri sinyal ke frontend untuk pakai Smart Local Engine
    return res.json({ ok: false, mode: 'LOCAL_FALLBACK' });
  } catch (err) {
    return res.json({ ok: false, mode: 'LOCAL_FALLBACK', error: err.message });
  }
});

// =========================================================================
// ABSENSI QR DINAMIS (ROTATING 30 DETIK) & SHIFT KASIR / TUTUP BUKU
// Disimpan di prisma.draft (Zero Schema Migration, aman untuk semua klien)
// =========================================================================
const QR_ATTENDANCE_SECRET = process.env.QR_ATTENDANCE_SECRET || 'POS_MART_ROTATING_QR_SECRET_2026';
const DEFAULT_SHIFT_CONFIG = {
  requireOpeningCash: false,    // Fleksibel: bisa diaktifkan (wajib isi kas fisik saat buka shift) atau opsional
  requireClosingReport: true,   // Wajib laporan tutup buku saat shift selesai
  qrRotationSeconds: 30,        // QR Absensi berganti otomatis tiap 30 detik (anti-titip absen)
};

function generateRotatingQrPayload(tenantId, rotationSec = 30) {
  const stepMs = Math.max(15, Number(rotationSec) || 30) * 1000;
  const now = Date.now();
  const win = Math.floor(now / stepMs);
  const sig = crypto
    .createHmac('sha256', QR_ATTENDANCE_SECRET)
    .update(`${tenantId}:${win}`)
    .digest('hex')
    .slice(0, 16);
  const expiresAt = (win + 1) * stepMs;
  const secondsRemaining = Math.max(1, Math.ceil((expiresAt - now) / 1000));
  return {
    token: `POSQR:${tenantId}:${win}:${sig}`,
    window: win,
    expiresAt,
    secondsRemaining,
    rotationSeconds: Math.round(stepMs / 1000),
  };
}

function verifyRotatingQrPayload(tenantId, rawToken, rotationSec = 30) {
  if (!rawToken || typeof rawToken !== 'string') return { ok: false, reason: 'Kode QR kosong.' };
  const parts = rawToken.trim().split(':');
  if (parts.length !== 4 || parts[0] !== 'POSQR') {
    return { ok: false, reason: 'Format QR Absensi tidak valid. Scan QR dinamis di layar kasir/admin.' };
  }
  const [, tokTenant, winStr, sig] = parts;
  if (tokTenant !== tenantId) {
    return { ok: false, reason: 'QR berasal dari toko lain.' };
  }
  const win = Number(winStr);
  if (!Number.isFinite(win)) return { ok: false, reason: 'Window QR tidak valid.' };
  const stepMs = Math.max(15, Number(rotationSec) || 30) * 1000;
  const currentWin = Math.floor(Date.now() / stepMs);
  // Toleransi 1 window sebelumnya (30 detik) agar scan tepat di detik pergantian tetap sah
  if (Math.abs(currentWin - win) > 1) {
    return { ok: false, reason: 'Kode QR sudah kedaluwarsa (berganti setiap 30 detik). Scan ulang QR terbaru di layar toko!' };
  }
  const expectedSig = crypto
    .createHmac('sha256', QR_ATTENDANCE_SECRET)
    .update(`${tenantId}:${win}`)
    .digest('hex')
    .slice(0, 16);
  if (sig !== expectedSig) {
    return { ok: false, reason: 'Tanda tangan QR tidak cocok (QR palsu/tidak sah).' };
  }
  return { ok: true };
}

async function loadDraftJson(tenantId, key, fallback) {
  try {
    const row = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: tenantId, key } },
    });
    if (!row?.value) return fallback;
    return JSON.parse(row.value);
  } catch {
    return fallback;
  }
}

async function saveDraftJson(tenantId, key, value) {
  await prisma.draft.upsert({
    where: { tenant_id_key: { tenant_id: tenantId, key } },
    update: { value: JSON.stringify(value) },
    create: { tenant_id: tenantId, key, value: JSON.stringify(value) },
  });
  return value;
}

// 1. Ambil Token QR Absensi Dinamis (berganti tiap 30 detik)
app.get('/api/saas/attendance/qr-token', async (req, res) => {
  try {
    const cfg = { ...DEFAULT_SHIFT_CONFIG, ...(await loadDraftJson(req.tenantId, 'shift_config_v1', {})) };
    const payload = generateRotatingQrPayload(req.tenantId, cfg.qrRotationSeconds);
    res.json(payload);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. Ambil Log Absensi Karyawan
app.get('/api/saas/attendance', async (req, res) => {
  try {
    const logs = await loadDraftJson(req.tenantId, 'attendance_logs_v1', []);
    const config = { ...DEFAULT_SHIFT_CONFIG, ...(await loadDraftJson(req.tenantId, 'shift_config_v1', {})) };
    res.json({ logs: Array.isArray(logs) ? logs : [], config });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Submit Absensi Masuk / Pulang via Scan QR Dinamis
app.post('/api/saas/attendance/scan', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { qrToken, employeeId, employeeName, employeeRole, shiftCode, action, note, bypassQr } = req.body || {};
    if (!employeeId || !employeeName) {
      return res.status(400).json({ error: 'Identitas karyawan wajib diisi.' });
    }
    const config = { ...DEFAULT_SHIFT_CONFIG, ...(await loadDraftJson(tenantId, 'shift_config_v1', {})) };
    if (!bypassQr) {
      const check = verifyRotatingQrPayload(tenantId, qrToken, config.qrRotationSeconds);
      if (!check.ok) {
        return res.status(400).json({ error: check.reason });
      }
    }

    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const dateStr = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const logs = await loadDraftJson(tenantId, 'attendance_logs_v1', []);
    const list = Array.isArray(logs) ? logs : [];

    // Cari apakah karyawan sudah absen masuk hari ini dan belum pulang
    const openIdx = list.findIndex(
      (l) => l.dateStr === dateStr && l.employeeId === String(employeeId) && !l.checkOutAt
    );

    const effAction = action === 'OUT' || (action !== 'IN' && openIdx !== -1) ? 'OUT' : 'IN';
    let savedRecord = null;
    let nextLogs = list;

    if (effAction === 'OUT' && openIdx !== -1) {
      const existing = list[openIdx];
      const inMs = new Date(existing.checkInAt).getTime();
      const durationMinutes = Math.max(1, Math.round((now.getTime() - inMs) / 60000));
      savedRecord = {
        ...existing,
        checkOutAt: now.toISOString(),
        durationMinutes,
        checkOutNote: note ? String(note).trim() : existing.checkOutNote,
        checkOutMethod: bypassQr ? 'MANUAL_ADMIN' : 'DYNAMIC_QR',
      };
      nextLogs = list.map((item, idx) => (idx === openIdx ? savedRecord : item));
    } else {
      // Hitung keterlambatan berdasarkan jam mulai shift (A=06:00, B=14:00, C=22:00) toleransi 15 menit
      const shiftStartHour = shiftCode === 'B' ? 14 : shiftCode === 'C' ? 22 : 6;
      const expectedStart = new Date(now);
      expectedStart.setHours(shiftStartHour, 15, 0, 0);
      const diffMins = Math.round((now.getTime() - expectedStart.getTime()) / 60000);
      const lateMinutes = diffMins > 0 && diffMins < 300 ? diffMins : 0;

      savedRecord = {
        id: `ATT-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        dateStr,
        employeeId: String(employeeId),
        employeeName: String(employeeName),
        employeeRole: String(employeeRole || 'Cashier'),
        shiftCode: String(shiftCode || 'A'),
        checkInAt: now.toISOString(),
        checkOutAt: null,
        durationMinutes: 0,
        lateMinutes,
        status: lateMinutes > 0 ? 'TERLAMBAT' : 'TEPAT_WAKTU',
        method: bypassQr ? 'MANUAL_ADMIN' : 'DYNAMIC_QR',
        note: note ? String(note).trim() : '',
      };
      nextLogs = [savedRecord, ...list].slice(0, 500);
    }

    await saveDraftJson(tenantId, 'attendance_logs_v1', nextLogs);
    const io = getIo();
    if (io) {
      io.to(tenantId).emit('attendance_updated', { latest: savedRecord, logs: nextLogs });
    }

    res.status(201).json({
      success: true,
      action: effAction,
      record: savedRecord,
      logs: nextLogs,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. Ambil Daftar Shift & Pengaturan Fleksibel
app.get('/api/saas/shifts', async (req, res) => {
  try {
    const sessions = await loadDraftJson(req.tenantId, 'shift_sessions_v1', []);
    const config = { ...DEFAULT_SHIFT_CONFIG, ...(await loadDraftJson(req.tenantId, 'shift_config_v1', {})) };
    const list = Array.isArray(sessions) ? sessions : [];
    const activeShift = list.find((s) => s.status === 'OPEN') || null;
    res.json({ sessions: list, activeShift, config });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. Update Pengaturan Fleksibel Shift (Wajib Kas Awal ON/OFF, Wajib Tutup Buku ON/OFF)
app.put('/api/saas/shifts/config', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const cur = { ...DEFAULT_SHIFT_CONFIG, ...(await loadDraftJson(tenantId, 'shift_config_v1', {})) };
    const next = {
      requireOpeningCash: req.body?.requireOpeningCash !== undefined ? Boolean(req.body.requireOpeningCash) : cur.requireOpeningCash,
      requireClosingReport: req.body?.requireClosingReport !== undefined ? Boolean(req.body.requireClosingReport) : cur.requireClosingReport,
      qrRotationSeconds: req.body?.qrRotationSeconds ? Math.max(15, Math.min(120, Number(req.body.qrRotationSeconds))) : cur.qrRotationSeconds,
    };
    await saveDraftJson(tenantId, 'shift_config_v1', next);
    const io = getIo();
    if (io) {
      io.to(tenantId).emit('shifts_updated', { config: next });
    }
    res.json({ success: true, config: next });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 6. Buka Shift Kasir (Input Kas Fisik Awal — Fleksibel)
app.post('/api/saas/shifts/open', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { employeeId, employeeName, shiftLabel, openingCash, skipCashInput, note } = req.body || {};
    const sessions = await loadDraftJson(tenantId, 'shift_sessions_v1', []);
    const list = Array.isArray(sessions) ? sessions : [];

    // Jika sudah ada shift OPEN milik kasir yang sama, kembalikan shift aktif tsb
    const existingOpen = list.find((s) => s.status === 'OPEN');
    if (existingOpen) {
      return res.json({ success: true, session: existingOpen, sessions: list, alreadyOpen: true });
    }

    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const docNo = `SHF-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;

    const newSession = {
      id: `SHIFT-${Date.now()}`,
      docNo,
      status: 'OPEN',
      employeeId: String(employeeId || 'STAFF'),
      employeeName: String(employeeName || 'Kasir'),
      shiftLabel: String(shiftLabel || 'Shift Aktif'),
      openedAt: now.toISOString(),
      closedAt: null,
      openingCash: skipCashInput ? 0 : Math.max(0, Math.round(Number(openingCash) || 0)),
      skipCashInput: Boolean(skipCashInput),
      openNote: note ? String(note).trim() : '',
    };

    const next = [newSession, ...list].slice(0, 300);
    await saveDraftJson(tenantId, 'shift_sessions_v1', next);

    const io = getIo();
    if (io) {
      io.to(tenantId).emit('shifts_updated', { activeShift: newSession, sessions: next });
    }
    res.status(201).json({ success: true, session: newSession, sessions: next });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 7. Tutup Shift & Simpan Laporan Keuangan Tutup Buku Per Shift
app.post('/api/saas/shifts/:id/close', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { id } = req.params;
    const body = req.body || {};
    const sessions = await loadDraftJson(tenantId, 'shift_sessions_v1', []);
    const list = Array.isArray(sessions) ? sessions : [];

    let closedSession = null;
    const next = list.map((s) => {
      if (s.id !== id) return s;
      const openingCash = Number(s.openingCash) || 0;
      const cashSales = Math.max(0, Math.round(Number(body.cashSales) || 0));
      const nonCashSales = Math.max(0, Math.round(Number(body.nonCashSales) || 0));
      const totalSales = Math.max(0, Math.round(Number(body.totalSales) || cashSales + nonCashSales));
      const cashExpenses = Math.max(0, Math.round(Number(body.cashExpenses) || 0));
      const expectedCash = Math.max(0, openingCash + cashSales - cashExpenses);
      const actualCash = Math.max(0, Math.round(Number(body.actualCash) || 0));
      const cashVariance = actualCash - expectedCash;

      closedSession = {
        ...s,
        status: 'CLOSED',
        closedAt: new Date().toISOString(),
        closedBy: String(body.closedBy || s.employeeName || 'Kasir'),
        closeNote: body.note ? String(body.note).trim() : '',
        summary: {
          openingCash,
          cashSales,
          nonCashSales,
          totalSales,
          cashExpenses,
          expectedCash,
          actualCash,
          cashVariance,
          transactionCount: Math.max(0, Number(body.transactionCount) || 0),
          voidCount: Math.max(0, Number(body.voidCount) || 0),
          totalDiscount: Math.max(0, Math.round(Number(body.totalDiscount) || 0)),
          methodBreakdown: body.methodBreakdown || {},
        },
      };
      return closedSession;
    });

    if (!closedSession) {
      return res.status(404).json({ error: 'Sesi shift tidak ditemukan.' });
    }

    await saveDraftJson(tenantId, 'shift_sessions_v1', next);
    const io = getIo();
    if (io) {
      io.to(tenantId).emit('shifts_updated', { activeShift: null, latestClosed: closedSession, sessions: next });
    }
    res.json({ success: true, session: closedSession, sessions: next });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// =========================================================================
// OTORISASI KODE OTP ADMINISTRATOR (GAYA ENKA TEXTILE) + PUSH HP REAL-TIME
// Mengunci akses masuk Back-Office & setiap edit data stok / perubahan sensitif
// =========================================================================
const OTP_SIGN_SECRET = process.env.OTP_SIGN_SECRET || 'POS_MART_ADMIN_OTP_SECRET_2026';
const DEFAULT_OTP_CONFIG = {
  requireOtpForBackoffice: true,
  requireOtpForStockMutation: true,
  backofficeSessionMinutes: 30,
  mutationGraceMinutes: 0, // 0 = wajib OTP baru setiap perubahan stok/data; bisa diubah Admin ke 5/15 menit
};

function signOtpGrantToken(tenantId, scope, expiresAt) {
  const sig = crypto
    .createHmac('sha256', OTP_SIGN_SECRET)
    .update(`${tenantId}:${scope}:${expiresAt}`)
    .digest('hex')
    .slice(0, 20);
  return `OTPGRANT:${tenantId}:${scope}:${expiresAt}:${sig}`;
}

async function verifyAdminCredentialsDb(tenantId, usernameOrId, password) {
  if (!password || typeof password !== 'string') return null;
  const admins = await prisma.user.findMany({
    where: { tenant_id: tenantId, role: 'Admin', is_active: true },
  });
  if (!admins || admins.length === 0) return null;
  const uNorm = String(usernameOrId || '').trim().toLowerCase();
  const matched = admins.find((a) => {
    const passOk = a.password_hash === password;
    if (!passOk) return false;
    if (!uNorm) return true;
    return (
      String(a.id).toLowerCase() === uNorm ||
      String(a.username || '').toLowerCase() === uNorm ||
      String(a.name || '').toLowerCase() === uNorm
    );
  });
  return matched || null;
}

async function loadActiveOtpChallenges(tenantId) {
  const raw = await loadDraftJson(tenantId, 'otp_active_challenges_v1', []);
  const list = Array.isArray(raw) ? raw : [];
  const now = Date.now();
  // Bersihkan challenge yang sudah lewat > 15 menit
  return list.filter((c) => c && Number(c.expiresAt) + 10 * 60 * 1000 > now);
}

// 1. Ambil konfigurasi kebijakan OTP toko
app.get('/api/saas/otp/config', async (req, res) => {
  try {
    const saved = await loadDraftJson(req.tenantId, 'otp_security_config_v1', {});
    res.json({ config: { ...DEFAULT_OTP_CONFIG, ...(saved || {}) } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 2. Ubah konfigurasi kebijakan OTP (hanya dari Back-Office Admin)
app.put('/api/saas/otp/config', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const cur = { ...DEFAULT_OTP_CONFIG, ...(await loadDraftJson(tenantId, 'otp_security_config_v1', {})) };
    const b = req.body || {};
    const next = {
      requireOtpForBackoffice: b.requireOtpForBackoffice !== undefined ? Boolean(b.requireOtpForBackoffice) : cur.requireOtpForBackoffice,
      requireOtpForStockMutation: b.requireOtpForStockMutation !== undefined ? Boolean(b.requireOtpForStockMutation) : cur.requireOtpForStockMutation,
      backofficeSessionMinutes: b.backofficeSessionMinutes !== undefined ? Math.max(5, Math.min(240, Number(b.backofficeSessionMinutes) || 30)) : cur.backofficeSessionMinutes,
      mutationGraceMinutes: b.mutationGraceMinutes !== undefined ? Math.max(0, Math.min(60, Number(b.mutationGraceMinutes) || 0)) : cur.mutationGraceMinutes,
    };
    await saveDraftJson(tenantId, 'otp_security_config_v1', next);
    const io = getIo();
    if (io) io.to(tenantId).emit('otp_config_updated', { config: next });
    res.json({ ok: true, config: next });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Minta Kode OTP Baru -> Otomatis kirim ke Akun Administrator & Push Notifikasi HP Administrator
app.post('/api/saas/otp/request', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const {
      scope = 'DATA_MUTATION',
      actionLabel = 'Akses Fitur Terkunci',
      requesterId = '',
      requesterName = 'Staf Kasir',
      requesterRole = 'Cashier',
      requesterDeviceId = '',
    } = req.body || {};

    const code = String(crypto.randomInt(100000, 1000000));
    const now = Date.now();
    const expiresAt = now + 5 * 60 * 1000; // Berlaku 5 menit
    const challengeId = `OTP-${now}-${crypto.randomInt(1000, 9999)}`;

    const challenge = {
      challengeId,
      code,
      scope: scope === 'BACKOFFICE_ACCESS' ? 'BACKOFFICE_ACCESS' : 'DATA_MUTATION',
      actionLabel: String(actionLabel).slice(0, 140),
      requesterId: String(requesterId || ''),
      requesterName: String(requesterName || 'Kasir').slice(0, 60),
      requesterRole: String(requesterRole || 'Cashier').slice(0, 30),
      requesterDeviceId: String(requesterDeviceId || ''),
      status: 'PENDING',
      attempts: 0,
      createdAt: new Date(now).toISOString(),
      expiresAt,
    };

    const challenges = await loadActiveOtpChallenges(tenantId);
    const nextChallenges = [challenge, ...challenges].slice(0, 40);
    await saveDraftJson(tenantId, 'otp_active_challenges_v1', nextChallenges);

    // Catat ke riwayat audit OTP
    const logs = await loadDraftJson(tenantId, 'otp_audit_logs_v1', []);
    const logEntry = {
      challengeId,
      scope: challenge.scope,
      actionLabel: challenge.actionLabel,
      requesterName: challenge.requesterName,
      requesterRole: challenge.requesterRole,
      status: 'PENDING',
      createdAt: challenge.createdAt,
    };
    await saveDraftJson(tenantId, 'otp_audit_logs_v1', [logEntry, ...(Array.isArray(logs) ? logs : [])].slice(0, 200));

    // A. Kirim Web Push Notification langsung ke Handphone Administrator
    let pushResult = { sent: 0, total: 0 };
    try {
      pushResult = await broadcastPushNotification(
        {
          title: `🔐 Kode OTP Admin: ${code}`,
          body: `${challenge.requesterName} (${challenge.requesterRole}) meminta izin:\n${challenge.actionLabel}\nBerlaku 5 menit.`,
          tag: `otp-${challengeId}`,
          url: '/backoffice/reports',
        },
        { adminOnly: true }
      );
    } catch (pushErr) {
      console.warn('[otp] gagal kirim web push:', pushErr?.message);
    }

    // B. Ping real-time ke akun Administrator yang aktif via Socket.IO (TANPA membocorkan angka OTP ke jaringan publik!)
    const io = getIo();
    if (io) {
      io.to(tenantId).emit('admin_otp_ping', {
        challengeId,
        scope: challenge.scope,
        actionLabel: challenge.actionLabel,
        requesterName: challenge.requesterName,
        requesterRole: challenge.requesterRole,
        requesterDeviceId: challenge.requesterDeviceId,
        createdAt: challenge.createdAt,
        expiresAt,
      });
    }

    res.status(201).json({
      ok: true,
      challengeId,
      expiresAt,
      ttlSeconds: 300,
      pushSent: pushResult.sent,
      pushTotal: pushResult.total,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. Verifikasi 6-Digit Kode OTP
app.post('/api/saas/otp/verify', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { challengeId, code } = req.body || {};
    if (!challengeId || !code) {
      return res.status(400).json({ ok: false, error: 'Kode OTP 6 digit wajib diisi.' });
    }

    const cfg = { ...DEFAULT_OTP_CONFIG, ...(await loadDraftJson(tenantId, 'otp_security_config_v1', {})) };
    const challenges = await loadActiveOtpChallenges(tenantId);
    const idx = challenges.findIndex((c) => c.challengeId === challengeId);
    if (idx === -1) {
      return res.status(400).json({ ok: false, error: 'Sesi OTP tidak ditemukan atau sudah kedaluwarsa. Silakan minta OTP baru.' });
    }

    const ch = challenges[idx];
    if (ch.status !== 'PENDING') {
      return res.status(400).json({ ok: false, error: ch.status === 'REJECTED' ? 'Permintaan ini telah ditolak oleh Administrator.' : 'Kode OTP ini sudah pernah digunakan.' });
    }
    if (Date.now() > Number(ch.expiresAt)) {
      challenges[idx] = { ...ch, status: 'EXPIRED' };
      await saveDraftJson(tenantId, 'otp_active_challenges_v1', challenges);
      return res.status(400).json({ ok: false, error: 'Kode OTP sudah kedaluwarsa (lewat 5 menit). Minta kode baru.' });
    }

    if (String(code).trim() !== String(ch.code)) {
      const nextAttempts = (Number(ch.attempts) || 0) + 1;
      challenges[idx] = {
        ...ch,
        attempts: nextAttempts,
        status: nextAttempts >= 5 ? 'LOCKED' : 'PENDING',
      };
      await saveDraftJson(tenantId, 'otp_active_challenges_v1', challenges);
      return res.status(400).json({
        ok: false,
        error: nextAttempts >= 5
          ? 'Terlalu banyak percobaan salah (5x). Kode OTP dibatalkan demi keamanan.'
          : `Kode OTP salah! Sisa kesempatan: ${5 - nextAttempts}x.`,
      });
    }

    challenges[idx] = { ...ch, status: 'APPROVED', verifiedAt: new Date().toISOString() };
    await saveDraftJson(tenantId, 'otp_active_challenges_v1', challenges);

    const logs = await loadDraftJson(tenantId, 'otp_audit_logs_v1', []);
    if (Array.isArray(logs)) {
      await saveDraftJson(
        tenantId,
        'otp_audit_logs_v1',
        logs.map((l) => (l.challengeId === challengeId ? { ...l, status: 'APPROVED', resolvedAt: new Date().toISOString() } : l))
      );
    }

    const grantMinutes = ch.scope === 'BACKOFFICE_ACCESS'
      ? Math.max(5, Number(cfg.backofficeSessionMinutes) || 30)
      : Math.max(0, Number(cfg.mutationGraceMinutes) || 0);
    const grantExpiresAt = Date.now() + (grantMinutes > 0 ? grantMinutes * 60 * 1000 : 15 * 1000);
    const grantToken = signOtpGrantToken(tenantId, ch.scope, grantExpiresAt);

    const io = getIo();
    if (io) {
      io.to(tenantId).emit('otp_challenge_resolved', {
        challengeId,
        status: 'APPROVED',
        scope: ch.scope,
        grantToken,
        grantExpiresAt,
        singleUse: grantMinutes === 0,
      });
    }

    res.json({
      ok: true,
      scope: ch.scope,
      grantToken,
      grantExpiresAt,
      singleUse: grantMinutes === 0,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 5. Kotak Masuk OTP Khusus Akun Administrator (Terverifikasi Password Akun Admin di Server)
app.post('/api/saas/otp/admin-inbox', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { adminUsername, adminPassword } = req.body || {};
    const adminUser = await verifyAdminCredentialsDb(tenantId, adminUsername, adminPassword);
    if (!adminUser) {
      return res.status(403).json({ ok: false, error: 'Otorisasi ditolak: Kredensial Akun Administrator tidak valid.' });
    }

    const now = Date.now();
    const challenges = await loadActiveOtpChallenges(tenantId);
    const activeChallenges = challenges.filter((c) => c.status === 'PENDING' && Number(c.expiresAt) > now);
    const recentLogs = await loadDraftJson(tenantId, 'otp_audit_logs_v1', []);

    res.json({
      ok: true,
      adminName: adminUser.name || adminUser.username,
      activeChallenges,
      recentLogs: Array.isArray(recentLogs) ? recentLogs.slice(0, 30) : [],
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// 6. Setujui / Tolak Permintaan OTP dari HP Akun Administrator secara Real-Time (1-Klik Remote Approval)
app.post('/api/saas/otp/remote-decision', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { challengeId, decision, adminUsername, adminPassword } = req.body || {};
    const adminUser = await verifyAdminCredentialsDb(tenantId, adminUsername, adminPassword);
    if (!adminUser) {
      return res.status(403).json({ ok: false, error: 'Hanya Akun Administrator yang dapat menyetujui/menolak OTP.' });
    }

    const cfg = { ...DEFAULT_OTP_CONFIG, ...(await loadDraftJson(tenantId, 'otp_security_config_v1', {})) };
    const challenges = await loadActiveOtpChallenges(tenantId);
    const idx = challenges.findIndex((c) => c.challengeId === challengeId);
    if (idx === -1) {
      return res.status(404).json({ ok: false, error: 'Permintaan OTP tidak ditemukan atau sudah kedaluwarsa.' });
    }

    const ch = challenges[idx];
    if (ch.status !== 'PENDING') {
      return res.status(400).json({ ok: false, error: `Permintaan ini sudah berstatus ${ch.status}.` });
    }

    const approved = decision === 'APPROVE';
    const nextStatus = approved ? 'APPROVED' : 'REJECTED';
    challenges[idx] = {
      ...ch,
      status: nextStatus,
      resolvedBy: adminUser.name || adminUser.username,
      verifiedAt: new Date().toISOString(),
    };
    await saveDraftJson(tenantId, 'otp_active_challenges_v1', challenges);

    const logs = await loadDraftJson(tenantId, 'otp_audit_logs_v1', []);
    if (Array.isArray(logs)) {
      await saveDraftJson(
        tenantId,
        'otp_audit_logs_v1',
        logs.map((l) =>
          l.challengeId === challengeId
            ? { ...l, status: nextStatus, resolvedBy: adminUser.name || adminUser.username, resolvedAt: new Date().toISOString() }
            : l
        )
      );
    }

    const grantMinutes = ch.scope === 'BACKOFFICE_ACCESS'
      ? Math.max(5, Number(cfg.backofficeSessionMinutes) || 30)
      : Math.max(0, Number(cfg.mutationGraceMinutes) || 0);
    const grantExpiresAt = approved ? Date.now() + (grantMinutes > 0 ? grantMinutes * 60 * 1000 : 15 * 1000) : 0;
    const grantToken = approved ? signOtpGrantToken(tenantId, ch.scope, grantExpiresAt) : '';

    const io = getIo();
    if (io) {
      io.to(tenantId).emit('otp_challenge_resolved', {
        challengeId,
        status: nextStatus,
        scope: ch.scope,
        approvedBy: adminUser.name || adminUser.username,
        grantToken,
        grantExpiresAt,
        singleUse: grantMinutes === 0,
      });
    }

    res.json({ ok: true, status: nextStatus });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// =========================================================================
// POSISI RAK & DENAH LOKASI BARANG (Disimpan di prisma.draft key 'rack_locations')
// =========================================================================
const DEFAULT_RACK_CONFIG = {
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

async function loadTenantRacks(tenantId) {
  try {
    const row = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: tenantId, key: 'rack_locations' } },
    });
    if (!row || !row.value) return { config: { ...DEFAULT_RACK_CONFIG }, assignments: {} };
    const parsed = JSON.parse(row.value);
    return {
      config: { ...DEFAULT_RACK_CONFIG, ...(parsed?.config || {}) },
      assignments: parsed?.assignments && typeof parsed.assignments === 'object' ? parsed.assignments : {},
    };
  } catch {
    return { config: { ...DEFAULT_RACK_CONFIG }, assignments: {} };
  }
}

async function saveTenantRacks(tenantId, state) {
  await prisma.draft.upsert({
    where: { tenant_id_key: { tenant_id: tenantId, key: 'rack_locations' } },
    update: { value: JSON.stringify(state) },
    create: { tenant_id: tenantId, key: 'rack_locations', value: JSON.stringify(state) },
  });
}

app.get('/api/saas/racks', async (req, res) => {
  try {
    const state = await loadTenantRacks(req.tenantId);
    res.json(state);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/saas/racks/config', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const current = await loadTenantRacks(tenantId);
    const b = req.body || {};
    const aisles = Array.isArray(b.aisles) && b.aisles.length > 0
      ? b.aisles.map(x => String(x).trim().toUpperCase()).filter(Boolean)
      : current.config.aisles;
    const nextConfig = {
      aisles,
      sections: Math.max(1, Math.min(20, Number(b.sections) || current.config.sections || 5)),
      tiers: Math.max(1, Math.min(10, Number(b.tiers) || current.config.tiers || 5)),
      includeTop: b.includeTop !== undefined ? Boolean(b.includeTop) : current.config.includeTop,
      aisleLabels: b.aisleLabels && typeof b.aisleLabels === 'object' ? b.aisleLabels : (current.config.aisleLabels || {}),
    };
    const nextState = { config: nextConfig, assignments: current.assignments };
    await saveTenantRacks(tenantId, nextState);
    const io = getIo();
    if (io) io.to(tenantId).emit('racks_updated', nextState);
    res.json({ success: true, ...nextState });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/racks/assign', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const current = await loadTenantRacks(tenantId);
    const updates = req.body?.assignments;
    if (!updates || typeof updates !== 'object') {
      return res.status(400).json({ error: 'Payload assignments wajib berupa objek.' });
    }
    const nextMap = { ...current.assignments };
    for (const [productId, rackCode] of Object.entries(updates)) {
      const cleaned = rackCode ? String(rackCode).trim().toUpperCase() : '';
      if (!cleaned) {
        delete nextMap[productId];
      } else {
        nextMap[productId] = cleaned;
      }
    }
    const nextState = { config: current.config, assignments: nextMap };
    await saveTenantRacks(tenantId, nextState);
    const io = getIo();
    if (io) io.to(tenantId).emit('racks_updated', nextState);
    res.json({ success: true, ...nextState });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/saas/cash-accounts', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const [accounts, entries] = await Promise.all([
      loadTenantDraftArray(tenantId, 'cash_accounts'),
      loadTenantDraftArray(tenantId, 'cash_entries'),
    ]);
    res.json({ accounts, entries });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/cash-accounts', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const b = req.body || {};
    const name = String(b.name || '').trim();
    if (!name) return res.status(400).json({ error: 'Nama rekening wajib diisi.' });

    const accounts = await loadTenantDraftArray(tenantId, 'cash_accounts');
    const newAcc = {
      id: b.id || `ACC-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      name,
      type: ['CASH', 'BANK', 'EWALLET'].includes(b.type) ? b.type : 'BANK',
      bankName: String(b.bankName || '').trim(),
      accountNumber: String(b.accountNumber || '').trim(),
      initialBalance: Number(b.initialBalance || 0) || 0,
      startDate: b.startDate || new Date().toISOString().split('T')[0],
      autoMethods: Array.isArray(b.autoMethods) ? b.autoMethods : [],
      color: String(b.color || '#2563eb'),
      createdAt: new Date().toISOString(),
    };
    const next = [...accounts, newAcc];
    await saveTenantDraftArray(tenantId, 'cash_accounts', next);

    const io = getIo();
    if (io) io.to(tenantId).emit('cash_accounts_updated', { accounts: next });
    res.json({ success: true, account: newAcc, accounts: next });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/saas/cash-accounts/:id', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { id } = req.params;
    const b = req.body || {};
    const accounts = await loadTenantDraftArray(tenantId, 'cash_accounts');
    const idx = accounts.findIndex(a => a.id === id);
    if (idx === -1) return res.status(404).json({ error: 'Rekening tidak ditemukan.' });

    accounts[idx] = {
      ...accounts[idx],
      name: String(b.name || accounts[idx].name).trim(),
      type: ['CASH', 'BANK', 'EWALLET'].includes(b.type) ? b.type : accounts[idx].type,
      bankName: String(b.bankName ?? accounts[idx].bankName ?? '').trim(),
      accountNumber: String(b.accountNumber ?? accounts[idx].accountNumber ?? '').trim(),
      initialBalance: b.initialBalance !== undefined ? (Number(b.initialBalance) || 0) : accounts[idx].initialBalance,
      startDate: b.startDate || accounts[idx].startDate,
      autoMethods: Array.isArray(b.autoMethods) ? b.autoMethods : accounts[idx].autoMethods,
      color: String(b.color || accounts[idx].color || '#2563eb'),
      updatedAt: new Date().toISOString(),
    };
    await saveTenantDraftArray(tenantId, 'cash_accounts', accounts);

    const io = getIo();
    if (io) io.to(tenantId).emit('cash_accounts_updated', { accounts });
    res.json({ success: true, account: accounts[idx], accounts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/saas/cash-accounts/:id', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { id } = req.params;
    const accounts = await loadTenantDraftArray(tenantId, 'cash_accounts');
    const next = accounts.filter(a => a.id !== id);
    await saveTenantDraftArray(tenantId, 'cash_accounts', next);

    const io = getIo();
    if (io) io.to(tenantId).emit('cash_accounts_updated', { accounts: next });
    res.json({ success: true, accounts: next });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/cash-entries', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const b = req.body || {};
    const type = ['TRANSFER', 'DEPOSIT', 'WITHDRAW'].includes(b.type) ? b.type : 'DEPOSIT';
    const amount = Number(b.amount || 0);
    if (!(amount > 0)) return res.status(400).json({ error: 'Nominal mutasi harus lebih dari 0.' });
    if (type === 'TRANSFER' && (!b.fromAccountId || !b.toAccountId || b.fromAccountId === b.toAccountId)) {
      return res.status(400).json({ error: 'Pilih rekening asal dan tujuan yang berbeda untuk transfer.' });
    }

    const entries = await loadTenantDraftArray(tenantId, 'cash_entries');
    const newEntry = {
      id: b.id || `CSH-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      date: b.date || new Date().toISOString().split('T')[0],
      type,
      fromAccountId: b.fromAccountId || null,
      toAccountId: b.toAccountId || null,
      amount,
      title: String(b.title || (type === 'TRANSFER' ? 'Pindah Buku / Setor Tunai' : type === 'DEPOSIT' ? 'Setor Modal' : 'Tarik Pribadi (Prive)')).trim(),
      note: String(b.note || '').trim(),
      createdAt: new Date().toISOString(),
    };
    const next = [newEntry, ...entries];
    await saveTenantDraftArray(tenantId, 'cash_entries', next);

    const io = getIo();
    if (io) io.to(tenantId).emit('cash_accounts_updated', { entries: next });
    res.json({ success: true, entry: newEntry, entries: next });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/saas/cash-entries/:id', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { id } = req.params;
    const entries = await loadTenantDraftArray(tenantId, 'cash_entries');
    const next = entries.filter(e => e.id !== id);
    await saveTenantDraftArray(tenantId, 'cash_entries', next);

    const io = getIo();
    if (io) io.to(tenantId).emit('cash_accounts_updated', { entries: next });
    res.json({ success: true, entries: next });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// ENDPOINTS PENGELUARAN OPERASIONAL (PARKIR, LISTRIK, AIR, KEBERSIHAN, DLL)
// ==========================================
app.get('/api/saas/expenses', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const draft = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: tenantId, key: 'operational_expenses' } }
    });
    let list = [];
    if (draft?.value) {
      try {
        const parsed = JSON.parse(draft.value);
        if (Array.isArray(parsed)) list = parsed;
      } catch {}
    }
    list.sort((a, b) => new Date(b.date || b.createdAt || 0).getTime() - new Date(a.date || a.createdAt || 0).getTime());
    res.json({ expenses: list });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/expenses', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const body = req.body || {};
    const title = String(body.title || '').trim();
    const amount = Number(body.amount || 0);
    if (!title) return res.status(400).json({ error: 'Keterangan pengeluaran wajib diisi.' });
    if (!(amount > 0)) return res.status(400).json({ error: 'Nominal pengeluaran harus lebih dari 0.' });

    const draft = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: tenantId, key: 'operational_expenses' } }
    });
    let list = [];
    if (draft?.value) {
      try {
        const parsed = JSON.parse(draft.value);
        if (Array.isArray(parsed)) list = parsed;
      } catch {}
    }

    const newExpense = {
      id: body.id || `EXP-${Date.now()}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`,
      date: body.date || new Date().toISOString().split('T')[0],
      category: String(body.category || 'Lainnya').trim(),
      title,
      amount,
      paymentMethod: String(body.paymentMethod || 'TUNAI').trim(),
      picName: String(body.picName || 'Admin').trim(),
      note: String(body.note || '').trim(),
      createdAt: new Date().toISOString(),
    };

    const nextList = [newExpense, ...list];
    await prisma.draft.upsert({
      where: { tenant_id_key: { tenant_id: tenantId, key: 'operational_expenses' } },
      update: { value: JSON.stringify(nextList) },
      create: { tenant_id: tenantId, key: 'operational_expenses', value: JSON.stringify(nextList) }
    });

    const io = getIo();
    if (io) io.to(tenantId).emit('expenses_updated', nextList);
    res.json({ success: true, expense: newExpense, expenses: nextList });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/saas/expenses/:id', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { id } = req.params;
    const body = req.body || {};
    const title = String(body.title || '').trim();
    const amount = Number(body.amount || 0);
    if (!title) return res.status(400).json({ error: 'Keterangan pengeluaran wajib diisi.' });
    if (!(amount > 0)) return res.status(400).json({ error: 'Nominal pengeluaran harus lebih dari 0.' });

    const draft = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: tenantId, key: 'operational_expenses' } }
    });
    let list = [];
    if (draft?.value) {
      try {
        const parsed = JSON.parse(draft.value);
        if (Array.isArray(parsed)) list = parsed;
      } catch {}
    }

    const idx = list.findIndex(e => e.id === id);
    if (idx === -1) return res.status(404).json({ error: 'Data pengeluaran tidak ditemukan.' });

    const updated = {
      ...list[idx],
      date: body.date || list[idx].date,
      category: String(body.category || list[idx].category || 'Lainnya').trim(),
      title,
      amount,
      paymentMethod: String(body.paymentMethod || list[idx].paymentMethod || 'TUNAI').trim(),
      picName: String(body.picName || list[idx].picName || 'Admin').trim(),
      note: String(body.note ?? list[idx].note ?? '').trim(),
      updatedAt: new Date().toISOString(),
    };
    list[idx] = updated;

    await prisma.draft.upsert({
      where: { tenant_id_key: { tenant_id: tenantId, key: 'operational_expenses' } },
      update: { value: JSON.stringify(list) },
      create: { tenant_id: tenantId, key: 'operational_expenses', value: JSON.stringify(list) }
    });

    const io = getIo();
    if (io) io.to(tenantId).emit('expenses_updated', list);
    res.json({ success: true, expense: updated, expenses: list });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/saas/expenses/:id', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { id } = req.params;
    const draft = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: tenantId, key: 'operational_expenses' } }
    });
    let list = [];
    if (draft?.value) {
      try {
        const parsed = JSON.parse(draft.value);
        if (Array.isArray(parsed)) list = parsed;
      } catch {}
    }

    const nextList = list.filter(e => e.id !== id);
    await prisma.draft.upsert({
      where: { tenant_id_key: { tenant_id: tenantId, key: 'operational_expenses' } },
      update: { value: JSON.stringify(nextList) },
      create: { tenant_id: tenantId, key: 'operational_expenses', value: JSON.stringify(nextList) }
    });

    const io = getIo();
    if (io) io.to(tenantId).emit('expenses_updated', nextList);
    res.json({ success: true, expenses: nextList });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// ENDPOINTS FULL BACKUP & RESTORE (+ GAMBAR PRODUK, VARIAN, VISUAL AI, BUNDLE)
// ==========================================
app.get('/api/saas/backup/full', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const includeHistory = req.query.includeHistory === 'true';

    const [tenant, categories, products, customers, suppliers, drafts] = await Promise.all([
      prisma.tenant.findUnique({ where: { id: tenantId } }),
      prisma.category.findMany({ where: { tenant_id: tenantId }, orderBy: { name: 'asc' } }),
      prisma.product.findMany({
        where: { tenant_id: tenantId, deleted_at: null },
        include: { variants: true },
        orderBy: { name: 'asc' }
      }),
      prisma.customer.findMany({ where: { tenant_id: tenantId }, orderBy: { name: 'asc' } }),
      prisma.supplier.findMany({ where: { tenant_id: tenantId }, orderBy: { name: 'asc' } }),
      prisma.draft.findMany({ where: { tenant_id: tenantId } }),
    ]);

    let transactions = [];
    let stockTransactions = [];
    let supplierPayments = [];
    if (includeHistory) {
      [transactions, stockTransactions, supplierPayments] = await Promise.all([
        prisma.transaction.findMany({
          where: { tenant_id: tenantId },
          include: { items: true, payments: true },
          orderBy: { created_at: 'asc' }
        }),
        prisma.stockTransaction.findMany({
          where: { tenant_id: tenantId },
          include: { items: true },
          orderBy: { date: 'asc' }
        }),
        prisma.supplierPayment.findMany({
          where: { tenant_id: tenantId },
          orderBy: { created_at: 'asc' }
        })
      ]);
    }

    // Hitung statistik gambar & Visual AI untuk header info
    let imageCount = 0;
    for (const p of products) {
      if (p.image_url && String(p.image_url).trim().length > 0) imageCount++;
      for (const v of (p.variants || [])) {
        if (v.image_url && String(v.image_url).trim().length > 0) imageCount++;
      }
    }
    let visualAiCount = 0;
    const safeDrafts = drafts.filter(d => d.key !== 'ai_vision_config');
    for (const d of safeDrafts) {
      if (d.key === 'visual_ai_signatures') {
        try {
          const parsed = JSON.parse(d.value);
          if (Array.isArray(parsed)) visualAiCount = parsed.length;
        } catch {}
      }
    }

    const backupPayload = {
      format: 'POS_MART_FULL_BACKUP_V2',
      exportedAt: new Date().toISOString(),
      includeHistory,
      stats: {
        products: products.length,
        images: imageCount,
        visualAiSignatures: visualAiCount,
        categories: categories.length,
        customers: customers.length,
        suppliers: suppliers.length,
        transactions: transactions.length,
        stockTransactions: stockTransactions.length,
      },
      tenant: tenant ? {
        name: tenant.name,
        tax_enabled: tenant.tax_enabled,
        tax_rate: tenant.tax_rate,
        rounding_unit: tenant.rounding_unit,
        invoice_header: tenant.invoice_header,
        invoice_footer: tenant.invoice_footer,
        app_logo: tenant.app_logo,
      } : null,
      categories,
      products,
      customers,
      suppliers,
      drafts: safeDrafts.map(d => ({ key: d.key, value: d.value })),
      transactions,
      stockTransactions,
      supplierPayments,
    };

    const jsonBuf = Buffer.from(JSON.stringify(backupPayload), 'utf8');
    const gzBuf = zlib.gzipSync(jsonBuf, { level: 6 });

    const safeStore = String(tenant?.name || 'POS_Mart').replace(/[^a-zA-Z0-9_-]/g, '_');
    const dateStr = new Date().toISOString().split('T')[0];
    const filename = `${safeStore}_FullBackup_${dateStr}.posbackup.gz`;

    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('X-Backup-Products', String(products.length));
    res.setHeader('X-Backup-Images', String(imageCount));
    res.setHeader('X-Backup-VisualAI', String(visualAiCount));
    res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Backup-Products, X-Backup-Images, X-Backup-VisualAI');
    res.send(gzBuf);
  } catch (err) {
    console.error('[Backup Full] Error:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/backup/restore', express.raw({ type: '*/*', limit: '150mb' }), async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const restoreHistory = req.query.restoreHistory !== 'false';
    let rawBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}));
    if (!rawBuf || rawBuf.length === 0) {
      return res.status(400).json({ error: 'File backup kosong.' });
    }

    // Deteksi otomatis file gzip (magic bytes 0x1f 0x8b) atau JSON mentah
    let jsonStr = '';
    if (rawBuf.length >= 2 && rawBuf[0] === 0x1f && rawBuf[1] === 0x8b) {
      jsonStr = zlib.gunzipSync(rawBuf).toString('utf8');
    } else {
      jsonStr = rawBuf.toString('utf8');
    }

    const backup = JSON.parse(jsonStr);
    if (!backup || backup.format !== 'POS_MART_FULL_BACKUP_V2' || !Array.isArray(backup.products)) {
      return res.status(400).json({ error: 'Format file backup tidak valid. Gunakan file .posbackup.gz hasil Backup Penuh.' });
    }

    const stats = {
      categories: 0,
      productsCreated: 0,
      productsUpdated: 0,
      imagesRestored: 0,
      variantsRestored: 0,
      customers: 0,
      suppliers: 0,
      visualAiRestored: 0,
      bundlesRestored: 0,
      transactionsRestored: 0,
      stockTransactionsRestored: 0,
    };

    // 1. Restore pengaturan toko & logo (TANPA menimpa lisensi PC tujuan)
    if (backup.tenant) {
      await prisma.tenant.update({
        where: { id: tenantId },
        data: {
          name: backup.tenant.name || undefined,
          tax_enabled: typeof backup.tenant.tax_enabled === 'boolean' ? backup.tenant.tax_enabled : undefined,
          tax_rate: typeof backup.tenant.tax_rate === 'number' ? backup.tenant.tax_rate : undefined,
          rounding_unit: typeof backup.tenant.rounding_unit === 'number' ? backup.tenant.rounding_unit : undefined,
          invoice_header: backup.tenant.invoice_header ?? undefined,
          invoice_footer: backup.tenant.invoice_footer ?? undefined,
          app_logo: backup.tenant.app_logo ?? undefined,
        }
      });
    }

    // 2. Restore kategori (petakan oldCatId -> newCatId)
    const catIdMap = new Map();
    const existingCats = await prisma.category.findMany({ where: { tenant_id: tenantId } });
    const catByName = new Map(existingCats.map(c => [c.name.trim().toLowerCase(), c.id]));
    for (const c of (backup.categories || [])) {
      const key = String(c.name || '').trim().toLowerCase();
      if (!key) continue;
      if (catByName.has(key)) {
        catIdMap.set(c.id, catByName.get(key));
      } else {
        const created = await prisma.category.create({
          data: { tenant_id: tenantId, name: String(c.name).trim() }
        });
        catByName.set(key, created.id);
        catIdMap.set(c.id, created.id);
        stats.categories++;
      }
    }

    // 3. Restore produk + seluruh foto (image_url) + varian (petakan oldProdId -> newProdId)
    const prodIdMap = new Map();
    const existingProducts = await prisma.product.findMany({
      where: { tenant_id: tenantId, deleted_at: null },
      include: { variants: true }
    });
    const bySku = new Map();
    const byBarcode = new Map();
    const byName = new Map();
    for (const ep of existingProducts) {
      if (ep.sku) bySku.set(ep.sku.trim().toLowerCase(), ep);
      if (ep.barcode) byBarcode.set(ep.barcode.trim().toLowerCase(), ep);
      if (ep.retail_barcode) byBarcode.set(ep.retail_barcode.trim().toLowerCase(), ep);
      if (ep.name) byName.set(ep.name.trim().toLowerCase(), ep);
    }

    for (const p of (backup.products || [])) {
      const mappedCatId = p.category_id ? (catIdMap.get(p.category_id) || null) : null;
      const skuKey = p.sku ? String(p.sku).trim().toLowerCase() : '';
      const bcKey = (p.retail_barcode || p.barcode) ? String(p.retail_barcode || p.barcode).trim().toLowerCase() : '';
      const nameKey = p.name ? String(p.name).trim().toLowerCase() : '';

      const match = (skuKey && bySku.get(skuKey)) || (bcKey && byBarcode.get(bcKey)) || (nameKey && byName.get(nameKey)) || null;
      const productData = {
        sku: p.sku ?? null,
        barcode: p.barcode ?? null,
        retail_barcode: p.retail_barcode ?? null,
        box_barcode: p.box_barcode ?? null,
        box_capacity: Number(p.box_capacity ?? 1) || 1,
        box_price: Number(p.box_price ?? 0) || 0,
        box_purchase_price: Number(p.box_purchase_price ?? 0) || 0,
        mid_unit_name: p.mid_unit_name ?? null,
        mid_barcode: p.mid_barcode ?? null,
        mid_capacity: Number(p.mid_capacity ?? 0) || 0,
        mid_price: Number(p.mid_price ?? 0) || 0,
        name: String(p.name || 'Produk'),
        category_id: mappedCatId,
        purchase_price: Number(p.purchase_price ?? 0) || 0,
        selling_price: Number(p.selling_price ?? 0) || 0,
        wholesale_price: Number(p.wholesale_price ?? 0) || 0,
        min_wholesale_qty: Number(p.min_wholesale_qty ?? 0) || 0,
        stock: Number(p.stock ?? 0) || 0,
        min_stock: Number(p.min_stock ?? 0) || 0,
        unit: p.unit || 'Pcs',
        image_url: p.image_url ?? null,
        is_active: p.is_active !== false,
      };
      if (p.image_url && String(p.image_url).trim().length > 0) stats.imagesRestored++;

      let targetProdId = '';
      if (match) {
        await prisma.product.update({ where: { id: match.id }, data: productData });
        targetProdId = match.id;
        stats.productsUpdated++;
      } else {
        const created = await prisma.product.create({
          data: { tenant_id: tenantId, ...productData }
        });
        targetProdId = created.id;
        byName.set(nameKey, created);
        stats.productsCreated++;
      }
      prodIdMap.set(p.id, targetProdId);

      // Restore varian produk (+ foto varian)
      if (Array.isArray(p.variants) && p.variants.length > 0) {
        const existingVars = await prisma.productVariant.findMany({ where: { product_id: targetProdId } });
        const varByName = new Map(existingVars.map(v => [v.name.trim().toLowerCase(), v]));
        for (const v of p.variants) {
          const vKey = String(v.name || '').trim().toLowerCase();
          if (!vKey) continue;
          const vData = {
            name: String(v.name).trim(),
            barcode: v.barcode ?? null,
            sku: v.sku ?? null,
            image_url: v.image_url ?? null,
            stock: Number(v.stock ?? 0) || 0,
            purchase_price: v.purchase_price !== undefined && v.purchase_price !== null ? Number(v.purchase_price) : null,
            selling_price: v.selling_price !== undefined && v.selling_price !== null ? Number(v.selling_price) : null,
            wholesale_price: v.wholesale_price !== undefined && v.wholesale_price !== null ? Number(v.wholesale_price) : null,
            min_wholesale_qty: Number(v.min_wholesale_qty ?? 0) || 0,
          };
          if (v.image_url && String(v.image_url).trim().length > 0) stats.imagesRestored++;
          const exV = varByName.get(vKey);
          if (exV) {
            await prisma.productVariant.update({ where: { id: exV.id }, data: vData });
          } else {
            await prisma.productVariant.create({
              data: { tenant_id: tenantId, product_id: targetProdId, ...vData }
            });
          }
          stats.variantsRestored++;
        }
      }
    }

    // 4. Restore customers & suppliers
    const custIdMap = new Map();
    const existingCusts = await prisma.customer.findMany({ where: { tenant_id: tenantId } });
    const custByName = new Map(existingCusts.map(c => [c.name.trim().toLowerCase(), c.id]));
    for (const c of (backup.customers || [])) {
      const k = String(c.name || '').trim().toLowerCase();
      if (!k) continue;
      if (custByName.has(k)) {
        custIdMap.set(c.id, custByName.get(k));
      } else {
        const created = await prisma.customer.create({
          data: { tenant_id: tenantId, name: String(c.name).trim(), phone: c.phone ?? null, address: c.address ?? null }
        });
        custByName.set(k, created.id);
        custIdMap.set(c.id, created.id);
        stats.customers++;
      }
    }

    const supIdMap = new Map();
    const existingSups = await prisma.supplier.findMany({ where: { tenant_id: tenantId } });
    const supByName = new Map(existingSups.map(s => [s.name.trim().toLowerCase(), s.id]));
    for (const s of (backup.suppliers || [])) {
      const k = String(s.name || '').trim().toLowerCase();
      if (!k) continue;
      if (supByName.has(k)) {
        supIdMap.set(s.id, supByName.get(k));
      } else {
        const created = await prisma.supplier.create({
          data: {
            tenant_id: tenantId,
            name: String(s.name).trim(),
            contact: s.contact ?? null,
            phone: s.phone ?? null,
            payment_term_days: Number(s.payment_term_days ?? 0) || 0,
            payable: Number(s.payable ?? 0) || 0,
          }
        });
        supByName.set(k, created.id);
        supIdMap.set(s.id, created.id);
        stats.suppliers++;
      }
    }

    // 5. Restore drafts (Visual AI Signatures, Paket Bundle, Expiry Dates, Aturan Apriori) dengan remapping ID produk otomatis!
    const remapPid = (id) => prodIdMap.get(id) || id;
    for (const d of (backup.drafts || [])) {
      if (!d || !d.key || d.key === 'ai_vision_config') continue;
      let nextVal = d.value;
      try {
        if (d.key === 'visual_ai_signatures') {
          const arr = JSON.parse(d.value);
          if (Array.isArray(arr)) {
            const remapped = arr.map(sig => ({ ...sig, productId: remapPid(sig.productId) }));
            nextVal = JSON.stringify(remapped);
            stats.visualAiRestored = remapped.length;
          }
        } else if (d.key === 'product_bundles') {
          const arr = JSON.parse(d.value);
          if (Array.isArray(arr)) {
            const remapped = arr.map(b => ({
              ...b,
              items: Array.isArray(b.items) ? b.items.map(it => ({ ...it, productId: remapPid(it.productId) })) : []
            }));
            nextVal = JSON.stringify(remapped);
            stats.bundlesRestored = remapped.length;
          }
        } else if (d.key === 'product_expiry_dates') {
          const obj = JSON.parse(d.value);
          if (obj && typeof obj === 'object') {
            const remapped = {};
            for (const [pid, dt] of Object.entries(obj)) remapped[remapPid(pid)] = dt;
            nextVal = JSON.stringify(remapped);
          }
        } else if (d.key === 'apriori_published_rules') {
          const cfg = JSON.parse(d.value);
          if (cfg && Array.isArray(cfg.rules)) {
            cfg.rules = cfg.rules.map(r => ({
              ...r,
              antecedent: Array.isArray(r.antecedent) ? r.antecedent.map(remapPid) : [],
              consequent: Array.isArray(r.consequent) ? r.consequent.map(remapPid) : [],
            }));
            nextVal = JSON.stringify(cfg);
          }
        }
      } catch {}

      await prisma.draft.upsert({
        where: { tenant_id_key: { tenant_id: tenantId, key: d.key } },
        update: { value: nextVal },
        create: { tenant_id: tenantId, key: d.key, value: nextVal }
      });
    }

    // 6. Opsional: Restore Riwayat Transaksi & Mutasi (skip duplikat receipt_number / document_no)
    if (restoreHistory && Array.isArray(backup.transactions) && backup.transactions.length > 0) {
      const existingReceipts = new Set(
        (await prisma.transaction.findMany({ where: { tenant_id: tenantId }, select: { receipt_number: true } }))
          .map(t => t.receipt_number)
      );
      for (const tx of backup.transactions) {
        if (!tx.receipt_number || existingReceipts.has(tx.receipt_number)) continue;
        const validItems = (tx.items || [])
          .map(it => ({ ...it, product_id: prodIdMap.get(it.product_id) }))
          .filter(it => Boolean(it.product_id));
        if (validItems.length === 0) continue;
        await prisma.transaction.create({
          data: {
            tenant_id: tenantId,
            cashier_id: tx.cashier_id || 'restored',
            cashier_name: tx.cashier_name || 'Kasir',
            receipt_number: tx.receipt_number,
            total_amount: Number(tx.total_amount || 0),
            payment_method: tx.payment_method || 'TUNAI',
            customer_id: tx.customer_id ? (custIdMap.get(tx.customer_id) || null) : null,
            customer_name: tx.customer_name || null,
            created_at: tx.created_at ? new Date(tx.created_at) : new Date(),
            status: tx.status || 'COMPLETED',
            payment_status: tx.payment_status || 'PAID',
            paid_amount: Number(tx.paid_amount || 0),
            due_date: tx.due_date ? new Date(tx.due_date) : null,
            notes: tx.notes || null,
            items: {
              create: validItems.map(it => ({
                product_id: it.product_id,
                quantity: Number(it.quantity || 1),
                price_at_time: Number(it.price_at_time || 0),
                subtotal: Number(it.subtotal || 0),
                variant_name: it.variant_name || null,
                original_price: it.original_price ?? null,
                is_custom_price: Boolean(it.is_custom_price),
                custom_price_note: it.custom_price_note || null,
                tier_type: it.tier_type || null,
                tier_unit: it.tier_unit || null,
                tier_multiplier: Number(it.tier_multiplier || 1),
              }))
            }
          }
        });
        existingReceipts.add(tx.receipt_number);
        stats.transactionsRestored++;
      }
    }

    if (restoreHistory && Array.isArray(backup.stockTransactions) && backup.stockTransactions.length > 0) {
      const existingDocs = new Set(
        (await prisma.stockTransaction.findMany({ where: { tenant_id: tenantId }, select: { document_no: true } }))
          .map(d => d.document_no)
      );
      for (const st of backup.stockTransactions) {
        if (!st.document_no || existingDocs.has(st.document_no)) continue;
        const validItems = (st.items || [])
          .map(it => ({ ...it, product_id: prodIdMap.get(it.product_id) }))
          .filter(it => Boolean(it.product_id));
        if (validItems.length === 0) continue;
        await prisma.stockTransaction.create({
          data: {
            tenant_id: tenantId,
            type: st.type || 'IN',
            date: st.date ? new Date(st.date) : new Date(),
            document_no: st.document_no,
            supplier_id: st.supplier_id ? (supIdMap.get(st.supplier_id) || null) : null,
            employee_id: st.employee_id || 'restored',
            total_value: Number(st.total_value || 0),
            note: st.note || null,
            customer_id: st.customer_id ? (custIdMap.get(st.customer_id) || null) : null,
            customer_name: st.customer_name || null,
            on_credit: Boolean(st.on_credit),
            items: {
              create: validItems.map(it => ({
                product_id: it.product_id,
                qty: Number(it.qty || 0),
                batch_no: it.batch_no || null,
                expiry_date: it.expiry_date || null,
                purchase_price: Number(it.purchase_price || 0),
                subtotal: Number(it.subtotal || 0),
                variant_name: it.variant_name || null,
              }))
            }
          }
        });
        existingDocs.add(st.document_no);
        stats.stockTransactionsRestored++;
      }
    }

    if (typeof invalidateTenantCache === 'function') invalidateTenantCache(tenantId);
    notifyTenant(tenantId, 'all');

    res.json({ success: true, message: 'Restore Backup Penuh (+ Gambar & Visual AI) berhasil!', stats });
  } catch (err) {
    console.error('[Backup Restore] Error:', err);
    res.status(500).json({ error: 'Gagal memulihkan backup: ' + err.message });
  }
});

// ==========================================
// ENDPOINTS EXPORT & IMPORT DATA (EXCEL)
// ==========================================
app.get('/api/saas/export/all', async (req, res) => {
  try {
    const tenantId = req.tenantId;

    // 1. Settings & Tenant info
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId }
    });

    // 2. Products with category
    const products = await prisma.product.findMany({
      where: { tenant_id: tenantId, deleted_at: null },
      include: PRODUCT_INCLUDE,
      orderBy: { name: 'asc' }
    });

    // 3. Categories
    const categories = await prisma.category.findMany({
      where: { tenant_id: tenantId },
      orderBy: { name: 'asc' }
    });

    // 4. Stock Transactions (Mutasi Stok)
    const stockTransactions = await prisma.stockTransaction.findMany({
      where: { tenant_id: tenantId },
      include: { items: { include: { product: true } } },
      orderBy: { date: 'desc' }
    });

    // 5. Sales Transactions (Kasir)
    const transactions = await prisma.transaction.findMany({
      where: { tenant_id: tenantId },
      include: { items: { include: { product: true } } },
      orderBy: { created_at: 'desc' }
    });

    // 6. Customers
    const customers = await prisma.customer.findMany({
      where: { tenant_id: tenantId },
      orderBy: { name: 'asc' }
    });

    // 7. Suppliers with payments
    const suppliers = await prisma.supplier.findMany({
      where: { tenant_id: tenantId },
      include: { payments: true },
      orderBy: { name: 'asc' }
    });

    // 8. Employees / Users
    const users = await prisma.user.findMany({
      where: { tenant_id: tenantId },
      select: {
        id: true,
        username: true,
        name: true,
        role: true,
        is_active: true,
        created_at: true
      },
      orderBy: { name: 'asc' }
    });

    // 9. Drafts (Purchase Orders / Penerimaan Barang)
    const drafts = await prisma.draft.findMany({
      where: { tenant_id: tenantId }
    });

    // 10. Hitung Riwayat Order Pelanggan Rinci (Cross-reference dari transactions & stock mutations)
    const txMap = new Map();
    for (const t of transactions) {
      const docNo = t.receipt_number;
      if (!docNo) continue;
      txMap.set(docNo, {
        orderId: docNo,
        date: t.created_at,
        total: Number(t.total_amount || 0),
        paymentMethod: t.payment_method || 'TUNAI',
        cashier: t.cashier_name || t.cashier_id || 'Kasir',
        customerId: t.customer_id,
        customerName: t.customer_name,
        items: (t.items || []).map(i => ({
          productId: i.product_id,
          variantId: i.variant_id || undefined,
          variantName: i.variant_name || undefined,
          name: i.product?.name || 'Produk',
          qty: i.quantity,
          price: Number(i.price_at_time || 0),
          subtotal: Number(i.subtotal || 0),
          originalPrice: i.original_price != null ? Number(i.original_price) : undefined,
          isCustomPrice: Boolean(i.is_custom_price),
          customPriceNote: i.custom_price_note || undefined
        }))
      });
    }

    for (const st of stockTransactions) {
      if (st.type !== 'OUT') continue;
      const docNo = st.document_no;
      if (!docNo || txMap.has(docNo)) continue;
      txMap.set(docNo, {
        orderId: docNo,
        date: st.date,
        total: Number(st.total_value || 0),
        paymentMethod: 'TUNAI',
        cashier: st.employee_id || 'Kasir',
        customerId: st.customer_id,
        customerName: st.customer_name,
        items: (st.items || []).map(i => ({
          productId: i.product_id,
          variantId: i.variant_id || undefined,
          variantName: i.variant_name || undefined,
          name: i.product?.name || 'Produk',
          qty: i.qty,
          price: Number(i.purchase_price || 0),
          subtotal: Number(i.subtotal || 0)
        }))
      });
    }

    const allCustomerOrders = Array.from(txMap.values());

    const customersWithOrders = customers.map(c => {
      const isRetail = (c.name || '').trim().toLowerCase() === 'retail';
      const custOrders = allCustomerOrders.filter(t => {
        if (t.customerId && t.customerId === c.id) return true;
        if (t.customerName && t.customerName.trim().toLowerCase() === (c.name || '').trim().toLowerCase()) return true;
        if (isRetail && (!t.customerId || t.customerName === 'Umum (Guest)' || (t.customerName || '').trim().toLowerCase() === 'retail')) {
          return true;
        }
        return false;
      });

      return {
        ...c,
        orders: custOrders,
        totalOrder: custOrders.length,
        totalSpent: custOrders.reduce((sum, o) => sum + (o.total || 0), 0)
      };
    });

    // Calculate Financial & Sales Analytics
    const totalSalesAmount = transactions.reduce((acc, t) => acc + (t.total_amount || 0), 0);
    const totalStockCost = products.reduce((acc, p) => {
      const bCap = Number(p.box_capacity) || 1;
      const bBuy = Number(p.box_purchase_price) || 0;
      const uBuy = Number(p.purchase_price) || 0;
      const st = Number(p.stock) || 0;
      if (bCap > 1 && bBuy > 0) {
        return acc + ((st / bCap) * bBuy);
      }
      return acc + (st * uBuy);
    }, 0);
    const totalStockRetailValue = products.reduce((acc, p) => acc + ((p.stock || 0) * (p.selling_price || 0)), 0);
    const totalSupplierDebt = suppliers.reduce((acc, s) => acc + (s.payable || 0), 0);

    const paymentMethodsMap = {};
    for (const t of transactions) {
      const pm = t.payment_method || 'TUNAI';
      paymentMethodsMap[pm] = (paymentMethodsMap[pm] || 0) + (t.total_amount || 0);
    }

    const productSalesMap = {};
    for (const t of transactions) {
      for (const item of (t.items || [])) {
        const pName = item.product?.name || 'Produk';
        if (!productSalesMap[pName]) {
          productSalesMap[pName] = { name: pName, qty: 0, revenue: 0 };
        }
        productSalesMap[pName].qty += (item.quantity || 0);
        productSalesMap[pName].revenue += (item.subtotal || 0);
      }
    }
    const topProducts = Object.values(productSalesMap).sort((a, b) => b.qty - a.qty).slice(0, 20);

    res.json({
      storeName: tenant?.name || 'POS Mart',
      exportedAt: new Date().toISOString(),
      analytics: {
        totalSalesAmount,
        totalTransactions: transactions.length,
        averageBasketSize: transactions.length > 0 ? Math.round(totalSalesAmount / transactions.length) : 0,
        totalProductsCount: products.length,
        totalStockCost,
        totalStockRetailValue,
        estimatedProfitValue: totalStockRetailValue - totalStockCost,
        totalSupplierDebt,
        paymentMethods: paymentMethodsMap,
        topSellingProducts: topProducts
      },
      products,
      categories,
      stockTransactions,
      transactions,
      customers: customersWithOrders,
      customerOrders: allCustomerOrders,
      suppliers,
      users,
      drafts
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/saas/import/master', async (req, res) => {
  try {
    const tenantId = req.tenantId;
    const { products, customers, suppliers, users } = req.body;
    const stats = { products: 0, customers: 0, suppliers: 0, users: 0, updatedProducts: 0, variants: 0 };

    // 1. Import Produk
    if (Array.isArray(products) && products.length > 0) {
      for (const p of products) {
        if (!p.name && !p.nama) continue;
        const pName = String(p.name || p.nama || '').trim();
        const pId = p.id ? String(p.id).trim() : null;
        const pBarcode = (p.barcode && String(p.barcode).trim() !== '-') ? String(p.barcode).trim() : null;
        const pSku = (p.sku && String(p.sku).trim() !== '-') ? String(p.sku).trim() : null;
        const pCategory = p.category || p.kategori ? String(p.category || p.kategori).trim() : null;
        const pUnit = p.unit || p.satuan ? String(p.unit || p.satuan).trim() : 'Pcs';

        let pSellPrice = Number(p.selling_price ?? p.sellingPrice ?? p.harga_jual ?? p.hargaJual ?? 0);
        let pBuyPrice = Number(p.purchase_price ?? p.purchasePrice ?? p.harga_beli ?? p.hargaBeli ?? 0);
        let pWholesalePrice = Number(p.wholesale_price ?? p.wholesalePrice ?? p.harga_grosir ?? p.hargaGrosir ?? pSellPrice);
        let pMinWholesaleQty = Number(p.min_wholesale_qty ?? p.minWholesaleQty ?? 0) || 0;
        const pStock = (p.stock !== undefined && p.stock !== null && p.stock !== '') ? Number(p.stock) : (p.stok !== undefined ? Number(p.stok) : undefined);
        const pMinStock = Number(p.min_stock ?? p.minStock ?? p.min_stok ?? 0);

        const rawBoxBarcode = (p.box_barcode ?? p.boxBarcode) ? String(p.box_barcode ?? p.boxBarcode).trim() : '';
        const pBoxBarcode = (rawBoxBarcode && rawBoxBarcode !== '-') ? rawBoxBarcode : null;
        const rawRetailBarcode = (p.retail_barcode ?? p.retailBarcode) ? String(p.retail_barcode ?? p.retailBarcode).trim() : (pBarcode || '');
        const pRetailBarcode = (rawRetailBarcode && rawRetailBarcode !== '-') ? rawRetailBarcode : null;
        const effectiveBarcode = pRetailBarcode || pBoxBarcode || null;

        const pBoxCapacity = Number(p.box_capacity ?? p.boxCapacity ?? 1) || 1;
        let pBoxPrice = Number(p.box_price ?? p.boxPrice ?? 0) || 0;
        let pBoxPurchasePrice = Number(p.box_purchase_price ?? p.boxPurchasePrice ?? p.modal_dus ?? p.harga_beli_dus ?? 0) || 0;

        // Auto-sinkronisasi harga satu arah yang hilang saat import
        if (pBuyPrice === 0 && pBoxPurchasePrice > 0 && pBoxCapacity > 0) {
          pBuyPrice = Math.round(pBoxPurchasePrice / pBoxCapacity);
        } else if (pBoxPurchasePrice === 0 && pBuyPrice > 0 && pBoxCapacity > 1) {
          pBoxPurchasePrice = Math.round(pBuyPrice * pBoxCapacity);
        }
        if (pBoxPrice === 0 && pSellPrice > 0 && pBoxCapacity > 1) {
          pBoxPrice = Math.round(pSellPrice * pBoxCapacity);
        }
        if (pWholesalePrice === 0 && pSellPrice > 0) {
          pWholesalePrice = pSellPrice;
        }
        if (pMinWholesaleQty === 0) {
          pMinWholesaleQty = 1;
        }

        const pMidUnitName = (p.mid_unit_name ?? p.midUnitName) ? String(p.mid_unit_name ?? p.midUnitName).trim() : null;
        const pMidBarcode = (p.mid_barcode ?? p.midBarcode) ? String(p.mid_barcode ?? p.midBarcode).trim() : null;
        const pMidCapacity = Number(p.mid_capacity ?? p.midCapacity ?? 0) || 0;
        const pMidPrice = Number(p.mid_price ?? p.midPrice ?? 0) || 0;

        let categoryId = null;
        if (pCategory) {
          let cat = await prisma.category.findFirst({
            where: { tenant_id: tenantId, name: { equals: pCategory, mode: 'insensitive' } }
          });
          if (!cat) {
            cat = await prisma.category.create({
              data: { tenant_id: tenantId, name: pCategory }
            });
          }
          categoryId = cat.id;
        }

        let existing = null;
        // Priority 1: Match by Product ID (unique primary key from database)
        if (pId) {
          existing = await prisma.product.findFirst({
            where: { tenant_id: tenantId, deleted_at: null, id: pId }
          });
        }
        // Priority 2: Match by Barcode (Retail, Dus, atau Barcode utama)
        if (!existing && pRetailBarcode) {
          existing = await prisma.product.findFirst({
            where: {
              tenant_id: tenantId,
              deleted_at: null,
              OR: [
                { retail_barcode: pRetailBarcode },
                { barcode: pRetailBarcode }
              ]
            }
          });
        }
        if (!existing && pBoxBarcode) {
          existing = await prisma.product.findFirst({
            where: {
              tenant_id: tenantId,
              deleted_at: null,
              OR: [
                { box_barcode: pBoxBarcode },
                { barcode: pBoxBarcode }
              ]
            }
          });
        }
        if (!existing && pBarcode) {
          existing = await prisma.product.findFirst({
            where: {
              tenant_id: tenantId,
              deleted_at: null,
              OR: [
                { barcode: pBarcode },
                { retail_barcode: pBarcode },
                { box_barcode: pBarcode }
              ]
            }
          });
        }
        // Priority 3: Match by SKU
        if (!existing && pSku) {
          existing = await prisma.product.findFirst({
            where: { tenant_id: tenantId, deleted_at: null, sku: pSku }
          });
        }
        // Priority 4: Match by exact or normalized product name
        if (!existing) {
          existing = await prisma.product.findFirst({
            where: { tenant_id: tenantId, deleted_at: null, name: { equals: pName, mode: 'insensitive' } }
          });
          if (!existing) {
            // Check normalized whitespace (e.g. multiple spaces in name)
            const normName = pName.replace(/\s+/g, ' ').trim().toLowerCase();
            const allCandidates = await prisma.product.findMany({
              where: { tenant_id: tenantId, deleted_at: null }
            });
            existing = allCandidates.find(c => c.name.replace(/\s+/g, ' ').trim().toLowerCase() === normName) || null;
          }
        }

        let targetProdId = null;
        if (existing) {
          await prisma.product.update({
            where: { id: existing.id },
            data: {
              name: pName,
              sku: pSku || existing.sku,
              barcode: effectiveBarcode || existing.barcode,
              unit: pUnit || existing.unit || 'Pcs',
              category_id: categoryId || existing.category_id,
              // Jangan timpa harga valid dengan 0 jika data impor bernilai 0/kosong
              selling_price: pSellPrice > 0 ? pSellPrice : existing.selling_price,
              purchase_price: pBuyPrice > 0 ? pBuyPrice : existing.purchase_price,
              wholesale_price: pWholesalePrice > 0 ? pWholesalePrice : existing.wholesale_price,
              min_wholesale_qty: pMinWholesaleQty > 0 ? pMinWholesaleQty : existing.min_wholesale_qty,
              box_barcode: pBoxBarcode !== null ? pBoxBarcode : existing.box_barcode,
              box_capacity: pBoxCapacity > 0 ? pBoxCapacity : existing.box_capacity,
              box_price: pBoxPrice > 0 ? pBoxPrice : existing.box_price,
              box_purchase_price: pBoxPurchasePrice > 0 ? pBoxPurchasePrice : existing.box_purchase_price,
              retail_barcode: pRetailBarcode !== null ? pRetailBarcode : existing.retail_barcode,
              mid_unit_name: pMidUnitName || existing.mid_unit_name,
              mid_barcode: pMidBarcode || existing.mid_barcode,
              mid_capacity: pMidCapacity > 0 ? pMidCapacity : existing.mid_capacity,
              mid_price: pMidPrice > 0 ? pMidPrice : existing.mid_price,
              // Produk bervarian: stok dihitung dari total varian, jangan ditimpa lewat import
              stock: (await prisma.productVariant.count({ where: { product_id: existing.id } })) > 0
                ? existing.stock
                : (pStock !== undefined && !isNaN(pStock) ? pStock : existing.stock),
              min_stock: !isNaN(pMinStock) && pMinStock >= 0 ? pMinStock : existing.min_stock,
              is_active: p.isActive !== undefined ? Boolean(p.isActive) : existing.is_active
            }
          });
          targetProdId = existing.id;
          stats.updatedProducts++;
        } else {
          let safeId = undefined;
          if (pId) {
            const idTaken = await prisma.product.findUnique({ where: { id: pId } });
            if (!idTaken) safeId = pId;
          }

          const created = await prisma.product.create({
            data: {
              id: safeId,
              tenant_id: tenantId,
              name: pName,
              sku: pSku,
              barcode: effectiveBarcode,
              unit: pUnit,
              category_id: categoryId,
              selling_price: !isNaN(pSellPrice) && pSellPrice >= 0 ? pSellPrice : 0,
              purchase_price: !isNaN(pBuyPrice) && pBuyPrice >= 0 ? pBuyPrice : 0,
              wholesale_price: !isNaN(pWholesalePrice) && pWholesalePrice >= 0 ? pWholesalePrice : pSellPrice,
              min_wholesale_qty: !isNaN(pMinWholesaleQty) && pMinWholesaleQty >= 0 ? pMinWholesaleQty : 1,
              box_barcode: pBoxBarcode,
              box_capacity: pBoxCapacity,
              box_price: pBoxPrice,
              box_purchase_price: pBoxPurchasePrice > 0 ? pBoxPurchasePrice : null,
              retail_barcode: pRetailBarcode || effectiveBarcode,
              mid_unit_name: pMidUnitName,
              mid_barcode: pMidBarcode,
              mid_capacity: pMidCapacity,
              mid_price: pMidPrice,
              stock: (pStock !== undefined && !isNaN(pStock)) ? pStock : 0,
              min_stock: !isNaN(pMinStock) ? pMinStock : 0,
              is_active: p.isActive !== undefined ? Boolean(p.isActive) : true
            }
          });
          targetProdId = created.id;
          stats.products++;
        }

        // Sinkronisasi varian jika data produk memiliki rincian varian
        if (targetProdId && Array.isArray(p.variants) && p.variants.length > 0) {
          const varCount = await syncProductVariants(prisma, tenantId, targetProdId, p.variants);
          stats.variants = (stats.variants || 0) + (varCount || 0);
        }
      }
      notifyTenant(tenantId, 'products');
      notifyTenant(tenantId, 'categories');
    }

    // 2. Import Pelanggan
    if (Array.isArray(customers) && customers.length > 0) {
      for (const c of customers) {
        if (!c.name && !c.nama) continue;
        const cName = String(c.name || c.nama || '').trim();
        const cId = c.id ? String(c.id).trim() : null;
        const cPhone = String(c.phone || c.telepon || c.no_telp || c.no_telepon || '0').trim();
        const cAddress = String(c.address || c.alamat || '').trim();

        let existing = null;
        if (cId) {
          existing = await prisma.customer.findFirst({
            where: { tenant_id: tenantId, id: cId }
          });
        }
        if (!existing && cPhone && cPhone !== '0' && cPhone !== '-') {
          existing = await prisma.customer.findFirst({
            where: { tenant_id: tenantId, phone: cPhone }
          });
        }
        if (!existing) {
          existing = await prisma.customer.findFirst({
            where: { tenant_id: tenantId, name: { equals: cName, mode: 'insensitive' } }
          });
        }

        if (existing) {
          await prisma.customer.update({
            where: { id: existing.id },
            data: {
              name: cName,
              phone: (cPhone && cPhone !== '0' && cPhone !== '-') ? cPhone : existing.phone,
              address: cAddress || existing.address
            }
          });
          stats.updatedCustomers = (stats.updatedCustomers || 0) + 1;
        } else {
          await prisma.customer.create({
            data: {
              id: cId || undefined,
              tenant_id: tenantId,
              name: cName,
              phone: cPhone,
              address: cAddress
            }
          });
          stats.customers++;
        }
      }
      notifyTenant(tenantId, 'customers');
    }

    // 3. Import Supplier
    if (Array.isArray(suppliers) && suppliers.length > 0) {
      for (const s of suppliers) {
        if (!s.name && !s.nama) continue;
        const sName = String(s.name || s.nama || '').trim();
        const sId = s.id ? String(s.id).trim() : null;
        const sContact = String(s.contact || s.kontak || '').trim();
        const sPhone = String(s.phone || s.telepon || '').trim();
        const sTerm = Number(s.payment_term_days || s.termin || 0);
        const sPayable = Number(s.payable || s.hutang || 0);

        let existing = null;
        if (sId) {
          existing = await prisma.supplier.findFirst({
            where: { tenant_id: tenantId, id: sId }
          });
        }
        if (!existing) {
          existing = await prisma.supplier.findFirst({
            where: { tenant_id: tenantId, name: { equals: sName, mode: 'insensitive' } }
          });
        }

        if (existing) {
          await prisma.supplier.update({
            where: { id: existing.id },
            data: {
              name: sName,
              contact: sContact || existing.contact,
              phone: sPhone || existing.phone,
              payment_term_days: sTerm >= 0 ? sTerm : existing.payment_term_days,
              payable: sPayable >= 0 ? sPayable : existing.payable
            }
          });
          stats.updatedSuppliers = (stats.updatedSuppliers || 0) + 1;
        } else {
          await prisma.supplier.create({
            data: {
              id: sId || undefined,
              tenant_id: tenantId,
              name: sName,
              contact: sContact,
              phone: sPhone,
              payment_term_days: sTerm,
              payable: sPayable
            }
          });
          stats.suppliers++;
        }
      }
      notifyTenant(tenantId, 'suppliers');
    }

    // 4. Import Karyawan (Users)
    if (Array.isArray(users) && users.length > 0) {
      for (const u of users) {
        if (!u.username) continue;
        const username = String(u.username).trim().toLowerCase();
        const uId = u.id ? String(u.id).trim() : null;
        const name = String(u.name || u.nama || username).trim();
        const role = String(u.role || u.peran || 'Cashier').trim();
        const pin = String(u.pin || '123456');

        let existing = null;
        if (uId) {
          existing = await prisma.user.findFirst({
            where: { tenant_id: tenantId, id: uId }
          });
        }
        if (!existing) {
          existing = await prisma.user.findFirst({
            where: { tenant_id: tenantId, username }
          });
        }

        const shift = u.shift ? String(u.shift).toUpperCase() : 'A';
        const isActive = u.is_active !== undefined ? Boolean(u.is_active) : true;

        if (existing) {
          const updateData = { name, role, pin };
          if (u.shift) updateData.shift = shift;
          if (u.is_active !== undefined) updateData.is_active = isActive;
          if (u.password) updateData.password_hash = u.password;
          await prisma.user.update({
            where: { id: existing.id },
            data: updateData
          });
          stats.updatedUsers = (stats.updatedUsers || 0) + 1;
        } else {
          await prisma.user.create({
            data: {
              id: uId || undefined,
              tenant_id: tenantId,
              username,
              name,
              password_hash: u.password || 'admin123',
              pin,
              role,
              shift: shift,
              is_active: isActive
            }
          });
          stats.users++;
        }
      }
      notifyTenant(tenantId, 'users');
    }

    res.json({
      success: true,
      message: 'Import data berhasil diproses',
      stats
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});



// ==========================================
// ENDPOINT ANALITIK ATURAN ASOSIASI (GAMBAR III.3 PROPOSAL TA)
// ==========================================
app.get('/api/analytics/association', async (req, res) => {
  try {
    const minSupport = Math.min(0.9, Math.max(0.005, Number(req.query.minSupport ?? 0.03)));
    const minConfidence = Math.min(0.99, Math.max(0.05, Number(req.query.minConfidence ?? 0.3)));
    const daysParam = String(req.query.days ?? 'all');
    const splitMode = req.query.splitMode === 'all' ? 'all' : 'chronological_80_20';
    const onlyPositiveLift = req.query.onlyPositiveLift !== 'false';
    const minOccurrences = Math.max(1, Number(req.query.minOccurrences ?? 2));
    const useTimeDecay = req.query.useTimeDecay === 'true';

    const startDateParam = req.query.startDate ? String(req.query.startDate).trim() : '';
    const endDateParam = req.query.endDate ? String(req.query.endDate).trim() : '';

    const whereTx = { tenant_id: req.tenantId };
    if (startDateParam || endDateParam) {
      whereTx.created_at = {};
      if (startDateParam) whereTx.created_at.gte = new Date(`${startDateParam}T00:00:00.000Z`);
      if (endDateParam) whereTx.created_at.lte = new Date(`${endDateParam}T23:59:59.999Z`);
    } else if (daysParam === '30' || daysParam === '7') {
      const days = Number(daysParam);
      whereTx.created_at = { gte: new Date(Date.now() - days * 24 * 60 * 60 * 1000) };
    }

    const [transactions, products, publishedDraft, adoptionDraft] = await Promise.all([
      prisma.transaction.findMany({
        where: whereTx,
        include: {
          items: {
            include: {
              product: { select: { id: true, name: true } }
            }
          }
        },
        orderBy: { created_at: 'asc' }
      }),
      prisma.product.findMany({
        where: { tenant_id: req.tenantId, deleted_at: null },
        select: { id: true, name: true, stock: true, variants: { select: { stock: true } } }
      }),
      prisma.draft.findUnique({
        where: { tenant_id_key: { tenant_id: req.tenantId, key: 'apriori_published_rules' } }
      }),
      prisma.draft.findUnique({
        where: { tenant_id_key: { tenant_id: req.tenantId, key: 'apriori_adoption_stats' } }
      })
    ]);

    const productNameMap = {};
    for (const p of products) productNameMap[p.id] = p.name;

    const opts = {
      excludeSingleItem: true,
      onlyPositiveLift,
      splitMode,
      minSupportCountOverride: minOccurrences,
      useTimeDecay,
      recencyHalfLifeDays: 30,
    };

    const apriori = runAprioriServer(transactions, minSupport, minConfidence, productNameMap, opts);

    res.json({
      source: 'server-postgresql-prisma',
      apriori,
      publishedConfig: publishedDraft ? JSON.parse(publishedDraft.value) : null,
      adoptionStats: adoptionDraft ? JSON.parse(adoptionDraft.value) : { addedCount: 0, checkedOutCount: 0 }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Pengujian Penentuan Parameter (Min. Support 2%-10% x Min. Confidence 30%-70%) langsung dari PostgreSQL
app.get('/api/analytics/association/tuning', async (req, res) => {
  try {
    const daysParam = String(req.query.days ?? 'all');
    const startDateParam = req.query.startDate ? String(req.query.startDate).trim() : '';
    const endDateParam = req.query.endDate ? String(req.query.endDate).trim() : '';
    const minOccurrences = Math.max(1, Number(req.query.minOccurrences ?? 2));
    const useTimeDecay = req.query.useTimeDecay === 'true';
    const evalK = [1, 3, 5].includes(Number(req.query.evalK)) ? Number(req.query.evalK) : 3;

    const whereTx = { tenant_id: req.tenantId };
    if (startDateParam || endDateParam) {
      whereTx.created_at = {};
      if (startDateParam) whereTx.created_at.gte = new Date(`${startDateParam}T00:00:00.000Z`);
      if (endDateParam) whereTx.created_at.lte = new Date(`${endDateParam}T23:59:59.999Z`);
    } else if (daysParam === '30' || daysParam === '7') {
      const days = Number(daysParam);
      whereTx.created_at = { gte: new Date(Date.now() - days * 24 * 60 * 60 * 1000) };
    }

    const [transactions, products] = await Promise.all([
      prisma.transaction.findMany({
        where: whereTx,
        include: { items: { include: { product: { select: { id: true, name: true } } } } },
        orderBy: { created_at: 'asc' }
      }),
      prisma.product.findMany({
        where: { tenant_id: req.tenantId, deleted_at: null },
        select: { id: true, name: true }
      })
    ]);

    const productNameMap = {};
    for (const p of products) productNameMap[p.id] = p.name;

    const rows = runParameterTuningSweepServer(
      transactions,
      [2, 3, 5, 8, 10],
      [30, 50, 70],
      productNameMap,
      {
        excludeSingleItem: true,
        onlyPositiveLift: true,
        splitMode: 'chronological_80_20',
        minSupportCountOverride: minOccurrences,
        useTimeDecay,
        recencyHalfLifeDays: 30,
      },
      evalK
    );

    res.json({ source: 'server-postgresql-prisma', evalK, rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/analytics/association/published', async (req, res) => {
  try {
    const [publishedDraft, adoptionDraft] = await Promise.all([
      prisma.draft.findUnique({
        where: { tenant_id_key: { tenant_id: req.tenantId, key: 'apriori_published_rules' } }
      }),
      prisma.draft.findUnique({
        where: { tenant_id_key: { tenant_id: req.tenantId, key: 'apriori_adoption_stats' } }
      })
    ]);
    res.json({
      publishedConfig: publishedDraft ? JSON.parse(publishedDraft.value) : null,
      adoptionStats: adoptionDraft ? JSON.parse(adoptionDraft.value) : { addedCount: 0, checkedOutCount: 0 }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/analytics/association/publish', async (req, res) => {
  try {
    const config = req.body || {};
    config.rules = Array.isArray(config.rules) ? config.rules.filter(r => Number(r.lift) > 1.0) : [];
    config.syncedFromServer = true;

    await prisma.draft.upsert({
      where: { tenant_id_key: { tenant_id: req.tenantId, key: 'apriori_published_rules' } },
      update: { value: JSON.stringify(config) },
      create: { tenant_id: req.tenantId, key: 'apriori_published_rules', value: JSON.stringify(config) }
    });

    // Simpan juga ke tabel relasional apriori_runs & association_rules (Tabel III.5 Proposal TA) secara aman
    try {
      if (prisma.aprioriRun && prisma.associationRule) {
        const run = await prisma.aprioriRun.create({
          data: {
            tenant_id: req.tenantId,
            min_support: Number(config.minSupportPct || 3) / 100,
            min_confidence: Number(config.minConfidencePct || 30) / 100,
            min_lift: 1.0,
            train_count: Number(config.analyzedTransactions || 0),
            test_count: Number(config.testTransactions || 0),
            eval_k: Number(config.evalK || 3),
            hit_rate_k: Number(config.hitRateK || 0),
            precision_k: Number(config.precisionK || 0),
            recall_k: Number(config.recallK || 0),
            f1_score_k: Number(config.f1ScoreK || 0),
            cutoff_start: config.startDate ? new Date(`${config.startDate}T00:00:00.000Z`) : null,
            cutoff_end: config.endDate ? new Date(`${config.endDate}T23:59:59.999Z`) : null,
          }
        });
        // Nonaktifkan aturan lama tenant ini, lalu simpan aturan baru
        await prisma.associationRule.updateMany({
          where: { tenant_id: req.tenantId, is_active_pos: true },
          data: { is_active_pos: false }
        });
        if (config.rules.length > 0) {
          await prisma.associationRule.createMany({
            data: config.rules.map(r => ({
              run_id: run.id,
              tenant_id: req.tenantId,
              antecedent_ids: JSON.stringify(r.antecedent || []),
              consequent_id: String((r.consequent && r.consequent[0]) || ''),
              support: Number(r.support || 0),
              confidence: Number(r.confidence || 0),
              lift_ratio: Number(r.lift || 0),
              test_hit_count: Number(r.testMatchCount || 0),
              is_active_pos: true,
            }))
          });
        }
      }
    } catch (dbErr) {
      console.warn('[Apriori] Relational table persist skipped (schema not pushed yet):', dbErr.message);
    }

    const io = getIo();
    if (io) {
      io.to(req.tenantId).emit('association_rules_updated', config);
    }
    res.json({ success: true, publishedConfig: config });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/analytics/association/track-adoption', async (req, res) => {
  try {
    const { addedIncrement = 0, checkedOutIncrement = 0 } = req.body || {};
    const existing = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: req.tenantId, key: 'apriori_adoption_stats' } }
    });
    const prev = existing ? JSON.parse(existing.value) : { addedCount: 0, checkedOutCount: 0 };
    const next = {
      addedCount: (Number(prev.addedCount) || 0) + Number(addedIncrement || 0),
      checkedOutCount: (Number(prev.checkedOutCount) || 0) + Number(checkedOutIncrement || 0),
      updatedAt: new Date().toISOString()
    };
    await prisma.draft.upsert({
      where: { tenant_id_key: { tenant_id: req.tenantId, key: 'apriori_adoption_stats' } },
      update: { value: JSON.stringify(next) },
      create: { tenant_id: req.tenantId, key: 'apriori_adoption_stats', value: JSON.stringify(next) }
    });
    const io = getIo();
    if (io) {
      io.to(req.tenantId).emit('association_adoption_updated', next);
    }
    res.json(next);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// ENDPOINT PAKET BUNDLE PRODUK (TERINTEGRASI AI APRIORI)
// ==========================================
app.get('/api/analytics/bundles', async (req, res) => {
  try {
    const draft = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: req.tenantId, key: 'product_bundles' } }
    });
    const bundles = draft ? JSON.parse(draft.value) : [];
    res.json({ bundles: Array.isArray(bundles) ? bundles : [] });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/analytics/bundles', async (req, res) => {
  try {
    const bundles = Array.isArray(req.body?.bundles) ? req.body.bundles : [];
    await prisma.draft.upsert({
      where: { tenant_id_key: { tenant_id: req.tenantId, key: 'product_bundles' } },
      update: { value: JSON.stringify(bundles) },
      create: { tenant_id: req.tenantId, key: 'product_bundles', value: JSON.stringify(bundles) }
    });
    const io = getIo();
    if (io) {
      io.to(req.tenantId).emit('product_bundles_updated', bundles);
    }
    res.json({ success: true, bundles });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ==========================================
// ENDPOINT VISION AI (DETEKSI VISUAL PRODUK / RECORD SAMPEL KAMERA)
// ==========================================
async function getTenantGeminiKey(tenantId) {
  try {
    const draft = await prisma.draft.findUnique({
      where: { tenant_id_key: { tenant_id: tenantId, key: 'ai_vision_config' } }
    });
    if (draft?.value) {
      const parsed = JSON.parse(draft.value);
      const dbKey = String(parsed?.geminiApiKey || '').trim();
      if (dbKey) return { key: dbKey, source: 'database' };
    }
  } catch {
    // Fallback ke env
  }
  const envKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (envKey) return { key: envKey, source: 'env' };
  return { key: '', source: 'none' };
}

function maskApiKey(k) {
  if (!k) return '';
  if (k.length <= 10) return '••••••';
  return `${k.slice(0, 6)}••••••${k.slice(-4)}`;
}

app.get('/api/analytics/vision/config', async (req, res) => {
  try {
    const resolved = await getTenantGeminiKey(req.tenantId);
    res.json({
      configured: Boolean(resolved.key),
      source: resolved.source,
      maskedKey: maskApiKey(resolved.key)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/analytics/vision/config', async (req, res) => {
  try {
    const rawKey = String(req.body?.geminiApiKey || '').trim();
    await prisma.draft.upsert({
      where: { tenant_id_key: { tenant_id: req.tenantId, key: 'ai_vision_config' } },
      update: { value: JSON.stringify({ geminiApiKey: rawKey, updatedAt: new Date().toISOString() }) },
      create: { tenant_id: req.tenantId, key: 'ai_vision_config', value: JSON.stringify({ geminiApiKey: rawKey, updatedAt: new Date().toISOString() }) }
    });
    const resolved = await getTenantGeminiKey(req.tenantId);
    res.json({
      success: true,
      configured: Boolean(resolved.key),
      source: resolved.source,
      maskedKey: maskApiKey(resolved.key)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/analytics/vision/profiles', async (req, res) => {
  try {
    const [draft, resolvedKey] = await Promise.all([
      prisma.draft.findUnique({
        where: { tenant_id_key: { tenant_id: req.tenantId, key: 'vision_ai_profiles' } }
      }),
      getTenantGeminiKey(req.tenantId)
    ]);
    const profiles = draft ? JSON.parse(draft.value) : [];
    res.json({
      profiles: Array.isArray(profiles) ? profiles : [],
      hasCloudVision: Boolean(resolvedKey.key)
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/analytics/vision/profiles', async (req, res) => {
  try {
    const profiles = Array.isArray(req.body?.profiles) ? req.body.profiles : [];
    await prisma.draft.upsert({
      where: { tenant_id_key: { tenant_id: req.tenantId, key: 'vision_ai_profiles' } },
      update: { value: JSON.stringify(profiles) },
      create: { tenant_id: req.tenantId, key: 'vision_ai_profiles', value: JSON.stringify(profiles) }
    });
    const io = getIo();
    if (io) {
      io.to(req.tenantId).emit('vision_profiles_updated', profiles);
    }
    res.json({ success: true, profiles });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/analytics/vision/detect', async (req, res) => {
  try {
    const { key: apiKey } = await getTenantGeminiKey(req.tenantId);
    if (!apiKey) {
      return res.json({
        configured: false,
        message: 'GEMINI_API_KEY belum diatur. Atur di Back-Office → Pengaturan → Cloud Vision AI, atau gunakan Rekam Visual AI offline.'
      });
    }
    const { imageBase64, catalog = [] } = req.body || {};
    if (!imageBase64 || !Array.isArray(catalog) || catalog.length === 0) {
      return res.status(400).json({ error: 'imageBase64 dan catalog wajib diisi' });
    }
    const cleanBase64 = String(imageBase64).replace(/^data:image\/\w+;base64,/, '');
    const catalogLines = catalog.slice(0, 120).map(c => `- ID: ${c.id} | Nama: ${c.name} | Kategori: ${c.category || '-'}`).join('\n');
    const prompt = `Anda adalah sistem deteksi produk POS ritel. Identifikasi produk utama yang ditunjukkan pada gambar dan cocokkan dengan SATU produk paling sesuai dari katalog berikut:\n${catalogLines}\n\nBalas HANYA dalam JSON valid tanpa markdown:\n{"matchedProductId":"<ID atau null>","productName":"<Nama atau null>","confidence":0.0,"reason":"<alasan singkat bahasa Indonesia>"}`;

    const modelsToTry = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-2.5-flash'];
    let geminiRes = null;
    let lastErrTxt = '';
    for (const model of modelsToTry) {
      geminiRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(apiKey)}`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
          },
          body: JSON.stringify({
            contents: [{
              parts: [
                { text: prompt },
                { inline_data: { mime_type: 'image/jpeg', data: cleanBase64 } }
              ]
            }],
            generationConfig: { temperature: 0.1, responseMimeType: 'application/json' }
          })
        }
      );
      if (geminiRes.ok) break;
      lastErrTxt = await geminiRes.text();
    }

    if (!geminiRes || !geminiRes.ok) {
      return res.status(502).json({ configured: true, error: `Vision API error: ${lastErrTxt.slice(0, 200)}` });
    }

    const geminiData = await geminiRes.json();
    const rawText = (geminiData?.candidates?.[0]?.content?.parts?.[0]?.text || '{}')
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```$/i, '')
      .trim();
    let parsed = {};
    try {
      parsed = JSON.parse(rawText);
    } catch {
      parsed = { matchedProductId: null, productName: null, confidence: 0, reason: 'Gagal membaca respons Vision AI' };
    }
    res.json({ configured: true, ...parsed });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// Wrapper untuk middleware Vite
export const saasApiMiddleware = (req, res, next) => {
  if (req.url && (req.url.startsWith('/api/saas') || req.url.startsWith('/api/analytics'))) {
    app(req, res, (err) => {
      if (!req.url) req.url = '/';
      next(err);
    });
    return;
  }
  next();
};

export const manifestMiddleware = (req, res, next) => {
  if (req.url === '/manifest.webmanifest' || req.url === '/manifest.json') {
    prisma.tenant.findUnique({ where: { id: 'TID-DEMO-123' } }).then(async (mainTenant) => {
      let tenant = mainTenant;
      if (!tenant || tenant.name.startsWith('TID-')) {
        const customTenant = await prisma.tenant.findFirst({
          where: { NOT: { name: { startsWith: 'TID-' } } }
        });
        if (customTenant) tenant = customTenant;
      }
      const appName = tenant?.name || 'VELCO PRO SHOP';
      const manifest = {
        name: appName,
        short_name: appName,
        description: `Aplikasi Point of Sale & Back-Office ${appName}.`,
        lang: "id",
        start_url: "/",
        scope: "/",
        display: "standalone",
        orientation: "any",
        background_color: "#ffffff",
        theme_color: "#f9f9fb",
        icons: [
          { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" }
        ]
      };
      res.setHeader('Content-Type', 'application/manifest+json');
      res.end(JSON.stringify(manifest));
    }).catch(err => {
      console.error("Gagal generate manifest:", err);
      next();
    });
    return;
  }
  next();
};
