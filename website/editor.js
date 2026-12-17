// The owner's product editor. It works on a copy of the product groups, shows each change on the page straight away
// (drawn by products.js) and saves them all at once. account.js loads it when the owner turns on editing, and the
// server checks that every save really comes from the owner.
(() => {
  // Unsaved changes are kept here, so they survive logging in again or reloading the page
  const DRAFT_KEY = 'sr-products-draft';
  // The accent colours the products already use, offered in the colour picker
  const ACCENTS = ['#2b7bff', '#ff8a1f', '#f5d90a', '#e84393', '#2fbf71', '#6b7280'];
  const BADGE_COLORS = { blue: 'Blue', peach: 'Peach', green: 'Green', grey: 'Grey' };
  // The same limits the server has
  const MAX = { badges: 5, links: 12 };
  // Uploaded icons are shrunk to this many pixels square, about twice the size they're shown at
  const ICON_SIZE = 128;
  const ICONS = {
    up: '<path d="M12 19V5M5 12l7-7 7 7"/>',
    down: '<path d="M12 5v14M5 12l7 7 7-7"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16v4ZM13.5 6.5l4 4"/>',
    remove: '<path d="M6 6l12 12M18 6 6 18"/>',
    grip: '<g fill="currentColor" stroke="none"><circle cx="9" cy="6" r="1.6"/><circle cx="15" cy="6" r="1.6"/><circle cx="9" cy="12" r="1.6"/><circle cx="15" cy="12" r="1.6"/><circle cx="9" cy="18" r="1.6"/><circle cx="15" cy="18" r="1.6"/></g>',
  };

  const container = document.getElementById('product-groups');
  let saved; // { version, groups } as they are on the server
  let groups; // the copy being edited
  // Whether each group is expanded on the page, by ID, so redrawing the page doesn't open or close them
  const expanded = new Map();
  let started = false;
  // While a save or reload is on its way, nothing can be changed, as the result replaces the products being edited
  let busy = false;
  // A message for the status bar after saving, until the next change
  let notice = null;
  // The ID of the product being dragged
  let dragged = null;
  let status, saveButton, discardButton, addGroupButton, doneButton, dialog;

  const clone = (value) => JSON.parse(JSON.stringify(value));
  const newId = () => Math.random().toString(36).slice(2, 10);
  const hasChanges = () => JSON.stringify(groups) !== JSON.stringify(saved.groups);
  const findGroup = (id) => groups.find((group) => group.id === id);

  function findProduct(id) {
    for (const group of groups) {
      const index = group.products.findIndex((product) => product.id === id);
      if (index !== -1) return { group, index, product: group.products[index] };
    }
    return null;
  }

  function element(tag, attributes = {}, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
      if (value === false || value == null) continue;
      if (typeof value === 'function') node.addEventListener(name.slice(2), value);
      else if (name === 'text') node.textContent = value;
      else node.setAttribute(name, value === true ? '' : value);
    }
    node.append(...children);
    return node;
  }

  function icon(name) {
    const holder = document.createElement('span');
    holder.innerHTML = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
    return holder.firstChild;
  }

  // aria-disabled rather than disabled, so the button keeps its place when moving through the page with the keyboard
  const toolButton = (action, label, iconName, disabled = false) =>
    element(
      'button',
      { type: 'button', class: 'edit-tool', 'data-action': action, 'aria-label': label, title: label, 'aria-disabled': disabled && 'true' },
      icon(iconName)
    );

  // A link as typed, with https:// added if it was left off. Returns '' if it can't be used.
  function normalizeUrl(text) {
    if (!text) return '';
    if (text.startsWith('/')) return /^\/[/\\]/.test(text) ? '' : text;
    const address = /^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`;
    try {
      const url = new URL(address);
      return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : '';
    } catch {
      return '';
    }
  }

  // ---------- drawing the page ----------

  function render(focus) {
    container.innerHTML = window.SRProducts.renderProductGroups(groups, { showEmpty: true });
    container.querySelectorAll('.product-group').forEach((details, index) => decorateGroup(details, groups[index], index));
    for (const card of container.querySelectorAll('.product')) decorateProduct(card);
    if (!groups.length) {
      container.append(element('p', { class: 'edit-empty', text: 'There are no product groups. Add one with the Add group button.' }));
    }
    if (focus) container.querySelector(focus)?.focus();
    update();
  }

  function decorateGroup(details, group, index) {
    details.open = expanded.get(group.id) ?? group.open;
    const settings = [!group.open && 'starts closed', group.compact && 'smaller cards', group.dimmed && 'faded'].filter(Boolean);
    details.querySelector('summary').append(
      settings.length ? element('span', { class: 'edit-hint', text: settings.join(' · ') }) : '',
      element(
        'span',
        { class: 'edit-tools' },
        toolButton('group-up', `Move “${group.name}” up`, 'up', index === 0),
        toolButton('group-down', `Move “${group.name}” down`, 'down', index === groups.length - 1),
        toolButton('edit-group', `Edit “${group.name}”`, 'edit')
      )
    );
    details
      .querySelector('.products')
      .append(element('button', { type: 'button', class: 'edit-add', 'data-action': 'add-product', text: '+ Add product' }));
  }

  function decorateProduct(card) {
    const { group, index, product } = findProduct(card.dataset.product);
    const groupIndex = groups.indexOf(group);
    card.draggable = true;
    for (const node of card.querySelectorAll('a, img')) node.draggable = false;
    // The card opens the editor when clicked, so its own links are left out of the keyboard order
    for (const link of card.querySelectorAll('a')) link.tabIndex = -1;
    card.append(
      element(
        'div',
        { class: 'edit-tools edit-tools-card' },
        element('span', { class: 'edit-grip', title: 'Drag to move' }, icon('grip')),
        toolButton('product-up', `Move “${product.name}” earlier`, 'up', groupIndex === 0 && index === 0),
        toolButton(
          'product-down',
          `Move “${product.name}” later`,
          'down',
          groupIndex === groups.length - 1 && index === group.products.length - 1
        ),
        toolButton('edit-product', `Edit “${product.name}”`, 'edit')
      )
    );
  }

  // Redraws the page after a change and keeps a copy of the unsaved changes
  function changed(focus) {
    notice = null;
    render(focus);
    storeDraft();
  }

  function update() {
    const dirty = hasChanges();
    saveButton.disabled = busy || !dirty;
    discardButton.disabled = busy || !dirty;
    addGroupButton.disabled = busy;
    doneButton.disabled = busy;
    container.inert = busy;
    const kind = notice?.kind ?? (dirty ? 'unsaved' : '');
    status.className = kind ? `edit-status edit-status-${kind}` : 'edit-status';
    status.replaceChildren(...(notice?.content ?? [dirty ? 'Unsaved changes' : 'Everything is saved']));
  }

  // ---------- moving things ----------

  function act(action, productId, groupId) {
    if (action === 'edit-product') editProduct(productId);
    else if (action === 'add-product') editProduct(null, groupId);
    else if (action === 'product-up') moveProduct(productId, -1);
    else if (action === 'product-down') moveProduct(productId, 1);
    else if (action === 'edit-group') editGroup(groupId);
    else if (action === 'group-up') moveGroup(groupId, -1);
    else if (action === 'group-down') moveGroup(groupId, 1);
  }

  // One place earlier or later. Past the start or end of its group, it goes into the group before or after.
  function moveProduct(id, step) {
    const { group, index, product } = findProduct(id);
    const groupIndex = groups.indexOf(group);
    let target = group;
    let position = index + step;
    if (position < 0) {
      target = groups[groupIndex - 1];
      position = target?.products.length;
    } else if (position >= group.products.length) {
      target = groups[groupIndex + 1];
      position = 0;
    }
    if (!target) return;
    group.products.splice(index, 1);
    target.products.splice(position, 0, product);
    expanded.set(target.id, true);
    changed(`[data-product="${id}"] [data-action="product-${step < 0 ? 'up' : 'down'}"]`);
  }

  function moveGroup(id, step) {
    const index = groups.findIndex((group) => group.id === id);
    const target = index + step;
    if (target < 0 || target >= groups.length) return;
    [groups[index], groups[target]] = [groups[target], groups[index]];
    changed(`[data-group="${id}"] [data-action="group-${step < 0 ? 'up' : 'down'}"]`);
  }

  function onClick(event) {
    if (busy) return event.preventDefault();
    const control = event.target.closest('[data-action]');
    if (control) {
      // Stops tools in a group's heading opening or closing the group
      event.preventDefault();
      if (control.getAttribute('aria-disabled') !== 'true') {
        act(control.dataset.action, control.closest('.product')?.dataset.product, control.closest('.product-group')?.dataset.group);
      }
      return;
    }
    const card = event.target.closest('.product');
    if (card) {
      event.preventDefault();
      editProduct(card.dataset.product);
    }
  }

  // Where a dragged product would go: before or after the card under the pointer, or at the end of the group
  function dropTarget(event) {
    const details = event.target.closest?.('.product-group');
    if (busy || !dragged || !details) return null;
    const group = findGroup(details.dataset.group);
    const card = event.target.closest('.product');
    if (card?.dataset.product === dragged) return null;
    if (!card) return { group, index: group.products.length, mark: () => details.classList.add('edit-drop-into') };

    const box = card.getBoundingClientRect();
    const columns = getComputedStyle(card.parentElement).gridTemplateColumns.split(' ').length;
    const sideways = columns > 1 && !card.classList.contains('product-featured');
    const after = sideways ? event.clientX > box.left + box.width / 2 : event.clientY > box.top + box.height / 2;
    const index = group.products.findIndex((product) => product.id === card.dataset.product) + (after ? 1 : 0);
    return { group, index, mark: () => card.setAttribute('data-drop', `${after ? 'after' : 'before'}-${sideways ? 'x' : 'y'}`) };
  }

  function clearDropMarks() {
    for (const node of container.querySelectorAll('[data-drop]')) node.removeAttribute('data-drop');
    for (const node of container.querySelectorAll('.edit-drop-into')) node.classList.remove('edit-drop-into');
  }

  function onDragStart(event) {
    const card = event.target.closest?.('.product');
    if (!card) return;
    if (busy) return event.preventDefault();
    dragged = card.dataset.product;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', card.querySelector('h3')?.textContent ?? '');
    // Faded once the browser has taken its picture of the card to drag around
    requestAnimationFrame(() => card.classList.add('edit-dragging'));
  }

  function onDragOver(event) {
    const target = dropTarget(event);
    clearDropMarks();
    if (!target) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    target.mark();
  }

  function onDragLeave(event) {
    if (!container.contains(event.relatedTarget)) clearDropMarks();
  }

  function onDrop(event) {
    const target = dropTarget(event);
    clearDropMarks();
    if (!target) return;
    event.preventDefault();
    const from = findProduct(dragged);
    dragged = null;
    if (!from) return;
    let { index } = target;
    from.group.products.splice(from.index, 1);
    if (from.group === target.group && from.index < index) index -= 1;
    target.group.products.splice(index, 0, from.product);
    expanded.set(target.group.id, true);
    changed();
  }

  function onDragEnd() {
    dragged = null;
    clearDropMarks();
    container.querySelector('.edit-dragging')?.classList.remove('edit-dragging');
  }

  // ---------- the editing dialog ----------

  // Shows a form in the dialog. `save` returns a problem ({ message, field }) to show, or a function that makes the
  // change once the dialog has closed. `remove` adds a delete button whose `action` works the same way.
  function openDialog({ title, fields, save, remove }) {
    const error = element('p', { class: 'editor-error', role: 'alert', hidden: true });
    const finish = (result) => {
      if (typeof result !== 'function') return;
      dialog.close();
      result();
    };
    const form = element(
      'form',
      { class: 'editor-form', novalidate: true },
      element('h2', { id: 'editor-title', text: title }),
      ...fields,
      error,
      element(
        'div',
        { class: 'editor-actions' },
        remove
          ? element('button', { type: 'button', class: 'button button-small editor-delete', text: remove.label, onclick: () => finish(remove.action()) })
          : '',
        element('span', { class: 'editor-spacer' }),
        element('button', { type: 'button', class: 'button button-small button-outline', text: 'Cancel', onclick: () => dialog.close() }),
        element('button', { type: 'submit', class: 'button button-small', text: 'Done' })
      )
    );
    form.addEventListener('submit', (event) => {
      event.preventDefault();
      for (const field of form.querySelectorAll('[aria-invalid]')) field.removeAttribute('aria-invalid');
      const result = save();
      if (result?.message) {
        error.textContent = result.message;
        error.hidden = false;
        result.field?.setAttribute('aria-invalid', 'true');
        result.field?.focus();
        return;
      }
      finish(result);
    });
    dialog.replaceChildren(form);
    dialog.showModal();
    form.querySelector('input:not([type="file"]), select, textarea')?.focus();
  }

  const field = (label, control, hint) =>
    element(
      'label',
      { class: 'editor-field' },
      element('span', { class: 'editor-label', text: label }),
      control,
      hint ? element('span', { class: 'editor-hint', text: hint }) : ''
    );

  function textInput(value, attributes = {}) {
    const input = element('input', { type: 'text', ...attributes });
    input.value = value ?? '';
    return input;
  }

  function textArea(value, maxlength) {
    const area = element('textarea', { rows: 2, maxlength });
    area.value = value ?? '';
    return area;
  }

  function checkbox(label, checked) {
    const input = element('input', { type: 'checkbox' });
    input.checked = Boolean(checked);
    return { input, element: element('label', { class: 'editor-check' }, input, element('span', { text: label })) };
  }

  // A list of rows (like a card's buttons) that can be added, removed and reordered. `makeRow` returns the row's
  // fields and a `read` function giving its value, a problem, or null for a row that was left empty.
  function rows({ title, items, max, addLabel, makeRow }) {
    const list = element('div', { class: 'editor-rows' });
    const readers = new WeakMap();
    const add = element('button', { type: 'button', class: 'editor-add-row', text: `+ ${addLabel}` });
    const refresh = () => {
      add.disabled = list.children.length >= max;
    };

    function addRow(item) {
      const { fields, read } = makeRow(item);
      const row = element(
        'div',
        { class: 'editor-row' },
        ...fields,
        element(
          'span',
          { class: 'editor-row-tools' },
          element('button', { type: 'button', class: 'edit-tool', title: 'Move up', 'aria-label': 'Move up', onclick: () => row.previousElementSibling?.before(row) }, icon('up')),
          element('button', { type: 'button', class: 'edit-tool', title: 'Move down', 'aria-label': 'Move down', onclick: () => row.nextElementSibling?.after(row) }, icon('down')),
          element('button', { type: 'button', class: 'edit-tool', title: 'Remove', 'aria-label': 'Remove', onclick: () => { row.remove(); refresh(); } }, icon('remove'))
        )
      );
      readers.set(row, read);
      list.append(row);
      refresh();
      return fields[0];
    }

    items.forEach((item) => addRow(item));
    add.addEventListener('click', () => addRow({}).focus());
    return {
      element: element('fieldset', { class: 'editor-fieldset' }, element('legend', { text: title }), list, add),
      read() {
        const values = [];
        for (const row of list.children) {
          const result = readers.get(row)();
          if (result?.problem) return { problem: result.problem };
          if (result) values.push(result.value);
        }
        return { values };
      },
    };
  }

  function badgeRow(badge) {
    const label = textInput(badge.label, { maxlength: 30, placeholder: 'Text, like Beta', 'aria-label': 'Badge text' });
    const color = element(
      'select',
      { 'aria-label': 'Badge colour' },
      ...Object.entries(BADGE_COLORS).map(([value, text]) => element('option', { value, text }))
    );
    color.value = badge.color in BADGE_COLORS ? badge.color : 'blue';
    return {
      fields: [label, color],
      read: () => (label.value.trim() ? { value: { label: label.value.trim(), color: color.value } } : null),
    };
  }

  function linkRow(link) {
    const label = textInput(link.label, { maxlength: 60, placeholder: 'Button text', 'aria-label': 'Button text' });
    const url = textInput(link.url, { maxlength: 2000, placeholder: 'https://…', 'aria-label': 'Link' });
    return {
      fields: [label, url],
      read() {
        const text = label.value.trim();
        const address = url.value.trim();
        if (!text && !address) return null;
        if (!text) return { problem: { message: 'Give every button some text.', field: label } };
        const href = normalizeUrl(address);
        if (!href) {
          return {
            problem: { message: 'Every button needs a link starting with https://, or / for a page on this website.', field: url },
          };
        }
        return { value: { label: text, url: href } };
      },
    };
  }

  // Uploaded icons are cropped to a square and shrunk, so they're small enough to save with the products
  async function shrinkImage(file) {
    const bitmap = await createImageBitmap(file);
    const canvas = element('canvas', { width: ICON_SIZE, height: ICON_SIZE });
    const scale = Math.max(ICON_SIZE / bitmap.width, ICON_SIZE / bitmap.height);
    const width = bitmap.width * scale;
    const height = bitmap.height * scale;
    canvas.getContext('2d').drawImage(bitmap, (ICON_SIZE - width) / 2, (ICON_SIZE - height) / 2, width, height);
    bitmap.close();
    const webp = canvas.toDataURL('image/webp', 0.9);
    return webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/png');
  }

  function iconPicker(initial) {
    let value = initial || '';
    const preview = element('img', { class: 'editor-icon-preview', alt: '' });
    const empty = element('span', { class: 'editor-icon-empty' });
    const url = textInput(value.startsWith('data:') ? '' : value, {
      maxlength: 2000,
      placeholder: 'Or a link to a picture: https://…',
      'aria-label': 'Link to the icon',
    });
    const file = element('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', class: 'editor-file' });
    const show = (message = 'No icon') => {
      empty.textContent = message;
      preview.hidden = !value;
      empty.hidden = Boolean(value);
      if (value) preview.src = value;
    };
    preview.addEventListener('error', () => {
      preview.hidden = true;
      empty.hidden = false;
      empty.textContent = "Can't load";
    });
    url.addEventListener('input', () => {
      value = url.value.trim();
      show();
    });
    file.addEventListener('change', async () => {
      const [picked] = file.files;
      file.value = '';
      if (!picked) return;
      try {
        value = await shrinkImage(picked);
        url.value = '';
        show();
      } catch {
        show("Can't use that file");
      }
    });
    show();

    return {
      element: element(
        'div',
        { class: 'editor-field' },
        element('span', { class: 'editor-label', text: 'Icon' }),
        element(
          'div',
          { class: 'editor-icon' },
          preview,
          empty,
          element(
            'div',
            { class: 'editor-icon-controls' },
            element(
              'div',
              { class: 'editor-icon-buttons' },
              element('button', { type: 'button', class: 'button button-small button-outline', text: 'Upload image', onclick: () => file.click() }),
              element('button', {
                type: 'button',
                class: 'button button-small button-outline',
                text: 'Remove',
                onclick: () => {
                  value = '';
                  url.value = '';
                  show();
                },
              })
            ),
            url
          )
        ),
        file
      ),
      read() {
        if (!value || value.startsWith('data:')) return { value };
        const href = normalizeUrl(value);
        return href
          ? { value: href }
          : { problem: { message: 'The icon needs to be a link starting with https://, or / for a picture on this website.', field: url } };
      },
    };
  }

  function editProduct(id, groupId) {
    const found = id ? findProduct(id) : null;
    const product = found
      ? clone(found.product)
      : { id: newId(), name: '', tagline: '', note: '', icon: '', accent: ACCENTS[0], featured: false, badges: [], links: [] };
    const startGroup = found ? found.group : findGroup(groupId);

    const name = textInput(product.name, { maxlength: 100 });
    const tagline = textArea(product.tagline, 300);
    const note = textArea(product.note, 600);
    const iconField = iconPicker(product.icon);
    const accent = element('input', { type: 'color', list: 'editor-accents' });
    accent.value = /^#[0-9a-f]{6}$/i.test(product.accent) ? product.accent : ACCENTS[0];
    const featured = checkbox('Full width (a whole row to itself)', product.featured);
    const badges = rows({ title: 'Badges', items: product.badges, max: MAX.badges, addLabel: 'Add badge', makeRow: badgeRow });
    const links = rows({ title: 'Buttons', items: product.links, max: MAX.links, addLabel: 'Add button', makeRow: linkRow });
    const group = element('select', {}, ...groups.map((option) => element('option', { value: option.id, text: option.name })));
    group.value = startGroup.id;

    openDialog({
      title: found ? `Edit “${product.name}”` : `Add a product to “${startGroup.name}”`,
      fields: [
        field('Name', name),
        field('Description', tagline, 'Shown in bold under the name.'),
        field('More details', note, 'Optional. Shown under the description.'),
        iconField.element,
        element(
          'div',
          { class: 'editor-row-fields' },
          field('Accent colour', accent),
          element('datalist', { id: 'editor-accents' }, ...ACCENTS.map((color) => element('option', { value: color }))),
          featured.element
        ),
        badges.element,
        links.element,
        field('Group', group),
      ],
      save() {
        const values = {
          ...product,
          name: name.value.trim(),
          tagline: tagline.value.trim(),
          note: note.value.trim(),
          accent: accent.value,
          featured: featured.input.checked,
        };
        if (!values.name) return { message: 'Give the product a name.', field: name };
        const picked = iconField.read();
        const badgeList = badges.read();
        const linkList = links.read();
        const problem = picked.problem ?? badgeList.problem ?? linkList.problem;
        if (problem) return problem;
        Object.assign(values, { icon: picked.value, badges: badgeList.values, links: linkList.values });

        // Everything is looked up again by ID, in case the products were replaced (by a save) while the dialog was open
        return () => {
          const current = found && findProduct(product.id);
          const target = findGroup(group.value) ?? current?.group;
          if (!target) return;
          if (current && current.group === target) {
            target.products[current.index] = values;
          } else {
            if (current) current.group.products.splice(current.index, 1);
            target.products.push(values);
          }
          expanded.set(target.id, true);
          changed(`[data-product="${values.id}"] [data-action="edit-product"]`);
        };
      },
      remove: found && {
        label: 'Delete product',
        action() {
          if (!confirm(`Delete “${found.product.name}”? You can still discard this before saving.`)) return null;
          return () => {
            const current = findProduct(product.id);
            if (current) current.group.products.splice(current.index, 1);
            changed();
          };
        },
      },
    });
  }

  function editGroup(id) {
    const group = id ? findGroup(id) : null;
    const name = textInput(group?.name ?? '', { maxlength: 60 });
    const open = checkbox('Open when the page loads', group?.open);
    const compact = checkbox('Smaller cards, three to a row', group?.compact);
    const dimmed = checkbox('Faded cards, like for discontinued products', group?.dimmed);

    openDialog({
      title: group ? `Edit “${group.name}”` : 'Add a group',
      fields: [field('Name', name), open.element, compact.element, dimmed.element],
      save() {
        const values = { name: name.value.trim(), open: open.input.checked, compact: compact.input.checked, dimmed: dimmed.input.checked };
        if (!values.name) return { message: 'Give the group a name.', field: name };
        return () => {
          // Looked up again by ID, in case the products were replaced while the dialog was open
          const target = group ? findGroup(group.id) : { id: newId(), products: [] };
          if (!target) return;
          Object.assign(target, values);
          if (!group) groups.push(target);
          // New groups start open so products can be added to them
          expanded.set(target.id, group ? values.open : true);
          changed(`[data-group="${target.id}"] [data-action="edit-group"]`);
        };
      },
      remove: group && {
        label: 'Delete group',
        action() {
          const count = group.products.length;
          const question = count
            ? `Delete “${group.name}” and the ${count} product${count === 1 ? '' : 's'} in it?`
            : `Delete “${group.name}”?`;
          if (!confirm(`${question} You can still discard this before saving.`)) return null;
          return () => {
            const index = groups.findIndex((option) => option.id === group.id);
            if (index !== -1) groups.splice(index, 1);
            changed();
          };
        },
      },
    });
  }

  // ---------- saving ----------

  function storeDraft() {
    try {
      if (hasChanges()) sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ version: saved.version, groups }));
      else sessionStorage.removeItem(DRAFT_KEY);
    } catch {
      // Storage is full or turned off, so the draft just isn't kept
    }
  }

  function forgetDraft() {
    try {
      sessionStorage.removeItem(DRAFT_KEY);
    } catch {
      // nothing was stored
    }
  }

  // Picks up unsaved changes from before logging in again or reloading, unless the products were saved since
  function restoreDraft() {
    try {
      const draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY));
      if (draft?.version === saved.version && Array.isArray(draft.groups)) {
        groups = draft.groups;
        if (hasChanges()) notice = { kind: 'unsaved', content: ['Your unsaved changes were restored'] };
        return;
      }
      if (draft) {
        notice = {
          kind: 'error',
          content: ["Your unsaved changes from before couldn't be restored, as the products have been saved somewhere else since."],
        };
      }
    } catch {
      // not a usable draft
    }
    forgetDraft();
  }

  async function fetchProducts() {
    const res = await fetch('/api/products', { cache: 'no-store' });
    if (!res.ok) throw new Error(`/api/products responded with ${res.status}`);
    return res.json();
  }

  function warnBeforeLeaving(event) {
    if (!hasChanges()) return;
    event.preventDefault();
    event.returnValue = '';
  }

  async function save() {
    if (busy || !hasChanges()) return;
    busy = true;
    notice = { content: ['Saving…'] };
    update();
    try {
      const res = await fetch('/api/products', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: saved.version, groups }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        saved = data;
        groups = clone(data.groups);
        forgetDraft();
        notice = { kind: 'success', content: ['Saved. Everyone sees these products now.'] };
      } else if (res.status === 401) {
        // The draft is kept, and the editor opens again with it after logging in
        const login = element('a', {
          href: `/login?next=${encodeURIComponent('/?edit=1#products')}`,
          text: 'Log in again',
          onclick: () => removeEventListener('beforeunload', warnBeforeLeaving),
        });
        notice = { kind: 'error', content: [`${data.error} `, login] };
      } else if (res.status === 409) {
        notice = {
          kind: 'error',
          content: [`${data.error} `, element('button', { type: 'button', class: 'edit-link', text: 'Reload', onclick: reload })],
        };
      } else {
        notice = { kind: 'error', content: [data.error || `Saving failed (error ${res.status}). Please try again.`] };
      }
    } catch {
      notice = { kind: 'error', content: ["Couldn't reach the website. Check your connection and try again."] };
    } finally {
      busy = false;
    }
    render();
  }

  // Throws away the changes and gets the products as they're saved now
  async function reload() {
    if (busy) return;
    busy = true;
    notice = { content: ['Reloading…'] };
    update();
    let latest = null;
    try {
      latest = await fetchProducts();
    } catch {
      notice = { kind: 'error', content: ["The products couldn't be reloaded. Please try again."] };
    } finally {
      busy = false;
    }
    if (latest) {
      saved = latest;
      groups = clone(saved.groups);
      forgetDraft();
      notice = { content: ['Reloaded the latest saved products'] };
    }
    render();
  }

  function discard() {
    if (!hasChanges() || !confirm('Throw away all your unsaved changes?')) return;
    groups = clone(saved.groups);
    forgetDraft();
    notice = { content: ['Changes thrown away'] };
    render();
  }

  // Reloads the page without ?edit=1, to show the products the way everyone else sees them
  function finish() {
    if (hasChanges() && !confirm('Stop editing? Your unsaved changes will be lost.')) return;
    forgetDraft();
    removeEventListener('beforeunload', warnBeforeLeaving);
    history.replaceState(null, '', '/#products');
    location.reload();
  }

  // ---------- starting ----------

  function buildToolbar() {
    status = element('span', { class: 'edit-status', role: 'status' });
    saveButton = element('button', { type: 'button', class: 'button button-small', text: 'Save', onclick: save });
    discardButton = element('button', { type: 'button', class: 'button button-small button-outline', text: 'Discard', onclick: discard });
    addGroupButton = element('button', { type: 'button', class: 'button button-small button-outline', text: 'Add group', onclick: () => editGroup(null) });
    doneButton = element('button', { type: 'button', class: 'button button-small button-outline', text: 'Done', onclick: finish });
    document.body.append(
      element(
        'div',
        { class: 'edit-bar', role: 'region', 'aria-label': 'Product editor' },
        element('strong', { class: 'edit-bar-title', text: 'Editing products' }),
        status,
        element('div', { class: 'edit-bar-buttons' }, addGroupButton, discardButton, saveButton, doneButton)
      )
    );
    dialog = element('dialog', { class: 'editor-dialog', 'aria-labelledby': 'editor-title' });
    document.body.append(dialog);
    document.body.classList.add('editing');
  }

  function showProducts() {
    const section = document.getElementById('products');
    if (typeof glideTo === 'function') glideTo(section);
    else section.scrollIntoView();
  }

  async function start() {
    if (started) return showProducts();
    started = true;
    try {
      saved = await fetchProducts();
    } catch {
      started = false;
      alert("The products couldn't be loaded for editing. Please try again.");
      return;
    }
    groups = clone(saved.groups);
    restoreDraft();
    buildToolbar();
    // Groups stay as the visitor left them, and opening or closing one is remembered between redraws
    for (const details of container.querySelectorAll('.product-group')) expanded.set(details.dataset.group, details.open);
    container.addEventListener(
      'toggle',
      (event) => {
        if (event.target.matches('.product-group')) expanded.set(event.target.dataset.group, event.target.open);
      },
      true
    );
    container.addEventListener('click', onClick);
    container.addEventListener('dragstart', onDragStart);
    container.addEventListener('dragover', onDragOver);
    container.addEventListener('dragleave', onDragLeave);
    container.addEventListener('drop', onDrop);
    container.addEventListener('dragend', onDragEnd);
    addEventListener('beforeunload', warnBeforeLeaving);
    render();
    showProducts();
  }

  window.SREditor = { start };
})();
