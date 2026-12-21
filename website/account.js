// The account button in the header. Logged out, it offers logging in with Discord. Logged in, it links to your tickets
// and logs you out, and for the owner it turns on editing the products on the home page (editor.js). Either way it links
// to the SRX Web Panel, which has its own log-in with Roblox.
(() => {
  const root = document.querySelector('.account');
  if (!root) return;

  // Discord's logo, for the log-in button
  const DISCORD_LOGO =
    'M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03ZM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418Zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418Z';

  const here = `${location.pathname}${location.search}${location.hash}`;
  const onHomePage = Boolean(document.getElementById('product-groups'));
  const personIcon = root.querySelector('svg');

  function element(tag, attributes = {}, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) {
      if (value === false || value == null) continue;
      if (name === 'text') node.textContent = value;
      else node.setAttribute(name, value === true ? '' : value);
    }
    node.append(...children);
    return node;
  }

  function discordLogo() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '20');
    svg.setAttribute('height', '20');
    svg.setAttribute('aria-hidden', 'true');
    path.setAttribute('fill', 'currentColor');
    path.setAttribute('d', DISCORD_LOGO);
    svg.append(path);
    return svg;
  }

  // The Discord avatar, or the plain icon if it can't be loaded
  function avatar(user, size) {
    const image = element('img', { src: user.avatarUrl, alt: '', width: size, height: size });
    image.addEventListener('error', () => image.replaceWith(personIcon.cloneNode(true)), { once: true });
    return image;
  }

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = element('script', { src });
      script.addEventListener('load', resolve);
      script.addEventListener('error', () => reject(new Error(`Couldn't load ${src}`)));
      document.head.append(script);
    });
  }

  let editor = null;
  function startEditing() {
    editor ??= loadScript('/products.js').then(() => loadScript('/editor.js'));
    editor
      .then(() => window.SREditor.start())
      .catch(() => {
        editor = null;
        alert("The product editor couldn't be loaded. Please try again.");
      });
  }

  function show({ loginAvailable, user, owner }) {
    if (!loginAvailable) {
      root.hidden = true;
      return;
    }

    const button = element(
      'button',
      {
        type: 'button',
        class: 'account-button',
        'aria-expanded': 'false',
        'aria-controls': 'account-menu',
        'aria-label': user ? `Account: ${user.displayName}` : 'Account',
      },
      user ? avatar(user, 36) : personIcon
    );
    const menu = element('div', { class: 'account-menu', id: 'account-menu', tabindex: '-1', hidden: true });
    const setOpen = (open) => {
      menu.hidden = !open;
      button.setAttribute('aria-expanded', String(open));
    };
    const srxLink = () =>
      element('a', { href: '/srx', text: 'SRX Web Panel', 'aria-current': location.pathname.startsWith('/srx') && 'page' });

    if (user) {
      menu.append(
        element(
          'div',
          { class: 'account-user' },
          avatar(user, 40),
          element('div', {}, element('strong', { text: user.displayName }), element('span', { text: `@${user.username}` }))
        ),
        element('a', { href: '/tickets', text: 'Tickets', 'aria-current': location.pathname === '/tickets' && 'page' }),
        srxLink()
      );
      if (owner) {
        const edit = element('a', { href: '/?edit=1#products', text: 'Edit products' });
        if (onHomePage) {
          edit.addEventListener('click', (event) => {
            event.preventDefault();
            setOpen(false);
            startEditing();
          });
        }
        menu.append(edit);
      }
      menu.append(
        element(
          'form',
          { method: 'post', action: `/logout?next=${encodeURIComponent(here)}` },
          element('button', { type: 'submit', text: 'Log out' })
        )
      );
    } else {
      menu.append(
        element('a', { class: 'account-login', href: `/login?next=${encodeURIComponent(here)}` }, discordLogo(), 'Log in with Discord'),
        element('p', { class: 'account-note', text: 'See your support tickets and their transcripts.' }),
        srxLink()
      );
    }

    button.addEventListener('click', () => setOpen(menu.hidden));
    document.addEventListener('click', (event) => {
      if (!root.contains(event.target)) setOpen(false);
    });
    root.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !menu.hidden) {
        setOpen(false);
        button.focus();
      }
    });
    root.addEventListener('focusout', (event) => {
      if (event.relatedTarget && !root.contains(event.relatedTarget)) setOpen(false);
    });
    root.replaceChildren(button, menu);

    // The owner comes back here after logging in to edit
    if (owner && onHomePage && new URLSearchParams(location.search).get('edit') === '1') startEditing();
  }

  fetch('/api/me', { cache: 'no-store' })
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`/api/me responded with ${res.status}`))))
    .then(show)
    .catch(() => show({ loginAvailable: true, user: null, owner: false }));
})();
