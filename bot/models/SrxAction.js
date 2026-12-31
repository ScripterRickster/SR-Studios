const mongoose = require('mongoose');

// Something done on the SRX Web Panel (ban, unban, kick, warn, announce, ...) waiting for, or done by, a game server
const actionSchema = new mongoose.Schema({
  universeId: { type: Number, required: true },
  type: { type: String, required: true },
  targetId: Number,
  targetName: String,
  params: mongoose.Schema.Types.Mixed,
  actor: { userId: Number, username: String },
  // "discord" when it was done with the buttons of a Discord alert. Unset for the web panel itself.
  via: String,
  // pending, claimed, completed or failed
  status: { type: String, default: 'pending' },
  attempts: { type: Number, default: 0 },
  // The game server (job ID) holding the lease, and until when
  claimedBy: String,
  leaseUntil: Date,
  result: mongoose.Schema.Types.Mixed,
  error: String,
  createdAt: { type: Date, default: Date.now },
  completedAt: Date,
  // A lookup that was deleted from the panel's list. What it found out about a ban is still used until it expires. Also set
  // on what's left of one that was waiting when its experience was disconnected (see dropWaitingActions in web/srx/records.js).
  hidden: Boolean,
  // Set when the action completes or fails. MongoDB deletes it at this time.
  expiresAt: { type: Date, expires: 0 },
});
actionSchema.index({ universeId: 1, status: 1, createdAt: 1 });
actionSchema.index({ universeId: 1, createdAt: -1 });
// For the ones a note was written with, as what it says is deleted from them too when it's deleted. Few have a note.
actionSchema.index({ universeId: 1, 'params.noteId': 1 }, { partialFilterExpression: { 'params.noteId': { $exists: true } } });

module.exports = mongoose.model('srxactions', actionSchema);
