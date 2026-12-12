const { ActivityType, Events } = require('discord.js');
const { ensureHoneypotWarning } = require('../utils/honeypot');
const { refreshTicketPanel, setMissingTicketExpiry } = require('../utils/tickets');

module.exports = {
  name: Events.ClientReady,
  once: true,
  execute(client) {
    console.log(`Logged in as ${client.user.tag}`);
    client.user.setPresence({
      activities: [{ name: 'SR Studios | https://sr-studios.onrender.com/', type: ActivityType.Watching }],
      status: 'online',
    });

    // The warning may have been deleted while the bot was offline, and posted messages may be from an older version
    for (const guild of client.guilds.cache.values()) {
      ensureHoneypotWarning(guild).catch((err) =>
        console.error(`Honeypot warning check failed in ${guild.name}:`, err)
      );
      refreshTicketPanel(guild).catch((err) => console.error(`Ticket panel refresh failed in ${guild.name}:`, err));
      setMissingTicketExpiry(guild).catch((err) => console.error(`Ticket expiry backfill failed in ${guild.name}:`, err));
    }
  },
};