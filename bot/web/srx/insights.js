const SrxInsight = require('../../models/SrxInsight');
const SrxInfraction = require('../../models/SrxInfraction');
const SrxLog = require('../../models/SrxLog');
const SrxStaff = require('../../models/SrxStaff');
const { isArchiveConnected, unlessDown } = require('../../db');
const { createCache } = require('./access');
const { isObject } = require('./validate');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
// What each staff member did is kept for this many hours at a time, as there can be a lot of them (see SrxInsight)
const STAFF_HOURS = 3;
const FLUSH_INTERVAL = 30 * 1000;
// Days of experiences that can wait to be saved, while the database can't be reached
const MAX_WAITING = 10_000;
// How far back a heartbeat counts for a server that was heard from before. SRX waits up to 10 minutes after errors.
const MAX_GAP = 15 * MINUTE;
// The job ID of test servers in Roblox Studio, which don't count
const STUDIO = 'studio';
// Staff members counted for an experience a day. Games and backups say who's staff, so without a limit one could fill
// the database.
const MAX_STAFF = 200;
// Answered requests for help looked into for each upload of logs
const MAX_ANSWERED = 50;
// The checks of SRX's anti-exploit. Anything else a game sends counts as "Other".
const SECURITY_CHECKS = ['Speed', 'Teleport', 'Fly', 'NoClip', 'Fling', 'Decoys', 'Remotes', 'Interactions', 'Handshake', 'Tampering', 'Custom', 'Suspicion'];
// A request for help is answered fast within this long, and not at all after a while
const FAST_ANSWER = 5 * MINUTE;
const MAX_ANSWER = 2 * HOUR;
// What counts as an infraction. Unbans are counted next to them.
const PUNISHMENTS = ['Ban', 'Kick', 'Warn'];
const COUNTED_TYPES = [...PUNISHMENTS, 'Unban'];
// Days read at a time
const PAGE = 14;
// How long the database can take for each of the things the Insights page needs, in ms
const MAX_QUERY_TIME = 30 * 1000;
// What SRX fills in when staff give no reason, and what they type instead of one
const NO_REASON = ['', 'n/a', 'na', 'none', 'no reason', 'no reason given', 'no reason provided', '-', '.'];
const TOP_REASONS = 8;
const TOP_PLAYERS = 5;
// Staff members on the Insights page, the most active ones first
const TOP_STAFF = 100;
const MAX_GAPS = 3;

// The time ranges of the Insights page: how many days, and how the players and infractions charts are divided up. The
// last 12 months (in whole weeks) aren't compared with the ones before, as insights aren't kept for that long.
const RANGES = new Map([
  ['7d', { days: 7, playerStep: 'hour', actionStep: 'day', compare: true }],
  ['30d', { days: 30, playerStep: 'day', actionStep: 'day', compare: true }],
  ['90d', { days: 90, playerStep: 'day', actionStep: 'day', compare: true }],
  ['12m', { days: 364, playerStep: 'week', actionStep: 'week', compare: false }],
]);
// How many days have to be read for one of them
const daysRead = (rangeId) => RANGES.get(rangeId).days * (RANGES.get(rangeId).compare ? 2 : 1);

const sum = (values) => values.reduce((total, value) => total + value, 0);
const startOfDay = (time) => Math.floor(time / DAY) * DAY;

// ---------- adding up what games send ----------

// What hasn't been saved yet, by experience and day: { universeId, day, inc, max }, with the fields to add to and to
// raise by their path ("hours.h13.players")
const waiting = new Map();

function dayOf(universeId, time) {
  const day = startOfDay(time);
  const key = `${universeId}:${day}`;
  let entry = waiting.get(key);
  if (!entry) {
    if (waiting.size >= MAX_WAITING) waiting.delete(waiting.keys().next().value);
    entry = { universeId, day, inc: new Map(), max: new Map() };
    waiting.set(key, entry);
  }
  return entry;
}

