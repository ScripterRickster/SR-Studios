const { SlashCommandBuilder } = require('discord.js');
const { openTicket } = require('../utils/tickets');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('create_ticket')
    .setDescription('Creates a support ticket.')
    .addStringOption(option =>
      option.setName('reason')
        .setDescription('Reason for creating the ticket')
        .setRequired(true)
        .setMaxLength(1000)),

  async execute(interaction) {
    await openTicket(interaction, { type: 'General', reason: interaction.options.getString('reason') });
  },
};