const mongoose = require('mongoose');

const transcriptMessageSchema = new mongoose.Schema(
  {
    authorId: String,
    authorName: String,
    avatarUrl: String,
    bot: Boolean,
    content: String,
    attachments: [{ _id: false, name: String, url: String }],
    embeds: [
      {
        _id: false,
        title: String,
        description: String,
        fields: [{ _id: false, name: String, value: String }],
      },
    ],
    createdAt: Date,
  },
  { _id: false }
);

const ticketSchema = new mongoose.Schema({
  guildId: { type: String, required: true },
  channelId: { type: String, required: true, unique: true },
  channelName: String,
  type: { type: String },
  reason: String,
  openerId: { type: String, index: true },
  openedAt: { type: Date, default: Date.now },
  claimedById: String,
  closedById: String,
  closedAt: Date,
  closeReason: String,
  // When the bot found that the person who opened the ticket had left the server, and said so in the ticket. The
  // ticket is then closed automatically.
  ownerLeftAt: Date,
  // Everyone who took part in the ticket. Only they can view its transcript.
  participants: [{ _id: false, userId: String, name: String }],
  // Only saved when the ticket is closed with a transcript
  transcript: { type: [transcriptMessageSchema], default: undefined },
  // Set when the ticket is closed. MongoDB deletes the ticket, transcript included, at this time.
  expiresAt: { type: Date, expires: 0 },
});
// For listing the tickets someone took part in on the website
ticketSchema.index({ 'participants.userId': 1 });

module.exports = mongoose.model('tickets', ticketSchema);
