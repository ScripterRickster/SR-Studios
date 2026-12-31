const SrxExperience = require('../../models/SrxExperience');
const SrxStaff = require('../../models/SrxStaff');
const SrxInfraction = require('../../models/SrxInfraction');
const SrxAction = require('../../models/SrxAction');
const SrxIncident = require('../../models/SrxIncident');
const { usesArchive, isArchiveConnected, isDown, isTooSlow, reportDown, unlessDown } = require('../../db');
const { fromOtherSite, getSession } = require('../auth');
const access = require('./access');
const { TURNED_OFF, findContext, checkTurnedOn, findUser, deleteInfraction, createAction } = require('./actions');
const records = require('./records');
const logs = require('./logs');
const infractions = require('./infractions');
const notes = require('./notes');
const helpTickets = require('./helpTickets');
const openCloud = require('./openCloud');
const webAccess = require('./webAccess');
const insights = require('./insights');
const transfer = require('./transfer');
const { getSrxSession, isSiteOwner, isBrowserRateLimited } = require('./auth');
const { isRateLimited, sendRateLimited, recordIncident, routeLabel, takeAll } = require('./rateLimit');
const { Gate, createRouter, whenOver, takePlace, jsonBody, READ_BODY } = require('./gate');
const {
  generateConnectionKey,
  hashConnectionKey,
  connectionKeyPrefix,
  encryptSecret,
  isEncryptionConfigured,
  hashIp,
} = require('./crypto');
const {
  RequestError,
  badRequest,
  isObject,
  parseId,
  parseInteger,
  cleanText,
  isUsername,
  isLogId,
  isJobId,
  escapeRegExp,
} = require('./validate');

const MB = 1_000_000;
const MINUTE = 60 * 1000;
const BODY_LIMIT = 32 * 1024;
// Backups are imported in pieces, which are bigger than anything else sent here and can take a while on slow connections
const IMPORT_BODY_LIMIT = 1024 * 1024;
const IMPORT_DEADLINE = MINUTE;
// How much of a backup counts as one of its rows at least, so a few big ones are limited like many small ones
const IMPORT_ROW_SIZE = 2048;
const BANS_PAGE = 50;
// How long the database can take to work out bans from the SRX records, in ms
const MAX_BANS_TIME = 20 * 1000;
const MAX_INFRACTIONS = 200;
const INCIDENT_SOURCES = ['web', 'web-login', 'game-api', 'game-auth', 'game-remote'];
const LIMITER_NAME = /^[a-z0-9-]{1,40}$/;
// Incidents for people whose requests there was no room for because of their others
const BUSY_LIMIT = 'srx-web-busy';
const OBJECT_ID = /^[a-f0-9]{24}$/;
const OPEN_CLOUD_KEY = /^[A-Za-z0-9+/=._-]{20,4000}$/;
const NO_OPEN_CLOUD = { bans: false, datastores: false, messaging: false };
// What only the overview of an experience shows (see EXPERIENCE_FIELDS in actions.js for the rest)
const OVERVIEW_FIELDS = [
  ...['jobId', 'placeId', 'playerCount', 'maxPlayers', 'privateServer', 'version', 'uptime', 'lastSeen'].map((field) => `servers.${field}`),
  'config.commands',
].join(' ');
// Working out the insights of a busy experience takes a while, so they're a few minutes old at most
const INSIGHTS_TTL = 5 * MINUTE;
// Staff members of an experience looked at for its Insights page
const MAX_MEMBERS = 1000;
const MEMBER_FIELDS = { _id: 0, userId: 1, username: 1, displayName: 1, rankName: 1, rankColour: 1, lastSeenAt: 1 };

const { orEmpty } = access;
const iso = (date) => (date ? new Date(date).toISOString() : null);
const busy = () => new RequestError(429, 'busy', 'The website is busy right now. Please try again in a moment.');

function onlineSummary(experience, now) {
  const servers = records.freshServers(experience, now);
  return { servers: servers.length, players: servers.reduce((total, server) => total + (server.playerCount || 0), 0) };
}

// Only the owner can replace the key, so only they need to see which one it is
const openCloudSummary = (experience, isOwner) => ({
  configured: Boolean(experience.openCloud?.encryptedKey),
  available: isEncryptionConfigured(),
  last4: isOwner && experience.openCloud?.encryptedKey ? experience.openCloud.last4 ?? null : null,
  permissions: experience.openCloud?.encryptedKey ? { ...NO_OPEN_CLOUD, ...experience.openCloud.permissions } : { ...NO_OPEN_CLOUD },
});

const creatorJson = (creator) => (creator?.type ? { type: creator.type, id: creator.id ?? null, name: creator.name ?? '' } : null);

// The experience's ranks and cross-server commands, for rank changes, the Commands tab and who can use the panel
const ranksJson = (experience) =>
  (Array.isArray(experience.config?.ranks) ? experience.config.ranks : []).map((rank) => ({
    id: rank.id,
    name: rank.name,
    colour: rank.colour ?? null,
    canUsePanel: Boolean(rank.canUsePanel),
  }));

const crossServerCommandsJson = (experience) =>
  (Array.isArray(experience.config?.commands) ? experience.config.commands : [])
    .filter((command) => command.crossServer)
    .map((command) => ({
      name: command.name,
      description: command.description ?? '',
      level: command.level,
      lockToRank: Boolean(command.lockToRank),
      params: Array.isArray(command.params) ? command.params : [],
    }));

// Who can delete things besides the owner, each as the ID of the lowest rank that can, "owner" for nobody else, or "game"
// for infractions that go by the game's own ManageInfractionRank (`gameRank`)
const webPermissionsJson = (experience) => ({
  deleteLogs: experience.webPermissions?.deleteLogs ?? 'owner',
  manageInfractions: experience.webPermissions?.manageInfractions ?? 'game',
  gameRank: experience.config?.manageInfractionRank ?? null,
});

// Ban details in the shape the panel shows them
function banJson({ userId = null, startTime, durationSeconds, displayReason, privateReason, staff = null, excludeAltAccounts = null }) {
  const start = startTime ? new Date(startTime) : null;
  const valid = start && !Number.isNaN(start.getTime());
  return {
    userId,
    startTime: valid ? start.toISOString() : null,
    durationSeconds: durationSeconds > 0 ? durationSeconds : null,
    expiresAt: valid && durationSeconds > 0 ? new Date(start.getTime() + durationSeconds * 1000).toISOString() : null,
    displayReason: displayReason ?? '',
    privateReason: privateReason ?? '',
    staff,
    excludeAltAccounts,
  };
}

const robloxBan = (userId, restriction) =>
  banJson({
    userId,
    startTime: restriction.startTime,
    durationSeconds: openCloud.parseDuration(restriction.duration),
    displayReason: restriction.displayReason,
    privateReason: restriction.privateReason,
    excludeAltAccounts: restriction.excludeAltAccounts ?? null,
  });

const mirrorBan = (infraction) =>
  banJson({
    userId: infraction.targetId,
    startTime: infraction.time * 1000,
    durationSeconds: infraction.durationSeconds,
    displayReason: infraction.reason,
    privateReason: infraction.privateReason,
    staff: infraction.staffId ? { userId: infraction.staffId, username: null } : null,
    excludeAltAccounts: infraction.excludeAltAccounts ?? null,
  });

// Fills in names and avatars of banned players and the staff who banned them
async function addBanNames(bans) {
  const ids = bans.flatMap((ban) => [ban.userId, ban.staff?.userId]).filter(Boolean);
  const [users, avatars] = await Promise.all([orEmpty(access.getUsers(ids)), orEmpty(access.getAvatars(bans.map((ban) => ban.userId)))]);
  return bans.map((ban) => ({
    ...ban,
    username: users.get(ban.userId)?.username ?? null,
    displayName: users.get(ban.userId)?.displayName ?? null,
    avatarUrl: avatars.get(ban.userId) ?? null,
    staff: ban.staff && { userId: ban.staff.userId, username: users.get(ban.staff.userId)?.username ?? null },
  }));
}