const pathAt = (time, field) => `hours.h${new Date(time).getUTCHours()}.${field}`;
const addTo = (map, path, amount) => map.set(path, (map.get(path) ?? 0) + amount);
const raiseTo = (map, path, value) => map.set(path, Math.max(map.get(path) ?? 0, value));

function add(universeId, time, field, amount) {
  if (amount > 0) addTo(dayOf(universeId, time).inc, pathAt(time, field), amount);
}

function raise(universeId, time, field, value) {
  if (value > 0) raiseTo(dayOf(universeId, time).max, pathAt(time, field), value);
}

// The staff members counted so far, by experience and day
const countedStaff = createCache(20_000);

// Counts something a staff member did. Only the first MAX_STAFF of them in a day are.
function addForStaff(universeId, time, field, userId, amount) {
  const key = `${universeId}:${startOfDay(time)}`;
  let users = countedStaff.peek(key)?.value;
  if (!users) countedStaff.set(key, (users = new Set()), 2 * DAY);
  if (users.size < MAX_STAFF) users.add(userId);
  if (users.has(userId)) add(universeId, Math.floor(time / (STAFF_HOURS * HOUR)) * STAFF_HOURS * HOUR, `${field}.u${userId}`, amount);
}

// Counts a game server's heartbeat: the time since its last one, for the players and `staff` (user IDs) in it. `server`
// is what it says about itself, `others` the experience's other servers, and `experience` is from before this heartbeat.
function recordHeartbeat(experience, server, { others, staff, closing, now }) {
  if (server.jobId === STUDIO) return;
  const { universeId } = experience;
  const at = now.getTime();
  const known = experience.servers?.find((item) => item.jobId === server.jobId);
  const gap = known ? at - new Date(known.lastSeen).getTime() : Math.min(server.uptime * 1000, MINUTE);
  // Players come and go between two heartbeats, so it's the middle of what both say
  const players = known ? ((known.playerCount ?? 0) + server.playerCount) / 2 : server.playerCount;

  for (let from = at - Math.min(Math.max(gap, 0), MAX_GAP); from < at; ) {
    const to = Math.min(at, (Math.floor(from / HOUR) + 1) * HOUR);
    const minutes = (to - from) / MINUTE;
    add(universeId, from, 'players', players * minutes);
    add(universeId, from, 'servers', minutes);
    for (const userId of staff) addForStaff(universeId, from, 'staff', userId, minutes);
    // Players' private servers don't say who's staff, and aren't where staff are needed
    if (!server.privateServer) {
      const played = Math.max(0, players - staff.length) * minutes;
      add(universeId, from, 'open', played);
      if (staff.length) add(universeId, from, 'covered', played);
    }
    from = to;
  }
  const elsewhere = sum(others.filter((other) => other.jobId !== STUDIO).map((other) => other.playerCount || 0));
  raise(universeId, at, 'peak', elsewhere + (closing ? 0 : server.playerCount));
}

// Counts log entries a game server sent (only new ones, not ones sent again)
function recordLogs(universeId, jobId, entries) {
  if (jobId === STUDIO) return;
  const commands = [];
  const answered = [];
  for (const entry of entries) {
    const at = entry.at.getTime();
    const count = entry.count ?? 1;
    if (entry.category === 'moderation' && entry.kind === 'command') {
      if (entry.ok && entry.actor?.userId) commands.push({ userId: entry.actor.userId, at, count });
    } else if (entry.category === 'security') {
      const check = entry.details?.check;
      add(universeId, at, `security.${SECURITY_CHECKS.includes(check) ? check : 'Other'}`, count);
    } else if (entry.category === 'helptickets') {
      if (entry.kind === 'ticket') add(universeId, at, 'tickets', count);
      else if (entry.kind === 'request') add(universeId, at, 'requests', count);
      else if (entry.kind === 'request-handled' && entry.target?.userId) answered.push(entry);
    }
  }
  const failed = (err) => console.error('SRX Web Panel: counting logs for the insights failed:', err.message);
  if (commands.length) recordCommands(universeId, commands).catch(failed);
  if (answered.length) recordAnswers(universeId, jobId, answered.slice(0, MAX_ANSWERED)).catch(failed);
}

