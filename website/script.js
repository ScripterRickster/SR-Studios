const numberFormat = new Intl.NumberFormat();

async function showMemberCount() {
  const discordMembers = document.getElementById('discord-members');
  if (!discordMembers) return;

  const data = await (await fetch('/api/status')).json();
  if (!data.online) return;
  discordMembers.textContent = `${numberFormat.format(data.members)} members`;
  discordMembers.hidden = false;
}

function showProductCounts() {
  for (const group of document.querySelectorAll('.product-group')) {
    group.querySelector('.product-count').textContent = group.querySelectorAll('.product').length;
  }
}

// the member count is optional, so a failed request just leaves it hidden
showMemberCount().catch(() => {});
showProductCounts();
