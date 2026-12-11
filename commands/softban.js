const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { recordModAction } = require('../utils/modlog');
const { checkHierarchy } = require('../utils/permissions');
const { softban } = require('../utils/softban');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('softban')
    .setDescription('Remove a user and delete their recent messages without a lasting ban.')
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .addUserOption(opt => opt.setName('user').setDescription('User to softban').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason for softban').setRequired(true))
    .addIntegerOption(opt =>
      opt
        .setName('delete_messages')
        .setDescription('How far back to delete their messages (default: previous day)')
        .addChoices(
          { name: 'Previous hour', value: 60 * 60 },
          { name: 'Previous 6 hours', value: 6 * 60 * 60 },
          { name: 'Previous day', value: 24 * 60 * 60 },
          { name: 'Previous 3 days', value: 3 * 24 * 60 * 60 },
          { name: 'Previous 7 days', value: 7 * 24 * 60 * 60 }
        )),

  async execute(interaction) {
    const user = interaction.options.getUser('user');
    const member = interaction.options.getMember('user');
    const reason = interaction.options.getString('reason');
    const deleteMessageSeconds = interaction.options.getInteger('delete_messages') ?? 24 * 60 * 60;

    if (member) {
      const problem = checkHierarchy(interaction, member);
      if (problem) return interaction.reply({ content: problem, flags: MessageFlags.Ephemeral });
      if (!member.bannable) {
        return interaction.reply({ content: '❌ Cannot softban this user.', flags: MessageFlags.Ephemeral });
      }
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await user
      .send(`👢 You were softbanned from ${interaction.guild.name} for: **${reason}**\nYour recent messages were deleted, but you can rejoin the server.`)
      .catch(() => {});
    await softban(interaction.guild, user, reason, deleteMessageSeconds);
    await recordModAction(interaction, { type: 'Softban', user, reason, duration: 'N/A' });
    await interaction.editReply(`✅ Softbanned <@${user.id}>.`);
  }
};
