const SrxExperience = require('../../models/SrxExperience');
const SrxStaff = require('../../models/SrxStaff');
const RobloxLink = require('../../models/RobloxLink');
const { parseId } = require('./validate');

const ROBLOX_TIMEOUT = 8000;
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// What experience owners get before the game has sent its settings
const OWNER_RANK = { id: 999, name: 'Owner', colour: null, canUsePanel: true, isStaff: true };
// Experiences looked at when listing the ones someone can use the panel for, and how many of them at a time, with what's
// needed for that: some have a lot of servers and rank binds
const MAX_CANDIDATES = 200;
const CANDIDATES_AT_ONCE = 10;
const CANDIDATE_FIELDS =
  'universeId name creator configUpdatedAt lastHeartbeatAt config.ranks config.rankBinds servers.lastSeen servers.playerCount';
// Groups whose games are offered for connecting
const MAX_OWNED_GROUPS = 25;
// How long a staff record can give someone a rank after the game last reported them. Games report staff while they're
// in a server, so an older record may belong to someone who was demoted or left the group while away; it no longer
// counts, and they get what their rank binds give them.
const STAFF_RECORD_TRUST = 14 * DAY;
// Roblox's image CDN. Image URLs from anywhere else are dropped.
const ROBLOX_IMAGE = /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\/[^\s"'()\\<>]+$/i;

// Thrown when a Roblox API can't be reached or answers with an error
class RobloxApiError extends Error {
  constructor(message, status = null) {
    super(message);
    this.status = status;
  }
}

// ---------- caching ----------

// Remembers values until their time runs out, up to `max` of them (the oldest go first)
function createCache(max) {
  const entries = new Map();
  const loading = new Map();

  function peek(key) {
    const entry = entries.get(key);
    if (entry && entry.expiresAt > Date.now()) return entry;
    if (entry) entries.delete(key);
    return null;
  }

  function set(key, value, ttl) {
    const now = Date.now();
    entries.delete(key);
    // The oldest ones run out first
    for (const [oldest, entry] of entries) {
      if (entry.expiresAt > now && entries.size < max) break;
      entries.delete(oldest);
    }
    entries.set(key, { value, expiresAt: now + ttl });
  }

  // The cached value for `key`, or what `load` returns. Lookups for the same key at the same time share one load.
  // `ttl` is in ms, or a function of the value.
  function remember(key, ttl, load) {
    const entry = peek(key);
    if (entry) return Promise.resolve(entry.value);
    if (!loading.has(key)) {
      // One that's forgotten while it loads isn't kept: it may be from before whatever it was forgotten for
      const isWanted = () => loading.get(key) === promise;
      const promise = Promise.resolve()
        .then(load)
        .then((value) => {
          if (isWanted()) set(key, value, typeof ttl === 'function' ? ttl(value) : ttl);
          return value;
        })
        .finally(() => {
          if (isWanted()) loading.delete(key);
        });
      loading.set(key, promise);
    }
    return loading.get(key);
  }

  function forget(key) {
    entries.delete(key);
    loading.delete(key);
  }

  // Forgets the entries whose keys `matches` says yes to
  function deleteWhere(matches) {
    for (const key of [...entries.keys(), ...loading.keys()]) if (matches(key)) forget(key);
  }

  return { peek, set, remember, delete: forget, deleteWhere, clear: () => deleteWhere(() => true) };
}

// Looks up many IDs at once. Cached ones come from `cache`; the rest are fetched `chunk` at a time by `fetchMany`, which
// returns a Map of ID -> value. IDs it leaves out are cached as null. Returns a Map of ID -> value.
async function cachedMany(cache, ids, { chunk, ttl, fetchMany }) {
  const result = new Map();
  const missing = [];
  for (const id of new Set(ids)) {
    const entry = cache.peek(id);
    if (entry) result.set(id, entry.value);
    else missing.push(id);
  }
  const parts = [];
  for (let index = 0; index < missing.length; index += chunk) parts.push(missing.slice(index, index + chunk));
  await Promise.all(
    parts.map(async (part) => {
      const found = await fetchMany(part);
      for (const id of part) {
        const value = found.get(id) ?? null;
        cache.set(id, value, typeof ttl === 'function' ? ttl(value) : ttl);
        result.set(id, value);
      }
    })
  );
  return result;
}

// ---------- public Roblox APIs ----------

async function robloxFetch(url, { method = 'GET', body } = {}) {
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body ? { Accept: 'application/json', 'Content-Type': 'application/json' } : { Accept: 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(ROBLOX_TIMEOUT),
    });
  } catch (err) {
    throw new RobloxApiError(`${method} ${url} failed: ${err.message}`);
  }
  if (!res.ok) throw new RobloxApiError(`${method} ${url} responded with ${res.status}`, res.status);
  try {
    return await res.json();
  } catch {
    throw new RobloxApiError(`${method} ${url} sent back something that isn't JSON`, res.status);
  }
}

