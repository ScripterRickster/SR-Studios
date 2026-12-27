const { Types } = require('mongoose');
const SrxInfraction = require('../../models/SrxInfraction');

// Every infraction of an experience, for the panel's Infractions page

// The infractions SRX makes. A game's own commands can have others, which are found as OTHER.
const TYPES = ['Ban', 'Unban', 'Kick', 'Warn'];
const OTHER = 'Other';
// How long the database can take to find a page of them, in ms
const MAX_QUERY_TIME = 20 * 1000;
// Where a page starts: "<time of the last infraction, in Unix seconds>_<its _id>"
const CURSOR = /^(\d{1,15})_([a-f0-9]{24})$/;

// A cursor from the Infractions page as { time, id }, or null when it isn't one
function parseCursor(text) {
  const match = typeof text === 'string' ? CURSOR.exec(text) : null;
  return match ? { time: Number(match[1]), id: new Types.ObjectId(match[2]) } : null;
}

// Infractions of `types` (from TYPES and OTHER)
function typeFilter(types) {
  if (!types.includes(OTHER)) return { type: { $in: types } };
  const without = TYPES.filter((type) => !types.includes(type));
  return without.length ? { type: { $nin: without } } : {};
}

// A page of an experience's infractions, newest first: those of `types` that `userId` got or gave (everyone's without
// one), from `before` (a parsed cursor) on. Returns { infractions, nextCursor }.
async function findInfractions(universeId, { types, userId = null, before = null, limit }) {
  const rows = await SrxInfraction.find({
    universeId,
    deletedAt: null,
    ...typeFilter(types),
    ...(userId ? { $or: [{ targetId: userId }, { staffId: userId }] } : {}),
    ...(before ? { time: { $lte: before.time }, $nor: [{ time: before.time, _id: { $gte: before.id } }] } : {}),
  })
    .sort({ time: -1, _id: -1 })
    .limit(limit + 1)
    .maxTimeMS(MAX_QUERY_TIME)
    .lean();
  const infractions = rows.slice(0, limit);
  const last = infractions[infractions.length - 1];
  return { infractions, nextCursor: rows.length > limit ? `${last.time}_${last._id}` : null };
}

module.exports = { TYPES: [...TYPES, OTHER], parseCursor, findInfractions };
