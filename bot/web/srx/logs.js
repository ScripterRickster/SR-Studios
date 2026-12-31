const { Types } = require('mongoose');
const SrxLog = require('../../models/SrxLog');
const SrxImportedLog = require('../../models/SrxImportedLog');
const SrxIncident = require('../../models/SrxIncident');
const { createCache } = require('./access');
const { recordLogs } = require('./insights');
const { isObject, parseId, parseInteger, clip, flatObject, isJobId, isLogId, escapeRegExp } = require('./validate');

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
// How long the database can take to find a page of them, in ms
const MAX_QUERY_TIME = 20 * 1000;
// Entries deleted at once, and how long one request goes on deleting, in ms
const DELETE_BATCH = 1000;
const DELETE_TIME = 10 * 1000;
// What someone deletes within this time is logged as one entry, with how many of each category (by these names)
const DELETION_WINDOW = 10 * MINUTE;
const DELETION_DETAILS = { helptickets: 'helpTickets' };
// How long each argument of an entry can be, and the arguments and details of one altogether. Actions taken on the web
// panel have longer arguments than games send, so ones from backups can too.
const MAX_ARG = { game: 300, backup: 1000 };
const MAX_ARGS = 4000;
const MAX_DETAILS = 8000;
const KIND = /^[a-z-]{1,32}$/;
// What only the website writes: entries for actions taken on the web panel ("web-" IDs, of the kind "web-action") and
// spam reports ("incident-" IDs). Games can't send them, so they can't claim the ID of an action that's about to be
// created (and keep its entry from being written) or pass entries off as the web panel's.
const RESERVED_ID = /^(?:web|incident)-/i;
const RESERVED_KINDS = ['web-action', 'spam'];
const INCIDENT_ID = /^incident-[a-f0-9]{24}$/;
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

// The ones of them that can be deleted there. Spam reports can't, as they're this website's own records too. Moderation
// entries show what staff did, deleting entries included, so only the experience's owner can delete those.
const deletableCategories = (owner) => (owner ? CATEGORIES : categoriesFor(false).filter((category) => category !== 'moderation'));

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

// What's kept of a log entry that happened `at`, or null without a message. `maxArg` is how long its arguments can be.
function logFields(entry, at, maxArg) {
  const message = clip(entry.message, 1000, { multiline: true });
  if (!message) return null;
  return withoutEmpty({
    id: entry.id,
    category: entry.category,
    kind: typeof entry.kind === 'string' && KIND.test(entry.kind) ? entry.kind : null,
    level: LEVELS.includes(entry.level) ? entry.level : 'info',
    at,
    message,
    count: parseInteger(entry.count, 1, 1_000_000) ?? 1,
    actor: logUser(entry.actor),
    target: logUser(entry.target),
    command: clip(entry.command, 64),
    args: flatObject(entry.args, 12, maxArg, MAX_ARGS),
    ok: typeof entry.ok === 'boolean' ? entry.ok : null,
    error: clip(entry.error, 200),
    source: clip(entry.source, 32),
    details: flatObject(entry.details, 12, 2000, MAX_DETAILS),
  });
}

// A log entry as a game server sends it, or null when it isn't an object or its ID, category or message is missing or
// invalid (or it's one only the website writes)
function cleanLogEntry(entry, now) {
  if (!isObject(entry) || !isLogId(entry.id) || RESERVED_ID.test(entry.id) || !CATEGORIES.includes(entry.category)) return null;
  // Checked as it's saved, so "Web " or "web\u0000" can't pass for it either
  if (RESERVED_KINDS.includes(entry.kind) || clip(entry.source, 32).toLowerCase() === 'web') return null;
  return logFields(entry, logTime(entry.at, now), MAX_ARG.game);
}

// Saves entries that may be there already. Returns the ones that weren't.
async function insertNew(model, docs) {
  try {
    await model.collection.insertMany(docs, { ordered: false });
    return docs;
  } catch (err) {
    const writeErrors = [].concat(err.writeErrors ?? []);
    if (!writeErrors.length || !writeErrors.every((writeError) => writeError.code === 11000)) throw err;
    const duplicates = new Set(writeErrors.map((writeError) => writeError.index));
    return docs.filter((doc, index) => !duplicates.has(index));
  }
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
  const added = await insertNew(SrxLog, docs);
  recordLogs(universeId, jobId, added);
  await trimCategories(universeId, entries.map((entry) => entry.category));
  return { accepted: added.length, duplicates: entries.length - added.length };
}

// ---------- entries from a backup ----------

