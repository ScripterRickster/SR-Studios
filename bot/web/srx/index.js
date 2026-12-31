const path = require('node:path');
const express = require('express');
const { createCache } = require('./access');
const { createAlerts } = require('./alerts');
const { createSrxAuth } = require('./auth');
const { hashIp } = require('./crypto');
const createGameRouter = require('./gameApi');
const createPanelRouter = require('./panelApi');
const { createLimiters, isRateLimited } = require('./rateLimit');
const sendReleases = require('./releases');

// Sent with `root`, so folders above it starting with a dot (like the bot living in one) aren't taken for dotfiles
const PANEL_DIR = path.join(__dirname, '..', '..', '..', 'website', 'srx');
const PAGE_HEADERS = {
  'Cache-Control': 'no-cache',
  // Not no-referrer: same-origin requests then keep the Origin header that changes are checked against
  'Referrer-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': [
    "default-src 'self'",
    "img-src 'self' data: https://*.rbxcdn.com https://cdn.discordapp.com",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; '),
};

// The SRX Web Panel: its pages (/srx and /srx/admin), /srx/login and /srx/logout, the browser API (/api/srx) and the game
// server API (/api/srx/v1/game). People log in with the website's log-in (auth.js), so the website's auth router has to
// be mounted too, with `loginLimited(req, res)` (the panel's log-in rate limit). The staff alerts on Discord (`alerts`, see
// alerts.js) need the Discord client, their `discordCallback` at the callback of sign-ins with Discord, and their
// `handleInteraction` called when people press buttons there. The rest works without a bot, and nothing waits for it to be
// ready. `hostedNotice` shows the notice that the panel on the SR Studios website runs on free hosting and may be removed
// from it once the free usage limits run out, which copies hosted by others (standalone.js) don't show.
function createSrxRouter(client, { hostedNotice = false } = {}) {
  const router = express.Router();
  const limiters = createLimiters();
  const auth = createSrxAuth(limiters, { hostedNotice });
  const alerts = createAlerts({ client, limiters });
  // Universes game servers asked about that aren't connected. Connecting one takes it out straight away, as game servers
  // stop sending requests after being told their experience isn't connected.
  const unconnected = createCache(10_000);
  // What game servers' requests need to know about connected ones (see gameApi.js), like the hash of their key. Replacing a
  // key or disconnecting takes it out straight away.
  const connections = createCache(10_000);

  router.use('/api/srx/v1/game', createGameRouter(limiters, { unconnected, connections, alerts }));
  router.use(auth.router);
  router.get('/api/srx/releases', sendReleases);
  router.use('/api/srx', createPanelRouter(limiters, { unconnected, connections, alerts }));

  router.get(['/srx', '/srx/admin'], (req, res) => {
    if (isRateLimited(req, res, limiters.public, hashIp(req.ip), { source: 'web' }, { page: true })) return;
    res.set(PAGE_HEADERS).sendFile('index.html', { root: PANEL_DIR });
  });

  return { router, loginLimited: auth.loginLimited, alerts };
}

module.exports = { createSrxRouter };
