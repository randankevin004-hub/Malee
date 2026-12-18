CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  price INTEGER NOT NULL CHECK (price > 0),
  old_price INTEGER,
  stock INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
  image TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  features_json TEXT NOT NULL DEFAULT '[]',
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS order_items (
  order_id TEXT NOT NULL REFERENCES orders(order_id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  product_name TEXT NOT NULL,
  image TEXT NOT NULL,
  quantity INTEGER NOT NULL CHECK (quantity > 0),
  unit_price INTEGER NOT NULL CHECK (unit_price > 0),
  PRIMARY KEY (order_id, product_id)
);

ALTER TABLE orders ADD COLUMN inventory_status TEXT NOT NULL DEFAULT 'reserved'
  CHECK (inventory_status IN ('reserved', 'released', 'committed'));

CREATE INDEX IF NOT EXISTS products_active_category
  ON products(is_active, category, id);

INSERT OR IGNORE INTO products
  (id, slug, name, category, price, old_price, stock, image, description, features_json)
VALUES
  (1, 'rgb-led-strip-5m', 'RGB LED Strip Light 5M', 'led-lights', 999, 1299, 0, 'products/LED strip light.png', 'Transform any room with vibrant, app-controlled RGB lighting. 5 metres of flexible strip with adhesive backing.', '["16 million colours and music sync mode","Remote and app control","Easy self-adhesive installation","12V low power draw"]'),
  (2, 'wireless-earbuds-pro', 'Wireless Earbuds Pro', 'earphones', 1499, 1899, 0, 'products/earpods.png', 'True wireless earbuds with punchy bass, touch controls and a compact charging case.', '["Up to 24 hours playtime","Touch controls","IPX4 splash resistant","Bluetooth 5.3"]'),
  (3, 'selfie-stick-tripod', 'Selfie Stick Tripod', 'selfie-sticks', 699, 999, 0, 'products/selfie sticks.png', '2-in-1 extendable selfie stick and tripod with Bluetooth remote.', '["Extends up to 1.1m","Bluetooth shutter remote","Fold-out tripod legs","Fits most phones"]'),
  (4, 'fast-charger-20w', 'Fast Charger 20W', 'chargers', 599, 799, 0, 'products/chargers.png', 'Compact 20W USB-C PD fast charger with overcharge protection.', '["20W USB-C Power Delivery","Compatible with most phones","Built-in surge protection","Compact wall design"]'),
  (5, 'usb-c-cable-1m', 'USB-C Fast Charging Cable 1M', 'cables', 249, 349, 0, 'products/cables.png', 'Braided USB-C cable rated for fast charging and data transfer.', '["Braided nylon","Fast charge and data sync","1 metre length","Durable daily use"]'),
  (6, 'phone-cooler', 'Phone Cooler', 'gadgets', 799, 999, 0, 'products/phone cooler.png', 'Portable semiconductor cooler for gaming and heavy phone use.', '["Semiconductor cooling","Universal phone clip","USB powered","Quiet operation"]'),
  (7, 'crystal-desk-lamp', 'Crystal Desk Lamp', 'gadgets', 1299, 1599, 1, 'products/crystal desk lamp.png', 'Elegant crystal desk lamp with touch dimming and adjustable color temperature for work or study.', '["Touch dimming with 3 brightness levels","Adjustable warm and cool light","Crystal base","USB-C powered"]'),
  (8, 'crystal-desk-lamp-mini', 'Crystal Desk Lamp Mini', 'gadgets', 899, 1199, 0, 'products/crystal desk lamp 2.png', 'Compact crystal desk lamp with touch controls for bedside tables and small desks.', '["Touch control","Warm white LED","Crystal finish","Rechargeable"]');
