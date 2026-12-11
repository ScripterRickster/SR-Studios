const { getGuildConfig } = require('./guildConfig');
const { sendLog } = require('./logs');

const REQUIRED_ENV = ['publicurl', 'botclientid', 'botclientsecret', 'robloxclientid', 'robloxclientsecret'];

const missingVerificationEnv = () => REQUIRED_ENV.filter((key) => !process.env[key]);

const isVerificationConfigured = () => missingVerificationEnv().length === 0;

const getBaseUrl = () => process.env.publicurl?.replace(/\/+$/, '');

const robloxProfileUrl = (robloxId) => `https://www.roblox.com/users/${robloxId}/profile`;

// Gives a linked member the guild's verified roles. Returns the roles that were added.
async function applyVerifiedRoles(member, link) {
  const { verifiedRoleIds } = await getGuildConfig(member.guild.id);
  const roles = verifiedRoleIds
    .map((id) => member.guild.roles.cache.get(id))
    .filter((role) => role?.editable && !member.roles.cache.has(role.id));

  if (roles.length) {
    await member.roles.add(roles, `Verified as Roblox user ${link.robloxUsername} (${link.robloxId})`);
  }
  return roles;
}

function logVerification(member, link) {
  return sendLog(
    member.guild,
    'verificationLogs',
    `🔗 ${member} verified as **[${link.robloxUsername}](<${robloxProfileUrl(link.robloxId)}>)**`
  );
}

// Runs after the OAuth flow links an account: verifies the user in every server they share with the bot.
async function verifyInAllGuilds(client, link) {
  for (const guild of client.guilds.cache.values()) {
    const member = await guild.members.fetch(link.discordId).catch(() => null);
    if (!member) continue;

    try {
      await applyVerifiedRoles(member, link);
      await logVerification(member, link);
    } catch (err) {
      console.error(`❌ Failed to verify ${link.discordId} in ${guild.name}:`, err);
    }
  }
}

module.exports = {
  missingVerificationEnv,
  isVerificationConfigured,
  getBaseUrl,
  robloxProfileUrl,
  applyVerifiedRoles,
  logVerification,
  verifyInAllGuilds,
};
