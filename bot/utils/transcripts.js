const { cleanContent } = require('discord.js');
const { escapeHtml, pluralize } = require('./format');

const MAX_MESSAGES = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

// The ticket's messages, oldest first, without system messages like pins.
async function fetchTicketMessages(channel) {
  const messages = [];
  let before;
  while (messages.length < MAX_MESSAGES) {
    const batch = await channel.messages.fetch({ limit: 100, before, cache: false });
    messages.push(...batch.values());
    if (batch.size < 100) break;
    before = batch.lastKey();
  }
  return messages.filter((message) => !message.system).reverse();
}

function toTranscriptMessage(message) {
  const clean = (text) => (text ? cleanContent(text, message.channel) : text);
  return {
    authorId: message.author.id,
    authorName: message.member?.displayName ?? message.author.displayName,
    avatarUrl: message.author.displayAvatarURL({ size: 64 }),
    bot: message.author.bot,
    content: message.cleanContent,
    attachments: message.attachments.map(({ name, url }) => ({ name, url })),
    embeds: message.embeds.map((embed) => ({
      title: embed.title,
      description: clean(embed.description),
      fields: embed.fields.map(({ name, value }) => ({ name, value: clean(value) })),
    })),
    createdAt: message.createdAt,
  };
}

const formatDate = (date) => (date ? `${new Date(date).toISOString().slice(0, 16).replace('T', ' ')} UTC` : 'Unknown');
const isHttps = (url) => typeof url === 'string' && url.startsWith('https://');
// Escaped text with Discord's **bold** applied
const formatText = (text) => escapeHtml(text).replace(/\*\*(.+?)\*\*/gs, '<strong>$1</strong>');

function renderMessage(message) {
  const embeds = message.embeds.map((embed) => {
    const parts = [
      embed.title && `<div class="embed-title">${escapeHtml(embed.title)}</div>`,
      embed.description && `<div>${formatText(embed.description)}</div>`,
      ...embed.fields.map(
        (field) =>
          `<div class="field"><div class="field-name">${escapeHtml(field.name)}</div><div>${formatText(field.value ?? '')}</div></div>`
      ),
    ];
    return `<div class="embed">${parts.filter(Boolean).join('')}</div>`;
  });
  const attachments = message.attachments
    .filter((attachment) => isHttps(attachment.url))
    .map(
      (attachment) =>
        `<a class="attachment" href="${escapeHtml(attachment.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(attachment.name)}</a>`
    );
  const avatar = isHttps(message.avatarUrl)
    ? `<img class="avatar" src="${escapeHtml(message.avatarUrl)}" alt="" width="40" height="40">`
    : '<div class="avatar"></div>';

  return `<article class="message">
  ${avatar}
  <div class="message-body">
    <div class="message-meta"><span class="author">${escapeHtml(message.authorName)}</span>${message.bot ? '<span class="tag">BOT</span>' : ''}<time datetime="${new Date(message.createdAt).toISOString()}">${formatDate(message.createdAt)}</time></div>
    ${message.content ? `<div class="content">${formatText(message.content)}</div>` : ''}${embeds.join('')}${attachments.join('')}
  </div>
</article>`;
}

