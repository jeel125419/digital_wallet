# Digital Wallet

A full-stack MERN (MongoDB, Express, React, Node.js) digital wallet application that supports adding money, peer-to-peer transfers, duplicate request protection, and transaction history tracking.

---

## Project Structure

```text
.
├── .env                    # PORT=5000, MONGO_URI, USE_IN_MEMORY_DB=true
├── backend/
│   ├── db.js               # MongoMemoryReplSet (1-node replica set) or MONGO_URI connector
│   ├── models.js           # User, Ledger, and IdempotencyKey Mongoose schemas
│   ├── server.js           # Express REST API with ACID transactions
│   ├── test.js             # Automated concurrency, idempotency, and ledger proof script
│   └── package.json
├── frontend/
│   ├── src/
│   │   ├── App.jsx         # Dark-theme React + Tailwind wallet UI
│   │   ├── main.jsx
│   │   └── index.css
│   ├── vite.config.js
│   └── package.json
└── README.md
```

---

## Quick Start

### 1. Install Dependencies

```bash
# Backend
cd backend
npm install

# Frontend
cd ../frontend
npm install
```

### 2. Environment Configuration

Root `.env` (or `backend/.env`):

```env
PORT=5000
MONGO_URI=mongodb://127.0.0.1:27017/digital_wallet?replicaSet=rs0
USE_IN_MEMORY_DB=true
```

> With `USE_IN_MEMORY_DB=true`, `db.js` automatically launches an in-memory single-node `MongoMemoryReplSet` so multi-document ACID transactions work out-of-the-box with zero local MongoDB setup.

### 3. Run the Automated Concurrency & Idempotency Test

```bash
node backend/test.js
```

This starts the Express server + in-memory MongoDB replica set and proves:
1. **Idempotency:** 10 concurrent `POST /api/wallet/transfer` requests of ₹200 with the same `Idempotency-Key` deduct only once (Alice: ₹1000 → ₹800, Bob: ₹0 → ₹200).
2. **Concurrency / Negative Balance Prevention:** 20 concurrent `POST /api/wallet/transfer` requests of ₹100 from Charlie (₹500) to Dave (₹0) with unique keys result in **exactly 5 successes (`200`)** and **15 rejections (`400`)**, leaving Charlie at ₹0 and Dave at ₹500.
3. **Ledger Traceability:** Charlie's ledger entries sum to `0`, matching his final balance.

### 4. Run Backend & Frontend

```bash
# Terminal 1 — Backend API (http://localhost:5000)
cd backend
npm start

# Terminal 2 — React Frontend (http://localhost:5173)
cd frontend
npm run dev
```

---

## REST API Reference

Base URL: `http://localhost:5000/api`

### 1. Create User Wallet
- **Endpoint:** `POST /api/users`
- **Body:** `{ "name": "Alice", "initialBalance": 1000 }`
- **Response (`201`):**
```json
{
  "_id": "67...",
  "userId": "67...",
  "name": "Alice",
  "balance": 1000
}
```

### 2. List All Users
- **Endpoint:** `GET /api/users`
- **Response (`200`):** Array of `{ _id, name, balance, createdAt }`.

### 3. Deposit Money
- **Endpoint:** `POST /api/wallet/deposit`
- **Header:** `Idempotency-Key: <uuid>` (auto-generated if omitted)
- **Body:** `{ "userId": "<userId>", "amount": 500 }`
- **Response (`200`):** `{ "txId": "...", "userId": "...", "name": "Alice", "amount": 500, "balance": 1500 }`

### 4. Transfer Money (ACID + Idempotent)
- **Endpoint:** `POST /api/wallet/transfer`
- **Header:** `Idempotency-Key: <uuid>` (**required**, returns `400` if missing)
- **Body:** `{ "fromUserId": "<id1>", "toUserId": "<id2>", "amount": 200 }`
- **Response (`200`):**
```json
{
  "txId": "a1b2c3d4-...",
  "fromUserId": "...",
  "toUserId": "...",
  "amount": 200,
  "senderBalance": 800,
  "receiverBalance": 200
}
```
- **Insufficient Funds (`400`):** `{ "error": "Insufficient balance" }` (also cached under the `Idempotency-Key`).

### 5. Get Wallet Balance
- **Endpoint:** `GET /api/wallet/:userId/balance`
- **Response (`200`):** `{ "userId": "...", "name": "Alice", "balance": 800 }`

### 6. Get Transaction History
- **Endpoint:** `GET /api/wallet/:userId/history`
- **Response (`200`):** `{ "userId": "...", "transactions": [...] }` sorted newest first.

---

## Design Note: Scaling to 10M Users & 2,000 Payments/Sec

To scale this wallet from a single server to 10 million users and 2,000 transactions per second at peak, I would make the following changes:

1. **Database Sharding by `userId`:** Split the `users` and `ledger` collections across multiple database shards using `userId` as the shard key so writes are spread evenly instead of hitting one server.
2. **Redis for Idempotency Checks:** Store `Idempotency-Key` values in Redis with a 24-hour TTL (`SET NX`). Since mobile networks frequently retry requests, Redis catches duplicates in memory before they touch the main database.
3. **Consistent Lock Ordering:** Always update the user document with the smaller `userId` first during a transfer (`min(fromUserId, toUserId)` before `max(...)`). This prevents deadlocks when two users pay each other at the exact same time.
4. **Separate Read Replicas for History:** Send all `GET /history` and balance-check queries to read replicas so users viewing their past transactions don't slow down live payments on the primary database.
5. **Queue for Non-Critical Tasks:** Push completed payment events to a message queue (like RabbitMQ or Kafka) to handle notifications and receipts in the background, keeping the payment API fast.
6. **End-of-Day Reconciliation Script:** Run a nightly job that sums up every user's `CREDIT` and `DEBIT` ledger entries and checks that the total matches their current wallet balance, flagging any mismatch immediately.