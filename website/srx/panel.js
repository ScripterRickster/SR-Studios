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
  const LIMITS = { reason: 400, privateReason: 1000, message: 200, arg: 400 };
  const INCIDENT_SOURCES = ['web', 'web-login', 'game-api', 'game-auth', 'game-remote'];
  const LIMITER_NAMES = [
    'srx-login',
    'srx-public',
    'srx-web-read',
    'srx-web-write',
    'srx-game-auth',
    'srx-game-heartbeat',
    'srx-game-poll',
    'srx-game-write',
    'srx-game-universe',
    'srx-game-rows',
    'srx-game-rows-all',
    'srx-game-log-rows',
    'srx-game-log-rows-all',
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
    logs: ['M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z', 'M14 3v6h6', 'M8 13h8M8 17h5'],
    arrow: ['M5 12h14M13 6l6 6-6 6'],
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
    constructor(status, code, message, data = null) {
      super(message);
      this.status = status;
      this.code = code;
      // The rest of what the website answered
      this.data = data;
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
    throw new ApiError(res.status, data?.error ?? 'error', data?.message || `Something went wrong (error ${res.status}). Please try again.`, data);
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
  async function disconnectExperience(universeId, name, { turnedOff = false } = {}) {
    const after = turnedOff ? "but you can't connect it again while the web panel is turned off for it." : 'and you can connect it again later.';
    const result = await openDialog({
      title: `Disconnect ${name}?`,
      intro: `Its connection key stops working, and its staff list, waiting actions and any saved Open Cloud key are deleted. Its moderation records are kept, ${after}`,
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
                element('span', {}, `Connected by ${item.connectedBy ? `@${item.connectedBy}` : 'its owner'} `, when(item.connectedAt)),
                element('span', {}, 'Last heartbeat: ', item.lastHeartbeatAt ? when(item.lastHeartbeatAt) : 'never'),
                item.version ? element('span', { text: `SRX ${item.version}` }) : null
              )
            : element('p', { class: 'srx-muted srx-small', text: 'Disconnected by its owner. It can be connected again once this is on.' }),
          turnedOff
            ? element('p', { class: 'srx-small' }, badge('Turned off', 'danger'), ' ', when(turnedOff.at), turnedOff.by ? ` by @${turnedOff.by}` : null)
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

  const TABS = [
    { id: 'overview', label: 'Overview', icon: 'home', render: renderOverview },
    { id: 'bans', label: 'Bans', icon: 'ban', render: renderBans },
    { id: 'users', label: 'User lookup', icon: 'search', render: renderLookup },
    { id: 'commands', label: 'Commands', icon: 'server', render: renderCommands },
    { id: 'actions', label: 'Actions', icon: 'list', render: renderActions },
    { id: 'logs', label: 'Logs', icon: 'logs', render: renderLogs },
    { id: 'settings', label: 'Settings', icon: 'settings', ownerOnly: true, render: renderSettings },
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
      showTab(next) {
        // The Incidents tab is part of the Logs tab now
        const wanted = next.tab === 'incidents' ? 'logs' : next.tab;
        const tab = tabs.find((item) => item.id === wanted) ?? tabs[0];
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
    setRank: 'Rank change sent.',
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
  const ACTION_NAMES = {
    ban: 'Ban',
    unban: 'Unban',
    kick: 'Kick',
    warn: 'Warn',
    announce: 'Announcement',
    lookup: 'Lookup',
    deleteInfraction: 'Delete infraction',
    setRank: 'Change rank',
  };
  const TYPE_KINDS = { Ban: 'danger', Unban: 'success', Kick: 'warning', Warn: 'caution', Announcement: 'accent', Lookup: 'muted', 'Change rank': 'accent' };
  // Where a game put a rank change
  const RANK_PLACES = { server: 'Applied in a server', saved: 'Saved for their next visit' };

  function userLink(panel, userId, username) {
    return appLink(experienceUrl(panel.universeId, 'users', { user: String(userId) }), {
      class: 'srx-user-link',
      text: username ? `@${username}` : `#${userId}`,
    });
  }

  // "TARGET" as "Target" and "EXTRA NOTES" as "Extra notes": the names of SRX's command parameters, in sentence case
  function paramLabel(name) {
    const words = String(name).replace(/_+/g, ' ').trim();
    return words === words.toUpperCase() ? `${words.charAt(0)}${words.slice(1).toLowerCase()}` : words;
  }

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

  function actionItem(panel, action) {
    const [label, kind] = STATUS[action.status] ?? [action.status, 'muted'];
    const command = action.type === 'command';
    const params = action.params ?? {};
    const name = command ? params.command || 'Command' : ACTION_NAMES[action.type] ?? action.type;
    const completed = action.status === 'completed';
    const details = [
      params.message ? `“${params.message}”` : null,
      params.reason || null,
      action.type === 'ban' ? (params.durationDays ? plural(params.durationDays, 'day') : 'Permanent') : null,
      params.appliedViaCloud ? 'Applied through Open Cloud' : null,
      ...(command ? commandDetails(panel, action) : []),
      completed && action.type === 'setRank' && Object.hasOwn(RANK_PLACES, action.result?.where) ? RANK_PLACES[action.result.where] : null,
      // What players saw, when Roblox's filter changed what was typed
      completed && typeof action.result?.shown === 'string' ? `Shown in-game as “${action.result.shown}”` : null,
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
      setRank: 'Change ranks',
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
      hint: "It goes through Roblox's text filter before anyone sees it.",
    });
    return actionForm(panel, 'announce', [message], 'Send announcement', { iconName: 'megaphone' });
  }

  function renderOverview({ panel, content }) {
    const stats = element('div', { class: 'srx-stats' });
    const servers = element('div');
    const staff = element('div', { class: 'srx-card' });
    const update = ({ experience }) => {
      fill(
        stats,
        stat('server', 'Servers', numbers.format(experience.servers.length)),
        stat('users', 'Players', numbers.format(experience.playerCount)),
        stat('shield', 'Staff online', numbers.format(experience.staffOnline.length)),
        stat('clock', 'Last heartbeat', experience.lastHeartbeatAt ? shortAgo(experience.lastHeartbeatAt) : 'Never')
      );
      fill(servers, experience.servers.length ? serversTable(experience.servers) : card(muted('No game servers are running right now.')));
      fill(staff, staffList(experience.staffOnline));
    };
    update(panel.data);
    panel.onData(update);

    const { experience, me } = panel.data;
    fill(
      content,
      experience.lastHeartbeatAt ? null : setupNotice(panel),
      stats,
      section('Game servers', servers),
      section('Staff online', staff),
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
      const by = item.staffName ? `@${item.staffName}` : item.staffId ? `#${item.staffId}` : 'SRX (automatic)';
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

  // ---------- commands ----------

  // Cross-server commands that have a place of their own on the panel, and where it is
  const COMMAND_PLACES = new Map([
    ['ban', { tab: 'bans', text: 'Ban players from the Bans tab, or from their profile in User lookup.' }],
    ['unban', { tab: 'users', text: 'Unban players from their profile in User lookup, or from the Bans tab.' }],
    ['kick', { tab: 'users', text: 'Kick players from their profile in User lookup.' }],
    ['warn', { tab: 'users', text: 'Warn players from their profile in User lookup.' }],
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
      fields: command.params.map(paramField),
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
    request: 'Help request',
    'request-handled': 'Request handled',
    join: 'Joined',
    leave: 'Left',
  };
  // Where a moderation entry came from
  const LOG_SOURCES = { chat: 'Chat', panel: 'In-game panel', system: 'SRX', web: 'Web panel' };
  const LOG_ERRORS = { lease_expired: 'No game server ran it in time.' };
  const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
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

  // Someone in an entry: their name shows only their entries, and the icon next to it looks them up
  function logPerson(panel, user, filterBy) {
    const name = user.username ? `@${user.username}` : `#${user.userId}`;
    const lookup = user.userId ? String(user.userId) : LOOKUP.test(user.username ?? '') ? user.username : null;
    return element(
      'span',
      { class: 'srx-log-user' },
      avatar(user.avatarUrl, user.username, 'srx-avatar srx-avatar-tiny'),
      user.userId
        ? element('button', { type: 'button', class: 'srx-log-user-name', 'aria-label': `Show only ${name}'s entries`, title: `Show only ${name}'s entries`, onClick: () => filterBy(user) }, name)
        : element('span', { class: 'srx-log-user-name', text: name }),
      lookup
        ? appLink(experienceUrl(panel.universeId, 'users', { user: lookup }), { class: 'srx-log-lookup', 'aria-label': `Look up ${name}`, title: `Look up ${name}` }, icon('search', 14))
        : null
    );
  }

  function logItem(panel, log, filterBy) {
    const category = LOG_CATEGORIES.find((item) => item.id === log.category) ?? { label: log.category, kind: 'muted' };
    const level = log.category === 'system' ? LOG_LEVELS.find((item) => item.id === log.level) : null;
    const meta = logMeta(log);
    const times = numbers.format(log.count);
    const arrow = () => element('span', { class: 'srx-log-arrow' }, icon('arrow', 14), element('span', { class: 'srx-visually-hidden', text: 'to' }));
    const target = log.target ? logPerson(panel, log.target, filterBy) : null;
    const people = [
      log.actor ? logPerson(panel, log.actor, filterBy) : null,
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
        element('span', { class: 'srx-log-time' }, when(log.at))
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
      const node = logItem(panel, log, filterBy);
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
      clear.hidden = unfiltered();
      more.disabled = true;
      try {
        const data = await api(`/experiences/${panel.universeId}/logs?${query(from ? { before: from } : {})}`);
        if (!scope.alive || mine !== generation) return;
        retentionDays = data.retentionDays ?? retentionDays;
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
        if (scope.alive && mine === generation) fill(status, alertBox(err.message, 'error'));
      }
      more.disabled = false;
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
    search.input.addEventListener('input', () => {
      clearTimeout(typing);
      typing = setTimeout(() => {
        if (!scope.alive || search.value() === filters.q) return;
        filters.q = search.value();
        load(true);
      }, SEARCH_DELAY);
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
          element('div', { class: 'srx-actions' }, clear, live, button('Refresh', { small: true, iconName: 'refresh', onClick: () => load(true) }))
        ),
        status,
        list,
        more
      )
    );
    load(true);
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

  function themeCard(panel) {
    const sources = { player: 'your in-game theme', experience: "the experience's default theme" };
    return card(muted(`The panel has ${sources[panel.data.theme.source] ?? 'no theme'} behind it. Change your theme in-game and it changes here too.`));
  }

  function disconnectCard(panel) {
    const { name } = panel.data.experience;
    const disconnect = button('Disconnect this experience', { kind: 'danger', iconName: 'trash' });
    disconnect.addEventListener('click', () => disconnectExperience(panel.universeId, name));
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

  function renderSettings({ panel, content }) {
    const draw = () =>
      fill(
        content,
        section('Connection', connectionCard(panel)),
        section('Who can use the web panel', accessRanksCard(panel)),
        section('Roblox Open Cloud', openCloudCard(panel, draw)),
        section('Theme', themeCard(panel)),
        section('Disconnect', disconnectCard(panel))
      );
    draw();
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
