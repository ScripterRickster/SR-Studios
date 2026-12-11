const { EmbedBuilder } = require('discord.js');
const Modlog = require('../models/Modlog');
const { formatTimestamp, truncate } = require('./format');
const { sendLog } = require('./logs');

// Saves a modlog entry and posts it to the moderation log channel. `context` is an interaction or any { guild, user }.
async function recordModAction({ guild, user: moderator }, { type, user, reason, duration = 'Permanent' }) {
  const modlog = await Modlog.create({
    userId: user.id,
    type,
    guildId: guild.id,
    reason,
    moderatorId: moderator.id,
    timestamp: formatTimestamp(),
    duration,
  });

  await sendLog(guild, 'moderationLogs', {
    embeds: [
      new EmbedBuilder()
        .setTitle(`🔨 ${type}`)
        .addFields(
          { name: 'User', value: `${user} (${user.id})`, inline: true },
          { name: 'Moderator', value: `${moderator}`, inline: true },
          { name: 'Duration', value: duration, inline: true },
          { name: 'Reason', value: truncate(reason, 1024) }
        )
        .setColor('#ff9900')
        .setFooter({ text: `Modlog ID: ${modlog._id} • ${modlog.timestamp}` }),
    ],
  });

  return modlog;
}

module.exports = { recordModAction };