// Counts the commands staff ran. Other players can have commands too (like VIPs), but it isn't kept who they are.
async function recordCommands(universeId, commands) {
  const userIds = [...new Set(commands.map(({ userId }) => userId))];
  const members = await unlessDown(SrxStaff.find({ universeId, userId: { $in: userIds }, isStaff: true }, { userId: 1 }).lean(), []);
  const staff = new Set(members.map((member) => member.userId));
  for (const { userId, at, count } of commands) if (staff.has(userId)) addForStaff(universeId, at, 'commands', userId, count);
}

// Counts requests for help that staff took, with how long the player had waited, each once. Help tickets make requests for
// the player they report too, in the same server; those were never asked for, so they don't count.
async function recordAnswers(universeId, jobId, entries) {
  for (const entry of entries) {
    const at = entry.at.getTime();
    const request = await SrxLog.findOneAndUpdate(
      {
        universeId,
        'actor.userId': entry.target.userId,
        category: 'helptickets',
        kind: 'request',
        jobId,
        at: { $lte: entry.at, $gte: new Date(at - MAX_ANSWER) },
        answeredAt: null,
      },
      { $set: { answeredAt: entry.at } },
      { sort: { at: -1 }, projection: { at: 1 } }
    ).lean();
    if (!request) continue;
    // Counted with the request, so an hour never has more answers than requests
    const asked = request.at.getTime();
    const waited = at - asked;
    add(universeId, asked, 'handled', 1);
    add(universeId, asked, 'waited', Math.round(waited / 1000));
    if (waited <= FAST_ANSWER) add(universeId, asked, 'fast', 1);
  }
}

// Counts a game server reporting that a player spams SRX's remotes, which it does about once a minute while they do
function recordSpam(universeId, jobId, at) {
  if (jobId !== STUDIO) add(universeId, at.getTime(), 'spam', 1);
}

const rounded = (map) => Object.fromEntries([...map].map(([path, value]) => [path, Math.round(value * 100) / 100]));

async function save({ universeId, day, inc, max }) {
  const update = { ...(inc.size ? { $inc: rounded(inc) } : {}), ...(max.size ? { $max: rounded(max) } : {}) };
  const write = () => SrxInsight.collection.updateOne({ universeId, day: new Date(day) }, update, { upsert: true });
  try {
    return await write();
  } catch (err) {
    // Another process made the day at the same moment, so now it's there to add to
    if (err.code === 11000) return write();
    throw err;
  }
}

let saving = null;

// Saves what was added up since the last time. What can't be saved because the database is down waits for the next one.
function flushInsights() {
  saving ??= (async () => {
    for (const [key, entry] of [...waiting]) {
      if (!isArchiveConnected()) return;
      waiting.delete(key);
      try {
        if (await unlessDown(save(entry), null)) continue;
        // Together with what came in meanwhile
        const { inc, max } = dayOf(entry.universeId, entry.day);
        for (const [path, amount] of entry.inc) addTo(inc, path, amount);
        for (const [path, value] of entry.max) raiseTo(max, path, value);
        return;
      } catch (err) {
        console.error(`SRX Web Panel: saving insights of experience ${entry.universeId} failed:`, err.message);
      }
    }
  })().finally(() => {
    saving = null;
  });
  return saving;
}

setInterval(flushInsights, FLUSH_INTERVAL).unref();

// ---------- days from a backup ----------

const AMOUNTS = ['players', 'servers', 'peak', 'open', 'covered', 'requests', 'handled', 'fast', 'waited', 'tickets', 'spam'];
const MAX_AMOUNT = 1e9;
const USER_KEY = /^u[1-9]\d{0,15}$/;
const isSecurityKey = (key) => key === 'Other' || SECURITY_CHECKS.includes(key);

const isAmount = (value) => typeof value === 'number' && value > 0 && value <= MAX_AMOUNT;

