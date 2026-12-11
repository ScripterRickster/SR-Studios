const { SlashCommandBuilder, EmbedBuilder, ChannelType, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { formatTimestamp } = require('../utils/format');
const { sendLog } = require('../utils/logs');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('send_embed')
    .setDescription('Sends an embedded message to a selected channel.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addStringOption(option =>
      option.setName('message')
        .setDescription('Message content')
        .setRequired(true)
        .setMaxLength(3800))
    .addStringOption(option =>
      option.setName('mention_type')
        .setDescription('Choose the mention type')
        .setRequired(true)
        .addChoices(
          { name: 'Everyone', value: 'Everyone' },
          { name: 'Here', value: 'Here' },
          { name: 'None', value: 'None'}
        ))
    .addChannelOption(option =>
      option.setName('channel')
        .setDescription('Target channel')
        .setRequired(true)
        .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement))
    .addStringOption(option =>
      option.setName('title')
        .setDescription('Embed title')
        .setRequired(true)
        .setMaxLength(256))
    .addStringOption(option =>
      option.setName('colour')
          .setDescription('Embed colour')
          .setRequired(true)
          .addChoices(
            {name: 'Red', value: '#FF0000'},
            {name: 'Orange', value: '#FFA500'},
            {name: 'Yellow', value: '#FFFF00'},
            {name: 'Green', value: '#00FF00'},
            {name: 'Blue', value: '#0000FF'},
            {name: 'Purple', value: '#800080'},
            {name: 'Pink', value: '#FFC0CB'},
            {name: 'Black', value: '#000000'},
            {name: 'White', value: '#FFFFFF'},
          )),

  async execute(interaction) {
    const msg = interaction.options.getString('message');
    const mentionType = interaction.options.getString('mention_type').toLowerCase();
    const title = interaction.options.getString('title');
    const embedColour = interaction.options.getString('colour');
    const targetChannel = interaction.options.getChannel('channel');

    // The bot posts with its own permissions, so make sure the user could do this themselves.
    const memberPermissions = targetChannel.permissionsFor(interaction.member);
    if (!memberPermissions.has([PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages])) {
      return interaction.reply({ content: "❌ You can't send messages in that channel.", flags: MessageFlags.Ephemeral });
    }
    if (mentionType !== 'none' && !memberPermissions.has(PermissionFlagsBits.MentionEveryone)) {
      return interaction.reply({
        content: "❌ You don't have permission to mention @everyone or @here in that channel.",
        flags: MessageFlags.Ephemeral
      });
    }

    const embed = new EmbedBuilder()
      .setTitle(title)
      .setDescription(`**Message:** ${msg}\n**Posted by:** ${interaction.user}\n**Time:** ${formatTimestamp()}`)
      .setColor(embedColour);

    let mentionText = '';
    if (mentionType === 'here') mentionText = '@here';
    if (mentionType === 'everyone') mentionText = '@everyone';

    await targetChannel.send({ content: mentionText, embeds: [embed] });

    await interaction.reply({
      content: `✅ Embed sent in <#${targetChannel.id}>`,
      flags: MessageFlags.Ephemeral
    });

    await sendLog(interaction.guild, 'moderationLogs', `📢 <@${interaction.member.id}> sent an embed to <#${targetChannel.id}>: **${title}**`);
  }
};
