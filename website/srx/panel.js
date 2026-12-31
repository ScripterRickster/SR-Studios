// The SRX Web Panel (/srx and /srx/admin). Logged out, it offers logging in with Roblox (or with Discord, using the
// Roblox account linked to it). Logged in, it lists the experiences you can moderate and opens a panel for each one, in
// the look of the in-game panel with your in-game theme behind it. Everything is built with DOM methods and textContent:
// nothing from the server is ever parsed as HTML.
(() => {
  const app = document.getElementById('srx-app');
  if (!app) return;

  const ROBLOX_IMAGE = /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\/[^\s"'()\\<>]+$/i;
  const COLOUR = /^#[0-9a-f]{6}$/i;
  const ID = /^\d{1,20}$/;
  const LOOKUP = /^(?:[A-Za-z0-9_]{3,20}|\d{1,20})$/;
  const SVG = 'http://www.w3.org/2000/svg';
  const TICKET_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  // How long what's typed can be, and how many answers a help ticket can have
  const LIMITS = { reason: 400, privateReason: 1000, message: 200, arg: 400, note: 500, answer: 500, answers: 10 };
  const INCIDENT_SOURCES = ['web', 'web-login', 'game-api', 'game-auth', 'game-remote'];
  const LIMITER_NAMES = [
    'srx-login',
    'srx-public',
    'srx-web-read',
    'srx-web-write',
    'srx-web-busy',
    'srx-web-heavy',
    'srx-web-insights',
    'srx-web-export',
    'srx-web-import',
    'srx-web-import-rows',
    'srx-web-import-rows-all',
    'srx-game-auth',
    'srx-game-heartbeat',
    'srx-game-poll',
    'srx-game-write',
    'srx-game-universe',
    'srx-game-bytes',
    'srx-game-busy',
    'srx-game-rows',
    'srx-game-rows-all',
    'srx-game-log-rows',
    'srx-game-log-rows-all',
    'srx-game-alerts',
    'srx-game-batch',
    'srx-game-stored',
    'game-remote',
  ];
  const DISCORD_LOGO =
    'M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03ZM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418Zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418Z';
  // The notice about the free hosting limits of the panel on the SR Studios website comes back this long after it's dismissed
  const HOSTED_NOTICE_KEY = 'srx-hosted-notice-dismissed-at';
  const HOSTED_NOTICE_FOR = 30 * 24 * 60 * 60 * 1000;
  const SELF_HOSTING_GUIDE = 'https://github.com/ScripterRickster/SR-Studios/blob/main/SRX-SELF-HOSTING.md';

  // ---------- building the page ----------

  function element(tag, attributes = {}, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
      if (value === false || value == null) continue;
      if (name === 'text') node.textContent = value;
      else if (name.startsWith('on') && typeof value === 'function') node.addEventListener(name.slice(2).toLowerCase(), value);
      else node.setAttribute(name, value === true ? '' : value);
    }
    node.append(...children.flat(Infinity).filter((child) => child != null && child !== false));
    return node;
  }

  // Icons on a 24x24 grid: path data, or [tag, attributes] for circles and rectangles
  const ICONS = {
    home: ['M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z'],
    ban: [['circle', { cx: 12, cy: 12, r: 9 }], 'm5.7 5.7 12.6 12.6'],
    search: [['circle', { cx: 11, cy: 11, r: 7 }], 'm20 20-4-4'],
    list: ['M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01'],
    settings: ['M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6'],
    alert: ['M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z', 'M12 9v4M12 17h.01'],
    back: ['M19 12H5M12 19l-7-7 7-7'],
    refresh: ['M21 12a9 9 0 1 1-2.6-6.4L21 8', 'M21 3v5h-5'],
    copy: [['rect', { x: 9, y: 9, width: 12, height: 12, rx: 2 }], 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'],
    server: [['rect', { x: 3, y: 3, width: 18, height: 7, rx: 2 }], ['rect', { x: 3, y: 14, width: 18, height: 7, rx: 2 }], 'M7 6.5h.01M7 17.5h.01'],
    users: ['M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2', ['circle', { cx: 9, cy: 7, r: 4 }], 'M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8'],
    shield: ['M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z'],
    clock: [['circle', { cx: 12, cy: 12, r: 9 }], 'M12 7v5l3 2'],
    logout: ['M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9'],
    external: ['M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6M15 3h6v6M10 14 21 3'],
    plus: ['M12 5v14M5 12h14'],
    megaphone: ['M3 10v4a1 1 0 0 0 1 1h3l6 4V5L7 9H4a1 1 0 0 0-1 1z', 'M17 8.5a5 5 0 0 1 0 7'],
    key: [['circle', { cx: 7.5, cy: 15.5, r: 4.5 }], 'm10.7 12.3 9.8-9.8M17 6l3 3M14.5 8.5l2 2'],
    cloud: ['M17.5 19H8a6 6 0 1 1 5.7-7.9A4.5 4.5 0 1 1 17.5 19z'],
    trash: ['M3 6h18M8 6V4h8v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6'],
    close: ['M18 6 6 18M6 6l12 12'],
    check: ['M20 6 9 17l-5-5'],
    logs: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z', 'M14 3v6h6', 'M8 13h8M8 17h5'],
    arrow: ['M5 12h14M13 6l6 6-6 6'],
    insights: ['M3 21h18M6 17v-5M11 17V7M16 17v-8M21 17V4'],
    data: [['ellipse', { cx: 12, cy: 5, rx: 8, ry: 3 }], 'M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3'],
    download: ['M12 3v12M7 10l5 5 5-5M5 21h14'],
    upload: ['M12 15V3M7 8l5-5 5 5M5 21h14'],
    filter: ['M21 4H3l7 8.3V18l4 2v-7.7z'],
    ticket: ['M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v1.5a2.5 2.5 0 0 0 0 5V16a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-1.5a2.5 2.5 0 0 0 0-5z', 'M14 6v2M14 11v2M14 16v2'],
    send: ['M21 3 10 14M21 3l-7 18-4-7-7-4z'],
  };

  function svg(attributes) {
    const node = document.createElementNS(SVG, 'svg');
    for (const [name, value] of Object.entries({ 'aria-hidden': 'true', focusable: 'false', ...attributes })) node.setAttribute(name, value);
    return node;
  }

  function icon(name, size = 18) {
    const node = svg({
      class: 'srx-icon',
      viewBox: '0 0 24 24',
      width: size,
      height: size,
      fill: 'none',
      stroke: 'currentColor',
      'stroke-width': 2,
      'stroke-linecap': 'round',
      'stroke-linejoin': 'round',
    });
    for (const shape of ICONS[name] ?? []) {
      const [tag, attributes] = typeof shape === 'string' ? ['path', { d: shape }] : shape;
      const part = document.createElementNS(SVG, tag);
      for (const [key, value] of Object.entries(attributes)) part.setAttribute(key, value);
      node.append(part);
    }
    return node;
  }

  // Roblox's tilted square, for the log-in button
  function robloxLogo() {
    const node = svg({ class: 'srx-icon', viewBox: '0 0 24 24', width: 20, height: 20 });
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('fill', 'currentColor');
    path.setAttribute('fill-rule', 'evenodd');
    path.setAttribute('d', 'M5.5 1.5 22.5 5.5 18.5 22.5 1.5 18.5ZM10.2 9.2 9.2 13.8 13.8 14.8 14.8 10.2Z');
    node.append(path);
    return node;
  }

  function discordLogo(size = 20) {
    const node = svg({ class: 'srx-icon', viewBox: '0 0 24 24', width: size, height: size });
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('fill', 'currentColor');
    path.setAttribute('d', DISCORD_LOGO);
    node.append(path);
    return node;
  }

  function avatar(url, name, className = 'srx-avatar') {
    const fallback = () => element('span', { class: `${className} srx-avatar-empty`, 'aria-hidden': 'true', text: (name || '?').slice(0, 1).toUpperCase() });
    if (typeof url !== 'string' || !ROBLOX_IMAGE.test(url)) return fallback();
    const image = element('img', { class: className, src: url, alt: '', loading: 'lazy', decoding: 'async' });
    image.addEventListener('error', () => image.replaceWith(fallback()), { once: true });
    return image;
  }

  function rankChip(name, colour) {
    const chip = element('span', { class: 'srx-rank' }, element('span', { class: 'srx-rank-dot', 'aria-hidden': 'true' }), name || 'No rank');
    if (COLOUR.test(colour ?? '')) chip.style.setProperty('--rank-colour', colour);
    return chip;
  }

  const badge = (text, kind = 'muted') => element('span', { class: `srx-badge srx-badge-${kind}`, text });

  function section(title, ...children) {
    return element('section', { class: 'srx-section' }, element('h2', { class: 'srx-section-title', text: title }), ...children);
  }

  const card = (...children) => element('div', { class: 'srx-card' }, ...children);
  const muted = (text) => element('p', { class: 'srx-muted', text });
  const alertBox = (text, kind = 'info') => element('p', { class: `srx-alert srx-alert-${kind}`, role: kind === 'error' ? 'alert' : null, text });
  // A notice with a heading of its own. `kind` is warning or success.
  const callout = (kind, iconName, title, ...children) =>
    element('div', { class: `srx-callout srx-callout-${kind}` }, icon(iconName, 20), element('div', { class: 'srx-callout-body' }, element('h3', { text: title }), ...children));

  function loading(text = 'Loading…') {
    return element('div', { class: 'srx-status', role: 'status' }, element('span', { class: 'srx-spinner', 'aria-hidden': 'true' }), element('span', { text }));
  }

  function button(label, { kind = '', iconName, small = false, type = 'button', onClick, ...attributes } = {}) {
    const classes = ['srx-button', kind && `srx-button-${kind}`, small && 'srx-button-small'].filter(Boolean).join(' ');
    return element('button', { type, class: classes, onClick, ...attributes }, iconName ? icon(iconName, small ? 16 : 18) : null, label);
  }

  function robloxProfile(userId, text) {
    return element(
      'a',
      { class: 'srx-external', href: `https://www.roblox.com/users/${encodeURIComponent(userId)}/profile`, target: '_blank', rel: 'noopener noreferrer' },
      text,
      icon('external', 14)
    );
  }

  // ---------- formatting ----------

  const numbers = new Intl.NumberFormat();
  const dates = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  const days = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });
  const clock = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
  const relativeTime = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  const UNITS = [
    ['year', 31_536_000],
    ['month', 2_592_000],
    ['week', 604_800],
    ['day', 86_400],
    ['hour', 3600],
    ['minute', 60],
  ];
  const plural = (count, word, words = `${word}s`) => `${numbers.format(count)} ${count === 1 ? word : words}`;
  const percent = (share) => `${numbers.format(Math.round(share * 100))}%`;

  function relative(date) {
    const seconds = Math.round((new Date(date).getTime() - Date.now()) / 1000);
    for (const [unit, size] of UNITS) {
      if (Math.abs(seconds) >= size) return relativeTime.format(Math.round(seconds / size), unit);
    }
    return Math.abs(seconds) < 10 ? 'just now' : relativeTime.format(seconds, 'second');
  }

  // "2m ago", for tight spaces
  function shortAgo(date) {
    const seconds = Math.max(0, Math.round((Date.now() - new Date(date).getTime()) / 1000));
    if (seconds < 10) return 'just now';
    const [unit, size] = [['d', 86_400], ['h', 3600], ['m', 60], ['s', 1]].find(([, length]) => seconds >= length);
    return `${Math.floor(seconds / size)}${unit} ago`;
  }

  // A date that shows how long ago it was, with the exact time on hover
  function when(date, { exact = false } = {}) {
    const value = date ? new Date(date) : null;
    if (!value || Number.isNaN(value.getTime())) return element('span', { text: '—' });
    return element('time', { datetime: value.toISOString(), title: dates.format(value), text: exact ? dates.format(value) : relative(value) });
  }

  function lengthText(seconds) {
    if (!seconds) return 'Permanent';
    if (seconds % 86_400 === 0) return plural(seconds / 86_400, 'day');
    if (seconds >= 3600) return plural(Math.round(seconds / 3600), 'hour');
    return plural(Math.max(1, Math.round(seconds / 60)), 'minute');
  }

  function uptimeText(seconds) {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    return hours ? `${hours}h ${minutes}m` : `${minutes}m`;
  }

  const megabytes = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
  const sizeText = (bytes) => (bytes < 1_000_000 ? `${numbers.format(Math.ceil(bytes / 1000))} KB` : `${megabytes.format(bytes / 1_000_000)} MB`);

  const shortJob = (jobId) => (jobId && jobId.length > 12 ? `${jobId.slice(0, 8)}…` : jobId || '—');

  // ---------- talking to the website ----------

  class ApiError extends Error {
    constructor(status, code, message, data = null) {
      super(message);
      this.status = status;
      this.code = code;
      // The rest of what the website answered
      this.data = data;
    }
  }

  // Sends a request, and throws an ApiError unless the website could do what it asks
  async function send(path, { method = 'GET', body } = {}) {
    let res;
    try {
      res = await fetch(`/api/srx${path}`, {
        method,
        cache: 'no-store',
        credentials: 'same-origin',
        headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new ApiError(0, 'network', "The SRX Web Panel couldn't be reached. Check your connection and try again.");
    }
    if (res.ok) return res;
    const data = await res.json().catch(() => null);
    if (res.status === 401 && data?.error === 'not_logged_in' && state.me?.user) {
      // The log-in ran out (or the website restarted). What to show now depends on who's logged in, which is asked again.
      state.me = { ...state.me, user: null, primary: null, discord: null };
      if (view) {
        view.scope.dispose();
        view.panel = null;
      }
      queueMicrotask(start);
    }
    throw new ApiError(res.status, data?.error ?? 'error', data?.message || `Something went wrong (error ${res.status}). Please try again.`, data);
  }

  const api = async (path, options) => (await (await send(path, options)).json().catch(() => null)) ?? {};

  // Downloads a file the website makes, telling `onProgress` how much of it has arrived. It's only saved once all of it
  // has. Returns its name and size.
  async function download(path, onProgress) {
    const res = await send(path);
    const chunks = [];
    let size = 0;
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done: complete, value } = await reader.read();
        if (complete) break;
        chunks.push(value);
        size += value.length;
        onProgress(size);
      }
    } catch {
      throw new ApiError(0, 'network', 'The download was cut off, so nothing was saved. Please try again.');
    }
    const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? 'srx-export';
    const url = URL.createObjectURL(new Blob(chunks, { type: res.headers.get('content-type') ?? '' }));
    element('a', { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return { name, size };
  }

  // The last download that was started: the website only makes one file for an experience at a time
  let lastDownload = Promise.resolve();

  // A button that downloads a file once the ones before it are done, with how much of it has arrived. `path` is asked for
  // when it's clicked.
  function downloadButton(label, path, options = {}) {
    const text = element('span', { text: label });
    const node = button(text, { iconName: 'download', ...options });
    node.addEventListener('click', async () => {
      node.disabled = true;
      text.textContent = 'Preparing…';
      const wanted = path();
      const next = lastDownload.then(() =>
        download(wanted, (size) => {
          text.textContent = `Downloading… ${sizeText(size)}`;
        })
      );
      lastDownload = next.catch(() => {});
      try {
        const file = await next;
        toast(`Saved ${file.name} (${sizeText(file.size)}).`);
      } catch (err) {
        toast(err.message, 'error');
      }
      text.textContent = label;
      node.disabled = false;
    });
    return node;
  }

  // ---------- messages ----------

  const toasts = element('div', { class: 'srx-toasts', 'aria-live': 'polite' });
  document.body.append(toasts);

  function toast(message, kind = 'success') {
    const close = element('button', { type: 'button', class: 'srx-toast-close', 'aria-label': 'Dismiss' }, icon('close', 16));
    const node = element('div', { class: `srx-toast srx-toast-${kind}`, role: kind === 'error' ? 'alert' : 'status' }, element('p', { text: message }), close);
    const remove = () => node.remove();
    close.addEventListener('click', remove);
    toasts.append(node);
    setTimeout(remove, kind === 'error' ? 9000 : 6000);
  }

  // Shows what the website said about an action: its warning if it gave one
  function done(message, response) {
    toast(message);
    if (response?.warning) toast(response.warning, 'warning');
  }

  // ---------- dialogs and forms ----------

  let fieldCount = 0;
  const nextId = (prefix) => `srx-${prefix}-${(fieldCount += 1)}`;

  // A labelled text box. `extra` adds attributes to the input, like min and max for numbers.
  function textField(name, label, { multiline = false, maxLength, required = false, placeholder, value = '', hint, type = 'text', extra = {} } = {}) {
    const id = nextId('field');
    const input = element(multiline ? 'textarea' : 'input', {
      id,
      name,
      class: 'srx-input',
      type: multiline ? null : type,
      rows: multiline ? 3 : null,
      maxlength: maxLength,
      required,
      placeholder,
      autocomplete: 'off',
      'aria-describedby': hint ? `${id}-hint` : null,
      ...extra,
    });
    input.value = value;
    const counter = maxLength ? element('span', { class: 'srx-counter', 'aria-hidden': 'true' }) : null;
    const count = () => {
      if (counter) counter.textContent = `${input.value.length}/${maxLength}`;
    };
    input.addEventListener('input', count);
    count();
    const set = (text) => {
      input.value = String(text ?? '').slice(0, maxLength);
      input.dispatchEvent(new Event('input'));
    };
    const node = element(
      'div',
      { class: 'srx-field' },
      element('label', { for: id, class: 'srx-label' }, element('span', { text: label }), counter),
      input,
      hint ? element('p', { id: `${id}-hint`, class: 'srx-hint', text: hint }) : null
    );
    return { name, node, input, value: () => input.value.trim(), set };
  }

  function checkField(name, label, { checked = false } = {}) {
    const id = nextId('check');
    const input = element('input', { id, name, type: 'checkbox', checked });
    return { name, node: element('div', { class: 'srx-check' }, input, element('label', { for: id, text: label })), input, value: () => input.checked };
  }

  // A ban's length in days, or permanent
  function durationField() {
    const daysField = textField('durationDays', 'Duration (days)', {
      type: 'number',
      placeholder: '7',
      extra: { min: 1, max: 36500, step: 1, inputmode: 'numeric' },
    });
    const permanent = checkField('permanent', 'Permanent', { checked: true });
    const sync = () => {
      daysField.input.disabled = permanent.input.checked;
      daysField.input.required = !permanent.input.checked;
    };
    permanent.input.addEventListener('change', sync);
    sync();
    return {
      name: 'durationDays',
      node: element('div', { class: 'srx-duration' }, daysField.node, permanent.node),
      value: () => (permanent.input.checked ? null : Number(daysField.input.value)),
      // A number of days, or null for permanent
      set: (length) => {
        permanent.input.checked = !length;
        daysField.set(length);
        sync();
      },
    };
  }

  const reasonField = (label = 'Reason', hint) =>
    textField('reason', label, { multiline: true, maxLength: LIMITS.reason, hint, placeholder: 'Shown to the player' });
  const privateField = () =>
    textField('privateReason', 'Private notes', { multiline: true, maxLength: LIMITS.privateReason, placeholder: 'Only staff can see these' });
  const values = (fields) => Object.fromEntries(fields.map((field) => [field.name, field.value()]));

  // Puts a list of the game's preset reasons for `command` (by its name, in any case) above the reason in `fields`. Picking
  // one fills in the reason, and the duration when there's a field for it. Both can still be changed.
  function withPresets(panel, command, fields) {
    const isFor = (preset) => preset.commands.some((name) => name.toLowerCase() === command.toLowerCase());
    const presets = (panel.data.experience.presetReasons ?? []).filter(isFor);
    const reason = fields.find(({ name }) => /^reason$/i.test(name));
    if (!presets.length || !reason) return fields;
    const duration = fields.find(({ name }) => /^duration(?:Days)?$/i.test(name));
    // Without a number of days, a ban is permanent. What that means for the game's own commands is up to them.
    const lengthOf = (preset) => (duration && (preset.days || command.toLowerCase() === 'ban') ? lengthText(preset.days * 86_400) : null);
    const id = nextId('preset');
    const options = presets.map((preset, index) => [index, [preset.name, lengthOf(preset)].filter(Boolean).join(' · ')]);
    const { input, node } = selectField(id, 'Preset reason', 'Choose one…', options);
    input.setAttribute('aria-describedby', `${id}-hint`);
    node.append(
      element('p', { id: `${id}-hint`, class: 'srx-hint', text: duration ? 'Fills in the reason and the duration. You can still change them.' : 'Fills in the reason. You can still change it.' })
    );
    input.addEventListener('change', () => {
      const preset = presets[input.value];
      if (!preset) return;
      reason.set(preset.reason);
      duration?.set(preset.days);
    });
    // Who types while it has the focus means the reason. The browser would pick whichever preset starts with that, so it goes
    // on in the reason instead. In the opened list, typing still looks for one.
    input.addEventListener('keydown', (event) => {
      const isText = event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey && !event.altKey;
      if (isText && !(CSS.supports('selector(:open)') && input.matches(':open'))) reason.input.focus();
    });
    return fields.map((field) => (field === reason ? { ...field, node: [node, field.node] } : field));
  }

  // What's typed and not sent yet, like a note or an answer. It's kept until it's sent or emptied, so it's still there after
  // looking someone up. The tab's storage has it as well, by who typed it and for which experience, for after logging in
  // again: everyone is logged out when the website restarts.
  const DRAFT = 'srx-draft:';
  const drafts = new Map();
  // The last field on the page for each of them
  const draftFields = new Map();

  function readDraft(key) {
    try {
      return drafts.get(key) ?? sessionStorage.getItem(key) ?? '';
    } catch {
      return '';
    }
  }

  function writeDraft(key, text) {
    if (text) drafts.set(key, text);
    else drafts.delete(key);
    try {
      if (text) sessionStorage.setItem(key, text);
      else sessionStorage.removeItem(key);
    } catch {
      // Storage is blocked or full, so it's only kept until the page is closed
    }
  }

  function forgetDrafts() {
    drafts.clear();
    try {
      for (const key of Object.keys(sessionStorage)) if (key.startsWith(DRAFT)) sessionStorage.removeItem(key);
    } catch {
      // Without storage, there's nothing else to forget
    }
  }

  // Only when someone logs out themselves, here or in the website's header: when the log-in runs out, drafts stay
  document.addEventListener('submit', ({ target }) => {
    if (/^(?:\/srx)?\/logout(?:\?|$)/.test(target.getAttribute('action') ?? '')) forgetDrafts();
  });

  // Keeps what's typed in `field` as a draft called `name`. Returns what to do when it's sent: `take` the draft first, so
  // it can't be sent again by someone who leaves and comes back before it's done, and `putBack` what was sent if it failed.
  function keepDraft(panel, name, field) {
    const key = `${DRAFT}${state.me.user.robloxId}:${panel.universeId}:${name}`;
    field.set(readDraft(key));
    draftFields.set(key, field);
    field.input.addEventListener('input', () => {
      // Not from before they left and came back
      if (draftFields.get(key) === field) writeDraft(key, field.input.value);
    });
    return {
      take: () => writeDraft(key, ''),
      putBack(text) {
        const latest = draftFields.get(key);
        if (!latest.value()) latest.set(text);
        writeDraft(key, latest.input.value);
      },
    };
  }

  // Buttons to pick one of `items` ({ id, label }) with. `onPick` gets its ID.
  function choiceGroup(label, items, current, onPick) {
    const labelId = nextId('choices');
    const choices = items.map((item) => {
      const choice = element('button', { type: 'button', class: 'srx-toggle', 'aria-pressed': String(item.id === current) }, item.label);
      choice.addEventListener('click', () => {
        if (choice.getAttribute('aria-pressed') === 'true') return;
        for (const other of choices) other.setAttribute('aria-pressed', String(other === choice));
        onPick(item.id);
      });
      return choice;
    });
    return [
      element('span', { id: labelId, class: 'srx-visually-hidden', text: label }),
      element('div', { class: 'srx-toggles', role: 'group', 'aria-labelledby': labelId }, choices),
    ];
  }

  // A list of items (each with an `id`) that can be shown again and again. Only the ones that changed are drawn again, by
  // `draw`, so the others keep their place and the focus.
  function liveList(draw) {
    const node = element('ul', { class: 'srx-list' });
    let shown = new Map();
    function show(items) {
      const next = new Map(
        items.map((item) => {
          const drawn = JSON.stringify(item);
          const before = shown.get(item.id);
          return [item.id, before?.drawn === drawn ? before : { drawn, child: draw(item) }];
        })
      );
      let focused = null;
      for (const [id, { child }] of shown) {
        if (next.get(id)?.child === child) continue;
        if (child.contains(document.activeElement)) focused = next.get(id)?.child;
        child.remove();
      }
      let place = node.firstElementChild;
      for (const { child } of next.values()) {
        if (child === place) place = place.nextElementSibling;
        else node.insertBefore(child, place);
      }
      shown = next;
      node.hidden = !items.length;
      focused?.querySelector('a, button')?.focus({ preventScroll: true });
      for (const time of node.querySelectorAll('time')) time.textContent = relative(time.dateTime);
    }
    return { node, show };
  }

  // For after "Load more" (`more`), which lost the focus while it was disabled: the first item it added to `list`, at `index`,
  // gets it, or the button again when nothing was added. Never a button in the item, which can be the one that deletes it.
  function focusAdded(list, index, more) {
    if (document.activeElement !== document.body && document.activeElement !== more) return;
    const added = list.children[index];
    if (!added) return more.focus();
    const target = added.querySelector('a') ?? added;
    if (target === added) added.tabIndex = -1;
    target.focus();
  }

  // A modal dialog with a form. When `onSubmit` throws, its message is shown in the dialog, which stays open. Resolves
  // with what onSubmit returned, or null if it was closed without submitting. It can't be called off while onSubmit runs.
  function openDialog({ title, intro, body = [], fields = [], submitLabel, submitKind = 'primary', cancelLabel = 'Cancel', onSubmit }) {
    return new Promise((resolve) => {
      const titleId = nextId('dialog');
      const error = element('p', { class: 'srx-alert srx-alert-error', role: 'alert', hidden: true });
      const submit = submitLabel ? button(submitLabel, { kind: submitKind, type: 'submit' }) : null;
      const cancel = button(cancelLabel, { kind: submitLabel ? '' : 'primary' });
      const form = element(
        'form',
        { class: 'srx-dialog-form' },
        element('h2', { id: titleId, class: 'srx-dialog-title', text: title }),
        intro ? element('p', { class: 'srx-muted', text: intro }) : null,
        body,
        fields.map((field) => field.node),
        error,
        element('div', { class: 'srx-dialog-actions' }, cancel, submit)
      );
      const dialog = element('dialog', { class: 'srx-dialog', 'aria-labelledby': titleId }, form);
      let result = null;
      let saving = null;

      async function save() {
        error.hidden = true;
        submit.disabled = true;
        cancel.disabled = true;
        try {
          result = (await onSubmit(values(fields))) ?? true;
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
          if (!dialog.open) toast(err.message, 'error');
        }
        submit.disabled = false;
        cancel.disabled = false;
        saving = null;
        if (result) dialog.close();
        else if (dialog.open && !form.contains(document.activeElement)) submit.focus();
      }

      cancel.addEventListener('click', () => dialog.close());
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        if (!onSubmit) dialog.close();
        else saving ??= save();
      });
      dialog.addEventListener('cancel', (event) => {
        if (saving) event.preventDefault();
      });
      dialog.addEventListener('close', async () => {
        // Pressing Esc twice closes it whatever it's doing, but what it's saving still goes through
        await saving;
        dialog.remove();
        resolve(result);
      });
      document.body.append(dialog);
      // The first text field gets the focus, even when a list of preset reasons comes before it
      const first = fields.find(({ input }) => input?.matches('textarea, input:not([type="checkbox"])'));
      if (first) first.input.autofocus = true;
      dialog.showModal();
    });
  }

  async function copyText(text, input) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Copied to the clipboard.');
    } catch {
      input?.focus();
      input?.select();
      toast('Press Ctrl+C (⌘+C on a Mac) to copy it.', 'warning');
    }
  }

  function copyField(label, text) {
    const id = nextId('copy');
    const input = element('input', { id, class: 'srx-input srx-mono', readonly: true, spellcheck: 'false' });
    input.value = text;
    return element(
      'div',
      { class: 'srx-field' },
      element('label', { for: id, class: 'srx-label', text: label }),
      element('div', { class: 'srx-copy' }, input, button('Copy', { iconName: 'copy', small: true, onClick: () => copyText(text, input) }))
    );
  }

  function copyBlock(text, label) {
    return element(
      'div',
      { class: 'srx-copy-block' },
      element('pre', { class: 'srx-code', tabindex: '0', 'aria-label': label }, element('code', { text })),
      button('Copy', { iconName: 'copy', small: true, onClick: () => copyText(text) })
    );
  }

  // The connection key, shown once after connecting an experience or replacing its key, with the settings to paste.
  // BaseUrl is this website, so the snippet works for copies of the panel hosted elsewhere too.
  function showKey(key, experienceName, replaced = false) {
    const snippet = `module.WebSettings = {\n\tEnabled = true;\n\tConnectionKey = "${key}";\n\tBaseUrl = "${location.origin}";\n}`;
    return openDialog({
      title: replaced ? 'Your new connection key' : `${experienceName} is connected`,
      body: [
        alertBox("Copy the key now: it won't be shown again. If you lose it, you can create a new one in Settings.", 'warning'),
        copyField('Connection key', key),
        element('p', { class: 'srx-label', text: 'Add this to SRXAdminSettings in your game, in place of any WebSettings it already has:' }),
        copyBlock(snippet, 'SRXAdminSettings snippet'),
        element(
          'ol',
          { class: 'srx-steps' },
          element('li', { text: 'Open the SRXAdminSettings module of the SRX Admin System in Roblox Studio and paste the snippet in.' }),
          element('li', { text: 'Turn on Allow HTTP Requests in Game Settings → Security.' }),
          element('li', { text: 'Publish the game. New servers connect within a minute of starting.' })
        ),
      ],
      cancelLabel: 'Done',
    });
  }

  // ---------- views ----------

  const state = { me: null };
  let view = null;
  // Focus only moves to a new view's heading once the user has gone somewhere, not when the page first loads
  let navigated = false;

  // Timers belonging to what's on screen, stopped when it goes away. `alive` tells late responses to drop their results.
  function createScope() {
    const timers = new Set();
    const cleanups = [];
    return {
      alive: true,
      every(ms, callback) {
        timers.add(setInterval(callback, ms));
      },
      onDispose(callback) {
        cleanups.push(callback);
      },
      dispose() {
        this.alive = false;
        for (const timer of timers) clearInterval(timer);
        timers.clear();
        for (const cleanup of cleanups.splice(0)) cleanup();
      },
    };
  }

  function route() {
    const params = new URLSearchParams(location.search);
    const experience = params.get('experience');
    return {
      admin: /^\/srx\/admin\/?$/.test(location.pathname),
      experience,
      universeId: ID.test(experience ?? '') ? experience : null,
      tab: params.get('tab') || 'overview',
      user: params.get('user'),
      ticket: params.get('ticket'),
      form: params.get('do'),
      discord: params.get('discord'),
    };
  }

  // Takes something that only counts once out of the address, so it doesn't happen again when the page is reloaded
  function forgetParam(name) {
    const params = new URLSearchParams(location.search);
    params.delete(name);
    history.replaceState(null, '', `${location.pathname}?${params}`);
  }

  function experienceUrl(universeId, tab = 'overview', extra = {}) {
    const params = new URLSearchParams({ experience: universeId, ...(tab === 'overview' ? {} : { tab }), ...extra });
    return `/srx?${params}`;
  }

  function navigate(url, { replace = false } = {}) {
    history[replace ? 'replaceState' : 'pushState'](null, '', url);
    navigated = true;
    render();
  }

  // A link that changes the view without reloading the page
  function appLink(href, attributes, ...children) {
    const link = element('a', { href, ...attributes }, ...children);
    link.addEventListener('click', (event) => {
      if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigate(href);
    });
    return link;
  }

  const setTitle = (title) => {
    document.title = `${title} | SRX Web Panel | SR Studios`;
  };

  const fill = (node, ...children) => node.replaceChildren(...children.flat(Infinity).filter((child) => child != null && child !== false));

  // Puts a view on the page, moving focus to its heading once the user has gone somewhere
  function show(node) {
    app.replaceChildren(node);
    if (navigated) app.querySelector('h1')?.focus({ preventScroll: true });
  }

  function render() {
    const next = route();
    if (view?.kind === 'experience' && view.panel && !next.admin && next.universeId === view.universeId && state.me.user) {
      view.panel.showTab(next);
      return;
    }
    view?.scope.dispose();
    const scope = createScope();
    if (next.admin) {
      view = { kind: 'admin', scope };
      showAdmin(scope, next);
    } else if (!state.me.user && state.me.primary) {
      // Logged in with Discord, without a Roblox account linked to it
      view = { kind: 'link', scope };
      showLinkRoblox();
    } else if (!state.me.user) {
      view = { kind: 'login', scope };
      showLogin();
    } else if (next.experience !== null) {
      view = { kind: 'experience', scope, universeId: next.universeId };
      if (next.universeId) showExperience(scope, next);
      else showMissing();
    } else {
      view = { kind: 'picker', scope };
      showPicker(scope);
    }
  }

  const shell = (...children) => element('div', { class: 'srx-shell' }, ...children);

  function errorCard(err, retry) {
    return element(
      'div',
      { class: 'srx-card srx-error-card' },
      alertBox(err.message, 'error'),
      retry ? button('Try again', { iconName: 'refresh', small: true, onClick: retry }) : null
    );
  }

  function notice(iconName, title, text, ...actions) {
    return shell(
      element(
        'section',
        { class: 'srx-card srx-notice' },
        element('span', { class: 'srx-notice-icon' }, icon(iconName, 28)),
        element('h1', { tabindex: '-1', text: title }),
        element('p', { class: 'srx-muted', text }),
        element('div', { class: 'srx-actions' }, actions)
      )
    );
  }

  function showMissing() {
    setTitle('Experience not found');
    show(
      notice(
        'search',
        'Experience not found',
        "This experience isn't connected to the SRX Web Panel, or you can't use the panel for it.",
        appLink('/srx', { class: 'srx-button srx-button-primary' }, icon('back', 16), 'Your experiences')
      )
    );
  }

  // For the owner and staff of an experience the website owner turned the panel off for
  function showTurnedOff({ experience, owner }) {
    const { universeId } = experience;
    const name = experience.name || `Experience ${universeId}`;
    setTitle(`Turned off · ${name}`);
    const disconnect = button('Disconnect this experience', { kind: 'danger', iconName: 'trash' });
    disconnect.addEventListener('click', () => disconnectExperience(universeId, name, { turnedOff: true }));
    show(
      notice(
        'ban',
        `The web panel is turned off for ${name}`,
        "The owner of this website turned the SRX Web Panel off for this experience, so it can't be managed from here. The SRX Admin System keeps working in the game itself. If you think this is a mistake, contact the owner of this website.",
        appLink('/srx', { class: 'srx-button srx-button-primary' }, icon('back', 16), 'Your experiences'),
        owner ? disconnect : null
      )
    );
  }

  // Asks first. With the panel turned off for the experience, it can't be connected again until it's turned back on.
  async function disconnectExperience(universeId, name, { turnedOff = false, alerts = false } = {}) {
    const after = turnedOff ? "but you can't connect it again while the web panel is turned off for it." : 'and you can connect it again later.';
    const result = await openDialog({
      title: `Disconnect ${name}?`,
      intro: `Its connection key stops working, and its staff list, waiting actions and any saved Open Cloud key are deleted.${alerts ? ' Its alerts stop going to Discord.' : ''} Its moderation records are kept, ${after}`,
      submitLabel: 'Disconnect',
      submitKind: 'danger',
      onSubmit: () => api(`/experiences/${universeId}`, { method: 'DELETE' }),
    });
    if (!result) return;
    toast(`${name} was disconnected.`);
    navigate('/srx');
  }

  const currentPage = () => `${location.pathname}${location.search}`;

  const loginLink = (next) =>
    element('a', { class: 'srx-button srx-button-primary srx-button-large', href: `/srx/login?next=${encodeURIComponent(next)}` }, robloxLogo(), 'Log in with Roblox');

  const discordLoginLink = (next) =>
    element('a', { class: 'srx-button srx-button-discord srx-button-large', href: `/login?next=${encodeURIComponent(next)}` }, discordLogo(), 'Log in with Discord');

  function showLogin() {
    setTitle('Log in');
    const { robloxLoginAvailable, discordLoginAvailable } = state.me;
    const points = [
      'Owners connect an experience once, with a key for its SRX settings.',
      'Staff get in with the rank they have in-game.',
      'The panel looks like the in-game one, with your theme behind it.',
    ];
    show(
      shell(
        element(
          'section',
          { class: 'srx-card srx-login' },
          element('img', { class: 'srx-login-logo', src: '/images/products/srx-admin-system.webp', alt: '', width: 88, height: 88 }),
          element('h1', { tabindex: '-1', text: 'SRX Web Panel' }),
          element('p', {
            class: 'srx-lead',
            text: 'Moderate your Roblox experience from anywhere: look up players, ban, kick and warn them and make announcements, kept in sync with the SRX Admin System in your game.',
          }),
          robloxLoginAvailable || discordLoginAvailable
            ? element(
                'div',
                { class: 'srx-login-buttons' },
                robloxLoginAvailable ? loginLink(currentPage()) : null,
                discordLoginAvailable ? discordLoginLink(currentPage()) : null
              )
            : alertBox("Logging in isn't available right now. Please try again later.", 'warning'),
          discordLoginAvailable ? element('p', { class: 'srx-fine', text: 'With Discord, you use the panel as the Roblox account linked to your Discord account.' }) : null,
          element('ul', { class: 'srx-login-points' }, points.map((text) => element('li', {}, icon('check', 16), element('span', { text })))),
          element(
            'p',
            { class: 'srx-fine' },
            `Logging in only shares your public ${discordLoginAvailable ? 'Roblox or Discord' : 'Roblox'} profile with us. See the `,
            element('a', { href: '/privacy', text: 'Privacy Policy' }),
            '.'
          ),
          state.me.siteOwner ? element('p', { class: 'srx-fine' }, appLink('/srx/admin', { text: 'Open the logs' })) : null
        )
      )
    );
  }

  // Logged in with a Discord account that has no Roblox account linked to it
  function showLinkRoblox() {
    setTitle('Link your Roblox account');
    const { discord, robloxLoginAvailable } = state.me;
    const here = encodeURIComponent(currentPage());
    show(
      notice(
        'users',
        'Link your Roblox account',
        `You're logged in with Discord${discord ? ` as @${discord.username}` : ''}, but no Roblox account is linked to it. The SRX Web Panel works with Roblox accounts: link yours, or log in with Roblox instead.`,
        robloxLoginAvailable
          ? element('a', { class: 'srx-button srx-button-primary', href: `/account/link/roblox?next=${here}` }, robloxLogo(), 'Link Roblox account')
          : alertBox("Linking a Roblox account isn't available right now. Please try again later.", 'warning'),
        robloxLoginAvailable ? element('a', { class: 'srx-button', href: `/srx/login?next=${here}`, text: 'Log in with Roblox instead' }) : null,
        logoutButton()
      )
    );
  }

  function logoutButton() {
    return element('form', { method: 'post', action: '/srx/logout', class: 'srx-logout' }, button('Log out', { iconName: 'logout', small: true, type: 'submit' }));
  }

  function userCard(user, extra) {
    return element(
      'div',
      { class: 'srx-user' },
      avatar(user.avatarUrl, user.displayName, 'srx-avatar'),
      element('div', { class: 'srx-user-names' }, element('strong', { text: user.displayName }), element('span', { text: `@${user.username}` }), extra)
    );
  }

  // The Discord account of the log-in, shown under the Roblox one
  function discordLine() {
    const { discord, accountPages } = state.me;
    if (!discord || !accountPages) return null;
    return element('span', { class: 'srx-user-discord', title: 'Your Discord account' }, discordLogo(14), `@${discord.username}`);
  }

  // For people who logged in with Roblox and have no Discord account linked
  function connectDiscordLink() {
    const { discord, primary, accountPages, discordLoginAvailable } = state.me;
    if (discord || primary !== 'roblox' || !accountPages || !discordLoginAvailable) return null;
    return element(
      'a',
      {
        class: 'srx-button srx-button-small srx-button-discord',
        href: `/account/link/discord?next=${encodeURIComponent(currentPage())}`,
        title: 'Link your Discord account to see your tickets and to log in with Discord too',
      },
      discordLogo(16),
      'Connect Discord'
    );
  }

  // The header above the experience list and the website owner's logs
  function pageHeader(title, subtitle, ...actions) {
    return element(
      'header',
      { class: 'srx-page-head' },
      element(
        'div',
        { class: 'srx-page-title' },
        element('img', { class: 'srx-logo', src: '/images/products/srx-admin-system.webp', alt: '', width: 52, height: 52 }),
        element('div', {}, element('h1', { tabindex: '-1', text: title }), subtitle ? element('p', { class: 'srx-muted', text: subtitle }) : null)
      ),
      element(
        'div',
        { class: 'srx-page-actions' },
        actions,
        state.me.user ? [userCard(state.me.user, discordLine()), connectDiscordLink(), logoutButton()] : null
      )
    );
  }

  function onlineText({ servers, players }) {
    return servers ? `${plural(servers, 'server')} · ${plural(players, 'player')}` : 'No servers running';
  }

  // How many servers and players an experience has, with a green dot when it has any
  const onlineLine = (online) => [element('span', { class: `srx-dot${online.servers ? ' srx-dot-on' : ''}`, 'aria-hidden': 'true' }), onlineText(online)];

  function experienceCard(experience) {
    return element(
      'li',
      {},
      appLink(
        experienceUrl(experience.universeId),
        { class: 'srx-experience' },
        avatar(experience.iconUrl, experience.name, 'srx-experience-icon'),
        element(
          'div',
          { class: 'srx-experience-text' },
          element('h3', { text: experience.name || `Experience ${experience.universeId}` }),
          element(
            'p',
            { class: 'srx-experience-meta' },
            badge(experience.role === 'owner' ? 'Owner' : 'Staff', experience.role === 'owner' ? 'accent' : 'muted'),
            rankChip(experience.rankName, experience.rankColour),
            experience.turnedOff ? badge('Turned off', 'danger') : null
          ),
          element('p', { class: 'srx-muted srx-small' }, experience.turnedOff ? 'By the owner of this website' : onlineLine(experience.online))
        )
      )
    );
  }

  function connectableCard(game) {
    const creator = game.creator?.type === 'Group' ? `Group: ${game.creator.name}` : 'Your experience';
    const about = element('div', { class: 'srx-experience-text' }, element('h3', { text: game.name }), element('p', { class: 'srx-muted srx-small', text: creator }));
    const picture = avatar(game.iconUrl, game.name, 'srx-experience-icon');
    if (game.turnedOff) {
      about.append(element('p', { class: 'srx-small' }, badge('Turned off', 'danger'), " It can't be connected: the owner of this website turned the web panel off for it."));
      return element('li', { class: 'srx-experience srx-experience-static' }, picture, about);
    }
    const connect = button('Connect', { kind: 'primary', small: true, iconName: 'plus', 'aria-label': `Connect ${game.name}` });
    connect.addEventListener('click', async () => {
      connect.disabled = true;
      try {
        const result = await api('/experiences', { method: 'POST', body: { universeId: game.universeId } });
        await showKey(result.key, result.experience.name);
        render();
      } catch (err) {
        toast(err.message, 'error');
        connect.disabled = false;
      }
    });
    return element('li', { class: 'srx-experience srx-experience-static' }, picture, about, connect);
  }

  async function showPicker(scope) {
    setTitle('Your experiences');
    const body = element('div', { class: 'srx-page-body' }, loading('Loading your experiences…'));
    const adminLinks = state.me.siteOwner
      ? ADMIN_PAGES.map((page) => appLink(page.href, { class: 'srx-button srx-button-small' }, icon(page.iconName, 16), page.label))
      : [];
    show(shell(pageHeader('Your experiences', 'Pick an experience to moderate, or connect one you own.', ...adminLinks), body));

    let data;
    try {
      data = await api('/experiences');
    } catch (err) {
      if (scope.alive) fill(body, errorCard(err, render));
      return;
    }
    if (!scope.alive) return;
    fill(
      body,
      data.warning ? alertBox(data.warning, 'warning') : null,
      section(
        'Connected experiences',
        data.connected.length
          ? element('ul', { class: 'srx-grid' }, data.connected.map(experienceCard))
          : card(
              muted("You can't use the panel for any connected experiences yet. Staff get access once their experience's owner connects it and their in-game SRX rank can use the panel.")
            )
      ),
      section(
        'Connect an experience',
        muted('Public experiences you own, or that belong to groups you own, can be connected. You get a connection key to add to the SRX settings in your game.'),
        data.connectable.length
          ? element('ul', { class: 'srx-grid' }, data.connectable.map(connectableCard))
          : card(muted("There's nothing else you can connect right now."))
      )
    );
  }

  // ---------- the website owner's pages (/srx/admin) ----------

  const ADMIN_PAGES = [
    { id: 'logs', label: 'Logs', iconName: 'logs', href: '/srx/admin', show: showIncidents },
    { id: 'access', label: 'Web access', iconName: 'shield', href: '/srx/admin?tab=access', show: showWebAccess },
  ];

  function showAdmin(scope, next) {
    const page = ADMIN_PAGES.find((item) => item.id === next.tab) ?? ADMIN_PAGES[0];
    setTitle(page.label);
    if (state.me.siteOwner) return page.show(scope, page);
    show(
      notice(
        'shield',
        'No access',
        'This page is only for the owner of this website.',
        appLink('/srx', { class: 'srx-button' }, icon('back', 16), 'SRX Web Panel'),
        !state.me.primary && state.me.robloxLoginAvailable ? loginLink(currentPage()) : null
      )
    );
  }

  // One of the website owner's pages, with links to the others above its contents
  function adminShell(page, subtitle, ...contents) {
    const links = ADMIN_PAGES.map((item) =>
      appLink(item.href, { class: 'srx-button srx-button-small', 'aria-current': item === page ? 'page' : null }, icon(item.iconName, 16), item.label)
    );
    return shell(
      pageHeader(page.label, subtitle, appLink('/srx', { class: 'srx-button srx-button-small' }, icon('back', 16), 'Experiences')),
      element('div', { class: 'srx-page-body' }, element('nav', { class: 'srx-page-nav', 'aria-label': "The website owner's pages" }, links), ...contents)
    );
  }

  // A list to pick from, with its label. `options` are values, or [value, text].
  function selectField(id, label, allLabel, options) {
    const input = element(
      'select',
      { id, class: 'srx-input srx-select' },
      element('option', { value: '', text: allLabel }),
      options.map((option) => {
        const [value, text] = [].concat(option);
        return element('option', { value, text: text ?? value });
      })
    );
    return { input, node: element('div', { class: 'srx-field' }, element('label', { for: id, class: 'srx-label', text: label }), input) };
  }

  // Every connected experience, with a switch for whether it can use the web panel. The website owner can't open or
  // moderate them from here.
  function showWebAccess(scope, page) {
    const search = textField('q', 'Search', { type: 'search', placeholder: 'Name, owner or universe ID', extra: { maxlength: 100, spellcheck: 'false' } });
    const access = selectField('srx-filter-access', 'Web access', 'On or off', [
      ['on', 'On'],
      ['off', 'Off'],
    ]);
    const summary = element('p', { class: 'srx-muted', role: 'status' });
    const list = element('ul', { class: 'srx-list' });
    const status = element('div', { class: 'srx-table-status' });
    const more = button('Load more', { small: true, hidden: true });
    let cursor = null;
    let generation = 0;

    function drawCounts({ connected, turnedOff }) {
      summary.textContent = `${plural(connected, 'connected experience')}, ${turnedOff ? numbers.format(turnedOff) : 'none'} turned off.`;
    }

    function creatorLink(creator) {
      if (!creator?.id) return '—';
      if (creator.type !== 'Group') return robloxProfile(creator.id, creator.name || String(creator.id));
      const href = `https://www.roblox.com/communities/${encodeURIComponent(creator.id)}`;
      return element('a', { class: 'srx-external', href, target: '_blank', rel: 'noopener noreferrer' }, creator.name || String(creator.id), icon('external', 14));
    }

    const personLink = ({ robloxId, username }) => (robloxId ? robloxProfile(robloxId, `@${username}`) : `@${username}`);

    // An experience, drawn again in place when its switch is used, so it's easy to undo
    function accessRow(item) {
      const row = element('li', { class: 'srx-access' });
      drawRow(row, item);
      return row;
    }

    function drawRow(row, item) {
      const { universeId, connected, turnedOff } = item;
      const name = item.name || `Experience ${universeId}`;
      const title = item.rootPlaceId
        ? element('a', { class: 'srx-external', href: `https://www.roblox.com/games/${encodeURIComponent(item.rootPlaceId)}`, target: '_blank', rel: 'noopener noreferrer' }, name, icon('external', 14))
        : name;
      const toggle = element(
        'button',
        { type: 'button', role: 'switch', class: 'srx-switch', 'aria-checked': String(!turnedOff), 'aria-label': `Web access for ${name}` },
        element('span', { text: turnedOff ? 'Off' : 'On' }),
        element('span', { class: 'srx-switch-track', 'aria-hidden': 'true' })
      );
      toggle.addEventListener('click', () => changeAccess(row, item, name, toggle));
      fill(
        row,
        avatar(item.iconUrl, name, 'srx-experience-icon'),
        element(
          'div',
          { class: 'srx-access-main' },
          element('h2', {}, title),
          element(
            'p',
            { class: 'srx-access-facts' },
            element('span', {}, item.creator?.type === 'Group' ? 'Group: ' : 'Owner: ', creatorLink(item.creator)),
            element('span', {}, 'Universe ID: ', element('span', { class: 'srx-mono', text: String(universeId) }))
          ),
          connected
            ? element(
                'p',
                { class: 'srx-access-facts srx-muted srx-small' },
                element('span', {}, 'Connected by ', item.connectedBy ? personLink(item.connectedBy) : 'its owner', ' ', when(item.connectedAt)),
                element('span', {}, 'Last heartbeat: ', item.lastHeartbeatAt ? when(item.lastHeartbeatAt) : 'never'),
                item.version ? element('span', { text: `SRX ${item.version}` }) : null
              )
            : element('p', { class: 'srx-muted srx-small', text: 'Disconnected by its owner. It can be connected again once this is on.' }),
          turnedOff
            ? element('p', { class: 'srx-small' }, badge('Turned off', 'danger'), ' ', when(turnedOff.at), turnedOff.by ? [' by ', personLink(turnedOff.by)] : null)
            : element('p', { class: 'srx-small' }, onlineLine(item.online))
        ),
        toggle
      );
    }

    // Turning the panel off asks first, as it affects someone else's game. Turning it back on doesn't.
    async function changeAccess(row, item, name, toggle) {
      const save = (webAccess) => api(`/admin/experiences/${item.universeId}`, { method: 'PUT', body: { webAccess } });
      let result = null;
      if (item.turnedOff) {
        toggle.disabled = true;
        try {
          result = await save(true);
        } catch (err) {
          toast(err.message, 'error');
        }
        toggle.disabled = false;
        // Disabling it took the focus away
        if (document.activeElement === document.body) toggle.focus();
      } else {
        result = await openDialog({
          title: `Turn the web panel off for ${name}?`,
          intro:
            "Its owner and staff won't be able to open it on the web panel, and its game servers stop sending to it and running actions from it. Nothing is deleted, and SRX keeps working in the game itself. You can turn it back on at any time.",
          submitLabel: 'Turn off',
          submitKind: 'danger',
          onSubmit: () => save(false),
        });
      }
      if (!result) return;
      toast(item.turnedOff ? `${name} can use the web panel again. Servers already running reconnect within 10 minutes.` : `The web panel is turned off for ${name}.`);
      if (!scope.alive) return;
      drawCounts(result.counts);
      if (result.experience) {
        drawRow(row, { ...result.experience, iconUrl: item.iconUrl });
        row.querySelector('.srx-switch').focus();
      } else {
        // It was disconnected, so there's nothing left to list
        row.remove();
        search.input.focus();
      }
    }

    async function load(reset) {
      if (reset) {
        generation += 1;
        cursor = null;
        list.replaceChildren();
      }
      const mine = generation;
      const count = list.children.length;
      const filters = Object.entries({ access: access.input.value, q: search.value() }).filter(([, value]) => value);
      more.disabled = true;
      fill(status, loading('Loading the experiences…'));
      try {
        const params = new URLSearchParams({ limit: '50', ...Object.fromEntries(filters), ...(cursor ? { before: cursor } : {}) });
        const data = await api(`/admin/experiences?${params}`);
        if (!scope.alive || mine !== generation) return;
        list.append(...data.experiences.map(accessRow));
        cursor = data.nextCursor;
        more.hidden = !cursor;
        drawCounts(data.counts);
        const empty = filters.length ? 'No experiences match these filters.' : 'No experiences are connected yet.';
        fill(status, list.children.length ? null : muted(empty));
      } catch (err) {
        if (scope.alive && mine === generation) fill(status, alertBox(err.message, 'error'));
      }
      more.disabled = false;
      if (!reset) focusAdded(list, count, more);
    }

    let typing = null;
    search.input.addEventListener('input', () => {
      clearTimeout(typing);
      typing = setTimeout(() => {
        if (scope.alive) load(true);
      }, 400);
    });
    scope.onDispose(() => clearTimeout(typing));
    access.input.addEventListener('change', () => load(true));
    more.addEventListener('click', () => load(false));
    const form = element(
      'form',
      { class: 'srx-filters', role: 'search', 'aria-label': 'Filters' },
      search.node,
      access.node,
      element('div', { class: 'srx-filters-actions' }, button('Refresh', { iconName: 'refresh', small: true, onClick: () => load(true) }))
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      clearTimeout(typing);
      load(true);
    });
    show(
      adminShell(
        page,
        "Every experience connected to this web panel. Turn it off for the ones that aren't allowed to use it.",
        form,
        summary,
        list,
        status,
        more
      )
    );
    load(true);
  }

  const SOURCE_KINDS = { web: 'accent', 'web-login': 'accent', 'game-api': 'warning', 'game-auth': 'danger', 'game-remote': 'danger' };
  const INCIDENT_HEADINGS = ['Last hit', 'Source', 'Limiter', 'Roblox user', 'Discord ID', 'Experience', 'Server', 'IP hash', 'Hits', 'First hit', 'Details'];

  function detailsCell(details) {
    if (!details || !Object.keys(details).length) return '—';
    return element('details', { class: 'srx-details' }, element('summary', { text: 'Show' }), element('pre', { class: 'srx-code', text: JSON.stringify(details, null, 2) }));
  }

  const stacked = (main, sub) => [element('div', { text: main }), sub ? element('div', { class: 'srx-muted srx-small srx-mono', text: sub }) : null];

  function incidentRow(incident) {
    return element(
      'tr',
      {},
      element('td', {}, when(incident.lastAt)),
      element('td', {}, badge(incident.source, SOURCE_KINDS[incident.source] ?? 'muted')),
      element('td', {}, stacked(incident.limiter ?? '—', incident.route)),
      element(
        'td',
        {},
        incident.robloxId
          ? [robloxProfile(incident.robloxId, incident.robloxUsername || incident.robloxId), element('div', { class: 'srx-muted srx-small srx-mono', text: incident.robloxId })]
          : '—'
      ),
      element('td', { class: 'srx-mono', text: incident.discordId ?? '—' }),
      element('td', {}, incident.universeId ? stacked(incident.experienceName || '—', String(incident.universeId)) : '—'),
      element('td', { class: 'srx-mono', title: incident.jobId ?? null, text: shortJob(incident.jobId) }),
      element('td', { class: 'srx-mono', text: incident.ipHash ?? '—' }),
      element('td', { class: 'srx-number', text: numbers.format(incident.hits) }),
      element('td', {}, when(incident.firstAt)),
      element('td', {}, detailsCell(incident.details))
    );
  }

  // Every rate-limit incident and the remote spam games reported, with filters
  function showIncidents(scope, page) {
    const source = selectField('srx-filter-source', 'Source', 'All sources', INCIDENT_SOURCES);
    const limiter = selectField('srx-filter-limiter', 'Limiter', 'All limiters', LIMITER_NAMES);
    const user = textField('user', 'Player', {
      placeholder: 'Username or user ID',
      extra: { pattern: '[A-Za-z0-9_]{3,20}|[0-9]{1,20}', title: 'A Roblox username or user ID', spellcheck: 'false' },
    });
    const experience = textField('experience', 'Experience', {
      placeholder: 'Universe ID',
      extra: { pattern: '[0-9]{1,20}', inputmode: 'numeric', title: 'The universe ID of an experience', spellcheck: 'false' },
    });
    const since = textField('since', 'From', { type: 'datetime-local' });
    const until = textField('until', 'To', { type: 'datetime-local' });
    const search = textField('q', 'Search', { type: 'search', placeholder: 'Route, limiter, player', extra: { maxlength: 100, spellcheck: 'false' } });
    const texts = [user, experience, search];
    const rows = element('tbody');
    const status = element('div', { class: 'srx-table-status' });
    const more = button('Load more', { small: true, hidden: true });
    const clear = button('Clear filters', { small: true, iconName: 'close', hidden: true });
    let before = null;
    let generation = 0;

    // A date picked in the browser's time zone. "To" takes in the whole minute it picks.
    const pickedDate = (field, extra = 0) => {
      const time = new Date(field.input.value).getTime();
      return Number.isNaN(time) ? null : new Date(time + extra).toISOString();
    };
    const filters = () => {
      const values = {
        source: source.input.value,
        limiter: limiter.input.value,
        user: user.value(),
        experience: experience.value(),
        since: pickedDate(since),
        until: pickedDate(until, 59_999),
        q: search.value(),
      };
      return Object.fromEntries(Object.entries(values).filter(([, value]) => value));
    };

    async function load(reset) {
      if (reset) {
        generation += 1;
        before = null;
        rows.replaceChildren();
      }
      const mine = generation;
      const count = rows.children.length;
      const filtered = Object.keys(filters()).length > 0;
      clear.hidden = !filtered;
      more.disabled = true;
      fill(status, loading('Loading the logs…'));
      try {
        const params = new URLSearchParams({ limit: '50', ...filters(), ...(before ? { before } : {}) });
        const data = await api(`/admin/incidents?${params}`);
        if (!scope.alive || mine !== generation) return;
        rows.append(...data.incidents.map(incidentRow));
        before = data.nextBefore;
        more.hidden = !before;
        const empty = filtered ? 'Nothing matches these filters.' : 'Nothing has gone over the rate limits lately.';
        fill(status, rows.children.length ? null : muted(empty));
      } catch (err) {
        if (scope.alive && mine === generation) fill(status, alertBox(err.message, 'error'));
      }
      more.disabled = false;
      if (!reset) focusAdded(rows, count, more);
    }

    // Typed filters apply a moment after typing stops, or straight away with Enter, once they're valid
    let typing = null;
    const applyTyped = () => {
      clearTimeout(typing);
      if (scope.alive && texts.every((item) => item.input.checkValidity())) load(true);
    };
    for (const field of texts) {
      field.input.addEventListener('input', () => {
        clearTimeout(typing);
        typing = setTimeout(applyTyped, 400);
      });
    }
    scope.onDispose(() => clearTimeout(typing));
    for (const field of [source, limiter, since, until]) field.input.addEventListener('change', () => load(true));
    clear.addEventListener('click', () => {
      for (const field of [source, limiter, ...texts, since, until]) field.input.value = '';
      load(true);
    });
    more.addEventListener('click', () => load(false));
    const form = element(
      'form',
      { class: 'srx-filters', role: 'search', 'aria-label': 'Filters' },
      [source, limiter, user, experience, since, until, search].map((field) => field.node),
      element('div', { class: 'srx-filters-actions' }, button('Refresh', { iconName: 'refresh', small: true, onClick: () => load(true) }), clear)
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      if (form.checkValidity()) applyTyped();
      else form.reportValidity();
    });
    show(
      adminShell(
        page,
        'Requests that went over the SRX rate limits, and remote spam reported by games. Entries are deleted 90 days after their last hit.',
        form,
        element(
          'div',
          { class: 'srx-table-wrap' },
          element(
            'table',
            { class: 'srx-table' },
            element('caption', { class: 'srx-visually-hidden', text: 'Rate-limit incidents and remote spam, newest first' }),
            element('thead', {}, element('tr', {}, INCIDENT_HEADINGS.map((heading) => element('th', { scope: 'col', text: heading })))),
            rows
          )
        ),
        status,
        more
      )
    );
    load(true);
  }

  // ---------- the experience panel ----------

  // `permission` is what someone needs to see it
  const TABS = [
    { id: 'overview', label: 'Overview', icon: 'home', render: renderOverview },
    { id: 'bans', label: 'Bans', icon: 'ban', render: renderBans },
    { id: 'infractions', label: 'Infractions', icon: 'alert', render: renderInfractions },
    { id: 'users', label: 'User lookup', icon: 'search', render: renderLookup },
    { id: 'tickets', label: 'Tickets', icon: 'ticket', permission: 'tickets', render: renderTickets },
    { id: 'commands', label: 'Commands', icon: 'server', render: renderCommands },
    { id: 'actions', label: 'Actions', icon: 'list', render: renderActions },
    { id: 'logs', label: 'Logs', icon: 'logs', render: renderLogs },
    { id: 'insights', label: 'Insights', icon: 'insights', render: renderInsights },
    { id: 'data', label: 'Data', icon: 'data', permission: 'manageConnection', render: renderData },
    { id: 'settings', label: 'Settings', icon: 'settings', permission: 'manageConnection', render: renderSettings },
  ];

  async function showExperience(scope, next) {
    setTitle('Loading…');
    show(shell(loading('Loading the panel…')));
    let data;
    try {
      data = await api(`/experiences/${next.universeId}`);
    } catch (err) {
      if (!scope.alive) return;
      if (err.status === 404) showMissing();
      else if (err.code === 'turned_off') showTurnedOff(err.data);
      else show(shell(errorCard(err, render)));
      return;
    }
    if (!scope.alive) return;
    view.panel = buildPanel(scope, data);
    show(view.panel.root);
    view.panel.showTab(next);
  }

  // The player's in-game theme, drawn behind the panel as see-through as it is in-game
  function applyTheme(layer, theme) {
    const url = theme?.imageUrl;
    if (typeof url === 'string' && ROBLOX_IMAGE.test(url)) {
      layer.style.backgroundImage = `url("${url}")`;
      layer.style.opacity = String(1 - Math.min(1, Math.max(0, Number(theme.transparency) || 0)));
    } else {
      layer.style.backgroundImage = '';
      layer.style.opacity = '0';
    }
  }

  const fact = (label, value) => [element('dt', { text: label }), element('dd', {}, value)];

  function stat(iconName, label, value) {
    const words = !/^[\d,.\s]+$/.test(value);
    return element(
      'div',
      { class: 'srx-stat' },
      element('span', { class: 'srx-stat-icon' }, icon(iconName, 20)),
      element(
        'div',
        {},
        element('span', { class: `srx-stat-value${words ? ' srx-stat-value-text' : ''}`, text: value }),
        element('span', { class: 'srx-stat-label', text: label })
      )
    );
  }

  function staffList(panel, staff) {
    if (!staff.length) return muted('No staff are in a server right now.');
    return element(
      'ul',
      { class: 'srx-staff' },
      staff.map((member) =>
        element(
          'li',
          {},
          avatar(member.avatarUrl, member.displayName || member.username, 'srx-avatar srx-avatar-small'),
          element(
            'div',
            { class: 'srx-staff-names' },
            appLink(
              experienceUrl(panel.universeId, 'users', { user: String(member.userId) }),
              { class: 'srx-user-link' },
              element('strong', { text: member.displayName || member.username })
            ),
            rankChip(member.rankName, member.rankColour)
          )
        )
      )
    );
  }

  function serversTable(servers) {
    const headings = ['Server', 'Players', 'Uptime', 'SRX', 'Type', 'Last heartbeat'];
    return element(
      'div',
      { class: 'srx-table-wrap' },
      element(
        'table',
        { class: 'srx-table' },
        element('caption', { class: 'srx-visually-hidden', text: 'Game servers' }),
        element('thead', {}, element('tr', {}, headings.map((heading) => element('th', { scope: 'col', text: heading })))),
        element(
          'tbody',
          {},
          servers.map((server) =>
            element(
              'tr',
              {},
              element('td', { class: 'srx-mono', title: server.jobId, text: shortJob(server.jobId) }),
              element('td', { class: 'srx-number', text: `${server.playerCount}/${server.maxPlayers || '?'}` }),
              element('td', { text: uptimeText(server.uptime) }),
              element('td', { text: server.version || '—' }),
              element('td', { text: server.privateServer ? 'Private' : 'Public' }),
              element('td', {}, when(server.lastSeen))
            )
          )
        )
      )
    );
  }

  // Builds the panel for an experience. Returns { root, showTab }.
  function buildPanel(scope, initial) {
    let data = initial;
    const universeId = String(data.experience.universeId);
    const canOpen = (tab) => !tab.permission || data.me.permissions[tab.permission];
    const listeners = new Set();
    let tabScope = null;
    let openTab = null;
    scope.onDispose(() => tabScope?.dispose());

    const background = element('div', { class: 'srx-panel-bg', 'aria-hidden': 'true' });
    applyTheme(background, data.theme);
    const title = element('h1', { id: 'srx-panel-title', class: 'srx-title', tabindex: '-1' });
    const content = element('div', { class: 'srx-content' });
    // How many tickets are open, next to the name of their tab
    const openTickets = element('span', { class: 'srx-nav-count', hidden: true });
    const navLinks = TABS.map((tab) =>
      appLink(
        experienceUrl(universeId, tab.id),
        { class: 'srx-nav-item', 'data-tab': tab.id },
        icon(tab.icon),
        element('span', { text: tab.label }),
        tab.id === 'tickets' ? openTickets : null
      )
    );
    const navItems = navLinks.map((link) => element('li', {}, link));
    const nav = element('nav', { class: 'srx-nav', 'aria-label': 'Panel sections' }, element('ul', {}, navItems));
    const chip = element('span', { class: 'srx-chip' });
    const clockNode = element('time', { class: 'srx-clock' });
    const backLink = appLink('/srx', { class: 'srx-back' }, icon('back', 16), 'All experiences');
    const brandName = element('strong');
    const user = state.me.user;
    const userBox = element(
      'div',
      { class: 'srx-panel-user' },
      avatar(user.avatarUrl, user.displayName, 'srx-avatar'),
      element('div', { class: 'srx-user-names' }, element('strong', { text: user.displayName }), rankChip(data.me.rankName, data.me.rankColour))
    );

    function updateChrome() {
      const { experience } = data;
      const servers = experience.servers.length;
      const summary = servers ? `${plural(servers, 'server')} · ${plural(experience.playerCount, 'player')}` : 'No servers running';
      fill(chip, element('span', { class: `srx-dot${servers ? ' srx-dot-on' : ''}`, 'aria-hidden': 'true' }), summary);
      brandName.textContent = experience.name;
      for (const [index, tab] of TABS.entries()) navItems[index].hidden = !canOpen(tab);
      const open = experience.openTickets ?? 0;
      openTickets.hidden = !open;
      fill(
        openTickets,
        element('span', { 'aria-hidden': 'true', text: open > 99 ? '99+' : String(open) }),
        element('span', { class: 'srx-visually-hidden', text: `${numbers.format(open)} open` })
      );
    }

    function tick() {
      const now = new Date();
      clockNode.textContent = clock.format(now);
      clockNode.dateTime = now.toISOString();
    }

    async function refresh() {
      try {
        const next = await api(`/experiences/${universeId}`);
        if (!scope.alive) return;
        data = next;
        applyTheme(background, data.theme);
        updateChrome();
        // They can't see what's open any more, so that makes way for the overview
        if (openTab && !canOpen(openTab)) return panel.showTab(route());
        for (const listener of listeners) listener(data);
      } catch (err) {
        if (!scope.alive) return;
        if (err.status === 404) {
          toast("You can't use the panel for this experience any more.", 'error');
          navigate('/srx', { replace: true });
        } else if (err.code === 'turned_off') {
          // Turned off while it was open: opened again, which says so
          view.panel = null;
          render();
        }
      }
    }

    const root = element(
      'section',
      { class: 'srx-panel', 'aria-labelledby': 'srx-panel-title' },
      background,
      element(
        'div',
        { class: 'srx-frame' },
        element(
          'aside',
          { class: 'srx-rail' },
          element(
            'div',
            { class: 'srx-rail-brand' },
            avatar(data.experience.iconUrl, data.experience.name, 'srx-rail-icon'),
            element('div', {}, brandName, element('span', { class: 'srx-muted srx-small', text: 'SRX Web Panel' }))
          ),
          nav,
          element('div', { class: 'srx-rail-foot' }, userBox, backLink)
        ),
        element('div', { class: 'srx-body' }, element('header', { class: 'srx-topbar' }, title, chip, clockNode), content)
      )
    );
    updateChrome();
    tick();
    scope.every(10_000, tick);
    scope.every(30_000, () => {
      if (!document.hidden) refresh();
    });

    const panel = {
      root,
      universeId,
      get data() {
        return data;
      },
      // What tabs keep while the panel is open, like the filters of the Logs tab
      memory: {},
      refresh,
      onData: (listener) => listeners.add(listener),
      // For what's known sooner than the next refresh, like how many tickets are open
      update(changes) {
        data = { ...data, experience: { ...data.experience, ...changes } };
        updateChrome();
      },
      showTab(next) {
        // The Incidents tab is part of the Logs tab now
        const wanted = next.tab === 'incidents' ? 'logs' : next.tab;
        const found = TABS.find((item) => item.id === wanted);
        const tab = found && canOpen(found) ? found : TABS[0];
        if (wanted === 'tickets' && tab !== found) toast("You can't see this experience's help tickets. Your rank is too low for that, or they're turned off in the game.", 'warning');
        if (tab.id !== next.tab) history.replaceState(null, '', experienceUrl(universeId, tab.id));
        openTab = tab;
        tabScope?.dispose();
        tabScope = createScope();
        listeners.clear();
        for (const link of navLinks) {
          if (link.dataset.tab === tab.id) link.setAttribute('aria-current', 'page');
          else link.removeAttribute('aria-current');
        }
        title.textContent = tab.label;
        setTitle(`${tab.label} · ${data.experience.name}`);
        content.replaceChildren();
        tab.render({ panel, content, scope: tabScope, route: next });
        // A link in the old contents is gone, and the focus with it
        if (navigated && document.activeElement === document.body) title.focus({ preventScroll: true });
        // Coming from further down the page, go back up to the top of the panel
        const top = root.getBoundingClientRect().top - (document.querySelector('.site-header')?.offsetHeight ?? 0);
        if (navigated && top < 0) window.scrollBy({ top: top - 16 });
      },
    };
    return panel;
  }

  // ---------- sending actions ----------

  const SENT = {
    ban: 'Ban sent.',
    unban: 'Unban sent.',
    kick: 'Kick sent.',
    warn: 'Warning sent.',
    announce: 'Announcement sent.',
    setRank: 'Rank change sent.',
    lookup: 'Asked a game server for their latest records. Check back in a moment.',
    addNote: 'Note added.',
    deleteNote: 'Note deleted.',
    answerTicket: 'Answer sent.',
    closeTicket: 'Ticket closed.',
  };

  const sendAction = (panel, type, body) => api(`/experiences/${panel.universeId}/actions`, { method: 'POST', body: { type, ...body } });

  const targetField = () =>
    textField('target', 'Player', {
      required: true,
      placeholder: 'Username or user ID',
      extra: { pattern: '[A-Za-z0-9_]{3,20}|[0-9]{1,20}', title: 'A Roblox username or user ID', spellcheck: 'false' },
    });

  function banFields(panel, { withTarget = true } = {}) {
    return [
      withTarget ? targetField() : null,
      reasonField(),
      privateField(),
      durationField(),
      checkField('excludeAlts', "Exclude alt accounts (don't ban their alts)", { checked: panel.data.experience.excludeAltsInBans }),
    ].filter(Boolean);
  }

  // A form on the page that sends an action, then clears itself
  function actionForm(panel, type, fields, submitLabel, { kind = 'primary', iconName, onSent } = {}) {
    const submit = button(submitLabel, { kind, iconName, type: 'submit' });
    const nodes = withPresets(panel, type, fields).map((field) => field.node);
    const form = element('form', { class: 'srx-form' }, nodes, element('div', { class: 'srx-form-actions' }, submit));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      submit.disabled = true;
      try {
        const result = await sendAction(panel, type, values(fields));
        done(SENT[type], result);
        form.reset();
        for (const control of form.elements) control.dispatchEvent(new Event(control.type === 'checkbox' ? 'change' : 'input'));
        onSent?.(result);
      } catch (err) {
        toast(err.message, 'error');
      }
      submit.disabled = false;
    });
    return form;
  }

  // Warning, kicking, banning or unbanning someone, like from their profile or the ban list
  function moderate(panel, type, target, onSent, intro = null) {
    const name = target.displayName || target.username || `#${target.userId}`;
    const setups = {
      warn: { title: `Warn ${name}`, label: 'Warn', kind: 'danger', fields: [reasonField('Reason', 'They see it the next time they are in game.')] },
      kick: { title: `Kick ${name}`, label: 'Kick', kind: 'danger', fields: [reasonField('Reason', 'Shown to them when they are kicked.')] },
      ban: { title: `Ban ${name}`, label: 'Ban', kind: 'danger', fields: banFields(panel, { withTarget: false }) },
      unban: { title: `Unban ${name}`, label: 'Unban', kind: 'primary', fields: [reasonField('Reason', 'Kept with the unban in their infractions.')] },
    };
    const setup = setups[type];
    return openDialog({
      title: setup.title,
      intro,
      fields: withPresets(panel, type, setup.fields),
      submitLabel: setup.label,
      submitKind: setup.kind,
      onSubmit: async (fieldValues) => {
        const result = await sendAction(panel, type, { target: String(target.userId), ...fieldValues });
        done(SENT[type], result);
        onSent?.(result);
        return result;
      },
    });
  }

  // Buttons for what someone can do to a player. `banned` is whether they already are, and `onBan` is for opening the form for
  // a ban in another way.
  function moderationButtons(panel, user, { banned = false, onSent, onBan } = {}) {
    const { permissions } = panel.data.me;
    const act = (type, label, { onClick = () => moderate(panel, type, user, onSent), ...options }) =>
      permissions[type] ? button(label, { small: true, 'data-do': type, onClick, ...options }) : null;
    return [
      act('warn', 'Warn', { iconName: 'alert' }),
      act('kick', 'Kick', { iconName: 'logout' }),
      banned ? act('unban', 'Unban', { kind: 'primary', iconName: 'check' }) : act('ban', 'Ban', { kind: 'danger', iconName: 'ban', onClick: onBan }),
    ].filter(Boolean);
  }

  // What the form for a ban says when the player is banned already
  const replacesBan = (ban) =>
    `They're already banned ${ban.durationSeconds ? `for ${lengthText(ban.durationSeconds)}` : 'permanently'}. This ban takes the place of that one.`;

  const STATUS = { pending: ['Waiting', 'muted'], claimed: ['Running', 'accent'], completed: ['Done', 'success'], failed: ['Failed', 'danger'] };
  const ACTION_NAMES = {
    ban: 'Ban',
    unban: 'Unban',
    kick: 'Kick',
    warn: 'Warn',
    announce: 'Announcement',
    lookup: 'Lookup',
    deleteInfraction: 'Delete infraction',
    setRank: 'Change rank',
    addNote: 'Add note',
    deleteNote: 'Delete note',
    answerTicket: 'Answer ticket',
    closeTicket: 'Close ticket',
  };
  const TYPE_KINDS = {
    Ban: 'danger',
    Unban: 'success',
    Kick: 'warning',
    Warn: 'caution',
    Announcement: 'accent',
    Lookup: 'muted',
    'Change rank': 'accent',
    'Add note': 'accent',
    'Delete note': 'muted',
    'Answer ticket': 'accent',
    'Close ticket': 'success',
  };
  // Where a game put a rank change
  const RANK_PLACES = { server: 'Applied in a server', saved: 'Saved for their next visit' };

  // Someone's name, leading to the player lookup (which links to their Roblox profile). `user` is their ID, or their
  // username when that's all there is.
  function userLink(panel, user, username, className = 'srx-user-link') {
    return appLink(experienceUrl(panel.universeId, 'users', { user: String(user) }), {
      class: className,
      text: username ? `@${username}` : `#${user}`,
    });
  }

  // The same for { userId, username }, of which either can be missing
  const personName = ({ userId, username }) => (username ? `@${username}` : userId ? `#${userId}` : 'someone');
  const personLink = (panel, person) => (person.userId ? userLink(panel, person.userId, person.username) : personName(person));

  // "TARGET" as "Target" and "EXTRA NOTES" as "Extra notes": the names of SRX's command parameters, in sentence case
  function paramLabel(name) {
    const words = String(name).replace(/_+/g, ' ').trim();
    return words === words.toUpperCase() ? `${words.charAt(0)}${words.slice(1).toLowerCase()}` : words;
  }

  // A small bin in the corner of something in a list
  const deleteIcon = (label, onClick) => element('button', { type: 'button', class: 'srx-log-delete', 'aria-label': label, title: label, onClick }, icon('trash', 14));

  // The rank a rank change gives, in its colour
  function givenRank(panel, action) {
    const { rankId } = action.params ?? {};
    const rank = panel.data.experience.ranks.find((item) => item.id === rankId);
    return rankChip(rank?.name ?? action.result?.rankName ?? `Rank ${rankId}`, rank?.colour);
  }

  // What a command was run with, apart from the player it was run on: "Reason: Spamming"
  function commandDetails(panel, action) {
    const { command, args } = action.params ?? {};
    const params = panel.data.experience.crossServerCommands.find((item) => item.name === command)?.params ?? [];
    const isUser = (key) => params.some((param) => param.name === key && param.user);
    return Object.entries(args && typeof args === 'object' ? args : {})
      .filter(([key, value]) => !(String(value) === String(action.targetId) && (isUser(key) || !params.length)))
      .map(([key, value]) => `${paramLabel(key)}: ${isUser(key) ? `#${value}` : value}`);
  }

  // `onDelete` deletes it from the list, for people who can
  function actionItem(panel, action, onDelete = null) {
    const [label, kind] = STATUS[action.status] ?? [action.status, 'muted'];
    const command = action.type === 'command';
    const params = action.params ?? {};
    const name = command ? params.command || 'Command' : ACTION_NAMES[action.type] ?? action.type;
    const completed = action.status === 'completed';
    const details = [
      params.message ? `“${params.message}”` : null,
      // A note, or an answer to a help ticket. The website leaves them out for people who can't see those.
      params.text ? `“${params.text}”` : null,
      params.reason || null,
      action.type === 'ban' ? (params.durationDays ? plural(params.durationDays, 'day') : 'Permanent') : null,
      params.appliedViaCloud ? 'Applied through Open Cloud' : null,
      ...(command ? commandDetails(panel, action) : []),
      completed && action.type === 'setRank' && Object.hasOwn(RANK_PLACES, action.result?.where) ? RANK_PLACES[action.result.where] : null,
      // What players saw, when Roblox's filter changed what was typed
      completed && typeof action.result?.shown === 'string' ? `Shown in-game as “${action.result.shown}”` : null,
      completed && typeof action.result?.delivered === 'boolean' ? (action.result.delivered ? 'They saw it straight away' : 'They see it when they join') : null,
      // What a game said a command did
      completed && command && typeof action.result === 'string' ? action.result : null,
    ].filter(Boolean);
    // Commands don't have to be run on anyone
    const subject = action.targetId ? userLink(panel, action.targetId, action.targetName) : command ? null : element('span', { text: 'Every server' });
    return element(
      'li',
      { class: 'srx-action' },
      badge(name, command ? 'accent' : TYPE_KINDS[name] ?? 'muted'),
      element(
        'div',
        { class: 'srx-action-main' },
        element(
          'p',
          {},
          subject,
          action.type === 'setRank' ? [' → ', givenRank(panel, action)] : null,
          details.length ? element('span', { class: 'srx-muted', text: `${subject ? ' · ' : ''}${details.join(' · ')}` }) : null
        ),
        element(
          'p',
          { class: 'srx-muted srx-small' },
          'By ',
          action.actor?.userId ? userLink(panel, action.actor.userId, action.actor.username) : 'unknown',
          action.via === 'discord' ? ' from Discord' : null,
          ' · ',
          when(action.createdAt),
          ticketLink(panel, params.ticketId),
          action.error ? element('span', { class: 'srx-error-text', text: ` · ${action.error}` }) : null
        )
      ),
      badge(label, kind),
      onDelete ? deleteIcon('Delete this action from the list', () => onDelete(action)) : null
    );
  }

  // The commands the web panel goes by to know which staff can do what: what they're for, and the tabs where that's done
  // (besides the Overview)
  const NEEDED_COMMANDS = {
    Ban: { does: 'ban', tabs: ['bans', 'users'] },
    Unban: { does: 'unban', tabs: ['bans', 'users'] },
    Kick: { does: 'kick', tabs: ['users'] },
    Warn: { does: 'warn', tabs: ['infractions', 'users'] },
    GlobalAnnounce: { does: 'make announcements', tabs: [] },
    SetRank: { does: 'change ranks', tabs: ['users'] },
  };
  const wordList = new Intl.ListFormat('en-GB');

  // A warning about the ones `tab` needs that the game doesn't have, or null
  function missingCommands(panel, tab) {
    const { experience, me } = panel.data;
    const missing = experience.missingCommands.filter((name) => tab === 'overview' || NEEDED_COMMANDS[name].tabs.includes(tab));
    if (!missing.length) return null;
    const one = missing.length === 1;
    const [them, are] = one ? ['it', "isn't"] : ['them', "aren't"];
    return callout(
      'warning',
      'alert',
      `This game is missing ${one ? 'a command' : 'commands'} that the web panel needs`,
      element(
        'p',
        {},
        element('strong', { text: wordList.format(missing) }),
        ` ${are} in the game, or turned off. The web panel won't work properly without ${them}: it goes by ${one ? 'this command' : 'these commands'} to know which staff can ${wordList.format(missing.map((name) => NEEDED_COMMANDS[name].does))}, so right now only the experience's owner can do that here.`
      ),
      element('p', {
        text: me.permissions.manageConnection
          ? `To fix it, put ${them} back into SRX_Commands in your game (every SRX model comes with ${them}), without ExecutableCommand set to false, and publish it.`
          : `Let the experience's owner know, so they can put ${them} back.`,
      })
    );
  }

  // ---------- overview ----------

  function setupNotice(panel) {
    const owner = panel.data.me.permissions.manageConnection;
    return element(
      'div',
      { class: 'srx-card srx-setup' },
      element('h2', { class: 'srx-section-title', text: 'Waiting for your game' }),
      muted(
        owner
          ? 'No game server has connected yet. Put the connection key in the WebSettings of SRXAdminSettings, turn on Allow HTTP Requests and publish the game. If you no longer have the key, create a new one in Settings.'
          : "No game server has connected yet. Once the experience's owner sets up the connection, servers show up here."
      ),
      owner ? appLink(experienceUrl(panel.universeId, 'settings'), { class: 'srx-button srx-button-small' }, icon('settings', 16), 'Settings') : null
    );
  }

  // What only SRX 3.5 and newer have, by a web action that games with it can run
  const FEATURE_ACTIONS = { notes: 'addNote', deleteNotes: 'deleteNote', tickets: 'answerTicket' };
  const hasFeature = (panel, feature) => panel.data.experience.actions.includes(FEATURE_ACTIONS[feature]);

  function accessCard(panel) {
    const { me } = panel.data;
    const labels = {
      ban: 'Ban',
      unban: 'Unban',
      kick: 'Kick',
      warn: 'Warn',
      announce: 'Announce',
      setRank: 'Change ranks',
      manageInfractions: 'Delete infractions',
      deleteLogs: 'Delete logs',
      notes: 'See and write notes',
      deleteNotes: "Delete everyone's notes",
      tickets: 'Answer help tickets',
      manageConnection: 'Manage the connection',
    };
    // An owner can do everything their game has, so what they can't do isn't listed
    const listed = Object.entries(labels).filter(([key]) => !FEATURE_ACTIONS[key] || me.permissions[key] || (me.role !== 'owner' && hasFeature(panel, key)));
    return card(
      element('p', { class: 'srx-access-rank' }, 'You have the ', rankChip(me.rankName, me.rankColour), me.role === 'owner' ? " rank as the experience's owner." : ' rank.'),
      element(
        'ul',
        { class: 'srx-permissions' },
        listed.map(([key, label]) =>
          element('li', { class: me.permissions[key] ? 'srx-yes' : 'srx-no' }, icon(me.permissions[key] ? 'check' : 'close', 16), element('span', { text: label }))
        )
      )
    );
  }

  function announceForm(panel) {
    const message = textField('message', 'Message', {
      multiline: true,
      maxLength: LIMITS.message,
      required: true,
      placeholder: 'Shown to everyone in every server',
      hint: "It goes through Roblox's text filter before anyone sees it.",
    });
    return actionForm(panel, 'announce', [message], 'Send announcement', { iconName: 'megaphone' });
  }

  function renderOverview({ panel, content }) {
    const stats = element('div', { class: 'srx-stats' });
    const servers = element('div');
    const staff = element('div', { class: 'srx-card' });
    let staffShown = null;
    const update = ({ experience }) => {
      fill(
        stats,
        stat('server', 'Servers', numbers.format(experience.servers.length)),
        stat('users', 'Players', numbers.format(experience.playerCount)),
        stat('shield', 'Staff online', numbers.format(experience.staffOnline.length)),
        stat('clock', 'Last heartbeat', experience.lastHeartbeatAt ? shortAgo(experience.lastHeartbeatAt) : 'Never')
      );
      fill(servers, experience.servers.length ? serversTable(experience.servers) : card(muted('No game servers are running right now.')));
      // Only when it changed, so its links keep the focus
      const online = JSON.stringify(experience.staffOnline);
      if (online !== staffShown) fill(staff, staffList(panel, experience.staffOnline));
      staffShown = online;
    };
    update(panel.data);
    panel.onData(update);

    const { experience, me } = panel.data;
    fill(
      content,
      experience.lastHeartbeatAt ? null : setupNotice(panel),
      missingCommands(panel, 'overview'),
      stats,
      section('Game servers', servers),
      section('Staff online', staff),
      me.permissions.announce ? section('Announcement', announceForm(panel)) : null,
      section('Your access', accessCard(panel))
    );
  }

  // ---------- bans ----------

  function banItem(panel, ban, reload) {
    const name = ban.displayName || ban.username || `#${ban.userId}`;
    return element(
      'li',
      { class: 'srx-ban' },
      avatar(ban.avatarUrl, name, 'srx-avatar'),
      element(
        'div',
        { class: 'srx-ban-main' },
        element(
          'div',
          { class: 'srx-ban-head' },
          element('strong', { text: name }),
          userLink(panel, ban.userId, ban.username),
          badge(lengthText(ban.durationSeconds), ban.durationSeconds ? 'warning' : 'danger'),
          ban.excludeAltAccounts ? badge('Alts not banned', 'muted') : null
        ),
        ban.displayReason ? element('p', { class: 'srx-ban-reason', text: ban.displayReason }) : null,
        ban.privateReason
          ? element('p', { class: 'srx-ban-private' }, element('span', { class: 'srx-label-inline', text: 'Private notes: ' }), ban.privateReason)
          : null,
        element(
          'p',
          { class: 'srx-muted srx-small' },
          'Banned ',
          when(ban.startTime),
          ban.staff ? [' by ', userLink(panel, ban.staff.userId, ban.staff.username)] : null,
          ban.expiresAt ? [' · ends ', when(ban.expiresAt)] : null
        )
      ),
      panel.data.me.permissions.unban
        ? button('Unban', { small: true, 'aria-label': `Unban ${name}`, onClick: () => moderate(panel, 'unban', ban, reload) })
        : null
    );
  }

  function renderBans({ panel, content, scope }) {
    const list = element('ul', { class: 'srx-list' });
    const status = element('div');
    const pending = element('ul', { class: 'srx-list' });
    const pendingSection = section('Waiting for a game server', pending);
    const source = element('p', { class: 'srx-muted srx-small' });
    const more = button('Load more', { small: true, hidden: true });
    let cursor = null;
    pendingSection.hidden = true;

    async function load(reset) {
      if (reset) cursor = null;
      const count = list.children.length;
      more.disabled = true;
      if (reset) fill(status, loading('Loading bans…'));
      try {
        const data = await api(`/experiences/${panel.universeId}/bans${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
        if (!scope.alive) return;
        const items = data.bans.map((ban) => banItem(panel, ban, () => load(true)));
        if (reset) fill(list, items);
        else list.append(...items);
        cursor = data.nextCursor;
        more.hidden = !cursor;
        fill(pending, data.pending.map((action) => actionItem(panel, action)));
        pendingSection.hidden = !data.pending.length;
        source.textContent =
          data.source === 'roblox'
            ? 'From Roblox, through your Open Cloud key.'
            : 'Worked out from the SRX records, which your game servers keep up to date.';
        fill(status, data.warning ? alertBox(data.warning, 'warning') : null, list.children.length ? null : card(muted('Nobody is banned.')));
      } catch (err) {
        if (!scope.alive) return;
        // Older ones are loaded from the end of the list, where nobody sees what's above it
        if (reset) fill(status, alertBox(err.message, 'error'));
        else toast(err.message, 'error');
      }
      more.disabled = false;
      if (!reset) focusAdded(list, count, more);
    }

    more.addEventListener('click', () => load(false));
    const { permissions } = panel.data.me;
    fill(
      content,
      missingCommands(panel, 'bans'),
      permissions.ban
        ? section('Ban a player', actionForm(panel, 'ban', banFields(panel), 'Ban player', { kind: 'danger', iconName: 'ban', onSent: () => load(true) }))
        : null,
      pendingSection,
      section(
        'Active bans',
        element('div', { class: 'srx-section-tools' }, source, button('Refresh', { small: true, iconName: 'refresh', onClick: () => load(true) })),
        status,
        list,
        more
      )
    );
    load(true);
  }

  // ---------- user lookup ----------

  const BAN_SOURCES = { roblox: 'From Roblox', game: 'From a game server', srx: 'From the SRX records' };

  function banStatus(ban, source) {
    const from = element('span', { class: 'srx-muted srx-small', text: BAN_SOURCES[source] ?? '' });
    if (!ban) {
      return element('div', { class: 'srx-ban-status srx-ban-status-clear' }, icon('check', 18), element('strong', { text: 'Not banned' }), from);
    }
    return element(
      'div',
      { class: 'srx-ban-status srx-ban-status-banned' },
      element(
        'div',
        { class: 'srx-ban-status-head' },
        icon('ban', 18),
        element('strong', { text: ban.durationSeconds ? `Banned for ${lengthText(ban.durationSeconds)}` : 'Banned permanently' }),
        from
      ),
      ban.displayReason ? element('p', { text: ban.displayReason }) : null,
      ban.privateReason
        ? element('p', { class: 'srx-ban-private' }, element('span', { class: 'srx-label-inline', text: 'Private notes: ' }), ban.privateReason)
        : null,
      ban.startTime || ban.expiresAt
        ? element('p', { class: 'srx-muted srx-small' }, ban.startTime ? ['Since ', when(ban.startTime)] : null, ban.expiresAt ? [' · ends ', when(ban.expiresAt)] : null)
        : null
    );
  }

  function profileCard(panel, data, reload) {
    const { user, ban, rank, online } = data;
    const refresh = button('Refresh from game', { small: true, iconName: 'refresh' });
    refresh.addEventListener('click', async () => {
      refresh.disabled = true;
      try {
        done(SENT.lookup, await sendAction(panel, 'lookup', { target: String(user.userId) }));
      } catch (err) {
        toast(err.message, 'error');
      }
      refresh.disabled = false;
    });
    const actions = data.owner
      ? muted("This is the experience's owner, who can't be moderated.")
      : moderationButtons(panel, user, { banned: Boolean(ban), onSent: reload });
    return element(
      'article',
      { class: 'srx-card srx-profile' },
      avatar(user.avatarUrl, user.displayName, 'srx-profile-avatar'),
      element(
        'div',
        { class: 'srx-profile-main' },
        element('div', { class: 'srx-profile-names' }, element('h2', { text: user.displayName }), element('span', { class: 'srx-muted', text: `@${user.username}` })),
        element(
          'dl',
          { class: 'srx-facts' },
          fact('User ID', element('span', { class: 'srx-mono', text: String(user.userId) })),
          fact('Joined Roblox', user.created ? days.format(new Date(user.created)) : '—'),
          fact('Rank', rank ? rankChip(rank.name, rank.colour) : '—'),
          fact('In game', online ? `In server ${shortJob(online.jobId)}` : 'Not in a server')
        ),
        banStatus(ban, data.banSource),
        element('div', { class: 'srx-actions' }, actions, refresh, robloxProfile(user.userId, 'Roblox profile')),
        rankChange(panel, data)
      )
    );
  }

  // Changing a player's SRX rank, like SetRank in-game: players with your rank or lower can be given any rank lower than
  // yours
  function rankChange(panel, data) {
    const { experience, me } = panel.data;
    if (data.owner || !me.permissions.setRank) return null;
    if (!experience.actions.includes('setRank')) return muted('Update SRX to 3.2 to change ranks here.');
    if (data.rank && data.rank.id > me.rankId) return muted("Their rank is higher than yours, so you can't change it.");
    const ranks = experience.ranks.filter((rank) => rank.id < me.rankId).sort((a, b) => b.id - a.id);
    if (!ranks.length) return muted('There are no ranks lower than yours to give.');

    let current = data.rank?.id ?? null;
    const listed = ranks.some((rank) => rank.id === current);
    const id = nextId('rank');
    const select = element(
      'select',
      { id, class: 'srx-input srx-select', 'aria-describedby': `${id}-hint` },
      listed ? null : element('option', { value: '', text: 'Choose a rank', disabled: true, selected: true }),
      ranks.map((rank) => element('option', { value: String(rank.id), text: rank.name, selected: rank.id === current }))
    );
    const change = button('Change rank', { kind: 'primary', iconName: 'shield' });
    // Only once a different rank is picked
    const sync = () => {
      change.disabled = select.value === '' || Number(select.value) === current;
    };
    select.addEventListener('change', sync);
    sync();
    change.addEventListener('click', async () => {
      const rankId = Number(select.value);
      change.disabled = true;
      try {
        done(SENT.setRank, await sendAction(panel, 'setRank', { target: String(data.user.userId), rankId }));
        current = rankId;
      } catch (err) {
        toast(err.message, 'error');
      }
      sync();
    });
    return element(
      'div',
      { class: 'srx-field' },
      element('label', { for: id, class: 'srx-label', text: 'Change rank' }),
      element('div', { class: 'srx-rank-change-row' }, select, change),
      element('p', {
        id: `${id}-hint`,
        class: 'srx-hint',
        text: experience.saveRanks
          ? "Applies straight away if they're in a server, and is kept for their next visits. Rank binds (groups, game passes, ...) still come first."
          : "Applies straight away if they're in a server, until they leave (SaveRanks is off).",
      })
    );
  }

  async function deleteInfraction(panel, item, onDeleted) {
    const result = await openDialog({
      title: `Delete this ${item.type === 'Warn' ? 'warning' : String(item.type).toLowerCase()}?`,
      intro: "It's removed from the SRX records and from your game. This can't be undone.",
      submitLabel: 'Delete',
      submitKind: 'danger',
      onSubmit: () => api(`/experiences/${panel.universeId}/infractions/${encodeURIComponent(item.id)}`, { method: 'DELETE' }),
    });
    if (!result) return;
    done('Infraction deleted.', result);
    onDeleted();
  }

  const INFRACTION_SOURCES = { web: ' · from the web panel', import: ' · from a backup' };

  // `person` is who got it, unless it's on their own page. `onDeleted` is told once it's been deleted.
  function infractionItem(panel, item, onDeleted, person = null) {
    const by = item.staffId ? userLink(panel, item.staffId, item.staffName) : 'SRX (automatic)';
    const duration = item.duration && item.duration !== 'Not Applicable' ? `${item.duration} · ` : '';
    return element(
      'li',
      { class: 'srx-infraction' },
      badge(item.type, TYPE_KINDS[item.type] ?? 'muted'),
      element(
        'div',
        { class: 'srx-infraction-main' },
        person,
        element('p', { class: 'srx-infraction-reason', text: item.reason || 'No reason given' }),
        element('p', { class: 'srx-muted srx-small' }, `${duration}By `, by, ' · ', when(item.time * 1000), INFRACTION_SOURCES[item.source])
      ),
      panel.data.me.permissions.manageInfractions && item.deletable
        ? button('Delete', { small: true, kind: 'danger', iconName: 'trash', 'aria-label': `Delete the ${item.type} infraction`, onClick: () => deleteInfraction(panel, item, onDeleted) })
        : null
    );
  }

  function infractionList(panel, data, reload) {
    const note = muted(
      data.infractionSource === 'datastore' ? "Read from your game's DataStore just now." : 'From the SRX records, which your game servers keep up to date.'
    );
    if (!data.infractions.length) return [card(muted('No infractions.')), note];
    return [element('ul', { class: 'srx-list' }, data.infractions.map((item) => infractionItem(panel, item, reload))), note];
  }

  // Games' own commands can make other types
  const INFRACTION_TYPES = [
    { id: 'Warn', label: 'Warnings' },
    { id: 'Kick', label: 'Kicks' },
    { id: 'Ban', label: 'Bans' },
    { id: 'Unban', label: 'Unbans' },
    { id: 'Other', label: 'Other' },
  ];

  // Everyone's infractions, newest first
  function renderInfractions({ panel, content, scope }) {
    const { permissions } = panel.data.me;
    // Kept while the panel is open, so they're still there after looking someone up
    const filters = (panel.memory.infractions ??= { types: new Set(INFRACTION_TYPES.map((type) => type.id)), user: '' });
    const list = element('ul', { class: 'srx-list' });
    const status = element('div');
    const more = button('Load more', { small: true, hidden: true, onClick: () => load(false) });
    let cursor = null;
    let generation = 0;

    const search = textField('user', 'Player or staff member', {
      type: 'search',
      value: filters.user,
      placeholder: 'Username or user ID',
      extra: { pattern: '[A-Za-z0-9_]{3,20}|[0-9]{1,20}', title: 'A Roblox username or user ID', spellcheck: 'false' },
    });
    const find = element('form', { class: 'srx-log-filter-row srx-log-search', role: 'search' }, search.node, button('Find', { iconName: 'search', type: 'submit' }));

    // Shows what someone got and gave (or everyone's again, for "")
    function showOnly(user) {
      search.input.value = user;
      if (user === filters.user) return;
      filters.user = user;
      load(true);
    }
    find.addEventListener('submit', (event) => {
      event.preventDefault();
      showOnly(search.value());
    });
    // Emptying the box is enough to see everyone's again
    search.input.addEventListener('input', () => {
      if (!search.value()) showOnly('');
    });

    function itemNode(item) {
      const { userId, username } = item.user;
      const node = infractionItem(
        panel,
        item,
        () => {
          // Its button is gone with it
          const beside = node.nextElementSibling ?? node.previousElementSibling;
          node.remove();
          (beside?.querySelector('.srx-button-danger') ?? beside?.querySelector('a') ?? search.input).focus();
          if (!list.children.length) load(true);
        },
        personChip(panel, item.user, 'infractions', () => {
          // A username that's only digits would be taken for a user ID
          showOnly(username && !/^\d+$/.test(username) ? username : String(userId));
          search.input.focus();
        })
      );
      return node;
    }

    async function load(reset) {
      if (reset) {
        generation += 1;
        cursor = null;
        more.hidden = true;
        list.replaceChildren();
        fill(status, loading('Loading infractions…'));
      }
      const mine = generation;
      const count = list.children.length;
      more.disabled = true;
      const params = new URLSearchParams();
      if (filters.types.size < INFRACTION_TYPES.length) params.set('type', [...filters.types].join(','));
      if (filters.user) params.set('user', filters.user);
      const filtered = params.has('type') || params.has('user');
      if (cursor) params.set('before', cursor);
      try {
        const data = await api(`/experiences/${panel.universeId}/infractions?${params}`);
        if (!scope.alive || mine !== generation) return;
        list.append(...data.infractions.map(itemNode));
        cursor = data.nextCursor;
        more.hidden = !cursor;
        fill(status, list.children.length ? null : card(muted(filtered ? 'No infractions match these filters.' : 'Nobody has any infractions yet.')));
      } catch (err) {
        if (!scope.alive || mine !== generation) return;
        if (reset) fill(status, alertBox(err.message, 'error'));
        else toast(err.message, 'error');
      }
      more.disabled = false;
      if (!reset) focusAdded(list, count, more);
    }

    fill(
      content,
      missingCommands(panel, 'infractions'),
      permissions.warn
        ? section(
            'Warn a player',
            actionForm(panel, 'warn', [targetField(), reasonField('Reason', 'They see it the next time they are in game.')], 'Send warning', { iconName: 'alert', onSent: () => load(true) })
          )
        : null,
      section('Filters', element('div', { class: 'srx-card srx-log-filters' }, toggleGroup('Types', INFRACTION_TYPES, filters.types, () => load(true)), find)),
      section(
        'Infractions',
        element(
          'div',
          { class: 'srx-section-tools' },
          muted('Newest first, from the SRX records. Ones from before the web panel was connected only show up once their player has been looked up.'),
          button('Refresh', { small: true, iconName: 'refresh', onClick: () => load(true) })
        ),
        permissions.manageInfractions ? element('p', { class: 'srx-muted srx-small', text: 'Only warnings can be deleted. Kicks, bans and unbans stay on record.' }) : null,
        status,
        list,
        more
      )
    );
    load(true);
  }

  // ---------- staff notes ----------

  const TEXT_SOURCES = { game: ' · in the game', datastore: ' · in the game', web: ' · on the web panel', discord: ' · from Discord', import: ' · from a backup' };

  // Something a staff member wrote: a note about a player, or an answer to a help ticket. `more` comes under the text, and
  // `end` goes at the end of it.
  function writtenItem(panel, { text, staff, at, source }, { more = null, end = null } = {}) {
    return element(
      'li',
      { class: 'srx-note' },
      element(
        'div',
        { class: 'srx-note-main' },
        element('p', { class: 'srx-note-text', text }),
        more,
        element('p', { class: 'srx-muted srx-small' }, 'By ', personLink(panel, staff), ' · ', when(at), TEXT_SOURCES[source])
      ),
      end
    );
  }

  // What staff wrote about a player, with a form to add to it. Adding and deleting only change the list.
  function notesSection(panel, { user, notes }, scope) {
    const path = `/experiences/${panel.universeId}/users/${user.userId}/notes`;
    const list = liveList((note) => {
      const staff = { userId: note.staffId, username: note.staffName };
      const label = note.own ? 'Delete your note' : `Delete the note by ${personName(staff)}`;
      const canDelete = note.own || panel.data.me.permissions.deleteNotes;
      return writtenItem(panel, { ...note, staff, at: note.time * 1000 }, {
        end: canDelete ? button('Delete', { small: true, kind: 'danger', iconName: 'trash', 'aria-label': label, onClick: () => deleteNote(note) }) : null,
      });
    });
    const empty = card(muted('No notes yet.'));
    const text = textField('text', 'New note', {
      multiline: true,
      maxLength: LIMITS.note,
      required: true,
      placeholder: 'What other staff should know about them',
    });
    const draft = keepDraft(panel, `note:${user.userId}`, text);
    const submit = button('Add note', { kind: 'primary', iconName: 'plus', type: 'submit' });
    const form = element('form', { class: 'srx-form' }, text.node, element('div', { class: 'srx-form-actions' }, submit));

    function show() {
      list.show(notes);
      empty.hidden = notes.length > 0;
    }

    // Adds one to the list that's on the page now: they can have left and come back while it was sent
    const lists = (panel.memory.notes ??= new Map());
    lists.set(user.userId, (note) => {
      notes = [note, ...notes.filter((item) => item.id !== note.id)];
      show();
    });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const typed = text.value();
      submit.disabled = true;
      draft.take();
      try {
        const result = await api(path, { method: 'POST', body: { text: typed } });
        done(SENT.addNote, result);
        // Unless they went on typing
        if (text.value() === typed) text.set('');
        lists.get(user.userId)(result.note);
      } catch (err) {
        draft.putBack(typed);
        toast(err.message, 'error');
      }
      submit.disabled = false;
      // Disabling it took the focus away
      if (scope.alive && document.activeElement === document.body) submit.focus();
    });

    async function deleteNote(note) {
      let gone = false;
      const result = await openDialog({
        title: 'Delete this note?',
        intro: "It's removed from the SRX records and from your game. This can't be undone.",
        submitLabel: 'Delete',
        submitKind: 'danger',
        onSubmit: () =>
          api(`${path}/${encodeURIComponent(note.id)}`, { method: 'DELETE' }).catch((err) => {
            gone = err.status === 404;
            throw err;
          }),
      });
      if (result) done(SENT.deleteNote, result);
      if (!scope.alive || !(result || gone)) return;
      const index = notes.findIndex((item) => item.id === note.id);
      notes = notes.filter((item) => item.id !== note.id);
      show();
      // Its button is gone with it
      const beside = list.node.children[Math.min(index, notes.length - 1)];
      (beside?.querySelector('button') ?? beside?.querySelector('a') ?? submit).focus();
    }

    show();
    const node = section('Staff notes', muted('Only staff can see these, here and on the panel in the game.'), form, empty, list.node);
    node.classList.add('srx-notes');
    return node;
  }

  // Forms that links to a player's page can open (?do=)
  const LINKED_FORMS = ['warn', 'kick', 'ban'];

  // Opens the form a link asked for on top of a player's page (`box`), once
  function openLinkedForm(panel, type, data, box, reload) {
    forgetParam('do');
    // The page says so when it's the experience's owner, who can't be moderated
    if (!LINKED_FORMS.includes(type) || data.owner) return;
    if (!panel.data.me.permissions[type]) {
      toast(`Your rank can't ${type} players in this experience.`, 'warning');
      return;
    }
    const intro = type === 'ban' && data.ban ? replacesBan(data.ban) : null;
    // So the focus goes back to its button once it's closed
    box.querySelector(`[data-do="${type}"]`)?.focus({ preventScroll: true });
    moderate(panel, type, data.user, reload, intro);
  }

  // `form` is the one to open once they've loaded
  async function loadUser(panel, query, box, scope, form = null) {
    if (!LOOKUP.test(query)) {
      fill(box, alertBox('Enter a Roblox username (3 to 20 letters, numbers or underscores) or a user ID.', 'error'));
      return;
    }
    fill(box, loading('Looking them up…'));
    let data;
    try {
      data = await api(`/experiences/${panel.universeId}/users/${encodeURIComponent(query)}`);
    } catch (err) {
      if (scope.alive) fill(box, errorCard(err, () => loadUser(panel, query, box, scope, form)));
      return;
    }
    if (!scope.alive) return;
    const reload = () => loadUser(panel, query, box, scope);
    fill(
      box,
      profileCard(panel, data, reload),
      data.notes ? notesSection(panel, data, scope) : null,
      data.warning ? alertBox(data.warning, 'warning') : null,
      section('Infractions', infractionList(panel, data, reload))
    );
    if (form) openLinkedForm(panel, form, data, box, reload);
  }

  function renderLookup({ panel, content, scope, route: next }) {
    const query = textField('user', 'Username or user ID', {
      required: true,
      value: next.user ?? '',
      placeholder: 'builderman or 156',
      extra: { pattern: '[A-Za-z0-9_]{3,20}|[0-9]{1,20}', title: 'A Roblox username or user ID', spellcheck: 'false' },
    });
    const form = element('form', { class: 'srx-search', role: 'search' }, query.node, button('Look up', { kind: 'primary', iconName: 'search', type: 'submit' }));
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      navigate(experienceUrl(panel.universeId, 'users', { user: query.value() }));
    });
    const result = element('div', { class: 'srx-lookup' });
    fill(content, missingCommands(panel, 'users'), section('Find a player', form), result);
    if (next.user) loadUser(panel, next.user, result, scope, next.form);
    else fill(result, card(muted('Look up a player to see their ban and infractions, and to warn, kick or ban them.')));
  }

  // ---------- help tickets ----------

  const TICKET_LISTS = [
    { id: 'open', about: 'Reports that players sent in the game, newest first.', none: 'There are no open tickets. When a player reports someone in the game, it shows up here.' },
    { id: 'closed', about: 'Tickets are deleted 30 days after they were closed. Newest first.', none: 'No tickets were closed in the last 30 days.' },
  ];
  // How an answer is doing until a game server has it
  const ANSWER_STATES = { waiting: ['Waiting for a game server', 'muted'], failed: ['Failed', 'danger'] };
  // How often answers that are waiting are looked at again, and how many times: every 5 seconds for a minute
  const ANSWER_CHECK_EVERY = 5000;
  const ANSWER_CHECKS = 12;
  // How long the form for a ban can wait for whether they're banned already
  const BAN_CHECK_TIME = 5000;

  const ticketTitle = ({ user, target }) => `${personName(user)} reported ${personName(target)}`;
  const ticketUrl = (panel, id) => experienceUrl(panel.universeId, 'tickets', { ticket: id });

  // Leads to the ticket something was done to, for people who can see tickets
  const ticketLink = (panel, id) =>
    panel.data.me.permissions.tickets && TICKET_ID.test(id ?? '') ? [' · ', appLink(ticketUrl(panel, id), { class: 'srx-user-link', text: 'Open the ticket' })] : null;

  // A ticket in the list, all of which opens it
  function ticketItem(panel, ticket) {
    const { target, answers, closedBy } = ticket;
    const closed = ticket.status === 'closed';
    let state = answers.length ? ['Answered', 'success'] : ['New', 'accent'];
    if (answers.at(-1)?.state === 'failed') state = ['Answer failed', 'danger'];
    if (closed) state = ['Closed', 'muted'];
    return element(
      'li',
      { class: 'srx-ticket' },
      avatar(target.avatarUrl, target.username, 'srx-avatar'),
      element(
        'div',
        { class: 'srx-ticket-main' },
        element('h3', {}, appLink(ticketUrl(panel, ticket.id), { class: 'srx-ticket-link', text: ticketTitle(ticket) })),
        element('p', { class: 'srx-ticket-reason', text: ticket.reason || 'No reason given' }),
        element(
          'p',
          { class: 'srx-muted srx-small' },
          when(ticket.createdAt),
          ` · ${plural(answers.length, 'answer')}`,
          closed ? [' · closed ', when(ticket.closedAt), closedBy ? ` by ${personName(closedBy)}` : null] : null
        )
      ),
      badge(...state)
    );
  }

  function renderTicketList({ panel, content, scope }) {
    // Kept while the panel is open, so it's still the same one after opening a ticket
    const memory = (panel.memory.tickets ??= { list: 'open' });
    const list = liveList((ticket) => ticketItem(panel, ticket));
    const about = muted('');
    const status = element('div');
    const more = button('Load more', { small: true, hidden: true, onClick: () => load({ older: true }) });
    const openLabel = element('span');
    let tickets = [];
    let cursor = null;
    let generation = 0;
    let busy = false;
    // Whether there are older ones on the page than the first ones
    let extended = false;

    const drawOpen = () => {
      const open = panel.data.experience.openTickets;
      openLabel.textContent = Number.isInteger(open) ? `Open (${numbers.format(open)})` : 'Open';
    };

    // Loads the newest ones, or the next ones after those on the page (`older`). With `quiet`, what's on the page stays
    // until they're there.
    async function load({ older = false, quiet = false } = {}) {
      const mine = (generation += 1);
      const { id, about: text, none } = TICKET_LISTS.find((item) => item.id === memory.list);
      const count = tickets.length;
      busy = true;
      if (!quiet) more.disabled = true;
      if (!older && !quiet) {
        tickets = [];
        list.show(tickets);
        more.hidden = true;
        about.textContent = text;
        fill(status, loading('Loading the tickets…'));
      }
      const params = new URLSearchParams({ status: id, ...(older ? { before: cursor } : {}) });
      try {
        const data = await api(`/experiences/${panel.universeId}/tickets?${params}`);
        if (!scope.alive || mine !== generation) return;
        tickets = older ? [...tickets, ...data.tickets] : data.tickets;
        extended = older;
        cursor = data.nextCursor;
        more.hidden = !cursor;
        list.show(tickets);
        fill(status, tickets.length ? null : card(muted(none)));
        panel.update({ openTickets: data.open });
        drawOpen();
      } catch (err) {
        if (!scope.alive || mine !== generation) return;
        if (older) toast(err.message, 'error');
        else if (!quiet) fill(status, alertBox(err.message, 'error'));
      } finally {
        if (mine === generation) {
          busy = false;
          more.disabled = false;
        }
      }
      if (older) focusAdded(list.node, count, more);
    }

    // New ones show up with the panel's refresh, unless that would take the older ones away
    panel.onData(() => {
      drawOpen();
      if (!busy && !extended) load({ quiet: true });
    });
    drawOpen();
    const lists = [
      { id: 'open', label: openLabel },
      { id: 'closed', label: 'Closed' },
    ];
    fill(
      content,
      element(
        'div',
        { class: 'srx-section-tools' },
        choiceGroup('Tickets to show', lists, memory.list, (id) => {
          memory.list = id;
          load();
        }),
        button('Refresh', { small: true, iconName: 'refresh', onClick: () => load() })
      ),
      section('Help tickets', about, status, list.node, more)
    );
    load();
  }

  // Who a ticket is about, who sent it and what it says
  function ticketCard(panel, ticket, { onBan, onClose }) {
    const { user, target, closedBy } = ticket;
    const closed = ticket.status === 'closed';
    const titleId = nextId('ticket');
    const moderation = target.userId ? moderationButtons(panel, target, { onBan }) : [];
    const person = (label, who, ...more) =>
      element(
        'div',
        { class: 'srx-ticket-person' },
        element('span', { class: 'srx-label', text: label }),
        element('span', { class: 'srx-log-user' }, avatar(who.avatarUrl, who.username, 'srx-avatar srx-avatar-small'), personLink(panel, who)),
        more
      );
    return element(
      'article',
      { class: 'srx-card', 'aria-labelledby': titleId },
      element(
        'div',
        { class: 'srx-ticket-head' },
        element(
          'div',
          { class: 'srx-ticket-main' },
          element('h2', { id: titleId, class: 'srx-ticket-title', tabindex: '-1', text: ticketTitle(ticket) }),
          element(
            'p',
            { class: 'srx-ticket-facts' },
            closed ? badge('Closed', 'muted') : badge('Open', 'success'),
            element('span', { class: 'srx-muted srx-small' }, 'Sent ', when(ticket.createdAt)),
            closed
              ? element('span', { class: 'srx-muted srx-small' }, 'Closed ', when(ticket.closedAt), closedBy ? [' by ', personLink(panel, closedBy)] : null)
              : null
          )
        ),
        closed ? null : button('Close ticket', { small: true, iconName: 'check', onClick: onClose })
      ),
      element(
        'div',
        { class: 'srx-ticket-people' },
        person(
          'Reported player',
          target,
          moderation.length ? element('div', { class: 'srx-actions', role: 'group', 'aria-label': `Moderate ${personName(target)}` }, moderation) : null
        ),
        person('Sent by', user)
      ),
      element('dl', { class: 'srx-ticket-texts' }, fact('Reason', ticket.reason || '—'), fact('Evidence', ticket.evidence || '—'), fact('Notes', ticket.notes || '—'))
    );
  }

  function answerItem(panel, answer) {
    const { shown, state, error } = answer;
    return writtenItem(panel, answer, {
      more: [
        shown ? element('p', { class: 'srx-note-text srx-muted srx-small', text: `Shown in-game as “${shown}”` }) : null,
        state === 'failed' ? element('p', { class: 'srx-error-text srx-small', text: error ? `It couldn't be sent: ${error}` : "It couldn't be sent." }) : null,
      ],
      end: Object.hasOwn(ANSWER_STATES, state) ? badge(...ANSWER_STATES[state]) : null,
    });
  }

  // A ticket with its answers, and a form to add one. Everything on it is only drawn again when it changes, so it can be
  // refreshed while someone types.
  function renderTicket({ panel, content, scope, route: next }) {
    const path = `/experiences/${panel.universeId}/tickets/${next.ticket}`;
    const box = element('div', { class: 'srx-ticket-page' });
    fill(content, element('div', {}, appLink(experienceUrl(panel.universeId, 'tickets'), { class: 'srx-back' }, icon('back', 16), 'All tickets')), box);
    if (!TICKET_ID.test(next.ticket)) {
      fill(box, alertBox("There's no ticket at this address.", 'error'));
      return;
    }

    const about = element('div');
    const answers = liveList((answer) => answerItem(panel, answer));
    const empty = card(muted('No answers yet.'));
    const progress = element('p', { class: 'srx-ticket-progress srx-muted srx-small', role: 'status' });
    const over = muted('');
    const text = textField('text', 'Your answer', {
      multiline: true,
      maxLength: LIMITS.answer,
      required: true,
      hint: "They see it in the game, or when they join next. They can't write back.",
    });
    const draft = keepDraft(panel, `answer:${next.ticket.toUpperCase()}`, text);
    const submit = button('Send answer', { kind: 'primary', iconName: 'send', type: 'submit' });
    const form = element('form', { class: 'srx-form' }, text.node, element('div', { class: 'srx-form-actions' }, submit));
    let ticket = null;
    let drawn = null;
    let generation = 0;
    let busy = false;
    // How many more times to look at the answers that are waiting
    let checks = 0;

    function draw(latest) {
      if (!ticket) {
        fill(box, about, section('Answers', empty, answers.node, progress, over, form));
        setTitle(`${ticketTitle(latest)} · ${panel.data.experience.name}`);
      }
      ticket = latest;
      const { answers: given, ...rest } = ticket;
      if (drawn !== JSON.stringify(rest)) {
        const focused = about.contains(document.activeElement);
        fill(about, ticketCard(panel, ticket, { onBan: ban, onClose: close }));
        if (focused) about.querySelector('h2').focus({ preventScroll: true });
      }
      drawn = JSON.stringify(rest);
      for (const time of about.querySelectorAll('time')) time.textContent = relative(time.dateTime);
      answers.show(given);
      empty.hidden = given.length > 0;

      const waiting = given.some(({ state }) => state === 'waiting');
      if (!waiting) checks = 0;
      if (waiting) progress.textContent = checks ? 'Waiting for a game server. This updates by itself.' : 'Still waiting for a game server. The answer goes out as soon as one picks it up.';
      else if (progress.textContent) progress.textContent = given.at(-1)?.state === 'failed' ? "The answer couldn't be sent." : 'The answer was sent.';
      drawForm();
    }

    function drawForm() {
      const { status, answers: given } = ticket;
      if (status === 'closed') over.textContent = "This ticket is closed, so it can't be answered any more.";
      else over.textContent = given.length < LIMITS.answers ? '' : `This ticket has ${plural(given.length, 'answer')}, and that's as many as fit.`;
      over.hidden = !over.textContent;
      // What's been typed stays, even when it can't be sent any more
      form.hidden = !over.hidden && !text.value();
    }

    // Asks the website for the ticket or to change it, and draws it as it is then. What comes back after something newer was
    // asked for is out of date, so that isn't drawn.
    async function ask(work) {
      const mine = (generation += 1);
      busy = true;
      try {
        const result = await work();
        if (scope.alive && mine === generation) draw(result.ticket);
        return result;
      } finally {
        if (mine === generation) busy = false;
      }
    }

    async function load() {
      // "Try again" goes away, and the focus with it
      const retried = !ticket && box.contains(document.activeElement);
      if (!ticket) {
        fill(box, loading('Loading the ticket…'));
        checks = ANSWER_CHECKS;
      }
      try {
        await ask(() => api(path));
      } catch (err) {
        // What's there stays when it can't be refreshed
        if (!scope.alive || ticket) return;
        // Nothing is waiting for an answer, so it isn't loaded again by itself
        checks = 0;
        fill(box, errorCard(err, err.status === 404 ? null : load));
      }
      if (retried && document.activeElement === document.body) box.querySelector('h2, button')?.focus({ preventScroll: true });
    }

    // Someone else can have banned them for the same thing by now, which the ticket doesn't say, so they're looked up first.
    // When that doesn't work or takes too long, the form opens without it.
    async function ban({ currentTarget: control }) {
      const { target } = ticket;
      const unknown = "It couldn't be checked whether they're banned already. If they are, this ban takes the place of that one.";
      control.disabled = true;
      const intro = await Promise.race([
        api(`/experiences/${panel.universeId}/users/${target.userId}`).then(
          (data) => (data.ban ? replacesBan(data.ban) : null),
          () => unknown
        ),
        new Promise((resolve) => setTimeout(resolve, BAN_CHECK_TIME, unknown)),
      ]);
      control.disabled = false;
      // Not on top of another tab, or of something else they opened while it took a while
      if (!scope.alive || document.querySelector('dialog')) return;
      // Disabling it took the focus away
      if (document.activeElement === document.body) control.focus({ preventScroll: true });
      moderate(panel, 'ban', target, null, intro);
    }

    async function close() {
      let tried = false;
      const result = await openDialog({
        title: 'Close this ticket?',
        intro: "It can't be answered or opened again after that. It stays here for another 30 days.",
        body: text.value() ? alertBox("You've typed an answer that you haven't sent yet.", 'warning') : [],
        submitLabel: 'Close ticket',
        onSubmit: () => {
          tried = true;
          return ask(() => api(`${path}/close`, { method: 'POST' }));
        },
      });
      if (result) {
        done(SENT.closeTicket, result);
        panel.refresh();
      } else if (tried && scope.alive) {
        // Someone else may have closed it
        await load();
      }
      // Its button is gone with it
      if (tried && document.activeElement === document.body) about.querySelector('h2')?.focus({ preventScroll: true });
    }

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const typed = text.value();
      submit.disabled = true;
      checks = ANSWER_CHECKS;
      draft.take();
      try {
        done(SENT.answerTicket, await ask(() => api(`${path}/answers`, { method: 'POST', body: { text: typed } })));
        // Unless they went on typing
        if (text.value() === typed) text.set('');
        drawForm();
        // They can have left and come back while it was sent: the ticket that's on the page now shows it then
        if (!scope.alive) panel.refresh();
      } catch (err) {
        draft.putBack(typed);
        toast(err.message, 'error');
        // Someone else may have answered or closed it
        if (scope.alive) load();
      }
      submit.disabled = false;
      // Disabling it took the focus away
      if (document.activeElement === document.body) (form.hidden ? about.querySelector('h2') : submit)?.focus({ preventScroll: true });
    });

    scope.every(ANSWER_CHECK_EVERY, () => {
      if (!checks || busy || document.hidden) return;
      checks -= 1;
      load();
    });
    // Others can answer and close it too
    panel.onData(() => {
      if (ticket && !busy) load();
    });
    load();
  }

  // The list of tickets, or the one in the address
  function renderTickets(context) {
    if (context.route.ticket) renderTicket(context);
    else renderTicketList(context);
  }

  // ---------- commands ----------

  // Cross-server commands that have a place of their own on the panel, and where it is
  const COMMAND_PLACES = new Map([
    ['ban', { tab: 'bans', text: 'Ban players from the Bans tab, or from their profile in User lookup.' }],
    ['unban', { tab: 'users', text: 'Unban players from their profile in User lookup, or from the Bans tab.' }],
    ['kick', { tab: 'users', text: 'Kick players from their profile in User lookup.' }],
    ['warn', { tab: 'infractions', text: 'Warn players from the Infractions tab, or from their profile in User lookup.' }],
    ['setrank', { tab: 'users', text: "Change a player's rank from their profile in User lookup." }],
    ['globalannounce', { tab: 'overview', text: 'Make announcements from the Overview tab.' }],
  ]);
  // Text parameters that get a bigger box
  const LONG_PARAM = /MESSAGE|REASON|NOTES/i;

  // A form field for a parameter of a command: a player by username or user ID, or text
  function paramField(param) {
    const label = `${paramLabel(param.name)}${param.required ? ' (required)' : ''}`;
    const hint = param.description || undefined;
    if (!param.user) {
      return textField(param.name, label, { multiline: LONG_PARAM.test(param.name), maxLength: LIMITS.arg, required: param.required, hint });
    }
    const field = textField(param.name, label, {
      required: param.required,
      placeholder: 'Username or user ID',
      hint,
      extra: { pattern: '[A-Za-z0-9_]{3,20}|[0-9]{1,20}', title: 'A Roblox username or user ID', spellcheck: 'false' },
    });
    // In-game, "all" is everyone in the server
    field.input.addEventListener('input', () => {
      field.input.setCustomValidity(field.value().toLowerCase() === 'all' ? "Enter one player. Commands from the web panel can't be run on everyone." : '');
    });
    return field;
  }

  function runCommand(panel, command) {
    return openDialog({
      title: `Run ${command.name}`,
      intro: command.description || null,
      fields: withPresets(panel, command.name, command.params.map(paramField)),
      submitLabel: `Run ${command.name}`,
      onSubmit: async (fieldValues) => {
        const args = Object.fromEntries(Object.entries(fieldValues).filter(([, value]) => value !== ''));
        const result = await sendAction(panel, 'command', { command: command.name, args });
        done(`${command.name} sent.`, result);
        return result;
      },
    });
  }

  // A cross-server command: what it does, the rank it needs, and where to run it (if you can)
  function commandItem(panel, command, runnable) {
    const { experience, me } = panel.data;
    const allowed = me.permissions.commands.includes(command.name);
    const rank = experience.ranks.find((item) => item.id === command.level);
    const place = COMMAND_PLACES.get(command.name.toLowerCase());
    const tab = place && TABS.find((item) => item.id === place.tab);
    let open = null;
    if (tab && allowed) {
      open = appLink(experienceUrl(panel.universeId, tab.id), { class: 'srx-button srx-button-small' }, icon(tab.icon, 16), tab.label);
    } else if (!place && allowed && runnable) {
      open = button('Run', { small: true, kind: 'primary', iconName: 'arrow', 'aria-label': `Run ${command.name}`, onClick: () => runCommand(panel, command) });
    }
    return element(
      'li',
      { class: 'srx-command' },
      element(
        'div',
        { class: 'srx-command-main' },
        element('h3', { text: command.name }),
        command.description ? element('p', { class: 'srx-command-description', text: command.description }) : null,
        element(
          'p',
          { class: 'srx-command-meta' },
          element(
            'span',
            {},
            command.lockToRank ? 'Only for' : 'Needs',
            rankChip(rank?.name ?? `Rank ${command.level}`, rank?.colour),
            command.lockToRank ? null : 'or higher'
          ),
          element('span', { class: allowed ? 'srx-yes' : 'srx-no' }, icon(allowed ? 'check' : 'close', 16), allowed ? 'You can run it' : "Your rank can't run it")
        ),
        place ? element('p', { class: 'srx-muted srx-small', text: place.text }) : null
      ),
      open
    );
  }

  // The commands the game lets staff run on players in any server, which can be run from the panel too
  function renderCommands({ panel, content }) {
    const { experience } = panel.data;
    if (!experience.configured) {
      fill(
        content,
        section(
          'Cross-server commands',
          card(muted("The game hasn't sent its SRX settings yet. Its cross-server commands show up here once one of its servers has connected."))
        )
      );
      return;
    }
    const runnable = experience.actions.includes('command');
    const commands = experience.crossServerCommands;
    fill(
      content,
      section(
        'Cross-server commands',
        muted('Commands that reach players in any server, so they can be run from here too. The ones with a place of their own on the panel open it.'),
        runnable ? null : alertBox('Update SRX to 3.2 to run these here.', 'info'),
        commands.length
          ? element('ul', { class: 'srx-list' }, commands.map((command) => commandItem(panel, command, runnable)))
          : card(muted('This game has no cross-server commands.'))
      )
    );
  }

  // ---------- actions ----------

  function renderActions({ panel, content, scope }) {
    // They show what staff did, so only the experience's owner can delete them
    const owner = panel.data.me.permissions.manageConnection;
    const path = `/experiences/${panel.universeId}/actions`;
    // Notes and answers can be long, so on small screens what was done goes below the badges for games that have them
    const list = element('ul', { class: `srx-list${hasFeature(panel, 'notes') || hasFeature(panel, 'tickets') ? ' srx-long-actions' : ''}` });
    const status = element('div', {}, loading('Loading actions…'));
    // The IDs of the actions on the page, and what it was drawn from
    let shown = [];
    let drawn = null;
    let generation = 0;
    let busy = false;
    let waiting = false;

    async function load() {
      const mine = (generation += 1);
      busy = true;
      try {
        const data = await api(`${path}?limit=50`);
        if (!scope.alive || mine !== generation) return;
        const isWaiting = (action) => action.status === 'pending' || action.status === 'claimed';
        // Nothing changed, so everything keeps its place (and focus)
        if (drawn === JSON.stringify(data.actions)) {
          for (const time of list.querySelectorAll('time')) time.textContent = relative(time.dateTime);
          return;
        }
        drawn = JSON.stringify(data.actions);
        shown = data.actions.map((action) => action.id);
        fill(list, data.actions.map((action) => actionItem(panel, action, owner && !isWaiting(action) ? deleteAction : null)));
        waiting = data.actions.some(isWaiting);
        fill(
          status,
          data.actions.length ? null : card(muted('There are no recent actions.')),
          waiting ? element('p', { class: 'srx-muted srx-small', text: 'Updating every few seconds while actions are waiting for a game server.' }) : null
        );
      } catch (err) {
        if (!scope.alive || mine !== generation) return;
        // Drawn again once it works, without this
        drawn = null;
        fill(status, alertBox(err.message, 'error'));
      } finally {
        if (mine === generation) busy = false;
      }
    }

    const refresh = button('Refresh', { small: true, iconName: 'refresh', onClick: load });

    async function deleteAction(action) {
      const name = action.type === 'command' ? action.params?.command || 'Command' : ACTION_NAMES[action.type] ?? action.type;
      const target = action.targetId ? (action.targetName ? `@${action.targetName}` : `#${action.targetId}`) : null;
      let tried = false;
      const deleted = await openDialog({
        title: 'Delete this action from the list?',
        intro: [name, target, `by ${action.actor?.username ? `@${action.actor.username}` : 'unknown'}`].filter(Boolean).join(' · '),
        body: [
          muted("Only the record of it is deleted. What it did stays, and so does its own entry in the logs."),
          muted("This can't be undone. The logs will say that you deleted an action."),
        ],
        submitLabel: 'Delete',
        submitKind: 'danger',
        onSubmit: () => {
          tried = true;
          return api(`${path}/${encodeURIComponent(action.id)}`, { method: 'DELETE' });
        },
      });
      if (deleted) toast('Action deleted from the list.');
      // It can be gone when it went wrong, too, and its button with it
      if (!tried || !scope.alive) return;
      const index = shown.indexOf(action.id);
      await load();
      (list.children[index]?.querySelector('.srx-log-delete') ?? refresh).focus();
    }

    let counting = false;
    const removeText = element('span', { text: 'Delete all' });
    async function deleteFinished() {
      if (counting) return;
      counting = true;
      removeText.textContent = 'Counting…';
      const counted = await api(`${path}/count`).catch((err) => toast(err.message, 'error'));
      counting = false;
      removeText.textContent = 'Delete all';
      if (!counted || !scope.alive) return;
      if (!counted.count) {
        toast('There are no finished actions to delete.', 'warning');
        load();
        return;
      }
      const actions = plural(counted.count, 'finished action');
      let tried = false;
      const result = await openDialog({
        title: `Delete ${actions}?`,
        intro: 'These are all of them, not only the ones on this page. Actions that are still waiting for a game server stay.',
        body: [
          muted('Only the records of them are deleted. What they did stays, and so do their own entries in the logs.'),
          muted("This can't be undone. The logs will say that you deleted them."),
        ],
        submitLabel: `Delete ${actions}`,
        submitKind: 'danger',
        onSubmit: () => {
          tried = true;
          return api(`${path}?until=${encodeURIComponent(counted.until)}`, { method: 'DELETE' });
        },
      });
      if (result) toast(`${plural(result.deleted, 'finished action')} deleted.`);
      if (tried && scope.alive) load();
    }

    // Keeps checking while something is waiting for a game server, but not behind a dialog, which goes back to where it was
    // opened from
    scope.every(5000, () => {
      if (waiting && !busy && !document.hidden && !document.querySelector('dialog')) load();
    });
    fill(
      content,
      section(
        'Recent actions',
        element(
          'div',
          { class: 'srx-section-tools' },
          muted('Everything done on the panel, newest first. Game servers pick actions up within seconds. Finished ones are kept for 30 days.'),
          element(
            'div',
            { class: 'srx-actions' },
            refresh,
            owner ? button(removeText, { small: true, iconName: 'trash', title: 'Deletes every finished action from the list', onClick: deleteFinished }) : null
          )
        ),
        list,
        status
      )
    );
    load();
  }

  // ---------- logs ----------

  // The categories of the Logs tab, in the order of its filter. System and Spam are only for the experience's owner.
  const LOG_CATEGORIES = [
    { id: 'moderation', label: 'Moderation', kind: 'accent' },
    { id: 'security', label: 'Security', kind: 'danger' },
    { id: 'helptickets', label: 'Help tickets', kind: 'caution' },
    { id: 'joins', label: 'Joins', kind: 'success' },
    { id: 'chat', label: 'Chat', kind: 'muted' },
    { id: 'system', label: 'System', kind: 'muted', ownerOnly: true },
    { id: 'incidents', label: 'Spam', kind: 'warning', ownerOnly: true },
  ];
  const LOG_LEVELS = [
    { id: 'info', label: 'Info', badge: ['Info', 'muted'] },
    { id: 'warning', label: 'Warnings', badge: ['Warning', 'warning'] },
    { id: 'error', label: 'Errors', badge: ['Error', 'danger'] },
  ];
  const LOG_KINDS = {
    command: 'Command',
    'infraction-deleted': 'Infraction deleted',
    'auto-kick': 'Automatic kick',
    'web-action': 'Web panel',
    'anti-exploit': 'Anti-exploit',
    ticket: 'Report',
    'ticket-answered': 'Ticket answered',
    'ticket-closed': 'Ticket closed',
    'note-added': 'Note added',
    'note-deleted': 'Note deleted',
    request: 'Help request',
    'request-handled': 'Request handled',
    join: 'Joined',
    leave: 'Left',
  };
  // Where a moderation entry came from
  const LOG_SOURCES = { chat: 'Chat', panel: 'In-game panel', system: 'SRX', web: 'Web panel' };
  const LOG_ERRORS = { lease_expired: 'No game server ran it in time.' };
  const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
  // Why entries of these categories can stay when the others are deleted
  const STAYING = {
    moderation: "Moderation entries stay. They show what staff did, so only the experience's owner can delete those.",
    incidents: "Spam reports stay. They're deleted on their own after 90 days.",
  };
  const LIVE_EVERY = 15_000;
  const SEARCH_DELAY = 300;

  // "windowSeconds" as "Window seconds", "infractionId" as "Infraction ID"
  function fieldName(key) {
    const words = key.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim();
    return `${words.charAt(0).toUpperCase()}${words.slice(1)}`.replace(/\bId\b/g, 'ID');
  }

  function fieldValue(key, value) {
    if (typeof value === 'boolean') return value ? 'Yes' : 'No';
    if (typeof value === 'number') return /id$/i.test(key) ? String(value) : numbers.format(value);
    if (ISO_DATE.test(value)) return when(value, { exact: true });
    // Script errors' stack traces, and anything else on more than one line
    if (value.includes('\n')) return element('pre', { class: 'srx-code srx-log-code', tabindex: '0', 'aria-label': fieldName(key), text: value });
    return value;
  }

  const fieldList = (fields) =>
    element('dl', { class: 'srx-facts srx-log-fields' }, Object.entries(fields).flatMap(([key, value]) => fact(fieldName(key), fieldValue(key, value))));

  // The part of an entry that opens: what it was sent with, its details, and the server and place it came from
  function logMore(log) {
    const parts = [];
    if (log.args && Object.keys(log.args).length) parts.push(element('p', { class: 'srx-log-label', text: 'Arguments' }), fieldList(log.args));
    if (log.details && Object.keys(log.details).length) parts.push(element('p', { class: 'srx-log-label', text: 'Details' }), fieldList(log.details));
    const where = [
      log.command ? fact('Command', log.command) : [],
      log.jobId ? fact('Server', element('span', { class: 'srx-mono', text: log.jobId })) : [],
      log.placeId ? fact('Place', element('span', { class: 'srx-mono', text: String(log.placeId) })) : [],
    ].flat();
    if (where.length) parts.push(element('dl', { class: 'srx-facts srx-log-fields' }, where));
    if (!parts.length) return null;
    return element('details', { class: 'srx-log-more' }, element('summary', { text: 'More' }), element('div', { class: 'srx-log-more-body' }, parts));
  }

  // "Command · Chat", "Joined", "DataStore", ...
  function logMeta(log) {
    const from = log.category !== 'moderation' ? log.source : log.kind === 'web-action' ? null : LOG_SOURCES[log.source] ?? log.source;
    return [LOG_KINDS[log.kind], from].filter(Boolean).join(' · ');
  }

  // Whether a moderation action worked
  function logOutcome(log) {
    if (log.category !== 'moderation') return null;
    if (log.ok === true) return badge('Worked', 'success');
    if (log.ok === false) return badge('Failed', 'danger');
    return log.kind === 'web-action' ? badge('Waiting for a game server', 'muted') : null;
  }

  // Someone in a list: their name looks them up, and the icon next to it calls `showOnly`, to show only their `items`
  function personChip(panel, user, items, showOnly) {
    const name = user.username ? `@${user.username}` : `#${user.userId}`;
    const only = `Show only ${name}'s ${items}`;
    // For someone who isn't in the game, there may only be what was typed, which can be anything
    const lookup = user.userId || (LOOKUP.test(user.username ?? '') && user.username);
    return element(
      'span',
      { class: 'srx-log-user' },
      avatar(user.avatarUrl, user.username, 'srx-avatar srx-avatar-tiny'),
      lookup ? userLink(panel, lookup, user.username, 'srx-log-user-name') : element('span', { class: 'srx-log-user-name', text: name }),
      user.userId ? element('button', { type: 'button', class: 'srx-log-only', 'aria-label': only, title: only, onClick: showOnly }, icon('filter', 14)) : null
    );
  }

  // `onDelete` deletes the entry, for people who can
  function logItem(panel, log, filterBy, onDelete = null) {
    const category = LOG_CATEGORIES.find((item) => item.id === log.category) ?? { label: log.category, kind: 'muted' };
    const level = log.category === 'system' ? LOG_LEVELS.find((item) => item.id === log.level) : null;
    const meta = logMeta(log);
    const times = numbers.format(log.count);
    const arrow = () => element('span', { class: 'srx-log-arrow' }, icon('arrow', 14), element('span', { class: 'srx-visually-hidden', text: 'to' }));
    const person = (user) => (user ? personChip(panel, user, 'entries', () => filterBy(user)) : null);
    const target = person(log.target);
    const people = [
      person(log.actor),
      // The arrow stays with who it points at when the line wraps
      log.actor && target ? element('span', { class: 'srx-log-to' }, arrow(), target) : target,
    ].filter(Boolean);
    return element(
      'li',
      { class: 'srx-log', 'data-category': log.category, 'data-level': log.level },
      element(
        'div',
        { class: 'srx-log-head' },
        badge(category.label, category.kind),
        level ? badge(...level.badge) : null,
        meta ? element('span', { class: 'srx-log-meta', text: meta }) : null,
        logOutcome(log),
        log.imported ? badge('From a backup', 'muted') : null,
        element('span', { class: 'srx-log-time' }, when(log.at)),
        onDelete ? deleteIcon('Delete this entry', () => onDelete(log)) : null
      ),
      element(
        'p',
        { class: 'srx-log-message' },
        log.message,
        // A spam report's count is already in its message
        log.count > 1 && log.category !== 'incidents'
          ? element(
              'span',
              { class: 'srx-log-count', title: `Happened ${times} times` },
              element('span', { 'aria-hidden': 'true', text: `×${times}` }),
              element('span', { class: 'srx-visually-hidden', text: `(${times} times)` })
            )
          : null
      ),
      people.length ? element('div', { class: 'srx-log-people' }, people) : null,
      log.ok === false && log.error ? element('p', { class: 'srx-log-error', text: LOG_ERRORS[log.error] ?? log.error }) : null,
      logMore(log)
    );
  }

  // Filter chips that can be turned on and off. At least one stays on: turning off the last one turns them all back on.
  function toggleGroup(labelText, items, selected, onChange) {
    const labelId = nextId('toggles');
    const chips = items.map((item) => {
      const chip = element('button', { type: 'button', class: 'srx-toggle', 'aria-pressed': String(selected.has(item.id)) }, item.label);
      chip.addEventListener('click', () => {
        if (!selected.has(item.id)) selected.add(item.id);
        else if (selected.size > 1) selected.delete(item.id);
        else for (const other of items) selected.add(other.id);
        for (const [index, other] of items.entries()) chips[index].setAttribute('aria-pressed', String(selected.has(other.id)));
        onChange();
      });
      return chip;
    });
    return element(
      'div',
      { class: 'srx-log-filter-row' },
      element('span', { id: labelId, class: 'srx-label', text: labelText }),
      element('div', { class: 'srx-toggles', role: 'group', 'aria-labelledby': labelId }, chips)
    );
  }

  function renderLogs({ panel, content, scope }) {
    const owner = panel.data.me.permissions.manageConnection;
    const categories = LOG_CATEGORIES.filter((category) => owner || !category.ownerOnly);
    // Kept while the panel is open, so they're still there after looking someone up
    const filters = (panel.memory.logs ??= {
      categories: new Set(categories.map((category) => category.id)),
      levels: new Set(LOG_LEVELS.map((level) => level.id)),
      q: '',
      user: null,
      live: false,
    });
    const list = element('ul', { class: 'srx-list srx-logs' });
    const status = element('div');
    const more = button('Load more', { small: true, hidden: true });
    // The entries on the page by ID, with what they were drawn from
    const shown = new Map();
    // Each entry's ID by its element
    const idOf = new WeakMap();
    let cursor = null;
    let generation = 0;
    let refreshing = false;
    let retentionDays = 30;
    // The categories of the entries they can delete
    let deletable = [];

    const systemShown = () => filters.categories.has('system');
    const unfiltered = () =>
      filters.categories.size === categories.length && (!systemShown() || filters.levels.size === LOG_LEVELS.length) && !filters.q && !filters.user;

    function query(extra = {}) {
      const params = new URLSearchParams({ limit: '50', ...extra });
      if (filters.categories.size < categories.length) params.set('category', [...filters.categories].join(','));
      if (systemShown() && filters.levels.size < LOG_LEVELS.length) params.set('level', [...filters.levels].join(','));
      if (filters.q) params.set('q', filters.q);
      if (filters.user) params.set('userId', String(filters.user.userId));
      return params;
    }

    function entryNode(log) {
      const node = logItem(panel, log, filterBy, deletable.includes(log.category) ? deleteEntry : null);
      shown.set(log.id, { node, drawn: JSON.stringify(log) });
      idOf.set(node, log.id);
      return node;
    }

    function emptyState() {
      if (!unfiltered()) {
        return card(muted('No entries match these filters.'), element('div', { class: 'srx-actions' }, button('Clear filters', { small: true, iconName: 'close', onClick: clearFilters })));
      }
      return card(
        element('p', { class: 'srx-log-empty-title', text: 'No log entries yet' }),
        muted(`Entries show up here once ${owner ? 'your' : 'the'} game runs SRX v3 with WebSettings.Enabled turned on.`),
        muted(
          `WebSettings.Logs in SRXAdminSettings turns each category on or off: SRX's own messages, moderation, players caught by the anti-exploit, help tickets, joins and leaves, and chat. All of them are on by default.${owner ? '' : " SRX's own messages are only shown to the experience's owner."}`
        ),
        muted(retentionText())
      );
    }

    const retentionText = () => `Entries are kept for ${retentionDays} days${owner ? ', and spam reports for 90' : ''}.`;
    // What the filters leave, as a spreadsheet
    const exportPath = () => {
      const params = query({ format: 'csv', table: 'logs' });
      params.delete('limit');
      return `/experiences/${panel.universeId}/export?${params}`;
    };
    // Live only shows the newest page, so there's no "Load more" while it's on
    const showMore = () => {
      more.hidden = filters.live || !cursor;
    };

    async function load(reset) {
      if (reset) {
        generation += 1;
        cursor = null;
        fill(status, loading('Loading the logs…'));
      }
      const mine = generation;
      // Where the page starts. Live moves it when it cuts the list back to the newest page.
      const from = reset ? null : cursor;
      const count = list.children.length;
      clear.hidden = unfiltered();
      more.disabled = true;
      try {
        const data = await api(`/experiences/${panel.universeId}/logs?${query(from ? { before: from } : {})}`);
        if (!scope.alive || mine !== generation) return;
        retentionDays = data.retentionDays ?? retentionDays;
        deletable = data.deletable;
        note.textContent = `Newest first. ${retentionText()}`;
        if (reset) {
          shown.clear();
          list.replaceChildren();
        }
        // An older page is only added if the list still ends where it started (Live wasn't turned on meanwhile)
        if (reset || (!filters.live && cursor === from)) {
          list.append(...data.logs.filter((log) => !shown.has(log.id)).map(entryNode));
          cursor = data.nextCursor;
        }
        showMore();
        fill(status, list.children.length ? null : emptyState());
      } catch (err) {
        if (!scope.alive || mine !== generation) return;
        if (reset) fill(status, alertBox(err.message, 'error'));
        else toast(err.message, 'error');
      }
      more.disabled = false;
      if (!reset) focusAdded(list, count, more);
    }

    // Live: the newest page is drawn again in the server's order. Game servers send their entries every few seconds, so
    // new ones can belong anywhere in it, not only on top, and spam reports move up when they're hit again. Entries that
    // didn't change keep their element (and focus, and open details). Late entries can belong below it too, so only that
    // page is shown while Live is on, and older ones are loaded once it's off, from where the page ends.
    async function refreshNewest() {
      if (refreshing) return;
      refreshing = true;
      const mine = generation;
      try {
        const data = await api(`/experiences/${panel.universeId}/logs?${query()}`);
        if (!scope.alive || mine !== generation || !filters.live) return;
        deletable = data.deletable;
        let next = list.firstElementChild;
        for (const log of data.logs) {
          const item = shown.get(log.id);
          let node = item?.node;
          if (!item || item.drawn !== JSON.stringify(log)) {
            const open = item?.node.querySelector('.srx-log-more')?.open;
            node = entryNode(log);
            if (open) node.querySelector('.srx-log-more').open = true;
            if (item) {
              if (item.node === next) next = next.nextElementSibling;
              item.node.remove();
            }
          }
          if (node === next) next = next.nextElementSibling;
          else list.insertBefore(node, next);
        }
        while (next) {
          const following = next.nextElementSibling;
          shown.delete(idOf.get(next));
          next.remove();
          next = following;
        }
        cursor = data.nextCursor;
        showMore();
        fill(status, list.children.length ? null : emptyState());
        for (const time of list.querySelectorAll('.srx-log-time time')) time.textContent = relative(time.dateTime);
      } catch {
        // Tried again with the next tick
      } finally {
        refreshing = false;
      }
    }

    async function deleteEntry(log) {
      let tried = false;
      const deleted = await openDialog({
        title: 'Delete this log entry?',
        intro: log.message.length > 300 ? `${log.message.slice(0, 300)}…` : log.message,
        body: muted("This can't be undone. The logs will say that you deleted an entry."),
        submitLabel: 'Delete',
        submitKind: 'danger',
        onSubmit: () => {
          tried = true;
          return api(`/experiences/${panel.universeId}/logs/${encodeURIComponent(log.id)}`, { method: 'DELETE' });
        },
      });
      if (!tried || !scope.alive) return;
      if (!deleted) {
        // It can be gone even so
        load(true);
        return;
      }
      toast('Log entry deleted.');
      const node = shown.get(log.id)?.node;
      if (!node) return;
      // Its button is gone with it
      const beside = node.nextElementSibling ?? node.previousElementSibling;
      node.remove();
      shown.delete(log.id);
      (beside?.querySelector('.srx-log-delete') ?? search.input).focus();
      if (!list.children.length) fill(status, emptyState());
    }

    // Deletes every entry the filters show, not only the ones on the page
    async function deleteShown() {
      if (counting) return;
      const path = `/experiences/${panel.universeId}/logs`;
      const wanted = () => {
        applySearch();
        const params = query();
        params.delete('limit');
        return params;
      };
      let params;
      let counted;
      counting = true;
      removeText.textContent = 'Counting…';
      try {
        // Again when the filters have changed by the time they're counted
        do {
          params = wanted();
          counted = await api(`${path}/count?${params}`);
          if (!scope.alive) return;
        } while (String(params) !== String(wanted()));
      } catch (err) {
        toast(err.message, 'error');
        return;
      } finally {
        counting = false;
        removeText.textContent = 'Delete';
      }
      const stays = [...filters.categories].filter((category) => !counted.categories.includes(category)).map((category) => STAYING[category]).filter(Boolean);
      if (!counted.count) {
        toast(['There is nothing to delete with these filters.', ...stays].join(' '), 'warning');
        return;
      }

      const entries = plural(counted.count, 'log entry', 'log entries');
      const progress = element('p', { class: 'srx-muted', role: 'status' });
      params.set('category', counted.categories.join(','));
      params.set('until', counted.until);
      let total = 0;
      let tried = false;
      await openDialog({
        title: `Delete ${entries}?`,
        intro: unfiltered() ? 'These are all of the logs, not only the entries on this page.' : 'These are all the entries your filters show, not only the ones on this page.',
        body: [
          ...stays.map(muted),
          muted(`This can't be undone${owner ? ', so export them first if you might need them' : ''}. The logs will say that you deleted them.`),
          progress,
        ],
        submitLabel: `Delete ${entries}`,
        submitKind: 'danger',
        // The website deletes for a few seconds at a time
        onSubmit: async () => {
          tried = true;
          for (;;) {
            const result = await api(`${path}?${params}`, { method: 'DELETE' });
            total += result.deleted;
            if (result.done) return true;
            progress.textContent = `Deleted ${numbers.format(total)} of ${numbers.format(counted.count)}…`;
          }
        },
      });
      if (total) toast(`${plural(total, 'log entry', 'log entries')} deleted.`);
      // Some can be gone when it went wrong, too
      if (tried && scope.alive) load(true);
    }

    // Shows only the entries of `user` (or everyone's again, for null)
    function filterBy(user) {
      filters.user = user && { userId: user.userId, username: user.username, avatarUrl: user.avatarUrl };
      drawUserFilter();
      load(true);
      // The name that was clicked is gone with the old list
      (filters.user ? userFilter.querySelector('button') : search.input).focus();
    }

    function clearFilters() {
      for (const category of categories) filters.categories.add(category.id);
      for (const level of LOG_LEVELS) filters.levels.add(level.id);
      filters.q = '';
      filters.user = null;
      drawFilters();
      load(true);
      search.input.focus();
    }

    const search = textField('q', 'Search', {
      type: 'search',
      value: filters.q,
      placeholder: 'Message, player or command',
      extra: { maxlength: 100, spellcheck: 'false' },
    });
    let typing = null;
    // Searches for what's been typed so far, without waiting for more
    function applySearch() {
      clearTimeout(typing);
      if (!scope.alive || search.value() === filters.q) return;
      filters.q = search.value();
      load(true);
    }
    search.input.addEventListener('input', () => {
      clearTimeout(typing);
      typing = setTimeout(applySearch, SEARCH_DELAY);
    });
    scope.onDispose(() => clearTimeout(typing));

    const userFilter = element('div', { class: 'srx-log-user-filter' });
    function drawUserFilter() {
      const { user } = filters;
      userFilter.hidden = !user;
      if (!user) return userFilter.replaceChildren();
      const name = user.username ? `@${user.username}` : `#${user.userId}`;
      fill(
        userFilter,
        avatar(user.avatarUrl, user.username, 'srx-avatar srx-avatar-tiny'),
        element('span', {}, 'Only ', element('strong', { text: name })),
        element(
          'button',
          { type: 'button', class: 'srx-log-user-clear', 'aria-label': `Show everyone's entries, not only ${name}'s`, title: "Show everyone's entries", onClick: () => filterBy(null) },
          icon('close', 14)
        )
      );
    }

    const filterBox = element('div', { class: 'srx-card srx-log-filters' });
    function drawFilters() {
      const levels = toggleGroup('System levels', LOG_LEVELS, filters.levels, () => load(true));
      levels.hidden = !systemShown();
      search.input.value = filters.q;
      drawUserFilter();
      fill(
        filterBox,
        toggleGroup('Categories', categories, filters.categories, () => {
          levels.hidden = !systemShown();
          load(true);
        }),
        owner ? levels : null,
        element('div', { class: 'srx-log-filter-row srx-log-search' }, search.node, userFilter)
      );
    }

    const live = element(
      'button',
      { type: 'button', class: 'srx-toggle srx-live', 'aria-pressed': String(filters.live), title: 'Shows the newest entries and checks for new ones every 15 seconds. Turn it off to load older ones.' },
      element('span', { class: 'srx-live-dot', 'aria-hidden': 'true' }),
      'Live'
    );
    live.addEventListener('click', () => {
      filters.live = !filters.live;
      live.setAttribute('aria-pressed', String(filters.live));
      showMore();
      if (filters.live) refreshNewest();
    });
    scope.every(LIVE_EVERY, () => {
      if (filters.live && !document.hidden) refreshNewest();
    });
    const onVisible = () => {
      if (filters.live && !document.hidden) refreshNewest();
    };
    document.addEventListener('visibilitychange', onVisible);
    scope.onDispose(() => document.removeEventListener('visibilitychange', onVisible));

    const note = muted('Newest first.');
    const clear = button('Clear filters', { small: true, iconName: 'close', hidden: true, onClick: clearFilters });
    let counting = false;
    const removeText = element('span', { text: 'Delete' });
    const remove = button(removeText, { small: true, iconName: 'trash', title: 'Deletes every entry these filters show', onClick: deleteShown });
    more.addEventListener('click', () => load(false));
    drawFilters();
    fill(
      content,
      section('Filters', filterBox),
      section(
        'Entries',
        element(
          'div',
          { class: 'srx-section-tools' },
          note,
          element(
            'div',
            { class: 'srx-actions' },
            clear,
            live,
            button('Refresh', { small: true, iconName: 'refresh', onClick: () => load(true) }),
            owner ? downloadButton('Export', exportPath, { small: true, title: 'Downloads every entry these filters show, as a spreadsheet' }) : null,
            panel.data.me.permissions.deleteLogs ? remove : null
          )
        ),
        owner
          ? element('p', { class: 'srx-muted srx-small', text: `Exports have players' names and messages in them, and you're responsible for them once they're downloaded. ${EXPORT_LIABILITY}` })
          : null,
        status,
        list,
        more
      )
    );
    load(true);
  }

  // ---------- charts ----------

  const CHART = { height: 210, top: 10, right: 12, bottom: 28, left: 44, tick: 64 };

  function shape(tag, attributes, text) {
    const node = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function dataTable(caption, headings, rows) {
    return element(
      'div',
      { class: 'srx-table-wrap' },
      element(
        'table',
        { class: 'srx-table' },
        element('caption', { class: 'srx-visually-hidden', text: caption }),
        element('thead', {}, element('tr', {}, headings.map((heading) => element('th', { scope: 'col', text: heading })))),
        element('tbody', {}, rows)
      )
    );
  }

  // Round numbers for the lines across a chart, from 0 to `max` or a bit over. Counts only get whole ones.
  function chartSteps(max, whole) {
    const rough = (max || 1) / 4;
    const power = 10 ** Math.floor(Math.log10(rough));
    const step = Math.max(whole ? 1 : 0, [1, 2, 5, 10].map((size) => size * power).find((size) => size >= rough));
    return Array.from({ length: Math.max(1, Math.ceil(max / step - 1e-9)) + 1 }, (_, index) => index * step);
  }

  // A chart as wide as there's room for: lines, or bars on top of each other. `rows` are the times along the bottom, as
  // { label, tick, values }: `tick` is the short text under it (if any), and `values` has one for each of `series`
  // ({ id, label }), or null where nothing is known. Pointing at a time shows its numbers, and a table below has them all.
  function chart(scope, { title, lines = false, series, rows }) {
    const steps = chartSteps(Math.max(0, ...rows.map(({ values }) => (lines ? Math.max(...values) : values.reduce((total, value) => total + value, 0)))), !lines);
    const y = (value) => CHART.top + (CHART.height - CHART.top - CHART.bottom) * (1 - value / steps[steps.length - 1]);
    const guide = shape('line', { class: 'srx-chart-guide', y1: CHART.top, y2: CHART.height - CHART.bottom, visibility: 'hidden' });
    const tip = element('div', { class: 'srx-chart-tip', hidden: true });
    const canvas = element('div', { class: 'srx-chart-canvas' });
    let width = 0;

    const inner = () => Math.max(1, width - CHART.left - CHART.right);
    const x = (index) => CHART.left + (lines && rows.length > 1 ? index / (rows.length - 1) : (index + 0.5) / rows.length) * inner();

    function drawLines(drawing) {
      for (const [which, { id }] of series.entries()) {
        // A line stops where nothing is known, and starts again after it
        const runs = [[]];
        for (const [index, { values }] of rows.entries()) {
          if (values[which] === null) runs.push([]);
          else runs[runs.length - 1].push([x(index), y(values[which])]);
        }
        for (const run of runs.filter((points) => points.length)) {
          const points = run.map((point) => point.map((value) => value.toFixed(1)).join(',')).join(' ');
          const [start, end] = [run[0][0], run[run.length - 1][0]].map((value) => value.toFixed(1));
          if (!which) drawing.append(shape('polygon', { class: `srx-chart-area srx-series-${id}`, points: `${start},${y(0)} ${points} ${end},${y(0)}` }));
          if (run.length > 1) drawing.append(shape('polyline', { class: `srx-chart-path srx-series-${id}`, points }));
          else drawing.append(shape('circle', { class: `srx-chart-dot srx-series-${id}`, cx: run[0][0], cy: run[0][1], r: 3 }));
        }
      }
    }

    function drawBars(drawing) {
      const size = Math.max(1, Math.min(32, (inner() / rows.length) * 0.72));
      for (const [index, { values }] of rows.entries()) {
        let below = 0;
        for (const [which, value] of values.entries()) {
          if (!value) continue;
          const top = y(below + value);
          drawing.append(shape('rect', { class: `srx-chart-bar srx-series-${series[which].id}`, x: x(index) - size / 2, y: top, width: size, height: y(below) - top }));
          below += value;
        }
      }
    }

    function draw() {
      const drawing = svg({ class: 'srx-chart-drawing', width, height: CHART.height, viewBox: `0 0 ${width} ${CHART.height}` });
      for (const step of steps) {
        drawing.append(
          shape('line', { class: 'srx-chart-line', x1: CHART.left, x2: width - CHART.right, y1: y(step), y2: y(step) }),
          shape('text', { class: 'srx-chart-label', x: CHART.left - 8, y: y(step) + 4, 'text-anchor': 'end' }, numbers.format(step))
        );
      }
      // As many of the texts along the bottom as fit, the last one always being there
      const ticks = [...rows.entries()].filter(([, row]) => row.tick);
      const every = Math.ceil((ticks.length * CHART.tick) / inner());
      for (const [place, [index, { tick }]] of ticks.entries()) {
        if ((ticks.length - 1 - place) % every) continue;
        drawing.append(shape('text', { class: 'srx-chart-label', x: x(index), y: CHART.height - 8, 'text-anchor': 'middle' }, tick));
      }
      if (lines) drawLines(drawing);
      else drawBars(drawing);
      drawing.append(guide);
      fill(canvas, drawing, tip);
      point(null);
    }

    // Shows the numbers of a time, or of none
    function point(index) {
      tip.hidden = index === null;
      guide.setAttribute('visibility', index === null ? 'hidden' : 'visible');
      if (index === null) return;
      const at = x(index);
      guide.setAttribute('x1', at);
      guide.setAttribute('x2', at);
      fill(
        tip,
        element('strong', { text: rows[index].label }),
        series.map(({ id, label }, which) =>
          element('span', {}, element('span', { class: `srx-chart-swatch srx-series-${id}` }), `${label}: ${rows[index].values[which] === null ? '—' : numbers.format(rows[index].values[which])}`)
        )
      );
      tip.style.left = `${at}px`;
      tip.classList.toggle('srx-chart-tip-before', at > width / 2);
    }
    const pointAt = (event) => {
      const place = (event.clientX - canvas.getBoundingClientRect().left - CHART.left) / inner();
      const index = lines ? Math.round(place * (rows.length - 1)) : Math.floor(place * rows.length);
      point(Math.min(rows.length - 1, Math.max(0, index)));
    };
    canvas.addEventListener('pointermove', pointAt);
    canvas.addEventListener('pointerdown', pointAt);
    // Lifting a finger leaves too, which would hide what was just tapped
    canvas.addEventListener('pointerleave', (event) => {
      if (event.pointerType !== 'touch') point(null);
    });

    const observer = new ResizeObserver(() => {
      const room = Math.round(canvas.clientWidth);
      if (!room || room === width) return;
      width = room;
      draw();
    });
    observer.observe(canvas);
    scope.onDispose(() => observer.disconnect());

    const table = element('details', { class: 'srx-details srx-chart-table' }, element('summary', { text: 'Show the numbers' }));
    table.addEventListener('toggle', () => {
      if (!table.open || table.querySelector('table')) return;
      const body = rows.map(({ label, values }) =>
        element('tr', {}, element('th', { scope: 'row', text: label }), values.map((value) => element('td', { class: 'srx-number', text: value === null ? '—' : numbers.format(value) })))
      );
      table.append(dataTable(title, ['Time', ...series.map(({ label }) => label)], body));
    });
    const legend = element(
      'ul',
      { class: 'srx-chart-legend', 'aria-hidden': 'true' },
      series.map(({ id, label }) => element('li', {}, element('span', { class: `srx-chart-swatch srx-series-${id}` }), label))
    );
    return element('div', { class: 'srx-chart' }, legend, canvas, table);
  }

  // Names with how often each came up, as bars to compare
  function barList(items) {
    const most = Math.max(...items.map(({ count }) => count));
    return element(
      'ul',
      { class: 'srx-bars' },
      items.map(({ label, count }) => {
        const bar = element('span', { class: 'srx-bar', 'aria-hidden': 'true' });
        bar.style.setProperty('--share', `${(count / most) * 100}%`);
        return element('li', {}, element('span', { class: 'srx-bar-label', text: label }), element('span', { class: 'srx-number', text: numbers.format(count) }), bar);
      })
    );
  }

  // ---------- insights ----------

  const INSIGHT_RANGES = [
    { id: '7d', label: '7 days' },
    { id: '30d', label: '30 days' },
    { id: '90d', label: '90 days' },
    { id: '12m', label: '12 months' },
  ];
  const INFRACTION_SERIES = [
    { type: 'Ban', id: 'ban', label: 'Bans' },
    { type: 'Kick', id: 'kick', label: 'Kicks' },
    { type: 'Warn', id: 'warn', label: 'Warnings' },
  ];
  // What SRX's anti-exploit looks for
  const SECURITY_CHECKS = {
    Speed: 'Moving too fast',
    Teleport: 'Teleporting',
    Fly: 'Flying',
    NoClip: 'Going through walls',
    Fling: 'Flinging players',
    Decoys: 'Using fake remotes',
    Remotes: 'Misusing remotes',
    Interactions: 'Using things from too far away',
    Handshake: 'Interfering with SRX',
    Tampering: 'Using a modified game',
    Custom: "Reported by the game's scripts",
    Suspicion: 'Suspicious in several ways',
    Other: 'Something else',
  };
  // A Sunday, as the first day of the week in the insights
  const SUNDAY = Date.UTC(2023, 0, 1);
  const HOUR_MS = 3_600_000;
  const weekdayName = (weekday, style) => new Intl.DateTimeFormat(undefined, { weekday: style, timeZone: 'UTC' }).format(SUNDAY + weekday * 24 * HOUR_MS);
  const hourName = (hour) => new Intl.DateTimeFormat(undefined, { hour: 'numeric', timeZone: 'UTC' }).format(SUNDAY + hour * HOUR_MS);

  // The first day of the week where the viewer is, from 0 (Sunday)
  function firstWeekday() {
    try {
      const locale = new Intl.Locale(navigator.language);
      return ((locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 1) % 7;
    } catch {
      return 1;
    }
  }

  // How a number changed from the time before, like "▲ 22% (was 10.2)". `good` is 1 when more is better, and `shares`
  // are compared in points.
  function trend({ value, previous }, { good = 0, shares = false } = {}) {
    if (value === null || previous === null) return null;
    const show = shares ? percent : numbers.format;
    // Shares as they're shown, so 18% and 19% are a point apart
    const change = shares ? Math.round(value * 100) - Math.round(previous * 100) : value - previous;
    const size = shares ? Math.abs(change) : previous ? Math.round((Math.abs(change) / previous) * 100) : null;
    if (!change || size === 0) return element('span', { class: 'srx-trend', text: `About the same (was ${show(previous)})` });
    const kind = !good ? '' : change > 0 ? ' srx-trend-good' : ' srx-trend-bad';
    const text = size === null ? '' : shares ? plural(size, 'point') : `${numbers.format(size)}%`;
    return element(
      'span',
      { class: `srx-trend${kind}` },
      element('span', { 'aria-hidden': 'true', text: change > 0 ? '▲ ' : '▼ ' }),
      element('span', { class: 'srx-visually-hidden', text: change > 0 ? 'Up ' : 'Down ' }),
      `${text} (was ${show(previous)})`.trim()
    );
  }

  function insightTile(label, value, ...more) {
    return element(
      'div',
      { class: 'srx-tile' },
      element('span', { class: 'srx-tile-label', text: label }),
      element('span', { class: 'srx-tile-value', text: value }),
      more
    );
  }

  const tileNote = (text) => element('span', { class: 'srx-trend', text });

  function insightTiles(data, formats) {
    const { players, coverage, infractions, help } = data;
    const shown = (value, show = numbers.format) => (value === null ? '—' : show(value));
    return element(
      'div',
      { class: 'srx-tiles' },
      insightTile('Average players', shown(players.average.value), trend(players.average, { good: 1 })),
      insightTile('Most players at once', numbers.format(players.peak.value), players.peakAt ? tileNote(formats.hour.format(players.peakAt)) : null),
      insightTile('Time played with staff around', shown(coverage.share.value, percent), trend(coverage.share, { good: 1, shares: true })),
      insightTile('Infractions', numbers.format(infractions.total.value), trend(infractions.total)),
      insightTile('Infractions per 1,000 hours played', shown(infractions.perPlayerHours.value), trend(infractions.perPlayerHours)),
      help.requests ? insightTile('Help requests answered', percent(help.handled / help.requests), tileNote(`${numbers.format(help.handled)} of ${numbers.format(help.requests)}`)) : null
    );
  }

  // The times along the bottom of a chart divided by the hour, day or week
  function chartTimes(step, times, formats) {
    if (step === 'hour') return times.map((at) => ({ label: formats.hour.format(at), tick: formats.isMidnight(at) ? formats.weekday.format(at) : null }));
    return times.map((at) => ({ label: step === 'week' ? `Week of ${formats.day.format(at)}` : formats.day.format(at), tick: formats.short.format(at) }));
  }

  const busyText = ({ players, coverage }) =>
    `${plural(players, 'player')} on average${coverage === null ? '' : coverage < 0.005 ? ' and no staff' : `, with staff there ${percent(coverage)} of the time`}`;

  // The week by the hour: brighter where more people play, and from red to blue the more staff are around
  function weekGrid(week) {
    const most = Math.max(0, ...week.flat().map((cell) => cell.players ?? 0));
    const start = firstWeekday();
    const weekdays = Array.from({ length: 7 }, (_, index) => (start + index) % 7);
    const readout = element('p', { class: 'srx-muted srx-small', 'aria-hidden': 'true', text: 'Point at or tap an hour to see its numbers.' });
    const about = (cell) => (cell.players === null ? 'nothing counted yet' : busyText(cell));
    const grid = element(
      'table',
      { class: 'srx-week' },
      element('caption', { class: 'srx-visually-hidden', text: 'Players and staff by the day of the week and the hour' }),
      element('thead', {}, element('tr', {}, element('td'), Array.from({ length: 24 }, (_, hour) => element('th', { scope: 'col' }, element('span', { class: hour % 6 ? 'srx-visually-hidden' : null, text: hourName(hour) }))))),
      element(
        'tbody',
        {},
        weekdays.map((weekday) =>
          element(
            'tr',
            {},
            element('th', { scope: 'row', text: weekdayName(weekday, 'short') }),
            week[weekday].map((cell, hour) => {
              const node = element('td', { class: cell.players === null ? 'srx-week-empty' : null }, element('span', { class: 'srx-visually-hidden', text: about(cell) }));
              if (cell.players !== null) {
                node.style.setProperty('--busy', `${10 + (most ? cell.players / most : 0) * 85}%`);
                node.style.setProperty('--covered', `${(cell.coverage ?? 0) * 100}%`);
              }
              const read = () => {
                readout.textContent = `${weekdayName(weekday, 'long')}, ${hourName(hour)} to ${hourName(hour + 1)}: ${about(cell)}`;
              };
              node.addEventListener('pointerenter', read);
              node.addEventListener('pointerdown', read);
              return node;
            })
          )
        )
      )
    );
    return [
      element(
        'div',
        { class: 'srx-week-legend', 'aria-hidden': 'true' },
        element('span', { text: 'No staff' }),
        element('span', { class: 'srx-week-scale' }),
        element('span', { text: 'Always staff' }),
        element('span', { class: 'srx-muted', text: 'Brighter hours have more players.' })
      ),
      grid,
      readout,
    ];
  }

  function coverageCard({ coverage }) {
    if (coverage.share.value === null) return card(muted('This shows up once people have played in public servers.'));
    const gaps = coverage.gaps.map((gap) =>
      element(
        'li',
        {},
        element('strong', { text: `${weekdayName(gap.weekday, 'long')}, ${hourName(gap.from)} to ${hourName(gap.to)}` }),
        element('span', { class: 'srx-muted', text: busyText(gap) })
      )
    );
    return card(
      muted('How much of the time people play in public servers has staff in the same server. Private servers don\'t count.'),
      weekGrid(coverage.week),
      gaps.length ? [element('p', { class: 'srx-label', text: 'Busy times without staff' }), element('ul', { class: 'srx-gaps' }, gaps)] : null
    );
  }

  function infractionsCard(scope, { infractions }, formats) {
    if (!infractions.total.value) return card(muted(infractions.counts.Unban ? `No bans, kicks or warnings in this time, but ${plural(infractions.counts.Unban, 'unban')}.` : 'No infractions in this time.'));
    const times = chartTimes(infractions.step, infractions.bars.map(({ at }) => at), formats);
    const unbans = infractions.counts.Unban ?? 0;
    const notes = [
      infractions.automatic ? `SRX gave ${numbers.format(infractions.automatic)} of these by itself.` : null,
      unbans ? `There ${unbans === 1 ? 'was' : 'were'} ${plural(unbans, 'unban')} too.` : null,
    ].filter(Boolean);
    return card(
      chart(scope, {
        title: 'Infractions',
        series: INFRACTION_SERIES.map(({ type, id, label }) => ({ id, label: `${label} (${numbers.format(infractions.counts[type] ?? 0)})` })),
        rows: infractions.bars.map(({ counts }, index) => ({ ...times[index], values: INFRACTION_SERIES.map(({ type }) => counts[type] ?? 0) })),
      }),
      notes.length ? muted(notes.join(' ')) : null
    );
  }

  function reasonsCard({ infractions }) {
    const { reasons, unexplained, total } = infractions;
    if (!total.value) return card(muted('No infractions in this time.'));
    return card(
      reasons.length ? barList(reasons.map(({ reason, count }) => ({ label: reason, count }))) : muted('None of the infractions have a reason.'),
      unexplained && reasons.length ? muted(`${plural(unexplained, 'infraction has', 'infractions have')} no reason (${percent(unexplained / total.value)}).`) : null
    );
  }

  function repeatedCard(panel, { infractions }) {
    const { players, repeated, top } = infractions;
    if (!repeated) return card(muted(players ? 'Nobody got more than one infraction in this time.' : 'No infractions in this time.'));
    return card(
      muted(`${numbers.format(repeated)} of the ${plural(players, 'player')} with infractions got more than one (${percent(repeated / players)}).`),
      element(
        'ul',
        { class: 'srx-offenders' },
        top.map((player) =>
          element(
            'li',
            {},
            avatar(player.avatarUrl, player.displayName || player.username, 'srx-avatar srx-avatar-small'),
            element('div', { class: 'srx-offender-main' }, userLink(panel, player.userId, player.username), element('span', { class: 'srx-muted srx-small' }, 'Last one ', when(player.last))),
            badge(plural(player.count, 'infraction'), 'warning')
          )
        )
      )
    );
  }

  function helpCard({ help }) {
    if (!help.requests && !help.tickets) {
      return card(muted('Nobody asked for help or sent a help ticket in this time. These come from the logs, so HelpTickets has to be on in WebSettings.Logs.'));
    }
    const of = (count) => `${numbers.format(count)} (${percent(count / help.requests)})`;
    return card(
      element(
        'dl',
        { class: 'srx-facts' },
        fact('Help requests', numbers.format(help.requests)),
        help.requests ? [fact('Answered by staff', of(help.handled)), fact('Within 5 minutes', of(help.fast))] : null,
        help.handled ? fact('Average wait', help.waited / help.handled < 60 ? plural(Math.round(help.waited / help.handled), 'second') : uptimeText(help.waited / help.handled)) : null,
        fact('Help tickets', numbers.format(help.tickets))
      )
    );
  }

  function securityCard({ security }) {
    const checks = Object.entries(security.checks).sort((a, b) => b[1] - a[1]);
    return card(
      checks.length
        ? barList(checks.map(([check, count]) => ({ label: SECURITY_CHECKS[check] ?? check, count })))
        : muted("The anti-exploit didn't catch anyone in this time. It's off unless it was turned on in SRXAdminSettings, and Security has to be on in WebSettings.Logs."),
      security.spam ? muted(`Players spamming SRX's remotes were reported ${plural(security.spam, 'time')}.`) : null
    );
  }

  function staffActivity(panel, staff) {
    if (!staff.length) return card(muted('Staff show up here once they have been in a server.'));
    const headings = ['Staff member', 'Rank', 'Time in game', 'Bans', 'Kicks', 'Warnings', 'Unbans', 'Commands', 'Last seen'];
    const rows = staff.map((member) =>
      element(
        'tr',
        {},
        element('td', {}, element('span', { class: 'srx-log-user' }, avatar(member.avatarUrl, member.displayName || member.username, 'srx-avatar srx-avatar-tiny'), userLink(panel, member.userId, member.username))),
        element('td', {}, member.rankName ? rankChip(member.rankName, member.rankColour) : element('span', { class: 'srx-muted', text: 'Not on the staff list' })),
        element('td', { class: 'srx-number', text: member.minutes ? uptimeText(member.minutes * 60) : '—' }),
        ['Ban', 'Kick', 'Warn', 'Unban'].map((type) => element('td', { class: 'srx-number', text: numbers.format(member.actions[type] ?? 0) })),
        element('td', { class: 'srx-number', text: numbers.format(member.commands) }),
        element('td', {}, when(member.lastSeenAt))
      )
    );
    return dataTable('What each staff member did', headings, rows);
  }

  // What the numbers don't cover, when some of the time was before anything was counted
  function insightNotes({ from, since, connected }, formats) {
    return [
      since !== null && since > from ? `Players, staff, help requests and the anti-exploit are counted since ${formats.day.format(since)}, so there's nothing about them from before then.` : null,
      connected > from ? `The web panel was connected on ${formats.day.format(connected)}. Infractions from before then are only here for players who were looked up.` : null,
    ].filter(Boolean);
  }

  function insightSections(panel, scope, data, formats) {
    if (data.since === null && !data.infractions.total.value) {
      return card(
        element('p', { class: 'srx-log-empty-title', text: 'Nothing to show yet' }),
        muted('Players, staff and what happens in the game are counted while its servers are connected to the web panel. Check back once people have played for a while.')
      );
    }
    const { players } = data;
    const times = chartTimes(players.step, players.points.map(({ at }) => at), formats);
    return [
      insightTiles(data, formats),
      insightNotes(data, formats).map((text) => alertBox(text)),
      section(
        'Players',
        card(
          chart(scope, {
            title: 'Players',
            lines: true,
            series: [
              { id: 'average', label: 'Average players' },
              { id: 'peak', label: 'Most at once' },
            ],
            rows: players.points.map(({ average, peak }, index) => ({ ...times[index], values: [average, peak] })),
          })
        )
      ),
      section('Staff coverage', coverageCard(data)),
      section('Infractions', infractionsCard(scope, data, formats)),
      element('div', { class: 'srx-columns' }, section('Most common reasons', reasonsCard(data)), section('Repeat offenders', repeatedCard(panel, data))),
      element('div', { class: 'srx-columns' }, section('Help', helpCard(data)), section('Anti-exploit', securityCard(data))),
      data.staff ? section('Staff activity', staffActivity(panel, data.staff)) : null,
    ];
  }

  // Dates as they're shown in `timeZone`, the one the days of the insights are in
  function insightFormats(timeZone) {
    const format = (options) => new Intl.DateTimeFormat(undefined, { timeZone, ...options });
    const hours = new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' });
    return {
      hour: format({ weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric' }),
      day: format({ weekday: 'short', month: 'short', day: 'numeric' }),
      short: format({ month: 'short', day: 'numeric' }),
      weekday: format({ weekday: 'short', day: 'numeric' }),
      isMidnight: (at) => Number(hours.format(at)) === 0,
    };
  }

  function renderInsights({ panel, content, scope }) {
    const memory = (panel.memory.insights ??= { range: '30d' });
    const body = element('div', { class: 'srx-insights' });
    const note = muted('');
    let charts = null;
    let generation = 0;
    scope.onDispose(() => charts?.dispose());

    async function load() {
      const mine = (generation += 1);
      const { range } = memory;
      fill(body, loading('Adding it all up…'));
      note.textContent = '';
      let timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
      const ask = () => api(`/experiences/${panel.universeId}/insights?${new URLSearchParams({ range, tz: timeZone })}`);
      try {
        const data = await ask().catch((err) => {
          // Some browsers hide the time zone behind one that doesn't exist
          if (err.status !== 400) throw err;
          timeZone = 'UTC';
          return ask();
        });
        if (!scope.alive || mine !== generation) return;
        charts?.dispose();
        charts = createScope();
        const { label } = INSIGHT_RANGES.find((item) => item.id === range);
        note.textContent = `Counted up to ${clock.format(data.until)}${range === '12m' ? '' : `, and compared with the ${label} before`}.`;
        fill(body, insightSections(panel, charts, data, insightFormats(timeZone)));
      } catch (err) {
        if (scope.alive && mine === generation) fill(body, errorCard(err, load));
      }
    }

    fill(
      content,
      element(
        'div',
        { class: 'srx-section-tools' },
        choiceGroup('Show the last', INSIGHT_RANGES, memory.range, (id) => {
          memory.range = id;
          load();
        }),
        note
      ),
      body
    );
    load();
  }

  // ---------- data (owner): backups and spreadsheets ----------

  const BACKUP_FORMAT = 'srx-web-panel-backup';
  const BACKUP_VERSION = 1;
  // Bigger files don't fit in the text a browser can read at once
  const MAX_BACKUP_SIZE = 400_000_000;
  // What's in backups, and the parts that can be imported again
  const BACKUP_PARTS = [
    { id: 'infractions', label: 'Infractions', count: (count) => plural(count, 'infraction') },
    { id: 'notes', label: 'Staff notes', count: (count) => plural(count, 'staff note') },
    { id: 'tickets', label: 'Help tickets', count: (count) => plural(count, 'help ticket') },
    { id: 'logs', label: 'Logs', count: (count) => plural(count, 'log entry', 'log entries') },
    { id: 'insights', label: 'Insights', count: (count) => plural(count, 'day of insights', 'days of insights') },
    { id: 'staff', label: 'Staff list' },
    { id: 'settings', label: 'SRX settings' },
  ];
  const IMPORTED_PARTS = BACKUP_PARTS.filter((part) => part.count);
  // The most the website takes at once
  const PIECE = { items: 500, bytes: 900_000 };
  // Seconds before trying a piece again that didn't get through
  const RETRY_AFTER = [2, 5, 15, 30];

  // A backup from a file, checked. Throws an error to show when it can't be imported into the experience.
  async function readBackup(file, experience) {
    if (/\.csv$/i.test(file.name)) throw new Error("Spreadsheets can't be imported. Choose the .json file of a backup.");
    if (file.size > MAX_BACKUP_SIZE) throw new Error(`This file is too big to import (${sizeText(file.size)}).`);
    let data = null;
    try {
      data = JSON.parse(await file.text());
    } catch {
      throw new Error("This file can't be read. It isn't a backup, or part of it is missing.");
    }
    if (data?.format !== BACKUP_FORMAT) throw new Error("This isn't a backup from the SRX Web Panel.");
    if (data.version !== BACKUP_VERSION) throw new Error("This backup is from a newer version of the web panel, which this one can't read.");
    if (String(data.experience?.universeId) !== String(experience.universeId)) {
      const from = data.experience?.name || `experience ${data.experience?.universeId}`;
      throw new Error(`This backup is from ${from}. Backups only work for the experience they're from: Roblox can give players a different ID in each one, so the records could end up on the wrong players.`);
    }
    const complete = IMPORTED_PARTS.every(({ id }) => !(id in data) || (Array.isArray(data[id]) && data[id].length === data.counts?.[id]));
    if (!complete || Number.isNaN(Date.parse(data.exportedAt))) throw new Error('This backup is damaged: part of it is missing.');
    return data;
  }

  // Items in pieces the website takes at once
  function* piecesOf(items) {
    const encoder = new TextEncoder();
    let piece = [];
    let bytes = 0;
    for (const item of items) {
      const size = encoder.encode(JSON.stringify(item)).length + 1;
      if (piece.length && (piece.length >= PIECE.items || bytes + size > PIECE.bytes)) {
        yield piece;
        piece = [];
        bytes = 0;
      }
      piece.push(item);
      bytes += size;
    }
    if (piece.length) yield piece;
  }

  // Imports `parts` of a backup, a piece at a time, in a dialog that shows how far it is. It can be stopped: what was
  // imported until then stays.
  function runImport(panel, data, parts) {
    const importId = crypto.randomUUID();
    const total = parts.reduce((sum, { id }) => sum + data[id].length, 0);
    const results = parts.map((part) => ({ ...part, added: 0, existing: 0, invalid: 0, full: false }));
    const titleId = nextId('dialog');
    const title = element('h2', { id: titleId, class: 'srx-dialog-title', text: 'Importing the backup' });
    const bar = element('progress', { class: 'srx-progress', max: total, value: 0, 'aria-labelledby': titleId });
    const status = element('p', { class: 'srx-muted', text: 'Keep this page open until it\'s done.' });
    const body = element('div', { class: 'srx-import', role: 'status' }, bar, status);
    const close = button('Stop');
    const dialog = element('dialog', { class: 'srx-dialog', 'aria-labelledby': titleId }, element('div', { class: 'srx-dialog-form' }, title, body, element('div', { class: 'srx-dialog-actions' }, close)));
    let running = true;
    let stopped = false;
    let wake = null;

    const progress = (count) => {
      bar.value = count;
      status.textContent = `${numbers.format(count)} of ${numbers.format(total)}. Keep this page open until it's done.`;
    };
    // Waits before trying again, unless it's stopped
    async function pause(seconds) {
      for (let left = seconds; left > 0 && !stopped; left -= 1) {
        status.textContent = `The website needs a break. Carrying on in ${plural(left, 'second')}.`;
        await new Promise((resolve) => {
          wake = resolve;
          setTimeout(resolve, 1000);
        });
      }
    }
    async function sendPiece(kind, items) {
      for (let failures = 0; ; ) {
        try {
          return await api(`/experiences/${panel.universeId}/import`, { method: 'POST', body: { importId, universeId: panel.universeId, exportedAt: data.exportedAt, kind, items } });
        } catch (err) {
          const passes = err.status === 0 || err.status >= 500;
          const wait = err.status === 429 ? err.data?.retryAfter : passes ? RETRY_AFTER[failures] : undefined;
          if (!wait || stopped) throw err;
          if (passes) failures += 1;
          await pause(wait);
          if (stopped) return null;
        }
      }
    }
    async function run() {
      let sent = 0;
      for (const result of results) {
        for (const items of piecesOf(data[result.id])) {
          if (stopped) return;
          const answer = await sendPiece(result.id, items);
          if (!answer) return;
          for (const key of ['added', 'existing', 'invalid']) result[key] += answer[key];
          sent += items.length;
          progress(sent);
          if (answer.storageFull) {
            result.full = true;
            break;
          }
        }
      }
    }

    function showResult(err) {
      const anything = results.some(({ added }) => added);
      const rest = (stopped || err) && anything ? 'What was imported until then stays. Import the same file again to add the rest.' : null;
      if (err) title.textContent = anything ? "Some of the backup couldn't be imported" : "The backup couldn't be imported";
      else if (stopped) title.textContent = 'The import was stopped';
      else title.textContent = anything ? 'The backup was imported' : 'There was nothing new in this backup';
      fill(
        body,
        err ? alertBox(err.message, 'error') : null,
        element(
          'dl',
          { class: 'srx-facts' },
          results.map(({ label, added, existing, invalid }) =>
            fact(label, [`${numbers.format(added)} added`, existing ? `${numbers.format(existing)} already there` : null, invalid ? `${numbers.format(invalid)} couldn't be read` : null].filter(Boolean).join(', '))
          )
        ),
        results.filter(({ full }) => full).map(({ label }) => alertBox(`The web panel can't store more for this experience, so some of the ${label.toLowerCase()} were left out.`, 'warning')),
        rest ? muted(rest) : null
      );
      close.textContent = 'Done';
      close.classList.add('srx-button-primary');
    }

    const warn = (event) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    close.addEventListener('click', () => {
      if (!running) return dialog.close();
      stopped = true;
      close.disabled = true;
      wake?.();
    });
    dialog.addEventListener('cancel', (event) => {
      if (running) event.preventDefault();
    });
    document.body.append(dialog);
    dialog.showModal();
    return new Promise((resolve) => {
      dialog.addEventListener('close', () => {
        dialog.remove();
        resolve();
      });
      run()
        .then(() => showResult(null), showResult)
        .finally(() => {
          running = false;
          window.removeEventListener('beforeunload', warn);
          close.disabled = false;
          if (dialog.open) close.focus();
          else toast(title.textContent + '.');
        });
    });
  }

  async function importBackup(panel, file) {
    const data = await readBackup(file, panel.data.experience);
    const parts = IMPORTED_PARTS.filter(({ id }) => data[id]?.length);
    if (!parts.length) throw new Error("There's nothing in this backup that can be imported. Its staff list and SRX settings come from your game.");
    const chosen = await openDialog({
      title: 'Import this backup?',
      intro: `It's from ${dates.format(new Date(data.exportedAt))}. What the web panel already has stays as it is.`,
      fields: parts.map(({ id, count }) => checkField(id, count(data[id].length), { checked: true })),
      submitLabel: 'Import',
      onSubmit: async (picked) => {
        const wanted = parts.filter(({ id }) => picked[id]);
        if (!wanted.length) throw new Error('Pick what to import.');
        return wanted;
      },
    });
    if (chosen) await runImport(panel, data, chosen);
  }

  function importCard(panel, onImported) {
    const picker = element('input', { type: 'file', accept: '.json,application/json', hidden: true, tabindex: '-1' });
    const error = element('p', { class: 'srx-alert srx-alert-error', role: 'alert', hidden: true });
    const text = element('span', { text: 'Choose a backup' });
    const choose = button(text, { iconName: 'upload' });
    choose.addEventListener('click', () => picker.click());
    picker.addEventListener('change', async () => {
      const [file] = picker.files;
      // So the same file can be chosen again
      picker.value = '';
      if (!file) return;
      error.hidden = true;
      choose.disabled = true;
      text.textContent = 'Reading the file…';
      try {
        await importBackup(panel, file);
        onImported();
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      }
      text.textContent = 'Choose a backup';
      choose.disabled = false;
    });
    return card(
      muted("Adds what a backup of this experience has and the web panel doesn't, like after moving to another copy of the web panel. It only changes what the web panel shows: nobody is banned, unbanned or warned in your game by it."),
      muted("Imported logs are kept for another 30 days. The staff list and SRX settings can't be imported, as they come from your game."),
      error,
      element('div', { class: 'srx-actions' }, choose, picker)
    );
  }

  // Shown wherever data can be exported
  const EXPORT_LIABILITY = 'SR Studios is not liable for any data leaks caused by exporting data.';

  const exportNotice = () =>
    callout(
      'warning',
      'alert',
      "You're responsible for the data you export",
      element('p', {
        text: "Backups and spreadsheets have players' names, chat messages and private notes in them. Once a file is downloaded, the web panel can't protect it any more, so keep it safe and only share it with people who are allowed to see what's in it.",
      }),
      element('p', {}, element('strong', { text: EXPORT_LIABILITY }))
    );

  // Notes and tickets are only for games that have them (SRX 3.5 and newer), or had them: then there are some of them
  const listedParts = (panel, counts) => BACKUP_PARTS.filter(({ id }) => !FEATURE_ACTIONS[id] || hasFeature(panel, id) || counts[id] > 0);

  function backupCard(panel, parts) {
    const fields = parts.map(({ id, label }) => checkField(id, label, { checked: true }));
    const save = downloadButton(
      'Download backup',
      () => `/experiences/${panel.universeId}/export?format=json&parts=${fields.filter((field) => field.value()).map((field) => field.name).join(',')}`,
      { kind: 'primary' }
    );
    for (const field of fields) {
      field.input.addEventListener('change', () => {
        save.disabled = !fields.some((item) => item.value());
      });
    }
    return card(
      muted('One file to keep, which can be imported again. Infractions from before the web panel was connected are only in it for players who were looked up.'),
      element('div', { class: 'srx-backup-parts' }, fields.map((field) => field.node)),
      element('div', { class: 'srx-actions' }, save)
    );
  }

  function spreadsheetCard(panel, parts) {
    return card(
      muted("For Excel, Google Sheets and the like. They can't be imported again. For only some of the logs, filter them on the Logs tab and export them there."),
      element(
        'div',
        { class: 'srx-actions' },
        // The settings don't fit in a table
        parts
          .filter(({ id }) => id !== 'settings')
          .map(({ id, label }) => downloadButton(label, () => `/experiences/${panel.universeId}/export?format=csv&table=${id}`, { small: true }))
      )
    );
  }

  function renderData({ panel, content, scope }) {
    const stored = element('div', { class: 'srx-card' }, loading());
    const backup = element('div');
    const spreadsheets = element('div');
    let listed = 0;

    // What can be exported, drawn again when it turns out that there's more of it
    function drawExports(counts) {
      const parts = listedParts(panel, counts);
      if (parts.length === listed) return parts;
      listed = parts.length;
      fill(backup, backupCard(panel, parts));
      fill(spreadsheets, spreadsheetCard(panel, parts));
      return parts;
    }

    async function removeImported(count) {
      const removed = await openDialog({
        title: 'Delete the imported logs?',
        intro: `${plural(count, 'log entry', 'log entries')} from backups will be gone. The logs from your game stay.`,
        submitLabel: 'Delete',
        submitKind: 'danger',
        onSubmit: () => api(`/experiences/${panel.universeId}/import/logs`, { method: 'DELETE' }),
      });
      if (!removed) return;
      toast('The imported logs were deleted.');
      load();
    }

    async function load() {
      try {
        const { infractions, notes, tickets, logs, insightDays, importedLogs, retentionDays } = await api(`/experiences/${panel.universeId}/data`);
        if (!scope.alive) return;
        const parts = drawExports({ notes, tickets }).map(({ id }) => id);
        fill(
          stored,
          element(
            'dl',
            { class: 'srx-facts' },
            fact('Infractions', numbers.format(infractions)),
            parts.includes('notes') ? fact('Staff notes', numbers.format(notes)) : null,
            parts.includes('tickets') ? fact('Help tickets', numbers.format(tickets)) : null,
            fact('Logs', `${plural(logs, 'entry', 'entries')}, kept for ${retentionDays.logs} days`),
            fact('Insights', `${plural(insightDays, 'day')}, kept for ${retentionDays.insights} days`),
            importedLogs ? fact('Imported logs', `${plural(importedLogs.count, 'entry', 'entries')}, until ${days.format(new Date(importedLogs.keptUntil))}`) : null
          ),
          importedLogs
            ? element('div', { class: 'srx-actions' }, button('Delete imported logs', { small: true, kind: 'danger', iconName: 'trash', onClick: () => removeImported(importedLogs.count) }))
            : null
        );
      } catch (err) {
        if (scope.alive) fill(stored, alertBox(err.message, 'error'), button('Try again', { iconName: 'refresh', small: true, onClick: load }));
      }
    }

    drawExports({});
    fill(
      content,
      section('What the web panel has', stored),
      exportNotice(),
      section('Backup', backup),
      section('Spreadsheets', spreadsheets),
      section('Import a backup', importCard(panel, load))
    );
    load();
  }

  // ---------- settings (owner) ----------

  function connectionCard(panel) {
    const { experience } = panel.data;
    const replace = button('Create a new key', { iconName: 'key' });
    replace.addEventListener('click', async () => {
      const result = await openDialog({
        title: 'Create a new connection key?',
        intro: 'Game servers using the current key stop connecting until you put the new key in SRXAdminSettings and publish the game.',
        submitLabel: 'Create a new key',
        submitKind: 'danger',
        onSubmit: () => api(`/experiences/${panel.universeId}/key`, { method: 'POST' }),
      });
      if (!result) return;
      await showKey(result.key, experience.name, true);
      panel.refresh();
    });
    return card(
      element(
        'dl',
        { class: 'srx-facts' },
        fact('Key', element('code', { class: 'srx-mono', text: `${experience.keyPrefix ?? 'srxk_'}…` })),
        fact('Connected', when(experience.connectedAt, { exact: true })),
        fact('Last heartbeat', experience.lastHeartbeatAt ? when(experience.lastHeartbeatAt) : 'Never'),
        fact('SRX version', experience.version || '—'),
        fact('Settings received', experience.configured ? 'Yes' : 'Not yet')
      ),
      muted("The key is only shown once. If it's lost or leaked, create a new one: the old one stops working straight away."),
      element('div', { class: 'srx-actions' }, replace)
    );
  }

  function openCloudCard(panel, redraw) {
    const { openCloud } = panel.data.experience;
    const uses = [
      ['bans', 'Bans', 'Bans and unbans happen straight away, and the ban list comes from Roblox.'],
      ['datastores', 'Data stores', "Players' infractions are read from your game's DataStore."],
      ['messaging', 'Messaging', 'Not checked.'],
    ];
    const status = openCloud.configured
      ? element('p', {}, 'A key ending in ', element('code', { class: 'srx-mono', text: openCloud.last4 ?? '????' }), ' is saved.')
      : muted('No key is saved. Bans wait for a game server to be running, and infractions come from the SRX records.');
    const permissionList = openCloud.configured
      ? element(
          'ul',
          { class: 'srx-permissions srx-permissions-wide' },
          uses.map(([key, label, text]) =>
            element(
              'li',
              { class: openCloud.permissions[key] ? 'srx-yes' : 'srx-no' },
              icon(openCloud.permissions[key] ? 'check' : 'close', 16),
              element('strong', { text: label }),
              element('span', { class: 'srx-muted', text: openCloud.permissions[key] || key === 'messaging' ? text : "This key can't do this." })
            )
          )
        )
      : null;
    if (!openCloud.available) {
      return card(status, permissionList, alertBox("Open Cloud keys can't be saved on this website yet, because it has no encryption key set up.", 'warning'));
    }

    const notices = element(
      'div',
      { class: 'srx-callouts' },
      callout(
        'warning',
        'alert',
        "This is optional. We're not asking for your key.",
        element('p', {
          text: "You don't need one to use the panel. All it adds is that bans also work while none of your servers are running, and that the ban list and infractions come straight from Roblox.",
        }),
        element('p', { text: "If you'd like that and add a key, it's entirely your own choice and your own responsibility." })
      ),
      callout(
        'success',
        'shield',
        'If you add one, your key and data stay protected.',
        element(
          'ul',
          {},
          [
            "The key is encrypted before it's saved. Nobody can see it on the panel after that, not even you: you only see its last 4 characters.",
            "It's only ever sent to Roblox, for this experience's bans and infractions. It's never in logs or backups.",
            'You can remove it here at any time. That deletes it straight away, and so does disconnecting the experience.',
          ].map((text) => element('li', { text }))
        )
      )
    );
    const keyField = textField('apiKey', openCloud.configured ? 'Replace the key' : 'API key', {
      type: 'password',
      required: true,
      placeholder: 'Paste your Open Cloud API key',
      hint: "Create one at create.roblox.com under Open Cloud → API Keys. Only give it this experience, with user-restrictions (read and write) and data stores (read entries), so it can't be used for anything else.",
      extra: { maxlength: 4000, spellcheck: 'false' },
    });
    const save = button('Save key', { kind: 'primary', type: 'submit', iconName: 'cloud' });
    const remove = openCloud.configured ? button('Remove key', { kind: 'danger', iconName: 'trash' }) : null;
    const form = element('form', { class: 'srx-form' }, keyField.node, element('div', { class: 'srx-form-actions' }, save, remove));
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      save.disabled = true;
      try {
        await api(`/experiences/${panel.universeId}/opencloud`, { method: 'PUT', body: { apiKey: keyField.input.value.trim() } });
        keyField.input.value = '';
        toast('Open Cloud key saved.');
        await panel.refresh();
        redraw();
      } catch (err) {
        toast(err.message, 'error');
        save.disabled = false;
      }
    });
    remove?.addEventListener('click', async () => {
      const removed = await openDialog({
        title: 'Remove the Open Cloud key?',
        intro: 'Bans wait for a game server again, and infractions come from the SRX records.',
        submitLabel: 'Remove',
        submitKind: 'danger',
        onSubmit: () => api(`/experiences/${panel.universeId}/opencloud`, { method: 'DELETE' }),
      });
      if (!removed) return;
      toast('Open Cloud key removed.');
      await panel.refresh();
      redraw();
    });
    return card(notices, status, permissionList, form);
  }

  function themeCard(panel) {
    const sources = { player: 'your in-game theme', experience: "the experience's default theme" };
    return card(muted(`The panel has ${sources[panel.data.theme.source] ?? 'no theme'} behind it. Change your theme in-game and it changes here too.`));
  }

  function disconnectCard(panel) {
    const { name } = panel.data.experience;
    const disconnect = button('Disconnect this experience', { kind: 'danger', iconName: 'trash' });
    disconnect.addEventListener('click', () => disconnectExperience(panel.universeId, name, { alerts: Boolean(panel.data.experience.discordAlerts?.connected) }));
    return card(muted("Disconnect the experience if you don't want to use the SRX Web Panel with it any more."), element('div', { class: 'srx-actions' }, disconnect));
  }

  // Who can use the panel for the experience, by the settings its game sent
  function accessRanksCard(panel) {
    const { configured, ranks } = panel.data.experience;
    if (!configured) return card(muted('The ranks that can use the web panel show up here once your game has connected.'));
    const allowed = ranks.filter((rank) => rank.canUsePanel).sort((a, b) => b.id - a.id);
    return card(
      element('p', {
        class: 'srx-access-rank',
        text: allowed.length ? "You can, as the experience's owner, and so can staff with these ranks:" : "Only you can, as the experience's owner.",
      }),
      allowed.length ? element('div', { class: 'srx-actions' }, allowed.map((rank) => rankChip(rank.name, rank.colour))) : null,
      muted('To change this, edit SRXAdminSettings in your game: a rank needs CanUsePanel, and has to be at least MinRank in WebSettings (SRX 3.3.1 or newer).')
    );
  }

  // Who can delete logs and infractions on the web panel, besides the experience's owner
  function deletionCard(panel) {
    const { configured, ranks, webPermissions } = panel.data.experience;
    if (!configured) return card(muted('Only you can delete logs and infractions. Once your game has connected, you can let staff do it too.'));
    const { deleteLogs, manageInfractions, gameRank } = webPermissions;
    const allowed = ranks.filter((rank) => rank.canUsePanel).sort((a, b) => b.id - a.id);
    const andHigher = (rank) => (rank === allowed[0] ? rank.name : `${rank.name} and higher`);
    const lowestInGame = gameRank === null ? null : allowed.findLast((rank) => rank.id >= gameRank);
    const inGame = !lowestInGame ? 'only you' : lowestInGame === allowed.at(-1) ? 'everyone who can use the web panel' : andHigher(lowestInGame);

    // The first option is what it is until something else is picked: `[value, text]`
    function rankField(id, label, [unset, first], current, options = []) {
      const values = [...options, ...allowed.map((rank) => [rank.id, andHigher(rank)])];
      // A rank that's gone from the game since
      if (typeof current === 'number' && !values.some(([value]) => value === current)) values.push([current, `Rank ${current} and higher`]);
      const field = selectField(id, label, first, values);
      field.input.value = values.some(([value]) => value === current) ? String(current) : '';
      const value = () => (/^-?\d+$/.test(field.input.value) ? Number(field.input.value) : field.input.value || unset);
      return { ...field, value };
    }
    const logsField = rankField('srx-delete-logs', 'Who can delete logs', ['owner', 'Only you'], deleteLogs);
    const infractionsField = rankField('srx-delete-infractions', 'Who can delete infractions', ['game', `Same as in-game (${inGame})`], manageInfractions, [['owner', 'Only you']]);

    const save = button('Save', { kind: 'primary', iconName: 'check', type: 'submit' });
    const form = element(
      'form',
      { class: 'srx-form' },
      logsField.node,
      muted("One entry at a time, or everything their filters show. Staff can't delete Moderation entries, as those show what your staff did, and every deletion is logged as one."),
      infractionsField.node,
      muted('Only warnings can be deleted, as kicks, bans and unbans stay on record. In-game, ManageInfractionRank in SRXAdminSettings decides who can.'),
      element('div', { class: 'srx-form-actions' }, save)
    );
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      save.disabled = true;
      try {
        const body = { deleteLogs: logsField.value(), manageInfractions: infractionsField.value() };
        await api(`/experiences/${panel.universeId}/permissions`, { method: 'PUT', body });
        toast('Saved.');
        panel.refresh();
      } catch (err) {
        toast(err.message, 'error');
      }
      save.disabled = false;
    });
    return card(muted('You can always delete both, as the experience’s owner.'), form);
  }

  // What Discord's page for picking a channel came back with (?discord=)
  const DISCORD_RESULTS = {
    connected: ['The Discord channel is connected.', 'success'],
    cancelled: ['No Discord channel was connected.', 'warning'],
    failed: ["The Discord channel couldn't be connected. Please try again.", 'error'],
  };

  // The Discord channel that alerts for staff go to. It's only drawn again when something about it changes.
  function discordSection(panel) {
    const path = `/experiences/${panel.universeId}/discord`;
    const box = element('div', { class: 'srx-card' });
    let drawn = null;

    // Discord's own page asks for the server and the channel, and comes back here
    async function connect({ currentTarget: control }) {
      control.disabled = true;
      try {
        const { url } = await api(path, { method: 'POST' });
        if (typeof url !== 'string' || !url.startsWith('https://discord.com/')) throw new Error("Discord's page couldn't be opened. Please try again.");
        location.assign(url);
      } catch (err) {
        toast(err.message, 'error');
      }
      control.disabled = false;
    }

    async function test({ currentTarget: control }) {
      control.disabled = true;
      try {
        const { discordAlerts } = await api(`${path}/test`, { method: 'POST' });
        panel.update({ discordAlerts });
        toast('Test alert sent. It should be in the channel now.');
      } catch (err) {
        toast(err.message, 'error');
        // It can have turned out that the channel isn't connected any more
        await panel.refresh();
      }
      control.disabled = false;
      draw();
      // Disabling it took the focus away, unless it's gone altogether
      if (document.activeElement === document.body) (control.isConnected ? control : box.querySelector('button'))?.focus({ preventScroll: true });
    }

    async function disconnect() {
      const result = await openDialog({
        title: 'Disconnect the Discord channel?',
        intro: "Your game's alerts stop going there. The ones that are there already stay.",
        submitLabel: 'Disconnect',
        submitKind: 'danger',
        onSubmit: () => api(path, { method: 'DELETE' }),
      });
      if (!result) return;
      panel.update({ discordAlerts: result.discordAlerts });
      toast('The Discord channel is disconnected.');
      draw();
      box.querySelector('button')?.focus({ preventScroll: true });
    }

    // Why the game doesn't send any, if it doesn't
    function gameProblem({ enabledInGame }, configured) {
      const where = 'STAFF_ALERTS, under WebhookSettings in SRXAdminSettings';
      if (enabledInGame) return null;
      if (enabledInGame === false) return `Alerts are turned off in your game, so it doesn't send any. Turn on ${where}, and publish the game.`;
      if (configured) return `Your game's version of SRX doesn't have alerts. Update SRX to 3.5 or newer, turn on ${where}, and publish the game.`;
      return `Your game hasn't connected yet. For alerts, it needs SRX 3.5 or newer, and ${where}, turned on.`;
    }

    function draw() {
      const { discordAlerts: alerts, configured } = panel.data.experience;
      const latest = JSON.stringify([alerts, configured]);
      if (!alerts || latest === drawn) return;
      drawn = latest;
      const { available, connected, guildId, channelId, connectedAt, connectedBy, problem } = alerts;
      const inGame = gameProblem(alerts, configured);
      const channel = ID.test(guildId ?? '') && ID.test(channelId ?? '') ? `https://discord.com/channels/${guildId}/${channelId}` : null;
      const connectButton = (label, kind) => button([discordLogo(18), label], { kind, onClick: connect });
      fill(
        box,
        muted(
          'Your staff get a message in a Discord channel when the anti-exploit catches someone, and when a player sends a help ticket or asks for help. With its buttons they can kick or ban the player, or answer the ticket, right from Discord.'
        ),
        available
          ? null
          : alertBox("This copy of the web panel has no Discord bot, so a channel can't be connected here. Alerts can go to a webhook link instead: put one in STAFF_ALERTS, under WebhookSettings in SRXAdminSettings."),
        problem ? alertBox(problem, 'warning') : null,
        inGame ? alertBox(inGame, 'warning') : null,
        connected
          ? element(
              'dl',
              { class: 'srx-facts' },
              fact('Channel', channel ? element('a', { class: 'srx-external', href: channel, target: '_blank', rel: 'noopener noreferrer' }, 'Open it in Discord', icon('external', 14)) : '—'),
              fact('Connected', [when(connectedAt, { exact: true }), connectedBy ? ` by @${connectedBy}` : null])
            )
          : null,
        available
          ? element(
              'p',
              { class: 'srx-muted' },
              'The buttons work for staff who linked their Discord and Roblox accounts on this website, under ',
              element('a', { class: 'srx-user-link', href: '/account', text: 'Linked accounts' }),
              '. They can do the same with them as on the web panel.'
            )
          : null,
        available && !connected ? muted("Discord asks you for the server and the channel. You need the Manage Webhooks permission there.") : null,
        element(
          'div',
          { class: 'srx-actions' },
          available && connected ? button('Send a test alert', { kind: 'primary', iconName: 'send', onClick: test }) : null,
          available ? connectButton(...(connected ? ['Connect another channel', ''] : ['Connect a Discord channel', 'discord'])) : null,
          connected ? button('Disconnect', { kind: 'danger', iconName: 'trash', onClick: disconnect }) : null
        )
      );
    }

    draw();
    panel.onData(draw);
    return section('Discord alerts', box);
  }

  function renderSettings({ panel, content, scope, route: next }) {
    const discord = panel.data.experience.discordAlerts ? discordSection(panel) : null;
    const draw = () => {
      // Saving or removing an Open Cloud key can be done after they went to another tab, which has the page then
      if (!scope.alive) return;
      fill(
        content,
        section('Connection', connectionCard(panel)),
        section('Who can use the web panel', accessRanksCard(panel)),
        section('Who can delete logs and infractions', deletionCard(panel)),
        discord,
        section('Roblox Open Cloud (optional)', openCloudCard(panel, draw)),
        section('Theme', themeCard(panel)),
        section('Disconnect', disconnectCard(panel))
      );
    };
    draw();
    if (next.discord) {
      forgetParam('discord');
      if (Object.hasOwn(DISCORD_RESULTS, next.discord)) toast(...DISCORD_RESULTS[next.discord]);
      discord?.scrollIntoView({ block: 'center' });
    }
  }

  // ---------- starting up ----------

  let hostedNoticeShown = false;

  // Only on the SR Studios website: the panel there runs on free hosting, and may be removed once its free usage limits
  // run out. Dismissing the notice hides it for 30 days.
  function showHostedNotice() {
    if (!state.me.hostedNotice || hostedNoticeShown) return;
    hostedNoticeShown = true;
    let dismissedAt = 0;
    try {
      dismissedAt = Number(localStorage.getItem(HOSTED_NOTICE_KEY)) || 0;
    } catch {
      // Storage is blocked, so it can't be dismissed for long
    }
    if (Date.now() - dismissedAt < HOSTED_NOTICE_FOR) return;

    const close = element('button', { type: 'button', class: 'srx-hosted-close', 'aria-label': 'Dismiss this notice' }, icon('close', 16));
    const notice = element(
      'aside',
      { class: 'srx-hosted', 'aria-label': 'About the SRX Web Panel on this website' },
      icon('alert', 18),
      element(
        'p',
        {},
        element('strong', { text: 'Heads up: ' }),
        'the SRX Web Panel on the SR Studios website runs on free hosting and database tiers. Once their free usage limits run out, the web panel will be removed from this website, and a paid service might be offered in its place. You can already ',
        element('a', { href: SELF_HOSTING_GUIDE, target: '_blank', rel: 'noopener', text: 'host your own copy' }),
        ' for free.'
      ),
      close
    );
    close.addEventListener('click', () => {
      try {
        localStorage.setItem(HOSTED_NOTICE_KEY, String(Date.now()));
      } catch {
        // It just shows again next time
      }
      notice.remove();
      // Focus would otherwise drop back to the top of the page
      app.querySelector('h1')?.focus({ preventScroll: true });
    });
    app.before(notice);
  }

  async function start() {
    try {
      state.me = await api('/me');
    } catch (err) {
      fill(app, shell(errorCard(err, start)));
      return;
    }
    showHostedNotice();
    render();
  }

  window.addEventListener('popstate', () => {
    navigated = true;
    if (state.me) render();
  });
  start();
})();
