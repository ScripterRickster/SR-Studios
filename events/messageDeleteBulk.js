const { Events } = require('discord.js');
const { isHoneypotWarning, ensureHoneypotWarning } = require('../utils/honeypot');

module.exports = {
  name: Events.MessageBulkDelete,
  async execute(messages) {
    const warning = messages.find((message) => !message.partial && isHoneypotWarning(message));
    if (warning) await ensureHoneypotWarning(warning.guild);
  },
};
