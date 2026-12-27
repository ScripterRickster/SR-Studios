const { createCache } = require('./access');

// Where the releases of SRX are listed, asked in this order. The first one is kept up to date by a workflow in the SRX repo.
const SOURCES = [
  'https://cdn.jsdelivr.net/gh/ScripterRickster/SRX_Admin_System@release-list/releases.json',
  'https://api.github.com/repos/ScripterRickster/SRX_Admin_System/releases?per_page=10',
];
const TIMEOUT = 10 * 1000;
const MINUTE = 60 * 1000;
const REMEMBER_FOR = 15 * MINUTE;
const RETRY_AFTER = MINUTE;

const remembered = createCache(1);
// The last list there was, for while none of the sources has it
let last = null;

async function readList(url) {
  const { hostname } = new URL(url);
  const res = await fetch(url, { headers: { Accept: 'application/json', 'User-Agent': 'sr-studios-website' }, signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new Error(`${hostname} responded with ${res.status}`);
  const list = await res.json();
  const releases = (Array.isArray(list) ? list : [])
    .filter((item) => typeof item?.tag_name === 'string' && !item.draft)
    .map(({ tag_name, name, html_url, published_at, prerelease }) => ({ tag_name, name, html_url, published_at, prerelease }));
  if (!releases.length) throw new Error(`${hostname} has no releases`);
  return releases;
}

async function load() {
  const problems = [];
  for (const url of SOURCES) {
    try {
      last = await readList(url);
      return { releases: last, ttl: REMEMBER_FOR };
    } catch (err) {
      problems.push(err.message);
    }
  }
  console.error(`The list of SRX releases couldn't be read: ${problems.join(', ')}`);
  return { releases: last, ttl: RETRY_AFTER };
}

// GET /api/srx/releases: the releases of SRX, as GitHub's API has them, for the update checker in games (UpdateUtilities in the
// SRX repo). Games ask here when they can't reach jsDelivr. GitHub itself turns nearly all of them away: without an account,
// it only takes 60 requests an hour from an address, and Roblox's servers share theirs with thousands of games.
async function sendReleases(req, res) {
  const { releases } = await remembered.remember('releases', ({ ttl }) => ttl, load);
  if (!releases) return res.status(503).json({ error: 'unavailable', message: "The list of SRX releases can't be read right now." });
  res.set('Cache-Control', 'public, max-age=900').json(releases);
}

module.exports = sendReleases;
