const { EmbedBuilder, Events } = require('discord.js');
const { formatTimestamp, truncate } = require('../utils/format');
const { isHoneypotWarning, ensureHoneypotWarning } = require('../utils/honeypot');
const { sendLog } = require('../utils/logs');

const deletedEmbed = () => new EmbedBuilder().setFooter({ text: formatTimestamp() }).setColor('#ff0000');

module.exports = {
  name: Events.MessageDelete,
  async execute(message) {
    if (!message.partial && message.inGuild() && isHoneypotWarning(message)) {
      return ensureHoneypotWarning(message.guild);
    }
    if (message.partial || !message.inGuild() || message.author.bot) return;

    const embeds = [];
    if (message.content) {
      embeds.push(
        deletedEmbed()
          .setTitle('🗑️ Message Deleted')
          .setDescription(`**User Profile:** <@${message.author.id}>\n**Channel:** <#${message.channelId}>\n**Content:** ${truncate(message.content, 3800)}`)
      );
    }

    for (const attachment of message.attachments.values()) {
      embeds.push(
        deletedEmbed()
          .setTitle('🖼️ Attachment Deleted')
          .setDescription(`**User Profile:** <@${message.author.id}>\n**Channel:** <#${message.channelId}>`)
          .setImage(attachment.proxyURL)
      );
    }

    // a message can hold at most 10 embeds
    for (let i = 0; i < embeds.length; i += 10) {
      await sendLog(message.guild, 'messageLogs', { embeds: embeds.slice(i, i + 10) });
    }
  },
};
