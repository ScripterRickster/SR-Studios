const { Events, MessageFlags } = require('discord.js');

async function runCommand(command, interaction, client) {
  if (!command) return;

  try {
    await command.execute(interaction, client);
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

module.exports = {
  name: Events.InteractionCreate,
  async execute(interaction, client) {
    // Handle slash commands
    if (interaction.isChatInputCommand()) {
      return runCommand(client.commands.get(interaction.commandName), interaction, client);
    }

    // Autocomplete for options like the /suggest forum tag
    if (interaction.isAutocomplete()) {
      try {
        await client.commands.get(interaction.commandName)?.autocomplete?.(interaction);
      } catch (err) {
        console.error('Autocomplete Error:', err);
      }
      return;
    }

    // The old verification panel's button now starts the Roblox OAuth verification
    if (interaction.isButton() && interaction.customId === 'verifybutton') {
      return runCommand(client.commands.get('verify'), interaction, client);
    }
  },
};
