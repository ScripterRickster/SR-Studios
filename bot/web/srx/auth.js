const crypto = require('node:crypto');
const express = require('express');
const RobloxLink = require('../../models/RobloxLink');
const { getBaseUrl } = require('../../utils/verification');
const { randomToken, readCookie, postForm, getWithToken, sendPage } = require('../common');
const { getSession, isOwner, safeNext, fromOtherSite, OWNER_ID } = require('../auth');
const { getAvatars, getLinkedDiscordId } = require('./access');
const { hashIp } = require('./crypto');
const { isRateLimited } = require('./rateLimit');
const { clip } = require('./validate');

const ROBLOX_OAUTH = 'https://apis.roblox.com/oauth/v1';
// Roblox only sends people back to redirect URLs registered for the app, so log-ins come back to the one verification
// uses. Their state starts with "srx-" to tell them apart.
const CALLBACK_PATH = '/verify/roblox/callback';
const STATE_PREFIX = 'srx-';
const SESSION_COOKIE = 'srx_session';
const LOGIN_COOKIE = 'srx_login';
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;
const LOGIN_TTL = 10 * 60 * 1000;
const OWNER_LINK_TTL = 10 * 60 * 1000;
const MAX_SESSIONS = 10_000;
const MAX_LOGINS = 5000;
const PAGE_HEADERS = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const LOGIN_ENV = ['publicurl', 'robloxclientid', 'robloxclientsecret'];
const ROBLOX_IMAGE = /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\/[^\s"'()\\<>]+$/i;

const isSrxLoginConfigured = () => LOGIN_ENV.every((key) => process.env[key]);

// Log-ins keyed by a random ID kept in an HttpOnly cookie. Everyone is logged out when the bot restarts.
const sessions = new Map();
// Log-ins on their way through Roblox, keyed by a random ID in the srx_login cookie
const logins = new Map();

function getSrxSession(req) {
  const session = sessions.get(readCookie(req, SESSION_COOKIE));
  return session && session.expiresAt > Date.now() ? session : null;
}

const publicUser = ({ robloxId, username, displayName, avatarUrl }) => ({ robloxId, username, displayName, avatarUrl });

// Somewhere in the SRX Web Panel to go back to after logging in
function panelPath(value) {
  const next = safeNext(value);
  return /^\/srx(?:[/?#]|$)/.test(next) ? next : '/srx';
}

const srxOwners = () =>
  (process.env.srxowners || '')
    .split(',')
    .map((id) => id.trim())
    .filter((id) => /^\d{1,20}$/.test(id));

let ownerLink = null;
// The Roblox account the website owner linked through verification
async function ownerRobloxId() {
  if (ownerLink && ownerLink.expiresAt > Date.now()) return ownerLink.robloxId;
  const link = await RobloxLink.findOne({ discordId: OWNER_ID }, { robloxId: 1 }).lean();
  ownerLink = { robloxId: link?.robloxId ?? null, expiresAt: Date.now() + OWNER_LINK_TTL };
  return ownerLink.robloxId;
}

// The SR Studios website owner: logged in with the owner's Discord account, or with a Roblox account that's in
// srxowners or linked to the owner's Discord account
async function isSiteOwner(req, session = getSrxSession(req)) {
  if (isOwner(getSession(req))) return true;
  if (!session) return false;
  if (srxOwners().includes(session.robloxId)) return true;
  try {
    return (await ownerRobloxId()) === session.robloxId;
  } catch (err) {
    console.error("Couldn't look up the website owner's Roblox account:", err.message);
    return false;
  }
}

// Rate limits a request from the browser: by Roblox account when logged in (reads and changes separately), otherwise
// by IP address. Answers it and returns true when it's over the limit.
function isBrowserRateLimited(req, res, limiters, session = getSrxSession(req)) {
  if (!session) return isRateLimited(req, res, limiters.public, hashIp(req.ip), { source: 'web' });
  const limiter = req.method === 'GET' || req.method === 'HEAD' ? limiters.webRead : limiters.webWrite;
  return isRateLimited(req, res, limiter, session.robloxId, {
    source: 'web',
    robloxId: session.robloxId,
    robloxUsername: session.username,
  });
}

// The avatar Roblox sent with the log-in, or the one from Roblox's thumbnails API
async function avatarFor(robloxId, picture) {
  if (typeof picture === 'string' && ROBLOX_IMAGE.test(picture)) return picture;
  const avatars = await getAvatars([Number(robloxId)]).catch(() => null);
  return avatars?.get(Number(robloxId)) ?? null;
}

// Returns the router for /srx/login, /srx/logout and /api/srx/me, and `robloxCallback` for log-ins coming back to
// /verify/roblox/callback (null when logging in with Roblox isn't set up).
function createSrxAuth(limiters) {
  const router = express.Router();
  const secure = Boolean(getBaseUrl()?.startsWith('https://'));
  const sessionCookie = { httpOnly: true, secure, sameSite: 'lax', path: '/' };
  // Only needs to reach the callback
  const loginCookie = { ...sessionCookie, path: CALLBACK_PATH };
  const sendError = (res, status, title, message) =>
    sendPage(res, status, { title, message, actions: '<a class="button" href="/srx">SRX Web Panel</a>' });
  const loginLimited = (req, res) =>
    isRateLimited(req, res, limiters.login, hashIp(req.ip), { source: 'web-login' }, { page: true });

  // Log in with Roblox (OAuth 2.0 with PKCE), then go back to `next`. The state is bound to this browser with a cookie.
  router.get('/srx/login', (req, res) => {
    res.set(PAGE_HEADERS);
    if (loginLimited(req, res)) return;
    if (!isSrxLoginConfigured()) {
      return sendError(res, 503, 'Log-in Unavailable', "Logging in to the SRX Web Panel with Roblox isn't available right now. Please try again later.");
    }

    const now = Date.now();
    for (const [id, login] of logins) {
      if (login.expiresAt < now) logins.delete(id);
    }
    if (logins.size >= MAX_LOGINS) {
      return sendError(res, 503, 'Try Again Later', 'Too many log-ins are in progress. Please try again in a few minutes.');
    }

    const loginId = randomToken();
    const login = {
      state: `${STATE_PREFIX}${randomToken()}`,
      codeVerifier: randomToken(),
      next: panelPath(req.query.next),
      expiresAt: now + LOGIN_TTL,
    };
    logins.set(loginId, login);
    res.cookie(LOGIN_COOKIE, loginId, { ...loginCookie, maxAge: LOGIN_TTL });

    const params = new URLSearchParams({
      client_id: process.env.robloxclientid,
      redirect_uri: `${getBaseUrl()}${CALLBACK_PATH}`,
      scope: 'openid profile',
      response_type: 'code',
      state: login.state,
      code_challenge: crypto.createHash('sha256').update(login.codeVerifier).digest('base64url'),
      code_challenge_method: 'S256',
    });
    res.redirect(`${ROBLOX_OAUTH}/authorize?${params}`);
  });

  // Roblox sign-ins that didn't start at /srx/login (verification's) are passed on
  const robloxCallback = async (req, res, next) => {
    if (typeof req.query.state !== 'string' || !req.query.state.startsWith(STATE_PREFIX)) return next();
    res.set(PAGE_HEADERS);
    if (loginLimited(req, res)) return;

    const loginId = readCookie(req, LOGIN_COOKIE);
    const login = loginId ? logins.get(loginId) : null;
    if (loginId) logins.delete(loginId);
    res.clearCookie(LOGIN_COOKIE, loginCookie);
    if (!login || login.expiresAt < Date.now() || req.query.state !== login.state) {
      return sendError(res, 400, 'Log-in Expired', 'This log-in is invalid or has expired. Please try logging in again.');
    }
    if (typeof req.query.code !== 'string') {
      return sendError(res, 400, 'Log-in Cancelled', 'Logging in with Roblox was cancelled.');
    }

    try {
      const token = await postForm(`${ROBLOX_OAUTH}/token`, {
        client_id: process.env.robloxclientid,
        client_secret: process.env.robloxclientsecret,
        grant_type: 'authorization_code',
        code: req.query.code,
        code_verifier: login.codeVerifier,
      });
      const user = await getWithToken(`${ROBLOX_OAUTH}/userinfo`, token.access_token);
      const robloxId = String(user.sub ?? '');
      if (!/^\d{1,20}$/.test(robloxId)) throw new Error('Roblox userinfo response has no valid "sub"');
      const username = /^[A-Za-z0-9_]{1,20}$/.test(user.preferred_username) ? user.preferred_username : robloxId;

      const now = Date.now();
      sessions.delete(readCookie(req, SESSION_COOKIE));
      for (const [id, session] of sessions) {
        if (session.expiresAt < now) sessions.delete(id);
      }
      // the oldest log-in makes way if there are too many
      if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);

      const sessionId = randomToken();
      sessions.set(sessionId, {
        robloxId,
        username,
        displayName: clip(user.nickname || user.name, 50) || username,
        avatarUrl: await avatarFor(robloxId, user.picture),
        expiresAt: now + SESSION_TTL,
      });
      res.cookie(SESSION_COOKIE, sessionId, { ...sessionCookie, maxAge: SESSION_TTL });
      res.redirect(login.next);
    } catch (err) {
      console.error('SRX Web Panel log-in error:', err.message);
      sendError(res, 502, 'Log-in Failed', 'Something went wrong while logging in with Roblox. Please try again.');
    }
  };

  router.post('/srx/logout', (req, res) => {
    res.set(PAGE_HEADERS);
    if (isRateLimited(req, res, limiters.public, hashIp(req.ip), { source: 'web' }, { page: true })) return;
    if (fromOtherSite(req)) return sendError(res, 403, 'Not Logged Out', 'You can only log out on the website itself.');
    const sessionId = readCookie(req, SESSION_COOKIE);
    if (sessionId) {
      sessions.delete(sessionId);
      res.clearCookie(SESSION_COOKIE, sessionCookie);
    }
    res.redirect(303, '/srx');
  });

  // Who's logged in to the panel
  router.get('/api/srx/me', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const session = getSrxSession(req);
    if (isBrowserRateLimited(req, res, limiters, session)) return;
    const [siteOwner, discordId] = await Promise.all([
      isSiteOwner(req, session),
      session ? getLinkedDiscordId(session.robloxId).catch(() => null) : null,
    ]);
    res.json({ loginAvailable: isSrxLoginConfigured(), user: session ? publicUser(session) : null, siteOwner, discordId });
  });

  return { router, robloxCallback: isSrxLoginConfigured() ? robloxCallback : null };
}

module.exports = { createSrxAuth, getSrxSession, isSiteOwner, isBrowserRateLimited, isSrxLoginConfigured };
