const { Events } = require('discord.js');
const { closeTicketsOfLeftMember } = require('../utils/tickets');

// Closes the tickets of members who leave the server (or are kicked or banned) straight away. Discord only says when
// members leave if the bot has the Server Members Intent; without it, open tickets are checked every few minutes instead.
module.exports = {
  name: Events.GuildMemberRemove,
  async execute(member) {
    try {
      await closeTicketsOfLeftMember(member.guild, member.user);
    } catch (err) {
      console.error(`Failed to close the tickets of ${member.id}, who left ${member.guild.name}:`, err);
    }
  },
};
