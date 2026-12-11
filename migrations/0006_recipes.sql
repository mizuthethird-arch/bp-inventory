CREATE TABLE recipe_lines (
  venue_id       CHAR(36)    NOT NULL,
  product_id     VARCHAR(36) NOT NULL,
  variant_id     VARCHAR(36) NOT NULL,
  stock_item_id  CHAR(36)    NOT NULL,
  quantity_milli BIGINT      NOT NULL,
  PRIMARY KEY (product_id, variant_id, stock_item_id),
  KEY ix_recipe_lines_item (stock_item_id),
  CONSTRAINT fk_recipe_lines_item FOREIGN KEY (stock_item_id) REFERENCES stock_items (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
