const express = require('express');
const RobloxLink = require('../../models/RobloxLink');
const { sendPage } = require('../common');
const {
  OWNER_ID,
  getSession,
  isOwner,
  safeNext,
  fromOtherSite,
  loginOptions,
  onLinksChanged,
  publicIdentity,
  sendToLogin,
  endSession,
} = require('../auth');
const { hashIp } = require('./crypto');
const { isRateLimited } = require('./rateLimit');

const OWNER_LINK_TTL = 10 * 60 * 1000;
const PAGE_HEADERS = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };

// The Roblox account someone uses the SRX Web Panel with: the one they logged in to the website with, or the one linked
// to the Discord account they logged in with. Null without one.
function getSrxSession(req) {
  const session = getSession(req);
  const roblox = session?.roblox;
  if (!roblox) return null;
  return { robloxId: roblox.id, username: roblox.username, displayName: roblox.displayName, avatarUrl: roblox.avatarUrl, expiresAt: session.expiresAt };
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
// Goes up whenever the owner's link changes, so a lookup that was already running can't store the old link again
let ownerLinkGeneration = 0;
onLinksChanged(({ discordIds }) => {
  if (discordIds.has(OWNER_ID)) {
    ownerLink = null;
    ownerLinkGeneration += 1;
  }
});

// The Roblox account the website owner linked through verification
async function ownerRobloxId() {
  if (ownerLink && ownerLink.expiresAt > Date.now()) return ownerLink.robloxId;
  const generation = ownerLinkGeneration;
  const link = await RobloxLink.findOne({ discordId: OWNER_ID }, { robloxId: 1 }).lean();
  const robloxId = link?.robloxId ?? null;
  // The link changed while this lookup ran, so what it found may be gone: the owner check fails rather than use it
  if (generation !== ownerLinkGeneration) return null;
  ownerLink = { robloxId, expiresAt: Date.now() + OWNER_LINK_TTL };
  return robloxId;
}

// The SR Studios website owner: logged in with (or linked to) the owner's Discord account, or using the panel with a
// Roblox account that's in srxowners or linked to the owner's Discord account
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

// Rate limits a request from the browser: by Roblox account when there is one (reads and changes separately, unless it
// has a `limiter` of its own), otherwise by IP address. Answers it and returns true when it's over the limit.
function isBrowserRateLimited(req, res, limiters, session = getSrxSession(req), limiter = null) {
  if (!session) return isRateLimited(req, res, limiters.public, hashIp(req.ip), { source: 'web' });
  const reads = req.method === 'GET' || req.method === 'HEAD';
  return isRateLimited(req, res, limiter ?? (reads ? limiters.webRead : limiters.webWrite), session.robloxId, {
    source: 'web',
    robloxId: session.robloxId,
    robloxUsername: session.username,
  });
}

// Returns the router for /srx/login, /srx/logout and /api/srx/me, and `loginLimited(req, res)`, the log-in rate limit
// (by IP address), which the website's other log-in routes share. Logging in is the website's (auth.js): the panel uses
// the same log-in as the rest of the website. `hostedNotice` shows the notice about the hosted panel's free hosting
// limits, which is only for the SR Studios website itself.
function createSrxAuth(limiters, { hostedNotice = false } = {}) {
  const router = express.Router();
  const loginLimited = (req, res) =>
    isRateLimited(req, res, limiters.login, hashIp(req.ip), { source: 'web-login' }, { page: true });

  // Log in with Roblox, then go back to `next` in the panel
  router.get('/srx/login', (req, res) => {
    res.set(PAGE_HEADERS);
    if (loginLimited(req, res)) return;
    sendToLogin(res, 'roblox', panelPath(req.query.next));
  });

  router.post('/srx/logout', (req, res) => {
    res.set(PAGE_HEADERS);
    if (isRateLimited(req, res, limiters.public, hashIp(req.ip), { source: 'web' }, { page: true })) return;
    if (fromOtherSite(req)) {
      return sendPage(res, 403, {
        title: 'Not Logged Out',
        message: 'You can only log out on the website itself.',
        actions: '<a class="button" href="/srx">SRX Web Panel</a>',
      });
    }
    endSession(req, res);
    res.redirect(303, '/srx');
  });

  // Who's using the panel. `user` is their Roblox account (null without one), `primary` the account they logged in with
  // and `discord` their Discord account, if they have one.
  router.get('/api/srx/me', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const session = getSession(req);
    const srxSession = getSrxSession(req);
    if (isBrowserRateLimited(req, res, limiters, srxSession)) return;
    res.json({
      ...loginOptions(),
      primary: session?.primary ?? null,
      user: srxSession ? publicUser(srxSession) : null,
      discord: publicIdentity(session?.discord),
      siteOwner: await isSiteOwner(req, srxSession),
      discordId: session?.discord?.id ?? null,
      hostedNotice,
    });
  });

  return { router, loginLimited };
}

module.exports = { createSrxAuth, getSrxSession, isSiteOwner, isBrowserRateLimited };
