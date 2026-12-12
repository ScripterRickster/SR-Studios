const express = require("express");
const path = require("path");
const createVerificationRouter = require("./verification");
const createTranscriptRouter = require("./transcripts");
const {
  isVerificationConfigured,
  isDiscordLoginConfigured,
  missingVerificationEnv,
} = require("../utils/verification");

const WEBSITE_DIR = path.join(__dirname, "..", "..", "website");

function startWebServer(client) {
  const server = express();
  server.disable("x-powered-by");

  // web stuff (index.html, /privacy, /terms, ...)
  server.use(express.static(WEBSITE_DIR, { extensions: ["html"] }));

  server.all("/", (req, res) => {
    res.send("Web Server Is Running");
  });

  // Live Discord member count for the website
  server.get("/api/status", (req, res) => {
    res.json({
      online: client.isReady(),
      members: client.guilds.cache.reduce((total, guild) => total + guild.memberCount, 0),
    });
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
