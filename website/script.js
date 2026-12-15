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

// Particles float about the top of the page, linked by faint lines when they're close and to the mouse pointer.
// Every so often, particles around a random spot on the screen link up into the logo's outline piece by piece, then
// drift apart again. Scrolling down gathers them all onto the cogs, once any logo has faded out.
const PARTICLE_COLORS = [[110, 160, 255], [110, 160, 255], [240, 162, 124]]; // light blue twice as often as peach
const PARTICLE_AREA = 9000; // px² of screen per floating particle; the rest only show up in the logo and on the cogs
const PARTICLE_GATHER = 0.8; // screen heights of scrolling it takes for the particles to reach the cogs
// How far the particles have gathered towards the cogs (0 to 1) when a logo has faded out. Until then the particles
// in it hold their places, so it keeps its shape.
const LOGO_FADE = 0.4;
const POINTER_REACH = 180; // px
// ms: when the first logo forms, how spread out the times its particles set off and let go are, how long it holds
// in between, and the wait before the next one
const LOGO_TIMES = { first: 3000, gather: 1600, hold: 3000, scatter: 1600, restMin: 7000, restMax: 13000 };

// The logo's outline, traced from images/Main_Logo.png, in a 0 to 1 box. Each part is drawn in its colour.
const LOGO_OUTLINE = [
  {
    color: [238, 241, 248], // its outer edge
    points: [
      [0.471, 0], [0.551, 0.002], [0.633, 0.018], [0.699, 0.041], [0.783, 0.088], [0.852, 0.145], [0.9, 0.201],
      [0.936, 0.256], [0.977, 0.352], [0.998, 0.471], [0.994, 0.566], [0.969, 0.67], [0.926, 0.758], [0.949, 0.758],
      [0.949, 0.768], [0.926, 0.791], [0.916, 0.814], [0.986, 0.85], [0.992, 0.863], [0.941, 0.881], [0.871, 0.92],
      [0.779, 0.998], [0.75, 0.996], [0.736, 0.939], [0.67, 0.969], [0.592, 0.99], [0.471, 0.998], [0.352, 0.977],
      [0.262, 0.938], [0.244, 0.998], [0.217, 0.998], [0.131, 0.924], [0.055, 0.881], [0.006, 0.863], [0.01, 0.85],
      [0.082, 0.814], [0.047, 0.768], [0.049, 0.756], [0.072, 0.758], [0.021, 0.646], [0, 0.527], [0.002, 0.447],
      [0.012, 0.389], [0.029, 0.328], [0.062, 0.256], [0.098, 0.201], [0.145, 0.146], [0.232, 0.076], [0.352, 0.021]
    ],
  },
  {
    color: [240, 162, 124], // the S
    points: [
      [0.27, 0.156], [0.396, 0.158], [0.418, 0.168], [0.436, 0.186], [0.445, 0.207], [0.447, 0.344], [0.373, 0.344],
      [0.373, 0.236], [0.367, 0.23], [0.285, 0.234], [0.285, 0.336], [0.295, 0.359], [0.318, 0.381], [0.406, 0.432],
      [0.432, 0.461], [0.445, 0.498], [0.447, 0.639], [0.43, 0.678], [0.4, 0.697], [0.266, 0.699], [0.238, 0.688],
      [0.219, 0.666], [0.211, 0.645], [0.209, 0.512], [0.285, 0.512], [0.287, 0.625], [0.365, 0.627], [0.373, 0.621],
      [0.373, 0.523], [0.365, 0.504], [0.342, 0.48], [0.248, 0.424], [0.223, 0.391], [0.213, 0.361], [0.213, 0.205],
      [0.232, 0.174]
    ],
  },
  {
    color: [110, 160, 255], // the R
    points: [
      [0.553, 0.156], [0.73, 0.156], [0.764, 0.17], [0.785, 0.199], [0.791, 0.227], [0.787, 0.367], [0.771, 0.404],
      [0.754, 0.42], [0.729, 0.428], [0.756, 0.438], [0.77, 0.449], [0.787, 0.488], [0.791, 0.701], [0.715, 0.701],
      [0.715, 0.504], [0.697, 0.473], [0.67, 0.465], [0.627, 0.469], [0.627, 0.701], [0.553, 0.701]
    ],
  },
  {
    color: [110, 160, 255], // the hole in the R
    points: [
      [0.629, 0.232], [0.713, 0.234], [0.713, 0.352], [0.707, 0.371], [0.686, 0.387], [0.629, 0.389]
    ],
  },
];

