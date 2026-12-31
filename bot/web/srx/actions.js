// What people do in an experience through the website: who can (loadContext), and the actions they send to its game servers
// (createAction). The web panel and the buttons of the Discord alerts both go through this, so the same checks count.
//
// A `context` is { experience, rank, staff, permissions, user } from loadContext, for the `user` ({ userId, username,
// displayName }) who does something. `via` is where they do it: "web" or "discord".
const crypto = require('node:crypto');
const SrxAction = require('../../models/SrxAction');
const SrxExperience = require('../../models/SrxExperience');
const SrxInfraction = require('../../models/SrxInfraction');
const { unlessDown } = require('../../db');
const access = require('./access');
const logs = require('./logs');
const openCloud = require('./openCloud');
const records = require('./records');
const webAccess = require('./webAccess');
const { RequestError, badRequest, isObject, parseId, parseInteger, clip, cleanText, isUsername, isInfractionId, isGuid } = require('./validate');

const MAX_QUEUED = 200;
// How long each argument of a command can be
const MAX_ARG = 400;
const TURNED_OFF = 'The owner of this website turned the SRX Web Panel off for this experience.';
// What's loaded of the Discord channel an experience's staff alerts go to. That's not the token of its webhook, which only
// sending something there takes: alerts.js reads that itself.
const DISCORD_FIELDS = ['webhookId', 'guildId', 'channelId', 'connectedBy', 'connectedAt'].map((field) => `discordAlerts.${field}`);
// What's loaded of an experience for everything about it. Its servers and what its commands take can be a lot, so only
// what shows them loads them.
const EXPERIENCE_FIELDS = [
  ...['universeId', 'name', 'rootPlaceId', 'creator', 'connectedBy', 'connectedAt', 'keyPrefix', 'version', 'lastHeartbeatAt', 'configUpdatedAt', 'openCloud', 'webPermissions'],
  ...DISCORD_FIELDS,
  ...['actions', 'ranks', 'rankBinds', 'saveRanks', 'manageInfractionRank', 'defaultTheme', 'datastoreName', 'excludeAltsInBans'].map((field) => `config.${field}`),
  ...['presetReasons', 'notes', 'tickets', 'alerts'].map((field) => `config.${field}`),
  ...['name', 'level', 'lockToRank', 'crossServer'].map((field) => `config.commands.${field}`),
].join(' ');
const VERBS = {
  ban: 'ban players',
  unban: 'unban players',
  kick: 'kick players',
  warn: 'warn players',
  announce: 'make announcements',
  setRank: 'change ranks',
};
// Notes and help tickets have checks of their own (notes.js and helpTickets.js), so createAction doesn't take these
const TYPES_ELSEWHERE = ['addNote', 'deleteNote', 'answerTicket', 'closeTicket'];
const ACTION_TYPES = records.WEB_ACTIONS.filter((type) => !TYPES_ELSEWHERE.includes(type));
// What games need a newer version of SRX for
const updateNeeded = (what, version) => `This game's version of SRX can't ${what} from the web panel. Update SRX to ${version} or newer.`;
const UNSUPPORTED = {
  setRank: updateNeeded('change ranks', '3.2'),
  command: updateNeeded('run commands', '3.2'),
  addNote: updateNeeded('take notes', '3.5'),
  deleteNote: updateNeeded('delete notes', '3.5'),
  answerTicket: updateNeeded('answer help tickets', '3.5'),
  closeTicket: updateNeeded('close help tickets', '3.5'),
};
// Cross-server commands with their own place on the panel, which aren't sent as commands
const DEDICATED_COMMANDS = ['ban', 'unban', 'kick', 'warn', 'setrank'];

const forbidden = (message) => new RequestError(403, 'forbidden', message);

// ---------- who can do something in an experience ----------

const notFound = () =>
  new RequestError(404, 'not_found', "This experience isn't connected to the SRX Web Panel, or you can't use the panel for it.");

