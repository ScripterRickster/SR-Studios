const mongoose = require('mongoose');

module.exports = mongoose.model(
  'robloxlinks',
  new mongoose.Schema({
    discordId: { type: String, required: true, unique: true },
    robloxId: { type: String, required: true },
    robloxUsername: String,
    robloxDisplayName: String,
    verifiedAt: Date,
  })
);
