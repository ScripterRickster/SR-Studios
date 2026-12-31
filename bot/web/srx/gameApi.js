const SrxExperience = require('../../models/SrxExperience');
const SrxAction = require('../../models/SrxAction');
const { isArchiveConnected, unlessDown } = require('../../db');
const { getBaseUrl } = require('../../utils/verification');
const { createCache } = require('./access');
const { parseConnectionKey, connectionKeyMatches, hashIp } = require('./crypto');
const { isRateLimited, sendRateLimited, recordIncident, routeLabel, takeAll } = require('./rateLimit');
const { isObject, list, bool, parseId, parseInteger, clip, isInfractionId, isJobId } = require('./validate');
const { DISCORD_FIELDS } = require('./actions');
const records = require('./records');
const logs = require('./logs');
const insights = require('./insights');
const notes = require('./notes');
const helpTickets = require('./helpTickets');
const { isTurnedOff } = require('./webAccess');
const { Gate, createRouter, takePlace, jsonBody } = require('./gate');

const BODY_LIMIT = 256 * 1024;
const MB = 1_000_000;
// About how much memory (in bytes) it takes to look at another server of an experience, and at the version one of its places
// is on (see records.placeVersions)
const SERVER_MEMORY = 600;
const PLACE_MEMORY = 1000;
// How long a body can take to get here, in ms. Game servers have fast connections.
const BODY_DEADLINE = 8000;
const MAX_CONFIG_HASH = 64;
// How much text the result of an action can have altogether
const MAX_RESULT = 4000;
const MAX_SERVERS = 2000;
// Player IDs kept for the servers of an experience altogether, so they fit in its document: a server can have 700 players
const MAX_PLAYER_IDS = 100_000;
const MAX_EVENTS = 50;
const MAX_SYNCED = 200;
// Rows one request can write: infractions (from all of its events together), staff records, and staff records taken
// off. Past these, the first ones are saved and the answer says what was left out, as a request turned away would only
// be sent again.
const MAX_INFRACTION_ROWS = 500;
const MAX_STAFF = 200;
const MAX_REMOVED = 1000;
const MAX_INCIDENTS = 25;
const MAX_LOGS = 100;
const MAX_TICKETS = 20;
const MAX_ALERTS = 10;
// Notes in the result of a lookup
const MAX_LOOKUP_NOTES = 100;
const ACTION_ID = /^[a-f0-9]{24}$/i;
const UNIVERSE_HEADER = /^\d{1,20}$/;
const DAY_SECONDS = 24 * 60 * 60;
// How long a universe that isn't connected is remembered as such
const NOT_CONNECTED_TTL = 60 * 1000;
// How long a connected one's key hash and name are remembered, so not every request has to look them up
const CONNECTION_TTL = 60 * 1000;
// A wrong key can be a new one, made on another copy of the website. It's looked up again when what's remembered is older
// than this, so floods of wrong keys don't each reach the database.
const KEY_RECHECK = 5 * 1000;
// How many seconds game servers wait before asking again while the panel is turned off for their experience. SRX never
// waits longer than this.
const TURNED_OFF_RETRY = 600;
// How many seconds game servers keep their logs before sending them again, while the database for them can't be reached
const LOGS_RETRY = 60;
// Incidents for requests that went over the row limits per request, or the rows an experience can store, and for ones there
// was no room for because of the experience's others
const BATCH_LIMIT = 'srx-game-batch';
const STORED_LIMIT = 'srx-game-stored';
const BUSY_LIMIT = 'srx-game-busy';
// What a heartbeat needs to know about the experience. Of its settings, which can be big, that's only whether there are any,
// and whether what came with SRX 3.5 is among them (see records.configWanted).
const HEARTBEAT_FIELDS = [
  ...['jobId', 'placeId', 'placeVersion', 'playerCount', 'lastSeen', 'startedAt', 'configHash'].map((field) => `servers.${field}`),
  ...['placeVersions', 'configHash', 'configHashes', 'configUpdatedAt', 'config.saveRanks', 'config.notes', ...DISCORD_FIELDS],
].join(' ');
// What sending its staff alerts to Discord needs
const ALERT_FIELDS = 'universeId name rootPlaceId discordAlerts config.alerts';

// Game servers check in less often as an experience grows, to stay under the srx-game-universe limit
const heartbeatAfter = (servers) => (servers > 300 ? 120 : 60);
const pollAfter = (servers) => Math.min(120, Math.max(10, Math.ceil(servers / 10)));

// Values for an update pipeline, where text starting with "$" would otherwise be read as a field name
const literal = (values) => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { $literal: value }]));