const imageUrl = (url) => (typeof url === 'string' && ROBLOX_IMAGE.test(url) ? url : null);
// Lookups that fail only take away extra details, like avatars
const orEmpty = (promise) => promise.catch(() => new Map());
const caches = {
  universes: createCache(2000),
  icons: createCache(5000),
  avatars: createCache(10_000),
  users: createCache(10_000),
  usernames: createCache(5000),
  profiles: createCache(5000),
  groupRoles: createCache(10_000),
  games: createCache(5000),
  themes: createCache(2000),
  discordIds: createCache(10_000),
};

// Name, creator ({ type, id, name }) and root place of experiences, by universe ID (null for ones that don't exist)
function getUniverses(universeIds) {
  return cachedMany(caches.universes, universeIds, {
    chunk: 50,
    ttl: 10 * MINUTE,
    fetchMany: async (ids) => {
      const { data } = await robloxFetch(`https://games.roblox.com/v1/games?universeIds=${ids.join(',')}`);
      return new Map(
        (Array.isArray(data) ? data : []).map((game) => [
          game.id,
          {
            universeId: game.id,
            name: String(game.name ?? ''),
            rootPlaceId: parseId(game.rootPlaceId),
            creator: game.creator
              ? { type: String(game.creator.type), id: parseId(game.creator.id), name: String(game.creator.name ?? '') }
              : null,
          },
        ])
      );
    },
  });
}

const getUniverse = async (universeId) => (await getUniverses([universeId])).get(universeId) ?? null;

function getGameIcons(universeIds) {
  return cachedMany(caches.icons, universeIds, {
    chunk: 100,
    ttl: (url) => (url ? HOUR : 2 * MINUTE),
    fetchMany: async (ids) => {
      const { data } = await robloxFetch(
        `https://thumbnails.roblox.com/v1/games/icons?universeIds=${ids.join(',')}&size=150x150&format=Png&isCircular=false`
      );
      return thumbnailMap(data);
    },
  });
}

function getAvatars(userIds) {
  return cachedMany(caches.avatars, userIds, {
    chunk: 100,
    ttl: (url) => (url ? HOUR : 2 * MINUTE),
    fetchMany: async (ids) => {
      const { data } = await robloxFetch(
        `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${ids.join(',')}&size=150x150&format=Png&isCircular=false`
      );
      return thumbnailMap(data);
    },
  });
}

function thumbnailMap(data) {
  return new Map(
    (Array.isArray(data) ? data : []).map((item) => [item.targetId, item.state === 'Completed' ? imageUrl(item.imageUrl) : null])
  );
}

