const SrxExperience = require('../../models/SrxExperience');
const SrxStaff = require('../../models/SrxStaff');
const SrxInfraction = require('../../models/SrxInfraction');
const SrxNote = require('../../models/SrxNote');
const SrxTicket = require('../../models/SrxTicket');
const SrxAction = require('../../models/SrxAction');
const SrxImportedLog = require('../../models/SrxImportedLog');
const { isArchiveConnected, isDown, reportDown, unlessDown } = require('../../db');
const { createCache } = require('./access');
const { logActionResult, logDeletion } = require('./logs');
const openCloud = require('./openCloud');
const { isObject, list, bool, parseId, parseInteger, clip, colour, assetId, fraction, isInfractionId, reportedStaffText } = require('./validate');

const MINUTE = 60 * 1000;
// A game server that hasn't sent a heartbeat for this long is taken off the list
const SERVER_TIMEOUT = 3 * MINUTE;
const LEASE = MINUTE;
const MAX_ATTEMPTS = 5;
const ACTION_RETENTION = 30 * 24 * 60 * MINUTE;
const RANK_LIMIT = 1_000_000;
// Infraction types that come from an action, with the name SRX gives them
const INFRACTION_TYPES = { ban: 'Ban', unban: 'Unban', kick: 'Kick', warn: 'Warn' };
// The web action types game servers can run. Games say which ones they run in their config; SRX 3.0 and 3.1 don't, and
// run the legacy ones.
const LEGACY_ACTIONS = ['ban', 'unban', 'kick', 'warn', 'announce', 'lookup', 'deleteInfraction'];
// The first SRX version with preset reasons, notes, help tickets and staff alerts on the web panel
const STAFF_TOOLS = [3, 5];
// The action types added since, with the first SRX version that can run them
const ADDED_ACTIONS = [
  { since: [3, 2], types: ['setRank', 'command'] },
  { since: STAFF_TOOLS, types: ['addNote', 'deleteNote', 'answerTicket', 'closeTicket'] },
];
const WEB_ACTIONS = [...LEGACY_ACTIONS, ...ADDED_ACTIONS.flatMap(({ types }) => types)];
// The ones with something in them that not everyone with the panel may read, with the permission that takes
const PRIVATE_ACTIONS = { addNote: 'notes', answerTicket: 'tickets' };
// The ones that a note or an answer has to hear the end of. Those are in the database with the history, and nothing else
// would ever put them right, so these actions are only over once they have (see finishAction).
const HISTORY_ACTIONS = ['addNote', 'deleteNote', 'answerTicket'];
// The ones that can't run before others about the same ticket or note are over, with the type of those. In another server
// they could get ahead of them: then the answer would fail, or the note would be saved after it was deleted.
const WAITS_FOR = { closeTicket: 'answerTicket', deleteNote: 'addNote' };
// Why the ones that were waiting when their experience was disconnected failed
const DISCONNECTED = 'The experience was disconnected before a game server sent it.';
// Parameters a cross-server command can have
const MAX_PARAMS = 12;
const USER_BIND = /^[A-Za-z0-9_]{1,20}$/;
// How long a reason typed on the panel can be, and a ban from there (in days). The game's preset reasons go by the same.
const MAX_REASON = 400;
const MAX_DAYS = 36_500;
// Preset reasons a game can have, and commands each of them can be for
const MAX_PRESETS = 50;
const MAX_PRESET_COMMANDS = 20;
// Config hashes remembered for each experience (see configWanted), and for the version each of its places is on
const MAX_CONFIG_HASHES = 5;
// Places of an experience whose version is kept track of (see placeVersions)
const MAX_PLACES = 200;
// Around an update, servers on the old and the new version can start in either order
const UPDATE_OVERLAP = 10 * MINUTE;
// Rows an experience can have stored. Past these, rows it already has are still updated, but no new ones are added.
const MAX_STORED = { infractions: 250_000, staff: 5000, importedLogs: 100_000, notes: 50_000, tickets: 20_000 };
// Stored rows are counted at most every 10 minutes. In between, rows added are added to the count.
const STORED_COUNT_TTL = 10 * MINUTE;
// "Permanent", "7 Days", or "7 Day(s)" as SRX V3's Ban command writes it, with decimals allowed ("0.5 Day(s)")
const BAN_DURATION = /^(\d+(?:\.\d+)?|\.\d+)\s*day(?:s|\(s\))?$/i;
// Longer bans are taken as permanent (and would be past the dates JavaScript can hold)
const MAX_BAN_DAYS = 1_000_000;

const rankId = (value) => parseInteger(value, -RANK_LIMIT, RANK_LIMIT);
const unixNow = () => Math.floor(Date.now() / 1000);
// Ignores E11000 errors from two servers saving the same thing at the same time
const ignoreDuplicates = (err) => {
  if (err.code === 11000 || err.writeErrors?.every((writeError) => writeError.code === 11000)) return;
  throw err;
};
// The result of a bulk write that only failed on duplicates, for its counts
const resultDespiteDuplicates = (err) => {
  ignoreDuplicates(err);
  return err.result ?? null;
};

// ---------- how many rows an experience has stored ----------

const storedCounts = createCache(10_000);
const STORED_MODELS = { infractions: SrxInfraction, staff: SrxStaff, importedLogs: SrxImportedLog, notes: SrxNote, tickets: SrxTicket };

