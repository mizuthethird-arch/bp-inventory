CREATE TABLE stock_movements (
  id                  CHAR(36)                       NOT NULL PRIMARY KEY,
  venue_id            CHAR(36)                       NOT NULL,
  stock_item_id       CHAR(36)                       NOT NULL,
  kind                ENUM('in', 'waste', 'count')   NOT NULL,
  delta_milli         BIGINT                         NOT NULL,
  on_hand_after_milli BIGINT                         NOT NULL,
  note                VARCHAR(200)                   NULL,
  staff_id            CHAR(36)                       NOT NULL,
  staff_name          VARCHAR(120)                   NOT NULL,
  created_at          DATETIME(3)                    NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_stock_movements_history (venue_id, created_at, id),
  KEY idx_stock_movements_item (stock_item_id, created_at),
  CONSTRAINT fk_stock_movements_item FOREIGN KEY (stock_item_id) REFERENCES stock_items (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