// The context of someone who can use the panel for an experience, whether it's turned off or not. It's the same error when
// they can't as for experiences that aren't connected, so people can't tell which ones are.
async function findContext(universeId, user) {
  const id = parseId(universeId);
  const experience = id && (await SrxExperience.findOne({ universeId: id }).select(EXPERIENCE_FIELDS).lean());
  if (!experience) throw notFound();
  const { rank, staff } = await access.resolveAccess(experience, user);
  if (!rank?.canUsePanel) throw notFound();
  return { experience, rank, staff, permissions: access.getPermissions(experience, rank), user };
}

// For people who could use the panel for the experience, if the website owner hadn't turned it off. They're told so, with
// what the page needs to say which experience it is and to offer its owner to disconnect it.
async function checkTurnedOn({ experience, permissions }) {
  if (!(await webAccess.isTurnedOff(experience.universeId))) return;
  throw new RequestError(403, 'turned_off', TURNED_OFF, {
    experience: { universeId: experience.universeId, name: experience.name ?? '' },
    owner: permissions.manageConnection,
  });
}

// The context for doing something in an experience. Throws a RequestError when `user` can't use the panel for it, or it's
// turned off.
async function loadContext(universeId, user) {
  const context = await findContext(universeId, user);
  await checkTurnedOn(context);
  return context;
}

// ---------- what actions need ----------

// A user ID or username typed on the website, as the Roblox user it belongs to
async function findUser(query) {
  const text = typeof query === 'string' ? query.trim() : '';
  let user = null;
  const id = parseId(text);
  if (id) {
    user = await access.getUserProfile(id);
  } else if (isUsername(text)) {
    const found = await access.getUserByName(text);
    user = found && (await access.getUserProfile(found.userId));
  } else {
    throw badRequest('Enter a Roblox username or user ID.');
  }
  if (!user) throw new RequestError(404, 'user_not_found', "There's no Roblox user with that username or ID.");
  return user;
}

// Games say which actions they can run, and what can't be run would wait forever
function checkSupported(experience, type) {
  if (UNSUPPORTED[type] && !records.gameActions(experience).includes(type)) throw new RequestError(400, 'unsupported', UNSUPPORTED[type]);
}

// Stops the queue from growing without end while no game servers are running
async function checkQueue(universeId) {
  const queued = await SrxAction.countDocuments({ universeId, status: { $in: ['pending', 'claimed'] } });
  if (queued >= MAX_QUEUED) {
    throw new RequestError(429, 'queue_full', 'Too many actions are waiting for a game server. Try again once some of them have run.');
  }
}

// Queues an action for the experience's game servers and logs it. `target` is who it's about ({ userId, username }), and
// `shown` has names for what it only has IDs of (see logs.logWebAction). Returns it as it's stored.
async function queueAction({ experience: { universeId }, user }, { type, target = null, params = {}, createdAt = new Date(), via = 'web' }, shown = {}) {
  const created = await SrxAction.create({
    universeId,
    type,
    targetId: target?.userId ?? null,
    targetName: target?.username ?? null,
    params,
    actor: { userId: user.userId, username: user.username },
    ...(via === 'discord' ? { via } : {}),
    createdAt,
  });
  const action = created.toObject();
  const what = type === 'command' ? `command ${params.command}` : type;
  const from = via === 'discord' ? ' from Discord' : '';
  console.log(`SRX Web Panel: ${user.username} sent ${what}${target?.username ? ` for ${target.username}` : ''} to experience ${universeId}${from}`);
  await logs.logWebAction(action, shown);
  return action;
}

// A warning when no game servers are running that could run an action. `effect` is what happens once one is.
const serversWarning = async (universeId, effect) =>
  (await records.hasServers(universeId)) ? null : `No game servers are running right now, so ${effect} when one starts.`;

