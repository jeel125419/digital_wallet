# Task: Build & Verify Digital Wallet API in 15 Minutes

Build a complete, zero-config Digital Wallet backend in Node.js + Express + SQLite (`better-sqlite3`) inside the current directory. Do NOT ask questions—execute immediately, install dependencies, write the code, run the verification tests, and generate `README.md`.

## 1. Setup & Zero-Config Database
- Initialize `package.json` and install `express`, `better-sqlite3`, `uuid`.
- Use SQLite file `wallet.db` in WAL mode (`db.pragma('journal_mode = WAL')`).
- Create 3 tables on startup if they don't exist:
  1. `users` (`id TEXT PRIMARY KEY`, `name TEXT`, `balance INTEGER NOT NULL DEFAULT 0 CHECK(balance >= 0)`) — store amounts in integer rupees/paise.
  2. `ledger` (`id TEXT PRIMARY KEY`, `tx_id TEXT`, `user_id TEXT`, `type TEXT` ['CREDIT'|'DEBIT'], `amount INTEGER`, `balance_after INTEGER`, `created_at TEXT`).
  3. `idempotency_keys` (`key TEXT PRIMARY KEY`, `status_code INTEGER`, `response_body TEXT`, `created_at TEXT`).

## 2. Required REST Endpoints (`server.js` on port 3000)
1. `POST /users` — Body: `{ "name": "Alice", "initialBalance": 1000 }`. Creates user (and initial CREDIT ledger entry if > 0). Returns `201` with `{ id, name, balance }`.
2. `POST /wallet/deposit` — Header: `Idempotency-Key` (optional, generate if missing). Body: `{ "userId": "...", "amount": 500 }`. Adds money atomically inside a SQLite `db.transaction()`.
3. `POST /wallet/transfer` — Header: `Idempotency-Key` (required, return `400` if missing). Body: `{ "fromUserId": "...", "toUserId": "...", "amount": 200 }`.
   - Must execute inside an atomic `db.transaction()` (immediate/exclusive lock).
   - Check `idempotency_keys` first: if `key` already exists, immediately return the saved `status_code` and JSON `response_body` without moving money.
   - Verify `amount > 0`, `fromUserId !== toUserId`, and sender has `balance >= amount` (return `400` Insufficient Funds if not, and still save the `400` response in `idempotency_keys`).
   - Deduct from sender, credit receiver, insert 2 rows into `ledger` (DEBIT and CREDIT with same `tx_id`), save `200` response into `idempotency_keys`, and return `{ txId, fromUserId, toUserId, amount, senderBalance }`.
4. `GET /wallet/:userId/balance` — Returns `{ userId, name, balance }`.
5. `GET /wallet/:userId/history` — Returns `{ userId, transactions: [...] }` ordered newest first.

## 3. Automated Proof (`test.js`)
Write and run `node test.js` (start the server automatically inside the test or run against localhost:3000) to prove all 3 core rules:
1. **Idempotency Test:** Create Alice (₹1000) and Bob (₹0). Fire 10 simultaneous `POST /wallet/transfer` requests of ₹200 from Alice to Bob with the SAME `Idempotency-Key`. Assert Alice has ₹800 and Bob has ₹200.
2. **Concurrency / No Negative Balance Test:** Create Charlie (₹500) and Dave (₹0). Fire 20 simultaneous `POST /wallet/transfer` requests of ₹100 from Charlie to Dave (each with a unique `Idempotency-Key`). Assert exact 5 succeed, 15 fail with `400`, Charlie's final balance is `0` (never negative), and Dave's balance is `500`.
3. **Ledger Audit Test:** Fetch Charlie's `/history` and verify the sum of ledger entries matches his final balance `0`.
Print clear `PASS` logs for each test.

## 4. Documentation (`README.md`)
Create a clean `README.md` containing:
- Quick start commands (`npm install`, `npm start`, `node test.js`).
- API endpoint reference with `curl` examples.
- **Design Note (Scaling to 10M Users & 2,000 TPS):** 6 concise bullet points covering:
  1. **Database Sharding & Partitioning:** Partition user wallets and ledger tables by `user_id` across PostgreSQL/CockroachDB shards so single-account locks never bottleneck global throughput.
  2. **Distributed Idempotency Layer:** Store `Idempotency-Key` locks in a Redis cluster with `SET NX` + TTL before hitting the database to absorb mobile network retries at the edge.
  3. **Pessimistic Row Locking & Deterministic Lock Ordering:** Use `SELECT ... FOR UPDATE` and always lock accounts in ascending `user_id` order (`min(from, to)` first) to prevent database deadlocks during bidirectional transfers.
  4. **Double-Entry Immutable Ledger + Async Read Replicas:** Write append-only ledger rows synchronously in the payment transaction, and offload `/history` queries to read replicas.
  5. **Event-Driven Side Effects (Kafka):** Publish committed `TransactionCompleted` events to Kafka for push notifications, fraud scoring, and analytics without slowing down the 2,000 TPS critical path.
  6. **End-of-Day Reconciliation Worker:** Run scheduled batch jobs comparing `SUM(ledger.amount)` against `users.balance` per shard to guarantee 100% rupee traceability.