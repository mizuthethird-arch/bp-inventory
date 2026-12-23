ALTER TABLE stock_items
  ADD COLUMN barcode VARCHAR(13) NULL AFTER supplier_id,
  ADD UNIQUE KEY uq_stock_items_barcode (venue_id, barcode);
