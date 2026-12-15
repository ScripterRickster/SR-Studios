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
// Where a tooth starts and ends at its root and at its tip, as fractions of the angle from one tooth to the next
const TOOTH_ROOT = 0.26;
const TOOTH_TIP = 0.18;

function cogSize(teeth) {
  const pitch = (teeth * COG_MODULE) / 2;
  const root = pitch - 0.85 * COG_MODULE;
  return { outer: pitch + 0.75 * COG_MODULE, root, hole: 0.4 * root, step: (2 * Math.PI) / teeth };
}

function cogPath(teeth) {
  const { outer, root, hole, step } = cogSize(teeth);
  const point = (radius, angle) => `${(radius * Math.cos(angle)).toFixed(1)} ${(radius * Math.sin(angle)).toFixed(1)}`;

  let path = `M ${point(root, -TOOTH_ROOT * step)}`;
  for (let i = 0; i < teeth; i++) {
    const angle = i * step;
    path +=
      ` L ${point(outer, angle - TOOTH_TIP * step)} A ${outer} ${outer} 0 0 1 ${point(outer, angle + TOOTH_TIP * step)}` +
      ` L ${point(root, angle + TOOTH_ROOT * step)} A ${root} ${root} 0 0 1 ${point(root, angle + (1 - TOOTH_ROOT) * step)}`;
  }
  return `${path} Z M ${hole} 0 A ${hole} ${hole} 0 1 0 ${-hole} 0 A ${hole} ${hole} 0 1 0 ${hole} 0 Z`;
}

// Points in order around a cog's edge (each tooth's corners, the middle of its tip and the middle of the gap
// after it), then around its hole. The particles settle on these when they gather on the cogs.
function cogOutlines(teeth) {
  const { outer, root, hole, step } = cogSize(teeth);
  const point = (radius, angle) => [radius * Math.cos(angle), radius * Math.sin(angle)];
  const edge = [];
  for (let i = 0; i < teeth; i++) {
    const angle = i * step;
    edge.push(
      point(root, angle - TOOTH_ROOT * step),
      point(outer, angle - TOOTH_TIP * step),
      point(outer, angle),
      point(outer, angle + TOOTH_TIP * step),
      point(root, angle + TOOTH_ROOT * step),
      point(root, angle + step / 2)
    );
  }
  return [edge, Array.from({ length: 8 }, (_, i) => point(hole, (i * Math.PI) / 4))];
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

function buildCogLayer(cogs) {
  const layer = document.createElement('div');
  layer.className = 'cogs';
  layer.setAttribute('aria-hidden', 'true');
  layer.innerHTML = `<div class="cog-cluster">${cogs
    .map(({ teeth, x, y }) => {
      const { outer } = cogSize(teeth);
      const box = `left: ${(x - outer) / 10}%; top: ${(y - outer) / 10}%; width: ${outer / 5}%; height: ${outer / 5}%`;
      return `<svg class="cog" style="${box}" viewBox="${-outer} ${-outer} ${2 * outer} ${2 * outer}"><path fill-rule="evenodd" d="${cogPath(teeth)}"/></svg>`;
    })
    .join('')}</div>`;
  return layer;
}

// Particles float about the top of the page, linked by faint lines when they're close and to the mouse pointer,
// and every so often gather into the logo before scattering again. Scrolling down gathers them onto the cogs.
const PARTICLE_COLORS = [[110, 160, 255], [110, 160, 255], [240, 162, 124]]; // light blue twice as often as peach
const PARTICLE_AREA = 9000; // px² of screen per floating particle; the rest only show up in the shapes
const PARTICLE_GATHER = 0.8; // screen heights of scrolling it takes for the particles to reach the cogs
const POINTER_REACH = 180; // px
const LOGO_TIMES = { first: 3500, assemble: 1800, hold: 3200, scatter: 1800, restMin: 9000, restMax: 16000 }; // ms

// Spreads `count` points (in a 0 to 1 box) over the logo's coloured parts, each with its colour, and returns them
// with the gap between neighbouring points
async function sampleLogo(count) {
  const image = document.querySelector('.hero-logo');
  if (!image) return null;
  await image.decode();
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d', { willReadFrequently: true });
  for (let size = 12; size <= 64; size++) {
    canvas.width = canvas.height = size;
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, size, size);
    const { data } = context.getImageData(0, 0, size, size);
    const cells = [];
    for (let i = 0; i < data.length; i += 4) {
      // skips the black outlines and the see-through parts
      if (data[i + 3] < 160 || data[i] + data[i + 1] + data[i + 2] < 200) continue;
      const cell = i / 4;
      cells.push({
        x: ((cell % size) + 0.5) / size,
        y: (Math.floor(cell / size) + 0.5) / size,
        color: [data[i], data[i + 1], data[i + 2]],
      });
    }
    if (cells.length >= count) {
      return { gap: 1 / size, points: Array.from({ length: count }, (_, i) => cells[Math.floor((i * cells.length) / count)]) };
    }
  }
  return null;
}

