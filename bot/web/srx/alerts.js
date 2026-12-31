// Staff alerts on Discord: when something happens in a game that its staff should look at (the anti-exploit caught someone, a
// player sent a help ticket, ...), a message with buttons goes to the Discord channel the experience's owner picked.
//
// Discord lets the owner pick the channel and gives us a webhook for it (the OAuth scope webhook.incoming). It belongs to our
// Discord app, so its messages can have buttons in servers the bot isn't in too. When one is pressed, the bot hears of it
// (see alertButtons.js). The webhook's token is stored encrypted. Neither that nor the webhook's address, which has the
// token in it, is ever sent to a browser or logged.
const { setTimeout: sleep } = require('node:timers/promises');
const { RESTJSONErrorCodes } = require('discord.js');
const SrxExperience = require('../../models/SrxExperience');
const { isDown, reportDown } = require('../../db');
const { isDiscordLoginConfigured } = require('../../utils/verification');
const { fetchDiscordToken, sendPage } = require('../common');
const oauth = require('../oauth');
const access = require('./access');
const { loadContext } = require('./actions');
const { createAlertButtons } = require('./alertButtons');
const { cleanAlert, alertMessage, testMessage } = require('./alertMessages');
const { getSrxSession } = require('./auth');
const { decryptSecret, encryptSecret, hashIp, isEncryptionConfigured } = require('./crypto');
const { createOutbox } = require('./discordWebhooks');
const { Gate } = require('./gate');
const { isRateLimited } = require('./rateLimit');
const { RequestError, list, parseId } = require('./validate');

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const DAY = 24 * 60 * MINUTE;
// Connecting a channel comes back to the same callback as every other sign-in with Discord, so its state is tagged to tell
// it apart
const ALERTS_PREFIX = 'alerts-';
const PAGE_HEADERS = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const DISCORD_ID = /^\d{17,20}$/;
const WEBHOOK_TOKEN = /^[\w-]{20,200}$/;
// Another alert of the same kind about the same player is only sent after this long
const AGAIN_AFTER = 10 * MINUTE;
const MAX_ALERTS = 10;
// How many alerts can be on their way to Discord at once: altogether, and in the channels one person connected, who can have
// a lot of experiences. Each takes up to about 20 kB of memory until then, which can be a while when Discord, Roblox or the
// database is slow. Past these, some more wait for room before they're dropped.
const MAX_ON_THE_WAY = { all: 400, each: 100, waiting: 100 };
// How long a game's request waits for its alerts to be sent, and those for the pictures of the players in them
const MAX_HOLD = 3 * SECOND;
const PICTURE_WAIT = 1.5 * SECOND;
const TEST_WAIT = 10 * SECOND;
const SENDING_FIELDS = { universeId: 1, name: 1, creator: 1, discordAlerts: 1 };
// Why alerts can't be sent, for the experience's owner. With `gone`, there's no channel (any more). With `blocks`, there's no
// use in trying before that changes, so games are told that there's none.
const PROBLEMS = {
  none: { text: 'No Discord channel is connected.', gone: true },
  deleted: { text: "The channel's webhook was deleted on Discord, so alerts aren't sent any more. Connect a channel again.", gone: true },
  newOwner: { text: "The channel was connected by someone who isn't the experience's owner any more, so alerts aren't sent there now. Connect a channel again.", gone: true },
  unreadable: { text: "This website can't read its connection to the channel any more. Connect the channel again.", blocks: true },
  wrongChannel: { text: "Discord doesn't take alerts in this kind of channel. Connect a normal text channel instead.", blocks: true },
  refused: { text: "Discord doesn't let alerts into the channel right now. If it stays that way, connect the channel again.", blocks: true, lasts: 10 * MINUTE },
  failed: { text: "The last alert couldn't be sent, because Discord couldn't be reached or didn't take it." },
  unanswered: { text: "Discord didn't answer, so the last alert may not have arrived." },
  slow: { text: 'Discord is slow right now. The alert may still arrive in a moment.' },
};

const iso = (date) => (date ? new Date(date).toISOString() : null);
const unavailable = () => new RequestError(503, 'discord_unavailable', "Discord alerts aren't available on this website right now.");

function problemOf(err) {
  if (err.isGone) return PROBLEMS.deleted;
  if (err.mayHaveArrived) return PROBLEMS.unanswered;
  if (err.code === RESTJSONErrorCodes.WebhooksPostedToForumChannelsMustHaveAThreadNameOrThreadId) return PROBLEMS.wrongChannel;
  return err.isRefused ? PROBLEMS.refused : PROBLEMS.failed;
}

// What's understood of the alerts in a game's request. They're copies, because they can wait for longer than the request
// takes: a piece cut from a text keeps all of that text in memory.
const readAlerts = (alerts) => structuredClone(list(alerts, MAX_ALERTS).map(cleanAlert).filter(Boolean));

