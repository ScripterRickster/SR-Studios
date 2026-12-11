const { Events } = require('discord.js');
const { getGuildConfig } = require('../utils/guildConfig');
const { handleHoneypotMessage } = require('../utils/honeypot');

module.exports = {
  name: Events.MessageCreate,
  async execute(message) {
    if (!message.inGuild() || message.author.bot || message.system) return;

    const { channels } = await getGuildConfig(message.guildId);
    if (message.channelId === channels.honeypot) await handleHoneypotMessage(message);
  },
};
