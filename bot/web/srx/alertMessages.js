// What the Discord alerts of the SRX Web Panel (alerts.js) look like: their messages, with buttons, and the forms those open.
// What games, players and staff wrote is only ever shown as plain text.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder, ModalBuilder, TextInputStyle } = require('discord.js');
const { pluralize } = require('../../utils/format');
const { getBaseUrl, robloxProfileUrl } = require('../../utils/verification');
const { sha256 } = require('./crypto');
const { MAX_REASON } = require('./records');
const { isObject, list, bool, parseId, parseInteger, clip, colour, isGuid, isJobId } = require('./validate');

// In seconds, like the times games send
const MINUTE = 60;
const DAY = 24 * 60 * MINUTE;
const TITLES = {
  'anti-exploit': 'The anti-exploit caught someone',
  spam: 'Someone is spamming the admin system',
  ticket: 'New help ticket',
  'help-request': 'Someone needs help',
};
const COLOUR = '#ff4d4f';
const ROBLOX_USERNAME = /^[A-Za-z0-9_]{1,20}$/;
// IDs on Discord, like those of roles, users and servers
const DISCORD_ID = /^\d{17,20}$/;
const MAX_MENTIONS = 20;
const MAX_TICKET_TEXT = 1000;
// What the game puts in the parts of a ticket that were left empty
const LEFT_EMPTY = 'N/A';
// Characters that change the direction of the text around them, which can make a link look like it goes somewhere else
const DIRECTION = /[\u202a-\u202e\u2066-\u2069]/g;
// What Discord takes for formatting, mentions or links with a text of their own. Addresses are found first, as they only work
// the way they are.
const SPECIAL = /https?:\/\/[^\s<>[\]\\`|]+|[\\*_~`|[\]<]|^[ \t]*[#>-]/gm;
// A < right after an address. For Discord, an address goes on until the next space or <, so a backslash before the < would be
// part of it instead of an escape.
const AFTER_ADDRESS = /<(?<=:\/\/[^\s<]*<)/g;
// How long things can be on Discord
const MAX = { value: 1024, option: 100, options: 25, title: 45 };
// The custom_id of buttons, and of the forms they open: srx:<verb>:<universe ID>:<ID of the user or ticket it's about>
const CUSTOM_ID = /^srx:(kick|ban|answer|close):([1-9]\d{0,19}):([0-9A-Fa-f-]{1,36})$/;
const TICKET_VERBS = ['answer', 'close'];
const OUTCOMES = 'What staff did';

// ---------- alerts from games ----------

function cleanUser(user) {
  const userId = parseId(user?.userId);
  if (!userId) return null;
  return { userId, username: typeof user.username === 'string' && ROBLOX_USERNAME.test(user.username) ? user.username : `User ${userId}` };
}

function cleanTicket(ticket) {
  const sender = cleanUser(ticket);
  if (!sender || !isGuid(ticket.id)) return null;
  const text = (value) => {
    const cleaned = clip(value, MAX_TICKET_TEXT, { multiline: true });
    return cleaned === LEFT_EMPTY ? '' : cleaned;
  };
  return { id: ticket.id, ...sender, reason: text(ticket.reason), evidence: text(ticket.evidence), notes: text(ticket.notes) };
}

const discordIds = (value) =>
  [...new Set(list(value, 1000).filter((id) => typeof id === 'string' && DISCORD_ID.test(id)))].slice(0, MAX_MENTIONS);

// An alert as a game sends it, with only what's understood of it, or null when it isn't one
function cleanAlert(alert) {
  if (!isObject(alert) || !isGuid(alert.id) || typeof alert.kind !== 'string' || !Object.hasOwn(TITLES, alert.kind)) return null;
  const { kind } = alert;
  const user = cleanUser(alert.user);
  const ticket = kind === 'ticket' ? cleanTicket(alert.ticket) : null;
  if (!user || (kind === 'ticket' && !ticket)) return null;
  const now = Math.floor(Date.now() / 1000);
  const { server, mentions } = alert;
  return {
    id: alert.id,
    kind,
    at: parseInteger(alert.at, now - DAY, now + 5 * MINUTE) ?? now,
    colour: colour(alert.colour) ?? COLOUR,
    user,
    text: clip(alert.text, 500, { multiline: true }),
    ...(kind === 'anti-exploit'
      ? { check: clip(alert.check, 50), action: clip(alert.action, 100) || 'only logged', count: parseInteger(alert.count, 1, 1_000_000) ?? 1 }
      : {}),
    ...(ticket ? { ticket } : {}),
    server: {
      jobId: isJobId(server?.jobId) ? server.jobId : null,
      placeId: parseId(server?.placeId),
      players: parseInteger(server?.players, 0, 1000),
      private: bool(server?.private),
    },
    mentions: { roles: discordIds(mentions?.roles), users: discordIds(mentions?.users) },
  };
}

// ---------- text ----------

// Text cut to `max` characters
function cut(text, max) {
  const shown = text.length > max ? `${text.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '')}…` : text;
  return shown.toWellFormed();
}

const oneLine = (text) => text.replace(/\s+/g, ' ').trim();

// Text someone wrote, so that Discord shows it like that: without formatting, mentions, or links with a text that hides where
// they go. Up to `max` characters, with everything that takes. (discord.js's escapeMarkdown leaves such links, and the time it
// takes grows with the square of the length, so a few tickets made for that could keep the website busy.)
function plain(text, max = MAX.value) {
  const escaped = text
    .replace(DIRECTION, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .replace(AFTER_ADDRESS, ' <')
    .replace(SPECIAL, (part) => (part.startsWith('http') ? part : `${part.slice(0, -1)}\\${part.slice(-1)}`));
  if (escaped.length <= max) return escaped.toWellFormed();
  // Not between a backslash and what it's for
  let slashes = 0;
  while (escaped[max - 2 - slashes] === '\\') slashes += 1;
  return cut(escaped, max - (slashes % 2));
}

// ---------- messages ----------

// An address on the web panel, like { experience: 1, tab: 'users', user: 2 }
const panelUrl = (place) => `${getBaseUrl()}/srx?${new URLSearchParams(place)}`;

const profileLink = ({ userId, username }) => `[${plain(username)}](${robloxProfileUrl(userId)})`;

function serverText({ jobId, players, private: isPrivate }) {
  if (jobId === 'studio') return 'Roblox Studio';
  return [players === null ? null : pluralize(players, 'player'), isPrivate ? 'private' : null].filter(Boolean).join(', ');
}

// The address that opens the game in a server. Private servers can't be joined that way.
const joinUrl = ({ jobId, placeId, private: isPrivate }) =>
  isGuid(jobId) && placeId && !isPrivate ? `https://www.roblox.com/games/start?placeId=${placeId}&gameInstanceId=${jobId}` : null;

const customId = (verb, universeId, id) => `srx:${verb}:${universeId}:${id}`;

// What a button or form is for: { verb, universeId, userId } or { verb, universeId, ticketId }. Null for anything else.
function parseCustomId(value) {
  const [, verb, universe, id] = (typeof value === 'string' && CUSTOM_ID.exec(value)) || [];
  const universeId = parseId(universe);
  if (!universeId) return null;
  if (TICKET_VERBS.includes(verb)) return isGuid(id) ? { verb, universeId, ticketId: id } : null;
  const userId = parseId(id);
  return userId ? { verb, universeId, userId } : null;
}

const linkButton = (label, url) => new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel(label).setURL(url);

function alertButtons({ kind, user, ticket, server }, universeId) {
  const button = (verb, label, style, id) => new ButtonBuilder().setCustomId(customId(verb, universeId, id)).setLabel(label).setStyle(style);
  const open = linkButton(
    'Open',
    panelUrl(ticket ? { experience: universeId, tab: 'tickets', ticket: ticket.id } : { experience: universeId, tab: 'users', user: user.userId })
  );
  if (kind === 'help-request') {
    const join = joinUrl(server);
    return join ? [linkButton('Join their server', join), open] : [open];
  }
  // Two people are in a ticket, so these say who they're for
  const name = ticket ? ` ${user.username}` : '';
  return [
    ...(ticket ? [button('answer', 'Answer', ButtonStyle.Primary, ticket.id), button('close', 'Close ticket', ButtonStyle.Secondary, ticket.id)] : []),
    button('kick', `Kick${name}`, ButtonStyle.Secondary, user.userId),
    button('ban', `Ban${name}`, ButtonStyle.Danger, user.userId),
    open,
  ];
}

const row = (buttons) => new ActionRowBuilder().addComponents(buttons).toJSON();
const author = ({ universeId, name }) => ({ name: cut(oneLine(name ?? '') || `Experience ${universeId}`, 100), url: panelUrl({ experience: universeId }) });

// The message for an alert (from cleanAlert) of an experience, with the picture of the player it's about
function alertMessage(alert, experience, avatarUrl = null) {
  const { user, ticket, check, count, action, mentions } = alert;
  const short = [
    [ticket ? 'Reported player' : 'Player', profileLink(user)],
    ['Sent by', ticket && profileLink(ticket)],
    ['Check', check && `${plain(check)}${count > 1 ? ` (${count} times)` : ''}`],
    ['Action', action && plain(`${action[0].toUpperCase()}${action.slice(1)}`)],
    ['Server', serverText(alert.server)],
  ];
  const long = [
    ['Reason', ticket && plain(ticket.reason)],
    ['Evidence', ticket && plain(ticket.evidence)],
    ['Notes', ticket && plain(ticket.notes)],
  ];
  const toFields = (entries, inline) => entries.filter(([, value]) => value).map(([name, value]) => ({ name, value, inline }));
  const embed = new EmbedBuilder()
    .setAuthor(author(experience))
    .setTitle(TITLES[alert.kind])
    .setDescription(plain(alert.text) || null)
    .setColor(alert.colour)
    .setThumbnail(avatarUrl)
    .addFields([...toFields(short, true), ...toFields(long, false)])
    .setTimestamp(alert.at * 1000);

  // The role with the server's own ID is @everyone
  const roles = mentions.roles.filter((id) => id !== experience.discordAlerts?.guildId);
  const content = [...roles.map((id) => `<@&${id}>`), ...mentions.users.map((id) => `<@${id}>`)].join(' ');
  return {
    ...(content ? { content } : {}),
    embeds: [embed.toJSON()],
    components: [row(alertButtons(alert, experience.universeId))],
    allowed_mentions: { parse: [], roles, users: mentions.users },
  };
}

function testMessage(experience) {
  const embed = new EmbedBuilder()
    .setAuthor(author(experience))
    .setTitle('Test alert')
    .setDescription('It works! Alerts from this experience will be sent to this channel.')
    .setColor(COLOUR)
    .setTimestamp();
  return {
    embeds: [embed.toJSON()],
    components: [row([linkButton('Open', panelUrl({ experience: experience.universeId }))])],
    allowed_mentions: { parse: [] },
  };
}

// ---------- after someone did something about an alert ----------

// What someone did, like "Banned for 30 days by Ricky: Using exploits"
const outcome = (what, username, text) => `${what} by ${plain(username)}${text ? `: ${plain(oneLine(text), 200)}` : ''}`;

const json = (item) => (typeof item?.toJSON === 'function' ? item.toJSON() : item);

// The lines a message has about what staff did
const outcomesOf = ({ embeds }) => json(embeds[0])?.fields?.find((field) => field.name === OUTCOMES)?.value.split('\n') ?? [];

// An alert's message ({ embeds, components }) with `line` in the list of what staff did, and without the buttons for the
// verbs in `gone`
function withOutcome(message, line, gone) {
  const [embed = {}, ...others] = message.embeds.map(json);
  const fields = (embed.fields ?? []).filter((field) => field.name !== OUTCOMES);
  const lines = [...outcomesOf(message), line].filter(Boolean);
  while (lines.join('\n').length > MAX.value) lines.shift();
  if (lines.length) fields.push({ name: OUTCOMES, value: lines.join('\n') });
  return {
    embeds: [{ ...embed, fields }, ...others],
    components: message.components
      .map(json)
      .map((item) => ({ ...item, components: item.components.map(json).filter((button) => !gone.includes(parseCustomId(button.custom_id)?.verb)) }))
      .filter((item) => item.components.length),
  };
}

// ---------- forms ----------

// The game's preset reasons for a verb (kick or ban), each with a `value` it's picked by. That changes when the preset does, so
// nobody gives a reason or a duration they didn't see.
function presetsFor(experience, verb) {
  const isFor = ({ commands }) => list(commands, 1000).some((command) => command.toLowerCase() === verb);
  const byValue = new Map();
  for (const { name, reason, days = null } of list(experience.config?.presetReasons, 1000).filter(isFor)) {
    const value = sha256(JSON.stringify([name, reason, days])).slice(0, 32);
    byValue.set(value, { value, name, reason, days });
  }
  return [...byValue.values()];
}

const durationText = (days) => (days ? pluralize(days, 'day') : 'Permanent');

function presetOption({ value, name, reason, days }, verb) {
  const about = [verb === 'ban' ? durationText(days) : '', oneLine(reason ?? '')].filter(Boolean).join(' · ');
  return { label: cut(oneLine(name), MAX.option), value, ...(about ? { description: cut(about, MAX.option) } : {}) };
}

// The form for kicking or banning a player. `name` is their username, when it's known.
function reasonForm({ verb, universeId, userId }, { name = null, presets = [] }) {
  const isBan = verb === 'ban';
  const modal = new ModalBuilder()
    .setCustomId(customId(verb, universeId, userId))
    .setTitle(cut(`${isBan ? 'Ban' : 'Kick'} ${name ?? `user ${userId}`}`, MAX.title));
  if (presets.length) {
    modal.addLabelComponents((label) =>
      label.setLabel('Preset reason').setStringSelectMenuComponent((menu) =>
        menu
          .setCustomId('preset')
          .setPlaceholder('Pick a reason')
          .setRequired(false)
          .setMinValues(0)
          .addOptions(presets.slice(0, MAX.options).map((preset) => presetOption(preset, verb)))
      )
    );
  }
  modal.addLabelComponents((label) => {
    label.setLabel(presets.length ? 'Your own reason' : 'Reason');
    if (presets.length) label.setDescription('If you write one, it replaces the preset reason.');
    return label.setTextInputComponent((input) =>
      input.setCustomId('reason').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(MAX_REASON).setPlaceholder('Shown to the player')
    );
  });
  if (isBan) {
    modal.addLabelComponents((label) =>
      label
        .setLabel('Duration in days')
        .setDescription(presets.length ? 'Leave it empty for what the preset says, or a permanent ban.' : 'Leave it empty for a permanent ban.')
        .setTextInputComponent((input) => input.setCustomId('days').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(5))
    );
  }
  return modal;
}

// The form for answering a help ticket. `name` is the username of who sent it, when it's known.
const answerForm = ({ verb, universeId, ticketId }, { name = null }) =>
  new ModalBuilder()
    .setCustomId(customId(verb, universeId, ticketId))
    .setTitle(cut(name ? `Answer ${name}'s ticket` : 'Answer the ticket', MAX.title))
    .addLabelComponents((label) =>
      label.setLabel('Your answer').setTextInputComponent((input) =>
        input.setCustomId('text').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(500).setPlaceholder('Shown to the player in the game')
      )
    );

module.exports = {
  cleanAlert,
  cut,
  plain,
  alertMessage,
  testMessage,
  parseCustomId,
  outcome,
  outcomesOf,
  withOutcome,
  presetsFor,
  reasonForm,
  answerForm,
};
