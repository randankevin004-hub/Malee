const PRODUCT = { id: 7, name: 'Crystal Desk Lamp', price: 1299, stock: 1 };
const FREE_SHIPPING_FROM = 3000;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });

    try {
      if (url.pathname === '/api/health' && request.method === 'GET') {
        return json({ ok: true, service: 'malee-api' }, 200, cors);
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

async function createOrder(request, env, cors) {
  if (!hasDarajaConfig(env)) return json({ error: 'M-Pesa checkout is not configured yet.' }, 503, cors);
  const input = await request.json();
  const phone = normalizePhone(input.phone);
  const quantity = Number(input.quantity || 1);
  if (!phone || !Number.isInteger(quantity) || quantity < 1 || quantity > PRODUCT.stock) {
    return json({ error: 'The phone number or quantity is invalid.' }, 400, cors);
  }
  const customer = {
    name: cleanText(input.name, 100), county: cleanText(input.county, 80),
    town: cleanText(input.town, 100), address: cleanText(input.address, 240)
  };
  if (Object.values(customer).some(value => !value)) return json({ error: 'Complete all delivery details.' }, 400, cors);

  const subtotal = PRODUCT.price * quantity;
  const amount = env.DARAJA_ENV === 'sandbox'
    ? Math.max(1, Math.floor(Number(env.SANDBOX_TEST_AMOUNT) || 10))
    : subtotal + (subtotal >= FREE_SHIPPING_FROM ? 0 : 200);
  const orderId = `MAL-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
  const accessToken = randomToken();
  const callbackToken = randomToken();
  const accessTokenHash = await sha256(accessToken);
  const baseUrl = (env.API_PUBLIC_URL || new URL(request.url).origin).replace(/\/$/, '');

  await env.DB.prepare(`INSERT INTO orders
    (order_id, access_token_hash, callback_token, product_id, quantity, amount, customer_name, phone, county, town, address)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(orderId, accessTokenHash, callbackToken, PRODUCT.id, quantity, amount,
      customer.name, phone, customer.county, customer.town, customer.address).run();

  try {
    const result = await initiateStkPush(env, {
      phone, amount, orderId,
      callbackUrl: `${baseUrl}/api/mpesa/callback?token=${encodeURIComponent(callbackToken)}`
    });
    await env.DB.prepare(`UPDATE orders SET checkout_request_id = ?, merchant_request_id = ?, updated_at = CURRENT_TIMESTAMP WHERE order_id = ?`)
      .bind(result.CheckoutRequestID, result.MerchantRequestID, orderId).run();
    const customerMessage = env.DARAJA_ENV === 'production'
      ? 'Check your phone and approve the M-Pesa payment request.'
      : 'Sandbox request accepted. Waiting for Daraja to return the simulated payment result.';
    return json({ orderId, accessToken, status: 'pending', amount, customerMessage, sandbox: env.DARAJA_ENV !== 'production' }, 201, cors);
  } catch (error) {
    await env.DB.prepare(`UPDATE orders SET status = 'failed', updated_at = CURRENT_TIMESTAMP WHERE order_id = ?`).bind(orderId).run();
    return json({ error: error.message || 'Could not start the M-Pesa payment request.' }, 502, cors);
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
    TransactionDesc: `MALEE ${PRODUCT.name}`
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
    await env.DB.prepare(`UPDATE orders SET status = 'failed', failure_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE order_id = ? AND status = 'pending'`)
      .bind(failureReason, order.order_id).run();
    console.warn('Sandbox STK request failed', order.order_id, Number(callback.ResultCode), failureReason);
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
  await env.DB.prepare(`UPDATE orders SET status = 'paid', mpesa_receipt = ?, updated_at = CURRENT_TIMESTAMP WHERE order_id = ? AND status = 'pending'`)
    .bind(receipt, order.order_id).run();
  return json({ ResultCode: 0, ResultDesc: 'Callback acknowledged' }, 200, cors);
}

async function getOrder(url, env, cors) {
  const orderId = decodeURIComponent(url.pathname.slice('/api/orders/'.length));
  const token = url.searchParams.get('token') || '';
  const order = await env.DB.prepare(`SELECT order_id, product_id, quantity, amount, status, failure_reason, created_at FROM orders
    WHERE order_id = ? AND access_token_hash = ?`).bind(orderId, await sha256(token)).first();
  if (!order) return json({ error: 'Order not found.' }, 404, cors);
  return json(order, 200, cors);
}

async function getReviews(url, env, cors) {
  const productId = Number(url.searchParams.get('productId'));
  if (productId !== PRODUCT.id) return json({ average: 0, count: 0, reviews: [] }, 200, cors);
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
  if (!orderId || !token || productId !== PRODUCT.id || !Number.isInteger(rating) || rating < 1 || rating > 5 || reviewText.length < 5 || !displayName) {
    return json({ error: 'Enter a name, a 1–5 star rating, and a review of at least 5 characters.' }, 400, cors);
  }
  const order = await env.DB.prepare(`SELECT order_id FROM orders WHERE order_id = ? AND access_token_hash = ? AND status = 'paid' AND product_id = ?`)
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

function corsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const allowed = (env.ALLOWED_ORIGINS || '').split(',').map(value => value.trim()).filter(Boolean);
  const headers = new Headers({ 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400', 'Vary': 'Origin' });
  if (allowed.includes(origin)) headers.set('Access-Control-Allow-Origin', origin);
  return headers;
}

function json(value, status, headers) {
  const output = new Headers(headers);
  output.set('Content-Type', 'application/json; charset=utf-8');
  output.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(value), { status, headers: output });
}
