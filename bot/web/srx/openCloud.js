const crypto = require('node:crypto');
const { decryptSecret, isEncryptionConfigured } = require('./crypto');

const OPEN_CLOUD = 'https://apis.roblox.com';
const TIMEOUT = 10_000;

// Thrown when Open Cloud refuses a request or can't be reached. The API key is never part of the message.
class OpenCloudError extends Error {
  constructor(message, status = null) {
    super(message);
    this.status = status;
  }
}

async function openCloud(apiKey, method, path, { query, body } = {}) {
  const url = `${OPEN_CLOUD}${path}${query ? `?${new URLSearchParams(query)}` : ''}`;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body ? { 'x-api-key': apiKey, 'Content-Type': 'application/json' } : { 'x-api-key': apiKey },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT),
    });
  } catch (err) {
    throw new OpenCloudError(`${method} ${path} failed: ${err.message}`);
  }
  if (!res.ok) throw new OpenCloudError(`${method} ${path} responded with ${res.status}`, res.status);
  const text = await res.text();
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    throw new OpenCloudError(`${method} ${path} sent back something that isn't JSON`, res.status);
  }
}

const restrictionsPath = (universeId) => `/cloud/v2/universes/${universeId}/user-restrictions`;

// The experience's Open Cloud key, or null if it has none or it can't be decrypted (like when srxencryptionkey changed)
function openCloudKey(experience) {
  if (!experience.openCloud?.encryptedKey || !isEncryptionConfigured()) return null;
  try {
    return decryptSecret(experience.openCloud.encryptedKey);
  } catch {
    console.error(`The Open Cloud key of experience ${experience.universeId} couldn't be decrypted.`);
    return null;
  }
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
  setGameJoinRestriction,
  listRestrictions,
  getRestriction,
  getDataStoreEntry,
  probePermissions,
  parseDuration,
};
