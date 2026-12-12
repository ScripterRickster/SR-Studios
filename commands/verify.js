const {
  SlashCommandBuilder,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  MessageFlags,
} = require('discord.js');
const RobloxLink = require('../models/RobloxLink');
const {
  isVerificationConfigured,
  getBaseUrl,
  robloxProfileUrl,
  applyVerifiedRoles,
  logVerification,
} = require('../utils/verification');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('verify')
    .setDescription('Links your Discord with your Roblox account'),

  // Also runs when the old verification panel's "verifybutton" is clicked.
  async execute(interaction) {
    if (!isVerificationConfigured()) {
      return interaction.reply({
        content: '❌ Roblox verification has not been set up on this bot yet.',
        flags: MessageFlags.Ephemeral,
      });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const link = await RobloxLink.findOne({ discordId: interaction.user.id }).lean();
    const buttons = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setStyle(ButtonStyle.Link)
        .setLabel(link ? 'Link a different Roblox account' : 'Verify with Roblox')
        .setURL(`${getBaseUrl()}/verify`)
    );

    if (!link) {
      const embed = new EmbedBuilder()
        .setTitle('Roblox Verification')
        .setDescription(
          'Click the button below to sign in with **Discord** and then **Roblox** to link your accounts.\n\nYour roles will be given automatically once you are done.'
        )
        .setColor('#00b0f4');

      return interaction.editReply({ embeds: [embed], components: [buttons] });
    }

    const addedRoles = await applyVerifiedRoles(interaction.member, link);
    if (addedRoles.length) await logVerification(interaction.member, link, addedRoles);

    await interaction.editReply({
      content: `✅ You are linked to **[${link.robloxUsername}](<${robloxProfileUrl(link.robloxId)}>)**.${
        addedRoles.length ? ' Your roles have been updated.' : ''
      }`,
      components: [buttons],
    });
  },
};
