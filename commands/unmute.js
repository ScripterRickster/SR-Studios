const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { recordModAction } = require('../utils/modlog');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('unmute')
    .setDescription('Remove a user timeout.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption(opt => opt.setName('user').setDescription('User to unmute').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason for unmute').setRequired(true)),

  async execute(interaction) {
    const target = interaction.options.getMember('user');
    const reason = interaction.options.getString('reason');

    if (!target?.isCommunicationDisabled()) {
      return interaction.reply({ content: '❌ That user is not muted.', flags: MessageFlags.Ephemeral });
    }
    if (!target.moderatable) {
      return interaction.reply({ content: '❌ Cannot unmute this user.', flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await target.timeout(null, reason);
    await recordModAction(interaction, { type: 'Unmute', user: target.user, reason });
    await interaction.editReply(`✅ Unmuted <@${target.id}>.`);
  }
};
