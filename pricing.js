// =============================================================================
// Club Shopper — Price, Availability, Comparison & List-Share Engine
// Zero-build classic script attaching to window.ClubShopper
// =============================================================================

(function (root) {
  'use strict';

  const CS = (root.ClubShopper = root.ClubShopper || {});

  // ---------------------------------------------------------------------------
  // 1. INTEGER-CENT & FORMATTING HELPERS
  // ---------------------------------------------------------------------------

  function toCents(val) {
    if (val === null || val === undefined || val === '' || typeof val === 'boolean') {
      return null;
    }
    const num = Number(val);
    if (!Number.isFinite(num)) return null;
    const cents = Math.round((num + (num >= 0 ? 1e-9 : -1e-9)) * 100);
    return cents === 0 ? 0 : cents;
  }

  function fromCents(cents) {
    if (cents === null || cents === undefined || typeof cents === 'boolean') return null;
    const n = Number(cents);
    if (!Number.isFinite(n)) return null;
    const val = Number((n / 100).toFixed(2));
    return val === 0 ? 0 : val;
  }

  function formatMoney(val) {
    if (val === null || val === undefined || val === '' || typeof val === 'boolean') {
      return '—';
    }
    const num = Number(val);
    if (!Number.isFinite(num)) return '—';
    const clean = Math.abs(num) < 0.0005 ? 0 : num;
    return (clean < 0 ? '-$' : '$') + Math.abs(clean).toFixed(2);
  }

  function parsePriceInput(rawStr) {
    if (rawStr === null || rawStr === undefined) {
      return { valid: false, value: null };
    }
    let s = String(rawStr).trim();
    if (!s) return { valid: false, value: null };

    // Strip leading/trailing currency symbols and inner whitespace around '$'
    s = s.replace(/^\$\s*/, '').replace(/\s*\$$/, '').trim();
    if (!s) return { valid: false, value: null };

    // Reject negative signs or any unexpected characters
    if (/[^0-9.,]/.test(s)) {
      return { valid: false, value: null };
    }

    const hasComma = s.includes(',');
    const hasDot = s.includes('.');

    if (hasComma && hasDot) {
      const lastComma = s.lastIndexOf(',');
      const lastDot = s.lastIndexOf('.');
      if (lastComma > lastDot) {
        // European style: 1.234,56
        s = s.replace(/\./g, '').replace(',', '.');
      } else {
        // US style: 1,234.56
        s = s.replace(/,/g, '');
      }
    } else if (hasComma) {
      const parts = s.split(',');
      if (parts.length === 2 && parts[1].length >= 1 && parts[1].length <= 2) {
        // Decimal comma: 12,99 or 12,5
        s = parts[0] + '.' + parts[1];
      } else if (/^\d{1,3}(,\d{3})+$/.test(s)) {
        // Thousands separator: 1,200
        s = s.replace(/,/g, '');
      } else {
        return { valid: false, value: null };
      }
    }

    // Must be a clean non-negative decimal string
    if (!/^(\d+(\.\d*)?|\.\d+)$/.test(s)) {
      return { valid: false, value: null };
    }

    const num = Number(s);
    if (!Number.isFinite(num) || num < 0 || num > 99999.99) {
      return { valid: false, value: null };
    }

    const cents = toCents(num);
    if (cents === null || cents < 0) {
      return { valid: false, value: null };
    }

    return { valid: true, value: fromCents(cents) };
  }

  // ---------------------------------------------------------------------------
  // 2. NORMALIZATION, AVAILABILITY & PRICE OVERRIDE HELPERS
  // ---------------------------------------------------------------------------

  function _normalizeKey(str) {
    if (typeof CS.normalizeKey === 'function') {
      return CS.normalizeKey(str);
    }
    return String(str || '')
      .toLowerCase()
      .replace(/\([^)]*\)/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function _singularizeKey(norm) {
    if (typeof CS.singularizeKey === 'function') {
      return CS.singularizeKey(norm);
    }
    if (!norm) return '';
    return norm
      .split(' ')
      .map((w) => {
        if (w.length <= 3) return w;
        if (/(?:us|ss|is|os)$/.test(w)) return w;
        if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
        if (/(?:ches|shes|xes|zes|oes)$/.test(w) && w.length > 4) return w.slice(0, -2);
        if (w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
        return w;
      })
      .join(' ');
  }

  function _keysMatch(normA, normB) {
    if (!normA || !normB) return false;
    if (normA === normB) return true;
    const sA = _singularizeKey(normA);
    const sB = _singularizeKey(normB);
    return Boolean(sA && sB && sA === sB);
  }

  function _lookupMem(dictObj, norm) {
    if (!dictObj || typeof dictObj !== 'object' || !norm) {
      return { found: false, key: null, value: undefined };
    }
    if (Object.prototype.hasOwnProperty.call(dictObj, norm)) {
      return { found: true, key: norm, value: dictObj[norm] };
    }
    const sing = _singularizeKey(norm);
    if (sing && Object.prototype.hasOwnProperty.call(dictObj, sing)) {
      return { found: true, key: sing, value: dictObj[sing] };
    }
    if (sing) {
      const keys = Object.keys(dictObj);
      for (let i = 0; i < keys.length; i++) {
        if (_singularizeKey(keys[i]) === sing) {
          return { found: true, key: keys[i], value: dictObj[keys[i]] };
        }
      }
    }
    if (typeof CS.lookupCustomDict === 'function') {
      const res = CS.lookupCustomDict(dictObj, norm);
      if (res !== undefined && res !== null) {
        return { found: true, key: norm, value: res };
      }
    }
    return { found: false, key: null, value: undefined };
  }

  function isItemAvailable(item, storeId, availMem) {
    if (!item || !storeId) return true;
    const norm = _normalizeKey(item.name);
    const storeAvail = availMem && availMem[storeId];
    const mem = _lookupMem(storeAvail, norm);
    if (mem.found) {
      return mem.value !== false;
    }
    if (item.avail && item.avail[storeId] === false) {
      return false;
    }
    return true;
  }

  function getEffectivePrice(item, storeId, priceMem) {
    const qty = Math.max(1, Math.round(Number(item && item.qty) || 1));
    const norm = _normalizeKey(item && item.name);
    const storeMem = priceMem && priceMem[storeId];
    const mem = _lookupMem(storeMem, norm);

    let unitCents = null;
    let isSaved = false;

    if (mem.found) {
      const rawMem =
        mem.value && typeof mem.value === 'object'
          ? mem.value.price !== undefined
            ? mem.value.price
            : mem.value.p
          : mem.value;
      const c = toCents(rawMem);
      if (c !== null && c >= 0) {
        unitCents = c;
        isSaved = true;
      }
    }

    if (!isSaved) {
      const rawItemPrice = item && item.prices ? item.prices[storeId] : null;
      const c = toCents(rawItemPrice);
      if (c !== null && c >= 0) {
        unitCents = c;
      }
    }

    const isUnknown = unitCents === null;
    const unitPrice = isUnknown ? null : fromCents(unitCents);
    const lineCents = isUnknown ? null : unitCents * qty;
    const lineTotal = isUnknown ? null : fromCents(lineCents);

    return {
      unitPrice,
      lineTotal,
      unitCents,
      lineCents,
      isSaved,
      isUnknown
    };
  }

  function _getBaselinePrice(item, storeId) {
    if (item && item.dictPrices && Object.prototype.hasOwnProperty.call(item.dictPrices, storeId)) {
      const c = toCents(item.dictPrices[storeId]);
      return c !== null && c >= 0 ? fromCents(c) : null;
    }
    if (item && typeof CS.lookupDictionary === 'function') {
      const match = CS.lookupDictionary(item.name);
      if (match && match.entry && match.entry[storeId] !== undefined) {
        const c = toCents(match.entry[storeId]);
        return c !== null && c >= 0 ? fromCents(c) : null;
      }
    }
    return null;
  }

  function syncPriceOverride(items, priceMem, storeId, normKey, newUnitPrice) {
    const key = _normalizeKey(normKey);
    const list = Array.isArray(items) ? items : [];
    const storeMem = priceMem && storeId ? (priceMem[storeId] = priceMem[storeId] || {}) : null;

    // Reset override when newUnitPrice is null/undefined
    if (newUnitPrice === null || newUnitPrice === undefined) {
      if (storeMem && key) {
        Object.keys(storeMem).forEach((k) => {
          if (_keysMatch(k, key)) {
            delete storeMem[k];
          }
        });
      }
      let updatedCount = 0;
      list.forEach((item) => {
        if (!item) return;
        const itemNorm = _normalizeKey(item.name);
        if (key && _keysMatch(itemNorm, key)) {
          if (!item.prices) item.prices = { costco: null, sams: null };
          item.prices[storeId] = _getBaselinePrice(item, storeId);
          updatedCount++;
        }
      });
      return { updatedCount, value: null };
    }

    const cents = toCents(newUnitPrice);
    if (cents === null || cents < 0) {
      return { updatedCount: 0, value: null };
    }
    const cleanVal = fromCents(cents);

    if (storeMem && key) {
      // Remove any plural/singular alias so one canonical key owns the override
      Object.keys(storeMem).forEach((k) => {
        if (k !== key && _keysMatch(k, key)) {
          delete storeMem[k];
        }
      });
      storeMem[key] = cleanVal;
    }

    let updatedCount = 0;
    list.forEach((item) => {
      if (!item) return;
      const itemNorm = _normalizeKey(item.name);
      if (key && _keysMatch(itemNorm, key)) {
        if (!item.prices) item.prices = { costco: null, sams: null };
        item.prices[storeId] = cleanVal;
        updatedCount++;
      }
    });

    return { updatedCount, value: cleanVal };
  }

  // ---------------------------------------------------------------------------
  // 3. COMPARISON ENGINE (APPLES-TO-APPLES & PRICE DRIVERS)
  // ---------------------------------------------------------------------------

  function _isMeaningfulGap(gapCents, maxLineCents) {
    if (gapCents <= 0) return false;
    if (gapCents >= 100) return true; // >= $1.00
    if (maxLineCents > 0 && gapCents / maxLineCents >= 0.1) return true; // >= 10%
    return false;
  }

  function computeComparison(items, priceMem, availMem) {
    const list = Array.isArray(items) ? items : [];
    const pMem = priceMem || {};
    const aMem = availMem || {};

    let costcoTotalCents = 0;
    let samsTotalCents = 0;
    let comparableCostcoCents = 0;
    let comparableSamsCents = 0;
    let costcoAvailCount = 0;
    let samsAvailCount = 0;
    let comparableCount = 0;
    let unpricedCount = 0;
    let unavailableAnyCount = 0;

    const rows = [];
    const driverCandidates = [];

    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item) continue;

      const cAvail = isItemAvailable(item, 'costco', aMem);
      const sAvail = isItemAvailable(item, 'sams', aMem);

      if (cAvail) costcoAvailCount++;
      if (sAvail) samsAvailCount++;
      if (!cAvail || !sAvail) unavailableAnyCount++;

      const cEff = getEffectivePrice(item, 'costco', pMem);
      const sEff = getEffectivePrice(item, 'sams', pMem);

      if (cAvail && !cEff.isUnknown) costcoTotalCents += cEff.lineCents;
      if (sAvail && !sEff.isUnknown) samsTotalCents += sEff.lineCents;

      const cMissingPrice = cAvail && cEff.isUnknown;
      const sMissingPrice = sAvail && sEff.isUnknown;
      if (cMissingPrice || sMissingPrice) {
        unpricedCount++;
      }

      let rowWinner = null;
      if (cAvail && sAvail && !cEff.isUnknown && !sEff.isUnknown) {
        comparableCount++;
        comparableCostcoCents += cEff.lineCents;
        comparableSamsCents += sEff.lineCents;

        const gapCents = Math.abs(cEff.lineCents - sEff.lineCents);
        const maxLineCents = Math.max(cEff.lineCents, sEff.lineCents);
        if (_isMeaningfulGap(gapCents, maxLineCents)) {
          rowWinner = cEff.lineCents < sEff.lineCents ? 'costco' : 'sams';
          driverCandidates.push({
            name: item.name,
            diff: fromCents(gapCents),
            _diffCents: gapCents,
            cheaperStore: rowWinner,
            costcoLine: cEff.lineTotal,
            samsLine: sEff.lineTotal
          });
        }
      }

      const cTag = item.tags && item.tags.costco ? String(item.tags.costco).trim() : '';
      const sTag = item.tags && item.tags.sams ? String(item.tags.sams).trim() : '';
      const sharedTag =
        cTag && cTag === sTag && cTag.toLowerCase() !== 'unpriced' ? cTag : null;

      let sizeDiff = item.sizeDiff ? String(item.sizeDiff).trim() : null;
      if (!sizeDiff && item.sizeDiff === undefined && typeof CS.lookupDictionary === 'function') {
        const match = CS.lookupDictionary(item.name);
        if (match && match.entry && match.entry.sizeDiff) {
          sizeDiff = String(match.entry.sizeDiff).trim();
        }
      }

      rows.push({
        item,
        costco: {
          avail: cAvail,
          unitPrice: cEff.unitPrice,
          lineTotal: cEff.lineTotal,
          isSaved: cEff.isSaved,
          isUnknown: cEff.isUnknown,
          tag: cTag
        },
        sams: {
          avail: sAvail,
          unitPrice: sEff.unitPrice,
          lineTotal: sEff.lineTotal,
          isSaved: sEff.isSaved,
          isUnknown: sEff.isUnknown,
          tag: sTag
        },
        sharedTag,
        sizeDiff,
        rowWinner
      });
    }

    const totalCount = rows.length;
    const costcoTotal = fromCents(costcoTotalCents);
    const samsTotal = fromCents(samsTotalCents);
    const comparableCostco = fromCents(comparableCostcoCents);
    const comparableSams = fromCents(comparableSamsCents);
    const diffCents = Math.abs(comparableCostcoCents - comparableSamsCents);
    const diff = fromCents(diffCents);

    let verdict;
    let cheaperStore = null;

    if (totalCount === 0) {
      verdict = 'empty';
    } else if (comparableCount === 0) {
      verdict = 'unpriced';
    } else if (diffCents < 1) {
      verdict = 'tie';
    } else {
      cheaperStore = comparableCostcoCents < comparableSamsCents ? 'costco' : 'sams';
      const minComparable = Math.min(comparableCostco, comparableSams);
      const sameThreshold = Math.max(5, minComparable * 0.05);
      verdict = diff < sameThreshold ? 'virtually_same' : cheaperStore;
    }

    const topDrivers = driverCandidates
      .sort((a, b) => b._diffCents - a._diffCents)
      .slice(0, 3)
      .map(({ name, diff: d, cheaperStore: winner, costcoLine, samsLine }) => ({
        name,
        diff: d,
        cheaperStore: winner,
        costcoLine,
        samsLine
      }));

    return {
      totalCount,
      costcoAvailCount,
      samsAvailCount,
      costcoTotal,
      samsTotal,
      comparableCostco,
      comparableSams,
      comparableCount,
      unpricedCount,
      unavailableAnyCount,
      diff,
      verdict,
      cheaperStore,
      topDrivers,
      rows
    };
  }

  // ---------------------------------------------------------------------------
  // 4. IN-STORE RUNNING TOTALS (INTEGER-CENT EXACT)
  // ---------------------------------------------------------------------------

  function computeStoreTotals(items, storeId, priceMem, availMem) {
    const list = Array.isArray(items) ? items : [];
    const pMem = priceMem || {};
    const aMem = availMem || {};

    const totalCount = list.length;
    let estCents = 0;
    let inCartCents = 0;
    let availableCount = 0;
    let checkedCount = 0;
    let unpricedCount = 0;

    for (let i = 0; i < list.length; i++) {
      const item = list[i];
      if (!item) continue;
      if (!isItemAvailable(item, storeId, aMem)) continue;

      availableCount++;
      if (item.checked) checkedCount++;

      const eff = getEffectivePrice(item, storeId, pMem);
      if (eff.isUnknown) {
        unpricedCount++;
      } else {
        estCents += eff.lineCents;
        if (item.checked) inCartCents += eff.lineCents;
      }
    }

    const remainingCents = Math.max(0, estCents - inCartCents);
    const pct = availableCount === 0 ? 0 : Math.round((checkedCount / availableCount) * 100);

    return {
      estTotal: fromCents(estCents),
      inCartTotal: fromCents(inCartCents),
      remaining: fromCents(remainingCents),
      checkedCount,
      availableCount,
      totalCount,
      unpricedCount,
      pct
    };
  }

  // ---------------------------------------------------------------------------
  // 5. COMPACT #list= URL-SAFE BASE64 ENCODER / DECODER (UTF-8 SAFE)
  // ---------------------------------------------------------------------------

  const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const B64_LOOKUP = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64_CHARS.length; i++) {
    B64_LOOKUP[B64_CHARS.charCodeAt(i)] = i;
  }
  // Accept standard base64 + / defensively as well
  B64_LOOKUP['+'.charCodeAt(0)] = 62;
  B64_LOOKUP['/'.charCodeAt(0)] = 63;

  function _utf8ToBytes(str) {
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
      let cp = str.charCodeAt(i);
      if (cp >= 0xd800 && cp <= 0xdbff && i + 1 < str.length) {
        const low = str.charCodeAt(i + 1);
        if (low >= 0xdc00 && low <= 0xdfff) {
          cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
          i++;
        }
      }
      if (cp < 0x80) {
        bytes.push(cp);
      } else if (cp < 0x800) {
        bytes.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
      } else if (cp < 0x10000) {
        bytes.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
      } else {
        bytes.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        );
      }
    }
    return bytes;
  }

  function _bytesToUtf8(bytes) {
    let out = '';
    let i = 0;
    while (i < bytes.length) {
      const b0 = bytes[i++];
      if (b0 < 0x80) {
        out += String.fromCharCode(b0);
      } else if ((b0 & 0xe0) === 0xc0) {
        if (i >= bytes.length) return null;
        const b1 = bytes[i++];
        if ((b1 & 0xc0) !== 0x80) return null;
        out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      } else if ((b0 & 0xf0) === 0xe0) {
        if (i + 1 >= bytes.length) return null;
        const b1 = bytes[i++];
        const b2 = bytes[i++];
        if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80) return null;
        out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
      } else if ((b0 & 0xf8) === 0xf0) {
        if (i + 2 >= bytes.length) return null;
        const b1 = bytes[i++];
        const b2 = bytes[i++];
        const b3 = bytes[i++];
        if ((b1 & 0xc0) !== 0x80 || (b2 & 0xc0) !== 0x80 || (b3 & 0xc0) !== 0x80) return null;
        const cp =
          ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
        if (cp > 0x10ffff) return null;
        const offset = cp - 0x10000;
        out += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
      } else {
        return null;
      }
    }
    return out;
  }

  function _base64UrlEncode(str) {
    const bytes = _utf8ToBytes(str);
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const b0 = bytes[i];
      const hasB1 = i + 1 < bytes.length;
      const hasB2 = i + 2 < bytes.length;
      const b1 = hasB1 ? bytes[i + 1] : 0;
      const b2 = hasB2 ? bytes[i + 2] : 0;
      const triple = (b0 << 16) | (b1 << 8) | b2;
      out += B64_CHARS[(triple >> 18) & 63];
      out += B64_CHARS[(triple >> 12) & 63];
      if (hasB1) out += B64_CHARS[(triple >> 6) & 63];
      if (hasB2) out += B64_CHARS[triple & 63];
    }
    return out;
  }

  function _base64UrlDecode(b64) {
    const clean = String(b64).replace(/=+$/, '');
    if (!clean || clean.length % 4 === 1) return null;
    const bytes = [];
    for (let i = 0; i < clean.length; i += 4) {
      const c0 = clean.charCodeAt(i);
      const c1 = clean.charCodeAt(i + 1);
      const hasC2 = i + 2 < clean.length;
      const hasC3 = i + 3 < clean.length;
      const c2 = hasC2 ? clean.charCodeAt(i + 2) : 65;
      const c3 = hasC3 ? clean.charCodeAt(i + 3) : 65;
      if (c0 >= 128 || c1 >= 128 || c2 >= 128 || c3 >= 128) return null;
      const v0 = B64_LOOKUP[c0];
      const v1 = B64_LOOKUP[c1];
      const v2 = hasC2 ? B64_LOOKUP[c2] : 0;
      const v3 = hasC3 ? B64_LOOKUP[c3] : 0;
      if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) return null;
      const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
      bytes.push((triple >> 16) & 0xff);
      if (hasC2) bytes.push((triple >> 8) & 0xff);
      if (hasC3) bytes.push(triple & 0xff);
    }
    return _bytesToUtf8(bytes);
  }

  const MAX_LIST_HASH_LEN = 16384;
  const MAX_LIST_ITEMS = 250;
  const ALLOWED_LIST_KEYS = { n: true, q: true, nt: true, c: true };

  function encodeListHash(items) {
    if (!Array.isArray(items) || items.length === 0) return '';
    const compact = [];
    for (let i = 0; i < items.length && compact.length < MAX_LIST_ITEMS; i++) {
      const it = items[i];
      if (!it || typeof it !== 'object') continue;
      const rawName = it.name !== undefined ? it.name : it.n;
      const name = String(rawName || '').trim().slice(0, 140);
      if (!name) continue;

      const entry = { n: name };
      const rawQty = it.qty !== undefined ? it.qty : it.q;
      const qty = Math.max(1, Math.min(99, Math.round(Number(rawQty) || 1)));
      if (qty > 1) entry.q = qty;

      const rawNote = it.note !== undefined ? it.note : it.nt;
      const note = rawNote ? String(rawNote).trim().slice(0, 200) : '';
      if (note) entry.nt = note;

      const checked = Boolean(it.checked !== undefined ? it.checked : it.c);
      if (checked) entry.c = 1;

      compact.push(entry);
    }
    if (compact.length === 0) return '';
    return '#list=' + _base64UrlEncode(JSON.stringify(compact));
  }

  function decodeListHash(hashStr) {
    if (typeof hashStr !== 'string' || !hashStr) return null;
    const match = hashStr.match(/(?:^|[#&])list=([^&#]+)/);
    if (!match) return null;

    const payload = match[1];
    if (!payload || payload.length > MAX_LIST_HASH_LEN) return null;
    if (!/^[A-Za-z0-9_-]+={0,2}$/.test(payload)) return null;

    const jsonStr = _base64UrlDecode(payload);
    if (!jsonStr) return null;

    let parsed;
    try {
      parsed = JSON.parse(jsonStr);
    } catch (e) {
      return null;
    }

    if (!Array.isArray(parsed) || parsed.length === 0 || parsed.length > MAX_LIST_ITEMS) {
      return null;
    }

    const out = [];
    for (let i = 0; i < parsed.length; i++) {
      const el = parsed[i];
      if (!el || typeof el !== 'object' || Array.isArray(el)) return null;

      const keys = Object.keys(el);
      for (let k = 0; k < keys.length; k++) {
        if (!ALLOWED_LIST_KEYS[keys[k]]) return null;
      }

      if (typeof el.n !== 'string') return null;
      const name = el.n.trim();
      if (!name || name.length > 140) return null;

      let qty = 1;
      if (el.q !== undefined) {
        if (typeof el.q !== 'number' || !Number.isInteger(el.q) || el.q < 1 || el.q > 99) {
          return null;
        }
        qty = el.q;
      }

      let note = '';
      if (el.nt !== undefined) {
        if (typeof el.nt !== 'string' || el.nt.length > 200) return null;
        note = el.nt.trim();
      }

      let checked = 0;
      if (el.c !== undefined) {
        if (el.c !== 0 && el.c !== 1 && typeof el.c !== 'boolean') return null;
        checked = el.c ? 1 : 0;
      }

      out.push({ n: name, q: qty, nt: note, c: checked });
    }

    return out;
  }

  // ---------------------------------------------------------------------------
  // 6. EXPORT TO window.ClubShopper
  // ---------------------------------------------------------------------------

  CS.toCents = toCents;
  CS.fromCents = fromCents;
  CS.formatMoney = formatMoney;
  CS.parsePriceInput = parsePriceInput;
  CS.isItemAvailable = isItemAvailable;
  CS.getEffectivePrice = getEffectivePrice;
  CS.syncPriceOverride = syncPriceOverride;
  CS.computeComparison = computeComparison;
  CS.computeStoreTotals = computeStoreTotals;
  CS.encodeListHash = encodeListHash;
  CS.decodeListHash = decodeListHash;
})(typeof window !== 'undefined' ? window : globalThis);
