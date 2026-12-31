const SrxIncident = require('../../models/SrxIncident');
const { sendPage } = require('../common');
const { hashIp } = require('./crypto');
const { getLinkedDiscordId } = require('./access');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SWEEP_INTERVAL = MINUTE;
// Keys each limiter keeps track of. Past this, the oldest are forgotten.
const MAX_KEYS = 50_000;
const INCIDENT_WINDOW = 10 * MINUTE;
const FLUSH_INTERVAL = 15 * 1000;
// How many new incidents a source can save per flush interval, and how many it can keep track of at once. Past either,
// its new offenders share one "overflow" incident per limiter, so a flood from many addresses can't turn into a flood of
// database writes. Each source has its own allowance, so a flood of one kind can't push the others into overflow. Remote
// spam reported by games gets a bigger one, and each experience its own share of it, so one experience can't use it up.
const INCIDENT_ALLOWANCE = { started: 100, tracked: 1000 };
const REMOTE_INCIDENT_ALLOWANCE = { started: 500, tracked: 4000 };
const EXPERIENCE_INCIDENT_ALLOWANCE = { started: 50, tracked: 400 };

// A token bucket: `limit` requests (or rows), refilled evenly over `windowMs`
class Limiter {
  constructor(name, limit, windowMs) {
    this.name = name;
    this.limit = limit;
    this.rate = limit / windowMs;
    this.buckets = new Map();
  }

  // The bucket for `key`, refilled for the time since it was last used
  bucket(key, now) {
    let bucket = this.buckets.get(key);
    if (bucket) {
      bucket.tokens = Math.min(this.limit, bucket.tokens + (now - bucket.at) * this.rate);
      bucket.at = now;
    } else {
      if (this.buckets.size >= MAX_KEYS) this.buckets.delete(this.buckets.keys().next().value);
      bucket = { tokens: this.limit, at: now };
      this.buckets.set(key, bucket);
    }
    return bucket;
  }

  // How many seconds until `key` has `cost` left, or 0 when it has it now. Nothing is used up. A cost above the limit
  // needs a full bucket.
  waitFor(key, cost = 1, now = Date.now()) {
    // One that isn't a number would make the bucket's tokens NaN, which nothing is ever over
    if (!(cost >= 0)) throw new TypeError(`${this.name}: the cost has to be a number`);
    const needed = Math.min(cost, this.limit);
    const { tokens } = this.bucket(key, now);
    return tokens >= needed ? 0 : Math.max(1, Math.ceil((needed - tokens) / this.rate / 1000));
  }

  // Uses up `cost` (a request, or a number of rows) for `key`. Returns 0 when it's allowed, otherwise how many seconds
  // to wait.
  take(key, now = Date.now(), cost = 1) {
    const retryAfter = this.waitFor(key, cost, now);
    if (!retryAfter) this.buckets.get(key).tokens -= Math.min(cost, this.limit);
    return retryAfter;
  }

  // Uses up `cost` for `key` that's only known once it's too late to refuse it. When there's less left, `key` has to wait
  // until it's paid off.
  charge(key, cost, now = Date.now()) {
    this.bucket(key, now).tokens -= cost;
  }

  // How many whole requests (or rows) `key` has left. Nothing is used up.
  available(key, now = Date.now()) {
    return Math.floor(this.bucket(key, now).tokens);
  }

  // Forgets keys whose allowance has filled back up
  sweep(now = Date.now()) {
    for (const [key, bucket] of this.buckets) {
      if (bucket.tokens + (now - bucket.at) * this.rate >= this.limit) this.buckets.delete(key);
    }
  }
}

// Counts failures per key in fixed windows. A key that reaches its limit is blocked until its window ends. `limitFor`
// gives the limit for a key, when some keys allow more failures than others.
class FailureLimiter {
  constructor(name, limit, windowMs, { limitFor = () => limit } = {}) {
    this.name = name;
    this.limitFor = limitFor;
    this.windowMs = windowMs;
    this.entries = new Map();
  }

  // Seconds left on the key's block, or 0
  blockedFor(key, now = Date.now()) {
    const entry = this.entries.get(key);
    if (!entry) return 0;
    const left = entry.start + this.windowMs - now;
    if (left <= 0) {
      this.entries.delete(key);
      return 0;
    }
    return entry.failures >= this.limitFor(key) ? Math.ceil(left / 1000) : 0;
  }

