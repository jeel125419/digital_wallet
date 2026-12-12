const path = require('path');
const dotenv = require('dotenv');
const mongoose = require('mongoose');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

dotenv.config({ path: path.resolve(__dirname, '.env') });
dotenv.config({ path: path.resolve(__dirname, '../.env') });

let replSet = null;

async function connectDB() {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  let uri = process.env.MONGO_URI;

  if (process.env.USE_IN_MEMORY_DB === 'true') {
    replSet = await MongoMemoryReplSet.create({
      replSet: { count: 1 },
    });
    uri = replSet.getUri();
    console.log('Connected to in-memory MongoMemoryReplSet for ACID transactions');
  } else {
    if (!uri) {
      throw new Error('MONGO_URI must be defined when USE_IN_MEMORY_DB is not true');
    }
    console.log('Connecting to MongoDB at', uri);
  }

  await mongoose.connect(uri);

  // Pre-create collections and indexes so multi-document transactions never fail on missing namespaces
  const { User, Ledger, IdempotencyKey } = require('./models');
  await Promise.all([
    User.createCollection(),
    Ledger.createCollection(),
    IdempotencyKey.createCollection(),
  ]);
  await Promise.all([User.init(), Ledger.init(), IdempotencyKey.init()]);

  return mongoose.connection;
}

async function disconnectDB() {
  await mongoose.disconnect();
  if (replSet) {
    await replSet.stop();
    replSet = null;
  }
}

module.exports = { connectDB, disconnectDB };
