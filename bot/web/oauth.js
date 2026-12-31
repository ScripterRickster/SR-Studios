const crypto = require('node:crypto');
const { getBaseUrl, isDiscordLoginConfigured } = require('../utils/verification');
const {
  DISCORD_CALLBACK_PATH,
  randomToken,
  readCookie,
  postForm,
  getWithToken,
  discordAuthorizeUrl,
  fetchDiscordUser,
} = require('./common');
const { getAvatars } = require('./srx/access');
const { clip } = require('./srx/validate');

const ROBLOX_OAUTH = 'https://apis.roblox.com/oauth/v1';
// Roblox only sends people back to redirect URLs registered for the app, so every Roblox sign-in on the website
// (verification, logging in and linking accounts) comes back to this one URL, like Discord's do to DISCORD_CALLBACK_PATH
const ROBLOX_CALLBACK_PATH = '/verify/roblox/callback';
const ROBLOX_LOGIN_ENV = ['publicurl', 'robloxclientid', 'robloxclientsecret'];
const FLOW_TTL = 10 * 60 * 1000;
const MAX_FLOWS = 5000;
const ID = /^\d{1,20}$/;
const ROBLOX_USERNAME = /^[A-Za-z0-9_]{1,20}$/;
const DISCORD_AVATAR = /^(?:a_)?[a-f0-9]{32}$/;
// Roblox's image CDN. Pictures from anywhere else are looked up instead.
const ROBLOX_IMAGE = /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\/[^\s"'()\\<>]+$/i;

const isRobloxLoginConfigured = () => ROBLOX_LOGIN_ENV.every((key) => process.env[key]);

// The cookie of a sign-in on its way through Discord or Roblox only goes to that provider's callback
const PROVIDERS = {
  discord: { name: 'Discord', cookie: 'sr_oauth_discord', path: DISCORD_CALLBACK_PATH, isConfigured: isDiscordLoginConfigured },
  roblox: { name: 'Roblox', cookie: 'sr_oauth_roblox', path: ROBLOX_CALLBACK_PATH, isConfigured: isRobloxLoginConfigured },
};

// Sign-ins on their way through Discord or Roblox, keyed by a random ID kept in an HttpOnly cookie. Tying them to the
// browser that started them stops someone from sending their sign-in link to someone else.
const flows = new Map();

const cookieOptions = (path) => ({ httpOnly: true, secure: Boolean(getBaseUrl()?.startsWith('https://')), sameSite: 'lax', path });

function robloxAuthorizeUrl(flow, prompt) {
  const params = new URLSearchParams({
    client_id: process.env.robloxclientid,
    redirect_uri: `${getBaseUrl()}${ROBLOX_CALLBACK_PATH}`,
    scope: 'openid profile',
    response_type: 'code',
    state: flow.state,
    code_challenge: crypto.createHash('sha256').update(flow.codeVerifier).digest('base64url'),
    code_challenge_method: 'S256',
  });
  if (prompt) params.set('prompt', prompt);
  return `${ROBLOX_OAUTH}/authorize?${params}`;
}

// Starts signing in with `provider` ('discord' or 'roblox') and returns the URL to send the browser to, or null when
// too many sign-ins are in progress. The state starts with `prefix`, which tells the callbacks what the sign-in is for,
// and `data` comes back with it. `prompt` is passed on to Discord or Roblox, and `scope` to Discord, for asking it for
// something other than who's signing in.
function beginOAuth(res, provider, prefix, data, { prompt, scope } = {}) {
  const now = Date.now();
  for (const [id, flow] of flows) {
    if (flow.expiresAt < now) flows.delete(id);
  }
  if (flows.size >= MAX_FLOWS) return null;

  const id = randomToken();
  const flow = { ...data, provider, state: `${prefix}${randomToken()}`, codeVerifier: randomToken(), expiresAt: now + FLOW_TTL };
  flows.set(id, flow);
  const { cookie, path } = PROVIDERS[provider];
  res.cookie(cookie, id, { ...cookieOptions(path), maxAge: FLOW_TTL });
  return provider === 'discord' ? discordAuthorizeUrl(flow.state, { prompt, scope }) : robloxAuthorizeUrl(flow, prompt);
}

// The sign-in coming back to `provider`'s callback, if this browser started it and it hasn't expired, otherwise null.
// Each one can only come back once.
function finishOAuth(req, res, provider) {
  const { cookie, path } = PROVIDERS[provider];
  const id = readCookie(req, cookie);
  const flow = id ? flows.get(id) : undefined;
  if (id) flows.delete(id);
  res.clearCookie(cookie, cookieOptions(path));
  if (!flow || flow.provider !== provider || flow.expiresAt < Date.now() || req.query.state !== flow.state) return null;
  return flow;
}

function discordAvatarUrl(id, avatar) {
  if (!ID.test(id)) return null;
  if (typeof avatar === 'string' && DISCORD_AVATAR.test(avatar)) return `https://cdn.discordapp.com/avatars/${id}/${avatar}.png?size=64`;
  // the default avatar Discord shows for accounts without one
  return `https://cdn.discordapp.com/embed/avatars/${Number((BigInt(id) >> 22n) % 6n)}.png`;
}

// A Discord account as the website shows it, from Discord's API or from discord.js
function discordIdentity(user) {
  const id = String(user.id);
  const username = String(user.username || id);
  return { id, username, displayName: String(user.global_name || user.globalName || username), avatarUrl: discordAvatarUrl(id, user.avatar) };
}

// The avatar Roblox sent with a sign-in, or the one from Roblox's thumbnails API
async function robloxAvatarUrl(robloxId, picture) {
  if (typeof picture === 'string' && ROBLOX_IMAGE.test(picture)) return picture;
  const avatars = await getAvatars([Number(robloxId)]).catch(() => null);
  return avatars?.get(Number(robloxId)) ?? null;
}

// The Roblox account of a Discord <-> Roblox link as the website shows it, or null if the link has no valid Roblox ID
async function robloxIdentityFromLink(link) {
  const id = String(link.robloxId ?? '');
  if (!ID.test(id)) return null;
  const username = ROBLOX_USERNAME.test(link.robloxUsername ?? '') ? link.robloxUsername : id;
  return { id, username, displayName: clip(link.robloxDisplayName, 50) || username, avatarUrl: await robloxAvatarUrl(id) };
}

// Finishes a sign-in: trades the OAuth code for the account that signed in
async function fetchOAuthUser(provider, code, flow) {
  if (provider === 'discord') {
    const user = await fetchDiscordUser(code);
    if (!ID.test(String(user?.id ?? ''))) throw new Error('Discord user response has no valid "id"');
    return discordIdentity(user);
  }

  const token = await postForm(`${ROBLOX_OAUTH}/token`, {
    client_id: process.env.robloxclientid,
    client_secret: process.env.robloxclientsecret,
    grant_type: 'authorization_code',
    code,
    code_verifier: flow.codeVerifier,
  });
  const user = await getWithToken(`${ROBLOX_OAUTH}/userinfo`, token.access_token);
  const id = String(user?.sub ?? '');
  if (!ID.test(id)) throw new Error('Roblox userinfo response has no valid "sub"');
  const username = ROBLOX_USERNAME.test(user.preferred_username ?? '') ? user.preferred_username : id;
  return { id, username, displayName: clip(user.nickname || user.name, 50) || username, avatarUrl: await robloxAvatarUrl(id, user.picture) };
}

module.exports = {
  ROBLOX_CALLBACK_PATH,
  PROVIDERS,
  isRobloxLoginConfigured,
  beginOAuth,
  finishOAuth,
  fetchOAuthUser,
  discordIdentity,
  discordAvatarUrl,
  robloxIdentityFromLink,
};
