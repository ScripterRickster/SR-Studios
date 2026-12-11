const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { recordModAction } = require('../utils/modlog');
const { checkHierarchy } = require('../utils/permissions');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('mute')
    .setDescription('Mute (timeout) a user.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption(opt => opt.setName('user').setDescription('User to mute').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason').setRequired(true))
    .addNumberOption(opt =>
      opt
        .setName('duration')
        .setDescription('Duration in minutes (max 28 days)')
        .setRequired(true)
        .setMinValue(1)
        .setMaxValue(40320)),

  async execute(interaction) {
    const target = interaction.options.getMember('user');
    const reason = interaction.options.getString('reason');
    const duration = interaction.options.getNumber('duration');

    if (!target) {
      return interaction.reply({ content: '❌ That user is not in this server.', flags: MessageFlags.Ephemeral });
    }
    const problem = checkHierarchy(interaction, target);
    if (problem) return interaction.reply({ content: problem, flags: MessageFlags.Ephemeral });
    if (!target.moderatable) {
      return interaction.reply({ content: '❌ Cannot mute this user.', flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await target.timeout(duration * 60_000, reason);
    await recordModAction(interaction, { type: 'Mute', user: target.user, reason, duration: `${duration} minutes` });
    await interaction.editReply(`✅ Muted <@${target.id}> for ${duration} minutes.`);
  }
};
