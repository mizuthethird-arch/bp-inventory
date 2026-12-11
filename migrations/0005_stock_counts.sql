CREATE TABLE stock_counts (
  id               CHAR(36)                  NOT NULL PRIMARY KEY,
  venue_id         CHAR(36)                  NOT NULL,
  status           ENUM('open', 'closed')    NOT NULL DEFAULT 'open',
  open_venue_id    CHAR(36)                  NULL,
  started_at       DATETIME(3)               NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  started_by_id    CHAR(36)                  NOT NULL,
  started_by       VARCHAR(120)              NOT NULL,
  closed_at        DATETIME(3)               NULL,
  closed_by_id     CHAR(36)                  NULL,
  closed_by        VARCHAR(120)              NULL,
  UNIQUE KEY uq_stock_counts_open (open_venue_id),
  KEY idx_stock_counts_venue (venue_id, started_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE stock_count_lines (
  count_id         CHAR(36)                  NOT NULL,
  stock_item_id    CHAR(36)                  NOT NULL,
  expected_milli   BIGINT                    NOT NULL,
  counted_milli    BIGINT                    NULL,
  PRIMARY KEY (count_id, stock_item_id),
  CONSTRAINT fk_stock_count_lines_count FOREIGN KEY (count_id) REFERENCES stock_counts (id) ON DELETE CASCADE,
  CONSTRAINT fk_stock_count_lines_item FOREIGN KEY (stock_item_id) REFERENCES stock_items (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
