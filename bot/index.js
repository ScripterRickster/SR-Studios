const path = require('path');
// .env lives in the repo root, next to package.json
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const { Client, Collection, Events, GatewayIntentBits, REST, Routes } = require('discord.js');
const fs = require('fs');
const mongoose = require('mongoose');
const startWebServer = require('./web/server');
const { reencryptOpenCloudKeys } = require('./web/srx/openCloud');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

// The main database. Long-term history goes to Azure DocumentDB when `azuredb` is set (see db.js).
mongoose.connect(process.env.mongodb, {
  useNewUrlParser: true,
  useUnifiedTopology: true,
}).then(() => {
  console.log('MongoDB connected');
  // Moves Open Cloud keys saved with srxencryptionkeyprevious onto the current srxencryptionkey
  reencryptOpenCloudKeys().catch(err => console.error("SRX Web Panel: saved Open Cloud keys couldn't be checked:", err.message));
})
  .catch(err => console.error('MongoDB error:', err));

// Command loading
client.commands = new Collection();
const commands = [];
const commandFiles = fs.readdirSync(path.join(__dirname, 'commands')).filter(file => file.endsWith('.js'));

for (const file of commandFiles) {
  const command = require(`./commands/${file}`);
  client.commands.set(command.data.name, command);
  commands.push(command.data.toJSON());
}

// Register slash commands
const rest = new REST({ version: '10' }).setToken(process.env.token);
(async () => {
  try {
    const data = await rest.put(
      Routes.applicationGuildCommands(process.env.botclientid, process.env.serverid),
      { body: commands }
    );
    console.log(`Registered ${data.length} commands`);
  } catch (err) {
    console.error('Command registration error:', err);
  }
})();

// Event loading
const eventFiles = fs.readdirSync(path.join(__dirname, 'events')).filter(file => file.endsWith('.js'));
for (const file of eventFiles) {
  const event = require(`./events/${file}`);
  if (event.once) {
    client.once(event.name, (...args) => event.execute(...args, client));
  } else {
    client.on(event.name, (...args) => event.execute(...args, client));
  }
}

// Log errors instead of letting them crash the bot
client.on(Events.Error, err => console.error('Discord client error:', err));
process.on('unhandledRejection', err => console.error('Unhandled promise rejection:', err));

startWebServer(client);

// Self-ping to keep the bot alive (mainly for render)
if (process.env.publicurl) {
  setInterval(() => {
    fetch(process.env.publicurl)
      .then(res => console.log(`Self-ping status: ${res.status}`))
      .catch(err => console.error("Self-ping error:", err));
  }, 1 * 60 * 1000);
}

client.login(process.env.token).catch(err => {
  console.error('Login failed:', err);
  process.exit(1);
});