// Active bans from Roblox (needs an Open Cloud key that can read bans). Cursors start with "r:".
async function robloxBans(experience, apiKey, cursor) {
  const page = await openCloud.listRestrictions(apiKey, experience.universeId, cursor.startsWith('r:') ? cursor.slice(2) : '');
  const bans = (Array.isArray(page?.userRestrictions) ? page.userRestrictions : [])
    .map((item) => ({ userId: parseId(String(item?.user ?? '').replace(/^users\//, '')), restriction: item?.gameJoinRestriction }))
    .filter(({ userId, restriction }) => userId && restriction?.active)
    .map(({ userId, restriction }) => robloxBan(userId, restriction));
  // Roblox doesn't say who banned someone, so it's taken from their latest ban in the SRX records
  const latest = await unlessDown(
    SrxInfraction.aggregate([
      { $match: { universeId: experience.universeId, targetId: { $in: bans.map((ban) => ban.userId) }, type: 'Ban', deletedAt: null } },
      { $sort: { time: -1 } },
      { $group: { _id: '$targetId', staffId: { $first: '$staffId' } } },
    ]),
    []
  );
  const staff = new Map(latest.map((item) => [item._id, item.staffId]));
  for (const ban of bans) if (staff.get(ban.userId)) ban.staff = { userId: staff.get(ban.userId), username: null };
  const nextToken = typeof page?.nextPageToken === 'string' && page.nextPageToken ? page.nextPageToken : null;
  return { source: 'roblox', bans: await addBanNames(bans), nextCursor: nextToken ? `r:${nextToken}` : null };
}

// Active bans worked out from the SRX records: players whose latest ban or unban is a ban that hasn't ended. Cursors
// start with "s:".
async function srxBans(experience, cursor) {
  const offset = (cursor.startsWith('s:') && parseInteger(cursor.slice(2), 0, 1_000_000)) || 0;
  const bans = SrxInfraction.aggregate([
    { $match: { universeId: experience.universeId, type: { $in: ['Ban', 'Unban'] }, deletedAt: null } },
    { $sort: { targetId: 1, time: -1 } },
    { $group: { _id: '$targetId', latest: { $first: '$$ROOT' } } },
    { $match: { 'latest.type': 'Ban', $or: [{ 'latest.endsAt': null }, { 'latest.endsAt': { $gt: new Date() } }] } },
    { $sort: { 'latest.time': -1, _id: 1 } },
    { $skip: offset },
    { $limit: BANS_PAGE + 1 },
  ]);
  // Azure DocumentDB always sorts in memory, so only MongoDB is asked to spill big sorts to disk
  const rows = await bans.option({ maxTimeMS: MAX_BANS_TIME, ...(usesArchive ? {} : { allowDiskUse: true }) });
  return {
    source: 'srx',
    bans: await addBanNames(rows.slice(0, BANS_PAGE).map((row) => mirrorBan(row.latest))),
    nextCursor: rows.length > BANS_PAGE ? `s:${offset + BANS_PAGE}` : null,
  };
}

// A player's ban: from Roblox with Open Cloud, otherwise from a recent lookup by a game server or the SRX records,
// whichever is newer
async function banStatus(experience, userId) {
  const apiKey = experience.openCloud?.permissions?.bans ? openCloud.openCloudKey(experience) : null;
  if (apiKey) {
    try {
      const restriction = (await openCloud.getRestriction(apiKey, experience.universeId, userId))?.gameJoinRestriction;
      return { ban: restriction?.active ? robloxBan(userId, restriction) : null, banSource: 'roblox' };
    } catch (err) {
      console.error(`SRX Web Panel: reading a ban in ${experience.universeId} through Open Cloud failed:`, err.message);
    }
  }
  const [latest, lookup] = await Promise.all([
    SrxInfraction.findOne({ universeId: experience.universeId, targetId: userId, type: { $in: ['Ban', 'Unban'] }, deletedAt: null })
      .sort({ time: -1 })
      .lean(),
    SrxAction.findOne({ universeId: experience.universeId, targetId: userId, type: 'lookup', status: 'completed' })
      .sort({ completedAt: -1 })
      .lean(),
  ]);
  if (lookup?.result && (!latest || lookup.completedAt.getTime() / 1000 > latest.time)) {
    const ban = lookup.result.banned && lookup.result.ban;
    return { ban: ban ? banJson({ userId, ...ban }) : null, banSource: 'game' };
  }
  const active = latest?.type === 'Ban' && (!latest.endsAt || latest.endsAt > new Date());
  return { ban: active ? mirrorBan(latest) : null, banSource: 'srx' };
}

// An infraction as the panel gets it. `users` has the names of the staff in them.
const infractionJson = (item, users) => ({
  id: item.infractionId,
  type: item.type,
  reason: item.reason ?? '',
  duration: item.duration ?? '',
  staffId: item.staffId ?? null,
  staffName: users.get(item.staffId)?.username ?? null,
  time: item.time,
  deletable: Boolean(item.deletable),
  source: item.source ?? 'game',
});

// A player's infractions. With an Open Cloud key that can read data stores, they're read from the game's DataStore
// first and saved with the others.
async function infractionsFor(experience, userId) {
  const { universeId } = experience;
  // Not kept in a variable, so what may be a lot is gone while they're saved
  const save = (value) => records.saveInfractions(universeId, userId, records.parseDataStoreInfractions(value), new Date());
  const wasRead = await records.readDataStore(experience, 'USERINFRACTIONS', userId, save);
  const rows = await SrxInfraction.find({ universeId, targetId: userId, deletedAt: null })
    .sort({ time: -1 })
    .limit(MAX_INFRACTIONS)
    .lean();
  const staff = await orEmpty(access.getUsers(rows.map((item) => item.staffId).filter(Boolean)));
  return {
    infractions: rows.map((item) => infractionJson(item, staff)),
    infractionSource: wasRead ? 'datastore' : 'srx',
    warning: wasRead === false ? "The game's DataStore couldn't be read, so these infractions come from the SRX records." : null,
  };
}

// The panel background: the theme the player picked in-game, or the experience's default theme
async function themeFor(experience, staff) {
  let theme = null;
  let source = 'none';
  if (staff?.theme) {
    theme = staff.theme;
    source = 'player';
  } else if (experience.config?.defaultTheme?.assetId) {
    theme = experience.config.defaultTheme;
    source = 'experience';
  }
  const imageUrl = theme?.assetId ? await access.getThemeImageUrl(theme.assetId).catch(() => null) : null;
  return {
    imageUrl,
    transparency: theme ? theme.transparency : 1,
    source,
  };
}

// The experience's name and owner as they are on Roblox now, saved if they've changed
async function refreshDetails(experience) {
  const universe = await access.getUniverse(experience.universeId).catch(() => null);
  if (!universe?.creator) return experience;
  const changed =
    universe.name !== experience.name ||
    universe.creator.type !== experience.creator?.type ||
    universe.creator.id !== experience.creator?.id ||
    universe.creator.name !== experience.creator?.name;
  if (!changed) return experience;
  await SrxExperience.updateOne(
    { _id: experience._id },
    { $set: { name: universe.name, creator: universe.creator, rootPlaceId: universe.rootPlaceId } }
  );
  return { ...experience, name: universe.name, creator: universe.creator, rootPlaceId: universe.rootPlaceId };
}

// An incident for the website owner's logs, with the Discord account and the IP hash involved
function incidentJson(incident) {
  return {
    id: String(incident._id),
    source: incident.source,
    limiter: incident.limiter ?? null,
    route: incident.route ?? null,
    robloxId: incident.robloxId ?? null,
    robloxUsername: incident.robloxUsername ?? null,
    discordId: incident.discordId ?? null,
    universeId: incident.universeId ?? null,
    experienceName: incident.experienceName ?? null,
    jobId: incident.jobId ?? null,
    ipHash: incident.ipHash ?? null,
    hits: incident.hits ?? 0,
    firstAt: iso(incident.firstAt),
    lastAt: iso(incident.lastAt),
    details: incident.details ?? {},
  };
}

// A date sent as ?<name>=<ISO date>, or null when there's none
function dateParam(query, name) {
  const value = query[name];
  if (value === undefined || value === '') return null;
  const date = typeof value === 'string' && value.length <= 40 ? new Date(value) : null;
  if (!date || Number.isNaN(date.getTime())) throw badRequest(`${name} must be a date.`);
  return date;
}

// The filters of the website owner's logs: ?source=&user=&experience=&limiter=&since=&until=&q=. The time range is
// when the incidents were last hit.
function incidentFilter(query) {
  const given = (name) => query[name] !== undefined && query[name] !== '';
  const filter = {};
  const and = [];
  if (given('source')) {
    if (!INCIDENT_SOURCES.includes(query.source)) throw badRequest('Unknown source.');
    filter.source = query.source;
  }
  if (given('user')) {
    const user = typeof query.user === 'string' ? query.user.trim() : '';
    const userId = parseId(user);
    if (!userId && !isUsername(user)) throw badRequest('user must be a Roblox username or user ID.');
    const byName = { robloxUsername: { $regex: `^${escapeRegExp(user)}$`, $options: 'i' } };
    // Digits can be someone's username too
    and.push(userId ? { $or: [{ robloxId: String(userId) }, byName] } : byName);
  }
  if (given('experience')) {
    filter.universeId = parseId(query.experience);
    if (!filter.universeId) throw badRequest('experience must be a universe ID.');
  }
  if (given('limiter')) {
    if (typeof query.limiter !== 'string' || !LIMITER_NAME.test(query.limiter)) throw badRequest('Unknown limiter.');
    filter.limiter = query.limiter;
  }
  const since = dateParam(query, 'since');
  const until = dateParam(query, 'until');
  if (since && until && since > until) throw badRequest('since must be before until.');
  if (since || until) filter.lastAt = { ...(since ? { $gte: since } : {}), ...(until ? { $lte: until } : {}) };
  const search = cleanText(query.q, 100, 'The search');
  if (search) {
    const pattern = { $regex: escapeRegExp(search), $options: 'i' };
    and.push({ $or: [{ route: pattern }, { limiter: pattern }, { robloxUsername: pattern }] });
  }
  if (and.length) filter.$and = and;
  return filter;
}

// ?before=<ISO date>&limit=n for the website owner's logs
function incidentPage(query, filter) {
  const limit = query.limit === undefined ? 50 : parseInteger(query.limit, 1, 100);
  if (limit === null) throw badRequest('limit must be a whole number from 1 to 100.');
  const before = dateParam(query, 'before');
  if (before) filter.lastAt = { ...filter.lastAt, $lt: before };
  return SrxIncident.find(filter)
    .sort({ lastAt: -1 })
    .limit(limit + 1)
    .lean()
    .then((incidents) => ({
      incidents: incidents.slice(0, limit),
      nextBefore: incidents.length > limit ? iso(incidents[limit - 1].lastAt) : null,
    }));
}

// Who did something on this website, for a link to their Roblox profile. The website owner can be without one, when they
// logged in with Discord.
const personJson = (person) => (person?.username ? { robloxId: person.robloxId ?? null, username: person.username } : null);

// An experience in the website owner's list (see webAccess.js): who it belongs to, how busy it is and whether it can use
// the panel. `experience` is null when it was disconnected while turned off.
function listedJson({ experience, block }, icons, now) {
  const { universeId, name, rootPlaceId, creator } = experience ?? block;
  return {
    universeId,
    name: name ?? '',
    iconUrl: icons.get(universeId) ?? null,
    rootPlaceId: rootPlaceId ?? null,
    creator: creatorJson(creator),
    connected: Boolean(experience),
    connectedBy: personJson(experience?.connectedBy),
    connectedAt: iso(experience?.connectedAt),
    lastHeartbeatAt: iso(experience?.lastHeartbeatAt),
    version: experience?.version ?? null,
    online: experience ? onlineSummary(experience, now) : { servers: 0, players: 0 },
    turnedOff: block ? { at: iso(block.turnedOffAt), by: personJson(block.turnedOffBy) } : null,
  };
}

// Insights as the panel gets them, with the names and pictures of the people in them. What each staff member did is only
// for people who can change ranks, and everyone who's staff now is listed, whether they did anything or not. Spam reports
// are only for the owner, like on the Logs page.
async function insightsJson({ universeId, creator }, data, permissions) {
  const showStaff = permissions.setRank;
  const ownerId = creator?.type === 'User' ? creator.id : null;
  const members = showStaff ? await SrxStaff.find({ universeId, isStaff: true }, MEMBER_FIELDS).sort({ rankId: -1 }).limit(MAX_MEMBERS).lean() : [];
  const byId = new Map(members.map((member) => [member.userId, member]));
  const active = new Set(data.staff.map((row) => row.userId));
  const inactive = members.filter((member) => !active.has(member.userId)).map(({ userId }) => ({ userId, minutes: 0, commands: 0, actions: {} }));
  const rows = showStaff ? insights.mostActive([...data.staff, ...inactive]) : [];
  const people = [...data.infractions.top.map((player) => player.userId), ...rows.map((row) => row.userId)];
  const [users, avatars] = await Promise.all([
    orEmpty(access.getUsers(people.filter((userId) => !byId.has(userId)))),
    orEmpty(access.getAvatars(people)),
  ]);
  const person = (userId) => ({
    userId,
    username: (byId.get(userId) ?? users.get(userId))?.username ?? null,
    displayName: (byId.get(userId) ?? users.get(userId))?.displayName ?? null,
    avatarUrl: avatars.get(userId) ?? null,
  });
  return {
    ...data,
    infractions: { ...data.infractions, top: data.infractions.top.map((player) => ({ ...player, ...person(player.userId) })) },
    security: { ...data.security, spam: permissions.manageConnection ? data.security.spam : null },
    staff: showStaff
      ? rows.map((row) => {
          const member = byId.get(row.userId);
          return {
            ...row,
            ...person(row.userId),
            // Null for people who aren't staff any more. Owners who only use the web panel aren't on the staff list.
            rankName: member?.rankName ?? (row.userId === ownerId ? access.OWNER_RANK.name : null),
            rankColour: member?.rankColour ?? null,
            lastSeenAt: iso(member?.lastSeenAt),
          };
        })
      : null,
  };
}

// A list sent as ?<name>=<some of `allowed`, separated by commas>, or null when there's none
function listParam(query, name, allowed) {
  const value = query[name];
  if (value === undefined || value === '') return null;
  const items = typeof value === 'string' && value.length <= 200 ? value.split(',').map((item) => item.trim()) : [''];
  if (!items.every((item) => allowed.includes(item))) throw badRequest(`${name} must be a list of: ${allowed.join(', ')}.`);
  return [...new Set(items)];
}

// The filters of an experience's Logs page: ?category=&level=&q=&userId=&jobId=&before=&limit=. Categories that aren't in
// `visible` (the ones the viewer can see, or can delete) are left out without a word.
function logFilters(query, visible) {
  const categories = (listParam(query, 'category', [...logs.CATEGORIES, logs.INCIDENTS]) ?? visible).filter((category) => visible.includes(category));
  const levels = listParam(query, 'level', logs.LEVELS);
  const given = (name) => query[name] !== undefined && query[name] !== '';
  const userId = given('userId') ? parseId(query.userId) : null;
  if (given('userId') && !userId) throw badRequest('userId must be a Roblox user ID.');
  if (given('jobId') && !isJobId(query.jobId)) throw badRequest('jobId must be the job ID of a game server.');
  const before = given('before') ? logs.parseCursor(query.before) : null;
  if (given('before') && !before) throw badRequest('Invalid cursor.');
  const limit = query.limit === undefined ? 50 : parseInteger(query.limit, 1, 100);
  if (limit === null) throw badRequest('limit must be a whole number from 1 to 100.');
  return {
    categories,
    levels,
    search: cleanText(query.q, 100, 'The search'),
    userId,
    jobId: given('jobId') ? query.jobId : null,
    before,
    limit,
  };
}

// Whether help tickets are hidden from someone, and so is what the logs say about them. Games before SRX 3.5 have no
// setting for who can see them, so there everyone with the panel does.
const hidesTickets = ({ experience, permissions }) => Boolean(experience.config?.tickets) && !permissions.tickets && !permissions.manageConnection;

// The browser API of the SRX Web Panel (section 4 of the SRX Web Panel spec), for /api/srx. `unconnected` and
// `connections` are the game API's caches of universes that aren't connected and of ones that are. `alerts` is what sends
// staff alerts to Discord (see alerts.js), which has routes of its own here.
function createPanelRouter(limiters, { unconnected, connections, alerts = null } = {}) {
  const router = createRouter();
  const insightsCache = access.createCache(300);
  // Requests are handled a few at a time for each person (the panel itself only sends a few), and so is what takes a lot of
  // memory or time. Bodies are counted in bytes, by how much memory they need while they come in and are handled.
  const requests = new Gate(100, { each: 8, waiting: 600, waitingEach: 40 });
  const bodies = { arriving: new Gate(4 * MB, { each: MB / 2 }), handling: new Gate(8 * MB, { each: 2 * MB, waiting: Infinity }) };
  const imports = {
    arriving: new Gate(16 * IMPORT_BODY_LIMIT, { each: IMPORT_BODY_LIMIT, waitingEach: 2 * IMPORT_BODY_LIMIT }),
    handling: new Gate(READ_BODY * IMPORT_BODY_LIMIT, { waiting: Infinity }),
  };
  const listing = new Gate(6, { each: 1, waiting: 100, waitingEach: 8 });
  const bigPages = new Gate(6, { each: 2, waiting: 100, waitingEach: 8 });
  const readingLogs = new Gate(4, { each: 2, waiting: 60, waitingEach: 8 });
  const exporting = new Gate(4, { each: 1, waiting: 20, waitingEach: 4 });
  // These can keep the database busy for a while, so they're by experience
  const computing = new Gate(3, { each: 1, waiting: 40, waitingEach: 10 });
  const searching = new Gate(3, { each: 1, waiting: 60, waitingEach: 10 });

  // Does `work` once `gate` has room for `key`'s
  async function through(gate, key, work) {
    const leave = await gate.enter(key);
    if (!leave) throw busy();
    try {
      return await work();
    } finally {
      leave();
    }
  }

  // Does what can keep the database with the history busy for a while. The time it takes counts for the person who asked for
  // it, once isOverTime let them.
  async function charged({ user }, work) {
    const started = Date.now();
    try {
      return await work();
    } finally {
      limiters.webHeavy.charge(String(user.userId), (Date.now() - started) / 1000);
    }
  }
  const timed = (gate, locals, work) => through(gate, locals.experience.universeId, () => charged(locals, work));
  const isOverTime = (req, res) => isRateLimited(req, res, limiters.webHeavy, String(res.locals.user.userId), webIncident(res.locals), { cost: 0 });

  const who = (req) => getSrxSession(req)?.robloxId ?? hashIp(req.ip);
  const refuseBusy = (req, res, gate) => {
    if (gate.isCrowdedBy(who(req))) {
      const session = getSrxSession(req);
      recordIncident({
        source: 'web',
        limiter: BUSY_LIMIT,
        key: who(req),
        route: routeLabel(req),
        robloxId: session?.robloxId,
        robloxUsername: session?.username,
        ipHash: hashIp(req.ip),
      });
    }
    res.set('Retry-After', '5').status(429).json({ error: busy().code, message: busy().message, retryAfter: 5 });
  };

  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Requests sent by other websites. Browsers don't send them the SameSite session cookie anyway.
    if (!['GET', 'HEAD'].includes(req.method) && fromOtherSite(req)) {
      return res.status(403).json({ error: 'forbidden', message: 'Changes can only be made on the website itself.' });
    }
    next();
  });
  const limitedBy = (limiter) => (req, res, next) => {
    if (!isBrowserRateLimited(req, res, limiters, undefined, limiter)) next();
  };
  const inTurn = takePlace(requests, who, refuseBusy);

  function requireUser(req, res, next) {
    const session = getSrxSession(req);
    if (!session) return res.status(401).json({ error: 'not_logged_in', message: 'Log in with Roblox to use the SRX Web Panel.' });
    res.locals.user = { userId: Number(session.robloxId), username: session.username, displayName: session.displayName };
    next();
  }

  // Loads the experience in the URL, for people who can use the panel for it. From here on, res.locals is a context for
  // what they do in it (see actions.js).
  async function loadExperience(req, res, next) {
    Object.assign(res.locals, await findContext(req.params.universeId, res.locals.user));
    next();
  }

  const requirePermission = (name, message) => (req, res, next) => {
    if (!res.locals.permissions[name]) throw new RequestError(403, 'forbidden', message);
    next();
  };
  const requireOwner = requirePermission('manageConnection', 'Only the owner of the experience can do this.');

  async function requireTurnedOn(req, res, next) {
    await checkTurnedOn(res.locals);
    next();
  }
  const experienceRoute = [requireUser, loadExperience, requireTurnedOn];

  // Who went over a limit of their own, for the incident
  const webIncident = ({ user, experience }) => ({
    source: 'web',
    robloxId: user.userId,
    robloxUsername: user.username,
    universeId: experience.universeId,
    experienceName: experience.name,
  });

  // Imports a piece of a backup of the experience: { importId, universeId, exportedAt, kind, items }. The browser sends
  // them one after the other. They're bigger than anything else sent here, so they're only read for the experience's owner.
  router.post(
    '/experiences/:universeId/import',
    limitedBy(limiters.webImport),
    inTurn,
    experienceRoute,
    requireOwner,
    jsonBody({ limit: IMPORT_BODY_LIMIT, ...imports, keyOf: who, refuse: refuseBusy, deadline: IMPORT_DEADLINE }),
    async (req, res) => {
      const { experience, user } = res.locals;
      const { universeId } = experience;
      const now = Date.now();
      const piece = transfer.readPiece(req.body, universeId, now);
      const rows = Math.max(piece.items.length, Math.ceil(req.bodySize / IMPORT_ROW_SIZE));
      const short = takeAll([[limiters.webImportRows, String(user.userId)], [limiters.webImportRowsAll, 'all']], rows);
      if (short) {
        sendRateLimited(res, short.retryAfter);
        recordIncident({
          ...webIncident(res.locals),
          limiter: short.limiter.name,
          key: String(user.userId),
          route: routeLabel(req),
          ipHash: hashIp(req.ip),
          details: { rows },
        });
        return;
      }
      const result = await transfer.importPiece(universeId, user, piece, now);
      if (result.added) insightsCache.deleteWhere((key) => key.startsWith(`${universeId}:`));
      res.json(result);
    }
  );

  // Everything else. Only people who are logged in have something to send (the website owner may only be with Discord).
  const json = jsonBody({ limit: BODY_LIMIT, ...bodies, keyOf: who, refuse: refuseBusy });
  router.use(limitedBy(null), inTurn, (req, res, next) => (getSrxSession(req) ?? getSession(req) ? json(req, res, next) : next()));

  // The website owner's list of experiences. They can't open or moderate them, unless they could anyway.
  async function requireSiteOwner(req, res, next) {
    if (!(await isSiteOwner(req))) throw new RequestError(403, 'forbidden', 'Only the owner of this website can do this.');
    next();
  }

  router.get('/experiences', requireUser, async (req, res) => {
    const { user } = res.locals;
    const describe = (experience, rank) => ({
      universeId: experience.universeId,
      name: experience.name ?? '',
      role: rank.owner ? 'owner' : 'staff',
      rankId: rank.id,
      rankName: rank.name,
      rankColour: rank.colour ?? null,
      online: onlineSummary(experience, Date.now()),
      lastHeartbeatAt: iso(experience.lastHeartbeatAt),
    });
    const { usable, partial, groupRoles, ownedGroups } = await through(listing, user.userId, () => access.findPanelExperiences(user, describe));
    const connectable = await access.findConnectableExperiences(user, ownedGroups, groupRoles);
    const turnedOff = await webAccess.turnedOffIds();
    const icons = await orEmpty(access.getGameIcons([...usable, ...connectable.games].map((game) => game.universeId)));
    res.json({
      connected: usable
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((item) => ({ ...item, iconUrl: icons.get(item.universeId) ?? null, turnedOff: turnedOff.has(item.universeId) })),
      connectable: connectable.games.map((game) => ({
        universeId: game.universeId,
        name: game.name,
        iconUrl: icons.get(game.universeId) ?? null,
        creator: creatorJson(game.creator),
        turnedOff: turnedOff.has(game.universeId),
      })),
      ...(partial || connectable.partial
        ? { warning: "Roblox couldn't be reached, so some experiences may be missing. Try again in a moment." }
        : {}),
    });
  });

  // Connects an experience the user owns. The connection key is only ever sent back here and when it's replaced.
  router.post('/experiences', requireUser, async (req, res) => {
    const { user } = res.locals;
    const universeId = parseId(isObject(req.body) ? req.body.universeId : null);
    if (!universeId) throw badRequest('Choose an experience to connect.');
    const universe = await access.getUniverse(universeId);
    if (!universe?.creator) throw new RequestError(404, 'not_found', "That experience doesn't exist.");
    if (!(await access.isExperienceOwner({ universeId, creator: universe.creator }, user.userId))) {
      throw new RequestError(403, 'forbidden', 'Only the owner of an experience can connect it.');
    }
    if (await webAccess.isTurnedOff(universeId)) throw new RequestError(403, 'turned_off', TURNED_OFF);

    const key = generateConnectionKey(universeId);
    const now = new Date();
    try {
      await SrxExperience.create({
        universeId,
        name: universe.name,
        rootPlaceId: universe.rootPlaceId,
        creator: universe.creator,
        connectedBy: { robloxId: String(user.userId), username: user.username },
        connectedAt: now,
        keyHash: hashConnectionKey(key),
        keyPrefix: connectionKeyPrefix(key),
        keyRotatedAt: now,
      });
    } catch (err) {
      if (err.code === 11000) throw new RequestError(409, 'already_connected', 'This experience is already connected.');
      throw err;
    }
    // Its game servers may have been told it isn't connected a moment ago (or had a key from an earlier connection)
    unconnected?.delete(universeId);
    connections?.delete(universeId);
    console.log(`SRX Web Panel: ${user.username} connected experience ${universeId}`);
    // Notes and answers that were still waiting when it was last disconnected may not have heard of that yet
    await records.failExpiredLeases(universeId, now).catch((err) => console.error(`SRX Web Panel: settling actions of experience ${universeId} failed:`, err.message));
    const icons = await orEmpty(access.getGameIcons([universeId]));
    res.status(201).json({
      key,
      experience: {
        universeId,
        name: universe.name,
        iconUrl: icons.get(universeId) ?? null,
        role: 'owner',
        creator: creatorJson(universe.creator),
        keyPrefix: connectionKeyPrefix(key),
        online: { servers: 0, players: 0 },
        lastHeartbeatAt: null,
      },
    });
  });

  router.get('/experiences/:universeId', experienceRoute, async (req, res) => {
    const { rank, staff, permissions, user } = res.locals;
    const experience = await refreshDetails(res.locals.experience);
    const { universeId } = experience;
    const staffOnline = await records.findStaffOnline(universeId);
    const [icons, avatars, theme, openTickets] = await Promise.all([
      orEmpty(access.getGameIcons([universeId])),
      orEmpty(access.getAvatars(staffOnline.map((member) => member.userId))),
      themeFor(experience, staff),
      // The overview needs nothing else from the database with the history, so it works without
      permissions.tickets && isArchiveConnected() ? unlessDown(helpTickets.countOpen(universeId), null) : null,
    ]);

    await through(bigPages, user.userId, async () => {
      const found = (await SrxExperience.findOne({ universeId }).select(OVERVIEW_FIELDS).lean()) ?? {};
      const servers = records.freshServers(found);
      res.json({
        experience: {
          universeId,
          name: experience.name ?? '',
          iconUrl: icons.get(universeId) ?? null,
          creator: creatorJson(experience.creator),
          version: experience.version ?? null,
          servers: servers.map((server) => ({
            jobId: server.jobId,
            placeId: server.placeId ?? null,
            playerCount: server.playerCount ?? 0,
            maxPlayers: server.maxPlayers ?? 0,
            privateServer: Boolean(server.privateServer),
            version: server.version ?? null,
            uptime: server.uptime ?? 0,
            lastSeen: iso(server.lastSeen),
          })),
          playerCount: servers.reduce((total, server) => total + (server.playerCount || 0), 0),
          staffOnline: staffOnline.map((member) => ({
            userId: member.userId,
            username: member.username,
            displayName: member.displayName,
            rankName: member.rankName,
            rankColour: member.rankColour ?? null,
            avatarUrl: avatars.get(member.userId) ?? null,
          })),
          lastHeartbeatAt: iso(experience.lastHeartbeatAt),
          connectedAt: iso(experience.connectedAt),
          // Only the owner can replace the key, so only they need to see which one is in use
          keyPrefix: permissions.manageConnection ? experience.keyPrefix ?? null : null,
          openCloud: openCloudSummary(experience, permissions.manageConnection),
          configured: Boolean(experience.config),
          excludeAltsInBans: Boolean(experience.config?.excludeAltsInBans),
          // The web action types the game can run, and what rank changes and the Commands tab need
          actions: records.gameActions(experience),
          saveRanks: Boolean(experience.config?.saveRanks),
          ranks: ranksJson(experience),
          crossServerCommands: crossServerCommandsJson(found),
          // Commands the panel goes by that the game doesn't have
          missingCommands: access.missingCommands(experience),
          webPermissions: permissions.manageConnection ? webPermissionsJson(experience) : null,
          presetReasons: experience.config?.presetReasons ?? [],
          openTickets,
          discordAlerts: permissions.manageConnection ? alerts?.summary(experience) ?? null : null,
        },
        me: {
          role: rank.owner ? 'owner' : 'staff',
          rankId: rank.id,
          rankName: rank.name,
          rankColour: rank.colour ?? null,
          permissions,
        },
        theme,
      });
    });
  });

  router.get('/experiences/:universeId/bans', experienceRoute, async (req, res) => {
    const { experience } = res.locals;
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : '';
    if (cursor.length > 1000) throw badRequest('Invalid cursor.');
    let result = null;
    let warning = null;
    const apiKey = experience.openCloud?.permissions?.bans ? openCloud.openCloudKey(experience) : null;
    if (apiKey && !cursor.startsWith('s:')) {
      try {
        result = await robloxBans(experience, apiKey, cursor);
      } catch (err) {
        console.error(`SRX Web Panel: listing bans in ${experience.universeId} through Open Cloud failed:`, err.message);
        warning = "Roblox Open Cloud couldn't be reached, so these bans come from the SRX records.";
      }
    }
    if (!result) {
      if (isOverTime(req, res)) return;
      result = await timed(searching, res.locals, () => srxBans(experience, cursor));
    }
    const pending = await SrxAction.find({
      universeId: experience.universeId,
      type: { $in: ['ban', 'unban'] },
      status: { $in: ['pending', 'claimed'] },
    })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    res.json({ ...result, pending: pending.map(records.webAction), ...(warning ? { warning } : {}) });
  });

  router.get('/experiences/:universeId/users/:query', experienceRoute, async (req, res) => {
    const { experience } = res.locals;
    const user = await findUser(req.params.query);
    const [target, avatars, ban, infractions, noted, jobId] = await Promise.all([
      access.resolveAccess(experience, user).catch(() => ({ rank: null })),
      orEmpty(access.getAvatars([user.userId])),
      banStatus(experience, user.userId),
      infractionsFor(experience, user.userId),
      notes.notesFor(res.locals, user.userId),
      records.serverOf(experience.universeId, user.userId),
    ]);
    const warning = infractions.warning ?? noted.warning;
    res.json({
      user: { ...user, avatarUrl: avatars.get(user.userId) ?? null },
      ...ban,
      rank: target.rank ? { id: target.rank.id, name: target.rank.name, colour: target.rank.colour ?? null } : null,
      owner: Boolean(target.rank?.owner),
      online: jobId ? { jobId } : null,
      infractions: infractions.infractions,
      infractionSource: infractions.infractionSource,
      notes: noted.notes,
      ...(warning ? { warning } : {}),
    });
  });

  // Answers with what was `made`, and a `warning` when there's one
  const created = (res, { warning, ...made }) => res.status(201).json({ ...made, ...(warning ? { warning } : {}) });
  const textOf = (req) => (isObject(req.body) ? req.body.text : undefined);

  // Notes about a player, for people who can see them: { text } adds one
  router.post('/experiences/:universeId/users/:userId/notes', experienceRoute, async (req, res) => {
    created(res, await notes.addNote(res.locals, req.params.userId, textOf(req)));
  });

  router.delete('/experiences/:universeId/users/:userId/notes/:noteId', experienceRoute, async (req, res) => {
    res.json({ ok: true, action: await notes.deleteNote(res.locals, req.params.userId, req.params.noteId) });
  });

  router.post('/experiences/:universeId/actions', experienceRoute, async (req, res) => {
    created(res, await createAction(res.locals, req.body));
  });

  router.get('/experiences/:universeId/actions', experienceRoute, async (req, res) => {
    const { user, permissions, experience: { universeId } } = res.locals;
    const limit = req.query.limit === undefined ? 50 : parseInteger(req.query.limit, 1, 100);
    if (limit === null) throw badRequest('limit must be a whole number from 1 to 100.');
    await records.failExpiredLeases(universeId, new Date());
    await through(bigPages, user.userId, async () => {
      const seen = hidesTickets(res.locals) ? { type: { $nin: ['answerTicket', 'closeTicket'] } } : {};
      const actions = await SrxAction.find({ ...records.listedFilter(universeId), ...seen }).sort({ createdAt: -1 }).limit(limit).lean();
      res.json({ actions: actions.map((action) => records.webActionFor(action, permissions)) });
    });
  });

  // Deleting finished actions from that list, for the experience's owner: they show what staff did, like the Moderation
  // logs. How many there are, and the `until` to delete those with:
  router.get('/experiences/:universeId/actions/count', experienceRoute, requireOwner, async (req, res) => {
    const until = new Date();
    res.json({ count: await records.countFinishedActions(res.locals.experience.universeId, until), until: until.toISOString() });
  });

  router.delete('/experiences/:universeId/actions', experienceRoute, requireOwner, async (req, res) => {
    const { user, experience: { universeId } } = res.locals;
    const until = dateParam(req.query, 'until');
    if (!until) throw badRequest('until is missing.');
    if (isOverTime(req, res)) return;
    const deleted = await timed(searching, res.locals, () => records.deleteFinishedActions(universeId, user, until));
    if (deleted) console.log(`SRX Web Panel: ${user.username} deleted ${deleted} finished actions of experience ${universeId}`);
    res.json({ ok: true, deleted });
  });

  router.delete('/experiences/:universeId/actions/:actionId', experienceRoute, requireOwner, async (req, res) => {
    const { user, experience: { universeId } } = res.locals;
    const { actionId } = req.params;
    if (isOverTime(req, res)) return;
    const deleted =
      OBJECT_ID.test(actionId) && (await timed(searching, res.locals, () => records.deleteFinishedActions(universeId, user, new Date(), actionId)));
    if (!deleted) throw new RequestError(404, 'not_found', "That action hasn't finished yet, or has already been deleted.");
    res.json({ ok: true });
  });

  // Every infraction, newest first: ?type=<infractions.TYPES, separated by commas>&user=<a username or user ID, for what
  // they got and gave>&before=&limit=
  router.get('/experiences/:universeId/infractions', experienceRoute, async (req, res) => {
    const { user, experience: { universeId } } = res.locals;
    const { query } = req;
    const types = listParam(query, 'type', infractions.TYPES) ?? infractions.TYPES;
    const before = query.before ? infractions.parseCursor(query.before) : null;
    if (query.before && !before) throw badRequest('Invalid cursor.');
    const limit = query.limit === undefined ? 50 : parseInteger(query.limit, 1, 100);
    if (limit === null) throw badRequest('limit must be a whole number from 1 to 100.');
    const person = query.user ? await findUser(query.user) : null;
    const read = () => infractions.findInfractions(universeId, { types, userId: person?.userId, before, limit });
    // Looking for some of them can mean going through all of them, and so can finding the ones that weren't deleted
    const searches = Boolean(person) || types.length < infractions.TYPES.length;
    if (isOverTime(req, res)) return;
    const page = await (searches ? timed(searching, res.locals, read) : through(readingLogs, user.userId, () => charged(res.locals, read)));
    const targets = page.infractions.map((item) => item.targetId);
    const [users, avatars] = await Promise.all([
      orEmpty(access.getUsers([...targets, ...page.infractions.map((item) => item.staffId)].filter(Boolean))),
      orEmpty(access.getAvatars(targets)),
    ]);
    res.json({
      infractions: page.infractions.map((item) => ({
        ...infractionJson(item, users),
        user: { userId: item.targetId, username: users.get(item.targetId)?.username ?? null, avatarUrl: avatars.get(item.targetId) ?? null },
      })),
      nextCursor: page.nextCursor,
    });
  });

  router.delete('/experiences/:universeId/infractions/:infractionId', experienceRoute, async (req, res) => {
    res.json({ ok: true, action: await deleteInfraction(res.locals, req.params.infractionId) });
  });

  // Help tickets, newest first, for people who can answer them: ?status=open|closed&before=<nextCursor>&limit=. `open` is how
  // many open ones there are altogether.
  const requireTickets = requirePermission('tickets', helpTickets.NOT_ALLOWED);
  router.get('/experiences/:universeId/tickets', experienceRoute, requireTickets, async (req, res) => {
    const { user, experience: { universeId } } = res.locals;
    const { query } = req;
    const status = query.status || 'open';
    if (!['open', 'closed'].includes(status)) throw badRequest('status must be open or closed.');
    const before = query.before ? logs.parseCursor(query.before) : null;
    if (query.before && !before) throw badRequest('Invalid cursor.');
    const limit = query.limit === undefined ? 50 : parseInteger(query.limit, 1, 100);
    if (limit === null) throw badRequest('limit must be a whole number from 1 to 100.');
    await through(bigPages, user.userId, async () => {
      const [page, open] = await Promise.all([helpTickets.findTickets(universeId, { status, before, limit }), helpTickets.countOpen(universeId)]);
      res.json({ tickets: await helpTickets.ticketsJson(page.tickets), nextCursor: page.nextCursor, open });
    });
  });

  const ticketJson = async (ticket) => (await helpTickets.ticketsJson([ticket]))[0];

  router.get('/experiences/:universeId/tickets/:ticketId', experienceRoute, requireTickets, async (req, res) => {
    const ticket = await helpTickets.getTicket(res.locals.experience.universeId, req.params.ticketId);
    if (!ticket) throw helpTickets.ticketNotFound();
    res.json({ ticket: await ticketJson(ticket) });
  });

  // Answers one: { text }
  router.post('/experiences/:universeId/tickets/:ticketId/answers', experienceRoute, async (req, res) => {
    const { ticket, warning } = await helpTickets.answerTicket(res.locals, req.params.ticketId, textOf(req));
    created(res, { ticket: await ticketJson(ticket), warning });
  });

  router.post('/experiences/:universeId/tickets/:ticketId/close', experienceRoute, async (req, res) => {
    const { ticket, warning } = await helpTickets.closeTicket(res.locals, req.params.ticketId);
    res.json({ ticket: await ticketJson(ticket), ...(warning ? { warning } : {}) });
  });

  // The experience's logs, newest first. SRX's own messages and the players caught spamming its remotes are only for the
  // experience's owner, and what's about help tickets for people who can see those.
  router.get('/experiences/:universeId/logs', experienceRoute, async (req, res) => {
    const { experience, permissions, user } = res.locals;
    const visible = logs.categoriesFor(permissions.manageConnection);
    const filters = { ...logFilters(req.query, visible), hideTickets: hidesTickets(res.locals) };
    const read = () => logs.findLogs(experience.universeId, filters);
    // Looking for something can mean going through all of them
    const searches = Boolean(filters.search || filters.userId || filters.jobId);
    if (searches && isOverTime(req, res)) return;
    const page = await (searches ? timed(searching, res.locals, read) : through(readingLogs, user.userId, read));
    const avatars = await orEmpty(access.getAvatars(page.logs.flatMap((log) => [log.actor?.userId, log.target?.userId]).filter(Boolean)));
    const withAvatar = (user) => user && { ...user, avatarUrl: avatars.get(user.userId) ?? null };
    res.json({
      logs: page.logs.map((log) => ({ ...log, actor: withAvatar(log.actor), target: withAvatar(log.target) })),
      nextCursor: page.nextCursor,
      categories: visible,
      deletable: permissions.deleteLogs ? logs.deletableCategories(permissions.manageConnection) : [],
      retentionDays: logs.RETENTION_DAYS,
    });
  });

  // Deleting logs, with the filters of the Logs page. The ones the person can't delete (or see) are left out.
  const requireLogDeletion = requirePermission('deleteLogs', "Your rank can't delete logs in this experience.");
  const deletionFilters = (req, locals) => ({
    ...logFilters(req.query, logs.deletableCategories(locals.permissions.manageConnection)),
    hideTickets: hidesTickets(locals),
  });

  // How many entries would be deleted, of which categories, and the `until` to delete those with
  router.get('/experiences/:universeId/logs/count', experienceRoute, requireLogDeletion, async (req, res) => {
    const { user, experience: { universeId } } = res.locals;
    const filters = deletionFilters(req, res.locals);
    if (isOverTime(req, res)) return;
    const until = new Date();
    const count = await timed(searching, res.locals, () => logs.countLogs(universeId, user, filters, until));
    res.json({ count, until: until.toISOString(), categories: filters.categories });
  });

  // Deletes the ones from up to ?until=<ISO date>. There can be more than fit in one request: then `done` is false, and the
  // browser asks again.
  router.delete('/experiences/:universeId/logs', experienceRoute, requireLogDeletion, async (req, res) => {
    const { user, experience: { universeId } } = res.locals;
    const filters = deletionFilters(req, res.locals);
    const until = dateParam(req.query, 'until');
    if (!until) throw badRequest('until is missing.');
    if (isOverTime(req, res)) return;
    const { deleted, imported, done } = await timed(searching, res.locals, () => logs.deleteLogs(universeId, user, filters, until));
    records.countStored('importedLogs', universeId, -imported);
    if (deleted) console.log(`SRX Web Panel: ${user.username} deleted ${deleted} log entries of experience ${universeId}`);
    res.json({ ok: true, deleted, done });
  });

  router.delete('/experiences/:universeId/logs/:logId', experienceRoute, requireLogDeletion, async (req, res) => {
    const { user, permissions, experience: { universeId } } = res.locals;
    const { logId } = req.params;
    if (isOverTime(req, res)) return;
    const categories = logs.deletableCategories(permissions.manageConnection);
    const result = isLogId(logId) ? await timed(searching, res.locals, () => logs.deleteLog(universeId, user, logId, categories, { hideTickets: hidesTickets(res.locals) })) : null;
    if (!result) throw new RequestError(404, 'not_found', "That entry has already been deleted, or you can't delete it.");
    records.countStored('importedLogs', universeId, -result.imported);
    res.json({ ok: true });
  });

  // How the experience is doing: ?range=7d|30d|90d|12m&tz=<time zone>. What each staff member did is only for people who
  // can change ranks (and the experience's owner).
  router.get('/experiences/:universeId/insights', experienceRoute, async (req, res) => {
    const { experience, permissions, user } = res.locals;
    const { universeId } = experience;
    const range = req.query.range === undefined ? '30d' : req.query.range;
    if (!insights.RANGES.has(range)) throw badRequest(`range must be one of: ${[...insights.RANGES.keys()].join(', ')}.`);
    const timeZone = insights.cleanTimeZone(req.query.tz ?? 'UTC');
    if (!timeZone) throw badRequest('tz must be a time zone, like Europe/London.');
    const key = `${universeId}:${range}:${timeZone}`;
    if (!insightsCache.peek(key)) {
      const cost = insights.daysRead(range);
      if (isOverTime(req, res) || isRateLimited(req, res, limiters.webInsights, String(user.userId), webIncident(res.locals), { cost })) return;
    }
    const data = await insightsCache.remember(key, INSIGHTS_TTL, () =>
      timed(computing, res.locals, () => insights.getInsights(experience, range, timeZone))
    );
    res.json(await insightsJson(experience, data, permissions));
  });

  // What the panel has on the experience, for its Data page
  router.get('/experiences/:universeId/data', experienceRoute, requireOwner, async (req, res) => {
    if (isOverTime(req, res)) return;
    res.json(await timed(searching, res.locals, () => transfer.describeData(res.locals.experience.universeId)));
  });

  // Downloads it: ?format=json&parts=<transfer.PARTS, separated by commas> for a backup, or ?format=csv&table=<one of
  // transfer.TABLES> for a spreadsheet (the logs' with the filters of the Logs page)
  router.get('/experiences/:universeId/export', experienceRoute, requireOwner, async (req, res) => {
    const { experience, user } = res.locals;
    const { format, table } = req.query;
    let send;
    if (format === 'json') {
      const parts = typeof req.query.parts === 'string' ? req.query.parts.split(',') : [];
      if (!parts.length || !parts.every((part) => transfer.PARTS.includes(part))) throw badRequest(`parts must be a list of: ${transfer.PARTS.join(', ')}.`);
      send = () => transfer.sendBackup(req, res, experience, parts);
    } else if (format === 'csv') {
      if (!transfer.TABLES.includes(table)) throw badRequest(`table must be one of: ${transfer.TABLES.join(', ')}.`);
      const filters = table === 'logs' ? logFilters(req.query, logs.categoriesFor(true)) : null;
      send = () => transfer.sendTable(req, res, experience, table, filters);
    } else {
      throw badRequest('format must be json or csv.');
    }
    // One at a time, until all of it has arrived
    const leave = await exporting.enter(user.userId);
    if (!leave) throw busy();
    whenOver(res, leave);
    if (isRateLimited(req, res, limiters.webExport, String(user.userId), webIncident(res.locals))) return;
    console.log(`SRX Web Panel: ${user.username} exported ${format === 'csv' ? table : 'a backup'} of experience ${experience.universeId}`);
    const started = Date.now();
    await send();
    limiters.webExport.charge(String(user.userId), Math.floor((Date.now() - started) / MINUTE));
  });

  // Deletes the log entries that were imported from backups
  router.delete('/experiences/:universeId/import/logs', experienceRoute, requireOwner, async (req, res) => {
    if (isOverTime(req, res)) return;
    res.json({ ok: true, removed: await timed(searching, res.locals, () => transfer.removeImportedLogs(res.locals.experience.universeId, res.locals.user)) });
  });

  // Sets who can delete things besides the owner: { deleteLogs, manageInfractions }, as in webPermissionsJson
  router.put('/experiences/:universeId/permissions', experienceRoute, requireOwner, async (req, res) => {
    const { experience, user } = res.locals;
    const { deleteLogs, manageInfractions } = isObject(req.body) ? req.body : {};
    const current = webPermissionsJson(experience);
    const ranks = ranksJson(experience).filter((rank) => rank.canUsePanel).map((rank) => rank.id);
    // A rank that's gone from the game since can stay picked
    const valid = ['owner', ...ranks, current.deleteLogs].includes(deleteLogs) && ['owner', 'game', ...ranks, current.manageInfractions].includes(manageInfractions);
    if (!valid) throw badRequest('Choose ranks that can use the web panel.');
    const webPermissions = { deleteLogs, ...(manageInfractions === 'game' ? {} : { manageInfractions }) };
    await SrxExperience.updateOne({ _id: experience._id }, { $set: { webPermissions } });
    console.log(`SRX Web Panel: ${user.username} changed who can delete logs (${deleteLogs}) and infractions (${manageInfractions}) in experience ${experience.universeId}`);
    res.json(webPermissionsJson({ ...experience, webPermissions }));
  });

  // Replaces the connection key. Game servers using the old one can't connect any more.
  router.post('/experiences/:universeId/key', experienceRoute, requireOwner, async (req, res) => {
    const { experience, user } = res.locals;
    const key = generateConnectionKey(experience.universeId);
    await SrxExperience.updateOne(
      { _id: experience._id },
      { $set: { keyHash: hashConnectionKey(key), keyPrefix: connectionKeyPrefix(key), keyRotatedAt: new Date() } }
    );
    connections?.delete(experience.universeId);
    console.log(`SRX Web Panel: ${user.username} replaced the connection key of experience ${experience.universeId}`);
    res.json({ key, keyPrefix: connectionKeyPrefix(key) });
  });

  // Disconnects the experience: its connection, staff list and actions that haven't run yet are deleted, and so is the
  // webhook for its staff alerts on Discord. Owners can still do this with the panel turned off for it, so they can always
  // have their Open Cloud key deleted.
  router.delete('/experiences/:universeId', requireUser, loadExperience, requireOwner, async (req, res) => {
    const { experience, user } = res.locals;
    const { universeId } = experience;
    // With the token of the webhook, which it takes to delete it at Discord
    const deleted = await SrxExperience.findOneAndDelete({ _id: experience._id }, { projection: { discordAlerts: 1 } }).lean();
    connections?.delete(universeId);
    await Promise.all([SrxStaff.deleteMany({ universeId }), records.dropWaitingActions(universeId)]);
    console.log(`SRX Web Panel: ${user.username} disconnected experience ${universeId}`);
    try {
      await alerts?.disconnect({ ...experience, discordAlerts: deleted?.discordAlerts });
    } catch (err) {
      console.error(`SRX Web Panel: disconnecting the Discord channel of experience ${universeId} failed:`, err.message);
    }
    res.json({ ok: true });
  });

  router.put('/experiences/:universeId/opencloud', experienceRoute, requireOwner, async (req, res) => {
    const { experience } = res.locals;
    if (!isEncryptionConfigured()) {
      throw new RequestError(
        503,
        'opencloud_unavailable',
        "Open Cloud keys can't be saved on this website yet, because it has no encryption key (srxencryptionkey) set up."
      );
    }
    const apiKey = isObject(req.body) && typeof req.body.apiKey === 'string' ? req.body.apiKey.trim() : '';
    if (!OPEN_CLOUD_KEY.test(apiKey)) throw badRequest('Paste a Roblox Open Cloud API key.');
    const permissions = await openCloud.probePermissions(apiKey, experience.universeId);
    if (!permissions.bans && !permissions.datastores) {
      throw new RequestError(
        400,
        'opencloud_rejected',
        "This key can't read this experience's bans or data stores. Check that it has the user-restrictions or DataStore permissions for this experience and that its IP restrictions allow any address."
      );
    }
    const last4 = apiKey.slice(-4);
    await SrxExperience.updateOne(
      { _id: experience._id },
      { $set: { openCloud: { encryptedKey: encryptSecret(apiKey), last4, permissions, updatedAt: new Date() } } }
    );
    res.json({ configured: true, available: true, last4, permissions });
  });

  router.delete('/experiences/:universeId/opencloud', experienceRoute, requireOwner, async (req, res) => {
    await SrxExperience.updateOne({ _id: res.locals.experience._id }, { $unset: { openCloud: 1 } });
    res.json({ configured: false, available: isEncryptionConfigured(), last4: null, permissions: { ...NO_OPEN_CLOUD } });
  });

  // Connecting a Discord channel for its staff alerts, for the experience's owner
  alerts?.addRoutes(router, { experienceRoute, requireOwner });

  // Every incident, for the website owner's logs (/srx/admin)
  router.get('/admin/incidents', async (req, res) => {
    if (!(await isSiteOwner(req))) throw new RequestError(403, 'forbidden', 'Only the owner of this website can see these logs.');
    const page = await incidentPage(req.query, incidentFilter(req.query));
    res.json({ incidents: page.incidents.map((incident) => incidentJson(incident)), nextBefore: page.nextBefore });
  });

  // Every connected experience, for the website owner: ?q=&access=on|off&before=<nextCursor>&limit=
  router.get('/admin/experiences', requireSiteOwner, async (req, res) => {
    const given = (name) => req.query[name] !== undefined && req.query[name] !== '';
    if (given('access') && !['on', 'off'].includes(req.query.access)) throw badRequest('access must be on or off.');
    if (given('before') && !OBJECT_ID.test(req.query.before)) throw badRequest('Invalid cursor.');
    const limit = req.query.limit === undefined ? 50 : parseInteger(req.query.limit, 1, 100);
    if (limit === null) throw badRequest('limit must be a whole number from 1 to 100.');
    const { items, nextCursor } = await webAccess.listExperiences({
      search: cleanText(req.query.q, 100, 'The search'),
      access: given('access') ? req.query.access : null,
      before: given('before') ? req.query.before : null,
      limit,
    });
    const icons = await orEmpty(access.getGameIcons(items.map(({ experience, block }) => (experience ?? block).universeId)));
    const now = Date.now();
    res.json({ experiences: items.map((item) => listedJson(item, icons, now)), nextCursor, counts: await webAccess.countExperiences() });
  });

  // Turns the panel off (or back on) for an experience: { webAccess: true or false }. Answers with it as it's listed now
  // (without its icon, which the page already has), or null when it isn't listed any more.
  router.put('/admin/experiences/:universeId', requireSiteOwner, async (req, res) => {
    const universeId = parseId(req.params.universeId);
    const allowed = isObject(req.body) ? req.body.webAccess : undefined;
    if (!universeId || typeof allowed !== 'boolean') throw badRequest('Send webAccess as true or false.');
    const session = getSession(req);
    const by = {
      robloxId: session?.roblox?.id ?? null,
      discordId: session?.discord?.id ?? null,
      username: (session?.roblox ?? session?.discord)?.username ?? null,
    };
    const item = allowed ? await webAccess.turnOn(universeId) : await webAccess.turnOff(universeId, by);
    console.log(`SRX Web Panel: ${by.username} turned the panel ${allowed ? 'on' : 'off'} for experience ${universeId}`);
    res.json({
      experience: item.experience || item.block ? listedJson(item, new Map(), Date.now()) : null,
      counts: await webAccess.countExperiences(),
    });
  });

  router.use((req, res) => res.status(404).json({ error: 'not_found', message: 'There is no such endpoint.' }));

  router.use((err, req, res, next) => {
    if (err instanceof RequestError) {
      if (err.details.retryAfter) res.set('Retry-After', String(err.details.retryAfter));
      return res.status(err.status).json({ error: err.code, message: err.message, ...err.details });
    }
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'bad_request', message: "The request couldn't be read." });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'too_large', message: 'The request is too big.' });
    if (err instanceof access.RobloxApiError) {
      console.error('SRX Web Panel: Roblox API error:', err.message);
      return res.status(503).json({ error: 'roblox_unavailable', message: "Roblox couldn't be reached. Please try again in a moment." });
    }
    if (err.status && err.status < 500) return res.status(err.status).json({ error: 'bad_request', message: "The request couldn't be read." });
    if (isTooSlow(err)) {
      return res.status(503).json({ error: 'too_slow', message: 'It took too long to look this up. A shorter time range or fewer filters can help.' });
    }
    if (isDown(err)) {
      reportDown(err);
      return res.status(503).json({
        error: 'database_unavailable',
        message: "The website can't reach its database right now, so this can't be loaded. It keeps trying, so please try again in a few minutes.",
      });
    }
    console.error('SRX Web Panel error:', err);
    res.status(500).json({ error: 'server_error', message: 'Something went wrong. Please try again.' });
  });

  return router;
}

module.exports = createPanelRouter;
