// =============================================================================
// AisleLooper — Habit Inference, Urgency Cadence & Smart Autocomplete Engine
// Classic browser script attaching window.ClubShopper.Habits (zero build step)
// =============================================================================

(function (root) {
  'use strict';

  const CS = (root.ClubShopper = root.ClubShopper || {});

  const MS_PER_DAY = 86400000;
  const ROUTINE_DISMISS_DAYS = 5;
  const DUE_SOON_URGENCY_MIN = 0.85;
  const DRAFT_DUE_SOON_MIN = 0.80;
  const AUTOCOMPLETE_LIMIT = 8;

  // Match quality tiers for searchAutocomplete (higher is better)
  const MATCH_QUALITY = {
    NONE: 0,
    FUZZY: 1,
    SUBSTRING: 2,
    MULTI_TOKEN: 3,
    WORD_PREFIX: 4,
    PREFIX: 5,
    ALIAS_EXACT: 6,
    EXACT: 7
  };

  // ---------------------------------------------------------------------------
  // 1. PURE, TIMEZONE-SAFE DATE & CADENCE MATH
  // ---------------------------------------------------------------------------

  function pad2(n) {
    return n < 10 ? '0' + n : String(n);
  }

  function pad4(n) {
    const s = String(n);
    if (s.length >= 4) return s;
    return '0000'.slice(s.length) + s;
  }

  /**
   * Parses 'YYYY-MM-DD' strictly and returns UTC midnight timestamp in ms,
   * or null if invalid (rejects calendar rollovers like '2026-02-30').
   */
  function parseIsoDateUtcMs(dateStr) {
    if (typeof dateStr !== 'string') return null;
    const trimmed = dateStr.trim();
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (!match) return null;

    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    if (month < 1 || month > 12 || day < 1 || day > 31) return null;

    const utcMs = Date.UTC(year, month - 1, day);
    const check = new Date(utcMs);
    if (
      check.getUTCFullYear() !== year ||
      check.getUTCMonth() !== month - 1 ||
      check.getUTCDate() !== day
    ) {
      return null;
    }
    return utcMs;
  }

  function isValidIsoDate(dateStr) {
    return parseIsoDateUtcMs(dateStr) !== null;
  }

  /**
   * Returns 'YYYY-MM-DD' in local time.
   * Accepts optional Date, numeric timestamp, or valid 'YYYY-MM-DD' string.
   */
  function todayIso(now) {
    if (typeof now === 'string' && isValidIsoDate(now)) {
      return now.trim();
    }
    const d = now instanceof Date
      ? now
      : (now !== undefined && now !== null ? new Date(now) : new Date());
    if (Number.isNaN(d.getTime())) {
      const fallback = new Date();
      return (
        pad4(fallback.getFullYear()) +
        '-' +
        pad2(fallback.getMonth() + 1) +
        '-' +
        pad2(fallback.getDate())
      );
    }
    return (
      pad4(d.getFullYear()) +
      '-' +
      pad2(d.getMonth() + 1) +
      '-' +
      pad2(d.getDate())
    );
  }

  /**
   * Exact signed integer calendar days between dateA and dateB (dateB - dateA).
   * Completely timezone-safe and DST-proof via UTC midnight math.
   * Returns null if either input is not a valid 'YYYY-MM-DD' date.
   */
  function daysBetween(dateA, dateB) {
    const msA = parseIsoDateUtcMs(dateA);
    const msB = parseIsoDateUtcMs(dateB);
    if (msA === null || msB === null) return null;
    return Math.round((msB - msA) / MS_PER_DAY);
  }

  function sortUniqueValidDates(dates) {
    if (!Array.isArray(dates) || dates.length === 0) return [];
    const seen = Object.create(null);
    const out = [];
    for (let i = 0; i < dates.length; i++) {
      const raw = dates[i];
      if (typeof raw !== 'string') continue;
      const clean = raw.trim();
      if (!seen[clean] && isValidIsoDate(clean)) {
        seen[clean] = true;
        out.push(clean);
      }
    }
    out.sort();
    return out;
  }

  function isFinitePrice(val) {
    if (val === null || val === undefined || val === '' || typeof val === 'boolean') {
      return false;
    }
    const n = Number(val);
    return Number.isFinite(n) && n >= 0;
  }

  function roundPrice(val) {
    if (!isFinitePrice(val)) return null;
    return Number(Number(val).toFixed(2));
  }

  /**
   * Recalculates purchase_history_dates (sorted unique), last_purchased,
   * avg_interval_days (mean consecutive gap, >= 1, rounded to 1 decimal, or null if < 2),
   * and purchase_ratio on a cloned SKU object.
   */
  function recalculateSkuStats(sku, totalTripCount) {
    const base = sku && typeof sku === 'object' ? Object.assign({}, sku) : {};
    const dates = sortUniqueValidDates(base.purchase_history_dates);
    const trips = Number.isFinite(Number(totalTripCount)) && Number(totalTripCount) > 0
      ? Number(totalTripCount)
      : 0;

    const lastPurchased = dates.length > 0 ? dates[dates.length - 1] : null;

    let avgIntervalDays = null;
    if (dates.length >= 2) {
      let totalGap = 0;
      for (let i = 1; i < dates.length; i++) {
        const gap = daysBetween(dates[i - 1], dates[i]);
        totalGap += gap > 0 ? gap : 1;
      }
      const mean = totalGap / (dates.length - 1);
      avgIntervalDays = Number(Math.max(1, mean).toFixed(1));
    }

    const purchaseRatio = trips > 0 ? +(dates.length / trips).toFixed(2) : 0;

    base.purchase_history_dates = dates;
    base.last_purchased = lastPurchased;
    base.avg_interval_days = avgIntervalDays;
    base.purchase_ratio = purchaseRatio;

    return base;
  }

  // ---------------------------------------------------------------------------
  // 2. URGENCY INDEX CALCULATOR
  // ---------------------------------------------------------------------------

  function formatRoundedUrgency(rawUrgency) {
    const rounded = Number(rawUrgency.toFixed(2));
    // Guard threshold rounding so urgency >= 1.0 always matches rawUrgency >= 1.0
    if (rawUrgency < 1.0 && rounded >= 1.0) return 0.99;
    if (rawUrgency < DUE_SOON_URGENCY_MIN && rounded >= DUE_SOON_URGENCY_MIN) return 0.84;
    if (rawUrgency < DRAFT_DUE_SOON_MIN && rounded >= DRAFT_DUE_SOON_MIN) return 0.79;
    return rounded;
  }

  function _computeUrgencyDetailed(sku, todayStr) {
    const today = isValidIsoDate(todayStr) ? todayStr.trim() : todayIso();
    const safeSku = sku && typeof sku === 'object' ? sku : {};
    const isPinned = Boolean(safeSku.is_pinned_routine);

    // Derive last_purchased and avg_interval_days safely even if stats weren't precomputed
    let lastPurchased = isValidIsoDate(safeSku.last_purchased)
      ? safeSku.last_purchased.trim()
      : null;
    let avgInterval =
      safeSku.avg_interval_days !== null &&
      safeSku.avg_interval_days !== undefined &&
      Number.isFinite(Number(safeSku.avg_interval_days)) &&
      Number(safeSku.avg_interval_days) > 0
        ? Number(safeSku.avg_interval_days)
        : null;

    if (
      (lastPurchased === null || safeSku.avg_interval_days === undefined) &&
      Array.isArray(safeSku.purchase_history_dates) &&
      safeSku.purchase_history_dates.length > 0
    ) {
      const stats = recalculateSkuStats(safeSku, 0);
      if (lastPurchased === null) lastPurchased = stats.last_purchased;
      if (safeSku.avg_interval_days === undefined) avgInterval = stats.avg_interval_days;
    }

    let daysSince = null;
    if (lastPurchased !== null) {
      const rawDays = daysBetween(lastPurchased, today);
      if (rawDays !== null) {
        daysSince = rawDays < 0 ? 0 : rawDays;
      }
    }

    let rawUrgency = null;
    let urgency = null;
    if (avgInterval !== null && avgInterval > 0 && daysSince !== null) {
      rawUrgency = daysSince / avgInterval;
      urgency = formatRoundedUrgency(rawUrgency);
    }

    const isDue = rawUrgency !== null && rawUrgency >= 1.0;
    const isDueSoon = rawUrgency !== null && rawUrgency >= DUE_SOON_URGENCY_MIN && rawUrgency < 1.0;

    let statusLabel;
    if (isDue) {
      if (daysSince > avgInterval) {
        statusLabel = 'Overdue \u00b7 ' + daysSince + 'd (avg ' + avgInterval + 'd)';
      } else {
        statusLabel = 'Due \u00b7 every ' + avgInterval + 'd';
      }
    } else if (isPinned) {
      statusLabel = 'Pinned';
    } else if (isDueSoon) {
      statusLabel = 'Due soon \u00b7 ' + daysSince + 'd (avg ' + avgInterval + 'd)';
    } else if (daysSince !== null) {
      statusLabel = daysSince === 0 ? 'Bought today' : 'Bought ' + daysSince + 'd ago';
    } else {
      statusLabel = 'New staple';
    }

    return {
      rawUrgency,
      result: {
        urgency,
        daysSince,
        avgInterval,
        isDue,
        isDueSoon,
        isPinned,
        statusLabel
      }
    };
  }

  /**
   * Computes cadence urgency for a SKU on todayStr (default local today).
   */
  function computeUrgency(sku, todayStr) {
    return _computeUrgencyDetailed(sku, todayStr).result;
  }

  // ---------------------------------------------------------------------------
  // 3. TEXT NORMALIZATION & SKU KEY HELPERS
  // ---------------------------------------------------------------------------

  function normalizeSearchText(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/['\u2019]/g, '')
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function singularizeWord(word) {
    if (!word || word.length <= 3) return word;
    if (word.endsWith('ies') && word.length > 4) return word.slice(0, -3) + 'y';
    if (word.endsWith('oes') && word.length > 4) return word.slice(0, -2);
    if (word.endsWith('ses') || word.endsWith('xes') || word.endsWith('ches') || word.endsWith('shes')) {
      return word.slice(0, -2);
    }
    if (word.endsWith('s') && !word.endsWith('ss') && !word.endsWith('us') && !word.endsWith('is')) {
      return word.slice(0, -1);
    }
    return word;
  }

  function singularizePhrase(norm) {
    if (!norm) return '';
    return norm
      .split(' ')
      .map(singularizeWord)
      .join(' ');
  }

  function makeSkuKey(displayName) {
    const norm = normalizeSearchText(displayName);
    if (!norm) return 'sku_' + Date.now();
    return norm.replace(/\s+/g, '_');
  }

  function sanitizeItemIdSuffix(skuKey) {
    return String(skuKey || '')
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '') || 'item';
  }

  // ---------------------------------------------------------------------------
  // 4. PURCHASE RECORDING & TRIP COMPLETION
  // ---------------------------------------------------------------------------

  /**
   * Records a batch of purchased items from a receipt scan or finished trip.
   * Updates/creates SKUs in skuCatalog, adds tripDateStr to tripDates,
   * and recalculates cadence stats across all SKUs.
   */
  function recordTripPurchases(skuCatalog, tripDates, purchasedEntries, tripDateStr) {
    const tripDate = isValidIsoDate(tripDateStr) ? tripDateStr.trim() : todayIso();
    const nowTs = Date.now();

    const baseCatalog = Array.isArray(skuCatalog) ? skuCatalog : [];
    const nextCatalog = baseCatalog.map(function (sku) {
      const cloned = Object.assign({}, sku);
      cloned.purchase_history_dates = Array.isArray(sku && sku.purchase_history_dates)
        ? sku.purchase_history_dates.slice()
        : [];
      return cloned;
    });

    const entries = Array.isArray(purchasedEntries) ? purchasedEntries : [];

    // Build lookup indices into nextCatalog
    const bySkuKey = Object.create(null);
    const byBarcode = Object.create(null);
    const byNormName = Object.create(null);
    const bySingName = Object.create(null);

    for (let i = 0; i < nextCatalog.length; i++) {
      const s = nextCatalog[i];
      if (!s) continue;
      if (s.sku_key) bySkuKey[String(s.sku_key).trim()] = i;
      if (s.barcode) byBarcode[String(s.barcode).trim()] = i;
      const nn = normalizeSearchText(s.display_name);
      if (nn && byNormName[nn] === undefined) byNormName[nn] = i;
      const sn = singularizePhrase(nn);
      if (sn && bySingName[sn] === undefined) bySingName[sn] = i;
    }

    let createdCount = 0;
    const updatedIdxSet = Object.create(null);
    const createdIdxSet = Object.create(null);
    let validEntriesCount = 0;

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry || typeof entry !== 'object') continue;

      const rawSkuKey = entry.sku_key !== undefined && entry.sku_key !== null
        ? String(entry.sku_key).trim()
        : '';
      const rawDisplayName = String(entry.display_name || entry.name || '').trim();
      if (!rawSkuKey && !rawDisplayName) continue;

      validEntriesCount++;

      const barcode = entry.barcode !== undefined && entry.barcode !== null
        ? String(entry.barcode).trim() || null
        : null;
      const section = entry.section !== undefined && entry.section !== null
        ? String(entry.section).trim() || ''
        : '';
      const price = roundPrice(
        entry.price !== undefined
          ? entry.price
          : (entry.last_price !== undefined ? entry.last_price : entry.est_price)
      );

      const normName = normalizeSearchText(rawDisplayName);
      const singName = singularizePhrase(normName);
      let existingIdx = -1;

      if (rawSkuKey && bySkuKey[rawSkuKey] !== undefined) {
        existingIdx = bySkuKey[rawSkuKey];
      } else if (barcode && byBarcode[barcode] !== undefined) {
        existingIdx = byBarcode[barcode];
      } else if (normName && byNormName[normName] !== undefined) {
        existingIdx = byNormName[normName];
      } else if (singName && bySingName[singName] !== undefined) {
        existingIdx = bySingName[singName];
      }

      if (existingIdx >= 0) {
        const target = nextCatalog[existingIdx];
        target.purchase_history_dates.push(tripDate);
        if (price !== null) target.last_price = price;
        if (barcode) {
          target.barcode = barcode;
          byBarcode[barcode] = existingIdx;
        }
        if (section) target.section = section;
        if (!target.display_name && rawDisplayName) {
          target.display_name = rawDisplayName;
        }
        if (typeof entry.brand_specific === 'boolean') {
          target.brand_specific = entry.brand_specific;
        }
        if (typeof entry.is_pinned_routine === 'boolean') {
          target.is_pinned_routine = entry.is_pinned_routine;
        }
        target.updatedAt = nowTs;
        if (!createdIdxSet[existingIdx]) {
          updatedIdxSet[existingIdx] = true;
        }
      } else {
        const finalKey = rawSkuKey || makeSkuKey(rawDisplayName);
        const newSku = {
          sku_key: finalKey,
          barcode: barcode,
          display_name: rawDisplayName || finalKey,
          brand_specific: Boolean(entry.brand_specific),
          section: section || 'pantry',
          is_pinned_routine: Boolean(entry.is_pinned_routine),
          purchase_history_dates: [tripDate],
          avg_interval_days: null,
          purchase_ratio: 0,
          last_purchased: tripDate,
          last_price: price,
          updatedAt: nowTs
        };
        const newIdx = nextCatalog.length;
        nextCatalog.push(newSku);
        bySkuKey[finalKey] = newIdx;
        if (barcode) byBarcode[barcode] = newIdx;
        if (normName && byNormName[normName] === undefined) byNormName[normName] = newIdx;
        if (singName && bySingName[singName] === undefined) bySingName[singName] = newIdx;
        createdIdxSet[newIdx] = true;
        createdCount++;
      }
    }

    const updatedCount = Object.keys(updatedIdxSet).length;

    const rawTrips = Array.isArray(tripDates) ? tripDates.slice() : [];
    if (validEntriesCount > 0) {
      rawTrips.push(tripDate);
    }
    const nextTripDates = sortUniqueValidDates(rawTrips);
    const totalTrips = nextTripDates.length;

    const recalculatedCatalog = nextCatalog.map(function (sku) {
      return recalculateSkuStats(sku, totalTrips);
    });

    return {
      skuCatalog: recalculatedCatalog,
      tripDates: nextTripDates,
      updatedCount: updatedCount,
      createdCount: createdCount
    };
  }

  // ---------------------------------------------------------------------------
  // 5. PIN TO ROUTINE
  // ---------------------------------------------------------------------------

  /**
   * Toggles (or explicitly sets) is_pinned_routine on the matching SKU.
   */
  function togglePinRoutine(skuCatalog, skuKey, pinned) {
    const key = skuKey !== undefined && skuKey !== null ? String(skuKey).trim() : '';
    const base = Array.isArray(skuCatalog) ? skuCatalog : [];
    let matchedSku = null;
    let finalPinned = false;
    const nowTs = Date.now();

    const nextCatalog = base.map(function (sku) {
      if (sku && String(sku.sku_key || '').trim() === key && key !== '') {
        finalPinned = typeof pinned === 'boolean' ? pinned : !Boolean(sku.is_pinned_routine);
        matchedSku = Object.assign({}, sku, {
          is_pinned_routine: finalPinned,
          updatedAt: nowTs
        });
        return matchedSku;
      }
      return Object.assign({}, sku);
    });

    return {
      skuCatalog: nextCatalog,
      sku: matchedSku,
      isPinned: matchedSku ? finalPinned : false
    };
  }

  // ---------------------------------------------------------------------------
  // 6. WEEKLY DRAFT GENERATOR & STILL-IN-STOCK DISMISSAL
  // ---------------------------------------------------------------------------

  /**
   * Records that a routine staple was dismissed ("still in stock") on todayStr.
   */
  function dismissRoutineItem(dismissedRoutine, skuKey, todayStr) {
    const today = isValidIsoDate(todayStr) ? todayStr.trim() : todayIso();
    const next = dismissedRoutine && typeof dismissedRoutine === 'object'
      ? Object.assign({}, dismissedRoutine)
      : {};
    const key = skuKey !== undefined && skuKey !== null ? String(skuKey).trim() : '';
    if (key) {
      next[key] = today;
    }
    return next;
  }

  /**
   * Removes a SKU from dismissedRoutine (used for 4-second Undo restore).
   */
  function restoreDismissedRoutine(dismissedRoutine, skuKey) {
    const next = dismissedRoutine && typeof dismissedRoutine === 'object'
      ? Object.assign({}, dismissedRoutine)
      : {};
    const key = skuKey !== undefined && skuKey !== null ? String(skuKey).trim() : '';
    if (key && Object.prototype.hasOwnProperty.call(next, key)) {
      delete next[key];
    }
    return next;
  }

  function isDismissedRecently(dismissedRoutine, skuKey, todayStr) {
    if (!dismissedRoutine || typeof dismissedRoutine !== 'object' || !skuKey) {
      return false;
    }
    const dismissDate = dismissedRoutine[skuKey];
    if (!isValidIsoDate(dismissDate)) return false;
    const diff = daysBetween(dismissDate, todayStr);
    if (diff === null) return false;
    // Within last 5 days (allows -1 day for minor spouse-phone timezone skew)
    return diff >= -1 && diff < ROUTINE_DISMISS_DAYS;
  }

  /**
   * Builds the pre-populated weekly shopping draft, splitting activeList into
   * routine_staple and ad_hoc items, auto-adding qualifying pinned/due SKUs
   * not already listed or recently dismissed, and surfacing dueSoonSkus (0.80 <= urgency < 1.0).
   */
  function buildWeeklyDraft(skuCatalog, activeList, dismissedRoutine, todayStr) {
    const today = isValidIsoDate(todayStr) ? todayStr.trim() : todayIso();
    const nowTs = Date.now();
    const catalog = Array.isArray(skuCatalog) ? skuCatalog : [];
    const list = Array.isArray(activeList) ? activeList : [];
    const dismissed = dismissedRoutine && typeof dismissedRoutine === 'object'
      ? dismissedRoutine
      : {};

    const skuByKey = Object.create(null);
    const skuByNorm = Object.create(null);
    for (let i = 0; i < catalog.length; i++) {
      const s = catalog[i];
      if (!s || !s.sku_key) continue;
      skuByKey[String(s.sku_key).trim()] = s;
      const nn = normalizeSearchText(s.display_name);
      if (nn && !skuByNorm[nn]) skuByNorm[nn] = s;
    }

    const existingSkuKeys = Object.create(null);
    const existingNormNames = Object.create(null);
    const existingItemIds = Object.create(null);
    const routineItems = [];
    const adHocItems = [];

    for (let i = 0; i < list.length; i++) {
      const rawItem = list[i];
      if (!rawItem || typeof rawItem !== 'object') continue;

      const item = Object.assign({}, rawItem);
      const skuKey = item.sku_key ? String(item.sku_key).trim() : null;
      const normName = normalizeSearchText(item.display_name || item.name || '');

      if (skuKey) existingSkuKeys[skuKey] = true;
      if (normName) existingNormNames[normName] = true;
      if (item.item_id) existingItemIds[String(item.item_id)] = true;

      const matchedSku = (skuKey && skuByKey[skuKey]) || (normName && skuByNorm[normName]) || null;
      const u = matchedSku
        ? _computeUrgencyDetailed(matchedSku, today).result
        : {
            urgency: null,
            daysSince: null,
            avgInterval: null,
            isDue: false,
            isDueSoon: false,
            isPinned: false,
            statusLabel: item.list_category === 'routine_staple' ? 'Routine' : ''
          };

      item.urgency = u.urgency;
      item.statusLabel = u.statusLabel;
      item.isPinned = u.isPinned;

      if (item.list_category === 'routine_staple') {
        routineItems.push(item);
      } else {
        item.list_category = 'ad_hoc';
        adHocItems.push(item);
      }
    }

    let autoAddedCount = 0;
    const dueSoonSkus = [];

    for (let i = 0; i < catalog.length; i++) {
      const sku = catalog[i];
      if (!sku || !sku.sku_key) continue;

      const skuKey = String(sku.sku_key).trim();
      const normName = normalizeSearchText(sku.display_name);

      if (existingSkuKeys[skuKey] || (normName && existingNormNames[normName])) {
        continue;
      }

      if (isDismissedRecently(dismissed, skuKey, today)) {
        continue;
      }

      const detail = _computeUrgencyDetailed(sku, today);
      const u = detail.result;

      if (u.isPinned || u.isDue) {
        let itemId = 'rt_' + sanitizeItemIdSuffix(skuKey);
        if (existingItemIds[itemId]) {
          itemId = itemId + '_' + i;
        }
        existingItemIds[itemId] = true;
        existingSkuKeys[skuKey] = true;
        if (normName) existingNormNames[normName] = true;

        const draftItem = {
          item_id: itemId,
          sku_key: skuKey,
          display_name: sku.display_name || skuKey,
          note: '',
          qty: 1,
          section: sku.section || 'pantry',
          list_category: 'routine_staple',
          is_checked_off: false,
          est_price: roundPrice(sku.last_price),
          updatedAt: nowTs,
          auto_added: true,
          urgency: u.urgency,
          statusLabel: u.statusLabel,
          isPinned: u.isPinned
        };

        routineItems.push(draftItem);
        autoAddedCount++;
      } else if (
        detail.rawUrgency !== null &&
        detail.rawUrgency >= DRAFT_DUE_SOON_MIN &&
        detail.rawUrgency < 1.0
      ) {
        dueSoonSkus.push({
          sku_key: skuKey,
          display_name: sku.display_name || skuKey,
          section: sku.section || 'pantry',
          est_price: roundPrice(sku.last_price),
          brand_specific: Boolean(sku.brand_specific),
          is_pinned_routine: Boolean(sku.is_pinned_routine),
          urgency: u.urgency,
          daysSince: u.daysSince,
          avgInterval: u.avgInterval,
          statusLabel: u.statusLabel
        });
      }
    }

    // Sort dueSoonSkus closest to 1.0 first, then alphabetically
    dueSoonSkus.sort(function (a, b) {
      if (b.urgency !== a.urgency) return b.urgency - a.urgency;
      return String(a.display_name).localeCompare(String(b.display_name));
    });

    const mergedActiveList = routineItems.concat(adHocItems);

    return {
      activeList: mergedActiveList,
      routineItems: routineItems,
      adHocItems: adHocItems,
      autoAddedCount: autoAddedCount,
      dueSoonSkus: dueSoonSkus
    };
  }

  // ---------------------------------------------------------------------------
  // 7. HYBRID FREE-TEXT & BRAND-AWARE HISTORICAL AUTOCOMPLETE
  // ---------------------------------------------------------------------------

  /**
   * Bounded Levenshtein edit distance with early exit when distance > maxDist.
   */
  function boundedEditDistance(a, b, maxDist) {
    if (a === b) return 0;
    const lenA = a.length;
    const lenB = b.length;
    if (Math.abs(lenA - lenB) > maxDist) return maxDist + 1;

    // Fast path for maxDist === 1 (zero allocations!)
    if (maxDist === 1) {
      if (lenA === lenB) {
        let diffs = 0;
        for (let i = 0; i < lenA; i++) {
          if (a.charCodeAt(i) !== b.charCodeAt(i)) {
            diffs++;
            if (diffs > 1) return 2;
          }
        }
        return diffs;
      }
      const shorter = lenA < lenB ? a : b;
      const longer = lenA < lenB ? b : a;
      let i = 0;
      let j = 0;
      let skipped = false;
      while (i < shorter.length && j < longer.length) {
        if (shorter.charCodeAt(i) === longer.charCodeAt(j)) {
          i++;
          j++;
        } else {
          if (skipped) return 2;
          skipped = true;
          j++;
        }
      }
      return 1;
    }

    // General small DP fallback
    const prev = new Array(lenB + 1);
    const curr = new Array(lenB + 1);
    for (let j = 0; j <= lenB; j++) prev[j] = j;
    for (let i = 1; i <= lenA; i++) {
      curr[0] = i;
      let rowMin = curr[0];
      for (let j = 1; j <= lenB; j++) {
        const cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
        const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
        curr[j] = val;
        if (val < rowMin) rowMin = val;
      }
      if (rowMin > maxDist) return maxDist + 1;
      for (let j = 0; j <= lenB; j++) prev[j] = curr[j];
    }
    return prev[lenB];
  }

  /**
   * Matches a single query token against candidate words.
   * Returns quality score: 4 (word prefix), 2 (substring), 1 (1-edit typo), 0 (none).
   */
  function matchSingleToken(qTok, candWords) {
    let best = 0;
    const qLen = qTok.length;
    const qSing = singularizeWord(qTok);

    for (let i = 0; i < candWords.length; i++) {
      const w = candWords[i];
      if (!w) continue;
      if (w.indexOf(qTok) === 0 || (qSing !== qTok && w.indexOf(qSing) === 0)) {
        return MATCH_QUALITY.WORD_PREFIX;
      }
      if (w.indexOf(qTok) > 0) {
        if (best < MATCH_QUALITY.SUBSTRING) best = MATCH_QUALITY.SUBSTRING;
        continue;
      }
      // Bounded 1-edit typo tolerance
      if (qLen >= 4) {
        if (boundedEditDistance(qTok, w, 1) <= 1) {
          if (best < MATCH_QUALITY.FUZZY) best = MATCH_QUALITY.FUZZY;
          continue;
        }
        // Prefix typo tolerance for longer words (e.g. "raspbery" -> "raspberries")
        if (qLen >= 5 && w.length > qLen) {
          if (
            boundedEditDistance(qTok, w.slice(0, qLen), 1) <= 1 ||
            boundedEditDistance(qTok, w.slice(0, qLen + 1), 1) <= 1
          ) {
            if (best < MATCH_QUALITY.FUZZY) best = MATCH_QUALITY.FUZZY;
          }
        }
      }
    }
    return best;
  }

  /**
   * Evaluates how well a normalized query matches a normalized candidate string.
   * Returns MATCH_QUALITY enum value (0 = no match, 6 = exact).
   */
  function scoreTextMatch(normQuery, queryTokens, candidateText) {
    const normCand = normalizeSearchText(candidateText);
    if (!normCand) return MATCH_QUALITY.NONE;

    if (normCand === normQuery) return MATCH_QUALITY.EXACT;
    if (normCand.indexOf(normQuery) === 0) return MATCH_QUALITY.PREFIX;

    const candWords = normCand.split(' ');

    // Single-token query
    if (queryTokens.length === 1) {
      const qTok = queryTokens[0];
      // Check word-start match
      for (let i = 0; i < candWords.length; i++) {
        if (candWords[i].indexOf(qTok) === 0) {
          return i === 0 ? MATCH_QUALITY.PREFIX : MATCH_QUALITY.WORD_PREFIX;
        }
      }
      // Substring anywhere in full phrase
      if (normCand.indexOf(qTok) !== -1) {
        return MATCH_QUALITY.SUBSTRING;
      }
      // Singularized check (e.g. "berries" -> "berry")
      const qSing = singularizeWord(qTok);
      if (qSing !== qTok) {
        for (let i = 0; i < candWords.length; i++) {
          if (candWords[i].indexOf(qSing) === 0) {
            return i === 0 ? MATCH_QUALITY.PREFIX : MATCH_QUALITY.WORD_PREFIX;
          }
        }
      }
      // Bounded 1-edit typo tolerance
      if (qTok.length >= 4) {
        if (boundedEditDistance(qTok, normCand, 1) <= 1) {
          return MATCH_QUALITY.FUZZY;
        }
        const tokQuality = matchSingleToken(qTok, candWords);
        if (tokQuality > 0) return tokQuality;
      }
      return MATCH_QUALITY.NONE;
    }

    // Multi-token query: phrase word-boundary or every token must match
    if (normCand.indexOf(' ' + normQuery) !== -1) {
      return MATCH_QUALITY.WORD_PREFIX;
    }
    if (normCand.indexOf(normQuery) !== -1) {
      return MATCH_QUALITY.SUBSTRING;
    }

    let minTokenQuality = MATCH_QUALITY.WORD_PREFIX;
    for (let i = 0; i < queryTokens.length; i++) {
      const q = matchSingleToken(queryTokens[i], candWords);
      if (q === MATCH_QUALITY.NONE) {
        // Last chance: whole-phrase 1-edit typo for multi-word query
        if (normQuery.length >= 5 && boundedEditDistance(normQuery, normCand, 1) <= 1) {
          return MATCH_QUALITY.FUZZY;
        }
        return MATCH_QUALITY.NONE;
      }
      if (q < minTokenQuality) minTokenQuality = q;
    }

    if (minTokenQuality === MATCH_QUALITY.WORD_PREFIX) return MATCH_QUALITY.MULTI_TOKEN;
    if (minTokenQuality === MATCH_QUALITY.SUBSTRING) return MATCH_QUALITY.SUBSTRING;
    return MATCH_QUALITY.FUZZY;
  }

  function scoreStapleEntry(normQuery, queryTokens, staple) {
    const canonical = String(staple.canonical || staple.display_name || staple.name || '').trim();
    if (!canonical) return MATCH_QUALITY.NONE;

    let best = scoreTextMatch(normQuery, queryTokens, canonical);
    if (best === MATCH_QUALITY.EXACT) return best;

    if (staple.brand) {
      const withBrand = String(staple.brand).trim() + ' ' + canonical;
      const bScore = scoreTextMatch(normQuery, queryTokens, withBrand);
      if (bScore > best) best = bScore;
    }

    if (Array.isArray(staple.keys)) {
      for (let i = 0; i < staple.keys.length; i++) {
        const kScore = scoreTextMatch(normQuery, queryTokens, staple.keys[i]);
        // Exact alias key beats partial prefix matches, just below exact canonical match
        const adjusted = kScore === MATCH_QUALITY.EXACT && normalizeSearchText(canonical) !== normQuery
          ? MATCH_QUALITY.ALIAS_EXACT
          : kScore;
        if (adjusted > best) best = adjusted;
      }
    }

    return best;
  }

  /**
   * Hybrid Free-Text & Brand-Aware Historical Autocomplete.
   * Ranks brand-specific catalog loyalties (>=2 buys, exact/prefix/word-prefix) #1,
   * other household skuCatalog historical buys #2, and built-in Costco staples #3.
   */
  function searchAutocomplete(query, skuCatalog, builtInStaples, todayStr) {
    const rawQuery = typeof query === 'string' ? query.trim() : '';
    if (rawQuery.length < 2) return [];

    const normQuery = normalizeSearchText(rawQuery);
    if (normQuery.length < 2) return [];

    const queryTokens = normQuery.split(' ').filter(Boolean);
    const today = isValidIsoDate(todayStr) ? todayStr.trim() : todayIso();
    const catalog = Array.isArray(skuCatalog) ? skuCatalog : [];
    const staples = Array.isArray(builtInStaples) ? builtInStaples : [];

    const candidates = [];
    const seenCatalogKeys = Object.create(null);
    const seenCatalogNames = Object.create(null);
    const seenCatalogSingNames = Object.create(null);

    // 1. Search entire household skuCatalog (including occasional / non-routine buys)
    for (let i = 0; i < catalog.length; i++) {
      const sku = catalog[i];
      if (!sku || typeof sku !== 'object') continue;

      const displayName = String(sku.display_name || sku.name || '').trim();
      if (!displayName) continue;

      const quality = scoreTextMatch(normQuery, queryTokens, displayName);
      if (quality === MATCH_QUALITY.NONE) continue;

      const skuKey = sku.sku_key ? String(sku.sku_key).trim() : makeSkuKey(displayName);
      const normName = normalizeSearchText(displayName);
      const singName = singularizePhrase(normName);

      seenCatalogKeys[skuKey] = true;
      seenCatalogNames[normName] = true;
      seenCatalogSingNames[singName] = true;

      const historyDates = sortUniqueValidDates(sku.purchase_history_dates);
      const purchaseCount = historyDates.length;
      const isBrandSpecific = Boolean(sku.brand_specific);
      const isPinned = Boolean(sku.is_pinned_routine);
      const urgencyInfo = computeUrgency(sku, today);

      const isUsualBrand = isBrandSpecific && purchaseCount >= 2;
      const isStrongMatch = quality >= MATCH_QUALITY.MULTI_TOKEN;

      // Tier 1: Brand-specific loyalty (>=2 purchases) with exact/prefix/word-start match
      // Tier 2: All other household catalog historical buys
      const tier = isUsualBrand && isStrongMatch ? 1 : 2;

      let badge;
      if (isUsualBrand) {
        badge = 'Usual Brand';
      } else if (isPinned) {
        badge = 'Pinned';
      } else if (urgencyInfo.daysSince !== null) {
        badge = urgencyInfo.daysSince === 0
          ? 'Bought today'
          : 'Bought ' + urgencyInfo.daysSince + 'd ago';
      } else {
        badge = 'Past Buy';
      }

      candidates.push({
        tier: tier,
        quality: quality,
        isPinned: isPinned ? 1 : 0,
        purchaseCount: purchaseCount,
        urgencyVal: urgencyInfo.urgency !== null ? urgencyInfo.urgency : -1,
        daysSinceVal: urgencyInfo.daysSince !== null ? urgencyInfo.daysSince : 999999,
        item: {
          source: 'catalog',
          sku_key: skuKey,
          display_name: displayName,
          brand_specific: isBrandSpecific,
          section: sku.section || 'pantry',
          est_price: roundPrice(sku.last_price !== undefined ? sku.last_price : sku.est_price),
          is_pinned_routine: isPinned,
          badge: badge,
          urgencyInfo: urgencyInfo
        }
      });
    }

    // 2. Search built-in Costco Southlake staples (excluding duplicates covered by catalog hits)
    const seenStapleNames = Object.create(null);
    for (let i = 0; i < staples.length; i++) {
      const st = staples[i];
      if (!st || typeof st !== 'object') continue;

      const displayName = String(st.canonical || st.display_name || st.name || '').trim();
      if (!displayName) continue;

      const normName = normalizeSearchText(displayName);
      const singName = singularizePhrase(normName);
      const skuKey = st.sku_key ? String(st.sku_key).trim() : makeSkuKey(displayName);

      // Exclude exact duplicates already surfaced from household catalog or earlier staples
      if (
        seenCatalogKeys[skuKey] ||
        seenCatalogNames[normName] ||
        seenCatalogSingNames[singName] ||
        seenStapleNames[normName]
      ) {
        continue;
      }

      const quality = scoreStapleEntry(normQuery, queryTokens, st);
      if (quality === MATCH_QUALITY.NONE) continue;

      seenStapleNames[normName] = true;

      const price = roundPrice(
        st.est_price !== undefined
          ? st.est_price
          : (st.price !== undefined ? st.price : st.costco)
      );

      candidates.push({
        tier: 3,
        quality: quality,
        isPinned: 0,
        purchaseCount: 0,
        urgencyVal: -1,
        daysSinceVal: 999999,
        item: {
          source: 'staple',
          sku_key: skuKey,
          display_name: displayName,
          brand_specific: Boolean(st.brand_specific),
          section: st.section || st.zone || 'pantry',
          est_price: price,
          is_pinned_routine: false,
          badge: 'Costco Staple',
          urgencyInfo: {
            urgency: null,
            daysSince: null,
            avgInterval: null,
            isDue: false,
            isDueSoon: false,
            isPinned: false,
            statusLabel: 'New staple'
          }
        }
      });
    }

    // Deterministic priority sort:
    // 1. Tier ascending (1: Usual Brand -> 2: Catalog Past Buy -> 3: Costco Staple)
    // 2. Match quality descending (Exact > Prefix > Word-Prefix > Multi-Token > Substring > Fuzzy)
    // 3. Pinned descending
    // 4. Purchase count descending
    // 5. Urgency descending
    // 6. Recency ascending (fewer daysSince first)
    // 7. Alphabetical display_name ascending
    candidates.sort(function (a, b) {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (b.quality !== a.quality) return b.quality - a.quality;
      if (b.isPinned !== a.isPinned) return b.isPinned - a.isPinned;
      if (b.purchaseCount !== a.purchaseCount) return b.purchaseCount - a.purchaseCount;
      if (b.urgencyVal !== a.urgencyVal) return b.urgencyVal - a.urgencyVal;
      if (a.daysSinceVal !== b.daysSinceVal) return a.daysSinceVal - b.daysSinceVal;
      return a.item.display_name.localeCompare(b.item.display_name);
    });

    const out = [];
    const limit = Math.min(AUTOCOMPLETE_LIMIT, candidates.length);
    for (let i = 0; i < limit; i++) {
      out.push(candidates[i].item);
    }
    return out;
  }

  // ---------------------------------------------------------------------------
  // 8. PUBLIC API EXPORT
  // ---------------------------------------------------------------------------

  CS.Habits = {
    ROUTINE_DISMISS_DAYS: ROUTINE_DISMISS_DAYS,
    DUE_SOON_URGENCY_MIN: DUE_SOON_URGENCY_MIN,
    DRAFT_DUE_SOON_MIN: DRAFT_DUE_SOON_MIN,
    AUTOCOMPLETE_LIMIT: AUTOCOMPLETE_LIMIT,
    todayIso: todayIso,
    isValidIsoDate: isValidIsoDate,
    daysBetween: daysBetween,
    recalculateSkuStats: recalculateSkuStats,
    computeUrgency: computeUrgency,
    recordTripPurchases: recordTripPurchases,
    togglePinRoutine: togglePinRoutine,
    dismissRoutineItem: dismissRoutineItem,
    restoreDismissedRoutine: restoreDismissedRoutine,
    buildWeeklyDraft: buildWeeklyDraft,
    searchAutocomplete: searchAutocomplete
  };
})(typeof window !== 'undefined' ? window : globalThis);