// Whether an experience can add more rows of `kind` (one of MAX_STORED)
async function hasRoom(kind, universeId) {
  const stored = await storedCounts.remember(`${kind}:${universeId}`, STORED_COUNT_TTL, async () => ({
    count: await STORED_MODELS[kind].countDocuments({ universeId }),
  }));
  return stored.count < MAX_STORED[kind];
}

// Keeps a counted number of rows up to date with rows added (or taken away)
function countStored(kind, universeId, change) {
  const entry = storedCounts.peek(`${kind}:${universeId}`);
  if (entry && change) entry.value.count = Math.max(0, entry.value.count + change);
}

// Does bulk writes. Returns how many rows were new, and the writes that failed because someone else added the same row at the
// same moment. (With the driver: Mongoose puts more than 10 writes in another order, so its errors point at the wrong ones.)
async function tryWrites(model, writes) {
  try {
    return { added: (await model.collection.bulkWrite(writes, { ordered: false })).upsertedCount, duplicates: [] };
  } catch (err) {
    const failed = [].concat(err.writeErrors ?? []);
    if (!failed.length || failed.some(({ code }) => code !== 11000)) throw err;
    return { added: err.result?.upsertedCount ?? 0, duplicates: failed.map(({ index }) => writes[index]) };
  }
}

// Writes updates to an experience's rows of `kind`. Once it has as many as it can store, the ones it has are still updated
// but no new ones are added. Returns { full, added }: whether that's the case, and how many were new.
async function writeRows(kind, universeId, ops) {
  if (!ops.length) return { full: false, added: 0 };
  const full = ops.some((op) => op.updateOne?.upsert) && !(await hasRoom(kind, universeId));
  const writes = full ? ops.map((op) => (op.updateOne?.upsert ? { updateOne: { ...op.updateOne, upsert: false } } : op)) : ops;
  const first = await tryWrites(STORED_MODELS[kind], writes);
  // Once more, now that those rows are there to be updated: MongoDB does that by itself, but Azure DocumentDB doesn't
  const again = first.duplicates.length ? await tryWrites(STORED_MODELS[kind], first.duplicates) : { added: 0 };
  const added = first.added + again.added;
  countStored(kind, universeId, added);
  return { full, added };
}

// ---------- the settings a game sends ----------

function cleanRank(rank) {
  const id = rankId(rank?.id);
  if (!isObject(rank) || id === null) return null;
  return { id, name: clip(rank.name, 50) || `Rank ${id}`, colour: colour(rank.colour), canUsePanel: bool(rank.canUsePanel), isStaff: bool(rank.isStaff) };
}

function cleanUserBind(bind) {
  const rank = rankId(bind?.rank);
  const user = typeof bind?.user === 'number' ? String(bind.user) : bind?.user;
  return rank !== null && typeof user === 'string' && USER_BIND.test(user) ? { user, rank } : null;
}

// Either a minimum rank in the group (0-255) or a specific role in it, by role ID
function cleanGroupBind(bind) {
  const groupId = parseId(bind?.groupId);
  const rank = rankId(bind?.rank);
  if (!groupId || rank === null) return null;
  const roleId = parseId(bind.roleId);
  if (roleId) return { groupId, rank, roleId };
  const minGroupRank = parseInteger(bind.minGroupRank, 0, 255);
  return minGroupRank === null ? null : { groupId, rank, minGroupRank };
}

// A parameter of a cross-server command, which the web panel fills in. Ones without a name, or with a name that can't be
// a key of the arguments sent to games (with dots or a leading $, which the database takes for paths and operators, or
// __proto__), are left out.
function cleanParam(param) {
  const name = clip(param?.name, 32);
  if (!isObject(param) || !name || name.includes('.') || name.startsWith('$') || name === '__proto__') return null;
  const user = bool(param.user);
  return {
    name,
    description: clip(param.description, 200),
    required: bool(param.required),
    user,
    ...(user ? { requireLower: bool(param.requireLower), anyRank: bool(param.anyRank) } : {}),
  };
}

// A command's parameters, in the order players fill them in, each name once
function cleanParams(value) {
  const params = new Map();
  for (const param of list(value, MAX_PARAMS).map(cleanParam)) if (param && !params.has(param.name)) params.set(param.name, param);
  return [...params.values()];
}

// Cross-server commands also have their description and parameters, so the web panel can run them
function cleanCommand(command) {
  const name = clip(command?.name, 50);
  const level = rankId(command?.level);
  if (!name || level === null) return null;
  const cleaned = { name, level, lockToRank: bool(command.lockToRank), crossServer: bool(command.crossServer) };
  if (!cleaned.crossServer) return cleaned;
  return { ...cleaned, description: clip(command.description, 200), params: cleanParams(command.params) };
}

// The web action types the game can run: the known ones it lists, or the legacy ones when it doesn't list them
function cleanActions(value) {
  if (!Array.isArray(value)) return [...LEGACY_ACTIONS];
  const listed = list(value, 50);
  return WEB_ACTIONS.filter((type) => listed.includes(type));
}

// The web action types an experience's game can run. Configs stored before games listed them are from SRX 3.0 or 3.1.
const gameActions = (experience) => (Array.isArray(experience.config?.actions) ? experience.config.actions : LEGACY_ACTIONS);

const cleanTheme = (theme) => (isObject(theme) ? { assetId: assetId(theme.assetId), transparency: fraction(theme.transparency) } : null);

