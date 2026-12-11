const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { recordModAction } = require('../utils/modlog');
const { checkHierarchy } = require('../utils/permissions');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('kick')
    .setDescription('Kick a user from the server.')
    .setDefaultMemberPermissions(PermissionFlagsBits.KickMembers)
    .addUserOption(opt => opt.setName('user').setDescription('User to kick').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason for kick').setRequired(true)),

  async execute(interaction) {
    const member = interaction.options.getMember('user');
    const reason = interaction.options.getString('reason');

    if (!member) {
      return interaction.reply({ content: '❌ That user is not in this server.', flags: MessageFlags.Ephemeral });
    }
    const problem = checkHierarchy(interaction, member);
    if (problem) return interaction.reply({ content: problem, flags: MessageFlags.Ephemeral });
    if (!member.kickable) {
      return interaction.reply({ content: '❌ Cannot kick this user.', flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await member.send(`🔨 You were kicked from ${interaction.guild.name} for: **${reason}**`).catch(() => {});
    await member.kick(reason);
    await recordModAction(interaction, { type: 'Kick', user: member.user, reason });
    await interaction.editReply(`✅ Kicked <@${member.id}>.`);
  }
};
