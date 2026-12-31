// Notes staff write about players, which only staff who may see notes get to read: on the player's page of the web panel,
// and on the panel in the game. The game keeps the real ones in its DataStore and reports them here.
const crypto = require('node:crypto');
const SrxNote = require('../../models/SrxNote');
const access = require('./access');
const { findUser, checkSupported, checkQueue, queueAction, serversWarning } = require('./actions');
const records = require('./records');
const { RequestError, isObject, parseId, isGuid, typedStaffText, reportedStaffText } = require('./validate');

// Notes of a player that are shown, which is also how many the game keeps of one
const MAX_NOTES = 100;
// Notes read from a player's entry in the game's DataStore
const MAX_READ = 500;
const NOT_ALLOWED = "Your rank can't use notes in this experience, or they're turned off in the game.";

// ---------- what games send ----------

// A note as a game sends it ({ id, text, staffId, time, source }), or null when it isn't one
function cleanNote(item) {
  const text = reportedStaffText(item?.text);
  if (!isObject(item) || !isGuid(item.id) || !text) return null;
  return {
    noteId: item.id,
    text,
    staffId: parseId(item.staffId),
    time: records.gameTime(item.time),
    source: item.source === 'web' ? 'web' : 'game',
  };
}

// Adds a note about `targetId` that the game has. Notes don't change, so of one that's here already it's only kept that the
// game has it too: one from the website still says what was typed, and one that was deleted stays deleted.
const noteUpsert = (universeId, targetId, note, now) => ({
  updateOne: { filter: { universeId, noteId: note.noteId }, update: { $setOnInsert: { ...note, targetId }, $set: { updatedAt: now } }, upsert: true },
});

// Deletes a note that was deleted in the game. If someone deleted it on the website before, this counts instead, so it
// isn't brought back when a game server couldn't find it any more (see restoreNote in records.js). It's remembered of notes
// that aren't here too: the server it was written in may only report it after this.
const noteDeletion = (universeId, targetId, noteId, staffId, now) => ({
  updateOne: {
    filter: { universeId, noteId },
    update: { $set: { deletedAt: now, ...(staffId ? { deletedBy: staffId } : {}) }, $setOnInsert: { targetId, source: 'game', updatedAt: now } },
    upsert: true,
  },
});

// The writes for one of the events games send: { op: "create", targetId, note } or { op: "delete", targetId, noteId,
// staffId }. There are none for one that can't be read.
function eventWrites(universeId, event, now) {
  const targetId = parseId(event?.targetId);
  if (!targetId) return [];
  if (event.op === 'delete') return isGuid(event.noteId) ? [noteDeletion(universeId, targetId, event.noteId, parseId(event.staffId), now)] : [];
  const note = event.op === 'create' ? cleanNote(event.note) : null;
  return note ? [noteUpsert(universeId, targetId, note, now)] : [];
}

// Saves events games sent, with the writes for them (from eventWrites). Returns the same as records.writeRows.
async function saveEvents(universeId, events, writes) {
  const written = await records.writeRows('notes', universeId, writes);
  await records.forgetNotes(universeId, events.filter((event) => event?.op === 'delete' && isGuid(event.noteId)).map((event) => event.noteId));
  return written;
}

// Saves the notes the game has about a player (from cleanNote). Returns the same as records.writeRows.
const saveNotes = (universeId, targetId, notes, now) =>
  records.writeRows('notes', universeId, notes.map((note) => noteUpsert(universeId, targetId, note, now)));

// The notes in a player's PLAYERNOTES entry ({ [note ID]: { Text, StaffMemberID, Time, Source } })
const parseDataStoreNotes = (value) =>
  records
    .dataStoreRecords(value, MAX_READ)
    .map(([id, record]) => cleanNote({ id, text: record.Text, staffId: record.StaffMemberID, time: record.Time }))
    .filter(Boolean)
    .map((note) => ({ ...note, source: 'datastore' }));

// ---------- the panel ----------

// A stored note as the panel gets it. `names` has the staff who write them, and `own` says whether the viewer did.
const noteJson = (note, names, viewerId) => ({
  id: note.noteId,
  text: note.text ?? '',
  staffId: note.staffId ?? null,
  staffName: names.get(note.staffId)?.username ?? null,
  time: note.time ?? 0,
  source: note.source ?? 'game',
  own: note.staffId === viewerId,
});

const forbidden = (message) => new RequestError(403, 'forbidden', message);
const noteNotFound = () => new RequestError(404, 'not_found', "That note doesn't exist or has already been deleted.");

