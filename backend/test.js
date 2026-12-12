const assert = require('assert');
const { v4: uuidv4 } = require('uuid');
const { startServer } = require('./server');
const { disconnectDB } = require('./db');

async function request(baseUrl, path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
  });
  const body = await res.json();
  return { status: res.status, body };
}

async function runTests() {
  // Force in-memory DB for deterministic, isolated automated proof
  process.env.USE_IN_MEMORY_DB = 'true';

  const server = await startServer(0);
  const { port } = server.address();
  const baseUrl = `http://localhost:${port}/api`;

  console.log(`\nRunning Digital Wallet Concurrency & Idempotency Tests against ${baseUrl}\n`);

  try {
    // =========================================================================
    // TEST 1: Duplicate Request / Idempotency Test
    // =========================================================================
    const aliceRes = await request(baseUrl, '/users', {
      method: 'POST',
      body: JSON.stringify({ name: 'Alice', initialBalance: 1000 }),
    });
    assert.strictEqual(aliceRes.status, 201, 'Alice creation should return 201');
    const aliceId = aliceRes.body.userId;

    const bobRes = await request(baseUrl, '/users', {
      method: 'POST',
      body: JSON.stringify({ name: 'Bob', initialBalance: 0 }),
    });
    assert.strictEqual(bobRes.status, 201, 'Bob creation should return 201');
    const bobId = bobRes.body.userId;

    const sharedKey = `idem-${uuidv4()}`;
    const duplicateRequests = Array.from({ length: 10 }, () =>
      request(baseUrl, '/wallet/transfer', {
        method: 'POST',
        headers: { 'Idempotency-Key': sharedKey },
        body: JSON.stringify({ fromUserId: aliceId, toUserId: bobId, amount: 200 }),
      })
    );

    const dupResults = await Promise.all(duplicateRequests);
    for (const r of dupResults) {
      assert.strictEqual(r.status, 200, `Expected 200 for idempotent transfer, got ${r.status}: ${JSON.stringify(r.body)}`);
    }

    const txIds = new Set(dupResults.map((r) => r.body.txId));
    assert.strictEqual(txIds.size, 1, 'All 10 duplicate responses should share the exact same txId');

    const aliceBal = await request(baseUrl, `/wallet/${aliceId}/balance`);
    const bobBal = await request(baseUrl, `/wallet/${bobId}/balance`);

    assert.strictEqual(aliceBal.body.balance, 800, `Alice balance expected 800, got ${aliceBal.body.balance}`);
    assert.strictEqual(bobBal.body.balance, 200, `Bob balance expected 200, got ${bobBal.body.balance}`);

    console.log(
      `PASS [Test 1 - Idempotency]: 10 concurrent identical requests executed once -> Alice: ₹${aliceBal.body.balance}, Bob: ₹${bobBal.body.balance}`
    );

    // =========================================================================
    // TEST 2: Race Condition / Negative Balance Test
    // =========================================================================
    const charlieRes = await request(baseUrl, '/users', {
      method: 'POST',
      body: JSON.stringify({ name: 'Charlie', initialBalance: 500 }),
    });
    assert.strictEqual(charlieRes.status, 201, 'Charlie creation should return 201');
    const charlieId = charlieRes.body.userId;

    const daveRes = await request(baseUrl, '/users', {
      method: 'POST',
      body: JSON.stringify({ name: 'Dave', initialBalance: 0 }),
    });
    assert.strictEqual(daveRes.status, 201, 'Dave creation should return 201');
    const daveId = daveRes.body.userId;

    const raceRequests = Array.from({ length: 20 }, () =>
      request(baseUrl, '/wallet/transfer', {
        method: 'POST',
        headers: { 'Idempotency-Key': `race-${uuidv4()}` },
        body: JSON.stringify({ fromUserId: charlieId, toUserId: daveId, amount: 100 }),
      })
    );

    const raceResults = await Promise.all(raceRequests);
    const successes = raceResults.filter((r) => r.status === 200);
    const failures = raceResults.filter((r) => r.status === 400);

    assert.strictEqual(successes.length, 5, `Expected exactly 5 successes, got ${successes.length}`);
    assert.strictEqual(failures.length, 15, `Expected exactly 15 400 failures, got ${failures.length}`);

    const charlieBal = await request(baseUrl, `/wallet/${charlieId}/balance`);
    const daveBal = await request(baseUrl, `/wallet/${daveId}/balance`);

    assert.strictEqual(charlieBal.body.balance, 0, `Charlie balance expected 0, got ${charlieBal.body.balance}`);
    assert.strictEqual(daveBal.body.balance, 500, `Dave balance expected 500, got ${daveBal.body.balance}`);

    console.log(
      `PASS [Test 2 - Race Condition / No Negative Balance]: 20 concurrent ₹100 transfers from ₹500 -> ${successes.length} succeeded, ${failures.length} rejected (400), Charlie: ₹${charlieBal.body.balance}, Dave: ₹${daveBal.body.balance}`
    );

    // =========================================================================
    // TEST 3: Ledger Traceability Test
    // =========================================================================
    const charlieHistory = await request(baseUrl, `/wallet/${charlieId}/history`);
    assert.strictEqual(charlieHistory.status, 200, 'History fetch should return 200');
    const txs = charlieHistory.body.transactions;
    assert.strictEqual(txs.length, 6, `Expected 6 ledger entries for Charlie (1 initial CREDIT + 5 DEBIT), got ${txs.length}`);

    const ledgerSum = txs.reduce((sum, tx) => {
      return sum + (tx.type === 'CREDIT' ? tx.amount : -tx.amount);
    }, 0);

    assert.strictEqual(ledgerSum, 0, `Expected Charlie ledger sum 0, got ${ledgerSum}`);
    assert.strictEqual(ledgerSum, charlieBal.body.balance, 'Ledger sum must match Charlie final balance');

    console.log(
      `PASS [Test 3 - Ledger Traceability]: Charlie's ${txs.length} ledger entries sum to ₹${ledgerSum} (matches balance ₹${charlieBal.body.balance})\n`
    );
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await disconnectDB();
  }
}

runTests()
  .then(() => {
    console.log('ALL TESTS PASSED!');
    process.exit(0);
  })
  .catch((err) => {
    console.error('TEST FAILED:', err);
    process.exit(1);
  });
