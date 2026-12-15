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

// The hero fills the screen below the sticky header, so the CSS needs the header's height
function trackHeaderHeight() {
  const header = document.querySelector('.site-header');
  if (!header) return;
  new ResizeObserver(() => {
    document.documentElement.style.setProperty('--header-height', `${header.getBoundingClientRect().height}px`);
  }).observe(header);
}

// Background cogs, laid out like the three behind "SR" in the logo in a 1000 x 1000 box. The big one turns
// clockwise as the page scrolls down and anticlockwise as it scrolls up, and turns the others like real gears.
const COG_MODULE = 28; // tooth size
const COG_TURN_PER_PX = 0.08; // degrees the big cog turns per pixel scrolled
const COGS = [
  { teeth: 18, x: 390, y: 610 },
  { teeth: 10, meshesWith: 0, direction: -20 }, // right
  { teeth: 10, meshesWith: 0, direction: -73 }, // top
];

function cogPath(teeth) {
  const pitch = (teeth * COG_MODULE) / 2;
  const outer = pitch + 0.75 * COG_MODULE;
  const root = pitch - 0.85 * COG_MODULE;
  const hole = 0.4 * root;
  const step = (2 * Math.PI) / teeth;
  const point = (radius, angle) => `${(radius * Math.cos(angle)).toFixed(1)} ${(radius * Math.sin(angle)).toFixed(1)}`;

  let path = `M ${point(root, -0.26 * step)}`;
  for (let i = 0; i < teeth; i++) {
    const angle = i * step;
    path +=
      ` L ${point(outer, angle - 0.18 * step)} A ${outer} ${outer} 0 0 1 ${point(outer, angle + 0.18 * step)}` +
      ` L ${point(root, angle + 0.26 * step)} A ${root} ${root} 0 0 1 ${point(root, angle + 0.74 * step)}`;
  }
  return `${path} Z M ${hole} 0 A ${hole} ${hole} 0 1 0 ${-hole} 0 A ${hole} ${hole} 0 1 0 ${hole} 0 Z`;
}

// Places each cog against the one it meshes with, turned so its teeth fit between that one's teeth.
// `spin` is how fast and which way it turns compared to the big cog.
function layOutCogs() {
  const cogs = [];
  for (const spec of COGS) {
    const cog = { ...spec, pitch: (spec.teeth * COG_MODULE) / 2, phase: 0, spin: 1 };
    const driver = cogs[spec.meshesWith];
    if (driver) {
      const direction = (spec.direction * Math.PI) / 180;
      cog.x = driver.x + Math.cos(direction) * (driver.pitch + cog.pitch);
      cog.y = driver.y + Math.sin(direction) * (driver.pitch + cog.pitch);
      cog.spin = (-driver.spin * driver.teeth) / cog.teeth;

      const toothPitch = Math.PI * COG_MODULE;
      const mod = (value, by) => ((value % by) + by) % by;
      const driverOffset = ((mod(spec.direction - driver.phase, 360 / driver.teeth) * Math.PI) / 180) * driver.pitch;
      const offset = mod(toothPitch / 2 - driverOffset, toothPitch);
      cog.phase = spec.direction + 180 - ((offset / cog.pitch) * 180) / Math.PI;
    }
    cogs.push(cog);
  }
  return cogs;
}

function startCogs() {
  const cogs = layOutCogs();
  const layer = document.createElement('div');
  layer.className = 'cogs';
  layer.setAttribute('aria-hidden', 'true');
  layer.innerHTML = `<div class="cog-cluster">${cogs
    .map(({ teeth, x, y }) => {
      const size = (teeth * COG_MODULE) / 2 + 0.75 * COG_MODULE;
      const box = `left: ${(x - size) / 10}%; top: ${(y - size) / 10}%; width: ${size / 5}%; height: ${size / 5}%`;
      return `<svg class="cog" style="${box}" viewBox="${-size} ${-size} ${2 * size} ${2 * size}"><path fill-rule="evenodd" d="${cogPath(teeth)}"/></svg>`;
    })
    .join('')}</div>`;
  document.body.prepend(layer);

  const elements = layer.querySelectorAll('.cog');
  let queued = false;
  const update = () => {
    queued = false;
    const scrolled = Math.max(window.scrollY, 0);
    layer.style.setProperty('--cog-fade', Math.min(scrolled / (window.innerHeight * 0.6), 1));
    cogs.forEach((cog, i) => {
      elements[i].style.transform = `rotate(${cog.phase + cog.spin * scrolled * COG_TURN_PER_PX}deg)`;
    });
  };
  const queueUpdate = () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(update);
  };
  addEventListener('scroll', queueUpdate, { passive: true });
  addEventListener('resize', queueUpdate);
  update();
}

// Links to sections on this page (About, Products, ...) glide there instead of jumping, even with the system set
// to reduce motion. Keyboard presses keep the browser's own jump so focus moves to the section too.
let glide = 0;

function glideTo(target) {
  cancelAnimationFrame(glide);
  const start = window.scrollY;
  const margin = parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
  const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
  const distance = Math.min(target.getBoundingClientRect().top + start - margin, maxScroll) - start;
  const duration = Math.min(400 + Math.abs(distance) * 0.25, 1100);
  const startTime = performance.now();
  const step = (now) => {
    const t = Math.min((now - startTime) / duration, 1);
    const eased = t < 0.5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
    window.scrollTo({ top: start + distance * eased, behavior: 'instant' });
    if (t < 1) glide = requestAnimationFrame(step);
  };
  glide = requestAnimationFrame(step);
}

function glideInPageLinks() {
  document.addEventListener('click', (event) => {
    const link = event.target.closest('a[href*="#"]');
    if (!link || event.defaultPrevented || event.detail === 0 || event.button !== 0) return;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if (link.origin !== location.origin || link.pathname !== location.pathname) return;
    const target = document.getElementById(decodeURIComponent(link.hash.slice(1)));
    if (!target) return;

    event.preventDefault();
    if (location.hash !== link.hash) history.pushState(null, '', link.hash);
    glideTo(target);
  });
  // Scrolling by hand takes over from a glide
  for (const type of ['wheel', 'touchstart', 'keydown']) {
    addEventListener(type, () => cancelAnimationFrame(glide), { passive: true });
  }
}

// the member count is optional, so a failed request just leaves it hidden
showMemberCount().catch(() => {});
showProductCounts();
trackHeaderHeight();
startCogs();
glideInPageLinks();
