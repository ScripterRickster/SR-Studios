// Help tickets: players reporting each other, which staff answer in the game, on the web panel and on Discord. The game
// keeps the real ones and sends each one here, as it is then, whenever it changes (saveTickets). What staff do with one on
// the website counts straight away, and goes to the game as an action.
//
// getTicket, answerTicket and closeTicket return tickets as they're stored (see SrxTicket): { ticketId, userId, username,
// targetId, targetName, reason, evidence, notes, status, createdAt, answers, closedAt, closedBy }. ticketsJson makes what
// the panel gets of them.
const crypto = require('node:crypto');
const SrxTicket = require('../../models/SrxTicket');
const access = require('./access');
const { checkSupported, checkQueue, queueAction, serversWarning } = require('./actions');
const { cursorAfter } = require('./logs');
const records = require('./records');
const { RequestError, isObject, list, parseId, clip, isGuid, typedStaffText, reportedStaffText } = require('./validate');

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
// Answers a ticket can have, the same as in the game. Ones from the game and the website can cross on their way, so more of
// them can end up here: none is dropped then.
const MAX_ANSWERS = 10;
const MAX_KEPT_ANSWERS = 2 * MAX_ANSWERS;
// Roblox restricts games where people can send each other text more often than this
const ANSWER_EVERY = MINUTE;
// How long the texts of a ticket can be. The game cuts them to 2000 bytes.
const MAX_DETAIL = 2000;
const MAX_NAME = 32;
// How long tickets are kept: after they were closed, and after the last thing that happened to an open one
const KEPT_FOR = { closed: 30 * DAY, open: 90 * DAY };
// How long the database can take to find a page of them, in ms
const MAX_QUERY_TIME = 20 * 1000;
const NOT_ALLOWED = "Your rank can't see this experience's help tickets, or they're turned off in the game.";

const iso = (date) => (date ? new Date(date).toISOString() : null);
// When a ticket is deleted that was closed (or for an open one, when something last happened to it) at `since`
const expiry = (status, since) => new Date(since.getTime() + KEPT_FOR[status]);

// ---------- what games send ----------

// When a game says something happened (Unix seconds). It can't be later than now: an answer from the future would keep
// staff from answering until then.
const timeOf = (value, now) => new Date(Math.min(records.gameTime(value) * 1000, now.getTime()));

function cleanPerson(person) {
  const userId = parseId(person?.userId);
  const username = clip(person?.username, MAX_NAME);
  return isObject(person) && (userId || username) ? { userId, username: username || null } : null;
}

// An answer as a game sends it ({ id, staffId, staffName, text, time, source }), or null. If it says anything about how one
// was sent, that's left out: only the website knows that about its own.
function cleanAnswer(answer, now) {
  const text = reportedStaffText(answer?.text);
  if (!isObject(answer) || !isGuid(answer.id) || !text) return null;
  return {
    id: answer.id,
    staffId: parseId(answer.staffId),
    staffName: clip(answer.staffName, MAX_NAME) || null,
    text,
    at: timeOf(answer.time, now),
    source: answer.source === 'web' ? 'web' : 'game',
    state: 'sent',
  };
}

// A ticket as a game sends it (see POST /tickets in gameApi.js), as it's stored, or null when it isn't one
function cleanTicket(item, now) {
  const userId = parseId(item?.userId);
  if (!isObject(item) || !isGuid(item.id) || !userId) return null;
  const detail = (value) => clip(value, MAX_DETAIL, { multiline: true });
  const answers = list(item.answers, MAX_ANSWERS).map((answer) => cleanAnswer(answer, now)).filter(Boolean);
  const closedBy = cleanPerson(item.closedBy);
  return {
    ticketId: item.id,
    userId,
    username: clip(item.username, MAX_NAME),
    targetId: parseId(item.targetId),
    targetName: clip(item.targetName, MAX_NAME),
    reason: detail(item.reason),
    evidence: detail(item.evidence),
    notes: detail(item.notes),
    status: item.status === 'closed' ? 'closed' : 'open',
    createdAt: timeOf(item.time, now),
    answers: [...new Map(answers.map((answer) => [answer.id, answer])).values()],
    ...(item.status === 'closed' ? { closedAt: timeOf(item.closedAt, now), ...(closedBy ? { closedBy } : {}) } : {}),
  };
}

// Adds a ticket that isn't stored yet. One that is stays as it is.
const ticketInsert = (universeId, ticket, expiresAt, now) => ({
  updateOne: {
    filter: { universeId, ticketId: ticket.ticketId },
    update: { $setOnInsert: { ...ticket, updatedAt: now, expiresAt } },
    upsert: true,
  },
});

