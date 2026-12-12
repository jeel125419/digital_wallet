const path = require('path');
const dotenv = require('dotenv');
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const { v4: uuidv4 } = require('uuid');
const { connectDB } = require('./db');
const { User, Ledger, IdempotencyKey } = require('./models');

dotenv.config({ path: path.resolve(__dirname, '.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

const app = express();
app.use(cors());
app.use(express.json());

function parsePositiveInt(val) {
  const num = Number(val);
  if (!Number.isInteger(num) || num <= 0) return null;
  return num;
}

async function persistIdempotencyResult(key, statusCode, responseBody) {
  try {
    await IdempotencyKey.create({ key, statusCode, responseBody });
  } catch (err) {
    if (err.code !== 11000) throw err;
  }
}

async function fetchIdempotencyWithRetry(key, retries = 5) {
  for (let i = 0; i < retries; i++) {
    const existing = await IdempotencyKey.findOne({ key }).lean();
    if (existing) return existing;
    await new Promise((r) => setTimeout(r, 25));
  }
  return null;
}

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

// 1. POST /api/users — Create user + initial CREDIT ledger entry if initialBalance > 0
app.post('/api/users', async (req, res) => {
  const { name, initialBalance = 0 } = req.body || {};

  if (!name || typeof name !== 'string' || !name.trim()) {
    return res.status(400).json({ error: 'Valid name is required' });
  }

  const parsedBalance = Number(initialBalance);
  if (!Number.isInteger(parsedBalance) || parsedBalance < 0) {
    return res.status(400).json({ error: 'initialBalance must be a non-negative integer' });
  }

  const session = await mongoose.startSession();
  try {
    let createdUser;
    await session.withTransaction(async () => {
      const [user] = await User.create(
        [{ name: name.trim(), balance: parsedBalance }],
        { session }
      );
      createdUser = user;

      if (parsedBalance > 0) {
        await Ledger.create(
          [
            {
              txId: uuidv4(),
              userId: user._id,
              type: 'CREDIT',
              amount: parsedBalance,
              balanceAfter: parsedBalance,
              note: 'Initial balance',
            },
          ],
          { session }
        );
      }
    });

    return res.status(201).json({
      _id: createdUser._id,
      userId: createdUser._id,
      name: createdUser.name,
      balance: createdUser.balance,
    });
  } catch (err) {
    console.error('Error creating user:', err);
    return res.status(500).json({ error: 'Failed to create user' });
  } finally {
    await session.endSession();
  }
});

// 2. GET /api/users — List all users
app.get('/api/users', async (req, res) => {
  try {
    const users = await User.find({}, { name: 1, balance: 1, createdAt: 1 })
      .sort({ createdAt: 1 })
      .lean();
    return res.json(users);
  } catch (err) {
    console.error('Error listing users:', err);
    return res.status(500).json({ error: 'Failed to fetch users' });
  }
});

// 3. POST /api/wallet/deposit — Atomically increment balance & log CREDIT inside transaction
app.post('/api/wallet/deposit', async (req, res) => {
  const key = (req.get('Idempotency-Key') || '').trim() || uuidv4();
  const { userId, amount } = req.body || {};

  if (!mongoose.Types.ObjectId.isValid(userId)) {
    return res.status(400).json({ error: 'Invalid userId' });
  }

  const parsedAmount = parsePositiveInt(amount);
  if (!parsedAmount) {
    return res.status(400).json({ error: 'amount must be a positive integer' });
  }

  try {
    const existing = await IdempotencyKey.findOne({ key }).lean();
    if (existing) {
      return res.status(existing.statusCode).json(existing.responseBody);
    }

    const session = await mongoose.startSession();
    let result = null;
    try {
      await session.withTransaction(async () => {
        const insideExisting = await IdempotencyKey.findOne({ key }).session(session).lean();
        if (insideExisting) {
          result = { statusCode: insideExisting.statusCode, responseBody: insideExisting.responseBody };
          return;
        }

        const updatedUser = await User.findOneAndUpdate(
          { _id: userId },
          { $inc: { balance: parsedAmount } },
          { new: true, session }
        );

        if (!updatedUser) {
          const err = new Error('User not found');
          err.statusCode = 404;
          throw err;
        }

        const txId = uuidv4();
        await Ledger.create(
          [
            {
              txId,
              userId: updatedUser._id,
              type: 'CREDIT',
              amount: parsedAmount,
              balanceAfter: updatedUser.balance,
              note: 'Wallet deposit',
            },
          ],
          { session }
        );

        const responseBody = {
          txId,
          userId: updatedUser._id,
          name: updatedUser.name,
          amount: parsedAmount,
          balance: updatedUser.balance,
        };

        await IdempotencyKey.create(
          [{ key, statusCode: 200, responseBody }],
          { session }
        );

        result = { statusCode: 200, responseBody };
      });
    } finally {
      await session.endSession();
    }

    return res.status(result.statusCode).json(result.responseBody);
  } catch (err) {
    if (err.code === 11000) {
      const existing = await fetchIdempotencyWithRetry(key);
      if (existing) {
        return res.status(existing.statusCode).json(existing.responseBody);
      }
    }
    if (err.statusCode === 404) {
      return res.status(404).json({ error: err.message });
    }
    console.error('Deposit error:', err);
    return res.status(500).json({ error: 'Deposit failed' });
  }
});

// 4. POST /api/wallet/transfer — Idempotent, atomic multi-document ACID transfer
app.post('/api/wallet/transfer', async (req, res) => {
  const key = (req.get('Idempotency-Key') || '').trim();
  if (!key) {
    return res.status(400).json({ error: 'Idempotency-Key header is required' });
  }

  const { fromUserId, toUserId, amount, note } = req.body || {};

  if (!mongoose.Types.ObjectId.isValid(fromUserId) || !mongoose.Types.ObjectId.isValid(toUserId)) {
    return res.status(400).json({ error: 'Valid fromUserId and toUserId are required' });
  }
  if (String(fromUserId) === String(toUserId)) {
    return res.status(400).json({ error: 'Cannot transfer to the same account' });
  }

  const parsedAmount = parsePositiveInt(amount);
  if (!parsedAmount) {
    return res.status(400).json({ error: 'amount must be a positive integer' });
  }

  try {
    const existing = await IdempotencyKey.findOne({ key }).lean();
    if (existing) {
      return res.status(existing.statusCode).json(existing.responseBody);
    }

    const session = await mongoose.startSession();
    let result = null;
    let failureOutcome = null;

    try {
      await session.withTransaction(async () => {
        // Re-check inside transaction in case of WriteConflict retry after a concurrent commit
        const insideExisting = await IdempotencyKey.findOne({ key }).session(session).lean();
        if (insideExisting) {
          result = { statusCode: insideExisting.statusCode, responseBody: insideExisting.responseBody };
          return;
        }

        // Atomically deduct from sender only if balance >= amount
        const sender = await User.findOneAndUpdate(
          { _id: fromUserId, balance: { $gte: parsedAmount } },
          { $inc: { balance: -parsedAmount } },
          { new: true, session }
        );

        if (!sender) {
          const senderExists = await User.exists({ _id: fromUserId }).session(session);
          if (!senderExists) {
            failureOutcome = { statusCode: 404, responseBody: { error: 'Sender not found' } };
          } else {
            failureOutcome = { statusCode: 400, responseBody: { error: 'Insufficient balance' } };
          }
          const abortErr = new Error(failureOutcome.responseBody.error);
          abortErr.isBusinessAbort = true;
          throw abortErr;
        }

        // Credit receiver
        const receiver = await User.findOneAndUpdate(
          { _id: toUserId },
          { $inc: { balance: parsedAmount } },
          { new: true, session }
        );

        if (!receiver) {
          failureOutcome = { statusCode: 404, responseBody: { error: 'Receiver not found' } };
          const abortErr = new Error('Receiver not found');
          abortErr.isBusinessAbort = true;
          throw abortErr;
        }

        const txId = uuidv4();
        const txNote = typeof note === 'string' && note.trim() ? note.trim() : '';

        await Ledger.create(
          [
            {
              txId,
              userId: sender._id,
              type: 'DEBIT',
              amount: parsedAmount,
              balanceAfter: sender.balance,
              note: txNote || `Transfer to ${receiver.name}`,
            },
            {
              txId,
              userId: receiver._id,
              type: 'CREDIT',
              amount: parsedAmount,
              balanceAfter: receiver.balance,
              note: txNote || `Transfer from ${sender.name}`,
            },
          ],
          { session, ordered: true }
        );

        const responseBody = {
          txId,
          fromUserId: sender._id,
          toUserId: receiver._id,
          amount: parsedAmount,
          senderBalance: sender.balance,
          receiverBalance: receiver.balance,
        };

        await IdempotencyKey.create(
          [{ key, statusCode: 200, responseBody }],
          { session }
        );

        result = { statusCode: 200, responseBody };
      });
    } catch (txErr) {
      if (txErr.isBusinessAbort && failureOutcome) {
        await persistIdempotencyResult(key, failureOutcome.statusCode, failureOutcome.responseBody);
        return res.status(failureOutcome.statusCode).json(failureOutcome.responseBody);
      }
      throw txErr;
    } finally {
      await session.endSession();
    }

    return res.status(result.statusCode).json(result.responseBody);
  } catch (err) {
    if (err.code === 11000) {
      const existing = await fetchIdempotencyWithRetry(key);
      if (existing) {
        return res.status(existing.statusCode).json(existing.responseBody);
      }
    }
    console.error('Transfer error:', err);
    return res.status(500).json({ error: 'Transfer failed' });
  }
});

// 5. GET /api/wallet/:userId/balance — Returns { userId, name, balance }
app.get('/api/wallet/:userId/balance', async (req, res) => {
  const { userId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(userId)) {
    return res.status(400).json({ error: 'Invalid userId' });
  }

  try {
    const user = await User.findById(userId).lean();
    if (!user) {
      return res.status(404).json({ error: 'User not found' });
    }
    return res.json({
      userId: user._id,
      name: user.name,
      balance: user.balance,
    });
  } catch (err) {
    console.error('Balance error:', err);
    return res.status(500).json({ error: 'Failed to fetch balance' });
  }
});

// 6. GET /api/wallet/:userId/history — Returns { userId, transactions } sorted newest first
app.get('/api/wallet/:userId/history', async (req, res) => {
  const { userId } = req.params;
  if (!mongoose.Types.ObjectId.isValid(userId)) {
    return res.status(400).json({ error: 'Invalid userId' });
  }

  try {
    const userExists = await User.exists({ _id: userId });
    if (!userExists) {
      return res.status(404).json({ error: 'User not found' });
    }

    const transactions = await Ledger.find({ userId })
      .sort({ createdAt: -1, _id: -1 })
      .lean();

    return res.json({
      userId,
      transactions,
    });
  } catch (err) {
    console.error('History error:', err);
    return res.status(500).json({ error: 'Failed to fetch history' });
  }
});

async function startServer(port = process.env.PORT || 5000) {
  await connectDB();
  return new Promise((resolve) => {
    const server = app.listen(port, () => {
      console.log(`Digital Wallet API listening on http://localhost:${port}`);
      resolve(server);
    });
  });
}

if (require.main === module) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}

module.exports = { app, startServer };
