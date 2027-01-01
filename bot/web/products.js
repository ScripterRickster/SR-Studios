const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { isDown } = require('../db');
const SiteProducts = require('../models/SiteProducts');
const { BADGE_COLORS, renderProductGroups } = require('../../website/products');
const { requireOwner } = require('./auth');

const HOME_PAGE = path.join(__dirname, '..', '..', 'website', 'index.html');
// Where the product groups go in index.html
const MARKER = '<!--products-->';
const DOCUMENT_ID = 'home';
const LOAD_TIMEOUT = 5000;
// How long pages stop waiting for the database after it's taken too long once
const RETRY_WAIT = 60_000;
const LIMITS = { groups: 12, productsPerGroup: 60, products: 150, badges: 5, links: 12 };
// Characters of saved JSON, well under MongoDB's 16 MB limit for a document
const MAX_SIZE = 4_000_000;
// Characters of an uploaded icon's data: URL. The editor shrinks icons to about 10 KB.
const MAX_ICON_SIZE = 200_000;
const ID = /^[a-z0-9-]{1,40}$/;
const ACCENT = /^#[0-9a-f]{6}$/i;
const ICON_DATA = /^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+=*$/i;
const SITE = 'http://site.invalid';

// Thrown for products that can't be saved, with a message for the owner saying why
class ProductError extends Error {}

const list = (value) => (Array.isArray(value) ? value : []);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function cleanText(value, max, what, { required = false } = {}) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (required && !text) throw new ProductError(`${what} is missing.`);
  if (text.length > max) throw new ProductError(`${what} is too long. It can be up to ${max} characters.`);
  return text;
}

// A web address, or a page or file on this website starting with /
function cleanUrl(value, what) {
  const text = cleanText(value, 2000, what, { required: true });
  let url = null;
  try {
    url = new URL(text, SITE);
  } catch {
    // not a URL at all
  }
  if (url?.origin === SITE && text.startsWith('/')) {
    // "/.//example.com" comes out as "//example.com", which browsers read as another website
    if (!url.pathname.startsWith('//')) return `${url.pathname}${url.search}${url.hash}`;
  } else if (url && url.origin !== SITE && ['https:', 'http:'].includes(url.protocol)) {
    return url.href;
  }
  throw new ProductError(`${what} must be a web address starting with https://, or a page on this website starting with /.`);
}

function cleanIcon(value, what) {
  if (value == null || value === '') return '';
  if (typeof value === 'string' && value.startsWith('data:')) {
    if (value.length > MAX_ICON_SIZE) throw new ProductError(`${what} is too big. Upload an image under 150 KB.`);
    if (!ICON_DATA.test(value)) throw new ProductError(`${what} must be a PNG, JPEG, WebP or GIF image.`);
    return value;
  }
  return cleanUrl(value, what);
}

// Keeps an item's ID if it's valid and not taken, otherwise gives it a new one
function uniqueId(value, taken) {
  let id = typeof value === 'string' && ID.test(value) ? value : '';
  while (!id || taken.has(id)) id = crypto.randomBytes(4).toString('hex');
  taken.add(id);
  return id;
}

function cleanProduct(product, where, taken) {
  if (!isObject(product)) throw new ProductError(`${where} is invalid.`);
  const name = cleanText(product.name, 100, `The name of ${where}`, { required: true });
  const badges = list(product.badges);
  const links = list(product.links);
  if (badges.length > LIMITS.badges) {
    throw new ProductError(`“${name}” has too many badges. It can have up to ${LIMITS.badges}.`);
  }
  if (links.length > LIMITS.links) {
    throw new ProductError(`“${name}” has too many buttons. It can have up to ${LIMITS.links}.`);
  }

  return {
    id: uniqueId(product.id, taken),
    name,
    tagline: cleanText(product.tagline, 300, `The description of “${name}”`),
    note: cleanText(product.note, 600, `The extra details of “${name}”`),
    icon: cleanIcon(product.icon, `The icon of “${name}”`),
    accent: ACCENT.test(product.accent) ? product.accent.toLowerCase() : '#2b7bff',
    featured: product.featured === true,
    badges: badges.map((badge, index) => ({
      label: cleanText(badge?.label, 30, `The text of badge ${index + 1} on “${name}”`, { required: true }),
      color: BADGE_COLORS.includes(badge?.color) ? badge.color : BADGE_COLORS[0],
    })),
    links: links.map((link, index) => ({
      label: cleanText(link?.label, 60, `The text of button ${index + 1} on “${name}”`, { required: true }),
      url: cleanUrl(link?.url, `The link of button ${index + 1} on “${name}”`),
    })),
  };
}

