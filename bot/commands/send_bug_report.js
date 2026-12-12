const { SlashCommandBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const { formatTimestamp } = require('../utils/format');
const { getConfiguredChannel } = require('../utils/guildConfig');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('send_bug_report')
    .setDescription('Report a bug to developers.')
    .addStringOption(option =>
      option.setName('type')
        .setDescription('Choose between Product or System')
        .setRequired(true)
        .addChoices(
          { name: 'Product', value: 'Product' },
          { name: 'System', value: 'System' }
        ))
    .addStringOption(option =>
      option.setName('bug')
        .setDescription('Description of the bug.')
        .setRequired(true)
        .setMaxLength(3800)),

  async execute(interaction) {
    const type = interaction.options.getString('type');
    const bug = interaction.options.getString('bug');
    const reportChannel = await getConfiguredChannel(interaction.guild, 'bugReports');

    if (!reportChannel) {
      return interaction.reply({
        content: '❌ Bug reports have not been set up yet. An admin needs to run `/config set_channel`.',
        flags: MessageFlags.Ephemeral
      });
    }

    const embed = new EmbedBuilder()
      .setTitle('Bug Report')
      .setDescription(`**Type:** ${type}\n**Bug:** ${bug}\n**Reported by:** ${interaction.user}\n**Time:** ${formatTimestamp()}`)
      .setColor('#FF9900');

    await reportChannel.send({ embeds: [embed] });
    await interaction.reply({
      content: '✅ Bug report sent to the developers.',
      flags: MessageFlags.Ephemeral
    });
  }
};
