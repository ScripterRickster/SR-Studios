const { Types } = require('mongoose');
const SrxLog = require('../../models/SrxLog');
const SrxIncident = require('../../models/SrxIncident');
const { createCache } = require('./access');
const { isObject, parseId, parseInteger, clip, flatObject, isLogId, escapeRegExp } = require('./validate');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
// The categories games log, and how many entries of each an experience keeps. Past these, its oldest entries of the
// category are deleted.
const MAX_STORED = { system: 10_000, moderation: 50_000, security: 10_000, helptickets: 10_000, joins: 50_000, chat: 100_000 };
const CATEGORIES = Object.keys(MAX_STORED);
// Players caught spamming SRX's remotes (SrxIncident), shown with the logs
const INCIDENTS = 'incidents';
// Only the experience's owner sees these
const OWNER_CATEGORIES = ['system', INCIDENTS];
const LEVELS = ['info', 'warning', 'error'];
const RETENTION_DAYS = 30;
const KIND = /^[a-z-]{1,32}$/;
// What only the website writes: entries for actions taken on the web panel ("web-" IDs, of the kind "web-action") and
// spam reports ("incident-" IDs). Games can't send them, so they can't claim the ID of an action that's about to be
// created (and keep its entry from being written) or pass entries off as the web panel's.
const RESERVED_ID = /^(?:web|incident)-/i;
const RESERVED_KINDS = ['web-action', 'spam'];
// Where a page of the Logs page starts: "<time of the last entry in ms>_<its _id>"
const CURSOR = /^(\d{1,15})_([a-f0-9]{24})$/;
const WEB_VERBS = { ban: 'banned', unban: 'unbanned', kick: 'kicked', warn: 'warned' };

// When each experience's categories were last checked against how many entries they can keep
const capChecks = createCache(10_000);

const iso = (date) => (date ? new Date(date).toISOString() : null);
// Fields without a value are left out, so entries take less space
const withoutEmpty = (fields) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null && value !== ''));

// The categories someone sees on the Logs page: all of them for the experience's owner, otherwise all but SRX's own
// messages and the spam incidents
const categoriesFor = (owner) => (owner ? [...CATEGORIES, INCIDENTS] : CATEGORIES.filter((category) => !OWNER_CATEGORIES.includes(category)));

// ---------- entries from game servers ----------

// When a game says an entry happened (Unix milliseconds). Within the last day and the next 5 minutes (game servers'
// clocks are a little off, and entries can wait a while to be sent), otherwise now.
function logTime(value, now) {
  const time = typeof value === 'number' ? Math.floor(value) : NaN;
  return new Date(time >= now - DAY && time <= now + 5 * MINUTE ? time : now);
}

// Who did something, or had it done to them: { userId, username }, or null when neither is there
function logUser(value) {
  if (!isObject(value)) return null;
  const userId = parseId(value.userId);
  const username = clip(value.username, 32);
  return userId || username ? { userId, username: username || null } : null;
}

// A log entry as a game server sends it, or null when it isn't an object or its ID, category or message is missing or
// invalid (or it's one only the website writes)
function cleanLogEntry(entry, now) {
  if (!isObject(entry) || !isLogId(entry.id) || RESERVED_ID.test(entry.id) || !CATEGORIES.includes(entry.category)) return null;
  // Checked as it's saved, so "Web " or "web\u0000" can't pass for it either
  const source = clip(entry.source, 32);
  if (RESERVED_KINDS.includes(entry.kind) || source.toLowerCase() === 'web') return null;
  const message = clip(entry.message, 1000, { multiline: true });
  if (!message) return null;
  return withoutEmpty({
    id: entry.id,
    category: entry.category,
    kind: typeof entry.kind === 'string' && KIND.test(entry.kind) ? entry.kind : null,
    level: LEVELS.includes(entry.level) ? entry.level : 'info',
    at: logTime(entry.at, now),
    message,
    count: parseInteger(entry.count, 1, 1_000_000) ?? 1,
    actor: logUser(entry.actor),
    target: logUser(entry.target),
    command: clip(entry.command, 64),
    args: flatObject(entry.args, 12, 300),
    ok: typeof entry.ok === 'boolean' ? entry.ok : null,
    error: clip(entry.error, 200),
    source,
    details: flatObject(entry.details, 12, 2000),
  });
}

