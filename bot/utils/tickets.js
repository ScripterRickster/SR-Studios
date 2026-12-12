const {
  ActionRowBuilder,
  AttachmentBuilder,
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
const Ticket = require('../models/Ticket');
const { getGuildConfig, updateGuildConfig } = require('./guildConfig');
const { sendLog } = require('./logs');
const { truncate, pluralize } = require('./format');
const { fetchTicketMessages, toTranscriptMessage, renderTranscript, transcriptFileName } = require('./transcripts');
const { getBaseUrl, isDiscordLoginConfigured } = require('./verification');

const PANEL_SELECT_ID = 'ticket:open';
const MODAL_ID_PREFIX = 'ticket:modal:';
const CLAIM_BUTTON_ID = 'ticket:claim';
const CLOSE_BUTTON_ID = 'ticket:close';
const CLOSE_WITH_TRANSCRIPT_ID = 'ticket:close:transcript';
const CLOSE_WITHOUT_TRANSCRIPT_ID = 'ticket:close:confirm';
const DAY_MS = 24 * 60 * 60 * 1000;

const TICKET_PERMISSIONS = [
  PermissionFlagsBits.ViewChannel,
  PermissionFlagsBits.SendMessages,
  PermissionFlagsBits.ReadMessageHistory,
];

const ephemeral = (content) => ({ content, flags: MessageFlags.Ephemeral });

function buildPanel(ticketTypes) {
  const embed = new EmbedBuilder()
    .setTitle('Support Tickets')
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
  if (!category) return 'Tickets have not been set up yet. An admin needs to run `/config tickets`.';

  // Ticket channels are named "<username>-<user ID>"
  const existing = category.children.cache.find((channel) => channel.name.endsWith(`-${user.id}`));
  return existing ? `You already have an open ticket: ${existing}` : null;
}

const ticketButtons = ({ claimed = false } = {}) =>
  new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId(CLAIM_BUTTON_ID)
      .setLabel(claimed ? 'Claimed' : 'Claim Ticket')
      .setStyle(ButtonStyle.Primary)
      .setDisabled(claimed),
    new ButtonBuilder().setCustomId(CLOSE_BUTTON_ID).setLabel('Close Ticket').setStyle(ButtonStyle.Danger)
  );

// Tickets opened before they were saved to the database only have their channel to go on.
const getTicketRecord = (channel) =>
  Ticket.findOneAndUpdate(
    { channelId: channel.id },
    {
      $setOnInsert: {
        guildId: channel.guild.id,
        channelName: channel.name,
        type: 'Unknown',
        openerId: channel.name.split('-').at(-1),
        openedAt: channel.createdAt,
      },
    },
    { upsert: true, new: true }
  ).lean();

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
        .setTitle(`${type} Ticket`)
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
    components: [ticketButtons()],
    allowedMentions: { users: [user.id], roles: supportRole ? [supportRole.id] : [] },
  });
  await Ticket.create({ guildId: guild.id, channelId: channel.id, channelName: channel.name, type, reason, openerId: user.id });

  await sendLog(guild, 'ticketLogs', `${user} opened a **${type}** ticket: ${channel}`);
  await interaction.editReply(`Ticket created: ${channel}`);
}

// Support staff can claim a ticket to show they're handling it, but not their own tickets.
async function claimTicket(interaction) {
  const { member, channel } = interaction;
  const { supportRoleId } = await getGuildConfig(interaction.guild.id);
  if (!supportRoleId || !member.roles.cache.has(supportRoleId)) {
    return interaction.reply(ephemeral('Only the support team can claim tickets.'));
  }

  const ticket = await getTicketRecord(channel);
  if (ticket.openerId === member.id) return interaction.reply(ephemeral("You can't claim your own ticket."));
  if (ticket.claimedById) {
    return interaction.reply(ephemeral(`This ticket has already been claimed by <@${ticket.claimedById}>.`));
  }
  // Only the first of two simultaneous clicks gets the claim
  const { modifiedCount } = await Ticket.updateOne(
    { _id: ticket._id, claimedById: null },
    { $set: { claimedById: member.id } }
  );
  if (!modifiedCount) return interaction.reply(ephemeral('This ticket has already been claimed.'));

  const embed = EmbedBuilder.from(interaction.message.embeds[0]).spliceFields(2, 0, {
    name: 'Claimed By',
    value: `${member}`,
    inline: true,
  });
  await interaction.update({ embeds: [embed], components: [ticketButtons({ claimed: true })] });
  await channel.send({ content: `${member} has claimed this ticket and will be helping you.`, allowedMentions: { parse: [] } });
  await sendLog(interaction.guild, 'ticketLogs', `${member} claimed ticket **#${channel.name}**`);
}

// Ticket owners and support staff can close a ticket. Returns why the member can't, or null.
async function getCloseError(member, channel) {
  const { ticketCategoryId, supportRoleId } = await getGuildConfig(member.guild.id);
  if (!ticketCategoryId || channel.parentId !== ticketCategoryId) return 'This does not appear to be a valid ticket.';

  const isOwner = channel.name.endsWith(`-${member.id}`);
  const isStaff =
    member.roles.cache.has(supportRoleId) ||
    channel.permissionsFor(member).has(PermissionFlagsBits.ManageChannels);
  return isOwner || isStaff ? null : "You can't close this ticket.";
}