// The notes about a player, newest first, as someone gets to see them. Like infractions, they're read from the game's
// DataStore first when there's an Open Cloud key for that. Returns { notes, warning }, with no notes (null) for people who
// can't see them.
async function notesFor({ experience, permissions, user }, userId) {
  if (!permissions.notes) return { notes: null, warning: null };
  const { universeId } = experience;
  const wasRead = await records.readDataStore(experience, 'PLAYERNOTES', userId, (value) => saveNotes(universeId, userId, parseDataStoreNotes(value), new Date()));
  const rows = await SrxNote.find({ universeId, targetId: userId, deletedAt: null }).sort({ time: -1, _id: -1 }).limit(MAX_NOTES).lean();
  const names = await access.orEmpty(access.getUsers(rows.map((note) => note.staffId).filter(Boolean)));
  return {
    notes: rows.map((note) => noteJson(note, names, user.userId)),
    warning: wasRead === false ? "The game's DataStore couldn't be read, so these notes come from the SRX records." : null,
  };
}

// Adds a note about a player (by username or user ID), here straight away and in the game with an action. It can be about
// anyone, whatever their rank: it does nothing to them. Returns { note, action, warning }, or throws a RequestError with a
// message for whoever writes it.
async function addNote(context, player, text, { via = 'web' } = {}) {
  const { experience, permissions, user } = context;
  const { universeId } = experience;
  if (!permissions.notes) throw forbidden(NOT_ALLOWED);
  checkSupported(experience, 'addNote');
  const typed = typedStaffText(text, 'The note');
  const target = await findUser(player);
  await checkQueue(universeId);
  // The game wouldn't take it, so it'd be gone again in a moment
  if ((await SrxNote.countDocuments({ universeId, targetId: target.userId, deletedAt: null })) >= MAX_NOTES) {
    throw new RequestError(409, 'full', `This player has ${MAX_NOTES} notes already, which is the most they can have. Delete one of them first.`);
  }
  if (!(await records.hasRoom('notes', universeId))) {
    throw new RequestError(409, 'storage_full', "This experience has as many notes as the web panel can keep, so it can't add more.");
  }

  const now = new Date();
  const note = {
    universeId,
    noteId: crypto.randomUUID().toUpperCase(),
    targetId: target.userId,
    text: typed,
    staffId: user.userId,
    time: Math.floor(now.getTime() / 1000),
    source: 'web',
    updatedAt: now,
  };
  await SrxNote.create(note);
  records.countStored('notes', universeId, 1);
  const { noteId } = note;
  const action = await queueAction(context, { type: 'addNote', target, params: { noteId, text: typed }, createdAt: now, via }).catch(async (err) => {
    // It would never get to the game then
    await SrxNote.deleteOne({ universeId, noteId }).catch(() => {});
    throw err;
  });
  return {
    note: noteJson(note, new Map([[user.userId, user]]), user.userId),
    action: records.webAction(action),
    warning: await serversWarning(universeId, 'your note will be in the game too'),
  };
}

// Deletes a note about the player with `userId`, here straight away and in the game with an action: one's own, or anyone's
// with the permission for that. Returns the action as the panel shows it.
async function deleteNote(context, userId, noteId, { via = 'web' } = {}) {
  const { experience, permissions, user } = context;
  const { universeId } = experience;
  if (!permissions.notes) throw forbidden(NOT_ALLOWED);
  checkSupported(experience, 'deleteNote');
  const targetId = parseId(userId);
  const note = targetId && isGuid(noteId) ? await SrxNote.findOne({ universeId, noteId, targetId, deletedAt: null }).lean() : null;
  if (!note) throw noteNotFound();
  if (note.staffId !== user.userId && !permissions.deleteNotes) throw forbidden('You can only delete your own notes in this experience.');
  await checkQueue(universeId);

  const now = new Date();
  const { modifiedCount } = await SrxNote.updateOne({ _id: note._id, deletedAt: null }, { $set: { deletedAt: now, deletedBy: user.userId } });
  if (!modifiedCount) throw noteNotFound();
  const names = await access.orEmpty(access.getUsers([targetId]));
  const target = { userId: targetId, username: names.get(targetId)?.username ?? null };
  const action = await queueAction(context, { type: 'deleteNote', target, params: { noteId }, createdAt: now, via }).catch(async (err) => {
    // It would stay in the game then, so it stays here too
    await SrxNote.updateOne({ _id: note._id, deletedAt: now }, { $unset: { deletedAt: 1, deletedBy: 1 } }).catch(() => {});
    throw err;
  });
  return records.webAction(action);
}

module.exports = { NOT_ALLOWED, cleanNote, eventWrites, saveEvents, saveNotes, notesFor, addNote, deleteNote };