  // Counts a failure. Returns the seconds of the block it starts, or 0.
  fail(key, now = Date.now()) {
    let entry = this.entries.get(key);
    if (!entry || entry.start + this.windowMs <= now) {
      if (!entry && this.entries.size >= MAX_KEYS) this.entries.delete(this.entries.keys().next().value);
      entry = { start: now, failures: 0 };
      this.entries.set(key, entry);
    }
    entry.failures += 1;
    return this.blockedFor(key, now);
  }

  sweep(now = Date.now()) {
    for (const [key, entry] of this.entries) {
      if (entry.start + this.windowMs <= now) this.entries.delete(key);
    }
  }
}

// The limiters from section 3 of the SRX Web Panel spec. Each SRX router gets its own.
function createLimiters() {
  const limiters = {
    login: new Limiter('srx-login', 10, 10 * MINUTE),
    public: new Limiter('srx-public', 60, MINUTE),
    webRead: new Limiter('srx-web-read', 120, MINUTE),
    webWrite: new Limiter('srx-web-write', 15, MINUTE),
    // Insights are worked out from an experience's history, so how many days of it someone can have read is limited (every
    // range of 4 experiences). In between, they're remembered.
    webInsights: new Limiter('srx-web-insights', 2500, 10 * MINUTE),
    // How many seconds someone can keep the database with the history busy for, with what can take it a while: insights,
    // searching logs, and bans and totals from the records of big experiences
    webHeavy: new Limiter('srx-web-heavy', 240, 10 * MINUTE),
    // Exports read all of the history, and ones that take minutes count as one for each. Imports come in many pieces, so
    // the rows in them are limited too: for each person, which is enough for all an experience can have, and for everyone
    // together, which is about 2 GB a day at most.
    webExport: new Limiter('srx-web-export', 10, HOUR),
    webImport: new Limiter('srx-web-import', 120, MINUTE),
    webImportRows: new Limiter('srx-web-import-rows', 450_000, DAY),
    webImportRowsAll: new Limiter('srx-web-import-rows-all', 1_000_000, DAY),
    // Failed connection key checks, keyed by address and the universe the request claims to be from (see gameApi.js).
    // Once a key is blocked, failing requests are cut short; the right key always gets through. Requests that don't say
    // which universe they're from share one bucket per address, which allows more failures as all of the address's
    // junk ends up in it.
    gameAuth: new FailureLimiter('srx-game-auth', 20, 10 * MINUTE, {
      limitFor: (key) => (key.endsWith(':none') ? 200 : 20),
    }),
    gameHeartbeat: new Limiter('srx-game-heartbeat', 6, MINUTE),
    gamePoll: new Limiter('srx-game-poll', 20, MINUTE),
    gameWrite: new Limiter('srx-game-write', 120, MINUTE),
    gameUniverse: new Limiter('srx-game-universe', 1200, MINUTE),
    // Bytes in the requests of an account's experiences. Even the biggest games send a fraction of it.
    gameBytes: new Limiter('srx-game-bytes', 40_000_000, MINUTE),
    // Staff alerts for Discord, for each experience, as each of these requests has some sent there
    gameAlerts: new Limiter('srx-game-alerts', 30, MINUTE),
    // Rows game servers write (infractions, notes, help tickets and staff records), for each experience and for all of them
    // together. Each request is capped well below these (see gameApi.js), so one request never needs more than they hold.
    gameRows: new Limiter('srx-game-rows', 3000, MINUTE),
    gameRowsAll: new Limiter('srx-game-rows-all', 30_000, MINUTE),
    // Log entries game servers send, with allowances of their own so logs (like chat) can't hold up infractions, staff
    // or web actions. Past them, a request's first entries are saved and the game sends the rest again later.
    gameLogRows: new Limiter('srx-game-log-rows', 1200, MINUTE),
    gameLogRowsAll: new Limiter('srx-game-log-rows-all', 10_000, MINUTE),
  };
  setInterval(() => {
    const now = Date.now();
    for (const limiter of Object.values(limiters)) limiter.sweep(now);
  }, SWEEP_INTERVAL).unref();
  return limiters;
}

// ---------- incidents ----------

// Incidents seen in this process, by window key, so later hits are added up in memory and saved every 15 seconds
const tracked = new Map();
// How much of each allowance (see allowancesFor) is in use: { started: new incidents since the last flush, tracked }
const allowanceUse = new Map();

