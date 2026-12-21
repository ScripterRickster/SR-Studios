const express = require('express');
const { getBaseUrl } = require('../utils/verification');
const {
  DISCORD_CALLBACK_PATH,
  randomToken,
  readCookie,
  discordAuthorizeUrl,
  fetchDiscordUser,
  sendPage,
} = require('./common');

// The Discord account that can edit the products on the home page
const OWNER_ID = process.env.ownerid || '673245057343553537';

const SESSION_COOKIE = 'sr_account';
const LOGIN_COOKIE = 'sr_login';
const SESSION_TTL = 7 * 24 * 60 * 60 * 1000;
const LOGIN_TTL = 10 * 60 * 1000;
const MAX_SESSIONS = 10_000;
// Log-ins come back to the same Discord callback as verification, so their state is tagged to tell them apart
const LOGIN_STATE_PREFIX = 'login-';
// Pages you have to be logged in to see. Logging out on one goes to the home page rather than straight back to Discord.
const PRIVATE_PAGE = /^\/(?:tickets|transcripts)(?:[/?#]|$)/;
const PAGE_HEADERS = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
const SITE = 'http://site.invalid';

// Log-ins keyed by a random ID kept in an HttpOnly cookie. Everyone is logged out when the bot restarts.
const sessions = new Map();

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

const isOwner = (session) => session?.userId === OWNER_ID;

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
  res.locals.session = session;
  next();
}

function avatarUrl(user) {
  if (user.avatar) return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=64`;
  // the default avatar Discord shows for accounts without one
  return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(user.id) >> 22n) % 6n)}.png`;
}

// Returns the router for /login, /logout and /api/me, and `signInCallback` for log-ins coming back to
// DISCORD_CALLBACK_PATH.
function createAuthRouter() {
  const router = express.Router();
  const sessionCookie = { httpOnly: true, secure: getBaseUrl().startsWith('https://'), sameSite: 'lax', path: '/' };
  // Only needs to reach the Discord callback
  const loginCookie = { ...sessionCookie, path: DISCORD_CALLBACK_PATH };
  const sendError = (res, status, title, message) => sendPage(res, status, { title, message, actions: '' });

  // Log in with Discord, then go back to `next`. The state is bound to this browser with a cookie.
  router.get('/login', (req, res) => {
    res.set(PAGE_HEADERS);
    const state = `${LOGIN_STATE_PREFIX}${randomToken()}`;
    const next = Buffer.from(safeNext(req.query.next)).toString('base64url');
    res.cookie(LOGIN_COOKIE, `${state}.${next}`, { ...loginCookie, maxAge: LOGIN_TTL });
    res.redirect(discordAuthorizeUrl(state));
  });

  // Log-ins that didn't start at /login are passed on to verification
  const signInCallback = async (req, res, next) => {
    if (typeof req.query.state !== 'string' || !req.query.state.startsWith(LOGIN_STATE_PREFIX)) return next();
    res.set(PAGE_HEADERS);

    const [state, encodedNext = ''] = readCookie(req, LOGIN_COOKIE)?.split('.') ?? [];
    res.clearCookie(LOGIN_COOKIE, loginCookie);
    if (!state || req.query.state !== state) {
      return sendError(res, 400, 'Log-in Expired', 'This log-in is invalid or has expired. Please try logging in again.');
    }
    if (typeof req.query.code !== 'string') {
      return sendError(res, 400, 'Log-in Cancelled', 'Logging in with Discord was cancelled.');
    }

    try {
      const user = await fetchDiscordUser(req.query.code);
      const now = Date.now();
      sessions.delete(readCookie(req, SESSION_COOKIE));
      for (const [id, session] of sessions) {
        if (session.expiresAt < now) sessions.delete(id);
      }
      // the oldest log-in makes way if there are too many
      if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);

      const sessionId = randomToken();
      sessions.set(sessionId, {
        userId: user.id,
        username: user.username,
        displayName: user.global_name || user.username,
        avatarUrl: avatarUrl(user),
        expiresAt: now + SESSION_TTL,
      });
      res.cookie(SESSION_COOKIE, sessionId, { ...sessionCookie, maxAge: SESSION_TTL });
      res.redirect(safeNext(Buffer.from(encodedNext, 'base64url').toString()));
    } catch (err) {
      console.error('Discord log-in error:', err);
      sendError(res, 502, 'Log-in Failed', 'Something went wrong while logging in with Discord. Please try again.');
    }
  };

  router.post('/logout', (req, res) => {
    // Browsers only send the session cookie from this website (it's SameSite), so other websites can't log anyone out.
    // The Origin header can't be used here: pages sent with Referrer-Policy: no-referrer send "Origin: null".
    const sessionId = readCookie(req, SESSION_COOKIE);
    if (sessionId) {
      sessions.delete(sessionId);
      res.clearCookie(SESSION_COOKIE, sessionCookie);
    }
    const next = safeNext(req.query.next);
    res.redirect(303, PRIVATE_PAGE.test(next) ? '/' : next);
  });

  // Who's logged in, for the account button
  router.get('/api/me', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const session = getSession(req);
    if (!session) return res.json({ loginAvailable: true, user: null, owner: false });
    const { userId: id, username, displayName, avatarUrl: avatar } = session;
    res.json({ loginAvailable: true, user: { id, username, displayName, avatarUrl: avatar }, owner: isOwner(session) });
  });

  return { router, signInCallback };
}

module.exports = { createAuthRouter, getSession, isOwner, loginUrl, requireOwner, safeNext, fromOtherSite, OWNER_ID };
