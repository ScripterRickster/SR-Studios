// The buttons of the SRX Web Panel's Discord alerts, and the forms they open. Everyone who sees an alert can press them, in
// servers the bot isn't in too: discord.js knows nothing about the server, the channel or the member there, so none of that is
// used. Who pressed one is known by the Roblox account they linked on the website, and what they can do by the same checks
// as on the web panel. The ones that count are made when a form is sent.
const { setTimeout: sleep } = require('node:timers/promises');
const { MessageFlags, escapeMarkdown } = require('discord.js');
const RobloxLink = require('../../models/RobloxLink');
const SrxExperience = require('../../models/SrxExperience');
const { isDown, reportDown } = require('../../db');
const { pluralize } = require('../../utils/format');
const { getBaseUrl } = require('../../utils/verification');
const access = require('./access');
const { loadContext, createAction } = require('./actions');
const { cut, parseCustomId, outcome, outcomesOf, withOutcome, presetsFor, reasonForm, answerForm } = require('./alertMessages');
const { NOT_ALLOWED, ticketNotFound, getTicket, answerTicket, closeTicket } = require('./helpTickets');
const { recordIncident } = require('./rateLimit');
const { MAX_DAYS } = require('./records');
const { RequestError, badRequest, parseId, parseInteger } = require('./validate');

const HOUR = 60 * 60 * 1000;
// Discord wants a form within 3 seconds, so it's shown after this long (in ms) even if what's looked up for it isn't there yet
const FORM_AFTER = 1500;
const VIA = { via: 'discord' };
// The permission each verb takes, and what people without it are told
const NEEDED = {
  kick: ['kick', "Your rank can't kick players in this experience."],
  ban: ['ban', "Your rank can't ban players in this experience."],
  answer: ['tickets', NOT_ALLOWED],
  close: ['tickets', NOT_ALLOWED],
};

// What each verb does, for what someone put in its form. Returns the line for the alert, the verbs whose buttons make no sense
// any more, and what the person who did it should know about it.
const DO = {
  async kick(context, { userId }, { reason }) {
    const { warning } = await createAction(context, { type: 'kick', target: String(userId), reason }, VIA);
    return { line: outcome('Kicked', context.user.username, reason), gone: ['kick'], warning };
  },
  async ban(context, { userId }, { reason, days }) {
    const { warning } = await createAction(context, { type: 'ban', target: String(userId), reason, durationDays: days }, VIA);
    const what = days ? `Banned for ${pluralize(days, 'day')}` : 'Banned permanently';
    return { line: outcome(what, context.user.username, reason), gone: ['kick', 'ban'], warning };
  },
  async answer(context, { ticketId }, { text }) {
    const { warning } = await answerTicket(context, ticketId, text, VIA);
    return { line: outcome('Answered', context.user.username, text), gone: [], warning };
  },
  async close(context, { ticketId }) {
    const { warning } = await closeTicket(context, ticketId, VIA);
    return { line: outcome('Closed', context.user.username), gone: ['answer', 'close'], warning };
  },
};

// What someone put in the form for `verb`. A reason of their own counts more than the preset one they picked, and so does a
// number of days.
function readForm({ fields }, experience, verb) {
  const typed = (id) => (fields.fields.get(id)?.value ?? '').trim();
  if (verb === 'answer') return { text: typed('text') };

  const [picked] = fields.fields.get('preset')?.values ?? [];
  const preset = picked ? presetsFor(experience, verb).find(({ value }) => value === picked) : null;
  if (picked && !preset) throw new RequestError(409, 'preset_changed', "The game's preset reasons just changed. Please press the button again.");
  const reason = typed('reason') || preset?.reason || '';
  if (verb === 'kick') return { reason };

  const days = typed('days') ? parseInteger(typed('days'), 1, MAX_DAYS) : preset?.days ?? null;
  if (typed('days') && !days) throw badRequest(`The duration has to be a whole number of days from 1 to ${MAX_DAYS}, or empty.`);
  return { reason, days };
}

// The experience an alert is about, for buttons in the server its alerts go to. They don't work anywhere else, whoever
// presses them: with the webhook of any alert, someone could post buttons for any experience.
async function experienceHere({ guildId }, universeId) {
  const experience = await SrxExperience.findOne({ universeId }, { universeId: 1, name: 1, 'discordAlerts.guildId': 1, 'config.presetReasons': 1 }).lean();
  if (!guildId || experience?.discordAlerts?.guildId !== guildId) {
    throw new RequestError(403, 'wrong_server', "This alert doesn't work here: the experience's alerts aren't connected to this Discord server (any more).");
  }
  return experience;
}

// The Roblox account of who pressed a button, with the name it has now
async function whoPressed({ user }) {
  const link = await RobloxLink.findOne({ discordId: user.id }, { robloxId: 1 }).lean();
  const robloxId = parseId(link?.robloxId);
  const profile = robloxId && (await access.getUserProfile(robloxId));
  if (!profile) {
    throw new RequestError(403, 'not_linked', `To use these buttons, link your Discord account to your Roblox account at ${getBaseUrl()}/account first. Then press the button again.`);
  }
  return { userId: robloxId, username: profile.username, displayName: profile.displayName };
}

function checkPermission({ permissions }, verb) {
  const [permission, message] = NEEDED[verb];
  if (!permissions[permission]) throw new RequestError(403, 'forbidden', message);
}

