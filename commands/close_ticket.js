const { SlashCommandBuilder, ChannelType } = require('discord.js');
const { closeTicket } = require('../utils/tickets');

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
    await closeTicket(interaction, interaction.options.getChannel('ticket'), interaction.options.getString('reason'));
  }
};