// The picture of an in-game panel theme. Null while Roblox is still making it.
async function getThemeImageUrl(id) {
  const theme = await caches.themes.remember(
    id,
    ({ state }) => (state === 'Completed' ? DAY : state === 'Pending' ? 2 * MINUTE : 10 * MINUTE),
    async () => {
      const { data } = await robloxFetch(
        `https://thumbnails.roblox.com/v1/assets?assetIds=${id}&returnPolicy=PlaceHolder&size=768x432&format=Png&isCircular=false`
      );
      const item = Array.isArray(data) ? data[0] : null;
      return { state: item?.state ?? null, url: item?.state === 'Completed' ? imageUrl(item.imageUrl) : null };
    }
  );
  return theme.url;
}

// Usernames and display names by user ID ({ userId, username, displayName }, or null for unknown IDs)
function getUsers(userIds) {
  return cachedMany(caches.users, userIds, {
    chunk: 100,
    ttl: (user) => (user ? HOUR : 10 * MINUTE),
    fetchMany: async (ids) => {
      const { data } = await robloxFetch('https://users.roblox.com/v1/users', {
        method: 'POST',
        body: { userIds: ids, excludeBannedUsers: false },
      });
      return new Map(
        (Array.isArray(data) ? data : []).map((user) => [user.id, { userId: user.id, username: user.name, displayName: user.displayName }])
      );
    },
  });
}

// { userId, username, displayName } for a username, or null if there's no such user
function getUserByName(username) {
  return caches.usernames.remember(username.toLowerCase(), 10 * MINUTE, async () => {
    const { data } = await robloxFetch('https://users.roblox.com/v1/usernames/users', {
      method: 'POST',
      body: { usernames: [username], excludeBannedUsers: false },
    });
    const user = Array.isArray(data) ? data[0] : null;
    return user ? { userId: user.id, username: user.name, displayName: user.displayName } : null;
  });
}

// { userId, username, displayName, created }, or null if there's no such user
function getUserProfile(userId) {
  return caches.profiles.remember(userId, 10 * MINUTE, async () => {
    try {
      const user = await robloxFetch(`https://users.roblox.com/v1/users/${userId}`);
      return { userId: user.id, username: user.name, displayName: user.displayName, created: user.created ?? null };
    } catch (err) {
      if (err.status === 400 || err.status === 404) return null;
      throw err;
    }
  });
}

// The user's role in each of their groups: Map of group ID -> { roleId, rank, groupName }
function getUserGroupRoles(userId) {
  return caches.groupRoles.remember(userId, 5 * MINUTE, async () => {
    const { data } = await robloxFetch(`https://groups.roblox.com/v2/users/${userId}/groups/roles`);
    const roles = new Map();
    for (const item of Array.isArray(data) ? data : []) {
      const groupId = parseId(item?.group?.id);
      if (groupId && item.role) {
        roles.set(groupId, { roleId: parseId(item.role.id), rank: Number(item.role.rank), groupName: String(item.group.name ?? '') });
      }
    }
    return roles;
  });
}

const gameSummary = (game) => ({ universeId: game.id, name: String(game.name ?? ''), rootPlaceId: parseId(game.rootPlace?.id) });

// Public experiences made by a user or a group (the first 50)
function getCreatorGames(type, id) {
  const url =
    type === 'User'
      ? `https://games.roblox.com/v2/users/${id}/games?accessFilter=2&limit=50&sortOrder=Asc`
      : `https://games.roblox.com/v2/groups/${id}/gamesV2?accessFilter=2&limit=50&sortOrder=Asc`;
  return caches.games.remember(`${type}:${id}`, 5 * MINUTE, async () => {
    const { data } = await robloxFetch(url);
    return (Array.isArray(data) ? data : []).filter((game) => parseId(game.id)).map(gameSummary);
  });
}

// ---------- linked Discord accounts ----------

// The Discord account linked to a Roblox account through verification, or null
function getLinkedDiscordId(robloxId) {
  return caches.discordIds.remember(String(robloxId), 10 * MINUTE, async () => {
    const link = await RobloxLink.findOne({ robloxId: String(robloxId) }, { discordId: 1 }).lean();
    return link?.discordId ?? null;
  });
}