// The webhook of an experience, or null when it has none or it can't be decrypted (like when srxencryptionkey changed
// without srxencryptionkeyprevious being set to the old one)
function webhookOf(experience) {
  const { webhookId, encryptedToken } = experience?.discordAlerts ?? {};
  if (!webhookId || !encryptedToken) return null;
  try {
    return { id: webhookId, token: decryptSecret(encryptedToken) };
  } catch {
    return null;
  }
}

// The webhook in Discord's token response, once someone picked a channel for it
function readWebhook(answer) {
  const { id, token, guild_id: guildId, channel_id: channelId } = answer?.webhook ?? {};
  const isId = (value) => typeof value === 'string' && DISCORD_ID.test(value);
  if (![id, guildId, channelId].every(isId) || typeof token !== 'string' || !WEBHOOK_TOKEN.test(token)) {
    throw new Error("Discord's answer has no webhook in it");
  }
  return { webhook: { id, token }, guildId, channelId };
}

// Whether the experience belongs to someone else now than whoever connected its channel. The channel is in their server, so
// what happens in the game isn't their business any more. When Roblox can't say, they still count as the owner.
async function hasNewOwner(experience) {
  const connectedBy = parseId(experience.discordAlerts.connectedBy?.robloxId);
  if (!connectedBy || !(await access.currentCreator(experience))) return false;
  return !(await access.isExperienceOwner(experience, connectedBy).catch(() => true));
}