const smooth = (t) => t * t * (3 - 2 * t);
// How strongly a logo shows, fading out as the particles gather towards the cogs
const logoShows = (onCogs) => 1 - smooth(Math.min(onCogs / LOGO_FADE, 1));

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
  const cogShapes = cogs.map((cog) => new Path2D(cogPath(cog.teeth)));
  const canvas = document.createElement('canvas');
  canvas.className = 'particles';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.prepend(layer, canvas);
  const context = canvas.getContext('2d');

  // Every particle has a place on the cogs
  const places = cogs.flatMap((cog, index) => cogOutlines(cog.teeth).flat().map(([x, y]) => ({ cog: index, x, y })));
  const count = places.length;

  let width, height, unit, clusterLeft, clusterTop, floating, linkDistance;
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
    changed = true;
  };
  measure();

  const particles = Array.from({ length: count }, () => {
    const angle = Math.random() * 2 * Math.PI;
    const speed = 0.008 + Math.random() * 0.017; // px per ms
    const color = PARTICLE_COLORS[Math.floor(Math.random() * PARTICLE_COLORS.length)];
    return {
      x: Math.random() * width,
      y: Math.random() * height,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      pushX: 0,
      pushY: 0,
      radius: 1 + Math.random() * 1.2,
      color,
      // how much it's part of a logo, which shows it (if it doesn't show while floating) in that part's colour
      glow: 0,
      glowColor: color,
      spot: null,
      wobble: Math.random() * 2 * Math.PI,
    };
  });
  shuffled(count).forEach((particle, place) => {
    particles[particle].place = places[place];
  });

  const pointer = { x: 0, y: 0, over: false };
  let formation = null;
  let nextFormation = performance.now() + LOGO_TIMES.first;
  // a logo that's forming when the window changes size lets go, since its spot may no longer fit
  addEventListener('resize', () => {
    if (!formation) return;
    const now = performance.now();
    for (const spot of formation.spots) spot.release = Math.min(spot.release, now);
    formation.end = Math.min(formation.end, now + 1500);
  });

  // A random spot on the screen for the logo, clear of the hero's text. On small screens it shrinks to fit a gap
  // if it has to, and if there's no gap at all it goes where it covers the least text and is drawn fainter.
  const pickLogoBox = () => {
    const largest = Math.min(Math.max(Math.min(width, height) * 0.34, 170), 300);
    const top = (document.querySelector('.site-header')?.getBoundingClientRect().height ?? 0) + 16;
    const text = [...document.querySelectorAll('.hero > *')].map((part) => part.getBoundingClientRect());
    let best = null;
    for (const size of [largest, largest * 0.8, Math.max(largest * 0.6, 100)]) {
      const clear = [];
      // every 8px across and down, always trying at least one spot even if the logo doesn't fit on the screen
      for (let y = top; y === top || y <= height - size - 16; y += 8) {
        for (let x = 16; x === 16 || x <= width - size - 16; x += 8) {
          const covered = text.reduce((total, part) => {
            const across = Math.min(x + size, part.right + 24) - Math.max(x, part.left - 24);
            const down = Math.min(y + size, part.bottom + 24) - Math.max(y, part.top - 24);
            return total + (across > 0 && down > 0 ? across * down : 0);
          }, 0);
          if (!covered) clear.push({ x, y });
          else if (!best || covered < best.covered) best = { x, y, size, covered };
        }
      }
      if (clear.length) return { ...clear[Math.floor(Math.random() * clear.length)], size, faint: false };
    }
    return { ...best, faint: true };
  };

  const startFormation = (now) => {
    const box = pickLogoBox();
    const middleX = box.x + box.size / 2;
    const middleY = box.y + box.size / 2;
    // Particles that don't show while floating gather round the spot first, so the logo is made of particles from
    // close by rather than from all over the screen
    particles.forEach((p, i) => {
      if (i < floating || p.spot || p.glow > 0.01) return;
      const angle = Math.random() * 2 * Math.PI;
      const distance = box.size * (0.3 + Math.random() * 0.7);
      p.x = middleX + Math.cos(angle) * distance;
      p.y = middleY + Math.sin(angle) * distance;
    });

    const spots = LOGO_OUTLINE.flatMap(({ color, points }) =>
      points.map(([x, y]) => ({ color, x: box.x + x * box.size, y: box.y + y * box.size, link: 0, arrived: false }))
    );
    // In a random order, each spot takes the nearest particle that's still free, which sets off for it at a random time
    const free = new Set(particles.filter((p) => !p.spot));
    for (const index of shuffled(spots.length)) {
      const spot = spots[index];
      let nearest = null;
      let nearestDistance = Infinity;
      for (const p of free) {
        const distance = (p.x - spot.x) ** 2 + (p.y - spot.y) ** 2;
        if (distance < nearestDistance) {
          nearest = p;
          nearestDistance = distance;
        }
      }
      free.delete(nearest);
      nearest.spot = spot;
      nearest.glowColor = spot.color;
      spot.particle = nearest;
      spot.start = now + Math.random() * LOGO_TIMES.gather;
      spot.release = now + LOGO_TIMES.gather + LOGO_TIMES.hold + Math.random() * LOGO_TIMES.scatter;
    }
    formation = { box, spots, end: now + LOGO_TIMES.gather + LOGO_TIMES.hold + LOGO_TIMES.scatter + 1500 };
  };

  // Lets particles go once their time is up, and fades each piece of the outline in once both of its ends have
  // arrived, and out once either leaves
  const updateFormation = (now, elapsed) => {
    const { box, spots } = formation;
    const fade = 1 - Math.exp(-elapsed / 250);
    for (const spot of spots) {
      const p = spot.particle;
      if (p.spot === spot && now >= spot.release) {
        // drift away from the middle of the logo
        p.spot = null;
        const angle = Math.atan2(p.y - (box.y + box.size / 2), p.x - (box.x + box.size / 2)) + Math.random() - 0.5;
        const speed = 0.012 + Math.random() * 0.015;
        p.vx = Math.cos(angle) * speed;
        p.vy = Math.sin(angle) * speed;
      }
      if (p.spot === spot && now >= spot.start && Math.hypot(p.x - spot.x, p.y - spot.y) < 3) spot.arrived = true;
      spot.link += ((p.spot === spot && spot.arrived ? 1 : 0) - spot.link) * fade;
    }
  };

  // Floating: drift, bounce off the screen's edges and get nudged away from the mouse pointer. Particles in a logo
  // head for their spot in it instead.
  const drift = (now, elapsed) => {
    const damping = 0.94 ** (elapsed / 16);
    const pull = 1 - Math.exp(-elapsed / 280);
    const brighten = 1 - Math.exp(-elapsed / 400);
    const dimDown = 1 - Math.exp(-elapsed / 900);
    for (const p of particles) {
      const heading = p.spot && now >= p.spot.start;
      p.glow += ((heading ? 1 : 0) - p.glow) * (heading ? brighten : dimDown);
      if (heading) {
        p.x += (p.spot.x + Math.sin(now / 650 + p.wobble) * 1.2 - p.x) * pull;
        p.y += (p.spot.y + Math.cos(now / 800 + p.wobble) * 1.2 - p.y) * pull;
        p.pushX = 0;
        p.pushY = 0;
        continue;
      }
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

  // Where and how each particle shows, blended towards its place on the cogs as the page scrolls down. Only the
  // first `floating` particles show while floating; the rest appear in the logo and on the cogs. Particles in a logo
  // hold their places in it until it has faded out, then catch up with the rest, since each one heading off towards
  // its own place on the cogs would pull the logo out of shape.
  const place = (turns, onCogs) => {
    const caughtUp = smooth(Math.min(Math.max((onCogs - LOGO_FADE) / (1 - LOGO_FADE), 0), 1));
    particles.forEach((p, i) => {
      const toCogs = onCogs + (caughtUp - onCogs) * Math.min(p.glow * 2, 1);
      let { x, y } = p;
      let radius = p.radius + 0.6 * p.glow;
      let alpha = i < floating ? 1 : p.glow;
      if (toCogs > 0) {
        const { cog, x: cogX, y: cogY } = p.place;
        const cos = Math.cos(turns[cog]);
        const sin = Math.sin(turns[cog]);
        x += (clusterLeft + (cogs[cog].x + cogX * cos - cogY * sin) * unit - x) * toCogs;
        y += (clusterTop + (cogs[cog].y + cogX * sin + cogY * cos) * unit - y) * toCogs;
        radius += (1.6 - radius) * toCogs;
        alpha += (1 - alpha) * toCogs;
      }
      // in its part of the logo's colour while it's in one, and back in its own colour on the cogs
      const tinted = p.glow * (1 - toCogs);
      const tint = p.color.map((value, c) => Math.round(value + (p.glowColor[c] - value) * tinted));
      p.shownX = x;
      p.shownY = y;
      p.shownRadius = radius;
      p.shownAlpha = alpha;
      p.shownColor = tint.join(', ');
    });
  };

  const line = (fromX, fromY, toX, toY) => {
    context.beginPath();
    context.moveTo(fromX, fromY);
    context.lineTo(toX, toY);
    context.stroke();
  };

  const draw = (turns, onCogs) => {
    context.clearRect(0, 0, width, height);
    context.lineWidth = 1;
    // Floating particles link up with ones close by, and with the mouse pointer. Only the ones that show while
    // floating and aren't in a logo link up, and the links fade out quickly as the page scrolls towards the cogs.
    const loose = (1 - Math.min(onCogs * 2, 1)) ** 2;
    if (loose > 0.01) {
      for (let i = 0; i < floating; i++) {
        const a = particles[i];
        if (a.glow > 0.05) continue;
        for (let j = i + 1; j < floating; j++) {
          const b = particles[j];
          if (b.glow > 0.05) continue;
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

    // The logo's outline: each particle joins the next one around its part of the outline. It fades out as the page
    // scrolls towards the cogs, before its particles leave their places.
    const logo = formation ? logoShows(onCogs) * (formation.box.faint ? 0.5 : 1) : 0;
    if (logo > 0.01) {
      const { spots } = formation;
      let first = 0;
      for (const { points } of LOGO_OUTLINE) {
        for (let k = 0; k < points.length; k++) {
          const a = spots[first + k];
          const b = spots[first + ((k + 1) % points.length)];
          const strength = Math.min(a.link, b.link) * logo;
          if (strength < 0.01) continue;
          context.strokeStyle = `rgba(${a.color.join(', ')}, ${0.6 * strength})`;
          line(a.particle.shownX, a.particle.shownY, b.particle.shownX, b.particle.shownY);
        }
        first += points.length;
      }
    }

    // The cogs' outlines, curves and all, once the particles have nearly reached them
    if (onCogs > 0.3) {
      context.strokeStyle = `rgba(238, 241, 248, ${0.2 * onCogs ** 3})`;
      cogs.forEach((cog, i) => {
        context.save();
        context.translate(clusterLeft + cog.x * unit, clusterTop + cog.y * unit);
        context.rotate(turns[i]);
        context.scale(unit, unit);
        context.lineWidth = 1 / unit;
        context.stroke(cogShapes[i]);
        context.restore();
      });
    }

    // particles, dimmer on the cogs so the text over them stays easy to read
    const dim = 0.85 * (1 - 0.5 * onCogs);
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

    // Updated before checking whether it's over, so particles still in it get let go even if frames were skipped
    // (the tab was hidden, or the page sat on the cogs) until after it was meant to end
    if (formation) {
      updateFormation(now, elapsed);
      if (now > formation.end) {
        formation = null;
        nextFormation = now + LOGO_TIMES.restMin + Math.random() * (LOGO_TIMES.restMax - LOGO_TIMES.restMin);
      }
    }
    // a new logo only forms near the top of the page, where it shows clearly
    if (!formation && now >= nextFormation) {
      if (logoShows(onCogs) > 0.8) startFormation(now);
      else nextFormation = now + 2000;
    }

    const turns = cogs.map((cog) => ((cog.phase + cog.spin * scrolled * COG_TURN_PER_PX) * Math.PI) / 180);
    drift(now, elapsed);
    place(turns, onCogs);
    draw(turns, onCogs);
  };
  requestAnimationFrame(frame);

  addEventListener('resize', measure);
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
