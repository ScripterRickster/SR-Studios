const SrxExperience = require('../../models/SrxExperience');
const SrxStaff = require('../../models/SrxStaff');
const SrxInfraction = require('../../models/SrxInfraction');
const SrxAction = require('../../models/SrxAction');
const SrxImportedLog = require('../../models/SrxImportedLog');
const { unlessDown } = require('../../db');
const { createCache } = require('./access');
const { logActionResult, logDeletion } = require('./logs');
const { isObject, list, bool, parseId, parseInteger, clip, colour, assetId, fraction, isInfractionId } = require('./validate');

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
const WEB_ACTIONS = [...LEGACY_ACTIONS, 'setRank', 'command'];
// Parameters a cross-server command can have
const MAX_PARAMS = 12;
const USER_BIND = /^[A-Za-z0-9_]{1,20}$/;
// Config hashes remembered for each experience (see configWanted), and for the version each of its places is on
const MAX_CONFIG_HASHES = 5;
// Places of an experience whose version is kept track of (see placeVersions)
const MAX_PLACES = 200;
// Around an update, servers on the old and the new version can start in either order
const UPDATE_OVERLAP = 10 * MINUTE;
// Rows an experience can have stored. Past these, rows it already has are still updated, but no new ones are added.
const MAX_STORED = { infractions: 250_000, staff: 5000, importedLogs: 100_000 };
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
const STORED_MODELS = { infractions: SrxInfraction, staff: SrxStaff, importedLogs: SrxImportedLog };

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
  if (server.configHash === experience.configHash) return false;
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
function infractionTime(value) {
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
    time: infractionTime(item.time),
    deletable: bool(item.deletable),
    source: clip(item.source, 16) || 'game',
  };
}

// An SRX DataStore record ({ [id]: { StaffMemberID, InfractionType, ... } }, as JSON text) as a list of infractions
function parseDataStoreInfractions(value) {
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
    .slice(0, 500)
    .map(([id, record]) =>
      isObject(record)
        ? cleanInfraction({
            id: typeof record.InfractionID === 'string' ? record.InfractionID : id,
            type: record.InfractionType,
            reason: record.Reason,
            duration: record.Duration,
            staffId: record.StaffMemberID,
            time: record.InfractionTime,
            deletable: record.CanDelete,
            source: 'datastore',
          })
        : null
    )
    .filter(Boolean);
}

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

// Writes infraction changes for an experience (from infractionUpsert, or deletions). Once it has as many infractions as
// it can store, the ones it has are still updated but no new ones are added. Returns { full, added }: whether that's the
// case, and how many were new.
async function writeInfractions(universeId, ops) {
  if (!ops.length) return { full: false, added: 0 };
  const full = ops.some((op) => op.updateOne?.upsert) && !(await hasRoom('infractions', universeId));
  const writes = full ? ops.map((op) => (op.updateOne?.upsert ? { updateOne: { ...op.updateOne, upsert: false } } : op)) : ops;
  const result = await SrxInfraction.bulkWrite(writes, { ordered: false }).catch(resultDespiteDuplicates);
  const added = result?.upsertedCount ?? 0;
  countStored('infractions', universeId, added);
  return { full, added };
}

const saveInfractions = (universeId, targetId, items, now) =>
  writeInfractions(universeId, items.map((item) => infractionUpsert(universeId, targetId, item, now)));

// ---------- actions ----------

// The action types added in SRX 3.2: game servers on older versions can't run them
const CROSS_SERVER_ACTIONS = ['setRank', 'command'];

// Whether a game server's SRX version (like "3.2.0", from X-SRX-Version) runs CROSS_SERVER_ACTIONS. One it can't read
// counts as older.
function runsCrossServerActions(version) {
  const match = /^v?(\d+)\.(\d+)/.exec(typeof version === 'string' ? version.trim() : '');
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > 3 || (major === 3 && minor >= 2);
}

