// =============================================================================
// AisleLooper — Costco Warehouse Spatial Schema, Southlake (#669) Staples
// & Configurable Drag-and-Drop Section Routing
// Classic browser script attaching onto window.ClubShopper.Layout
// =============================================================================

(function (global) {
  'use strict';

  const CS = (global.ClubShopper = global.ClubShopper || {});

  // ===========================================================================
  // 1. STORAGE KEYS (v2 Costco Smart Assistant + preserved pairing keys)
  // ===========================================================================
  const STORAGE_KEYS = {
    HOUSEHOLD: 'aislelooper_v2_household',
    SKU_CATALOG: 'aislelooper_v2_sku_catalog',
    ACTIVE_LIST: 'aislelooper_v2_active_list',
    TRIP_DATES: 'aislelooper_v2_trip_dates',
    UI_STATE: 'aislelooper_v2_ui_state',
    // Preserved keys for already-paired phones
    SYNC_KEY: 'aislelooper_sync_key',
    DEVICE_LABEL: 'aislelooper_device_label'
  };

  // ===========================================================================
  // 2. MASTER COSTCO WAREHOUSE SCHEMA (12 Zones, Southlake TX #669 Loop Order)
  //    Strict cold-zone separation:
  //      - open_fridge: Butter, Hummus, Tortillas, Pickles, Cheese, Whipped Cream
  //      - dairy_cooler: Milk, Eggs, Heavy Cream, Half & Half
  // ===========================================================================
  const COSTCO_SECTIONS = [
    {
      id: 'wine_beer',
      name: 'Wine & Beer',
      short: 'Wine & Beer',
      icon: '🍷',
      cold: false,
      sub: 'Wine · Beer · Seltzers'
    },
    {
      id: 'dry_produce',
      name: 'Dry Produce',
      short: 'Dry Produce',
      icon: '🍅',
      cold: false,
      sub: 'Bananas · Potatoes · Tomatoes · Fruit'
    },
    {
      id: 'produce_cooler',
      name: 'Produce Cooler',
      short: 'Produce Cooler',
      icon: '🥗',
      cold: true,
      sub: 'Berries · Salads · Greens · Herbs'
    },
    {
      id: 'bakery',
      name: 'Bakery',
      short: 'Bakery',
      icon: '🥯',
      cold: false,
      sub: 'Bagels · Croissants · Bread · Muffins'
    },
    {
      id: 'meat_deli',
      name: 'Meat, Seafood & Deli',
      short: 'Meat & Deli',
      icon: '🥩',
      cold: true,
      sub: 'Beef · Chicken · Rotisserie · Prepared Meals'
    },
    {
      id: 'open_fridge',
      name: 'Refrigerated Cases',
      short: 'Open Fridge',
      icon: '🧈',
      cold: true,
      sub: 'Butter · Hummus · Tortillas · Pickles · Cheese · Whipped Cream'
    },
    {
      id: 'dairy_cooler',
      name: 'Walk-in Dairy Cooler',
      short: 'Dairy Cooler',
      icon: '🥛',
      cold: true,
      sub: 'Milk · Eggs · Heavy Cream · Half & Half'
    },
    {
      id: 'frozen',
      name: 'Frozen Aisles',
      short: 'Frozen',
      icon: '🧊',
      cold: true,
      sub: 'Frozen Fruit · Veggies · Meals · Ice Cream'
    },
    {
      id: 'pantry',
      name: 'Pantry & Dry Goods',
      short: 'Pantry',
      icon: '🍝',
      cold: false,
      sub: 'Coffee · Oils · Pasta · Sauces · Baking'
    },
    {
      id: 'snacks_beverages',
      name: 'Snacks & Beverages',
      short: 'Snacks & Bev',
      icon: '🥤',
      cold: false,
      sub: 'Poppi · Water · Chips · Nuts · Bars'
    },
    {
      id: 'household',
      name: 'Household & Paper',
      short: 'Household',
      icon: '🧻',
      cold: false,
      sub: 'Paper Towels · TP · Laundry · Trash Bags'
    },
    {
      id: 'pharmacy_other',
      name: 'Health, Pharmacy & More',
      short: 'Health & More',
      icon: '💊',
      cold: false,
      sub: 'Vitamins · Personal Care · Pet · Seasonal'
    }
  ];

  const SECTION_MAP = Object.create(null);
  for (let i = 0; i < COSTCO_SECTIONS.length; i++) {
    SECTION_MAP[COSTCO_SECTIONS[i].id] = COSTCO_SECTIONS[i];
  }

  const DEFAULT_SECTION_ORDER = COSTCO_SECTIONS.map(function (s) {
    return s.id;
  });

  // Costco Southlake (#669) Architectural Blueprint Anchors & Default Pin Coordinates (%)
  const SOUTHLAKE_ANCHORS = {
    ENTRANCE: { x: 11.0, y: 92.5 },
    CHECKOUT: { x: 45.6, y: 87.5 }
  };

  const DEFAULT_SECTION_COORDS = {
    wine_beer:        { x: 15.0, y: 31.0 },
    dry_produce:      { x: 33.0, y: 31.0 },
    produce_cooler:   { x: 14.0, y: 10.0 },
    bakery:           { x: 35.0, y: 9.0 },
    meat_deli:        { x: 61.5, y: 9.0 },
    open_fridge:      { x: 61.0, y: 28.0 },
    dairy_cooler:     { x: 88.4, y: 13.5 },
    frozen:           { x: 80.0, y: 49.0 },
    pantry:           { x: 66.0, y: 60.0 },
    snacks_beverages: { x: 51.0, y: 60.0 },
    household:        { x: 92.0, y: 63.0 },
    pharmacy_other:   { x: 33.0, y: 73.0 }
  };

  function clampCoord(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    const clamped = Math.max(min, Math.min(max, n));
    return Number(clamped.toFixed(1));
  }

  /**
   * Guarantees all 12 Costco sections have valid, clamped (x: 4..96, y: 6..88)
   * blueprint coordinates, falling back to DEFAULT_SECTION_COORDS.
   */
  function normalizeSectionCoords(raw) {
    const src = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
    const out = {};
    for (let i = 0; i < DEFAULT_SECTION_ORDER.length; i++) {
      const id = DEFAULT_SECTION_ORDER[i];
      const def = DEFAULT_SECTION_COORDS[id];
      const pt = src && src[id] && typeof src[id] === 'object' ? src[id] : null;
      out[id] = {
        x: pt ? clampCoord(pt.x, 4, 96, def.x) : def.x,
        y: pt ? clampCoord(pt.y, 6, 88, def.y) : def.y
      };
    }
    return out;
  }

  /**
   * Costco Southlake (#669) Architectural Floor Plan SVG (1000 x 688).
   * Accepts an optional idPrefix so multiple simultaneous map instances
   * (e.g. Map tab + Shop mini-map) never collide on SVG <pattern> IDs in Safari.
   */
  function getCostcoSouthlakeSvg(idPrefix) {
    const pfx = String(idPrefix || 'sl').replace(/[^a-zA-Z0-9_-]/g, '') || 'sl';
    const gridId = 'alConcreteGrid_' + pfx;
    const hatchId = 'alCoolerHatch_' + pfx;

    return (
      '<svg viewBox="0 0 1000 688" preserveAspectRatio="xMidYMid meet" class="floorplan-svg" aria-hidden="true">' +
        '<defs>' +
          '<pattern id="' + gridId + '" width="40" height="40" patternUnits="userSpaceOnUse">' +
            '<path d="M 40 0 L 0 0 0 40" fill="none" stroke="#E7E2D8" stroke-width="0.9" />' +
          '</pattern>' +
          '<pattern id="' + hatchId + '" width="10" height="10" patternTransform="rotate(45 0 0)" patternUnits="userSpaceOnUse">' +
            '<line x1="0" y1="0" x2="0" y2="10" stroke="#BAE6FD" stroke-width="1.6" />' +
          '</pattern>' +
        '</defs>' +
        '<rect x="0" y="0" width="1000" height="688" fill="#FBF9F5" />' +
        '<rect x="24" y="20" width="952" height="648" fill="url(#' + gridId + ')" />' +
        '<rect x="24" y="20" width="952" height="648" rx="7" fill="none" stroke="#44403C" stroke-width="4.5" />' +
        '<rect x="92" y="96" width="816" height="466" rx="16" fill="none" stroke="#EEF5FC" stroke-width="42" />' +

        '<!-- NORTH BACK WALL -->' +
        '<rect x="30" y="26" width="218" height="66" rx="5" fill="url(#' + hatchId + ')" stroke="#0284C7" stroke-width="1.8" stroke-dasharray="5 3" />' +
        '<text x="139" y="52" text-anchor="middle" font-size="9.5" font-weight="800" fill="#0C567D">PRODUCE COOLER</text>' +
        '<text x="139" y="66" text-anchor="middle" font-size="7.4" font-weight="600" fill="#0284C7">Berries · Salads · Walk-in</text>' +

        '<rect x="258" y="26" width="176" height="58" rx="5" fill="#FEF8EA" stroke="#D97706" stroke-width="1.5" />' +
        '<text x="346" y="50" text-anchor="middle" font-size="9.5" font-weight="800" fill="#854D0E">BAKERY</text>' +
        '<text x="346" y="64" text-anchor="middle" font-size="7.4" font-weight="600" fill="#B45309">Bagels · Croissants · Bread</text>' +

        '<rect x="444" y="26" width="344" height="58" rx="5" fill="#FEF2EE" stroke="#D95D39" stroke-width="1.6" />' +
        '<line x1="632" y1="34" x2="632" y2="76" stroke="#F8C9BA" stroke-width="1.2" stroke-dasharray="3 3" />' +
        '<text x="616" y="50" text-anchor="middle" font-size="9.5" font-weight="800" fill="#9A3412">MEAT, SEAFOOD &amp; DELI</text>' +
        '<text x="616" y="64" text-anchor="middle" font-size="7.4" font-weight="600" fill="#BA4827">Beef · Chicken · Rotisserie · Prepared Meals</text>' +

        '<rect x="798" y="26" width="172" height="122" rx="5" fill="url(#' + hatchId + ')" stroke="#0284C7" stroke-width="1.8" stroke-dasharray="5 3" />' +
        '<text x="884" y="76" text-anchor="middle" font-size="9.5" font-weight="800" fill="#0C567D">DAIRY COOLER</text>' +
        '<text x="884" y="91" text-anchor="middle" font-size="7.4" font-weight="600" fill="#0284C7">Milk · Eggs · Heavy Cream</text>' +

        '<!-- WEST SIDE (Interactive Wine & Beer + Orientation Landmarks) -->' +
        '<rect x="76" y="128" width="146" height="156" rx="6" fill="#FAF5FF" stroke="#A855F7" stroke-width="1.4" />' +
        '<text x="149" y="146" text-anchor="middle" font-size="9" font-weight="800" fill="#6B21A8">WINE &amp; BEER</text>' +
        '<text x="149" y="159" text-anchor="middle" font-size="7.3" font-weight="600" fill="#7E22CE">Wine · Beer · Seltzers</text>' +

        '<rect x="76" y="302" width="146" height="122" rx="6" fill="#F3F0EA" stroke="#C7C0B3" stroke-width="1.2" />' +
        '<text x="149" y="366" text-anchor="middle" font-size="8.6" font-weight="800" fill="#57534E">ELECTRONICS &amp; TVs</text>' +

        '<rect x="76" y="442" width="146" height="108" rx="6" fill="#F5F1E6" stroke="#D5CEC0" stroke-width="1.2" />' +
        '<text x="149" y="499" text-anchor="middle" font-size="8.6" font-weight="800" fill="#57534E">SEASONAL &amp; HOME</text>' +

        '<rect x="26" y="432" width="40" height="142" rx="4" fill="#EFECE4" stroke="#A8A29E" stroke-width="1.5" stroke-dasharray="4 2" />' +
        '<text x="46" y="503" text-anchor="middle" font-size="8.3" font-weight="800" fill="#44403C" transform="rotate(-90 46 503)">TIRE CENTER</text>' +

        '<!-- NORTH-CENTER -->' +
        '<rect x="242" y="124" width="176" height="158" rx="6" fill="#EDF8F0" stroke="#22C55E" stroke-width="1.4" />' +
        '<text x="330" y="142" text-anchor="middle" font-size="9" font-weight="800" fill="#14532D">DRY PRODUCE</text>' +
        '<text x="330" y="155" text-anchor="middle" font-size="7.3" font-weight="600" fill="#15803D">Bananas · Potatoes · Fruit</text>' +

        '<rect x="444" y="124" width="332" height="134" rx="6" fill="#EEF7FC" stroke="#0284C7" stroke-width="1.5" stroke-dasharray="4 2" />' +
        '<text x="610" y="142" text-anchor="middle" font-size="9" font-weight="800" fill="#0C567D">REFRIGERATED CASES</text>' +
        '<text x="610" y="155" text-anchor="middle" font-size="7.3" font-weight="600" fill="#0284C7">Butter · Hummus · Tortillas · Pickles · Cheese</text>' +

        '<!-- CENTER -->' +
        '<rect x="242" y="302" width="176" height="128" rx="6" fill="#F3F0EA" stroke="#C7C0B3" stroke-width="1.2" />' +
        '<text x="330" y="369" text-anchor="middle" font-size="8.6" font-weight="800" fill="#57534E">CLOTHING &amp; BOOKS</text>' +

        '<rect x="242" y="446" width="176" height="104" rx="6" fill="#F0FDFA" stroke="#14B8A6" stroke-width="1.4" />' +
        '<text x="330" y="468" text-anchor="middle" font-size="8.6" font-weight="800" fill="#115E59">HEALTH &amp; PHARMACY</text>' +
        '<text x="330" y="481" text-anchor="middle" font-size="7.1" font-weight="600" fill="#0F766E">Vitamins · Care · Pet</text>' +

        '<rect x="438" y="282" width="146" height="268" rx="6" fill="#FFF7F5" stroke="#FB923C" stroke-width="1.3" />' +
        '<text x="511" y="301" text-anchor="middle" font-size="8.5" font-weight="800" fill="#9A3412">SNACKS &amp; BEV</text>' +
        '<text x="511" y="314" text-anchor="middle" font-size="7.1" font-weight="600" fill="#C2410C">Poppi · Chips · Nuts</text>' +

        '<rect x="596" y="282" width="132" height="268" rx="6" fill="#FEF8EA" stroke="#D97706" stroke-width="1.3" />' +
        '<text x="662" y="301" text-anchor="middle" font-size="8.5" font-weight="800" fill="#854D0E">PANTRY &amp; DRY</text>' +
        '<text x="662" y="314" text-anchor="middle" font-size="7.1" font-weight="600" fill="#B45309">Coffee · Oils · Pasta</text>' +

        '<!-- EAST SIDE -->' +
        '<rect x="742" y="264" width="120" height="196" rx="6" fill="#EEF7FC" stroke="#0284C7" stroke-width="1.5" stroke-dasharray="4 2" />' +
        '<text x="802" y="283" text-anchor="middle" font-size="8.5" font-weight="800" fill="#0C567D">FROZEN AISLES</text>' +
        '<text x="802" y="296" text-anchor="middle" font-size="7" font-weight="600" fill="#0284C7">Fruit · Meals</text>' +

        '<rect x="874" y="162" width="96" height="162" rx="5" fill="#F0F9FF" stroke="#7DD3FC" stroke-width="1.2" />' +
        '<text x="922" y="238" text-anchor="middle" font-size="8.2" font-weight="800" fill="#0369A1">WATER &amp; BEV</text>' +
        '<text x="922" y="252" text-anchor="middle" font-size="6.9" font-weight="600" fill="#0284C7">Cases · Sodas</text>' +

        '<rect x="874" y="336" width="96" height="214" rx="5" fill="#F1F5F9" stroke="#64748B" stroke-width="1.4" />' +
        '<text x="922" y="362" text-anchor="middle" font-size="8.2" font-weight="800" fill="#334155">HOUSEHOLD</text>' +
        '<text x="922" y="375" text-anchor="middle" font-size="6.9" font-weight="600" fill="#475569">TP · Towels</text>' +
        '<text x="922" y="387" text-anchor="middle" font-size="6.9" font-weight="600" fill="#475569">Laundry</text>' +

        '<rect x="742" y="476" width="120" height="74" rx="5" fill="#F3F0EA" stroke="#C7C0B3" stroke-width="1.2" />' +
        '<text x="802" y="516" text-anchor="middle" font-size="8" font-weight="800" fill="#57534E">AUTO &amp; PETS</text>' +

        '<!-- SOUTH FRONT END -->' +
        '<rect x="44" y="638" width="132" height="32" rx="6" fill="#EDF8F0" stroke="#15803D" stroke-width="2" />' +
        '<text x="110" y="658" text-anchor="middle" font-size="11" font-weight="800" fill="#14532D">ENTRANCE</text>' +
        '<line x1="192" y1="572" x2="192" y2="666" stroke="#78716C" stroke-width="2.4" stroke-dasharray="5 3" />' +

        '<rect x="206" y="580" width="104" height="50" rx="5" fill="#FEF2EE" stroke="#F8C9BA" stroke-width="1.6" />' +
        '<text x="258" y="608" text-anchor="middle" font-size="8.3" font-weight="800" fill="#9A3412">SELF-CHECKOUT</text>' +

        '<rect x="322" y="578" width="268" height="52" rx="6" fill="#EEF5FC" stroke="#0B559C" stroke-width="1.8" />' +
        '<rect x="386" y="595" width="140" height="18" rx="4" fill="#0B559C" />' +
        '<text x="456" y="608" text-anchor="middle" font-size="9.8" font-weight="800" fill="#FFFFFF">CHECKOUT LANES</text>' +

        '<rect x="602" y="616" width="84" height="44" rx="4" fill="#FEF8EA" stroke="#F5D78E" stroke-width="1.4" />' +
        '<text x="644" y="642" text-anchor="middle" font-size="7.8" font-weight="800" fill="#854D0E">FOOD COURT</text>' +

        '<rect x="694" y="616" width="88" height="44" rx="4" fill="#F3F0EA" stroke="#C7C0B3" stroke-width="1.4" />' +
        '<text x="738" y="642" text-anchor="middle" font-size="7.4" font-weight="800" fill="#44403C">MEMBERSHIP</text>' +

        '<rect x="790" y="616" width="76" height="44" rx="4" fill="#F0FDFA" stroke="#99F6E4" stroke-width="1.4" />' +
        '<text x="828" y="642" text-anchor="middle" font-size="7.4" font-weight="800" fill="#115E59">OPTICAL</text>' +

        '<rect x="876" y="640" width="88" height="28" rx="5" fill="#FEF2EE" stroke="#D95D39" stroke-width="1.8" />' +
        '<text x="920" y="658" text-anchor="middle" font-size="9.8" font-weight="800" fill="#9A3412">EXIT \u2192</text>' +
      '</svg>'
    );
  }

  const DEFAULT_HOUSEHOLD = {
    household_id: 'southlake_home',
    default_warehouse: 'Southlake_TX',
    warehouse_label: 'Costco Southlake (#669)',
    section_order: DEFAULT_SECTION_ORDER.slice(),
    section_order_updated_at: 0,
    section_coords: normalizeSectionCoords(null),
    section_coords_updated_at: 0
  };

  // ===========================================================================
  // 3. SOUTHLAKE-VERIFIED STAPLE DICTIONARY (~140 Recurring Costco Staples)
  //    Each entry:
  //      { keys, canonical, brand, brand_specific, section, est_price, pack_note }
  // ===========================================================================
  const COSTCO_STAPLES = [
    // --- WINE & BEER ---
    {
      keys: ['wine', 'red wine', 'white wine', 'cabernet', 'pinot noir', 'pinot grigio', 'chardonnay', 'sauvignon blanc', 'malbec', 'rose', 'rosé'],
      canonical: 'Wine',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'wine_beer',
      est_price: 13.99,
      pack_note: '750 mL Bottle'
    },
    {
      keys: ['prosecco', 'champagne', 'sparkling wine'],
      canonical: 'Prosecco & Sparkling Wine',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'wine_beer',
      est_price: 9.99,
      pack_note: '750 mL Bottle'
    },
    {
      keys: ['beer', 'modelo', 'michelob', 'michelob ultra', 'corona', 'coors', 'miller', 'shiner', 'ipa'],
      canonical: 'Beer Case',
      brand: null,
      brand_specific: false,
      section: 'wine_beer',
      est_price: 27.99,
      pack_note: '24–30 pk Case'
    },
    {
      keys: ['hard seltzer', 'seltzer', 'white claw', 'truly', 'high noon'],
      canonical: 'Hard Seltzer',
      brand: null,
      brand_specific: false,
      section: 'wine_beer',
      est_price: 26.99,
      pack_note: '24-pk Variety'
    },
    {
      keys: ['margarita mix', 'bloody mary mix', 'tonic water', 'club soda'],
      canonical: 'Cocktail Mixers',
      brand: null,
      brand_specific: false,
      section: 'wine_beer',
      est_price: 10.99,
      pack_note: 'Club Pack'
    },

    // --- DRY PRODUCE ---
    {
      keys: ['bananas', 'banana', 'organic bananas', 'organic banana'],
      canonical: 'Bananas',
      brand: null,
      brand_specific: false,
      section: 'dry_produce',
      est_price: 1.99,
      pack_note: '3 lb Bunch'
    },
    {
      keys: ['potatoes', 'potato', 'russet potatoes', 'yukon gold potatoes', 'red potatoes', 'baby potatoes'],
      canonical: 'Potatoes',
      brand: null,
      brand_specific: false,
      section: 'dry_produce',
      est_price: 6.99,
      pack_note: '10 lb Bag'
    },
    {
      keys: ['sweet potatoes', 'sweet potato', 'yams'],
      canonical: 'Sweet Potatoes',
      brand: null,
      brand_specific: false,
      section: 'dry_produce',
      est_price: 6.99,
      pack_note: '5 lb Bag'
    },
    {
      keys: ['tomatoes', 'tomato', 'grape tomatoes', 'cherry tomatoes', 'roma tomatoes', 'tomatoes on the vine', 'heirloom tomatoes'],
      canonical: 'Tomatoes',
      brand: null,
      brand_specific: false,
      section: 'dry_produce',
      est_price: 5.99,
      pack_note: '2 lb Grape / Vine'
    },
    {
      keys: ['avocados', 'avocado', 'hass avocados'],
      canonical: 'Avocados',
      brand: null,
      brand_specific: false,
      section: 'dry_produce',
      est_price: 6.99,
      pack_note: '5–6 ct Bag'
    },
    {
      keys: ['apples', 'apple', 'honeycrisp', 'honeycrisp apples', 'gala apples', 'fuji apples', 'cosmic crisp'],
      canonical: 'Apples',
      brand: null,
      brand_specific: false,
      section: 'dry_produce',
      est_price: 7.99,
      pack_note: '5 lb Pouch'
    },
    {
      keys: ['oranges', 'orange', 'mandarins', 'cuties', 'halos', 'clementines', 'grapefruit', 'navel oranges'],
      canonical: 'Citrus & Mandarins',
      brand: null,
      brand_specific: false,
      section: 'dry_produce',
      est_price: 7.49,
      pack_note: '5 lb Bag'
    },
    {
      keys: ['lemons', 'lemon', 'limes', 'lime'],
      canonical: 'Lemons & Limes',
      brand: null,
      brand_specific: false,
      section: 'dry_produce',
      est_price: 5.99,
      pack_note: '3–5 lb Bag'
    },
    {
      keys: ['onions', 'onion', 'yellow onions', 'red onions', 'sweet onions', 'garlic', 'shallots'],
      canonical: 'Onions & Garlic',
      brand: null,
      brand_specific: false,
      section: 'dry_produce',
      est_price: 6.99,
      pack_note: '10 lb / 2 lb Bag'
    },
    {
      keys: ['watermelon', 'cantaloupe', 'honeydew', 'pineapple', 'melon'],
      canonical: 'Melons & Pineapple',
      brand: null,
      brand_specific: false,
      section: 'dry_produce',
      est_price: 6.49,
      pack_note: 'Each'
    },
    {
      keys: ['mangoes', 'mango', 'peaches', 'peach', 'nectarines', 'plums', 'pears', 'pear', 'kiwi'],
      canonical: 'Whole Fruit',
      brand: null,
      brand_specific: false,
      section: 'dry_produce',
      est_price: 7.99,
      pack_note: 'Club Clamshell / Box'
    },
    {
      keys: ['butternut squash', 'spaghetti squash', 'squash', 'sweet corn', 'corn on the cob', 'corn', 'eggplant'],
      canonical: 'Squash & Dry Veggies',
      brand: null,
      brand_specific: false,
      section: 'dry_produce',
      est_price: 5.99,
      pack_note: 'Club Pack'
    },

    // --- WALK-IN PRODUCE COOLER ---
    {
      keys: ['raspberries', 'raspberry', 'organic raspberries'],
      canonical: 'Raspberries',
      brand: null,
      brand_specific: false,
      section: 'produce_cooler',
      est_price: 4.99,
      pack_note: '12 oz Clamshell'
    },
    {
      keys: ['strawberries', 'strawberry', 'organic strawberries'],
      canonical: 'Strawberries',
      brand: null,
      brand_specific: false,
      section: 'produce_cooler',
      est_price: 5.99,
      pack_note: '2 lb Clamshell'
    },
    {
      keys: ['blueberries', 'blueberry', 'organic blueberries'],
      canonical: 'Blueberries',
      brand: null,
      brand_specific: false,
      section: 'produce_cooler',
      est_price: 5.49,
      pack_note: '18 oz Clamshell'
    },
    {
      keys: ['blackberries', 'blackberry', 'organic blackberries'],
      canonical: 'Blackberries',
      brand: null,
      brand_specific: false,
      section: 'produce_cooler',
      est_price: 4.99,
      pack_note: '12 oz Clamshell'
    },
    {
      keys: ['berries', 'berry', 'mixed berries'],
      canonical: 'Fresh Berries',
      brand: null,
      brand_specific: false,
      section: 'produce_cooler',
      est_price: 5.49,
      pack_note: 'Club Clamshell'
    },
    {
      keys: ['salad', 'salad kit', 'caesar salad', 'sweet kale salad', 'bagged salad', 'chopped salad'],
      canonical: 'Salad Kits',
      brand: 'Taylor Farms',
      brand_specific: false,
      section: 'produce_cooler',
      est_price: 7.99,
      pack_note: '2-pk Salad Kit'
    },
    {
      keys: ['spinach', 'baby spinach', 'spring mix', 'power greens', 'arugula', 'kale'],
      canonical: 'Organic Leafy Greens',
      brand: null,
      brand_specific: false,
      section: 'produce_cooler',
      est_price: 4.99,
      pack_note: '16 oz Organic Tub'
    },
    {
      keys: ['lettuce', 'romaine', 'romaine lettuce', 'butter lettuce', 'iceberg lettuce', 'artisan lettuce'],
      canonical: 'Romaine & Lettuce',
      brand: null,
      brand_specific: false,
      section: 'produce_cooler',
      est_price: 4.99,
      pack_note: '5–6 ct Pack'
    },
    {
      keys: ['broccoli', 'broccoli florets', 'cauliflower', 'brussels sprouts', 'brussel sprouts'],
      canonical: 'Broccoli & Cruciferous',
      brand: null,
      brand_specific: false,
      section: 'produce_cooler',
      est_price: 5.99,
      pack_note: '2–3 lb Bag'
    },
    {
      keys: ['carrots', 'carrot', 'baby carrots', 'celery', 'celery hearts'],
      canonical: 'Carrots & Celery',
      brand: null,
      brand_specific: false,
      section: 'produce_cooler',
      est_price: 4.99,
      pack_note: '3–5 lb Bag'
    },
    {
      keys: ['grapes', 'grape', 'green grapes', 'red grapes', 'cotton candy grapes'],
      canonical: 'Grapes',
      brand: null,
      brand_specific: false,
      section: 'produce_cooler',
      est_price: 6.99,
      pack_note: '3 lb Clamshell'
    },
    {
      keys: ['cucumbers', 'cucumber', 'english cucumber', 'mini cucumbers', 'persian cucumbers'],
      canonical: 'Cucumbers',
      brand: null,
      brand_specific: false,
      section: 'produce_cooler',
      est_price: 4.99,
      pack_note: '3-pk / 2 lb Mini'
    },
    {
      keys: ['bell peppers', 'bell pepper', 'mini peppers', 'sweet peppers', 'jalapenos'],
      canonical: 'Bell & Mini Peppers',
      brand: null,
      brand_specific: false,
      section: 'produce_cooler',
      est_price: 6.99,
      pack_note: '6-ct Multi-Color'
    },
    {
      keys: ['mushrooms', 'mushroom', 'baby bella mushrooms', 'cremini mushrooms'],
      canonical: 'Mushrooms',
      brand: null,
      brand_specific: false,
      section: 'produce_cooler',
      est_price: 5.49,
      pack_note: '24 oz Pack'
    },
    {
      keys: ['cherries', 'cherry'],
      canonical: 'Cherries',
      brand: null,
      brand_specific: false,
      section: 'produce_cooler',
      est_price: 7.99,
      pack_note: '2 lb Clamshell'
    },
    {
      keys: ['green beans', 'asparagus', 'zucchini', 'snap peas', 'sugar snap peas', 'cilantro', 'fresh herbs', 'green onions', 'scallions'],
      canonical: 'Cold Veggies & Herbs',
      brand: null,
      brand_specific: false,
      section: 'produce_cooler',
      est_price: 5.99,
      pack_note: '2 lb Bag'
    },

    // --- BAKERY ---
    {
      keys: ['bagels', 'bagel', 'plain bagels', 'everything bagels', 'sesame bagels', 'cinnamon raisin bagels'],
      canonical: 'Kirkland Signature Bagels',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'bakery',
      est_price: 7.99,
      pack_note: '2 Sleeves (12 ct)'
    },
    {
      keys: ['mini chocolate chip cookies', 'mini cookies', 'bakery cookies', 'chocolate chip cookies', 'cookies', 'cookie'],
      canonical: 'Bakery Cookies',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'bakery',
      est_price: 9.99,
      pack_note: 'Kirkland 24–60 ct'
    },
    {
      keys: ['croissants', 'croissant', 'butter croissants'],
      canonical: 'Kirkland Butter Croissants',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'bakery',
      est_price: 5.99,
      pack_note: '12-ct Clamshell'
    },
    {
      keys: ['muffins', 'muffin', 'danish', 'cinnamon rolls', 'donuts', 'doughnuts', 'scones'],
      canonical: 'Bakery Muffins & Pastries',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'bakery',
      est_price: 7.99,
      pack_note: '8–12 ct Clamshell'
    },
    {
      keys: ['sourdough', 'sourdough bread', 'artisan bread', 'country french bread', 'ciabatta', 'baguette', 'rosemary parmesan bread'],
      canonical: 'Artisan & Sourdough Bread',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'bakery',
      est_price: 6.99,
      pack_note: 'Kirkland Bakery Loaf'
    },
    {
      keys: ["dave's killer bread", 'daves killer bread', 'dave killer bread'],
      canonical: "Dave's Killer Bread",
      brand: "Dave's Killer Bread",
      brand_specific: true,
      section: 'bakery',
      est_price: 8.99,
      pack_note: '2-Loaf Organic Pack'
    },
    {
      keys: ['bread', 'sandwich bread', 'whole wheat bread', 'white bread', 'multigrain bread', 'garlic bread'],
      canonical: 'Sandwich Bread',
      brand: null,
      brand_specific: false,
      section: 'bakery',
      est_price: 6.49,
      pack_note: '2-Loaf Club Pack'
    },
    {
      keys: ['hamburger buns', 'hot dog buns', 'brioche buns', 'dinner rolls', 'hawaiian rolls', 'kings hawaiian', 'buns'],
      canonical: 'Buns & Dinner Rolls',
      brand: null,
      brand_specific: false,
      section: 'bakery',
      est_price: 6.99,
      pack_note: '12–24 ct Pack'
    },
    {
      keys: ['naan', 'naan dippers', 'stonefire naan', 'pita bread', 'flatbread'],
      canonical: 'Naan & Flatbread',
      brand: 'Stonefire',
      brand_specific: false,
      section: 'bakery',
      est_price: 6.49,
      pack_note: 'Club Pack'
    },
    {
      keys: ['cheesecake', 'tuxedo cake', 'sheet cake', 'cake', 'pie', 'pumpkin pie', 'apple pie', 'banana bread', 'pound cake'],
      canonical: 'Bakery Cakes & Pies',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'bakery',
      est_price: 16.99,
      pack_note: 'Kirkland Bakery'
    },

    // --- MEAT, SEAFOOD & DELI ---
    {
      keys: ['rotisserie chicken', 'rotisserie'],
      canonical: 'Rotisserie Chicken',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'meat_deli',
      est_price: 4.99,
      pack_note: 'Kirkland 3 lb Hot'
    },
    {
      keys: ['ground beef', 'organic ground beef', 'grass fed ground beef', 'lean ground beef'],
      canonical: 'Ground Beef',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'meat_deli',
      est_price: 27.99,
      pack_note: '88/12 ~5.5 lb / 3-pk Org'
    },
    {
      keys: ['chicken breast', 'organic chicken breast', 'chicken thighs', 'chicken wings', 'chicken tenderloins', 'chicken drumsticks', 'chicken'],
      canonical: 'Fresh Chicken',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'meat_deli',
      est_price: 18.99,
      pack_note: 'Kirkland ~6 lb'
    },
    {
      keys: ['ground turkey', 'organic ground turkey', 'turkey breast'],
      canonical: 'Ground Turkey',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'meat_deli',
      est_price: 19.99,
      pack_note: '4-pk (~6.8 lb)'
    },
    {
      keys: ['steak', 'ribeye', 'ny strip', 'filet mignon', 'sirloin', 'flank steak', 'tri tip', 'brisket', 'beef roast', 'chuck roast', 'beef'],
      canonical: 'Steaks & Beef Roasts',
      brand: null,
      brand_specific: false,
      section: 'meat_deli',
      est_price: 38.99,
      pack_note: 'USDA Choice / Prime'
    },
    {
      keys: ['pork chops', 'pork tenderloin', 'pork loin', 'pork belly', 'pork shoulder', 'baby back ribs', 'ribs', 'pork'],
      canonical: 'Pork & Ribs',
      brand: null,
      brand_specific: false,
      section: 'meat_deli',
      est_price: 19.99,
      pack_note: 'USDA Club Pack'
    },
    {
      keys: ['salmon', 'atlantic salmon', 'sockeye salmon', 'wild salmon', 'smoked salmon'],
      canonical: 'Fresh Salmon',
      brand: null,
      brand_specific: false,
      section: 'meat_deli',
      est_price: 28.99,
      pack_note: 'Fresh Fillet ~2.5 lb'
    },
    {
      keys: ['shrimp', 'raw shrimp', 'cooked shrimp', 'tilapia', 'cod', 'halibut', 'mahi mahi', 'sea bass', 'crab', 'scallops'],
      canonical: 'Seafood & Shrimp',
      brand: null,
      brand_specific: false,
      section: 'meat_deli',
      est_price: 21.99,
      pack_note: '2 lb Club Pack'
    },
    {
      keys: ['lamb', 'lamb chops', 'rack of lamb', 'ground lamb'],
      canonical: 'Lamb',
      brand: null,
      brand_specific: false,
      section: 'meat_deli',
      est_price: 26.99,
      pack_note: 'USDA / Australian'
    },
    {
      keys: ['chicken salad', 'rotisserie chicken salad', 'potato salad', 'pasta salad', 'egg salad', 'tuna salad', 'coleslaw', 'quinoa salad'],
      canonical: 'Deli Prepared Salads',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'meat_deli',
      est_price: 11.99,
      pack_note: 'Kirkland Deli Tub'
    },
    {
      keys: ['deli meal', 'prepared meal', 'street tacos', 'chicken street tacos', 'chicken pot pie', 'pot pie', 'stuffed peppers', 'deli mac and cheese', 'meatloaf', 'yakisoba', 'chicken alfredo', 'gyro kit', 'bulgogi'],
      canonical: 'Deli Prepared Meals',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'meat_deli',
      est_price: 16.99,
      pack_note: 'Heat & Eat Tray'
    },

    // --- OPEN REFRIGERATED CASES (Southlake Verified!) ---
    {
      keys: ['butter', 'salted butter', 'unsalted butter', 'organic butter', 'kirkland butter'],
      canonical: 'Kirkland Signature Butter',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'open_fridge',
      est_price: 13.99,
      pack_note: 'Kirkland 4 lb (4x 1 lb)'
    },
    {
      keys: ['kerrygold', 'kerrygold butter', 'irish butter'],
      canonical: 'Kerrygold Irish Butter',
      brand: 'Kerrygold',
      brand_specific: true,
      section: 'open_fridge',
      est_price: 14.99,
      pack_note: '4-pk 8 oz Blocks'
    },
    {
      keys: ['hummus', 'organic hummus', 'kirkland hummus', 'single serve hummus'],
      canonical: 'Kirkland Organic Hummus',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'open_fridge',
      est_price: 7.99,
      pack_note: 'Organic 20-ct / 2-pk'
    },
    {
      keys: ['tortillas', 'tortilla', 'raw tortillas', 'organic tortillas', 'tortilla land', 'tortillaland', 'flour tortillas', 'corn tortillas', 'siete tortillas'],
      canonical: 'Raw / Organic Tortillas',
      brand: 'TortillaLand',
      brand_specific: true,
      section: 'open_fridge',
      est_price: 6.49,
      pack_note: 'Raw Uncooked 2-pk (50 ct)'
    },
    {
      keys: ['pickles', 'pickle', 'grillos pickles', 'grillo pickles', 'grillos', 'claussen pickles', 'dill pickles', 'pickle spears'],
      canonical: "Grillo's / Claussen Pickles",
      brand: "Grillo's",
      brand_specific: true,
      section: 'open_fridge',
      est_price: 6.99,
      pack_note: '52 oz Refrigerated Tub'
    },
    {
      keys: ['whipped cream', 'reddi wip', 'whip cream', 'aerosol whipped cream'],
      canonical: 'Whipped Cream (Aerosol)',
      brand: 'Reddi-wip',
      brand_specific: true,
      section: 'open_fridge',
      est_price: 9.99,
      pack_note: '3-pk 13 oz Cans'
    },
    {
      keys: ['cookie dough', 'chocolate chip cookie dough', 'edible cookie dough'],
      canonical: 'Cookie Dough',
      brand: null,
      brand_specific: false,
      section: 'open_fridge',
      est_price: 11.99,
      pack_note: '5 lb Tub'
    },
    {
      keys: ['cheese', 'shredded cheese', 'cheddar', 'sharp cheddar', 'mozzarella', 'parmesan', 'colby jack', 'mexican cheese', 'tillamook', 'sliced cheese', 'swiss cheese', 'provolone', 'gouda', 'brie', 'feta', 'goat cheese', 'manchego'],
      canonical: 'Cheese',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'open_fridge',
      est_price: 10.49,
      pack_note: 'Kirkland 2–5 lb'
    },
    {
      keys: ['cream cheese', 'philadelphia cream cheese'],
      canonical: 'Philadelphia Cream Cheese',
      brand: 'Philadelphia',
      brand_specific: true,
      section: 'open_fridge',
      est_price: 10.49,
      pack_note: '6-pk 8 oz Bricks'
    },
    {
      keys: ['cottage cheese', 'daisy cottage cheese', 'good culture'],
      canonical: 'Cottage Cheese',
      brand: 'Daisy',
      brand_specific: false,
      section: 'open_fridge',
      est_price: 5.99,
      pack_note: '3 lb Tub'
    },
    {
      keys: ['sour cream', 'daisy sour cream'],
      canonical: 'Sour Cream',
      brand: 'Daisy',
      brand_specific: false,
      section: 'open_fridge',
      est_price: 4.99,
      pack_note: '3 lb Tub'
    },
    {
      keys: ['string cheese', 'cheese sticks', 'babybel', 'mini babybel', 'laughing cow'],
      canonical: 'String & Snack Cheese',
      brand: null,
      brand_specific: false,
      section: 'open_fridge',
      est_price: 11.99,
      pack_note: '36–60 ct Pack'
    },
    {
      keys: ['yogurt', 'greek yogurt', 'organic greek yogurt', 'chobani', 'fage', 'oikos', 'gogurt', 'kefir'],
      canonical: 'Greek Yogurt & Yogurt',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'open_fridge',
      est_price: 11.49,
      pack_note: '48 oz Tub / 18-pk'
    },
    {
      keys: ['guacamole', 'wholly guacamole', 'salsa', 'fresh salsa', 'queso', 'tzatziki', 'spinach artichoke dip', 'pimento cheese', 'dip', 'bitchin sauce'],
      canonical: 'Guacamole, Salsa & Dips',
      brand: null,
      brand_specific: false,
      section: 'open_fridge',
      est_price: 8.99,
      pack_note: 'Club Tub / Mini Cups'
    },
    {
      keys: ['bacon', 'thick cut bacon', 'uncured bacon', 'turkey bacon', 'precooked bacon'],
      canonical: 'Bacon',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'open_fridge',
      est_price: 15.99,
      pack_note: 'Kirkland 4 lb'
    },
    {
      keys: ['deli meat', 'deli turkey', 'lunch meat', 'sliced turkey', 'sliced ham', 'deli ham', 'roast beef', 'salami', 'prosciutto', 'pepperoni', 'charcuterie'],
      canonical: 'Deli Lunch Meat',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'open_fridge',
      est_price: 12.99,
      pack_note: 'Kirkland 2–3 pk'
    },
    {
      keys: ['hot dogs', 'hot dog', 'sausage', 'chicken sausage', 'aidells', 'bratwurst', 'kielbasa', 'italian sausage', 'breakfast sausage'],
      canonical: 'Hot Dogs & Sausage',
      brand: 'Aidells',
      brand_specific: false,
      section: 'open_fridge',
      est_price: 13.49,
      pack_note: 'Kirkland / Aidells Club'
    },
    {
      keys: ['fresh pasta', 'ravioli', 'tortellini', 'pesto', 'basil pesto', 'kirkland pesto'],
      canonical: 'Fresh Pasta & Kirkland Pesto',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'open_fridge',
      est_price: 10.99,
      pack_note: 'Refrigerated 2-pk / 22 oz'
    },
    {
      keys: ['egg bites', 'starbucks egg bites', 'perfect bar', 'overnight oats'],
      canonical: 'Egg Bites & Cold Grab-and-Go',
      brand: 'Starbucks',
      brand_specific: true,
      section: 'open_fridge',
      est_price: 14.99,
      pack_note: '10-ct Box'
    },
    {
      keys: ['orange juice', 'fresh orange juice', 'kombucha', 'synergy kombucha', 'cold pressed juice', 'tofu', 'kimchi', 'sauerkraut'],
      canonical: 'Cold OJ, Kombucha & Ferments',
      brand: null,
      brand_specific: false,
      section: 'open_fridge',
      est_price: 10.99,
      pack_note: '2-pk / 8-pk Cold Case'
    },

    // --- WALK-IN DAIRY COOLER (Southlake Verified!) ---
    {
      keys: ['heavy whipping cream', 'heavy cream', 'whipping cream', 'cream'],
      canonical: 'Heavy Whipping Cream',
      brand: null,
      brand_specific: false,
      section: 'dairy_cooler',
      est_price: 8.79,
      pack_note: '64 oz Carton'
    },
    {
      keys: ['half and half', 'organic half and half'],
      canonical: 'Half & Half',
      brand: null,
      brand_specific: false,
      section: 'dairy_cooler',
      est_price: 5.49,
      pack_note: '64 oz Carton'
    },
    {
      keys: ['coffee creamer', 'creamer', 'chobani creamer', 'nutpods'],
      canonical: 'Coffee Creamer',
      brand: null,
      brand_specific: false,
      section: 'dairy_cooler',
      est_price: 6.99,
      pack_note: '64 oz Bottle / 2-pk'
    },
    {
      keys: ['milk', 'whole milk', '2 milk', '1 milk', 'skim milk', 'organic milk', 'a2 milk', 'horizon milk'],
      canonical: 'Milk',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'dairy_cooler',
      est_price: 3.49,
      pack_note: 'Kirkland 1 Gal / Org 3-pk'
    },
    {
      keys: ['chocolate milk', 'fairlife chocolate milk', 'organic chocolate milk'],
      canonical: 'Chocolate Milk',
      brand: null,
      brand_specific: false,
      section: 'dairy_cooler',
      est_price: 6.49,
      pack_note: '2-pk Half-Gal'
    },
    {
      keys: ['fairlife', 'fairlife milk'],
      canonical: 'Fairlife Ultra-Filtered Milk',
      brand: 'Fairlife',
      brand_specific: true,
      section: 'dairy_cooler',
      est_price: 12.99,
      pack_note: '3-pk 52 oz'
    },
    {
      keys: ['almond milk', 'oat milk', 'soy milk', 'lactaid', 'lactose free milk'],
      canonical: 'Plant & Lactose-Free Milk',
      brand: null,
      brand_specific: false,
      section: 'dairy_cooler',
      est_price: 10.99,
      pack_note: 'Kirkland / Silk Multi-pk'
    },
    {
      keys: ['eggs', 'egg', 'organic eggs', 'pasture raised eggs', 'brown eggs', 'white eggs'],
      canonical: 'Eggs',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'dairy_cooler',
      est_price: 7.99,
      pack_note: 'Kirkland 24-ct'
    },
    {
      keys: ['egg whites', 'egg white', 'liquid egg whites', 'liquid eggs'],
      canonical: 'Egg Whites',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'dairy_cooler',
      est_price: 10.99,
      pack_note: 'Kirkland 6-pk 16 oz'
    },

    // --- FROZEN AISLES ---
    {
      keys: ['ice cream', 'haagen dazs', 'ice cream bars', 'popsicles', 'gelato', 'drumsticks', 'yasso', 'cookie dough ice cream', 'sorbet'],
      canonical: 'Ice Cream & Frozen Treats',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'frozen',
      est_price: 13.99,
      pack_note: '2-pk Half-Gal / Multi-pk'
    },
    {
      keys: ['cool whip', 'whipped topping'],
      canonical: 'Cool Whip',
      brand: 'Cool Whip',
      brand_specific: true,
      section: 'frozen',
      est_price: 7.49,
      pack_note: '3-pk Frozen Tubs'
    },
    {
      keys: ['just bare', 'just bare chicken', 'chicken chunks', 'chicken nuggets', 'chicken nugget', 'chicken tenders', 'chicken tender', 'popcorn chicken', 'orange chicken', 'nuggets'],
      canonical: 'Just Bare / Frozen Chicken',
      brand: 'Just Bare',
      brand_specific: true,
      section: 'frozen',
      est_price: 17.99,
      pack_note: '4 lb Resealable Bag'
    },
    {
      keys: ['frozen pizza', 'pizza', 'motor city pizza', 'cauliflower pizza', 'bagel bites'],
      canonical: 'Frozen Pizza',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'frozen',
      est_price: 14.99,
      pack_note: '2–4 pk Box'
    },
    {
      keys: ['frozen berries', 'frozen strawberries', 'frozen blueberries', 'frozen raspberries', 'frozen fruit', 'frozen mango', 'frozen cherries', 'acai', 'smoothie packs'],
      canonical: 'Frozen Fruit & Berries',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'frozen',
      est_price: 12.49,
      pack_note: 'Kirkland 3–4 lb Bag'
    },
    {
      keys: ['frozen veggies', 'frozen vegetables', 'frozen broccoli', 'frozen peas', 'frozen corn', 'normandy vegetables', 'edamame', 'frozen spinach', 'cauliflower rice'],
      canonical: 'Frozen Veggies',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'frozen',
      est_price: 9.99,
      pack_note: 'Kirkland 4–5 lb Bag'
    },
    {
      keys: ['waffles', 'waffle', 'frozen waffles', 'pancakes', 'french toast', 'hash browns', 'french fries', 'fries', 'tater tots', 'onion rings', 'breakfast sandwiches'],
      canonical: 'Frozen Breakfast & Fries',
      brand: null,
      brand_specific: false,
      section: 'frozen',
      est_price: 11.99,
      pack_note: 'Club Box / Bag'
    },
    {
      keys: ['dumplings', 'potstickers', 'gyoza', 'egg rolls', 'spring rolls', 'fried rice', 'chow mein', 'bibigo', 'tempura shrimp'],
      canonical: 'Dumplings & Asian Entrees',
      brand: 'Bibigo',
      brand_specific: false,
      section: 'frozen',
      est_price: 14.99,
      pack_note: 'Club Freezer Pack'
    },
    {
      keys: ['burritos', 'taquitos', 'quesadillas', 'empanadas', 'corn dogs'],
      canonical: 'Frozen Handhelds & Taquitos',
      brand: null,
      brand_specific: false,
      section: 'frozen',
      est_price: 13.99,
      pack_note: 'Club Box'
    },
    {
      keys: ['meatballs', 'frozen lasagna', 'lasagna', 'frozen meals', 'frozen'],
      canonical: 'Frozen Entrees & Meatballs',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'frozen',
      est_price: 16.99,
      pack_note: 'Club Freezer Pack'
    },
    {
      keys: ['frozen salmon', 'frozen shrimp', 'frozen fish', 'fish sticks', 'salmon patties', 'burger patties', 'grass fed burgers', 'veggie burgers'],
      canonical: 'Frozen Seafood & Burgers',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'frozen',
      est_price: 22.99,
      pack_note: '3–5 lb Club Bag'
    },
    {
      keys: ['bag of ice', 'bagged ice', 'ice'],
      canonical: 'Bagged Ice',
      brand: null,
      brand_specific: false,
      section: 'frozen',
      est_price: 2.99,
      pack_note: '20 lb Bag'
    },

    // --- PANTRY & DRY GOODS ---
    {
      keys: ['coffee', 'coffee beans', 'ground coffee', 'espresso', 'peets coffee', 'starbucks coffee', 'kirkland coffee', 'decaf coffee'],
      canonical: 'Coffee',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'pantry',
      est_price: 16.99,
      pack_note: '2.5–3 lb Bag'
    },
    {
      keys: ['k cups', 'k cup', 'coffee pods'],
      canonical: 'Coffee K-Cups',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'pantry',
      est_price: 36.99,
      pack_note: 'Kirkland 120-ct'
    },
    {
      keys: ['tea', 'green tea', 'black tea', 'herbal tea', 'matcha', 'chai'],
      canonical: 'Tea',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'pantry',
      est_price: 12.99,
      pack_note: '100-ct Box'
    },
    {
      keys: ['olive oil', 'extra virgin olive oil', 'evoo'],
      canonical: 'Kirkland Extra Virgin Olive Oil',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'pantry',
      est_price: 21.99,
      pack_note: '2 L Organic Jug'
    },
    {
      keys: ['avocado oil', 'chosen foods avocado oil', 'avocado oil spray'],
      canonical: 'Chosen Foods Avocado Oil',
      brand: 'Chosen Foods',
      brand_specific: true,
      section: 'pantry',
      est_price: 19.99,
      pack_note: '1 L Bottle / 2-pk Spray'
    },
    {
      keys: ['cooking oil', 'vegetable oil', 'canola oil', 'coconut oil', 'sesame oil', 'cooking spray', 'pam'],
      canonical: 'Cooking Oils & Sprays',
      brand: null,
      brand_specific: false,
      section: 'pantry',
      est_price: 12.99,
      pack_note: 'Club Jug / 2-pk'
    },
    {
      keys: ['peanut butter', 'organic peanut butter', 'almond butter', 'cashew butter', 'nut butter', 'jif', 'skippy', 'nutella'],
      canonical: 'Peanut / Nut Butter',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'pantry',
      est_price: 10.99,
      pack_note: 'Kirkland 2-pk 28 oz'
    },
    {
      keys: ['honey', 'raw honey', 'maple syrup', 'organic maple syrup', 'syrup', 'jam', 'jelly', 'strawberry jam', 'apple butter'],
      canonical: 'Honey, Maple Syrup & Jam',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'pantry',
      est_price: 12.99,
      pack_note: 'Kirkland Club Bottle'
    },
    {
      keys: ['pasta', 'spaghetti', 'penne', 'garofalo', 'egg noodles', 'ramen', 'mac and cheese', 'kraft mac', 'annies mac'],
      canonical: 'Pasta & Mac & Cheese',
      brand: 'Garofalo',
      brand_specific: false,
      section: 'pantry',
      est_price: 10.99,
      pack_note: '6-pk / 12-pk Multi-Pack'
    },
    {
      keys: ['rice', 'jasmine rice', 'basmati rice', 'brown rice', 'minute rice', 'quinoa', 'farro', 'barley', 'couscous'],
      canonical: 'Rice & Grains',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'pantry',
      est_price: 16.99,
      pack_note: '10–25 lb Bag'
    },
    {
      keys: ['flour', 'all purpose flour', 'almond flour', 'coconut flour', 'sugar', 'organic sugar', 'brown sugar', 'powdered sugar', 'pancake mix', 'kodiak cakes', 'chocolate chips', 'baking soda', 'baking powder', 'vanilla extract'],
      canonical: 'Baking Staples',
      brand: null,
      brand_specific: false,
      section: 'pantry',
      est_price: 10.99,
      pack_note: 'Club Bulk Bag'
    },
    {
      keys: ['oatmeal', 'oats', 'rolled oats', 'steel cut oats', 'quaker oats', 'instant oatmeal'],
      canonical: 'Oatmeal & Rolled Oats',
      brand: 'Quaker',
      brand_specific: false,
      section: 'pantry',
      est_price: 9.99,
      pack_note: '10 lb Box'
    },
    {
      keys: ['raos', 'raos marinara', "rao's", "rao's marinara", 'marinara', 'pasta sauce', 'tomato sauce', 'tomato paste', 'diced tomatoes', 'crushed tomatoes', 'alfredo sauce'],
      canonical: "Rao's Marinara & Pasta Sauce",
      brand: "Rao's",
      brand_specific: true,
      section: 'pantry',
      est_price: 11.99,
      pack_note: '2-pk 28 oz Jars'
    },
    {
      keys: ['ketchup', 'mustard', 'mayo', 'mayonnaise', 'avocado oil mayo', 'ranch', 'salad dressing', 'bbq sauce', 'barbecue sauce', 'soy sauce', 'teriyaki sauce', 'hot sauce', 'cholula', 'sriracha', 'bachans', 'sauce'],
      canonical: 'Condiments & Dressings',
      brand: null,
      brand_specific: false,
      section: 'pantry',
      est_price: 8.99,
      pack_note: 'Club 2-pk / Bottle'
    },
    {
      keys: ['olives', 'olive', 'black olives', 'green olives', 'kalamata olives', 'castelvetrano olives', 'artichoke hearts', 'roasted red peppers', 'capers', 'water chestnuts'],
      canonical: 'Olives & Jarred Pantry',
      brand: null,
      brand_specific: false,
      section: 'pantry',
      est_price: 8.49,
      pack_note: 'Club Jar / 2-pk'
    },
    {
      keys: ['black beans', 'pinto beans', 'kidney beans', 'chickpeas', 'garbanzo beans', 'refried beans', 'beans', 'lentils'],
      canonical: 'Canned & Dry Beans',
      brand: null,
      brand_specific: false,
      section: 'pantry',
      est_price: 9.49,
      pack_note: '8-pk Cans'
    },
    {
      keys: ['chicken broth', 'beef broth', 'bone broth', 'vegetable broth', 'broth', 'stock', 'better than bouillon', 'tomato soup', 'chicken noodle soup', 'soup'],
      canonical: 'Broth & Soup',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'pantry',
      est_price: 11.99,
      pack_note: 'Kirkland 6-pk 32 oz'
    },
    {
      keys: ['canned tuna', 'tuna', 'albacore tuna', 'canned chicken', 'canned salmon', 'sardines'],
      canonical: 'Canned Tuna & Chicken',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'pantry',
      est_price: 15.99,
      pack_note: 'Kirkland 6–8 pk'
    },
    {
      keys: ['vinegar', 'apple cider vinegar', 'balsamic vinegar', 'white vinegar', 'red wine vinegar', 'white wine vinegar', 'rice vinegar', 'cooking wine'],
      canonical: 'Vinegar & Cooking Wine',
      brand: null,
      brand_specific: false,
      section: 'pantry',
      est_price: 7.99,
      pack_note: 'Club Bottle / 2-pk'
    },
    {
      keys: ['salt', 'sea salt', 'kosher salt', 'black pepper', 'peppercorns', 'garlic powder', 'onion powder', 'cinnamon', 'paprika', 'cumin', 'taco seasoning', 'spice', 'seasoning', 'breadcrumbs', 'panko', 'croutons'],
      canonical: 'Spices, Salt & Breadcrumbs',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'pantry',
      est_price: 6.99,
      pack_note: 'Kirkland Shaker'
    },
    {
      keys: ['condensed milk', 'evaporated milk', 'coconut milk', 'shelf stable milk'],
      canonical: 'Canned & Coconut Milk',
      brand: null,
      brand_specific: false,
      section: 'pantry',
      est_price: 9.99,
      pack_note: '6-pk Cans'
    },
    {
      keys: ['chia seeds', 'flaxseed', 'hemp hearts', 'pumpkin seeds', 'sunflower seeds', 'protein powder', 'whey protein', 'collagen peptides'],
      canonical: 'Seeds & Protein Powder',
      brand: null,
      brand_specific: false,
      section: 'pantry',
      est_price: 18.99,
      pack_note: 'Club Bag / Tub'
    },

    // --- SNACKS & BEVERAGES ---
    {
      keys: ['poppi', 'poppi soda', 'poppi drink'],
      canonical: 'Poppi Prebiotic Soda',
      brand: 'Poppi',
      brand_specific: true,
      section: 'snacks_beverages',
      est_price: 19.99,
      pack_note: '15-pk Variety'
    },
    {
      keys: ['olipop', 'olipop soda'],
      canonical: 'Olipop Soda',
      brand: 'Olipop',
      brand_specific: true,
      section: 'snacks_beverages',
      est_price: 18.99,
      pack_note: '12-pk Variety'
    },
    {
      keys: ['bottled water', 'kirkland water', 'drinking water', 'water', 'alkaline water'],
      canonical: 'Bottled Water',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'snacks_beverages',
      est_price: 3.99,
      pack_note: 'Kirkland 40-pk'
    },
    {
      keys: ['sparkling water', 'mineral water', 'topo chico', 'san pellegrino', 'perrier', 'la croix', 'lacroix', 'waterloo', 'spindrift', 'seltzer water'],
      canonical: 'Sparkling & Mineral Water',
      brand: null,
      brand_specific: false,
      section: 'snacks_beverages',
      est_price: 12.99,
      pack_note: '24–35 pk Case'
    },
    {
      keys: ['soda', 'coke', 'coca cola', 'diet coke', 'coke zero', 'pepsi', 'sprite', 'dr pepper', 'root beer', 'ginger ale', 'ginger beer'],
      canonical: 'Soda Case',
      brand: null,
      brand_specific: false,
      section: 'snacks_beverages',
      est_price: 16.99,
      pack_note: '35-pk Cans'
    },
    {
      keys: ['gatorade', 'powerade', 'bodyarmor', 'electrolytes', 'liquid iv', 'lmnt'],
      canonical: 'Sports Drinks & Electrolytes',
      brand: null,
      brand_specific: false,
      section: 'snacks_beverages',
      est_price: 18.99,
      pack_note: '28-pk Case / 30-ct'
    },
    {
      keys: ['celsius', 'alani', 'alani nu', 'energy drink', 'red bull', 'monster'],
      canonical: 'Energy Drinks',
      brand: 'Celsius',
      brand_specific: true,
      section: 'snacks_beverages',
      est_price: 23.99,
      pack_note: '18-pk Case'
    },
    {
      keys: ['protein shakes', 'protein shake', 'premier protein', 'fairlife protein shake', 'muscle milk', 'orgain shake', 'nurri'],
      canonical: 'Protein Shakes',
      brand: 'Premier Protein',
      brand_specific: true,
      section: 'snacks_beverages',
      est_price: 29.99,
      pack_note: '18-pk Case'
    },
    {
      keys: ['apple juice', 'grape juice', 'cranberry juice', 'juice', 'juice boxes', 'honest kids', 'lemonade', 'iced tea', 'coconut water', 'sparkling cider'],
      canonical: 'Juices & Ready Drinks',
      brand: null,
      brand_specific: false,
      section: 'snacks_beverages',
      est_price: 11.99,
      pack_note: 'Multi-Pack Case'
    },
    {
      keys: ['tortilla chips', 'potato chips', 'chips', 'siete chips', 'doritos', 'lays', 'ruffles', 'kettle chips', 'veggie straws', 'cheetos'],
      canonical: 'Chips & Tortilla Chips',
      brand: null,
      brand_specific: false,
      section: 'snacks_beverages',
      est_price: 7.49,
      pack_note: 'Warehouse Bag / Variety'
    },
    {
      keys: ['popcorn', 'skinnypop', 'lesserevil', 'pretzels', 'crackers', 'goldfish', 'cheez it', 'cheez its', 'ritz', 'simple mills', 'pirates booty', 'chex mix'],
      canonical: 'Popcorn, Crackers & Kid Snacks',
      brand: null,
      brand_specific: false,
      section: 'snacks_beverages',
      est_price: 9.49,
      pack_note: 'Club Box / Bag'
    },
    {
      keys: ['oreos', 'oreo', 'oreo cookies', 'chips ahoy', 'tates cookies', 'biscoff', 'shortbread cookies', 'snack cookies', 'graham crackers'],
      canonical: 'Packaged Cookies',
      brand: null,
      brand_specific: false,
      section: 'snacks_beverages',
      est_price: 11.49,
      pack_note: 'Family Sleeve Box'
    },
    {
      keys: ['fruit snacks', 'welchs fruit snacks', 'applesauce pouches', 'gogo squeez', 'applesauce', 'raisins', 'dried mango', 'dried fruit', 'thats it bars'],
      canonical: 'Fruit Snacks & Pouches',
      brand: null,
      brand_specific: false,
      section: 'snacks_beverages',
      est_price: 12.99,
      pack_note: '24–90 ct Box'
    },
    {
      keys: ['almonds', 'cashews', 'pistachios', 'pecans', 'walnuts', 'peanuts', 'macadamia nuts', 'pine nuts', 'mixed nuts', 'trail mix', 'nuts'],
      canonical: 'Nuts & Trail Mix',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'snacks_beverages',
      est_price: 15.99,
      pack_note: 'Kirkland 2.5–3 lb'
    },
    {
      keys: ['cereal', 'granola', 'granola bars', 'protein bars', 'kind bars', 'clif bars', 'rxbar', 'nature valley', 'cheerios', 'catalina crunch', 'kirkland protein bars'],
      canonical: 'Cereal, Granola & Snack Bars',
      brand: null,
      brand_specific: false,
      section: 'snacks_beverages',
      est_price: 12.99,
      pack_note: '2-Bag / Multi-Pack'
    },
    {
      keys: ['beef jerky', 'jerky', 'steak strips', 'meat sticks', 'chomps', 'archer meat sticks'],
      canonical: 'Jerky & Meat Sticks',
      brand: 'Chomps',
      brand_specific: true,
      section: 'snacks_beverages',
      est_price: 16.99,
      pack_note: 'Kirkland / Chomps Club'
    },
    {
      keys: ['candy', 'chocolate', 'milk chocolate', 'dark chocolate', 'chocolate covered almonds', 'candy bar', 'gummy bears', 'reeses'],
      canonical: 'Candy & Chocolate',
      brand: null,
      brand_specific: false,
      section: 'snacks_beverages',
      est_price: 13.99,
      pack_note: 'Club Bag / Tub'
    },

    // --- HOUSEHOLD & PAPER ---
    {
      keys: ['paper towels', 'paper towel', 'kirkland paper towels', 'bounty'],
      canonical: 'Kirkland Paper Towels',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'household',
      est_price: 19.99,
      pack_note: 'Kirkland 12-Roll'
    },
    {
      keys: ['toilet paper', 'tp', 'bath tissue', 'kirkland toilet paper', 'charmin'],
      canonical: 'Kirkland Toilet Paper',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'household',
      est_price: 19.99,
      pack_note: 'Kirkland 30-Roll'
    },
    {
      keys: ['napkins', 'napkin', 'tissues', 'kleenex', 'facial tissue'],
      canonical: 'Napkins & Facial Tissues',
      brand: 'Kleenex',
      brand_specific: false,
      section: 'household',
      est_price: 16.99,
      pack_note: '10–12 Box / 600-ct'
    },
    {
      keys: ['paper plates', 'dixie plates', 'paper bowls', 'paper cups', 'solo cups', 'plastic cups', 'plastic utensils'],
      canonical: 'Paper Plates & Cups',
      brand: 'Dixie',
      brand_specific: false,
      section: 'household',
      est_price: 16.99,
      pack_note: 'Dixie / Kirkland Bulk'
    },
    {
      keys: ['laundry detergent', 'laundry', 'tide', 'tide pods', 'kirkland laundry', 'persil', 'all free clear', 'detergent'],
      canonical: 'Laundry Detergent',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'household',
      est_price: 21.99,
      pack_note: 'Kirkland / Tide Club'
    },
    {
      keys: ['dryer sheets', 'bounce', 'fabric softener', 'scent beads', 'oxiclean', 'bleach'],
      canonical: 'Laundry Care & Bleach',
      brand: null,
      brand_specific: false,
      section: 'household',
      est_price: 13.99,
      pack_note: 'Club Size'
    },
    {
      keys: ['trash bags', 'trash bag', 'garbage bags', 'kirkland trash bags', 'glad'],
      canonical: 'Kirkland Trash Bags',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'household',
      est_price: 18.99,
      pack_note: 'Kirkland 200-ct'
    },
    {
      keys: ['ziploc', 'sandwich bags', 'freezer bags', 'storage bags', 'gallon bags', 'quart bags'],
      canonical: 'Ziploc Storage Bags',
      brand: 'Ziploc',
      brand_specific: true,
      section: 'household',
      est_price: 15.99,
      pack_note: 'Ziploc Club Box'
    },
    {
      keys: ['aluminum foil', 'tin foil', 'tinfoil', 'foil', 'plastic wrap', 'saran wrap', 'stretch tite', 'press n seal', 'parchment paper'],
      canonical: 'Foil, Wrap & Parchment',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'household',
      est_price: 15.99,
      pack_note: 'Kirkland Foodservice'
    },
    {
      keys: ['dish soap', 'dawn', 'dawn powerwash', 'cascade', 'cascade platinum', 'dishwasher pods', 'dishwasher detergent', 'dish detergent', 'finish', 'jet dry'],
      canonical: 'Dish Soap & Dishwasher Pods',
      brand: 'Dawn / Cascade',
      brand_specific: true,
      section: 'household',
      est_price: 16.99,
      pack_note: 'Cascade / Dawn Club'
    },
    {
      keys: ['clorox', 'clorox wipes', 'lysol', 'lysol wipes', 'windex', 'sponges', 'scotch brite', 'swiffer', 'magic eraser', 'cleaner'],
      canonical: 'Cleaning Supplies & Wipes',
      brand: null,
      brand_specific: false,
      section: 'household',
      est_price: 15.99,
      pack_note: 'Club Multi-Pack'
    },
    {
      keys: ['water filters', 'water filter', 'brita', 'brita filters', 'kirkland water filters'],
      canonical: 'Water Filters',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'household',
      est_price: 29.99,
      pack_note: '10-pk Filters'
    },
    {
      keys: ['batteries', 'battery', 'aa batteries', 'aaa batteries', 'duracell', 'lightbulbs', 'light bulbs'],
      canonical: 'Batteries & Bulbs',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'household',
      est_price: 16.99,
      pack_note: 'Kirkland 48-pk'
    },

    // --- HEALTH, PHARMACY & MORE ---
    {
      keys: ['vitamins', 'vitamin', 'multivitamin', 'vitamin d', 'vitamin c', 'fish oil', 'omega 3', 'magnesium', 'probiotics', 'melatonin', 'emergen c'],
      canonical: 'Vitamins & Supplements',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'pharmacy_other',
      est_price: 16.99,
      pack_note: 'Kirkland Health'
    },
    {
      keys: ['advil', 'ibuprofen', 'tylenol', 'acetaminophen', 'allergy', 'zyrtec', 'allertec', 'claritin', 'flonase', 'dayquil', 'nyquil', 'tums', 'band aids'],
      canonical: 'OTC Medicine & First Aid',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'pharmacy_other',
      est_price: 14.99,
      pack_note: 'Kirkland OTC'
    },
    {
      keys: ['hand soap', 'bar soap', 'soap bar', 'dove soap', 'softsoap', 'soap', 'hand sanitizer'],
      canonical: 'Hand & Bar Soap',
      brand: 'Dove / Softsoap',
      brand_specific: false,
      section: 'pharmacy_other',
      est_price: 14.99,
      pack_note: 'Club Multi-Pack'
    },
    {
      keys: ['shampoo', 'conditioner', 'body wash', 'cetaphil', 'cerave'],
      canonical: 'Shampoo & Body Wash',
      brand: null,
      brand_specific: false,
      section: 'pharmacy_other',
      est_price: 15.99,
      pack_note: 'Club Twin Pack'
    },
    {
      keys: ['toothpaste', 'toothbrush', 'sonicare', 'floss', 'mouthwash', 'listerine'],
      canonical: 'Oral Care',
      brand: null,
      brand_specific: false,
      section: 'pharmacy_other',
      est_price: 14.99,
      pack_note: 'Club Multi-Pack'
    },
    {
      keys: ['deodorant', 'lotion', 'sunscreen', 'neutrogena', 'body butter', 'shea butter', 'razors', 'shaving cream', 'q tips', 'baby oil', 'contact solution'],
      canonical: 'Personal Care & Skincare',
      brand: null,
      brand_specific: false,
      section: 'pharmacy_other',
      est_price: 16.99,
      pack_note: 'Club Multi-Pack'
    },
    {
      keys: ['diapers', 'diaper', 'huggies', 'kirkland diapers', 'pull ups', 'baby formula', 'formula'],
      canonical: 'Diapers & Baby Formula',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'pharmacy_other',
      est_price: 44.99,
      pack_note: 'Kirkland Box'
    },
    {
      keys: ['baby wipes', 'kirkland baby wipes', 'flushable wipes', 'wipes'],
      canonical: 'Baby & Flushable Wipes',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'pharmacy_other',
      est_price: 21.99,
      pack_note: 'Kirkland 900-ct'
    },
    {
      keys: ['dog food', 'cat food', 'dog treats', 'milk bone', 'greenies', 'cat litter', 'scoop away', 'litter', 'pet food'],
      canonical: 'Pet Food & Litter',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'pharmacy_other',
      est_price: 34.99,
      pack_note: 'Kirkland 35–40 lb Bag'
    },
    {
      keys: ['motor oil', 'wiper blades', 'tires', 'tire', 'charcoal', 'car wash'],
      canonical: 'Auto & Garage',
      brand: 'Kirkland Signature',
      brand_specific: false,
      section: 'pharmacy_other',
      est_price: 29.99,
      pack_note: 'Kirkland Auto'
    },
    {
      keys: ['shirt', 'pants', 'socks', 'jacket', 'books', 'tv', 'charger', 'cable', 'airpods', 'laptop', 'seasonal', 'patio', 'toys', 'gift cards', 'bath towels', 'kitchen towels', 'dish towels'],
      canonical: 'Apparel, Tech & Seasonal',
      brand: null,
      brand_specific: false,
      section: 'pharmacy_other',
      est_price: 24.99,
      pack_note: 'Center Aisles / Seasonal'
    }
  ];

  // ===========================================================================
  // 4. OPTIONAL SOUTHLAKE STARTER ROUTINE SKUS (10-item pack — NEVER auto-loaded;
  //    only seeded if user explicitly taps "Seed Southlake Staples")
  // ===========================================================================
  const STARTER_ROUTINE_SKUS = [
    {
      sku_key: 'staple:butter',
      barcode: null,
      display_name: 'Kirkland Signature Butter',
      brand_specific: false,
      section: 'open_fridge',
      is_pinned_routine: true,
      purchase_history_dates: [],
      avg_interval_days: null,
      last_purchased: null,
      last_price: 13.99,
      pack_note: 'Kirkland 4 lb (4x 1 lb)',
      updatedAt: 0
    },
    {
      sku_key: 'staple:hummus',
      barcode: null,
      display_name: 'Kirkland Organic Hummus',
      brand_specific: false,
      section: 'open_fridge',
      is_pinned_routine: true,
      purchase_history_dates: [],
      avg_interval_days: null,
      last_purchased: null,
      last_price: 7.99,
      pack_note: 'Organic 20-ct / 2-pk',
      updatedAt: 0
    },
    {
      sku_key: 'staple:heavy_whipping_cream',
      barcode: null,
      display_name: 'Heavy Whipping Cream',
      brand_specific: false,
      section: 'dairy_cooler',
      is_pinned_routine: true,
      purchase_history_dates: [],
      avg_interval_days: null,
      last_purchased: null,
      last_price: 8.79,
      pack_note: '64 oz Carton',
      updatedAt: 0
    },
    {
      sku_key: 'staple:tortillas',
      barcode: null,
      display_name: 'Raw / Organic Tortillas',
      brand_specific: true,
      section: 'open_fridge',
      is_pinned_routine: true,
      purchase_history_dates: [],
      avg_interval_days: null,
      last_purchased: null,
      last_price: 6.49,
      pack_note: 'TortillaLand Raw 2-pk',
      updatedAt: 0
    },
    {
      sku_key: 'staple:pickles',
      barcode: null,
      display_name: "Grillo's / Claussen Pickles",
      brand_specific: true,
      section: 'open_fridge',
      is_pinned_routine: true,
      purchase_history_dates: [],
      avg_interval_days: null,
      last_purchased: null,
      last_price: 6.99,
      pack_note: '52 oz Refrigerated Tub',
      updatedAt: 0
    },
    {
      sku_key: 'staple:eggs',
      barcode: null,
      display_name: 'Eggs',
      brand_specific: false,
      section: 'dairy_cooler',
      is_pinned_routine: true,
      purchase_history_dates: [],
      avg_interval_days: null,
      last_purchased: null,
      last_price: 7.99,
      pack_note: 'Kirkland 24-ct',
      updatedAt: 0
    },
    {
      sku_key: 'staple:milk',
      barcode: null,
      display_name: 'Milk',
      brand_specific: false,
      section: 'dairy_cooler',
      is_pinned_routine: true,
      purchase_history_dates: [],
      avg_interval_days: null,
      last_purchased: null,
      last_price: 3.49,
      pack_note: 'Kirkland 1 Gal / Org 3-pk',
      updatedAt: 0
    },
    {
      sku_key: 'staple:raspberries',
      barcode: null,
      display_name: 'Raspberries',
      brand_specific: false,
      section: 'produce_cooler',
      is_pinned_routine: true,
      purchase_history_dates: [],
      avg_interval_days: null,
      last_purchased: null,
      last_price: 4.99,
      pack_note: '12 oz Clamshell',
      updatedAt: 0
    },
    {
      sku_key: 'staple:bagels',
      barcode: null,
      display_name: 'Kirkland Signature Bagels',
      brand_specific: false,
      section: 'bakery',
      is_pinned_routine: true,
      purchase_history_dates: [],
      avg_interval_days: null,
      last_purchased: null,
      last_price: 7.99,
      pack_note: '2 Sleeves (12 ct)',
      updatedAt: 0
    },
    {
      sku_key: 'staple:paper_towels',
      barcode: null,
      display_name: 'Kirkland Paper Towels',
      brand_specific: false,
      section: 'household',
      is_pinned_routine: true,
      purchase_history_dates: [],
      avg_interval_days: null,
      last_purchased: null,
      last_price: 19.99,
      pack_note: 'Kirkland 12-Roll',
      updatedAt: 0
    }
  ];

  // ===========================================================================
  // 5. CONFIGURABLE DRAG-AND-DROP REORDERING & DYNAMIC ROUTING HELPERS
  // ===========================================================================

  /**
   * Safe metadata lookup for a section ID, falling back to 'pantry'.
   */
  function getSectionMeta(sectionId) {
    if (typeof sectionId === 'string' && Object.prototype.hasOwnProperty.call(SECTION_MAP, sectionId)) {
      return SECTION_MAP[sectionId];
    }
    return SECTION_MAP.pantry;
  }

  /**
   * Guarantees all 12 valid section IDs exist in a clean array:
   * preserves custom order, drops unknown/duplicate IDs, appends missing defaults.
   */
  function normalizeSectionOrder(order) {
    const seen = Object.create(null);
    const out = [];
    if (Array.isArray(order)) {
      for (let i = 0; i < order.length; i++) {
        const id = order[i];
        if (typeof id === 'string' && Object.prototype.hasOwnProperty.call(SECTION_MAP, id) && !seen[id]) {
          seen[id] = true;
          out.push(id);
        }
      }
    }
    for (let i = 0; i < DEFAULT_SECTION_ORDER.length; i++) {
      const defId = DEFAULT_SECTION_ORDER[i];
      if (!seen[defId]) {
        seen[defId] = true;
        out.push(defId);
      }
    }
    return out;
  }

  /**
   * Immutably moves a section from fromIndex to toIndex with safe bounds handling.
   * Always returns a fresh normalized 12-element array.
   */
  function reorderSections(order, fromIndex, toIndex) {
    const list = normalizeSectionOrder(order);
    const len = list.length;
    const from = typeof fromIndex === 'number' ? Math.trunc(fromIndex) : Number.NaN;
    const to = typeof toIndex === 'number' ? Math.trunc(toIndex) : Number.NaN;

    if (!Number.isFinite(from) || !Number.isFinite(to)) {
      return list;
    }
    if (from < 0 || from >= len) {
      return list;
    }
    const clampedTo = Math.max(0, Math.min(len - 1, to));
    if (from === clampedTo) {
      return list;
    }

    const moved = list.splice(from, 1)[0];
    list.splice(clampedTo, 0, moved);
    return list;
  }

  function isItemChecked(item) {
    if (!item || typeof item !== 'object') return false;
    if (Object.prototype.hasOwnProperty.call(item, 'is_checked_off')) {
      return Boolean(item.is_checked_off);
    }
    return Boolean(item.checked);
  }

  /**
   * Groups and sorts activeList items strictly by the household's current
   * section_order without mutating activeList or any item objects.
   */
  function sortActiveListByLayout(activeList, sectionOrder) {
    const orderedIds = normalizeSectionOrder(sectionOrder);
    const buckets = Object.create(null);
    for (let i = 0; i < orderedIds.length; i++) {
      buckets[orderedIds[i]] = { unchecked: [], checked: [] };
    }

    const items = Array.isArray(activeList) ? activeList : [];
    let totalItems = 0;
    let checkedItems = 0;

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || typeof item !== 'object') continue;
      const meta = getSectionMeta(item.section);
      const bucket = buckets[meta.id];
      totalItems++;
      if (isItemChecked(item)) {
        checkedItems++;
        bucket.checked.push(item);
      } else {
        bucket.unchecked.push(item);
      }
    }

    const groups = [];
    let uncheckedStopsCount = 0;

    for (let i = 0; i < orderedIds.length; i++) {
      const sectionId = orderedIds[i];
      const bucket = buckets[sectionId];
      const combined = bucket.unchecked.concat(bucket.checked);
      if (combined.length === 0) continue;

      const uncheckedCount = bucket.unchecked.length;
      const isDone = uncheckedCount === 0;
      if (!isDone) uncheckedStopsCount++;

      groups.push({
        sectionId: sectionId,
        section: SECTION_MAP[sectionId],
        orderIndex: i,
        items: combined,
        uncheckedCount: uncheckedCount,
        isDone: isDone
      });
    }

    return {
      groups: groups,
      uncheckedStopsCount: uncheckedStopsCount,
      totalItems: totalItems,
      checkedItems: checkedItems
    };
  }

  // ===========================================================================
  // 6. LIGHTWEIGHT WORD-BOUNDARY STAPLE LOOKUP (Zero-Shadowing Reference Helper)
  // ===========================================================================
  const SINGULAR_PROTECTED = new Set([
    'hummus', 'asparagus', 'couscous', 'citrus', 'oats', 'fries', 'molasses',
    'celsius', 'cheez', 'chomps', 'lays', 'grillos', 'raos', 'swiss', 'floss',
    'glass', 'tums', 'daves', 'tates', 'welchs', 'kings', 'peets', 'bachans',
    'aidells', 'annies', 'bitchin', 'allertec', 'alani'
  ]);

  const SINGULAR_IE_WORDS = new Set([
    'cookies', 'veggies', 'brownies', 'smoothies', 'cuties', 'torties'
  ]);

  function normalizeText(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/\([^)]*\)/g, ' ')
      .replace(/&/g, ' and ')
      .replace(/['’]/g, '')
      .replace(/[-–—_/]+/g, ' ')
      .replace(/[^a-z0-9\s]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function singularizeWord(w) {
    if (!w || w.length <= 3) return w;
    if (SINGULAR_PROTECTED.has(w)) return w;
    if (SINGULAR_IE_WORDS.has(w)) return w.slice(0, -1);
    if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
    if (w.endsWith('oes') && w.length > 4) return w.slice(0, -2);
    if (w === 'loaves') return 'loaf';
    if (w === 'halves') return 'half';
    if (/(?:sh|ch|x|z|ss)es$/.test(w) && w.length > 4) return w.slice(0, -2);
    if (w.endsWith('ss') || w.endsWith('us') || w.endsWith('is')) return w;
    if (w.endsWith('s')) return w.slice(0, -1);
    return w;
  }

  function tokenizeKey(str) {
    const norm = normalizeText(str);
    if (!norm) return [];
    return norm.split(' ').filter(Boolean).map(singularizeWord);
  }

  const COMPILED_STAPLES = COSTCO_STAPLES.map(function (entry) {
    const compiledKeys = entry.keys
      .map(function (rawKey) {
        const tokens = tokenizeKey(rawKey);
        return {
          tokens: tokens,
          joined: tokens.join(' ')
        };
      })
      .filter(function (k) {
        return k.tokens.length > 0;
      });
    return { entry: entry, compiledKeys: compiledKeys };
  });

  function hasTokenSubsequence(haystack, needle) {
    if (!needle.length || needle.length > haystack.length) return false;
    const limit = haystack.length - needle.length;
    for (let i = 0; i <= limit; i++) {
      let ok = true;
      for (let j = 0; j < needle.length; j++) {
        if (haystack[i + j] !== needle[j]) {
          ok = false;
          break;
        }
      }
      if (ok) return true;
    }
    return false;
  }

  /**
   * Finds the most specific matching Southlake staple for a text query
   * using word-boundary longest-token matching (prevents shadowing such as
   * 'peanut butter' -> 'butter' or 'whipped cream' -> 'cream').
   */
  function findStaple(query) {
    const tokens = tokenizeKey(query);
    if (!tokens.length) return null;
    const joined = tokens.join(' ');

    let best = null;
    for (let i = 0; i < COMPILED_STAPLES.length; i++) {
      const item = COMPILED_STAPLES[i];
      for (let j = 0; j < item.compiledKeys.length; j++) {
        const k = item.compiledKeys[j];
        if (hasTokenSubsequence(tokens, k.tokens)) {
          const isFullMatch = k.joined === joined ? 1 : 0;
          const score = isFullMatch * 10000 + k.tokens.length * 1000 + k.joined.length * 10;
          if (!best || score > best.score) {
            best = { entry: item.entry, score: score };
          }
        }
      }
    }
    return best ? best.entry : null;
  }

  // ===========================================================================
  // 7. PUBLIC EXPORT
  // ===========================================================================
  CS.Layout = {
    STORAGE_KEYS: STORAGE_KEYS,
    COSTCO_SECTIONS: COSTCO_SECTIONS,
    SECTION_MAP: SECTION_MAP,
    DEFAULT_SECTION_ORDER: DEFAULT_SECTION_ORDER,
    SOUTHLAKE_ANCHORS: SOUTHLAKE_ANCHORS,
    DEFAULT_SECTION_COORDS: DEFAULT_SECTION_COORDS,
    DEFAULT_HOUSEHOLD: DEFAULT_HOUSEHOLD,
    COSTCO_STAPLES: COSTCO_STAPLES,
    STARTER_ROUTINE_SKUS: STARTER_ROUTINE_SKUS,
    getSectionMeta: getSectionMeta,
    normalizeSectionOrder: normalizeSectionOrder,
    normalizeSectionCoords: normalizeSectionCoords,
    getCostcoSouthlakeSvg: getCostcoSouthlakeSvg,
    reorderSections: reorderSections,
    sortActiveListByLayout: sortActiveListByLayout,
    findStaple: findStaple
  };
})(typeof window !== 'undefined' ? window : globalThis);
