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
const { postTicketPanel, refreshTicketPanel } = require('../utils/tickets');
const { pluralize } = require('../utils/format');

const MAX_TICKET_TYPES = 25; // select menus hold at most 25 options
const channelTypeChoices = Object.entries(CHANNEL_TYPES).map(([value, name]) => ({ name, value }));

const reply = (interaction, content) => interaction.reply({ content, flags: MessageFlags.Ephemeral });

const handlers = {
  async view(interaction) {
    const config = await getGuildConfig(interaction.guild.id);
    const channelLines = Object.entries(CHANNEL_TYPES)
      .map(([type, label]) => `**${label}:** ${config.channels[type] ? `<#${config.channels[type]}>` : 'Not set'}`)
      .join('\n');

    const embed = new EmbedBuilder()
      .setTitle(`${interaction.guild.name} Configuration`)
      .addFields(
        { name: 'Channels', value: channelLines },
        {
          name: 'Tickets',
          value:
            `**Category:** ${config.ticketCategoryId ? `<#${config.ticketCategoryId}>` : 'Not set'}\n` +
            `**Support Role:** ${config.supportRoleId ? `<@&${config.supportRoleId}>` : 'Not set'}\n` +
            `**Panel:** ${config.ticketPanel?.channelId ? `<#${config.ticketPanel.channelId}>` : 'Not posted'}\n` +
            `**Types:** ${config.ticketTypes.map((type) => `\`${type.name}\``).join(', ') || 'None'}\n` +
            `**Transcripts Kept:** ${pluralize(config.transcriptRetentionDays, 'day')}`,
        },
        { name: 'Verified Roles', value: config.verifiedRoleIds.map((id) => `<@&${id}>`).join(', ') || 'None' },
        { name: 'Unverified Role', value: config.unverifiedRoleId ? `<@&${config.unverifiedRoleId}>` : 'None' }
      )
      .setColor('#00b0f4');

    await interaction.reply({ embeds: [embed], flags: MessageFlags.Ephemeral });
  },

  async set_channel(interaction) {
    const type = interaction.options.getString('type');
    const channel = interaction.options.getChannel('channel');

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await updateGuildConfig(interaction.guild.id, { $set: { [`channels.${type}`]: channel.id } });

    const honeypot = type === 'honeypot';
    const me = interaction.guild.members.me;
    const lines = [
      honeypot
        ? `${channel} is now the honeypot channel. Members without Manage Messages who post there will be softbanned.`
        : `${CHANNEL_TYPES[type]} will now be sent to ${channel}.`,
    ];

    const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
    if (honeypot) needed.push(PermissionFlagsBits.ReadMessageHistory);
    if (!channel.permissionsFor(me).has(needed)) {
      lines.push(
        `I'm missing the View Channel, Send Messages, Embed Links${honeypot ? ' or Read Message History' : ''} permission there.`
      );
    } else if (honeypot) {
      try {
        await ensureHoneypotWarning(interaction.guild);
      } catch (err) {
        console.error('Failed to post the honeypot warning:', err);
        lines.push("I couldn't post the warning message there.");
      }
    }
    if (honeypot && !me.permissions.has(PermissionFlagsBits.BanMembers)) {
      lines.push('I need the Ban Members permission to softban people who post there.');
    }

    await interaction.editReply(lines.join('\n'));
  },

  async clear_channel(interaction) {
    const type = interaction.options.getString('type');
    await updateGuildConfig(interaction.guild.id, { $unset: { [`channels.${type}`]: '' } });
    await reply(interaction, `${CHANNEL_TYPES[type]} channel cleared.`);
  },

  async tickets(interaction) {
    const category = interaction.options.getChannel('category');
    const supportRole = interaction.options.getRole('support_role');
    const transcriptDays = interaction.options.getInteger('transcript_days');
    if (!category && !supportRole && !transcriptDays) {
      return reply(interaction, 'Provide a category, a support role or how many days transcripts are kept.');
    }

    const update = {};
    if (category) update.ticketCategoryId = category.id;
    if (supportRole) update.supportRoleId = supportRole.id;
    if (transcriptDays) update.transcriptRetentionDays = transcriptDays;
    await updateGuildConfig(interaction.guild.id, { $set: update });

    await reply(
      interaction,
      'Ticket settings updated.' +
        (category ? `\n**Category:** ${category}` : '') +
        (supportRole ? `\n**Support Role:** ${supportRole}` : '') +
        (transcriptDays ? `\n**Transcripts Kept:** ${pluralize(transcriptDays, 'day')} (for tickets closed from now on)` : '')
    );
  },

  async ticket_panel(interaction) {
    const channel = interaction.options.getChannel('channel');
    const { ticketTypes } = await getGuildConfig(interaction.guild.id);
    if (!ticketTypes.length) {
      return reply(interaction, 'Add at least one ticket type first with `/config ticket_types add`.');
    }
    const needed = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
    if (!channel.permissionsFor(interaction.guild.members.me).has(needed)) {
      return reply(interaction, `I need the View Channel, Send Messages and Embed Links permissions in ${channel}.`);
    }

    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await postTicketPanel(interaction.guild, channel);
    await interaction.editReply(`Posted the ticket panel in ${channel}.`);
  },

  ticket_types: {
    async add(interaction) {
      const name = interaction.options.getString('name').trim();
      const description = interaction.options.getString('description')?.trim() || undefined;
      const { ticketTypes } = await getGuildConfig(interaction.guild.id);
      if (!name) return reply(interaction, 'The name cannot be empty.');
      if (ticketTypes.some((type) => type.name.toLowerCase() === name.toLowerCase())) {
        return reply(interaction, `The ticket type \`${name}\` already exists.`);
      }
      if (ticketTypes.length >= MAX_TICKET_TYPES) {
        return reply(interaction, `You can have at most ${MAX_TICKET_TYPES} ticket types.`);
      }

      await updateGuildConfig(interaction.guild.id, { $push: { ticketTypes: { name, description } } });
      await refreshTicketPanel(interaction.guild);
      await reply(interaction, `Added the ticket type \`${name}\`.`);
    },

    async remove(interaction) {
      const name = interaction.options.getString('name');
      const { ticketTypes } = await getGuildConfig(interaction.guild.id);
      const type = ticketTypes.find((existing) => existing.name.toLowerCase() === name.toLowerCase());
      if (!type) return reply(interaction, `There is no ticket type called \`${name}\`.`);

      await updateGuildConfig(interaction.guild.id, { $pull: { ticketTypes: { name: type.name } } });
      await refreshTicketPanel(interaction.guild);
      await reply(interaction, `Removed the ticket type \`${type.name}\`.`);
    },
  },

  verified_roles: {
    async add(interaction) {
      const role = interaction.options.getRole('role');
      if (role.managed || role.id === interaction.guild.id) {
        return reply(interaction, "That role can't be given to members.");
      }
      if (!role.editable) {
        return reply(interaction, `I can't give out ${role}. Make sure I have Manage Roles and my highest role is above it.`);
      }
      const { unverifiedRoleId } = await getGuildConfig(interaction.guild.id);
      if (role.id === unverifiedRoleId) {
        return reply(interaction, `${role} is the unverified role, so it can't also be a verified role.`);
      }

      await updateGuildConfig(interaction.guild.id, { $addToSet: { verifiedRoleIds: role.id } });
      await reply(interaction, `Verified members will now get ${role}.`);
    },

    async remove(interaction) {
      const role = interaction.options.getRole('role');
      await updateGuildConfig(interaction.guild.id, { $pull: { verifiedRoleIds: role.id } });
      await reply(interaction, `Verified members will no longer get ${role}.`);
    },
  },

  unverified_role: {
    async set(interaction) {
      const role = interaction.options.getRole('role');
      if (role.managed || role.id === interaction.guild.id) {
        return reply(interaction, "That role can't be given to members.");
      }
      if (!role.editable) {
        return reply(interaction, `I can't give out ${role}. Make sure I have Manage Roles and my highest role is above it.`);
      }
      const { verifiedRoleIds } = await getGuildConfig(interaction.guild.id);
      if (verifiedRoleIds.includes(role.id)) {
        return reply(interaction, `${role} is a verified role. Remove it with \`/config verified_roles remove\` first.`);
      }

      await updateGuildConfig(interaction.guild.id, { $set: { unverifiedRoleId: role.id } });
      await reply(interaction, `${role} is now the unverified role. Verifying takes it away and \`/force_unlink\` gives it back.`);
    },

    async remove(interaction) {
      const { unverifiedRoleId } = await getGuildConfig(interaction.guild.id);
      if (!unverifiedRoleId) return reply(interaction, 'There is no unverified role set.');

      await updateGuildConfig(interaction.guild.id, { $unset: { unverifiedRoleId: '' } });
      await reply(
        interaction,
        `<@&${unverifiedRoleId}> is no longer the unverified role. Members who have it keep it, and verifying and \`/force_unlink\` no longer change it.`
      );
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
            .setDescription('Channel to use')
            .setRequired(true)
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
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
        .setDescription('Set the ticket category, support role and how long transcripts are kept.')
        .addChannelOption((opt) =>
          opt
            .setName('category')
            .setDescription('Category new tickets are created in')
            .addChannelTypes(ChannelType.GuildCategory)
        )
        .addRoleOption((opt) => opt.setName('support_role').setDescription('Role that can see and help in tickets'))
        .addIntegerOption((opt) =>
          opt
            .setName('transcript_days')
            .setDescription('Days closed tickets and their transcripts are kept before being deleted (default 30)')
            .setMinValue(1)
            .setMaxValue(365)
        )
    )
    .addSubcommand((sub) =>
      sub
        .setName('ticket_panel')
        .setDescription('Post the ticket panel (an embed with a ticket type menu) in a channel.')
        .addChannelOption((opt) =>
          opt
            .setName('channel')
            .setDescription('Channel to post the panel in')
            .setRequired(true)
            .addChannelTypes(ChannelType.GuildText, ChannelType.GuildAnnouncement)
        )
    )
    .addSubcommandGroup((group) =>
      group
        .setName('ticket_types')
        .setDescription('The ticket types members can pick from the ticket panel.')
        .addSubcommand((sub) =>
          sub
            .setName('add')
            .setDescription('Add a ticket type.')
            .addStringOption((opt) =>
              opt.setName('name').setDescription('Ticket type name').setRequired(true).setMaxLength(50)
            )
            .addStringOption((opt) =>
              opt.setName('description').setDescription('Short description shown in the menu').setMaxLength(100)
            )
        )
        .addSubcommand((sub) =>
          sub
            .setName('remove')
            .setDescription('Remove a ticket type.')
            .addStringOption((opt) =>
              opt.setName('name').setDescription('Ticket type to remove').setRequired(true).setAutocomplete(true)
            )
        )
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
    )
    .addSubcommandGroup((group) =>
      group
        .setName('unverified_role')
        .setDescription('The role members have until they verify their Roblox account.')
        .addSubcommand((sub) =>
          sub
            .setName('set')
            .setDescription('Set the role members have until they verify.')
            .addRoleOption((opt) =>
              opt.setName('role').setDescription("Role for members who haven't verified").setRequired(true)
            )
        )
        .addSubcommand((sub) => sub.setName('remove').setDescription('Stop using an unverified role.'))
    ),

  async autocomplete(interaction) {
    const { ticketTypes } = await getGuildConfig(interaction.guild.id);
    const query = interaction.options.getFocused().toLowerCase();
    await interaction.respond(
      ticketTypes
        .filter((type) => type.name.toLowerCase().includes(query))
        .slice(0, 25)
        .map((type) => ({ name: type.name, value: type.name }))
    );
  },

  async execute(interaction) {
    const group = interaction.options.getSubcommandGroup();
    const subcommand = interaction.options.getSubcommand();
    await (group ? handlers[group][subcommand] : handlers[subcommand])(interaction);
  },
};
