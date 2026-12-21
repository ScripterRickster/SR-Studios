const mongoose = require('mongoose');

// A game server that sent a heartbeat in the last few minutes
const serverSchema = new mongoose.Schema(
  {
    jobId: String,
    placeId: Number,
    privateServer: Boolean,
    playerCount: Number,
    maxPlayers: Number,
    uptime: Number,
    version: String,
    panelVersion: String,
    // Roblox user IDs of the players in the server
    players: [Number],
    lastSeen: Date,
  },
  { _id: false }
);

// A Roblox experience (universe) connected to the SRX Web Panel by its owner
const experienceSchema = new mongoose.Schema({
  universeId: { type: Number, required: true, unique: true },
  name: String,
  rootPlaceId: Number,
  creator: { type: { type: String }, id: Number, name: String },
  connectedBy: { robloxId: String, username: String },
  connectedAt: Date,
  // Only a SHA-256 hash of the connection key is kept. The key itself is shown to the owner once.
  keyHash: String,
  keyPrefix: String,
  keyRotatedAt: Date,
  lastHeartbeatAt: Date,
  version: String,
  servers: { type: [serverSchema], default: [] },
  // The SRX settings sent by the game (ranks, rank binds, commands, themes, ...)
  config: mongoose.Schema.Types.Mixed,
  configHash: String,
  // When a different config was last stored. Staff records from before then aren't trusted for ranks.
  configUpdatedAt: Date,
  // Taken from the config so the experiences someone might be able to use the panel for can be found quickly
  bindUsers: [String],
  bindGroups: [Number],
  defaultPanelAccess: Boolean,
  openCloud: {
    // AES-256-GCM encrypted (see web/srx/crypto.js). Never sent to the browser.
    encryptedKey: String,
    last4: String,
    permissions: { bans: Boolean, datastores: Boolean, messaging: Boolean },
    updatedAt: Date,
  },
});
experienceSchema.index({ 'creator.type': 1, 'creator.id': 1 });
experienceSchema.index({ bindUsers: 1 });
experienceSchema.index({ bindGroups: 1 });
experienceSchema.index({ defaultPanelAccess: 1 }, { partialFilterExpression: { defaultPanelAccess: true } });

module.exports = mongoose.model('srxexperiences', experienceSchema);
