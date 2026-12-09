// =============================================================================
// AisleLooper (aislelooper.com) — Costco Receipt, Barcode & Notes Ingestion
// Classic browser script attaching `window.ClubShopper.Ingestion` (zero build step)
// =============================================================================

(function (global) {
  'use strict';

  const CS = (global.ClubShopper = global.ClubShopper || {});

  // ---------------------------------------------------------------------------
  // 1. VALID v2 COSTCO SECTIONS & LEGACY ZONE MAPPING
  // ---------------------------------------------------------------------------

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
    'pharmacy_other'
  ];

  const VALID_SECTION_SET = new Set(VALID_SECTIONS);

  const LEGACY_ZONE_TO_V2 = {
    wine_beer: 'wine_beer',
    dry_produce: 'dry_produce',
    produce_cooler: 'produce_cooler',
    bakery: 'bakery',
    meat_deli: 'meat_deli',
    meat_seafood: 'meat_deli',
    rotisserie_deli: 'meat_deli',
    open_fridge: 'open_fridge',
    dairy_cooler: 'dairy_cooler',
    frozen: 'frozen',
    freezers: 'frozen',
    pantry: 'pantry',
    pantry_baking: 'pantry',
    snacks_beverages: 'snacks_beverages',
    beverages_water: 'snacks_beverages',
    snacks_candy: 'snacks_beverages',
    household: 'household',
    paper_cleaning: 'household',
    pharmacy_other: 'pharmacy_other',
    pharmacy_health: 'pharmacy_other',
    tire_auto: 'pharmacy_other',
    electronics_tvs: 'pharmacy_other',
    clothing_books: 'pharmacy_other',
    seasonal_entrance: 'pharmacy_other'
  };

  function toValidSection(rawSection) {
    if (typeof rawSection !== 'string') return 'pantry';
    const trimmed = rawSection.trim();
    if (VALID_SECTION_SET.has(trimmed)) return trimmed;
    if (Object.prototype.hasOwnProperty.call(LEGACY_ZONE_TO_V2, trimmed)) {
      return LEGACY_ZONE_TO_V2[trimmed];
    }
    return 'pantry';
  }

  // ---------------------------------------------------------------------------
  // 2. SOUTHLAKE-VERIFIED FALLBACK STAPLE DICTIONARY
  //    Used when caller doesn't pass `staples` and `CS.Layout.COSTCO_STAPLES`
  //    is not loaded (e.g. standalone tests). Strictly enforces Southlake cold
  //    zones:
  //      - open_fridge: whipped cream, butter, hummus, tortillas, pickles,
  //        cookie dough, cheese, yogurt, deli meat, bacon, salsa, OJ, kombucha
  //      - dairy_cooler: heavy whipping cream, heavy cream, whipping cream,
  //        cream, half & half, milk, chocolate milk, eggs, egg whites
  // ---------------------------------------------------------------------------

  const FALLBACK_STAPLES = [
    // --- WALK-IN DAIRY COOLER ---
    { keys: ['heavy whipping cream', 'heavy cream', 'whipping cream', 'cream'], canonical: 'Heavy Whipping Cream', brand: 'Kirkland Signature', brand_specific: false, section: 'dairy_cooler', est_price: 8.79 },
    { keys: ['half and half'], canonical: 'Half & Half', brand: null, brand_specific: false, section: 'dairy_cooler', est_price: 5.49 },
    { keys: ['coffee creamer', 'creamer'], canonical: 'Coffee Creamer', brand: null, brand_specific: true, section: 'dairy_cooler', est_price: 6.99 },
    { keys: ['chocolate milk', 'fairlife chocolate milk'], canonical: 'Chocolate Milk', brand: 'Fairlife', brand_specific: true, section: 'dairy_cooler', est_price: 6.49 },
    { keys: ['almond milk', 'oat milk', 'soy milk', 'lactaid'], canonical: 'Plant / Lactose-Free Milk', brand: null, brand_specific: false, section: 'dairy_cooler', est_price: 10.99 },
    { keys: ['fairlife'], canonical: 'Fairlife Milk / Shakes', brand: 'Fairlife', brand_specific: true, section: 'dairy_cooler', est_price: 12.99 },
    { keys: ['milk', 'whole milk', 'skim milk', '2 milk', '1 milk', 'organic milk'], canonical: 'Milk', brand: 'Kirkland Signature', brand_specific: false, section: 'dairy_cooler', est_price: 3.49 },
    { keys: ['egg white', 'liquid egg'], canonical: 'Egg Whites', brand: 'Kirkland Signature', brand_specific: false, section: 'dairy_cooler', est_price: 10.99 },
    { keys: ['egg', 'pasture raised egg', 'organic egg'], canonical: 'Eggs', brand: 'Kirkland Signature', brand_specific: false, section: 'dairy_cooler', est_price: 7.49 },

    // --- OPEN REFRIGERATED CASES ---
    { keys: ['whipped cream', 'reddi wip', 'whip cream'], canonical: 'Whipped Cream', brand: 'Reddi-wip', brand_specific: false, section: 'open_fridge', est_price: 9.99 },
    { keys: ['butter', 'salted butter', 'unsalted butter', 'organic butter', 'kerrygold', 'kirkland signature butter', 'kirkland signature organic butter'], canonical: 'Kirkland Signature Butter', brand: 'Kirkland Signature', brand_specific: false, section: 'open_fridge', est_price: 13.99 },
    { keys: ['hummus', 'organic hummus', 'kirkland signature hummus', 'kirkland signature organic hummus'], canonical: 'Hummus', brand: 'Kirkland Signature', brand_specific: false, section: 'open_fridge', est_price: 7.99 },
    { keys: ['tortilla', 'raw tortilla', 'organic tortilla', 'flour tortilla', 'corn tortilla'], canonical: 'Tortillas', brand: null, brand_specific: false, section: 'open_fridge', est_price: 6.49 },
    { keys: ['pickle', 'grillos pickle', 'grillo pickle', 'claussen pickle', 'dill pickle'], canonical: "Grillo's Pickles", brand: "Grillo's", brand_specific: true, section: 'open_fridge', est_price: 6.99 },
    { keys: ['cookie dough'], canonical: 'Cookie Dough', brand: null, brand_specific: false, section: 'open_fridge', est_price: 11.99 },
    { keys: ['cream cheese'], canonical: 'Cream Cheese', brand: 'Philadelphia', brand_specific: true, section: 'open_fridge', est_price: 10.49 },
    { keys: ['cottage cheese'], canonical: 'Cottage Cheese', brand: null, brand_specific: false, section: 'open_fridge', est_price: 5.99 },
    { keys: ['sour cream'], canonical: 'Sour Cream', brand: null, brand_specific: false, section: 'open_fridge', est_price: 4.99 },
    { keys: ['string cheese', 'cheese stick', 'babybel'], canonical: 'String Cheese', brand: null, brand_specific: false, section: 'open_fridge', est_price: 11.99 },
    { keys: ['cheese', 'cheddar', 'mozzarella', 'parmesan', 'colby jack', 'shredded cheese'], canonical: 'Cheese', brand: 'Kirkland Signature', brand_specific: false, section: 'open_fridge', est_price: 10.49 },
    { keys: ['greek yogurt', 'yogurt', 'gogurt', 'chobani'], canonical: 'Yogurt', brand: null, brand_specific: false, section: 'open_fridge', est_price: 11.49 },
    { keys: ['guacamole', 'salsa', 'queso', 'dip', 'tzatziki'], canonical: 'Dips & Salsa', brand: null, brand_specific: false, section: 'open_fridge', est_price: 8.99 },
    { keys: ['bacon', 'turkey bacon'], canonical: 'Bacon', brand: 'Kirkland Signature', brand_specific: false, section: 'open_fridge', est_price: 15.99 },
    { keys: ['deli turkey', 'deli meat', 'lunch meat', 'sliced turkey', 'sliced ham', 'deli ham', 'salami', 'pepperoni'], canonical: 'Deli Lunch Meat', brand: 'Kirkland Signature', brand_specific: false, section: 'open_fridge', est_price: 12.99 },
    { keys: ['hot dog', 'sausage', 'bratwurst', 'kielbasa', 'chicken sausage'], canonical: 'Hot Dogs & Sausage', brand: null, brand_specific: false, section: 'open_fridge', est_price: 13.49 },
    { keys: ['orange juice'], canonical: 'Orange Juice', brand: 'Kirkland Signature', brand_specific: false, section: 'open_fridge', est_price: 9.49 },
    { keys: ['kombucha'], canonical: 'Kombucha', brand: null, brand_specific: true, section: 'open_fridge', est_price: 15.99 },

    // --- WALK-IN PRODUCE COOLER ---
    { keys: ['raspberry'], canonical: 'Raspberries', brand: null, brand_specific: false, section: 'produce_cooler', est_price: 4.99 },
    { keys: ['strawberry'], canonical: 'Strawberries', brand: null, brand_specific: false, section: 'produce_cooler', est_price: 5.99 },
    { keys: ['blueberry'], canonical: 'Blueberries', brand: null, brand_specific: false, section: 'produce_cooler', est_price: 5.49 },
    { keys: ['blackberry'], canonical: 'Blackberries', brand: null, brand_specific: false, section: 'produce_cooler', est_price: 4.99 },
    { keys: ['berry'], canonical: 'Fresh Berries', brand: null, brand_specific: false, section: 'produce_cooler', est_price: 5.49 },
    { keys: ['salad', 'caesar salad', 'bagged salad', 'salad kit'], canonical: 'Salad Kits', brand: null, brand_specific: false, section: 'produce_cooler', est_price: 7.99 },
    { keys: ['spinach', 'spring mix', 'lettuce', 'romaine', 'arugula', 'kale'], canonical: 'Leafy Greens', brand: null, brand_specific: false, section: 'produce_cooler', est_price: 4.99 },
    { keys: ['broccoli', 'cauliflower', 'brussels sprout'], canonical: 'Broccoli / Cruciferous', brand: null, brand_specific: false, section: 'produce_cooler', est_price: 5.99 },
    { keys: ['carrot', 'baby carrot', 'celery'], canonical: 'Carrots / Celery', brand: null, brand_specific: false, section: 'produce_cooler', est_price: 4.99 },
    { keys: ['grape'], canonical: 'Grapes', brand: null, brand_specific: false, section: 'produce_cooler', est_price: 6.99 },
    { keys: ['cucumber', 'mini cucumber'], canonical: 'Cucumbers', brand: null, brand_specific: false, section: 'produce_cooler', est_price: 4.99 },
    { keys: ['bell pepper', 'mini pepper'], canonical: 'Bell Peppers', brand: null, brand_specific: false, section: 'produce_cooler', est_price: 6.99 },
    { keys: ['mushroom'], canonical: 'Mushrooms', brand: null, brand_specific: false, section: 'produce_cooler', est_price: 5.49 },
    { keys: ['green bean', 'asparagus', 'zucchini', 'cilantro'], canonical: 'Fresh Cold Veggies', brand: null, brand_specific: false, section: 'produce_cooler', est_price: 5.99 },
    { keys: ['cherry'], canonical: 'Cherries', brand: null, brand_specific: false, section: 'produce_cooler', est_price: 7.99 },

    // --- DRY PRODUCE ---
    { keys: ['sweet potato'], canonical: 'Sweet Potatoes', brand: null, brand_specific: false, section: 'dry_produce', est_price: 6.99 },
    { keys: ['potato'], canonical: 'Potatoes', brand: null, brand_specific: false, section: 'dry_produce', est_price: 6.99 },
    { keys: ['tomato', 'grape tomato', 'cherry tomato'], canonical: 'Tomatoes', brand: null, brand_specific: false, section: 'dry_produce', est_price: 5.99 },
    { keys: ['avocado'], canonical: 'Avocados', brand: null, brand_specific: false, section: 'dry_produce', est_price: 6.99 },
    { keys: ['banana'], canonical: 'Bananas', brand: null, brand_specific: false, section: 'dry_produce', est_price: 1.99 },
    { keys: ['apple', 'honeycrisp', 'gala apple'], canonical: 'Apples', brand: null, brand_specific: false, section: 'dry_produce', est_price: 7.99 },
    { keys: ['orange', 'mandarin', 'cutie', 'clementine', 'grapefruit'], canonical: 'Citrus', brand: null, brand_specific: false, section: 'dry_produce', est_price: 7.49 },
    { keys: ['lemon', 'lime'], canonical: 'Lemons / Limes', brand: null, brand_specific: false, section: 'dry_produce', est_price: 5.99 },
    { keys: ['onion', 'garlic', 'shallot'], canonical: 'Onions & Garlic', brand: null, brand_specific: false, section: 'dry_produce', est_price: 6.99 },
    { keys: ['watermelon', 'cantaloupe', 'pineapple', 'mango', 'peach', 'pear', 'melon'], canonical: 'Whole Fruit & Melons', brand: null, brand_specific: false, section: 'dry_produce', est_price: 6.49 },

    // --- BAKERY ---
    { keys: ['bagel'], canonical: 'Bagels', brand: 'Kirkland Signature', brand_specific: false, section: 'bakery', est_price: 7.99 },
    { keys: ['mini chocolate chip cookie', 'mini cookie', 'bakery cookie', 'cookie'], canonical: 'Bakery Cookies', brand: 'Kirkland Signature', brand_specific: false, section: 'bakery', est_price: 9.99 },
    { keys: ['croissant', 'muffin', 'danish', 'cinnamon roll', 'donut', 'doughnut'], canonical: 'Bakery Pastries', brand: 'Kirkland Signature', brand_specific: false, section: 'bakery', est_price: 6.99 },
    { keys: ['cheesecake', 'cake', 'pie'], canonical: 'Bakery Desserts', brand: 'Kirkland Signature', brand_specific: false, section: 'bakery', est_price: 16.99 },
    { keys: ['bread', 'sourdough', 'brioche', 'hamburger bun', 'hot dog bun', 'dinner roll', 'bun'], canonical: 'Bread & Buns', brand: null, brand_specific: false, section: 'bakery', est_price: 6.99 },

    // --- MEAT, SEAFOOD & DELI ---
    { keys: ['rotisserie chicken', 'rotisserie'], canonical: 'Rotisserie Chicken', brand: 'Kirkland Signature', brand_specific: false, section: 'meat_deli', est_price: 4.99 },
    { keys: ['ground beef'], canonical: 'Ground Beef', brand: null, brand_specific: false, section: 'meat_deli', est_price: 28.00 },
    { keys: ['ground turkey'], canonical: 'Ground Turkey', brand: 'Kirkland Signature', brand_specific: false, section: 'meat_deli', est_price: 19.99 },
    { keys: ['organic chicken breast', 'chicken breast', 'chicken thigh', 'chicken wing', 'chicken tenderloin', 'chicken'], canonical: 'Fresh Chicken', brand: 'Kirkland Signature', brand_specific: false, section: 'meat_deli', est_price: 22.99 },
    { keys: ['pork chop', 'pork tenderloin', 'pork loin', 'pork', 'bbq rib', 'rib'], canonical: 'Pork & Ribs', brand: null, brand_specific: false, section: 'meat_deli', est_price: 19.99 },
    { keys: ['steak', 'ribeye', 'brisket', 'beef roast', 'roast', 'beef'], canonical: 'Beef & Steaks', brand: null, brand_specific: false, section: 'meat_deli', est_price: 36.99 },
    { keys: ['salmon', 'smoked salmon', 'sockeye salmon'], canonical: 'Salmon', brand: null, brand_specific: false, section: 'meat_deli', est_price: 28.99 },
    { keys: ['shrimp', 'tilapia', 'cod', 'crab'], canonical: 'Seafood / Shrimp', brand: null, brand_specific: false, section: 'meat_deli', est_price: 19.99 },
    { keys: ['chicken salad', 'potato salad', 'pasta salad', 'deli meal', 'street taco', 'pot pie', 'stuffed pepper'], canonical: 'Deli Prepared Meals', brand: 'Kirkland Signature', brand_specific: false, section: 'meat_deli', est_price: 15.99 },

    // --- FREEZER AISLES ---
    { keys: ['ice cream', 'cookie dough ice cream', 'popsicle', 'gelato'], canonical: 'Ice Cream', brand: null, brand_specific: false, section: 'frozen', est_price: 13.99 },
    { keys: ['cool whip'], canonical: 'Cool Whip', brand: 'Cool Whip', brand_specific: true, section: 'frozen', est_price: 7.49 },
    { keys: ['chicken nugget', 'chicken tender', 'just bare', 'popcorn chicken', 'orange chicken', 'nugget'], canonical: 'Frozen Chicken / Nuggets', brand: 'Just Bare', brand_specific: true, section: 'frozen', est_price: 16.99 },
    { keys: ['frozen pizza', 'pizza', 'bagel bite'], canonical: 'Frozen Pizza', brand: null, brand_specific: false, section: 'frozen', est_price: 14.99 },
    { keys: ['frozen strawberry', 'frozen blueberry', 'frozen raspberry', 'frozen berry', 'frozen fruit', 'frozen mango'], canonical: 'Frozen Fruit & Berries', brand: 'Kirkland Signature', brand_specific: false, section: 'frozen', est_price: 12.49 },
    { keys: ['frozen veggie', 'frozen vegetable', 'frozen broccoli', 'frozen pea', 'frozen corn', 'edamame'], canonical: 'Frozen Veggies', brand: null, brand_specific: false, section: 'frozen', est_price: 9.99 },
    { keys: ['waffle', 'french toast', 'pancake', 'hash brown', 'french fry', 'fries'], canonical: 'Frozen Breakfast & Fries', brand: null, brand_specific: false, section: 'frozen', est_price: 11.99 },
    { keys: ['dumpling', 'potsticker', 'egg roll', 'taquito', 'burrito', 'meatball', 'frozen'], canonical: 'Frozen Entrees', brand: null, brand_specific: false, section: 'frozen', est_price: 14.99 },
    { keys: ['bag of ice', 'ice'], canonical: 'Bagged Ice', brand: null, brand_specific: false, section: 'frozen', est_price: 2.99 },

    // --- WINE & BEER ---
    { keys: ['wine', 'cabernet', 'pinot', 'chardonnay', 'prosecco', 'sauvignon', 'rose'], canonical: 'Wine', brand: null, brand_specific: false, section: 'wine_beer', est_price: 13.99 },
    { keys: ['beer', 'seltzer', 'white claw', 'truly', 'michelob', 'modelo'], canonical: 'Beer & Hard Seltzer', brand: null, brand_specific: true, section: 'wine_beer', est_price: 27.99 },

    // --- SNACKS & BEVERAGES ---
    { keys: ['poppi'], canonical: 'Poppi Prebiotic Soda', brand: 'Poppi', brand_specific: true, section: 'snacks_beverages', est_price: 19.99 },
    { keys: ['olipop'], canonical: 'Olipop Soda', brand: 'Olipop', brand_specific: true, section: 'snacks_beverages', est_price: 18.99 },
    { keys: ['bottled water', 'kirkland water', 'drinking water', 'water'], canonical: 'Bottled Water', brand: 'Kirkland Signature', brand_specific: false, section: 'snacks_beverages', est_price: 3.99 },
    { keys: ['sparkling water', 'mineral water', 'la croix', 'topo chico', 'seltzer water', 'spindrift', 'waterloo', 'san pellegrino'], canonical: 'Sparkling / Mineral Water', brand: null, brand_specific: false, section: 'snacks_beverages', est_price: 10.99 },
    { keys: ['soda', 'coke', 'coca cola', 'pepsi', 'sprite', 'dr pepper', 'root beer', 'ginger ale'], canonical: 'Soda Case', brand: null, brand_specific: true, section: 'snacks_beverages', est_price: 16.99 },
    { keys: ['gatorade', 'powerade', 'bodyarmor', 'electrolyte', 'liquid iv'], canonical: 'Sports Drinks & Electrolytes', brand: null, brand_specific: true, section: 'snacks_beverages', est_price: 18.99 },
    { keys: ['celsius', 'energy drink', 'red bull', 'monster', 'alani'], canonical: 'Energy Drinks', brand: null, brand_specific: true, section: 'snacks_beverages', est_price: 23.99 },
    { keys: ['protein shake', 'premier protein', 'muscle milk'], canonical: 'Protein Shakes', brand: 'Premier Protein', brand_specific: true, section: 'snacks_beverages', est_price: 29.99 },
    { keys: ['apple juice', 'grape juice', 'cranberry juice', 'juice', 'lemonade', 'iced tea', 'coconut water'], canonical: 'Juices & Drinks', brand: null, brand_specific: false, section: 'snacks_beverages', est_price: 11.99 },
    { keys: ['potato chip', 'tortilla chip', 'chip', 'dorito', 'lay', 'ruffle', 'kettle chip', 'veggie straw'], canonical: 'Chips & Salty Snacks', brand: null, brand_specific: false, section: 'snacks_beverages', est_price: 7.49 },
    { keys: ['pretzel', 'popcorn', 'cracker', 'goldfish', 'cheez it', 'chex mix', 'ritz'], canonical: 'Crackers & Kid Snacks', brand: null, brand_specific: false, section: 'snacks_beverages', est_price: 9.49 },
    { keys: ['oreo', 'oreo cookie', 'chips ahoy', 'shortbread cookie', 'snack cookie'], canonical: 'Packaged Cookies', brand: null, brand_specific: true, section: 'snacks_beverages', est_price: 11.49 },
    { keys: ['fruit snack', 'applesauce pouch', 'applesauce', 'raisin', 'dried fruit'], canonical: 'Fruit Snacks & Pouches', brand: null, brand_specific: false, section: 'snacks_beverages', est_price: 12.99 },
    { keys: ['almond', 'cashew', 'pistachio', 'pecan', 'walnut', 'peanut', 'mixed nut', 'trail mix', 'nut'], canonical: 'Nuts & Trail Mix', brand: 'Kirkland Signature', brand_specific: false, section: 'snacks_beverages', est_price: 15.99 },
    { keys: ['granola bar', 'protein bar', 'kind bar', 'clif bar', 'rxbar', 'granola', 'cereal'], canonical: 'Cereal & Snack Bars', brand: null, brand_specific: false, section: 'snacks_beverages', est_price: 11.99 },
    { keys: ['beef jerky', 'jerky', 'meat stick', 'chomps'], canonical: 'Jerky & Meat Sticks', brand: null, brand_specific: false, section: 'snacks_beverages', est_price: 14.99 },
    { keys: ['milk chocolate', 'chocolate bar', 'candy bar', 'candy', 'gummy'], canonical: 'Candy & Chocolate', brand: null, brand_specific: false, section: 'snacks_beverages', est_price: 12.99 },

    // --- PANTRY & DRY GOODS ---
    { keys: ['k cup', 'coffee pod'], canonical: 'Coffee K-Cups', brand: 'Kirkland Signature', brand_specific: false, section: 'pantry', est_price: 36.99 },
    { keys: ['coffee', 'coffee bean', 'espresso', 'cold brew'], canonical: 'Coffee', brand: 'Kirkland Signature', brand_specific: false, section: 'pantry', est_price: 16.99 },
    { keys: ['tea', 'green tea', 'black tea', 'matcha'], canonical: 'Tea', brand: null, brand_specific: false, section: 'pantry', est_price: 12.99 },
    { keys: ['extra virgin olive oil', 'olive oil'], canonical: 'Extra Virgin Olive Oil', brand: 'Kirkland Signature', brand_specific: false, section: 'pantry', est_price: 21.99 },
    { keys: ['avocado oil'], canonical: 'Avocado Oil', brand: 'Chosen Foods', brand_specific: true, section: 'pantry', est_price: 19.99 },
    { keys: ['coconut oil', 'vegetable oil', 'canola oil', 'cooking oil', 'cooking spray'], canonical: 'Cooking Oil', brand: null, brand_specific: false, section: 'pantry', est_price: 12.99 },
    { keys: ['peanut butter', 'almond butter', 'nut butter', 'nutella'], canonical: 'Peanut / Nut Butter', brand: 'Kirkland Signature', brand_specific: false, section: 'pantry', est_price: 10.99 },
    { keys: ['honey', 'maple syrup', 'syrup', 'jelly', 'jam'], canonical: 'Honey, Syrup & Jam', brand: 'Kirkland Signature', brand_specific: false, section: 'pantry', est_price: 12.99 },
    { keys: ['pasta', 'spaghetti', 'egg noodle', 'ramen', 'mac and cheese'], canonical: 'Pasta & Mac & Cheese', brand: null, brand_specific: false, section: 'pantry', est_price: 10.49 },
    { keys: ['rice', 'quinoa', 'barley'], canonical: 'Rice & Grains', brand: null, brand_specific: false, section: 'pantry', est_price: 14.99 },
    { keys: ['flour', 'almond flour', 'sugar', 'brown sugar', 'pancake mix', 'chocolate chip', 'baking soda', 'baking powder'], canonical: 'Baking Staples', brand: null, brand_specific: false, section: 'pantry', est_price: 10.99 },
    { keys: ['oatmeal', 'oats', 'rolled oat'], canonical: 'Oatmeal & Oats', brand: null, brand_specific: false, section: 'pantry', est_price: 9.99 },
    { keys: ['marinara', 'raos marinara', 'rao marinara', 'pasta sauce', 'tomato sauce', 'tomato paste', 'pesto', 'alfredo'], canonical: 'Pasta & Tomato Sauce', brand: "Rao's", brand_specific: true, section: 'pantry', est_price: 11.99 },
    { keys: ['ketchup', 'mustard', 'mayo', 'mayonnaise', 'ranch', 'salad dressing', 'bbq sauce', 'soy sauce', 'hot sauce', 'sauce'], canonical: 'Condiments & Dressings', brand: null, brand_specific: false, section: 'pantry', est_price: 8.99 },
    { keys: ['olive', 'black olive', 'green olive'], canonical: 'Olives', brand: null, brand_specific: false, section: 'pantry', est_price: 7.99 },
    { keys: ['black bean', 'pinto bean', 'chickpea', 'bean', 'lentil'], canonical: 'Canned / Dry Beans', brand: null, brand_specific: false, section: 'pantry', est_price: 9.49 },
    { keys: ['chicken broth', 'beef broth', 'bone broth', 'broth', 'stock', 'soup'], canonical: 'Broth & Soup', brand: 'Kirkland Signature', brand_specific: false, section: 'pantry', est_price: 11.99 },
    { keys: ['canned tuna', 'tuna', 'canned chicken', 'canned salmon'], canonical: 'Canned Tuna & Chicken', brand: 'Kirkland Signature', brand_specific: false, section: 'pantry', est_price: 15.99 },
    { keys: ['vinegar', 'apple cider vinegar', 'balsamic vinegar', 'rice vinegar'], canonical: 'Vinegar', brand: null, brand_specific: false, section: 'pantry', est_price: 7.99 },
    { keys: ['garlic powder', 'onion powder', 'cinnamon', 'salt', 'black pepper', 'spice', 'seasoning', 'breadcrumb'], canonical: 'Spices & Seasonings', brand: 'Kirkland Signature', brand_specific: false, section: 'pantry', est_price: 6.99 },
    { keys: ['condensed milk', 'evaporated milk', 'coconut milk'], canonical: 'Canned Milk', brand: null, brand_specific: false, section: 'pantry', est_price: 9.99 },

    // --- HOUSEHOLD & PAPER ---
    { keys: ['toilet paper', 'tp', 'bath tissue'], canonical: 'Toilet Paper', brand: 'Kirkland Signature', brand_specific: false, section: 'household', est_price: 19.99 },
    { keys: ['paper towel'], canonical: 'Paper Towels', brand: 'Kirkland Signature', brand_specific: false, section: 'household', est_price: 19.99 },
    { keys: ['napkin', 'tissue', 'kleenex'], canonical: 'Napkins & Tissues', brand: null, brand_specific: false, section: 'household', est_price: 16.99 },
    { keys: ['paper plate', 'paper cup', 'solo cup', 'paper bowl'], canonical: 'Paper Plates & Cups', brand: null, brand_specific: false, section: 'household', est_price: 16.99 },
    { keys: ['laundry detergent', 'laundry', 'tide', 'tide pod', 'detergent'], canonical: 'Laundry Detergent', brand: null, brand_specific: false, section: 'household', est_price: 21.99 },
    { keys: ['dryer sheet', 'fabric softener', 'oxiclean', 'bleach'], canonical: 'Laundry Care & Bleach', brand: null, brand_specific: false, section: 'household', est_price: 13.99 },
    { keys: ['trash bag', 'garbage bag'], canonical: 'Trash Bags', brand: 'Kirkland Signature', brand_specific: false, section: 'household', est_price: 18.99 },
    { keys: ['ziploc', 'sandwich bag', 'freezer bag', 'storage bag'], canonical: 'Food Storage Bags', brand: 'Ziploc', brand_specific: true, section: 'household', est_price: 15.99 },
    { keys: ['aluminum foil', 'tin foil', 'tinfoil', 'foil', 'plastic wrap', 'saran wrap', 'parchment paper'], canonical: 'Foil, Wrap & Parchment', brand: 'Kirkland Signature', brand_specific: false, section: 'household', est_price: 15.99 },
    { keys: ['dish soap', 'dawn', 'cascade', 'dishwasher pod', 'dishwasher detergent', 'dish detergent'], canonical: 'Dish Soap & Pods', brand: 'Cascade', brand_specific: true, section: 'household', est_price: 16.99 },
    { keys: ['lysol', 'clorox', 'clorox wipe', 'lysol wipe', 'windex', 'sponge', 'swiffer', 'cleaner'], canonical: 'Cleaning Supplies', brand: null, brand_specific: false, section: 'household', est_price: 15.99 },
    { keys: ['water filter', 'brita'], canonical: 'Water Filters', brand: 'Brita', brand_specific: true, section: 'household', est_price: 29.99 },

    // --- PHARMACY, HEALTH & OTHER ---
    { keys: ['diaper'], canonical: 'Diapers', brand: 'Kirkland Signature', brand_specific: false, section: 'pharmacy_other', est_price: 44.99 },
    { keys: ['baby wipe', 'flushable wipe'], canonical: 'Wipes', brand: 'Kirkland Signature', brand_specific: false, section: 'pharmacy_other', est_price: 21.99 },
    { keys: ['vitamin', 'advil', 'ibuprofen', 'tylenol', 'allergy', 'zyrtec', 'claritin', 'fish oil'], canonical: 'Vitamins & OTC', brand: null, brand_specific: false, section: 'pharmacy_other', est_price: 16.99 },
    { keys: ['shampoo', 'conditioner', 'body wash', 'toothpaste', 'floss', 'mouthwash', 'toothbrush'], canonical: 'Bath & Oral Care', brand: null, brand_specific: false, section: 'pharmacy_other', est_price: 14.99 },
    { keys: ['bar soap', 'soap bar', 'hand soap', 'soap', 'hand sanitizer'], canonical: 'Hand & Bar Soap', brand: null, brand_specific: false, section: 'pharmacy_other', est_price: 14.99 },
    { keys: ['deodorant', 'sunscreen', 'lotion', 'body butter', 'razor'], canonical: 'Personal Care', brand: null, brand_specific: false, section: 'pharmacy_other', est_price: 16.99 },
    { keys: ['dog food', 'cat food', 'dog treat', 'cat litter', 'litter'], canonical: 'Pet Food & Litter', brand: null, brand_specific: false, section: 'pharmacy_other', est_price: 34.99 },
    { keys: ['battery', 'aa battery', 'aaa battery'], canonical: 'Batteries', brand: 'Kirkland Signature', brand_specific: false, section: 'pharmacy_other', est_price: 16.99 },
    { keys: ['motor oil', 'wiper blade', 'tire'], canonical: 'Auto Care', brand: null, brand_specific: false, section: 'pharmacy_other', est_price: 29.99 },
    { keys: ['tv', 'cable', 'charger', 'airpod', 'laptop', 'shirt', 'sock', 'book', 'jacket', 'seasonal', 'patio', 'toy', 'lightbulb'], canonical: 'General Warehouse', brand: null, brand_specific: false, section: 'pharmacy_other', est_price: 24.99 }
  ];

  function resolveStaples(staplesArg) {
    if (Array.isArray(staplesArg) && staplesArg.length > 0) return staplesArg;
    if (CS.Layout && Array.isArray(CS.Layout.COSTCO_STAPLES) && CS.Layout.COSTCO_STAPLES.length > 0) {
      return CS.Layout.COSTCO_STAPLES;
    }
    return FALLBACK_STAPLES;
  }

  // ---------------------------------------------------------------------------
  // 3. NORMALIZATION, SINGULARIZATION & FUZZY MATCHING
  // ---------------------------------------------------------------------------

  const SINGULAR_PROTECTED = new Set([
    'hummus', 'asparagus', 'couscous', 'citrus', 'oats', 'fries', 'molasses',
    'celsius', 'cheez', 'chomps', 'lays', 'its', 'lens', 'series', 'species',
    'swiss', 'bass', 'grass', 'glass', 'moss', 'floss', 'ross', 'gas', 'raos'
  ]);

  const SINGULAR_IE_WORDS = new Set([
    'cookies', 'veggies', 'brownies', 'smoothies', 'cuties', 'torties', 'foodies'
  ]);

  function normalizeKey(str) {
    return String(str || '')
      .toLowerCase()
      .replace(/\([^)]*\)/g, ' ')
      .replace(/&/g, ' and ')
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
    if (w === 'leaves') return 'leaf';
    if (w === 'halves') return 'half';
    if (/(?:sh|ch|x|z|ss)es$/.test(w) && w.length > 4) return w.slice(0, -2);
    if (w.endsWith('ss') || w.endsWith('us') || w.endsWith('is')) return w;
    if (w.endsWith('s')) return w.slice(0, -1);
    return w;
  }

  function singularizeKey(norm) {
    const clean = String(norm || '').trim();
    if (!clean) return '';
    return clean.split(/\s+/).map(singularizeWord).join(' ');
  }

  function hasTokenSubsequence(haystack, needle) {
    if (needle.length === 0 || needle.length > haystack.length) return false;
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

  // Bounded Damerau-Levenshtein (transpositions like bagle/bagel = 1 edit)
  function editDistance(a, b, maxDist) {
    const la = a.length;
    const lb = b.length;
    if (Math.abs(la - lb) > maxDist) return maxDist + 1;
    if (a === b) return 0;

    const dp = Array.from({ length: la + 1 }, () => new Array(lb + 1).fill(0));
    for (let i = 0; i <= la; i++) dp[i][0] = i;
    for (let j = 0; j <= lb; j++) dp[0][j] = j;

    for (let i = 1; i <= la; i++) {
      let rowMin = maxDist + 1;
      for (let j = 1; j <= lb; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        let val = Math.min(
          dp[i - 1][j] + 1,
          dp[i][j - 1] + 1,
          dp[i - 1][j - 1] + cost
        );
        if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
          val = Math.min(val, dp[i - 2][j - 2] + 1);
        }
        dp[i][j] = val;
        if (val < rowMin) rowMin = val;
      }
      if (rowMin > maxDist) return maxDist + 1;
    }
    return dp[la][lb];
  }

  function tokenFuzzyDist(inputTok, keyTok) {
    if (inputTok === keyTok) return 0;
    const minLen = Math.min(inputTok.length, keyTok.length);
    const maxLen = Math.max(inputTok.length, keyTok.length);
    if (minLen < 4 || maxLen < 5) return Infinity;
    const maxDist = maxLen >= 7 ? 2 : 1;
    if (maxDist === 1 && inputTok[0] !== keyTok[0]) {
      if (!(inputTok[0] === keyTok[1] && inputTok[1] === keyTok[0])) return Infinity;
    }
    const d = editDistance(inputTok, keyTok, maxDist);
    return d <= maxDist ? d : Infinity;
  }

  // Compiled staple cache (WeakMap keyed by staples array reference)
  const compiledStaplesCache = new WeakMap();

  function getCompiledStaples(staplesArr) {
    const arr = resolveStaples(staplesArr);
    const cached = compiledStaplesCache.get(arr);
    if (cached) return cached;

    const compiled = arr.map(function (rawEntry, idx) {
      const section = toValidSection(rawEntry.section || rawEntry.zone);
      const estPrice = rawEntry.est_price !== undefined
        ? rawEntry.est_price
        : (rawEntry.costco !== undefined ? rawEntry.costco : null);
      const entry = {
        keys: Array.isArray(rawEntry.keys) ? rawEntry.keys : [],
        canonical: rawEntry.canonical || rawEntry.display_name || '',
        brand: rawEntry.brand || null,
        brand_specific: Boolean(rawEntry.brand_specific),
        section: section,
        est_price: typeof estPrice === 'number' && Number.isFinite(estPrice) ? estPrice : null,
        pack_note: rawEntry.pack_note || rawEntry.cTag || ''
      };

      const rawKeys = entry.keys.slice();
      if (entry.canonical) rawKeys.push(entry.canonical);

      const seenSing = new Set();
      const compiledKeys = [];
      for (let i = 0; i < rawKeys.length; i++) {
        const norm = normalizeKey(rawKeys[i]);
        const sing = singularizeKey(norm);
        if (!sing || seenSing.has(sing)) continue;
        seenSing.add(sing);
        const tokens = sing.split(' ').filter(Boolean);
        if (tokens.length > 0) {
          compiledKeys.push({ rawKey: rawKeys[i], sing: sing, tokens: tokens });
        }
      }
      return { entry: entry, idx: idx, compiledKeys: compiledKeys };
    });

    compiledStaplesCache.set(arr, compiled);
    return compiled;
  }

  function applySectionModifierOverride(tokens, best) {
    const tokenSet = new Set(tokens);
    const lastTok = tokens[tokens.length - 1];
    const hasBest = Boolean(best);
    const bestTokensLen = hasBest ? best.kTokensLen : 0;

    // 1. Rotisserie always goes to meat_deli
    if (tokenSet.has('rotisserie')) {
      if (!hasBest || best.entry.section !== 'meat_deli') {
        return {
          entry: { canonical: 'Rotisserie Chicken', section: 'meat_deli', est_price: 4.99, brand_specific: false },
          matchedVia: 'exact',
          kTokensLen: Math.max(bestTokensLen, 1)
        };
      }
    }

    // 2. Frozen override (except "freezer bag")
    if (tokenSet.has('frozen') && !tokenSet.has('bag')) {
      if (!hasBest || best.entry.section !== 'frozen') {
        return {
          entry: { canonical: 'Frozen Item', section: 'frozen', est_price: hasBest ? best.entry.est_price : 12.99, brand_specific: false },
          matchedVia: 'exact',
          kTokensLen: Math.max(bestTokensLen, 1)
        };
      }
    }

    // 3. Pantry suffix overrides when only a single-word non-pantry ingredient matched
    if (!hasBest || (bestTokensLen === 1 && best.entry.section !== 'pantry')) {
      if (lastTok === 'broth' || lastTok === 'stock' || lastTok === 'soup') {
        return { entry: { canonical: 'Broth & Soup', section: 'pantry', est_price: 11.99, brand_specific: false }, matchedVia: 'exact', kTokensLen: 1 };
      }
      if (lastTok === 'sauce' || lastTok === 'dressing' || lastTok === 'paste') {
        return { entry: { canonical: 'Sauce & Condiments', section: 'pantry', est_price: 8.99, brand_specific: false }, matchedVia: 'exact', kTokensLen: 1 };
      }
      if (lastTok === 'vinegar') {
        return { entry: { canonical: 'Vinegar', section: 'pantry', est_price: 7.99, brand_specific: false }, matchedVia: 'exact', kTokensLen: 1 };
      }
      if (lastTok === 'oil' && !tokenSet.has('motor') && !tokenSet.has('baby') && !tokenSet.has('fish')) {
        return { entry: { canonical: 'Cooking Oil', section: 'pantry', est_price: 12.99, brand_specific: false }, matchedVia: 'exact', kTokensLen: 1 };
      }
      if (lastTok === 'powder' || lastTok === 'seasoning') {
        return { entry: { canonical: 'Spices & Seasonings', section: 'pantry', est_price: 6.99, brand_specific: false }, matchedVia: 'exact', kTokensLen: 1 };
      }
    }

    // 4. Juice override (unless matched specifically like "orange juice" -> open_fridge)
    if (lastTok === 'juice' && (!hasBest || bestTokensLen === 1)) {
      return { entry: { canonical: 'Juice', section: 'snacks_beverages', est_price: 11.99, brand_specific: false }, matchedVia: 'exact', kTokensLen: 1 };
    }

    return hasBest ? { entry: best.entry, matchedVia: 'exact', kTokensLen: best.kTokensLen } : null;
  }

  function lookupStaples(name, staplesArg) {
    const cleaned = cleanTypoAndShorthand(name);
    const norm = normalizeKey(cleaned);
    if (!norm) return null;
    const sing = singularizeKey(norm);
    const tokens = sing.split(' ').filter(Boolean);
    if (!tokens.length) return null;

    const compiled = getCompiledStaples(staplesArg);

    // Pass 1: Exact word-boundary subsequence match, longest/most-specific wins
    let bestExact = null;
    for (let i = 0; i < compiled.length; i++) {
      const item = compiled[i];
      for (let j = 0; j < item.compiledKeys.length; j++) {
        const k = item.compiledKeys[j];
        if (hasTokenSubsequence(tokens, k.tokens)) {
          const isFullMatch = k.sing === sing ? 1 : 0;
          const score = isFullMatch * 10000 + k.tokens.length * 1000 + k.sing.length * 10;
          if (!bestExact || score > bestExact.score) {
            bestExact = {
              entry: item.entry,
              score: score,
              kTokensLen: k.tokens.length,
              isFullMatch: Boolean(isFullMatch)
            };
          }
        }
      }
    }

    if (bestExact && bestExact.isFullMatch) {
      return applySectionModifierOverride(tokens, bestExact);
    }

    // Pass 2: Bounded Damerau-Levenshtein fuzzy fallback
    const minFuzzyTokens = bestExact ? bestExact.kTokensLen + 1 : 1;
    let bestFuzzy = null;
    if (tokens.length >= minFuzzyTokens) {
      for (let i = 0; i < compiled.length; i++) {
        const item = compiled[i];
        for (let j = 0; j < item.compiledKeys.length; j++) {
          const k = item.compiledKeys[j];
          if (k.tokens.length < minFuzzyTokens || k.tokens.length > tokens.length) continue;

          const limit = tokens.length - k.tokens.length;
          for (let start = 0; start <= limit; start++) {
            let totalDist = 0;
            let valid = true;
            for (let t = 0; t < k.tokens.length; t++) {
              const d = tokenFuzzyDist(tokens[start + t], k.tokens[t]);
              if (d === Infinity) {
                valid = false;
                break;
              }
              totalDist += d;
            }
            if (valid && totalDist > 0 && totalDist <= 2) {
              const score = k.tokens.length * 1000 + k.sing.length * 10 - totalDist * 250;
              if (!bestFuzzy || score > bestFuzzy.score) {
                bestFuzzy = { entry: item.entry, score: score, dist: totalDist, kTokensLen: k.tokens.length };
              }
            }
          }
        }
      }
    }

    if (bestFuzzy) {
      return { entry: bestFuzzy.entry, matchedVia: 'fuzzy', kTokensLen: bestFuzzy.kTokensLen };
    }

    return applySectionModifierOverride(tokens, bestExact);
  }

  // ---------------------------------------------------------------------------
  // 4. COSTCO ABBREVIATION EXPANDER & TYPO/SHORTHAND CLEANER
  // ---------------------------------------------------------------------------

  const TITLE_SMALL_WORDS = new Set(['of', 'and', 'in', 'for', 'with', 'to', 'on', 'the', 'or', 'at', 'by', 'a', 'an']);
  const BRAND_PROPER_CASE = {
    "grillo's": "Grillo's",
    "rao's": "Rao's",
    'reddi-wip': 'Reddi-wip',
    'k-cups': 'K-Cups',
    'k-cup': 'K-Cup',
    'oikos': 'Oikos',
    'chobani': 'Chobani',
    'kerrygold': 'Kerrygold',
    'fairlife': 'Fairlife',
    'poppi': 'Poppi',
    'olipop': 'Olipop',
    'ziploc': 'Ziploc',
    'kleenex': 'Kleenex',
    'oxiclean': 'OxiClean',
    'cheez-it': 'Cheez-It',
    'rxbar': 'RXBAR',
    'bodyarmor': 'BodyArmor',
    'babybel': 'Babybel',
    'gogurt': 'Go-Gurt',
    'a2': 'A2',
    'bbq': 'BBQ',
    'otc': 'OTC'
  };

  function smartTitleCase(str) {
    const words = String(str || '').trim().split(/\s+/).filter(Boolean);
    return words.map(function (w, idx) {
      const lower = w.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(BRAND_PROPER_CASE, lower)) {
        return BRAND_PROPER_CASE[lower];
      }
      if (idx > 0 && TITLE_SMALL_WORDS.has(lower)) {
        return lower;
      }
      // Preserve units like 12oz / 2lb / 24pk
      if (/^\d+(?:oz|lb|lbs|kg|g|ml|l|ct|pk|gal|qt|pt)$/i.test(w)) {
        return lower;
      }
      // Handle hyphenated words like "Half-Gal" or "Sugar-Free"
      if (w.includes('-') && !BRAND_PROPER_CASE[lower]) {
        return w.split('-').map(function (part) {
          if (!part) return part;
          return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase();
        }).join('-');
      }
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    }).join(' ');
  }

  function expandCostcoShorthand(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';

    // Normalize slashes used as spacing (except fractions like 1/2)
    s = s.replace(/(?<!\d)\/(?!\d)/g, ' ');

    // Multi-word Costco thermal receipt shorthands FIRST (order matters!)
    s = s
      .replace(/\bhvy\s+whp(?:p?ing)?\s*(?:crm|cream)?\b/gi, 'Heavy Whipping Cream')
      .replace(/\bhvy\s+whip(?:p?ing)?\s*(?:crm|cream)?\b/gi, 'Heavy Whipping Cream')
      .replace(/\bhvy\s+crm\b/gi, 'Heavy Whipping Cream')
      .replace(/\bwhp\s+crm\b/gi, 'Whipped Cream')
      .replace(/\bwhip\s+crm\b/gi, 'Whipped Cream')
      .replace(/\b(?:hlf|half)\s*(?:&|n|and)\s*(?:hlf|half)\b/gi, 'Half & Half')
      .replace(/\bchoc(?:olate)?\s+(?:mlk|milk)\b/gi, 'Chocolate Milk')
      .replace(/\bppr\s+twls?\b/gi, 'Paper Towels')
      .replace(/\bppr\s+plts?\b/gi, 'Paper Plates')
      .replace(/\bbath\s+tiss?(?:ue)?\b/gi, 'Toilet Paper')
      .replace(/\btrsh\s+bgs?\b/gi, 'Trash Bags')
      .replace(/\b(?:pnut|pn)\s+(?:btr|bttr|butter)\b/gi, 'Peanut Butter')
      .replace(/\bcrm\s+chz\b/gi, 'Cream Cheese')
      .replace(/\bsr\s+crm\b/gi, 'Sour Cream')
      .replace(/\bstrg?\s+chz\b/gi, 'String Cheese')
      .replace(/\bgrk\s+(?:yog|ygrt|yogurt)\b/gi, 'Greek Yogurt')
      .replace(/\bswt\s+pots?\b/gi, 'Sweet Potatoes')
      .replace(/\b(?:rotiss|rotis)\s+(?:chkn|chick|chk|chx|chicken)\b/gi, 'Rotisserie Chicken')
      .replace(/\b(?:grnd|grd)\s+beef\b/gi, 'Ground Beef')
      .replace(/\b(?:grnd|grd)\s+(?:trky|turk|turkey)\b/gi, 'Ground Turkey')
      .replace(/\b(?:chick|chkn|chk)\s+brst\b/gi, 'Chicken Breast')
      .replace(/\b(?:chick|chkn|chk)\s+thghs?\b/gi, 'Chicken Thighs')
      .replace(/\b(?:chick|chkn|chk)\s+tndrs?\b/gi, 'Chicken Tenders')
      .replace(/\b(?:chick|chkn|chk)\s+nuggs?\b/gi, 'Chicken Nuggets')
      .replace(/\b(?:chick|chkn|chk)\s+sld\b/gi, 'Chicken Salad')
      .replace(/\bdsh\s+(?:sp|soap)\b/gi, 'Dish Soap')
      .replace(/\blndry\s+det(?:rg|ergent)?\b/gi, 'Laundry Detergent')
      .replace(/\bfrzn\s+frt\b/gi, 'Frozen Fruit')
      .replace(/\bfrzn\s+veg(?:gies?)?\b/gi, 'Frozen Veggies')
      .replace(/\braw\s+torts?\b/gi, 'Raw Tortillas')
      .replace(/\bgrillos\s+(?:pkls?|pckls?|pickles?)\b/gi, "Grillo's Pickles")
      .replace(/\braos\s+(?:mrnra|marinara)\b/gi, "Rao's Marinara");

    // Single-token Costco receipt abbreviations
    s = s
      .replace(/\bks\b/gi, 'Kirkland Signature')
      .replace(/\borg\b/gi, 'Organic')
      .replace(/\b(?:chkn|chick|chk|chx)\b/gi, 'Chicken')
      .replace(/\bbrst\b/gi, 'Breast')
      .replace(/\bthghs?\b/gi, 'Thighs')
      .replace(/\b(?:grnd|grd)\b/gi, 'Ground')
      .replace(/\b(?:btr|bttr)\b/gi, 'Butter')
      .replace(/\btorts?\b/gi, 'Tortillas')
      .replace(/\bhumm?s?\b/gi, function (m) { return /^hum/i.test(m) && m.length >= 4 ? 'Hummus' : m; })
      .replace(/\b(?:pkls?|pckls?)\b/gi, 'Pickles')
      .replace(/\braspb(?:err(?:y|ies)?)?\b/gi, 'Raspberries')
      .replace(/\b(?:strwb|strawb|strwbry)\b/gi, 'Strawberries')
      .replace(/\b(?:blueb|bluebry)\b/gi, 'Blueberries')
      .replace(/\b(?:blckb|blackb)\b/gi, 'Blackberries')
      .replace(/\brotiss?(?!\s+chicken)\b/gi, 'Rotisserie Chicken')
      .replace(/\bpt\b/gi, 'Paper Towels')
      .replace(/\btp\b/gi, 'Toilet Paper')
      .replace(/\bevoo\b/gi, 'Extra Virgin Olive Oil')
      .replace(/\bmozz\b/gi, 'Mozzarella')
      .replace(/\bparm\b/gi, 'Parmesan')
      .replace(/\bchz\b/gi, 'Cheese')
      .replace(/\bmlk\b/gi, 'Milk')
      .replace(/\bchoc\b/gi, 'Chocolate')
      .replace(/\bbgls\b/gi, 'Bagels')
      .replace(/\bbgl\b/gi, 'Bagel')
      .replace(/\bavocs?\b/gi, 'Avocados')
      .replace(/\b(?:yog|ygrt)\b/gi, 'Yogurt')
      .replace(/\bguac\b/gi, 'Guacamole')
      .replace(/\bsld\b/gi, 'Salad')
      .replace(/\bspnch\b/gi, 'Spinach')
      .replace(/\bbroc\b/gi, 'Broccoli')
      .replace(/\bmush(?:rms?)?\b/gi, 'Mushrooms')
      .replace(/\bcrsnts?\b/gi, 'Croissants')
      .replace(/\bcroiss\b/gi, 'Croissants')
      .replace(/\bfrzn?\b/gi, 'Frozen')
      .replace(/\bbnls\b/gi, 'Boneless')
      .replace(/\bsknls\b/gi, 'Skinless')
      .replace(/\bshrd\b/gi, 'Shredded')
      .replace(/\bslcd\b/gi, 'Sliced')
      .replace(/\bunsltd\b/gi, 'Unsalted')
      .replace(/\bsltd\b/gi, 'Salted')
      .replace(/\bwhl\b/gi, 'Whole')
      .replace(/\btrky\b/gi, 'Turkey')
      .replace(/\bstrt\b/gi, 'Street')
      .replace(/\bgrillos\b/gi, "Grillo's")
      .replace(/\braos\b/gi, "Rao's")
      .replace(/\bk-?cups?\b/gi, 'K-Cups')
      .replace(/\boj\b/gi, 'Orange Juice')
      .replace(/\bpb\b/gi, 'Peanut Butter')
      .replace(/\bhwc\b/gi, 'Heavy Whipping Cream');

    s = s.replace(/\s+/g, ' ').trim();
    return smartTitleCase(s);
  }

  function cleanTypoAndShorthand(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';

    // Multi-word shorthands & common phrasing first
    s = s
      .replace(/\bchoc(?:olate)?\s+milk\b/gi, 'Chocolate milk')
      .replace(/\brotis(?:s|s?erie|s?ery)?\s+(?:chkn|chx|chickn|chiken|chicken)\b/gi, 'Rotisserie chicken')
      .replace(/\bheavy\s+whip(?:p?ing|p?ed)?\s+cream\b/gi, 'Heavy whipping cream')
      .replace(/\bhvy\s+whp(?:p?ing)?\s*(?:crm|cream)?\b/gi, 'Heavy whipping cream')
      .replace(/\bhvy\s+crm\b/gi, 'Heavy whipping cream')
      .replace(/\bwhip(?:p?ed)?\s+cream\b/gi, 'Whipped cream')
      .replace(/\bwhp\s+crm\b/gi, 'Whipped cream')
      .replace(/\b(?:grnd|g)\s+beef\b/gi, 'Ground beef')
      .replace(/\bpnut\s+butter\b/gi, 'Peanut butter')
      .replace(/\bhalf\s*(?:&|n|and)\s*half\b/gi, 'Half and half')
      .replace(/\btolet\s+paper\b/gi, 'Toilet paper')
      .replace(/\bmac\s*&\s*cheese\b/gi, 'Mac and cheese')
      .replace(/\bsweetpotatoe?s?\b/gi, 'Sweet potatoes')
      .replace(/\bpotpie\b/gi, 'Pot pie')
      .replace(/\bppr\s+twls?\b/gi, 'Paper towels')
      .replace(/\bbath\s+tiss?(?:ue)?\b/gi, 'Toilet paper');

    // Single-token shorthands (strict word boundaries)
    s = s
      .replace(/\bpb\b/gi, 'Peanut butter')
      .replace(/\boj\b/gi, 'Orange juice')
      .replace(/\bevoo\b/gi, 'Extra virgin olive oil')
      .replace(/\bavocs\b/gi, 'Avocados')
      .replace(/\bavoc\b/gi, 'Avocado')
      .replace(/\btp\b/gi, 'Toilet paper')
      .replace(/\bpt\b/gi, 'Paper towels')
      .replace(/\bhwc\b/gi, 'Heavy whipping cream')
      .replace(/\bh\s*&\s*h\b/gi, 'Half and half')
      .replace(/\b(?:chkn|chx|chickn|chiken)\b/gi, 'Chicken')
      .replace(/\b(?:rotiss|rotiserie|rotisery|rotissery)\b/gi, 'Rotisserie')
      .replace(/\bchoc\b/gi, 'Chocolate')
      .replace(/\bguac\b/gi, 'Guacamole')
      .replace(/\b(?:mozz|mozzerella)\b/gi, 'Mozzarella')
      .replace(/\b(?:parm|parmasan)\b/gi, 'Parmesan')
      .replace(/\bk-?cups?\b/gi, 'K-Cups');

    // Common typos
    s = s
      .replace(/\b(?:rasberries|raspberies|rasberies)\b/gi, 'Raspberries')
      .replace(/\bstrawberies\b/gi, 'Strawberries')
      .replace(/\bblueberies\b/gi, 'Blueberries')
      .replace(/\bblackberies\b/gi, 'Blackberries')
      .replace(/\bbannanas\b/gi, 'Bananas')
      .replace(/\bbannana\b/gi, 'Banana')
      .replace(/\b(?:yogert|yoghurt|yogart)\b/gi, 'Yogurt')
      .replace(/\bbagles\b/gi, 'Bagels')
      .replace(/\bbagle\b/gi, 'Bagel')
      .replace(/\bavacados\b/gi, 'Avocados')
      .replace(/\bavacado\b/gi, 'Avocado')
      .replace(/\b(?:brocoli|brocolli)\b/gi, 'Broccoli')
      .replace(/\bhumus\b/gi, 'Hummus')
      .replace(/\bsalman\b/gi, 'Salmon')
      .replace(/\bcroisants\b/gi, 'Croissants')
      .replace(/\bcroisant\b/gi, 'Croissant')
      .replace(/\btortilas\b/gi, 'Tortillas')
      .replace(/\btortila\b/gi, 'Tortilla')
      .replace(/\bpotatos\b/gi, 'Potatoes')
      .replace(/\btomatos\b/gi, 'Tomatoes')
      .replace(/\bdetegent\b/gi, 'Detergent');

    return s.replace(/\s+/g, ' ').trim();
  }

  // ---------------------------------------------------------------------------
  // 5. BARCODE & VARIABLE-WEIGHT NORMALIZATION
  // ---------------------------------------------------------------------------

  /**
   * Strips non-digits, detects variable-weight UPC-A/EAN starting with `2`
   * (10-13 digits starting with `2`, or 13-digit EAN-13 `02...` wrapping UPC-A `2...`)
   * -> persistent prefix `vw:2XXXXX`; else returns standard `bc:<digits>`.
   */
  function normalizeBarcode(code) {
    const digits = String(code || '').replace(/\D/g, '');
    if (digits.length < 4) return null;

    // 13-digit EAN-13 wrapping a 12-digit UPC-A variable-weight barcode (02XXXXX...)
    if (digits.length === 13 && digits.startsWith('02')) {
      return 'vw:' + digits.slice(1, 7);
    }

    // 10-13 digit variable-weight code starting with '2' (embedded price/weight in trailing digits)
    if (digits.length >= 10 && digits.length <= 13 && digits[0] === '2') {
      return 'vw:' + digits.slice(0, 6);
    }

    return 'bc:' + digits;
  }

  /**
   * Normalizes variable-weight barcodes/item numbers AND strips trailing weight,
   * unit-price, and price/tax-code patterns from receipt item text.
   */
  function normalizeVariableWeight(rawCode, rawText) {
    const codeDigits = String(rawCode || '').replace(/\D/g, '');
    let text = String(rawText || '').trim();
    let isVariableWeight = false;
    let skuKey = null;
    let normalizedCode = null;
    let extractedWeight = null;
    let extractedUnitPrice = null;

    // 1. Check code for variable-weight format (10-13 digits starting with 2, or 13 digits starting with 02)
    if (codeDigits.length === 13 && codeDigits.startsWith('02')) {
      isVariableWeight = true;
      skuKey = 'vw:' + codeDigits.slice(1, 7);
      normalizedCode = skuKey;
    } else if (codeDigits.length >= 10 && codeDigits.length <= 13 && codeDigits[0] === '2') {
      isVariableWeight = true;
      skuKey = 'vw:' + codeDigits.slice(0, 6);
      normalizedCode = skuKey;
    } else if (codeDigits.length > 0) {
      skuKey = codeDigits;
      normalizedCode = codeDigits.length >= 8 ? 'bc:' + codeDigits : codeDigits;
    }

    // 2. Strip unit-price expressions: "@ 4.99/LB", "@ $4.99 / LB", "$4.99/LB", "4.99/KG"
    const unitPriceRe = /(?:@\s*\$?\s*(\d+(?:\.\d{1,2})?)\s*\/\s*(?:lb|lbs|kg|oz|ea|each)\b|\$\s*(\d+(?:\.\d{1,2})?)\s*\/\s*(?:lb|lbs|kg|oz)\b|\b(\d+\.\d{2})\s*\/\s*(?:lb|lbs|kg)\b)/gi;
    text = text.replace(unitPriceRe, function (match, p1, p2, p3) {
      isVariableWeight = true;
      const val = Number(p1 || p2 || p3);
      if (Number.isFinite(val)) extractedUnitPrice = val;
      return ' ';
    });

    // 3. Strip weight expressions: "2.48 LB", "4.32#", "1.85 KG", "WT 2.48 LB"
    const weightRe = /\b(?:net\s*wt\.?|wt\.?)?\s*(\d+(?:\.\d+)?)\s*(?:lbs?\.?|kg\.?|#)(?=\s|$|[^\w])/gi;
    text = text.replace(weightRe, function (match, w) {
      isVariableWeight = true;
      if (!extractedWeight) extractedWeight = match.trim();
      return ' ';
    });
    // Also catch "#" attached directly to a decimal/number like "4.32#"
    text = text.replace(/\b(\d+(?:\.\d+)?)#/g, function (match) {
      isVariableWeight = true;
      if (!extractedWeight) extractedWeight = match.trim();
      return ' ';
    });

    // 4. Strip trailing price & tax flags: "24.87 N", "13.99 E", "6.99 A", "$24.87", "24.87-"
    text = text.replace(/(?:\s+\$?\d{1,4}\.\d{2}\s*(?:[-A-Za-z*])?\s*)+$/, '').trim();
    // Clean any leftover dangling "@" or "/" or punctuation at end
    text = text.replace(/[@/\\]+$/, '').replace(/\s+/g, ' ').trim();

    return {
      isVariableWeight: isVariableWeight,
      sku_key: skuKey,
      normalized_code: normalizedCode,
      raw_code: codeDigits,
      clean_text: text,
      extracted_weight: extractedWeight,
      extracted_unit_price: extractedUnitPrice
    };
  }

  function lookupBarcode(code, skuCatalog) {
    const rawBarcode = String(code || '').replace(/\D/g, '');
    const normalizedKey = normalizeBarcode(code);
    const isVW = Boolean(normalizedKey && normalizedKey.startsWith('vw:'));

    if (!normalizedKey) {
      return {
        found: false,
        sku: null,
        normalized_key: null,
        raw_barcode: rawBarcode,
        is_variable_weight: false
      };
    }

    const catalog = Array.isArray(skuCatalog) ? skuCatalog : [];
    const strippedInput = rawBarcode.replace(/^0+/, '');

    for (let i = 0; i < catalog.length; i++) {
      const sku = catalog[i];
      if (!sku) continue;

      if (sku.sku_key === normalizedKey || sku.sku_key === rawBarcode) {
        return {
          found: true,
          sku: sku,
          normalized_key: normalizedKey,
          raw_barcode: rawBarcode,
          is_variable_weight: isVW
        };
      }

      if (sku.barcode) {
        const skuRaw = String(sku.barcode).replace(/\D/g, '');
        const skuNorm = normalizeBarcode(sku.barcode);
        if (skuNorm === normalizedKey || (skuRaw && skuRaw === rawBarcode)) {
          return {
            found: true,
            sku: sku,
            normalized_key: normalizedKey,
            raw_barcode: rawBarcode,
            is_variable_weight: isVW
          };
        }
        // UPC-A / EAN-13 leading-zero equivalence for standard non-VW barcodes
        if (!isVW && skuRaw.length >= 8 && rawBarcode.length >= 8) {
          if (skuRaw.replace(/^0+/, '') === strippedInput) {
            return {
              found: true,
              sku: sku,
              normalized_key: normalizedKey,
              raw_barcode: rawBarcode,
              is_variable_weight: false
            };
          }
        }
      }
    }

    return {
      found: false,
      sku: null,
      normalized_key: normalizedKey,
      raw_barcode: rawBarcode,
      is_variable_weight: isVW
    };
  }

  // ---------------------------------------------------------------------------
  // 6. COSTCO THERMAL RECEIPT PARSER & LEARN-ONCE MATCHER
  // ---------------------------------------------------------------------------

  function formatLocalToday(now) {
    const d = now instanceof Date ? now : new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function isValidYmd(y, m, d) {
    if (y < 2000 || y > 2099 || m < 1 || m > 12 || d < 1 || d > 31) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && (dt.getUTCMonth() + 1) === m && dt.getUTCDate() === d;
  }

  function extractReceiptDate(rawText, now) {
    const text = String(rawText || '');

    // 1. ISO YYYY-MM-DD
    const isoRe = /\b(20\d{2})[-/](\d{1,2})[-/](\d{1,2})\b/g;
    let m;
    while ((m = isoRe.exec(text)) !== null) {
      const y = parseInt(m[1], 10);
      const mo = parseInt(m[2], 10);
      const d = parseInt(m[3], 10);
      if (isValidYmd(y, mo, d)) {
        return y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
      }
    }

    // 2. US MM/DD/YYYY or MM/DD/YY (or dashes)
    const usRe = /\b(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})\b/g;
    while ((m = usRe.exec(text)) !== null) {
      const mo = parseInt(m[1], 10);
      const d = parseInt(m[2], 10);
      let y = parseInt(m[3], 10);
      if (m[3].length === 2) y = 2000 + y;
      if (isValidYmd(y, mo, d)) {
        return y + '-' + String(mo).padStart(2, '0') + '-' + String(d).padStart(2, '0');
      }
    }

    return formatLocalToday(now);
  }

  const RECEIPT_NOISE_PATTERNS = [
    /\bcostco\b/i,
    /\bwholesale\b/i,
    /\bsouthlake\b/i,
    /\bmember(?:ship)?\b/i,
    /\bexecutive\s+member/i,
    /\bsub\s*total\b/i,
    /\b(?:sales\s+)?tax\b/i,
    /\btotal\b/i,
    /\bvisa\b/i,
    /\bmastercard\b/i,
    /\bamex\b/i,
    /\bdiscover\b/i,
    /\bdebit\b/i,
    /\bcredit\s+card\b/i,
    /\bchange\b/i,
    /\bitems\s+sold\b/i,
    /\bnumber\s+of\s+items\b/i,
    /\binstant\s+savings\b/i,
    /\bcoupon\b/i,
    /\btpd\s*\//i,
    /\/\s*tpd\b/i,
    /\*{3,}/,
    /={4,}/,
    /-{4,}/,
    /_{4,}/,
    /\bauth(?:orization)?\b/i,
    /\bapprov(?:al|ed)\b/i,
    /\bverified\b/i,
    /\bthank\s+you\b/i,
    /\bcustomer\s+copy\b/i,
    /\bmerchant\s+copy\b/i,
    /\bcardholder\b/i,
    /\bchip\s+read\b/i,
    /\bcontactless\b/i,
    /\baid:\s*/i,
    /\bseq\s*#?\s*\d/i,
    /\bref\s*#?\s*\d/i,
    /\btran\s*#?\s*\d/i,
    /\bwhse\b/i,
    /\bwarehouse\s*#?\d/i,
    /\bcashier\b/i,
    /\bbottom\s+of\s+basket\b/i,
    /\bbob\s+count\b/i
  ];

  function isReceiptNoiseLine(rawLine) {
    const line = String(rawLine || '').trim();
    if (!line) return true;

    // Negative discount lines: "-4.00", "4.00-", "-4.00 A", "4.00- E"
    if (/(?:^|\s)-\s*\$?\d+(?:\.\d{2})?(?:\s+[A-Za-z*])?\s*$/.test(line)) return true;
    if (/\$?\d+\.\d{2}\s*-(?:\s+[A-Za-z*])?\s*$/.test(line)) return true;

    // Costco TPD / coupon cross-reference lines like "0000368412 / 1294851  2.00-"
    if (/^\d{4,12}\s*\/\s*\d{4,12}\b/.test(line)) return true;

    // Phone numbers: (817) 749-2800 or 817-749-2800
    if (/\(?\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}/.test(line)) return true;

    // Street address lines: "2601 E STATE HWY 114", "123 MAIN ST", "SOUTHLAKE, TX 76092"
    if (/\b[A-Z]{2}\s+\d{5}(?:-\d{4})?\b/.test(line)) return true;
    if (/^\d{2,5}\s+(?:[NSEW]\.?\s+)?[A-Z0-9\s]+\b(?:HWY|HIGHWAY|BLVD|AVE|AVENUE|ST|STREET|RD|ROAD|DR|DRIVE|PKWY|PARKWAY|LN|LANE|CT|COURT|CIR|WAY)\b/i.test(line)) {
      return true;
    }

    // Pure date / timestamp lines: "03/15/2026 14:32:18"
    if (/^(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}[/-]\d{1,2}[/-]\d{1,2})(?:\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?)?$/i.test(line)) {
      return true;
    }

    // Pure weight / unit-price continuation lines with no item name (e.g. "2.48 LB @ 10.03/LB")
    if (/^(?:net\s*wt\.?|wt\.?)?\s*\d+(?:\.\d+)?\s*(?:lbs?\.?|kg\.?|#)\s*(?:@\s*\$?\d+(?:\.\d+)?\s*\/\s*(?:lb|lbs|kg))?$/i.test(line)) {
      return true;
    }

    // Check keyword noise list
    for (let i = 0; i < RECEIPT_NOISE_PATTERNS.length; i++) {
      if (RECEIPT_NOISE_PATTERNS[i].test(line)) return true;
    }

    // Reject lines that have no letters at all
    if (!/[a-zA-Z]{2,}/.test(line)) return true;

    return false;
  }

  const KNOWN_SPECIFIC_BRANDS = [
    "grillo's", "rao's", 'kerrygold', 'fairlife', 'poppi', 'olipop', 'chobani',
    'just bare', 'topo chico', 'la croix', 'spindrift', 'waterloo', 'reddi-wip',
    'philadelphia', 'chosen foods', 'cascade', 'dawn', 'tide', 'ziploc', 'brita',
    'premier protein', 'liquid iv', 'celsius', 'aidells', 'chomps', 'white claw',
    'modelo', 'kleenex', 'clorox', 'lysol', 'cool whip', 'oreo', 'goldfish', 'cheez-it'
  ];

  function hasKnownSpecificBrand(text) {
    const lower = String(text || '').toLowerCase();
    for (let i = 0; i < KNOWN_SPECIFIC_BRANDS.length; i++) {
      if (lower.includes(KNOWN_SPECIFIC_BRANDS[i])) return true;
    }
    return false;
  }

  function makeNameFallbackSkuKey(cleanName) {
    const norm = singularizeKey(normalizeKey(cleanName));
    if (!norm) return null;
    return 'name:' + norm.replace(/\s+/g, '_').slice(0, 64);
  }

  function parseReceiptLine(rawLine) {
    if (isReceiptNoiseLine(rawLine)) return null;

    let work = String(rawLine || '').trim();
    let taxFlag = null;

    // 1. Optional leading Costco tax/status prefix: "E 1142843 ...", "* 1142843 ...", "A 1294851 ..."
    const leadFlagMatch = work.match(/^([EAFN*])\s+(?=\d{4,13}\b)/i);
    if (leadFlagMatch) {
      taxFlag = leadFlagMatch[1].toUpperCase();
      work = work.slice(leadFlagMatch[0].length).trim();
    }

    // 2. Extract trailing price & optional tax code ("13.99", "6.99 A", "24.87 N", "$13.99")
    let price = null;
    const priceMatch = work.match(/\s+\$?(\d{1,4}\.\d{2})(?:\s+([A-Za-z*]))?\s*$/);
    if (priceMatch) {
      const p = Number(priceMatch[1]);
      if (Number.isFinite(p) && p >= 0 && p < 10000) {
        price = Number(p.toFixed(2));
        if (priceMatch[2] && !taxFlag) taxFlag = priceMatch[2].toUpperCase();
        work = work.slice(0, priceMatch.index).trim();
      }
    }

    // 3. Extract leading Costco item number / variable-weight barcode (4-13 digits)
    let rawCode = '';
    const codeMatch = work.match(/^(\d{4,13})\s+(.+)$/);
    if (codeMatch) {
      rawCode = codeMatch[1];
      work = codeMatch[2].trim();
    }

    if (!work || !/[a-zA-Z]{2,}/.test(work)) return null;

    const rawName = work;

    // 4. Variable-weight normalization (barcode prefix + strip weights/unit prices)
    const vw = normalizeVariableWeight(rawCode, work);
    const cleanedRawName = vw.clean_text || work;
    if (!cleanedRawName || !/[a-zA-Z]{2,}/.test(cleanedRawName)) return null;

    // 5. Expand Costco thermal receipt abbreviations
    const cleanName = expandCostcoShorthand(cleanedRawName);
    if (!cleanName) return null;

    // 6. Persistent sku_key
    let skuKey = vw.sku_key;
    if (!skuKey) {
      skuKey = makeNameFallbackSkuKey(cleanName);
    }

    // Barcode field: store raw digits if barcode-length (8-13 digits)
    const barcode = rawCode.length >= 8 ? rawCode : null;

    return {
      sku_key: skuKey,
      barcode: barcode,
      raw_code: rawCode || null,
      raw_name: rawName,
      clean_name: cleanName,
      display_name: cleanName,
      price: price,
      tax_flag: taxFlag,
      is_variable_weight: vw.isVariableWeight,
      extracted_weight: vw.extracted_weight,
      qty: 1
    };
  }

  /**
   * Cross-references parsed receipt entries against `skuCatalog` and splits into:
   *  - `matched`: already in `skuCatalog` -> routes automatically with zero prompts
   *  - `needsLearn`: NOT in `skuCatalog` -> pre-filled with Southlake staple suggestion
   */
  function matchAgainstCatalog(parsedEntries, skuCatalog, staplesArg) {
    const entries = Array.isArray(parsedEntries) ? parsedEntries : [];
    const catalog = Array.isArray(skuCatalog) ? skuCatalog : [];
    const staples = resolveStaples(staplesArg);

    const bySkuKey = new Map();
    const byNormName = new Map();

    for (let i = 0; i < catalog.length; i++) {
      const sku = catalog[i];
      if (!sku) continue;
      if (sku.sku_key) {
        bySkuKey.set(String(sku.sku_key), sku);
      }
      if (sku.display_name) {
        const nk = singularizeKey(normalizeKey(sku.display_name));
        if (nk && !byNormName.has(nk)) {
          byNormName.set(nk, sku);
        }
      }
    }

    const matched = [];
    const needsLearn = [];

    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry) continue;

      let foundSku = null;
      let matchReason = null;

      // Priority 1: Exact sku_key match (includes vw:2XXXXX persistent prefix!)
      if (entry.sku_key && bySkuKey.has(String(entry.sku_key))) {
        foundSku = bySkuKey.get(String(entry.sku_key));
        matchReason = 'sku_key';
      }

      // Priority 2: Barcode match (normalized VW or standard barcode)
      if (!foundSku && (entry.barcode || entry.raw_code)) {
        const bcRes = lookupBarcode(entry.barcode || entry.raw_code, catalog);
        if (bcRes.found && bcRes.sku) {
          foundSku = bcRes.sku;
          matchReason = 'barcode';
        }
      }

      // Priority 3: Normalized + singularized display_name match
      if (!foundSku) {
        const nameKey = singularizeKey(normalizeKey(entry.clean_name || entry.display_name || entry.raw_name));
        if (nameKey && byNormName.has(nameKey)) {
          foundSku = byNormName.get(nameKey);
          matchReason = 'display_name';
        }
      }

      if (foundSku) {
        matched.push({
          sku_key: foundSku.sku_key,
          barcode: entry.barcode || foundSku.barcode || null,
          raw_name: entry.raw_name || '',
          clean_name: entry.clean_name || foundSku.display_name,
          display_name: foundSku.display_name,
          section: toValidSection(foundSku.section),
          price: entry.price !== null && entry.price !== undefined
            ? entry.price
            : (foundSku.last_price !== undefined ? foundSku.last_price : null),
          brand_specific: Boolean(foundSku.brand_specific),
          is_variable_weight: Boolean(entry.is_variable_weight),
          qty: entry.qty || 1,
          matched: true,
          match_reason: matchReason,
          sku: foundSku
        });
      } else {
        const displayName = entry.clean_name || entry.display_name || expandCostcoShorthand(entry.raw_name);
        const stapleHit = lookupStaples(displayName, staples);
        const aiSectionHint = entry.section_hint && VALID_SECTIONS.indexOf(entry.section_hint) !== -1
          ? entry.section_hint
          : null;
        const suggestedSection = stapleHit
          ? toValidSection(stapleHit.entry.section)
          : (aiSectionHint || 'pantry');
        const confidence = stapleHit
          ? (stapleHit.matchedVia === 'exact' ? 'high' : 'medium')
          : (aiSectionHint ? 'medium' : 'low');
        const brandSpecific = Boolean(
          (stapleHit && stapleHit.entry.brand_specific) ||
          hasKnownSpecificBrand(displayName)
        );
        const estPrice = entry.price !== null && entry.price !== undefined
          ? entry.price
          : (stapleHit && stapleHit.entry.est_price !== null ? stapleHit.entry.est_price : null);

        needsLearn.push({
          sku_key: entry.sku_key || makeNameFallbackSkuKey(displayName),
          barcode: entry.barcode || null,
          raw_name: entry.raw_name || '',
          display_name: displayName,
          suggested_section: suggestedSection,
          price: estPrice,
          brand_specific: brandSpecific,
          confidence: confidence,
          is_variable_weight: Boolean(entry.is_variable_weight),
          qty: entry.qty || 1,
          matched: false
        });
      }
    }

    return { matched: matched, needsLearn: needsLearn };
  }

  /**
   * Re-stitches multi-line split iOS Live Text receipt columns:
   * e.g., standalone code line "E 1142843" + name line "KS ORG BUTTER" + price line "13.99 A"
   * into a single parseable receipt line before running `parseReceiptLine`.
   */
  function stitchSplitReceiptLines(rawLines) {
    const out = [];
    const codeOnlyRe = /^(?:[EA*]\s+)?(\d{4,13})$/i;
    const priceOnlyRe = /^\$?\d{1,4}\.\d{2}(?:\s*[A-Za-z*-])?$/;
    const hasPriceRe = /\$?\d{1,4}\.\d{2}(?:\s*[A-Za-z*-])?\s*$/;

    let pendingCode = null;
    for (let i = 0; i < rawLines.length; i++) {
      const line = String(rawLines[i] || '').trim();
      if (!line) continue;

      // Standalone item number line (common in iOS Photos Live Text)
      if (codeOnlyRe.test(line)) {
        pendingCode = line;
        continue;
      }

      // Standalone price line following an item name without price
      if (priceOnlyRe.test(line)) {
        if (out.length > 0 && !hasPriceRe.test(out[out.length - 1])) {
          out[out.length - 1] = out[out.length - 1] + ' ' + line;
        }
        pendingCode = null;
        continue;
      }

      if (pendingCode) {
        // Attach pending code if this line has letters and doesn't already start with a code
        if (/[a-zA-Z]{2,}/.test(line) && !/^(?:[EA*]\s+)?\d{4,13}\b/.test(line) && !isReceiptNoiseLine(line)) {
          out.push(pendingCode + ' ' + line);
          pendingCode = null;
          continue;
        }
        pendingCode = null;
      }

      out.push(line);
    }
    return out;
  }

  /**
   * Parses raw Costco thermal receipt text, extracts receipt date, filters noise,
   * re-stitches split iOS Live Text columns, normalizes variable-weight barcodes/weights,
   * expands Costco shorthand, and splits into `matched` (catalog hit) and `needsLearn`.
   */
  function parseCostcoReceipt(rawText, skuCatalog, staplesArg, opts) {
    const now = opts && opts.now ? opts.now : undefined;
    const purchaseDate = extractReceiptDate(rawText, now);
    const lines = stitchSplitReceiptLines(String(rawText || '').split(/\r?\n/));

    const entries = [];
    const indexBySkuKey = new Map();
    let ignoredLines = 0;

    for (let i = 0; i < lines.length; i++) {
      const rawLine = lines[i];
      if (!String(rawLine || '').trim()) continue;

      const parsed = parseReceiptLine(rawLine);
      if (!parsed) {
        ignoredLines++;
        continue;
      }

      // Collapse identical sku_key purchased twice on the same receipt
      if (parsed.sku_key && indexBySkuKey.has(parsed.sku_key)) {
        const existing = entries[indexBySkuKey.get(parsed.sku_key)];
        existing.qty = Math.min(99, (existing.qty || 1) + 1);
        if (parsed.price !== null && existing.price === null) {
          existing.price = parsed.price;
        }
      } else {
        if (parsed.sku_key) {
          indexBySkuKey.set(parsed.sku_key, entries.length);
        }
        entries.push(parsed);
      }
    }

    const split = matchAgainstCatalog(entries, skuCatalog, staplesArg);

    return {
      purchase_date: purchaseDate,
      entries: entries,
      matched: split.matched,
      needsLearn: split.needsLearn,
      ignoredLines: ignoredLines,
      totalParsed: entries.length
    };
  }

  /**
   * Bridges structured JSON from /api/receipt-ocr (Gemini 2.5 Flash Vision)
   * through Variable-Weight Normalization and the Learn-Once SKU Cache.
   */
  function matchStructuredReceipt(ocrData, skuCatalog, staplesArg, opts) {
    const now = opts && opts.now ? opts.now : undefined;
    const data = ocrData && typeof ocrData === 'object' ? ocrData : {};
    const purchaseDate = (typeof data.purchase_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(data.purchase_date))
      ? data.purchase_date
      : formatLocalToday(now);

    const rawItems = Array.isArray(data.items) ? data.items : [];
    const entries = [];
    const indexBySkuKey = new Map();

    for (let i = 0; i < rawItems.length; i++) {
      const it = rawItems[i];
      if (!it || typeof it !== 'object') continue;
      const rawName = String(it.raw_name || it.display_name || '').trim();
      const rawDisplay = String(it.display_name || '').trim();
      if (!rawDisplay && !rawName) continue;

      const rawCode = String(it.item_number || '').replace(/\D/g, '');
      const vw = normalizeVariableWeight(rawCode, rawDisplay || rawName);
      const isVW = Boolean(it.is_variable_weight || vw.isVariableWeight);
      const cleanName = rawDisplay || expandCostcoShorthand(vw.clean_text || rawName);
      if (!cleanName) continue;

      let skuKey = vw.sku_key || makeNameFallbackSkuKey(cleanName);
      if (isVW && rawCode && !skuKey.startsWith('vw:')) {
        skuKey = rawCode.length >= 10 && rawCode[0] === '2'
          ? 'vw:' + rawCode.slice(0, 6)
          : rawCode;
      }

      const price = it.price !== null && it.price !== undefined && !isNaN(Number(it.price)) && Number(it.price) >= 0
        ? Number(Number(it.price).toFixed(2))
        : null;
      const qty = Math.max(1, Math.min(99, parseInt(it.quantity, 10) || 1));
      const sectionHint = VALID_SECTIONS.indexOf(it.section_hint) !== -1 ? it.section_hint : null;

      if (skuKey && indexBySkuKey.has(skuKey)) {
        const existing = entries[indexBySkuKey.get(skuKey)];
        existing.qty = Math.min(99, (existing.qty || 1) + qty);
        if (price !== null && existing.price === null) existing.price = price;
      } else {
        const entry = {
          sku_key: skuKey,
          barcode: rawCode.length >= 8 ? rawCode : null,
          raw_code: rawCode,
          raw_name: rawName || cleanName,
          clean_name: cleanName,
          price: price,
          qty: qty,
          is_variable_weight: isVW,
          section_hint: sectionHint
        };
        if (skuKey) indexBySkuKey.set(skuKey, entries.length);
        entries.push(entry);
      }
    }

    const split = matchAgainstCatalog(entries, skuCatalog, staplesArg);

    return {
      purchase_date: purchaseDate,
      warehouse: data.warehouse || null,
      entries: entries,
      matched: split.matched,
      needsLearn: split.needsLearn,
      ignoredLines: 0,
      totalParsed: entries.length
    };
  }

  // ---------------------------------------------------------------------------
  // 7. FREE-TEXT & MESSY NOTES LIST PARSER (All battle-tested rules preserved!)
  // ---------------------------------------------------------------------------

  const WORD_NUMS = {
    two: 2, three: 3, four: 4, five: 5, six: 6,
    seven: 7, eight: 8, nine: 9, ten: 10
  };

  // Words that denote pack-size / weight / measure (NEVER cart quantity!)
  const PACK_OR_MEASURE_RE = /^(?:pack|pk|pks|ct|count|oz|fl|lb|lbs|pound|pounds|kg|g|gram|grams|ml|l|liter|liters|gal|gallon|gallons|qt|quart|quarts|pt|pint|pints|doz|dozen|roll|rolls|pc|pcs|piece|pieces|slice|slices|sheet|sheets|in|inch|ft|foot|feet)\b/i;

  // Explicit container units that DO denote cart quantity
  const CART_CONTAINER_RE = /^(\d+)\s+(?:(bags?|boxes?|cases?|cans?|bottles?|cartons?|tubs?|jugs?|sleeves?|bunches?|loaves?|jars?|packs)\s+(?:of\s+)?)(.+)$/i;

  function parsePureQtyToken(str) {
    const s = String(str || '').trim();
    if (!s) return null;
    let m = s.match(/^(?:get\s+)?(?:[x×]\s*(\d+)|(\d+)\s*[x×]?)$/i);
    if (m) {
      const n = parseInt(m[1] || m[2], 10);
      if (n >= 1 && n <= 99) return n;
    }
    m = s.match(/^(\d+)\s+(?:bags?|packs?|boxes?|cases?|cans?|bottles?|cartons?|tubs?|jugs?|sleeves?|bunches?|loaves?|jars?)$/i);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n >= 1 && n <= 20) return n;
    }
    return null;
  }

  function stripPrefixes(rawLine) {
    let line = String(rawLine || '').trim();
    let checked = false;
    let changed = true;

    while (changed && line) {
      changed = false;

      // Checked checkboxes: [x], [X], ☑, ✓, ✔, ✅
      const checkedMatch = line.match(/^(?:\[\s*[xX✓✔]\s*\]|[☑✓✔✅])\s*/);
      if (checkedMatch) {
        checked = true;
        line = line.slice(checkedMatch[0].length).trim();
        changed = true;
        continue;
      }

      // Unchecked checkboxes: [ ], ☐, □
      const uncheckedMatch = line.match(/^(?:\[\s*\]|[☐□])\s*/);
      if (uncheckedMatch) {
        line = line.slice(uncheckedMatch[0].length).trim();
        changed = true;
        continue;
      }

      // Numbered list prefixes REQUIRE trailing whitespace so "2.5 lbs" is NEVER mangled!
      const numBulletMatch = line.match(/^\d+[.)\]]\s+/);
      if (numBulletMatch) {
        line = line.slice(numBulletMatch[0].length).trim();
        changed = true;
        continue;
      }

      // Bullets & list dashes (-, *, •, ○, ◦, ▪, ▫, ▸, –, —)
      const bulletMatch = line.match(/^(?:[-–—]\s+|[*•○◦▪▫▸▹►]\uFE0E?\s*)/);
      if (bulletMatch) {
        line = line.slice(bulletMatch[0].length).trim();
        changed = true;
        continue;
      }
    }

    return { line: line, checked: checked };
  }

  // Split commas ONLY outside parentheses AND before any dash/colon note separator
  function splitLineSmart(rawLine) {
    const str = String(rawLine || '');
    if (!str.includes(',')) return [str];

    const parts = [];
    let depth = 0;
    let inNote = false;
    let buf = '';

    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      if (ch === '(') {
        depth++;
        buf += ch;
        continue;
      }
      if (ch === ')') {
        if (depth > 0) depth--;
        buf += ch;
        continue;
      }
      if (depth === 0 && !inNote) {
        if (ch === ':' && i + 1 < str.length && /\s/.test(str[i + 1]) && buf.trim().length > 0) {
          inNote = true;
          buf += ch;
          continue;
        }
        if ((ch === '-' || ch === '–' || ch === '—') && i > 0 && /\s/.test(str[i - 1]) && buf.trim().length > 0) {
          if (!/^(?:[-*•○◦▪☐☑\d.)\]]|\[\s*[xX]?\s*\])+$/.test(buf.trim())) {
            inNote = true;
          }
          buf += ch;
          continue;
        }
      }

      if (ch === ',' && depth === 0 && !inNote) {
        if (buf.trim()) parts.push(buf.trim());
        buf = '';
        continue;
      }
      buf += ch;
    }

    if (buf.trim()) parts.push(buf.trim());
    return parts.length ? parts : [str];
  }

  /**
   * Matches a cleaned free-text phrase against household `skuCatalog`.
   * Checks exact normalized+singularized display_name first, then token subsequence
   * (with specificity length returned so more-specific staples like "peanut butter"
   * are never shadowed by single-word catalog items like "butter"!), then bounded fuzzy.
   */
  function lookupCatalogByName(cleanedName, skuCatalog) {
    const catalog = Array.isArray(skuCatalog) ? skuCatalog : [];
    if (!catalog.length) return null;

    const norm = normalizeKey(cleanedName);
    if (!norm) return null;
    const sing = singularizeKey(norm);
    const inputTokens = sing.split(' ').filter(Boolean);
    if (!inputTokens.length) return null;

    let bestExact = null;
    let bestFuzzy = null;

    for (let i = 0; i < catalog.length; i++) {
      const sku = catalog[i];
      if (!sku || !sku.display_name) continue;

      const skuNorm = normalizeKey(sku.display_name);
      const skuSing = singularizeKey(skuNorm);
      if (!skuSing) continue;
      const skuTokens = skuSing.split(' ').filter(Boolean);

      // 1. Exact full match
      if (skuSing === sing) {
        return {
          sku: sku,
          matchedVia: 'exact_full',
          isFullMatch: true,
          kTokensLen: skuTokens.length
        };
      }

      // 2. Exact token-subsequence match (catalog phrase inside input, or input inside brand-prefixed catalog name)
      if (hasTokenSubsequence(inputTokens, skuTokens)) {
        const score = skuTokens.length * 1000 + skuSing.length * 10 + (sku.brand_specific ? 50 : 0);
        if (!bestExact || score > bestExact.score) {
          bestExact = {
            sku: sku,
            matchedVia: 'exact_sub',
            isFullMatch: false,
            kTokensLen: skuTokens.length,
            score: score
          };
        }
      } else if (skuTokens.length > inputTokens.length && hasTokenSubsequence(skuTokens, inputTokens)) {
        // E.g. catalog has "Kirkland Signature Butter" or "Grillo's Pickles", user typed "butter" or "pickles"
        // Allow match only if input is at least 1 meaningful word and matches the tail or core of catalog name
        const strippedBrand = skuSing.replace(/^kirkland signature\s+/, '');
        if (strippedBrand === sing) {
          const score = 9500 + skuTokens.length * 100 + (sku.brand_specific ? 50 : 0);
          if (!bestExact || score > bestExact.score) {
            bestExact = {
              sku: sku,
              matchedVia: 'exact_brand_stripped',
              isFullMatch: true,
              kTokensLen: inputTokens.length,
              score: score
            };
          }
        }
      }
    }

    if (bestExact) return bestExact;

    // 3. Bounded fuzzy full-phrase match against catalog
    for (let i = 0; i < catalog.length; i++) {
      const sku = catalog[i];
      if (!sku || !sku.display_name) continue;
      const skuSing = singularizeKey(normalizeKey(sku.display_name));
      const skuTokens = skuSing.split(' ').filter(Boolean);
      if (skuTokens.length !== inputTokens.length) continue;

      let totalDist = 0;
      let valid = true;
      for (let t = 0; t < skuTokens.length; t++) {
        const d = tokenFuzzyDist(inputTokens[t], skuTokens[t]);
        if (d === Infinity) {
          valid = false;
          break;
        }
        totalDist += d;
      }
      if (valid && totalDist > 0 && totalDist <= 2) {
        const score = skuTokens.length * 1000 - totalDist * 250;
        if (!bestFuzzy || score > bestFuzzy.score) {
          bestFuzzy = {
            sku: sku,
            matchedVia: 'fuzzy',
            isFullMatch: true,
            kTokensLen: skuTokens.length,
            score: score
          };
        }
      }
    }

    return bestFuzzy;
  }

  let itemIdCounter = 0;
  function generateItemId(now) {
    itemIdCounter = (itemIdCounter + 1) % 100000;
    return 'item_' + now + '_' + itemIdCounter.toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  }

  function parseFreeTextLine(rawLine, skuCatalog, staplesArg, now) {
    const stripped = stripPrefixes(rawLine);
    let line = stripped.line;
    const isCheckedOff = stripped.checked;
    if (!line) return null;

    // Ignore header-only lines ending in ":" (e.g. "Grocery List:", "Costco:")
    if (/^[^:]+:\s*$/.test(line)) return null;

    let qty = 1;
    const notes = [];

    // 1. Global parenthetical extraction (including unclosed trailing paren)
    line = line.replace(/\(([^)]*)\)?/g, function (_, inner) {
      const trimmed = String(inner || '').trim();
      if (!trimmed) return ' ';
      const pq = parsePureQtyToken(trimmed);
      if (pq !== null) {
        qty = pq;
      } else {
        notes.push(trimmed);
      }
      return ' ';
    }).replace(/\s+/g, ' ').trim();

    if (!line) return null;

    // 2. Leading "2 - milk" shorthand before dash-note parsing
    const leadNumDash = line.match(/^(\d+)\s+[-–—]\s+(.+)$/);
    if (leadNumDash) {
      const n = parseInt(leadNumDash[1], 10);
      if (n >= 1 && n <= 20) {
        qty = n;
        line = leadNumDash[2].trim();
      }
    }

    // 3. Dash or colon note extraction (preserves hyphenated words like Coca-Cola, 2-pack)
    const noteSepMatch = line.match(/^(.+?)(?:\s+[-–—]\s*|\s*:\s+)(.+)$/);
    if (noteSepMatch) {
      const lhs = noteSepMatch[1].trim();
      const rhs = noteSepMatch[2].trim();
      if (lhs && rhs && !/^\d+$/.test(lhs)) {
        line = lhs;
        const pq = parsePureQtyToken(rhs);
        if (pq !== null) {
          qty = pq;
        } else {
          notes.push(rhs);
        }
      }
    }

    // Reject standalone quantity tokens with no item name
    if (parsePureQtyToken(line) !== null) return null;

    // 4. Trailing explicit multiplier: "milk x2", "milk 2x"
    const trailMult = line.match(/^(.+?)\s+(?:[x×]\s*(\d+)|(\d+)\s*[x×])$/i);
    if (trailMult) {
      const n = parseInt(trailMult[2] || trailMult[3], 10);
      if (n >= 1 && n <= 99 && trailMult[1].trim()) {
        qty = n;
        line = trailMult[1].trim();
      }
    }

    // 5. Leading explicit multiplier: "2x milk", "x2 milk"
    const leadMult = line.match(/^(?:[x×]\s*(\d+)|(\d+)\s*[x×])\s+(.+)$/i);
    if (leadMult) {
      const n = parseInt(leadMult[1] || leadMult[2], 10);
      if (n >= 1 && n <= 99 && leadMult[3].trim()) {
        qty = n;
        line = leadMult[3].trim();
      }
    }

    // 6. Leading word numbers: "two milk", "two bags of potatoes"
    const wordNumMatch = line.match(/^(two|three|four|five|six|seven|eight|nine|ten)\s+(?:(?:bags?|packs?|boxes?|cases?|cans?|bottles?|cartons?|tubs?|jugs?|sleeves?|bunches?|loaves?|jars?)\s+(?:of\s+)?)?(.+)$/i);
    if (wordNumMatch) {
      const wKey = wordNumMatch[1].toLowerCase();
      if (WORD_NUMS[wKey] && wordNumMatch[2].trim()) {
        qty = WORD_NUMS[wKey];
        line = wordNumMatch[2].trim();
      }
    }

    // 7. Leading container count: "2 bags potatoes", "2 cases water", "2 packs paper towels"
    const containerMatch = line.match(CART_CONTAINER_RE);
    if (containerMatch) {
      const n = parseInt(containerMatch[1], 10);
      const rest = containerMatch[3].trim();
      if (n >= 1 && n <= 20 && rest) {
        qty = n;
        line = rest;
      }
    } else {
      // 8. Leading bare integer: "2 milk", "3 avocados" — ONLY if NOT followed by pack-size/weight/measure!
      const bareNumMatch = line.match(/^(\d+)\s+(.+)$/);
      if (bareNumMatch) {
        const n = parseInt(bareNumMatch[1], 10);
        const rest = bareNumMatch[2].trim();
        if (n >= 1 && n <= 20 && rest && !PACK_OR_MEASURE_RE.test(rest) && !/^[%/\-]/.test(rest)) {
          qty = n;
          line = rest;
        }
      }
    }

    // Clean typos & shorthand
    line = cleanTypoAndShorthand(line);
    if (!line || parsePureQtyToken(line) !== null) return null;

    const note = notes.join('; ');
    const norm = normalizeKey(line);
    if (!norm) return null;

    // Check household skuCatalog FIRST, then built-in staples
    const catalogHit = lookupCatalogByName(line, skuCatalog);
    const stapleHit = lookupStaples(line, staplesArg);

    let useCatalog = false;
    if (catalogHit) {
      if (catalogHit.isFullMatch) {
        // Exact household learned name ALWAYS wins
        useCatalog = true;
      } else if (!stapleHit || catalogHit.kTokensLen >= stapleHit.kTokensLen) {
        // Subsequence catalog match wins unless a staple key is strictly more specific
        useCatalog = true;
      }
    }

    let skuKey = null;
    let displayName = line;
    let section = 'pantry';
    let estPrice = null;
    let source = 'unknown';
    let needsReview = true;

    if (useCatalog) {
      const sku = catalogHit.sku;
      skuKey = sku.sku_key || null;
      displayName = catalogHit.isFullMatch ? sku.display_name : line;
      section = toValidSection(sku.section);
      estPrice = sku.last_price !== null && sku.last_price !== undefined
        ? Number(sku.last_price)
        : (stapleHit && stapleHit.entry.est_price !== null ? stapleHit.entry.est_price : null);
      source = 'catalog';
      needsReview = false;
    } else if (stapleHit) {
      section = toValidSection(stapleHit.entry.section);
      estPrice = stapleHit.entry.est_price !== null && stapleHit.entry.est_price !== undefined
        ? Number(stapleHit.entry.est_price)
        : null;
      source = 'staple';
      needsReview = false;
    }

    return {
      item_id: generateItemId(now),
      sku_key: skuKey,
      display_name: displayName,
      note: note,
      qty: qty,
      section: section,
      list_category: 'ad_hoc',
      is_checked_off: isCheckedOff,
      est_price: estPrice,
      updatedAt: now,
      source: source,
      needs_review: needsReview
    };
  }

  function parseFreeTextList(rawText, skuCatalog, staplesArg, opts) {
    const now = opts && Number.isFinite(opts.now) ? opts.now : Date.now();
    const lines = String(rawText || '').split(/\r?\n/);
    const segments = [];

    for (let i = 0; i < lines.length; i++) {
      const split = splitLineSmart(lines[i]);
      for (let j = 0; j < split.length; j++) {
        segments.push(split[j]);
      }
    }

    const items = [];
    const indexByKey = new Map();
    let mergedCount = 0;

    for (let i = 0; i < segments.length; i++) {
      const parsed = parseFreeTextLine(segments[i], skuCatalog, staplesArg, now);
      if (!parsed) continue;

      const dedupeKey = parsed.sku_key
        ? 'sku:' + parsed.sku_key
        : 'name:' + singularizeKey(normalizeKey(parsed.display_name));

      if (dedupeKey && indexByKey.has(dedupeKey)) {
        const existing = items[indexByKey.get(dedupeKey)];
        existing.qty = Math.min(99, (Number(existing.qty) || 1) + (Number(parsed.qty) || 1));
        existing.is_checked_off = Boolean(existing.is_checked_off && parsed.is_checked_off);
        if (parsed.note) {
          if (!existing.note) {
            existing.note = parsed.note;
          } else if (!existing.note.toLowerCase().includes(parsed.note.toLowerCase())) {
            existing.note = existing.note + '; ' + parsed.note;
          }
        }
        mergedCount++;
      } else {
        if (dedupeKey) indexByKey.set(dedupeKey, items.length);
        items.push(parsed);
      }
    }

    return { items: items, mergedCount: mergedCount };
  }

  // ---------------------------------------------------------------------------
  // 8. EXPORTS ON window.ClubShopper.Ingestion
  // ---------------------------------------------------------------------------

  CS.Ingestion = {
    VALID_SECTIONS: VALID_SECTIONS,
    FALLBACK_STAPLES: FALLBACK_STAPLES,
    toValidSection: toValidSection,
    normalizeKey: normalizeKey,
    singularizeKey: singularizeKey,
    cleanTypoAndShorthand: cleanTypoAndShorthand,
    expandCostcoShorthand: expandCostcoShorthand,
    normalizeVariableWeight: normalizeVariableWeight,
    normalizeBarcode: normalizeBarcode,
    lookupBarcode: lookupBarcode,
    extractReceiptDate: extractReceiptDate,
    isReceiptNoiseLine: isReceiptNoiseLine,
    lookupStaples: lookupStaples,
    matchAgainstCatalog: matchAgainstCatalog,
    matchStructuredReceipt: matchStructuredReceipt,
    parseCostcoReceipt: parseCostcoReceipt,
    parseFreeTextLine: parseFreeTextLine,
    parseFreeTextList: parseFreeTextList
  };
})(typeof window !== 'undefined' ? window : globalThis);
