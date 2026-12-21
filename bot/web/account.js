const crypto = require('node:crypto');
const express = require('express');
const RobloxLink = require('../models/RobloxLink');
const { escapeHtml } = require('../utils/format');
const { robloxProfileUrl, verifyInAllGuilds, unverifyInAllGuilds } = require('../utils/verification');
const { randomToken, sendPage, sendSitePage } = require('./common');
const { getSession, safeNext, fromOtherSite, loginOptions, markLinksChanged, discordProfile, findRobloxLink } = require('./auth');
const oauth = require('./oauth');

// Linking an account comes back to the same callbacks as verification and log-ins, so its state is tagged to tell it apart
const LINK_PREFIX = 'link-';
const CONFIRM_TTL = 5 * 60 * 1000;
const PAGE_HEADERS = {
  'Cache-Control': 'no-store',
  // Not no-referrer: same-origin requests then keep the Origin header that changes are checked against
  'Referrer-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': [
    "default-src 'self'",
    "img-src 'self' data: https://cdn.discordapp.com https://*.rbxcdn.com",
    "script-src 'self'",
    "style-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "base-uri 'none'",
  ].join('; '),
};
const SITE = 'http://site.invalid';
const OTHER = { discord: 'roblox', roblox: 'discord' };

const DISCORD_LOGO =
  'M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03ZM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418Zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418Z';
// Roblox's tilted square
const ROBLOX_LOGO = 'M5.5 1.5 22.5 5.5 18.5 22.5 1.5 18.5ZM10.2 9.2 9.2 13.8 13.8 14.8 14.8 10.2Z';
const logo = (path, rule = 'nonzero') =>
  `<svg class="brand-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" focusable="false"><path fill="currentColor" fill-rule="${rule}" d="${path}"/></svg>`;
const LOGOS = { discord: logo(DISCORD_LOGO), roblox: logo(ROBLOX_LOGO, 'evenodd') };

// Messages shown on /account after a change, picked by the `status` in its address (nothing from the address is shown)
const STATUS = {
  'roblox-linked': ['success', 'Your Roblox account is linked. In the SR Studios Discord server, your Discord account now has the verified roles and your Roblox username as its nickname.'],
  'roblox-changed': ['success', 'Your linked Roblox account was changed. Your nickname in the SR Studios Discord server now follows the new account.'],
  'discord-linked': ['success', 'Your Discord account is linked. In the SR Studios Discord server, it now has the verified roles and your Roblox username as its nickname.'],
  'discord-changed': ['success', 'Your linked Discord account was changed. In the SR Studios Discord server, the old account was unverified and the new one was verified.'],
  refreshed: ['success', 'These accounts were already linked. Their roles and nickname in the SR Studios Discord server were brought up to date.'],
  unlinked: ['success', 'Your accounts were unlinked, and the Discord account was unverified in the SR Studios Discord server.'],
  'not-linked': ['error', "There's no linked account to unlink."],
  expired: ['error', 'That confirmation expired or was already used, so nothing was changed.'],
};

const discordName = (identity) => `@${identity.username}`;
const linkedRobloxName = (link) => link.robloxUsername || link.robloxId;

// What linking `identity` (an account that just signed in) to the session's account would change. A plan replaces an
// existing link (`replaces`: the Discord account was linked to another Roblox account) or removes one (`removes`: the
// Discord account the Roblox account was linked to), which have to be confirmed first. `fingerprint` is checked again
// when it's confirmed, in case the links changed in the meantime.
async function planLink(client, session, identity) {
  if (session.primary === 'discord') {
    const { discord } = session;
    const current = await RobloxLink.findOne({ discordId: discord.id }).lean();
    const replaces = current && current.robloxId !== identity.id ? current : null;
    return {
      kind: 'link',
      primary: 'discord',
      discord,
      roblox: identity,
      replaces,
      removes: null,
      status: replaces ? 'roblox-changed' : current ? 'refreshed' : 'roblox-linked',
      fingerprint: JSON.stringify(['link', discord.id, identity.id, current?.robloxId ?? null]),
    };
  }

  const { roblox } = session;
  const [current, latest] = await Promise.all([RobloxLink.findOne({ discordId: identity.id }).lean(), findRobloxLink(roblox.id)]);
  const replaces = current && current.robloxId !== roblox.id ? current : null;
  const removes = latest && latest.discordId !== identity.id ? latest : null;
  return {
    kind: 'link',
    primary: 'roblox',
    discord: identity,
    roblox,
    replaces,
    removes,
    removedDiscord: removes ? await discordProfile(client, removes.discordId) : null,
    status: removes ? 'discord-changed' : current?.robloxId === roblox.id ? 'refreshed' : 'discord-linked',
    fingerprint: JSON.stringify(['link', identity.id, roblox.id, current?.robloxId ?? null, latest?.discordId ?? null]),
  };
}