async function confirmTicketClose(interaction) {
  const problem = await getCloseError(interaction.member, interaction.channel);
  if (problem) return interaction.reply(ephemeral(problem));

  await interaction.reply({
    content:
      'Close this ticket? The channel will be deleted.\n' +
      'Saving a transcript also sends a copy to the person who opened the ticket.',
    components: [
      new ActionRowBuilder().addComponents(
        new ButtonBuilder()
          .setCustomId(CLOSE_WITH_TRANSCRIPT_ID)
          .setLabel('Close and Save Transcript')
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(CLOSE_WITHOUT_TRANSCRIPT_ID)
          .setLabel('Close Without Transcript')
          .setStyle(ButtonStyle.Danger)
      ),
    ],
    flags: MessageFlags.Ephemeral,
  });
}

async function displayName(guild, userId) {
  const member = await guild.members.fetch(userId).catch(() => null);
  if (member) return member.displayName;
  const user = await guild.client.users.fetch(userId).catch(() => null);
  return user?.displayName ?? userId;
}

function buildClosedEmbed(ticket, { transcriptOnline }) {
  const timestamp = (date, style = 'f') => `<t:${Math.floor(new Date(date).getTime() / 1000)}:${style}>`;
  const embed = new EmbedBuilder()
    .setTitle('Ticket Closed')
    .addFields(
      { name: 'Ticket', value: `#${ticket.channelName}`, inline: true },
      { name: 'Type', value: ticket.type ?? 'Unknown', inline: true },
      { name: 'Opened By', value: `<@${ticket.openerId}>`, inline: true },
      { name: 'Claimed By', value: ticket.claimedById ? `<@${ticket.claimedById}>` : 'Not claimed', inline: true },
      { name: 'Closed By', value: `<@${ticket.closedById}>`, inline: true },
      { name: 'Opened', value: timestamp(ticket.openedAt), inline: true },
      { name: 'Users Involved', value: truncate(ticket.participants.map(({ userId }) => `<@${userId}>`).join(' '), 1024) }
    )
    .setColor('#2b7bff')
    .setTimestamp(ticket.closedAt);
  if (ticket.closeReason) embed.addFields({ name: 'Reason', value: truncate(ticket.closeReason, 1024) });
  if (transcriptOnline) {
    embed.addFields({
      name: 'Transcript Available Until',
      value: `${timestamp(ticket.expiresAt, 'D')} (${timestamp(ticket.expiresAt, 'R')})`,
    });
  }
  return embed;
}

async function closeTicket(interaction, channel, { reason, transcript = false } = {}) {
  const problem = await getCloseError(interaction.member, channel);
  if (problem) return interaction.reply(ephemeral(problem));

  if (interaction.isButton()) await interaction.update({ content: 'Closing ticket...', components: [] });
  else await interaction.reply(ephemeral('Closing ticket...'));

  const { guild, user } = interaction;
  const record = await getTicketRecord(channel);
  const messages = await fetchTicketMessages(channel);
  const participantIds = new Set(
    [record.openerId, record.claimedById, user.id, ...messages.filter((m) => !m.author.bot).map((m) => m.author.id)].filter(Boolean)
  );
  const participants = await Promise.all(
    [...participantIds].map(async (userId) => ({ userId, name: await displayName(guild, userId) }))
  );

  const { transcriptRetentionDays } = await getGuildConfig(guild.id);
  const closedAt = new Date();
  const update = {
    closedAt,
    closedById: user.id,
    participants,
    expiresAt: new Date(closedAt.getTime() + transcriptRetentionDays * DAY_MS),
  };
  if (reason) update.closeReason = reason;
  if (transcript) update.transcript = messages.map(toTranscriptMessage);
  // Saved before the channel is deleted so nothing is lost if saving fails
  const ticket = await Ticket.findByIdAndUpdate(record._id, { $set: update }, { new: true }).lean();
  await channel.delete();

  const transcriptUrl = transcript && isDiscordLoginConfigured() ? `${getBaseUrl()}/transcripts/${ticket._id}` : null;
  const summary = {
    embeds: [buildClosedEmbed(ticket, { transcriptOnline: Boolean(transcriptUrl) })],
    components: transcriptUrl
      ? [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder().setStyle(ButtonStyle.Link).setLabel('View Transcript').setURL(transcriptUrl)
          ),
        ]
      : [],
  };
  await sendLog(guild, 'ticketLogs', summary);

  if (transcript) {
    await interaction.client.users
      .send(ticket.openerId, {
        content:
          `Your ticket in **${guild.name}** was closed. A copy of the transcript is attached.` +
          (transcriptUrl ? ` You can also view it online for the next ${pluralize(transcriptRetentionDays, 'day')}.` : ''),
        ...summary,
        files: [new AttachmentBuilder(Buffer.from(renderTranscript(ticket)), { name: transcriptFileName(ticket) })],
      })
      .catch(() => {});
  }
}

// Tickets closed before they had an expiry date get one from the server's current retention setting.
async function setMissingTicketExpiry(guild) {
  const { transcriptRetentionDays } = await getGuildConfig(guild.id);
  await Ticket.updateMany({ guildId: guild.id, closedAt: { $ne: null }, expiresAt: null }, [
    { $set: { expiresAt: { $add: ['$closedAt', transcriptRetentionDays * DAY_MS] } } },
  ]);
}

module.exports = {
  PANEL_SELECT_ID,
  MODAL_ID_PREFIX,
  CLAIM_BUTTON_ID,
  CLOSE_BUTTON_ID,
  CLOSE_WITH_TRANSCRIPT_ID,
  CLOSE_WITHOUT_TRANSCRIPT_ID,
  postTicketPanel,
  refreshTicketPanel,
  showTicketModal,
  submitTicketModal,
  openTicket,
  claimTicket,
  confirmTicketClose,
  closeTicket,
  setMissingTicketExpiry,
};