const badRequest = (res, message) => res.status(400).json({ error: 'bad_request', message });

// The gates for the bodies of game servers' requests, in bytes: how much of them can come in at once, and how much memory
// handling them can take, altogether and for the experiences of one account. SRX's are a few kB each, so games only have to
// wait when a lot of their servers close at the same time, for example.
const bodyGates = () => ({
  arriving: new Gate(16 * MB, { each: 2 * MB, waitingEach: 8 * MB }),
  handling: new Gate(24 * MB, { each: 8 * MB, waiting: Infinity }),
});

// While the database with the history can't be reached, game servers keep what they have for it and send it again later. An
// error would make them hold up all of their requests for minutes, heartbeats and web actions included. SRX only keeps
// infractions, notes, help tickets and how actions went when they're turned away, so they get the shortest wait there is.
const sendLogsLater = (res) => res.json({ ok: true, accepted: 0, duplicates: 0, invalid: 0, processedLogs: 0, logsRetryAfter: LOGS_RETRY });
const sendHistoryLater = (res) =>
  res.set('Retry-After', '1').status(429).json({ error: 'database_unavailable', message: "The website can't reach its database right now.", retryAfter: 1 });

// How many items of a list sent by a game server are past `max`
const excess = (value, max) => (Array.isArray(value) ? Math.max(0, value.length - max) : 0);

// Looks up a connected experience for the requests of its game servers: { experience, at, running, stored, places }, with
// when that was, how many servers it has running, how many are on its list, and how many places it has. Null when it isn't
// connected.
async function loadConnection(universeId) {
  const found = await SrxExperience.findOne({ universeId }).select('universeId keyHash name connectedBy servers.lastSeen placeVersions.placeId').lean();
  if (!found) return null;
  const { servers = [], placeVersions = [], ...experience } = found;
  return { experience, at: Date.now(), running: records.freshServers({ servers }).length, stored: servers.length, places: placeVersions.length };
}

