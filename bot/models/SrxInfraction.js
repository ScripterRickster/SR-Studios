const mongoose = require('mongoose');
const { archive } = require('../db');

// A copy of an SRX infraction (ban, unban, kick, warn, ...) from a connected experience. The game keeps the real ones in
// its DataStore and reports them here; ones made on the website are added here first and then sent to the game.
const infractionSchema = new mongoose.Schema({
  universeId: { type: Number, required: true },
  // The SRX infraction ID (a GUID), the same as in the game's DataStore
  infractionId: { type: String, required: true },
  targetId: { type: Number, required: true },
  type: { type: String },
  reason: String,
  // Only for bans made on the website. SRX doesn't keep these with its infractions.
  privateReason: String,
  excludeAltAccounts: Boolean,
  // As SRX writes it, like "Permanent", "7 Days" or "Not Applicable"
  duration: String,
  // Worked out from `duration` for bans. Both are null for permanent bans.
  durationSeconds: Number,
  endsAt: Date,
  staffId: Number,
  // Unix seconds
  time: Number,
  deletable: Boolean,
  // game, web, datastore or import (from a backup)
  source: String,
  deletedAt: Date,
  deletedBy: Number,
  updatedAt: Date,
});
infractionSchema.index({ universeId: 1, infractionId: 1 }, { unique: true });
infractionSchema.index({ universeId: 1, targetId: 1, time: -1 });
// For the Insights page and exports, which go by time
infractionSchema.index({ universeId: 1, time: -1, _id: -1 });
// For the ban list worked out from the infractions
infractionSchema.index({ universeId: 1, type: 1, targetId: 1, time: -1 });

// Kept with the long-term history (see bot/db.js)
module.exports = archive.model('srxinfractions', infractionSchema);
