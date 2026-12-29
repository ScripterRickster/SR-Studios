const path = require('path');
// .env lives in the repo root, next to package.json
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });
const {
  ApplicationFlagsBitField,
  Client,
  Collection,
  Events,
  GatewayIntentBits,
  Partials,
  RateLimitError,
  REST,
  Routes,
} = require('discord.js');
const fs = require('fs');
const mongoose = require('mongoose');
const { connect } = require('./db');
const startWebServer = require('./web/server');
const { reencryptOpenCloudKeys } = require('./web/srx/openCloud');

const rest = new REST({ version: '10' }).setToken(process.env.token);

// The main database. Long-term history goes to Azure DocumentDB when `azuredb` is set (see db.js).
connect('MongoDB', mongoose.connection, process.env.mongodb).then(() => {
  // Moves Open Cloud keys saved with srxencryptionkeyprevious onto the current srxencryptionkey
  reencryptOpenCloudKeys().catch(err => console.error("SRX Web Panel: saved Open Cloud keys couldn't be checked:", err.message));
});

// Command loading
const commands = new Collection();
const commandFiles = fs.readdirSync(path.join(__dirname, 'commands')).filter(file => file.endsWith('.js'));

for (const file of commandFiles) {
  const command = require(`./commands/${file}`);
  commands.set(command.data.name, command);
}

// Register slash commands
(async () => {
  try {
    const data = await rest.put(
      Routes.applicationGuildCommands(process.env.botclientid, process.env.serverid),
      { body: commands.map(command => command.data.toJSON()) }
    );
    console.log(`Registered ${data.length} commands`);
  } catch (err) {
    console.error('Command registration error:', err);
  }
})();

// Server Members is a privileged intent. It lets the bot see members leave, to close their tickets straight away, but
// Discord won't let the bot log in at all if it asks for it before it's turned on for the app (Discord Developer
// Portal -> Bot -> Server Members Intent), so it's only asked for once it's on.
async function getIntents() {
  const intents = [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent];
  try {
    // The website doesn't start until this is done, so it has its own REST client that gives up straight away if
    // Discord is rate limiting the bot, instead of waiting for however long Discord says to
    const { flags } = await new REST({ version: '10', rejectOnRateLimit: () => true })
      .setToken(process.env.token)
      .get(Routes.currentApplication(), { signal: AbortSignal.timeout(5000) });
    if (new ApplicationFlagsBitField(flags ?? 0).any(['GatewayGuildMembers', 'GatewayGuildMembersLimited'])) {
      intents.push(GatewayIntentBits.GuildMembers);
    } else {
      console.warn('The Server Members Intent is off, so tickets close a few minutes after their owner leaves instead of straight away.');
    }
  } catch (err) {
    const reason = err instanceof RateLimitError ? 'Discord is rate limiting the bot' : err.message;
    console.error("Couldn't check whether the Server Members Intent is on, so logging in without it:", reason);
  }
  return intents;
}

async function start() {
  const client = new Client({
    intents: await getIntents(),
    // Members who leave are reported even if they weren't cached, so their tickets can be closed
    partials: [Partials.GuildMember],
  });
  client.commands = commands;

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

  startWebServer(client);
  await client.login(process.env.token);
}

process.on('unhandledRejection', err => console.error('Unhandled promise rejection:', err));

// Self-ping to keep the bot alive (mainly for render)
if (process.env.publicurl) {
  setInterval(() => {
    fetch(process.env.publicurl)
      .then(res => console.log(`Self-ping status: ${res.status}`))
      .catch(err => console.error("Self-ping error:", err));
  }, 1 * 60 * 1000);
}

start().catch(err => {
  console.error('Login failed:', err);
  process.exit(1);
});