// A reason staff can pick instead of typing one: { name, reason, days, commands }, with `days` null for permanent. One with
// a duration that can't be read is left out: taken as permanent, it'd ban people for good.
function cleanPreset(preset) {
  const name = clip(preset?.name, 50);
  if (!isObject(preset) || !name) return null;
  const days = preset.days == null ? null : parseInteger(preset.days, 1, MAX_DAYS);
  if (days === null && preset.days != null) return null;
  const commands = list(preset.commands, MAX_PRESET_COMMANDS).map((command) => clip(command, 50)).filter(Boolean);
  return { name, reason: clip(preset.reason, MAX_REASON, { multiline: true }) || name, days, commands: [...new Set(commands)] };
}

// The settings that came with SRX 3.5. They're null when the game doesn't send them, which leaves what they're for off.
const cleanStaffTools = ({ presetReasons, notes, tickets, alerts }) => ({
  presetReasons: Array.isArray(presetReasons) ? list(presetReasons, MAX_PRESETS).map(cleanPreset).filter(Boolean) : null,
  notes: isObject(notes) ? { enabled: bool(notes.enabled), minRank: rankId(notes.minRank), deleteRank: rankId(notes.deleteRank) } : null,
  tickets: isObject(tickets) ? { enabled: bool(tickets.enabled), minRank: rankId(tickets.minRank) } : null,
  alerts: isObject(alerts) ? { enabled: bool(alerts.enabled) } : null,
});

function cleanConfig(config) {
  const binds = isObject(config.rankBinds) ? config.rankBinds : {};
  return {
    actions: cleanActions(config.actions),
    ranks: list(config.ranks, 100).map(cleanRank).filter(Boolean),
    rankBinds: {
      users: list(binds.users, 1000).map(cleanUserBind).filter(Boolean),
      groups: list(binds.groups, 500).map(cleanGroupBind).filter(Boolean),
      defaultRank: rankId(binds.defaultRank) ?? 0,
    },
    // SaveRanks in SRXAdminSettings: whether rank changes are kept after the player leaves
    saveRanks: bool(config.saveRanks),
    commands: list(config.commands, 1000).map(cleanCommand).filter(Boolean),
    manageInfractionRank: rankId(config.manageInfractionRank),
    themes: list(config.themes, 100)
      .filter(isObject)
      .map((theme) => ({ name: clip(theme.name, 50), ...cleanTheme(theme) })),
    defaultTheme: cleanTheme(config.defaultTheme),
    datastoreName: clip(config.datastoreName, 50) || null,
    excludeAltsInBans: bool(config.excludeAltsInBans),
    ...cleanStaffTools(config),
  };
}

// Taken out of the config so the experiences someone might be able to use the panel for can be found with a query
function configIndex(config) {
  const panelRanks = new Set(config.ranks.filter((rank) => rank.canUsePanel).map((rank) => rank.id));
  return {
    bindUsers: [...new Set(config.rankBinds.users.filter((bind) => panelRanks.has(bind.rank)).map((bind) => bind.user.toLowerCase()))],
    bindGroups: [...new Set(config.rankBinds.groups.filter((bind) => panelRanks.has(bind.rank)).map((bind) => bind.groupId))],
    defaultPanelAccess: panelRanks.has(config.rankBinds.defaultRank),
  };
}

// ---------- servers from before an update ----------

// The version each place is on, as { placeId, version, since, configHashes } (when its first server started, and the
// settings its servers run), now that `server` checked in. Servers keep the version they started with, so the one that
// started last tells which version is published. Around an update they can start in either order, so then the higher
// version counts.
function placeVersions(experience, { placeId, placeVersion: version, startedAt, configHash }) {
  const places = Array.isArray(experience.placeVersions) ? experience.placeVersions : [];
  if (!version) return places;
  const current = places.find((place) => place.placeId === placeId);
  let since = startedAt;
  let configHashes = [configHash];
  if (current) {
    const later = startedAt - current.since;
    if (version === current.version) {
      if (later >= 0 && current.configHashes.includes(configHash)) return places;
      if (later >= 0) since = current.since;
      configHashes = [...new Set([...current.configHashes, configHash])].slice(-MAX_CONFIG_HASHES);
    } else if (later <= (version > current.version ? -UPDATE_OVERLAP : UPDATE_OVERLAP)) return places;
  }
  return [...places.filter((place) => place !== current), { placeId, version, since, configHashes }].slice(-MAX_PLACES);
}

// Whether a server runs settings that an update of its place replaced, by `places` from placeVersions. Servers that don't
// say which version they run (reserved ones, and SRX before 3.3.1) are from before an update when they started before the
// version their place is on.
function isOutdated(places, { placeId, placeVersion, startedAt, configHash }) {
  const current = places.find((place) => place.placeId === placeId);
  if (!current || current.configHashes.includes(configHash)) return false;
  return placeVersion ? placeVersion !== current.version : startedAt < current.since;
}

// ---------- which settings count ----------

// The config hashes an experience has stored lately ({ hash, firstSeenAt }, oldest first), including the stored one
function knownConfigHashes(experience) {
  const known = (Array.isArray(experience.configHashes) ? experience.configHashes : []).filter((item) => typeof item?.hash === 'string');
  if (experience.config && typeof experience.configHash === 'string' && !known.some((item) => item.hash === experience.configHash)) {
    known.push({ hash: experience.configHash, firstSeenAt: experience.configUpdatedAt ?? null });
  }
  return known;
}

