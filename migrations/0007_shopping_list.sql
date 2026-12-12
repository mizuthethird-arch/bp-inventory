CREATE TABLE shopping_list_lines (
  stock_item_id  CHAR(36)    NOT NULL PRIMARY KEY,
  venue_id       CHAR(36)    NOT NULL,
  quantity_milli BIGINT      NULL,
  bought         TINYINT(1)  NOT NULL DEFAULT 0,
  updated_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  CONSTRAINT fk_shopping_list_lines_item FOREIGN KEY (stock_item_id) REFERENCES stock_items (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
