-- Invoices as PDF: what else is printed on them, and numbers like PHR/2026/000112. Run once, as the schema owner,
-- after 0004; database/update-existing-database.sql does that for you. Invoices already issued stay as they are.
BEGIN;
INSERT INTO schema_migrations (version) VALUES ('0005_invoice_pdf');   -- fails here if it already ran

ALTER TABLE company_settings
    ADD COLUMN trade_name VARCHAR(100) CHECK (TRIM(trade_name) <> ''),       -- the heading; legal_name if empty
    ADD COLUMN phone VARCHAR(20) CHECK (TRIM(phone) <> ''),
    ADD COLUMN email VARCHAR(255) CHECK (TRIM(email) <> ''),
    ADD COLUMN bank_name VARCHAR(100) CHECK (TRIM(bank_name) <> ''),
    ADD COLUMN bank_branch VARCHAR(100) CHECK (TRIM(bank_branch) <> ''),
    ADD COLUMN bank_account_no VARCHAR(20) CHECK (bank_account_no ~ '^[0-9]{6,20}$'),
    ADD COLUMN bank_ifsc VARCHAR(11) CHECK (bank_ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'),
    -- The last number used outside the shop, such as PHR/2026/111 from Excel; PHR/2026/0 = none.
    -- The shop goes on after it. No invoice is issued while this is empty, so that no number is used twice.
    ADD COLUMN last_invoice_no VARCHAR(16) CHECK (last_invoice_no ~ '^PHR/20[0-9]{2}/[0-9]{1,6}$');

-- Copied from company_settings at issue, like seller_name: a PDF made again later shows the same details
ALTER TABLE invoices ADD COLUMN seller_details JSONB NOT NULL DEFAULT '{}';

-- As in schema.sql, plus seller_details and the new numbers
CREATE OR REPLACE FUNCTION fill_invoice() RETURNS TRIGGER AS $$
DECLARE
    v_order orders%ROWTYPE;
    v_year SMALLINT := EXTRACT(YEAR FROM biz_date(CURRENT_TIMESTAMP));   -- not the server's year
    v_no INTEGER;
    v_used INTEGER := 0;                                 -- the last number used outside the shop, this year
    v_company company_settings%ROWTYPE;
    v_goods NUMERIC := goods_paid(NEW.order_id);
BEGIN
    SELECT * INTO v_company FROM company_settings;
    IF v_company.legal_name IS NULL OR v_company.address IS NULL OR v_company.gstin IS NULL THEN
        RAISE EXCEPTION 'fill in legal_name, address and gstin in company_settings before issuing invoices';
    ELSIF v_company.last_invoice_no IS NULL THEN
        RAISE EXCEPTION 'fill in the last invoice number you already used in Settings, Company before issuing invoices';
    END IF;
    IF split_part(v_company.last_invoice_no, '/', 2)::INTEGER = v_year THEN
        v_used := split_part(v_company.last_invoice_no, '/', 3)::INTEGER;
    END IF;
    SELECT * INTO v_order FROM orders WHERE id = NEW.order_id FOR SHARE;
    IF v_order.status IN ('pending', 'cancelled') THEN
        RAISE EXCEPTION 'cannot invoice a % order', v_order.status;
    ELSIF v_order.payment_status IN ('unpaid', 'partially_paid') THEN
        RAISE EXCEPTION 'cannot invoice an order that is %', v_order.payment_status;
    END IF;
    INSERT INTO invoice_counters AS c (year, last_no) VALUES (v_year, v_used + 1)
    ON CONFLICT (year) DO UPDATE SET last_no = GREATEST(c.last_no, v_used) + 1
    RETURNING last_no INTO v_no;

    NEW.invoice_no := 'PHR/' || v_year || '/' || LPAD(v_no::TEXT, 6, '0');
    NEW.seller_name := v_company.legal_name;
    NEW.seller_address := v_company.address;
    NEW.seller_gstin := v_company.gstin;
    NEW.seller_details := jsonb_strip_nulls(jsonb_build_object('trade_name', v_company.trade_name, 'phone', v_company.phone,
        'email', v_company.email, 'bank_name', v_company.bank_name, 'bank_branch', v_company.bank_branch,
        'bank_account_no', v_company.bank_account_no, 'bank_ifsc', v_company.bank_ifsc));
    NEW.billing_address := v_order.billing_address;
    NEW.shipping_address := v_order.shipping_address;
    NEW.place_of_supply := LEFT(TRIM(v_order.shipping_address->>'state'), 100);
    NEW.currency := v_order.currency;
    NEW.subtotal := v_order.subtotal;
    NEW.tax := v_order.tax;
    NEW.shipping_fee := v_order.shipping_fee;
    NEW.discount := v_order.discount;
    NEW.total := v_order.total;
    -- Discount and tax are shared out by running totals, so the lines add up to the cent
    WITH tax AS (
        SELECT tax_class, SUM(tax_amount) AS tax, SUM(rate) * 100 AS rate
        FROM order_tax_lines WHERE order_id = NEW.order_id GROUP BY tax_class
    ), item AS (
        SELECT i.*, COALESCE(i.hsn_code, p.hsn_code) AS hsn, COALESCE(t.rate, 0) AS rate, COALESCE(t.tax, 0) AS class_tax,
               SUM(i.line_total) OVER (PARTITION BY i.tax_class) AS class_total,
               SUM(i.line_total) OVER (PARTITION BY i.tax_class ORDER BY i.id) AS class_upto,
               SUM(i.line_total) OVER (ORDER BY i.tax_class, i.id) AS upto
        FROM order_items i
        JOIN product_variants v ON v.id = i.variant_id JOIN products p ON p.id = v.product_id
        LEFT JOIN tax t ON t.tax_class = i.tax_class
        WHERE i.order_id = NEW.order_id
    ), line AS (
        SELECT id, product_name, sku, hsn, qty, unit_price, line_total, rate,
               COALESCE(ROUND(upto * v_goods / NULLIF(v_order.subtotal, 0), 2)
                        - ROUND((upto - line_total) * v_goods / NULLIF(v_order.subtotal, 0), 2), 0) AS amount,
               COALESCE(ROUND(class_upto * class_tax / NULLIF(class_total, 0), 2)
                        - ROUND((class_upto - line_total) * class_tax / NULLIF(class_total, 0), 2), 0) AS tax
        FROM item
        UNION ALL
        SELECT NULL, 'Delivery', NULL, v_company.delivery_sac, 1, v_order.shipping_fee, v_order.shipping_fee,
               COALESCE((SELECT rate FROM tax WHERE tax_class IS NULL), 0), v_order.total - v_goods,
               COALESCE((SELECT tax FROM tax WHERE tax_class IS NULL), 0)
        WHERE v_order.shipping_fee > 0
    )
    SELECT jsonb_agg(jsonb_build_object('name', product_name, 'sku', sku, 'hsn', hsn, 'qty', qty, 'price', unit_price,
               'discount', line_total - amount, 'amount', amount, 'taxable', amount - tax,
               'tax_rate', rate, 'tax', tax) ORDER BY id NULLS LAST)
    INTO NEW.lines FROM line;
    NEW.tax_breakdown := (
        SELECT COALESCE(jsonb_agg(jsonb_build_object('name', tax_name, 'rate', rate * 100, 'tax_class', tax_class,
                                  'taxable', taxable_amount, 'amount', tax_amount) ORDER BY id), '[]')
        FROM order_tax_lines WHERE order_id = NEW.order_id);
    NEW.amount_due := GREATEST(v_order.total - (
        SELECT COALESCE(SUM(amount), 0) FROM payments
        WHERE order_id = NEW.order_id AND status = 'captured'), 0);
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;
-- Replacing a function resets this; see section 24 of schema.sql
DO $$ BEGIN
    EXECUTE format('ALTER FUNCTION fill_invoice() SECURITY DEFINER SET search_path = %I, pg_temp', current_schema());
END $$;
COMMIT;
