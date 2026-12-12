const express = require('express');
const Ticket = require('../models/Ticket');
const { getBaseUrl } = require('../utils/verification');
const { renderTranscript } = require('../utils/transcripts');
const { randomToken, readCookie, discordAuthorizeUrl, fetchDiscordUser, sendPage } = require('./common');

const SESSION_COOKIE = 'sr_session';
const LOGIN_COOKIE = 'sr_login';
const SESSION_TTL = 24 * 60 * 60 * 1000;
const LOGIN_TTL = 10 * 60 * 1000;
const TRANSCRIPT_ID = /^[a-f0-9]{24}$/;

// Website sign-ins keyed by a random ID kept in an HttpOnly cookie. Everyone is signed out when the bot restarts.
const sessions = new Map();

function getSession(req) {
  const session = sessions.get(readCookie(req, SESSION_COOKIE));
  return session && session.expiresAt > Date.now() ? session : null;
}

module.exports = function createTranscriptRouter() {
  const router = express.Router();
  const redirectUri = `${getBaseUrl()}/transcripts/callback`;
  const cookieOptions = {
    httpOnly: true,
    secure: getBaseUrl().startsWith('https://'),
    sameSite: 'lax',
    path: '/transcripts',
  };
  const sendError = (res, status, title, message) =>
    sendPage(res, status, { title, message, actions: '' });

  router.use((req, res, next) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' });
    next();
  });

  // Sign in with Discord, then return to the transcript. The state is bound to this browser with a cookie.
  router.get('/login', (req, res) => {
    const transcriptId = TRANSCRIPT_ID.test(req.query.transcript) ? req.query.transcript : '';
    const state = randomToken();
    res.cookie(LOGIN_COOKIE, `${state}.${transcriptId}`, { ...cookieOptions, maxAge: LOGIN_TTL });
    res.redirect(discordAuthorizeUrl(redirectUri, state));
  });

  router.get('/callback', async (req, res) => {
    const [state, transcriptId] = readCookie(req, LOGIN_COOKIE)?.split('.') ?? [];
    res.clearCookie(LOGIN_COOKIE, cookieOptions);
    if (!state || req.query.state !== state) {
      return sendError(res, 400, 'Sign-in Expired', 'This sign-in is invalid or has expired. Please open the transcript link again.');
    }
    if (typeof req.query.code !== 'string') {
      return sendError(res, 400, 'Sign-in Cancelled', 'Discord sign-in was cancelled.');
    }

    try {
      const user = await fetchDiscordUser(req.query.code, redirectUri);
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
  });

  router.post('/logout', (req, res) => {
    sessions.delete(readCookie(req, SESSION_COOKIE));
    res.clearCookie(SESSION_COOKIE, cookieOptions);
    res.redirect(303, '/');
  });

  router.get('/:id', async (req, res) => {
    const { id } = req.params;
    if (!TRANSCRIPT_ID.test(id)) return sendError(res, 404, 'Transcript Not Found', "This transcript doesn't exist.");

    const session = getSession(req);
    if (!session) return res.redirect(`/transcripts/login?transcript=${id}`);

    try {
      const ticket = await Ticket.findById(id).lean();
      // The same answer for missing and forbidden transcripts, so IDs can't be probed
      if (!ticket?.transcript || !ticket.participants.some(({ userId }) => userId === session.userId)) {
        return sendPage(res, 404, {
          title: 'Transcript Not Found',
          message: `This transcript doesn't exist, or you (${session.username}) weren't part of the ticket. Only the people involved in a ticket can view its transcript.`,
          actions:
            '<form method="post" action="/transcripts/logout"><button class="button" type="submit">Sign out</button></form>',
        });
      }
      res.type('html').send(renderTranscript(ticket));
    } catch (err) {
      console.error('Transcript error:', err);
      sendError(res, 500, 'Something Went Wrong', "The transcript couldn't be loaded. Please try again later.");
    }
  });

  return router;
};
