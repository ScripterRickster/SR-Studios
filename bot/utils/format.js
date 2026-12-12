module.exports = {
  // "YYYY/MM/DD | HH:mm GMT" (same format the old moment-timezone version produced)
  formatTimestamp: (date = new Date()) => {
    const iso = date.toISOString();
    return `${iso.slice(0, 10).replaceAll('-', '/')} | ${iso.slice(11, 16)} GMT`;
  },
  truncate: (text, max) => (text.length > max ? `${text.slice(0, max - 1)}…` : text),
  pluralize: (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`,
  escapeHtml: (text) =>
    String(text).replace(
      /[&<>"']/g,
      (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
    ),
};