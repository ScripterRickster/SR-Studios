const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { recordModAction } = require('../utils/modlog');
const { checkHierarchy } = require('../utils/permissions');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('ban')
    .setDescription('Ban a user from the server.')
    .setDefaultMemberPermissions(PermissionFlagsBits.BanMembers)
    .addUserOption(opt => opt.setName('user').setDescription('User to ban').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason for ban').setRequired(true)),

  async execute(interaction) {
    const user = interaction.options.getUser('user');
    const member = interaction.options.getMember('user');
    const reason = interaction.options.getString('reason');

    if (member) {
      const problem = checkHierarchy(interaction, member);
      if (problem) return interaction.reply({ content: problem, flags: MessageFlags.Ephemeral });
      if (!member.bannable) {
        return interaction.reply({ content: '❌ Cannot ban this user.', flags: MessageFlags.Ephemeral });
      }
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await user.send(`🚫 You were banned from ${interaction.guild.name} for: **${reason}**`).catch(() => {});
    await interaction.guild.members.ban(user.id, { reason });
    await recordModAction(interaction, { type: 'Ban', user, reason });
    await interaction.editReply(`✅ Banned <@${user.id}>.`);
  }
};
