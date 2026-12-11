const { getConfiguredChannel } = require('./guildConfig');

// Sends to the guild's configured channel for `type` (see CHANNEL_TYPES). Never throws, so a
// missing/broken log channel can't fail the action that triggered the log.
async function sendLog(guild, type, payload) {
  try {
    const channel = await getConfiguredChannel(guild, type);
    if (!channel) return;

    const options = typeof payload === 'string' ? { content: payload } : payload;
    await channel.send({ allowedMentions: { parse: [] }, ...options });
  } catch (err) {
    console.error(`❌ Failed to send ${type} log in ${guild.name}:`, err);
  }
}

module.exports = { sendLog };
