const { SlashCommandBuilder, EmbedBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const mongoose = require('mongoose');
const Modlog = require('../models/Modlog');
const { truncate } = require('../utils/format');
const { sendLog } = require('../utils/logs');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('remove_modlog')
    .setDescription('Remove a specific modlog by ID.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addStringOption(opt => opt.setName('modlogid').setDescription('Modlog ID').setRequired(true))
    .addStringOption(opt => opt.setName('reason').setDescription('Reason for removal').setRequired(true)),

  async execute(interaction) {
    const id = interaction.options.getString('modlogid');
    const reason = interaction.options.getString('reason');

    const log = mongoose.isObjectIdOrHexString(id)
      ? await Modlog.findOne({ _id: id, guildId: interaction.guild.id })
      : null;
    if (!log) {
      return interaction.reply({ content: '❌ Modlog not found.', flags: MessageFlags.Ephemeral });
    }

    await log.deleteOne();
    await interaction.reply({ content: `✅ Deleted modlog \`${id}\`.`, flags: MessageFlags.Ephemeral });

    await sendLog(interaction.guild, 'moderationLogs', {
      embeds: [
        new EmbedBuilder()
          .setTitle('🗑️ Modlog Removed')
          .addFields(
            { name: 'Modlog', value: `${log.type} on <@${log.userId}> (\`${id}\`)`, inline: true },
            { name: 'Removed By', value: `${interaction.user}`, inline: true },
            { name: 'Reason', value: truncate(reason, 1024) }
          )
          .setColor('#ff9900')
          .setTimestamp(),
      ],
    });
  }
};