// When backups could first have been made. Anything earlier isn't a real time.
const FIRST_ENTRY = Date.UTC(2020, 0, 1);

// A log entry from a backup (as logJson and incidentLogJson make them), or null when it can't be one
function cleanImportedEntry(entry, now) {
  if (!isObject(entry) || !isLogId(entry.id) || ![...CATEGORIES, INCIDENTS].includes(entry.category)) return null;
  const at = typeof entry.at === 'string' ? Date.parse(entry.at) : NaN;
  if (!(at >= FIRST_ENTRY && at <= now + 5 * MINUTE)) return null;
  const fields = logFields(entry, new Date(at), MAX_ARG.backup);
  return fields && withoutEmpty({ ...fields, jobId: isJobId(entry.jobId) ? entry.jobId : null, placeId: parseId(entry.placeId) });
}

// Saves log entries from a backup (from cleanImportedEntry), leaving out the ones the experience still has. Returns how
// many were added.
async function importLogs(universeId, entries, now) {
  const ids = entries.map((entry) => entry.id);
  const incidentIds = ids.flatMap((id) => (INCIDENT_ID.test(id) ? [id.slice('incident-'.length)] : []));
  const [logs, incidents] = await Promise.all([
    SrxLog.find({ universeId, id: { $in: ids } }, { id: 1, _id: 0 }).lean(),
    incidentIds.length ? SrxIncident.find({ _id: { $in: incidentIds }, universeId }, { _id: 1 }).lean() : [],
  ]);
  const known = new Set([...logs.map((log) => log.id), ...incidents.map((incident) => `incident-${incident._id}`)]);
  const docs = entries.filter((entry) => !known.has(entry.id)).map((entry) => ({ universeId, ...entry, importedAt: now }));
  return docs.length ? (await insertNew(SrxImportedLog, docs)).length : 0;
}

// Logs that someone imported a backup, with how much of it was new so far. `importId` is the same for all of its pieces.
async function logImport(universeId, importId, user, exportedAt, added) {
  const now = new Date();
  await SrxLog.collection.updateOne(
    { universeId, id: `web-import-${importId}` },
    {
      $setOnInsert: {
        category: 'moderation',
        kind: 'web-action',
        level: 'info',
        at: now,
        message: `${user.username} imported a backup on the web panel`,
        count: 1,
        actor: { userId: user.userId, username: user.username },
        ok: true,
        source: 'web',
        receivedAt: now,
        'details.backupFrom': exportedAt.toISOString(),
      },
      $inc: Object.fromEntries(Object.entries(added).map(([kind, count]) => [`details.${kind}`, count])),
    },
    { upsert: true }
  );
}

// ---------- actions taken on the web panel ----------

// What the log says about an action taken on the web panel, like "Builderman banned Noob123 from the web panel", or "from
// Discord" for the buttons of the alerts there. `shown` has names for what the action only has IDs of: `rank`, the name of
// the rank a rank change gives.
function webActionMessage({ type, actor, targetId, targetName, params = {}, via }, shown = {}) {
  const who = actor?.username || `User ${actor?.userId}`;
  const whom = targetName || `user ${targetId}`;
  const from = via === 'discord' ? 'from Discord' : 'from the web panel';
  if (type === 'announce') return `${who} made an announcement ${from}`;
  if (type === 'deleteInfraction') return `${who} deleted an infraction of ${whom} ${from}`;
  if (type === 'setRank') return `${who} changed ${whom}'s rank to ${shown.rank || `rank ${params.rankId}`} ${from}`;
  if (type === 'command') return `${who} ran ${params.command}${targetId ? ` on ${whom}` : ''} ${from}`;
  if (type === 'addNote') return `${who} added a note about ${whom} ${from}`;
  if (type === 'deleteNote') return `${who} deleted a note about ${whom} ${from}`;
  if (type === 'answerTicket') return `${who} answered ${whom}'s help ticket ${from}`;
  if (type === 'closeTicket') return `${who} closed ${whom}'s help ticket ${from}`;
  return `${who} ${WEB_VERBS[type] ?? type} ${whom} ${from}`;
}

// What an action taken on the web panel was sent with, for the log (nothing secret is ever in an action). A command's are
// its arguments, with players by name in `shown.args` where they're known. What a note or an answer to a help ticket says is
// left out: everyone with the panel sees the logs, but not everyone may see those.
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
          noteId: params.noteId,
          ticketId: params.ticketId,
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