// Unlinking the session's linked account. Null when there's nothing to unlink.
async function planUnlink(client, session) {
  const link =
    session.primary === 'discord'
      ? await RobloxLink.findOne({ discordId: session.discord.id }).lean()
      : await findRobloxLink(session.roblox.id);
  if (!link) return null;
  return {
    kind: 'unlink',
    primary: session.primary,
    discord: session.primary === 'discord' ? session.discord : await discordProfile(client, link.discordId),
    roblox: session.primary === 'roblox' ? session.roblox : { id: link.robloxId, username: linkedRobloxName(link) },
    replaces: null,
    removes: link,
    status: 'unlinked',
    fingerprint: JSON.stringify(['unlink', link.discordId, link.robloxId]),
  };
}

// Makes the change in the database, then in every Discord server the bot shares with the accounts, like /force_unlink
// and /verify do: unlinked accounts lose the verified roles (and a nickname that's still the Roblox username), and
// linked ones get the verified roles and the Roblox username as their nickname
async function applyPlan(client, plan) {
  const changed = { discordIds: [plan.discord.id], robloxIds: [plan.roblox.id] };
  let removed = null;
  let link = null;
  let previous = null;
  try {
    if (plan.removes) {
      removed = await RobloxLink.findOneAndDelete({ discordId: plan.removes.discordId, robloxId: plan.removes.robloxId }).lean();
      if (removed) changed.discordIds.push(removed.discordId);
    }
    if (plan.kind === 'link') {
      previous = await RobloxLink.findOne({ discordId: plan.discord.id }).lean();
      if (previous) changed.robloxIds.push(previous.robloxId);
      link = await RobloxLink.findOneAndUpdate(
        { discordId: plan.discord.id },
        {
          robloxId: plan.roblox.id,
          robloxUsername: plan.roblox.username,
          robloxDisplayName: plan.roblox.displayName,
          verifiedAt: new Date(),
        },
        { new: true, upsert: true }
      ).lean();
    }
  } finally {
    // Even when only part of it was made
    markLinksChanged(changed);
  }

  if (!client) return;
  if (removed) {
    await unverifyInAllGuilds(client, removed.discordId, removed, {
      moderator: `<@${removed.discordId}> (on the website)`,
      reason: 'Unlinked on the website',
    });
  }
  if (link) await verifyInAllGuilds(client, link, previous);
}

// What a plan that needs confirming changes, in words
function describe(plan) {
  const discord = discordName(plan.discord);
  const roblox = plan.roblox.username;
  if (plan.kind === 'unlink') {
    const roles = `In the SR Studios Discord server, ${discord} loses the verified roles and gets the unverified role, and its nickname is reset if it's still ${roblox}.`;
    if (plan.primary === 'discord') {
      return {
        title: 'Unlink Your Roblox Account?',
        button: 'Unlink',
        danger: true,
        points: [
          `Your Discord account ${discord} will no longer be linked to the Roblox account ${roblox}.`,
          roles,
          "Until you link a Roblox account again, the SRX Web Panel won't be available when you log in with Discord.",
        ],
      };
    }
    return {
      title: 'Unlink Your Discord Account?',
      button: 'Unlink',
      danger: true,
      points: [
        `The Discord account ${discord} will no longer be linked to your Roblox account ${roblox}.`,
        roles,
        "Until you connect a Discord account again, your tickets won't be available when you log in with Roblox.",
      ],
    };
  }

  if (plan.primary === 'discord') {
    return {
      title: 'Change Your Linked Roblox Account?',
      button: `Link ${roblox}`,
      points: [
        `Your Discord account ${discord} will be linked to the Roblox account ${roblox} instead of ${linkedRobloxName(plan.replaces)}.`,
        `In the SR Studios Discord server, ${discord} keeps the verified roles and its nickname changes to ${roblox}.`,
        `When you log in with Discord, the SRX Web Panel will use ${roblox}.`,
      ],
    };
  }

  const points = [];
  if (plan.removes) {
    points.push(
      `The Discord account ${discordName(plan.removedDiscord)} will be unlinked from your Roblox account ${roblox}. In the SR Studios Discord server, it loses the verified roles and gets the unverified role, and its nickname is reset if it's still ${roblox}.`
    );
  }
  if (plan.replaces) {
    points.push(`The Discord account ${discord} is linked to the Roblox account ${linkedRobloxName(plan.replaces)} right now. That link will be replaced.`);
  }
  points.push(`${discord} will be linked to ${roblox}. In the SR Studios Discord server, it gets the verified roles and its nickname changes to ${roblox}.`);
  if (plan.removes) points.push(`When you log in with Roblox, your tickets will be the ones of ${discord}.`);
  return plan.removes
    ? { title: 'Change Your Linked Discord Account?', button: `Change to ${discord}`, points }
    : { title: 'Link This Discord Account?', button: `Link ${discord}`, points };
}