// How many entries an insert saved, when the only ones it couldn't save were already there
function insertedDespiteDuplicates(err) {
  const writeErrors = [].concat(err.writeErrors ?? []);
  if (!writeErrors.length || !writeErrors.every((writeError) => writeError.code === 11000)) throw err;
  return err.result?.insertedCount ?? 0;
}

// Deletes the experience's oldest entries of `category` past how many it can keep
async function trimCategory(universeId, category) {
  const filter = { universeId, category };
  const over = (await SrxLog.countDocuments(filter)) - MAX_STORED[category];
  if (over <= 0) return;
  // The newest of the entries to delete: it and everything older goes
  const [last] = await SrxLog.find(filter, { at: 1 }).sort({ at: 1, _id: 1 }).skip(over - 1).limit(1).lean();
  if (last) await SrxLog.deleteMany({ ...filter, at: { $lte: last.at }, $nor: [{ at: last.at, _id: { $gt: last._id } }] });
}

// Keeps the experience's `categories` within how many entries they can keep, checking each at most once a minute. The
// entries are saved either way, so failures are only reported (and checked again a minute later).
async function trimCategories(universeId, categories) {
  for (const category of new Set(categories)) {
    const key = `${universeId}:${category}`;
    if (capChecks.peek(key)) continue;
    capChecks.set(key, true, MINUTE);
    try {
      await trimCategory(universeId, category);
    } catch (err) {
      console.error(`SRX Web Panel: trimming the ${category} logs of experience ${universeId} failed:`, err.message);
    }
  }
}

// Saves log entries (from cleanLogEntry) sent by a game server. Entries the experience already has, sent again after a
// retry, are left as they are and counted as duplicates. Returns { accepted, duplicates }.
async function saveLogs(universeId, entries, { jobId, placeId }, now) {
  if (!entries.length) return { accepted: 0, duplicates: 0 };
  const docs = entries.map((entry) => withoutEmpty({ universeId, ...entry, jobId, placeId, receivedAt: now }));
  let accepted;
  try {
    accepted = (await SrxLog.collection.insertMany(docs, { ordered: false })).insertedCount;
  } catch (err) {
    accepted = insertedDespiteDuplicates(err);
  }
  await trimCategories(universeId, entries.map((entry) => entry.category));
  return { accepted, duplicates: entries.length - accepted };
}

// ---------- actions taken on the web panel ----------

// What the log says about an action taken on the web panel, like "Builderman banned Noob123 from the web panel". `shown`
// has names for what the action only has IDs of: `rank`, the name of the rank a rank change gives.
function webActionMessage({ type, actor, targetId, targetName, params = {} }, shown = {}) {
  const who = actor?.username || `User ${actor?.userId}`;
  const whom = targetName || `user ${targetId}`;
  if (type === 'announce') return `${who} made an announcement from the web panel`;
  if (type === 'deleteInfraction') return `${who} deleted an infraction of ${whom} from the web panel`;
  if (type === 'setRank') return `${who} changed ${whom}'s rank to ${shown.rank || `rank ${params.rankId}`} from the web panel`;
  if (type === 'command') return `${who} ran ${params.command}${targetId ? ` on ${whom}` : ''} from the web panel`;
  return `${who} ${WEB_VERBS[type] ?? type} ${whom} from the web panel`;
}

// What an action taken on the web panel was sent with, for the log (nothing secret is ever in an action). A command's are
// its arguments, with players by name in `shown.args` where they're known.
function webActionArgs({ type, params = {} }, shown = {}) {
  const days = params.durationDays;
  const args =
    type === 'command'
      ? withoutEmpty({ ...params.args, ...shown.args })
      : withoutEmpty({
          rank: type === 'setRank' ? shown.rank || `Rank ${params.rankId}` : null,
          reason: params.reason,
          privateReason: params.privateReason,
          duration: type === 'ban' ? (days ? `${days} day${days === 1 ? '' : 's'}` : 'Permanent') : null,
          excludeAlts: type === 'ban' ? params.excludeAlts : null,
          appliedViaCloud: params.appliedViaCloud || null,
          message: params.message,
          infractionId: params.infractionId,
        });
  return Object.keys(args).length ? args : null;
}

