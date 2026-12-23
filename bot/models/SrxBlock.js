const mongoose = require('mongoose');

// An experience the website owner turned the SRX Web Panel off for (see web/srx/webAccess.js). Kept apart from the
// connected experiences, so disconnecting one and connecting it again doesn't turn the panel back on.
const blockSchema = new mongoose.Schema({
  universeId: { type: Number, required: true, unique: true },
  // As they were when the panel was turned off, for when the experience isn't connected any more
  name: String,
  rootPlaceId: Number,
  creator: { type: { type: String }, id: Number, name: String },
  turnedOffBy: { robloxId: String, discordId: String, username: String },
  turnedOffAt: Date,
});

module.exports = mongoose.model('srxblocks', blockSchema);
