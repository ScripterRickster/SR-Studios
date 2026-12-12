const {
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  StringSelectMenuBuilder,
  TextInputStyle,
} = require('discord.js');
const { getGuildConfig, updateGuildConfig } = require('./guildConfig');
const { sendLog } = require('./logs');
const { truncate } = require('./format');

const PANEL_SELECT_ID = 'ticket:open';
const MODAL_ID_PREFIX = 'ticket:modal:';
const CLOSE_BUTTON_ID = 'ticket:close';
const CONFIRM_CLOSE_ID = 'ticket:close:confirm';

const TICKET_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.ReadMessageHistory,
];

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral });

function buildPanel(ticketTypes) {
  const embed = new EmbedBuilder()
    .setTitle('🎟️ Support Tickets')
    .setDescription(
      'Need help? Pick the type of ticket you need from the menu below and tell us what it is about.\n' +
        'A private channel with the support team will be created for you.'
    )
    .setColor('#2b7bff');
  if (!ticketTypes.length) {
    return { embeds: [embed.setDescription('Tickets are currently unavailable.')], components: [] };
  }

  const menu = new StringSelectMenuBuilder()
    .setCustomId(PANEL_SELECT_ID)
    .setPlaceholder('Select a ticket type…')
    .addOptions(
      ticketTypes.map(({ name, description }) => ({ label: name, value: name, ...(description && { description }) }))
    );
  return { embeds: [embed], components: [new ActionRowBuilder().addComponents(menu)] };
}

// Posts the panel and replaces any panel posted before.
async function postTicketPanel(guild, channel) {
  const { ticketTypes, ticketPanel: oldPanel } = await getGuildConfig(guild.id);
  const message = await channel.send(buildPanel(ticketTypes));
  await updateGuildConfig(guild.id, { $set: { ticketPanel: { channelId: channel.id, messageId: message.id } } });

  if (oldPanel?.messageId) {
    await guild.channels.cache.get(oldPanel.channelId)?.messages.delete(oldPanel.messageId).catch(() => {});
  }
}

// Keeps the posted panel's menu in sync when ticket types change.
async function refreshTicketPanel(guild) {
  const { ticketTypes, ticketPanel } = await getGuildConfig(guild.id);
  const channel = ticketPanel && guild.channels.cache.get(ticketPanel.channelId);
  if (channel) await channel.messages.edit(ticketPanel.messageId, buildPanel(ticketTypes)).catch(() => {});
}

async function showTicketModal(interaction) {
  const [type] = interaction.values;
  const problem = await getOpenError(interaction.guild, interaction.user);
  if (problem) {
    await interaction.reply(ephemeral(problem));
  } else {
    await interaction.showModal(
      new ModalBuilder()
        .setCustomId(`${MODAL_ID_PREFIX}${type}`)
        .setTitle(truncate(`${type} Ticket`, 45))
        .addLabelComponents((label) =>
          label
            .setLabel('What do you need help with?')
            .setTextInputComponent((input) =>
              input.setCustomId('reason').setStyle(TextInputStyle.Paragraph).setRequired(true).setMaxLength(1000)
            )
        )
    );
  }

  // Discord keeps the picked option selected, which stops it being picked again. Re-sending the menu resets it.
  await interaction.message.edit({ components: interaction.message.components }).catch(() => {});
}

async function submitTicketModal(interaction) {
  await openTicket(interaction, {
    type: interaction.customId.slice(MODAL_ID_PREFIX.length),
    reason: interaction.fields.getTextInputValue('reason'),
  });
}

// Returns why the user can't open a ticket right now, or null.
async function getOpenError(guild, user) {
  const { ticketCategoryId } = await getGuildConfig(guild.id);
  const category = guild.channels.cache.get(ticketCategoryId);
  if (!category) return '❌ Tickets have not been set up yet. An admin needs to run `/config tickets`.';

  // Ticket channels are named "<username>-<user ID>"
  const existing = category.children.cache.find((channel) => channel.name.endsWith(`-${user.id}`));
  return existing ? `❌ You already have an open ticket: ${existing}` : null;
}