// The writes that add what a game sent of a ticket to what's `stored` of it: answers that aren't there, ones from the
// website that the game has now, and that it was closed. Each one checks by itself that it's still to be done, so it
// doesn't matter what else changes the ticket at the same time.
function ticketChanges(universeId, ticket, stored, now) {
  const { ticketId } = ticket;
  const changes = [];
  const change = (when, update) => changes.push({ updateOne: { filter: { universeId, ticketId, ...when }, update } });
  const known = new Map((stored?.answers ?? []).map((answer) => [answer.id, answer]));
  for (const answer of ticket.answers) {
    const own = known.get(answer.id);
    if (!own) {
      const isMissing = { 'answers.id': { $ne: answer.id }, [`answers.${MAX_KEPT_ANSWERS - 1}`]: { $exists: false } };
      change(isMissing, { $push: { answers: answer }, $set: { updatedAt: now } });
    } else if (own.source !== 'game') {
      // It keeps what was typed, next to what Roblox's filter made of it
      const shown = answer.text === own.text ? null : answer.text;
      if (own.state !== 'sent' || (shown && shown !== own.shown)) change({ 'answers.id': answer.id }, records.sentAnswer(shown, now));
    }
  }
  if (ticket.status === 'closed') {
    const { status, closedAt, closedBy } = ticket;
    if (stored?.status !== 'closed') {
      change({ status: 'open' }, { $set: { status, closedAt, ...(closedBy ? { closedBy } : {}), updatedAt: now, expiresAt: expiry(status, closedAt) } });
    }
  } else if (changes.length) change({ status: 'open' }, { $set: { expiresAt: expiry('open', now) } });
  return changes;
}

// Saves tickets a game sent (from cleanTicket), each one as it was in the game when it was sent. What's stored is only ever
// added to: an answer from the website stays while the game doesn't have it yet, and so does one another server just sent,
// and a ticket that was closed on either side stays closed. Returns { full }: whether there was no room for new ones.
async function saveTickets(universeId, tickets, now) {
  if (!tickets.length) return { full: false };
  const stored = await SrxTicket.find({ universeId, ticketId: { $in: tickets.map((ticket) => ticket.ticketId) } }).lean();
  const known = new Map(stored.map((ticket) => [ticket.ticketId, ticket]));
  const missing = tickets.filter((ticket) => !known.has(ticket.ticketId));
  const inserts = missing.map((ticket) => ticketInsert(universeId, ticket, expiry(ticket.status, ticket.closedAt ?? now), now));
  const { full } = await records.writeRows('tickets', universeId, inserts);
  // Another server can have added one that was missing in the meantime, with less in it. So the changes are for those too:
  // they do nothing for the ones that were added here, with everything in them.
  const changes = tickets.flatMap((ticket) => ticketChanges(universeId, ticket, known.get(ticket.ticketId), now));
  if (changes.length) await SrxTicket.bulkWrite(changes, { ordered: false });
  return { full };
}

// ---------- what staff do on the website ----------

const ticketNotFound = () => new RequestError(404, 'not_found', "That help ticket doesn't exist any more. Closed ones are deleted after 30 days.");

// The stored ticket, or null
const getTicket = async (universeId, ticketId) => (isGuid(ticketId) ? SrxTicket.findOne({ universeId, ticketId }).lean() : null);

// The stored ticket someone wants to do `type` (an action) with, if they can
async function ticketFor({ experience, permissions }, ticketId, type) {
  if (!permissions.tickets) throw new RequestError(403, 'forbidden', NOT_ALLOWED);
  checkSupported(experience, type);
  const ticket = await getTicket(experience.universeId, ticketId);
  if (!ticket) throw ticketNotFound();
  await checkQueue(experience.universeId);
  return ticket;
}

// Why a ticket can't be answered at the moment
function answerProblem(ticket, now) {
  if (!ticket) return ticketNotFound();
  if (ticket.status !== 'open') return new RequestError(409, 'closed', "This help ticket is closed, so it can't be answered any more.");
  if (ticket.answers.length >= MAX_ANSWERS) return new RequestError(409, 'full', `This help ticket has ${MAX_ANSWERS} answers already, which is the most it can have.`);
  const last = Math.max(...ticket.answers.map((answer) => new Date(answer.at).getTime()));
  const retryAfter = Math.max(1, Math.ceil((last + ANSWER_EVERY - now) / 1000));
  return new RequestError(429, 'wait', `This help ticket was just answered. You can send another answer in ${retryAfter} second${retryAfter === 1 ? '' : 's'}.`, { retryAfter });
}