// Entries about help tickets: what the game logs of them, and what staff did with one on the website. They say who reported
// whom, so people who can't see help tickets don't get to see these either.
const ABOUT_TICKETS = [
  { category: 'helptickets', kind: { $in: ['ticket', 'ticket-answered', 'ticket-closed'] } },
  { kind: 'web-action', command: { $in: ['answerTicket', 'closeTicket'] } },
];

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
  // From a backup the experience's owner imported
  ...(log.importedAt ? { imported: true } : {}),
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

// Entries of `categories` that match the other filters of the Logs page (see findLogs). The search never looks at arguments
// and details: not everyone gets to see all of those, and finding an entry by them would give them away.
function entryFilter(universeId, categories, { levels = null, search = '', userId = null, jobId = null, hideTickets = false }) {
  const and = [categoryFilter(categories, levels)];
  if (hideTickets) and.push({ $nor: ABOUT_TICKETS });
  if (search) {
    const pattern = { $regex: escapeRegExp(search), $options: 'i' };
    and.push({ $or: ['message', 'actor.username', 'target.username', 'command'].map((field) => ({ [field]: pattern })) });
  }
  if (userId) and.push({ $or: [{ 'actor.userId': userId }, { 'target.userId': userId }] });
  return { universeId, ...(jobId ? { jobId } : {}), $and: and };
}

// Newest first, then by _id, the same order for entries and incidents
const newestFirst = (a, b) => b.at - a.at || (String(a._id) < String(b._id) ? 1 : String(a._id) > String(b._id) ? -1 : 0);

// A page of an experience's logs, newest first: entries of `categories` (with the spam incidents when they include
// "incidents"), matching `search` (text), `userId` (who did it or had it done to them) and `jobId`, from `before` (a
// parsed cursor) on. Entries, imported ones and incidents are each read up to a page and merged by time, so the next page
// carries on right after the last entry on this one. `hideTickets` is for people who can't see help tickets. Returns
// { logs, nextCursor }.
async function findLogs(universeId, { categories, levels = null, search = '', userId = null, jobId = null, before = null, limit, hideTickets = false }) {
  const after = (field) => (before ? { [field]: { $lte: before.at }, $nor: [{ [field]: before.at, _id: { $gte: before.id } }] } : {});
  const readEntries = (model, entryCategories) =>
    model
      .find({ ...entryFilter(universeId, entryCategories, { levels, search, userId, jobId, hideTickets }), ...after('at') })
      .sort({ at: -1, _id: -1 })
      .limit(limit + 1)
      .maxTimeMS(MAX_QUERY_TIME)
      .lean()
      .then((rows) => rows.map((row) => ({ at: row.at, _id: row._id, json: logJson(row) })));

  // Imported spam reports are kept with the rest of what was imported
  const reads = [readEntries(SrxImportedLog, categories)];
  const logCategories = categories.filter((category) => category !== INCIDENTS);
  if (logCategories.length) reads.push(readEntries(SrxLog, logCategories));
  if (categories.includes(INCIDENTS)) {
    const filter = { universeId, source: 'game-remote', ...after('lastAt') };
    if (search) {
      const pattern = { $regex: escapeRegExp(search), $options: 'i' };
      filter.$or = [{ robloxUsername: pattern }, { route: pattern }];
    }
    if (userId) filter.robloxId = String(userId);
    if (jobId) filter.jobId = jobId;
    reads.push(
      SrxIncident.find(filter)
        .sort({ lastAt: -1, _id: -1 })
        .limit(limit + 1)
        .maxTimeMS(MAX_QUERY_TIME)
        .lean()
        .then((rows) => rows.map((row) => ({ at: row.lastAt, _id: row._id, json: incidentLogJson(row) })))
    );
  }

  const entries = (await Promise.all(reads)).flat().sort(newestFirst);
  const page = entries.slice(0, limit);
  return { logs: page.map((entry) => entry.json), nextCursor: entries.length > limit ? cursorAfter(page[page.length - 1]) : null };
}

// ---------- deleting entries ----------

// The ID of the entry with what `user` deleted in the last few minutes
const deletionId = (user) => `web-deletion-${user.userId}-${Math.floor(Date.now() / DELETION_WINDOW)}`;

