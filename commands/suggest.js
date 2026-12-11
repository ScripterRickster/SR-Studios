const { SlashCommandBuilder, EmbedBuilder, ChannelType, MessageFlags } = require('discord.js');
const { getGuildConfig, getConfiguredChannel, autocompleteSuggestionTags } = require('../utils/guildConfig');
const { truncate } = require('../utils/format');

// Finds the forum tag matching a suggestion tag, creating it on the forum if there's room.
async function getForumTag(forum, name) {
  const find = (tags) => tags.find((tag) => tag.name.toLowerCase() === name.toLowerCase());
  const existing = find(forum.availableTags);
  if (existing || forum.availableTags.length >= 20) return existing;

  const updated = await forum.setAvailableTags([...forum.availableTags, { name }]).catch(() => null);
  return updated ? find(updated.availableTags) : undefined;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('suggest')
    .setDescription('Submit a suggestion.')
    .addStringOption((opt) =>
      opt.setName('tag').setDescription('What your suggestion is about').setRequired(true).setAutocomplete(true)
    )
    .addStringOption((opt) =>
      opt.setName('suggestion').setDescription('Your suggestion').setRequired(true).setMaxLength(3000)
    ),

  autocomplete: autocompleteSuggestionTags,

  async execute(interaction) {
    const { suggestionTags } = await getGuildConfig(interaction.guild.id);
    const input = interaction.options.getString('tag');
    const tag = suggestionTags.find((existing) => existing.toLowerCase() === input.toLowerCase());
    const suggestion = interaction.options.getString('suggestion');
    const channel = await getConfiguredChannel(interaction.guild, 'suggestions');

    if (!channel) {
      return interaction.reply({
        content: '❌ Suggestions have not been set up yet. An admin needs to run `/config set_channel`.',
        flags: MessageFlags.Ephemeral,
      });
    }
    if (!tag) {
      return interaction.reply({
        content: suggestionTags.length
          ? `❌ Unknown tag. Pick one of: ${suggestionTags.map((existing) => `\`${existing}\``).join(', ')}`
          : '❌ There are no suggestion tags yet. An admin can add some with `/config suggestion_tags add`.',
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const embed = new EmbedBuilder()
      .setAuthor({ name: interaction.member.displayName, iconURL: interaction.user.displayAvatarURL() })
      .setTitle(`💡 Suggestion: ${tag}`)
      .setDescription(suggestion)
      .setColor('#f5930a')
      .setFooter({ text: `User ID: ${interaction.user.id}` })
      .setTimestamp();

    let message;
    if (channel.type === ChannelType.GuildForum) {
      const forumTag = await getForumTag(channel, tag);
      const thread = await channel.threads.create({
        name: truncate(suggestion.replace(/\s+/g, ' '), 100),
        message: { embeds: [embed] },
        appliedTags: forumTag ? [forumTag.id] : [],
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
