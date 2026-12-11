const { SlashCommandBuilder, EmbedBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const Modlog = require('../models/Modlog');
const { truncate } = require('../utils/format');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('view_modlogs')
    .setDescription('View all modlogs for a user.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ModerateMembers)
    .addUserOption(opt => opt.setName('user').setDescription('Target user').setRequired(true)),

  async execute(interaction) {
    const user = interaction.options.getUser('user');
    const logs = await Modlog.find({ userId: user.id, guildId: interaction.guild.id }).sort({ _id: -1 });

    if (!logs.length) {
      return interaction.reply({ content: 'No modlogs found for this user.', flags: MessageFlags.Ephemeral });
    }

    // Newest first, stopping before the embed description limit (4096 characters).
    const entries = [];
    let length = 0;
    for (const log of logs) {
      const entry = `📝 **Type:** ${log.type}\n👮 **Moderator:** <@${log.moderatorId}>\n📅 **Date:** ${log.timestamp}\n🗒️ **Reason:** ${truncate(log.reason ?? '', 500)}\n⏱️ **Duration:** ${log.duration}\n🆔 \`${log._id}\``;
      if (length + entry.length + 2 > 4000) break;
      entries.push(entry);
      length += entry.length + 2;
    }

    const embed = new EmbedBuilder()
      .setTitle(`${user.username}'s Modlogs`)
      .setDescription(entries.join('\n\n'))
      .setColor('#ffcc00');

    if (entries.length < logs.length) {
      embed.setFooter({ text: `Showing the ${entries.length} newest of ${logs.length} modlogs` });
    }

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  }
};
