const { EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const { getConfiguredChannel } = require('./guildConfig');
const { recordModAction } = require('./modlog');
const { softban } = require('./softban');

const WARNING_TITLE = 'Do Not Send Messages Here';
const DELETE_MESSAGE_SECONDS = 24 * 60 * 60;
const REASON = 'Sent a message in the honeypot channel';

// Spam bots often post several messages at once; only softban each user once.
const inProgress = new Set();

// Older warnings had an emoji before the title, so match on the end of it.
const isHoneypotWarning = (message) =>
  message.author?.id === message.client.user.id && Boolean(message.embeds[0]?.title?.endsWith(WARNING_TITLE));

const buildWarning = () => ({
  embeds: [
    new EmbedBuilder()
      .setTitle(WARNING_TITLE)
      .setDescription(
        'This channel is a trap for spam bots and compromised accounts.\n\n' +
          '**Anyone who sends a message here will be automatically softbanned**: removed from the server with their recent messages deleted.\n\n' +
          'If your account was compromised, secure it and you are welcome to rejoin.'
      )
      .setColor('#e5484d'),
  ],
});

// Posts the warning embed in the guild's honeypot channel unless it's already there.
async function ensureHoneypotWarning(guild) {
  const channel = await getConfiguredChannel(guild, 'honeypot');
  if (!channel) return;

  const recentMessages = await channel.messages.fetch({ limit: 50 });
  const warning = recentMessages.find(isHoneypotWarning);
  if (!warning) await channel.send(buildWarning());
  else if (warning.embeds[0].title !== WARNING_TITLE) await warning.edit(buildWarning());
}

// Softbans the author of a message sent in the honeypot channel. Staff are left alone so they can post notices.
async function handleHoneypotMessage(message) {
  const key = `${message.guildId}:${message.author.id}`;
  if (inProgress.has(key)) return;
  inProgress.add(key);

  try {
    const member = message.member ?? (await message.guild.members.fetch(message.author.id).catch(() => null));
    if (!member || member.permissionsIn(message.channel).has(PermissionFlagsBits.ManageMessages)) return;

    if (!member.bannable) {
      await message.delete().catch(() => {});
      return;
    }

    await member
      .send(
        `You were softbanned from ${message.guild.name} because your account sent a message in a channel that only exists to catch spam bots.\n` +
          'If you did not send it, your account may be compromised: change your password and turn on 2-step verification. You can rejoin the server afterwards.'
      )
      .catch(() => {});
    await softban(message.guild, member.user, REASON, DELETE_MESSAGE_SECONDS);
    await recordModAction(
      { guild: message.guild, user: message.client.user },
      { type: 'Softban', user: member.user, reason: REASON, duration: 'N/A' }
    );
  } finally {
    inProgress.delete(key);
  }
}

module.exports = { isHoneypotWarning, ensureHoneypotWarning, handleHoneypotMessage };