async function openTicket(interaction, { type, reason }) {
  const { guild, user } = interaction;
  const problem = await getOpenError(guild, user);
  if (problem) return interaction.reply(ephemeral(problem));

  await interaction.deferReply({ flags: MessageFlags.Ephemeral });

  const { ticketCategoryId, supportRoleId } = await getGuildConfig(guild.id);
  const supportRole = guild.roles.cache.get(supportRoleId);
  const permissionOverwrites = [
    { id: guild.id, deny: [PermissionFlagsBits.ViewChannel] },
    { id: user.id, allow: TICKET_PERMISSIONS },
    // keep the bot's own access even if it isn't an administrator
    { id: interaction.client.user.id, allow: TICKET_PERMISSIONS },
  ];
  if (supportRole) permissionOverwrites.push({ id: supportRole.id, allow: TICKET_PERMISSIONS });

  const channel = await guild.channels.create({
    name: `${user.username}-${user.id}`,
    type: ChannelType.GuildText,
    parent: ticketCategoryId,
    topic: `${type} ticket opened by ${user.username} (${user.id})`,
    permissionOverwrites,
  });

  await channel.send({
    content: [user, supportRole].filter(Boolean).join(' '),
    embeds: [
      new EmbedBuilder()
        .setTitle(`🎟️ ${type} Ticket`)
        .setDescription(
          'Thanks for reaching out! The support team will be with you shortly.\n' +
            'Click **Close Ticket** once your issue has been resolved.'
        )
        .addFields(
          { name: 'Opened By', value: `${user}`, inline: true },
          { name: 'Type', value: type, inline: true },
          { name: 'Reason', value: truncate(reason, 1024) }
        )
        .setColor('#2b7bff')
        .setTimestamp(),
    ],
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(CLOSE_BUTTON_ID)
          .setLabel('Close Ticket')
          .setEmoji('🔒')
          .setStyle(ButtonStyle.Danger)
      ),
    ],
    allowedMentions: { users: [user.id], roles: supportRole ? [supportRole.id] : [] },
  });

  await sendLog(guild, 'ticketLogs', `🎟️ ${user} opened a **${type}** ticket: ${channel}`);
  await interaction.editReply(`✅ Ticket created: ${channel}`);
}

// Ticket owners and support staff can close a ticket. Returns why the member can't, or null.
async function getCloseError(member, channel) {
  const { ticketCategoryId, supportRoleId } = await getGuildConfig(member.guild.id);
  if (!ticketCategoryId || channel.parentId !== ticketCategoryId) return '❌ This does not appear to be a valid ticket.';

  const isOwner = channel.name.endsWith(`-${member.id}`);
  const isStaff =
    member.roles.cache.has(supportRoleId) ||
    channel.permissionsFor(member).has(PermissionFlagsBits.ManageChannels);
  return isOwner || isStaff ? null : "❌ You can't close this ticket.";
}

async function confirmTicketClose(interaction) {
  const problem = await getCloseError(interaction.member, interaction.channel);
  if (problem) return interaction.reply(ephemeral(problem));

  await interaction.reply({
    content: 'Are you sure you want to close this ticket? The channel will be deleted.',
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder().setCustomId(CONFIRM_CLOSE_ID).setLabel('Close Ticket').setStyle(ButtonStyle.Danger)
      ),
    ],
    flags: MessageFlags.Ephemeral,
  });
}

async function closeTicket(interaction, channel, reason) {
  const problem = await getCloseError(interaction.member, channel);
  if (problem) return interaction.reply(ephemeral(problem));

  if (interaction.isButton()) await interaction.update({ content: 'Closing ticket...', components: [] });
  else await interaction.reply(ephemeral('Closing ticket...'));
  await channel.delete();

  await sendLog(
    interaction.guild,
    'ticketLogs',
    `🗑️ ${interaction.user} closed ticket **#${channel.name}**` + (reason ? ` for reason: **${reason}**` : '')
  );
}

module.exports = {
  PANEL_SELECT_ID,
  MODAL_ID_PREFIX,
  CLOSE_BUTTON_ID,
  CONFIRM_CLOSE_ID,
  postTicketPanel,
  refreshTicketPanel,
  showTicketModal,
  submitTicketModal,
  openTicket,
  confirmTicketClose,
  closeTicket,
};
