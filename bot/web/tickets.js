const express = require('express');
const Ticket = require('../models/Ticket');
const { escapeHtml, truncate } = require('../utils/format');
const { sendSitePage, sendPage } = require('./common');
const { getSession, loginUrl, sendConnectDiscord } = require('./auth');

const PAGE_HEADERS = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' };
const MAX_TICKETS = 100;

const formatDay = (date) =>
  new Date(date).toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' });
const time = (date) => `<time datetime="${new Date(date).toISOString()}">${formatDay(date)}</time>`;

function renderTicket(ticket, open) {
  const id = String(ticket._id);
  const dates = [`Opened ${time(ticket.openedAt)}`];
  if (ticket.closedAt) dates.push(`Closed ${time(ticket.closedAt)}`);

  let note;
  let actions = '';
  if (open) {
    note = 'This ticket is still open.';
    actions = `<a class="button button-small" href="https://discord.com/channels/${escapeHtml(ticket.guildId)}/${escapeHtml(ticket.channelId)}" target="_blank" rel="noopener">Open in Discord</a>`;
  } else if (ticket.hasTranscript) {
    note = ticket.expiresAt
      ? `You can view the transcript here until ${time(ticket.expiresAt)}.`
      : 'You can view the transcript here.';
    actions =
      `<a class="button button-small" href="/transcripts/${id}">View transcript</a>` +
      `<a class="button button-small button-outline" href="/transcripts/${id}/download">Download</a>`;
  } else {
    note = 'No transcript was saved for this ticket.';
  }

  return `
      <li class="card ticket">
        <div class="ticket-header">
          <h2>${escapeHtml(ticket.type || 'Support')} Ticket</h2>
          <span class="badge ${open ? 'badge-green' : 'badge-grey'}">${open ? 'Open' : 'Closed'}</span>
        </div>
        ${ticket.reason ? `<p class="ticket-reason">${escapeHtml(truncate(ticket.reason, 200))}</p>` : ''}
        <p class="ticket-meta">${dates.join(' · ')}</p>
        <p class="ticket-meta">${note}</p>
        ${actions && `<div class="ticket-actions">${actions}</div>`}
      </li>`;
}

function renderPage(tickets) {
  const list = tickets.length
    ? `<ul class="ticket-list">${tickets.join('')}
    </ul>`
    : `<div class="card ticket-empty">
      <p>You don't have any tickets right now. When you need help, open one from the ticket panel in our Discord server.</p>
      <a class="button button-small" href="https://discord.gg/neTcS23xh7" target="_blank" rel="noopener">Join the Discord</a>
    </div>`;
  return `<main class="tickets">
    <h1>Your Tickets</h1>
    <p class="tickets-intro">Tickets you opened or took part in. Closed tickets are deleted after a while, along with their transcripts, so download any transcripts you want to keep.</p>
    ${list}
  </main>`;
}

// The /tickets page: the tickets the logged-in user opened or took part in, with links to their transcripts. Tickets
// belong to Discord accounts: the one logged in with, or the one linked to the Roblox account logged in with.
module.exports = function createTicketsRouter(client) {
  const router = express.Router();

  router.get('/', async (req, res) => {
    res.set(PAGE_HEADERS);
    const session = getSession(req);
    if (!session) return res.redirect(loginUrl('/tickets'));
    if (!session.discord) return sendConnectDiscord(res, session, '/tickets');
    const userId = session.discord.id;

    try {
      const tickets = await Ticket.aggregate([
        { $match: { $or: [{ openerId: userId }, { 'participants.userId': userId }] } },
        // MongoDB can take a minute to delete a ticket after it expires
        { $match: { $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }] } },
        { $sort: { openedAt: -1 } },
        { $limit: MAX_TICKETS },
        {
          $project: {
            type: 1,
            reason: 1,
            guildId: 1,
            channelId: 1,
            openedAt: 1,
            closedAt: 1,
            expiresAt: 1,
            hasTranscript: { $isArray: '$transcript' },
          },
        },
      ]);
      // A ticket whose channel was deleted without closing the ticket counts as closed
      const isOpen = (ticket) =>
        !ticket.closedAt && (!client.isReady() || client.channels.cache.has(ticket.channelId));
      const main = renderPage(tickets.map((ticket) => renderTicket(ticket, isOpen(ticket))));
      sendSitePage(res, 200, { title: 'Your Tickets', main });
    } catch (err) {
      console.error('Tickets page error:', err);
      sendPage(res, 500, {
        title: 'Something Went Wrong',
        message: "Your tickets couldn't be loaded. Please try again later.",
        actions: '',
      });
    }
  });

  return router;
};