// The allowances a new incident counts against: its source's, and for remote spam reported by a game, its experience's
function allowancesFor(hit) {
  if (hit.source !== 'game-remote') return [{ key: hit.source, ...INCIDENT_ALLOWANCE }];
  return [
    { key: hit.source, ...REMOTE_INCIDENT_ALLOWANCE },
    { key: `${hit.source}:${hit.universeId}`, ...EXPERIENCE_INCIDENT_ALLOWANCE, experience: true },
  ];
}

function isUsedUp(allowance) {
  const use = allowanceUse.get(allowance.key);
  return Boolean(use) && (use.started >= allowance.started || use.tracked >= allowance.tracked);
}

const incidentFields = (hit, at, windowKey) => ({
  source: hit.source,
  limiter: hit.limiter,
  route: hit.route ?? null,
  robloxId: hit.robloxId != null ? String(hit.robloxId) : null,
  robloxUsername: hit.robloxUsername ?? null,
  discordId: null,
  universeId: hit.universeId ?? null,
  experienceName: hit.experienceName ?? null,
  jobId: hit.jobId ?? null,
  ipHash: hit.ipHash ?? null,
  firstAt: hit.firstAt ?? at,
  details: hit.details ?? {},
  windowKey,
});

// Counts a hit for an incident: { source, limiter, key (the offender), route, robloxId, robloxUsername, universeId,
// experienceName, jobId, ipHash, details, hits, at, firstAt, raise }. `raise` names details that become true once any
// hit says so. The first hit in each 10-minute window saves the incident straight away; later ones are added up.
function recordIncident(hit) {
  const at = hit.at ?? new Date();
  const window = Math.floor(Date.now() / INCIDENT_WINDOW);
  let windowKey = `${hit.source}|${hit.limiter}|${hit.key}|${window}`;
  let entry = tracked.get(windowKey);
  let allowances = [];
  if (!entry) {
    allowances = allowancesFor(hit);
    const full = allowances.find(isUsedUp);
    if (full) {
      // An experience past its own share gets an overflow incident of its own (its ID goes in the details, so it isn't
      // listed with the experience's players)
      windowKey = `${hit.source}|${hit.limiter}|${full.experience ? `overflow:${hit.universeId}` : 'overflow'}|${window}`;
      entry = tracked.get(windowKey);
      const details = full.experience ? { overflow: true, universeId: hit.universeId } : { overflow: true };
      hit = { source: hit.source, limiter: hit.limiter, route: hit.route, hits: hit.hits, details };
      allowances = [];
    }
  }

  if (entry) {
    entry.hits += hit.hits ?? 1;
    if (at > entry.lastAt) entry.lastAt = at;
    for (const [name, value] of Object.entries(hit.raise ?? {})) if (value) entry.raise[name] = true;
    return;
  }

  for (const { key } of allowances) {
    const use = allowanceUse.get(key) ?? { started: 0, tracked: 0 };
    use.started += 1;
    use.tracked += 1;
    allowanceUse.set(key, use);
  }
  entry = {
    windowKey,
    window,
    allowances: allowances.map(({ key }) => key),
    fields: incidentFields(hit, at, windowKey),
    saved: false,
    saving: true,
    hits: 0,
    lastAt: at,
    raise: {},
  };
  tracked.set(windowKey, entry);
  saveNewIncident(entry, hit.hits ?? 1, at);
}

async function saveNewIncident(entry, hits, at) {
  try {
    if (entry.fields.robloxId) entry.fields.discordId = await getLinkedDiscordId(entry.fields.robloxId).catch(() => null);
    await SrxIncident.updateOne(
      { windowKey: entry.windowKey },
      { $setOnInsert: entry.fields, $inc: { hits }, $max: { lastAt: at } },
      { upsert: true }
    );
    entry.saved = true;
  } catch (err) {
    // Tried again with the next flush
    entry.hits += hits;
    console.error('Saving an SRX incident failed:', err.message);
  } finally {
    entry.saving = false;
  }
}