// The amounts in `value` with a key that `isKey` allows, or null without any
function cleanAmounts(value, isKey) {
  if (!isObject(value)) return null;
  const amounts = Object.entries(value).filter(([key, amount]) => isAmount(amount) && isKey(key));
  return amounts.length ? Object.fromEntries(amounts) : null;
}

// A day of insights from a backup ({ day: "2026-12-26", hours }) as it's stored, or null when it can't be one or is
// older than they're kept
function cleanDay(item, now) {
  if (!isObject(item) || !isObject(item.hours) || typeof item.day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(item.day)) return null;
  const day = Date.parse(`${item.day}T00:00:00Z`);
  if (!(day <= now && day > now - SrxInsight.RETENTION_DAYS * DAY)) return null;
  const staff = new Set();
  const isStaffKey = (key) => {
    if (!USER_KEY.test(key)) return false;
    if (staff.size < MAX_STAFF) staff.add(key);
    return staff.has(key);
  };
  const hours = {};
  for (let hour = 0; hour < 24; hour += 1) {
    const given = item.hours[`h${hour}`];
    if (!isObject(given)) continue;
    const lists = {
      security: cleanAmounts(given.security, isSecurityKey),
      ...(hour % STAFF_HOURS ? {} : { staff: cleanAmounts(given.staff, isStaffKey), commands: cleanAmounts(given.commands, isStaffKey) }),
    };
    const cleaned = { ...cleanAmounts(given, (key) => AMOUNTS.includes(key)), ...Object.fromEntries(Object.entries(lists).filter(([, list]) => list)) };
    if (Object.keys(cleaned).length) hours[`h${hour}`] = cleaned;
  }
  return Object.keys(hours).length ? { day: new Date(day), hours } : null;
}

// ---------- time zones ----------

// A time zone the browser sent, like "Europe/Berlin", or null when there's no such zone
function cleanTimeZone(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_+\-/]{1,64}$/.test(value)) return null;
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

// Days and hours in a time zone. Days are counted from January 1, 1970 there.
function zoneClock(timeZone) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const measure = (time) => {
    const parts = Object.fromEntries(format.formatToParts(time).map(({ type, value }) => [type, Number(value)]));
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) - Math.floor(time / 1000) * 1000;
  };
  // Asking for it is slow, and it only changes on the days the clocks do
  const known = new Map();
  const offset = (time) => {
    const day = Math.floor(time / DAY);
    if (!known.has(day)) {
      const start = measure(day * DAY);
      known.set(day, start === measure((day + 1) * DAY) ? start : null);
    }
    return known.get(day) ?? measure(time);
  };
  const local = (time) => time + offset(time);
  const dayAt = (time) => Math.floor(local(time) / DAY);
  return {
    day: dayAt,
    hour: (time) => Math.floor(local(time) / HOUR) % 24,
    // 0 is Sunday
    weekday: (time) => (dayAt(time) + 4) % 7,
    startOf(day) {
      const guess = day * DAY - offset(day * DAY);
      // When the clocks change, only one of these is on the day: where they go forward at midnight, it starts at 1:00
      const starts = [guess, day * DAY - offset(guess)].filter((time) => dayAt(time) === day);
      return starts.length ? Math.min(...starts) : guess;
    },
  };
}

// ---------- the Insights page ----------

const round = (value, digits = 1) => (value === null ? null : Math.round(value * 10 ** digits) / 10 ** digits);
const share = (part, whole) => (whole > 0 ? part / whole : null);

const emptyTotals = () => ({
  minutes: 0, players: 0, peak: 0, peakAt: null, open: 0, covered: 0, requests: 0, handled: 0, fast: 0, waited: 0, tickets: 0, spam: 0,
  staff: new Map(), commands: new Map(), security: new Map(),
});

function addLists(totals, hour, fields) {
  for (const field of fields) for (const [key, value] of Object.entries(hour[field] ?? {})) addTo(totals[field], key, value);
}

