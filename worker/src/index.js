const FREE_SHIPPING_FROM = 3000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    try {
      if (url.pathname === '/api/health' && request.method === 'GET') {
        return json({ ok: true, service: env.DARAJA_ENV === 'production' ? 'malee-api-production' : 'malee-api' }, 200, cors);
      }
      if (url.pathname === '/api/products' && request.method === 'GET') {
        return await listProducts(env, cors, false);
      }
      if (url.pathname === '/api/admin/products' && request.method === 'GET') {
        const denied = adminGuard(request, env, cors); if (denied) return denied;
        return await listProducts(env, cors, true);
      }
      if (url.pathname === '/api/admin/products' && request.method === 'POST') {
        const denied = adminGuard(request, env, cors); if (denied) return denied;
        return await createProduct(request, env, cors);
      }
      if (url.pathname.startsWith('/api/admin/products/') && request.method === 'PUT') {
        const denied = adminGuard(request, env, cors); if (denied) return denied;
        return await updateProduct(request, url, env, cors);
      }
      if (url.pathname === '/api/admin/reviews' && request.method === 'GET') {
        const denied = adminGuard(request, env, cors); if (denied) return denied;
        return await listPendingReviews(env, cors);
      }
      if (url.pathname.startsWith('/api/admin/reviews/') && request.method === 'PATCH') {
        const denied = adminGuard(request, env, cors); if (denied) return denied;
        return await moderateReview(request, url, env, cors);
      }
      if (url.pathname === '/api/orders' && request.method === 'POST') {
        return await createOrder(request, env, cors);
      }
      if (url.pathname.startsWith('/api/orders/') && request.method === 'GET') {
        return await getOrder(url, env, cors);
      }
      if (url.pathname === '/api/mpesa/callback' && request.method === 'POST') {
        return await paymentCallback(request, env, cors);
      }
      if (url.pathname === '/api/reviews' && request.method === 'GET') {
        return await getReviews(url, env, cors);
      }
      if (url.pathname === '/api/reviews' && request.method === 'POST') {
        return await submitReview(request, env, cors);
      }
      return json({ error: 'Not found' }, 404, cors);
    } catch (error) {
      console.error('MALEE API error', error?.message || 'Unknown error');
      return json({ error: 'The request could not be completed. Please try again.' }, 500, cors);
    }
  }
};

async function listProducts(env, cors, includeInactive) {
  const rows = await env.DB.prepare(`SELECT * FROM products ${includeInactive ? '' : 'WHERE is_active = 1'} ORDER BY id DESC`).all();
  return json((rows.results || []).map(mapProduct), 200, cors);
}

function mapProduct(row) {
  let features = [];
  try { features = JSON.parse(row.features_json || '[]'); } catch {}
  return {
    id: row.id, slug: row.slug, name: row.name, cat: row.category,
    price: row.price, old: row.old_price, stock: row.stock, img: row.image,
    desc: row.description, features, active: Boolean(row.is_active)
  };
}

