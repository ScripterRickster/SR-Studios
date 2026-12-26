const { archive } = require('../db');
const SrxLog = require('./SrxLog');

const RETENTION_SECONDS = 30 * 24 * 60 * 60;

// Log entries an experience's owner imported from a backup, with the same fields as SrxLog and when they were imported.
// They're kept apart from the ones games send, so they can't pass for those, and because those are deleted 30 days after
// they happened, which for most of these has already gone by.
const importedLogSchema = SrxLog.schema.clone();
importedLogSchema.clearIndexes();
importedLogSchema.add({ importedAt: { type: Date, required: true } });
importedLogSchema.index({ universeId: 1, id: 1 }, { unique: true });
importedLogSchema.index({ universeId: 1, at: -1, _id: -1 });
importedLogSchema.index({ universeId: 1, category: 1, at: -1, _id: -1 });
importedLogSchema.index({ importedAt: 1 }, { expireAfterSeconds: RETENTION_SECONDS });

// Kept with the long-term history (see bot/db.js)
module.exports = archive.model('srximportedlogs', importedLogSchema);
