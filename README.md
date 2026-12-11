# bp-inventory

Inventory service of Bar Praza: stock items, suppliers and, in later tasks, movements, counts, recipes and the shopping list. Quantities are whole thousandths of the unit (250 g is `250000`), like money in cents. Express 5 on `@barpraza/service-kit`, MySQL 8.4, tests on real containers. Node 22, ESM, pnpm. Contract: `@barpraza/contracts`, `openapi/inventory.yaml`.

## Routes

| Route                            | Access              | What it does                                                                                        |
| -------------------------------- | ------------------- | --------------------------------------------------------------------------------------------------- |
| `GET /api/v1/stock`              | stock.adjust        | Every item with its level, minimum, `below_min` and the dishes that use it, archived items last.    |
| `POST /api/v1/stock/items`       | stock.manage + CSRF | Creates an item (`g`, `ml` or `unit`) with nothing on hand. `409 duplicate_name` for a name in use. |
| `PATCH /api/v1/stock/items/{id}` | stock.manage + CSRF | Edits name, unit, minimum, tracking, supplier or `archived`. `409 unit_locked` once it holds stock. |
| `GET /api/v1/suppliers`          | stock.adjust        | The suppliers by name.                                                                              |
| `POST /api/v1/suppliers`         | stock.manage + CSRF | Adds a supplier with an optional phone, email and notes. `409 duplicate_name` for a name in use.    |

Every write adds an `audit.entry` through the outbox in the same transaction. The service keeps a copy of dish names from `product.updated` (queue `inventory.events`), read from bp-catalog's public product route.

## Run the tests (Docker only)

```bash
sh scripts/docker-test.sh "pnpm coverage"
```

The script joins the bp-platform network to reach Verdaccio, mounts the Docker socket for Testcontainers and runs install and the command in `node:22-alpine`. Coverage must stay at 98%.

## Build the image

```bash
docker build --target runtime -t bp-inventory .
```