// The staff alerts of a website with the Discord bot `client`. Without a bot, they're never available. Returns what the rest of
// the website needs of them: isConnected, summary, deliver, cleanAlert, disconnect and addRoutes for the SRX Web Panel's APIs,
// discordCallback for the callback of Discord sign-ins and handleInteraction(interaction) for the bot.
function createAlerts({ client = null, limiters }) {
  const outbox = createOutbox();
  const room = new Gate(MAX_ON_THE_WAY.all, { each: MAX_ON_THE_WAY.each, waiting: MAX_ON_THE_WAY.waiting, maxWait: MAX_HOLD });
  // Alerts sent in the last 10 minutes, by their ID and by who they're about
  const recent = access.createCache(20_000);
  // Why an experience's alerts can't be sent, by universe ID: one of PROBLEMS
  const problems = access.createCache(5000);

  const isAvailable = () => Boolean(client) && isDiscordLoginConfigured() && isEncryptionConfigured();

  const setProblem = (universeId, problem) => problems.set(universeId, problem, problem.lasts ?? 7 * DAY);
  const problemFor = (universeId) => problems.peek(universeId)?.value ?? null;

  // Whether alerts can be sent to the experience's Discord channel right now
  const isConnected = (experience) =>
    isAvailable() && Boolean(experience.discordAlerts?.webhookId) && !problemFor(experience.universeId)?.blocks;

  // An experience's Discord channel, for the panel
  function summary(experience) {
    const { webhookId, guildId, channelId, connectedAt, connectedBy } = experience.discordAlerts ?? {};
    return {
      available: isAvailable(),
      connected: Boolean(webhookId),
      // Null when the game doesn't say, as with SRX 3.4 and older
      enabledInGame: experience.config?.alerts?.enabled ?? null,
      guildId: guildId ?? null,
      channelId: channelId ?? null,
      connectedAt: iso(connectedAt),
      connectedBy: connectedBy?.username ?? null,
      problem: problemFor(experience.universeId)?.text ?? null,
    };
  }

  // Forgets an experience's webhook, unless it was replaced in the meantime. `problem` is why.
  async function forget(universeId, webhookId, problem) {
    const { modifiedCount } = await SrxExperience.updateOne({ universeId, 'discordAlerts.webhookId': webhookId }, { $unset: { discordAlerts: 1 } });
    if (!modifiedCount) return;
    setProblem(universeId, problem);
    console.warn(`SRX Web Panel: the Discord channel of experience ${universeId} was disconnected. ${problem.text}`);
  }

  // The webhook to send an experience's alerts with, or null when there's none (any more)
  async function usableWebhook(experience) {
    if (!experience?.discordAlerts?.webhookId) return null;
    const { universeId } = experience;
    const webhook = webhookOf(experience);
    if (!webhook) {
      setProblem(universeId, PROBLEMS.unreadable);
      console.error(`SRX Web Panel: the webhook for the Discord alerts of experience ${universeId} couldn't be decrypted.`);
      return null;
    }
    if (await hasNewOwner(experience)) {
      await forget(universeId, webhook.id, PROBLEMS.newOwner);
      await outbox.remove(webhook);
      return null;
    }
    return webhook;
  }

  // Notes why a message couldn't be sent, or may not have been. Returns one of PROBLEMS.
  async function noteFailure(universeId, webhook, err) {
    const problem = problemOf(err);
    if (err.isGone) await forget(universeId, webhook.id, problem);
    // One that wasn't tried says nothing about the channel, which may not even be connected any more
    else if (!err.untried) setProblem(universeId, problem);
    const what = err.mayHaveArrived ? 'may not have arrived on' : "couldn't be sent to";
    if (!err.isGone) console.error(`SRX Web Panel: an alert of experience ${universeId} ${what} Discord:`, err.message);
    return problem;
  }

  // ---------- alerts from games ----------

  // What's remembered of an alert: its ID, and who it's about with what kind it is
  const newsKeys = (universeId, { id, kind, user }) => [`${universeId}:${id.toUpperCase()}`, `${universeId}:${kind}:${user.userId}`];

  // Whether an alert is worth sending. Nobody gets more than one of a kind every 10 minutes, unless the anti-exploit kicked
  // or banned them since. Help tickets always count. Games send an alert again, with the same ID, when they didn't hear
  // whether it got here.
  function isNews(universeId, alert) {
    const [id, about] = newsKeys(universeId, alert);
    if (recent.peek(id)) return false;
    recent.set(id, true, AGAIN_AFTER);
    if (alert.kind === 'ticket') return true;
    const removed = /kick|ban/i.test(alert.action ?? '');
    const last = recent.peek(about)?.value;
    if (last && (last.removed || !removed)) return false;
    recent.set(about, { removed }, AGAIN_AFTER);
    return true;
  }

  // Sends alerts from readAlerts, which count for the Roblox account `connectedBy`. This can go on long after the game's
  // request is over, so nothing else of that gets here.
  async function sendAlerts(universeId, connectedBy, alerts, progress) {
    if (!alerts.length || !isAvailable()) return;
    // They keep their places until the last one is done, as all of them stay in memory until then
    const leave = await room.enter(connectedBy ?? universeId, alerts.length);
    if (!leave) throw new Error('too many are on their way already');
    try {
      // As it is now: the channel can have been disconnected a moment ago
      const experience = await SrxExperience.findOne({ universeId }, SENDING_FIELDS).lean();
      const webhook = await usableWebhook(experience);
      if (!webhook) return;
      const news = alerts.filter((alert) => isNews(universeId, alert));
      if (!news.length) return;
      const pictures = await Promise.race([
        access.orEmpty(access.getAvatars(news.map((alert) => alert.user.userId))),
        sleep(PICTURE_WAIT, new Map(), { ref: false }),
      ]);
      await Promise.all(
        news.map(async (alert) => {
          try {
            await outbox.send(webhook, alertMessage(alert, experience, pictures.get(alert.user.userId)));
            progress.sent += 1;
            problems.delete(universeId);
          } catch (err) {
            // The next one about them counts again, and so does this one if the game sends it again. Not when Discord may have
            // posted it: it would be there twice.
            if (!err.mayHaveArrived) for (const key of newsKeys(universeId, alert)) recent.delete(key);
            await noteFailure(universeId, webhook, err);
          }
        })
      );
    } finally {
      leave();
    }
  }

  // Sends alerts of an experience to its Discord channel. Never throws, and returns after 3 seconds at most: how many were
  // sent by then. The others are still on their way when Discord is slow or wants us to wait.
  async function deliver({ universeId, discordAlerts }, alerts) {
    const progress = { sent: 0 };
    const sending = sendAlerts(universeId, discordAlerts?.connectedBy?.robloxId, readAlerts(alerts), progress).catch((err) => {
      if (isDown(err)) reportDown(err);
      else console.error(`SRX Web Panel: the alerts of experience ${universeId} couldn't be sent:`, err.message);
    });
    await Promise.race([sending, sleep(MAX_HOLD, undefined, { ref: false })]);
    return progress.sent;
  }

  // ---------- connecting a channel ----------

  // Deletes the webhook of an experience at Discord (if that works) and forgets it
  async function disconnect(experience) {
    const { universeId } = experience;
    const before = await SrxExperience.findOneAndUpdate({ universeId }, { $unset: { discordAlerts: 1 } }, { projection: { discordAlerts: 1 } }).lean();
    problems.delete(universeId);
    // It may have been deleted with the experience already
    const webhook = webhookOf(before) ?? webhookOf(experience);
    if (webhook) await outbox.remove(webhook);
  }

  // Finishes connecting a channel, for the flow that started it and who's logged in now
  async function connect({ universeId, robloxId }, session, code) {
    if (session?.robloxId !== robloxId) throw new Error('someone else is logged in now');
    const user = { userId: Number(robloxId), username: session.username, displayName: session.displayName };
    const { permissions } = await loadContext(universeId, user);
    if (!permissions.manageConnection) throw new Error(`${session.username} isn't its owner any more`);
    if (!isAvailable()) throw new Error("Discord alerts aren't available any more");

    const { webhook, guildId, channelId } = readWebhook(await fetchDiscordToken(code));
    let before;
    try {
      const discordAlerts = {
        webhookId: webhook.id,
        encryptedToken: encryptSecret(webhook.token),
        guildId,
        channelId,
        connectedBy: { robloxId, username: session.username },
        connectedAt: new Date(),
      };
      before = await SrxExperience.findOneAndUpdate({ universeId }, { $set: { discordAlerts } }, { projection: { discordAlerts: 1 } }).lean();
      if (!before) throw new Error('it was disconnected from the web panel in the meantime');
    } catch (err) {
      await outbox.remove(webhook);
      throw err;
    }
    problems.delete(universeId);
    console.log(`SRX Web Panel: ${session.username} connected a Discord channel to experience ${universeId}`);
    const previous = webhookOf(before);
    if (previous) await outbox.remove(previous);
  }

  // Someone coming back from Discord after picking a channel. Other sign-ins with Discord are passed on.
  async function discordCallback(req, res, next) {
    const { state, code, error } = req.query;
    if (typeof state !== 'string' || !state.startsWith(ALERTS_PREFIX)) return next();
    res.set(PAGE_HEADERS);
    if (isRateLimited(req, res, limiters.login, hashIp(req.ip), { source: 'web-login' }, { page: true })) return;

    const flow = oauth.finishOAuth(req, res, 'discord');
    if (!flow) {
      return sendPage(res, 400, {
        title: 'Connection Expired',
        message: "This is invalid or has expired, so no channel was connected. Please start again from your experience's settings on the SRX Web Panel.",
        actions: '<a class="button" href="/srx">SRX Web Panel</a>',
      });
    }
    const goBack = (result) => res.redirect(`/srx?experience=${flow.universeId}&tab=settings&discord=${result}`);
    if (typeof code !== 'string') return goBack(error === undefined || error === 'access_denied' ? 'cancelled' : 'failed');
    try {
      await connect(flow, getSrxSession(req), code);
    } catch (err) {
      console.error(`SRX Web Panel: connecting a Discord channel to experience ${flow.universeId} failed:`, err.message);
      return goBack('failed');
    }
    goBack('connected');
  }

  // The routes for the experience's owner, for the panel API's router
  function addRoutes(router, { experienceRoute, requireOwner }) {
    const path = '/experiences/:universeId/discord';

    // Starts connecting a channel: { url } is where Discord asks for one
    router.post(path, experienceRoute, requireOwner, (req, res) => {
      if (!isAvailable()) throw unavailable();
      if (isRateLimited(req, res, limiters.login, hashIp(req.ip), { source: 'web-login' })) return;
      const { experience, user } = res.locals;
      const data = { universeId: experience.universeId, robloxId: String(user.userId) };
      const url = oauth.beginOAuth(res, 'discord', ALERTS_PREFIX, data, { scope: 'webhook.incoming', prompt: 'consent' });
      if (!url) throw new RequestError(503, 'busy', 'Too many sign-ins are in progress. Please try again in a few minutes.');
      res.json({ url });
    });

    router.delete(path, experienceRoute, requireOwner, async (req, res) => {
      const { experience, user } = res.locals;
      await disconnect(experience);
      console.log(`SRX Web Panel: ${user.username} disconnected the Discord channel of experience ${experience.universeId}`);
      res.json({ ok: true, discordAlerts: summary({ ...experience, discordAlerts: null }) });
    });

    router.post(`${path}/test`, experienceRoute, requireOwner, async (req, res) => {
      if (!isAvailable()) throw unavailable();
      const { experience, experience: { universeId } } = res.locals;
      const stored = await SrxExperience.findOne({ universeId }, SENDING_FIELDS).lean();
      const webhook = await usableWebhook(stored);
      const sent = webhook
        ? outbox.send(webhook, testMessage(stored)).then(() => null, (err) => noteFailure(universeId, webhook, err))
        : problemFor(universeId) ?? PROBLEMS.none;
      const problem = await Promise.race([sent, sleep(TEST_WAIT, PROBLEMS.slow, { ref: false })]);
      if (problem) throw new RequestError(problem.gone ? 409 : 503, problem.gone ? 'discord_gone' : 'discord_failed', problem.text);
      problems.delete(universeId);
      res.json({ ok: true, discordAlerts: summary(experience) });
    });
  }

  return {
    isConnected,
    summary,
    deliver,
    cleanAlert,
    addRoutes,
    discordCallback,
    handleInteraction: createAlertButtons({ limiters }),
    disconnect,
  };
}

module.exports = { createAlerts };