async function createProduct(request, env, cors) {
  const product = normalizeProduct(await request.json());
  if (product.error) return json({ error: product.error }, 400, cors);
  try {
    const result = await env.DB.prepare(`INSERT INTO products
      (slug, name, category, price, old_price, stock, image, description, features_json, is_active)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(product.slug, product.name, product.category, product.price, product.oldPrice, product.stock,
        product.image, product.description, JSON.stringify(product.features), product.isActive ? 1 : 0).run();
    const created = await env.DB.prepare('SELECT * FROM products WHERE id = ?').bind(result.meta.last_row_id).first();
    return json(mapProduct(created), 201, cors);
  } catch (error) {
    return json({ error: error.message.includes('UNIQUE') ? 'That product URL already exists.' : 'Could not save the product.' }, 409, cors);
  }
}

async function updateProduct(request, url, env, cors) {
  const id = Number(url.pathname.slice('/api/admin/products/'.length));
  if (!Number.isInteger(id) || id < 1) return json({ error: 'Invalid product ID.' }, 400, cors);
  const product = normalizeProduct(await request.json());
  if (product.error) return json({ error: product.error }, 400, cors);
  try {
    const result = await env.DB.prepare(`UPDATE products SET slug=?, name=?, category=?, price=?, old_price=?, stock=?,
      image=?, description=?, features_json=?, is_active=?, updated_at=CURRENT_TIMESTAMP WHERE id=?`)
      .bind(product.slug, product.name, product.category, product.price, product.oldPrice, product.stock,
        product.image, product.description, JSON.stringify(product.features), product.isActive ? 1 : 0, id).run();
    if (!result.meta.changes) return json({ error: 'Product not found.' }, 404, cors);
    return json(mapProduct(await env.DB.prepare('SELECT * FROM products WHERE id=?').bind(id).first()), 200, cors);
  } catch (error) {
    return json({ error: error.message.includes('UNIQUE') ? 'That product URL already exists.' : 'Could not update the product.' }, 409, cors);
  }
}

function normalizeProduct(input) {
  const name = cleanText(input.name, 100);
  const category = cleanText(input.category, 40).toLowerCase();
  const slug = (cleanText(input.slug, 100) || name.toLowerCase()).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const price = Number(input.price), stock = Number(input.stock);
  const oldValue = input.oldPrice === '' || input.oldPrice == null ? null : Number(input.oldPrice);
  const image = cleanText(input.image, 500);
  const description = cleanText(input.description, 700);
  const features = Array.isArray(input.features) ? input.features.slice(0, 8).map(value => cleanText(value, 100)).filter(Boolean) : [];
  if (!name || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(category) || !slug || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) return { error: 'Enter a product name and a valid category.' };
  if (!Number.isInteger(price) || price < 1 || !Number.isInteger(stock) || stock < 0 || stock > 100000) return { error: 'Price must be at least KSh 1 and stock must be 0 or more.' };
  if (oldValue != null && (!Number.isInteger(oldValue) || oldValue <= price)) return { error: 'The previous price must be higher than the current price, or left blank.' };
  const localImage = /^products\/[A-Za-z0-9_ .()\/-]+$/.test(image) && !image.includes('..');
  const remoteImage = /^https:\/\/[A-Za-z0-9._~:/?#\[\]@!$&()*+,;=%-]+$/.test(image);
  if (!localImage && !remoteImage) return { error: 'Use a products/ image path or an HTTPS image URL.' };
  return { name, category, slug, price, stock, oldPrice: oldValue, image, description, features, isActive: input.active !== false };
}

async function listPendingReviews(env, cors) {
  const rows = await env.DB.prepare(`SELECT r.review_id, r.order_id, r.product_id, r.display_name, r.rating, r.review_text, r.created_at, p.name AS product_name
    FROM reviews r LEFT JOIN products p ON p.id = r.product_id WHERE r.status = 'pending' ORDER BY r.created_at DESC LIMIT 100`).all();
  return json(rows.results || [], 200, cors);
}

async function moderateReview(request, url, env, cors) {
  const reviewId = Number(url.pathname.slice('/api/admin/reviews/'.length));
  const { status } = await request.json();
  if (!Number.isInteger(reviewId) || !['published', 'rejected'].includes(status)) return json({ error: 'Choose publish or reject for a valid review.' }, 400, cors);
  const result = await env.DB.prepare(`UPDATE reviews SET status=? WHERE review_id=? AND status='pending'`).bind(status, reviewId).run();
  return result.meta.changes ? json({ ok: true }, 200, cors) : json({ error: 'Pending review not found.' }, 404, cors);
}

async function createOrder(request, env, cors) {
  if (!hasDarajaConfig(env)) return json({ error: 'M-Pesa checkout is not configured yet.' }, 503, cors);
  const input = await request.json();
  const phone = normalizePhone(input.phone);
  const requestedItems = Array.isArray(input.items) ? input.items : [{ id: input.productId || 7, qty: input.quantity || 1 }];
  if (!phone || requestedItems.length < 1 || requestedItems.length > 12) return json({ error: 'Check the phone number and cart contents.' }, 400, cors);
  const seen = new Set(), items = [];
  for (const row of requestedItems) {
    const id = Number(row.id), quantity = Number(row.qty);
    if (!Number.isInteger(id) || id < 1 || !Number.isInteger(quantity) || quantity < 1 || quantity > 20 || seen.has(id)) {
      return json({ error: 'The cart contains an invalid item or quantity.' }, 400, cors);
    }
    seen.add(id);
    const product = await env.DB.prepare('SELECT id, name, price, stock, image FROM products WHERE id=? AND is_active=1').bind(id).first();
    if (!product) return json({ error: 'A product in your cart is no longer available.' }, 409, cors);
    if (product.stock < quantity) return json({ error: `${product.name} has only ${product.stock} left in stock.` }, 409, cors);
    items.push({ id, quantity, name: product.name, price: product.price, image: product.image });
  }
  const customer = {
    name: cleanText(input.name, 100), county: cleanText(input.county, 80),
    town: cleanText(input.town, 100), address: cleanText(input.address, 240)
  };
  if (Object.values(customer).some(value => !value)) return json({ error: 'Complete all delivery details.' }, 400, cors);

  const quantity = items.reduce((sum, item) => sum + item.quantity, 0);
  const subtotal = items.reduce((sum, item) => sum + item.price * item.quantity, 0);
  const amount = env.DARAJA_ENV === 'sandbox'
    ? Math.max(1, Math.floor(Number(env.SANDBOX_TEST_AMOUNT) || 10))
    : subtotal + (subtotal >= FREE_SHIPPING_FROM ? 0 : 200);
  const orderId = `MAL-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const accessToken = randomToken();
  const callbackToken = randomToken();
  const accessTokenHash = await sha256(accessToken);
  const baseUrl = (env.API_PUBLIC_URL || new URL(request.url).origin).replace(/\/$/, '');

  const reserved = [];
  try {
    for (const item of items) {
      const changed = await env.DB.prepare('UPDATE products SET stock=stock-? WHERE id=? AND is_active=1 AND stock>=?')
        .bind(item.quantity, item.id, item.quantity).run();
      if (!changed.meta.changes) throw new Error(`${item.name} just sold out. Please update your cart.`);
      reserved.push(item);
    }
    const statements = [env.DB.prepare(`INSERT INTO orders
      (order_id, access_token_hash, callback_token, product_id, quantity, amount, customer_name, phone, county, town, address)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(orderId, accessTokenHash, callbackToken, items[0].id, quantity, amount,
        customer.name, phone, customer.county, customer.town, customer.address),
      ...items.map(item => env.DB.prepare(`INSERT INTO order_items
        (order_id, product_id, product_name, image, quantity, unit_price) VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(orderId, item.id, item.name, item.image, item.quantity, item.price))];
    await env.DB.batch(statements);
    const result = await initiateStkPush(env, {
      phone, amount, orderId,
      callbackUrl: `${baseUrl}/api/mpesa/callback?token=${encodeURIComponent(callbackToken)}`
    });
    await env.DB.prepare(`UPDATE orders SET checkout_request_id = ?, merchant_request_id = ?, updated_at = CURRENT_TIMESTAMP WHERE order_id = ?`)
      .bind(result.CheckoutRequestID, result.MerchantRequestID, orderId).run();
    const customerMessage = env.DARAJA_ENV === 'production'
      ? 'Check your phone and approve the M-Pesa payment request.'
      : 'Sandbox request accepted. Waiting for Daraja to return the simulated payment result.';
    return json({ orderId, accessToken, status: 'pending', amount, customerMessage, sandbox: env.DARAJA_ENV !== 'production', items }, 201, cors);
  } catch (error) {
    await env.DB.prepare(`UPDATE orders SET status='failed', inventory_status='released', updated_at=CURRENT_TIMESTAMP WHERE order_id=? AND status='pending'`).bind(orderId).run().catch(() => {});
    await restoreStock(env, reserved).catch(() => {});
    return json({ error: error.message || 'Could not start the M-Pesa payment request.' }, 502, cors);
  }
}

async function restoreStock(env, items) {
  for (const item of items) {
    await env.DB.prepare('UPDATE products SET stock=stock+? WHERE id=?').bind(item.quantity, item.id).run();
  }
}

async function initiateStkPush(env, { phone, amount, orderId, callbackUrl }) {
  const apiRoot = env.DARAJA_ENV === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
  const basic = btoa(`${env.DARAJA_CONSUMER_KEY}:${env.DARAJA_CONSUMER_SECRET}`);
  const tokenResponse = await fetch(`${apiRoot}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${basic}` }
  });
  const tokenBody = await tokenResponse.json();
  if (!tokenResponse.ok || !tokenBody.access_token) throw new Error('Daraja authentication failed. Check the Worker credentials.');

  const timestamp = nairobiTimestamp();
  const password = btoa(`${env.DARAJA_BUSINESS_SHORTCODE}${env.DARAJA_PASSKEY}${timestamp}`);
  const payload = {
    BusinessShortCode: env.DARAJA_BUSINESS_SHORTCODE,
    Password: password,
    Timestamp: timestamp,
    TransactionType: env.DARAJA_TRANSACTION_TYPE || 'CustomerBuyGoodsOnline',
    Amount: amount,
    PartyA: phone,
    PartyB: env.MPESA_TILL_NUMBER || '4802021',
    PhoneNumber: phone,
    CallBackURL: callbackUrl,
    AccountReference: orderId,
    TransactionDesc: 'MALEE LAMP'
  };
  const response = await fetch(`${apiRoot}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenBody.access_token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const result = await response.json();
  if (!response.ok || result.ResponseCode !== '0' || !result.CheckoutRequestID) {
    throw new Error(result.errorMessage || result.ResponseDescription || 'Daraja did not accept the payment request.');
  }
  return result;
}

async function paymentCallback(request, env, cors) {
  const url = new URL(request.url);
  const callbackToken = url.searchParams.get('token');
  if (!callbackToken) return json({ ResultCode: 1, ResultDesc: 'Callback token missing' }, 400, cors);
  const body = await request.json();
  const callback = body?.Body?.stkCallback;
  if (!callback?.CheckoutRequestID) return json({ ResultCode: 1, ResultDesc: 'Invalid callback' }, 400, cors);

  const order = await env.DB.prepare(`SELECT order_id, amount, phone, status FROM orders WHERE callback_token = ? AND checkout_request_id = ?`)
    .bind(callbackToken, callback.CheckoutRequestID).first();
  if (!order) return json({ ResultCode: 0, ResultDesc: 'Callback acknowledged' }, 200, cors);
  if (order.status !== 'pending') return json({ ResultCode: 0, ResultDesc: 'Callback already processed' }, 200, cors);

  if (Number(callback.ResultCode) !== 0) {
    const failureReason = cleanText(callback.ResultDesc || `Daraja result ${callback.ResultCode}`, 240);
    const failed = await env.DB.prepare(`UPDATE orders SET status='failed', inventory_status='released', failure_reason=?, updated_at=CURRENT_TIMESTAMP WHERE order_id=? AND status='pending' AND inventory_status='reserved'`)
      .bind(failureReason, order.order_id).run();
    if (failed.meta.changes) await restoreStock(env, await getOrderItems(env, order.order_id));
    console.warn('M-Pesa STK request failed', order.order_id, Number(callback.ResultCode), failureReason);
    return json({ ResultCode: 0, ResultDesc: 'Callback acknowledged' }, 200, cors);
  }

  const metadata = Object.fromEntries((callback.CallbackMetadata?.Item || []).map(item => [item.Name, item.Value]));
  const paidAmount = Number(metadata.Amount);
  const paidPhone = normalizePhone(metadata.PhoneNumber);
  const receipt = cleanText(metadata.MpesaReceiptNumber, 40);
  if (paidAmount !== order.amount || paidPhone !== order.phone || !receipt) {
    console.error('Payment callback values did not match order', order.order_id);
    return json({ ResultCode: 0, ResultDesc: 'Callback acknowledged for manual review' }, 200, cors);
  }
  await env.DB.prepare(`UPDATE orders SET status='paid', inventory_status='committed', mpesa_receipt=?, updated_at=CURRENT_TIMESTAMP WHERE order_id=? AND status='pending' AND inventory_status='reserved'`)
    .bind(receipt, order.order_id).run();
  return json({ ResultCode: 0, ResultDesc: 'Callback acknowledged' }, 200, cors);
}

async function getOrderItems(env, orderId) {
  const result = await env.DB.prepare('SELECT product_id AS id, quantity FROM order_items WHERE order_id=?').bind(orderId).all();
  return result.results || [];
}

async function getOrder(url, env, cors) {
  const orderId = decodeURIComponent(url.pathname.slice('/api/orders/'.length));
  const token = url.searchParams.get('token') || '';
  const order = await env.DB.prepare(`SELECT order_id, product_id, quantity, amount, status, failure_reason, created_at FROM orders
    WHERE order_id = ? AND access_token_hash = ?`).bind(orderId, await sha256(token)).first();
  if (!order) return json({ error: 'Order not found.' }, 404, cors);
  order.items = await env.DB.prepare(`SELECT product_id AS id, product_name AS name, image AS img, quantity AS qty, unit_price AS price
    FROM order_items WHERE order_id=?`).bind(orderId).all().then(result => result.results || []);
  return json(order, 200, cors);
}

async function getReviews(url, env, cors) {
  const productId = Number(url.searchParams.get('productId'));
  if (!Number.isInteger(productId) || productId < 1) return json({ average: 0, count: 0, reviews: [] }, 200, cors);
  const rows = await env.DB.prepare(`SELECT display_name, rating, review_text, created_at FROM reviews
    WHERE product_id = ? AND status = 'published' ORDER BY created_at DESC LIMIT 50`).bind(productId).all();
  const reviews = rows.results || [];
  const average = reviews.length ? Math.round(reviews.reduce((sum, review) => sum + review.rating, 0) / reviews.length * 10) / 10 : 0;
  return json({ average, count: reviews.length, reviews }, 200, cors);
}

async function submitReview(request, env, cors) {
  const input = await request.json();
  const orderId = cleanText(input.orderId, 40);
  const token = String(input.accessToken || '');
  const productId = Number(input.productId);
  const rating = Number(input.rating);
  const reviewText = cleanText(input.review, 1200);
  const displayName = cleanText(input.displayName, 60);
  if (!orderId || !token || !Number.isInteger(productId) || productId < 1 || !Number.isInteger(rating) || rating < 1 || rating > 5 || reviewText.length < 5 || !displayName) {
    return json({ error: 'Enter a name, a 1–5 star rating, and a review of at least 5 characters.' }, 400, cors);
  }
  const order = await env.DB.prepare(`SELECT order_id FROM orders o WHERE order_id = ? AND access_token_hash = ? AND status = 'paid'
    AND EXISTS (SELECT 1 FROM order_items i WHERE i.order_id=o.order_id AND i.product_id=?)`)
    .bind(orderId, await sha256(token), productId).first();
  if (!order) return json({ error: 'Reviews are available after a verified purchase is paid.' }, 403, cors);
  try {
    await env.DB.prepare(`INSERT INTO reviews (order_id, product_id, display_name, rating, review_text) VALUES (?, ?, ?, ?, ?)`)
      .bind(orderId, productId, displayName, rating, reviewText).run();
  } catch {
    return json({ error: 'A review has already been submitted for this order.' }, 409, cors);
  }
  return json({ status: 'pending', message: 'Thanks. Your verified review is awaiting publication.' }, 201, cors);
}

function normalizePhone(value) {
  const digits = String(value || '').replace(/\D/g, '');
  if (/^0[17]\d{8}$/.test(digits)) return `254${digits.slice(1)}`;
  if (/^[17]\d{8}$/.test(digits)) return `254${digits}`;
  if (/^254[17]\d{8}$/.test(digits)) return digits;
  return '';
}

function nairobiTimestamp() {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Africa/Nairobi', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date());
  const part = type => parts.find(value => value.type === type).value;
  return `${part('year')}${part('month')}${part('day')}${part('hour')}${part('minute')}${part('second')}`;
}

function cleanText(value, maxLength) {
  return String(value || '').replace(/[<>\u0000-\u001f]/g, '').trim().slice(0, maxLength);
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function sha256(value) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

function hasDarajaConfig(env) {
  return Boolean(env.DARAJA_CONSUMER_KEY && env.DARAJA_CONSUMER_SECRET && env.DARAJA_PASSKEY && env.DARAJA_BUSINESS_SHORTCODE && env.API_PUBLIC_URL);
}

function isAdmin(request, env) {
  const token = request.headers.get('Authorization')?.replace(/^Bearer\s+/i, '') || '';
  if (!env.ADMIN_TOKEN || token.length !== env.ADMIN_TOKEN.length) return false;
  let difference = 0;
  for (let i = 0; i < token.length; i++) difference |= token.charCodeAt(i) ^ env.ADMIN_TOKEN.charCodeAt(i);
  return difference === 0;
}

function adminGuard(request, env, cors) {
  if (!env.ADMIN_TOKEN) return json({ error: 'Store admin is not configured yet. Add ADMIN_TOKEN to this Worker.' }, 503, cors);
  if (!isAdmin(request, env)) return json({ error: 'Admin key was not accepted.' }, 401, cors);
  return null;
}

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
  const headers = new Headers({ 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Max-Age': '86400', 'Vary': 'Origin' });
  if (allowed.includes(origin)) headers.set('Access-Control-Allow-Origin', origin);
  return headers;
}

function json(value, status, headers) {
  const output = new Headers(headers);
  output.set('Content-Type', 'application/json; charset=utf-8');
  output.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(value), { status, headers: output });
}
