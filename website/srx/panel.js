// The SRX Web Panel (/srx and /srx/admin). Logged out, it offers logging in with Roblox (or with Discord, using the
// Roblox account linked to it). Logged in, it lists the experiences you can moderate and opens a panel for each one, in
// the look you picked for the in-game panel (V2 or V3) with your in-game theme behind it. Everything is built with DOM
// methods and textContent: nothing from the server is ever parsed as HTML.
(() => {
  const app = document.getElementById('srx-app');
  if (!app) return;

  const ROBLOX_IMAGE = /^https:\/\/[a-z0-9.-]+\.rbxcdn\.com\/[^\s"'()\\<>]+$/i;
  const COLOUR = /^#[0-9a-f]{6}$/i;
  const ID = /^\d{1,20}$/;
  const LOOKUP = /^(?:[A-Za-z0-9_]{3,20}|\d{1,20})$/;
  const SVG = 'http://www.w3.org/2000/svg';
  const LIMITS = { reason: 400, privateReason: 1000, message: 200 };
  const INCIDENT_SOURCES = ['web', 'web-login', 'game-api', 'game-auth', 'game-remote'];
  const DISCORD_LOGO =
    'M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03ZM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418Zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418Z';
  // The notice that the panel on the SR Studios website is moving to a paid service comes back this long after it's dismissed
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
    node.append(...children.flat().filter((child) => child != null && child !== false));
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
  const plural = (count, word) => `${numbers.format(count)} ${word}${count === 1 ? '' : 's'}`;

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

  const shortJob = (jobId) => (jobId && jobId.length > 12 ? `${jobId.slice(0, 8)}…` : jobId || '—');

  // ---------- talking to the website ----------

  class ApiError extends Error {
    constructor(status, code, message) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }

  async function api(path, { method = 'GET', body } = {}) {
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
    const data = await res.json().catch(() => null);
    if (res.ok) return data ?? {};
    if (res.status === 401 && data?.error === 'not_logged_in' && state.me?.user) {
      // The log-in ran out (or the website restarted)
      state.me.user = null;
      queueMicrotask(render);
    }
    throw new ApiError(res.status, data?.error ?? 'error', data?.message || `Something went wrong (error ${res.status}). Please try again.`);
  }

  // ---------- messages ----------

  const toasts = element('div', { class: 'srx-toasts', 'data-ui': 'v3', 'aria-live': 'polite' });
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
    const node = element(
      'div',
      { class: 'srx-field' },
      element('label', { for: id, class: 'srx-label' }, element('span', { text: label }), counter),
      input,
      hint ? element('p', { id: `${id}-hint`, class: 'srx-hint', text: hint }) : null
    );
    return { name, node, input, value: () => input.value.trim() };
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
    };
  }

  const reasonField = (label = 'Reason', hint) =>
    textField('reason', label, { multiline: true, maxLength: LIMITS.reason, hint, placeholder: 'Shown to the player' });
  const privateField = () =>
    textField('privateReason', 'Private notes', { multiline: true, maxLength: LIMITS.privateReason, placeholder: 'Only staff can see these' });
  const values = (fields) => Object.fromEntries(fields.map((field) => [field.name, field.value()]));

  let dialogLook = 'v3';

  // A modal dialog with a form. When `onSubmit` throws, its message is shown in the dialog, which stays open. Resolves
  // with what onSubmit returned, or null if it was closed without submitting.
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
      const dialog = element('dialog', { class: 'srx-dialog', 'data-ui': dialogLook, 'aria-labelledby': titleId }, form);
      let result = null;

      cancel.addEventListener('click', () => dialog.close());
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!onSubmit) return dialog.close();
        error.hidden = true;
        submit.disabled = true;
        try {
          result = (await onSubmit(values(fields))) ?? true;
          dialog.close();
        } catch (err) {
          error.textContent = err.message;
          error.hidden = false;
        } finally {
          submit.disabled = false;
        }
      });
      dialog.addEventListener('close', () => {
        dialog.remove();
        resolve(result);
      });
      document.body.append(dialog);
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
    };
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

  const fill = (node, ...children) => node.replaceChildren(...children.flat().filter((child) => child != null && child !== false));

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
    dialogLook = 'v3';
    if (next.admin) {
      view = { kind: 'admin', scope };
      showAdmin(scope);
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

  const shell = (...children) => element('div', { class: 'srx-shell', 'data-ui': 'v3' }, ...children);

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
      'The panel looks like the in-game one you picked, with your theme behind it.',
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
          state.me.siteOwner ? element('p', { class: 'srx-fine' }, appLink('/srx/admin', { text: 'Open the incident log' })) : null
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

  // The header above the experience list and the incident log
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

  function experienceCard(experience) {
    const online = experience.online.servers
      ? `${plural(experience.online.servers, 'server')} · ${plural(experience.online.players, 'player')}`
      : 'No servers running';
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
            rankChip(experience.rankName, experience.rankColour)
          ),
          element('p', { class: 'srx-muted srx-small' }, element('span', { class: `srx-dot${experience.online.servers ? ' srx-dot-on' : ''}`, 'aria-hidden': 'true' }), online)
        )
      )
    );
  }

  function connectableCard(game) {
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
    const creator = game.creator?.type === 'Group' ? `Group: ${game.creator.name}` : 'Your experience';
    return element(
      'li',
      { class: 'srx-experience srx-experience-static' },
      avatar(game.iconUrl, game.name, 'srx-experience-icon'),
      element('div', { class: 'srx-experience-text' }, element('h3', { text: game.name }), element('p', { class: 'srx-muted srx-small', text: creator })),
      connect
    );
  }

  async function showPicker(scope) {
    setTitle('Your experiences');
    const body = element('div', { class: 'srx-page-body' }, loading('Loading your experiences…'));
    const adminLink = state.me.siteOwner ? appLink('/srx/admin', { class: 'srx-button srx-button-small' }, icon('shield', 16), 'Incident log') : null;
    show(shell(pageHeader('Your experiences', 'Pick an experience to moderate, or connect one you own.', adminLink), body));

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

  // The website owner's log of every rate-limit incident
  function showAdmin(scope) {
    setTitle('Incident log');
    if (!state.me.siteOwner) {
      show(
        notice(
          'shield',
          'No access',
          'The incident log is only for the owner of this website.',
          appLink('/srx', { class: 'srx-button' }, icon('back', 16), 'SRX Web Panel'),
          !state.me.primary && state.me.robloxLoginAvailable ? loginLink('/srx/admin') : null
        )
      );
      return;
    }

    const filter = element(
      'select',
      { id: 'srx-source', class: 'srx-input srx-select' },
      element('option', { value: '', text: 'All sources' }),
      INCIDENT_SOURCES.map((source) => element('option', { value: source, text: source }))
    );
    const rows = element('tbody');
    const status = element('div', { class: 'srx-table-status' });
    const more = button('Load more', { small: true, hidden: true });
    let before = null;

    async function load(reset) {
      if (reset) {
        before = null;
        rows.replaceChildren();
      }
      more.disabled = true;
      fill(status, loading('Loading incidents…'));
      try {
        const params = new URLSearchParams({ limit: '50', ...(filter.value ? { source: filter.value } : {}), ...(before ? { before } : {}) });
        const data = await api(`/admin/incidents?${params}`);
        if (!scope.alive) return;
        rows.append(...data.incidents.map(incidentRow));
        before = data.nextBefore;
        more.hidden = !before;
        fill(status, rows.children.length ? null : muted('No incidents. Nothing has gone over the rate limits lately.'));
      } catch (err) {
        if (scope.alive) fill(status, alertBox(err.message, 'error'));
      }
      more.disabled = false;
    }

    filter.addEventListener('change', () => load(true));
    more.addEventListener('click', () => load(false));
    show(
      shell(
        pageHeader(
          'Incident log',
          'Requests that went over the SRX rate limits, and remote spam reported by games. Incidents are deleted 90 days after their last hit.',
          appLink('/srx', { class: 'srx-button srx-button-small' }, icon('back', 16), 'Experiences')
        ),
        element(
          'div',
          { class: 'srx-page-body' },
          element(
            'div',
            { class: 'srx-toolbar' },
            element('label', { for: 'srx-source', class: 'srx-label', text: 'Source' }),
            filter,
            button('Refresh', { iconName: 'refresh', small: true, onClick: () => load(true) })
          ),
          element(
            'div',
            { class: 'srx-table-wrap' },
            element(
              'table',
              { class: 'srx-table' },
              element('caption', { class: 'srx-visually-hidden', text: 'Rate-limit incidents, newest first' }),
              element('thead', {}, element('tr', {}, INCIDENT_HEADINGS.map((heading) => element('th', { scope: 'col', text: heading })))),
              rows
            )
          ),
          status,
          more
        )
      )
    );
    load(true);
  }

  // ---------- the experience panel ----------

  const TABS = [
    { id: 'overview', label: 'Overview', icon: 'home', render: renderOverview },
    { id: 'bans', label: 'Bans', icon: 'ban', render: renderBans },
    { id: 'users', label: 'User lookup', icon: 'search', render: renderLookup },
    { id: 'actions', label: 'Actions', icon: 'list', render: renderActions },
    { id: 'settings', label: 'Settings', icon: 'settings', ownerOnly: true, render: renderSettings },
    { id: 'incidents', label: 'Incidents', icon: 'alert', ownerOnly: true, render: renderIncidents },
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

  function staffList(staff) {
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
            element('strong', { text: member.displayName || member.username }),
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
              element('td', { text: [server.version, server.panelVersion].filter(Boolean).join(' · ') || '—' }),
              element('td', { text: server.privateServer ? 'Private' : 'Public' }),
              element('td', {}, when(server.lastSeen))
            )
          )
        )
      )
    );
  }

  function experienceInfo(experience) {
    const creator = experience.creator ? `${experience.creator.type === 'Group' ? 'Group' : 'User'}: ${experience.creator.name}` : '—';
    return element(
      'div',
      { class: 'srx-card srx-experience-info' },
      element('h2', { class: 'srx-section-title', text: 'Experience' }),
      element(
        'div',
        { class: 'srx-experience-info-head' },
        avatar(experience.iconUrl, experience.name, 'srx-experience-icon'),
        element('strong', { text: experience.name })
      ),
      element('dl', { class: 'srx-facts srx-facts-stacked' }, fact('Owner', creator), fact('Universe ID', String(experience.universeId)), fact('SRX version', experience.version || '—'))
    );
  }

  // Builds the panel for an experience, in the look of the in-game panel the player picked. Returns { root, showTab }.
  function buildPanel(scope, initial) {
    let data = initial;
    const look = data.theme.uiVersion === 'v2' ? 'v2' : 'v3';
    dialogLook = look;
    const universeId = String(data.experience.universeId);
    const tabs = TABS.filter((tab) => !tab.ownerOnly || data.me.permissions.manageConnection);
    const listeners = new Set();
    let tabScope = null;
    scope.onDispose(() => tabScope?.dispose());

    const background = element('div', { class: 'srx-panel-bg', 'aria-hidden': 'true' });
    applyTheme(background, data.theme);
    const title = element('h1', { id: 'srx-panel-title', class: 'srx-title', tabindex: '-1' });
    const content = element('div', { class: 'srx-content' });
    const navLinks = tabs.map((tab) =>
      appLink(experienceUrl(universeId, tab.id), { class: 'srx-nav-item', 'data-tab': tab.id }, icon(tab.icon), element('span', { text: tab.label }))
    );
    const nav = element('nav', { class: 'srx-nav', 'aria-label': 'Panel sections' }, element('ul', {}, navLinks.map((link) => element('li', {}, link))));
    const chip = element('span', { class: 'srx-chip' });
    const clockNode = element('time', { class: 'srx-clock' });
    const backLink = appLink('/srx', { class: 'srx-back' }, icon('back', 16), 'All experiences');
    const serverInfo = element('div', { class: 'srx-card srx-server-info' });
    const staffBox = element('div', { class: 'srx-card srx-staff-box' });
    const infoBox = element('div');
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
      // The side columns are only in the V2 look
      if (look !== 'v2') return;
      fill(
        serverInfo,
        element('h2', { class: 'srx-section-title', text: 'Servers' }),
        element(
          'dl',
          { class: 'srx-facts srx-facts-stacked' },
          fact('Online', summary),
          fact('Last heartbeat', experience.lastHeartbeatAt ? when(experience.lastHeartbeatAt) : 'Never'),
          fact('Local time', clockNode)
        )
      );
      fill(staffBox, element('h2', { class: 'srx-section-title', text: 'Staff online' }), staffList(experience.staffOnline));
      fill(infoBox, experienceInfo(experience));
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
        for (const listener of listeners) listener(data);
      } catch (err) {
        if (err.status === 404 && scope.alive) {
          toast("You can't use the panel for this experience any more.", 'error');
          navigate('/srx', { replace: true });
        }
      }
    }

    const root = element('section', { class: 'srx-panel', 'data-ui': look, 'aria-labelledby': 'srx-panel-title' }, background);
    if (look === 'v2') {
      root.append(
        element(
          'div',
          { class: 'srx-frame' },
          element('aside', { class: 'srx-left', 'aria-label': 'You and the panel sections' }, userBox, nav, serverInfo, backLink),
          element('div', { class: 'srx-center' }, element('header', { class: 'srx-center-head' }, title), content),
          element('aside', { class: 'srx-right', 'aria-label': 'Experience' }, staffBox, infoBox)
        )
      );
    } else {
      root.append(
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
    }
    updateChrome();
    tick();
    scope.every(10_000, tick);
    scope.every(30_000, () => {
      if (!document.hidden) refresh();
    });

    const panel = {
      root,
      look,
      universeId,
      get data() {
        return data;
      },
      refresh,
      onData: (listener) => listeners.add(listener),
      showTab(next) {
        const tab = tabs.find((item) => item.id === next.tab) ?? tabs[0];
        if (tab.id !== next.tab) history.replaceState(null, '', experienceUrl(universeId, tab.id));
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
    lookup: 'Asked a game server for their latest records. Check back in a moment.',
  };

  const sendAction = (panel, type, body) => api(`/experiences/${panel.universeId}/actions`, { method: 'POST', body: { type, ...body } });

  function banFields(panel, { withTarget = true } = {}) {
    return [
      withTarget
        ? textField('target', 'Player', {
            required: true,
            placeholder: 'Username or user ID',
            extra: { pattern: '[A-Za-z0-9_]{3,20}|[0-9]{1,20}', title: 'A Roblox username or user ID', spellcheck: 'false' },
          })
        : null,
      reasonField(),
      privateField(),
      durationField(),
      checkField('excludeAlts', "Exclude alt accounts (don't ban their alts)", { checked: panel.data.experience.excludeAltsInBans }),
    ].filter(Boolean);
  }

  // A form on the page that sends an action, then clears itself
  function actionForm(panel, type, fields, submitLabel, { kind = 'primary', iconName, onSent } = {}) {
    const submit = button(submitLabel, { kind, iconName, type: 'submit' });
    const form = element('form', { class: 'srx-form' }, fields.map((field) => field.node), element('div', { class: 'srx-form-actions' }, submit));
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

  // Warning, kicking, banning or unbanning someone from their profile or the ban list
  function moderate(panel, type, target, onSent) {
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
      fields: setup.fields,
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

  const STATUS = { pending: ['Waiting', 'muted'], claimed: ['Running', 'accent'], completed: ['Done', 'success'], failed: ['Failed', 'danger'] };
  const ACTION_NAMES = { ban: 'Ban', unban: 'Unban', kick: 'Kick', warn: 'Warn', announce: 'Announcement', lookup: 'Lookup', deleteInfraction: 'Delete infraction' };
  const TYPE_KINDS = { Ban: 'danger', Unban: 'success', Kick: 'warning', Warn: 'caution', Announcement: 'accent', Lookup: 'muted' };

  function userLink(panel, userId, username) {
    return appLink(experienceUrl(panel.universeId, 'users', { user: String(userId) }), {
      class: 'srx-user-link',
      text: username ? `@${username}` : `#${userId}`,
    });
  }

  function actionItem(panel, action) {
    const [label, kind] = STATUS[action.status] ?? [action.status, 'muted'];
    const name = ACTION_NAMES[action.type] ?? action.type;
    const params = action.params ?? {};
    const details = [
      params.message ? `“${params.message}”` : null,
      params.reason || null,
      action.type === 'ban' ? (params.durationDays ? plural(params.durationDays, 'day') : 'Permanent') : null,
      params.appliedViaCloud ? 'Applied through Open Cloud' : null,
    ].filter(Boolean);
    return element(
      'li',
      { class: 'srx-action' },
      badge(name, TYPE_KINDS[name] ?? 'muted'),
      element(
        'div',
        { class: 'srx-action-main' },
        element(
          'p',
          {},
          action.targetId ? userLink(panel, action.targetId, action.targetName) : element('span', { text: 'Every server' }),
          details.length ? element('span', { class: 'srx-muted', text: ` · ${details.join(' · ')}` }) : null
        ),
        element(
          'p',
          { class: 'srx-muted srx-small' },
          `By @${action.actor?.username ?? 'unknown'} · `,
          when(action.createdAt),
          action.error ? element('span', { class: 'srx-error-text', text: ` · ${action.error}` }) : null
        )
      ),
      badge(label, kind)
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

  function accessCard(data) {
    const { me } = data;
    const labels = {
      ban: 'Ban',
      unban: 'Unban',
      kick: 'Kick',
      warn: 'Warn',
      announce: 'Announce',
      manageInfractions: 'Delete infractions',
      manageConnection: 'Manage the connection',
    };
    return card(
      element('p', { class: 'srx-access-rank' }, 'You have the ', rankChip(me.rankName, me.rankColour), me.role === 'owner' ? " rank as the experience's owner." : ' rank.'),
      element(
        'ul',
        { class: 'srx-permissions' },
        Object.entries(labels).map(([key, label]) =>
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
    });
    return actionForm(panel, 'announce', [message], 'Send announcement', { iconName: 'megaphone' });
  }

  function renderOverview({ panel, content }) {
    const stats = element('div', { class: 'srx-stats' });
    const servers = element('div');
    const staff = panel.look === 'v3' ? element('div', { class: 'srx-card' }) : null;
    const update = ({ experience }) => {
      fill(
        stats,
        stat('server', 'Servers', numbers.format(experience.servers.length)),
        stat('users', 'Players', numbers.format(experience.playerCount)),
        stat('shield', 'Staff online', numbers.format(experience.staffOnline.length)),
        stat('clock', 'Last heartbeat', experience.lastHeartbeatAt ? shortAgo(experience.lastHeartbeatAt) : 'Never')
      );
      fill(servers, experience.servers.length ? serversTable(experience.servers) : card(muted('No game servers are running right now.')));
      if (staff) fill(staff, staffList(experience.staffOnline));
    };
    update(panel.data);
    panel.onData(update);

    const { experience, me } = panel.data;
    fill(
      content,
      experience.lastHeartbeatAt ? null : setupNotice(panel),
      stats,
      section('Game servers', servers),
      staff ? section('Staff online', staff) : null,
      me.permissions.announce ? section('Announcement', announceForm(panel)) : null,
      section('Your access', accessCard(panel.data))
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
          ban.staff ? ` by ${ban.staff.username ? `@${ban.staff.username}` : `#${ban.staff.userId}`}` : null,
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
        if (scope.alive) fill(status, alertBox(err.message, 'error'));
      }
      more.disabled = false;
    }

    more.addEventListener('click', () => load(false));
    const { permissions } = panel.data.me;
    fill(
      content,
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
    const { permissions } = panel.data.me;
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
      ? [muted("This is the experience's owner, who can't be moderated.")]
      : [
          permissions.warn ? button('Warn', { small: true, iconName: 'alert', onClick: () => moderate(panel, 'warn', user, reload) }) : null,
          permissions.kick ? button('Kick', { small: true, iconName: 'logout', onClick: () => moderate(panel, 'kick', user, reload) }) : null,
          permissions.ban && !ban ? button('Ban', { small: true, kind: 'danger', iconName: 'ban', onClick: () => moderate(panel, 'ban', user, reload) }) : null,
          permissions.unban && ban ? button('Unban', { small: true, kind: 'primary', iconName: 'check', onClick: () => moderate(panel, 'unban', user, reload) }) : null,
        ];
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
        element('div', { class: 'srx-actions' }, actions, refresh, robloxProfile(user.userId, 'Roblox profile'))
      )
    );
  }

  function deleteInfraction(panel, item, reload) {
    return openDialog({
      title: `Delete this ${String(item.type).toLowerCase()}?`,
      intro: "It's removed from the SRX records and from your game. This can't be undone.",
      submitLabel: 'Delete',
      submitKind: 'danger',
      onSubmit: async () => {
        const result = await api(`/experiences/${panel.universeId}/infractions/${encodeURIComponent(item.id)}`, { method: 'DELETE' });
        done('Infraction deleted.', result);
        reload();
        return result;
      },
    });
  }

  function infractionList(panel, data, reload) {
    const note = muted(
      data.infractionSource === 'datastore' ? "Read from your game's DataStore just now." : 'From the SRX records, which your game servers keep up to date.'
    );
    if (!data.infractions.length) return [card(muted('No infractions.')), note];
    const canDelete = panel.data.me.permissions.manageInfractions;
    const items = data.infractions.map((item) => {
      const by = item.staffName ? `@${item.staffName}` : item.staffId ? `#${item.staffId}` : 'unknown';
      const duration = item.duration && item.duration !== 'Not Applicable' ? `${item.duration} · ` : '';
      return element(
        'li',
        { class: 'srx-infraction' },
        badge(item.type, TYPE_KINDS[item.type] ?? 'muted'),
        element(
          'div',
          { class: 'srx-infraction-main' },
          element('p', { class: 'srx-infraction-reason', text: item.reason || 'No reason given' }),
          element('p', { class: 'srx-muted srx-small' }, `${duration}By ${by} · `, when(item.time * 1000), item.source === 'web' ? ' · from the web panel' : null)
        ),
        canDelete && item.deletable
          ? button('Delete', { small: true, kind: 'danger', iconName: 'trash', 'aria-label': `Delete the ${item.type} infraction`, onClick: () => deleteInfraction(panel, item, reload) })
          : null
      );
    });
    return [element('ul', { class: 'srx-list' }, items), note];
  }

  async function loadUser(panel, query, box, scope) {
    if (!LOOKUP.test(query)) {
      fill(box, alertBox('Enter a Roblox username (3 to 20 letters, numbers or underscores) or a user ID.', 'error'));
      return;
    }
    fill(box, loading('Looking them up…'));
    let data;
    try {
      data = await api(`/experiences/${panel.universeId}/users/${encodeURIComponent(query)}`);
    } catch (err) {
      if (scope.alive) fill(box, errorCard(err, () => loadUser(panel, query, box, scope)));
      return;
    }
    if (!scope.alive) return;
    const reload = () => loadUser(panel, query, box, scope);
    fill(box, profileCard(panel, data, reload), data.warning ? alertBox(data.warning, 'warning') : null, section('Infractions', infractionList(panel, data, reload)));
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
    fill(content, section('Find a player', form), result);
    if (next.user) loadUser(panel, next.user, result, scope);
    else fill(result, card(muted('Look up a player to see their ban and infractions, and to warn, kick or ban them.')));
  }

  // ---------- actions ----------

  function renderActions({ panel, content, scope }) {
    const list = element('ul', { class: 'srx-list' });
    const status = element('div', {}, loading('Loading actions…'));
    let busy = false;
    let waiting = false;

    async function load() {
      if (busy) return;
      busy = true;
      try {
        const data = await api(`/experiences/${panel.universeId}/actions?limit=50`);
        if (!scope.alive) return;
        fill(list, data.actions.map((action) => actionItem(panel, action)));
        waiting = data.actions.some((action) => action.status === 'pending' || action.status === 'claimed');
        fill(
          status,
          data.actions.length ? null : card(muted('Nothing has been done on the panel yet.')),
          waiting ? element('p', { class: 'srx-muted srx-small', text: 'Updating every few seconds while actions are waiting for a game server.' }) : null
        );
      } catch (err) {
        if (scope.alive) fill(status, alertBox(err.message, 'error'));
      } finally {
        busy = false;
      }
    }

    // Keeps checking while something is waiting for a game server
    scope.every(5000, () => {
      if (waiting && !document.hidden) load();
    });
    fill(
      content,
      section(
        'Recent actions',
        element(
          'div',
          { class: 'srx-section-tools' },
          muted('Everything done on the panel, newest first. Game servers pick actions up within seconds.'),
          button('Refresh', { small: true, iconName: 'refresh', onClick: load })
        ),
        list,
        status
      )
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

    const keyField = textField('apiKey', openCloud.configured ? 'Replace the key' : 'API key', {
      type: 'password',
      required: true,
      placeholder: 'Paste your Open Cloud API key',
      hint: "Create one at create.roblox.com under Open Cloud → API Keys, for this experience with user-restrictions (read and write) and data stores (read entries). It's stored encrypted, and only its last 4 characters are ever shown again.",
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
    return card(status, permissionList, form);
  }

  function lookCard(panel) {
    const { theme } = panel.data;
    const sources = {
      player: 'your in-game theme',
      experience: "the experience's default theme",
      none: 'no theme',
    };
    return card(
      muted(
        `This panel has the ${panel.look.toUpperCase()} look, like the in-game panel ${theme.source === 'player' ? 'you picked' : 'of this experience'}, with ${sources[theme.source] ?? 'no theme'} behind it. Change them in-game and they change here too.`
      )
    );
  }

  function disconnectCard(panel) {
    const { name } = panel.data.experience;
    const disconnect = button('Disconnect this experience', { kind: 'danger', iconName: 'trash' });
    disconnect.addEventListener('click', async () => {
      const result = await openDialog({
        title: `Disconnect ${name}?`,
        intro: 'Its connection key stops working, and its staff list and waiting actions are deleted. Its moderation records are kept, and you can connect it again later.',
        submitLabel: 'Disconnect',
        submitKind: 'danger',
        onSubmit: () => api(`/experiences/${panel.universeId}`, { method: 'DELETE' }),
      });
      if (!result) return;
      toast(`${name} was disconnected.`);
      navigate('/srx');
    });
    return card(muted("Disconnect the experience if you don't want to use the SRX Web Panel with it any more."), element('div', { class: 'srx-actions' }, disconnect));
  }

  function renderSettings({ panel, content }) {
    const draw = () =>
      fill(
        content,
        section('Connection', connectionCard(panel)),
        section('Roblox Open Cloud', openCloudCard(panel, draw)),
        section('Panel look', lookCard(panel)),
        section('Disconnect', disconnectCard(panel))
      );
    draw();
  }

  // ---------- incidents (owner) ----------

  function renderIncidents({ panel, content, scope }) {
    const rows = element('tbody');
    const status = element('div', { class: 'srx-table-status' });
    const more = button('Load more', { small: true, hidden: true });
    let before = null;

    async function load(reset) {
      if (reset) {
        before = null;
        rows.replaceChildren();
      }
      more.disabled = true;
      fill(status, loading('Loading incidents…'));
      try {
        const params = new URLSearchParams({ limit: '50', ...(before ? { before } : {}) });
        const data = await api(`/experiences/${panel.universeId}/incidents?${params}`);
        if (!scope.alive) return;
        rows.append(
          ...data.incidents.map((incident) =>
            element(
              'tr',
              {},
              element('td', {}, when(incident.lastAt)),
              element('td', {}, userLink(panel, incident.robloxId, incident.robloxUsername)),
              element('td', { class: 'srx-mono', text: incident.route ?? '—' }),
              element('td', { class: 'srx-number', text: numbers.format(incident.hits) }),
              element('td', {}, incident.details?.kicked ? badge('Kicked', 'danger') : badge('No', 'muted')),
              element('td', { class: 'srx-mono', title: incident.jobId ?? null, text: shortJob(incident.jobId) }),
              element('td', {}, when(incident.firstAt))
            )
          )
        );
        before = data.nextBefore;
        more.hidden = !before;
        fill(status, rows.children.length ? null : card(muted('No players have been caught spamming the SRX remotes.')));
      } catch (err) {
        if (scope.alive) fill(status, alertBox(err.message, 'error'));
      }
      more.disabled = false;
    }

    more.addEventListener('click', () => load(false));
    const headings = ['Last hit', 'Player', 'Remote', 'Calls', 'Kicked', 'Server', 'First hit'];
    fill(
      content,
      section(
        'Remote spam',
        element(
          'div',
          { class: 'srx-section-tools' },
          muted("Players SRX's rate limiter caught spamming its remotes in your game. Kept for 90 days."),
          button('Refresh', { small: true, iconName: 'refresh', onClick: () => load(true) })
        ),
        element(
          'div',
          { class: 'srx-table-wrap' },
          element(
            'table',
            { class: 'srx-table' },
            element('caption', { class: 'srx-visually-hidden', text: 'Remote spam incidents, newest first' }),
            element('thead', {}, element('tr', {}, headings.map((heading) => element('th', { scope: 'col', text: heading })))),
            rows
          )
        ),
        status,
        more
      )
    );
    load(true);
  }

  // ---------- starting up ----------

  let hostedNoticeShown = false;

  // Only on the SR Studios website: the panel there is moving to a paid service. Dismissing it hides it for 30 days.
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
        'the SRX Web Panel on the SR Studios website runs on free hosting and database tiers. Once their free usage limits run out, the web panel will be removed from this website and offered as a paid service instead. You can already ',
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
