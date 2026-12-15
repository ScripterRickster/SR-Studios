const express = require('express');
const Ticket = require('../models/Ticket');
const { getBaseUrl } = require('../utils/verification');
const { renderTranscript, transcriptFileName } = require('../utils/transcripts');
const {
  DISCORD_CALLBACK_PATH,
  randomToken,
  readCookie,
  discordAuthorizeUrl,
  fetchDiscordUser,
  sendPage,
} = require('./common');

const SESSION_COOKIE = 'sr_session';
const LOGIN_COOKIE = 'sr_login';
const SESSION_TTL = 24 * 60 * 60 * 1000;
const LOGIN_TTL = 10 * 60 * 1000;
const TRANSCRIPT_ID = /^[a-f0-9]{24}$/;
// Transcript sign-ins come back to the same Discord callback as verification, so their state is tagged to tell them apart
const LOGIN_STATE_PREFIX = 'transcript-';
const PAGE_HEADERS = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' };

// Website sign-ins keyed by a random ID kept in an HttpOnly cookie. Everyone is signed out when the bot restarts.
const sessions = new Map();

function getSession(req) {
  const session = sessions.get(readCookie(req, SESSION_COOKIE));
  return session && session.expiresAt > Date.now() ? session : null;
}

// Returns the /transcripts router, and `signInCallback` for transcript sign-ins coming back to DISCORD_CALLBACK_PATH.
module.exports = function createTranscriptRouter() {
  const router = express.Router();
  const cookieOptions = {
    httpOnly: true,
    secure: getBaseUrl().startsWith('https://'),
    sameSite: 'lax',
    path: '/transcripts',
  };
  // Only needs to reach the Discord callback
  const loginCookieOptions = { ...cookieOptions, path: DISCORD_CALLBACK_PATH };
  const sendError = (res, status, title, message) =>
    sendPage(res, status, { title, message, actions: '' });

  router.use((req, res, next) => {
    res.set(PAGE_HEADERS);
    next();
  });

  // Sign in with Discord, then return to the transcript. The state is bound to this browser with a cookie.
  router.get('/login', (req, res) => {
    const transcriptId = TRANSCRIPT_ID.test(req.query.transcript) ? req.query.transcript : '';
    const state = `${LOGIN_STATE_PREFIX}${randomToken()}`;
    res.cookie(LOGIN_COOKIE, `${state}.${transcriptId}`, { ...loginCookieOptions, maxAge: LOGIN_TTL });
    res.redirect(discordAuthorizeUrl(state));
  });

  // Sign-ins that didn't start at /transcripts/login are passed on to verification.
  const signInCallback = async (req, res, next) => {
    if (typeof req.query.state !== 'string' || !req.query.state.startsWith(LOGIN_STATE_PREFIX)) return next();
    res.set(PAGE_HEADERS);

    const [state, transcriptId] = readCookie(req, LOGIN_COOKIE)?.split('.') ?? [];
    res.clearCookie(LOGIN_COOKIE, loginCookieOptions);
    if (!state || req.query.state !== state) {
      return sendError(res, 400, 'Sign-in Expired', 'This sign-in is invalid or has expired. Please open the transcript link again.');
    }
    if (typeof req.query.code !== 'string') {
      return sendError(res, 400, 'Sign-in Cancelled', 'Discord sign-in was cancelled.');
    }

    try {
      const user = await fetchDiscordUser(req.query.code);
      const now = Date.now();
      for (const [id, session] of sessions) {
        if (session.expiresAt < now) sessions.delete(id);
      }
      const sessionId = randomToken();
      sessions.set(sessionId, { userId: user.id, username: user.username, expiresAt: now + SESSION_TTL });
      res.cookie(SESSION_COOKIE, sessionId, { ...cookieOptions, maxAge: SESSION_TTL });
      res.redirect(TRANSCRIPT_ID.test(transcriptId) ? `/transcripts/${transcriptId}` : '/');
    } catch (err) {
      console.error('Discord sign-in error:', err);
      sendError(res, 502, 'Sign-in Failed', 'Something went wrong while signing in with Discord. Please try again.');
    }
  };

  router.post('/logout', (req, res) => {
    sessions.delete(readCookie(req, SESSION_COOKIE));
    res.clearCookie(SESSION_COOKIE, cookieOptions);
    res.redirect(303, '/');
  });

  // Calls `respond` with the transcript and session if the signed-in user can see it, otherwise asks them to sign in or shows an error.
  const withTranscript = (respond) => async (req, res) => {
    const { id } = req.params;
    if (!TRANSCRIPT_ID.test(id)) return sendError(res, 404, 'Transcript Not Found', "This transcript doesn't exist.");

    const session = getSession(req);
    if (!session) return res.redirect(`/transcripts/login?transcript=${id}`);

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
            '<form method="post" action="/transcripts/logout"><button class="button" type="submit">Sign out</button></form>',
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

  return { router, signInCallback };
};
