const express = require("express");
const path = require("path");
const createVerificationRouter = require("./verification");
const { isVerificationConfigured } = require("../utils/verification");

const WEBSITE_DIR = path.join(__dirname, "..", "website");

function startWebServer(client) {
  const server = express();
  server.disable("x-powered-by");

  // web stuff
  server.use(express.static(WEBSITE_DIR));

  server.get('/', (req, res) => {
    res.sendFile(path.join(WEBSITE_DIR, 'webpage.html'));
  });

  server.all("/", (req, res) => {
    res.send("Web Server Is Running");
  });

  // Discord <-> Roblox OAuth verification
  if (isVerificationConfigured()) {
    server.use("/verify", createVerificationRouter(client));
  } else {
    console.warn("⚠️ Roblox verification is disabled: set publicurl, botclientsecret, robloxclientid and robloxclientsecret.");
  }

  const PORT = process.env.PORT || 3000;
  server.listen(PORT, () => {
    console.log(`Server is ready on port ${PORT}`);
  });
}

module.exports = startWebServer;
