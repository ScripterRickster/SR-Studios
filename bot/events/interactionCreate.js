const { Events, MessageFlags } = require('discord.js');
const tickets = require('../utils/tickets');

async function run(handler, interaction, client) {
  if (!handler) return;

  try {
    await handler(interaction, client);
  } catch (err) {
    console.error(err);
    const content = 'There was an error executing this command.';
    try {
      if (interaction.deferred && !interaction.replied) await interaction.editReply({ content });
      else if (interaction.replied) await interaction.followUp({ content, flags: MessageFlags.Ephemeral });
      else await interaction.reply({ content, flags: MessageFlags.Ephemeral });
    } catch (replyErr) {
      console.error('Failed to send the error reply:', replyErr);
    }
  }
}

// Buttons and select menus, by custom ID
const componentHandlers = {
  [tickets.PANEL_SELECT_ID]: tickets.showTicketModal,
  [tickets.CLAIM_BUTTON_ID]: tickets.claimTicket,
  [tickets.CLOSE_BUTTON_ID]: tickets.confirmTicketClose,
  [tickets.CLOSE_WITH_TRANSCRIPT_ID]: (interaction) =>
    tickets.closeTicket(interaction, interaction.channel, { transcript: true }),
  [tickets.CLOSE_WITHOUT_TRANSCRIPT_ID]: (interaction) => tickets.closeTicket(interaction, interaction.channel),
  // the old verification panel's button now starts the Roblox OAuth verification
  verifybutton: (interaction, client) => client.commands.get('verify').execute(interaction, client),
};

module.exports = {
  name: Events.InteractionCreate,
  async execute(interaction, client) {
    if (interaction.isChatInputCommand()) {
      const command = client.commands.get(interaction.commandName);
      return run(command?.execute.bind(command), interaction, client);
    }

    if (interaction.isAutocomplete()) {
      try {
        await client.commands.get(interaction.commandName)?.autocomplete?.(interaction);
      } catch (err) {
        console.error('Autocomplete Error:', err);
      }
      return;
    }

    // The SRX Web Panel's alerts, which can also be in servers the bot isn't in
    if (await client.srxAlerts?.handleInteraction(interaction)) return;

    if (interaction.isMessageComponent()) {
      return run(componentHandlers[interaction.customId], interaction, client);
    }

    if (interaction.isModalSubmit() && interaction.customId.startsWith(tickets.MODAL_ID_PREFIX)) {
      return run(tickets.submitTicketModal, interaction, client);
    }
  },
};
