// The SRX Web Panel on its own, without the Discord bot or the rest of the SR Studios website, for people who host their
// own copy (see SRX-SELF-HOSTING.md). Start it with `npm run srx-panel`.
const path = require('node:path');
// .env lives in the repo root, next to package.json
require('dotenv').config({ path: path.join(__dirname, '..', '..', '..', '.env'), quiet: true });

const WEBSITE_DIR = path.join(__dirname, '..', '..', '..', 'website');
const REQUIRED_ENV = {
  publicurl: "your panel's public address, like https://my-srx-panel.onrender.com",
  robloxclientid: 'the client ID of your Roblox OAuth 2.0 app',
  robloxclientsecret: 'the client secret of your Roblox OAuth 2.0 app',
  mongodb: 'a MongoDB connection string',
  srxencryptionkey: 'a long random secret, which encrypts saved Open Cloud keys',
  PORT: 'the port to listen on (most hosts set it for you)',
};

// What's missing or wrong in the environment, one line each
function envProblems(env = process.env) {
  const problems = Object.entries(REQUIRED_ENV)
    .filter(([key]) => !env[key]?.trim())
    .map(([key, what]) => `${key}: ${what}`);
  if (env.publicurl?.trim() && !/^https?:\/\/[^/\s]+/i.test(env.publicurl.trim())) {
    problems.push('publicurl: has to start with https:// (or http:// on your own computer)');
  }
  if (env.PORT?.trim() && !/^\d{1,5}$/.test(env.PORT.trim())) problems.push('PORT: has to be a port number');
  return problems;
}

// The panel's pages and APIs, logging in with Roblox and the files the pages use. No Discord log-in, linked accounts,
// tickets or home page: those need the Discord bot.
function createStandaloneServer() {
  const express = require('express');
  const { createSrxRouter } = require('./index');
  const { createAuthRouter } = require('../auth');
  const { ROBLOX_CALLBACK_PATH } = require('../oauth');

  const server = express();
  server.disable('x-powered-by');
  // Hosts like Render put one proxy in front of the app, so this makes req.ip the visitor's address (for the rate limits)
  server.set('trust proxy', 1);

  const srx = createSrxRouter(null);
  const auth = createAuthRouter(null, { loginLimited: srx.loginLimited, discord: false });
  server.use(srx.router);
  // The SR Studios home page isn't part of the panel
  server.get(['/', '/index', '/index.html'], (req, res) => res.redirect('/srx'));
  server.use(express.static(WEBSITE_DIR, { extensions: ['html'], index: false }));
  // Roblox sends people back here after logging in: the redirect URL of the Roblox OAuth app
  server.get(ROBLOX_CALLBACK_PATH, auth.robloxCallback);
  server.use(auth.router);
  return server;
}

function main() {
  const problems = envProblems();
  if (problems.length) {
    console.error(
      [
        "The SRX Web Panel can't start. Set these environment variables (see SRX-SELF-HOSTING.md):",
        ...problems.map((problem) => `  - ${problem}`),
      ].join('\n')
    );
    process.exit(1);
  }

  const mongoose = require('mongoose');
  const { reencryptOpenCloudKeys } = require('./openCloud');
  mongoose
    .connect(process.env.mongodb)
    .then(() => {
      console.log('MongoDB connected');
      // Moves Open Cloud keys saved with srxencryptionkeyprevious onto the current srxencryptionkey
      reencryptOpenCloudKeys().catch((err) =>
        console.error("SRX Web Panel: saved Open Cloud keys couldn't be checked:", err.message)
      );
    })
    .catch((err) => console.error('MongoDB error:', err.message));
  // Log errors instead of letting them crash the panel
  process.on('unhandledRejection', (err) => console.error('Unhandled promise rejection:', err));

  const port = Number(process.env.PORT);
  createStandaloneServer().listen(port, () => {
    console.log(`The SRX Web Panel is ready on port ${port}: ${process.env.publicurl.trim().replace(/\/+$/, '')}/srx`);
  });
}

if (require.main === module) main();

module.exports = { createStandaloneServer, envProblems };
