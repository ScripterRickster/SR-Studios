const crypto = require('node:crypto');
const { escapeHtml } = require('../utils/format');
const { getBaseUrl } = require('../utils/verification');

const DISCORD_API = 'https://discord.com/api/v10';
// Discord only sends people back to redirect URLs registered for the app, so every Discord sign-in on the website
// (Roblox verification and ticket transcripts) comes back to this one URL. It's the only one that needs registering.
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

function discordAuthorizeUrl(state) {
  const params = new URLSearchParams({
    client_id: process.env.botclientid,
    response_type: 'code',
    redirect_uri: discordRedirectUri(),
    scope: 'identify',
    state,
    prompt: 'none',
  });
  return `https://discord.com/oauth2/authorize?${params}`;
}

// Finishes a Discord sign-in: trades the OAuth code for the signed-in user's profile.
async function fetchDiscordUser(code) {
  const token = await postForm(`${DISCORD_API}/oauth2/token`, {
    client_id: process.env.botclientid,
    client_secret: process.env.botclientsecret,
    grant_type: 'authorization_code',
    code,
    redirect_uri: discordRedirectUri(),
  });
  return getWithToken(`${DISCORD_API}/users/@me`, token.access_token);
}

// A message page in the website's style. `actions` is trusted HTML for the buttons under the message.
function sendPage(res, status, { title, message, actions }) {
  const success = status < 400;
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
  </header>

  <main class="result">
    <div class="card result-card">
      <span class="result-icon ${success ? 'success' : 'error'}" aria-hidden="true">${success ? '✓' : '✕'}</span>
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(message)}</p>
      <div class="actions">
        ${actions}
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

module.exports = {
  DISCORD_CALLBACK_PATH,
  randomToken,
  readCookie,
  postForm,
  getWithToken,
  discordAuthorizeUrl,
  fetchDiscordUser,
  sendPage,
};
