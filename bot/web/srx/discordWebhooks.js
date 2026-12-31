// Sends messages to Discord through webhooks, for the SRX Web Panel's alerts (alerts.js). A webhook is { id, token } here.
// Its token is all it takes to post in its channel, and it's part of the webhook's address, so addresses never end up in an
// error: errors get logged, and the ones of fetch can have the address in them.
const { setTimeout: sleep } = require('node:timers/promises');
const { RESTJSONErrorCodes } = require('discord.js');
const { getBaseUrl } = require('../../utils/verification');
const { DISCORD_API } = require('../common');

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const TIMEOUT = 8 * SECOND;
// Messages that can wait for each webhook. Past these, the oldest make way.
const MAX_WAITING = 20;
// How often a message is tried
const MAX_TRIES = 3;
// How long to wait before trying again when Discord doesn't say, in ms: twice as long each time
const TRY_AGAIN_AFTER = SECOND;
const LIMITED_FOR = 5 * SECOND;
// When a webhook has to wait for longer than this, its messages are dropped
const MAX_WAIT = MINUTE;
// How long a webhook is left alone after Discord refused it. Addresses that keep sending requests like that get blocked, and
// the bot has the same one.
const REFUSED_FOR = 10 * MINUTE;
// What fetch fails with when there was no connection to Discord, so it can't have got anything
const NOT_CONNECTED = ['ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'EADDRNOTAVAIL', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'];
// The statuses of what's in front of Discord, when that gave up waiting for its answer
const GAVE_UP = [504, 524];

// Thrown when a message couldn't be sent, or may not have been. `status` and `code` are Discord's, or null when it didn't
// answer.
class WebhookError extends Error {
  constructor(message, { status = null, code = null, wait = 0, everyone = false, untried = false, mayHaveArrived = false } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    // How long Discord wants to be left alone, in ms, and whether that's for all webhooks
    this.wait = wait;
    this.everyone = everyone;
    // Whether it was dropped before it was its turn
    this.untried = untried;
    // Whether Discord may have posted it anyway: it was sent, but there was no answer
    this.mayHaveArrived = mayHaveArrived;
  }

  // The webhook was deleted, or its token isn't right (any more). It won't ever work again.
  get isGone() {
    const { status, code } = this;
    return (status === 404 && code === RESTJSONErrorCodes.UnknownWebhook) || (status === 401 && code === RESTJSONErrorCodes.InvalidWebhookToken);
  }

  get isRefused() {
    return [401, 403, 404].includes(this.status);
  }

  get isTemporary() {
    return this.status === null || this.status === 429 || this.status >= 500;
  }
}

const milliseconds = (seconds) => Math.max(0, Math.ceil(Number(seconds) * SECOND) || 0);
const untried = (reason) => new WebhookError(reason, { untried: true });
const leftAlone = () => untried('Discord wants to be left alone for a while');

