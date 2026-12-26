const mongoose = require('mongoose');
const { archive } = require('../db');

const RETENTION_DAYS = 400;

// A day (in UTC) of a connected experience's insights, added up by hour ("h0" to "h23") from what its game servers send
// (see web/srx/insights.js). An hour only has the parts that aren't 0:
// - players, servers: minutes played in it, and minutes its servers ran
// - peak: the most players at once
// - open, covered: minutes played in public servers by players who aren't staff, and how many of those with staff in
//   the same server
// - staff, commands: minutes each staff member was in a server and how many commands they ran, by "u<user ID>". Only in
//   every third hour (0, 3, 6, ...), each for the 3 hours from then on.
// - requests, handled, fast, waited: requests for help, the ones staff took, how many of those within 5 minutes, and how
//   many seconds players waited for them altogether
// - tickets: help tickets (reports)
// - security, spam: how often the anti-exploit caught someone, by check, and how often spam of SRX's remotes was reported
const insightSchema = new mongoose.Schema({
  universeId: { type: Number, required: true },
  day: { type: Date, required: true },
  hours: mongoose.Schema.Types.Mixed,
});
insightSchema.index({ universeId: 1, day: 1 }, { unique: true });
// A bit over a year, so the last 12 months are always there
insightSchema.index({ day: 1 }, { expireAfterSeconds: RETENTION_DAYS * 24 * 60 * 60 });

// Kept with the long-term history (see bot/db.js)
const SrxInsight = archive.model('srxinsights', insightSchema);
SrxInsight.RETENTION_DAYS = RETENTION_DAYS;

module.exports = SrxInsight;
