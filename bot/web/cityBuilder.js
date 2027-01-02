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
const HOUR = 60 * MINUTE;
const REMEMBER_FOR = 5 * MINUTE;
// How soon to ask again while there's no release to give at all
const RETRY_AFTER = MINUTE;
// How long the last good answer is given while GitHub doesn't have one. After that, the plugin asks GitHub itself.
const KEEP_FOR = 24 * HOUR;

// Remembers that GitHub was asked, until it can be asked again
const remembered = createCache(1);
// The last good answer: { release, etag, until }, which is when it's too old to be given any more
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

// Whether it's a plugin file, and GitHub has all of it: one that's still on its way there, or didn't make it, is listed too
const isPluginFile = ({ name, state = 'uploaded', size }) =>
  typeof name === 'string' && name.endsWith('.rbxmx') && state === 'uploaded' && Number.isSafeInteger(size) && size > 0;

function readAsset({ name, url, browser_download_url, size }) {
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
  const { tag_name, name, html_url, body, published_at, draft, prerelease, assets } = release ?? {};
  if (typeof tag_name !== 'string' || !VERSION.test(tag_name) || !Array.isArray(assets)) {
    throw new Error("it isn't a release with a version like v3.0.0");
  }
  if (draft || prerelease) throw new Error("it's a draft or a prerelease");
  const files = assets.filter((asset) => asset && isPluginFile(asset)).map(readAsset);
  // Nobody could update from it
  if (!files.length) throw new Error('it has no plugin file');
  return {
    tag_name,
    name: cut(name, MAX_TEXT),
    html_url: ownAddress(html_url, OWN_PAGES),
    body: cut(body, MAX_NOTES),
    published_at: cut(published_at, MAX_TEXT),
    assets: files,
  };
}

// How long GitHub wants to be left alone, in ms, which it says when it's had too many requests: an hour at the most
function waitAskedFor({ status, headers }) {
  if (status !== 403 && status !== 429) return 0;
  const retryAfter = Number(headers.get('retry-after')) * 1000;
  const reset = headers.get('x-ratelimit-remaining') === '0' ? Number(headers.get('x-ratelimit-reset')) * 1000 - Date.now() : 0;
  return Math.min(Math.max(retryAfter || 0, reset || 0), HOUR);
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
  // The release was taken back, or the repository is gone, so the last one isn't given any more either
  if (res.status === 404) last = null;
  if (!res.ok) throw Object.assign(new Error(`GitHub responded with ${res.status}`), { wait: waitAskedFor(res) });
  return { release: readRelease(await res.json()), etag: res.headers.get('etag') };
}

// The release to give people, if there is one
const current = () => (last?.until > Date.now() ? last.release : null);

// Asks GitHub, and returns how long it isn't asked again for
async function load() {
  let wait = 0;
  try {
    last = { ...(await askGitHub()), until: Date.now() + KEEP_FOR };
  } catch (err) {
    console.error(`The latest release of City Builder couldn't be read: ${err.message}`);
    wait = err.wait ?? 0;
  }
  return Math.max(wait, current() ? REMEMBER_FOR : RETRY_AFTER);
}

// GET /api/city-builder/release: the latest release of City Builder (until version 3: Road Builder), as GitHub's API has it, for
// the plugin's update checker (Updates in the plugin's repo). It asks here instead of on GitHub, so it doesn't matter what its
// repository is called. However many ask, GitHub is asked at most once every 5 minutes, and who asks meanwhile waits for that.
async function sendRelease(req, res) {
  await remembered.remember('asked', (wait) => wait, load);
  const release = current();
  if (!release) {
    res.set('Cache-Control', 'no-store');
    return res.status(503).json({ error: "The latest release of City Builder can't be read right now. Please try again later." });
  }
  res.set('Cache-Control', 'public, max-age=300').json(release);
}

module.exports = sendRelease;