// The game server API (section 2 of the SRX Web Panel spec), for /api/srx/v1/game. Game servers send their experience's
// connection key with every request. `unconnected` remembers universes that aren't connected, and `connections` what
// loadConnection found of ones that are (caches from access.js). `alerts` sends staff alerts to Discord (see alerts.js).
function createGameRouter(limiters, { unconnected = createCache(10_000), connections = createCache(10_000), alerts = null } = {}) {
  const router = createRouter();
  // Who the places in gates are for. Someone can have a lot of experiences, so it isn't each of those.
  const ofAccount = (req) => req.srx.experience.connectedBy?.robloxId ?? req.srx.universeId;
  const requireObject = (req, res, next) => (isObject(req.body) ? next() : badRequest(res, 'The request body must be a JSON object.'));

  // Who to blame for a game server going over a limit: the experience and whoever connected it
  const gameIncident = ({ experience, jobId }) => ({
    source: 'game-api',
    robloxId: experience.connectedBy?.robloxId,
    robloxUsername: experience.connectedBy?.username,
    universeId: experience.universeId,
    experienceName: experience.name,
    jobId,
  });

  const authIncident = (req, bucket, ipHash, details) => ({
    source: 'game-auth',
    limiter: limiters.gameAuth.name,
    key: bucket,
    route: routeLabel(req),
    ipHash,
    details,
  });

  // Checks the connection key. The right key always gets through. Failures are counted per address and the universe the
  // request claims to be from (the key's, else the X-SRX-Universe header's, else "none"); past the limit, failing
  // requests are cut short with a 429. So bad keys sent in an experience's name can't lock its own servers out, even on
  // an address they share.
  router.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const key = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '')?.[1];
    const keyUniverse = parseConnectionKey(key);
    const headerUniverse = req.get('x-srx-universe')?.trim();
    const claimed = keyUniverse ?? (UNIVERSE_HEADER.test(headerUniverse ?? '') ? headerUniverse : 'none');
    const ipHash = hashIp(req.ip);
    const bucket = `${ipHash}:${claimed}`;
    const fail = (error, message) => {
      const blockedFor = limiters.gameAuth.blockedFor(bucket);
      if (blockedFor) {
        sendRateLimited(res, blockedFor);
        recordIncident(authIncident(req, bucket, ipHash, { reason: 'blocked', universe: claimed }));
        return;
      }
      if (limiters.gameAuth.fail(bucket)) recordIncident(authIncident(req, bucket, ipHash, { reason: error, universe: claimed }));
      res.status(401).json({ error, message });
    };
    const invalidKey = () => fail('invalid_key', 'The connection key is missing or invalid.');

    const universeId = parseId(keyUniverse);
    if (!universeId || (headerUniverse !== undefined && headerUniverse !== keyUniverse)) return invalidKey();
    const notConnected = () => fail('not_connected', 'This experience is not connected to the SRX Web Panel.');
    // Floods of requests for universes that aren't connected don't each reach the database
    if (unconnected.peek(universeId)) return notConnected();
    const lookUp = () => connections.remember(universeId, CONNECTION_TTL, () => loadConnection(universeId));
    const isKeyOf = ({ experience }) => connectionKeyMatches(key, experience.keyHash);
    let connection = await lookUp();
    if (connection && !isKeyOf(connection) && Date.now() - connection.at > KEY_RECHECK) {
      if (connections.peek(universeId)?.value === connection) connections.delete(universeId);
      connection = await lookUp();
    }
    if (!connection) {
      connections.delete(universeId);
      unconnected.set(universeId, true, NOT_CONNECTED_TTL);
      return notConnected();
    }
    if (!isKeyOf(connection)) return invalidKey();

    const jobId = req.get('x-srx-job');
    if (!isJobId(jobId)) return badRequest(res, 'X-SRX-Job is missing or invalid.');
    req.srx = {
      experience: connection.experience,
      connection,
      universeId,
      jobId,
      placeId: parseId(req.get('x-srx-place')),
      version: clip(req.get('x-srx-version') ?? '', 32),
    };
    if (isRateLimited(req, res, limiters.gameUniverse, String(universeId), gameIncident(req.srx))) return;
    const bytes = req.get('transfer-encoding') === undefined ? Math.min(Number(req.get('content-length') ?? 0), BODY_LIMIT) : BODY_LIMIT;
    if (isRateLimited(req, res, limiters.gameBytes, String(ofAccount(req)), gameIncident(req.srx), { cost: bytes })) return;
    // A 429 is what makes game servers wait and then try again: they stop for good after a 401, so they'd have to be
    // restarted once the panel is turned back on, and keep asking every few seconds after a 403
    if (await isTurnedOff(universeId)) {
      res.set('Retry-After', String(TURNED_OFF_RETRY));
      return res.status(429).json({
        error: 'turned_off',
        message: 'The SRX Web Panel is turned off for this experience.',
        retryAfter: TURNED_OFF_RETRY,
      });
    }
    next();
  });

  // The per-server limit for an endpoint
  const limit = (limiter) => (req, res, next) => {
    if (!isRateLimited(req, res, limiter, `${req.srx.universeId}:${req.srx.jobId}`, gameIncident(req.srx))) next();
  };

  // Records an incident for a game server's request going over one of the limits
  const limitIncident = (req, limiter, details) =>
    recordIncident({
      ...gameIncident(req.srx),
      limiter,
      key: String(req.srx.universeId),
      route: routeLabel(req),
      ipHash: hashIp(req.ip),
      details,
    });

  // Answers a request that `gate` had no room for
  const tooManyAtOnce = (req, res, gate) => {
    if (gate.isCrowdedBy(ofAccount(req))) limitIncident(req, BUSY_LIMIT);
    res.set('Retry-After', '5').status(429).json({ error: 'busy', message: 'Too many requests at once. Please try again in a moment.', retryAfter: 5 });
  };
  // Reads the JSON body of a request. The history has its own database, so what goes there has its own gates: heartbeats and
  // web actions go on while that one is slow.
  const readJson = (gates, extra) => jsonBody({ limit: BODY_LIMIT, deadline: BODY_DEADLINE, ...gates, keyOf: ofAccount, refuse: tooManyAtOnce, extra });
  const mainGates = bodyGates();
  const json = readJson(mainGates);
  const staffJson = readJson(mainGates, ({ srx: { connection } }) => connection.places * PLACE_MEMORY);
  const heartbeatJson = readJson(mainGates, ({ srx: { connection } }) => connection.places * PLACE_MEMORY + connection.stored * SERVER_MEMORY);
  const historyJson = readJson(bodyGates());
  const polls = new Gate(300, { each: 100, waiting: 1200, waitingEach: 600 });

  // Takes `rows` from the experience's row allowance and everyone's (srx-game-rows and srx-game-rows-all), if both have
  // them. Returns 0, or how many seconds to wait (after recording an incident).
  const takeRows = (req, rows) => {
    if (!rows) return 0;
    const short = takeAll([[limiters.gameRows, String(req.srx.universeId)], [limiters.gameRowsAll, 'all']], rows);
    if (!short) return 0;
    limitIncident(req, short.limiter.name, { rows });
    return short.retryAfter;
  };

  // For the answer when an experience has as many rows of `kind` as it can store (with an incident)
  const storageFull = (req, kind) => {
    limitIncident(req, STORED_LIMIT, { rows: kind, limit: records.MAX_STORED[kind] });
    return { storageFull: true };
  };

  // What was left out of a staff update, for the answer (with an incident for each limit that left something out)
  const staffLimits = (req, { staff, removed, deferred = 0, full }) => {
    const answer = {};
    const overStaff = excess(staff, MAX_STAFF);
    const overRemoved = excess(removed, MAX_REMOVED);
    if (overStaff + deferred) answer.skippedStaff = overStaff + deferred;
    if (overRemoved) answer.skippedRemoved = overRemoved;
    if (overStaff || overRemoved) limitIncident(req, BATCH_LIMIT, { skippedStaff: overStaff, skippedRemoved: overRemoved });
    if (full) Object.assign(answer, storageFull(req, 'staff'));
    return answer;
  };

  router.post('/heartbeat', limit(limiters.gameHeartbeat), heartbeatJson, requireObject, async (req, res) => {
    const { connection, universeId, jobId } = req.srx;
    const body = req.body;
    const stored = await SrxExperience.findOne({ _id: req.srx.experience._id }).select(HEARTBEAT_FIELDS).lean();
    const experience = { ...req.srx.experience, ...stored };
    const now = new Date();
    const info = isObject(body.server) ? body.server : {};
    const players = [...new Set(list(body.players, 1000).map(parseId).filter(Boolean))].slice(0, 700);
    const closing = bool(info.closing);
    const configHash = clip(body.configHash, MAX_CONFIG_HASH);
    const config = isObject(body.config) ? records.cleanConfig(body.config) : null;
    const uptime = Math.round(Math.min(Math.max(Number(info.uptime) || 0, 0), 1e9));
    const server = {
      jobId,
      placeId: parseId(info.placeId) ?? req.srx.placeId,
      placeVersion: parseInteger(info.placeVersion, 1, 1e9),
      privateServer: bool(info.privateServer),
      playerCount: parseInteger(info.playerCount, 0, 1000) ?? players.length,
      maxPlayers: parseInteger(info.maxPlayers, 0, 1000) ?? 0,
      uptime,
      // Kept from the first heartbeat, as games count their uptime a little slow
      startedAt: experience.servers?.find((known) => known.jobId === jobId)?.startedAt ?? new Date(now.getTime() - uptime * 1000),
      version: clip(info.version, 32) || req.srx.version,
      players: players.slice(0, Math.floor(MAX_PLAYER_IDS / ((experience.servers?.length ?? 0) + 1))),
      configHash,
      lastSeen: now,
    };
    const otherServers = records.freshServers(experience, now.getTime()).filter((other) => other.jobId !== jobId);
    const places = records.placeVersions(experience, server);
    // New settings replace the stored ones, but ones seen lately don't while other servers run the stored ones
    const configWanted = records.configWanted(experience, places, server, otherServers);
    const storedHash = configWanted && config ? configHash : experience.configHash;
    const outdated = configHash !== storedHash && records.isOutdated(places, server);

    const set = { lastHeartbeatAt: now };
    if (server.version) set.version = server.version;
    if (places.length && places !== experience.placeVersions) set.placeVersions = places;
    if (configWanted && config) {
      Object.assign(set, {
        config,
        configHash,
        // The same settings, stored again for what an older copy of this website left out, don't change anyone's rank
        configUpdatedAt: (configHash === experience.configHash && experience.configUpdatedAt) || now,
        configHashes: records.rememberConfigHash(experience, configHash, now),
        ...records.configIndex(config),
      });
    }
    // This server's entry is replaced (or removed when it's closing). Servers that stopped checking in are dropped once
    // they've been gone for so long that the insights wouldn't count that time any more.
    const cutoff = new Date(now.getTime() - insights.MAX_GAP);
    const others = {
      $filter: {
        input: { $ifNull: ['$servers', []] },
        as: 'server',
        cond: { $and: [{ $ne: ['$$server.jobId', { $literal: jobId }] }, { $gte: ['$$server.lastSeen', { $literal: cutoff }] }] },
      },
    };
    const servers = closing ? others : { $concatArrays: [others, { $literal: [server] }] };
    await SrxExperience.collection.updateOne({ _id: experience._id }, [
      { $set: { servers: { $slice: [servers, -MAX_SERVERS] }, ...literal(set) } },
    ]);

    // Staff come with every heartbeat, so when the row allowances are used up they're saved with a later one. Players
    // who are no longer staff are still taken off.
    const staff = records.cleanStaffList(body.staff, MAX_STAFF);
    const upserts = staff.filter(records.isStaffEntry).length;
    const deferred = upserts && takeRows(req, upserts) ? upserts : 0;
    const { full } = await records.saveStaff(universeId, deferred ? staff.filter((entry) => !records.isStaffEntry(entry)) : staff, [], now, { outdated });
    insights.recordHeartbeat(experience, server, {
      others: otherServers,
      staff: staff.filter((entry) => entry.isStaff).map((entry) => entry.userId),
      closing,
      now,
    });

    connection.running = otherServers.length + (closing ? 0 : 1);
    connection.stored = (experience.servers?.length ?? 0) + 1;
    connection.places = places.length;
    res.json({
      ok: true,
      experience: { universeId, name: experience.name ?? '' },
      configNeeded: configWanted && !config,
      pendingActions: await SrxAction.countDocuments(records.claimableFilter(universeId, now, req.srx.version)),
      heartbeatAfter: heartbeatAfter(connection.running),
      pollAfter: pollAfter(connection.running),
      web: { url: `${getBaseUrl() || `${req.protocol}://${req.get('host')}`}/srx` },
      // Game servers only send logs to panels that say they take them: older copies answer /logs with errors or 429s
      logs: true,
      // The same for notes, help tickets and staff alerts, which also need a Discord channel to go to
      notes: true,
      tickets: true,
      alerts: Boolean(alerts?.isConnected(experience)),
      ...staffLimits(req, { staff: body.staff, deferred, full }),
    });
  });

  router.post('/staff', limit(limiters.gameWrite), staffJson, requireObject, async (req, res) => {
    const { experience, universeId, jobId, placeId } = req.srx;
    const staff = records.cleanStaffList(req.body.staff, MAX_STAFF);
    const removed = [...new Set(list(req.body.removed, MAX_REMOVED).map(parseId).filter(Boolean))];
    const retryAfter = takeRows(req, staff.filter(records.isStaffEntry).length);
    if (retryAfter) return sendRateLimited(res, retryAfter);
    const stored = await SrxExperience.findOne({ _id: experience._id }, { configHash: 1, placeVersions: 1, servers: { $elemMatch: { jobId } } }).lean();
    // A server that hasn't checked in (lately) could be an outdated one: its next heartbeat has all of its staff
    const server = stored?.servers?.[0] ?? { placeId, startedAt: new Date(0) };
    const outdated = server.configHash !== stored?.configHash && records.isOutdated(stored?.placeVersions ?? [], server);
    const { full } = await records.saveStaff(universeId, staff, removed, new Date(), { outdated });
    res.json({ ok: true, ...staffLimits(req, { staff: req.body.staff, removed: req.body.removed, full }) });
  });

  router.post('/infractions', limit(limiters.gameWrite), historyJson, requireObject, async (req, res) => {
    const { universeId } = req.srx;
    const { events } = req.body;
    if (!Array.isArray(events)) return badRequest(res, 'events must be a list.');
    if (events.length > MAX_EVENTS) return badRequest(res, `At most ${MAX_EVENTS} events can be sent at once.`);
    if (events.some((event) => Array.isArray(event?.infractions) && event.infractions.length > MAX_SYNCED)) {
      return badRequest(res, `At most ${MAX_SYNCED} infractions can be synced at once.`);
    }
    if (!isArchiveConnected()) return sendHistoryLater(res);

    // Whole events are taken, in order, while their rows fit
    const now = new Date();
    const eventRows = events.map((event) => infractionWrites(universeId, event, now));
    let processed = 0;
    let rows = 0;
    while (processed < eventRows.length && rows + eventRows[processed].length <= MAX_INFRACTION_ROWS) {
      rows += eventRows[processed].length;
      processed += 1;
    }
    // Over the row allowances, the game sends the batch again later
    const retryAfter = takeRows(req, rows);
    if (retryAfter) return sendRateLimited(res, retryAfter);
    const written = await unlessDown(records.writeInfractions(universeId, eventRows.slice(0, processed).flat()), null);
    if (!written) return sendHistoryLater(res);

    const answer = { ok: true };
    if (processed < events.length) {
      const skippedItems = eventRows.slice(processed).reduce((total, writes) => total + writes.length, 0);
      Object.assign(answer, { processedEvents: processed, skippedEvents: events.length - processed, skippedItems });
      limitIncident(req, BATCH_LIMIT, { processedEvents: processed, skippedEvents: events.length - processed, skippedItems });
    }
    if (written.full) Object.assign(answer, storageFull(req, 'infractions'));
    res.json(answer);
  });

  // Notes staff wrote or deleted in the game, or that it made (and deleted) for the website. An event is one row at most.
  router.post('/notes', limit(limiters.gameWrite), historyJson, requireObject, async (req, res) => {
    const { universeId } = req.srx;
    const { events } = req.body;
    if (!Array.isArray(events)) return badRequest(res, 'events must be a list.');
    if (events.length > MAX_EVENTS) return badRequest(res, `At most ${MAX_EVENTS} events can be sent at once.`);
    if (!isArchiveConnected()) return sendHistoryLater(res);

    const now = new Date();
    const writes = events.flatMap((event) => notes.eventWrites(universeId, event, now));
    const retryAfter = takeRows(req, writes.length);
    if (retryAfter) return sendRateLimited(res, retryAfter);
    const written = await unlessDown(notes.saveEvents(universeId, events, writes), null);
    if (!written) return sendHistoryLater(res);
    res.json({ ok: true, ...(written.full ? storageFull(req, 'notes') : {}) });
  });

  // Help tickets that were sent, answered or closed in the game, each as a whole. They're merged with what's stored of them
  // (see helpTickets.js).
  router.post('/tickets', limit(limiters.gameWrite), historyJson, requireObject, async (req, res) => {
    const { universeId } = req.srx;
    const { tickets: sent } = req.body;
    if (!Array.isArray(sent)) return badRequest(res, 'tickets must be a list.');
    if (sent.length > MAX_TICKETS) return badRequest(res, `At most ${MAX_TICKETS} tickets can be sent at once.`);
    if (!isArchiveConnected()) return sendHistoryLater(res);

    const now = new Date();
    const tickets = sent.map((ticket) => helpTickets.cleanTicket(ticket, now)).filter(Boolean);
    // Each answer can take a write of its own
    const retryAfter = takeRows(req, tickets.reduce((rows, ticket) => rows + 1 + ticket.answers.length, 0));
    if (retryAfter) return sendRateLimited(res, retryAfter);
    const saved = await unlessDown(helpTickets.saveTickets(universeId, tickets, now), null);
    if (!saved) return sendHistoryLater(res);
    res.json({ ok: true, ...(saved.full ? storageFull(req, 'tickets') : {}) });
  });

  // What staff should look at right away, for the Discord channel connected to the experience. All of its servers send to
  // the same one, so they share a limit.
  const limitAlerts = (req, res, next) => {
    if (!isRateLimited(req, res, limiters.gameAlerts, String(req.srx.universeId), gameIncident(req.srx))) next();
  };
  router.post('/alerts', limit(limiters.gameWrite), limitAlerts, json, requireObject, async (req, res) => {
    const { alerts: sent } = req.body;
    if (!Array.isArray(sent)) return badRequest(res, 'alerts must be a list.');
    if (sent.length > MAX_ALERTS) return badRequest(res, `At most ${MAX_ALERTS} alerts can be sent at once.`);
    const experience = alerts && sent.length ? await SrxExperience.findOne({ _id: req.srx.experience._id }).select(ALERT_FIELDS).lean() : null;
    res.json({ ok: true, sent: experience ? await alerts.deliver(experience, sent) : 0 });
  });

  // Claims actions for this server. They have to be acknowledged within the lease, or other servers can claim them.
  router.get('/actions', limit(limiters.gamePoll), takePlace(polls, ofAccount, tooManyAtOnce), async (req, res) => {
    const { connection, universeId, jobId } = req.srx;
    const now = new Date();
    const requested = parseInteger(req.query.limit, -1e9, 1e9);
    const count = requested === null ? 10 : Math.min(25, Math.max(1, requested));
    const actions = await records.claimActions(universeId, jobId, count, now, req.srx.version);
    res.json({ actions: actions.map(records.gameAction), pollAfter: pollAfter(connection.running) });
  });

  router.post('/actions/:id/ack', limit(limiters.gameWrite), json, requireObject, async (req, res) => {
    const { universeId, jobId } = req.srx;
    const notClaimed = () => res.status(409).json({ error: 'not_claimed', message: 'This server does not hold the lease on this action.' });
    if (!ACTION_ID.test(req.params.id)) return notClaimed();
    const claimed = await SrxAction.findOne({ _id: req.params.id, universeId, status: 'claimed', claimedBy: jobId }).lean();
    if (!claimed) return notClaimed();

    const ok = req.body.ok === true;
    const lookup = claimed.type === 'lookup' ? cleanLookupResult(req.body.result) : null;
    const now = new Date();
    const outcome = { ok, error: ok ? null : clip(req.body.error, 500) || 'failed', result: lookup ? lookup.result : cleanResult(req.body.result) };
    // What a note or a help ticket says about it is in the history. While that can't be reached, the game says it again later.
    const isLater = records.HISTORY_ACTIONS.includes(claimed.type) && !isArchiveConnected();
    const action = isLater ? undefined : await unlessDown(records.finishAction(claimed, outcome, now), undefined);
    if (action === undefined) return sendHistoryLater(res);
    if (!action) return notClaimed();
    // A lookup's infractions and notes count against the row allowances too, but the acknowledgement goes through either way
    if (ok && lookup && action.targetId) {
      for (const [kind, save] of [['infractions', records.saveInfractions], ['notes', notes.saveNotes]]) {
        const rows = lookup[kind];
        if (takeRows(req, rows.length)) continue;
        const { full } = await unlessDown(save(universeId, action.targetId, rows, now), {});
        if (full) storageFull(req, kind);
      }
    }
    res.json({ ok: true });
  });

  // Players spamming SRX's remotes, caught by its rate limiter in-game
  router.post('/incidents', limit(limiters.gameWrite), json, requireObject, (req, res) => {
    const { experience, universeId, jobId } = req.srx;
    const { incidents } = req.body;
    if (!Array.isArray(incidents)) return badRequest(res, 'incidents must be a list.');
    if (incidents.length > MAX_INCIDENTS) return badRequest(res, `At most ${MAX_INCIDENTS} incidents can be sent at once.`);

    const now = Date.now();
    for (const incident of incidents) {
      const userId = parseId(incident?.userId);
      if (!userId) continue;
      const remote = clip(incident.remote, 64) || 'unknown';
      const action = clip(incident.action, 64) || 'unknown';
      const kicked = bool(incident.kicked);
      const lastAt = reportedTime(incident.lastAt, now);
      const firstAt = reportedTime(incident.firstAt, now, lastAt);
      recordIncident({
        source: 'game-remote',
        limiter: 'game-remote',
        key: `${universeId}:${userId}:${remote}:${action}`,
        route: `${remote}:${action}`,
        robloxId: userId,
        robloxUsername: clip(incident.username, 20) || null,
        universeId,
        experienceName: experience.name ?? null,
        jobId,
        hits: parseInteger(incident.count, 1, 1e6) ?? 1,
        at: lastAt,
        firstAt: firstAt > lastAt ? lastAt : firstAt,
        details: { remote, action, windowSeconds: parseInteger(incident.windowSeconds, 0, DAY_SECONDS), kicked },
        raise: { kicked },
      });
      insights.recordSpam(universeId, jobId, lastAt);
    }
    res.json({ ok: true });
  });

  // What SRX logs in the game: its own messages, moderation, help tickets, joins and leaves, and chat. Entries are taken
  // in order while the log row allowances have room for them (invalid ones cost nothing). Past them, the answer says how
  // many were handled and when to send the rest: a 429 would hold up all of the server's requests, web actions included.
  router.post('/logs', limit(limiters.gameWrite), historyJson, requireObject, async (req, res) => {
    const { universeId, jobId, placeId } = req.srx;
    const { logs: sent } = req.body;
    if (!Array.isArray(sent)) return badRequest(res, 'logs must be a list.');
    if (sent.length > MAX_LOGS) return badRequest(res, `At most ${MAX_LOGS} log entries can be sent at once.`);
    if (!isArchiveConnected()) return sendLogsLater(res);

    const now = Date.now();
    const entries = sent.map((entry) => logs.cleanLogEntry(entry, now));
    const buckets = [[limiters.gameLogRows, String(universeId)], [limiters.gameLogRowsAll, 'all']];
    const rooms = buckets.map(([limiter, key]) => ({ limiter, room: limiter.available(key, now) }));
    const tightest = rooms.reduce((least, item) => (item.room < least.room ? item : least));
    let processed = 0;
    let rows = 0;
    while (processed < entries.length && (!entries[processed] || rows < tightest.room)) {
      if (entries[processed]) rows += 1;
      processed += 1;
    }
    if (rows) takeAll(buckets, rows, now);
    const saving = entries.slice(0, processed).filter(Boolean);
    const saved = await unlessDown(logs.saveLogs(universeId, saving, { jobId, placeId }, new Date(now)), null);
    if (!saved) return sendLogsLater(res);

    const answer = { ok: true, ...saved, invalid: processed - saving.length };
    if (processed < entries.length) {
      const waiting = entries.slice(processed).filter(Boolean).length;
      answer.processedLogs = processed;
      answer.logsRetryAfter = Math.max(...buckets.map(([limiter, key]) => limiter.waitFor(key, waiting, now)));
      limitIncident(req, tightest.limiter.name, { logs: sent.length, processedLogs: processed });
    }
    res.json(answer);
  });

  router.use((req, res) => res.status(404).json({ error: 'not_found', message: 'There is no such endpoint.' }));

  router.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return badRequest(res, 'The request body is not valid JSON.');
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'too_large', message: `The request body is too big. It can be up to ${BODY_LIMIT / 1024}kb.` });
    }
    if (err.status && err.status < 500) return res.status(err.status).json({ error: 'bad_request', message: err.message });
    console.error('SRX game API error:', err);
    res.status(500).json({ error: 'server_error', message: 'Something went wrong. Please try again later.' });
  });

  return router;
}

