const { EmbedBuilder, PermissionFlagsBits, escapeMarkdown } = require('discord.js');
const { getGuildConfig } = require('./guildConfig');
const { sendLog } = require('./logs');

const DISCORD_LOGIN_ENV = ['publicurl', 'botclientid', 'botclientsecret'];
const REQUIRED_ENV = [...DISCORD_LOGIN_ENV, 'robloxclientid', 'robloxclientsecret'];
const ROBLOX_API_TIMEOUT_MS = 5000;

const missingVerificationEnv = () => REQUIRED_ENV.filter((key) => !process.env[key]);

const isVerificationConfigured = () => missingVerificationEnv().length === 0;

// Signing in to the website with Discord (used for ticket transcripts)
const isDiscordLoginConfigured = () => DISCORD_LOGIN_ENV.every((key) => process.env[key]);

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

// Bots can't change Discord usernames, so the member's server nickname is set instead. Returns whether it changed.
async function applyRobloxNickname(member, link) {
  if (member.displayName === link.robloxUsername) return false;
  // the server owner and members above the bot can't be renamed
  if (!member.manageable || !member.guild.members.me.permissions.has(PermissionFlagsBits.ManageNicknames)) return false;

  try {
    await member.setNickname(link.robloxUsername, 'Roblox verification');
    return true;
  } catch (err) {
    console.error(`Failed to set the nickname of ${member.id} in ${member.guild.name}:`, err);
    return false;
  }
}

async function fetchJson(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(ROBLOX_API_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`${url} responded with ${res.status}`);
  return res.json();
}

// Public Roblox profile info for the verification log. Anything that can't be fetched is left undefined.
async function fetchRobloxProfile(robloxId) {
  const [user, headshot] = await Promise.allSettled([
    fetchJson(`https://users.roblox.com/v1/users/${robloxId}`),
    fetchJson(
      `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${robloxId}&size=150x150&format=Png&isCircular=false`
    ),
  ]);
  return {
    displayName: user.value?.displayName,
    created: user.value?.created ? new Date(user.value.created) : undefined,
    headshotUrl: headshot.value?.data?.[0]?.imageUrl || undefined,
  };
}

// Shows the date and how long ago it was, in each viewer's own timezone
function dateWithAge(date) {
  const seconds = Math.floor(date.getTime() / 1000);
  return `<t:${seconds}:D> (<t:${seconds}:R>)`;
}

async function logVerification(member, link, addedRoles = []) {
  const profileUrl = robloxProfileUrl(link.robloxId);
  const roblox = await fetchRobloxProfile(link.robloxId);
  const displayName = roblox.displayName ?? link.robloxDisplayName;

  const embed = new EmbedBuilder()
    .setAuthor({ name: member.user.username, iconURL: member.user.displayAvatarURL() })
    .setTitle('Member Verified')
    .setURL(profileUrl)
    .setThumbnail(roblox.headshotUrl ?? null)
    .addFields(
      { name: 'Discord User', value: `${member}`, inline: true },
      { name: 'Roblox Username', value: `[${escapeMarkdown(link.robloxUsername)}](${profileUrl})`, inline: true },
      { name: 'Display Name', value: displayName ? escapeMarkdown(displayName) : 'Unknown', inline: true },
      { name: 'Roblox ID', value: `\`${link.robloxId}\``, inline: true },
      { name: 'Roblox Account Created', value: roblox.created ? dateWithAge(roblox.created) : 'Unknown', inline: true },
      { name: 'Discord Account Created', value: dateWithAge(member.user.createdAt), inline: true },
      { name: 'Roles Added', value: addedRoles.join(' ') || 'None' }
    )
    .setFooter({ text: `Discord ID: ${member.id}` })
    .setColor('#57f287')
    .setTimestamp();

  return sendLog(member.guild, 'verificationLogs', { embeds: [embed] });
}

// Runs after the OAuth flow links an account: verifies the user in every server they share with the bot.
async function verifyInAllGuilds(client, link) {
  for (const guild of client.guilds.cache.values()) {
    const member = await guild.members.fetch(link.discordId).catch(() => null);
    if (!member) continue;

    try {
      const addedRoles = await applyVerifiedRoles(member, link);
      await applyRobloxNickname(member, link);
      await logVerification(member, link, addedRoles);
    } catch (err) {
      console.error(`Failed to verify ${link.discordId} in ${guild.name}:`, err);
    }
  }
}

module.exports = {
  missingVerificationEnv,
  isVerificationConfigured,
  isDiscordLoginConfigured,
  getBaseUrl,
  robloxProfileUrl,
  applyVerifiedRoles,
  applyRobloxNickname,
  logVerification,
  verifyInAllGuilds,
};
