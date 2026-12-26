const express = require('express');

// About how much memory (in bytes) a request takes by itself, and how many times its size a JSON body can take once it's
// read: that many when it's full of tiny objects
const REQUEST_MEMORY = 20_000;
const READ_BODY = 20;
// A request that waits to be read takes up this much of a gate for bodies at least
const MIN_BODY = 16_000;
// How long a connection can go without anything sent or read on it before it's closed
const IDLE_TIMEOUT = 90 * 1000;

// How much there is of something, altogether and by key
class Tally {
  constructor() {
    this.total = 0;
    this.byKey = new Map();
  }

  of(key) {
    return this.byKey.get(key) ?? 0;
  }

  add(key, amount) {
    this.total += amount;
    const sum = this.of(key) + amount;
    if (sum) this.byKey.set(key, sum);
    else this.byKey.delete(key);
  }

  // The key there's the most of, or `key` when it's one of them
  most(key) {
    let most = key;
    for (const [other, amount] of this.byKey) if (amount > this.of(most)) most = other;
    return most;
  }
}

// Only lets so much through at once, so a burst of requests can't use up the website's memory: a small server has little of
// it, and the Discord bot shares it. The rest waits its turn. Whoever takes up the least goes first, so someone who sends a
// lot only holds up themselves.
class Gate {
  // `size` is how much fits at once, and `each` how much of that one key (a user or an account's experiences) can take up. Up
  // to `waiting` can wait for a place (`waitingEach` of one key), for `maxWait` ms. Past those, the gate stays closed.
  constructor(size, { each = size, waiting = size, waitingEach = waiting, maxWait = 15_000 } = {}) {
    Object.assign(this, { size, each, waiting, waitingEach, maxWait });
    // What waits, by key, in the order it came. The keys are in the order they last got a place.
    this.queues = new Map();
    this.inside = new Tally();
    this.outside = new Tally();
  }

  // Waits until there's room for `cost`. Resolves with a function that gives it back, or null when the gate stayed closed.
  enter(key, cost = 1) {
    return new Promise((resolve) => {
      const entry = { key, cost: Math.min(cost, this.each), resolve, timer: null, waits: true };
      if (!this.queues.has(key)) this.queues.set(key, []);
      this.queues.get(key).push(entry);
      this.outside.add(key, entry.cost);
      this.advance();
      if (!entry.waits) return;
      entry.timer = setTimeout(() => this.giveUp(entry), this.maxWait).unref();
      if (this.outside.of(key) > this.waitingEach) this.giveUp(entry);
      // Whoever has the most waiting makes room
      while (this.outside.total > this.waiting) this.giveUp(this.queues.get(this.outside.most(key)).at(-1));
    });
  }

  // Whether a key takes up most of what it can by itself, inside and in the queue
  isCrowdedBy(key) {
    return this.inside.of(key) + this.outside.of(key) > (this.each + this.waitingEach) / 2;
  }

  // Lets in as many as there's room for
  advance() {
    for (;;) {
      let next = null;
      for (const [entry] of this.queues.values()) {
        const taken = this.inside.of(entry.key);
        if (taken + entry.cost <= this.each && (!next || taken < this.inside.of(next.key))) next = entry;
      }
      // Smaller ones don't go ahead of a big one, as it could wait forever then
      if (!next || this.inside.total + next.cost > this.size) return;
      this.stopWaiting(next);
      const others = this.queues.get(next.key);
      if (others) {
        this.queues.delete(next.key);
        this.queues.set(next.key, others);
      }
      this.admit(next);
    }
  }

  admit({ key, cost, resolve }) {
    this.inside.add(key, cost);
    let left = false;
    resolve(() => {
      if (left) return;
      left = true;
      this.inside.add(key, -cost);
      this.advance();
    });
  }

  giveUp(entry) {
    this.stopWaiting(entry);
    entry.resolve(null);
    // It may have been a big one that others were waiting behind
    this.advance();
  }

  stopWaiting(entry) {
    clearTimeout(entry.timer);
    entry.waits = false;
    const queue = this.queues.get(entry.key);
    queue.splice(queue.indexOf(entry), 1);
    if (!queue.length) this.queues.delete(entry.key);
    this.outside.add(entry.key, -entry.cost);
  }
}

// ---------- requests ----------