// Whether the settings a game server runs should replace the stored ones. Settings never seen before always do. Ones seen
// lately only do once no other server (`others`: the ones that checked in lately) runs the stored ones. So while servers
// run different settings (like in places with their own), the newest stay stored instead of swapping with every heartbeat.
// Outdated servers stand for the settings their place has now: they make way for those (and no others), keep them while
// they're stored, and never bring back what the update replaced. That would give people back the access it took away. When
// only outdated ones are left, they do take the place of settings that nothing runs any more, like a test's.
function configWanted(experience, places, server, others) {
  if (!experience.config) return true;
  // Settings that an older copy of this website stored are missing what came with SRX 3.5, so they're asked for once more
  if (server.configHash === experience.configHash) return experience.config.notes === undefined && runsSince(server.version, STAFF_TOOLS);
  // Servers from before servers' config hashes were kept may be running the stored settings
  const runsStored = (other) => other.configHash == null || other.configHash === experience.configHash;
  const currentHashes = ({ placeId }) => places.find((place) => place.placeId === placeId).configHashes;
  if (isOutdated(places, server)) {
    return !currentHashes(server).includes(experience.configHash) && others.every((other) => isOutdated(places, other) && !runsStored(other));
  }
  if (!knownConfigHashes(experience).some((item) => item.hash === server.configHash)) return true;
  return !others.some((other) => {
    if (!isOutdated(places, other)) return runsStored(other);
    const current = currentHashes(other);
    return !current.includes(server.configHash) && (runsStored(other) || current.includes(experience.configHash));
  });
}

// The config hashes to keep once the settings with `hash` are stored
function rememberConfigHash(experience, hash, now) {
  const known = knownConfigHashes(experience);
  const firstSeenAt = known.find((item) => item.hash === hash)?.firstSeenAt ?? now;
  return [...known.filter((item) => item.hash !== hash), { hash, firstSeenAt }].slice(-MAX_CONFIG_HASHES);
}

// ---------- staff ----------

function cleanStaffEntry(entry) {
  const userId = parseId(entry?.userId);
  if (!userId) return null;
  return {
    userId,
    username: clip(entry.username, 20),
    displayName: clip(entry.displayName, 50),
    rankId: rankId(entry.rankId),
    rankName: clip(entry.rankName, 50),
    rankColour: colour(entry.rankColour),
    canUsePanel: bool(entry.canUsePanel),
    isStaff: bool(entry.isStaff),
    theme: cleanTheme(entry.theme),
  };
}

// The first `max` staff entries in a request, one per user (the last one counts)
function cleanStaffList(value, max) {
  const entries = new Map();
  for (const entry of list(value, max).map(cleanStaffEntry)) if (entry) entries.set(entry.userId, entry);
  return [...entries.values()];
}

// Entries for users who keep (or get) a staff record
const isStaffEntry = (entry) => entry.canUsePanel || entry.isStaff;

// The writes for a staff member a game server reported. Outdated servers (see isOutdated) can lower the rank on record, but
// not raise it or confirm it: they don't know who lost their rank in the update.
function staffWrites(universeId, entry, now, { upsert, outdated }) {
  const filter = { universeId, userId: entry.userId };
  if (!outdated) return [{ updateOne: { filter, update: { $set: { ...entry, lastSeenAt: now } }, upsert } }];
  const { rankId, rankName, rankColour, canUsePanel, isStaff, ...profile } = entry;
  return [
    { updateOne: { filter, update: { $set: profile } } },
    { updateOne: { filter: { ...filter, rankId: { $gt: rankId } }, update: { $set: { rankId, rankName, rankColour, canUsePanel, isStaff } } } },
  ];
}

// Saves staff reported by a game server. Users in `removed`, or no longer staff or able to use the panel, are deleted.
// Once the experience has as many staff records as it can store, only the ones it has are updated. Returns { full }:
// whether that's the case.
async function saveStaff(universeId, entries, removed, now, { outdated = false } = {}) {
  const keep = entries.filter(isStaffEntry);
  const drop = [...removed, ...entries.filter((entry) => !isStaffEntry(entry)).map((entry) => entry.userId)];
  const full = keep.length > 0 && !(await hasRoom('staff', universeId));
  const ops = keep.flatMap((entry) => staffWrites(universeId, entry, now, { upsert: !full, outdated }));
  if (drop.length) ops.push({ deleteMany: { filter: { universeId, userId: { $in: drop } } } });
  if (!ops.length) return { full };
  const result = await SrxStaff.bulkWrite(ops, { ordered: false }).catch(resultDespiteDuplicates);
  countStored('staff', universeId, (result?.upsertedCount ?? 0) - (result?.deletedCount ?? 0));
  return { full };
}

// ---------- infractions ----------

// Unix seconds from a game, or now if it's missing or impossible
function gameTime(value) {
  const time = typeof value === 'string' ? Number(value) : value;
  const now = unixNow();
  return Number.isFinite(time) && time > 0 && time < now + 24 * 60 * 60 ? Math.floor(time) : now;
}

