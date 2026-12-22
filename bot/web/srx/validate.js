// Input checks shared by the SRX game API and panel API. Everything sent to them goes through these.

const ID = /^\d{1,20}$/;
const USERNAME = /^[A-Za-z0-9_]{3,20}$/;
const COLOUR = /^#[0-9a-f]{6}$/i;
const INFRACTION_ID = /^[A-Za-z0-9{}_-]{1,64}$/;
const LOG_ID = /^[A-Za-z0-9_-]{8,64}$/;
// A game server's job ID ("studio" when it runs in Roblox Studio)
const JOB_ID = /^[\x21-\x7e]{1,64}$/;
const ASSET_ID = /^(?:rbxassetid:\/\/)?(\d{1,20})$/;
// Control characters. Longer text keeps its line breaks and tabs.
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;
const CONTROL_ALL = /[\u0000-\u001f\u007f-\u009f]/g;

// Sent back to the browser as { error: code, message }
class RequestError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const badRequest = (message) => new RequestError(400, 'bad_request', message);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const list = (value, max) => (Array.isArray(value) ? value.slice(0, max) : []);
const bool = (value) => value === true;

// A Roblox ID (user, universe, place, group, role, ...) sent as a number or a string of digits, or null
function parseId(value) {
  const text = typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value;
  if (typeof text !== 'string' || !ID.test(text)) return null;
  const id = Number(text);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

// A whole number between min and max, sent as a number or a string, or null
function parseInteger(value, min, max) {
  const number = typeof value === 'string' && /^-?\d{1,15}$/.test(value.trim()) ? Number(value) : value;
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : null;
}

// Text without control characters, cut down to `max` characters. For things games report.
function clip(value, max, { multiline = false } = {}) {
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = String(value)
    .replace(multiline ? CONTROL : CONTROL_ALL, '')
    .trim();
  return text.length > max ? text.slice(0, max) : text;
}

// Text typed on the website, without control characters. Throws if it's longer than `max`, or missing when required.
function cleanText(value, max, what, { required = false, multiline = false } = {}) {
  if (value != null && typeof value !== 'string') throw badRequest(`${what} must be text.`);
  const text = (value ?? '').replace(multiline ? CONTROL : CONTROL_ALL, '').trim();
  if (required && !text) throw badRequest(`${what} is missing.`);
  if (text.length > max) throw badRequest(`${what} is too long. It can be up to ${max} characters.`);
  return text;
}

// A flat object a game sent (like the details of a log entry): up to `maxKeys` of its keys whose values are text (cut to
// `maxText` characters), numbers or true/false, anything else left out. Keys are cut to 32 characters, with dots and a
// leading $ turned into _, as the database would take them for paths and operators. Null when nothing is left.
function flatObject(value, maxKeys, maxText) {
  if (!isObject(value)) return null;
  const fields = [];
  for (const [name, item] of Object.entries(value)) {
    if (fields.length >= maxKeys) break;
    const key = clip(name, 32).replace(/\./g, '_').replace(/^\$/, '_');
    if (!key) continue;
    if (typeof item === 'string') fields.push([key, clip(item, maxText, { multiline: true })]);
    else if (typeof item === 'boolean' || Number.isFinite(item)) fields.push([key, item]);
  }
  return fields.length ? Object.fromEntries(fields) : null;
}

const isUsername = (value) => typeof value === 'string' && USERNAME.test(value);
const isInfractionId = (value) => typeof value === 'string' && INFRACTION_ID.test(value);
const isLogId = (value) => typeof value === 'string' && LOG_ID.test(value);
const isJobId = (value) => typeof value === 'string' && JOB_ID.test(value);
const colour = (value) => (typeof value === 'string' && COLOUR.test(value) ? value.toLowerCase() : null);

// Text to search for as it is, in a database regular expression
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A Roblox asset ID as a string of digits, or '' for none
function assetId(value) {
  const match = typeof value === 'number' || typeof value === 'string' ? ASSET_ID.exec(String(value).trim()) : null;
  return match && parseId(match[1]) ? match[1] : '';
}

// Between 0 and 1
function fraction(value, fallback = 0) {
  const number = typeof value === 'string' ? Number(value) : value;
  return typeof number === 'number' && Number.isFinite(number) ? Math.min(1, Math.max(0, number)) : fallback;
}

// The in-game panel version, as one of the two looks the website has
const uiVersion = (value) => (value === 'v1' || value === 'v2' ? 'v2' : value === 'v3' ? 'v3' : null);

module.exports = {
  RequestError,
  badRequest,
  isObject,
  list,
  bool,
  parseId,
  parseInteger,
  clip,
  cleanText,
  flatObject,
  isUsername,
  isInfractionId,
  isLogId,
  isJobId,
  colour,
  escapeRegExp,
  assetId,
  fraction,
  uiVersion,
};
