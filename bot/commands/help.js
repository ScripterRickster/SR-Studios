const { SlashCommandBuilder, EmbedBuilder, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { getGuildConfig } = require('../utils/guildConfig');
const { isDiscordLoginConfigured, isVerificationConfigured, getBaseUrl } = require('../utils/verification');
const { pluralize, truncate } = require('../utils/format');

// Staff commands are grouped by the permission Discord requires to use them by default
const groupOf = (permissions) =>
  !permissions ? 'General' : BigInt(permissions) & PermissionFlagsBits.ManageGuild ? 'Admin' : 'Moderation';

module.exports = {
  data: new SlashCommandBuilder()
    .setName('help')
    .setDescription('Shows the commands you can use and how tickets and verification work.'),

  async execute(interaction) {
    const groups = { General: [], Moderation: [], Admin: [] };
    const commands = interaction.client.commands
      .map((command) => command.data.toJSON())
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const { name, description, default_member_permissions: permissions } of commands) {
      // Like Discord's own command list, only show what this member can use
      if (permissions && !interaction.memberPermissions.has(BigInt(permissions))) continue;
      groups[groupOf(permissions)].push(`**/${name}** - ${description}`);
    }
    const fields = Object.entries(groups)
      .filter(([, lines]) => lines.length)
      .map(([name, lines]) => ({ name, value: truncate(lines.join('\n'), 1024) }));

    const { ticketPanel, transcriptRetentionDays } = await getGuildConfig(interaction.guild.id);
    const transcriptNote = isDiscordLoginConfigured()
      ? ` If a transcript is saved when it's closed, everyone involved can view and download it on the website for ${pluralize(transcriptRetentionDays, 'day')}. ` +
        `Log in there with Discord to see [your tickets](${getBaseUrl()}/tickets).`
      : '';
    fields.push({
      name: 'Tickets',
      value: ticketPanel?.channelId
        ? `Pick a ticket type from the panel in <#${ticketPanel.channelId}> to open a private channel with the support team. ` +
          'The support team can **Claim Ticket** to take it on, and you or staff can end it with **Close Ticket**. ' +
          'If you leave the server, your ticket is closed automatically and its transcript saved.' +
          transcriptNote
        : "Tickets haven't been set up in this server yet.",
    });

    if (isVerificationConfigured()) {
      fields.push({
        name: 'Verification',
        value:
          'Use **/verify** to link your Roblox account. Your verified roles and nickname are updated automatically. ' +
          'Run it again any time to re-verify or link a different account.',
      });
    }

    const embed = new EmbedBuilder().setTitle('Help').addFields(fields).setColor('#00AAFF');
    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },
};