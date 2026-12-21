const express = require("express");
const path = require("path");
const createVerificationRouter = require("./verification");
const createTranscriptRouter = require("./transcripts");
const createTicketsRouter = require("./tickets");
const { createAuthRouter } = require("./auth");
const { createProductsRouter, sendHomePage, loadProducts } = require("./products");
const { createSrxRouter } = require("./srx");
const { DISCORD_CALLBACK_PATH } = require("./common");
const {
  isVerificationConfigured,
  isDiscordLoginConfigured,
  missingVerificationEnv,
} = require("../utils/verification");

const WEBSITE_DIR = path.join(__dirname, "..", "..", "website");

function startWebServer(client) {
  const server = express();
  server.disable("x-powered-by");
  // Render sits behind one proxy, so this makes req.ip the visitor's address (for the SRX Web Panel's rate limits)
  server.set("trust proxy", 1);

  // The home page, with the products filled in from the database
  server.get(["/", "/index", "/index.html"], sendHomePage);
  loadProducts();

  // The SRX Web Panel (/srx) and its APIs. Before the website's files, so /srx isn't redirected to /srx/.
  const srx = createSrxRouter(client);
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

  // Logging in to the website with Discord, for the tickets page, ticket transcripts and editing the products
  if (isDiscordLoginConfigured()) {
    const auth = createAuthRouter();
    // Log-ins come back to verification's Discord callback, so they're picked out before verification
    server.get(DISCORD_CALLBACK_PATH, auth.signInCallback);
    server.use(auth.router);
    server.use("/transcripts", createTranscriptRouter());
    server.use("/tickets", createTicketsRouter(client));
  } else {
    server.get("/api/me", (req, res) => res.json({ loginAvailable: false, user: null, owner: false }));
    console.warn("Logging in to the website (tickets, transcripts and editing products) needs publicurl, botclientid and botclientsecret.");
  }

  // Logging in to the SRX Web Panel comes back to verification's Roblox callback, so those log-ins are picked out first
  if (srx.robloxCallback) {
    server.get("/verify/roblox/callback", srx.robloxCallback);
  } else {
    console.warn("Logging in to the SRX Web Panel needs publicurl, robloxclientid and robloxclientsecret.");
  }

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