// Checks product groups sent by the editor and returns them tidied up, or throws a ProductError saying what's wrong
function cleanGroups(groups) {
  if (!Array.isArray(groups)) throw new ProductError('The product groups are missing.');
  if (groups.length > LIMITS.groups) {
    throw new ProductError(`There are too many groups. There can be up to ${LIMITS.groups}.`);
  }
  const taken = new Set();
  let total = 0;
  const clean = groups.map((group, groupIndex) => {
    if (!isObject(group)) throw new ProductError(`Group ${groupIndex + 1} is invalid.`);
    const name = cleanText(group.name, 60, `The name of group ${groupIndex + 1}`, { required: true });
    const products = list(group.products);
    if (products.length > LIMITS.productsPerGroup) {
      throw new ProductError(`“${name}” has too many products. A group can have up to ${LIMITS.productsPerGroup}.`);
    }
    total += products.length;
    if (total > LIMITS.products) {
      throw new ProductError(`There are too many products. There can be up to ${LIMITS.products} in total.`);
    }
    return {
      id: uniqueId(group.id, taken),
      name,
      open: group.open === true,
      compact: group.compact === true,
      dimmed: group.dimmed === true,
      products: products.map((product, index) => cleanProduct(product, `product ${index + 1} in “${name}”`, taken)),
    };
  });
  if (JSON.stringify(clean).length > MAX_SIZE) {
    throw new ProductError('The products are too big to save. Try using smaller icons.');
  }
  return clean;
}

const DEFAULTS = cleanGroups(require('./defaultProducts'));

// What the card of SR City Builder said by default while it was called SR Road Builder, before its version 3
const ROAD_BUILDER = {
  id: 'sr-road-builder',
  name: 'SR Road Builder',
  tagline: 'A Roblox Studio plugin that auto-generates roads and related infrastructure with ease.',
  note: 'Builds roads, intersections, highway ramps and roundabouts from points you place. Join the Discord to follow its progress.',
  icon: '/images/products/road-builder.webp',
};

// The saved products ({ version, groups }), kept in memory once they've loaded
let current = null;
let loading = null;
// When pages last gave up waiting for the database. They don't wait again for a while, so they stay quick while it's
// down, and loading carries on being retried in the background.
let gaveUpAt = 0;

// Puts SR City Builder's name, text and icon on the saved card of SR Road Builder. Each one is only replaced where it's
// still the old default, so whatever the owner wrote stays, and it's only ever done once, so the owner can change them
// back too. The version goes up like with every save, so an editor that was already open can't save the old ones again.
async function renameRoadBuilder() {
  const { id, ...before } = ROAD_BUILDER;
  const now = DEFAULTS.flatMap((group) => group.products).find((product) => product.id === id);
  const fields = Object.keys(before);
  const { modifiedCount } = await SiteProducts.updateOne(
    { _id: DOCUMENT_ID, migrations: { $ne: 'city-builder' } },
    {
      $set: {
        updatedAt: new Date(),
        ...Object.fromEntries(fields.map((field) => [`groups.$[].products.$[${field}].${field}`, now[field]])),
      },
      $push: { migrations: 'city-builder' },
      $inc: { version: 1 },
    },
    // One for each field, like { 'name.id': 'sr-road-builder', 'name.name': 'SR Road Builder' }
    { arrayFilters: fields.map((field) => ({ [`${field}.id`]: id, [`${field}.${field}`]: before[field] })) }
  );
  if (modifiedCount) console.log("Website products updated for SR City Builder's new name");
}

