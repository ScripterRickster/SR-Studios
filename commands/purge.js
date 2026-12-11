const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { sendLog } = require('../utils/logs');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('purge')
    .setDescription('Deletes a number of recent messages.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageMessages)
    .addIntegerOption(option =>
      option.setName('messages')
        .setDescription('Number of messages to delete (max 100)')
        .setRequired(true)
        .setMinValue(1)
        .setMaxValue(100)),

  async execute(interaction) {
    const amount = interaction.options.getInteger('messages');

    try {
      // `true` skips messages older than 14 days, which Discord can't bulk delete
      const deleted = await interaction.channel.bulkDelete(amount, true);
      await interaction.reply({
        content: `✅ Deleted ${deleted.size} messages.${deleted.size < amount ? ' Messages older than 14 days were skipped.' : ''}`,
        flags: MessageFlags.Ephemeral
      });

      await sendLog(interaction.guild, 'moderationLogs', `🧹 <@${interaction.member.id}> purged ${deleted.size} messages in <#${interaction.channel.id}>`);
    } catch (err) {
      console.error(err);
      await interaction.reply({
        content: '❌ Could not delete messages. Make sure I have the Manage Messages permission here.',
        flags: MessageFlags.Ephemeral
      });
    }
  }
};