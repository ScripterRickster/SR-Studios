const express = require('express');
const SrxExperience = require('../../models/SrxExperience');
const SrxAction = require('../../models/SrxAction');
const SrxInfraction = require('../../models/SrxInfraction');
const { getBaseUrl } = require('../../utils/verification');
const { createCache } = require('./access');
const { parseConnectionKey, connectionKeyMatches, hashIp } = require('./crypto');
const { isRateLimited, sendRateLimited, recordIncident, routeLabel } = require('./rateLimit');
const { isObject, list, bool, parseId, parseInteger, clip, isInfractionId } = require('./validate');
const records = require('./records');

const BODY_LIMIT = '256kb';
const MAX_SERVERS = 2000;
const MAX_EVENTS = 50;
const MAX_SYNCED = 200;
const MAX_INCIDENTS = 25;
const JOB_ID = /^[\x21-\x7e]{1,64}$/;
const ACTION_ID = /^[a-f0-9]{24}$/i;
const UNIVERSE_HEADER = /^\d{1,20}$/;
const DAY_SECONDS = 24 * 60 * 60;
// How long a universe that isn't connected is remembered as such
const NOT_CONNECTED_TTL = 60 * 1000;

// Game servers check in less often as an experience grows, to stay under the srx-game-universe limit
const heartbeatAfter = (servers) => (servers > 300 ? 120 : 60);
const pollAfter = (servers) => Math.min(120, Math.max(10, Math.ceil(servers / 10)));

// Values for an update pipeline, where text starting with "$" would otherwise be read as a field name
const literal = (values) => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { $literal: value }]));

const badRequest = (res, message) => res.status(400).json({ error: 'bad_request', message });

