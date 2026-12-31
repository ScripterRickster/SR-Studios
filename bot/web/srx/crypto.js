const crypto = require('node:crypto');

// srxk_<universe ID>_<32 random bytes in base64url>
const KEY_PATTERN = /^srxk_(\d{1,20})_[A-Za-z0-9_-]{43}$/;
const KEY_PREFIX_LENGTH = 16;
const HASH_PATTERN = /^[0-9a-f]{64}$/;
// Stands in for srxencryptionkey when it isn't set, so IP hashes still can't be reversed by hashing every address.
// They change whenever the bot restarts.
const fallbackPepper = crypto.randomBytes(32).toString('hex');

const sha256 = (text) => crypto.createHash('sha256').update(text).digest('hex');

const generateConnectionKey = (universeId) => `srxk_${universeId}_${crypto.randomBytes(32).toString('base64url')}`;

// The universe ID in a well-formed connection key, or null
function parseConnectionKey(key) {
  const match = typeof key === 'string' ? KEY_PATTERN.exec(key) : null;
  return match ? match[1] : null;
}

const hashConnectionKey = (key) => sha256(key);

const connectionKeyPrefix = (key) => key.slice(0, KEY_PREFIX_LENGTH);

// Compares a connection key with a stored hash in constant time
function connectionKeyMatches(key, storedHash) {
  if (typeof key !== 'string' || typeof storedHash !== 'string' || !HASH_PATTERN.test(storedHash)) return false;
  const actual = crypto.createHash('sha256').update(key).digest();
  return crypto.timingSafeEqual(actual, Buffer.from(storedHash, 'hex'));
}

// Open Cloud keys, and the webhooks of Discord alerts, can only be saved when there's a secret to encrypt them with
const isEncryptionConfigured = () => Boolean(process.env.srxencryptionkey);

// Only set while srxencryptionkey is being changed: the old one, so secrets saved with it can still be read (and get
// encrypted again with the new one when the website starts, see reencryptOpenCloudKeys in openCloud.js)
function previousEncryptionSecret() {
  const previous = process.env.srxencryptionkeyprevious;
  return previous && previous !== process.env.srxencryptionkey ? previous : null;
}

const deriveKey = (secret) => crypto.createHash('sha256').update(secret).digest();

function encryptionKey() {
  if (!isEncryptionConfigured()) throw new Error('srxencryptionkey is not set');
  return deriveKey(process.env.srxencryptionkey);
}

// AES-256-GCM, as "v1.<iv>.<auth tag>.<ciphertext>" in base64url
function encryptSecret(text) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv, { authTagLength: 16 });
  const data = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return ['v1', ...[iv, cipher.getAuthTag(), data].map((part) => part.toString('base64url'))].join('.');
}

// Throws when `key` isn't the one `value` was encrypted with (GCM checks it)
function decryptWith(key, value) {
  const [version, iv, tag, data] = String(value).split('.');
  if (version !== 'v1' || !iv || !tag || data === undefined) throw new Error('Unknown encrypted value');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'), { authTagLength: 16 });
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
}

// Decrypts a value from encryptSecret: with srxencryptionkey, or with srxencryptionkeyprevious for values saved before
// it changed. `stale` is true for those, which should be encrypted again with the current key.
function openSecret(value) {
  const current = encryptionKey();
  try {
    return { text: decryptWith(current, value), stale: false };
  } catch (err) {
    const previous = previousEncryptionSecret();
    if (!previous) throw err;
    return { text: decryptWith(deriveKey(previous), value), stale: true };
  }
}

const decryptSecret = (value) => openSecret(value).text;

// What's stored instead of an IP address. Always the current key: after a leak the old one mustn't be used for new
// hashes, as anyone with it could work out the addresses.
const hashIp = (ip) => sha256(`${process.env.srxencryptionkey || fallbackPepper}${ip ?? ''}`).slice(0, 16);

module.exports = {
  sha256,
  generateConnectionKey,
  parseConnectionKey,
  hashConnectionKey,
  connectionKeyPrefix,
  connectionKeyMatches,
  isEncryptionConfigured,
  previousEncryptionSecret,
  encryptSecret,
  decryptSecret,
  openSecret,
  hashIp,
};
