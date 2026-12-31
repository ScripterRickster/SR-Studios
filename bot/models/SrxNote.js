const mongoose = require('mongoose');
const { archive } = require('../db');

// A note staff wrote about a player of a connected experience, which only staff can see. The game keeps the real ones in
// its DataStore and reports them here; ones written on the website are added here first and then sent to the game.
const noteSchema = new mongoose.Schema({
  universeId: { type: Number, required: true },
  // A GUID, the same as in the game's DataStore
  noteId: { type: String, required: true },
  // The player it's about
  targetId: { type: Number, required: true },
  // Notes don't change once they're written. One from the website stays as it was typed, while the game has what Roblox's
  // filter made of it.
  text: String,
  staffId: Number,
  // Unix seconds
  time: Number,
  // game, web, datastore or import (from a backup)
  source: String,
  // What a deleted note said is deleted too, once it's gone in the game as well (see forgetNotes in web/srx/records.js)
  deletedAt: Date,
  deletedBy: Number,
  // When the game last said that it has the note, or when it was written on the website
  updatedAt: Date,
});
noteSchema.index({ universeId: 1, noteId: 1 }, { unique: true });
// For a player's notes, newest first
noteSchema.index({ universeId: 1, targetId: 1, time: -1, _id: -1 });
// For exports, which go by time
noteSchema.index({ universeId: 1, time: -1, _id: -1 });

// Kept with the long-term history (see bot/db.js)
module.exports = archive.model('srxnotes', noteSchema);
