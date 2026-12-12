const mongoose = require('mongoose');

const userSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: true,
      trim: true,
    },
    balance: {
      type: Number,
      default: 0,
      min: [0, 'Balance cannot be negative'],
      validate: {
        validator: Number.isInteger,
        message: 'Balance must be an integer',
      },
    },
  },
  { timestamps: true }
);

const ledgerSchema = new mongoose.Schema({
  txId: {
    type: String,
    required: true,
    index: true,
  },
  userId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'User',
    required: true,
    index: true,
  },
  type: {
    type: String,
    enum: ['CREDIT', 'DEBIT'],
    required: true,
  },
  amount: {
    type: Number,
    required: true,
    validate: {
      validator: (v) => Number.isInteger(v) && v > 0,
      message: 'Amount must be a positive integer',
    },
  },
  balanceAfter: {
    type: Number,
    required: true,
  },
  note: {
    type: String,
    default: '',
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

const idempotencyKeySchema = new mongoose.Schema({
  key: {
    type: String,
    unique: true,
    required: true,
  },
  statusCode: {
    type: Number,
    required: true,
  },
  responseBody: {
    type: mongoose.Schema.Types.Mixed,
    required: true,
  },
  createdAt: {
    type: Date,
    default: Date.now,
  },
});

const User = mongoose.model('User', userSchema);
const Ledger = mongoose.model('Ledger', ledgerSchema);
const IdempotencyKey = mongoose.model('IdempotencyKey', idempotencyKeySchema);

module.exports = {
  User,
  Ledger,
  IdempotencyKey,
};
