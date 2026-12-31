const { Readable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { createGzip } = require('node:zlib');
const SrxExperience = require('../../models/SrxExperience');
const SrxInfraction = require('../../models/SrxInfraction');
const SrxInsight = require('../../models/SrxInsight');
const SrxLog = require('../../models/SrxLog');
const SrxImportedLog = require('../../models/SrxImportedLog');
const SrxNote = require('../../models/SrxNote');
const SrxStaff = require('../../models/SrxStaff');
const SrxTicket = require('../../models/SrxTicket');
const helpTickets = require('./helpTickets');
const insights = require('./insights');
const logs = require('./logs');
const { cleanNote } = require('./notes');
const records = require('./records');
const { RequestError, badRequest, isObject, list, parseId, clip, reportedStaffText } = require('./validate');

// What backups say they are, so other files aren't taken for one. The version goes up when older copies of the panel
// couldn't read them any more.
const FORMAT = 'srx-web-panel-backup';
const VERSION = 1;
// What a backup can have in it. Staff and settings are only there to look at: they come from the game, and decide who can
// use the panel, so they're never imported.
const PARTS = ['infractions', 'notes', 'tickets', 'logs', 'insights', 'staff', 'settings'];
// Rows read at a time, so neither the website nor the database has to hold a whole history. Log entries can be 6 times as
// big as infractions, and three kinds of them are read at once. Help tickets can be even bigger, with all of their answers.
const PAGE = 1000;
const LOG_PAGE = 200;
const TICKET_PAGE = 200;
const MAX_STAFF = 5000;
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const MAX_EXPORT_TIME = 10 * MINUTE;
// How long the database can take for each count on the Data page, in ms
const MAX_COUNT_TIME = 20 * 1000;
// Rows of a backup that can be sent at once
const MAX_BATCH = 500;
const IMPORT_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
// Anything in a backup from before isn't a real time
const FIRST_RECORD = Date.UTC(2015, 0, 1);

const iso = (date) => (date ? new Date(date).toISOString() : null);
const withoutEmpty = (fields) => Object.fromEntries(Object.entries(fields).filter(([, value]) => value != null && value !== ''));

// ---------- reading an experience's history ----------

// Rows of `model` (infractions or notes), newest first, a page at a time
async function* timePages(model, filter) {
  let last = null;
  for (;;) {
    const after = last ? { $or: [{ time: { $lt: last.time } }, { time: last.time, _id: { $lt: last._id } }] } : {};
    const rows = await model.find({ ...filter, ...after }).sort({ time: -1, _id: -1 }).limit(PAGE).lean();
    if (rows.length) yield rows;
    if (rows.length < PAGE) return;
    last = rows[rows.length - 1];
  }
}

const infractionPages = (filter) => timePages(SrxInfraction, filter);

// Help tickets a page at a time, each kind newest first: the open ones, then the closed ones
async function* ticketPages(universeId) {
  for (const status of ['open', 'closed']) {
    let before = null;
    do {
      const page = await helpTickets.findTickets(universeId, { status, before: logs.parseCursor(before), limit: TICKET_PAGE });
      if (page.tickets.length) yield page.tickets;
      before = page.nextCursor;
    } while (before);
  }
}

// Log entries as the Logs page gets them (imported ones and spam reports too), newest first, a page at a time
async function* logPages(universeId, filters) {
  let before = null;
  do {
    const page = await logs.findLogs(universeId, { ...filters, before: logs.parseCursor(before), limit: LOG_PAGE });
    if (page.logs.length) yield page.logs;
    before = page.nextCursor;
  } while (before);
}

const staffOf = (universeId) => SrxStaff.find({ universeId }).sort({ rankId: -1, username: 1 }).limit(MAX_STAFF).lean();

// ---------- backups ----------

const infractionRow = (row) =>
  withoutEmpty({
    id: row.infractionId,
    targetId: row.targetId,
    type: row.type,
    reason: row.reason,
    privateReason: row.privateReason,
    duration: row.duration,
    staffId: row.staffId,
    time: row.time,
    deletable: row.deletable,
    source: row.source,
    excludeAltAccounts: row.excludeAltAccounts,
    deletedAt: iso(row.deletedAt),
    deletedBy: row.deletedBy,
  });

const noteRow = (row) =>
  withoutEmpty({
    id: row.noteId,
    targetId: row.targetId,
    text: row.text,
    staffId: row.staffId,
    time: row.time,
    source: row.source,
  });

const ticketRow = (row) =>
  withoutEmpty({
    id: row.ticketId,
    userId: row.userId,
    username: row.username,
    targetId: row.targetId,
    targetName: row.targetName,
    reason: row.reason,
    evidence: row.evidence,
    notes: row.notes,
    status: row.status,
    createdAt: iso(row.createdAt),
    closedAt: iso(row.closedAt),
    closedBy: row.closedBy && withoutEmpty(row.closedBy),
    answers: (row.answers ?? []).map((answer) => withoutEmpty({ ...answer, at: iso(answer.at) })),
  });

const staffRow = (row) => ({
  userId: row.userId,
  username: row.username ?? '',
  displayName: row.displayName ?? '',
  rankId: row.rankId ?? null,
  rankName: row.rankName ?? '',
  isStaff: Boolean(row.isStaff),
  canUsePanel: Boolean(row.canUsePanel),
  lastSeenAt: iso(row.lastSeenAt),
});

// The lists in a backup, a page of rows at a time
const LISTS = {
  async *staff({ universeId }) {
    yield (await staffOf(universeId)).map(staffRow);
  },
  // Deleted ones too, so they stay deleted
  async *infractions({ universeId }) {
    for await (const rows of infractionPages({ universeId })) yield rows.map(infractionRow);
  },
  async *notes({ universeId }) {
    for await (const rows of timePages(SrxNote, { universeId, deletedAt: null })) yield rows.map(noteRow);
  },
  async *tickets({ universeId }) {
    for await (const rows of ticketPages(universeId)) yield rows.map(ticketRow);
  },
  async *logs({ universeId }) {
    for await (const rows of logPages(universeId, { categories: logs.categoriesFor(true) })) yield rows.map(({ imported, ...row }) => withoutEmpty(row));
  },
  async *insights({ universeId }) {
    for await (const days of insights.insightPages(universeId)) yield days.map(({ day, hours }) => ({ day: iso(day).slice(0, 10), hours }));
  },
};

// A backup as JSON, piece by piece. The counts come last, so a file that was cut off can't be read as a smaller one.
async function* backup(experience, parts, now) {
  const { universeId, name } = experience;
  let text = `{"format":"${FORMAT}","version":${VERSION},"exportedAt":"${now.toISOString()}","experience":${JSON.stringify({ universeId, name: name ?? '' })}`;
  if (parts.includes('settings')) {
    const stored = await SrxExperience.findOne({ universeId }, { config: 1 }).lean();
    text += `,\n"settings":${JSON.stringify(stored?.config ?? null)}`;
  }
  const counts = {};
  for (const part of Object.keys(LISTS).filter((item) => parts.includes(item))) {
    text += `,\n"${part}":[`;
    counts[part] = 0;
    for await (const rows of LISTS[part](experience)) {
      if (!rows.length) continue;
      yield `${text}${counts[part] ? ',' : ''}\n${rows.map((row) => JSON.stringify(row)).join(',\n')}`;
      text = '';
      counts[part] += rows.length;
    }
    text += ']';
  }
  yield `${text},\n"counts":${JSON.stringify(counts)}}\n`;
}

// ---------- spreadsheets ----------

// Where text could be taken for a formula: spreadsheets run cells that start with = + - or @ (also the wide ones), and in
// some countries ; starts a new cell too. Players write some of what's in these files. It looks back from each of those
// characters, as looking ahead from each line break takes very long in texts that are full of them.
const FORMULA = /[=+\-@\uff1d\uff0b\uff0d\uff20](?<=(?:^|[;\t\r\n])[\s"]*.)/g;

function csvCell(value) {
  if (value == null) return '';
  if (typeof value === 'number') return String(value);
  const safe = String(value).replace(FORMULA, "'$&");
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

const csvLines = (rows) => rows.map((row) => `${row.map(csvCell).join(',')}\r\n`).join('');
// "2026-12-24 01:45:36", which spreadsheets take for a date
const csvTime = (time) => (time ? new Date(time).toISOString().slice(0, 19).replace('T', ' ') : '');
const csvFields = (fields) => Object.entries(fields ?? {}).map(([name, value]) => `${name}: ${value}`).join('; ');
const yesNo = (value) => (value == null ? '' : value ? 'Yes' : 'No');
const MADE_ON = { game: 'In the game', datastore: 'In the game', web: 'Web panel', import: 'Backup' };
// The answers of a help ticket, one below the other: "2026-12-24 01:45:36 StaffAlice: We're on it"
const NOT_SENT = { waiting: ' (not sent yet)', failed: ' (not sent)' };
const csvAnswers = (answers) =>
  (answers ?? [])
    .map((answer) => `${csvTime(answer.at)} ${answer.staffName ?? 'Staff'}${NOT_SENT[answer.state] ?? ''}: ${answer.text}${answer.shown ? ` (in the game: ${answer.shown})` : ''}`)
    .join('\n');
const staffNames = async (universeId) => new Map((await staffOf(universeId)).map((member) => [member.userId, member.username]));

const TABLES = {
  infractions: {
    columns: ['Time (UTC)', 'Type', 'Player ID', 'Reason', 'Private notes', 'Duration', 'Staff', 'Staff ID', 'Made', 'Infraction ID'],
    async *rows({ universeId }) {
      const names = await staffNames(universeId);
      for await (const rows of infractionPages({ universeId, deletedAt: null })) {
        yield rows.map((row) => [
          csvTime(row.time * 1000), row.type, row.targetId, row.reason, row.privateReason, row.duration,
          row.staffId ? names.get(row.staffId) : 'SRX (automatic)', row.staffId || null, MADE_ON[row.source], row.infractionId,
        ]);
      }
    },
  },
  notes: {
    columns: ['Time (UTC)', 'Player ID', 'Note', 'Staff', 'Staff ID', 'Made', 'Note ID'],
    async *rows({ universeId }) {
      const names = await staffNames(universeId);
      for await (const rows of timePages(SrxNote, { universeId, deletedAt: null })) {
        yield rows.map((row) => [csvTime(row.time * 1000), row.targetId, row.text, names.get(row.staffId), row.staffId, MADE_ON[row.source], row.noteId]);
      }
    },
  },
  tickets: {
    columns: ['Time (UTC)', 'Status', 'Player', 'Player ID', 'Reported', 'Reported ID', 'Reason', 'Evidence', 'Notes', 'Answers', 'Closed (UTC)', 'Closed by', 'Closed by ID', 'Ticket ID'],
    async *rows({ universeId }) {
      for await (const rows of ticketPages(universeId)) {
        yield rows.map((row) => [
          csvTime(row.createdAt), row.status === 'closed' ? 'Closed' : 'Open', row.username, row.userId, row.targetName, row.targetId, row.reason, row.evidence, row.notes,
          csvAnswers(row.answers), csvTime(row.closedAt), row.closedBy?.username, row.closedBy?.userId, row.ticketId,
        ]);
      }
    },
  },
  logs: {
    columns: ['Time (UTC)', 'Category', 'Kind', 'Level', 'Message', 'Times', 'Player', 'Player ID', 'Done to', 'Done to ID', 'Command', 'Arguments', 'Worked', 'Error', 'Details', 'From', 'Server', 'Place'],
    async *rows({ universeId }, filters) {
      for await (const rows of logPages(universeId, filters)) {
        yield rows.map((log) => [
          csvTime(log.at), log.category, log.kind, log.level, log.message, log.count, log.actor?.username, log.actor?.userId,
          log.target?.username, log.target?.userId, log.command, csvFields(log.args), yesNo(log.ok), log.error, csvFields(log.details),
          log.source, log.jobId, log.placeId,
        ]);
      }
    },
  },
  insights: {
    columns: ['Day (UTC)', 'Average players', 'Most players', 'Hours played', 'Staff hours', 'Staff coverage (%)', 'Bans', 'Kicks', 'Warnings', 'Unbans', 'Help requests', 'Answered', 'Average wait (seconds)', 'Help tickets', 'Anti-exploit', 'Remote spam reports'],
    async *rows({ universeId }) {
      for await (const days of insights.getDays(universeId)) {
        yield days.map((day) => [
          day.day, day.average, day.peak, day.playerHours, day.staffHours, day.coverage, day.counts.Ban ?? 0, day.counts.Kick ?? 0,
          day.counts.Warn ?? 0, day.counts.Unban ?? 0, day.requests, day.handled, day.wait, day.tickets, day.security, day.spam,
        ]);
      }
    },
  },
  staff: {
    columns: ['Username', 'Display name', 'User ID', 'Rank', 'Rank ID', 'Staff', 'Can use the web panel', 'Last seen in a server (UTC)'],
    async *rows({ universeId }) {
      yield (await staffOf(universeId)).map((member) => [
        member.username, member.displayName, member.userId, member.rankName, member.rankId, yesNo(member.isStaff), yesNo(member.canUsePanel), csvTime(member.lastSeenAt),
      ]);
    },
  },
};

async function* spreadsheet(experience, table, filters) {
  // The mark at the start tells Excel that it's UTF-8
  let text = `\ufeff${csvLines([TABLES[table].columns])}`;
  for await (const rows of TABLES[table].rows(experience, filters)) {
    yield text + csvLines(rows);
    text = '';
  }
  if (text) yield text;
}

// ---------- sending a file ----------

// The experience's name in a file name, like "ricky-s-obby"
function fileName(kind, experience, extension, now) {
  const name = String(experience.name ?? '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return `srx-${kind}-${name || experience.universeId}-${now.toISOString().slice(0, 10)}.${extension}`;
}

// Sends an export as a download, a page at a time
async function sendExport(req, res, experience, { kind, extension, type, pieces, now }) {
  // Stops ones that take too long, like when the browser stopped reading or the database never answers, as they'd be in
  // the way of others
  const signal = AbortSignal.timeout(MAX_EXPORT_TIME);
  // Stops waiting for the piece that's being read. (Racing each one with a promise for this would keep all of them in memory
  // until the end.)
  let stopWaiting = null;
  signal.addEventListener('abort', () => stopWaiting?.(new Error('it took too long')), { once: true });
  const nextPiece = () =>
    new Promise((resolve, reject) => {
      stopWaiting = reject;
      pieces.next().then(resolve, reject);
    });
  try {
    // Has the first rows, so a database that's down gets an error for an answer rather than half a file
    const first = await nextPiece();
    async function* all() {
      try {
        for (let piece = first; !piece.done; piece = await nextPiece()) yield piece.value;
      } finally {
        // Not waited for: it may never be done with what it was reading
        pieces.return().catch(() => {});
      }
    }
    const zipped = req.acceptsEncodings('gzip') === 'gzip';
    res.set({
      'Content-Type': type,
      'Content-Disposition': `attachment; filename="${fileName(kind, experience, extension, now)}"`,
      Vary: 'Accept-Encoding',
      ...(zipped ? { 'Content-Encoding': 'gzip' } : {}),
    });
    await pipeline([Readable.from(all()), ...(zipped ? [createGzip()] : []), res], { signal });
  } catch (err) {
    if (!res.headersSent && !res.destroyed) throw err;
    // Too late for an answer: the connection was closed, so the browser knows the file isn't complete
    if (err.code !== 'ERR_STREAM_PREMATURE_CLOSE') {
      console.error(`SRX Web Panel: an export of experience ${experience.universeId} stopped:`, signal.aborted ? 'it took too long' : err.message);
    }
  }
}

// A backup with `parts` of what the panel has on an experience, as a download
const sendBackup = (req, res, experience, parts, now = new Date()) =>
  sendExport(req, res, experience, { kind: 'backup', extension: 'json', type: 'application/json; charset=utf-8', pieces: backup(experience, parts, now), now });

// One of TABLES as a CSV file. `filters` are the ones of the Logs page.
const sendTable = (req, res, experience, table, filters, now = new Date()) =>
  sendExport(req, res, experience, { kind: table, extension: 'csv', type: 'text/csv; charset=utf-8', pieces: spreadsheet(experience, table, filters), now });

// ---------- importing a backup ----------

// Whether something in a backup can have happened at `time` (in ms)
const isPossible = (time, now) => time >= FIRST_RECORD && time <= now + DAY;

// The same for a time that's written like "2026-12-24T01:45:36.000Z", as a date: now at the latest, as an answer to a help
// ticket from the future would keep staff from answering it until then. Null when it can't have.
function importedDate(text, now) {
  const time = typeof text === 'string' ? Date.parse(text) : NaN;
  return isPossible(time, now) ? new Date(Math.min(time, now)) : null;
}

// When something in a backup was deleted, and by whom, if it was
function deletionOf(item) {
  const deletedAt = typeof item.deletedAt === 'string' ? new Date(item.deletedAt) : null;
  return deletedAt && !Number.isNaN(deletedAt.getTime()) ? { deletedAt, deletedBy: parseId(item.deletedBy) } : {};
}

function cleanImportedInfraction(item, now) {
  if (!isObject(item) || !Number.isInteger(item.time) || !isPossible(item.time * 1000, now)) return null;
  const targetId = parseId(item.targetId);
  const infraction = records.cleanInfraction(item);
  if (!targetId || !infraction) return null;
  return {
    ...records.infractionFields(targetId, { ...infraction, source: 'import' }, new Date(now)),
    ...withoutEmpty({
      privateReason: clip(item.privateReason, 1000, { multiline: true }),
      excludeAltAccounts: typeof item.excludeAltAccounts === 'boolean' ? item.excludeAltAccounts : null,
    }),
    ...deletionOf(item),
  };
}

function cleanImportedNote(item, now) {
  if (!isObject(item) || !Number.isInteger(item.time) || !isPossible(item.time * 1000, now)) return null;
  const targetId = parseId(item.targetId);
  const note = cleanNote(item);
  return targetId && note ? { ...note, targetId, source: 'import', updatedAt: new Date(now) } : null;
}

// An answer to a help ticket. Nothing is going to send one from the website that was still waiting for that.
function cleanImportedAnswer(item, now) {
  const answer = helpTickets.cleanAnswer(item, new Date(now));
  const at = importedDate(item?.at, now);
  if (!answer || !at) return null;
  if (!['web', 'discord'].includes(item.source)) return { ...answer, at };
  const wasWaiting = item.state === 'waiting';
  const failed = wasWaiting || item.state === 'failed';
  return withoutEmpty({
    ...answer,
    at,
    source: item.source,
    shown: reportedStaffText(item.shown),
    state: failed ? 'failed' : 'sent',
    error: wasWaiting ? "It hadn't been sent yet when the backup was made." : failed ? clip(item.error, 500) : null,
  });
}

function cleanImportedTicket(item, now) {
  const createdAt = importedDate(item?.createdAt, now);
  const ticket = createdAt && helpTickets.cleanTicket({ ...item, answers: [] }, new Date(now));
  if (!ticket) return null;
  return {
    ...ticket,
    createdAt,
    ...(ticket.status === 'closed' ? { closedAt: importedDate(item.closedAt, now) ?? createdAt } : {}),
    answers: list(item.answers, helpTickets.MAX_KEPT_ANSWERS).map((answer) => cleanImportedAnswer(answer, now)).filter(Boolean),
  };
}

// Saves what's in a piece of a backup, by kind. What the experience has already stays as it is. Returns { added, full },
// with `full` when it can't store any more.
const SAVERS = {
  infractions: {
    clean: cleanImportedInfraction,
    save: (universeId, items) =>
      records.writeInfractions(
        universeId,
        items.map((item) => ({ updateOne: { filter: { universeId, infractionId: item.infractionId }, update: { $setOnInsert: item }, upsert: true } }))
      ),
  },
  notes: {
    clean: cleanImportedNote,
    save: (universeId, items) =>
      records.writeRows(
        'notes',
        universeId,
        items.map((item) => ({ updateOne: { filter: { universeId, noteId: item.noteId }, update: { $setOnInsert: item }, upsert: true } }))
      ),
  },
  tickets: {
    clean: cleanImportedTicket,
    // They're kept as long as if they had been closed (or answered) just now: for most of them, that time is over
    save: (universeId, items, now) =>
      records.writeRows(
        'tickets',
        universeId,
        items.map((item) => helpTickets.ticketInsert(universeId, item, helpTickets.expiry(item.status, now), now))
      ),
  },
  logs: {
    clean: logs.cleanImportedEntry,
    async save(universeId, items, now) {
      if (!(await records.hasRoom('importedLogs', universeId))) return { added: 0, full: true };
      const added = await logs.importLogs(universeId, items, now);
      records.countStored('importedLogs', universeId, added);
      return { added, full: false };
    },
  },
  insights: {
    clean: insights.cleanDay,
    async save(universeId, items) {
      const ops = items.map(({ day, hours }) => ({ updateOne: { filter: { universeId, day }, update: { $setOnInsert: { hours } }, upsert: true } }));
      const { upsertedCount } = await SrxInsight.collection.bulkWrite(ops, { ordered: false });
      return { added: upsertedCount, full: false };
    },
  },
};

// A piece of a backup sent by the browser: { importId, universeId, exportedAt, kind, items }, checked. Throws a
// RequestError when it can't be imported into the experience.
function readPiece(body, universeId, now) {
  if (!isObject(body)) throw badRequest("The backup couldn't be read.");
  const { importId, kind, items } = body;
  // Roblox can give players a different ID in every experience, so another one's records would end up on the wrong players
  if (parseId(body.universeId) !== universeId) {
    throw new RequestError(409, 'other_experience', 'This backup is from another experience. Backups can only be imported into the one they came from.');
  }
  const exportedAt = new Date(typeof body.exportedAt === 'string' ? body.exportedAt : NaN);
  if (typeof importId !== 'string' || !IMPORT_ID.test(importId) || !(exportedAt.getTime() <= now + 5 * MINUTE)) throw badRequest("The backup couldn't be read.");
  if (typeof kind !== 'string' || !Object.hasOwn(SAVERS, kind)) throw badRequest("That part of a backup can't be imported.");
  if (!Array.isArray(items) || !items.length || items.length > MAX_BATCH) throw badRequest(`Send 1 to ${MAX_BATCH} items at once.`);
  return { importId: importId.toLowerCase(), exportedAt, kind, items };
}

// Imports a piece of a backup (from readPiece). Returns { added, existing, invalid }, and storageFull once the experience
// can't store any more.
async function importPiece(universeId, user, { importId, exportedAt, kind, items }, now) {
  const { clean, save } = SAVERS[kind];
  const cleaned = items.map((item) => clean(item, now)).filter(Boolean);
  const { added, full } = cleaned.length ? await save(universeId, cleaned, new Date(now)) : { added: 0, full: false };
  if (added) await logs.logImport(universeId, importId, user, exportedAt, { [kind]: added });
  return {
    added,
    existing: full ? 0 : cleaned.length - added,
    invalid: items.length - cleaned.length,
    ...(full ? { storageFull: true } : {}),
  };
}

// What the panel has on an experience, for its Data page. Deleted infractions count too, as they're in backups.
async function describeData(universeId) {
  const count = (model, filter = {}) => model.countDocuments({ universeId, ...filter }).maxTimeMS(MAX_COUNT_TIME);
  const [infractions, notes, tickets, entries, importedLogs, days, lastImported] = await Promise.all([
    count(SrxInfraction),
    count(SrxNote, { deletedAt: null }),
    ...[SrxTicket, SrxLog, SrxImportedLog, SrxInsight].map((model) => count(model)),
    SrxImportedLog.findOne({ universeId }, { importedAt: 1 }).sort({ importedAt: -1 }).maxTimeMS(MAX_COUNT_TIME).lean(),
  ]);
  return {
    infractions,
    notes,
    tickets,
    logs: entries,
    insightDays: days,
    importedLogs: importedLogs ? { count: importedLogs, keptUntil: iso(new Date(lastImported.importedAt).getTime() + logs.RETENTION_DAYS * DAY) } : null,
    retentionDays: { logs: logs.RETENTION_DAYS, insights: SrxInsight.RETENTION_DAYS },
  };
}

// Deletes the log entries that were imported from backups, and logs that `user` did. Returns how many there were.
async function removeImportedLogs(universeId, user) {
  const imported = await SrxImportedLog.countDocuments({ universeId });
  if (imported) await logs.logDeletion(universeId, user, { imported });
  const { deletedCount } = await SrxImportedLog.deleteMany({ universeId });
  records.countStored('importedLogs', universeId, -deletedCount);
  return deletedCount;
}

module.exports = { PARTS, TABLES: Object.keys(TABLES), sendBackup, sendTable, readPiece, importPiece, describeData, removeImportedLogs };
