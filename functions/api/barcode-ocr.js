// =============================================================================
// AisleLooper — Cloudflare Pages Function: /api/barcode-ocr
// Ephemeral AI Vision fallback for hard-to-read barcodes, curved/glossy Costco
// meat & package labels, and Costco yellow warehouse shelf tags via Gemini Vision.
// Locked behind constant-time FAMILY_SYNC_KEY Bearer auth (strangers get 401
// with zero Gemini API calls). Images are processed in memory and NEVER stored.
//
// Required Cloudflare Pages Secrets:
//   - FAMILY_SYNC_KEY  (already configured for /api/sync)
//   - GEMINI_API_KEY   (free key from https://aistudio.google.com/apikey)
// =============================================================================

const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5 MB JSON ceiling
const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
]);

const VALID_SECTIONS = [
  'wine_beer',
  'dry_produce',
  'produce_cooler',
  'bakery',
  'meat_deli',
  'open_fridge',
  'dairy_cooler',
  'frozen',
  'pantry',
  'snacks_beverages',
  'household',
  'pharmacy_other',
];

const GEMINI_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-flash-lite-latest',
];

const BARCODE_SYSTEM_PROMPT = `You are a precision barcode, product label, and Costco Wholesale shelf-tag reader for the Southlake, TX (#669) warehouse.
Analyze the photo and extract the barcode digits, Costco item number, product name, price, and warehouse section into strict JSON.

Rules:
1. barcode: Exact digits printed beneath or encoded in any UPC-A (12 digits), UPC-E (8 digits), EAN-13 (13 digits), EAN-8 (8 digits), or Code-128 barcode (digits only, no spaces or dashes). Return "" if no barcode is visible/readable.
2. item_number: If this is a Costco warehouse shelf tag, meat/deli label, or package showing a Costco Item # (typically 5–7 digits printed at top-left or labeled "ITEM"), extract those digits only. Return "" if absent.
3. product_name: Clean, concise human-readable grocery product name including brand if visible (e.g., "Kerrygold Pure Irish Butter", "Kirkland Signature Organic Chicken Breast", "Grillo's Dill Pickles", "Poppi Prebiotic Soda"). Expand Costco abbreviations ("KS" -> "Kirkland Signature", "ORG" -> "Organic"). Return "" only if nothing about the product can be identified.
4. price: Positive dollar price shown on a Costco shelf tag or variable-weight meat/deli package sticker (e.g., 13.99), or null if no price is shown.
5. is_variable_weight: true if the barcode starts with "2" or "02" (10–13 digits) or the label is a weighed meat/poultry/seafood/deli/produce package priced per lb/kg; else false.
6. section_hint: Pick the single best Costco Southlake (#669) zone ID from:
   * wine_beer (wine, beer, seltzers)
   * dry_produce (bananas, potatoes, tomatoes, onions, avocados, apples, citrus, unrefrigerated produce)
   * produce_cooler (berries, salads, spinach, greens, herbs, grapes, mushrooms)
   * bakery (bagels, croissants, muffins, bread, cakes, cookies from bakery)
   * meat_deli (beef, chicken, pork, salmon, seafood, rotisserie chicken, prepared deli meals)
   * open_fridge (butter, hummus, tortillas, refrigerated pickles like Grillo's/Claussen, aerosol whipped cream, cookie dough, cheese, yogurt, bacon, deli lunch meat, dips, salsa)
   * dairy_cooler (milk, chocolate milk, eggs, heavy whipping cream, half & half, coffee creamer)
   * frozen (frozen fruit/veggies, ice cream, frozen meals, nuggets, pizza)
   * pantry (coffee, oils, pasta, sauces, peanut butter, honey, spices, baking, canned goods, cereals)
   * snacks_beverages (Poppi, sparkling/mineral water, bottled water, soda, chips, nuts, bars, crackers, candy)
   * household (paper towels, toilet paper, dish soap, laundry detergent, trash bags, foil, ziploc, cleaning)
   * pharmacy_other (vitamins, OTC meds, body wash/hand soap, toothpaste, personal care, pet food, batteries, clothing, seasonal)`;

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    barcode: { type: 'STRING' },
    item_number: { type: 'STRING' },
    product_name: { type: 'STRING' },
    price: { type: 'NUMBER', nullable: true },
    is_variable_weight: { type: 'BOOLEAN' },
    section_hint: { type: 'STRING', enum: VALID_SECTIONS },
  },
  required: ['barcode', 'item_number', 'product_name', 'is_variable_weight', 'section_hint'],
};

function constantTimeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const enc = new TextEncoder();
  const ab = enc.encode(a);
  const bb = enc.encode(b);
  const maxLen = Math.max(ab.length, bb.length);
  let diff = ab.length ^ bb.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (ab[i] || 0) ^ (bb[i] || 0);
  }
  return diff === 0;
}

function getCorsHeaders(request) {
  const origin = request.headers.get('Origin');
  const headers = {
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Vary': 'Origin, Authorization',
  };
  if (origin) {
    try {
      const reqUrl = new URL(request.url);
      if (origin === reqUrl.origin) {
        headers['Access-Control-Allow-Origin'] = origin;
        headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
        headers['Access-Control-Allow-Headers'] = 'Authorization, Content-Type';
        headers['Access-Control-Max-Age'] = '600';
      }
    } catch (_) {}
  }
  return headers;
}

function jsonResponse(request, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...getCorsHeaders(request),
    },
  });
}

