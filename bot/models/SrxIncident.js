const mongoose = require('mongoose');
const { archive } = require('../db');

const RETENTION_SECONDS = 90 * 24 * 60 * 60;

// Requests to the SRX Web Panel or its game API that were rate limited, and remote spam reported by games. Each offender
// gets one incident per limiter every 10 minutes, counting all of their hits in that time.
const incidentSchema = new mongoose.Schema({
  // web, web-login, game-api, game-auth or game-remote
  source: { type: String, required: true },
  limiter: String,
  route: String,
  robloxId: String,
  robloxUsername: String,
  // The Discord account linked to robloxId through verification, if any. Only the website owner can see it.
  discordId: String,
  universeId: Number,
  experienceName: String,
  jobId: String,
  // Start of a SHA-256 hash of the IP address. Raw IP addresses are never stored.
  ipHash: String,
  hits: { type: Number, default: 0 },
  firstAt: Date,
  lastAt: Date,
  details: mongoose.Schema.Types.Mixed,
  // Source, limiter, offender and 10-minute window
  windowKey: { type: String, required: true, unique: true },
});
// MongoDB deletes incidents 90 days after their last hit
incidentSchema.index({ lastAt: 1 }, { expireAfterSeconds: RETENTION_SECONDS });
incidentSchema.index({ source: 1, lastAt: -1 });
// With _id, so the experience's Logs page can page through incidents that share a time
incidentSchema.index({ universeId: 1, source: 1, lastAt: -1, _id: -1 });

// Kept with the long-term history (see bot/db.js)
module.exports = archive.model('srxincidents', incidentSchema);
