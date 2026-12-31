const crypto = require('node:crypto');
const SrxExperience = require('../../models/SrxExperience');
const { decryptSecret, encryptSecret, isEncryptionConfigured, openSecret, previousEncryptionSecret } = require('./crypto');

const OPEN_CLOUD = 'https://apis.roblox.com';
const TIMEOUT = 10_000;
// The biggest answer that's read, in bytes. DataStore entries can have 4 MB of anything in them.
const MAX_ANSWER = 1024 * 1024;

// Thrown when Open Cloud refuses a request or can't be reached. The API key is never part of the message.
class OpenCloudError extends Error {
  constructor(message, status = null) {
    super(message);
    this.status = status;
  }
}

async function readText(res) {
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body ?? []) {
    size += chunk.length;
    if (size > MAX_ANSWER) throw new Error('the answer is too big');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString();
}

async function openCloud(apiKey, method, path, { query, body } = {}) {
  const url = `${OPEN_CLOUD}${path}${query ? `?${new URLSearchParams(query)}` : ''}`;
  let res;
  let text = '';
  try {
    res = await fetch(url, {
      method,
      headers: body ? { 'x-api-key': apiKey, 'Content-Type': 'application/json' } : { 'x-api-key': apiKey },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT),
    });
    if (res.ok) text = await readText(res);
  } catch (err) {
    throw new OpenCloudError(`${method} ${path} failed: ${err.message}`);
  }
  if (!res.ok) throw new OpenCloudError(`${method} ${path} responded with ${res.status}`, res.status);
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    throw new OpenCloudError(`${method} ${path} sent back something that isn't JSON`, res.status);
  }
}

const restrictionsPath = (universeId) => `/cloud/v2/universes/${universeId}/user-restrictions`;

// The experience's Open Cloud key, or null if it has none or it can't be decrypted (like when srxencryptionkey changed
// without srxencryptionkeyprevious being set to the old one)
function openCloudKey(experience) {
  if (!experience.openCloud?.encryptedKey || !isEncryptionConfigured()) return null;
  try {
    return decryptSecret(experience.openCloud.encryptedKey);
  } catch {
    console.error(`The Open Cloud key of experience ${experience.universeId} couldn't be decrypted.`);
    return null;
  }
}

// What experiences have saved encrypted: where it is, and what the log says about it (never the secrets themselves)
const SAVED_SECRETS = [
  { field: 'openCloud.encryptedKey', what: 'saved Open Cloud key(s)', again: 'save them again' },
  { field: 'discordAlerts.encryptedToken', what: 'saved webhook(s) of Discord alerts', again: 'connect their channels again' },
];

// Encrypts what's saved in `field` with srxencryptionkeyprevious again with srxencryptionkey. Returns { reencrypted,
// unreadable, remaining } (see reencryptOpenCloudKeys).
async function reencryptField(field) {
  const result = { reencrypted: 0, unreadable: 0, remaining: 0 };
  const experiences = await SrxExperience.find({ [field]: { $type: 'string' } }, { universeId: 1, [field]: 1 }).lean();

  for (const experience of experiences) {
    const stored = field.split('.').reduce((value, key) => value[key], experience);
    let opened;
    try {
      opened = openSecret(stored);
    } catch {
      result.unreadable += 1;
      continue;
    }
    if (!opened.stale) continue;
    try {
      // Only if the owner hasn't saved another one since it was read
      const { modifiedCount } = await SrxExperience.updateOne(
        { _id: experience._id, [field]: stored },
        { $set: { [field]: encryptSecret(opened.text) } }
      );
      result.reencrypted += modifiedCount;
    } catch (err) {
      result.remaining += 1;
      console.error(`SRX Web Panel: ${field} of experience ${experience.universeId} couldn't be saved again:`, err.message);
    }
  }
  return result;
}

