// =============================================================================
// AisleLooper — Offline-First iOS Safari Barcode Decoder (barcode.js)
// Primary engine: self-hosted ZXing-C++ WebAssembly (vendor/zxing_reader.wasm)
//   — Decodes UPC-A, UPC-E, EAN-13, EAN-8, Code-128, Code-39, ITF, DataBar at
//     ANY angle (0-360°), curved plastic, defocus blur, and low light.
//   — 100% local & offline (zero runtime CDN requests).
// Fallback engine: built-in pure-JS 1D UPC-A/EAN-13/EAN-8 decoder (if WASM
//   fails to instantiate or is unavailable).
//
// Attaches to: window.ClubShopper.Barcode
// =============================================================================

(function (global) {
  'use strict';

  const CS = (global.ClubShopper = global.ClubShopper || {});

  const WASM_PATH = './vendor/zxing_reader.wasm';
  const WASM_OVERRIDES = {
    locateFile: function (path, prefix) {
      if (path && String(path).endsWith('.wasm')) {
        return WASM_PATH;
      }
      return (prefix || '') + String(path || '');
    }
  };

  // Exact zxing-wasm@2 format names (hyphenated for UPC/EAN!)
  const ZXING_FORMATS = [
    'UPC-A',
    'UPC-E',
    'EAN-13',
    'EAN-8',
    'Code128',
    'Code39',
    'ITF',
    'DataBar',
    'DataBarExpanded'
  ];

  const ZXING_LIVE_OPTS = {
    formats: ZXING_FORMATS,
    tryHarder: true,
    tryRotate: true,
    tryDownscale: true,
    maxNumberOfSymbols: 1
  };

  const ZXING_PHOTO_OPTS = {
    formats: ZXING_FORMATS,
    tryHarder: true,
    tryRotate: true,
    tryInvert: true,
    tryDownscale: true,
    maxNumberOfSymbols: 1
  };

  let wasmConfigured = false;
  let wasmReadyPromise = null;
  let wasmAvailable = false;

  function configureWasmLocation() {
    const zxing = global.ZXingWASM;
    if (!zxing || wasmConfigured) return Boolean(zxing);
    if (typeof zxing.prepareZXingModule === 'function') {
      try {
        zxing.prepareZXingModule({
          overrides: WASM_OVERRIDES,
          fireImmediately: false
        });
        wasmConfigured = true;
      } catch (e) {}
    } else if (typeof zxing.setZXingModuleOverrides === 'function') {
      try {
        zxing.setZXingModuleOverrides(WASM_OVERRIDES);
        wasmConfigured = true;
      } catch (e) {}
    }
    return Boolean(zxing);
  }

  // Register local .wasm override immediately on script load (no fetch yet — lazy!)
  configureWasmLocation();

  function preloadWasm() {
    if (wasmReadyPromise) return wasmReadyPromise;
    const zxing = global.ZXingWASM;
    if (!zxing || typeof zxing.readBarcodes !== 'function') {
      wasmAvailable = false;
      return Promise.resolve(false);
    }
    configureWasmLocation();

    wasmReadyPromise = (async function () {
      try {
        if (typeof zxing.prepareZXingModule === 'function') {
          await zxing.prepareZXingModule({
            overrides: WASM_OVERRIDES,
            fireImmediately: true
          });
        }
        wasmAvailable = true;
        return true;
      } catch (e) {
        wasmAvailable = false;
        wasmReadyPromise = null;
        return false;
      }
    })();

    return wasmReadyPromise;
  }

  function normalizeFormatName(fmt) {
    const raw = String(fmt || '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (raw === 'upca') return 'upc_a';
    if (raw === 'upce') return 'upc_e';
    if (raw === 'ean13') return 'ean_13';
    if (raw === 'ean8') return 'ean_8';
    if (raw === 'code128') return 'code_128';
    if (raw === 'code39') return 'code_39';
    if (raw === 'itf') return 'itf';
    if (raw === 'databar' || raw === 'databarexpanded') return 'databar';
    return raw || '1d';
  }

  function normalizeDetectedCode(rawValue, format) {
    const trimmed = String(rawValue || '').trim();
    if (!trimmed) return null;
    const fmt = normalizeFormatName(format);
    const digits = trimmed.replace(/\D/g, '');

    // Standard retail 1D formats must be >= 8 digits
    if (fmt === 'upc_a' || fmt === 'upc_e' || fmt === 'ean_13' || fmt === 'ean_8') {
      return digits.length >= 8 ? digits : null;
    }

    // Code-128 / Code-39 / ITF / DataBar: allow 6+ digit Costco item #s & shelf tags
    if (digits.length >= 6) {
      return digits;
    }
    return null;
  }

  function pickZxingHit(results) {
    if (!Array.isArray(results) || results.length === 0) return null;
    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      if (!r || r.isValid === false) continue;
      const fmt = normalizeFormatName(r.format);
      const code = normalizeDetectedCode(r.text, fmt);
      if (code) {
        return { code: code, format: fmt, engine: 'zxing' };
      }
    }
    return null;
  }

  // ===========================================================================
  // PURE-JS 1D FALLBACK DECODER (UPC-A / EAN-13 / EAN-8)
  // ===========================================================================

  // Exact 4-run module widths (sum = 7 modules each) for EAN-13 / UPC-A / EAN-8
  const L_CODES = [
    [3, 2, 1, 1], // 0
    [2, 2, 2, 1], // 1
    [2, 1, 2, 2], // 2
    [1, 4, 1, 1], // 3
    [1, 1, 3, 2], // 4
    [1, 2, 3, 1], // 5
    [1, 1, 1, 4], // 6
    [1, 3, 1, 2], // 7
    [1, 2, 1, 3], // 8
    [3, 1, 1, 2]  // 9
  ];

  const G_CODES = L_CODES.map(function (c) {
    return [c[3], c[2], c[1], c[0]];
  });

  const FIRST_DIGIT_PARITY = {
    '000000': 0, // UPC-A
    '001011': 1,
    '001101': 2,
    '001110': 3,
    '010011': 4,
    '011001': 5,
    '011100': 6,
    '010101': 7,
    '010110': 8,
    '011010': 9
  };

  function verifyGs1Checksum(digits) {
    const len = digits.length;
    if (len !== 13 && len !== 12 && len !== 8) return false;
    let sum = 0;
    for (let i = len - 2, pos = 0; i >= 0; i--, pos++) {
      const d = digits.charCodeAt(i) - 48;
      if (d < 0 || d > 9) return false;
      sum += pos % 2 === 0 ? d * 3 : d;
    }
    const expected = (10 - (sum % 10)) % 10;
    const actual = digits.charCodeAt(len - 1) - 48;
    return expected === actual;
  }

  function matchDigit(r0, r1, r2, r3, allowG) {
    const total = r0 + r1 + r2 + r3;
    if (total <= 0) return null;
    const scale = 7 / total;
    const n0 = r0 * scale;
    const n1 = r1 * scale;
    const n2 = r2 * scale;
    const n3 = r3 * scale;

    let bestDigit = -1;
    let bestParity = 0;
    let bestErr = 999;

    for (let d = 0; d < 10; d++) {
      const c = L_CODES[d];
      const errL =
        Math.abs(n0 - c[0]) +
        Math.abs(n1 - c[1]) +
        Math.abs(n2 - c[2]) +
        Math.abs(n3 - c[3]);
      const maxDevL = Math.max(
        Math.abs(n0 - c[0]),
        Math.abs(n1 - c[1]),
        Math.abs(n2 - c[2]),
        Math.abs(n3 - c[3])
      );
      if (maxDevL < 0.78 && errL < bestErr) {
        bestErr = errL;
        bestDigit = d;
        bestParity = 0;
      }

      if (allowG) {
        const g = G_CODES[d];
        const errG =
          Math.abs(n0 - g[0]) +
          Math.abs(n1 - g[1]) +
          Math.abs(n2 - g[2]) +
          Math.abs(n3 - g[3]);
        const maxDevG = Math.max(
          Math.abs(n0 - g[0]),
          Math.abs(n1 - g[1]),
          Math.abs(n2 - g[2]),
          Math.abs(n3 - g[3])
        );
        if (maxDevG < 0.78 && errG < bestErr) {
          bestErr = errG;
          bestDigit = d;
          bestParity = 1;
        }
      }
    }

    if (bestDigit === -1 || bestErr > 1.7) return null;
    return { digit: bestDigit, parity: bestParity, err: bestErr };
  }

  function binarizeToRuns(luma, width, bias) {
    const prefix = new Float64Array(width + 1);
    for (let x = 0; x < width; x++) {
      prefix[x + 1] = prefix[x] + luma[x];
    }

    const halfWin = Math.max(12, Math.floor(width * 0.045));
    const runs = [];
    const runIsBar = [];

    let currentBar = false;
    let runLen = 0;

    for (let x = 0; x < width; x++) {
      const lo = x - halfWin < 0 ? 0 : x - halfWin;
      const hi = x + halfWin + 1 > width ? width : x + halfWin + 1;
      const localMean = (prefix[hi] - prefix[lo]) / (hi - lo);
      const isBar = luma[x] < localMean - bias;

      if (x === 0) {
        currentBar = isBar;
        runLen = 1;
      } else if (isBar === currentBar) {
        runLen++;
      } else {
        runs.push(runLen);
        runIsBar.push(currentBar);
        currentBar = isBar;
        runLen = 1;
      }
    }
    if (runLen > 0) {
      runs.push(runLen);
      runIsBar.push(currentBar);
    }

    return { runs: runs, runIsBar: runIsBar };
  }

  function isGuard3(r0, r1, r2) {
    const unit = (r0 + r1 + r2) / 3;
    if (unit < 0.8) return false;
    return (
      Math.abs(r0 - unit) <= unit * 0.6 &&
      Math.abs(r1 - unit) <= unit * 0.6 &&
      Math.abs(r2 - unit) <= unit * 0.6
    );
  }

  function isCenterGuard5(r0, r1, r2, r3, r4, refUnit) {
    const unit = (r0 + r1 + r2 + r3 + r4) / 5;
    if (unit < 0.8) return false;
    if (refUnit && (unit < refUnit * 0.5 || unit > refUnit * 1.75)) return false;
    return (
      Math.abs(r0 - unit) <= unit * 0.65 &&
      Math.abs(r1 - unit) <= unit * 0.65 &&
      Math.abs(r2 - unit) <= unit * 0.65 &&
      Math.abs(r3 - unit) <= unit * 0.65 &&
      Math.abs(r4 - unit) <= unit * 0.65
    );
  }

  function decodeFromRuns(runs, runIsBar) {
    const n = runs.length;

    // 1. EAN-13 / UPC-A (59 runs starting on a black bar)
    if (n >= 59) {
      for (let i = 0; i <= n - 59; i++) {
        if (!runIsBar[i]) continue;
        // Relaxed quiet-zone guard (allows tighter Costco borders while still rejecting mid-barcode noise)
        if (i > 0 && runs[i - 1] < (runs[i] + runs[i + 1] + runs[i + 2]) * 0.45) continue;

        if (!isGuard3(runs[i], runs[i + 1], runs[i + 2])) continue;
        const leftUnit = (runs[i] + runs[i + 1] + runs[i + 2]) / 3;

        if (!isCenterGuard5(runs[i + 27], runs[i + 28], runs[i + 29], runs[i + 30], runs[i + 31], leftUnit)) {
          continue;
        }
        if (!isGuard3(runs[i + 56], runs[i + 57], runs[i + 58])) continue;

        let parityBits = '';
        let leftDigits = '';
        let ok = true;
        let totalErr = 0;

        for (let d = 0; d < 6; d++) {
          const base = i + 3 + d * 4;
          const m = matchDigit(runs[base], runs[base + 1], runs[base + 2], runs[base + 3], true);
          if (!m) {
            ok = false;
            break;
          }
          parityBits += String(m.parity);
          leftDigits += String(m.digit);
          totalErr += m.err;
        }
        if (!ok) continue;

        const firstDigit = FIRST_DIGIT_PARITY[parityBits];
        if (firstDigit === undefined) continue;

        let rightDigits = '';
        for (let d = 0; d < 6; d++) {
          const base = i + 32 + d * 4;
          const m = matchDigit(runs[base], runs[base + 1], runs[base + 2], runs[base + 3], false);
          if (!m) {
            ok = false;
            break;
          }
          rightDigits += String(m.digit);
          totalErr += m.err;
        }
        if (!ok) continue;

        const ean13 = String(firstDigit) + leftDigits + rightDigits;
        if (!verifyGs1Checksum(ean13)) continue;

        const isUpcA = firstDigit === 0;
        return {
          code: isUpcA ? ean13.slice(1) : ean13,
          format: isUpcA ? 'upc_a' : 'ean_13',
          error: totalErr,
          engine: 'js'
        };
      }
    }

    // 2. EAN-8 (43 runs starting on a black bar)
    if (n >= 43) {
      for (let i = 0; i <= n - 43; i++) {
        if (!runIsBar[i]) continue;
        if (i > 0 && runs[i - 1] < (runs[i] + runs[i + 1] + runs[i + 2]) * 0.45) continue;

        if (!isGuard3(runs[i], runs[i + 1], runs[i + 2])) continue;
        const leftUnit = (runs[i] + runs[i + 1] + runs[i + 2]) / 3;

        if (!isCenterGuard5(runs[i + 19], runs[i + 20], runs[i + 21], runs[i + 22], runs[i + 23], leftUnit)) {
          continue;
        }
        if (!isGuard3(runs[i + 40], runs[i + 41], runs[i + 42])) continue;

        let digits = '';
        let ok = true;
        let totalErr = 0;

        for (let d = 0; d < 4; d++) {
          const base = i + 3 + d * 4;
          const m = matchDigit(runs[base], runs[base + 1], runs[base + 2], runs[base + 3], false);
          if (!m) { ok = false; break; }
          digits += String(m.digit);
          totalErr += m.err;
        }
        if (!ok) continue;

        for (let d = 0; d < 4; d++) {
          const base = i + 24 + d * 4;
          const m = matchDigit(runs[base], runs[base + 1], runs[base + 2], runs[base + 3], false);
          if (!m) { ok = false; break; }
          digits += String(m.digit);
          totalErr += m.err;
        }
        if (!ok) continue;

        if (!verifyGs1Checksum(digits)) continue;
        return {
          code: digits,
          format: 'ean_8',
          error: totalErr,
          engine: 'js'
        };
      }
    }

    return null;
  }

  function decodeLumaRow(luma, width) {
    // Try neutral, positive, and slight negative bias (handles bar bloom & shadowed lighting)
    const biases = [4, 12, -5];
    for (let b = 0; b < biases.length; b++) {
      const bin = binarizeToRuns(luma, width, biases[b]);
      const fwd = decodeFromRuns(bin.runs, bin.runIsBar);
      if (fwd) return fwd;

      const revRuns = bin.runs.slice().reverse();
      const revBars = bin.runIsBar.slice().reverse();
      const rev = decodeFromRuns(revRuns, revBars);
      if (rev) return rev;
    }
    return null;
  }

  function decodeImageData(imageData) {
    if (!imageData || !imageData.data || !imageData.width || !imageData.height) return null;
    const data = imageData.data;
    const w = imageData.width;
    const h = imageData.height;

    const fractions = [0.5, 0.44, 0.56, 0.37, 0.63, 0.3, 0.7, 0.22, 0.78, 0.14, 0.86];
    const luma = new Float32Array(w);
    const votes = {};
    let bestHit = null;

    for (let f = 0; f < fractions.length; f++) {
      const cy = Math.max(1, Math.min(h - 2, Math.floor(h * fractions[f])));
      for (let x = 0; x < w; x++) {
        const i0 = ((cy - 1) * w + x) * 4;
        const i1 = (cy * w + x) * 4;
        const i2 = ((cy + 1) * w + x) * 4;
        const y0 = 0.299 * data[i0] + 0.587 * data[i0 + 1] + 0.114 * data[i0 + 2];
        const y1 = 0.299 * data[i1] + 0.587 * data[i1 + 1] + 0.114 * data[i1 + 2];
        const y2 = 0.299 * data[i2] + 0.587 * data[i2 + 1] + 0.114 * data[i2 + 2];
        luma[x] = (y0 + y1 + y2) / 3;
      }

      const hit = decodeLumaRow(luma, w);
      if (hit) {
        votes[hit.code] = (votes[hit.code] || 0) + 1;
        hit.votes = votes[hit.code];
        if (!bestHit || votes[hit.code] > votes[bestHit.code]) {
          bestHit = hit;
        }
        if (votes[hit.code] >= 2) {
          return hit;
        }
      }
    }

    return bestHit;
  }

  /**
   * Async ImageData decode: tries local ZXing-C++ WASM first (all angles & formats),
   * seamlessly falling back to pure-JS 1D decoder if WASM is unavailable.
   */
  async function decodeImageDataAsync(imageData, isPhoto) {
    if (!imageData || !imageData.data || !imageData.width || !imageData.height) return null;
    const zxing = global.ZXingWASM;
    if (zxing && typeof zxing.readBarcodesFromImageData === 'function') {
      const ready = await preloadWasm();
      if (ready) {
        try {
          const results = await zxing.readBarcodesFromImageData(
            imageData,
            isPhoto ? ZXING_PHOTO_OPTS : ZXING_LIVE_OPTS
          );
          const hit = pickZxingHit(results);
          if (hit) return hit;
        } catch (e) {}
      }
    }
    return decodeImageData(imageData);
  }

  // ===========================================================================
  // LIVE CAMERA SCANNER (iOS Safari Hardened + ZXing WASM + Zoom + Snap Frame)
  // ===========================================================================

  function computeVisibleVideoCrop(videoEl) {
    const vw = videoEl.videoWidth || 0;
    const vh = videoEl.videoHeight || 0;
    if (vw <= 0 || vh <= 0) return null;

    // Match the centered region actually visible inside object-fit: cover viewport
    const cw = videoEl.clientWidth || 0;
    const ch = videoEl.clientHeight || 0;
    let sx = 0;
    let sy = 0;
    let sw = vw;
    let sh = vh;

    if (cw > 20 && ch > 20) {
      const boxAspect = cw / ch;
      const vidAspect = vw / vh;
      if (vidAspect > boxAspect) {
        // Video is wider than viewport -> horizontally cropped
        sw = Math.round(vh * boxAspect);
        sx = Math.max(0, Math.floor((vw - sw) / 2));
      } else {
        // Video is taller than viewport (portrait iPhone!) -> vertically cropped
        sh = Math.round(vw / boxAspect);
        sy = Math.max(0, Math.floor((vh - sh) / 2));
      }
    } else {
      // Fallback: centered 80% band
      sy = Math.floor(vh * 0.1);
      sh = Math.max(40, Math.floor(vh * 0.8));
    }

    const maxDim = 960;
    const scale = Math.min(1, maxDim / Math.max(sw, sh));
    const dw = Math.max(40, Math.round(sw * scale));
    const dh = Math.max(40, Math.round(sh * scale));

    return { sx: sx, sy: sy, sw: sw, sh: sh, dw: dw, dh: dh };
  }

  function createCameraScanner(opts) {
    const videoEl = opts && opts.videoEl ? opts.videoEl : null;
    const onDetected = opts && typeof opts.onDetected === 'function' ? opts.onDetected : function () {};
    const onStatus = opts && typeof opts.onStatus === 'function' ? opts.onStatus : function () {};
    const onError = opts && typeof opts.onError === 'function' ? opts.onError : function () {};
    const onZoomChange = opts && typeof opts.onZoomChange === 'function' ? opts.onZoomChange : function () {};

    let sessionId = 0;
    let stream = null;
    let videoTrack = null;
    let active = false;
    let decoding = false;
    let timer = null;
    let canvas = null;
    let ctx = null;
    let nativeDetector = null;
    let engine = 'js';
    let frameCount = 0;
    let consecutiveErrors = 0;
    let lastCandidate = null;
    let lastCandidateAt = 0;
    let zoomState = { supported: false, zoom: 1, min: 1, max: 1 };

    function stopTracks(s) {
      if (!s) return;
      try {
        const tracks = s.getTracks();
        for (let i = 0; i < tracks.length; i++) {
          try { tracks[i].stop(); } catch (e) {}
        }
      } catch (e) {}
    }

    function stop() {
      sessionId++;
      active = false;
      decoding = false;
      lastCandidate = null;
      frameCount = 0;
      consecutiveErrors = 0;
      zoomState = { supported: false, zoom: 1, min: 1, max: 1 };

      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (stream) {
        stopTracks(stream);
        stream = null;
      }
      videoTrack = null;
      if (videoEl) {
        try { videoEl.pause(); } catch (e) {}
        try { videoEl.srcObject = null; } catch (e) {}
      }
      onZoomChange({ supported: false, zoom: 1, min: 1, max: 1 });
    }

    function acceptJsFallbackCode(hit) {
      if (!hit || !hit.code) return false;
      const code = normalizeDetectedCode(hit.code, hit.format);
      if (!code) return false;

      // If 2+ scanlines in the same frame already agreed, lock immediately!
      if (hit.votes && hit.votes >= 2) {
        stop();
        onDetected({ code: code, format: hit.format || '1d', engine: 'js' });
        return true;
      }

      const now = Date.now();
      if (lastCandidate === code && (now - lastCandidateAt) < 1800) {
        stop();
        onDetected({ code: code, format: hit.format || '1d', engine: 'js' });
        return true;
      }
      lastCandidate = code;
      lastCandidateAt = now;
      return false;
    }

    async function applyZoom(targetZoom) {
      if (!videoTrack || !zoomState.supported || typeof videoTrack.applyConstraints !== 'function') {
        return { supported: false, zoom: 1 };
      }
      const clamped = Math.max(zoomState.min, Math.min(zoomState.max, Number(targetZoom) || 1));
      try {
        await videoTrack.applyConstraints({ advanced: [{ zoom: clamped }] });
        zoomState.zoom = Number(clamped.toFixed(1));
        onZoomChange({
          supported: true,
          zoom: zoomState.zoom,
          min: zoomState.min,
          max: zoomState.max
        });
        return { supported: true, zoom: zoomState.zoom };
      } catch (e) {
        return { supported: zoomState.supported, zoom: zoomState.zoom };
      }
    }

    async function toggleZoom() {
      if (!zoomState.supported) return { supported: false, zoom: 1 };
      const highZoom = Math.min(2.0, zoomState.max);
      const next = zoomState.zoom > 1.25 ? Math.max(1.0, zoomState.min) : highZoom;
      return applyZoom(next);
    }

    function captureFrameCanvas(maxDim) {
      if (!active || !videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
        return null;
      }
      const vw = videoEl.videoWidth;
      const vh = videoEl.videoHeight;
      const limit = maxDim || 1400;
      const scale = Math.min(1, limit / Math.max(vw, vh));
      const dw = Math.max(64, Math.round(vw * scale));
      const dh = Math.max(64, Math.round(vh * scale));
      const snapCanvas = global.document.createElement('canvas');
      snapCanvas.width = dw;
      snapCanvas.height = dh;
      const snapCtx = snapCanvas.getContext('2d');
      if (!snapCtx) return null;
      snapCtx.drawImage(videoEl, 0, 0, vw, vh, 0, 0, dw, dh);
      return snapCanvas;
    }

    function captureFrameBlob(mimeType, quality) {
      return new Promise(function (resolve) {
        const snapCanvas = captureFrameCanvas(1400);
        if (!snapCanvas) {
          resolve(null);
          return;
        }
        const type = mimeType || 'image/jpeg';
        const q = typeof quality === 'number' ? quality : 0.88;
        if (typeof snapCanvas.toBlob === 'function') {
          snapCanvas.toBlob(function (blob) {
            resolve(blob || null);
          }, type, q);
        } else {
          try {
            const dataUrl = snapCanvas.toDataURL(type, q);
            const parts = dataUrl.split(',');
            const bin = global.atob(parts[1] || '');
            const arr = new Uint8Array(bin.length);
            for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
            resolve(new Blob([arr], { type: type }));
          } catch (e) {
            resolve(null);
          }
        }
      });
    }

    async function captureFrameBase64(quality) {
      const snapCanvas = captureFrameCanvas(1400);
      if (!snapCanvas) return null;
      try {
        const dataUrl = snapCanvas.toDataURL('image/jpeg', typeof quality === 'number' ? quality : 0.86);
        const comma = dataUrl.indexOf(',');
        return {
          imageBase64: comma !== -1 ? dataUrl.slice(comma + 1) : dataUrl,
          mimeType: 'image/jpeg'
        };
      } catch (e) {
        return null;
      }
    }

    function updateScanningStatus() {
      if (!active) return;
      if (frameCount === 1) {
        onStatus('Scanning… hold barcode 6–8 in away inside the box');
      } else if (frameCount === 16) {
        onStatus('Scanning (' + frameCount + ' frames)… hold steady 6–8 in away or tap Snap');
      } else if (frameCount > 16 && frameCount % 20 === 0) {
        onStatus('Still scanning (' + frameCount + ' frames)… try better light or tap 📸 Snap');
      }
    }

    async function tick(mySession) {
      if (!active || mySession !== sessionId || !videoEl) return;

      if (!decoding && videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        decoding = true;
        try {
          frameCount++;
          updateScanningStatus();

          const zxing = global.ZXingWASM;
          if (engine === 'zxing' && wasmAvailable && zxing && typeof zxing.readBarcodesFromImageData === 'function') {
            const crop = computeVisibleVideoCrop(videoEl);
            if (crop) {
              if (!canvas) {
                canvas = global.document.createElement('canvas');
                ctx = canvas.getContext('2d', { willReadFrequently: true });
              }
              if (canvas.width !== crop.dw || canvas.height !== crop.dh) {
                canvas.width = crop.dw;
                canvas.height = crop.dh;
              }
              ctx.drawImage(videoEl, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, crop.dw, crop.dh);
              const imgData = ctx.getImageData(0, 0, crop.dw, crop.dh);
              const results = await zxing.readBarcodesFromImageData(imgData, ZXING_LIVE_OPTS);
              if (!active || mySession !== sessionId) return;

              consecutiveErrors = 0;
              const hit = pickZxingHit(results);
              if (hit) {
                stop();
                onDetected(hit);
                return;
              }
            }
          } else if (engine === 'native' && nativeDetector) {
            const codes = await nativeDetector.detect(videoEl);
            if (!active || mySession !== sessionId) return;
            consecutiveErrors = 0;
            if (codes && codes.length > 0 && codes[0].rawValue) {
              const fmt = normalizeFormatName(codes[0].format);
              const code = normalizeDetectedCode(codes[0].rawValue, fmt);
              if (code) {
                stop();
                onDetected({ code: code, format: fmt, engine: 'native' });
                return;
              }
            }
          } else {
            // Pure-JS fallback on visible crop
            const crop = computeVisibleVideoCrop(videoEl);
            if (crop) {
              if (!canvas) {
                canvas = global.document.createElement('canvas');
                ctx = canvas.getContext('2d', { willReadFrequently: true });
              }
              if (canvas.width !== crop.dw || canvas.height !== crop.dh) {
                canvas.width = crop.dw;
                canvas.height = crop.dh;
              }
              ctx.drawImage(videoEl, crop.sx, crop.sy, crop.sw, crop.sh, 0, 0, crop.dw, crop.dh);
              const imgData = ctx.getImageData(0, 0, crop.dw, crop.dh);
              consecutiveErrors = 0;
              const hit = decodeImageData(imgData);
              if (active && mySession === sessionId && hit && hit.code) {
                if (acceptJsFallbackCode(hit)) return;
              }
            }
          }
        } catch (e) {
          consecutiveErrors++;
          if (consecutiveErrors === 5 && active && mySession === sessionId) {
            onStatus('Scanner frame error — try 📸 Snap Barcode or enter digits below.');
          }
        } finally {
          decoding = false;
        }
      }

      if (active && mySession === sessionId) {
        const delayMs = engine === 'zxing' ? 110 : (engine === 'native' ? 150 : 120);
        timer = setTimeout(function () { tick(mySession); }, delayMs);
      }
    }

    async function start() {
      stop();
      const mySession = sessionId;

      if (!videoEl) {
        onError('Camera preview element is unavailable.');
        return false;
      }

      if (!global.navigator || !global.navigator.mediaDevices || !global.navigator.mediaDevices.getUserMedia) {
        onError('Camera access is unavailable here — tap 📸 Snap Barcode or enter digits below.');
        return false;
      }

      onStatus('Starting rear camera & offline barcode engine…');

      // Warm up local ZXing-C++ WASM in parallel with camera permission prompt!
      const wasmPromise = preloadWasm();

      // Prepare native BarcodeDetector only as secondary fallback if WASM fails
      nativeDetector = null;
      if (typeof global.BarcodeDetector !== 'undefined') {
        try {
          nativeDetector = new global.BarcodeDetector({
            formats: ['upc_a', 'upc_e', 'ean_13', 'ean_8', 'code_128', 'code_39', 'itf']
          });
        } catch (e) {
          nativeDetector = null;
        }
      }

      let newStream = null;
      try {
        try {
          // Do NOT force landscape height on portrait iPhones
          newStream = await global.navigator.mediaDevices.getUserMedia({
            video: {
              facingMode: { ideal: 'environment' },
              width: { ideal: 1280 }
            },
            audio: false
          });
        } catch (firstErr) {
          try {
            newStream = await global.navigator.mediaDevices.getUserMedia({
              video: { facingMode: 'environment' },
              audio: false
            });
          } catch (secondErr) {
            newStream = await global.navigator.mediaDevices.getUserMedia({
              video: true,
              audio: false
            });
          }
        }

        // Session guard: user closed modal / clicked Stop while getUserMedia was pending!
        if (mySession !== sessionId) {
          stopTracks(newStream);
          return false;
        }

        stream = newStream;
        const tracks = stream.getVideoTracks ? stream.getVideoTracks() : [];
        videoTrack = tracks[0] || null;

        // Configure iOS Safari inline playback BEFORE assigning srcObject
        videoEl.playsInline = true;
        videoEl.muted = true;
        videoEl.autoplay = true;
        videoEl.setAttribute('playsinline', 'true');
        videoEl.setAttribute('webkit-playsinline', 'true');
        videoEl.setAttribute('muted', 'true');
        videoEl.setAttribute('autoplay', 'true');
        videoEl.srcObject = stream;

        // Play immediately while user gesture is fresh on iOS Safari
        await videoEl.play();

        if (mySession !== sessionId) {
          stopTracks(stream);
          stream = null;
          videoTrack = null;
          return false;
        }

        // Apply optional continuous autofocus + mild zoom (helps iPhone Pro macro focus!)
        if (videoTrack && typeof videoTrack.applyConstraints === 'function') {
          try {
            const caps = typeof videoTrack.getCapabilities === 'function' ? videoTrack.getCapabilities() : {};
            const adv = [];
            if (caps && Array.isArray(caps.focusMode) && caps.focusMode.indexOf('continuous') !== -1) {
              adv.push({ focusMode: 'continuous' });
            }
            if (caps && caps.zoom && typeof caps.zoom.max === 'number' && caps.zoom.max >= 1.5) {
              const minZ = typeof caps.zoom.min === 'number' ? caps.zoom.min : 1;
              const maxZ = caps.zoom.max;
              const idealZ = Math.min(1.6, maxZ);
              zoomState = { supported: true, zoom: Number(idealZ.toFixed(1)), min: minZ, max: maxZ };
              adv.push({ zoom: idealZ });
            }
            if (adv.length > 0) {
              await videoTrack.applyConstraints({ advanced: adv });
            }
            if (mySession !== sessionId) {
              stopTracks(stream);
              stream = null;
              videoTrack = null;
              return false;
            }
            if (zoomState.supported) {
              onZoomChange({
                supported: true,
                zoom: zoomState.zoom,
                min: zoomState.min,
                max: zoomState.max
              });
            }
          } catch (e) {
            // Keep camera running even if optional zoom/focus constraints are rejected
          }
        }

        const isWasmReady = await wasmPromise;
        if (mySession !== sessionId) {
          stopTracks(stream);
          stream = null;
          videoTrack = null;
          return false;
        }

        engine = isWasmReady ? 'zxing' : (nativeDetector ? 'native' : 'js');
        active = true;
        frameCount = 0;
        consecutiveErrors = 0;
        onStatus('Scanning… hold barcode 6–8 in away inside the box');
        tick(mySession);
        return true;
      } catch (err) {
        if (newStream) stopTracks(newStream);
        if (mySession === sessionId) {
          stop();
          const name = err && err.name ? err.name : '';
          const msg = name === 'NotAllowedError' || name === 'PermissionDeniedError'
            ? 'Camera permission denied — allow camera access in Safari Settings, or tap 📸 Snap Barcode.'
            : name === 'NotFoundError' || name === 'DevicesNotFoundError'
              ? 'No camera found — tap 📸 Snap Barcode or enter digits below.'
              : 'Could not open rear camera — tap 📸 Snap Barcode or enter digits below.';
          onError(msg);
        }
        return false;
      }
    }

    return {
      start: start,
      stop: stop,
      isActive: function () { return active; },
      getEngine: function () { return engine; },
      toggleZoom: toggleZoom,
      getZoomState: function () { return Object.assign({}, zoomState); },
      captureFrameBlob: captureFrameBlob,
      captureFrameBase64: captureFrameBase64
    };
  }

  // ===========================================================================
  // PHOTO FILE BARCODE DECODER (ZXing WASM Direct -> Canvas WASM -> Pure-JS)
  // ===========================================================================

  function loadFileToCanvasImageData(file, maxDim) {
    return new Promise(function (resolve) {
      if (!file || typeof FileReader === 'undefined' || typeof Image === 'undefined' || !global.document) {
        resolve(null);
        return;
      }
      const reader = new FileReader();
      reader.onerror = function () { resolve(null); };
      reader.onload = function () {
        const img = new Image();
        img.onerror = function () { resolve(null); };
        img.onload = function () {
          try {
            const limit = maxDim || 1600;
            let w = img.naturalWidth || img.width;
            let h = img.naturalHeight || img.height;
            if (!w || !h) {
              resolve(null);
              return;
            }
            if (w > limit || h > limit) {
              if (w >= h) {
                h = Math.round((h * limit) / w);
                w = limit;
              } else {
                w = Math.round((w * limit) / h);
                h = limit;
              }
            }
            const c = global.document.createElement('canvas');
            c.width = w;
            c.height = h;
            const context = c.getContext('2d', { willReadFrequently: true });
            context.fillStyle = '#FFFFFF';
            context.fillRect(0, 0, w, h);
            context.drawImage(img, 0, 0, w, h);
            resolve({
              img: img,
              w: w,
              h: h,
              imgData: context.getImageData(0, 0, w, h)
            });
          } catch (e) {
            resolve(null);
          }
        };
        img.src = String(reader.result || '');
      };
      reader.readAsDataURL(file);
    });
  }

  /**
   * Decode a barcode directly from a snapped/uploaded File or Blob (100% offline):
   *  1. Local ZXing-C++ WASM directly on File/Blob (<100ms for JPEG/PNG, any angle/format)
   *  2. Canvas-decoded ImageData -> ZXing-C++ WASM (handles iPhone HEIC & huge 48MP photos!)
   *  3. Pure-JS 1D fallback (upright + 90° rotated) if WASM is unavailable
   */
  async function decodeImageFile(file) {
    if (!file) return null;

    const zxing = global.ZXingWASM;
    const wasmReady = zxing && typeof zxing.readBarcodes === 'function' ? await preloadWasm() : false;

    // 1. Fast direct WASM decode on File/Blob
    if (wasmReady) {
      try {
        const directResults = await zxing.readBarcodes(file, ZXING_PHOTO_OPTS);
        const directHit = pickZxingHit(directResults);
        if (directHit) return directHit;
      } catch (e) {
        // E.g. HEIC image not supported by stb_image -> fall through to Safari canvas decode
      }
    }

    // 2. Render to canvas (Safari natively decodes HEIC + downscales 48MP photos cleanly)
    const rendered = await loadFileToCanvasImageData(file, 1600);
    if (!rendered || !rendered.imgData) return null;

    if (wasmReady && typeof zxing.readBarcodesFromImageData === 'function') {
      try {
        const canvasResults = await zxing.readBarcodesFromImageData(rendered.imgData, ZXING_PHOTO_OPTS);
        const canvasHit = pickZxingHit(canvasResults);
        if (canvasHit) return canvasHit;
      } catch (e) {}
    }

    // 3. Pure-JS fallback (upright + 90° rotated)
    const jsHit = decodeImageData(rendered.imgData);
    if (jsHit) return jsHit;

    try {
      const c2 = global.document.createElement('canvas');
      c2.width = rendered.h;
      c2.height = rendered.w;
      const ctx2 = c2.getContext('2d', { willReadFrequently: true });
      ctx2.translate(rendered.h / 2, rendered.w / 2);
      ctx2.rotate(Math.PI / 2);
      ctx2.drawImage(rendered.img, -rendered.w / 2, -rendered.h / 2, rendered.w, rendered.h);
      const hitRot = decodeImageData(ctx2.getImageData(0, 0, rendered.h, rendered.w));
      return hitRot || null;
    } catch (e) {
      return null;
    }
  }

  CS.Barcode = {
    WASM_PATH: WASM_PATH,
    ZXING_FORMATS: ZXING_FORMATS,
    preloadWasm: preloadWasm,
    verifyGs1Checksum: verifyGs1Checksum,
    normalizeDetectedCode: normalizeDetectedCode,
    decodeLumaRow: decodeLumaRow,
    decodeImageData: decodeImageData,
    decodeImageDataAsync: decodeImageDataAsync,
    decodeImageFile: decodeImageFile,
    createCameraScanner: createCameraScanner
  };
})(typeof window !== 'undefined' ? window : globalThis);
