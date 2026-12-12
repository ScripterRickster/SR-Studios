const express = require("express");
const path = require("path");
const { ApplicationCommandOptionType } = require("discord.js");
const createVerificationRouter = require("./verification");
const createTranscriptRouter = require("./transcripts");
const {
  isVerificationConfigured,
  isDiscordLoginConfigured,
  missingVerificationEnv,
} = require("../utils/verification");

const WEBSITE_DIR = path.join(__dirname, "..", "..", "website");

// e.g. ["set_channel", "verified_roles add"] for the website's command list
function subcommandNames(options = []) {
  return options.flatMap((option) => {
    if (option.type === ApplicationCommandOptionType.Subcommand) return [option.name];
    if (option.type === ApplicationCommandOptionType.SubcommandGroup) {
      return option.options.map((sub) => `${option.name} ${sub.name}`);
    }
    return [];
  });
}

function startWebServer(client) {
  const server = express();
  server.disable("x-powered-by");

  // web stuff (index.html, /privacy, /terms, ...)
  server.use(express.static(WEBSITE_DIR, { extensions: ["html"] }));

  server.all("/", (req, res) => {
    res.send("Web Server Is Running");
  });

  // Live data for the website
  server.get("/api/status", (req, res) => {
    res.json({
      online: client.isReady(),
      ping: client.isReady() ? Math.round(client.ws.ping) : null,
      members: client.guilds.cache.reduce((total, guild) => total + guild.memberCount, 0),
      verification: isVerificationConfigured(),
    });
  });

  server.get("/api/commands", (req, res) => {
    const commands = client.commands
      .map(({ data }) => data.toJSON())
      // staff commands (ones with default member permissions) stay private
      .filter((json) => json.default_member_permissions == null)
      .map((json) => ({
        name: json.name,
        description: json.description,
        subcommands: subcommandNames(json.options),
      }));
    res.json(commands.sort((a, b) => a.name.localeCompare(b.name)));
  });

  // Discord <-> Roblox OAuth verification
  if (isVerificationConfigured()) {
    server.use("/verify", createVerificationRouter(client));
  } else {
    console.warn(`Roblox verification is disabled. Missing environment variables: ${missingVerificationEnv().join(", ")}`);
  }

  // Ticket transcripts, which need a Discord sign-in to view
  if (isDiscordLoginConfigured()) {
    server.use("/transcripts", createTranscriptRouter());
  } else {
    console.warn("Ticket transcripts can't be viewed on the website until publicurl, botclientid and botclientsecret are set.");
  }

  const PORT = process.env.PORT || 3000;
  server.listen(PORT, () => {
    console.log(`Server is ready on port ${PORT}`);
  });
}

module.exports = startWebServer;
