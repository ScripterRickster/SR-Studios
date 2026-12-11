const { SlashCommandBuilder, EmbedBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { formatTimestamp } = require('../utils/format');
const { sendLog } = require('../utils/logs');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('private_message')
    .setDescription('Sends a private message to a user (logged).')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption(option =>
      option.setName('user')
        .setDescription('User to send the message to')
        .setRequired(true))
    .addStringOption(option =>
      option.setName('message')
        .setDescription('Content of the message')
        .setRequired(true)
        .setMaxLength(1800)),

  async execute(interaction) {
    const user = interaction.options.getUser('user');
    const message = interaction.options.getString('message');

    try {
      await user.send({
        content: `# **New Message From: ${interaction.user}**\n# Message: "${message}"\n### *This message is logged.*`
      });

      const logEmbed = new EmbedBuilder()
        .setTitle('Private Message Log')
        .setDescription(`**To:** ${user}\n**From:** ${interaction.user}\n**Message:** ${message}\n**Time:** ${formatTimestamp()}`);

      await sendLog(interaction.guild, 'moderationLogs', { embeds: [logEmbed] });

      await interaction.reply({
        content: `✅ Successfully sent the message to ${user}.`,
        flags: MessageFlags.Ephemeral
      });
    } catch (err) {
      console.error(err);
      await interaction.reply({ content: '❌ Failed to send the message.', flags: MessageFlags.Ephemeral });
    }
  }
};
