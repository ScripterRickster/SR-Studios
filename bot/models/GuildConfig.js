const mongoose = require('mongoose');

module.exports = mongoose.model(
  'guildconfigs',
  new mongoose.Schema({
    guildId: { type: String, required: true, unique: true },
    // channel type (see CHANNEL_TYPES in utils/guildConfig.js) -> channel ID
    channels: { type: Map, of: String, default: {} },
    ticketCategoryId: String,
    supportRoleId: String,
    ticketTypes: { type: [{ _id: false, name: String, description: String }], default: [] },
    ticketPanel: { channelId: String, messageId: String },
    // how long closed tickets and their transcripts are kept
    transcriptRetentionDays: { type: Number, default: 30 },
    verifiedRoleIds: { type: [String], default: [] },
    // role members have until they verify; verifying takes it away and /force_unlink gives it back
    unverifiedRoleId: String,
  })
);