// Checks what can be checked before showing a form, and puts what it shows in `found` as it's known
async function lookUp(interaction, { verb, universeId, userId, ticketId }, found) {
  const experience = await experienceHere(interaction, universeId);
  found.presets = presetsFor(experience, verb);
  const naming = userId && access.getUserProfile(userId).then((player) => (found.name = player?.username), () => {});
  checkPermission(await loadContext(universeId, await whoPressed(interaction)), verb);
  if (ticketId) {
    const ticket = await getTicket(universeId, ticketId);
    if (!ticket) throw ticketNotFound();
    if (ticket.status !== 'open') throw new RequestError(409, 'closed', "This help ticket is closed, so it can't be answered any more.");
    found.name = ticket.username;
  }
  await naming;
}

// What someone is told when what they wanted to do didn't work
function problemText(err, { verb, universeId }) {
  if (err instanceof RequestError) return escapeMarkdown(err.message);
  if (isDown(err)) {
    reportDown(err);
    return "The website can't reach its database right now. Please try again in a few minutes.";
  }
  // Only the message: errors of discord.js have the address of the answer in them, which works like a password
  console.error(`SRX Web Panel: the ${verb} button of an alert of experience ${universeId} failed:`, err.message);
  if (err instanceof access.RobloxApiError) return "Roblox couldn't be reached. Please try again in a moment.";
  return 'Something went wrong. Please try again.';
}

const isAnswered = (interaction) => interaction.deferred || interaction.replied;

// Tells someone something only they see
async function tell(interaction, text) {
  const message = { content: cut(text, 2000), flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } };
  try {
    await (isAnswered(interaction) ? interaction.followUp(message) : interaction.reply(message));
  } catch (err) {
    console.error("SRX Web Panel: someone who pressed an alert's button couldn't be answered:", err.message);
  }
}

// Returns `handleInteraction(interaction)` for the buttons and forms of alerts
function createAlertButtons({ limiters }) {
  // How the alerts that were changed lately look now, by message ID, and when Discord has the change
  const changed = access.createCache(500);

  // Takes a turn from someone's allowance on `limiter`. Going over it is logged with `incident`, if there is one.
  function limit(limiter, key, incident = null) {
    const retryAfter = limiter.take(key);
    if (!retryAfter) return;
    if (incident) recordIncident({ source: 'web', limiter: limiter.name, key, ...incident });
    throw new RequestError(429, 'rate_limited', `Too many requests. Please try again in ${pluralize(retryAfter, 'second')}.`);
  }

  // Adds what someone did to the alert, and takes buttons off it. The message in an interaction can be from before someone
  // else did something, when they were at it at the same time, so changes are made one after the other and add up.
  async function changeAlert(interaction, line, gone) {
    const { message } = interaction;
    const before = changed.peek(message.id)?.value;
    const latest = before && outcomesOf(before).length >= outcomesOf(message).length ? before : message;
    const { embeds, components } = withOutcome(latest, line, gone);
    const sending = (before?.sent ?? Promise.resolve()).then(() => {
      const edit = { embeds, components, allowedMentions: { parse: [] } };
      return isAnswered(interaction) ? interaction.editReply(edit) : interaction.update(edit);
    });
    changed.set(message.id, { embeds, components, sent: sending.catch(() => {}) }, HOUR);
    await sending;
  }

  async function openForm(interaction, target) {
    const found = {};
    // All of it is checked again when the form is sent, so it doesn't have to wait for this
    await Promise.race([lookUp(interaction, target, found), sleep(FORM_AFTER, undefined, { ref: false })]);
    await interaction.showModal(target.ticketId ? answerForm(target, found) : reasonForm(target, found));
  }

  async function carryOut(interaction, target) {
    const { verb, universeId } = target;
    // Discord has to hear back within 3 seconds, and this can take longer
    if (interaction.message) await interaction.deferUpdate();
    else await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const experience = await experienceHere(interaction, universeId);
    const user = await whoPressed(interaction);
    limit(limiters.webWrite, String(user.userId), {
      route: `Discord alert: ${verb}`,
      robloxId: user.userId,
      robloxUsername: user.username,
      universeId,
      experienceName: experience.name,
    });
    const context = await loadContext(universeId, user);
    const { line, gone, warning } = await DO[verb](context, target, interaction.isModalSubmit() ? readForm(interaction, experience, verb) : {});

    // What's left to tell them, now that it's done
    const left = [warning && escapeMarkdown(warning)];
    if (interaction.message) {
      await changeAlert(interaction, line, gone).catch((err) => {
        console.error(`SRX Web Panel: an alert of experience ${universeId} couldn't be updated:`, err.message);
        left.unshift(`${line}\nIt worked, but the alert couldn't be updated.`);
      });
    } else left.unshift(line);
    const text = left.filter(Boolean).join('\n');
    if (text) await tell(interaction, text);
  }

  // Handles a button or form of an alert. Returns whether it was one.
  async function handleInteraction(interaction) {
    const isForm = interaction.isModalSubmit();
    const target = isForm || interaction.isButton() ? parseCustomId(interaction.customId) : null;
    if (!target) return false;
    try {
      // For people without a linked account too, before anything is looked up
      limit(limiters.public, `discord:${interaction.user.id}`);
      if (isForm || target.verb === 'close') await carryOut(interaction, target);
      else await openForm(interaction, target);
    } catch (err) {
      const text = problemText(err, target);
      // It was closed somewhere else, so these buttons are of no use any more
      if (err.code === 'closed' && interaction.message) await changeAlert(interaction, null, ['answer', 'close']).catch(() => {});
      await tell(interaction, text);
    }
    return true;
  }

  return handleInteraction;
}

module.exports = { createAlertButtons };
