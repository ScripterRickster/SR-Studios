// Which experiences can use the web panel. All of them can, until the owner of this website turns it off for one at
// /srx/admin: its owner and staff can't open it any more, its game servers are told to wait, and it can't be connected
// again. Nothing it has stored is deleted, so turning the panel back on picks up where it left off.
const SrxBlock = require('../../models/SrxBlock');
const SrxExperience = require('../../models/SrxExperience');
const { RequestError, parseId, escapeRegExp } = require('./validate');

// How long the turned off experiences are remembered, so checking each request doesn't reach the database
const REMEMBER_FOR = 60 * 1000;
// What the website owner sees of an experience. Not its settings, keys, staff, players or records.
const LISTED = 'universeId name rootPlaceId creator connectedBy connectedAt lastHeartbeatAt version servers.lastSeen servers.playerCount';

let remembered = null;
let loading = null;
// Goes up whenever the panel is turned on or off, so a lookup that was already running can't bring the old list back
let generation = 0;

function forget() {
  generation += 1;
  remembered = null;
}

async function load() {
  for (;;) {
    const mine = generation;
    const ids = new Set((await SrxBlock.find({}, { universeId: 1 }).lean()).map((block) => block.universeId));
    if (mine === generation) {
      remembered = { ids, expiresAt: Date.now() + REMEMBER_FOR };
      return ids;
    }
  }
}

// The universe IDs of the experiences the panel is turned off for, as a Set
async function turnedOffIds() {
  if (remembered && remembered.expiresAt > Date.now()) return remembered.ids;
  loading ??= load().finally(() => {
    loading = null;
  });
  return loading;
}

const isTurnedOff = async (universeId) => (await turnedOffIds()).has(universeId);

const notListed = () => new RequestError(404, 'not_found', "That experience isn't connected to the SRX Web Panel.");

// Turns the panel off for a connected experience. Returns { experience, block } (see listExperiences).
async function turnOff(universeId, by) {
  const experience = await SrxExperience.findOne({ universeId }).select(LISTED).lean();
  if (experience) {
    const { name, rootPlaceId, creator } = experience;
    try {
      await SrxBlock.updateOne(
        { universeId },
        { $setOnInsert: { name, rootPlaceId, creator, turnedOffBy: by, turnedOffAt: new Date() } },
        { upsert: true }
      );
    } catch (err) {
      // Turned off twice at the same moment
      if (err.code !== 11000) throw err;
    }
    forget();
  }
  const block = await SrxBlock.findOne({ universeId }).lean();
  if (!block) throw notListed();
  return { experience, block };
}

// Turns the panel back on. `experience` is null when it was disconnected in the meantime, so there's nothing to list.
async function turnOn(universeId) {
  const { deletedCount } = await SrxBlock.deleteOne({ universeId });
  forget();
  const experience = await SrxExperience.findOne({ universeId }).select(LISTED).lean();
  if (!experience && !deletedCount) throw notListed();
  return { experience, block: null };
}

// Text in any of `fields`, or an experience's or its creator's ID
function searchFilter(search, fields) {
  if (!search) return {};
  const pattern = { $regex: escapeRegExp(search), $options: 'i' };
  const id = parseId(search);
  return { $or: [...fields.map((field) => ({ [field]: pattern })), ...(id ? [{ universeId: id }, { 'creator.id': id }] : [])] };
}

// Every connected experience, newest connection first, as { experience, block } (`block` is null while it can use the
// panel). Ones that were disconnected while turned off come before the first page, without an `experience`. `access`
// ("on" or "off") and `search` narrow them down, and `before` is the nextCursor of the page before.
async function listExperiences({ search, access, before, limit }) {
  const blocks = new Map((await SrxBlock.find().lean()).map((block) => [block.universeId, block]));
  const off = [...blocks.keys()];
  const found = await SrxExperience.find({
    ...searchFilter(search, ['name', 'creator.name', 'connectedBy.username']),
    ...(access ? { universeId: access === 'off' ? { $in: off } : { $nin: off } } : {}),
    ...(before ? { _id: { $lt: before } } : {}),
  })
    .select(LISTED)
    .sort({ _id: -1 })
    .limit(limit + 1)
    .lean();
  const page = found.slice(0, limit);
  const items = page.map((experience) => ({ experience, block: blocks.get(experience.universeId) ?? null }));
  if (off.length && !before && access !== 'on') {
    const connected = await SrxExperience.distinct('universeId', { universeId: { $in: off } });
    const gone = await SrxBlock.find({ ...searchFilter(search, ['name', 'creator.name']), universeId: { $nin: connected } })
      .sort({ _id: -1 })
      .lean();
    items.unshift(...gone.map((block) => ({ experience: null, block })));
  }
  return { items, nextCursor: found.length > limit ? String(page[limit - 1]._id) : null };
}

// How many experiences are connected, and how many the panel is turned off for
async function countExperiences() {
  const [connected, turnedOff] = await Promise.all([SrxExperience.countDocuments(), SrxBlock.countDocuments()]);
  return { connected, turnedOff };
}

module.exports = { isTurnedOff, turnedOffIds, turnOff, turnOn, listExperiences, countExperiences };
