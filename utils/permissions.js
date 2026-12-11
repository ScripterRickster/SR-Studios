const { PermissionsBitField } = require('discord.js');

module.exports = {
  hasAdmin(interaction) {
    return interaction.member.permissions.has(PermissionsBitField.Flags.Administrator);
  },
  hasMod(interaction) {
    return interaction.member.permissions.has(PermissionsBitField.Flags.ModerateMembers);
  },
  hasManageMessages(interaction) {
    return interaction.member.permissions.has(PermissionsBitField.Flags.ManageMessages);
  },
  // The bot usually outranks staff, so enforce Discord's role hierarchy ourselves.
  // Returns why the moderator can't act on `target`, or null if they can.
  checkHierarchy(interaction, target) {
    if (target.id === interaction.user.id) return "❌ You can't use this on yourself.";
    if (target.id === interaction.guild.ownerId) return "❌ You can't use this on the server owner.";
    if (
      interaction.user.id !== interaction.guild.ownerId &&
      interaction.member.roles.highest.comparePositionTo(target.roles.highest) <= 0
    ) {
      return "❌ That member's highest role is equal to or above yours.";
    }
    return null;
  },
};
