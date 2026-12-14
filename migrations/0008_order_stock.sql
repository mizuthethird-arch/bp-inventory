ALTER TABLE stock_movements MODIFY kind ENUM('in', 'waste', 'count', 'sale', 'return') NOT NULL;

CREATE TABLE order_stock (
  order_id       VARCHAR(36) NOT NULL,
  stock_item_id  CHAR(36)    NOT NULL,
  venue_id       CHAR(36)    NOT NULL,
  quantity_milli BIGINT      NOT NULL,
  PRIMARY KEY (order_id, stock_item_id),
  CONSTRAINT fk_order_stock_item FOREIGN KEY (stock_item_id) REFERENCES stock_items (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
