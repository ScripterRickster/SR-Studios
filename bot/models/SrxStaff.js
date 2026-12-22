const mongoose = require('mongoose');

// A staff member of a connected experience, as last reported by one of its game servers
const staffSchema = new mongoose.Schema({
  universeId: { type: Number, required: true },
  userId: { type: Number, required: true },
  username: String,
  displayName: String,
  rankId: Number,
  rankName: String,
  rankColour: String,
  canUsePanel: Boolean,
  isStaff: Boolean,
  // The panel theme they picked in-game. An empty assetId means no theme.
  theme: { assetId: String, transparency: Number },
  uiVersion: String,
  lastSeenAt: Date,
});
staffSchema.index({ universeId: 1, userId: 1 }, { unique: true });
// For finding the experiences someone is staff in
staffSchema.index({ userId: 1 });

module.exports = mongoose.model('srxstaff', staffSchema);
