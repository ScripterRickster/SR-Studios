const mongoose = require('mongoose');

module.exports = mongoose.model(
  'guildconfigs',
  new mongoose.Schema({
    guildId: { type: String, required: true, unique: true },
    // channel type (see CHANNEL_TYPES in utils/guildConfig.js) -> channel ID
    channels: { type: Map, of: String, default: {} },
    ticketCategoryId: String,
    supportRoleId: String,
    verifiedRoleIds: { type: [String], default: [] },
    suggestionTags: { type: [String], default: [] },
  })
);
