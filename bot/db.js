const mongoose = require('mongoose');

// The bot and website use two databases:
// - `mongodb` (MongoDB Atlas, 512 MB) keeps what's read all the time and stays small: server settings, Discord <-> Roblox
//   links, tickets and their transcripts (deleted after their retention period), the home page's products, and the SRX
//   Web Panel's experiences (and which ones it's turned off for), staff and action queue. bot/index.js connects to it,
//   and models made with `mongoose.model(...)` use it.
// - `azuredb` (Azure DocumentDB, 32 GB) keeps the big history: SRX infractions and logs from every connected experience
//   (logs for 30 days, up to a limit per experience) and the SRX rate-limit logs. Models made with `archive.model(...)`
//   use it.
// Without `azuredb`, everything is kept in `mongodb`.
const ARCHIVE_DB_NAME = 'srstudios';

// The database named in a connection string, if it names one
const databaseIn = (uri) => /^mongodb(?:\+srv)?:\/\/[^/?#]*\/([^?#]+)/i.exec(uri)?.[1] ?? '';

function connectArchive(uri) {
  const connection = mongoose.createConnection(uri, {
    // Azure DocumentDB doesn't support retryable writes (the connection strings it gives out turn them off too)
    retryWrites: false,
    // Azure drops connections that sit idle for too long
    maxIdleTimeMS: 120_000,
    ...(databaseIn(uri) ? {} : { dbName: ARCHIVE_DB_NAME }),
  });
  connection.on('connected', () => console.log('Azure DocumentDB connected'));
  connection.on('error', (err) => console.error('Azure DocumentDB error:', err.message));
  return connection;
}

const usesArchive = Boolean(process.env.azuredb);
const archive = usesArchive ? connectArchive(process.env.azuredb) : mongoose;

module.exports = { archive, usesArchive };