function isAuthorized(request, env) {
  const expected = env && typeof env.FAMILY_SYNC_KEY === 'string' ? env.FAMILY_SYNC_KEY.trim() : '';
  if (!expected) return false;
  const auth = request.headers.get('Authorization') || '';
  if (!auth.startsWith('Bearer ')) return false;
  const token = auth.slice(7).trim();
  if (!token) return false;
  return constantTimeEqual(token, expected);
}

function sanitizeBarcodeResult(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const barcode = String(obj.barcode || '').replace(/\D/g, '');
  const itemNumber = String(obj.item_number || '').replace(/\D/g, '');
  const productName = String(obj.product_name || '').trim().slice(0, 120);
  const numPrice = obj.price !== null && obj.price !== undefined && obj.price !== '' ? Number(obj.price) : NaN;
  const price = Number.isFinite(numPrice) && numPrice >= 0 && numPrice < 10000
    ? Number(numPrice.toFixed(2))
    : null;

  const vwFromCode = (barcode.length === 13 && barcode.startsWith('02')) ||
    (barcode.length >= 10 && barcode.length <= 13 && barcode[0] === '2');
  const isVariableWeight = Boolean(obj.is_variable_weight) || vwFromCode;

  const sectionHint = VALID_SECTIONS.includes(obj.section_hint)
    ? obj.section_hint
    : (isVariableWeight ? 'meat_deli' : 'pantry');

  return {
    barcode: barcode.length >= 4 ? barcode : '',
    item_number: itemNumber.length >= 4 ? itemNumber : '',
    product_name: productName,
    price,
    is_variable_weight: isVariableWeight,
    section_hint: sectionHint,
  };
}

async function callGeminiBarcodeVision(apiKey, imageBase64, mimeType) {
  const payload = {
    system_instruction: {
      parts: [{ text: BARCODE_SYSTEM_PROMPT }],
    },
    contents: [
      {
        role: 'user',
        parts: [
          {
            inline_data: {
              mime_type: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
              data: imageBase64,
            },
          },
          {
            text: 'Read the barcode digits, Costco item number (if any), product name, price, and Southlake warehouse section from this photo into the requested JSON schema.',
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
    },
  };

  let lastErr = null;
  for (const model of GEMINI_MODELS) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey,
      },
      body: JSON.stringify(payload),
    });

    if (resp.ok) {
      const data = await resp.json().catch(() => null);
      const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
      if (!text) {
        lastErr = { status: 502, message: 'Empty Gemini response' };
        continue;
      }
      try {
        const parsed = JSON.parse(text);
        return { model, result: sanitizeBarcodeResult(parsed) };
      } catch (_) {
        lastErr = { status: 502, message: 'Malformed Gemini JSON response' };
        continue;
      }
    }

    const errText = await resp.text().catch(() => '');
    lastErr = { status: resp.status, message: errText.slice(0, 300) };
    if (resp.status !== 404 && resp.status !== 429 && resp.status !== 503) {
      break;
    }
  }

  const err = new Error(lastErr ? lastErr.message : 'Gemini request failed');
  err.status = lastErr ? lastErr.status : 502;
  throw err;
}

export async function onRequestOptions({ request }) {
  return new Response(null, {
    status: 204,
    headers: getCorsHeaders(request),
  });
}

export async function onRequestPost({ request, env }) {
  if (!isAuthorized(request, env)) {
    return jsonResponse(request, { error: 'unauthorized' }, 401);
  }

  const apiKey = env && typeof env.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
  if (!apiKey) {
    return jsonResponse(request, {
      error: 'ocr_not_configured',
      message: 'GEMINI_API_KEY secret is not configured in Cloudflare Pages yet.',
    }, 503);
  }

  let rawBody;
  try {
    rawBody = await request.text();
  } catch (_) {
    return jsonResponse(request, { error: 'bad_request', message: 'Could not read upload payload.' }, 400);
  }

  if (new TextEncoder().encode(rawBody).length > MAX_BODY_BYTES) {
    return jsonResponse(request, {
      error: 'payload_too_large',
      message: 'Photo is too large (max 5 MB) — try a closer or lower-resolution photo.',
    }, 413);
  }

  let body;
  try {
    body = JSON.parse(rawBody);
  } catch (_) {
    return jsonResponse(request, { error: 'invalid_json', message: 'Invalid JSON request body.' }, 400);
  }

  const mimeType = typeof body.mimeType === 'string' ? body.mimeType.toLowerCase().trim() : 'image/jpeg';
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    return jsonResponse(request, {
      error: 'unsupported_media_type',
      message: 'Unsupported image format. Please use JPEG, PNG, WebP, or HEIC.',
    }, 415);
  }

  let imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
  const commaIdx = imageBase64.indexOf(',');
  if (imageBase64.startsWith('data:') && commaIdx !== -1) {
    imageBase64 = imageBase64.slice(commaIdx + 1).trim();
  }
  if (!imageBase64 || imageBase64.length < 100) {
    return jsonResponse(request, { error: 'missing_image', message: 'No image data provided.' }, 400);
  }

  try {
    const { model, result } = await callGeminiBarcodeVision(apiKey, imageBase64, mimeType);
    return jsonResponse(request, {
      ok: true,
      model,
      ...result,
    }, 200);
  } catch (err) {
    const status = err && err.status === 429 ? 429 : 502;
    return jsonResponse(request, {
      error: status === 429 ? 'rate_limited' : 'ocr_failed',
      message: status === 429
        ? 'AI Vision rate limit hit — please retry in a few seconds.'
        : 'Could not read barcode or label from photo. Try a sharper photo or enter digits below.',
    }, status);
  }
}

export async function onRequest({ request }) {
  return jsonResponse(request, { error: 'method_not_allowed' }, 405);
}
