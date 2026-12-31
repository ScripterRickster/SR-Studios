const crypto = require('node:crypto');
const { escapeHtml } = require('../utils/format');
const { getBaseUrl } = require('../utils/verification');

const DISCORD_API = 'https://discord.com/api/v10';
// Discord only sends people back to redirect URLs registered for the app, so everyone who goes to Discord from the website
// (for Roblox verification, logging in to the website or connecting a channel for the SRX Web Panel's alerts) comes back to
// this one URL. It's the only one that needs registering.
const DISCORD_CALLBACK_PATH = '/verify/discord/callback';
const discordRedirectUri = () => `${getBaseUrl()}${DISCORD_CALLBACK_PATH}`;

const randomToken = () => crypto.randomBytes(32).toString('base64url');

function readCookie(req, name) {
  return req.headers.cookie
    ?.split(';')
    .map((cookie) => cookie.trim())
    .find((cookie) => cookie.startsWith(`${name}=`))
    ?.slice(name.length + 1);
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

// `prompt: 'consent'` shows Discord's authorization screen even to people who authorized the app before, so they can
// switch to another account there. `scope` is what to ask for: who they are, unless it says something else.
function discordAuthorizeUrl(state, { prompt = 'none', scope = 'identify' } = {}) {
  const params = new URLSearchParams({
    client_id: process.env.botclientid,
    response_type: 'code',
    redirect_uri: discordRedirectUri(),
    scope,
    state,
    prompt,
  });
  return `https://discord.com/oauth2/authorize?${params}`;
}

// Trades the OAuth code someone came back from Discord with for Discord's token response
const fetchDiscordToken = (code) =>
  postForm(`${DISCORD_API}/oauth2/token`, {
    client_id: process.env.botclientid,
    client_secret: process.env.botclientsecret,
    grant_type: 'authorization_code',
    code,
    redirect_uri: discordRedirectUri(),
  });

// Finishes a Discord sign-in: trades the OAuth code for the signed-in user's profile.
async function fetchDiscordUser(code) {
  const token = await fetchDiscordToken(code);
  return getWithToken(`${DISCORD_API}/users/@me`, token.access_token);
}

// A page in the website's style, with the same header (account button included) and footer as the static pages.
// `main` is trusted HTML for the page's <main> element.
function sendSitePage(res, status, { title, main }) {
  res.status(status).type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${escapeHtml(title)} | SR Studios</title>
  <link rel="icon" type="image/png" href="/images/Main_Logo.png">
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <header class="site-header">
    <a class="brand" href="/">
      <img src="/images/Main_Logo.png" alt="" width="36" height="36">
      <span>SR Studios</span>
    </a>
    <nav class="site-nav" aria-label="Main">
      <a href="/#about">About</a>
      <a href="/#products">Products</a>
      <a href="/#community">Community</a>
      <div class="account">
        <a class="account-button" href="/login" aria-label="Log in with Discord"><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="currentColor" d="M12 12a5 5 0 1 0 0-10 5 5 0 0 0 0 10Zm0 2c-4.4 0-8 2.2-8 5v1a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-1c0-2.8-3.6-5-8-5Z"/></svg></a>
      </div>
    </nav>
  </header>

  ${main}

  <footer class="site-footer">
    <p>© SR Studios. Not affiliated with Roblox Corporation or Discord Inc.</p>
    <nav aria-label="Legal">
      <a href="/privacy">Privacy Policy</a>
      <a href="/terms">Terms of Service</a>
      <a href="/license">Asset License</a>
      <a href="https://discord.gg/neTcS23xh7" target="_blank" rel="noopener">Discord</a>
      <a href="https://www.roblox.com/communities/35835030/S-R-Studios" target="_blank" rel="noopener">Roblox Group</a>
    </nav>
  </footer>

  <script src="/account.js" defer></script>
</body>
</html>`);
}

// A message page in the website's style. `actions` is trusted HTML for the buttons under the message.
function sendPage(res, status, { title, message, actions }) {
  const success = status < 400;
  sendSitePage(res, status, {
    title,
    main: `<main class="result">
    <div class="card result-card">
      <span class="result-icon ${success ? 'success' : 'error'}" aria-hidden="true">${success ? '✓' : '✕'}</span>
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(message)}</p>
      <div class="actions">
        ${actions}
        <a class="button button-outline" href="/">Home</a>
      </div>
    </div>
  </main>`,
  });
}

module.exports = {
  DISCORD_API,
  DISCORD_CALLBACK_PATH,
  randomToken,
  readCookie,
  postForm,
  getWithToken,
  discordAuthorizeUrl,
  fetchDiscordToken,
  fetchDiscordUser,
  sendSitePage,
  sendPage,
};