// Logs that `user` deletes entries or finished actions, with how many of each category (`amounts`, with the actions as
// `actions`), added to what they deleted in the last few minutes (or in place of that, with `over`). This comes before deleting them, so nothing can go without a trace: when
// that then fails, the log says more than what's gone. Only one deletion runs at a time for an experience.
async function logDeletion(universeId, user, amounts, { over = false } = {}) {
  const now = new Date();
  const id = deletionId(user);
  const logged = over ? null : await SrxLog.findOne({ universeId, id }, { details: 1, _id: 0 }).lean();
  const details = { ...logged?.details };
  for (const [category, amount] of Object.entries(amounts)) {
    const name = DELETION_DETAILS[category] ?? category;
    details[name] = (details[name] ?? 0) + amount;
  }
  const { actions = 0, ...entries } = details;
  const total = Object.values(entries).reduce((sum, amount) => sum + amount, 0);
  const what = [
    total ? `${total} log ${total === 1 ? 'entry' : 'entries'}` : null,
    actions ? `${actions} finished action${actions === 1 ? '' : 's'}` : null,
  ].filter(Boolean);
  await SrxLog.collection.updateOne(
    { universeId, id },
    {
      $set: { at: now, message: `${user.username} deleted ${what.join(' and ')} on the web panel`, details },
      $setOnInsert: {
        category: 'moderation',
        kind: 'web-action',
        level: 'info',
        count: 1,
        actor: { userId: user.userId, username: user.username },
        ok: true,
        source: 'web',
        receivedAt: now,
      },
    },
    { upsert: true }
  );
}

// What deleting goes by: the filters of the Logs page, with categories that can be deleted, for entries that happened up
// to `until`. So entries that come in after someone was asked whether they're sure stay.
const deletionFilter = (universeId, filters, until) => ({ ...entryFilter(universeId, filters.categories, filters), at: { $lte: until } });

// How many entries deleteLogs would delete
async function countLogs(universeId, user, filters, until) {
  const filter = deletionFilter(universeId, filters, until);
  const count = (model, more) => model.countDocuments({ ...filter, ...more }).maxTimeMS(MAX_QUERY_TIME);
  const [sent, imported, records] = await Promise.all([count(SrxLog), count(SrxImportedLog), count(SrxLog, { id: deletionId(user) })]);
  return sent + imported - records;
}

// Deletes entries for `user` (all but the one it's logged in), and logs that they did, until `time` ms have passed. Returns
// how many were deleted (`imported` is how many of them came from backups), and whether that was all of them. There's
// always at least one batch, so asking again gets somewhere.
async function deleteLogs(universeId, user, filters, until, time = DELETE_TIME) {
  const filter = deletionFilter(universeId, filters, until);
  const deadline = Date.now() + time;
  const result = { deleted: 0, imported: 0, done: false };
  for (const model of [SrxLog, SrxImportedLog]) {
    for (let more = true; more; ) {
      const rows = await model.find({ ...filter, id: { $ne: deletionId(user) } }, { category: 1 }).limit(DELETE_BATCH).maxTimeMS(MAX_QUERY_TIME).lean();
      if (rows.length) {
        const amounts = {};
        for (const { category } of rows) amounts[category] = (amounts[category] ?? 0) + 1;
        await logDeletion(universeId, user, amounts);
        await model.deleteMany({ _id: { $in: rows.map((row) => row._id) } });
        result.deleted += rows.length;
        if (model === SrxImportedLog) result.imported += rows.length;
      }
      more = rows.length === DELETE_BATCH;
      if (more && Date.now() >= deadline) return result;
    }
  }
  return { ...result, done: true };
}

// Deletes one entry of `categories` for `user`, and logs that they did. Returns the same as deleteLogs, or null when there's
// no such entry (or it's one that `hideTickets` hides).
async function deleteLog(universeId, user, id, categories, { hideTickets = false } = {}) {
  const filter = { universeId, id, category: { $in: categories }, ...(hideTickets ? { $nor: ABOUT_TICKETS } : {}) };
  const models = [SrxLog, SrxImportedLog];
  const [sent, imported] = await Promise.all(models.map((model) => model.findOne(filter, { category: 1 }).lean()));
  if (!sent && !imported) return null;
  // The entry that this is logged in starts over instead of going
  const over = id === deletionId(user);
  await logDeletion(universeId, user, { [(sent ?? imported).category]: 1 }, { over });
  if (!over) await Promise.all(models.map((model) => model.deleteOne(filter)));
  return { deleted: 1, imported: imported ? 1 : 0, done: true };
}

module.exports = {
  MAX_STORED,
  CATEGORIES,
  INCIDENTS,
  LEVELS,
  RETENTION_DAYS,
  categoriesFor,
  deletableCategories,
  cleanLogEntry,
  saveLogs,
  cleanImportedEntry,
  importLogs,
  logImport,
  logWebAction,
  logActionResult,
  cursorAfter,
  parseCursor,
  findLogs,
  logDeletion,
  countLogs,
  deleteLogs,
  deleteLog,
};
