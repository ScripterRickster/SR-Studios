const GuildConfig = require('../models/GuildConfig');

// Channel types that can be set with /config set_channel (stored key -> label shown in Discord).
const CHANNEL_TYPES = {
  messageLogs: 'Message Logs',
  moderationLogs: 'Moderation Logs',
  verificationLogs: 'Verification Logs',
  ticketLogs: 'Ticket Logs',
  bugReports: 'Bug Reports',
  suggestions: 'Suggestions',
};

// Configs only change through this module, so they can be cached instead of queried on every event.
const cache = new Map();

const withDefaults = (guildId, doc) => ({
  guildId,
  channels: {},
  verifiedRoleIds: [],
  suggestionTags: [],
  ...doc,
});

async function getGuildConfig(guildId) {
  if (!cache.has(guildId)) {
    cache.set(guildId, withDefaults(guildId, await GuildConfig.findOne({ guildId }).lean()));
  }
  return cache.get(guildId);
}

async function updateGuildConfig(guildId, update) {
  const doc = await GuildConfig.findOneAndUpdate({ guildId }, update, { new: true, upsert: true }).lean();
  const config = withDefaults(guildId, doc);
  cache.set(guildId, config);
  return config;
}

async function getConfiguredChannel(guild, type) {
  const { channels } = await getGuildConfig(guild.id);
  return guild.channels.cache.get(channels[type]) ?? null;
}

async function autocompleteSuggestionTags(interaction) {
  const { suggestionTags } = await getGuildConfig(interaction.guild.id);
  const query = interaction.options.getFocused().toLowerCase();
  await interaction.respond(
    suggestionTags
      .filter((tag) => tag.toLowerCase().includes(query))
      .slice(0, 25)
      .map((tag) => ({ name: tag, value: tag }))
  );
}

module.exports = {
  CHANNEL_TYPES,
  getGuildConfig,
  updateGuildConfig,
  getConfiguredChannel,
  autocompleteSuggestionTags,
};
