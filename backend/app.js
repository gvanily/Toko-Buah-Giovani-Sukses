const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const frontend = path.join(root, 'frontend');
const port = Number(process.env.PORT) || 4173;
const supabaseUrl = (process.env.SUPABASE_URL || 'https://xrkqmxhrfiudvsltdezb.supabase.co').replace(/\/$/, '');
const publishedKey = process.env.SUPABASE_PUBLISHED_KEY || 'sb_publishable_LQ-7cir8R-O4MNeu-KxRzw_Dkf0cITH';
const mimeTypes = { '.css': 'text/css; charset=utf-8', '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };

function sendJson(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  response.end(JSON.stringify(data));
}

async function readJson(request) {
  let rawBody = '';
  for await (const chunk of request) {
    rawBody += chunk;
    if (rawBody.length > 1_000_000) throw new Error('Ukuran data terlalu besar.');
  }
  return rawBody ? JSON.parse(rawBody) : {};
}

async function supabaseRequest(resource, options = {}) {
  if (!supabaseUrl || !publishedKey) {
    const error = new Error('Konfigurasi Supabase belum diatur di environment server.');
    error.status = 503;
    throw error;
  }
  const response = await fetch(`${supabaseUrl}/rest/v1/${resource}`, {
    ...options,
    headers: { apikey: publishedKey, Authorization: `Bearer ${publishedKey}`, 'Content-Type': 'application/json', ...options.headers },
  });
  const responseText = await response.text();
  const data = responseText ? JSON.parse(responseText) : null;
  if (!response.ok) {
    const error = new Error(data?.message || 'Permintaan ke Supabase gagal.');
    error.status = response.status;
    error.code = data?.code;
    throw error;
  }
  return data;
}

async function handleApi(request, response, url) {
  if (request.method === 'GET' && url.pathname === '/api/bootstrap') {
    const [products, categories, suppliers, movements, transactions] = await Promise.all([
      supabaseRequest('products?select=*,category:categories(id,name),supplier:suppliers(id,name)&order=name.asc'),
      supabaseRequest('categories?select=id,name&order=name.asc'),
      supabaseRequest('suppliers?select=id,name,phone,address&order=name.asc'),
      supabaseRequest('stock_movements?select=id,product_id,product_name,product_unit,type,quantity,stock_before,stock_after,note,created_at,product:products(name,unit)&order=created_at.desc'),
      supabaseRequest('sales_transactions?select=*,product:products(name,unit)&order=created_at.desc&limit=500').catch((error) => {
        if (['PGRST205', '42P01'].includes(error.code)) return [];
        throw error;
      }),
    ]);
    return sendJson(response, 200, { products, categories, suppliers, movements, transactions });
  }

  const productMatch = url.pathname.match(/^\/api\/products\/([^/]+)$/);
  if (url.pathname === '/api/products' && request.method === 'POST' || productMatch && request.method === 'PUT') {
    const body = await readJson(request);
    if (!body.name?.trim() || !body.category_id || !body.unit?.trim()) {
      return sendJson(response, 400, { error: 'Nama, kategori, dan satuan wajib diisi.' });
    }
    const product = {
      name: body.name.trim(), sku: body.sku?.trim() || null, category_id: body.category_id,
      supplier_id: body.supplier_id || null, unit: body.unit.trim(),
      min_stock: Math.max(0, Number(body.min_stock) || 0),
      purchase_price: Math.max(0, Number(body.purchase_price) || 0),
      selling_price: Math.max(0, Number(body.selling_price) || 0),
    };
    if (!productMatch) product.stock = 0;
    const resource = productMatch ? `products?id=eq.${encodeURIComponent(productMatch[1])}&select=*` : 'products?select=*';
    const result = await supabaseRequest(resource, {
      method: productMatch ? 'PATCH' : 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(product),
    });
    if (!result?.length) return sendJson(response, 404, { error: 'Produk tidak ditemukan.' });
    return sendJson(response, productMatch ? 200 : 201, result[0]);
  }

  if (productMatch && request.method === 'DELETE') {
    const result = await supabaseRequest(`products?id=eq.${encodeURIComponent(productMatch[1])}`, {
      method: 'DELETE', headers: { Prefer: 'return=representation' },
    });
    if (!result?.length) return sendJson(response, 404, { error: 'Produk tidak ditemukan.' });
    return sendJson(response, 200, { id: productMatch[1] });
  }

  const collectionRoutes = [
    { path: '/api/suppliers', table: 'suppliers', fields: ['name', 'phone', 'address'], required: ['name'] },
    { path: '/api/categories', table: 'categories', fields: ['name'], required: ['name'] },
  ];
  for (const route of collectionRoutes) {
    const match = url.pathname.match(new RegExp(`^${route.path}/([^/]+)$`));
    if (url.pathname !== route.path && !match) continue;
    if (!['POST', 'PUT', 'DELETE'].includes(request.method)) continue;
    if (request.method === 'DELETE') {
      if (!match) return sendJson(response, 405, { error: 'Metode tidak diizinkan.' });
      const result = await supabaseRequest(`${route.table}?id=eq.${encodeURIComponent(match[1])}`, {
        method: 'DELETE', headers: { Prefer: 'return=representation' },
      });
      if (!result?.length) return sendJson(response, 404, { error: 'Data tidak ditemukan.' });
      return sendJson(response, 200, { id: match[1] });
    }
    if (request.method === 'PUT' && !match || request.method === 'POST' && match) return sendJson(response, 405, { error: 'Metode tidak diizinkan.' });
    const body = await readJson(request);
    if (route.required.some((field) => !body[field]?.trim())) {
      return sendJson(response, 400, { error: 'Nama wajib diisi.' });
    }
    const payload = Object.fromEntries(route.fields.map((field) => [field, body[field]?.trim() || null]));
    const resource = match ? `${route.table}?id=eq.${encodeURIComponent(match[1])}&select=*` : `${route.table}?select=*`;
    const result = await supabaseRequest(resource, {
      method: match ? 'PATCH' : 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(payload),
    });
    if (!result?.length) return sendJson(response, 404, { error: 'Data tidak ditemukan.' });
    return sendJson(response, match ? 200 : 201, result[0]);
  }

  if (request.method === 'POST' && url.pathname === '/api/movements') {
    const body = await readJson(request);
    const quantity = Number(body.quantity);
    if (!body.product_id || !['masuk', 'keluar', 'penyesuaian', 'retur'].includes(body.type) || !Number.isInteger(quantity) || quantity < 1) {
      return sendJson(response, 400, { error: 'Produk, jenis mutasi, dan jumlah bilangan bulat positif wajib diisi.' });
    }
    const result = await supabaseRequest('rpc/record_stock_movement', {
      method: 'POST',
      body: JSON.stringify({ p_product_id: body.product_id, p_type: body.type, p_quantity: quantity, p_note: body.note?.trim() || null }),
    });
    return sendJson(response, 201, { id: result });
  }

  if (request.method === 'POST' && url.pathname === '/api/stocktakes') {
    const body = await readJson(request);
    const countedStock = Number(body.counted_stock);
    if (!body.product_id || !Number.isInteger(countedStock) || countedStock < 0) {
      return sendJson(response, 400, { error: 'Produk dan hasil hitung bilangan bulat nol atau lebih wajib diisi.' });
    }
    const result = await supabaseRequest('rpc/record_stocktake', {
      method: 'POST',
      body: JSON.stringify({
        p_product_id: body.product_id,
        p_counted_stock: countedStock,
        p_note: body.note?.trim() || null,
      }),
    });
    return sendJson(response, 201, { id: result });
  }

  if (request.method === 'POST' && url.pathname === '/api/transactions') {
    const body = await readJson(request);
    const quantity = Number(body.quantity);
    const unitPrice = Number(body.unit_price);
    if (!body.product_id || !Number.isInteger(quantity) || quantity < 1 || !Number.isFinite(unitPrice) || unitPrice < 0 || !['Cash', 'Transfer', 'QRIS'].includes(body.payment_method)) {
      return sendJson(response, 400, { error: 'Produk, jumlah, harga, dan metode pembayaran harus valid.' });
    }
    const result = await supabaseRequest('rpc/record_sale', {
      method: 'POST',
      body: JSON.stringify({
        p_product_id: body.product_id,
        p_quantity: quantity,
        p_unit_price: unitPrice,
        p_payment_method: body.payment_method,
        p_note: body.note?.trim() || null,
      }),
    });
    return sendJson(response, 201, { id: result });
  }

  sendJson(response, 404, { error: 'Rute API tidak ditemukan.' });
}

const server = http.createServer(async (request, response) => {
  const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
  if (url.pathname.startsWith('/api/')) {
    try {
      await handleApi(request, response, url);
    } catch (error) {
      sendJson(response, error.status || 500, { error: error.message || 'Terjadi kesalahan pada server.' });
    }
    return;
  }
  const publicFiles = new Map([['/', 'index.html'], ['/index.html', 'index.html'], ['/styles.css', 'styles.css'], ['/app.js', 'app.js']]);
  const fileName = publicFiles.get(url.pathname);
  if (!fileName) {
    response.writeHead(404);
    response.end('Tidak ditemukan.');
    return;
  }
  const filePath = path.join(frontend, fileName);
  fs.readFile(filePath, (error, content) => {
    if (error) {
      response.writeHead(500);
      response.end('Gagal memuat aplikasi.');
      return;
    }
    response.writeHead(200, { 'Content-Type': mimeTypes[path.extname(filePath)] });
    response.end(content);
  });
});

server.listen(port, () => {
  console.log(`Giovani Sukses berjalan di http://localhost:${port}`);
  if (!supabaseUrl || !publishedKey) console.warn('Atur SUPABASE_URL dan SUPABASE_PUBLISHED_KEY sebelum menggunakan API.');
});