// Where to go once a change is made: back to `next`, or to /account with a message
const doneUrl = (next, status) => (new URL(next, SITE).pathname === '/account' ? `/account?status=${status}` : next);

// Whether a confirmation token is the one that was handed out, without giving away how much of it matched
function sameToken(given, expected) {
  if (typeof given !== 'string') return false;
  const hash = (value) => crypto.createHash('sha256').update(value).digest();
  return crypto.timingSafeEqual(hash(given), hash(expected));
}

const currentPending = (session) => (session?.pending && session.pending.expiresAt > Date.now() ? session.pending : null);

// ---------- pages ----------

function statusMessage(key) {
  if (typeof key !== 'string' || !Object.hasOwn(STATUS, key)) return '';
  const [kind, message] = STATUS[key];
  return `<p class="linked-status linked-status-${kind}" role="${kind === 'error' ? 'alert' : 'status'}">${escapeHtml(message)}</p>`;
}

function identityHtml(identity, provider) {
  const avatar = identity.avatarUrl
    ? `<img class="linked-avatar" src="${escapeHtml(identity.avatarUrl)}" alt="" width="48" height="48">`
    : `<span class="linked-avatar linked-avatar-empty" aria-hidden="true">${escapeHtml(identity.displayName.slice(0, 1).toUpperCase())}</span>`;
  const name =
    provider === 'roblox'
      ? `<a href="${escapeHtml(robloxProfileUrl(identity.id))}" target="_blank" rel="noopener">${escapeHtml(identity.displayName)}</a>`
      : escapeHtml(identity.displayName);
  return `<div class="linked-identity">${avatar}<div><strong>${name}</strong><span>@${escapeHtml(identity.username)}</span></div></div>`;
}

