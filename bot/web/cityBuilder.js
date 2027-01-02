const { createCache } = require('./srx/access');

// The latest release of the City Builder plugin. Its repository goes by its number, which stays the same when it's renamed.
const LATEST_RELEASE = 'https://api.github.com/repositories/1473676666/releases/latest';
// Where a release's page and files have to be: in a repository of SR Studios, whatever it's called
const OWN_PAGES = 'https://github.com/ScripterRickster/';
const OWN_FILES = 'https://api.github.com/repos/ScripterRickster/';
const VERSION = /^v\d{1,5}\.\d{1,5}\.\d{1,5}$/;
const MAX_TEXT = 500;
const MAX_NOTES = 20_000;
const TIMEOUT = 8 * 1000;
const MINUTE = 60 * 1000;
const REMEMBER_FOR = 5 * MINUTE;
// How soon to ask again while there's no release to give at all
const RETRY_AFTER = MINUTE;

const remembered = createCache(1);
// The last good answer ({ release, etag }), for while GitHub doesn't have one
let last = null;
// Optional: GitHub takes more requests with a token. One that can't be sent (with a line break in it, say) isn't used, as the
// error about it would have the token in its message, which is logged.
let token = process.env.githubtoken?.trim().match(/^[\x21-\x7e]+$/)?.[0];

// The first `max` characters, without half an emoji at the end
const cut = (value, max) => (typeof value === 'string' ? value.slice(0, max).replace(/[\uD800-\uDBFF]$/, '') : '');

// An address that has to be under `place`. Throws if it's anywhere else.
function ownAddress(value, place) {
  const { href } = new URL(value);
  if (!href.startsWith(place) || href.length > MAX_TEXT) throw new Error("an address in it isn't one of SR Studios on GitHub");
  return href;
}

function readAsset({ name, url, browser_download_url, size }) {
  if (!Number.isSafeInteger(size)) throw new Error('a file in it has no size');
  return {
    name: cut(name, MAX_TEXT),
    url: ownAddress(url, OWN_FILES),
    browser_download_url: ownAddress(browser_download_url, OWN_PAGES),
    size,
  };
}

// What the plugin needs of a release, with the names GitHub has for it. Throws if something about it isn't right, so nothing of
// it is passed on.
function readRelease(release) {
  const { tag_name, name, html_url, body, published_at, assets } = release ?? {};
  if (typeof tag_name !== 'string' || !VERSION.test(tag_name) || !Array.isArray(assets)) {
    throw new Error("it isn't a release with a version like v3.0.0");
  }
  return {
    tag_name,
    name: cut(name, MAX_TEXT),
    html_url: ownAddress(html_url, OWN_PAGES),
    body: cut(body, MAX_NOTES),
    published_at: cut(published_at, MAX_TEXT),
    assets: assets.filter((asset) => typeof asset?.name === 'string' && asset.name.endsWith('.rbxmx')).map(readAsset),
  };
}

// The latest release and its ETag, which is for asking GitHub later on whether it's still the same one: then it answers with a 304
// and nothing else. Throws if GitHub has no good answer.
async function askGitHub() {
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'sr-studios-website' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (last?.etag) headers['If-None-Match'] = last.etag;
  const res = await fetch(LATEST_RELEASE, { headers, signal: AbortSignal.timeout(TIMEOUT) });
  if (res.status === 304 && last) return last;
  if (res.status === 401 && token) {
    token = null;
    throw new Error("GitHub doesn't accept githubtoken, so it's asked without it from now on");
  }
  if (!res.ok) throw new Error(`GitHub responded with ${res.status}`);
  return { release: readRelease(await res.json()), etag: res.headers.get('etag') };
}

async function load() {
  try {
    last = await askGitHub();
  } catch (err) {
    console.error(`The latest release of City Builder couldn't be read: ${err.message}`);
  }
  return { release: last?.release, ttl: last ? REMEMBER_FOR : RETRY_AFTER };
}

// GET /api/city-builder/release: the latest release of City Builder (until version 3: Road Builder), as GitHub's API has it, for
// the plugin's update checker (Updates in the plugin's repo). It asks here instead of on GitHub, so it doesn't matter what its
// repository is called. However many ask, GitHub is asked at most once every 5 minutes, and who asks meanwhile waits for that.
async function sendRelease(req, res) {
  const { release } = await remembered.remember('release', ({ ttl }) => ttl, load);
  if (!release) {
    res.set('Cache-Control', 'no-store');
    return res.status(503).json({ error: "The latest release of City Builder can't be read right now. Please try again in a minute." });
  }
  res.set('Cache-Control', 'public, max-age=300').json(release);
}

module.exports = sendRelease;
