const SrxStaff = require('../../models/SrxStaff');
const SrxInfraction = require('../../models/SrxInfraction');
const SrxAction = require('../../models/SrxAction');
const { isObject, list, bool, parseId, parseInteger, clip, colour, assetId, fraction, uiVersion, isInfractionId } = require('./validate');

const MINUTE = 60 * 1000;
// A game server that hasn't sent a heartbeat for this long is taken off the list
const SERVER_TIMEOUT = 3 * MINUTE;
const LEASE = MINUTE;
const MAX_ATTEMPTS = 5;
const ACTION_RETENTION = 30 * 24 * 60 * MINUTE;
const RANK_LIMIT = 1_000_000;
// Infraction types that come from an action, with the name SRX gives them
const INFRACTION_TYPES = { ban: 'Ban', unban: 'Unban', kick: 'Kick', warn: 'Warn' };
const USER_BIND = /^[A-Za-z0-9_]{1,20}$/;

const rankId = (value) => parseInteger(value, -RANK_LIMIT, RANK_LIMIT);
const unixNow = () => Math.floor(Date.now() / 1000);
// Ignores E11000 errors from two servers saving the same thing at the same time
const ignoreDuplicates = (err) => {
  if (err.code === 11000 || err.writeErrors?.every((writeError) => writeError.code === 11000)) return;
  throw err;
};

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

function cleanCommand(command) {
  const name = clip(command?.name, 50);
  const level = rankId(command?.level);
  if (!name || level === null) return null;
  return { name, level, lockToRank: bool(command.lockToRank), crossServer: bool(command.crossServer) };
}

const cleanTheme = (theme) => (isObject(theme) ? { assetId: assetId(theme.assetId), transparency: fraction(theme.transparency) } : null);

function cleanConfig(config) {
  const binds = isObject(config.rankBinds) ? config.rankBinds : {};
  return {
    ranks: list(config.ranks, 100).map(cleanRank).filter(Boolean),
    rankBinds: {
      users: list(binds.users, 1000).map(cleanUserBind).filter(Boolean),
      groups: list(binds.groups, 500).map(cleanGroupBind).filter(Boolean),
      defaultRank: rankId(binds.defaultRank) ?? 0,
    },
    commands: list(config.commands, 1000).map(cleanCommand).filter(Boolean),
    manageInfractionRank: rankId(config.manageInfractionRank),
    themes: list(config.themes, 100)
      .filter(isObject)
      .map((theme) => ({ name: clip(theme.name, 50), ...cleanTheme(theme) })),
    defaultTheme: cleanTheme(config.defaultTheme),
    defaultPanelVersion: uiVersion(config.defaultPanelVersion),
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
    uiVersion: uiVersion(entry.uiVersion),
  };
}

// The staff entries in a request, one per user (the last one counts)
function cleanStaffList(value) {
  const entries = new Map();
  for (const entry of list(value, 1000).map(cleanStaffEntry)) if (entry) entries.set(entry.userId, entry);
  return [...entries.values()];
}

// Saves staff reported by a game server. Users in `removed`, or no longer staff or able to use the panel, are deleted.
async function saveStaff(universeId, entries, removed, now) {
  const keep = entries.filter((entry) => entry.canUsePanel || entry.isStaff);
  const drop = [...removed, ...entries.filter((entry) => !entry.canUsePanel && !entry.isStaff).map((entry) => entry.userId)];
  const ops = keep.map((entry) => ({
    updateOne: { filter: { universeId, userId: entry.userId }, update: { $set: { ...entry, lastSeenAt: now } }, upsert: true },
  }));
  if (drop.length) ops.push({ deleteMany: { filter: { universeId, userId: { $in: drop } } } });
  if (ops.length) await SrxStaff.bulkWrite(ops, { ordered: false }).catch(ignoreDuplicates);
}

// ---------- infractions ----------