// How many handlers are working on each request, and what to do once it's over, by its response
const requests = new WeakMap();

function requestOf(res) {
  let request = requests.get(res);
  if (!request) {
    request = { working: 0, callbacks: [] };
    requests.set(res, request);
    res.once('close', () => settle(res));
  }
  return request;
}

function settle(res) {
  const { working, callbacks } = requests.get(res);
  if (res.closed && !working) for (const callback of callbacks.splice(0)) callback();
}

// Does `callback` once a request is over: it was answered or hung up on, and nothing works on it any more. Only for the
// handlers of a router from createRouter.
function whenOver(res, callback) {
  requestOf(res).callbacks.push(callback);
  settle(res);
}

// A handler that's working on the request until its promise settles. Requests that were hung up on before it don't get to it.
const tracked = (handler) => async (req, res, next) => {
  if (res.closed) return;
  const request = requestOf(res);
  request.working += 1;
  try {
    await handler(req, res, next);
  } finally {
    request.working -= 1;
    settle(res);
  }
};

// An Express router that knows what's working on each request, for whenOver, and closes connections nothing happens on
function createRouter() {
  const router = express.Router();
  for (const method of ['use', 'get', 'post', 'put', 'delete']) {
    const add = router[method].bind(router);
    router[method] = (...args) => add(...args.flat(Infinity).map((arg) => (typeof arg === 'function' && arg.length < 4 ? tracked(arg) : arg)));
  }
  // Requests sent on one connection without waiting for the answers take turns: Node only says that they were hung up on
  // for the one whose turn it is
  router.use((req, res, next) => {
    res.setTimeout(IDLE_TIMEOUT);
    if (res.socket) next();
    else res.once('socket', () => next());
  });
  return router;
}

// Middleware that has requests wait for a place in `gate`, which they keep until they're over. When it stays closed for one,
// `refuse(req, res, gate)` answers it.
function takePlace(gate, keyOf, refuse) {
  return async (req, res, next) => {
    const leave = await gate.enter(keyOf(req, res));
    if (!leave) return refuse(req, res, gate);
    whenOver(res, leave);
    next();
  };
}

// Middleware that reads a JSON body of up to `limit` bytes into req.body, with its size in req.bodySize. It's only read once
// `arriving` has room for it, and then has `deadline` ms to get here. Handling it takes a place in `handling`, by about how
// much memory that needs (with `extra(req)` more), until the request is over. When one of the gates stays closed,
// `refuse(req, res, gate)` answers. Compressed bodies aren't taken: a tiny one can turn into a huge one.
function jsonBody({ limit, arriving, handling, keyOf, refuse, extra = () => 0, deadline = 15_000 }) {
  const read = express.raw({ type: 'application/json', limit, inflate: false });
  return async (req, res, next) => {
    // Ones that don't say how long they are can be as long as they're allowed to
    const chunked = req.headers['transfer-encoding'] !== undefined;
    if (!chunked && req.headers['content-length'] === undefined) return next();
    const length = chunked ? limit : Number(req.headers['content-length']);
    if (length > limit) throw Object.assign(new Error('The request body is too big'), { type: 'entity.too.large', status: 413 });
    const key = keyOf(req, res);

    const arrived = await arriving.enter(key, Math.max(length, MIN_BODY));
    if (!arrived) return refuse(req, res, arriving);
    whenOver(res, arrived);
    const timer = setTimeout(() => req.destroy(), deadline);
    try {
      await new Promise((resolve, reject) => {
        read(req, res, (err) => (err ? reject(err) : resolve()));
      });
    } finally {
      clearTimeout(timer);
    }
    const raw = req.body;
    if (!Buffer.isBuffer(raw)) return next();
    req.body = undefined;

    const leave = await handling.enter(key, REQUEST_MEMORY + READ_BODY * raw.length + extra(req));
    if (!leave) return refuse(req, res, handling);
    whenOver(res, leave);
    req.bodySize = raw.length;
    try {
      req.body = raw.length ? JSON.parse(raw.toString()) : {};
    } catch (err) {
      throw Object.assign(err, { type: 'entity.parse.failed', status: 400 });
    }
    arrived();
    next();
  };
}

module.exports = { Gate, createRouter, whenOver, takePlace, jsonBody, REQUEST_MEMORY, READ_BODY };
