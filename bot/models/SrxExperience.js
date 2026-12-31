const mongoose = require('mongoose');

// A game server that sent a heartbeat in the last few minutes
const serverSchema = new mongoose.Schema(
  {
    jobId: String,
    placeId: Number,
    // Sent by SRX 3.3.1 and later, except by reserved servers
    placeVersion: Number,
    privateServer: Boolean,
    playerCount: Number,
    maxPlayers: Number,
    uptime: Number,
    startedAt: Date,
    version: String,
    // Roblox user IDs of the players in the server
    players: [Number],
    // Hash of the SRX settings the server runs
    configHash: String,
    lastSeen: Date,
  },
  { _id: false }
);

// A config hash stored lately (see configWanted in web/srx/records.js)
const configHashSchema = new mongoose.Schema({ hash: String, firstSeenAt: Date }, { _id: false });
// The version a place is on, and the settings its servers run (see placeVersions in web/srx/records.js)
const placeVersionSchema = new mongoose.Schema({ placeId: Number, version: Number, since: Date, configHashes: [String] }, { _id: false });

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
  // The version each place is on, so servers from before an update don't bring back the settings and ranks it changed
  placeVersions: { type: [placeVersionSchema], default: undefined },
  // The last few config hashes stored, oldest first. Servers still running one of them don't get the stored config
  // replaced while other servers run it, so servers on different settings (during an update, or in places with their
  // own) don't swap it back and forth.
  configHashes: { type: [configHashSchema], default: undefined },
  // Taken from the config so the experiences someone might be able to use the panel for can be found quickly
  bindUsers: [String],
  bindGroups: [Number],
  defaultPanelAccess: Boolean,
  // Who can delete logs and infractions on the web panel besides the experience's owner, who picks it there: the lowest
  // rank that can, or "owner" for nobody else. Unset, nobody else can delete logs, and infractions go by the game's own
  // ManageInfractionRank.
  webPermissions: { deleteLogs: mongoose.Schema.Types.Mixed, manageInfractions: mongoose.Schema.Types.Mixed },
  openCloud: {
    // AES-256-GCM encrypted (see web/srx/crypto.js). Never sent to the browser.
    encryptedKey: String,
    last4: String,
    permissions: { bans: Boolean, datastores: Boolean, messaging: Boolean },
    updatedAt: Date,
  },
  // The Discord channel that staff alerts go to, as a webhook of our Discord app (see web/srx/alerts.js)
  discordAlerts: {
    webhookId: String,
    // AES-256-GCM encrypted, like the Open Cloud key. Never sent to the browser.
    encryptedToken: String,
    guildId: String,
    channelId: String,
    connectedBy: { robloxId: String, username: String },
    connectedAt: Date,
  },
});
experienceSchema.index({ 'creator.type': 1, 'creator.id': 1 });
experienceSchema.index({ bindUsers: 1 });
experienceSchema.index({ bindGroups: 1 });
experienceSchema.index({ defaultPanelAccess: 1 }, { partialFilterExpression: { defaultPanelAccess: true } });

module.exports = mongoose.model('srxexperiences', experienceSchema);