// A standalone HTML page, used on the website and as the downloadable copy. The website version passes
// `downloadUrl` to add a toolbar showing how long the transcript stays online. Downloads pass `downloadedBy`
// (the Discord user ID) and `downloadedAt`, which go into the page's metadata so shared copies can be traced.
function renderTranscript(ticket, { downloadUrl, downloadedBy, downloadedAt } = {}) {
  const names = new Map(ticket.participants.map(({ userId, name }) => [userId, name]));
  const nameOf = (userId) => escapeHtml(names.get(userId) ?? userId ?? 'Unknown');
  const details = [
    ['Type', escapeHtml(ticket.type)],
    ['Opened by', nameOf(ticket.openerId)],
    ['Claimed by', ticket.claimedById ? nameOf(ticket.claimedById) : 'Not claimed'],
    ['Closed by', ticket.closedById ? nameOf(ticket.closedById) : 'Automatically'],
    ['Opened', formatDate(ticket.openedAt)],
    ['Closed', formatDate(ticket.closedAt)],
    ['Users involved', ticket.participants.map(({ name }) => escapeHtml(name)).join(', ')],
  ];
  if (ticket.closeReason) details.push(['Close reason', escapeHtml(ticket.closeReason)]);

  let toolbar = '';
  if (downloadUrl) {
    const daysLeft = Math.max(1, Math.ceil((new Date(ticket.expiresAt) - Date.now()) / DAY_MS));
    const expiry = ticket.expiresAt
      ? `<strong>${pluralize(daysLeft, 'day')} left</strong> to view this transcript here. It will be deleted on ${formatDate(ticket.expiresAt)}. `
      : '';
    toolbar = `<div class="toolbar"><p>${expiry}Download a copy to keep it.</p><a class="download" href="${escapeHtml(downloadUrl)}">Download</a></div>`;
  }
  const exportMeta = downloadedBy
    ? `\n<meta name="export-id" content="${escapeHtml(downloadedBy)}">` +
      `\n<meta name="export-time" content="${new Date(downloadedAt).toISOString()}">`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex">${exportMeta}
<title>Transcript: #${escapeHtml(ticket.channelName)} | SR Studios</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; background: #070a14; color: #eef1f8; font: 15px/1.5 system-ui, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif; }
  main { max-width: 860px; margin: 0 auto; padding: 32px 20px 48px; }
  header { padding-bottom: 20px; border-bottom: 1px solid rgba(255, 255, 255, 0.09); }
  .eyebrow { margin: 0; color: #9ba3b8; font-size: 0.8rem; letter-spacing: 0.08em; text-transform: uppercase; }
  h1 { margin: 4px 0 16px; font-size: 1.6rem; overflow-wrap: anywhere; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 6px 18px; margin: 0; }
  dt { color: #9ba3b8; }
  dd { margin: 0; overflow-wrap: anywhere; }
  .message { display: flex; gap: 14px; padding: 14px 0; border-bottom: 1px solid rgba(255, 255, 255, 0.05); }
  .avatar { flex-shrink: 0; width: 40px; height: 40px; border-radius: 50%; background: rgba(255, 255, 255, 0.09); }
  .message-body { flex: 1; min-width: 0; }
  .message-meta { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px; }
  .author { font-weight: 600; }
  .tag { padding: 0 5px; border-radius: 4px; background: #5865f2; color: #fff; font-size: 0.7rem; font-weight: 600; }
  time { color: #9ba3b8; font-size: 0.8rem; }
  .content, .embed { white-space: pre-wrap; overflow-wrap: anywhere; }
  .embed { margin-top: 6px; padding: 8px 12px; border-left: 4px solid #2b7bff; border-radius: 4px; background: rgba(255, 255, 255, 0.04); }
  .embed-title, .field-name { font-weight: 600; }
  .field { margin-top: 6px; }
  .attachment { display: block; margin-top: 6px; color: #6ea8ff; overflow-wrap: anywhere; }
  .empty { color: #9ba3b8; }
  .toolbar { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px 20px; margin-bottom: 24px; padding: 14px 18px; border: 1px solid rgba(255, 255, 255, 0.09); border-radius: 12px; background: rgba(255, 255, 255, 0.04); }
  .toolbar p { flex: 1 1 320px; margin: 0; color: #9ba3b8; }
  .toolbar strong { color: #f0a27c; }
  .download { padding: 8px 20px; border-radius: 999px; background: #2b7bff; color: #fff; font-weight: 600; text-decoration: none; }
  .download:hover { background: #4a8fff; }
</style>
</head>
<body>
<main>
  ${toolbar}
  <header>
    <p class="eyebrow">SR Studios Ticket Transcript</p>
    <h1>#${escapeHtml(ticket.channelName)}</h1>
    <dl>${details.map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`).join('')}</dl>
  </header>
  ${ticket.transcript.map(renderMessage).join('\n') || '<p class="empty">This ticket has no messages.</p>'}
</main>
</body>
</html>`;
}

const transcriptFileName = (ticket) => `transcript-${ticket.channelName}.html`;

module.exports = { fetchTicketMessages, toTranscriptMessage, renderTranscript, transcriptFileName };