// SRX writes ban durations as "Permanent", "<n> Days" or (SRX V3) "<n> Day(s)". Null when permanent or not understood.
function banSeconds(duration) {
  const match = typeof duration === 'string' ? BAN_DURATION.exec(duration.trim()) : null;
  const days = match ? Number(match[1]) : 0;
  return days > 0 && days <= MAX_BAN_DAYS ? Math.max(1, Math.round(days * 86400)) : null;
}

const banDuration = (durationDays) => (durationDays ? `${durationDays} Days` : 'Permanent');

// An infraction as a game sends it ({ id, type, reason, duration, staffId, time, deletable, source }), or null
function cleanInfraction(item, { maxText = 1000 } = {}) {
  if (!isObject(item) || !isInfractionId(item.id)) return null;
  return {
    infractionId: item.id,
    type: clip(item.type, 32) || 'Unknown',
    reason: clip(item.reason, maxText, { multiline: true }),
    duration: clip(item.duration, 64),
    staffId: parseId(item.staffId),
    time: gameTime(item.time),
    deletable: bool(item.deletable),
    source: clip(item.source, 16) || 'game',
  };
}

// The records in an SRX DataStore entry ({ [id]: { ... } }, as JSON text), as up to `max` [id, record] pairs
function dataStoreRecords(value, max) {
  let data = value;
  if (typeof value === 'string') {
    try {
      data = JSON.parse(value);
    } catch {
      return [];
    }
  }
  if (!isObject(data)) return [];
  return Object.entries(data)
    .slice(0, max)
    .filter(([, record]) => isObject(record));
}

// Gives `save` what the game's DataStore has on a player in `scope`, with an Open Cloud key that can read it. Returns
// whether that worked, or null without such a key.
async function readDataStore(experience, scope, userId, save) {
  const dataStore = experience.config?.datastoreName;
  const apiKey = experience.openCloud?.permissions?.datastores && dataStore ? openCloud.openCloudKey(experience) : null;
  if (!apiKey) return null;
  try {
    await save(await openCloud.getDataStoreEntry(apiKey, experience.universeId, dataStore, scope, String(userId)));
    return true;
  } catch (err) {
    console.error(`SRX Web Panel: reading ${scope} in ${experience.universeId} through Open Cloud failed:`, err.message);
    return false;
  }
}

// The infractions in a player's USERINFRACTIONS entry
const parseDataStoreInfractions = (value) =>
  dataStoreRecords(value, 500)
    .map(([id, record]) =>
      cleanInfraction({
        id: typeof record.InfractionID === 'string' ? record.InfractionID : id,
        type: record.InfractionType,
        reason: record.Reason,
        duration: record.Duration,
        staffId: record.StaffMemberID,
        time: record.InfractionTime,
        deletable: record.CanDelete,
        source: 'datastore',
      })
    )
    .filter(Boolean);

// What's stored of an infraction of `targetId` (from cleanInfraction)
function infractionFields(targetId, item, now) {
  const durationSeconds = item.type === 'Ban' ? banSeconds(item.duration) : null;
  return {
    ...item,
    targetId,
    durationSeconds,
    endsAt: durationSeconds ? new Date((item.time + durationSeconds) * 1000) : null,
    updatedAt: now,
  };
}

// Adds or updates infractions of `targetId`. Infractions deleted on the website stay deleted.
const infractionUpsert = (universeId, targetId, item, now) => ({
  updateOne: { filter: { universeId, infractionId: item.infractionId }, update: { $set: infractionFields(targetId, item, now) }, upsert: true },
});

// Writes infraction changes for an experience (from infractionUpsert, or deletions), see writeRows
const writeInfractions = (universeId, ops) => writeRows('infractions', universeId, ops);

const saveInfractions = (universeId, targetId, items, now) =>
  writeInfractions(universeId, items.map((item) => infractionUpsert(universeId, targetId, item, now)));

// ---------- notes and help tickets, as far as actions change them (see notes.js and helpTickets.js) ----------

// Marks an answer from the website as sent. `shown` is what the player saw, when Roblox's filter changed it.
const sentAnswer = (shown, now) => ({
  $set: { 'answers.$.state': 'sent', ...(shown ? { 'answers.$.shown': shown } : {}), updatedAt: now },
  $unset: { 'answers.$.error': 1 },
});

// How an answer went that a game server was asked to send. The ticket may have said so already, when the game reported it
// with the answer in it: then it was sent, even if the last try to do so again failed.
function settleAnswer({ universeId, params, result, error }, ok, now) {
  const { ticketId, answerId, text } = params;
  if (ok) {
    const shown = reportedStaffText(result?.shown);
    return SrxTicket.updateOne({ universeId, ticketId, 'answers.id': answerId }, sentAnswer(shown === text ? null : shown, now));
  }
  return SrxTicket.updateOne(
    { universeId, ticketId, answers: { $elemMatch: { id: answerId, state: 'waiting' } } },
    { $set: { 'answers.$.state': 'failed', 'answers.$.error': error === 'lease_expired' ? 'No game server sent it in time.' : error, updatedAt: now } }
  );
}

// A note that didn't make it to the game is gone from the website too, unless the game has said since that it has it. Then
// it only couldn't say how the action went. If it only says so later, the note is added again: that's why nothing is kept of
// it, unless someone had deleted it. Then it stays deleted, whatever becomes of that action.
async function undoNote({ universeId, params, createdAt }, now) {
  const note = { universeId, noteId: params.noteId, updatedAt: createdAt };
  const { deletedCount } = await SrxNote.deleteOne({ ...note, deletedAt: null });
  countStored('notes', universeId, -deletedCount);
  if (!deletedCount) await SrxNote.updateOne(note, { $set: { deletedAt: now }, $unset: { text: 1 } });
}

