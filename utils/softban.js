const { truncate } = require('./format');

// Ban then immediately unban: removes the user and deletes their recent messages without a lasting ban.
async function softban(guild, user, reason, deleteMessageSeconds) {
  await guild.members.ban(user.id, { reason: truncate(reason, 500), deleteMessageSeconds });
  await guild.members.unban(user.id, 'Softban');
}

module.exports = { softban };