// ---------- ranks and permissions (section 6 of the SRX Web Panel spec) ----------

const rankList = (experience) => (Array.isArray(experience.config?.ranks) ? experience.config.ranks : []);
const highest = (ranks) => ranks.reduce((best, rank) => (rank && (!best || rank.id > best.id) ? rank : best), null);

function rankById(experience, id) {
  const rank = rankList(experience).find((item) => item.id === id);
  return rank ? { ...rank } : { id, name: `Rank ${id}`, colour: null, canUsePanel: false, isStaff: false };
}

// A group bind is either a minimum rank in the group (0-255) or one specific role, by its ID
const groupBindApplies = (bind, role) => (bind.roleId != null ? role.roleId === bind.roleId : role.rank >= bind.minGroupRank);

// Who owns the experience now (it can change hands), or as it was when connected if Roblox can't be reached
async function currentCreator(experience) {
  try {
    const universe = await getUniverse(experience.universeId);
    if (universe?.creator?.type) return universe.creator;
  } catch {
    // falls back to the saved creator
  }
  return experience.creator?.type ? experience.creator : null;
}

async function isExperienceOwner(experience, userId) {
  const creator = await currentCreator(experience);
  if (creator?.type === 'User') return creator.id === userId;
  if (creator?.type === 'Group') return (await getUserGroupRoles(userId)).get(creator.id)?.rank === 255;
  return false;
}

// The rank from a staff record, if it can be trusted. Records from before the game's settings last changed may be out
// of date (like after a demotion), so they wait until the game reports the staff member again. Records the game hasn't
// confirmed for STAFF_RECORD_TRUST don't count either.
function staffRank(experience, staff, now = Date.now()) {
  if (!staff || !Number.isInteger(staff.rankId)) return null;
  if (!(new Date(staff.lastSeenAt).getTime() > now - STAFF_RECORD_TRUST)) return null;
  if (experience.configUpdatedAt && !(staff.lastSeenAt >= experience.configUpdatedAt)) return null;
  if (!experience.config) {
    return { id: staff.rankId, name: staff.rankName, colour: staff.rankColour, canUsePanel: Boolean(staff.canUsePanel), isStaff: Boolean(staff.isStaff) };
  }
  return rankList(experience).some((rank) => rank.id === staff.rankId) ? rankById(experience, staff.rankId) : null;
}

// The highest SRX rank `user` ({ userId, username }) has in the experience, and their staff record. The rank is null
// when nothing applies. Experience owners always get the highest rank there is.
async function resolveAccess(experience, user) {
  const staff = await SrxStaff.findOne({ universeId: experience.universeId, userId: user.userId }).lean();
  if (await isExperienceOwner(experience, user.userId)) {
    return { rank: { ...(highest(rankList(experience)) ?? OWNER_RANK), canUsePanel: true, owner: true }, staff };
  }

  const binds = experience.config?.rankBinds ?? {};
  const candidates = [staffRank(experience, staff)];
  const username = user.username?.toLowerCase();
  for (const bind of Array.isArray(binds.users) ? binds.users : []) {
    if (bind.user === String(user.userId) || (username && bind.user.toLowerCase() === username)) {
      candidates.push(rankById(experience, bind.rank));
    }
  }
  if (Array.isArray(binds.groups) && binds.groups.length) {
    const roles = await getUserGroupRoles(user.userId);
    for (const bind of binds.groups) {
      const role = roles.get(bind.groupId);
      if (role && groupBindApplies(bind, role)) candidates.push(rankById(experience, bind.rank));
    }
  }

  const best = highest(candidates);
  if (best) return { rank: { ...best, owner: false }, staff };
  const rank = experience.config ? { ...rankById(experience, binds.defaultRank ?? 0), owner: false } : null;
  return { rank, staff };
}