function accountCard(session, provider) {
  const identity = session[provider];
  const { name } = oauth.PROVIDERS[provider];
  const primary = session.primary === provider;
  let badge = '<span class="badge badge-grey">Not linked</span>';
  if (primary) badge = '<span class="badge badge-blue">Logged in</span>';
  else if (identity) badge = '<span class="badge badge-green">Linked</span>';

  const body = identity
    ? identityHtml(identity, provider)
    : `<p class="linked-note">No ${name} account is linked to your ${oauth.PROVIDERS[session.primary].name} account.</p>`;
  let actions = '';
  if (primary) {
    actions = `<p class="linked-note">You logged in with this account.</p>`;
  } else {
    const options = loginOptions();
    const canLink = provider === 'discord' ? options.discordLoginAvailable : options.robloxLoginAvailable;
    let label = provider === 'discord' ? 'Connect Discord account' : 'Link Roblox account';
    if (identity) label = `Change linked ${name} account`;
    const buttons = [
      canLink ? `<a class="button button-small" href="/account/link/${provider}">${label}</a>` : '',
      identity ? '<a class="button button-small button-outline" href="/account/unlink">Unlink</a>' : '',
    ].join('');
    actions = `${buttons ? `<div class="linked-actions">${buttons}</div>` : ''}${
      canLink ? '' : `<p class="linked-note">Linking a ${name} account isn't available right now.</p>`
    }`;
  }
  return `<section class="card linked-card" aria-labelledby="linked-${provider}">
        <div class="linked-card-head">${LOGOS[provider]}<h2 id="linked-${provider}">${name}</h2>${badge}</div>
        ${body}
        ${actions}
      </section>`;
}

function accountPage(session, status) {
  const order = [session.primary, OTHER[session.primary]];
  return `<main class="linked">
    <h1>Linked Accounts</h1>
    <p class="linked-intro">You're logged in with your ${oauth.PROVIDERS[session.primary].name} account. Linking your Discord and Roblox accounts verifies you in the SR Studios Discord server, shows your tickets when you log in with Roblox, and lets you use the SRX Web Panel when you log in with Discord.</p>
    ${statusMessage(status)}
    <div class="linked-cards">
      ${order.map((provider) => accountCard(session, provider)).join('')}
    </div>
    <p class="linked-fine">Linking here works like /verify in our Discord server: the linked Discord account gets the verified roles there, with your Roblox username as its nickname. Unlinking takes them away again. Changes that replace or remove a link are only made after you confirm them.</p>
    <form class="linked-logout" method="post" action="/logout?next=%2Faccount">
      <button class="button button-small button-outline" type="submit">Log out</button>
    </form>
  </main>`;
}

function loginPage(status) {
  const { discordLoginAvailable, robloxLoginAvailable } = loginOptions();
  const buttons = [
    discordLoginAvailable ? `<a class="button button-discord" href="/login?next=%2Faccount">${LOGOS.discord}Log in with Discord</a>` : '',
    robloxLoginAvailable ? `<a class="button button-roblox" href="/login/roblox?next=%2Faccount">${LOGOS.roblox}Log in with Roblox</a>` : '',
  ].join('');
  return `<main class="linked">
    <h1>Linked Accounts</h1>
    <p class="linked-intro">Log in with Discord or Roblox to see the account linked to it, and to link, change or unlink one.</p>
    ${statusMessage(status)}
    <div class="card linked-login">
      ${buttons || "<p>Logging in isn't available right now. Please try again later.</p>"}
    </div>
  </main>`;
}

function confirmPage(pending) {
  const { title, points, button, danger } = describe(pending.plan);
  return `<main class="linked">
    <div class="card linked-confirm">
      <h1>${escapeHtml(title)}</h1>
      <ul class="linked-changes">
        ${points.map((point) => `<li>${escapeHtml(point)}</li>`).join('\n        ')}
      </ul>
      <form class="linked-actions" method="post" action="/account/confirm">
        <input type="hidden" name="token" value="${escapeHtml(pending.token)}">
        <button class="button${danger ? ' button-danger' : ''}" type="submit">${escapeHtml(button)}</button>
        <a class="button button-outline" href="${escapeHtml(pending.next)}">Cancel</a>
      </form>
      <p class="linked-fine">Nothing changes until you confirm. This expires in 5 minutes.</p>
    </div>
  </main>`;
}

// The /account pages: the Discord and Roblox accounts of a log-in, and linking, changing and unlinking the other one.
// Changes are made in the SR Studios Discord server too, like /verify and /force_unlink make them. Returns the router
// and `discordCallback` and `robloxCallback`, which take the sign-ins of accounts being linked when they come back to
// the Discord and Roblox callbacks. `loginLimited(req, res)` answers requests over the log-in rate limit.
function createAccountRouter(client, { loginLimited = () => false } = {}) {
  const router = express.Router();
  const sendError = (res, status, title, message) =>
    sendPage(res, status, { title, message, actions: '<a class="button" href="/account">Linked accounts</a>' });

  router.get('/account', (req, res) => {
    res.set(PAGE_HEADERS);
    const session = getSession(req);
    sendSitePage(res, 200, {
      title: 'Linked Accounts',
      main: session ? accountPage(session, req.query.status) : loginPage(req.query.status),
    });
  });

  // Link (or change) the account on the other side of the log-in: a fresh sign-in where another account can be picked
  router.get('/account/link/:provider', (req, res) => {
    res.set(PAGE_HEADERS);
    const { provider } = req.params;
    if (!Object.hasOwn(oauth.PROVIDERS, provider)) return sendError(res, 404, 'Page Not Found', "This page doesn't exist.");
    const session = getSession(req);
    if (!session) return res.redirect('/account');
    const { name } = oauth.PROVIDERS[provider];
    if (session.primary === provider) {
      const other = oauth.PROVIDERS[OTHER[provider]].name;
      return sendError(res, 400, `Logged In With ${name}`, `You logged in with this ${name} account. To link a different ${name} account to your ${other} account, log in with ${other} instead.`);
    }
    if (loginLimited(req, res)) return;
    const options = loginOptions();
    if (!(provider === 'discord' ? options.discordLoginAvailable : options.robloxLoginAvailable)) {
      return sendError(res, 503, 'Linking Unavailable', `Linking a ${name} account isn't available right now. Please try again later.`);
    }

    const next = typeof req.query.next === 'string' ? safeNext(req.query.next) : '/account';
    // Both would otherwise go straight on with the account that's signed in there
    const prompt = provider === 'discord' ? 'consent' : 'select_account';
    const url = oauth.beginOAuth(res, provider, LINK_PREFIX, { session, next }, { prompt });
    if (!url) return sendError(res, 503, 'Try Again Later', 'Too many sign-ins are in progress. Please try again in a few minutes.');
    res.redirect(url);
  });

  // Sign-ins of accounts being linked. Other sign-ins (verification's) are passed on.
  const linkCallback = (provider) => {
    const { name } = oauth.PROVIDERS[provider];
    return async (req, res, next) => {
      if (typeof req.query.state !== 'string' || !req.query.state.startsWith(LINK_PREFIX)) return next();
      res.set(PAGE_HEADERS);
      if (loginLimited(req, res)) return;

      const flow = oauth.finishOAuth(req, res, provider);
      const session = getSession(req);
      // Only the log-in that started it, in the browser that started it
      if (!flow || !session || flow.session !== session) {
        return sendError(res, 400, 'Link Expired', 'This link is invalid or has expired. Please start again from your linked accounts.');
      }
      if (typeof req.query.code !== 'string') {
        return sendError(res, 400, 'Linking Cancelled', `Linking a ${name} account was cancelled, so nothing was changed.`);
      }

      try {
        const plan = await planLink(client, session, await oauth.fetchOAuthUser(provider, req.query.code, flow));
        if (plan.replaces || plan.removes) {
          session.pending = { token: randomToken(), plan, next: flow.next, expiresAt: Date.now() + CONFIRM_TTL };
          return res.redirect('/account/confirm');
        }
        await applyPlan(client, plan);
        res.redirect(doneUrl(flow.next, plan.status));
      } catch (err) {
        console.error(`Linking a ${name} account failed:`, err.message);
        sendError(res, 502, 'Linking Failed', `Something went wrong while linking your ${name} account. Please try again.`);
      }
    };
  };

  router.get('/account/unlink', async (req, res) => {
    res.set(PAGE_HEADERS);
    const session = getSession(req);
    if (!session) return res.redirect('/account');
    if (loginLimited(req, res)) return;
    try {
      const plan = await planUnlink(client, session);
      if (!plan) return res.redirect('/account?status=not-linked');
      session.pending = { token: randomToken(), plan, next: '/account', expiresAt: Date.now() + CONFIRM_TTL };
      res.redirect('/account/confirm');
    } catch (err) {
      console.error('Unlinking error:', err.message);
      sendError(res, 502, 'Something Went Wrong', "Your linked account couldn't be looked up. Please try again.");
    }
  });

  // Changes that replace or remove a link wait here for a yes
  router.get('/account/confirm', (req, res) => {
    res.set(PAGE_HEADERS);
    const pending = currentPending(getSession(req));
    if (!pending) return res.redirect('/account?status=expired');
    sendSitePage(res, 200, { title: describe(pending.plan).title, main: confirmPage(pending) });
  });

  router.post('/account/confirm', express.urlencoded({ extended: false, limit: '2kb', parameterLimit: 5 }), async (req, res) => {
    res.set(PAGE_HEADERS);
    if (loginLimited(req, res)) return;
    if (fromOtherSite(req)) {
      return sendError(res, 403, 'Nothing Changed', 'Linked accounts can only be changed on this website itself.');
    }
    const session = getSession(req);
    const pending = currentPending(session);
    if (!pending || !sameToken(req.body?.token, pending.token)) {
      return sendError(res, 400, 'Confirmation Expired', 'This confirmation is invalid or has expired, so nothing was changed. Please start again.');
    }
    session.pending = null;

    try {
      const { plan } = pending;
      // Looked at again, in case the links changed since the confirmation was shown
      const current =
        plan.kind === 'unlink'
          ? await planUnlink(client, session)
          : await planLink(client, session, plan.primary === 'discord' ? plan.roblox : plan.discord);
      if (current?.fingerprint !== plan.fingerprint) {
        return sendError(res, 409, 'Nothing Changed', 'Your linked accounts changed since you were asked, so nothing was changed. Please start again.');
      }
      await applyPlan(client, current);
      res.redirect(303, doneUrl(pending.next, current.status));
    } catch (err) {
      console.error('Changing linked accounts failed:', err.message);
      sendError(res, 502, 'Something Went Wrong', "Your linked accounts couldn't be changed. Please try again.");
    }
  });

  return { router, discordCallback: linkCallback('discord'), robloxCallback: linkCallback('roblox') };
}

module.exports = { createAccountRouter };
