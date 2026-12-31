const mongoose = require('mongoose');

// The bot and website use two databases:
// - `mongodb` (MongoDB Atlas, 512 MB) keeps what's read all the time and stays small: server settings, Discord <-> Roblox
//   links, tickets and their transcripts (deleted after their retention period), the home page's products, and the SRX
//   Web Panel's experiences (and which ones it's turned off for), staff and action queue. bot/index.js connects to it,
//   and models made with `mongoose.model(...)` use it.
// - `azuredb` (Azure DocumentDB, 32 GB) keeps the big history: SRX infractions, notes about players, help tickets, insights
//   and logs from every connected experience (up to a limit per experience, help tickets until 30 days after they're closed,
//   logs for 30 days and insights for 400) and the SRX rate-limit logs. Models made with `archive.model(...)` use it.
// Without `azuredb`, everything is kept in `mongodb`.
const ARCHIVE_DB_NAME = 'srstudios';

const SECOND = 1000;
// How long to wait before trying to connect again: longer each time, up to a minute
const RETRY_AFTER = 5 * SECOND;
const RETRY_AFTER_MAX = 60 * SECOND;

// The database named in a connection string, if it names one
const databaseIn = (uri) => /^mongodb(?:\+srv)?:\/\/[^/?#]*\/([^?#]+)/i.exec(uri)?.[1] ?? '';

// Connects to a database, trying again until it works: Mongoose only reconnects by itself once it has been connected.
// What needs the database waits for the first try, and fails straight away after that until it's connected.
async function connect(name, connection, uri, options = {}) {
  for (let failures = 0; ; failures += 1) {
    try {
      const bufferTimeoutMS = failures ? 1 : 10 * SECOND;
      await connection.openUri(uri, { serverSelectionTimeoutMS: 10 * SECOND, ...options, bufferTimeoutMS });
      console.log(`${name} connected`);
      return;
    } catch (err) {
      const wait = Math.min(RETRY_AFTER * 2 ** failures, RETRY_AFTER_MAX);
      // Some errors quote the connection string, with the password in it
      const message = uri ? err.message.replaceAll(uri, '(the connection string)') : err.message;
      console.error(`${name} error: ${message} (trying again in ${wait / SECOND} seconds)`);
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }
}

function connectArchive(uri) {
  const connection = mongoose.createConnection();
  connect('Azure DocumentDB', connection, uri, {
    // Azure DocumentDB doesn't support retryable writes (the connection strings it gives out turn them off too)
    retryWrites: false,
    // Azure drops connections that sit idle for too long
    maxIdleTimeMS: 120_000,
    ...(databaseIn(uri) ? {} : { dbName: ARCHIVE_DB_NAME }),
  });
  return connection;
}

const usesArchive = Boolean(process.env.azuredb);
const archive = usesArchive ? connectArchive(process.env.azuredb) : mongoose;
const isArchiveConnected = () => (usesArchive ? archive : mongoose.connection).readyState === mongoose.STATES.connected;

// Errors of a database that can't be reached, rather than of what it was asked to do. Bulk writes wrap them in their own.
const DOWN = /^Mongo(?:Network|NetworkTimeout|ServerSelection|NotConnected|TopologyClosed|ServerClosed|PoolCleared|PoolClosed|WaitQueueTimeout)Error$/;
const isDown = (err) =>
  DOWN.test(err?.name) || DOWN.test(err?.errorResponse?.name) || (err?.name === 'MongooseError' && /buffering timed out/.test(err.message));

// Errors of queries that took longer than they were allowed to (maxTimeMS): MaxTimeMSExpired or ExceededTimeLimit
const isTooSlow = (err) => err?.code === 50 || err?.code === 262;

let reportedDownAt = 0;

// Logs that a database is down, at most once a minute: everything that needs it runs into the same thing
function reportDown(err) {
  if (Date.now() - reportedDownAt < 60 * SECOND) return;
  reportedDownAt = Date.now();
  console.error("A database can't be reached:", err.message);
}

// The result of something that uses a database, or `fallback` when it's down
async function unlessDown(promise, fallback) {
  try {
    return await promise;
  } catch (err) {
    if (!isDown(err)) throw err;
    reportDown(err);
    return fallback;
  }
}

module.exports = { archive, usesArchive, isArchiveConnected, connect, isDown, isTooSlow, reportDown, unlessDown };