// Run once the database is connected. Saved Open Cloud keys, and the webhooks of Discord alerts, that were encrypted with
// srxencryptionkeyprevious are encrypted again with srxencryptionkey, so the previous one can be removed, and ones neither
// can decrypt are counted. Only counts are logged, never keys. Returns { reencrypted, unreadable, remaining } (remaining:
// still on the old key).
async function reencryptOpenCloudKeys() {
  const result = { reencrypted: 0, unreadable: 0, remaining: 0 };
  if (!isEncryptionConfigured()) return result;
  const previous = previousEncryptionSecret();
  for (const { field, what, again } of SAVED_SECRETS) {
    const { reencrypted, unreadable, remaining } = await reencryptField(field);
    result.reencrypted += reencrypted;
    result.unreadable += unreadable;
    result.remaining += remaining;
    if (reencrypted) console.log(`SRX Web Panel: ${reencrypted} ${what} are now encrypted with the new srxencryptionkey.`);
    if (unreadable) {
      console.warn(
        previous
          ? `SRX Web Panel: ${unreadable} ${what} can't be decrypted with srxencryptionkey or srxencryptionkeyprevious. Their experience owners have to ${again}.`
          : `SRX Web Panel: ${unreadable} ${what} can't be decrypted with srxencryptionkey. If it was changed, set srxencryptionkeyprevious to the old one; otherwise their experience owners have to ${again}.`
      );
    }
  }
  if (previous && !result.remaining) {
    console.log('SRX Web Panel: everything readable that was saved encrypted uses the new srxencryptionkey, so srxencryptionkeyprevious can be removed.');
  }
  return result;
}

// Bans (`active`) or unbans a user in the whole experience. `durationSeconds` null means permanent.
function setGameJoinRestriction(apiKey, universeId, userId, restriction) {
  const gameJoinRestriction = restriction.active
    ? {
        active: true,
        ...(restriction.durationSeconds ? { duration: `${restriction.durationSeconds}s` } : {}),
        ...(restriction.privateReason ? { privateReason: restriction.privateReason } : {}),
        displayReason: restriction.displayReason,
        excludeAltAccounts: restriction.excludeAltAccounts,
      }
    : { active: false };
  return openCloud(apiKey, 'PATCH', `${restrictionsPath(universeId)}/${userId}`, {
    query: {
      updateMask: 'gameJoinRestriction',
      'idempotencyKey.key': crypto.randomUUID(),
      'idempotencyKey.firstSent': new Date().toISOString(),
    },
    body: { gameJoinRestriction },
  });
}

// A page of the experience's user restrictions: { userRestrictions, nextPageToken }
function listRestrictions(apiKey, universeId, pageToken) {
  return openCloud(apiKey, 'GET', restrictionsPath(universeId), {
    query: { maxPageSize: '100', ...(pageToken ? { pageToken } : {}) },
  });
}

// A user's restriction in the experience, or null if they have none
async function getRestriction(apiKey, universeId, userId) {
  try {
    return await openCloud(apiKey, 'GET', `${restrictionsPath(universeId)}/${userId}`);
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

// The value of a standard DataStore entry, or null if there isn't one
async function getDataStoreEntry(apiKey, universeId, dataStore, scope, key) {
  const path = `/cloud/v2/universes/${universeId}/data-stores/${encodeURIComponent(dataStore)}/scopes/${encodeURIComponent(scope)}/entries/${encodeURIComponent(key)}`;
  try {
    return (await openCloud(apiKey, 'GET', path))?.value ?? null;
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

// What a key can do in the experience. Messaging isn't checked, as that would send a message.
async function probePermissions(apiKey, universeId) {
  const works = (path) =>
    openCloud(apiKey, 'GET', path, { query: { maxPageSize: '1' } }).then(
      () => true,
      () => false
    );
  const [bans, datastores] = await Promise.all([
    works(restrictionsPath(universeId)),
    works(`/cloud/v2/universes/${universeId}/data-stores`),
  ]);
  return { bans, datastores, messaging: false };
}

// "604800s" -> 604800. Null when missing (permanent) or not understood.
function parseDuration(value) {
  const match = typeof value === 'string' ? /^(\d+(?:\.\d+)?)s$/.exec(value) : null;
  return match ? Math.round(Number(match[1])) : null;
}

module.exports = {
  OpenCloudError,
  openCloudKey,
  reencryptOpenCloudKeys,
  setGameJoinRestriction,
  listRestrictions,
  getRestriction,
  getDataStoreEntry,
  probePermissions,
  parseDuration,
};