// Saves the hits counted since the last flush, and forgets windows that have ended
async function flushIncidents() {
  for (const [key, use] of allowanceUse) {
    use.started = 0;
    if (use.tracked <= 0) allowanceUse.delete(key);
  }
  const ops = [];
  for (const entry of tracked.values()) {
    const raised = Object.keys(entry.raise);
    if (entry.saving || (!entry.hits && !raised.length)) continue;
    const filter = { windowKey: entry.windowKey };
    if (entry.saved) {
      const max = { lastAt: entry.lastAt };
      for (const name of raised) max[`details.${name}`] = true;
      ops.push({ updateOne: { filter, update: { $inc: { hits: entry.hits }, $max: max } } });
    } else {
      const details = { ...entry.fields.details, ...Object.fromEntries(raised.map((name) => [name, true])) };
      ops.push({
        updateOne: {
          filter,
          update: { $setOnInsert: { ...entry.fields, details }, $inc: { hits: entry.hits }, $max: { lastAt: entry.lastAt } },
          upsert: true,
        },
      });
      entry.saved = true;
    }
    entry.hits = 0;
    entry.raise = {};
  }

  const window = Math.floor(Date.now() / INCIDENT_WINDOW);
  for (const [key, entry] of tracked) {
    if (entry.window >= window || entry.saving || entry.hits) continue;
    tracked.delete(key);
    for (const name of entry.allowances) {
      const use = allowanceUse.get(name);
      if (use) use.tracked -= 1;
    }
  }
  if (ops.length) {
    try {
      await SrxIncident.bulkWrite(ops, { ordered: false });
    } catch (err) {
      console.error('Saving SRX incidents failed:', err.message);
    }
  }
}

setInterval(() => flushIncidents(), FLUSH_INTERVAL).unref();

// ---------- middleware helpers ----------

// The route without IDs or usernames in it, like "GET /api/srx/experiences/:id/users/:query". Only the path counts, even
// for requests sent with the whole URL as their target ("GET http://host/api/srx/...").
function routeLabel(req) {
  let path = '/';
  try {
    path = new URL(req.originalUrl || req.url || '/', 'http://x').pathname;
  } catch {
    // not a URL at all
  }
  const parts = path.split('/');
  const label = parts
    .map((part, index) => {
      if (index > 1 && parts[index - 1] === 'users' && part) return ':query';
      return /^\d+$/.test(part) || /^[a-f0-9]{24}$/i.test(part) || /^[A-Za-z0-9{}-]{30,}$/.test(part) ? ':id' : part;
    })
    .join('/');
  return `${req.method} ${label}`.slice(0, 200);
}

function waitText(seconds) {
  if (seconds < 90) return `${seconds} seconds`;
  return `${Math.ceil(seconds / 60)} minutes`;
}

// Answers a request that went over a limit: JSON for the APIs, a page in the website's style for pages
function sendRateLimited(res, retryAfter, { page = false } = {}) {
  res.set('Retry-After', String(retryAfter));
  const message = `Too many requests. Please try again in ${waitText(retryAfter)}.`;
  if (page) return sendPage(res, 429, { title: 'Slow Down', message, actions: '' });
  res.status(429).json({ error: 'rate_limited', message, retryAfter });
}

// Takes a request (or its `cost`) from `key`'s allowance on `limiter`. When it's used up, answers with 429, records an
// incident (`incident` says who and where) and returns true.
function isRateLimited(req, res, limiter, key, incident, { cost = 1, ...options } = {}) {
  const retryAfter = limiter.take(key, Date.now(), cost);
  if (!retryAfter) return false;
  sendRateLimited(res, retryAfter, options);
  recordIncident({ ...incident, limiter: limiter.name, key, route: routeLabel(req), ipHash: hashIp(req.ip) });
  return true;
}

// Takes `cost` from every one of `buckets` ([limiter, key] pairs) if they all have it, and from none of them otherwise.
// Returns null when it was taken, or the bucket with the longest wait: { limiter, key, retryAfter }.
function takeAll(buckets, cost, now = Date.now()) {
  let short = null;
  for (const [limiter, key] of buckets) {
    const retryAfter = limiter.waitFor(key, cost, now);
    if (retryAfter > (short?.retryAfter ?? 0)) short = { limiter, key, retryAfter };
  }
  if (!short) for (const [limiter, key] of buckets) limiter.take(key, now, cost);
  return short;
}

module.exports = {
  Limiter,
  FailureLimiter,
  createLimiters,
  recordIncident,
  flushIncidents,
  routeLabel,
  sendRateLimited,
  isRateLimited,
  takeAll,
};