// Actions a game server can claim: waiting, or claimed by a server that didn't finish them in time. While an
// experience's servers run different SRX versions, the ones older than 3.2 (`version`) leave the actions only 3.2 and
// later can run to the others.
const claimableFilter = (universeId, now, version) => ({
  universeId,
  attempts: { $lt: MAX_ATTEMPTS },
  $or: [{ status: 'pending' }, { status: 'claimed', leaseUntil: { $lt: now } }],
  ...(runsCrossServerActions(version) ? {} : { type: { $nin: CROSS_SERVER_ACTIONS } }),
});

// Marks the action matching `filter` as completed or failed, in its log entry too. A failed action's infraction didn't
// happen (unless Open Cloud already applied it), and a failed deletion leaves its infraction in place.
async function finishAction(filter, { ok, error = null, result = null }, now) {
  const action = await SrxAction.findOneAndUpdate(
    filter,
    {
      $set: {
        status: ok ? 'completed' : 'failed',
        error: ok ? null : error,
        result,
        completedAt: now,
        expiresAt: new Date(now.getTime() + ACTION_RETENTION),
        leaseUntil: null,
      },
    },
    { new: true, lean: true }
  );
  const infractionId = action?.params?.infractionId;
  if (action && !ok && infractionId) {
    if (action.type === 'deleteInfraction') {
      await unlessDown(SrxInfraction.updateOne({ universeId: action.universeId, infractionId }, { $unset: { deletedAt: 1, deletedBy: 1 } }), null);
    } else if (INFRACTION_TYPES[action.type] && !action.params.appliedViaCloud) {
      await unlessDown(SrxInfraction.updateOne({ universeId: action.universeId, infractionId, deletedAt: null }, { $set: { deletedAt: now } }), null);
    }
  }
  if (action) await logActionResult(action);
  return action;
}

// Actions whose lease ran out on their last attempt have failed
async function failExpiredLeases(universeId, now) {
  const expired = await SrxAction.find(
    { universeId, status: 'claimed', leaseUntil: { $lt: now }, attempts: { $gte: MAX_ATTEMPTS } },
    { _id: 1, claimedBy: 1 }
  )
    .limit(100)
    .lean();
  for (const action of expired) {
    await finishAction({ _id: action._id, status: 'claimed', claimedBy: action.claimedBy }, { ok: false, error: 'lease_expired' }, now);
  }
}

// Claims up to `limit` actions for a game server (on SRX `version`), oldest first. Each one is claimed atomically, so no
// two servers get it.
async function claimActions(universeId, jobId, limit, now, version) {
  await failExpiredLeases(universeId, now);
  const claimed = [];
  while (claimed.length < limit) {
    const action = await SrxAction.findOneAndUpdate(
      claimableFilter(universeId, now, version),
      { $set: { status: 'claimed', claimedBy: jobId, leaseUntil: new Date(now.getTime() + LEASE) }, $inc: { attempts: 1 } },
      { sort: { createdAt: 1 }, new: true, lean: true }
    );
    if (!action) break;
    claimed.push(action);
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
  status: action.status,
  attempts: action.attempts ?? 0,
  error: action.error ?? null,
  result: action.result ?? null,
  completedAt: action.completedAt ? new Date(action.completedAt).toISOString() : null,
});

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
  SERVER_TIMEOUT,
  MAX_ATTEMPTS,
  MAX_STORED,
  INFRACTION_TYPES,
  WEB_ACTIONS,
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
  cleanInfraction,
  parseDataStoreInfractions,
  banSeconds,
  banDuration,
  hasRoom,
  countStored,
  infractionFields,
  infractionUpsert,
  writeInfractions,
  saveInfractions,
  ignoreDuplicates,
  claimableFilter,
  claimActions,
  finishAction,
  failExpiredLeases,
  gameAction,
  webAction,
  freshServers,
  hasServers,
  serverOf,
  findStaffOnline,
  unixNow,
};