const smooth = (t) => t * t * (3 - 2 * t);

function shuffled(count) {
  const order = [...Array(count).keys()];
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

function startBackground() {
  const cogs = layOutCogs();
  const layer = buildCogLayer(cogs);
  const cluster = layer.firstElementChild;
  const cogElements = layer.querySelectorAll('.cog');
  const canvas = document.createElement('canvas');
  canvas.className = 'particles';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.prepend(layer, canvas);
  const context = canvas.getContext('2d');

  // Every particle has a place on the cogs. `loops` are the runs of places joined up around an outline.
  const places = [];
  const loops = [];
  cogs.forEach((cog, index) => {
    for (const outline of cogOutlines(cog.teeth)) {
      loops.push([places.length, outline.length]);
      for (const [x, y] of outline) places.push({ cog: index, x, y });
    }
  });
  const count = places.length;
  const particleAt = shuffled(count);

  let width, height, unit, clusterLeft, clusterTop, floating, linkDistance, logoBoxes;
  let changed = true;
  const measure = () => {
    const scale = Math.min(window.devicePixelRatio || 1, 2);
    width = document.documentElement.clientWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    context.setTransform(scale, 0, 0, scale, 0, 0);

    const box = cluster.getBoundingClientRect();
    unit = box.width / 1000;
    clusterLeft = box.left;
    clusterTop = box.top;
    floating = Math.round(Math.min(Math.max((width * height) / PARTICLE_AREA, 40), count));
    linkDistance = Math.min(Math.max(width * 0.08, 90), 130);

    // The logo forms beside the hero's content when there's room, taking turns on each side, and otherwise
    // behind it (dimmer, so the text stays readable)
    const middle = ((document.querySelector('.site-header')?.getBoundingClientRect().height ?? 0) + height) / 2;
    const parts = [...document.querySelectorAll('.hero > *')].map((part) => part.getBoundingClientRect());
    const contentLeft = Math.min(width / 2, ...parts.map((part) => part.left));
    const contentRight = Math.max(width / 2, ...parts.map((part) => part.right));
    const room = Math.min(contentLeft, width - contentRight);
    const square = (centerX, size, dim) => ({ x: centerX - size / 2, y: middle - size / 2, size, dim });
    if (room >= 280) {
      const size = Math.min(room - 60, height * 0.6, 440);
      logoBoxes = [square(contentLeft / 2, size, 1), square((contentRight + width) / 2, size, 1)];
    } else {
      logoBoxes = [square(width / 2, Math.min(height * 0.72, width * 0.86, 620), 0.5)];
    }
    changed = true;
  };
  measure();

  const particles = Array.from({ length: count }, () => {
    const angle = Math.random() * 2 * Math.PI;
    const speed = 0.008 + Math.random() * 0.017; // px per ms
    return {
      x: Math.random() * width,
      y: Math.random() * height,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      pushX: 0,
      pushY: 0,
      radius: 1 + Math.random() * 1.2,
      color: PARTICLE_COLORS[Math.floor(Math.random() * PARTICLE_COLORS.length)],
      wobble: Math.random() * 2 * Math.PI,
    };
  });
  particleAt.forEach((particle, place) => {
    particles[particle].place = places[place];
  });

  let logo = null;
  sampleLogo(count)
    .then((sample) => {
      if (!sample) return;
      shuffled(count).forEach((particle, i) => {
        particles[particle].logo = sample.points[i];
      });
      logo = sample;
    })
    .catch(() => {});

  const pointer = { x: 0, y: 0, over: false };
  let logoStart = performance.now() + LOGO_TIMES.first;
  let logoTurn = 0;
  // How far into the logo the particles are, scheduling the next one once the last has scattered
  const logoAmount = (now) => {
    const { assemble, hold, scatter, restMin, restMax } = LOGO_TIMES;
    if (now - logoStart > assemble + hold + scatter) {
      logoStart = now + restMin + Math.random() * (restMax - restMin);
      logoTurn++;
    }
    const t = now - logoStart;
    if (t < 0) return 0;
    if (t < assemble) return smooth(t / assemble);
    if (t < assemble + hold) return 1;
    return 1 - smooth((t - assemble - hold) / scatter);
  };

  // Floating: drift, bounce off the screen's edges and get nudged away from the mouse pointer
  const drift = (elapsed) => {
    const damping = 0.94 ** (elapsed / 16);
    for (const p of particles) {
      if (pointer.over) {
        const dx = p.x - pointer.x;
        const dy = p.y - pointer.y;
        const distance = Math.hypot(dx, dy);
        if (distance > 0 && distance < POINTER_REACH) {
          const push = (1 - distance / POINTER_REACH) * 0.0004 * elapsed;
          p.pushX += (dx / distance) * push;
          p.pushY += (dy / distance) * push;
        }
      }
      p.pushX *= damping;
      p.pushY *= damping;
      p.x += (p.vx + p.pushX) * elapsed;
      p.y += (p.vy + p.pushY) * elapsed;
      if (p.x < 0 || p.x > width) {
        p.vx = -p.vx;
        p.pushX = -p.pushX;
        p.x = Math.min(Math.max(p.x, 0), width);
      }
      if (p.y < 0 || p.y > height) {
        p.vy = -p.vy;
        p.pushY = -p.pushY;
        p.y = Math.min(Math.max(p.y, 0), height);
      }
    }
  };

  // Where and how each particle shows, blended from where it floats towards its spot in the logo and on the cogs.
  // Only the first `floating` particles show while floating; the rest appear as the shapes form.
  const place = (now, scrolled, inLogo, onCogs) => {
    const turns = cogs.map((cog) => ((cog.phase + cog.spin * scrolled * COG_TURN_PER_PX) * Math.PI) / 180);
    const logoBox = logoBoxes[logoTurn % logoBoxes.length];
    const logoDot = logo ? logo.gap * logoBox.size * 0.28 : 0;
    particles.forEach((p, i) => {
      let { x, y, radius } = p;
      let [red, green, blue] = p.color;
      let alpha = i < floating ? 1 : 0;
      if (inLogo > 0) {
        const spot = p.logo;
        x += (logoBox.x + spot.x * logoBox.size + Math.sin(now / 650 + p.wobble) * 1.5 - x) * inLogo;
        y += (logoBox.y + spot.y * logoBox.size + Math.cos(now / 800 + p.wobble) * 1.5 - y) * inLogo;
        radius += (logoDot - radius) * inLogo;
        red += (spot.color[0] - red) * inLogo;
        green += (spot.color[1] - green) * inLogo;
        blue += (spot.color[2] - blue) * inLogo;
        alpha += (1 - alpha) * inLogo;
      }
      if (onCogs > 0) {
        const { cog, x: cogX, y: cogY } = p.place;
        const cos = Math.cos(turns[cog]);
        const sin = Math.sin(turns[cog]);
        x += (clusterLeft + (cogs[cog].x + cogX * cos - cogY * sin) * unit - x) * onCogs;
        y += (clusterTop + (cogs[cog].y + cogX * sin + cogY * cos) * unit - y) * onCogs;
        radius += (1.6 - radius) * onCogs;
        alpha += (1 - alpha) * onCogs;
      }
      p.shownX = x;
      p.shownY = y;
      p.shownRadius = radius;
      p.shownAlpha = alpha;
      p.shownColor = `${Math.round(red)}, ${Math.round(green)}, ${Math.round(blue)}`;
    });
  };

  const line = (fromX, fromY, toX, toY) => {
    context.beginPath();
    context.moveTo(fromX, fromY);
    context.lineTo(toX, toY);
    context.stroke();
  };

  const draw = (inLogo, onCogs) => {
    context.clearRect(0, 0, width, height);
    context.lineWidth = 1;
    // Floating particles link up with ones close by, and with the mouse pointer. Only the ones that show while
    // floating link up, and the links fade out quickly as the particles head for the logo or the cogs.
    const loose = (1 - inLogo) * (1 - Math.min(onCogs * 2, 1)) ** 2;
    if (loose > 0.01) {
      for (let i = 0; i < floating; i++) {
        const a = particles[i];
        for (let j = i + 1; j < floating; j++) {
          const b = particles[j];
          const distance = Math.hypot(a.shownX - b.shownX, a.shownY - b.shownY);
          if (distance >= linkDistance) continue;
          context.strokeStyle = `rgba(110, 160, 255, ${(1 - distance / linkDistance) * 0.3 * loose})`;
          line(a.shownX, a.shownY, b.shownX, b.shownY);
        }
        if (pointer.over) {
          const distance = Math.hypot(a.shownX - pointer.x, a.shownY - pointer.y);
          if (distance < POINTER_REACH) {
            context.strokeStyle = `rgba(240, 162, 124, ${(1 - distance / POINTER_REACH) * 0.45 * loose})`;
            line(a.shownX, a.shownY, pointer.x, pointer.y);
          }
        }
      }
    }
    // On the cogs, each particle joins the next one around the outline. These only fade in near the end, so they
    // don't stretch across the screen while the particles are still on their way.
    if (onCogs > 0.3) {
      context.strokeStyle = `rgba(238, 241, 248, ${0.2 * onCogs ** 3})`;
      context.beginPath();
      for (const [start, length] of loops) {
        for (let k = 0; k < length; k++) {
          const a = particles[particleAt[start + k]];
          const b = particles[particleAt[start + ((k + 1) % length)]];
          context.moveTo(a.shownX, a.shownY);
          context.lineTo(b.shownX, b.shownY);
        }
      }
      context.stroke();
    }
    // dimmer on the cogs (and in a logo behind the hero's text), so the text over them stays easy to read
    const dim = 0.85 * (1 - (1 - logoBoxes[logoTurn % logoBoxes.length].dim) * inLogo) * (1 - 0.5 * onCogs);
    for (const p of particles) {
      if (p.shownAlpha < 0.01) continue;
      context.fillStyle = `rgba(${p.shownColor}, ${p.shownAlpha * dim})`;
      context.beginPath();
      context.arc(p.shownX, p.shownY, p.shownRadius, 0, 2 * Math.PI);
      context.fill();
    }
  };

  let lastTime = 0;
  let lastScroll = -1;
  const frame = (now) => {
    requestAnimationFrame(frame);
    const elapsed = Math.min(now - (lastTime || now), 50);
    lastTime = now;
    const scrolled = Math.max(window.scrollY, 0);
    const progress = Math.min(scrolled / (height * PARTICLE_GATHER), 1);
    const onCogs = smooth(progress);
    if (scrolled !== lastScroll) {
      lastScroll = scrolled;
      changed = true;
      // the solid cogs fade in as the particles finish gathering on them
      layer.style.setProperty('--cog-fade', Math.max(progress * 2 - 1, 0));
      cogs.forEach((cog, i) => {
        cogElements[i].style.transform = `rotate(${cog.phase + cog.spin * scrolled * COG_TURN_PER_PX}deg)`;
      });
    }
    // Once the particles are all on the cogs, nothing moves until the page scrolls
    if (onCogs === 1 && !changed) return;
    changed = false;

    const inLogo = logo ? logoAmount(now) : 0;
    drift(elapsed);
    place(now, scrolled, inLogo, onCogs);
    draw(inLogo, onCogs);
  };
  requestAnimationFrame(frame);

  addEventListener('resize', measure);
  // web fonts change the hero text's width once they load
  document.fonts?.ready.then(measure);
  addEventListener(
    'pointermove',
    (event) => {
      pointer.over = event.pointerType === 'mouse';
      pointer.x = event.clientX;
      pointer.y = event.clientY;
    },
    { passive: true }
  );
  document.documentElement.addEventListener('mouseleave', () => {
    pointer.over = false;
  });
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
startBackground();
glideInPageLinks();