// Unix seconds from a game, or now if it's missing or impossible
function infractionTime(value) {
  const time = typeof value === 'string' ? Number(value) : value;
  const now = unixNow();
  return Number.isFinite(time) && time > 0 && time < now + 24 * 60 * 60 ? Math.floor(time) : now;
}

// SRX writes ban durations as "Permanent" or "<n> Days". Null when permanent or not understood.
function banSeconds(duration) {
  const match = typeof duration === 'string' ? /^(\d+(?:\.\d+)?)\s*days?$/i.exec(duration.trim()) : null;
  return match ? Math.round(Number(match[1]) * 86400) : null;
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

// Adds or updates infractions of `targetId`. Infractions deleted on the website stay deleted.
function infractionUpsert(universeId, targetId, item, now) {
  const durationSeconds = item.type === 'Ban' ? banSeconds(item.duration) : null;
  return {
    updateOne: {
      filter: { universeId, infractionId: item.infractionId },
      update: {
        $set: {
          ...item,
          targetId,
          durationSeconds,
          endsAt: durationSeconds ? new Date((item.time + durationSeconds) * 1000) : null,
          updatedAt: now,
        },
      },
      upsert: true,
    },
  };
}

async function saveInfractions(universeId, targetId, items, now) {
  if (!items.length) return;
  await SrxInfraction.bulkWrite(
    items.map((item) => infractionUpsert(universeId, targetId, item, now)),
    { ordered: false }
  ).catch(ignoreDuplicates);
}

// ---------- actions ----------

// Actions a game server can claim: waiting, or claimed by a server that didn't finish them in time
const claimableFilter = (universeId, now) => ({
  universeId,
  attempts: { $lt: MAX_ATTEMPTS },
  $or: [{ status: 'pending' }, { status: 'claimed', leaseUntil: { $lt: now } }],
});

// Marks the action matching `filter` as completed or failed. A failed action's infraction didn't happen (unless Open
// Cloud already applied it), and a failed deletion leaves its infraction in place.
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
      await SrxInfraction.updateOne({ universeId: action.universeId, infractionId }, { $unset: { deletedAt: 1, deletedBy: 1 } });
    } else if (INFRACTION_TYPES[action.type] && !action.params.appliedViaCloud) {
      await SrxInfraction.updateOne({ universeId: action.universeId, infractionId, deletedAt: null }, { $set: { deletedAt: now } });
    }
  }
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

// Claims up to `limit` actions for a game server, oldest first. Each one is claimed atomically, so no two servers get it.
async function claimActions(universeId, jobId, limit, now) {
  await failExpiredLeases(universeId, now);
  const claimed = [];
  while (claimed.length < limit) {
    const action = await SrxAction.findOneAndUpdate(
      claimableFilter(universeId, now),
      { $set: { status: 'claimed', claimedBy: jobId, leaseUntil: new Date(now.getTime() + LEASE) }, $inc: { attempts: 1 } },
      { sort: { createdAt: 1 }, new: true, lean: true }
    );
    if (!action) break;
    claimed.push(action);
  }
  return claimed;
}

// An action as game servers get it
const gameAction = (action) => ({
  id: String(action._id),
  type: action.type,
  targetId: action.targetId ?? null,
  targetName: action.targetName ?? null,
  params: action.params ?? {},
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

const freshServers = (experience, now = Date.now()) =>
  (experience.servers ?? []).filter((server) => server.lastSeen && new Date(server.lastSeen).getTime() >= now - SERVER_TIMEOUT);

module.exports = {
  SERVER_TIMEOUT,
  MAX_ATTEMPTS,
  INFRACTION_TYPES,
  cleanConfig,
  configIndex,
  cleanStaffList,
  saveStaff,
  cleanInfraction,
  parseDataStoreInfractions,
  banSeconds,
  banDuration,
  infractionUpsert,
  saveInfractions,
  ignoreDuplicates,
  claimableFilter,
  claimActions,
  finishAction,
  failExpiredLeases,
  gameAction,
  webAction,
  freshServers,
  unixNow,
};
