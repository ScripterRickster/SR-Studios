const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { recordModAction } = require('../utils/modlog');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('unban')
    .setDescription('Unban a previously banned user.')
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .addUserOption(opt => opt.setName('user').setDescription('User to unban').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason for unban').setRequired(true)),

  async execute(interaction) {
    const user = interaction.options.getUser('user');
    const reason = interaction.options.getString('reason');

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const ban = await interaction.guild.bans.fetch(user.id).catch(() => null);
    if (!ban) return interaction.editReply('❌ That user is not banned.');

    await interaction.guild.members.unban(user.id, reason);
    await recordModAction(interaction, { type: 'Unban', user, reason });
    await interaction.editReply(`✅ Unbanned <@${user.id}>.`);
  }
};
