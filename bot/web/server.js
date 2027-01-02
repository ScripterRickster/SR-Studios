const express = require("express");
const path = require("path");
const createVerificationRouter = require("./verification");
const createTranscriptRouter = require("./transcripts");
const createTicketsRouter = require("./tickets");
const { createAuthRouter } = require("./auth");
const { createAccountRouter } = require("./account");
const { createProductsRouter, sendHomePage, loadProducts } = require("./products");
const sendCityBuilderRelease = require("./cityBuilder");
const { createSrxRouter } = require("./srx");
const { DISCORD_CALLBACK_PATH } = require("./common");
const { ROBLOX_CALLBACK_PATH, isRobloxLoginConfigured } = require("./oauth");
const {
  isVerificationConfigured,
  isDiscordLoginConfigured,
  missingVerificationEnv,
} = require("../utils/verification");

const WEBSITE_DIR = path.join(__dirname, "..", "..", "website");

function startWebServer(client) {
  const server = express();
  server.disable("x-powered-by");
  // Render sits behind one proxy, so this makes req.ip the visitor's address (for the rate limits)
  server.set("trust proxy", 1);

  // The home page, with the products filled in from the database
  server.get(["/", "/index", "/index.html"], sendHomePage);
  loadProducts();

  // The SRX Web Panel (/srx) and its APIs, with the notice about its free hosting limits here
  const srx = createSrxRouter(client, { hostedNotice: true });
  // The buttons of its alerts on Discord, for events/interactionCreate.js
  client.srxAlerts = srx.alerts;
  // Logging in to the website with Discord or Roblox, and linking the two accounts (/account). They share the SRX Web
  // Panel's log-in rate limit.
  const auth = createAuthRouter(client, { loginLimited: srx.loginLimited });
  const account = createAccountRouter(client, { loginLimited: srx.loginLimited });

  // Keeps each log-in's linked account up to date for everything below
  server.use(auth.refreshLinkedAccounts);
  // Before the website's files, so /srx isn't redirected to /srx/
  server.use(srx.router);

  // web stuff (/privacy, /terms, styles, scripts, ...)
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

  // The products on the home page, which the owner can edit on the website
  server.use("/api/products", createProductsRouter());

  // The latest release of the City Builder plugin, which tells people in Roblox Studio when there's a newer one
  server.get("/api/city-builder/release", sendCityBuilderRelease);

  // Log-ins, account links and channels picked for the SRX Web Panel's alerts come back to verification's callbacks, so
  // they're picked out before verification
  if (isDiscordLoginConfigured()) {
    server.get(DISCORD_CALLBACK_PATH, auth.discordCallback, account.discordCallback, srx.alerts.discordCallback);
  } else {
    console.warn("Logging in to the website with Discord needs publicurl, botclientid and botclientsecret.");
  }
  if (isRobloxLoginConfigured()) {
    server.get(ROBLOX_CALLBACK_PATH, auth.robloxCallback, account.robloxCallback);
  } else {
    console.warn("Logging in to the website (and the SRX Web Panel) with Roblox needs publicurl, robloxclientid and robloxclientsecret.");
  }
  server.use(auth.router);
  server.use(account.router);
  server.use("/transcripts", createTranscriptRouter());
  server.use("/tickets", createTicketsRouter(client));

  // Discord <-> Roblox OAuth verification
  if (isVerificationConfigured()) {
    server.use("/verify", createVerificationRouter(client));
  } else {
    console.warn(`Roblox verification is disabled. Missing environment variables: ${missingVerificationEnv().join(", ")}`);
  }

  const PORT = process.env.PORT || 3000;
  server.listen(PORT, () => {
    console.log(`Server is ready on port ${PORT}`);
  });
}

module.exports = startWebServer;