// The log entry of an action taken on the web panel
const webActionLogId = (action) => `web-${action._id}`;

// Logs an action taken on the web panel (anything but a lookup) as a moderation entry, waiting for a game server to run
// it. `shown` has names for what the action only has IDs of (see webActionMessage and webActionArgs). The action goes
// ahead either way, so failures are only reported.
async function logWebAction(action, shown = {}) {
  if (action.type === 'lookup') return;
  try {
    const now = new Date();
    await SrxLog.collection.insertOne(
      withoutEmpty({
        universeId: action.universeId,
        id: webActionLogId(action),
        category: 'moderation',
        kind: 'web-action',
        level: 'info',
        at: action.createdAt ?? now,
        message: webActionMessage(action, shown),
        count: 1,
        actor: { userId: action.actor?.userId ?? null, username: action.actor?.username ?? null },
        target: action.targetId ? { userId: action.targetId, username: action.targetName ?? null } : null,
        // A command is logged by its name, like the commands run in-game
        command: action.type === 'command' ? action.params?.command : action.type,
        args: webActionArgs(action, shown),
        source: 'web',
        receivedAt: now,
      })
    );
    await trimCategories(action.universeId, ['moderation']);
  } catch (err) {
    console.error(`SRX Web Panel: logging a ${action.type} in experience ${action.universeId} failed:`, err.message);
  }
}

// Marks the log entry of a finished action taken on the web panel as worked or failed. Like logWebAction, it never
// stops the action from finishing.
async function logActionResult(action) {
  if (!action || action.type === 'lookup') return;
  const ok = action.status === 'completed';
  try {
    await SrxLog.updateOne(
      { universeId: action.universeId, id: webActionLogId(action) },
      ok ? { $set: { ok: true }, $unset: { error: 1 } } : { $set: { ok: false, error: clip(action.error, 200) || 'failed' } }
    );
  } catch (err) {
    console.error(`SRX Web Panel: logging how a ${action.type} in experience ${action.universeId} went failed:`, err.message);
  }
}

// ---------- the Logs page ----------

const userJson = (user) => (user?.userId || user?.username ? { userId: user.userId ?? null, username: user.username ?? null } : null);

// An entry as the Logs page gets it
const logJson = (log) => ({
  id: log.id,
  category: log.category,
  kind: log.kind ?? null,
  level: log.level ?? 'info',
  at: iso(log.at),
  message: log.message ?? '',
  count: log.count ?? 1,
  actor: userJson(log.actor),
  target: userJson(log.target),
  command: log.command ?? null,
  args: log.args ?? null,
  ok: typeof log.ok === 'boolean' ? log.ok : null,
  error: log.error ?? null,
  source: log.source ?? null,
  details: log.details ?? null,
  jobId: log.jobId ?? null,
  placeId: log.placeId ?? null,
});

// A player the game caught spamming SRX's remotes (an SrxIncident), as an entry of the Logs page. Discord IDs and IP
// hashes are left out.
function incidentLogJson(incident) {
  const userId = parseId(incident.robloxId);
  const username = incident.robloxUsername ?? null;
  const hits = incident.hits ?? 0;
  const details = isObject(incident.details) ? incident.details : {};
  const who = username ?? (userId ? `User ${userId}` : 'Someone');
  return {
    id: `incident-${incident._id}`,
    category: INCIDENTS,
    kind: 'spam',
    level: 'warning',
    at: iso(incident.lastAt),
    message: `${who} spammed ${incident.route ?? 'a remote'} (${hits} request${hits === 1 ? '' : 's'})`,
    count: hits,
    actor: userJson({ userId, username }),
    target: null,
    command: null,
    args: null,
    ok: null,
    error: null,
    source: null,
    details: withoutEmpty({
      route: incident.route,
      limiter: incident.limiter,
      firstAt: iso(incident.firstAt),
      windowSeconds: Number.isFinite(details.windowSeconds) ? details.windowSeconds : null,
      kicked: Boolean(details.kicked),
    }),
    jobId: incident.jobId ?? null,
    placeId: null,
  };
}

