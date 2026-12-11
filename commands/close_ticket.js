const { SlashCommandBuilder, ChannelType, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { getGuildConfig } = require('../utils/guildConfig');
const { sendLog } = require('../utils/logs');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('close_ticket')
    .setDescription('Closes an open ticket.')
    .addChannelOption(option =>
      option.setName('ticket')
        .setDescription('Ticket channel to close')
        .setRequired(true)
        .addChannelTypes(ChannelType.GuildText))
    .addStringOption(option =>
      option.setName('reason')
        .setDescription('Reason for closing')
        .setRequired(true)),

  async execute(interaction) {
    const ticketChannel = interaction.options.getChannel('ticket');
    const reason = interaction.options.getString('reason');
    const { ticketCategoryId, supportRoleId } = await getGuildConfig(interaction.guild.id);

    // Ticket channels are named "<username>-<user ID>"; support staff can close any ticket.
    const isTicket = Boolean(ticketCategoryId) && ticketChannel.parentId === ticketCategoryId;
    const isOwner = ticketChannel.name.endsWith(`-${interaction.user.id}`);
    const isStaff =
      interaction.member.roles.cache.has(supportRoleId) ||
      ticketChannel.permissionsFor(interaction.member).has(PermissionFlagsBits.ManageChannels);

    if (!isTicket || !(isOwner || isStaff)) {
      return interaction.reply({
        content: '❌ This does not appear to be a valid ticket.',
        flags: MessageFlags.Ephemeral
      });
    }

    await interaction.reply({ content: 'Closing ticket...', flags: MessageFlags.Ephemeral });
    await ticketChannel.delete();

    await sendLog(interaction.guild, 'ticketLogs', `🗑️ <@${interaction.member.id}> closed ticket **#${ticketChannel.name}** for reason: **${reason}**`);
  }
};

// bruh