// Sends a request to a webhook: a message, or without one just the `method`. Returns how long to wait before the next one,
// in ms.
async function request(method, { id, token }, message) {
  const body = message && JSON.stringify(message);
  let res;
  try {
    res = await fetch(`${DISCORD_API}/webhooks/${id}/${token}${body ? '?wait=true' : ''}`, {
      method,
      headers: { 'User-Agent': `DiscordBot (${getBaseUrl()}, 1.0.0)`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body,
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch (err) {
    const reason = err.cause?.code ?? err.name;
    // Once there's a connection, the message is sent right away
    const mayHaveArrived = !NOT_CONNECTED.includes(reason);
    throw new WebhookError(`Discord ${mayHaveArrived ? "didn't answer" : "couldn't be reached"} (${reason})`, { mayHaveArrived });
  }
  const answer = await res.json().catch(() => null);
  if (res.ok) return res.headers.get('x-ratelimit-remaining') === '0' ? milliseconds(res.headers.get('x-ratelimit-reset-after')) : 0;

  const reason = answer?.code ? ` (${answer.code}: ${answer.message})` : '';
  throw new WebhookError(`Discord answered with ${res.status}${reason}`, {
    status: res.status,
    code: answer?.code ?? null,
    wait: res.status === 429 ? milliseconds(answer?.retry_after ?? res.headers.get('retry-after')) || LIMITED_FOR : 0,
    // Without the usual answer, it's from what's in front of Discord, which blocks whole addresses
    everyone: res.status === 429 && (answer?.global ?? true),
    mayHaveArrived: GAVE_UP.includes(res.status),
  });
}

// Sends messages one after the other for each webhook, as fast as Discord takes them. Returns { send, remove }.
function createOutbox() {
  // What waits for each webhook, by its ID: { waiting, working, readyAt }
  const queues = new Map();
  let everyoneReadyAt = 0;
  const waitFor = (queue) => Math.max(queue.readyAt, everyoneReadyAt) - Date.now();

  function dropWaiting(queue, err) {
    for (const item of queue.waiting.splice(0)) item.reject(err);
  }

  // Sends an item, or puts it back when it's worth another try. One that Discord may have posted isn't: it would be there
  // twice, with everyone it mentions.
  async function attempt(webhook, queue, item) {
    try {
      const wait = await request('POST', webhook, item.message);
      queue.readyAt = Date.now() + wait;
      item.resolve();
    } catch (err) {
      item.tries += 1;
      if (err.isRefused) queue.readyAt = Date.now() + REFUSED_FOR;
      else if (err.everyone) everyoneReadyAt = Date.now() + err.wait;
      else if (err.isTemporary) queue.readyAt = Date.now() + (err.wait || TRY_AGAIN_AFTER * 2 ** (item.tries - 1));

      if (waitFor(queue) > MAX_WAIT) {
        item.reject(err);
        // These weren't sent, whatever happened to that one
        dropWaiting(queue, err.mayHaveArrived ? leftAlone() : err);
      } else if (err.isTemporary && !err.mayHaveArrived && item.tries < MAX_TRIES && queue.waiting.length < MAX_WAITING) {
        queue.waiting.unshift(item);
      } else {
        item.reject(err);
      }
    }
  }

  async function work(webhook, queue) {
    queue.working = true;
    while (queue.waiting.length) {
      const wait = waitFor(queue);
      if (wait > MAX_WAIT) dropWaiting(queue, leftAlone());
      // What's waiting can change in the meantime
      else if (wait > 0) await sleep(wait, undefined, { ref: false });
      else await attempt(webhook, queue, queue.waiting.shift());
    }
    queue.working = false;
    if (waitFor(queue) <= 0 && queues.get(webhook.id) === queue) queues.delete(webhook.id);
  }

  // Sends a message (the JSON for Discord's "Execute Webhook"), once it's its turn. Throws a WebhookError when that didn't
  // work, or may not have.
  function send(webhook, message) {
    const queue = queues.get(webhook.id) ?? { waiting: [], working: false, readyAt: 0 };
    queues.set(webhook.id, queue);
    return new Promise((resolve, reject) => {
      if (waitFor(queue) > MAX_WAIT) return reject(leftAlone());
      queue.waiting.push({ message, tries: 0, resolve, reject });
      if (queue.waiting.length > MAX_WAITING) queue.waiting.shift().reject(untried('Newer messages took its place'));
      if (!queue.working) work(webhook, queue);
    });
  }

  // Deletes a webhook at Discord, and what's waiting for it. When that doesn't work, its messages just stop.
  async function remove(webhook) {
    const queue = queues.get(webhook.id);
    if (queue) dropWaiting(queue, untried('The channel was disconnected'));
    queues.delete(webhook.id);
    try {
      await request('DELETE', webhook);
    } catch (err) {
      if (!err.isGone) console.error(`SRX Web Panel: the Discord webhook ${webhook.id} couldn't be deleted:`, err.message);
    }
  }

  return { send, remove };
}

module.exports = { WebhookError, createOutbox };
