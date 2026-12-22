const { SlashCommandBuilder, MessageFlags, PermissionFlagsBits, escapeMarkdown } = require('discord.js');
const RobloxLink = require('../models/RobloxLink');
const { checkHierarchy } = require('../utils/permissions');
const { unverifyInAllGuilds, logUnlink } = require('../utils/verification');
const { markLinksChanged } = require('../web/auth');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('force_unlink')
    .setDescription("Unlink a member's Roblox account and swap their verified roles for the unverified role.")
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageRoles)
    .addUserOption((opt) => opt.setName('user').setDescription('User to unlink').setRequired(true))
    .addStringOption((opt) => opt.setName('reason').setDescription('Reason for unlinking').setMaxLength(1000)),

  async execute(interaction) {
    const user = interaction.options.getUser('user');
    const member = interaction.options.getMember('user');
    const reason = interaction.options.getString('reason');
    if (member) {
      const problem = checkHierarchy(interaction, member);
      if (problem) return interaction.reply({ content: problem, flags: MessageFlags.Ephemeral });
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const link = await RobloxLink.findOneAndDelete({ discordId: user.id }).lean();
    // Log-ins on the website with either account stop using the link
    if (link) markLinksChanged({ discordIds: [user.id], robloxIds: [link.robloxId] });
    const details = { moderator: interaction.user, reason };
    const changes = await unverifyInAllGuilds(interaction.client, user.id, link, details);
    const here = changes.get(interaction.guild.id);
    // Still logged here if they've left, so the unlink isn't missing from the logs
    if (!here && link) await logUnlink(interaction.guild, user, link, { ...details, removed: [], added: [] });

    const lines = [
      link
        ? `Unlinked ${user} from the Roblox account **${escapeMarkdown(link.robloxUsername)}**.`
        : `${user} didn't have a linked Roblox account.`,
    ];
    if (here) {
      lines.push(`**Roles removed:** ${here.removed.join(' ') || 'None'}`, `**Roles added:** ${here.added.join(' ') || 'None'}`);
      if (here.nicknameReset) lines.push('Their nickname was reset.');
    } else {
      lines.push("They aren't in this server, so no roles were changed here.");
    }
    lines.push('They can run /verify to link an account again.');
    await interaction.editReply(lines.join('\n'));
  },
};
