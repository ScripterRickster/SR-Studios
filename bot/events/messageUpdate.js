const { EmbedBuilder, Events } = require('discord.js');
const { formatTimestamp, truncate } = require('../utils/format');
const { sendLog } = require('../utils/logs');

module.exports = {
  name: Events.MessageUpdate,
  async execute(oldMessage, newMessage) {
    if (oldMessage.partial || newMessage.partial || !newMessage.inGuild() || oldMessage.author.bot) return;
    if (oldMessage.content === newMessage.content) return;

    const embed = new EmbedBuilder()
      .setTitle('✏️ Message Edited')
      .setDescription(
        `**User Profile:** <@${newMessage.author.id}>\n**Channel:** <#${newMessage.channelId}>\n**Old:** ${truncate(oldMessage.content, 1900)}\n**New:** ${truncate(newMessage.content, 1900)}`
      )
      .setColor('#ffff00')
      .setFooter({ text: formatTimestamp() });

    await sendLog(newMessage.guild, 'messageLogs', { embeds: [embed] });
  },
};
