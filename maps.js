(function (global) {
  'use strict';

  const CS = (global.ClubShopper = global.ClubShopper || {});

  // =========================================================================
  // 1. STORAGE KEYS, STORE METADATA & 18 STRUCTURAL WAREHOUSE ZONES
  // =========================================================================

  const STORAGE_KEYS = {
    STATE: 'club_optimizer_v1_state',
    COORDS_COSTCO: 'club_optimizer_v1_coords_costco',
    COORDS_SAMS: 'club_optimizer_v1_coords_sams',
    ITEMS: 'club_optimizer_v1_items',
    CUSTOM_DICT_COSTCO: 'club_optimizer_v1_dict_costco',
    CUSTOM_DICT_SAMS: 'club_optimizer_v1_dict_sams',
    PRICE_MEM_COSTCO: 'club_optimizer_v1_price_costco',
    PRICE_MEM_SAMS: 'club_optimizer_v1_price_sams',
    AVAIL_MEM_COSTCO: 'club_optimizer_v1_avail_costco',
    AVAIL_MEM_SAMS: 'club_optimizer_v1_avail_sams'
  };

  const STORES = {
    costco: {
      id: 'costco',
      name: 'Costco Southlake (#669)',
      shortName: 'Costco Southlake',
      address: '2601 E State Hwy 114, Southlake, TX',
      brandColor: '#005DAA',
      anchors: {
        ENTRANCE: { x: 11.0, y: 92.5 },
        CHECKOUT: { x: 45.6, y: 87.5 }
      }
    },
    sams: {
      id: 'sams',
      name: "Sam's Club Keller",
      shortName: "Sam's Club Keller",
      address: '201 Golden Triangle Blvd, Keller, TX',
      brandColor: '#0067A0',
      anchors: {
        ENTRANCE: { x: 87.5, y: 92.5 },
        CHECKOUT: { x: 44.0, y: 87.5 }
      },
      scanAndGoExit: { x: 11.0, y: 94.9 }
    }
  };

  // Unified 18 structural warehouse zones (strict open_fridge vs dairy_cooler separation)
  const ZONES = [
    { id: 'seasonal_entrance', name: 'Seasonal & Home', short: 'Seasonal/Home', sub: 'Front Fence • Seasonal • Home', icon: '🏠', cold: false, physics: 'ambient' },
    { id: 'electronics_tvs', name: 'Electronics & TVs', short: 'Electronics', sub: 'TVs • Tech • Appliances', icon: '📺', cold: false, physics: 'ambient' },
    { id: 'clothing_books', name: 'Clothing & Books', short: 'Clothing/Books', sub: 'Apparel • Books • Center Tables', icon: '👕', cold: false, physics: 'ambient' },
    { id: 'wine_beer', name: 'Wine & Beer', short: 'Wine & Beer', sub: 'Wine • Beer • Seltzers', icon: '🍷', cold: false, physics: 'heavy' },
    { id: 'dry_produce', name: 'Dry Produce', short: 'Dry Produce', sub: 'Potatoes • Tomatoes • Fruit', icon: '🍅', cold: false, physics: 'heavy' },
    { id: 'produce_cooler', name: 'Walk-in Produce Cooler', short: 'Produce Cooler', sub: 'Berries • Salads • Greens', icon: '🥗', cold: true, physics: 'cold' },
    { id: 'bakery', name: 'Bakery', short: 'Bakery', sub: 'Bagels • Mini Cookies • Bread', icon: '🥯', cold: false, physics: 'fragile' },
    { id: 'meat_seafood', name: 'Meat & Seafood', short: 'Meat & Seafood', sub: 'Ground Beef • Chicken • Fish', icon: '🥩', cold: true, physics: 'cold' },
    { id: 'rotisserie_deli', name: 'Rotisserie & Deli', short: 'Rotisserie/Deli', sub: 'Rotisserie • Prepared Meals', icon: '🍗', cold: true, physics: 'cold' },
    { id: 'open_fridge', name: 'Open Refrigerated Cases', short: 'Open Fridge', sub: 'Whipped Cream • Cookie Dough • Butter • Cheese', icon: '🧈', cold: true, physics: 'cold' },
    { id: 'dairy_cooler', name: 'Walk-in Dairy Cooler', short: 'Dairy Cooler', sub: 'Milk • Choc Milk • Eggs • Heavy Cream', icon: '🥛', cold: true, physics: 'cold' },
    { id: 'freezers', name: 'Freezer Aisles', short: 'Freezers', sub: 'Frozen • Ice Cream', icon: '🧊', cold: true, physics: 'cold' },
    { id: 'snacks_candy', name: 'Snacks & Candy', short: 'Snacks/Candy', sub: 'Chips • Nuts • Bars • Cereal', icon: '🍿', cold: false, physics: 'ambient' },
    { id: 'pantry_baking', name: 'Pantry & Baking', short: 'Pantry/Baking', sub: 'Coffee • Pasta • Oils • Sauces', icon: '🍝', cold: false, physics: 'heavy' },
    { id: 'beverages_water', name: 'Beverages & Water', short: 'Bev & Water', sub: 'Poppi • Sodas • Water', icon: '🥤', cold: false, physics: 'heavy' },
    { id: 'paper_cleaning', name: 'Paper Goods & Cleaning', short: 'Paper/Clean', sub: 'TP • Towels • Laundry', icon: '🧻', cold: false, physics: 'heavy' },
    { id: 'pharmacy_health', name: 'Pharmacy & Health', short: 'Pharmacy/HBA', sub: 'OTC • Vitamins • Personal Care', icon: '💊', cold: false, physics: 'ambient' },
    { id: 'tire_auto', name: 'Tire & Auto / Pets', short: 'Tire/Auto/Pets', sub: 'Tire Center • Auto • Pet Food', icon: '🛞', cold: false, physics: 'heavy' }
  ];

  const ZONE_MAP = Object.fromEntries(ZONES.map(function (z) { return [z.id, z]; }));

  // Costco Southlake (#669) Default Coordinates (Mapped from actual walkthrough)
  const DEFAULT_COORDS_COSTCO = {
    seasonal_entrance: { x: 15, y: 74 },
    electronics_tvs:   { x: 15, y: 53 },
    clothing_books:    { x: 33, y: 54 },
    wine_beer:         { x: 15, y: 31 },
    dry_produce:       { x: 33, y: 31 },
    produce_cooler:    { x: 14, y: 12 },
    bakery:            { x: 35, y: 11 },
    meat_seafood:      { x: 54, y: 11 },
    rotisserie_deli:   { x: 71, y: 11 },
    open_fridge:       { x: 61, y: 29 },
    dairy_cooler:      { x: 88, y: 16 },
    freezers:          { x: 80, y: 52 },
    snacks_candy:      { x: 51, y: 60 },
    pantry_baking:     { x: 66, y: 60 },
    beverages_water:   { x: 92, y: 36 },
    paper_cleaning:    { x: 92, y: 59 },
    pharmacy_health:   { x: 33, y: 74 },
    tire_auto:         { x: 85, y: 76 }
  };

  // Sam's Club Keller (201 Golden Triangle Blvd) Default Coordinates
  const DEFAULT_COORDS_SAMS = {
    electronics_tvs:   { x: 85, y: 72 },
    seasonal_entrance: { x: 85, y: 52 },
    clothing_books:    { x: 66, y: 58 },
    wine_beer:         { x: 85, y: 31 },
    dry_produce:       { x: 66, y: 31 },
    produce_cooler:    { x: 86, y: 13 },
    bakery:            { x: 65, y: 11 },
    meat_seafood:      { x: 46, y: 11 },
    rotisserie_deli:   { x: 29, y: 11 },
    open_fridge:       { x: 39, y: 29 },
    dairy_cooler:      { x: 13, y: 16 },
    freezers:          { x: 22, y: 51 },
    snacks_candy:      { x: 49, y: 58 },
    pantry_baking:     { x: 35, y: 58 },
    beverages_water:   { x: 10, y: 37 },
    paper_cleaning:    { x: 10, y: 60 },
    pharmacy_health:   { x: 66, y: 75 },
    tire_auto:         { x: 14, y: 76 }
  };

  // =========================================================================
  // 2. COORDINATE & ANCHOR HELPERS (MIRROR-SAFE)
  // =========================================================================

  function round1(n) {
    return Number(Number(n).toFixed(1));
  }

  function cloneCoords(coords) {
    const out = {};
    for (let i = 0; i < ZONES.length; i++) {
      const zid = ZONES[i].id;
      const pt = coords && coords[zid];
      if (pt && Number.isFinite(Number(pt.x)) && Number.isFinite(Number(pt.y))) {
        out[zid] = { x: round1(pt.x), y: round1(pt.y) };
      }
    }
    return out;
  }

  function mirrorCoords(coords) {
    const out = {};
    if (!coords || typeof coords !== 'object') return out;
    const keys = Object.keys(coords);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const pt = coords[k];
      if (pt && Number.isFinite(Number(pt.x)) && Number.isFinite(Number(pt.y))) {
        out[k] = {
          x: round1(100 - Number(pt.x)),
          y: round1(Number(pt.y))
        };
      }
    }
    return out;
  }

  function getDefaultCoords(storeId, mirrored) {
    const base = storeId === 'sams' ? DEFAULT_COORDS_SAMS : DEFAULT_COORDS_COSTCO;
    const cloned = cloneCoords(base);
    return mirrored ? mirrorCoords(cloned) : cloned;
  }

  function getStoreAnchors(storeId, opts) {
    const options = opts || {};
    const mirrored = Boolean(options.mirrored);
    const samsScanAndGo = Boolean(options.samsScanAndGo);
    const store = STORES[storeId] || STORES.costco;

    const baseEntrance = store.anchors.ENTRANCE;
    let baseCheckout = store.anchors.CHECKOUT;
    let exitLabel = 'Checkout';

    if (store.id === 'sams' && samsScanAndGo && store.scanAndGoExit) {
      baseCheckout = store.scanAndGoExit;
      exitLabel = 'Scan & Go Exit';
    }

    const entranceX = mirrored ? round1(100 - baseEntrance.x) : round1(baseEntrance.x);
    const checkoutX = mirrored ? round1(100 - baseCheckout.x) : round1(baseCheckout.x);

    return {
      ENTRANCE: { x: entranceX, y: round1(baseEntrance.y) },
      CHECKOUT: { x: checkoutX, y: round1(baseCheckout.y) },
      exitLabel: exitLabel
    };
  }

  // =========================================================================
  // 3. ARCHITECTURAL SVG FLOOR PLANS (NO ASPECT DISTORTION, CLEAN MIRRORING)
  // =========================================================================

  function getCostcoSvg() {
    return `
      <svg viewBox="0 0 1000 688" preserveAspectRatio="xMidYMid meet" class="w-full h-full block">
        <defs>
          <pattern id="concreteGridC" width="40" height="40" patternUnits="userSpaceOnUse">
            <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#e2e8f0" stroke-width="0.8" />
          </pattern>
          <pattern id="coolerHatchC" width="10" height="10" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
            <line x1="0" y1="0" x2="0" y2="10" stroke="#bae6fd" stroke-width="1.5" />
          </pattern>
        </defs>
        <rect x="0" y="0" width="1000" height="688" fill="#f8fafc" />
        <rect x="24" y="20" width="952" height="648" fill="url(#concreteGridC)" />
        <rect x="24" y="20" width="952" height="648" rx="6" fill="none" stroke="#334155" stroke-width="5" />
        <rect x="92" y="96" width="816" height="466" rx="14" fill="none" stroke="#eff6ff" stroke-width="44" />

        <!-- NORTH BACK WALL -->
        <rect x="30" y="26" width="218" height="66" rx="4" fill="url(#coolerHatchC)" stroke="#0284C7" stroke-width="1.8" stroke-dasharray="5 3" />
        <text x="139" y="52" text-anchor="middle" font-size="9.5" font-weight="800" fill="#0369a1">PRODUCE COOLER</text>
        <text x="139" y="66" text-anchor="middle" font-size="7.5" font-weight="600" fill="#0284c7">Berries • Salads • Walk-in</text>

        <rect x="258" y="26" width="176" height="58" rx="4" fill="#fffbeb" stroke="#f59e0b" stroke-width="1.5" />
        <text x="346" y="50" text-anchor="middle" font-size="9.5" font-weight="800" fill="#92400e">BAKERY</text>
        <text x="346" y="64" text-anchor="middle" font-size="7.5" font-weight="600" fill="#b45309">Bagels • Mini Cookies</text>

        <rect x="444" y="26" width="184" height="58" rx="4" fill="#fef2f2" stroke="#ef4444" stroke-width="1.5" />
        <text x="536" y="50" text-anchor="middle" font-size="9.5" font-weight="800" fill="#991b1b">MEAT &amp; SEAFOOD</text>
        <text x="536" y="64" text-anchor="middle" font-size="7.5" font-weight="600" fill="#b91c1c">Ground Beef • Chicken</text>

        <rect x="638" y="26" width="150" height="58" rx="4" fill="#fff7ed" stroke="#f97316" stroke-width="1.5" />
        <text x="713" y="50" text-anchor="middle" font-size="9.5" font-weight="800" fill="#9a3412">ROTISSERIE &amp; DELI</text>
        <text x="713" y="64" text-anchor="middle" font-size="7.5" font-weight="600" fill="#c2410c">Prepared Meals</text>

        <rect x="798" y="26" width="172" height="122" rx="4" fill="url(#coolerHatchC)" stroke="#0284C7" stroke-width="1.8" stroke-dasharray="5 3" />
        <text x="884" y="76" text-anchor="middle" font-size="9.5" font-weight="800" fill="#0369a1">DAIRY COOLER</text>
        <text x="884" y="91" text-anchor="middle" font-size="7.5" font-weight="600" fill="#0284c7">Milk • Eggs • Heavy Cream</text>

        <!-- WEST SIDE -->
        <rect x="76" y="128" width="146" height="156" rx="6" fill="#faf5ff" stroke="#c084fc" stroke-width="1.3" />
        <text x="149" y="146" text-anchor="middle" font-size="9" font-weight="800" fill="#6b21a8">WINE &amp; BEER</text>
        <text x="149" y="158" text-anchor="middle" font-size="7.5" font-weight="600" fill="#7e22ce">Aisles 401–403</text>

        <rect x="76" y="302" width="146" height="122" rx="6" fill="#f1f5f9" stroke="#64748b" stroke-width="1.2" />
        <text x="149" y="320" text-anchor="middle" font-size="8.8" font-weight="800" fill="#1e293b">ELECTRONICS &amp; TVs</text>

        <rect x="76" y="442" width="146" height="108" rx="6" fill="#fefce8" stroke="#eab308" stroke-width="1.3" />
        <text x="149" y="472" text-anchor="middle" font-size="9" font-weight="800" fill="#854d0e">SEASONAL &amp; HOME</text>

        <rect x="26" y="432" width="40" height="142" rx="3" fill="#e2e8f0" stroke="#64748b" stroke-width="1.6" stroke-dasharray="4 2" />
        <text x="46" y="503" text-anchor="middle" font-size="8.5" font-weight="800" fill="#334155" transform="rotate(-90 46 503)">TIRE CENTER</text>

        <!-- NORTH-CENTER -->
        <rect x="242" y="124" width="176" height="158" rx="6" fill="#f0fdf4" stroke="#4ade80" stroke-width="1.4" />
        <text x="330" y="142" text-anchor="middle" font-size="9" font-weight="800" fill="#166534">DRY PRODUCE</text>
        <text x="330" y="154" text-anchor="middle" font-size="7.3" font-weight="600" fill="#15803d">Potatoes • Tomatoes</text>

        <rect x="444" y="124" width="332" height="134" rx="6" fill="#e0f2fe" stroke="#0284C7" stroke-width="1.5" stroke-dasharray="4 2" />
        <text x="610" y="142" text-anchor="middle" font-size="9" font-weight="800" fill="#0369a1">OPEN REFRIGERATED CASES</text>
        <text x="610" y="154" text-anchor="middle" font-size="7.5" font-weight="600" fill="#0284c7">Whipped Cream • Cookie Dough • Butter • Cheese</text>

        <!-- CENTER -->
        <rect x="242" y="302" width="176" height="128" rx="6" fill="#f8fafc" stroke="#94a3b8" stroke-width="1.2" />
        <text x="330" y="320" text-anchor="middle" font-size="8.8" font-weight="800" fill="#334155">CLOTHING &amp; BOOKS</text>

        <rect x="242" y="446" width="176" height="104" rx="6" fill="#f0fdfa" stroke="#14b8a6" stroke-width="1.4" />
        <text x="330" y="472" text-anchor="middle" font-size="8.5" font-weight="800" fill="#115e59">PHARMACY &amp; HEALTH</text>

        <rect x="438" y="282" width="146" height="268" rx="6" fill="#fef2f2" stroke="#f87171" stroke-width="1.1" />
        <text x="511" y="300" text-anchor="middle" font-size="8.5" font-weight="800" fill="#991b1b">SNACKS &amp; CANDY</text>

        <rect x="596" y="282" width="132" height="268" rx="6" fill="#fffbeb" stroke="#d97706" stroke-width="1.1" />
        <text x="662" y="300" text-anchor="middle" font-size="8.5" font-weight="800" fill="#92400e">PANTRY &amp; BAKING</text>

        <!-- EAST SIDE -->
        <rect x="742" y="264" width="120" height="196" rx="6" fill="#e0f2fe" stroke="#0284C7" stroke-width="1.5" stroke-dasharray="4 2" />
        <text x="802" y="282" text-anchor="middle" font-size="8.5" font-weight="800" fill="#0369a1">FREEZER AISLES</text>

        <rect x="874" y="162" width="96" height="162" rx="5" fill="#ecfeff" stroke="#06b6d4" stroke-width="1.4" />
        <text x="922" y="238" text-anchor="middle" font-size="8.5" font-weight="800" fill="#155e75">BEVERAGES</text>
        <text x="922" y="252" text-anchor="middle" font-size="7" font-weight="600" fill="#0e7490">Poppi • Sodas</text>

        <rect x="874" y="336" width="96" height="142" rx="5" fill="#f1f5f9" stroke="#64748b" stroke-width="1.4" />
        <text x="922" y="400" text-anchor="middle" font-size="8.2" font-weight="800" fill="#334155">PAPER GOODS</text>
        <text x="922" y="414" text-anchor="middle" font-size="7" font-weight="600" fill="#475569">TP • Towels</text>

        <rect x="742" y="476" width="228" height="74" rx="5" fill="#f1f5f9" stroke="#94a3b8" stroke-width="1.3" />
        <text x="856" y="512" text-anchor="middle" font-size="8.5" font-weight="800" fill="#334155">AUTO • PETS • SUNDRIES</text>

        <!-- SOUTH FRONT END -->
        <rect x="44" y="638" width="132" height="32" rx="5" fill="#d1fae5" stroke="#059669" stroke-width="2" />
        <text x="110" y="658" text-anchor="middle" font-size="11" font-weight="800" fill="#065f46">ENTRANCE</text>
        <line x1="192" y1="572" x2="192" y2="666" stroke="#64748b" stroke-width="2.5" stroke-dasharray="5 3" />

        <rect x="206" y="580" width="104" height="50" rx="5" fill="#fff1f2" stroke="#fb7185" stroke-width="1.6" />
        <text x="258" y="608" text-anchor="middle" font-size="8.5" font-weight="800" fill="#be123c">SELF-CHECKOUT</text>

        <rect x="322" y="578" width="268" height="52" rx="6" fill="#fef2f2" stroke="#E31837" stroke-width="1.8" />
        <rect x="386" y="595" width="140" height="18" rx="4" fill="#E31837" />
        <text x="456" y="608" text-anchor="middle" font-size="10" font-weight="800" fill="#ffffff">CHECKOUT LANES</text>

        <rect x="602" y="616" width="84" height="44" rx="4" fill="#fff7ed" stroke="#fb923c" stroke-width="1.4" />
        <text x="644" y="642" text-anchor="middle" font-size="8" font-weight="800" fill="#c2410c">FOOD COURT</text>

        <rect x="694" y="616" width="88" height="44" rx="4" fill="#f1f5f9" stroke="#64748b" stroke-width="1.4" />
        <text x="738" y="642" text-anchor="middle" font-size="7.5" font-weight="800" fill="#334155">MEMBERSHIP</text>

        <rect x="790" y="616" width="76" height="44" rx="4" fill="#f0fdfa" stroke="#14b8a6" stroke-width="1.4" />
        <text x="828" y="642" text-anchor="middle" font-size="7.5" font-weight="800" fill="#115e59">OPTICAL</text>

        <rect x="876" y="640" width="88" height="28" rx="4" fill="#fee2e2" stroke="#E31837" stroke-width="1.8" />
        <text x="920" y="658" text-anchor="middle" font-size="10" font-weight="800" fill="#b91c1c">EXIT →</text>
      </svg>
    `;
  }

  function getSamsSvg(mirrored) {
    const isMirrored = Boolean(mirrored);
    const rx = function (x, w) { return isMirrored ? (1000 - x - w) : x; };
    const tx = function (x) { return isMirrored ? (1000 - x) : x; };

    function rectEl(x, y, w, h, r, fill, stroke, sw, dash) {
      const dashAttr = dash ? ` stroke-dasharray="${dash}"` : '';
      return `<rect x="${rx(x, w)}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"${dashAttr} />`;
    }

    function textEl(x, y, size, weight, fill, label) {
      return `<text x="${tx(x)}" y="${y}" text-anchor="middle" font-size="${size}" font-weight="${weight}" fill="${fill}">${label}</text>`;
    }

    return `
      <svg viewBox="0 0 1000 688" preserveAspectRatio="xMidYMid meet" class="w-full h-full block">
        <defs>
          <pattern id="concreteGridS" width="40" height="40" patternUnits="userSpaceOnUse">
            <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#e2e8f0" stroke-width="0.8" />
          </pattern>
          <pattern id="coolerHatchS" width="10" height="10" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">
            <line x1="0" y1="0" x2="0" y2="10" stroke="#99f6e4" stroke-width="1.5" />
          </pattern>
        </defs>
        <rect x="0" y="0" width="1000" height="688" fill="#f8fafc" />
        <rect x="24" y="20" width="952" height="648" fill="url(#concreteGridS)" />
        <rect x="24" y="20" width="952" height="648" rx="6" fill="none" stroke="#0f172a" stroke-width="5" />
        <rect x="92" y="96" width="816" height="466" rx="14" fill="none" stroke="#f0fdfa" stroke-width="44" />

        <!-- NORTH BACK WALL (Sam's Club Keller${isMirrored ? ' — Mirrored' : ''}) -->
        ${rectEl(30, 26, 176, 122, 4, 'url(#coolerHatchS)', '#00857C', 1.8, '5 3')}
        ${textEl(118, 76, 9.5, 800, '#0f766e', 'DAIRY COOLER')}
        ${textEl(118, 91, 7.5, 600, '#00857C', 'Milk • Eggs • Heavy Cream')}

        ${rectEl(216, 26, 150, 58, 4, '#fff7ed', '#f97316', 1.5)}
        ${textEl(291, 50, 9.5, 800, '#9a3412', 'ROTISSERIE &amp; DELI')}
        ${textEl(291, 64, 7.5, 600, '#c2410c', "Member's Mark Meals")}

        ${rectEl(376, 26, 184, 58, 4, '#fef2f2', '#ef4444', 1.5)}
        ${textEl(468, 50, 9.5, 800, '#991b1b', 'MEAT &amp; SEAFOOD')}
        ${textEl(468, 64, 7.5, 600, '#b91c1c', 'Ground Beef • Chicken')}

        ${rectEl(570, 26, 176, 58, 4, '#fffbeb', '#f59e0b', 1.5)}
        ${textEl(658, 50, 9.5, 800, '#92400e', 'BAKERY')}
        ${textEl(658, 64, 7.5, 600, '#b45309', 'Bagels • Mini Cookies')}

        ${rectEl(756, 26, 214, 66, 4, 'url(#coolerHatchS)', '#00857C', 1.8, '5 3')}
        ${textEl(863, 52, 9.5, 800, '#0f766e', 'PRODUCE COOLER')}
        ${textEl(863, 66, 7.5, 600, '#00857C', 'Berries • Salads • Walk-in')}

        <!-- SIDE A (Beverages / Paper / Tire / Freezers) -->
        ${rectEl(30, 162, 110, 162, 5, '#ecfeff', '#06b6d4', 1.4)}
        ${textEl(85, 238, 8.5, 800, '#155e75', 'BEVERAGES')}
        ${textEl(85, 252, 7, 600, '#0e7490', 'Poppi • Sodas')}

        ${rectEl(30, 336, 110, 142, 5, '#f1f5f9', '#64748b', 1.4)}
        ${textEl(85, 400, 8.2, 800, '#334155', 'PAPER GOODS')}
        ${textEl(85, 414, 7, 600, '#475569', 'TP • Towels')}

        ${rectEl(30, 488, 210, 66, 5, '#e2e8f0', '#64748b', 1.4)}
        ${textEl(135, 524, 8.5, 800, '#334155', 'TIRE &amp; BATTERY / PETS')}

        ${rectEl(154, 264, 120, 214, 6, '#e0f2fe', '#0284C7', 1.5, '4 2')}
        ${textEl(214, 282, 8.5, 800, '#0369a1', 'FREEZER AISLES')}

        <!-- NORTH-CENTER -->
        ${rectEl(226, 124, 332, 134, 6, '#e0f2fe', '#0284C7', 1.5, '4 2')}
        ${textEl(392, 142, 9, 800, '#0369a1', 'OPEN REFRIGERATED CASES')}
        ${textEl(392, 154, 7.5, 600, '#0284c7', 'Whipped Cream • Cookie Dough • Butter • Cheese')}

        ${rectEl(576, 124, 176, 158, 6, '#f0fdf4', '#4ade80', 1.4)}
        ${textEl(664, 142, 9, 800, '#166534', 'DRY PRODUCE')}
        ${textEl(664, 154, 7.3, 600, '#15803d', 'Potatoes • Tomatoes')}

        <!-- CENTER -->
        ${rectEl(288, 282, 132, 268, 6, '#fffbeb', '#d97706', 1.1)}
        ${textEl(354, 300, 8.5, 800, '#92400e', 'PANTRY &amp; BAKING')}

        ${rectEl(432, 282, 132, 268, 6, '#fef2f2', '#f87171', 1.1)}
        ${textEl(498, 300, 8.5, 800, '#991b1b', 'SNACKS &amp; CANDY')}

        ${rectEl(576, 302, 176, 148, 6, '#f8fafc', '#94a3b8', 1.2)}
        ${textEl(664, 320, 8.8, 800, '#334155', 'CLOTHING &amp; BOOKS')}

        ${rectEl(576, 464, 176, 90, 6, '#f0fdfa', '#14b8a6', 1.4)}
        ${textEl(664, 512, 8.5, 800, '#115e59', 'PHARMACY &amp; HEALTH')}

        <!-- SIDE B (Wine / Seasonal / Electronics) -->
        ${rectEl(774, 128, 146, 156, 6, '#faf5ff', '#c084fc', 1.3)}
        ${textEl(847, 146, 9, 800, '#6b21a8', 'WINE &amp; BEER')}

        ${rectEl(774, 302, 146, 122, 6, '#fefce8', '#eab308', 1.3)}
        ${textEl(847, 320, 8.8, 800, '#854d0e', 'SEASONAL &amp; HOME')}

        ${rectEl(774, 442, 146, 108, 6, '#f1f5f9', '#64748b', 1.2)}
        ${textEl(847, 472, 8.8, 800, '#1e293b', 'ELECTRONICS &amp; TVs')}

        <!-- SOUTH FRONT END -->
        ${rectEl(44, 638, 132, 30, 4, '#ccfbf1', '#00857C', 2)}
        ${textEl(110, 657, 9.5, 800, '#0f766e', 'SCAN &amp; GO EXIT')}

        ${rectEl(190, 616, 90, 44, 4, '#fff7ed', '#fb923c', 1.4)}
        ${textEl(235, 642, 8.5, 800, '#c2410c', 'CAFÉ')}

        ${rectEl(296, 578, 286, 52, 6, '#eff6ff', '#0067A0', 1.8)}
        ${rectEl(366, 595, 146, 18, 4, '#0067A0', 'none', 0)}
        ${textEl(439, 608, 10, 800, '#ffffff', 'CHECKOUT LANES')}

        ${rectEl(602, 616, 124, 44, 4, '#f1f5f9', '#64748b', 1.4)}
        ${textEl(664, 642, 7.8, 800, '#334155', 'MEMBER SERVICES')}

        ${rectEl(812, 638, 132, 32, 5, '#d1fae5', '#059669', 2)}
        ${textEl(878, 658, 11, 800, '#065f46', 'ENTRANCE')}
      </svg>
    `;
  }

  // =========================================================================
  // 4. EXACT ROUTE OPTIMIZER (HELD-KARP DP <= 14, OR-OPT + 2-OPT > 14)
  // =========================================================================

  function dist(a, b) {
    const dx = (a.x - b.x) * 1.45;
    const dy = a.y - b.y;
    return Math.hypot(dx, dy);
  }

  function legCost(order, startPt, endPt) {
    if (!order.length) return 0;
    let total = dist(startPt, order[0]);
    for (let i = 0; i < order.length - 1; i++) {
      total += dist(order[i], order[i + 1]);
    }
    total += dist(order[order.length - 1], endPt);
    return total;
  }

  // Exact open-path Held-Karp DP for N <= 14 (guaranteed global optimum)
  function solveExactHeldKarp(nodes, startPt, endPt) {
    const n = nodes.length;
    if (n <= 1) return nodes.slice();

    const dStart = new Float64Array(n);
    const dEnd = new Float64Array(n);
    const dMat = new Float64Array(n * n);
    for (let i = 0; i < n; i++) {
      dStart[i] = dist(startPt, nodes[i]);
      dEnd[i] = dist(nodes[i], endPt);
      for (let j = 0; j < n; j++) {
        dMat[i * n + j] = i === j ? 0 : dist(nodes[i], nodes[j]);
      }
    }

    const numMasks = 1 << n;
    const dp = new Float64Array(numMasks * n);
    const parent = new Int8Array(numMasks * n);
    dp.fill(Infinity);
    parent.fill(-1);

    for (let i = 0; i < n; i++) {
      dp[(1 << i) * n + i] = dStart[i];
    }

    const fullMask = numMasks - 1;
    for (let mask = 1; mask < fullMask; mask++) {
      const baseOff = mask * n;
      for (let last = 0; last < n; last++) {
        if ((mask & (1 << last)) === 0) continue;
        const curCost = dp[baseOff + last];
        if (curCost === Infinity) continue;
        const rowOff = last * n;
        for (let nxt = 0; nxt < n; nxt++) {
          const bit = 1 << nxt;
          if ((mask & bit) !== 0) continue;
          const nextMask = mask | bit;
          const nextIdx = nextMask * n + nxt;
          const cand = curCost + dMat[rowOff + nxt];
          if (cand < dp[nextIdx]) {
            dp[nextIdx] = cand;
            parent[nextIdx] = last;
          }
        }
      }
    }

    let bestLast = 0;
    let bestCost = Infinity;
    const fullOff = fullMask * n;
    for (let i = 0; i < n; i++) {
      const total = dp[fullOff + i] + dEnd[i];
      if (total < bestCost) {
        bestCost = total;
        bestLast = i;
      }
    }

    const order = new Array(n);
    let mask = fullMask;
    let cur = bestLast;
    for (let pos = n - 1; pos >= 0; pos--) {
      order[pos] = nodes[cur];
      const prev = parent[mask * n + cur];
      mask ^= (1 << cur);
      cur = prev;
    }
    return order;
  }

  // Local improvement: 2-opt + Or-opt (segment lengths 1, 2, 3)
  function refinePath(initialPath, startPt, endPt) {
    const path = initialPath.slice();
    const n = path.length;
    if (n <= 1) return path;

    let improved = true;
    let iter = 0;
    while (improved && iter < 80) {
      improved = false;
      iter++;

      // 2-opt reversals
      for (let i = 0; i < n - 1; i++) {
        for (let j = i + 1; j < n; j++) {
          const prevPt = i === 0 ? startPt : path[i - 1];
          const nextPt = j === n - 1 ? endPt : path[j + 1];
          const currCost = dist(prevPt, path[i]) + dist(path[j], nextPt);
          const swapCost = dist(prevPt, path[j]) + dist(path[i], nextPt);
          if (swapCost + 1e-6 < currCost) {
            let l = i;
            let r = j;
            while (l < r) {
              const tmp = path[l];
              path[l] = path[r];
              path[r] = tmp;
              l++;
              r--;
            }
            improved = true;
          }
        }
      }

      // Or-opt: relocate contiguous segments of length 1, 2, or 3
      for (let segLen = 1; segLen <= 3 && segLen < n; segLen++) {
        for (let i = 0; i <= n - segLen; i++) {
          const prevI = i === 0 ? startPt : path[i - 1];
          const nextI = i + segLen === n ? endPt : path[i + segLen];
          const firstSeg = path[i];
          const lastSeg = path[i + segLen - 1];
          const removeGain = dist(prevI, firstSeg) + dist(lastSeg, nextI) - dist(prevI, nextI);

          let bestPos = -1;
          let bestDelta = -1e-6;
          for (let j = 0; j <= n - segLen; j++) {
            if (j === i) continue;
            // Insertion index j in the array with segment [i..i+segLen-1] removed
            let insPrev;
            let insNext;
            if (j < i) {
              insPrev = j === 0 ? startPt : path[j - 1];
              insNext = path[j];
            } else {
              // After removal, index j corresponds to before original index (j + segLen)
              insPrev = path[j + segLen - 1];
              insNext = j + segLen === n ? endPt : path[j + segLen];
            }
            const addCost = dist(insPrev, firstSeg) + dist(lastSeg, insNext) - dist(insPrev, insNext);
            const delta = addCost - removeGain;
            if (delta < bestDelta) {
              bestDelta = delta;
              bestPos = j;
            }
          }

          if (bestPos !== -1) {
            const seg = path.splice(i, segLen);
            path.splice(bestPos, 0, ...seg);
            improved = true;
            break;
          }
        }
      }
    }
    return path;
  }

  // Multi-start NN + Cheapest Insertion + (2-opt & Or-opt) for N > 14
  function solveHeuristic(nodes, startPt, endPt) {
    const n = nodes.length;
    let bestPath = null;
    let bestCost = Infinity;

    function consider(candidate) {
      const refined = refinePath(candidate, startPt, endPt);
      const c = legCost(refined, startPt, endPt);
      if (c < bestCost) {
        bestCost = c;
        bestPath = refined;
      }
    }

    // Seed 1: Cheapest insertion between startPt and endPt
    (function cheapestInsertion() {
      const rem = nodes.slice();
      const path = [];
      while (rem.length > 0) {
        let bestRemIdx = 0;
        let bestInsIdx = 0;
        let bestDelta = Infinity;
        for (let r = 0; r < rem.length; r++) {
          const candNode = rem[r];
          for (let pos = 0; pos <= path.length; pos++) {
            const p = pos === 0 ? startPt : path[pos - 1];
            const q = pos === path.length ? endPt : path[pos];
            const delta = dist(p, candNode) + dist(candNode, q) - dist(p, q);
            if (delta < bestDelta) {
              bestDelta = delta;
              bestRemIdx = r;
              bestInsIdx = pos;
            }
          }
        }
        path.splice(bestInsIdx, 0, rem.splice(bestRemIdx, 1)[0]);
      }
      consider(path);
    })();

    // Seed 2..N+1: Nearest-Neighbor starting from each possible first node
    for (let first = 0; first < n; first++) {
      const rem = nodes.slice();
      const path = [rem.splice(first, 1)[0]];
      let curr = path[0];
      while (rem.length > 0) {
        let bestIdx = 0;
        let bestD = Infinity;
        for (let i = 0; i < rem.length; i++) {
          const d = dist(curr, rem[i]);
          if (d < bestD) {
            bestD = d;
            bestIdx = i;
          }
        }
        curr = rem.splice(bestIdx, 1)[0];
        path.push(curr);
      }
      consider(path);
    }

    return bestPath || nodes.slice();
  }

  function solveLeg(nodes, startPt, endPt) {
    if (!nodes || nodes.length <= 1) return nodes ? nodes.slice() : [];
    if (nodes.length <= 14) {
      return solveExactHeldKarp(nodes, startPt, endPt);
    }
    return solveHeuristic(nodes, startPt, endPt);
  }

  function centroidOf(nodes, fallback) {
    if (!nodes || !nodes.length) return fallback;
    let sx = 0;
    let sy = 0;
    for (let i = 0; i < nodes.length; i++) {
      sx += nodes[i].x;
      sy += nodes[i].y;
    }
    return { x: sx / nodes.length, y: sy / nodes.length };
  }

  function itemAvailableForRoute(item, storeId, effectiveAvail) {
    if (!effectiveAvail) return true;
    if (typeof CS.isItemAvailable === 'function') {
      return CS.isItemAvailable(item, storeId, effectiveAvail);
    }
    const storeAvail = effectiveAvail[storeId];
    if (!storeAvail) return true;
    const norm = typeof CS.normalizeKey === 'function'
      ? CS.normalizeKey(item.name)
      : String(item.name || '')
          .toLowerCase()
          .replace(/\([^)]*\)/g, '')
          .replace(/[^a-z0-9\s]/g, '')
          .replace(/\s+/g, ' ')
          .trim();
    if (storeAvail[norm] === false) return false;
    if (typeof CS.singularizeKey === 'function') {
      const sing = CS.singularizeKey(norm);
      if (storeAvail[sing] === false) return false;
    }
    return true;
  }

  function computeRoute(storeId, state, availMem) {
    const safeState = state || {};
    const effectiveAvail = availMem !== undefined && availMem !== null
      ? availMem
      : (safeState.availMem || null);
    const coords = (safeState.coords && safeState.coords[storeId]) || getDefaultCoords(storeId, false);

    const mirrored = storeId === 'sams'
      ? Boolean(safeState.samsMirrored || (safeState.mirrored && safeState.mirrored.sams))
      : Boolean(safeState.mirrored && safeState.mirrored[storeId]);
    const samsScanAndGo = storeId === 'sams' && Boolean(safeState.samsScanAndGo);

    const anchors = getStoreAnchors(storeId, { mirrored: mirrored, samsScanAndGo: samsScanAndGo });
    const endAnchor = {
      x: anchors.CHECKOUT.x,
      y: anchors.CHECKOUT.y,
      label: anchors.exitLabel
    };

    const allItems = Array.isArray(safeState.items) ? safeState.items : [];
    const availableItems = allItems.filter(function (item) {
      return itemAvailableForRoute(item, storeId, effectiveAvail);
    });

    const hasChecked = availableItems.some(function (i) { return Boolean(i.checked); });

    let startAnchor = {
      x: anchors.ENTRANCE.x,
      y: anchors.ENTRANCE.y,
      label: 'Entrance',
      isMidTrip: false
    };

    const lastZid = safeState.lastCheckedZoneId
      ? (typeof safeState.lastCheckedZoneId === 'string'
        ? safeState.lastCheckedZoneId
        : safeState.lastCheckedZoneId[storeId])
      : null;

    if (hasChecked && lastZid && coords[lastZid] && ZONE_MAP[lastZid]) {
      startAnchor = {
        x: coords[lastZid].x,
        y: coords[lastZid].y,
        label: ZONE_MAP[lastZid].short,
        zoneId: lastZid,
        isMidTrip: true
      };
    }

    const uncheckedZoneIds = new Set();
    for (let i = 0; i < availableItems.length; i++) {
      const item = availableItems[i];
      if (!item.checked && item.zones && item.zones[storeId]) {
        uncheckedZoneIds.add(item.zones[storeId]);
      }
    }

    const activeNodes = [];
    uncheckedZoneIds.forEach(function (zoneId) {
      const pos = coords[zoneId];
      const zone = ZONE_MAP[zoneId];
      if (pos && zone && Number.isFinite(Number(pos.x)) && Number.isFinite(Number(pos.y))) {
        activeNodes.push({
          zoneId: zoneId,
          x: Number(pos.x),
          y: Number(pos.y),
          cold: zone.cold,
          physics: zone.physics
        });
      }
    });

    if (activeNodes.length === 0) {
      return {
        stops: [],
        startAnchor: startAnchor,
        endAnchor: endAnchor,
        totalFeet: 0
      };
    }

    let ordered = [];
    if (!safeState.cartPhysics) {
      // DEFAULT: Pure Fastest Physical Path (exact Held-Karp <= 14, Or-opt+2-opt > 14)
      ordered = solveLeg(activeNodes, startAnchor, endAnchor);
    } else {
      // OPTIONAL: Cart Physics (Heavy Base -> Ambient -> Fragile/Bakery -> Cold Last)
      const heavy = activeNodes.filter(function (n) { return n.physics === 'heavy'; });
      const ambient = activeNodes.filter(function (n) { return n.physics === 'ambient'; });
      const fragile = activeNodes.filter(function (n) { return n.physics === 'fragile'; });
      const cold = activeNodes.filter(function (n) { return n.physics === 'cold'; });

      const buckets = [heavy, ambient, fragile, cold].filter(function (b) { return b.length > 0; });
      let currStart = startAnchor;

      for (let i = 0; i < buckets.length; i++) {
        const nextTarget = i < buckets.length - 1
          ? centroidOf(buckets[i + 1], endAnchor)
          : endAnchor;
        const leg = solveLeg(buckets[i], currStart, nextTarget);
        for (let k = 0; k < leg.length; k++) ordered.push(leg[k]);
        currStart = leg[leg.length - 1];
      }
    }

    const totalUnits = legCost(ordered, startAnchor, endAnchor);
    const totalFeet = Math.round(totalUnits * 3.1);

    return {
      stops: ordered.map(function (n) {
        return { zoneId: n.zoneId, x: n.x, y: n.y };
      }),
      startAnchor: startAnchor,
      endAnchor: endAnchor,
      totalFeet: totalFeet
    };
  }

  // =========================================================================
  // 5. SERVERLESS URL-HASH LAYOUT SHARING (#layout=...)
  // =========================================================================

  const B64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const B64_LOOKUP = (function () {
    const map = {};
    for (let i = 0; i < B64_CHARS.length; i++) map[B64_CHARS[i]] = i;
    map['+'] = 62;
    map['/'] = 63;
    return map;
  })();

  function encodeUtf8ToBase64Url(str) {
    // Convert JS string to UTF-8 bytes without relying on btoa/TextEncoder
    const bytes = [];
    for (let i = 0; i < str.length; i++) {
      let code = str.charCodeAt(i);
      if (code < 0x80) {
        bytes.push(code);
      } else if (code < 0x800) {
        bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      } else {
        bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
      }
    }
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
      const b0 = bytes[i];
      const has1 = i + 1 < bytes.length;
      const has2 = i + 2 < bytes.length;
      const b1 = has1 ? bytes[i + 1] : 0;
      const b2 = has2 ? bytes[i + 2] : 0;
      out += B64_CHARS[b0 >> 2];
      out += B64_CHARS[((b0 & 3) << 4) | (b1 >> 4)];
      if (has1) out += B64_CHARS[((b1 & 15) << 2) | (b2 >> 6)];
      if (has2) out += B64_CHARS[b2 & 63];
    }
    return out;
  }

  function decodeBase64UrlToUtf8(b64) {
    if (typeof b64 !== 'string' || !b64.length) return null;
    const cleaned = b64.replace(/=+$/, '');
    if (cleaned.length % 4 === 1) return null;
    const bytes = [];
    for (let i = 0; i < cleaned.length; i += 4) {
      const c0 = B64_LOOKUP[cleaned[i]];
      const c1 = B64_LOOKUP[cleaned[i + 1]];
      const has2 = i + 2 < cleaned.length;
      const has3 = i + 3 < cleaned.length;
      const c2 = has2 ? B64_LOOKUP[cleaned[i + 2]] : 0;
      const c3 = has3 ? B64_LOOKUP[cleaned[i + 3]] : 0;
      if (c0 === undefined || c1 === undefined || c2 === undefined || c3 === undefined) {
        return null;
      }
      bytes.push((c0 << 2) | (c1 >> 4));
      if (has2) bytes.push(((c1 & 15) << 4) | (c2 >> 2));
      if (has3) bytes.push(((c2 & 3) << 6) | c3);
    }
    let out = '';
    for (let i = 0; i < bytes.length; i++) {
      const b = bytes[i];
      if (b < 0x80) {
        out += String.fromCharCode(b);
      } else if ((b & 0xe0) === 0xc0 && i + 1 < bytes.length) {
        out += String.fromCharCode(((b & 0x1f) << 6) | (bytes[++i] & 0x3f));
      } else if ((b & 0xf0) === 0xe0 && i + 2 < bytes.length) {
        out += String.fromCharCode(((b & 0x0f) << 12) | ((bytes[++i] & 0x3f) << 6) | (bytes[++i] & 0x3f));
      } else {
        return null;
      }
    }
    return out;
  }

  function isValidCoordVal(v) {
    return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100;
  }

  function encodeLayoutHash(storeId, mirrored, coords) {
    if (storeId !== 'costco' && storeId !== 'sams') return null;
    if (!coords || typeof coords !== 'object') return null;

    const pairs = [];
    for (let i = 0; i < ZONES.length; i++) {
      const pt = coords[ZONES[i].id];
      if (!pt) return null;
      const x = Number(pt.x);
      const y = Number(pt.y);
      if (!isValidCoordVal(x) || !isValidCoordVal(y)) return null;
      pairs.push([round1(x), round1(y)]);
    }

    const payload = {
      v: 1,
      s: storeId,
      m: Boolean(mirrored),
      c: pairs
    };
    return '#layout=' + encodeUtf8ToBase64Url(JSON.stringify(payload));
  }

  function decodeLayoutHash(hashStr) {
    if (typeof hashStr !== 'string' || !hashStr.length || hashStr.length > 4096) {
      return null;
    }

    const match = hashStr.match(/(?:^|[#&?])layout=([A-Za-z0-9\-_+/=]+)/);
    if (!match || !match[1]) return null;

    const jsonStr = decodeBase64UrlToUtf8(match[1]);
    if (!jsonStr) return null;

    let data;
    try {
      data = JSON.parse(jsonStr);
    } catch (e) {
      return null;
    }

    if (!data || typeof data !== 'object') return null;
    if (data.s !== 'costco' && data.s !== 'sams') return null;
    if (typeof data.m !== 'boolean') return null;

    const coords = {};
    if (Array.isArray(data.c)) {
      if (data.c.length !== ZONES.length) return null;
      for (let i = 0; i < ZONES.length; i++) {
        const pair = data.c[i];
        if (!Array.isArray(pair) || pair.length !== 2) return null;
        if (!isValidCoordVal(pair[0]) || !isValidCoordVal(pair[1])) return null;
        coords[ZONES[i].id] = { x: round1(pair[0]), y: round1(pair[1]) };
      }
    } else if (data.c && typeof data.c === 'object') {
      for (let i = 0; i < ZONES.length; i++) {
        const zid = ZONES[i].id;
        const pt = data.c[zid];
        if (!pt || typeof pt !== 'object') return null;
        if (!isValidCoordVal(pt.x) || !isValidCoordVal(pt.y)) return null;
        coords[zid] = { x: round1(pt.x), y: round1(pt.y) };
      }
    } else {
      return null;
    }

    return {
      storeId: data.s,
      mirrored: data.m,
      coords: coords
    };
  }

  // =========================================================================
  // 6. PUBLIC MODULE EXPORTS ON window.ClubShopper
  // =========================================================================

  CS.STORAGE_KEYS = STORAGE_KEYS;
  CS.STORES = STORES;
  CS.ZONES = ZONES;
  CS.ZONE_MAP = ZONE_MAP;
  CS.DEFAULT_COORDS_COSTCO = DEFAULT_COORDS_COSTCO;
  CS.DEFAULT_COORDS_SAMS = DEFAULT_COORDS_SAMS;
  CS.getDefaultCoords = getDefaultCoords;
  CS.mirrorCoords = mirrorCoords;
  CS.getStoreAnchors = getStoreAnchors;
  CS.getCostcoSvg = getCostcoSvg;
  CS.getSamsSvg = getSamsSvg;
  CS.computeRoute = computeRoute;
  CS.encodeLayoutHash = encodeLayoutHash;
  CS.decodeLayoutHash = decodeLayoutHash;
})(typeof window !== 'undefined' ? window : globalThis);
