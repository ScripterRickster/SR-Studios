const {
  SlashCommandBuilder,
  EmbedBuilder,
  ChannelType,
  MessageFlags,
  PermissionFlagsBits,
} = require('discord.js');
const {
  CHANNEL_TYPES,
  getGuildConfig,
  updateGuildConfig,
} = require('../utils/guildConfig');
const { ensureHoneypotWarning } = require('../utils/honeypot');

const channelTypeChoices = Object.entries(CHANNEL_TYPES).map(([value, name]) => ({ name, value }));

const reply = (interaction, content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });

const handlers = {
  async view(interaction) {
    const config = await getGuildConfig(interaction.guild.id);
    const channelLines = Object.entries(CHANNEL_TYPES)
      .map(([type, label]) => `**${label}:** ${config.channels[type] ? `<#${config.channels[type]}>` : 'Not set'}`)
      .join('\n');

    const embed = new EmbedBuilder()
      .setTitle(`⚙️ ${interaction.guild.name} Configuration`)
      .addFields(
        { name: 'Channels', value: channelLines },
        {
          name: 'Tickets',
          value:
            `**Category:** ${config.ticketCategoryId ? `<#${config.ticketCategoryId}>` : 'Not set'}\n` +
            `**Support Role:** ${config.supportRoleId ? `<@&${config.supportRoleId}>` : 'Not set'}`,
        },
        { name: 'Verified Roles', value: config.verifiedRoleIds.map((id) => `<@&${id}>`).join(', ') || 'None' }
      )
      .setColor('#00b0f4');

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },

  async set_channel(interaction) {
    const type = interaction.options.getString('type');
    const channel = interaction.options.getChannel('channel');
    if (channel.type === ChannelType.GuildForum && type !== 'suggestions') {
      return reply(interaction, '❌ Only the Suggestions channel can be a forum channel.');
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await updateGuildConfig(interaction.guild.id, { $set: { [`channels.${type}`]: channel.id } });

    const honeypot = type === 'honeypot';
    const me = interaction.guild.members.me;
    const lines = [
      honeypot
        ? `✅ ${channel} is now the honeypot channel. Members without Manage Messages who post there will be softbanned.`
        : `✅ ${CHANNEL_TYPES[type]} will now be sent to ${channel}.`,
    ];

    const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
    if (honeypot) needed.push(PermissionFlagsBits.ReadMessageHistory);
    if (!channel.permissionsFor(me).has(needed)) {
      lines.push(
        `⚠️ I'm missing the View Channel, Send Messages, Embed Links${honeypot ? ' or Read Message History' : ''} permission there.`
      );
    } else if (honeypot) {
      try {
        await ensureHoneypotWarning(interaction.guild);
      } catch (err) {
        console.error('❌ Failed to post the honeypot warning:', err);
        lines.push("⚠️ I couldn't post the warning message there.");
      }
    }
    if (honeypot && !me.permissions.has(PermissionFlagsBits.BanMembers)) {
      lines.push('⚠️ I need the Ban Members permission to softban people who post there.');
    }

    await interaction.editReply(lines.join('\n'));
  },

  async clear_channel(interaction) {
    const type = interaction.options.getString('type');
    await updateGuildConfig(interaction.guild.id, { $unset: { [`channels.${type}`]: '' } });
    await reply(interaction, `✅ ${CHANNEL_TYPES[type]} channel cleared.`);
  },

  async tickets(interaction) {
    const category = interaction.options.getChannel('category');
    const supportRole = interaction.options.getRole('support_role');
    if (!category && !supportRole) {
      return reply(interaction, '❌ Provide a category, a support role, or both.');
    }

    const update = {};
    if (category) update.ticketCategoryId = category.id;
    if (supportRole) update.supportRoleId = supportRole.id;
    await updateGuildConfig(interaction.guild.id, { $set: update });

    await reply(
      interaction,
      '✅ Ticket settings updated.' +
        (category ? `\n**Category:** ${category}` : '') +
        (supportRole ? `\n**Support Role:** ${supportRole}` : '')
    );
  },

  verified_roles: {
    async add(interaction) {
      const role = interaction.options.getRole('role');
      if (role.managed || role.id === interaction.guild.id) {
        return reply(interaction, "❌ That role can't be given to members.");
      }
      if (!role.editable) {
        return reply(interaction, `❌ I can't give out ${role}. Make sure I have Manage Roles and my highest role is above it.`);
      }

      await updateGuildConfig(interaction.guild.id, { $addToSet: { verifiedRoleIds: role.id } });
      await reply(interaction, `✅ Verified members will now get ${role}.`);
    },

    async remove(interaction) {
      const role = interaction.options.getRole('role');
      await updateGuildConfig(interaction.guild.id, { $pull: { verifiedRoleIds: role.id } });
      await reply(interaction, `✅ Verified members will no longer get ${role}.`);
    },
  },
};

module.exports = {
  data: new SlashCommandBuilder()
    .setName('config')
    .setDescription('Configure the bot for this server.')
    .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
    .addSubcommand((sub) => sub.setName('view').setDescription('Show the current configuration.'))
    .addSubcommand((sub) =>
      sub
        .setName('set_channel')
        .setDescription('Set the channel used for a type of log or feature.')
        .addStringOption((opt) =>
          opt
            .setName('type')
            .setDescription('What the channel is used for')
            .setRequired(true)
            .addChoices(...channelTypeChoices)
        )
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Channel to use (only Suggestions can be a forum)')
            .setRequired(true)
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildForum)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('clear_channel')
        .setDescription('Stop using a channel for a type of log or feature.')
        .addStringOption((opt) =>
          opt
            .setName('type')
            .setDescription('What the channel is used for')
            .setRequired(true)
            .addChoices(...channelTypeChoices)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('tickets')
        .setDescription('Set the ticket category and/or support role.')
        .addChannelOption((opt) =>
          opt
            .setName('category')
            .setDescription('Category new tickets are created in')
            .addChannelTypes(ChannelType.GuildCategory)
        )
        .addRoleOption((opt) => opt.setName('support_role').setDescription('Role that can see and help in tickets'))
    )
    .addSubcommandGroup((group) =>
      group
        .setName('verified_roles')
        .setDescription('Roles given to members once they verify their Roblox account.')
        .addSubcommand((sub) =>
          sub
            .setName('add')
            .setDescription('Give a role on verification.')
            .addRoleOption((opt) => opt.setName('role').setDescription('Role to give').setRequired(true))
        )
        .addSubcommand((sub) =>
          sub
            .setName('remove')
            .setDescription('Stop giving a role on verification.')
            .addRoleOption((opt) => opt.setName('role').setDescription('Role to stop giving').setRequired(true))
        )
    ),

  async execute(interaction) {
    const group = interaction.options.getSubcommandGroup();
    const subcommand = interaction.options.getSubcommand();
    await (group ? handlers[group][subcommand] : handlers[subcommand])(interaction);
  },
};
