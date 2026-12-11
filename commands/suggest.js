const { SlashCommandBuilder, EmbedBuilder, ChannelFlags, ChannelType, MessageFlags } = require('discord.js');
const { getConfiguredChannel } = require('../utils/guildConfig');
const { truncate } = require('../utils/format');

// Tags members can pick: the suggestions forum's own tags, minus moderator-only ones like "Accepted".
async function getPickableTags(guild) {
  const channel = await getConfiguredChannel(guild, 'suggestions');
  return channel?.type === ChannelType.GuildForum ? channel.availableTags.filter((tag) => !tag.moderated) : [];
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('suggest')
    .setDescription('Submit a suggestion.')
    .addStringOption((opt) =>
      opt.setName('suggestion').setDescription('Your suggestion').setRequired(true).setMaxLength(3000)
    )
    .addStringOption((opt) =>
      opt.setName('tag').setDescription('What your suggestion is about').setAutocomplete(true)
    ),

  async autocomplete(interaction) {
    const query = interaction.options.getFocused().toLowerCase();
    const tags = await getPickableTags(interaction.guild);
    await interaction.respond(
      tags
        .filter((tag) => tag.name.toLowerCase().includes(query))
        .slice(0, 25)
        .map((tag) => ({ name: tag.name, value: tag.name }))
    );
  },

  async execute(interaction) {
    const suggestion = interaction.options.getString('suggestion');
    const input = interaction.options.getString('tag');
    const channel = await getConfiguredChannel(interaction.guild, 'suggestions');

    if (!channel) {
      return interaction.reply({
        content: '❌ Suggestions have not been set up yet. An admin needs to run `/config set_channel`.',
        flags: MessageFlags.Ephemeral,
      });
    }

    const isForum = channel.type === ChannelType.GuildForum;
    const tags = await getPickableTags(interaction.guild);
    const tag = input && tags.find((existing) => existing.name.toLowerCase() === input.toLowerCase());
    const needsTag = isForum && !tag && (input || channel.flags.has(ChannelFlags.RequireTag));
    if (needsTag && tags.length) {
      return interaction.reply({
        content: `❌ Pick one of these tags: ${tags.map((existing) => `\`${existing.name}\``).join(', ')}`,
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const embed = new EmbedBuilder()
      .setAuthor({ name: interaction.member.displayName, iconURL: interaction.user.displayAvatarURL() })
      .setTitle(tag ? `💡 Suggestion: ${tag.name}` : '💡 Suggestion')
      .setDescription(suggestion)
      .setColor('#f5930a')
      .setFooter({ text: `User ID: ${interaction.user.id}` })
      .setTimestamp();

    let message;
    if (isForum) {
      const thread = await channel.threads.create({
        name: truncate(suggestion.replace(/\s+/g, ' '), 100),
        message: { embeds: [embed] },
        appliedTags: tag ? [tag.id] : [],
      });
      message = await thread.fetchStarterMessage();
    } else {
      message = await channel.send({ embeds: [embed] });
    }

    await message
      .react('👍')
      .then(() => message.react('👎'))
      .catch(() => {});
    await interaction.editReply(`✅ Your suggestion has been posted: ${message.url}`);
  },
};
