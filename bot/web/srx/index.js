const path = require('node:path');
const express = require('express');
const { createSrxAuth } = require('./auth');
const { hashIp } = require('./crypto');
const createGameRouter = require('./gameApi');
const createPanelRouter = require('./panelApi');
const { createLimiters, isRateLimited } = require('./rateLimit');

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

// The SRX Web Panel: its pages (/srx and /srx/admin), logging in with Roblox, the browser API (/api/srx) and the game
// server API (/api/srx/v1/game). `robloxCallback` is for log-ins coming back to /verify/roblox/callback, and is null
// when logging in with Roblox isn't set up. None of it needs the Discord client, so it works before the bot is ready.
function createSrxRouter(client) {
  const router = express.Router();
  const limiters = createLimiters();
  const auth = createSrxAuth(limiters);

  router.use('/api/srx/v1/game', createGameRouter(limiters));
  router.use(auth.router);
  router.use('/api/srx', createPanelRouter(limiters));

  router.get(['/srx', '/srx/admin'], (req, res) => {
    if (isRateLimited(req, res, limiters.public, hashIp(req.ip), { source: 'web' }, { page: true })) return;
    res.set(PAGE_HEADERS).sendFile('index.html', { root: PANEL_DIR });
  });

  return { router, robloxCallback: auth.robloxCallback };
}

module.exports = { createSrxRouter };
