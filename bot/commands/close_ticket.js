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
        .setRequired(true))
    .addBooleanOption(option =>
      option.setName('transcript')
        .setDescription('Save a transcript and send a copy to the person who opened the ticket (default: no)')),

  async execute(interaction) {
    await closeTicket(interaction, interaction.options.getChannel('ticket'), {
      reason: interaction.options.getString('reason'),
      transcript: interaction.options.getBoolean('transcript') ?? false,
    });
  }
};