// The writes for one infraction event: one for a create or delete, one per infraction for a sync
function infractionWrites(universeId, event, now) {
  const targetId = parseId(event?.targetId);
  if (!targetId) return [];
  if (event.op === 'create') {
    const item = records.cleanInfraction(event.infraction);
    return item ? [records.infractionUpsert(universeId, targetId, item, now)] : [];
  }
  if (event.op === 'sync') {
    return list(event.infractions, MAX_SYNCED)
      .map((infraction) => records.cleanInfraction(infraction))
      .filter(Boolean)
      .map((item) => records.infractionUpsert(universeId, targetId, item, now));
  }
  if (event.op === 'delete' && isInfractionId(event.infractionId)) {
    return [
      {
        updateOne: {
          filter: { universeId, infractionId: event.infractionId, deletedAt: null },
          update: { $set: { deletedAt: now, deletedBy: parseId(event.staffId) } },
        },
      },
    ];
  }
  return [];
}

// A time a game reported (Unix seconds), kept within the last day so it can't push the incident's expiry around
function reportedTime(value, now, fallback = new Date(now)) {
  const seconds = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(seconds)) return fallback;
  const time = seconds * 1000;
  return time >= now - DAY_SECONDS * 1000 && time <= now ? new Date(time) : fallback;
}