function addHour(totals, hour, at) {
  for (const field of ['players', 'open', 'covered', 'requests', 'handled', 'fast', 'waited', 'tickets', 'spam']) totals[field] += hour[field] ?? 0;
  addLists(totals, hour, ['security']);
  if ((hour.peak ?? 0) > totals.peak) Object.assign(totals, { peak: hour.peak, peakAt: at });
}

const addStaff = (totals, hour) => addLists(totals, hour, ['staff', 'commands']);

// The hours of insight days, with when each one started: [time, hour]
const hoursOf = (days) =>
  days.flatMap(({ day, hours }) => Object.entries(hours ?? {}).map(([key, hour]) => [new Date(day).getTime() + Number(key.slice(1)) * HOUR, hour]));

// When players started being counted: the first hour servers ran in on an experience's first day
function firstHour(day) {
  if (!day) return null;
  const hours = hoursOf([day]);
  const ran = hours.filter(([, hour]) => hour.servers);
  return Math.min(...(ran.length ? ran : hours).map(([time]) => time));
}

// The days of insights from `from` (in ms) on, oldest first and two weeks at a time, as a year of a busy experience is a
// lot to hold at once
async function* insightPages(universeId, from = 0) {
  let day = { $gte: new Date(startOfDay(from)) };
  for (;;) {
    const days = await SrxInsight.find({ universeId, day }).sort({ day: 1 }).limit(PAGE).maxTimeMS(MAX_QUERY_TIME).lean();
    if (days.length) yield days;
    if (days.length < PAGE) return;
    day = { $gt: days[days.length - 1].day };
  }
}

// When each of the times a chart is divided into starts, and which of them a time belongs to. By the hour, the one that's
// still going is left out: heartbeats come once a minute, so it'd look like players left at the start of every hour.
function chartSteps(clock, step, first, days, from, now) {
  if (step === 'hour') {
    return { starts: Array.from({ length: Math.floor((now - from) / HOUR) }, (_, index) => from + index * HOUR), indexOf: (time) => Math.floor((time - from) / HOUR) };
  }
  const size = step === 'week' ? 7 : 1;
  return {
    starts: Array.from({ length: Math.ceil(days / size) }, (_, index) => clock.startOf(first + index * size)),
    indexOf: (time) => Math.floor((clock.day(time) - first) / size),
  };
}

// The busiest times with hardly any staff, from the week's hours (`cells`, by weekday and hour): { weekday, from, to,
// players, coverage }. Hours in a row are one time.
function findGaps(cells) {
  const busiest = Math.max(...cells.flat().map((cell) => cell.average ?? 0));
  const isGap = ({ average, open, covered }) => average >= 1 && average >= busiest / 2 && open > 0 && covered / open < 0.25;
  const gaps = [];
  for (const [weekday, hours] of cells.entries()) {
    let current = null;
    for (const [hour, cell] of hours.entries()) {
      if (!isGap(cell)) {
        current = null;
        continue;
      }
      if (!current) gaps.push((current = { weekday, from: hour, cells: [] }));
      current.cells.push(cell);
    }
  }
  return gaps
    .map(({ weekday, from, cells: hours }) => ({
      weekday,
      from,
      to: from + hours.length,
      players: round(sum(hours.map((cell) => cell.average)) / hours.length),
      coverage: round(share(sum(hours.map((cell) => cell.covered)), sum(hours.map((cell) => cell.open))), 3),
      alone: sum(hours.map((cell) => cell.average * (1 - cell.covered / cell.open))),
    }))
    .sort((a, b) => b.alone - a.alone)
    .slice(0, MAX_GAPS)
    .map(({ alone, ...gap }) => gap);
}

// Infractions of `types` between two times (in ms) that weren't deleted
const infractionsIn = (universeId, from, to, types = COUNTED_TYPES) => ({
  universeId,
  time: { $gte: Math.floor(from / 1000), $lt: Math.ceil(to / 1000) },
  type: { $in: types },
  deletedAt: null,
});
const countUp = (pipeline) => SrxInfraction.aggregate(pipeline).option({ maxTimeMS: MAX_QUERY_TIME });
const REASON_KEY = { $toLower: { $trim: { input: { $ifNull: ['$reason', ''] } } } };
const punishments = (types) => sum(PUNISHMENTS.map((type) => types[type] ?? 0));

