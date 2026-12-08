// =============================================================================
// Club Shopper — Smart Raw-List Parser, Fuzzy Typo Matcher & Staple Dictionary
// Exports onto window.ClubShopper (classic <script> module, zero build step)
// =============================================================================

(function (global) {
  'use strict';

  const CS = (global.ClubShopper = global.ClubShopper || {});

  // ---------------------------------------------------------------------------
  // 1. PRELOADED 15-ITEM SAMPLE LIST
  // ---------------------------------------------------------------------------
  const DEFAULT_RAW_LIST = [
    'Poppi drink',
    'Wine',
    'Raspberries',
    'Salad',
    'Potatoes',
    'Tomatoes',
    'Bagels (not the pretzel ones kids voted)',
    'Whipped cream (for hot chocolate)',
    'Heavy Whipping cream',
    'Butter',
    'Chocolate milk',
    'Ground beef',
    'Chicken',
    'Mini chocolate chip cookies (the small ones we always love)',
    'Cookie dough'
  ].join('\n');

  // ---------------------------------------------------------------------------
  // 2. RECURRING HOUSEHOLD STAPLE DICTIONARY (~112 ITEMS)
  //    Strict cold-zone separation:
  //      - open_fridge: aerosol whipped cream, cookie dough, butter, cheese,
  //        yogurt, dips/hummus/salsa, bacon, deli meats, sausages, tortillas,
  //        sour cream, refrigerated OJ, kombucha
  //      - dairy_cooler: milk, chocolate milk, eggs, egg whites, heavy whipping
  //        cream, whipping cream, half and half, coffee creamer, Fairlife,
  //        refrigerated almond/oat/lactaid milk
  // ---------------------------------------------------------------------------
  const ITEM_DICTIONARY = [
    // --- WALK-IN DAIRY COOLER ---
    { keys: ['heavy whipping cream', 'heavy cream', 'whipping cream'], canonical: 'Heavy Whipping Cream', costco: 8.79, sams: 8.48, cTag: '64 oz Carton', sTag: '64 oz Carton', zone: 'dairy_cooler' },
    { keys: ['half and half'], canonical: 'Half & Half', costco: 5.49, sams: 5.28, cTag: '64 oz Carton', sTag: '64 oz Carton', zone: 'dairy_cooler' },
    { keys: ['coffee creamer', 'creamer'], canonical: 'Coffee Creamer', costco: 6.99, sams: 6.48, cTag: '64 oz Bottle', sTag: '64 oz Bottle', zone: 'dairy_cooler' },
    { keys: ['chocolate milk', 'fairlife chocolate milk'], canonical: 'Chocolate Milk', costco: 6.49, sams: 5.98, cTag: '2-pk Half-Gal', sTag: '1 Gal Jug', sizeDiff: '2x 1/2 gal vs 1 gal', zone: 'dairy_cooler' },
    { keys: ['almond milk', 'oat milk', 'soy milk', 'lactaid'], canonical: 'Plant / Lactose-Free Milk', costco: 10.99, sams: 9.98, cTag: 'Kirkland / Silk 6-pk', sTag: 'Silk / Oatly Multi-pk', zone: 'dairy_cooler' },
    { keys: ['fairlife'], canonical: 'Fairlife Milk / Shakes', costco: 12.99, sams: 12.48, cTag: '3-pk / 12-pk', sTag: '3-pk / 12-pk', zone: 'dairy_cooler' },
    { keys: ['milk', 'whole milk', 'skim milk', '2 milk', '1 milk'], canonical: 'Milk', costco: 3.49, sams: 3.28, cTag: 'Kirkland 1 Gal', sTag: "Member's Mark 1 Gal", zone: 'dairy_cooler' },
    { keys: ['egg white', 'liquid egg'], canonical: 'Egg Whites', costco: 10.99, sams: 10.48, cTag: 'Kirkland 6-pk', sTag: "Member's Mark 6-pk", zone: 'dairy_cooler' },
    { keys: ['egg', 'pasture raised egg', 'organic egg'], canonical: 'Eggs', costco: 7.49, sams: 6.98, cTag: 'Kirkland 24-ct', sTag: "Member's Mark 24-ct", zone: 'dairy_cooler' },

    // --- OPEN REFRIGERATED CASES ---
    { keys: ['whipped cream', 'reddi wip', 'whip cream'], canonical: 'Whipped Cream (Aerosol)', costco: 9.99, sams: 8.98, cTag: '3-pk 13 oz Cans', sTag: '3-pk 13 oz Cans', zone: 'open_fridge' },
    { keys: ['cookie dough'], canonical: 'Cookie Dough', costco: 11.99, sams: 11.48, cTag: '5 lb Tub', sTag: '5 lb Tub', zone: 'open_fridge' },
    { keys: ['butter', 'salted butter', 'unsalted butter', 'kerrygold'], canonical: 'Butter', costco: 13.99, sams: 13.48, cTag: 'Kirkland 4 lb', sTag: "Member's Mark 4 lb", zone: 'open_fridge' },
    { keys: ['cream cheese'], canonical: 'Cream Cheese', costco: 10.49, sams: 9.98, cTag: 'Philadelphia 6-pk', sTag: 'Philadelphia 6-pk', zone: 'open_fridge' },
    { keys: ['cottage cheese'], canonical: 'Cottage Cheese', costco: 5.99, sams: 5.48, cTag: '3 lb Tub', sTag: '3 lb Tub', zone: 'open_fridge' },
    { keys: ['sour cream'], canonical: 'Sour Cream', costco: 4.99, sams: 4.78, cTag: '3 lb Tub', sTag: '3 lb Tub', zone: 'open_fridge' },
    { keys: ['string cheese', 'cheese stick', 'babybel'], canonical: 'String Cheese', costco: 11.99, sams: 10.98, cTag: '48–60 ct Pack', sTag: '48–60 ct Pack', zone: 'open_fridge' },
    { keys: ['cheese', 'cheddar', 'mozzarella', 'parmesan', 'colby jack', 'shredded cheese'], canonical: 'Cheese', costco: 10.49, sams: 9.98, cTag: 'Kirkland 2–5 lb', sTag: "Member's Mark 2–5 lb", zone: 'open_fridge' },
    { keys: ['greek yogurt', 'yogurt', 'gogurt'], canonical: 'Yogurt', costco: 11.49, sams: 10.48, cTag: 'Kirkland / Chobani', sTag: "Member's Mark / Chobani", zone: 'open_fridge' },
    { keys: ['hummus', 'guacamole', 'salsa', 'queso', 'dip', 'tzatziki'], canonical: 'Dips & Salsa', costco: 8.99, sams: 8.48, cTag: 'Club Tub / 2-pk', sTag: 'Club Tub / 2-pk', zone: 'open_fridge' },
    { keys: ['bacon', 'turkey bacon'], canonical: 'Bacon', costco: 15.99, sams: 16.48, cTag: 'Kirkland 4 lb', sTag: "Member's Mark 3 lb", sizeDiff: '4 lb vs 3 lb', zone: 'open_fridge' },
    { keys: ['deli turkey', 'deli meat', 'lunch meat', 'sliced turkey', 'sliced ham', 'deli ham', 'salami', 'pepperoni'], canonical: 'Deli Lunch Meat', costco: 12.99, sams: 11.98, cTag: 'Kirkland 2-pk', sTag: "Member's Mark 2-pk", zone: 'open_fridge' },
    { keys: ['hot dog', 'sausage', 'bratwurst', 'kielbasa', 'chicken sausage'], canonical: 'Hot Dogs & Sausage', costco: 13.49, sams: 12.98, cTag: 'Kirkland / Aidells', sTag: "Member's Mark / Ball Park", zone: 'open_fridge' },
    { keys: ['tortilla'], canonical: 'Tortillas', costco: 6.49, sams: 5.98, cTag: 'Raw / Flour 2-pk', sTag: 'Mission / MM 2-pk', zone: 'open_fridge' },
    { keys: ['orange juice'], canonical: 'Orange Juice', costco: 9.49, sams: 8.98, cTag: 'Kirkland 2-pk 59 oz', sTag: "Member's Mark 2-pk", zone: 'open_fridge' },
    { keys: ['kombucha'], canonical: 'Kombucha', costco: 15.99, sams: 14.98, cTag: '8-pk Bottles', sTag: '8-pk Bottles', zone: 'open_fridge' },

    // --- WALK-IN PRODUCE COOLER ---
    { keys: ['raspberry'], canonical: 'Raspberries', costco: 4.99, sams: 4.48, cTag: '12 oz Clamshell', sTag: '12 oz Clamshell', zone: 'produce_cooler' },
    { keys: ['strawberry'], canonical: 'Strawberries', costco: 5.99, sams: 5.48, cTag: '2 lb Clamshell', sTag: '2 lb Clamshell', zone: 'produce_cooler' },
    { keys: ['blueberry'], canonical: 'Blueberries', costco: 5.49, sams: 4.98, cTag: '18 oz Clamshell', sTag: '18 oz Clamshell', zone: 'produce_cooler' },
    { keys: ['blackberry'], canonical: 'Blackberries', costco: 4.99, sams: 4.48, cTag: '12 oz Clamshell', sTag: '12 oz Clamshell', zone: 'produce_cooler' },
    { keys: ['berry'], canonical: 'Fresh Berries', costco: 5.49, sams: 4.98, cTag: 'Club Clamshell', sTag: 'Club Clamshell', zone: 'produce_cooler' },
    { keys: ['salad', 'caesar salad', 'bagged salad', 'salad kit'], canonical: 'Salad Kits', costco: 7.99, sams: 6.98, cTag: '2-pk Salad Kit', sTag: '2-pk Salad Kit', zone: 'produce_cooler' },
    { keys: ['spinach', 'spring mix', 'lettuce', 'romaine', 'butter lettuce', 'iceberg lettuce', 'arugula', 'kale'], canonical: 'Leafy Greens', costco: 4.99, sams: 4.48, cTag: '16 oz Organic Tub', sTag: '16 oz Organic Tub', zone: 'produce_cooler' },
    { keys: ['broccoli', 'cauliflower', 'brussels sprout'], canonical: 'Broccoli / Cruciferous', costco: 5.99, sams: 5.48, cTag: '2–3 lb Bag', sTag: '2–3 lb Bag', zone: 'produce_cooler' },
    { keys: ['carrot', 'baby carrot', 'celery'], canonical: 'Carrots / Celery', costco: 4.99, sams: 4.48, cTag: '3–5 lb Bag', sTag: '3–5 lb Bag', zone: 'produce_cooler' },
    { keys: ['grape'], canonical: 'Grapes', costco: 6.99, sams: 6.48, cTag: '3 lb Clamshell', sTag: '3 lb Clamshell', zone: 'produce_cooler' },
    { keys: ['cucumber', 'mini cucumber'], canonical: 'Cucumbers', costco: 4.99, sams: 4.48, cTag: '3-pk / 2 lb Mini', sTag: '3-pk / 2 lb Mini', zone: 'produce_cooler' },
    { keys: ['bell pepper', 'mini pepper'], canonical: 'Bell Peppers', costco: 6.99, sams: 5.98, cTag: '6-ct Multi-Color', sTag: '6-ct Multi-Color', zone: 'produce_cooler' },
    { keys: ['mushroom'], canonical: 'Mushrooms', costco: 5.49, sams: 4.98, cTag: '24 oz Pack', sTag: '24 oz Pack', zone: 'produce_cooler' },
    { keys: ['green bean', 'asparagus', 'zucchini', 'cilantro'], canonical: 'Fresh Cold Veggies', costco: 5.99, sams: 5.48, cTag: '2 lb Bag', sTag: '2 lb Bag', zone: 'produce_cooler' },
    { keys: ['cherry'], canonical: 'Cherries', costco: 7.99, sams: 7.48, cTag: '2 lb Clamshell', sTag: '2 lb Clamshell', zone: 'produce_cooler' },

    // --- DRY PRODUCE ---
    { keys: ['sweet potato'], canonical: 'Sweet Potatoes', costco: 6.99, sams: 6.48, cTag: '5 lb Bag', sTag: '5 lb Bag', zone: 'dry_produce' },
    { keys: ['potato'], canonical: 'Potatoes', costco: 6.99, sams: 5.98, cTag: '10 lb Bag', sTag: '10 lb Bag', zone: 'dry_produce' },
    { keys: ['tomato', 'grape tomato', 'cherry tomato'], canonical: 'Tomatoes', costco: 5.99, sams: 5.48, cTag: '2 lb Grape / Vine', sTag: '2 lb Grape / Vine', zone: 'dry_produce' },
    { keys: ['avocado'], canonical: 'Avocados', costco: 6.99, sams: 5.98, cTag: '5–6 ct Bag', sTag: '5–6 ct Bag', zone: 'dry_produce' },
    { keys: ['banana'], canonical: 'Bananas', costco: 1.99, sams: 1.78, cTag: '3 lb Bunch', sTag: '3 lb Bunch', zone: 'dry_produce' },
    { keys: ['apple', 'honeycrisp', 'gala apple'], canonical: 'Apples', costco: 7.99, sams: 7.48, cTag: '5 lb Pouch', sTag: '5 lb Pouch', zone: 'dry_produce' },
    { keys: ['orange', 'mandarin', 'cutie', 'clementine', 'grapefruit'], canonical: 'Citrus', costco: 7.49, sams: 6.98, cTag: '5 lb Bag', sTag: '5 lb Bag', zone: 'dry_produce' },
    { keys: ['lemon', 'lime'], canonical: 'Lemons / Limes', costco: 5.99, sams: 5.48, cTag: '3–5 lb Bag', sTag: '3–5 lb Bag', zone: 'dry_produce' },
    { keys: ['onion', 'garlic', 'shallot'], canonical: 'Onions & Garlic', costco: 6.99, sams: 6.48, cTag: '10 lb / 2 lb Bag', sTag: '10 lb / 2 lb Bag', zone: 'dry_produce' },
    { keys: ['watermelon', 'cantaloupe', 'pineapple', 'mango', 'peach', 'pear', 'melon'], canonical: 'Whole Fruit & Melons', costco: 6.49, sams: 5.98, cTag: 'Club Pack / Each', sTag: 'Club Pack / Each', zone: 'dry_produce' },
    { keys: ['eggplant', 'butternut squash', 'squash', 'corn'], canonical: 'Fresh Dry Veggies', costco: 5.99, sams: 5.48, cTag: 'Club Pack', sTag: 'Club Pack', zone: 'dry_produce' },

    // --- BAKERY ---
    { keys: ['bagel'], canonical: 'Bagels', costco: 7.99, sams: 4.98, cTag: '2 Sleeves (12 ct)', sTag: '1 Sleeve (6 ct)', sizeDiff: '12 ct vs 6 ct', zone: 'bakery' },
    { keys: ['mini chocolate chip cookie', 'cookies we always love', 'mini cookie', 'bakery cookie', 'cookie'], canonical: 'Bakery Cookies', costco: 9.99, sams: 8.98, cTag: 'Kirkland 24–60 ct', sTag: "Member's Mark Tub", zone: 'bakery' },
    { keys: ['croissant', 'muffin', 'danish', 'cinnamon roll', 'donut', 'doughnut'], canonical: 'Bakery Pastries', costco: 6.99, sams: 6.48, cTag: '12-ct Clamshell', sTag: '12-ct Clamshell', zone: 'bakery' },
    { keys: ['cheesecake', 'cake', 'pie'], canonical: 'Bakery Desserts', costco: 16.99, sams: 15.98, cTag: 'Kirkland Bakery', sTag: "Member's Mark Bakery", zone: 'bakery' },
    { keys: ['bread', 'sourdough', 'brioche', 'hamburger bun', 'hot dog bun', 'dinner roll', 'bun', 'banana bread', 'garlic bread', 'cornbread'], canonical: 'Bread & Buns', costco: 6.99, sams: 6.48, cTag: '2-Loaf / Bakery', sTag: '2-Loaf / Bakery', zone: 'bakery' },

    // --- MEAT & SEAFOOD ---
    { keys: ['ground beef'], canonical: 'Ground Beef', costco: 28.00, sams: 29.90, cTag: '88/12 ~5.3 lb', sTag: '88/12 ~5.3 lb', zone: 'meat_seafood' },
    { keys: ['ground turkey'], canonical: 'Ground Turkey', costco: 19.99, sams: 18.98, cTag: 'Kirkland 4-pk (~6.8 lb)', sTag: "Member's Mark 4-pk", zone: 'meat_seafood' },
    { keys: ['chicken breast', 'chicken thigh', 'chicken wing', 'chicken tenderloin', 'chicken'], canonical: 'Fresh Chicken', costco: 17.94, sams: 17.28, cTag: 'Kirkland ~6 lb', sTag: "Member's Mark ~6 lb", zone: 'meat_seafood' },
    { keys: ['pork chop', 'pork tenderloin', 'pork loin', 'pork', 'bbq rib', 'rib'], canonical: 'Pork & Ribs', costco: 19.99, sams: 18.98, cTag: 'USDA Club Pack', sTag: 'USDA Club Pack', zone: 'meat_seafood' },
    { keys: ['steak', 'ribeye', 'brisket', 'beef roast', 'roast', 'beef'], canonical: 'Beef & Steaks', costco: 36.99, sams: 37.98, cTag: 'USDA Choice/Prime', sTag: 'USDA Choice', zone: 'meat_seafood' },
    { keys: ['salmon', 'smoked salmon', 'sockeye salmon'], canonical: 'Salmon', costco: 28.99, sams: 27.98, cTag: 'Fresh Fillet ~2.5 lb', sTag: 'Fresh Fillet ~2.5 lb', zone: 'meat_seafood' },
    { keys: ['shrimp', 'tilapia', 'cod', 'crab'], canonical: 'Seafood / Shrimp', costco: 19.99, sams: 18.98, cTag: '2 lb Club Pack', sTag: '2 lb Club Pack', zone: 'meat_seafood' },

    // --- ROTISSERIE & DELI ---
    { keys: ['rotisserie chicken', 'rotisserie'], canonical: 'Rotisserie Chicken', costco: 4.99, sams: 4.98, cTag: 'Kirkland 3 lb', sTag: "Member's Mark 3 lb", zone: 'rotisserie_deli' },
    { keys: ['chicken salad', 'potato salad', 'pasta salad', 'egg salad', 'tuna salad'], canonical: 'Deli Prepared Salads', costco: 11.99, sams: 10.98, cTag: 'Kirkland Deli Tub', sTag: "Member's Mark Deli", zone: 'rotisserie_deli' },
    { keys: ['deli meal', 'prepared meal', 'street taco', 'pot pie', 'stuffed pepper', 'deli mac'], canonical: 'Deli Prepared Meals', costco: 15.99, sams: 14.98, cTag: 'Heat & Eat Tray', sTag: 'Heat & Eat Tray', zone: 'rotisserie_deli' },

    // --- FREEZER AISLES ---
    { keys: ['ice cream', 'cookie dough ice cream', 'popsicle', 'gelato'], canonical: 'Ice Cream', costco: 13.99, sams: 12.98, cTag: 'Kirkland / Haagen-Dazs', sTag: "Member's Mark / Multi-pk", zone: 'freezers' },
    { keys: ['cool whip'], canonical: 'Cool Whip', costco: 7.49, sams: 6.98, cTag: '3-pk Frozen Tubs', sTag: '3-pk Frozen Tubs', zone: 'freezers' },
    { keys: ['chicken nugget', 'chicken tender', 'popcorn chicken', 'orange chicken', 'nugget'], canonical: 'Frozen Chicken / Nuggets', costco: 16.99, sams: 15.98, cTag: 'Kirkland / Just Bare 4 lb', sTag: "Member's Mark 4 lb", zone: 'freezers' },
    { keys: ['frozen pizza', 'pizza', 'bagel bite'], canonical: 'Frozen Pizza', costco: 14.99, sams: 13.98, cTag: 'Kirkland 4-pk', sTag: "Member's Mark / DiGiorno", zone: 'freezers' },
    { keys: ['frozen strawberry', 'frozen blueberry', 'frozen raspberry', 'frozen berry', 'frozen fruit', 'frozen mango'], canonical: 'Frozen Fruit & Berries', costco: 12.49, sams: 11.48, cTag: 'Kirkland 3–4 lb', sTag: "Member's Mark 3–4 lb", zone: 'freezers' },
    { keys: ['frozen veggie', 'frozen vegetable', 'frozen broccoli', 'frozen pea', 'frozen corn', 'edamame'], canonical: 'Frozen Veggies', costco: 9.99, sams: 8.98, cTag: 'Kirkland 4–5 lb', sTag: "Member's Mark 4–5 lb", zone: 'freezers' },
    { keys: ['waffle', 'french toast', 'pancake', 'hash brown', 'french fry', 'fries'], canonical: 'Frozen Breakfast & Fries', costco: 11.99, sams: 10.98, cTag: 'Club Box / Bag', sTag: 'Club Box / Bag', zone: 'freezers' },
    { keys: ['dumpling', 'potsticker', 'egg roll', 'taquito', 'burrito', 'meatball', 'salmon patty', 'frozen'], canonical: 'Frozen Entrees', costco: 14.99, sams: 13.98, cTag: 'Club Freezer Pack', sTag: 'Club Freezer Pack', zone: 'freezers' },
    { keys: ['bag of ice', 'ice'], canonical: 'Bagged Ice', costco: 2.99, sams: 2.98, cTag: '20 lb Bag', sTag: '20 lb Bag', zone: 'freezers' },

    // --- BEVERAGES & WATER ---
    { keys: ['bottled water', 'kirkland water', 'drinking water', 'water'], canonical: 'Bottled Water', costco: 3.99, sams: 3.98, cTag: 'Kirkland 40-pk', sTag: "Member's Mark 40-pk", zone: 'beverages_water' },
    { keys: ['sparkling water', 'la croix', 'topo chico', 'seltzer water', 'spindrift', 'waterloo'], canonical: 'Sparkling Water', costco: 10.99, sams: 9.98, cTag: '24–35 pk Case', sTag: '24–35 pk Case', zone: 'beverages_water' },
    { keys: ['poppi'], canonical: 'Poppi Prebiotic Soda', costco: 19.99, sams: 19.98, cTag: '15-pk Variety', sTag: '15-pk Variety', zone: 'beverages_water' },
    { keys: ['olipop'], canonical: 'Olipop Soda', costco: 18.99, sams: 18.48, cTag: '12-pk Variety', sTag: '12-pk Variety', zone: 'beverages_water' },
    { keys: ['soda', 'coke', 'coca cola', 'pepsi', 'sprite', 'dr pepper', 'root beer', 'ginger beer', 'ginger ale'], canonical: 'Soda Case', costco: 16.99, sams: 16.48, cTag: '35-pk Cans', sTag: '36-pk Cans', sizeDiff: '35 vs 36 cans', zone: 'beverages_water' },
    { keys: ['gatorade', 'powerade', 'bodyarmor', 'electrolyte', 'liquid iv'], canonical: 'Sports Drinks & Electrolytes', costco: 18.99, sams: 17.98, cTag: '28-pk Case', sTag: '28-pk Case', zone: 'beverages_water' },
    { keys: ['celsius', 'energy drink', 'red bull', 'monster', 'alani'], canonical: 'Energy Drinks', costco: 23.99, sams: 22.98, cTag: '18-pk Case', sTag: '18-pk Case', zone: 'beverages_water' },
    { keys: ['protein shake', 'premier protein', 'muscle milk'], canonical: 'Protein Shakes', costco: 29.99, sams: 28.98, cTag: '18-pk Case', sTag: '15-pk Case', sizeDiff: '18 vs 15 shakes', zone: 'beverages_water' },
    { keys: ['apple juice', 'grape juice', 'cranberry juice', 'juice', 'lemonade', 'iced tea', 'coconut water', 'sparkling cider'], canonical: 'Juices & Ready Drinks', costco: 11.99, sams: 10.98, cTag: 'Multi-Pack Case', sTag: 'Multi-Pack Case', zone: 'beverages_water' },

    // --- WINE & BEER ---
    { keys: ['wine', 'cabernet', 'pinot', 'chardonnay', 'prosecco', 'sauvignon', 'rosé', 'rose'], canonical: 'Wine', costco: 13.99, sams: 13.48, cTag: 'Kirkland / Mid-Tier', sTag: "Member's Mark / Mid", zone: 'wine_beer' },
    { keys: ['beer', 'seltzer', 'white claw', 'truly', 'michelob', 'modelo'], canonical: 'Beer & Hard Seltzer', costco: 27.99, sams: 26.98, cTag: '24-pk Case', sTag: '24-pk Case', zone: 'wine_beer' },

    // --- SNACKS & CANDY ---
    { keys: ['potato chip', 'tortilla chip', 'chip', 'dorito', 'lay', 'ruffle', 'kettle chip', 'veggie straw'], canonical: 'Chips & Salty Snacks', costco: 7.49, sams: 6.98, cTag: 'Warehouse Bag', sTag: 'Warehouse Bag', zone: 'snacks_candy' },
    { keys: ['pretzel', 'popcorn', 'cracker', 'goldfish', 'cheez it', 'chex mix', 'ritz'], canonical: 'Crackers & Kid Snacks', costco: 9.49, sams: 8.98, cTag: 'Club Box / Bag', sTag: 'Kid-Snack Variety', zone: 'snacks_candy' },
    { keys: ['oreo', 'oreo cookie', 'chips ahoy', 'girl scout cookie', 'shortbread cookie', 'snack cookie'], canonical: 'Packaged Cookies', costco: 11.49, sams: 10.98, cTag: 'Family Sleeve Box', sTag: 'Family Sleeve Box', zone: 'snacks_candy' },
    { keys: ['fruit snack', 'applesauce pouch', 'applesauce', 'raisin', 'dried fruit'], canonical: 'Fruit Snacks & Pouches', costco: 12.99, sams: 11.98, cTag: '24–90 ct Box', sTag: '24–90 ct Box', zone: 'snacks_candy' },
    { keys: ['almond', 'cashew', 'pistachio', 'pecan', 'walnut', 'peanut', 'pine nut', 'mixed nut', 'trail mix', 'nut'], canonical: 'Nuts & Trail Mix', costco: 15.99, sams: 14.98, cTag: 'Kirkland 2.5–3 lb', sTag: "Member's Mark 2.5 lb", zone: 'snacks_candy' },
    { keys: ['granola bar', 'protein bar', 'kind bar', 'clif bar', 'rxbar', 'granola', 'cereal'], canonical: 'Cereal & Snack Bars', costco: 11.99, sams: 10.98, cTag: '2-Bag / Multi-Pack', sTag: '2-Bag / Multi-Pack', zone: 'snacks_candy' },
    { keys: ['beef jerky', 'jerky', 'meat stick', 'chomps'], canonical: 'Jerky & Meat Sticks', costco: 14.99, sams: 13.98, cTag: 'Kirkland / Chomps', sTag: "Member's Mark / Jack Link's", zone: 'snacks_candy' },
    { keys: ['milk chocolate', 'chocolate bar', 'candy bar', 'candy', 'milk dud', 'gummy'], canonical: 'Candy & Chocolate', costco: 12.99, sams: 11.98, cTag: 'Club Variety Bag', sTag: 'Club Variety Bag', zone: 'snacks_candy' },

    // --- PANTRY & BAKING ---
    { keys: ['k cup', 'coffee pod'], canonical: 'Coffee K-Cups', costco: 36.99, sams: 34.98, cTag: 'Kirkland 120-ct', sTag: "Member's Mark 100-ct", sizeDiff: '120 vs 100 ct', zone: 'pantry_baking' },
    { keys: ['coffee', 'coffee bean', 'espresso', 'cold brew'], canonical: 'Coffee', costco: 16.99, sams: 15.98, cTag: 'Kirkland 2.5–3 lb', sTag: "Member's Mark 2.5 lb", zone: 'pantry_baking' },
    { keys: ['tea', 'green tea', 'black tea', 'matcha'], canonical: 'Tea', costco: 12.99, sams: 11.98, cTag: '100-ct Box', sTag: '100-ct Box', zone: 'pantry_baking' },
    { keys: ['extra virgin olive oil', 'olive oil'], canonical: 'Olive Oil', costco: 21.99, sams: 19.98, cTag: 'Kirkland 2 L', sTag: "Member's Mark 2 L", zone: 'pantry_baking' },
    { keys: ['avocado oil'], canonical: 'Avocado Oil', costco: 19.99, sams: 18.98, cTag: 'Chosen Foods 1 L', sTag: 'Chosen Foods 1 L', zone: 'pantry_baking' },
    { keys: ['coconut oil', 'vegetable oil', 'canola oil', 'cooking oil', 'cooking spray'], canonical: 'Cooking Oil', costco: 12.99, sams: 11.98, cTag: 'Club Jug / 2-pk', sTag: 'Club Jug / 2-pk', zone: 'pantry_baking' },
    { keys: ['peanut butter', 'almond butter', 'nut butter', 'nutella'], canonical: 'Peanut / Nut Butter', costco: 10.99, sams: 9.98, cTag: 'Kirkland 2-pk 28 oz', sTag: 'Jif / MM 2-pk', zone: 'pantry_baking' },
    { keys: ['honey', 'maple syrup', 'syrup', 'jelly', 'jam', 'apple butter'], canonical: 'Honey, Syrup & Jam', costco: 12.99, sams: 11.98, cTag: 'Kirkland Club Bottle', sTag: "Member's Mark Bottle", zone: 'pantry_baking' },
    { keys: ['pasta', 'spaghetti', 'egg noodle', 'ramen', 'mac and cheese', 'kraft mac'], canonical: 'Pasta & Mac & Cheese', costco: 10.49, sams: 9.48, cTag: 'Multi-Pack Box', sTag: 'Multi-Pack Box', zone: 'pantry_baking' },
    { keys: ['rice', 'minute rice', 'quinoa', 'barley'], canonical: 'Rice & Grains', costco: 14.99, sams: 13.98, cTag: '10–25 lb Bag', sTag: '10–25 lb Bag', zone: 'pantry_baking' },
    { keys: ['flour', 'almond flour', 'coconut flour', 'sugar', 'brown sugar', 'pancake mix', 'chocolate chip', 'butterscotch chip', 'baking soda', 'baking powder'], canonical: 'Baking Staples', costco: 10.99, sams: 9.98, cTag: 'Club Bulk Bag', sTag: 'Club Bulk Bag', zone: 'pantry_baking' },
    { keys: ['oatmeal', 'oats', 'rolled oat'], canonical: 'Oatmeal & Oats', costco: 9.99, sams: 8.98, cTag: 'Quaker 10 lb Box', sTag: 'Quaker 10 lb Box', zone: 'pantry_baking' },
    { keys: ['marinara', 'pasta sauce', 'tomato sauce', 'tomato paste', 'pesto', 'alfredo'], canonical: 'Pasta & Tomato Sauce', costco: 11.99, sams: 10.98, cTag: "Rao's / Kirkland 2-pk", sTag: "Rao's / MM 2-pk", zone: 'pantry_baking' },
    { keys: ['ketchup', 'mustard', 'mayo', 'mayonnaise', 'ranch', 'salad dressing', 'bbq sauce', 'barbecue sauce', 'soy sauce', 'hot sauce', 'sauce'], canonical: 'Condiments & Dressings', costco: 8.99, sams: 7.98, cTag: 'Club 2-pk / Bottle', sTag: 'Club 2-pk / Bottle', zone: 'pantry_baking' },
    { keys: ['pickle', 'olive', 'black olive', 'green olive', 'water chestnut'], canonical: 'Pickles & Olives', costco: 7.99, sams: 7.48, cTag: 'Club Jar / 2-pk', sTag: 'Club Jar / 2-pk', zone: 'pantry_baking' },
    { keys: ['black bean', 'pinto bean', 'chickpea', 'bean', 'lentil'], canonical: 'Canned / Dry Beans', costco: 9.49, sams: 8.98, cTag: '8-pk Cans', sTag: '8-pk Cans', zone: 'pantry_baking' },
    { keys: ['chicken broth', 'beef broth', 'bone broth', 'broth', 'stock', 'tomato soup', 'chicken soup', 'soup'], canonical: 'Broth & Soup', costco: 11.99, sams: 10.98, cTag: 'Kirkland 6-pk 32 oz', sTag: "Member's Mark 6-pk", zone: 'pantry_baking' },
    { keys: ['canned tuna', 'tuna', 'canned chicken', 'canned salmon'], canonical: 'Canned Tuna & Chicken', costco: 15.99, sams: 14.98, cTag: 'Kirkland 6–8 pk', sTag: "Member's Mark 6–8 pk", zone: 'pantry_baking' },
    { keys: ['vinegar', 'apple cider vinegar', 'wine vinegar', 'red wine vinegar', 'white wine vinegar', 'rice vinegar', 'cooking wine'], canonical: 'Vinegar & Cooking Wine', costco: 7.99, sams: 7.48, cTag: 'Club Bottle / 2-pk', sTag: 'Club Bottle / 2-pk', zone: 'pantry_baking' },
    { keys: ['garlic powder', 'onion powder', 'nutmeg', 'cinnamon', 'salt', 'black pepper', 'spice', 'seasoning', 'breadcrumb', 'bread crumb'], canonical: 'Spices & Breadcrumbs', costco: 6.99, sams: 6.48, cTag: 'Kirkland Shaker', sTag: "Member's Mark Shaker", zone: 'pantry_baking' },
    { keys: ['condensed milk', 'evaporated milk', 'coconut milk'], canonical: 'Canned Milk', costco: 9.99, sams: 9.48, cTag: '6-pk Cans', sTag: '6-pk Cans', zone: 'pantry_baking' },

    // --- PAPER GOODS & CLEANING ---
    { keys: ['toilet paper', 'tp', 'bath tissue'], canonical: 'Toilet Paper', costco: 19.99, sams: 19.98, cTag: 'Kirkland 30-Roll', sTag: "Member's Mark 45-Roll", sizeDiff: '30 vs 45 rolls', zone: 'paper_cleaning' },
    { keys: ['paper towel'], canonical: 'Paper Towels', costco: 19.99, sams: 19.48, cTag: 'Kirkland 12-Roll', sTag: "Member's Mark 15-Roll", sizeDiff: '12 vs 15 rolls', zone: 'paper_cleaning' },
    { keys: ['napkin', 'tissue', 'kleenex'], canonical: 'Napkins & Tissues', costco: 16.99, sams: 15.98, cTag: '10–12 Box / 600-ct', sTag: '10–12 Box / 600-ct', zone: 'paper_cleaning' },
    { keys: ['paper plate', 'paper cup', 'solo cup', 'paper bowl'], canonical: 'Paper Plates & Cups', costco: 16.99, sams: 15.98, cTag: 'Dixie / Kirkland', sTag: "Member's Mark Bulk", zone: 'paper_cleaning' },
    { keys: ['laundry detergent', 'laundry', 'tide', 'tide pod', 'detergent'], canonical: 'Laundry Detergent', costco: 21.99, sams: 20.98, cTag: 'Kirkland / Tide', sTag: "Member's Mark / Tide", zone: 'paper_cleaning' },
    { keys: ['dryer sheet', 'fabric softener', 'oxiclean', 'bleach'], canonical: 'Laundry Care & Bleach', costco: 13.99, sams: 12.98, cTag: 'Club Size', sTag: 'Club Size', zone: 'paper_cleaning' },
    { keys: ['trash bag', 'garbage bag'], canonical: 'Trash Bags', costco: 18.99, sams: 18.48, cTag: 'Kirkland 200-ct', sTag: "Member's Mark 200-ct", zone: 'paper_cleaning' },
    { keys: ['ziploc', 'sandwich bag', 'freezer bag', 'storage bag'], canonical: 'Food Storage Bags', costco: 15.99, sams: 14.98, cTag: 'Ziploc Club Box', sTag: 'Ziploc / MM Club Box', zone: 'paper_cleaning' },
    { keys: ['aluminum foil', 'tin foil', 'tinfoil', 'foil', 'plastic wrap', 'saran wrap', 'press n seal', 'parchment paper'], canonical: 'Foil, Wrap & Parchment', costco: 15.99, sams: 14.98, cTag: 'Kirkland Foodservice', sTag: "Member's Mark Roll", zone: 'paper_cleaning' },
    { keys: ['dish soap', 'dawn', 'cascade', 'dishwasher pod', 'dishwasher detergent', 'dish detergent'], canonical: 'Dish Soap & Pods', costco: 16.99, sams: 15.98, cTag: 'Cascade / Dawn Club', sTag: 'Cascade / Dawn Club', zone: 'paper_cleaning' },
    { keys: ['lysol', 'clorox', 'clorox wipe', 'lysol wipe', 'windex', 'sponge', 'swiffer', 'cleaner'], canonical: 'Cleaning Supplies', costco: 15.99, sams: 14.98, cTag: 'Club Multi-Pack', sTag: 'Club Multi-Pack', zone: 'paper_cleaning' },
    { keys: ['water filter', 'brita'], canonical: 'Water Filters', costco: 29.99, sams: 28.98, cTag: 'Kirkland / Brita 10-pk', sTag: 'Brita 10-pk', zone: 'paper_cleaning' },

    // --- PHARMACY & HEALTH ---
    { keys: ['diaper'], canonical: 'Diapers', costco: 44.99, sams: 39.98, cTag: 'Kirkland Box', sTag: "Member's Mark Box", zone: 'pharmacy_health' },
    { keys: ['baby wipe', 'flushable wipe'], canonical: 'Wipes', costco: 21.99, sams: 19.98, cTag: 'Kirkland 900-ct', sTag: "Member's Mark 900-ct", zone: 'pharmacy_health' },
    { keys: ['vitamin', 'advil', 'ibuprofen', 'tylenol', 'allergy', 'zyrtec', 'claritin', 'fish oil'], canonical: 'Vitamins & OTC', costco: 16.99, sams: 15.48, cTag: 'Kirkland OTC', sTag: "Member's Mark OTC", zone: 'pharmacy_health' },
    { keys: ['shampoo', 'conditioner', 'body wash', 'toothpaste', 'floss', 'mouthwash', 'toothbrush'], canonical: 'Bath & Oral Care', costco: 14.99, sams: 13.98, cTag: 'Multi-Pack', sTag: 'Multi-Pack', zone: 'pharmacy_health' },
    { keys: ['bar soap', 'soap bar', 'hand soap', 'soap', 'hand sanitizer'], canonical: 'Hand & Bar Soap', costco: 14.99, sams: 13.98, cTag: 'Dove / Softsoap Club', sTag: 'Dove / MM Club', zone: 'pharmacy_health' },
    { keys: ['deodorant', 'sunscreen', 'lotion', 'body butter', 'shea butter', 'razor', 'baby oil'], canonical: 'Personal Care', costco: 16.99, sams: 15.98, cTag: 'Club Multi-Pack', sTag: 'Club Multi-Pack', zone: 'pharmacy_health' },

    // --- TIRE, AUTO & PETS ---
    { keys: ['dog food', 'cat food', 'dog treat', 'milk bone', 'cat litter', 'litter'], canonical: 'Pet Food & Litter', costco: 34.99, sams: 32.98, cTag: 'Kirkland Bag / Box', sTag: "Member's Mark Bag", zone: 'tire_auto' },
    { keys: ['battery', 'aa battery', 'aaa battery'], canonical: 'Batteries', costco: 16.99, sams: 15.98, cTag: 'Kirkland 48-pk', sTag: "Member's Mark 48-pk", zone: 'tire_auto' },
    { keys: ['motor oil', 'wiper blade', 'tire'], canonical: 'Auto Care', costco: 29.99, sams: 28.98, cTag: 'Kirkland Auto', sTag: 'Auto Club Pack', zone: 'tire_auto' },

    // --- ELECTRONICS, CLOTHING & SEASONAL ---
    { keys: ['tv', 'cable', 'charger', 'airpod', 'laptop'], canonical: 'Electronics', costco: 49.99, sams: 49.98, cTag: 'Club Electronics', sTag: 'Club Electronics', zone: 'electronics_tvs' },
    { keys: ['shirt', 'pant', 'sock', 'book', 'jacket'], canonical: 'Apparel & Books', costco: 18.99, sams: 16.98, cTag: 'Center Tables', sTag: 'Center Tables', zone: 'clothing_books' },
    { keys: ['seasonal', 'patio', 'toy', 'gift', 'lightbulb', 'dish towel', 'kitchen towel', 'bath towel'], canonical: 'Home & Seasonal', costco: 24.99, sams: 22.98, cTag: 'Home / Seasonal', sTag: 'Home / Seasonal', zone: 'seasonal_entrance' }
  ];

  // ---------------------------------------------------------------------------
  // 3. NORMALIZATION, SINGULARIZATION & CUSTOM DICT LOOKUP
  // ---------------------------------------------------------------------------
  const SINGULAR_PROTECTED = new Set([
    'hummus', 'asparagus', 'couscous', 'citrus', 'oats', 'fries', 'molasses',
    'celsius', 'cheez', 'chomps', 'lays', 'its', 'lens', 'series', 'species',
    'swiss', 'bass', 'grass', 'glass', 'moss', 'floss', 'ross', 'gas'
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
    if (SINGULAR_IE_WORDS.has(w)) return w.slice(0, -1); // cookies -> cookie, veggies -> veggie
    if (w.endsWith('ies') && w.length > 4) return w.slice(0, -3) + 'y';
    if (w.endsWith('oes') && w.length > 4) return w.slice(0, -2); // potatoes -> potato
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

  function lookupCustomDict(dictObj, norm) {
    if (!dictObj || !norm) return undefined;
    if (Object.prototype.hasOwnProperty.call(dictObj, norm)) return dictObj[norm];
    const sing = singularizeKey(norm);
    if (sing && Object.prototype.hasOwnProperty.call(dictObj, sing)) return dictObj[sing];
    const keys = Object.keys(dictObj);
    for (let i = 0; i < keys.length; i++) {
      if (singularizeKey(keys[i]) === sing) return dictObj[keys[i]];
    }
    return undefined;
  }

  // ---------------------------------------------------------------------------
  // 4. TYPO & SHORTHAND CLEANER
  // ---------------------------------------------------------------------------
  function cleanTypoAndShorthand(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';

    // Multi-word shorthands & common phrasing first
    s = s
      .replace(/\bchoc(?:olate)?\s+milk\b/gi, 'Chocolate milk')
      .replace(/\brotis(?:s|s?erie|s?ery)?\s+(?:chkn|chx|chickn|chiken|chicken)\b/gi, 'Rotisserie chicken')
      .replace(/\bheavy\s+whip(?:p?ing|p?ed)?\s+cream\b/gi, 'Heavy whipping cream')
      .replace(/\bwhip(?:p?ed)?\s+cream\b/gi, 'Whipped cream')
      .replace(/\b(?:grnd|g)\s+beef\b/gi, 'Ground beef')
      .replace(/\bpnut\s+butter\b/gi, 'Peanut butter')
      .replace(/\bhalf\s*(?:&|n|and)\s*half\b/gi, 'Half and half')
      .replace(/\btolet\s+paper\b/gi, 'Toilet paper')
      .replace(/\bmac\s*&\s*cheese\b/gi, 'Mac and cheese')
      .replace(/\bsweetpotatoe?s?\b/gi, 'Sweet potatoes')
      .replace(/\bpotpie\b/gi, 'Pot pie');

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
  // 5. PRECOMPUTED INDEX + WORD-BOUNDARY SPECIFICITY + FUZZY LOOKUP
  // ---------------------------------------------------------------------------
  const COMPILED_DICT = ITEM_DICTIONARY.map((entry, idx) => {
    const compiledKeys = entry.keys.map((rawKey) => {
      const norm = normalizeKey(rawKey);
      const sing = singularizeKey(norm);
      const tokens = sing ? sing.split(' ') : [];
      return { rawKey, sing, tokens };
    }).filter((k) => k.tokens.length > 0);
    return { entry, idx, compiledKeys };
  });

  const FALLBACK_ENTRIES = {
    freezers: ITEM_DICTIONARY.find((e) => e.keys.includes('frozen')),
    rotisserie_deli: ITEM_DICTIONARY.find((e) => e.keys.includes('rotisserie')),
    pantry_broth: ITEM_DICTIONARY.find((e) => e.keys.includes('broth')),
    pantry_sauce: ITEM_DICTIONARY.find((e) => e.keys.includes('sauce')),
    pantry_vinegar: ITEM_DICTIONARY.find((e) => e.keys.includes('vinegar')),
    pantry_oil: ITEM_DICTIONARY.find((e) => e.keys.includes('cooking oil')),
    pantry_spice: ITEM_DICTIONARY.find((e) => e.keys.includes('spice')),
    beverages_juice: ITEM_DICTIONARY.find((e) => e.keys.includes('juice'))
  };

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

  // Bounded Damerau-Levenshtein (handles transpositions like bagle/bagel as 1 edit)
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
    // Avoid false-positive fuzzy matches on very short words (e.g. fork vs pork, cup vs cap)
    if (minLen < 4 || maxLen < 5) return Infinity;
    const maxDist = maxLen >= 7 ? 2 : 1;
    // For 4-6 char words, require matching first char or adjacent transposition of first 2 chars
    if (maxDist === 1 && inputTok[0] !== keyTok[0]) {
      if (!(inputTok[0] === keyTok[1] && inputTok[1] === keyTok[0])) return Infinity;
    }
    const d = editDistance(inputTok, keyTok, maxDist);
    return d <= maxDist ? d : Infinity;
  }

  function applyModifierOverride(tokens, best) {
    const tokenSet = new Set(tokens);
    const lastTok = tokens[tokens.length - 1];
    const hasBest = Boolean(best);
    const bestTokensLen = hasBest ? best.kTokensLen : 0;

    // 1. Rotisserie override: any phrase containing "rotisserie" goes to rotisserie_deli
    if (tokenSet.has('rotisserie')) {
      if (!hasBest || best.entry.zone !== 'rotisserie_deli') {
        return { entry: FALLBACK_ENTRIES.rotisserie_deli, matchedVia: 'exact' };
      }
    }

    // 2. Frozen override: "frozen <anything>" -> freezers (unless freezer bag)
    if (tokenSet.has('frozen') && !tokenSet.has('bag')) {
      if (!hasBest || best.entry.zone !== 'freezers') {
        return { entry: FALLBACK_ENTRIES.freezers, matchedVia: 'exact' };
      }
    }

    // 3. Pantry suffix overrides when only a single-word non-pantry ingredient matched
    //    (e.g., "chicken broth", "tomato sauce", "garlic powder", "white wine vinegar",
    //     "salad dressing", "sesame oil")
    if (!hasBest || (bestTokensLen === 1 && best.entry.zone !== 'pantry_baking')) {
      if (lastTok === 'broth' || lastTok === 'stock' || lastTok === 'soup') {
        return { entry: FALLBACK_ENTRIES.pantry_broth, matchedVia: 'exact' };
      }
      if (lastTok === 'sauce' || lastTok === 'dressing' || lastTok === 'paste') {
        return { entry: FALLBACK_ENTRIES.pantry_sauce, matchedVia: 'exact' };
      }
      if (lastTok === 'vinegar') {
        return { entry: FALLBACK_ENTRIES.pantry_vinegar, matchedVia: 'exact' };
      }
      if (lastTok === 'oil' && !tokenSet.has('motor') && !tokenSet.has('baby') && !tokenSet.has('fish')) {
        return { entry: FALLBACK_ENTRIES.pantry_oil, matchedVia: 'exact' };
      }
      if (lastTok === 'powder' || lastTok === 'seasoning') {
        return { entry: FALLBACK_ENTRIES.pantry_spice, matchedVia: 'exact' };
      }
    }

    // 4. Juice override (unless matched specifically like "orange juice" -> open_fridge)
    if (lastTok === 'juice' && (!hasBest || bestTokensLen === 1)) {
      return { entry: FALLBACK_ENTRIES.beverages_juice, matchedVia: 'exact' };
    }

    return hasBest ? { entry: best.entry, matchedVia: 'exact' } : null;
  }

  function lookupDictionary(name) {
    const cleaned = cleanTypoAndShorthand(name);
    const norm = normalizeKey(cleaned);
    if (!norm) return null;
    const sing = singularizeKey(norm);
    const tokens = sing.split(' ').filter(Boolean);
    if (!tokens.length) return null;

    // Pass 1: Exact token-boundary match, longest/most-specific key wins
    let bestExact = null;
    for (let i = 0; i < COMPILED_DICT.length; i++) {
      const item = COMPILED_DICT[i];
      for (let j = 0; j < item.compiledKeys.length; j++) {
        const k = item.compiledKeys[j];
        if (hasTokenSubsequence(tokens, k.tokens)) {
          const isFullMatch = k.sing === sing ? 1 : 0;
          const score = isFullMatch * 10000 + k.tokens.length * 1000 + k.sing.length * 10;
          if (!bestExact || score > bestExact.score) {
            bestExact = { entry: item.entry, score, kTokensLen: k.tokens.length, isFullMatch: Boolean(isFullMatch) };
          }
        }
      }
    }

    // If Pass 1 matched the full phrase cleanly, apply modifier overrides and return
    if (bestExact && bestExact.isFullMatch) {
      return applyModifierOverride(tokens, bestExact);
    }

    // Pass 2: Bounded Levenshtein fuzzy fallback.
    // Runs when Pass 1 missed OR when Pass 1 only matched a shorter partial key
    // (so "almod butter" -> "almond butter", "chocolte milk" -> "chocolate milk",
    //  "penut butter" -> "peanut butter", "rotisery chicken" -> "rotisserie chicken").
    const minFuzzyTokens = bestExact ? bestExact.kTokensLen + 1 : 1;
    let bestFuzzy = null;
    if (tokens.length >= minFuzzyTokens) {
      for (let i = 0; i < COMPILED_DICT.length; i++) {
        const item = COMPILED_DICT[i];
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
                bestFuzzy = { entry: item.entry, score, dist: totalDist };
              }
            }
          }
        }
      }
    }

    if (bestFuzzy) {
      return { entry: bestFuzzy.entry, matchedVia: 'fuzzy' };
    }

    return applyModifierOverride(tokens, bestExact);
  }

  // ---------------------------------------------------------------------------
  // 6. SMART LINE & MULTI-LINE LIST PARSER
  // ---------------------------------------------------------------------------
  const WORD_NUMS = {
    two: 2, three: 3, four: 4, five: 5, six: 6,
    seven: 7, eight: 8, nine: 9, ten: 10
  };

  // Words that denote pack-size / weight / measure (NEVER cart quantity!)
  const PACK_OR_MEASURE_RE = /^(?:pack|pk|pks|ct|count|oz|fl|lb|lbs|pound|pounds|kg|g|gram|grams|ml|l|liter|liters|gal|gallon|gallons|qt|quart|quarts|pt|pint|pints|doz|dozen|roll|rolls|pc|pcs|piece|pieces|slice|slices|sheet|sheets|in|inch|ft|foot|feet)\b/i;

  // Explicit container units that DO denote cart quantity (e.g. "2 bags potatoes", "2 cases water", "2 packs paper towels")
  const CART_CONTAINER_RE = /^(\d+)\s+(?:(bags?|boxes?|cases?|cans?|bottles?|cartons?|tubs?|jugs?|sleeves?|bunches?|loaves?|jars?|packs)\s+(?:of\s+)?)(.+)$/i;

  function parsePureQtyToken(str) {
    const s = String(str || '').trim();
    if (!s) return null;
    // "2", "2x", "x2", "2×", "×2", "get 2"
    let m = s.match(/^(?:get\s+)?(?:[x×]\s*(\d+)|(\d+)\s*[x×]?)$/i);
    if (m) {
      const n = parseInt(m[1] || m[2], 10);
      if (n >= 1 && n <= 99) return n;
    }
    // "2 packs", "3 bags", "2 boxes"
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

    return { line, checked };
  }

  function parseRawLine(rawLine, context) {
    const ctx = context || {};
    const customDict = ctx.customDict || { costco: {}, sams: {} };
    const priceMem = ctx.priceMem || { costco: {}, sams: {} };

    const stripped = stripPrefixes(rawLine);
    let line = stripped.line;
    const checked = stripped.checked;
    if (!line) return null;

    // Ignore header-only lines ending in ":" (e.g. "Grocery List:", "Produce:", "Costco:")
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

    // 3. Dash or colon note extraction:
    //    - Dash requires leading space ("\s+[-–—]\s*") so "Coca-Cola", "Half-and-half",
    //      "Gluten-free", "2-pack" are NEVER split.
    //    - Colon allows zero leading space ("\s*:\s+") so "Milk: organic" works cleanly.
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

    // Reject standalone quantity tokens with no item name (e.g., "2x", "x2", "3")
    if (parsePureQtyToken(line) !== null) return null;

    // 4. Trailing explicit multiplier: "milk x2", "milk 2x", "eggs ×2", "eggs 2×"
    const trailMult = line.match(/^(.+?)\s+(?:[x×]\s*(\d+)|(\d+)\s*[x×])$/i);
    if (trailMult) {
      const n = parseInt(trailMult[2] || trailMult[3], 10);
      if (n >= 1 && n <= 99 && trailMult[1].trim()) {
        qty = n;
        line = trailMult[1].trim();
      }
    }

    // 5. Leading explicit multiplier: "2x milk", "x2 milk", "3× eggs", "×2 eggs"
    const leadMult = line.match(/^(?:[x×]\s*(\d+)|(\d+)\s*[x×])\s+(.+)$/i);
    if (leadMult) {
      const n = parseInt(leadMult[1] || leadMult[2], 10);
      if (n >= 1 && n <= 99 && leadMult[3].trim()) {
        qty = n;
        line = leadMult[3].trim();
      }
    }

    // 6. Leading word numbers: "two milk", "three bananas", "two bags of potatoes"
    const wordNumMatch = line.match(/^(two|three|four|five|six|seven|eight|nine|ten)\s+(?:(?:bags?|packs?|boxes?|cases?|cans?|bottles?|cartons?|tubs?|jugs?|sleeves?|bunches?|loaves?|jars?)\s+(?:of\s+)?)?(.+)$/i);
    if (wordNumMatch) {
      const wKey = wordNumMatch[1].toLowerCase();
      if (WORD_NUMS[wKey] && wordNumMatch[2].trim()) {
        qty = WORD_NUMS[wKey];
        line = wordNumMatch[2].trim();
      }
    }

    // 7. Leading container count: "2 bags potatoes", "2 bags of potatoes", "2 cases water", "2 packs paper towels"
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

    // Clean typos & shorthand on item name
    line = cleanTypoAndShorthand(line);
    if (!line || parsePureQtyToken(line) !== null) return null;

    const note = notes.join('; ');
    const norm = normalizeKey(line);
    if (!norm) return null;

    const dictMatch = lookupDictionary(line);
    const entry = dictMatch ? dictMatch.entry : null;

    const customCostcoZone = lookupCustomDict(customDict.costco, norm);
    const customSamsZone = lookupCustomDict(customDict.sams, norm);

    const costcoZone = customCostcoZone || (entry ? entry.zone : 'pantry_baking');
    const samsZone = customSamsZone || (entry ? entry.zone : 'pantry_baking');

    const savedCostcoPrice = lookupCustomDict(priceMem.costco, norm);
    const savedSamsPrice = lookupCustomDict(priceMem.sams, norm);

    const dictCostco = entry ? entry.costco : null;
    const dictSams = entry ? entry.sams : null;

    const costcoPrice = savedCostcoPrice !== undefined ? Number(savedCostcoPrice) : dictCostco;
    const samsPrice = savedSamsPrice !== undefined ? Number(savedSamsPrice) : dictSams;

    const needsReview = !entry && !customCostcoZone && !customSamsZone;

    return {
      id: 'item_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      name: line,
      note,
      qty,
      checked,
      needsReview,
      isEstimatedUnknown: !entry,
      matchedVia: dictMatch ? dictMatch.matchedVia : null,
      sizeDiff: entry && entry.sizeDiff ? entry.sizeDiff : null,
      zones: { costco: costcoZone, sams: samsZone },
      prices: { costco: costcoPrice, sams: samsPrice },
      dictPrices: { costco: dictCostco, sams: dictSams },
      tags: {
        costco: entry ? entry.cTag : 'Unpriced',
        sams: entry ? entry.sTag : 'Unpriced'
      }
    };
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
      // Detect start of dash note (" - ", " – ", " — ") or colon note (": ") at depth 0
      if (depth === 0 && !inNote) {
        if (ch === ':' && i + 1 < str.length && /\s/.test(str[i + 1]) && buf.trim().length > 0) {
          inNote = true;
          buf += ch;
          continue;
        }
        if ((ch === '-' || ch === '–' || ch === '—') && i > 0 && /\s/.test(str[i - 1]) && buf.trim().length > 0) {
          // Ensure LHS isn't a bare bullet or number like "- " or "2 - "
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

  function parseRawListText(rawText, context) {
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
      const parsed = parseRawLine(segments[i], context);
      if (!parsed) continue;

      const dedupeKey = singularizeKey(normalizeKey(parsed.name));
      if (dedupeKey && indexByKey.has(dedupeKey)) {
        const existing = items[indexByKey.get(dedupeKey)];
        existing.qty = Math.min(99, (Number(existing.qty) || 1) + (Number(parsed.qty) || 1));
        existing.checked = Boolean(existing.checked && parsed.checked);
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

    return { items, mergedCount };
  }

  // ---------------------------------------------------------------------------
  // 7. EXPORTS ON window.ClubShopper
  // ---------------------------------------------------------------------------
  CS.DEFAULT_RAW_LIST = DEFAULT_RAW_LIST;
  CS.ITEM_DICTIONARY = ITEM_DICTIONARY;
  CS.normalizeKey = normalizeKey;
  CS.singularizeKey = singularizeKey;
  CS.lookupCustomDict = lookupCustomDict;
  CS.cleanTypoAndShorthand = cleanTypoAndShorthand;
  CS.lookupDictionary = lookupDictionary;
  CS.parseRawLine = parseRawLine;
  CS.parseRawListText = parseRawListText;
})(typeof window !== 'undefined' ? window : globalThis);
