const numberFormat = new Intl.NumberFormat();

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

async function loadStatus() {
  const status = document.getElementById('bot-status');
  const discordMembers = document.getElementById('discord-members');
  if (!status && !discordMembers) return;
  const text = status?.querySelector('.status-text');

  try {
    const data = await (await fetch('/api/status')).json();

    if (discordMembers && data.online) {
      discordMembers.textContent = `${numberFormat.format(data.members)} members`;
      discordMembers.hidden = false;
    }
    if (!status) return;

    status.classList.add(data.online ? 'online' : 'offline');
    text.textContent = data.online
      ? [
          'Online',
          `${numberFormat.format(data.members)} members`,
          typeof data.ping === 'number' && data.ping >= 0 ? `${data.ping} ms` : null,
        ]
          .filter(Boolean)
          .join(' · ')
      : 'Offline';

    if (!data.verification) {
      const verifyButton = document.getElementById('verify-button');
      verifyButton.removeAttribute('href');
      verifyButton.classList.add('disabled');
      verifyButton.textContent = 'Verification unavailable';
    }
  } catch {
    if (text) text.textContent = 'Status unavailable';
  }
}

async function loadCommands() {
  const container = document.getElementById('command-groups');
  if (!container) return;

  try {
    const commands = await (await fetch('/api/commands')).json();
    const groups = [
      ['For everyone', commands.filter((command) => !command.staffOnly)],
      ['For staff', commands.filter((command) => command.staffOnly)],
    ];

    container.replaceChildren();
    for (const [title, group] of groups) {
      if (!group.length) continue;

      const list = element('ul', 'command-list');
      for (const command of group) {
        const item = element('li', 'command');
        item.append(element('code', null, `/${command.name}`), element('p', null, command.description));
        if (command.subcommands.length) {
          const subcommands = element('div', 'subcommands');
          subcommands.append(...command.subcommands.map((sub) => element('span', 'chip', sub)));
          item.append(subcommands);
        }
        list.append(item);
      }
      container.append(element('h3', null, title), list);
    }
  } catch {
    container.replaceChildren(element('p', 'muted', "Couldn't load the command list."));
  }
}

loadStatus();
loadCommands();
