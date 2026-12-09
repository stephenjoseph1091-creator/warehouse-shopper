// =============================================================================
// AisleLooper — Cloudflare Pages Function: /api/receipt-ocr
// Ephemeral Costco receipt photo -> structured JSON via Gemini 2.5 Flash Vision.
// Locked behind constant-time FAMILY_SYNC_KEY Bearer auth (strangers get 401
// with zero Gemini API calls). Receipt images are processed in memory and NEVER
// stored in KV, R2, or logs.
//
// Required Cloudflare Pages Secrets:
//   - FAMILY_SYNC_KEY  (already configured for /api/sync)
//   - GEMINI_API_KEY   (free key from https://aistudio.google.com/apikey)
// =============================================================================

const MAX_BODY_BYTES = 5 * 1024 * 1024; // 5 MB JSON ceiling (~3.6 MB image)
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

const RECEIPT_SYSTEM_PROMPT = `You are a precision Costco Wholesale thermal receipt parser for the Southlake, TX (#669) warehouse.
Extract every purchased product line from the receipt photo into strict JSON.

Rules:
1. Extract purchase_date in YYYY-MM-DD format if printed on the receipt (else null).
2. Extract ONLY actual purchased products. NEVER include headers, warehouse address, member number, SUBTOTAL, TAX, TOTAL, VISA/payment lines, CHANGE, ITEMS SOLD, or standalone discount lines.
3. Costco instant savings lines like "TPD/1234567  4.00-" or negative amounts immediately after an item represent a discount on the preceding item: subtract that discount from the preceding item's price (so price reflects net paid) and DO NOT emit the discount as a separate item.
4. For each item:
   - item_number: exact Costco item number printed to the left of the item name (digits only, e.g. "1142843" or variable-weight code starting with "2" like "204918302487"). Empty string "" if unreadable/absent.
   - raw_name: the exact abbreviated product text printed on the receipt (e.g. "KS ORG BUTTER").
   - display_name: clean, concise, human-readable grocery name expanding Costco abbreviations ("KS" -> "Kirkland Signature", "ORG" -> "Organic", "CHKN"/"CHICK" -> "Chicken", "BRST" -> "Breast", "BTR" -> "Butter", "HVY WHP" -> "Heavy Whipping Cream", "WHP CRM" -> "Whipped Cream", "TORT" -> "Tortillas", "PPR TWL" -> "Paper Towels", "BATH TISS" -> "Toilet Paper", etc.).
   - price: net positive dollar price for that line (number, e.g. 13.99), or null if unreadable.
   - quantity: integer >= 1 (usually 1 unless the same item is multiplied or grouped).
   - is_variable_weight: true if priced by weight (meat, poultry, seafood, weighed produce), else false.
   - section_hint: pick the single best Costco Southlake (#669) zone ID from:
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
    purchase_date: { type: 'STRING', nullable: true },
    warehouse: { type: 'STRING', nullable: true },
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          item_number: { type: 'STRING' },
          raw_name: { type: 'STRING' },
          display_name: { type: 'STRING' },
          price: { type: 'NUMBER', nullable: true },
          quantity: { type: 'INTEGER' },
          is_variable_weight: { type: 'BOOLEAN' },
          section_hint: { type: 'STRING', enum: VALID_SECTIONS },
        },
        required: ['item_number', 'raw_name', 'display_name', 'quantity', 'is_variable_weight', 'section_hint'],
      },
    },
  },
  required: ['items'],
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

function sanitizeDate(str) {
  if (typeof str !== 'string') return null;
  const trimmed = str.trim();
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) return null;
  const y = parseInt(match[1], 10);
  const m = parseInt(match[2], 10);
  const d = parseInt(match[3], 10);
  if (y < 2000 || y > 2099 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) {
    return null;
  }
  return trimmed;
}

function sanitizeParsedReceipt(raw) {
  const obj = raw && typeof raw === 'object' ? raw : {};
  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items = [];
  for (const it of rawItems) {
    if (!it || typeof it !== 'object') continue;
    const displayName = String(it.display_name || it.raw_name || '').trim();
    if (!displayName) continue;
    const rawName = String(it.raw_name || displayName).trim();
    const itemNum = String(it.item_number || '').replace(/[^\d]/g, '');
    const price = it.price !== null && it.price !== undefined && !isNaN(Number(it.price)) && Number(it.price) >= 0
      ? Number(Number(it.price).toFixed(2))
      : null;
    const qty = Math.max(1, Math.min(99, parseInt(it.quantity, 10) || 1));
    const sectionHint = VALID_SECTIONS.includes(it.section_hint) ? it.section_hint : 'pantry';
    items.push({
      item_number: itemNum,
      raw_name: rawName,
      display_name: displayName,
      price,
      quantity: qty,
      is_variable_weight: Boolean(it.is_variable_weight),
      section_hint: sectionHint,
    });
  }
  return {
    purchase_date: sanitizeDate(obj.purchase_date),
    warehouse: typeof obj.warehouse === 'string' && obj.warehouse.trim() ? obj.warehouse.trim() : null,
    items,
  };
}

async function callGeminiVision(apiKey, imageBase64, mimeType) {
  const payload = {
    system_instruction: {
      parts: [{ text: RECEIPT_SYSTEM_PROMPT }],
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
            text: 'Extract the purchase date and every purchased grocery item from this Costco receipt into the requested JSON schema.',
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
        return { model, result: sanitizeParsedReceipt(parsed) };
      } catch (_) {
        lastErr = { status: 502, message: 'Malformed Gemini JSON response' };
        continue;
      }
    }

    const errText = await resp.text().catch(() => '');
    lastErr = { status: resp.status, message: errText.slice(0, 300) };
    // Retry fallback model only on 404/429/503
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
    return jsonResponse(request, { error: 'bad_request' }, 400);
  }

  if (new TextEncoder().encode(rawBody).length > MAX_BODY_BYTES) {
    return jsonResponse(request, {
      error: 'payload_too_large',
      message: 'Receipt photo is too large (max 5 MB) — try a slightly further or lower-resolution photo.',
    }, 413);
  }

  let body;
  try {
    body = JSON.parse(rawBody);
  } catch (_) {
    return jsonResponse(request, { error: 'invalid_json' }, 400);
  }

  const mimeType = typeof body.mimeType === 'string' ? body.mimeType.toLowerCase().trim() : 'image/jpeg';
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    return jsonResponse(request, { error: 'unsupported_media_type' }, 415);
  }

  let imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
  // Strip optional data URL prefix if client sent one
  const commaIdx = imageBase64.indexOf(',');
  if (imageBase64.startsWith('data:') && commaIdx !== -1) {
    imageBase64 = imageBase64.slice(commaIdx + 1).trim();
  }
  if (!imageBase64 || imageBase64.length < 100) {
    return jsonResponse(request, { error: 'missing_image' }, 400);
  }

  try {
    const { model, result } = await callGeminiVision(apiKey, imageBase64, mimeType);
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
        ? 'Gemini free tier rate limit hit — please retry in a few seconds.'
        : 'Could not parse receipt photo. Try a clearer, flatter photo.',
    }, status);
  }
}

export async function onRequest({ request }) {
  return jsonResponse(request, { error: 'method_not_allowed' }, 405);
}