// The cursor of the page after `entry` ({ at, _id })
const cursorAfter = (entry) => `${entry.at.getTime()}_${entry._id}`;

// A cursor from the Logs page as { at, id }, or null when it isn't one
function parseCursor(text) {
  const match = typeof text === 'string' ? CURSOR.exec(text) : null;
  return match ? { at: new Date(Number(match[1])), id: new Types.ObjectId(match[2]) } : null;
}

// Entries of `categories`, with system entries only of `levels` (when given). Levels only apply to SRX's own messages.
function categoryFilter(categories, levels) {
  if (!levels || !categories.includes('system')) return { category: { $in: categories } };
  const system = { category: 'system', level: { $in: levels } };
  const others = categories.filter((category) => category !== 'system');
  return others.length ? { $or: [{ category: { $in: others } }, system] } : system;
}

// Newest first, then by _id, the same order for entries and incidents
const newestFirst = (a, b) => b.at - a.at || (String(a._id) < String(b._id) ? 1 : String(a._id) > String(b._id) ? -1 : 0);

// A page of an experience's logs, newest first: entries of `categories` (with the spam incidents when they include
// "incidents"), matching `search` (text), `userId` (who did it or had it done to them) and `jobId`, from `before` (a
// parsed cursor) on. Entries and incidents are each read up to a page and merged by time, so the next page carries on
// right after the last entry on this one. Returns { logs, nextCursor }.
async function findLogs(universeId, { categories, levels = null, search = '', userId = null, jobId = null, before = null, limit }) {
  const pattern = search ? { $regex: escapeRegExp(search), $options: 'i' } : null;
  const after = (field) => (before ? { [field]: { $lte: before.at }, $nor: [{ [field]: before.at, _id: { $gte: before.id } }] } : {});
  const reads = [];

  const logCategories = categories.filter((category) => category !== INCIDENTS);
  if (logCategories.length) {
    const and = [categoryFilter(logCategories, levels)];
    if (pattern) and.push({ $or: ['message', 'actor.username', 'target.username', 'command'].map((field) => ({ [field]: pattern })) });
    if (userId) and.push({ $or: [{ 'actor.userId': userId }, { 'target.userId': userId }] });
    const filter = { universeId, ...(jobId ? { jobId } : {}), ...after('at'), $and: and };
    reads.push(
      SrxLog.find(filter)
        .sort({ at: -1, _id: -1 })
        .limit(limit + 1)
        .lean()
        .then((rows) => rows.map((row) => ({ at: row.at, _id: row._id, json: logJson(row) })))
    );
  }
  if (categories.includes(INCIDENTS)) {
    const filter = { universeId, source: 'game-remote', ...after('lastAt') };
    if (pattern) filter.$or = [{ robloxUsername: pattern }, { route: pattern }];
    if (userId) filter.robloxId = String(userId);
    if (jobId) filter.jobId = jobId;
    reads.push(
      SrxIncident.find(filter)
        .sort({ lastAt: -1, _id: -1 })
        .limit(limit + 1)
        .lean()
        .then((rows) => rows.map((row) => ({ at: row.lastAt, _id: row._id, json: incidentLogJson(row) })))
    );
  }

  const entries = (await Promise.all(reads)).flat().sort(newestFirst);
  const page = entries.slice(0, limit);
  return { logs: page.map((entry) => entry.json), nextCursor: entries.length > limit ? cursorAfter(page[page.length - 1]) : null };
}

module.exports = {
  MAX_STORED,
  CATEGORIES,
  INCIDENTS,
  LEVELS,
  RETENTION_DAYS,
  categoriesFor,
  cleanLogEntry,
  saveLogs,
  logWebAction,
  logActionResult,
  parseCursor,
  findLogs,
};