// A note that couldn't be deleted is still there, unless something else deleted it in the meantime. The website deletes a
// note at the same moment as it queues the action for it.
const restoreNote = ({ universeId, params, createdAt }) =>
  SrxNote.updateOne({ universeId, noteId: params.noteId, deletedAt: createdAt }, { $unset: { deletedAt: 1, deletedBy: 1 } });

// Once notes are deleted in the game too, what they said is deleted for good, also from the actions they were written with.
// That there was one is remembered, so nothing that still has it (an older backup, a server that's late) brings it back.
async function forgetNotes(universeId, noteIds) {
  if (!noteIds.length) return;
  await SrxNote.updateMany({ universeId, noteId: { $in: noteIds }, deletedAt: { $ne: null } }, { $unset: { text: 1 } });
  await SrxAction.updateMany({ universeId, type: 'addNote', 'params.noteId': { $in: noteIds } }, { $unset: { 'params.text': 1, 'result.shown': 1 } });
}

// A note that's gone in the game is gone here too, even if another game server said just before that it couldn't delete it
async function confirmDeletion({ universeId, params, actor }, now) {
  await SrxNote.updateOne({ universeId, noteId: params.noteId }, { $set: { deletedAt: now, deletedBy: actor?.userId ?? null } });
  await forgetNotes(universeId, [params.noteId]);
}

// ---------- actions ----------

// Whether a game server's SRX version (like "3.2.0", from X-SRX-Version) is `since` ([major, minor]) or newer. One it can't
// read counts as older.
function runsSince(version, [major, minor]) {
  const match = /^v?(\d+)\.(\d+)/.exec(typeof version === 'string' ? version.trim() : '');
  if (!match) return false;
  return Number(match[1]) > major || (Number(match[1]) === major && Number(match[2]) >= minor);
}

// The action types a game server on SRX `version` is too old for
const tooNewFor = (version) => ADDED_ACTIONS.filter(({ since }) => !runsSince(version, since)).flatMap(({ types }) => types);

// Actions a game server can claim: waiting, or claimed by a server that didn't finish them in time. While an
// experience's servers run different SRX versions, the older ones leave the actions they can't run to the others. While the
// history can't be reached, HISTORY_ACTIONS wait too: servers couldn't say how those went, so they'd go around until their
// attempts are used up.
function claimableFilter(universeId, now, version) {
  const left = [...tooNewFor(version), ...(isArchiveConnected() ? [] : HISTORY_ACTIONS)];
  return {
    universeId,
    attempts: { $lt: MAX_ATTEMPTS },
    $or: [{ status: 'pending' }, { status: 'claimed', leaseUntil: { $lt: now } }],
    ...(left.length ? { type: { $nin: left } } : {}),
  };
}

// Changes what an action that's over is about. An infraction or note of a failed action didn't happen (unless Open Cloud
// already applied the infraction), a failed deletion leaves what it's about in place, what a deleted note said is forgotten,
// and an answer to a help ticket was sent or not. This can run more than once for an action, even with different outcomes
// when two game servers had it: then the one that did it is right.
async function settleAction(action, ok, now) {
  const { type, universeId, params } = action;
  const infractionId = params?.infractionId;
  if (type === 'answerTicket') await settleAnswer(action, ok, now);
  else if (type === 'deleteNote') await (ok ? confirmDeletion(action, now) : restoreNote(action));
  else if (ok) return;
  else if (type === 'addNote') await undoNote(action, now);
  else if (type === 'deleteInfraction' && infractionId) {
    await SrxInfraction.updateOne({ universeId, infractionId }, { $unset: { deletedAt: 1, deletedBy: 1 } });
  } else if (INFRACTION_TYPES[type] && infractionId && !params.appliedViaCloud) {
    await SrxInfraction.updateOne({ universeId, infractionId, deletedAt: null }, { $set: { deletedAt: now } });
  }
}

// The same for HISTORY_ACTIONS, before they're over. While the history can't be reached this throws, so they can be settled
// later. Any other error is only logged: it wouldn't get better by trying again, which would hold up the game server.
async function settleInHistory(action, ok, now) {
  try {
    await settleAction(action, ok, now);
  } catch (err) {
    if (isDown(err)) throw err;
    console.error(`SRX Web Panel: settling a ${action.type} in experience ${action.universeId} failed:`, err.message);
  }
}

// Marks an action as completed or failed, if the server that claimed it still has it. Returns it then, otherwise null.
async function markFinished({ _id, type, claimedBy }, { ok, error, result }, now) {
  const claim = { _id, status: 'claimed', claimedBy: claimedBy ?? null };
  const mark = (filter, kept) =>
    SrxAction.findOneAndUpdate(
      filter,
      {
        $set: {
          status: ok ? 'completed' : 'failed',
          error: ok ? null : error,
          result: kept,
          completedAt: now,
          expiresAt: new Date(now.getTime() + ACTION_RETENTION),
          leaseUntil: null,
        },
      },
      { new: true, lean: true }
    );
  if (type !== 'addNote' || !isObject(result)) return mark(claim, result);
  // What a note said is gone from its action once it was deleted (see forgetNotes), and this can come later than that. Then
  // what Roblox's filter made of it isn't kept either.
  const { shown, ...rest } = result;
  return (await mark({ ...claim, 'params.text': { $exists: true } }, result)) ?? mark(claim, rest);
}