// Answers a ticket: the answer is saved as waiting, until a game server has sent it to the player. Returns { ticket, action,
// warning }: the stored ticket with the answer, the action as the panel shows it, and what to tell whoever answered (or
// null). Throws a RequestError with a message for them when they can't.
async function answerTicket(context, ticketId, text, { via = 'web' } = {}) {
  const { experience: { universeId }, user } = context;
  const { _id, ...ticket } = await ticketFor(context, ticketId, 'answerTicket');
  const now = new Date();
  const answer = {
    id: crypto.randomUUID().toUpperCase(),
    staffId: user.userId,
    staffName: user.username,
    text: typedStaffText(text, 'The answer'),
    at: now,
    source: via === 'discord' ? 'discord' : 'web',
    state: 'waiting',
  };
  // All of it is checked as the answer is added, so two people who answer at the same moment can't both get past it
  const canAnswer = {
    status: 'open',
    [`answers.${MAX_ANSWERS - 1}`]: { $exists: false },
    'answers.at': { $not: { $gt: new Date(now.getTime() - ANSWER_EVERY) } },
  };
  const answered = await SrxTicket.findOneAndUpdate(
    { _id, ...canAnswer },
    { $push: { answers: answer }, $set: { updatedAt: now, expiresAt: expiry('open', now) } },
    { new: true, lean: true }
  );
  if (!answered) throw answerProblem(await getTicket(universeId, ticketId), now);

  const target = { userId: ticket.userId, username: ticket.username };
  const params = { ticketId, answerId: answer.id, text: answer.text };
  const action = await queueAction(context, { type: 'answerTicket', target, params, createdAt: now, via }).catch(async (err) => {
    // Nothing is going to send it then
    await SrxTicket.updateOne({ _id }, { $pull: { answers: { id: answer.id, state: 'waiting' } } }).catch(() => {});
    throw err;
  });
  return { ticket: answered, action: records.webAction(action), warning: await serversWarning(universeId, 'your answer will be sent') };
}

// Closes a ticket, here straight away and in the game with an action. Returns the same as answerTicket.
async function closeTicket(context, ticketId, { via = 'web' } = {}) {
  const { experience: { universeId }, user } = context;
  const { _id, ...ticket } = await ticketFor(context, ticketId, 'closeTicket');
  const now = new Date();
  const closedBy = { userId: user.userId, username: user.username };
  const closed = await SrxTicket.findOneAndUpdate(
    { _id, status: 'open' },
    { $set: { status: 'closed', closedAt: now, closedBy, updatedAt: now, expiresAt: expiry('closed', now) } },
    { new: true, lean: true }
  );
  if (!closed) {
    if (!(await getTicket(universeId, ticketId))) throw ticketNotFound();
    throw new RequestError(409, 'closed', 'This help ticket is closed already.');
  }

  const target = { userId: ticket.userId, username: ticket.username };
  const action = await queueAction(context, { type: 'closeTicket', target, params: { ticketId }, createdAt: now, via }).catch(async (err) => {
    // The game would never hear of it then, so it's open again
    await SrxTicket.updateOne({ _id, closedAt: now }, { $set: { status: 'open', expiresAt: ticket.expiresAt }, $unset: { closedAt: 1, closedBy: 1 } }).catch(() => {});
    throw err;
  });
  return { ticket: closed, action: records.webAction(action), warning: await serversWarning(universeId, 'it will be closed in the game') };
}

// ---------- the panel ----------

const countOpen = (universeId) => SrxTicket.countDocuments({ universeId, status: 'open' });

// A page of an experience's open or closed tickets, newest first, from `before` (a parsed cursor) on. Returns { tickets,
// nextCursor }.
async function findTickets(universeId, { status, before = null, limit }) {
  const after = before ? { createdAt: { $lte: before.at }, $nor: [{ createdAt: before.at, _id: { $gte: before.id } }] } : {};
  const rows = await SrxTicket.find({ universeId, status, ...after })
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit + 1)
    .maxTimeMS(MAX_QUERY_TIME)
    .lean();
  const tickets = rows.slice(0, limit);
  const last = tickets[tickets.length - 1];
  return { tickets, nextCursor: rows.length > limit ? cursorAfter({ at: last.createdAt, _id: last._id }) : null };
}

const answerJson = (answer) => ({
  id: answer.id,
  staff: { userId: answer.staffId ?? null, username: answer.staffName ?? null },
  text: answer.text ?? '',
  shown: answer.shown ?? null,
  at: iso(answer.at),
  source: answer.source ?? 'game',
  state: answer.state ?? 'sent',
  error: answer.error ?? null,
});

// Stored tickets as the panel gets them, with the pictures of the players in them
async function ticketsJson(tickets) {
  const avatars = await access.orEmpty(access.getAvatars(tickets.flatMap((ticket) => [ticket.userId, ticket.targetId]).filter(Boolean)));
  const player = (userId, username) => ({ userId: userId ?? null, username: username || null, avatarUrl: avatars.get(userId) ?? null });
  return tickets.map((ticket) => ({
    id: ticket.ticketId,
    status: ticket.status,
    createdAt: iso(ticket.createdAt),
    user: player(ticket.userId, ticket.username),
    target: player(ticket.targetId, ticket.targetName),
    reason: ticket.reason ?? '',
    evidence: ticket.evidence ?? '',
    notes: ticket.notes ?? '',
    closedAt: iso(ticket.closedAt),
    closedBy: ticket.closedBy ? { userId: ticket.closedBy.userId ?? null, username: ticket.closedBy.username ?? null } : null,
    answers: [...(ticket.answers ?? [])].sort((a, b) => new Date(a.at) - new Date(b.at)).map(answerJson),
  }));
}

module.exports = {
  MAX_KEPT_ANSWERS,
  NOT_ALLOWED,
  expiry,
  cleanAnswer,
  cleanTicket,
  ticketInsert,
  saveTickets,
  ticketNotFound,
  getTicket,
  answerTicket,
  closeTicket,
  countOpen,
  findTickets,
  ticketsJson,
};
