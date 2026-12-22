const crypto = require('node:crypto');
const express = require('express');
const RobloxLink = require('../models/RobloxLink');
const { getBaseUrl, verifyInAllGuilds } = require('../utils/verification');
const { markLinksChanged } = require('./auth');
const {
  randomToken,
  readCookie,
  postForm,
  getWithToken,
  discordAuthorizeUrl,
  fetchDiscordUser,
  sendPage: sendSitePage,
} = require('./common');

const ROBLOX_OAUTH = 'https://apis.roblox.com/oauth/v1';
const COOKIE = 'sr_verify';
const FLOW_TTL = 10 * 60 * 1000;
const MAX_FLOWS = 5000;

// In-progress verifications keyed by a random session ID kept in a cookie. Tying the flow to the browser
// that started it stops someone from sending their link to another person to link that person's Roblox account.
const flows = new Map();

function sendPage(res, status, title, message) {
  const actions =
    status < 400
      ? '<a class="button" href="https://discord.com/app" target="_blank" rel="noopener">Open Discord</a>'
      : '<a class="button" href="/verify">Try again</a>';
  sendSitePage(res, status, { title, message, actions });
}

const sendExpiredPage = (res) =>
  sendPage(res, 400, 'Verification Expired', 'This verification session is invalid or has expired. Please start again.');

function getFlow(req) {
  const sessionId = readCookie(req, COOKIE);
  const flow = sessionId && flows.get(sessionId);
  if (!flow || flow.expiresAt < Date.now() || req.query.state !== flow.state) return null;
  return { sessionId, flow };
}

function endFlow(res, sessionId) {
  flows.delete(sessionId);
  res.clearCookie(COOKIE, { path: '/verify' });
}

module.exports = function createVerificationRouter(client) {
  const router = express.Router();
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
    // ?relink=1 comes from /verify for members who are already linked
    flows.set(sessionId, { state, expiresAt: now + FLOW_TTL, chooseAccount: req.query.relink === '1' });
    res.cookie(COOKIE, sessionId, {
      httpOnly: true,
      secure: secureCookie,
      sameSite: 'lax',
      maxAge: FLOW_TTL,
      path: '/verify',
    });

    res.redirect(discordAuthorizeUrl(state));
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
      const discordUser = await fetchDiscordUser(req.query.code);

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
      // Otherwise Roblox goes straight on with whichever account is signed in, so a different one couldn't be linked
      if (flow.chooseAccount) params.set('prompt', 'select_account');
      res.redirect(`${ROBLOX_OAUTH}/authorize?${params}`);
    } catch (err) {
      console.error('Discord OAuth error:', err);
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

      const previous = await RobloxLink.findOne({ discordId: session.flow.discordId }).lean();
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
      // Log-ins on the website with either account pick up the new link
      markLinksChanged({ discordIds: [link.discordId], robloxIds: [link.robloxId, previous?.robloxId] });

      await verifyInAllGuilds(client, link, previous);
      sendPage(
        res,
        200,
        'Verified!',
        `Your Discord account is now linked to the Roblox account ${link.robloxUsername}. You can close this tab and head back to Discord.`
      );
    } catch (err) {
      console.error('Roblox OAuth error:', err);
      sendPage(res, 502, 'Verification Failed', 'Something went wrong while signing in with Roblox. Please try again.');
    }
  });

  return router;
};