// The commands whose ranks decide which staff can do what on the panel
const PERMISSION_COMMANDS = { ban: 'Ban', unban: 'Unban', kick: 'Kick', warn: 'Warn', announce: 'GlobalAnnounce', setRank: 'SetRank' };

// The ones of them the game doesn't have (or has turned off). Only the experience's owner can do what those are for.
function missingCommands(experience) {
  const commands = experience.config?.commands;
  if (!Array.isArray(commands)) return [];
  const names = new Set(commands.map((command) => command.name.toLowerCase()));
  return Object.values(PERMISSION_COMMANDS).filter((name) => !names.has(name.toLowerCase()));
}

// What someone with `rank` can do on the panel. `commands` are the names of the cross-server commands they can run.
function getPermissions(experience, rank) {
  const owner = Boolean(rank?.owner);
  const commands = Array.isArray(experience.config?.commands) ? experience.config.commands : [];
  const canRun = (name) => {
    if (owner) return true;
    const command = commands.find((item) => item.name.toLowerCase() === name.toLowerCase());
    if (!rank || !command) return false;
    return command.lockToRank ? rank.id === command.level : rank.id >= command.level;
  };
  // For what has a lowest rank of its own. "owner" isn't one, so it leaves nobody else.
  const isAtLeast = (lowest) => owner || (Boolean(rank) && Number.isInteger(lowest) && rank.id >= lowest);
  const { deleteLogs, manageInfractions } = experience.webPermissions ?? {};
  // Off for everyone, the owner too, unless the game has them turned on (SRX before 3.5 doesn't have them). They're only for
  // ranks that are staff in the game: others, like VIPs, can have the panel too.
  const { notes, tickets } = experience.config ?? {};
  const isStaff = owner || rank?.isStaff === true;
  const canUseNotes = notes?.enabled === true && isStaff && isAtLeast(notes.minRank);
  const permissions = Object.fromEntries(Object.entries(PERMISSION_COMMANDS).map(([key, name]) => [key, canRun(name)]));
  return {
    ...permissions,
    manageInfractions: isAtLeast(manageInfractions ?? experience.config?.manageInfractionRank),
    notes: canUseNotes,
    // Other people's: everyone can delete their own
    deleteNotes: canUseNotes && isAtLeast(notes.deleteRank),
    tickets: tickets?.enabled === true && isStaff && isAtLeast(tickets.minRank),
    deleteLogs: isAtLeast(deleteLogs),
    manageConnection: owner,
    commands: commands.filter((command) => command.crossServer && canRun(command.name)).map((command) => command.name),
  };
}

// Why someone with `actorRank` can't do `type` to someone with `targetRank`, or null if they can. Same rules as in-game:
// bans need a lower rank than yours, and kicks, warnings and rank changes the same rank as yours or lower. For a command
// (named `command`), it's what its player parameter `param` says: the same rank or lower, a lower rank (requireLower) or
// any rank (anyRank). Nothing can be done to the experience's owner.
function targetProblem(type, actorRank, targetRank, { command, param } = {}) {
  if (targetRank?.owner) return "The experience owner can't be targeted.";
  const target = targetRank?.id ?? -Infinity;
  if (type === 'ban' && !(target < actorRank.id)) return 'You can only ban players with a lower rank than yours.';
  if ((type === 'kick' || type === 'warn') && !(target <= actorRank.id)) {
    return `You can only ${type} players with the same rank as you or lower.`;
  }
  if (type === 'setRank' && !(target <= actorRank.id)) return 'You can only change the rank of players with the same rank as you or lower.';
  if (type === 'command' && !param?.anyRank) {
    if (param?.requireLower && !(target < actorRank.id)) return `You can only run ${command} on players with a lower rank than yours.`;
    if (!(target <= actorRank.id)) return `You can only run ${command} on players with the same rank as you or lower.`;
  }
  return null;
}