// The rank a rank change gives: one of the experience's ranks, lower than the actor's (like SetRank in-game)
function rankToGive(experience, actorRank, value) {
  const id = parseInteger(value, -Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER);
  if (id === null) throw badRequest('Choose the rank to give them.');
  const rank = (Array.isArray(experience.config?.ranks) ? experience.config.ranks : []).find((item) => item.id === id);
  if (!rank) throw badRequest("That rank doesn't exist in this experience.");
  if (!(rank.id < actorRank.id)) throw forbidden('You can only give ranks lower than yours.');
  return rank;
}

// The cross-server command a command action runs, by name (in any case): one without a place of its own on the panel,
// which the member can run
function runnableCommand({ experience, permissions }, name) {
  const key = typeof name === 'string' ? name.trim().toLowerCase() : '';
  const commands = Array.isArray(experience.config?.commands) ? experience.config.commands : [];
  const command = commands.find((item) => item.name.toLowerCase() === key);
  if (DEDICATED_COMMANDS.includes(key)) {
    throw badRequest(`${command?.name ?? name.trim()} has its own place on the web panel, so it can't be run as a command.`);
  }
  if (!command) throw badRequest("That command doesn't exist in this experience.");
  if (!command.crossServer) throw badRequest(`${command.name} isn't a cross-server command, so it can't be run from the web panel.`);
  if (!permissions.commands.includes(command.name)) throw forbidden(`Your rank can't run ${command.name} in this experience.`);
  return command;
}

// A command with its parameters, which aren't loaded with the experience
async function withParams(universeId, command) {
  const found = await SrxExperience.findOne({ universeId, 'config.commands.name': command.name }, { 'config.commands.$': 1 }).lean();
  return { ...command, params: found?.config?.commands?.[0]?.params ?? [] };
}

// The arguments of a command, checked like in-game: only its parameters, the required ones given, text of up to 400
// characters, and players (by username or user ID) the member can run it on. Players are sent by user ID. Returns { args,
// names, target }: the arguments, the players in them by name, and the first of them (null without any).
async function commandArgs({ experience, rank }, command, value) {
  if (value != null && !isObject(value)) throw badRequest("The command's arguments couldn't be read.");
  const given = value ?? {};
  const params = Array.isArray(command.params) ? command.params : [];
  const unknown = Object.keys(given).find((key) => !params.some((param) => param.name === key));
  if (unknown !== undefined) throw badRequest(`${command.name} has no parameter called "${clip(unknown, 32)}".`);

  // Everything is checked before any players are looked up
  const texts = params.map((param) => {
    const raw = Object.hasOwn(given, param.name) ? given[param.name] : undefined;
    const text = cleanText(typeof raw === 'number' ? String(raw) : raw, MAX_ARG, param.name, { required: param.required, multiline: !param.user });
    if (param.user && text.toLowerCase() === 'all') {
      throw badRequest(`${param.name} has to be one player: commands from the web panel can't be run on everyone.`);
    }
    return text;
  });

  const args = {};
  const names = {};
  let target = null;
  for (const [index, param] of params.entries()) {
    const text = texts[index];
    if (!text) continue;
    if (!param.user) {
      args[param.name] = text;
      continue;
    }
    const player = await findUser(text);
    const problem = access.targetProblem('command', rank, (await access.resolveAccess(experience, player)).rank, { command: command.name, param });
    if (problem) throw forbidden(problem);
    args[param.name] = String(player.userId);
    names[param.name] = player.username;
    target ??= player;
  }
  return { args, names, target };
}

// ---------- sending actions ----------