// Finishes an action a game server has claimed: marks it as completed or failed, in its log entry too, and changes what
// it's about. Returns it, or null when that server doesn't have it any more. With HISTORY_ACTIONS, what they're about comes
// first, so it can't be missed: while the history can't be reached this throws, and the action is still the server's.
async function finishAction(action, { ok, error = null, result = null }, now) {
  const settlesFirst = HISTORY_ACTIONS.includes(action.type);
  if (settlesFirst) await settleInHistory({ ...action, error, result }, ok, now);
  const finished = await markFinished(action, { ok, error, result }, now);
  if (!finished) return null;
  if (!settlesFirst) await unlessDown(settleAction(finished, ok, now), null);
  await logActionResult(finished);
  return finished;
}

// Actions whose lease ran out on their last attempt have failed (and so have ones that were still waiting when their
// experience was disconnected, see dropWaitingActions). HISTORY_ACTIONS are left for later while the history can't be reached.
async function failExpiredLeases(universeId, now) {
  const expired = await SrxAction.find({
    universeId,
    status: 'claimed',
    leaseUntil: { $lt: now },
    attempts: { $gte: MAX_ATTEMPTS },
    ...(isArchiveConnected() ? {} : { type: { $nin: HISTORY_ACTIONS } }),
  })
    .limit(100)
    .lean();
  try {
    for (const action of expired) await finishAction(action, { ok: false, error: action.error ?? 'lease_expired' }, now);
  } catch (err) {
    if (!isDown(err)) throw err;
    reportDown(err);
  }
}

// What an action is about, for WAITS_FOR: the ticket or note, and what's done with that first
const subjectOf = ({ params }, first) => `${first} ${params?.ticketId ?? params?.noteId}`;

// Claims up to `limit` actions for a game server (on SRX `version`), oldest first. Each one is claimed atomically, so no
// two servers get it.
async function claimActions(universeId, jobId, limit, now, version) {
  await failExpiredLeases(universeId, now);
  const claimable = claimableFilter(universeId, now, version);
  const fields = { type: 1, 'params.ticketId': 1, 'params.noteId': 1 };
  const waiting = await SrxAction.find(claimable, fields).lean();
  // What some of them wait for. That's older than they are, so looking for it after them finds all that isn't over yet.
  const before = waiting.some(({ type }) => WAITS_FOR[type])
    ? await SrxAction.find({ universeId, status: { $in: ['pending', 'claimed'] }, type: { $in: Object.values(WAITS_FOR) } }, fields).lean()
    : [];
  const unfinished = new Map(before.map((action) => [String(action._id), subjectOf(action, action.type)]));
  const claimed = [];
  while (claimed.length < limit) {
    const waitedFor = new Set(unfinished.values());
    const free = waiting.filter((action) => !waitedFor.has(subjectOf(action, WAITS_FOR[action.type]))).map(({ _id }) => _id);
    if (!free.length) break;
    const action = await SrxAction.findOneAndUpdate(
      // Not any that came in since, as nobody looked at whether those have to wait
      { ...claimable, _id: { $in: free } },
      { $set: { status: 'claimed', claimedBy: jobId, leaseUntil: new Date(now.getTime() + LEASE) }, $inc: { attempts: 1 } },
      { sort: { createdAt: 1 }, new: true, lean: true }
    );
    if (!action) break;
    claimed.push(action);
    // Servers run what they get one at a time and in this order, so the ones that wait for it can go along
    unfinished.delete(String(action._id));
  }
  return claimed;
}

// The actions on the panel's list
const listedFilter = (universeId) => ({ universeId, hidden: { $ne: true } });

// The ones that had finished by `until`, which can be deleted from it
const finishedFilter = (universeId, until) => ({
  ...listedFilter(universeId),
  status: { $in: ['completed', 'failed'] },
  completedAt: { $not: { $gt: until } },
});

const countFinishedActions = (universeId, until) => SrxAction.countDocuments(finishedFilter(universeId, until));

// Deletes finished actions (all of them, or only the one with `id`) from the panel's list, and logs that `user` did, which
// comes first like for logs. What the actions did stays, and so do their own entries in the logs. Returns how many there
// were.
async function deleteFinishedActions(universeId, user, until, id = null) {
  const filter = { ...finishedFilter(universeId, until), ...(id ? { _id: id } : {}) };
  const count = await SrxAction.countDocuments(filter);
  if (!count) return 0;
  await logDeletion(universeId, user, { actions: count });
  // What a lookup found out is still used on the player's page, so only who asked for it goes
  await SrxAction.updateMany({ ...filter, type: 'lookup', status: 'completed' }, { $set: { hidden: true }, $unset: { actor: 1 } });
  await SrxAction.deleteMany(filter);
  return count;
}

// An action as game servers get it. A command always has its arguments, even when there are none (the database leaves
// empty objects out).
const gameAction = (action) => ({
  id: String(action._id),
  type: action.type,
  targetId: action.targetId ?? null,
  targetName: action.targetName ?? null,
  params: action.type === 'command' ? { ...action.params, args: action.params?.args ?? {} } : action.params ?? {},
  actor: { userId: action.actor?.userId ?? null, username: action.actor?.username ?? null },
  createdAt: new Date(action.createdAt).toISOString(),
});

