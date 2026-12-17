const express = require('express');
const Ticket = require('../models/Ticket');
const { renderTranscript, transcriptFileName } = require('../utils/transcripts');
const { sendPage } = require('./common');
const { getSession, loginUrl } = require('./auth');

const TRANSCRIPT_ID = /^[a-f0-9]{24}$/;
const PAGE_HEADERS = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' };

// The /transcripts router. Only the people involved in a ticket can view its transcript, after logging in with Discord.
module.exports = function createTranscriptRouter() {
  const router = express.Router();
  const sendError = (res, status, title, message) =>
    sendPage(res, status, { title, message, actions: '' });

  router.use((req, res, next) => {
    res.set(PAGE_HEADERS);
    next();
  });

  // Calls `respond` with the transcript and session if the logged-in user can see it, otherwise asks them to log in or shows an error.
  const withTranscript = (respond) => async (req, res) => {
    const { id } = req.params;
    if (!TRANSCRIPT_ID.test(id)) return sendError(res, 404, 'Transcript Not Found', "This transcript doesn't exist.");

    const session = getSession(req);
    if (!session) return res.redirect(loginUrl(`/transcripts/${id}`));

    try {
      const ticket = await Ticket.findById(id).lean();
      // MongoDB can take a minute to delete a ticket after it expires
      const expired = ticket?.expiresAt && ticket.expiresAt <= Date.now();
      // The same answer for missing and forbidden transcripts, so IDs can't be probed
      if (!ticket?.transcript || expired || !ticket.participants.some(({ userId }) => userId === session.userId)) {
        return sendPage(res, 404, {
          title: 'Transcript Not Found',
          message: `This transcript doesn't exist, has been deleted, or you (${session.username}) weren't part of the ticket. Only the people involved in a ticket can view its transcript.`,
          actions:
            '<a class="button" href="/tickets">Your tickets</a>' +
            '<form method="post" action="/logout"><button class="button button-outline" type="submit">Log out</button></form>',
        });
      }
      respond(res, ticket, session);
    } catch (err) {
      console.error('Transcript error:', err);
      sendError(res, 500, 'Something Went Wrong', "The transcript couldn't be loaded. Please try again later.");
    }
  };

  router.get(
    '/:id',
    withTranscript((res, ticket) =>
      res.type('html').send(renderTranscript(ticket, { downloadUrl: `/transcripts/${ticket._id}/download` }))
    )
  );

  router.get(
    '/:id/download',
    withTranscript((res, ticket, session) =>
      res
        .attachment(transcriptFileName(ticket))
        .send(renderTranscript(ticket, { downloadedBy: session.userId, downloadedAt: new Date() }))
    )
  );

  return router;
};