// The game server API (section 2 of the SRX Web Panel spec), for /api/srx/v1/game. Game servers send their experience's
// connection key with every request. `unconnected` remembers universes that aren't connected (a cache from access.js).
function createGameRouter(limiters, { unconnected = createCache(10_000) } = {}) {
  const router = express.Router();
  const json = express.json({ limit: BODY_LIMIT });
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

  // Checks the connection key. Failures are counted per address and the universe the request claims to be from (the
  // key's, else the X-SRX-Universe header's, else "none"), so on an address that many game servers share, a
  // misconfigured experience can only get itself blocked.
  router.use(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const key = /^Bearer\s+(\S+)$/i.exec(req.get('authorization') ?? '')?.[1];
    const keyUniverse = parseConnectionKey(key);
    const headerUniverse = req.get('x-srx-universe')?.trim();
    const claimed = keyUniverse ?? (UNIVERSE_HEADER.test(headerUniverse ?? '') ? headerUniverse : 'none');
    const ipHash = hashIp(req.ip);
    const bucket = `${ipHash}:${claimed}`;
    const blockedFor = limiters.gameAuth.blockedFor(bucket);
    if (blockedFor) {
      sendRateLimited(res, blockedFor);
      recordIncident(authIncident(req, bucket, ipHash, { reason: 'blocked', universe: claimed }));
      return;
    }
    const fail = (error, message) => {
      if (limiters.gameAuth.fail(bucket)) recordIncident(authIncident(req, bucket, ipHash, { reason: error, universe: claimed }));
      res.status(401).json({ error, message });
    };

    const universeId = parseId(keyUniverse);
    if (!universeId || (headerUniverse !== undefined && headerUniverse !== keyUniverse)) {
      return fail('invalid_key', 'The connection key is missing or invalid.');
    }
    const notConnected = () => fail('not_connected', 'This experience is not connected to the SRX Web Panel.');
    // Floods of requests for universes that aren't connected don't each reach the database
    if (unconnected.peek(universeId)) return notConnected();
    const experience = await SrxExperience.findOne({ universeId }).select('-servers.players').lean();
    if (!experience) {
      unconnected.set(universeId, true, NOT_CONNECTED_TTL);
      return notConnected();
    }
    if (!connectionKeyMatches(key, experience.keyHash)) return fail('invalid_key', 'The connection key is missing or invalid.');

    const jobId = req.get('x-srx-job');
    if (typeof jobId !== 'string' || !JOB_ID.test(jobId)) return badRequest(res, 'X-SRX-Job is missing or invalid.');
    req.srx = {
      experience,
      universeId,
      jobId,
      placeId: parseId(req.get('x-srx-place')),
      version: clip(req.get('x-srx-version') ?? '', 32),
    };
    if (isRateLimited(req, res, limiters.gameUniverse, String(universeId), gameIncident(req.srx))) return;
    next();
  });

  // The per-server limit for an endpoint
  const limit = (limiter) => (req, res, next) => {
    if (!isRateLimited(req, res, limiter, `${req.srx.universeId}:${req.srx.jobId}`, gameIncident(req.srx))) next();
  };

  router.post('/heartbeat', limit(limiters.gameHeartbeat), json, requireObject, async (req, res) => {
    const { experience, universeId, jobId } = req.srx;
    const body = req.body;
    const now = new Date();
    const info = isObject(body.server) ? body.server : {};
    const players = [...new Set(list(body.players, 1000).map(parseId).filter(Boolean))].slice(0, 700);
    const closing = bool(info.closing);
    const server = {
      jobId,
      placeId: parseId(info.placeId) ?? req.srx.placeId,
      privateServer: bool(info.privateServer),
      playerCount: parseInteger(info.playerCount, 0, 1000) ?? players.length,
      maxPlayers: parseInteger(info.maxPlayers, 0, 1000) ?? 0,
      uptime: Math.round(Math.min(Math.max(Number(info.uptime) || 0, 0), 1e9)),
      version: clip(info.version, 32) || req.srx.version,
      panelVersion: clip(info.panelVersion, 8),
      players,
      lastSeen: now,
    };
    const configHash = clip(body.configHash, 128);
    const config = isObject(body.config) ? records.cleanConfig(body.config) : null;

    const set = { lastHeartbeatAt: now };
    if (server.version) set.version = server.version;
    if (config) {
      Object.assign(set, { config, configHash, ...records.configIndex(config) });
      if (!experience.config || experience.configHash !== configHash) set.configUpdatedAt = now;
    }
    // This server's entry is replaced (or removed when it's closing), and servers that stopped checking in are dropped
    const cutoff = new Date(now.getTime() - records.SERVER_TIMEOUT);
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
    await records.saveStaff(universeId, records.cleanStaffList(body.staff), [], now);

    const hasConfig = Boolean(config || experience.config);
    const storedHash = config ? configHash : experience.configHash;
    const activeServers =
      records.freshServers(experience, now.getTime()).filter((other) => other.jobId !== jobId).length + (closing ? 0 : 1);
    res.json({
      ok: true,
      experience: { universeId, name: experience.name ?? '' },
      configNeeded: !hasConfig || storedHash !== configHash,
      pendingActions: await SrxAction.countDocuments(records.claimableFilter(universeId, now)),
      heartbeatAfter: heartbeatAfter(activeServers),
      pollAfter: pollAfter(activeServers),
      web: { url: `${getBaseUrl() || `${req.protocol}://${req.get('host')}`}/srx` },
    });
  });

  router.post('/staff', limit(limiters.gameWrite), json, requireObject, async (req, res) => {
    const removed = [...new Set(list(req.body.removed, 1000).map(parseId).filter(Boolean))];
    await records.saveStaff(req.srx.universeId, records.cleanStaffList(req.body.staff), removed, new Date());
    res.json({ ok: true });
  });

  router.post('/infractions', limit(limiters.gameWrite), json, requireObject, async (req, res) => {
    const { universeId } = req.srx;
    const { events } = req.body;
    if (!Array.isArray(events)) return badRequest(res, 'events must be a list.');
    if (events.length > MAX_EVENTS) return badRequest(res, `At most ${MAX_EVENTS} events can be sent at once.`);
    if (events.some((event) => Array.isArray(event?.infractions) && event.infractions.length > MAX_SYNCED)) {
      return badRequest(res, `At most ${MAX_SYNCED} infractions can be synced at once.`);
    }

    const now = new Date();
    const ops = [];
    for (const event of events) {
      const targetId = parseId(event?.targetId);
      if (!targetId) continue;
      if (event.op === 'create') {
        const item = records.cleanInfraction(event.infraction);
        if (item) ops.push(records.infractionUpsert(universeId, targetId, item, now));
      } else if (event.op === 'sync') {
        for (const item of list(event.infractions, MAX_SYNCED).map((infraction) => records.cleanInfraction(infraction))) {
          if (item) ops.push(records.infractionUpsert(universeId, targetId, item, now));
        }
      } else if (event.op === 'delete' && isInfractionId(event.infractionId)) {
        ops.push({
          updateOne: {
            filter: { universeId, infractionId: event.infractionId, deletedAt: null },
            update: { $set: { deletedAt: now, deletedBy: parseId(event.staffId) } },
          },
        });
      }
    }
    if (ops.length) await SrxInfraction.bulkWrite(ops, { ordered: false }).catch(records.ignoreDuplicates);
    res.json({ ok: true });
  });

  // Claims actions for this server. They have to be acknowledged within the lease, or other servers can claim them.
  router.get('/actions', limit(limiters.gamePoll), async (req, res) => {
    const { experience, universeId, jobId } = req.srx;
    const now = new Date();
    const requested = parseInteger(req.query.limit, -1e9, 1e9);
    const count = requested === null ? 10 : Math.min(25, Math.max(1, requested));
    const actions = await records.claimActions(universeId, jobId, count, now);
    res.json({ actions: actions.map(records.gameAction), pollAfter: pollAfter(records.freshServers(experience, now.getTime()).length) });
  });

  router.post('/actions/:id/ack', limit(limiters.gameWrite), json, requireObject, async (req, res) => {
    const { universeId, jobId } = req.srx;
    const notClaimed = () => res.status(409).json({ error: 'not_claimed', message: 'This server does not hold the lease on this action.' });
    if (!ACTION_ID.test(req.params.id)) return notClaimed();
    const claimed = { _id: req.params.id, universeId, status: 'claimed', claimedBy: jobId };
    const current = await SrxAction.findOne(claimed, { type: 1, targetId: 1 }).lean();
    if (!current) return notClaimed();

    const ok = req.body.ok === true;
    const lookup = current.type === 'lookup' ? cleanLookupResult(req.body.result) : null;
    const now = new Date();
    const action = await records.finishAction(
      claimed,
      { ok, error: ok ? null : clip(req.body.error, 500) || 'failed', result: lookup ? lookup.result : cleanResult(req.body.result) },
      now
    );
    if (!action) return notClaimed();
    if (ok && lookup && action.targetId) await records.saveInfractions(universeId, action.targetId, lookup.infractions, now);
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
    }
    res.json({ ok: true });
  });

  router.use((req, res) => res.status(404).json({ error: 'not_found', message: 'There is no such endpoint.' }));

  router.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') return badRequest(res, 'The request body is not valid JSON.');
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: 'too_large', message: `The request body is too big. It can be up to ${BODY_LIMIT}.` });
    }
    if (err.status && err.status < 500) return res.status(err.status).json({ error: 'bad_request', message: err.message });
    console.error('SRX game API error:', err);
    res.status(500).json({ error: 'server_error', message: 'Something went wrong. Please try again later.' });
  });

  return router;
}

// A time a game reported (Unix seconds), kept within the last day so it can't push the incident's expiry around
function reportedTime(value, now, fallback = new Date(now)) {
  const seconds = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(seconds)) return fallback;
  const time = seconds * 1000;
  return time >= now - DAY_SECONDS * 1000 && time <= now ? new Date(time) : fallback;
}

// What a game server sent back with an acknowledgement, kept small: text cut to 500 characters, 3 levels, 30 items
function cleanResult(value, depth = 0) {
  if (typeof value === 'string') return clip(value, 500, { multiline: true });
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value == null) return value ?? null;
  if (depth >= 3) return null;
  if (Array.isArray(value)) return value.slice(0, 30).map((item) => cleanResult(item, depth + 1));
  if (!isObject(value)) return null;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => /^[A-Za-z0-9_]{1,40}$/.test(key))
      .slice(0, 30)
      .map(([key, item]) => [key, cleanResult(item, depth + 1)])
  );
}

// The result of a lookup: the player's ban (kept with the action) and their infractions (saved with the others)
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
  };
}

module.exports = createGameRouter;
