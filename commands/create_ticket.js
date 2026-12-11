const { SlashCommandBuilder, ChannelType, MessageFlags, PermissionFlagsBits } = require('discord.js');
const { getGuildConfig } = require('../utils/guildConfig');
const { sendLog } = require('../utils/logs');

const TICKET_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.ReadMessageHistory,
];

module.exports = {
  data: new SlashCommandBuilder()
    .setName('create_ticket')
    .setDescription('Creates a support ticket.')
    .addStringOption(option =>
      option.setName('reason')
        .setDescription('Reason for creating the ticket')
        .setRequired(true)
        .setMaxLength(1500)),

  async execute(interaction) {
    const reason = interaction.options.getString('reason');
    const userId = interaction.member.id;
    const username = interaction.user.username;
    const ticketName = `${username}-${userId}`;
    const { ticketCategoryId, supportRoleId } = await getGuildConfig(interaction.guild.id);
    const category = interaction.guild.channels.cache.get(ticketCategoryId);
    const supportRole = interaction.guild.roles.cache.get(supportRoleId);

    if (!category) {
      return interaction.reply({
        content: '❌ Tickets have not been set up yet. An admin needs to run `/config tickets`.',
        flags: MessageFlags.Ephemeral
      });
    }

    await interaction.reply({ content: 'Creating ticket...', flags: MessageFlags.Ephemeral });

    const permissionOverwrites = [
      { id: interaction.guild.id, deny: [PermissionFlagsBits.ViewChannel] },
      { id: userId, allow: TICKET_PERMISSIONS },
      // keep the bot's own access even if it isn't an administrator
      { id: interaction.client.user.id, allow: TICKET_PERMISSIONS },
    ];
    if (supportRole) permissionOverwrites.push({ id: supportRole.id, allow: TICKET_PERMISSIONS });

    const channel = await interaction.guild.channels.create({
      name: ticketName,
      type: ChannelType.GuildText,
      parent: category.id,
      permissionOverwrites,
    });

    await channel.send(`<@${userId}> has opened this ticket for: **${reason}**`);
    if (supportRole) await channel.send(`${supportRole} will assist you shortly.`);
    await sendLog(interaction.guild, 'ticketLogs', `🎟️ <@${userId}> created ticket: <#${channel.id}>`);

    await interaction.editReply({ content: `✅ Ticket created: <#${channel.id}>` });
  },
};