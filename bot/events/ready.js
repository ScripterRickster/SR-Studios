const { ActivityType, Events } = require('discord.js');
const { ensureHoneypotWarning } = require('../utils/honeypot');

module.exports = {
  name: Events.ClientReady,
  once: true,
  execute(client) {
    console.log(`✅ Logged in as ${client.user.tag}`);
    client.user.setPresence({
      activities: [{ name: 'SR Studios | https://sr-studios.onrender.com/', type: ActivityType.Watching }],
      status: 'online',
    });

    // The warning may have been deleted while the bot was offline
    for (const guild of client.guilds.cache.values()) {
      ensureHoneypotWarning(guild).catch((err) =>
        console.error(`❌ Honeypot warning check failed in ${guild.name}:`, err)
      );
    }
  },
};