// Deletes a deletable infraction from the SRX records and has a game server delete it from the DataStore. Returns the
// queued action.
async function deleteInfraction(context, infractionId, { via = 'web' } = {}) {
  const { experience: { universeId }, permissions, user } = context;
  if (!permissions.manageInfractions) throw forbidden("Your rank can't delete infractions in this experience.");
  const infraction = isInfractionId(infractionId) ? await SrxInfraction.findOne({ universeId, infractionId, deletedAt: null }).lean() : null;
  if (!infraction) throw new RequestError(404, 'not_found', "That infraction doesn't exist or has already been deleted.");
  if (!infraction.deletable) throw new RequestError(409, 'not_deletable', "That infraction can't be deleted.");
  await checkQueue(universeId);

  const now = new Date();
  const { modifiedCount } = await SrxInfraction.updateOne({ _id: infraction._id, deletedAt: null }, { $set: { deletedAt: now, deletedBy: user.userId } });
  if (!modifiedCount) throw new RequestError(404, 'not_found', 'That infraction has already been deleted.');
  const names = await access.orEmpty(access.getUsers([infraction.targetId]));
  const target = { userId: infraction.targetId, username: names.get(infraction.targetId)?.username ?? null };
  return records.webAction(await queueAction(context, { type: 'deleteInfraction', target, params: { infractionId }, createdAt: now, via }));
}

