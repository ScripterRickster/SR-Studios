// Draws the product groups and cards on the home page from their saved data. The web server uses it to fill in
// index.html, and the owner's product editor (editor.js) uses it to show changes as they're made.
(function (exports) {
  'use strict';

  const BADGE_COLORS = ['blue', 'peach', 'green', 'grey'];
  const DEFAULT_ACCENT = '#2b7bff';

  const escapeHtml = (text) =>
    String(text).replace(
      /[&<>"']/g,
      (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]
    );

  const indent = (html, spaces) => html.replace(/^(?=.)/gm, spaces);

  // Web addresses and pages on this website. Anything else is left out, so a bad link can't run scripts. Icons can
  // also be uploaded images, which are saved as data: URLs.
  function safeUrl(url, { image = false } = {}) {
    if (typeof url !== 'string' || /[\s\\\u0000-\u001f]/.test(url)) return '';
    if (/^https?:\/\//i.test(url) || /^\/(?!\/)/.test(url)) return url;
    if (image && /^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(url)) return url;
    return '';
  }

  function renderLink({ label, url }) {
    const href = safeUrl(url);
    if (!href) return '';
    const newTab = href.startsWith('/') ? '' : ' target="_blank" rel="noopener"';
    return `<a href="${escapeHtml(href)}"${newTab}>${escapeHtml(label)}</a>`;
  }

  function renderProduct(product, group) {
    const classes = ['card', 'product'];
    if (product.featured) classes.push('product-featured');
    if (group.dimmed) classes.push('product-dimmed');
    const accent = /^#[0-9a-f]{6}$/i.test(product.accent) ? product.accent : DEFAULT_ACCENT;
    const icon = safeUrl(product.icon, { image: true });
    const badges = (product.badges || []).map(({ label, color }) => {
      const style = BADGE_COLORS.includes(color) ? color : BADGE_COLORS[0];
      return `<span class="badge badge-${style}">${escapeHtml(label)}</span>`;
    });
    const links = (product.links || []).map(renderLink).filter(Boolean);

    const lines = [
      `<article class="${classes.join(' ')}" style="--accent: ${accent}" data-product="${escapeHtml(product.id)}">`,
      '  <div class="product-header">',
    ];
    if (icon) lines.push(`    <img class="product-icon" src="${escapeHtml(icon)}" alt="" width="56" height="56">`);
    lines.push(`    <h3>${escapeHtml(product.name)}</h3>`, ...badges.map((badge) => `    ${badge}`), '  </div>');
    if (product.tagline) lines.push(`  <p class="product-tagline">${escapeHtml(product.tagline)}</p>`);
    if (product.note) lines.push(`  <p class="product-note">${escapeHtml(product.note)}</p>`);
    if (links.length) lines.push('  <div class="product-links">', ...links.map((link) => `    ${link}`), '  </div>');
    lines.push('</article>');
    return lines.join('\n');
  }

  function renderGroup(group) {
    const products = group.products || [];
    const grid = group.compact ? 'products products-compact' : 'products';
    return [
      `<details class="product-group" data-group="${escapeHtml(group.id)}"${group.open ? ' open' : ''}>`,
      `  <summary>${escapeHtml(group.name)} <span class="product-count">${products.length}</span></summary>`,
      `  <div class="${grid}">`,
      products.map((product) => indent(renderProduct(product, group), '    ')).join('\n\n'),
      '  </div>',
      '</details>',
    ].join('\n');
  }

  // The groups that have products in them. The editor passes `showEmpty` to get the empty ones too.
  function renderProductGroups(groups, { showEmpty = false } = {}) {
    return (groups || [])
      .filter((group) => showEmpty || (group.products || []).length)
      .map(renderGroup)
      .join('\n\n');
  }

  exports.BADGE_COLORS = BADGE_COLORS;
  exports.renderProductGroups = renderProductGroups;
})(typeof module === 'object' && module.exports ? module.exports : (window.SRProducts = {}));