// The TOP_STAFF most active staff members first: by time in game, then infractions, then commands
const mostActive = (staff) =>
  staff.sort((a, b) => b.minutes - a.minutes || punishments(b.actions) - punishments(a.actions) || b.commands - a.commands).slice(0, TOP_STAFF);

// Everything the Insights page shows about an experience for one of RANGES, with days as they are in `timeZone`. Times are
// in ms and players and staff are user IDs.
async function getInsights({ universeId, connectedAt }, rangeId, timeZone, now = Date.now()) {
  const { days, playerStep, actionStep, compare } = RANGES.get(rangeId);
  const clock = zoneClock(timeZone);
  // Today counts too, up to now
  const first = clock.day(now) - days + 1;
  const from = clock.startOf(first);
  const length = days * DAY;
  // Compared with as long before, up to the same time of the day
  const before = compare ? from - length : from;
  const punished = infractionsIn(universeId, from, now, PUNISHMENTS);

  const current = emptyTotals();
  const previous = emptyTotals();
  const chart = chartSteps(clock, playerStep, first, days, from, now);
  const points = chart.starts.map((at) => ({ at, minutes: 0, players: 0, peak: 0 }));
  const cells = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => ({ minutes: 0, players: 0, open: 0, covered: 0 })));
  // What an hour counts for: { totals, point, cell }. Hours are kept in UTC. In zones that are a part of an hour off, one
  // belongs to where the middle of it is.
  function placesOf(time) {
    const middle = time + HOUR / 2;
    if (middle >= from) return { totals: current, point: points[chart.indexOf(middle)], cell: cells[clock.weekday(middle)][clock.hour(middle)] };
    return middle >= before && time < now - length ? { totals: previous } : {};
  }
  const hoursThere = new Set();
  const daysThere = new Set();
  async function countHours() {
    for await (const page of insightPages(universeId, before)) {
      for (const [time, hour] of hoursOf(page)) {
        if (hour.servers) hoursThere.add(time);
        daysThere.add(startOfDay(time));
        const { totals, point, cell } = placesOf(time);
        if (totals) addHour(totals, hour, time);
        // What staff did is for STAFF_HOURS from then on, so that belongs to where the middle of those is
        if (hour.staff || hour.commands) {
          const { totals: staffTotals } = placesOf(time + ((STAFF_HOURS - 1) * HOUR) / 2);
          if (staffTotals) addStaff(staffTotals, hour);
        }
        if (point) {
          point.players += hour.players ?? 0;
          point.peak = Math.max(point.peak, hour.peak ?? 0);
        }
        if (cell) for (const field of ['players', 'open', 'covered']) cell[field] += hour[field] ?? 0;
      }
    }
  }
  // Infractions have their exact time, so they can be told apart by the hour, or the quarter in those zones
  const slot = from % HOUR ? HOUR / 4 : HOUR;

  const [oldest, , bySlot, byStaff, automatic, reasons, [unexplained], players, [offenders]] = await Promise.all([
    SrxInsight.findOne({ universeId }).sort({ day: 1 }).lean(),
    countHours(),
    countUp([
      { $match: infractionsIn(universeId, before, now) },
      { $group: { _id: { slot: { $floor: { $divide: ['$time', slot / 1000] } }, type: '$type' }, count: { $sum: 1 } } },
    ]),
    countUp([
      { $match: { ...infractionsIn(universeId, from, now), staffId: { $gt: 0 } } },
      {
        $group: {
          _id: '$staffId',
          total: { $sum: 1 },
          ...Object.fromEntries(COUNTED_TYPES.map((type) => [type, { $sum: { $cond: [{ $eq: ['$type', type] }, 1, 0] } }])),
        },
      },
      { $sort: { total: -1, _id: 1 } },
      { $limit: 2 * TOP_STAFF },
    ]),
    SrxInfraction.countDocuments({ ...punished, staffId: null }).maxTimeMS(MAX_QUERY_TIME),
    countUp([
      { $match: punished },
      { $group: { _id: REASON_KEY, reason: { $first: '$reason' }, count: { $sum: 1 } } },
      { $match: { _id: { $nin: NO_REASON } } },
      { $sort: { count: -1, _id: 1 } },
      { $limit: TOP_REASONS },
    ]),
    countUp([
      { $match: punished },
      { $group: { _id: REASON_KEY, count: { $sum: 1 } } },
      { $match: { _id: { $in: NO_REASON } } },
      { $group: { _id: null, count: { $sum: '$count' } } },
    ]),
    countUp([
      { $match: punished },
      { $group: { _id: '$targetId', count: { $sum: 1 }, last: { $max: '$time' } } },
      { $match: { count: { $gte: 2 } } },
      { $sort: { count: -1, last: -1 } },
      { $limit: TOP_PLAYERS },
    ]),
    countUp([
      { $match: punished },
      { $group: { _id: '$targetId', count: { $sum: 1 } } },
      { $group: { _id: null, players: { $sum: 1 }, repeated: { $sum: { $cond: [{ $gte: ['$count', 2] }, 1, 0] } } } },
    ]),
  ]);

  const since = firstHour(oldest);
  const connected = new Date(connectedAt ?? 0).getTime();
  // Whether players were being counted in an hour, as ones without anybody count too. From before the panel was connected,
  // that's only known for the hours servers ran in, and for the whole days of a backup.
  function isCounted(time) {
    if (since === null || time < since) return false;
    const day = startOfDay(time);
    return time >= connected || hoursThere.has(time) || (daysThere.has(day) && day !== startOfDay(connected));
  }
  for (let time = Math.floor(before / HOUR) * HOUR; time < now; time += HOUR) {
    if (!isCounted(time)) continue;
    for (const place of Object.values(placesOf(time))) if (place) place.minutes += Math.min(HOUR, now - time) / MINUTE;
  }
  for (const cell of cells.flat()) cell.average = share(cell.players, cell.minutes);

  const actionChart = chartSteps(clock, actionStep, first, days, from, now);
  const bars = actionChart.starts.map((at) => ({ at, counts: {} }));
  const count = (types, type, amount) => {
    types[type] = (types[type] ?? 0) + amount;
  };
  const counts = {};
  const countsBefore = {};
  // The ones from while players were counted, for how many there are per hour played
  const countsPlayed = {};
  for (const { _id: { slot: index, type }, count: amount } of bySlot) {
    const time = index * slot;
    if (time < from) {
      if (time < now - length) count(countsBefore, type, amount);
      continue;
    }
    count(counts, type, amount);
    if (isCounted(Math.floor(time / HOUR) * HOUR)) count(countsPlayed, type, amount);
    const bar = bars[actionChart.indexOf(time)];
    if (bar) count(bar.counts, type, amount);
  }

  // Only compared with times that were counted from their start. Of infractions from before the panel was connected, there
  // are only the ones of players who were looked up.
  const comparable = compare && since !== null && since <= before;
  const comparableActions = compare && connected <= before;
  const versus = (value, old, can = comparable) => ({ value, previous: can ? old : null });
  const perPlayerHours = (types, playerMinutes) => round(share(punishments(types) * 1000, playerMinutes / 60));

  const staff = new Map();
  const staffRow = (userId) => {
    if (!staff.has(userId)) staff.set(userId, { userId, minutes: 0, commands: 0, actions: {} });
    return staff.get(userId);
  };
  const user = (key) => Number(key.slice(1));
  for (const [key, minutes] of current.staff) staffRow(user(key)).minutes = Math.round(minutes);
  for (const [key, commands] of current.commands) staffRow(user(key)).commands = commands;
  for (const row of byStaff) staffRow(row._id).actions = Object.fromEntries(COUNTED_TYPES.filter((type) => row[type]).map((type) => [type, row[type]]));

  return {
    from,
    until: now,
    since,
    connected,
    players: {
      average: versus(round(share(current.players, current.minutes)), round(share(previous.players, previous.minutes))),
      peak: versus(current.peak, previous.peak),
      peakAt: current.peakAt,
      step: playerStep,
      points: points.map(({ at, minutes, players: played, peak }) => ({ at, average: round(share(played, minutes)), peak: minutes ? peak : null })),
    },
    coverage: {
      share: versus(round(share(current.covered, current.open), 3), round(share(previous.covered, previous.open), 3)),
      week: cells.map((hours) => hours.map((cell) => ({ players: round(cell.average), coverage: round(share(cell.covered, cell.open), 3) }))),
      gaps: findGaps(cells),
    },
    infractions: {
      total: versus(punishments(counts), punishments(countsBefore), comparableActions),
      perPlayerHours: versus(
        perPlayerHours(countsPlayed, current.players),
        perPlayerHours(countsBefore, previous.players),
        comparable && comparableActions
      ),
      counts,
      step: actionStep,
      bars,
      reasons: reasons.map((item) => ({ reason: item.reason.trim(), count: item.count })),
      unexplained: unexplained?.count ?? 0,
      players: offenders?.players ?? 0,
      repeated: offenders?.repeated ?? 0,
      top: players.map((player) => ({ userId: player._id, count: player.count, last: player.last * 1000 })),
      automatic,
    },
    help: { requests: current.requests, handled: current.handled, fast: current.fast, waited: current.waited, tickets: current.tickets },
    security: { checks: Object.fromEntries(current.security), spam: current.spam },
    staff: mostActive([...staff.values()]),
  };
}

