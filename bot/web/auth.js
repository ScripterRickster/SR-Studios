const express = require('express');
const RobloxLink = require('../models/RobloxLink');
const { escapeHtml } = require('../utils/format');
const { getBaseUrl } = require('../utils/verification');
const { randomToken, readCookie, sendPage, sendSitePage } = require('./common');
const oauth = require('./oauth');

// The Discord account that can edit the products on the home page
const OWNER_ID = process.env.ownerid || '673245057343553537';

const SESSION_COOKIE = 'sr_account';
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;
const MAX_SESSIONS = 10_000;
// How long a log-in goes before its linked account is looked up again. Links changed on the website, with /verify or
// with /force_unlink show up straight away (see markLinksChanged).
const LINKED_TTL = 60 * 1000;
// How soon to look again when the database couldn't be reached
const LINKED_RETRY = 10 * 1000;
const PROFILE_TTL = 10 * 60 * 1000;
const PROFILE_RETRY = 60 * 1000;
const PROFILE_TIMEOUT = 5000;
const MAX_PROFILES = 5000;
// Log-ins come back to the same callbacks as verification, so their state is tagged to tell them apart
const LOGIN_PREFIX = 'login-';
// Pages you have to be logged in to see. Logging out on one goes to the home page rather than straight back to Discord.
const PRIVATE_PAGE = /^\/(?:tickets|transcripts)(?:[/?#]|$)/;
const PAGE_HEADERS = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const SITE = 'http://site.invalid';
const ID = /^\d{1,20}$/;
const OTHER = { discord: 'roblox', roblox: 'discord' };

// Log-ins keyed by a random ID kept in an HttpOnly cookie. Everyone is logged out when the bot restarts.
// A log-in is made with a Discord or a Roblox account (`primary`) and also gets the other account linked to it through
// verification, if there is one: the Roblox account linked to the Discord account, or the Discord account most recently
// linked to the Roblox account. `discord` and `roblox` are those two accounts, either of which can be null.
const sessions = new Map();
// Profiles of linked Discord accounts, by Discord ID
const discordProfiles = new Map();
const linkListeners = new Set();
// Discord log-ins and linked accounts, which the SRX Web Panel on its own (srx/standalone.js) does without
const features = { discord: false };

// A page on this website to go to after logging in or out. Anything else, like another website, goes to the home page.
function safeNext(value) {
  if (typeof value !== 'string' || !value.startsWith('/') || value.length > 500) return '/';
  try {
    const url = new URL(value, SITE);
    // Paths like "/.//evil.com" keep this site's origin but come out as "//evil.com", which browsers read as another site
    if (url.origin !== SITE || url.pathname.startsWith('//')) return '/';
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return '/';
  }
}

const loginUrl = (next) => `/login?next=${encodeURIComponent(next)}`;

function getSession(req) {
  const session = sessions.get(readCookie(req, SESSION_COOKIE));
  return session && session.expiresAt > Date.now() ? session : null;
}

const isOwner = (session) => session?.discord?.id === OWNER_ID;

const publicIdentity = (identity) =>
  identity ? { id: identity.id, username: identity.username, displayName: identity.displayName, avatarUrl: identity.avatarUrl } : null;

// Requests sent by other websites, as a second check on top of the SameSite session cookie, which browsers don't send
// with them. The product editor only runs on the home page, which sends a normal Origin header.
function fromOtherSite(req) {
  const origin = req.get('origin');
  return Boolean(origin && getBaseUrl() && origin !== new URL(getBaseUrl()).origin);
}

// For changes to the website, which only the owner can make
function requireOwner(req, res, next) {
  if (fromOtherSite(req)) return res.status(403).json({ error: 'Changes can only be made on the website itself.' });
  const session = getSession(req);
  if (!session) return res.status(401).json({ error: 'You have been logged out. Log in again to save your changes.' });
  if (!isOwner(session)) return res.status(403).json({ error: 'Only the owner can edit the website.' });
  res.locals.owner = session.discord;
  next();
}

const canLogIn = (provider) => oauth.PROVIDERS[provider].isConfigured() && (provider === 'roblox' || features.discord);

// What this website offers for logging in, for the account button and the SRX Web Panel. `accountPages` is whether
// linking accounts (/account) and the tickets page are part of it.
function loginOptions() {
  const discord = canLogIn('discord');
  const roblox = canLogIn('roblox');
  return { loginAvailable: discord || roblox, discordLoginAvailable: discord, robloxLoginAvailable: roblox, accountPages: features.discord };
}

// Call after a Discord <-> Roblox link is made, changed or removed, with the Discord and Roblox IDs of both sides (and of
// any link it replaced). Log-ins with those accounts look up their linked account again on their next request.
function markLinksChanged({ discordIds = [], robloxIds = [] } = {}) {
  const discord = new Set(discordIds.filter(Boolean).map(String));
  const roblox = new Set(robloxIds.filter(Boolean).map(String));
  for (const session of sessions.values()) {
    if (discord.has(session.discord?.id) || roblox.has(session.roblox?.id)) {
      session.version += 1;
      session.changed = true;
      session.linkedAt = 0;
      // Not used again until the next lookup, which may be one that started before this change and gets thrown away:
      // the linked account may be the one that was just removed
      session.link = null;
      session[OTHER[session.primary]] = null;
    }
  }
  for (const listener of linkListeners) listener({ discordIds: discord, robloxIds: roblox });
}

// `listener({ discordIds, robloxIds })` (Sets of IDs) runs whenever markLinksChanged does
const onLinksChanged = (listener) => linkListeners.add(listener);

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// A linked Discord account's profile, from the bot. Just the ID when the bot can't fetch it.
async function discordProfile(client, id) {
  const cached = discordProfiles.get(id);
  if (cached && cached.expiresAt > Date.now()) return cached.identity;

  let identity = null;
  if (ID.test(id) && client?.isReady?.()) {
    try {
      identity = oauth.discordIdentity(await withTimeout(client.users.fetch(id), PROFILE_TIMEOUT));
    } catch (err) {
      console.error(`Couldn't fetch the Discord user ${id}:`, err.message);
    }
  }
  const ttl = identity ? PROFILE_TTL : PROFILE_RETRY;
  identity ??= { id, username: id, displayName: id, avatarUrl: oauth.discordAvatarUrl(id) };
  discordProfiles.delete(id);
  if (discordProfiles.size >= MAX_PROFILES) discordProfiles.delete(discordProfiles.keys().next().value);
  discordProfiles.set(id, { identity, expiresAt: Date.now() + ttl });
  return identity;
}

// The link of the Discord account most recently linked to a Roblox account, or null
const findRobloxLink = (robloxId) =>
  RobloxLink.findOne({ robloxId: String(robloxId) }).sort({ verifiedAt: -1, _id: -1 }).lean().exec();

// The account linked to the one a log-in was made with
async function findLinked(session, client) {
  if (session.primary === 'discord') {
    const link = await RobloxLink.findOne({ discordId: session.discord.id }).lean();
    const roblox = link ? await oauth.robloxIdentityFromLink(link) : null;
    return { link: roblox ? link : null, roblox };
  }
  const link = await findRobloxLink(session.roblox.id);
  const discord = link && ID.test(link.discordId) ? await discordProfile(client, link.discordId) : null;
  return { link: discord ? link : null, discord };
}

// Looks up a log-in's linked account again. What a lookup finds is thrown away if the links changed while it ran.
function refreshLinked(session, client) {
  if (session.refreshing?.version !== session.version) {
    const { version } = session;
    const promise = findLinked(session, client)
      .then(
        (linked) => {
          if (session.version === version) Object.assign(session, linked, { linkedAt: Date.now(), changed: false });
        },
        (err) => {
          console.error("Couldn't look up the account linked to a log-in:", err.message);
          if (session.version !== version) return;
          // After a link is known to have changed, the old one isn't used again
          if (session.changed) Object.assign(session, { link: null, [OTHER[session.primary]]: null });
          session.linkedAt = Date.now() - LINKED_TTL + LINKED_RETRY;
        }
      )
      .finally(() => {
        if (session.refreshing?.promise === promise) session.refreshing = null;
      });
    session.refreshing = { version, promise };
  }
  return session.refreshing.promise;
}

function sessionCookie() {
  return { httpOnly: true, secure: Boolean(getBaseUrl()?.startsWith('https://')), sameSite: 'lax', path: '/' };
}

function startSession(req, res, primary, identity) {
  const now = Date.now();
  sessions.delete(readCookie(req, SESSION_COOKIE));
  for (const [id, session] of sessions) {
    if (session.expiresAt < now) sessions.delete(id);
  }
  // the oldest log-in makes way if there are too many
  if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);

  const sessionId = randomToken();
  sessions.set(sessionId, {
    primary,
    discord: primary === 'discord' ? identity : null,
    roblox: primary === 'roblox' ? identity : null,
    // The Discord <-> Roblox link the other account comes from, when it was last looked up and whether it's known to
    // have changed since (`version` counts the changes)
    link: null,
    linkedAt: 0,
    version: 0,
    changed: false,
    refreshing: null,
    // A change to the linked accounts waiting to be confirmed (see account.js)
    pending: null,
    expiresAt: now + SESSION_TTL,
  });
  res.cookie(SESSION_COOKIE, sessionId, { ...sessionCookie(), maxAge: SESSION_TTL });
}

function endSession(req, res) {
  const sessionId = readCookie(req, SESSION_COOKIE);
  if (!sessionId) return;
  sessions.delete(sessionId);
  res.clearCookie(SESSION_COOKIE, sessionCookie());
}

const sendError = (res, status, title, message) => sendPage(res, status, { title, message, actions: '' });

// Sends the browser off to log in with `provider` ('discord' or 'roblox'), to come back to `next` (a safe path)
function sendToLogin(res, provider, next) {
  res.set(PAGE_HEADERS);
  const { name } = oauth.PROVIDERS[provider];
  if (!canLogIn(provider)) {
    return sendError(res, 503, 'Log-in Unavailable', `Logging in with ${name} isn't available right now. Please try again later.`);
  }
  const url = oauth.beginOAuth(res, provider, LOGIN_PREFIX, { next });
  if (!url) return sendError(res, 503, 'Try Again Later', 'Too many log-ins are in progress. Please try again in a few minutes.');
  res.redirect(url);
}

// For pages that need a Discord account (tickets and transcripts), when someone logged in with Roblox and has no
// Discord account linked
function sendConnectDiscord(res, session, next) {
  const connect = canLogIn('discord')
    ? `<a class="button" href="/account/link/discord?next=${escapeHtml(encodeURIComponent(next))}">Connect Discord</a>`
    : '';
  sendSitePage(res, 200, {
    title: 'Connect Discord',
    main: `<main class="result">
    <div class="card result-card">
      <span class="result-icon info" aria-hidden="true">i</span>
      <h1>Connect Your Discord Account</h1>
      <p>You're logged in with the Roblox account ${escapeHtml(session.roblox?.username ?? '')}. Tickets are opened in our Discord server, so connect the Discord account you use there to see them.</p>
      <div class="actions">
        ${connect}
        <a class="button button-outline" href="/">Home</a>
      </div>
    </div>
  </main>`,
  });
}

// Returns the router for logging in and out (/login, /login/roblox, /logout) and /api/me, the callbacks for log-ins
// coming back from Discord and Roblox (`discordCallback`, null without Discord, and `robloxCallback`), and
// `refreshLinkedAccounts`, middleware that keeps each log-in's linked account up to date for the routes after it.
// `loginLimited(req, res)` answers requests over the log-in rate limit. `discord: false` leaves out Discord log-ins and
// linked accounts, for the SRX Web Panel on its own.
function createAuthRouter(client, { loginLimited = () => false, discord = true } = {}) {
  features.discord = discord;
  const router = express.Router();

  async function refreshLinkedAccounts(req, res, next) {
    const session = discord ? getSession(req) : null;
    if (session && session.linkedAt + LINKED_TTL <= Date.now()) await refreshLinked(session, client);
    next();
  }

  // Log in, then go back to `next`
  const startLogin = (provider) => (req, res) => {
    res.set(PAGE_HEADERS);
    if (loginLimited(req, res)) return;
    sendToLogin(res, provider, safeNext(req.query.next));
  };
  if (discord) router.get('/login', startLogin('discord'));
  router.get('/login/roblox', startLogin('roblox'));

  // Log-ins coming back to `provider`'s callback. Other sign-ins (verification's and linking accounts) are passed on.
  const loginCallback = (provider) => {
    const { name } = oauth.PROVIDERS[provider];
    return async (req, res, next) => {
      if (typeof req.query.state !== 'string' || !req.query.state.startsWith(LOGIN_PREFIX)) return next();
      res.set(PAGE_HEADERS);
      if (loginLimited(req, res)) return;

      const flow = oauth.finishOAuth(req, res, provider);
      if (!flow) return sendError(res, 400, 'Log-in Expired', 'This log-in is invalid or has expired. Please try logging in again.');
      if (typeof req.query.code !== 'string') return sendError(res, 400, 'Log-in Cancelled', `Logging in with ${name} was cancelled.`);

      try {
        startSession(req, res, provider, await oauth.fetchOAuthUser(provider, req.query.code, flow));
        res.redirect(flow.next);
      } catch (err) {
        console.error(`${name} log-in error:`, err.message);
        sendError(res, 502, 'Log-in Failed', `Something went wrong while logging in with ${name}. Please try again.`);
      }
    };
  };

  router.post('/logout', (req, res) => {
    // Browsers only send the session cookie from this website (it's SameSite), so other websites can't log anyone out.
    // The Origin header can't be used here: pages sent with Referrer-Policy: no-referrer send "Origin: null".
    endSession(req, res);
    const next = safeNext(req.query.next);
    res.redirect(303, PRIVATE_PAGE.test(next) ? '/' : next);
  });

  // Who's logged in, for the account button. `user` is the account they logged in with.
  router.get('/api/me', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const session = getSession(req);
    res.json({
      ...loginOptions(),
      primary: session?.primary ?? null,
      user: session ? publicIdentity(session[session.primary]) : null,
      discord: publicIdentity(session?.discord),
      roblox: publicIdentity(session?.roblox),
      owner: isOwner(session),
    });
  });

  return {
    router,
    refreshLinkedAccounts,
    discordCallback: discord ? loginCallback('discord') : null,
    robloxCallback: loginCallback('roblox'),
  };
}

module.exports = {
  OWNER_ID,
  createAuthRouter,
  getSession,
  isOwner,
  loginUrl,
  requireOwner,
  safeNext,
  fromOtherSite,
  loginOptions,
  markLinksChanged,
  onLinksChanged,
  discordProfile,
  findRobloxLink,
  publicIdentity,
  sendToLogin,
  endSession,
  sendConnectDiscord,
};
