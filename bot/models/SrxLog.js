const mongoose = require('mongoose');
const { archive } = require('../db');

const RETENTION_SECONDS = 30 * 24 * 60 * 60;

// An entry of a connected experience's logs, sent by its game servers (SRX's own messages, moderation, players caught by
// the anti-exploit, help tickets, joins and leaves, and chat) or written by the website for actions taken on the web panel
const logSchema = new mongoose.Schema({
  universeId: { type: Number, required: true },
  // The ID the game gave the entry (a GUID), or "web-<action ID>" for an action taken on the web panel
  id: { type: String, required: true },
  // system, moderation, security, helptickets, joins or chat
  category: { type: String, required: true },
  // What happened within the category, like "command" or "join"
  kind: String,
  // info, warning or error
  level: String,
  at: { type: Date, required: true },
  message: String,
  // How many times it happened (SRX groups its messages repeated within a minute)
  count: Number,
  // Who did it, and who it was done to
  actor: { userId: Number, username: String },
  target: { userId: Number, username: String },
  command: String,
  args: mongoose.Schema.Types.Mixed,
  // Whether a moderation action worked. Unset while an action from the web panel waits for a game server.
  ok: Boolean,
  error: String,
  source: String,
  details: mongoose.Schema.Types.Mixed,
  // For requests for help: when staff took it, so the insights count that once
  answeredAt: Date,
  // The game server that sent it. Unset for actions taken on the web panel.
  jobId: String,
  placeId: Number,
  receivedAt: Date,
});
// Sent again after a retry, an entry is still only stored once
logSchema.index({ universeId: 1, id: 1 }, { unique: true });
// MongoDB deletes entries 30 days after they happened
logSchema.index({ at: 1 }, { expireAfterSeconds: RETENTION_SECONDS });
// For the Logs page, newest first: everything, by category, by player and by server
logSchema.index({ universeId: 1, at: -1, _id: -1 });
logSchema.index({ universeId: 1, category: 1, at: -1, _id: -1 });
logSchema.index({ universeId: 1, 'actor.userId': 1, at: -1, _id: -1 });
logSchema.index({ universeId: 1, 'target.userId': 1, at: -1, _id: -1 });
logSchema.index({ universeId: 1, jobId: 1, at: -1, _id: -1 });

// Kept with the long-term history (see bot/db.js)
module.exports = archive.model('srxlogs', logSchema);
