const mongoose = require('mongoose');

const productSchema = new mongoose.Schema(
  {
    id: String,
    name: String,
    tagline: String,
    note: String,
    // A web address, a picture on the website, or an uploaded image saved as a data: URL
    icon: String,
    accent: String,
    // Takes up a whole row
    featured: Boolean,
    badges: [{ _id: false, label: String, color: String }],
    // The buttons at the bottom of the card
    links: [{ _id: false, label: String, url: String }],
  },
  { _id: false }
);

const groupSchema = new mongoose.Schema(
  {
    id: String,
    name: String,
    // Expanded when the page loads
    open: Boolean,
    // Three smaller cards to a row
    compact: Boolean,
    // Faded cards, like for discontinued products
    dimmed: Boolean,
    products: [productSchema],
  },
  { _id: false }
);

// The product groups and cards on the home page, which the owner edits on the website. There's only one of these.
module.exports = mongoose.model(
  'siteproducts',
  new mongoose.Schema({
    _id: String,
    // Goes up with every save, so saves made from an out-of-date copy can be refused
    version: Number,
    // One-time changes that have already been made to them (see renameRoadBuilder in web/products.js)
    migrations: [String],
    groups: [groupSchema],
    updatedAt: Date,
  })
);