// What a game server sent back with an acknowledgement, kept small: text cut to 500 characters, 3 levels, 30 items in each, and
// about MAX_RESULT characters altogether (`room` has what's left of them)
function cleanResult(value, depth = 0, room = { left: MAX_RESULT }) {
  // Everything counts for a bit, or there could be any number of empty texts
  room.left -= 8;
  if (room.left <= 0) return null;
  if (typeof value === 'string') {
    const text = clip(value, Math.min(500, room.left), { multiline: true });
    room.left -= text.length;
    return text;
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value == null) return value ?? null;
  if (depth >= 3) return null;
  if (Array.isArray(value)) return value.slice(0, 30).map((item) => cleanResult(item, depth + 1, room));
  if (!isObject(value)) return null;
  const fields = Object.entries(value).filter(([key]) => /^[A-Za-z0-9_]{1,40}$/.test(key));
  return Object.fromEntries(
    fields.slice(0, 30).map(([key, item]) => {
      room.left -= key.length;
      return [key, cleanResult(item, depth + 1, room)];
    })
  );
}

// The result of a lookup: the player's ban (kept with the action), and their infractions and notes (saved with the others)
function cleanLookupResult(value) {
  const result = isObject(value) ? value : {};
  const ban = isObject(result.ban) ? result.ban : null;
  const start = ban && typeof ban.startTime === 'string' ? new Date(ban.startTime) : null;
  const durationSeconds = Number(ban?.durationSeconds);
  const infractions = list(result.infractions, MAX_SYNCED)
    .map((infraction) => records.cleanInfraction(infraction, { maxText: 500 }))
    .filter(Boolean);
  return {
    result: {
      banned: bool(result.banned),
      ban: ban && {
        startTime: start && !Number.isNaN(start.getTime()) ? start.toISOString() : null,
        durationSeconds: Number.isFinite(durationSeconds) ? Math.round(durationSeconds) : null,
        displayReason: clip(ban.displayReason, 500, { multiline: true }),
        privateReason: clip(ban.privateReason, 500, { multiline: true }),
      },
      infractionCount: infractions.length,
    },
    infractions,
    // Not counted in the result: everyone with the panel sees that, but not everyone may know about notes
    notes: list(result.notes, MAX_LOOKUP_NOTES).map(notes.cleanNote).filter(Boolean),
  };
}

module.exports = createGameRouter;
