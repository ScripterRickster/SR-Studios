const crypto = require('node:crypto');
const express = require('express');
const RobloxLink = require('../models/RobloxLink');
const { getBaseUrl, verifyInAllGuilds } = require('../utils/verification');

const DISCORD_API = 'https://discord.com/api/v10';
const ROBLOX_OAUTH = 'https://apis.roblox.com/oauth/v1';
const COOKIE = 'sr_verify';
const FLOW_TTL = 10 * 60 * 1000;
const MAX_FLOWS = 5000;

// In-progress verifications keyed by a random session ID kept in a cookie. Tying the flow to the browser
// that started it stops someone from sending their link to another person to link that person's Roblox account.
const flows = new Map();

const randomToken = () => crypto.randomBytes(32).toString('base64url');

const escapeHtml = (text) =>
  String(text).replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
  );

function sendPage(res, status, title, message) {
  const success = status < 400;
  const action = success
    ? '<a class="button" href="https://discord.com/app">Open Discord</a>'
    : '<a class="button" href="/verify">Try again</a>';

  res.status(status).type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)} | SR Studios Bot</title>
  <link rel="icon" type="image/png" href="/images/Main_Logo.png">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <header class="site-header">
    <a class="brand" href="/">
      <img src="/images/Main_Logo.png" alt="" width="36" height="36">
      <span>SR Studios</span>
    </a>
  </header>

  <main class="result">
    <div class="card result-card">
      <span class="result-icon ${success ? 'success' : 'error'}" aria-hidden="true">${success ? '✓' : '✕'}</span>
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(message)}</p>
      <div class="actions">
        ${action}
        <a class="button button-outline" href="/">Home</a>
      </div>
    </div>
  </main>

  <footer class="site-footer">
    <p>© SR Studios. Not affiliated with Roblox Corporation or Discord Inc.</p>
    <nav aria-label="Legal">
      <a href="/privacy">Privacy Policy</a>
      <a href="/terms">Terms of Service</a>
      <a href="/license">Asset License</a>
    </nav>
  </footer>
</body>
</html>`);
}

const sendExpiredPage = (res) =>
  sendPage(res, 400, 'Verification Expired', 'This verification session is invalid or has expired. Please start again.');

function getFlow(req) {
  const sessionId = req.headers.cookie
    ?.split(';')
    .map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(`${COOKIE}=`))
    ?.slice(COOKIE.length + 1);
  const flow = sessionId && flows.get(sessionId);
  if (!flow || flow.expiresAt < Date.now() || req.query.state !== flow.state) return null;
  return { sessionId, flow };
}

function endFlow(res, sessionId) {
  flows.delete(sessionId);
  res.clearCookie(COOKIE, { path: '/verify' });
}

async function postForm(url, params) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(params),
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`POST ${url} failed with ${res.status}: ${await res.text()}`);
  return res.json();
}

async function getWithToken(url, accessToken) {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`GET ${url} failed with ${res.status}`);
  return res.json();
}

module.exports = function createVerificationRouter(client) {
  const router = express.Router();
  const discordRedirectUri = `${getBaseUrl()}/verify/discord/callback`;
  const robloxRedirectUri = `${getBaseUrl()}/verify/roblox/callback`;
  const secureCookie = getBaseUrl().startsWith('https://');

  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
    next();
  });

  // Step 1: sign in with Discord so we know which Discord account is being linked.
  router.get('/', (req, res) => {
    const now = Date.now();
    for (const [id, flow] of flows) {
      if (flow.expiresAt < now) flows.delete(id);
    }
    if (flows.size >= MAX_FLOWS) {
      return sendPage(res, 503, 'Try Again Later', 'Too many verifications are in progress. Please try again in a few minutes.');
    }

    const sessionId = randomToken();
    const state = randomToken();
    flows.set(sessionId, { state, expiresAt: now + FLOW_TTL });
    res.cookie(COOKIE, sessionId, {
      httpOnly: true,
      secure: secureCookie,
      sameSite: 'lax',
      maxAge: FLOW_TTL,
      path: '/verify',
    });

    const params = new URLSearchParams({
      client_id: process.env.botclientid,
      response_type: 'code',
      redirect_uri: discordRedirectUri,
      scope: 'identify',
      state,
      prompt: 'none',
    });
    res.redirect(`https://discord.com/oauth2/authorize?${params}`);
  });

  // Step 2: back from Discord, now sign in with Roblox.
  router.get('/discord/callback', async (req, res) => {
    const session = getFlow(req);
    if (!session) return sendExpiredPage(res);
    if (typeof req.query.code !== 'string') {
      endFlow(res, session.sessionId);
      return sendPage(res, 400, 'Verification Cancelled', 'Discord sign-in was cancelled. You can try again whenever you are ready.');
    }

    try {
      const token = await postForm(`${DISCORD_API}/oauth2/token`, {
        client_id: process.env.botclientid,
        client_secret: process.env.botclientsecret,
        grant_type: 'authorization_code',
        code: req.query.code,
        redirect_uri: discordRedirectUri,
      });
      const discordUser = await getWithToken(`${DISCORD_API}/users/@me`, token.access_token);

      const { flow } = session;
      flow.discordId = discordUser.id;
      flow.state = randomToken();
      flow.codeVerifier = randomToken();

      const params = new URLSearchParams({
        client_id: process.env.robloxclientid,
        redirect_uri: robloxRedirectUri,
        scope: 'openid profile',
        response_type: 'code',
        state: flow.state,
        code_challenge: crypto.createHash('sha256').update(flow.codeVerifier).digest('base64url'),
        code_challenge_method: 'S256',
      });
      res.redirect(`${ROBLOX_OAUTH}/authorize?${params}`);
    } catch (err) {
      console.error('❌ Discord OAuth error:', err);
      endFlow(res, session.sessionId);
      sendPage(res, 502, 'Verification Failed', 'Something went wrong while signing in with Discord. Please try again.');
    }
  });

  // Step 3: back from Roblox, save the link and hand out roles.
  router.get('/roblox/callback', async (req, res) => {
    const session = getFlow(req);
    if (!session?.flow.discordId) return sendExpiredPage(res);
    endFlow(res, session.sessionId);
    if (typeof req.query.code !== 'string') {
      return sendPage(res, 400, 'Verification Cancelled', 'Roblox sign-in was cancelled. You can try again whenever you are ready.');
    }

    try {
      const token = await postForm(`${ROBLOX_OAUTH}/token`, {
        client_id: process.env.robloxclientid,
        client_secret: process.env.robloxclientsecret,
        grant_type: 'authorization_code',
        code: req.query.code,
        code_verifier: session.flow.codeVerifier,
      });
      const robloxUser = await getWithToken(`${ROBLOX_OAUTH}/userinfo`, token.access_token);
      if (!robloxUser.sub) throw new Error('Roblox userinfo response is missing "sub"');

      const link = await RobloxLink.findOneAndUpdate(
        { discordId: session.flow.discordId },
        {
          robloxId: robloxUser.sub,
          robloxUsername: robloxUser.preferred_username,
          robloxDisplayName: robloxUser.nickname,
          verifiedAt: new Date(),
        },
        { new: true, upsert: true }
      ).lean();

      await verifyInAllGuilds(client, link);
      sendPage(
        res,
        200,
        'Verified!',
        `Your Discord account is now linked to the Roblox account ${link.robloxUsername}. You can close this tab and head back to Discord.`
      );
    } catch (err) {
      console.error('❌ Roblox OAuth error:', err);
      sendPage(res, 502, 'Verification Failed', 'Something went wrong while signing in with Roblox. Please try again.');
    }
  });

  return router;
};
