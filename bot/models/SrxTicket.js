const mongoose = require('mongoose');
const { archive } = require('../db');

const answerSchema = new mongoose.Schema(
  {
    // A GUID, the same as in the game's DataStore
    id: String,
    staffId: Number,
    staffName: String,
    text: String,
    // For answers from the website: what the player saw, when Roblox's filter changed it
    shown: String,
    at: Date,
    // game, web or discord
    source: String,
    // sent, or for answers from the website also waiting (for a game server to send it) or failed (with the error)
    state: String,
    error: String,
  },
  { _id: false }
);

// A help ticket of a connected experience: a player reporting another one, which staff answer in the game, on the web
// panel or on Discord. The game keeps the real ones in its DataStore and reports each one here whenever it changes.
const ticketSchema = new mongoose.Schema({
  universeId: { type: Number, required: true },
  // A GUID, the same as in the game's DataStore
  ticketId: { type: String, required: true },
  // Who sent it, and who it's about
  userId: { type: Number, required: true },
  username: String,
  targetId: Number,
  targetName: String,
  reason: String,
  evidence: String,
  notes: String,
  // open or closed
  status: String,
  createdAt: Date,
  answers: { type: [answerSchema], default: [] },
  closedAt: Date,
  closedBy: { userId: Number, username: String },
  updatedAt: Date,
  // 30 days after it was closed, or 90 days after the last thing that happened to an open one. The database deletes it at
  // this time.
  expiresAt: { type: Date, expires: 0 },
});
ticketSchema.index({ universeId: 1, ticketId: 1 }, { unique: true });
// For the list of open or closed ones, newest first
ticketSchema.index({ universeId: 1, status: 1, createdAt: -1, _id: -1 });

// Kept with the long-term history (see bot/db.js)
module.exports = archive.model('srxtickets', ticketSchema);