// Sends an action to the experience's game servers, for a `body` like the one of POST /experiences/:id/actions: { type,
// target, reason, durationDays, ... }. Checks that the member can do it, applies bans through Open Cloud when there's a key
// for that, and adds the infraction it makes. Returns { action, warning }: the action as the panel shows it, and what they
// should know about it (null when there's nothing). Throws a RequestError with a message for them when it can't be done.
async function createAction(context, body, { via = 'web' } = {}) {
  const { experience, rank, permissions, user } = context;
  const { universeId } = experience;
  const { type } = isObject(body) ? body : {};
  if (!ACTION_TYPES.includes(type)) throw badRequest('Unknown action.');
  if (type === 'deleteInfraction') return { action: await deleteInfraction(context, body.infractionId, { via }), warning: null };
  checkSupported(experience, type);
  // Whether the member can run a command depends on the command
  const command = type === 'command' ? runnableCommand(context, body.command) : null;
  if (type !== 'lookup' && !command && !permissions[type]) throw forbidden(`Your rank can't ${VERBS[type]} in this experience.`);
  await checkQueue(universeId);

  const now = new Date();
  let target = null;
  let params = {};
  let warning = null;
  // Names for the log, for what the action only has IDs of
  let shown = {};

  if (type === 'announce') {
    params = { message: cleanText(body.message, 200, 'The announcement', { required: true, multiline: true }) };
  } else if (command) {
    const checked = await commandArgs(context, await withParams(universeId, command), body.args);
    target = checked.target;
    params = { command: command.name, args: checked.args, actorRankId: rank.id };
    shown = { args: checked.names };
  } else {
    const newRank = type === 'setRank' ? rankToGive(experience, rank, body.rankId) : null;
    target = await findUser(typeof body.target === 'number' ? String(body.target) : body.target);
    if (type !== 'lookup') {
      const problem = access.targetProblem(type, rank, (await access.resolveAccess(experience, target)).rank);
      if (problem) throw forbidden(problem);
    }
    // Games check the rules again with the player's rank in-game, against the actor's rank here
    if (newRank) {
      params = { rankId: newRank.id, actorRankId: rank.id };
      shown = { rank: newRank.name };
    }
  }

  if (records.INFRACTION_TYPES[type]) {
    const infractionId = body.infractionId == null || body.infractionId === '' ? crypto.randomUUID().toUpperCase() : body.infractionId;
    if (!isGuid(infractionId)) throw badRequest('infractionId must be a GUID.');
    const reason = cleanText(body.reason, records.MAX_REASON, 'The reason', { multiline: true }) || (type === 'ban' ? 'No Reason' : 'N/A');
    if (type === 'ban') {
      const durationDays = body.durationDays == null || body.durationDays === '' ? null : parseInteger(body.durationDays, 1, records.MAX_DAYS);
      if (durationDays === null && body.durationDays != null && body.durationDays !== '') {
        throw badRequest(`The duration must be a whole number of days from 1 to ${records.MAX_DAYS}, or empty for a permanent ban.`);
      }
      params = {
        reason,
        privateReason: cleanText(body.privateReason, 1000, 'The private notes', { multiline: true }),
        durationDays,
        excludeAlts: typeof body.excludeAlts === 'boolean' ? body.excludeAlts : Boolean(experience.config?.excludeAltsInBans),
        infractionId,
        appliedViaCloud: false,
      };
    } else {
      params = type === 'unban' ? { reason, infractionId, appliedViaCloud: false } : { reason, infractionId };
    }

    // Bans and unbans happen straight away with an Open Cloud key that can manage them
    const apiKey = (type === 'ban' || type === 'unban') && experience.openCloud?.permissions?.bans ? openCloud.openCloudKey(experience) : null;
    if (apiKey) {
      try {
        await openCloud.setGameJoinRestriction(
          apiKey,
          universeId,
          target.userId,
          type === 'ban'
            ? {
                active: true,
                durationSeconds: params.durationDays ? params.durationDays * 86400 : null,
                displayReason: params.reason,
                privateReason: params.privateReason,
                excludeAltAccounts: params.excludeAlts,
              }
            : { active: false }
        );
        params.appliedViaCloud = true;
      } catch (err) {
        console.error(`SRX Web Panel: ${type} in ${universeId} through Open Cloud failed:`, err.message);
        warning = `Roblox Open Cloud couldn't ${type} them straight away, so it's waiting for a game server instead.`;
      }
    }

    const durationSeconds = type === 'ban' && params.durationDays ? params.durationDays * 86400 : null;
    try {
      const infraction = SrxInfraction.create({
        universeId,
        infractionId,
        targetId: target.userId,
        type: records.INFRACTION_TYPES[type],
        reason,
        privateReason: type === 'ban' ? params.privateReason : undefined,
        excludeAltAccounts: type === 'ban' ? params.excludeAlts : undefined,
        duration: type === 'ban' ? records.banDuration(params.durationDays) : 'Not Applicable',
        durationSeconds,
        endsAt: durationSeconds ? new Date(now.getTime() + durationSeconds * 1000) : null,
        staffId: user.userId,
        time: Math.floor(now.getTime() / 1000),
        deletable: type === 'warn',
        source: 'web',
        updatedAt: now,
      });
      // It goes ahead without: the game reports the infraction too, once it has carried it out
      if (!(await unlessDown(infraction, null))) {
        warning ??= `The ${type} was sent, but it can take a while to show up in the infractions: the website can't reach their database right now.`;
      }
    } catch (err) {
      if (err.code === 11000) throw new RequestError(409, 'duplicate', 'This has already been sent.');
      throw err;
    }
  }

  const action = await queueAction(context, { type, target, params, createdAt: now, via }, shown);

  const running = await records.hasServers(universeId);
  const inServer = Boolean(target && running && (await records.serverOf(universeId, target.userId)));
  if (type === 'setRank' && !inServer && !experience.config?.saveRanks) {
    warning ??= `${target.username} isn't in a server right now, and this game doesn't save ranks (SaveRanks is off), so the change only works if they join before a game server picks it up.`;
  } else if (!running && !params.appliedViaCloud) {
    warning ??= 'No game servers are running right now, so this will happen when one starts.';
  } else if ((type === 'kick' || type === 'warn') && !inServer) {
    warning ??= `${target.username} isn't in a server right now, so the ${type} will only be recorded.`;
  }
  return { action: records.webAction(action), warning };
}

module.exports = {
  TURNED_OFF,
  DISCORD_FIELDS,
  findContext,
  checkTurnedOn,
  loadContext,
  findUser,
  checkSupported,
  checkQueue,
  queueAction,
  serversWarning,
  deleteInfraction,
  createAction,
};