// Every day there are insights for (in UTC), oldest first and a page at a time, for a spreadsheet. Days are { day, average,
// peak, playerHours, staffHours, coverage (in percent), counts (infractions by type), requests, handled, wait, tickets,
// security, spam }.
async function* getDays(universeId, now = Date.now()) {
  let since = null;
  const counts = new Map();
  for await (const days of insightPages(universeId)) {
    if (since === null) {
      since = firstHour(days[0]);
      const byDay = await countUp([
        { $match: infractionsIn(universeId, startOfDay(since), now) },
        { $group: { _id: { day: { $floor: { $divide: ['$time', DAY / 1000] } }, type: '$type' }, count: { $sum: 1 } } },
      ]);
      for (const { _id: { day, type }, count } of byDay) counts.set(day, { ...counts.get(day), [type]: count });
    }
    yield days.map((item) => {
      const start = new Date(item.day).getTime();
      const totals = emptyTotals();
      for (const [time, hour] of hoursOf([item])) {
        addHour(totals, hour, time);
        addStaff(totals, hour);
      }
      const minutes = (Math.min(start + DAY, now) - Math.max(start, since)) / MINUTE;
      const coverage = share(totals.covered, totals.open);
      return {
        day: new Date(start).toISOString().slice(0, 10),
        average: round(share(totals.players, minutes)),
        peak: totals.peak,
        playerHours: round(totals.players / 60),
        staffHours: round(sum([...totals.staff.values()]) / 60),
        coverage: coverage === null ? null : round(coverage * 100),
        counts: counts.get(start / DAY) ?? {},
        requests: totals.requests,
        handled: totals.handled,
        wait: round(share(totals.waited, totals.handled), 0),
        tickets: totals.tickets,
        security: sum([...totals.security.values()]),
        spam: totals.spam,
      };
    });
  }
}

module.exports = {
  RANGES,
  MAX_GAP,
  daysRead,
  mostActive,
  recordHeartbeat,
  recordLogs,
  recordSpam,
  flushInsights,
  cleanTimeZone,
  zoneClock,
  cleanDay,
  insightPages,
  getInsights,
  getDays,
};
