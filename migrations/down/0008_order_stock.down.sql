DROP TABLE order_stock;
DELETE FROM stock_movements WHERE kind IN ('sale', 'return');
ALTER TABLE stock_movements MODIFY kind ENUM('in', 'waste', 'count') NOT NULL;
