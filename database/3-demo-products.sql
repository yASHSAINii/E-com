-- Demo products, tax and delivery fees for DEVELOPMENT, so that the shop has something to show:
--   psql -U postgres -d your_db -v ON_ERROR_STOP=1 -f database/3-demo-products.sql
-- The tax rates are examples: ask your accountant before going live. Refuses to run once there are products.
BEGIN;
DO $$ BEGIN IF EXISTS (SELECT 1 FROM products) THEN RAISE EXCEPTION 'there are products already, nothing was changed'; END IF; END $$;

INSERT INTO tax_rates (country_code, region_code, tax_name, rate, applies_to_shipping, effective_from)
SELECT 'IN', r.region, r.name, r.rate, TRUE, '2020-01-01'
FROM (VALUES ('Maharashtra', 'CGST', 0.09), ('Maharashtra', 'SGST', 0.09), (NULL, 'IGST', 0.18)) r(region, name, rate)
WHERE NOT EXISTS (SELECT 1 FROM tax_rates WHERE country_code = 'IN');

INSERT INTO shipping_methods (name) VALUES ('Standard'), ('Express') ON CONFLICT DO NOTHING;
INSERT INTO shipping_rates (method_id, country_code, min_subtotal, fee)
SELECT m.id, 'IN', r.min_subtotal, r.fee
FROM (VALUES ('Standard', 0, 50), ('Standard', 999, 0), ('Express', 0, 150)) r(name, min_subtotal, fee) JOIN shipping_methods m USING (name)
WHERE NOT EXISTS (SELECT 1 FROM shipping_rates);

INSERT INTO categories (name, slug) VALUES ('Clothes', 'clothes'), ('Home', 'home') ON CONFLICT DO NOTHING;
INSERT INTO products (category_id, name, slug, description, hsn_code)
SELECT c.id, p.name, p.slug, p.description, p.hsn
FROM (VALUES ('clothes', 'Cotton shirt', 'cotton-shirt', 'Soft cotton, regular fit.', '6205'),
             ('clothes', 'Wool scarf', 'wool-scarf', 'Warm, 180 cm long.', '6117'),
             ('home', 'Ceramic mug', 'ceramic-mug', 'Holds 350 ml. Dishwasher safe.', '6912')) p(category, name, slug, description, hsn)
JOIN categories c ON c.slug = p.category;
INSERT INTO product_variants (product_id, sku, name, attributes, unit_price, sale_price, weight_grams)
SELECT p.id, v.sku, v.name, v.attributes::jsonb, v.price, v.sale, v.weight
FROM (VALUES ('cotton-shirt', 'DEMO-SHIRT-M', 'M', '{"size":"M"}', 1180, NULL, 250), ('cotton-shirt', 'DEMO-SHIRT-L', 'L', '{"size":"L"}', 1180, 899, 270),
             ('wool-scarf', 'DEMO-SCARF', 'Default', '{}', 650, NULL, 180), ('ceramic-mug', 'DEMO-MUG', 'Default', '{}', 299, NULL, 400)) v(slug, sku, name, attributes, price, sale, weight)
JOIN products p ON p.slug = v.slug ORDER BY p.id, v.sku DESC;
INSERT INTO stock_movements (variant_id, delta, reason, unit_cost) SELECT id, 25, 'opening', ROUND(unit_price * 0.4, 2) FROM product_variants WHERE sku LIKE 'DEMO-%';

INSERT INTO discount_codes (code, kind, value, max_uses_per_user) VALUES ('WELCOME10', 'percent', 10, 1) ON CONFLICT DO NOTHING;
COMMIT;