// An action as the panel shows it
const webAction = (action) => ({
  ...gameAction(action),
  via: action.via === 'discord' ? 'discord' : 'web',
  status: action.status,
  attempts: action.attempts ?? 0,
  error: action.error ?? null,
  result: action.result ?? null,
  completedAt: action.completedAt ? new Date(action.completedAt).toISOString() : null,
});

// The same for someone with `permissions` on the panel: what notes and answers to help tickets say (and what Roblox's
// filter made of it) is left out for people who can't read those
function webActionFor(action, permissions) {
  const shown = webAction(action);
  const needed = PRIVATE_ACTIONS[action.type];
  if (!needed || permissions[needed]) return shown;
  const { text, ...params } = shown.params;
  const result = isObject(shown.result) ? Object.fromEntries(Object.entries(shown.result).filter(([key]) => key !== 'shown')) : shown.result;
  return { ...shown, params, result };
}

// Deletes the actions of an experience that haven't run yet, for when it's disconnected. HISTORY_ACTIONS go once the notes
// and answers they're about say that they didn't happen. While the history can't be reached, only what that takes is kept of
// them, as if no server had finished them in time: so failExpiredLeases sees to them once the experience is connected again,
// and nobody gets to see those notes and answers before that.
async function dropWaitingActions(universeId) {
  const waiting = { universeId, status: { $in: ['pending', 'claimed'] } };
  await SrxAction.deleteMany({ ...waiting, type: { $nin: HISTORY_ACTIONS } });
  await SrxAction.updateMany(waiting, {
    $set: { status: 'claimed', claimedBy: null, attempts: MAX_ATTEMPTS, leaseUntil: new Date(0), hidden: true, error: DISCONNECTED },
    $unset: { actor: 1, targetId: 1, targetName: 1, 'params.text': 1 },
  });
  if (!isArchiveConnected()) return;
  const now = new Date();
  const drop = async (action) => {
    await settleInHistory(action, false, now);
    await SrxAction.deleteOne({ _id: action._id });
  };
  const dropped = await SrxAction.find({ ...waiting, error: DISCONNECTED }).lean();
  await Promise.all(dropped.map((action) => unlessDown(drop(action), null)));
}

// ---------- game servers ----------

// The ones running now, of an experience's `servers`
const freshServers = (experience, now = Date.now()) =>
  (experience.servers ?? []).filter((server) => server.lastSeen && new Date(server.lastSeen).getTime() >= now - SERVER_TIMEOUT);

// The same as a query. Experiences can have thousands of servers with hundreds of players, so what's only about one player
// or the staff is left to the database.
const isFresh = () => ({ $gte: new Date(Date.now() - SERVER_TIMEOUT) });

const hasServers = async (universeId) => Boolean(await SrxExperience.exists({ universeId, 'servers.lastSeen': isFresh() }));

// The job ID of the server a player is in, or null
async function serverOf(universeId, userId) {
  const found = await SrxExperience.findOne({ universeId }, { servers: { $elemMatch: { lastSeen: isFresh(), players: userId } } }).lean();
  return found?.servers?.[0]?.jobId ?? null;
}

// The staff records of the (first 100) staff members in a server, highest rank first
async function findStaffOnline(universeId) {
  const userIds = (await SrxStaff.find({ universeId }, { _id: 0, userId: 1 }).lean()).map((member) => member.userId);
  if (!userIds.length) return [];
  const servers = await SrxExperience.aggregate([
    { $match: { universeId } },
    { $project: { 'servers.lastSeen': 1, 'servers.players': 1 } },
    { $unwind: '$servers' },
    { $match: { 'servers.lastSeen': isFresh(), 'servers.players': { $in: userIds } } },
    { $project: { _id: 0, staff: { $setIntersection: ['$servers.players', userIds] } } },
  ]);
  const online = [...new Set(servers.flatMap(({ staff }) => staff))];
  return online.length ? SrxStaff.find({ universeId, userId: { $in: online } }).sort({ rankId: -1, userId: 1 }).limit(100).lean() : [];
}

module.exports = {
  listedFilter,
  countFinishedActions,
  deleteFinishedActions,
  dropWaitingActions,
  SERVER_TIMEOUT,
  MAX_ATTEMPTS,
  MAX_STORED,
  MAX_REASON,
  MAX_DAYS,
  INFRACTION_TYPES,
  WEB_ACTIONS,
  HISTORY_ACTIONS,
  cleanConfig,
  gameActions,
  configIndex,
  placeVersions,
  isOutdated,
  configWanted,
  rememberConfigHash,
  cleanStaffList,
  isStaffEntry,
  saveStaff,
  gameTime,
  cleanInfraction,
  dataStoreRecords,
  readDataStore,
  parseDataStoreInfractions,
  banSeconds,
  banDuration,
  hasRoom,
  countStored,
  writeRows,
  infractionFields,
  infractionUpsert,
  writeInfractions,
  saveInfractions,
  sentAnswer,
  forgetNotes,
  ignoreDuplicates,
  claimableFilter,
  claimActions,
  finishAction,
  failExpiredLeases,
  gameAction,
  webAction,
  webActionFor,
  freshServers,
  hasServers,
  serverOf,
  findStaffOnline,
  unixNow,
};