async function findSavedProducts() {
  try {
    await renameRoadBuilder();
  } catch (err) {
    // Loading is tried again later if the database is down. Anything else doesn't keep the saved products off the page.
    if (isDown(err)) throw err;
    console.error("Renaming SR Road Builder in the website's products failed:", err);
  }
  return SiteProducts.findById(DOCUMENT_ID).lean();
}

// Starts loading the saved products from the database, unless that's already happening. Never rejects.
function loadProducts() {
  loading ??= findSavedProducts()
    .then((saved) => {
      current = saved ? { version: saved.version ?? 0, groups: saved.groups } : { version: 0, groups: DEFAULTS };
    })
    .catch((err) => console.error("Couldn't load the website's products:", err))
    .finally(() => {
      loading = null;
    });
  return loading;
}

// The saved products, waiting a few seconds for them to load if need be. Null if they can't be loaded right now.
async function loadedProducts() {
  if (current) return current;
  const load = loadProducts();
  if (Date.now() - gaveUpAt > RETRY_WAIT) {
    await Promise.race([load, new Promise((resolve) => setTimeout(resolve, LOAD_TIMEOUT))]);
    if (!current) gaveUpAt = Date.now();
  }
  return current;
}

let template = null;

// Sends index.html with the product groups filled in, so they're on the page without waiting for any scripts. The
// defaults stand in if the database can't be reached in time.
async function sendHomePage(req, res) {
  template ??= fs.readFileSync(HOME_PAGE, 'utf8');
  const { groups } = (await loadedProducts()) ?? { groups: DEFAULTS };
  const indentation = template.match(/^([ \t]*)<!--products-->/m)?.[1] ?? '';
  const products = renderProductGroups(groups).replace(/\n(?=.)/g, `\n${indentation}`);
  res.set('Cache-Control', 'no-cache').type('html').send(template.replace(MARKER, () => products));
}

// GET /api/products for the editor, and PUT /api/products to save the owner's changes
function createProductsRouter() {
  const router = express.Router();

  // Never the defaults: the editor would take them for what's saved, and throw away a draft made from the real ones
  router.get('/', async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const products = await loadedProducts();
    if (!products) return res.status(503).json({ error: "The products couldn't be loaded. Please try again in a moment." });
    res.json(products);
  });

  router.put('/', requireOwner, express.json({ limit: '6mb' }), async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const { version, groups } = req.body ?? {};
    if (!Number.isInteger(version) || version < 0) {
      return res.status(400).json({ error: "The changes didn't say which version of the products they were made to." });
    }
    let clean;
    try {
      clean = cleanGroups(groups);
    } catch (err) {
      if (err instanceof ProductError) return res.status(400).json({ error: err.message });
      throw err;
    }

    try {
      const saved = await SiteProducts.findOneAndUpdate(
        // Only saves over the version that was edited. A product list that's never been saved has no version yet.
        { _id: DOCUMENT_ID, version: version || { $in: [0, null] } },
        { $set: { groups: clean, updatedAt: new Date() }, $inc: { version: 1 } },
        { upsert: true, new: true, lean: true }
      );
      current = { version: saved.version, groups: saved.groups };
      console.log(`Website products saved by ${res.locals.owner.username} (version ${saved.version})`);
      res.json(current);
    } catch (err) {
      // Another version is saved, so the upsert tried to add a second copy
      if (err.code === 11000) {
        return res.status(409).json({
          error: 'The products have been changed somewhere else since you started editing. Reload them to get the latest version.',
        });
      }
      console.error('Saving the website products failed:', err);
      res.status(500).json({ error: "The products couldn't be saved. Please try again." });
    }
  });

  // Changes that are too big, or aren't JSON
  router.use((err, req, res, next) => {
    if (!err.status || err.status >= 500) return next(err);
    res.status(err.status).json({
      error: err.status === 413 ? 'The changes are too big to save. Try using smaller icons.' : "The changes couldn't be read.",
    });
  });

  return router;
}

module.exports = { createProductsRouter, sendHomePage, loadProducts };