// The connected experiences `user` can use the panel for, each as what `describe(experience, rank)` says about it.
// `partial` is true when some couldn't be checked because Roblox couldn't be reached.
async function findPanelExperiences(user, describe) {
  let partial = false;
  const groupRoles = await getUserGroupRoles(user.userId).catch(() => {
    partial = true;
    return new Map();
  });
  const ownedGroups = [...groupRoles].filter(([, role]) => role.rank === 255).map(([id]) => id);
  const staffOf = await SrxStaff.find({ userId: user.userId }, { universeId: 1 }).limit(MAX_CANDIDATES).lean();
  const names = [String(user.userId), user.username?.toLowerCase()].filter(Boolean);

  const candidates = ($or) => SrxExperience.find({ $or }, { universeId: 1 }).limit(MAX_CANDIDATES).lean();
  const own = await candidates([
    { 'creator.type': 'User', 'creator.id': user.userId },
    { 'creator.type': 'Group', 'creator.id': { $in: ownedGroups } },
  ]);
  const others = await candidates([
    { universeId: { $in: staffOf.map((staff) => staff.universeId) } },
    { bindUsers: { $in: names } },
    { bindGroups: { $in: [...groupRoles.keys()] } },
    { defaultPanelAccess: true },
  ]);
  // Their own come first, so others can't push them off the list by making someone staff in a lot of experiences
  const universeIds = [...new Set([...own, ...others].map((experience) => experience.universeId))].slice(0, MAX_CANDIDATES);

  // Fetched together up front rather than one by one for each owner check
  await getUniverses(universeIds).catch(() => null);
  const usable = [];
  for (let index = 0; index < universeIds.length; index += CANDIDATES_AT_ONCE) {
    const ids = universeIds.slice(index, index + CANDIDATES_AT_ONCE);
    const experiences = await SrxExperience.find({ universeId: { $in: ids } }).select(CANDIDATE_FIELDS).lean();
    const checked = await Promise.allSettled(
      experiences.map(async (experience) => {
        const { rank } = await resolveAccess(experience, user);
        return rank?.canUsePanel ? describe(experience, rank) : null;
      })
    );
    for (const { status, value } of checked) {
      if (status === 'rejected') partial = true;
      else if (value) usable.push(value);
    }
  }
  return { usable, partial, groupRoles, ownedGroups };
}

// Public experiences `user` owns (their own and their groups') that aren't connected yet
async function findConnectableExperiences(user, ownedGroups, groupRoles) {
  const sources = [
    { type: 'User', id: user.userId, name: user.username },
    ...ownedGroups.slice(0, MAX_OWNED_GROUPS).map((id) => ({ type: 'Group', id, name: groupRoles.get(id)?.groupName ?? '' })),
  ];
  let partial = false;
  const lists = await Promise.all(
    sources.map((creator) =>
      getCreatorGames(creator.type, creator.id)
        .then((games) => games.map((game) => ({ ...game, creator })))
        .catch(() => {
          partial = true;
          return [];
        })
    )
  );
  const games = lists.flat();
  const connected = await SrxExperience.find({ universeId: { $in: games.map((game) => game.universeId) } }, { universeId: 1 }).lean();
  const taken = new Set(connected.map((experience) => experience.universeId));
  return { games: games.filter((game) => !taken.has(game.universeId)), partial };
}

module.exports = {
  RobloxApiError,
  OWNER_RANK,
  STAFF_RECORD_TRUST,
  createCache,
  orEmpty,
  getUniverse,
  getUniverses,
  getGameIcons,
  getAvatars,
  getThemeImageUrl,
  getUsers,
  getUserByName,
  getUserProfile,
  getUserGroupRoles,
  getCreatorGames,
  getLinkedDiscordId,
  isExperienceOwner,
  currentCreator,
  resolveAccess,
  getPermissions,
  missingCommands,
  targetProblem,
  findPanelExperiences,
  findConnectableExperiences,
  clearCaches: () => Object.values(caches).forEach((cache) => cache.clear()),
};
