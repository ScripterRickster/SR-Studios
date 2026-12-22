const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  discordId: { type: String, required: true, unique: true },
  robloxId: { type: String, required: true },
  robloxUsername: String,
  robloxDisplayName: String,
  verifiedAt: Date,
});
// Website log-ins with a Roblox account use the Discord account most recently linked to it
schema.index({ robloxId: 1, verifiedAt: -1 });

module.exports = mongoose.model('robloxlinks', schema);
