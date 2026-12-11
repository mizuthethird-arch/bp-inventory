CREATE TABLE suppliers (
  id         CHAR(36)     NOT NULL PRIMARY KEY,
  venue_id   CHAR(36)     NOT NULL,
  name       VARCHAR(80)  NOT NULL,
  phone      VARCHAR(20)  NULL,
  email      VARCHAR(254) NULL,
  notes      VARCHAR(500) NULL,
  created_at DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_suppliers_name (venue_id, name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE stock_items (
  id              CHAR(36)                  NOT NULL PRIMARY KEY,
  venue_id        CHAR(36)                  NOT NULL,
  name            VARCHAR(80)               NOT NULL,
  unit            ENUM('g', 'ml', 'unit')   NOT NULL,
  on_hand_milli   BIGINT                    NOT NULL DEFAULT 0,
  min_level_milli BIGINT                    NOT NULL DEFAULT 0,
  tracking        TINYINT(1)                NOT NULL DEFAULT 1,
  supplier_id     CHAR(36)                  NULL,
  archived_at     DATETIME(3)               NULL,
  created_at      DATETIME(3)               NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at      DATETIME(3)               NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_stock_items_name (venue_id, name),
  CONSTRAINT fk_stock_items_supplier FOREIGN KEY (supplier_id) REFERENCES suppliers (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE product_names (
  product_id CHAR(36)     NOT NULL PRIMARY KEY,
  venue_id   CHAR(36)     NOT NULL,
  name       VARCHAR(160) NOT NULL,
  updated_at DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
