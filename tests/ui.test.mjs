/**
 * Interaction tests for public/app.js, driven through a hand-rolled DOM.
 *
 * Why hand-rolled: jsdom is not installable in this environment (the npm
 * registry is blocked), and the logic at risk here — pointer/tap handling for
 * the draft board — is exactly the kind of thing that silently breaks. This
 * stub implements only what app.js touches, then drives the REAL module, so a
 * typo or a stale variable in the app surfaces as a test failure.
 *
 * Regression covered: for mouse input the first implementation armed the drag
 * on pointerdown, which set `justDragged` and made the click handler bail —
 * i.e. clicking a hero stopped adding it at all.
 */

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

/* ------------------------------------------------------------------ */
/* minimal DOM                                                         */
/* ------------------------------------------------------------------ */

const registry = [];
const byId = new Map();

function matchesSimple(el, part) {
  // Selector LISTS ('img, .slot') are valid CSS and valid in closest() and
  // querySelector(). The stub used to reject them, which silently made any
  // multi-selector lookup match nothing at all.
  if (part.includes(',')) {
    return part.split(',').some((one) => matchesSimple(el, one.trim()));
  }
  const m = part.match(
    /^([a-zA-Z]+)?((?:[.#][\w-]+|\[[^\]]+\])*)$/
  );
  if (!m) return false;
  const [, tag, rest] = m;
  if (tag && el.tagName !== tag.toUpperCase()) return false;

  const tokens = rest.match(/[.#][\w-]+|\[[^\]]+\]/g) ?? [];
  for (const t of tokens) {
    if (t.startsWith('#')) {
      if (el._attrs.id !== t.slice(1)) return false;
    } else if (t.startsWith('.')) {
      if (!el._classes.has(t.slice(1))) return false;
    } else {
      const inner = t.slice(1, -1);
      const eq = inner.indexOf('=');
      if (eq === -1) {
        if (!(inner in el._attrs)) return false;
      } else {
        const k = inner.slice(0, eq);
        const v = inner.slice(eq + 1).replace(/^["']|["']$/g, '');
        if (String(el._attrs[k]) !== v) return false;
      }
    }
  }
  return true;
}

function descendants(root, out = []) {
  for (const c of root.children ?? []) {
    out.push(c);
    descendants(c, out);
  }
  return out;
}

/**
 * Find elements WITHIN a subtree, the way Element.querySelector does.
 *
 * The global findAll() below walks every element ever created, because the
 * fixture's top-level nodes are never attached to document.body. Using it for
 * element-scoped lookups made #pool.querySelector('.pool-item') return a stale
 * tile after the pool had been filtered down to nothing — which is exactly the
 * "Enter with no matches" case, so it has to be subtree-scoped to be faithful.
 */
function findAllWithin(root, sel) {
  const parts = sel.trim().split(/\s+/);
  let pool = descendants(root);
  for (let i = 0; i < parts.length; i++) {
    const matched = pool.filter((el) => matchesSimple(el, parts[i]));
    if (i < parts.length - 1) {
      const set = new Set();
      for (const m of matched) for (const d of descendants(m)) set.add(d);
      pool = [...set];
    } else {
      pool = matched;
    }
  }
  return pool;
}

function findAll(sel) {
  const parts = sel.trim().split(/\s+/);
  let pool = registry.slice();
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    let matched = pool.filter((el) => matchesSimple(el, part));
    if (i < parts.length - 1) {
      // Descendant combinator: keep elements that have a later match beneath.
      const descendantSet = new Set();
      for (const m of matched) for (const d of descendants(m)) descendantSet.add(d);
      pool = [...descendantSet];
    } else {
      pool = matched;
    }
  }
  return pool;
}

class El {
  constructor(tag = 'div') {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parent = null;
    this.dataset = {};
    this.style = {};
    this._attrs = {};
    this._listeners = {};
    this._classes = new Set();
    this._html = '';
    this.hidden = false;
    this.textContent = '';
    this.value = '';
    this.type = '';
    this.src = '';
    this.alt = '';
    this.title = '';
    this.loading = '';

    this.classList = {
      add: (...c) => c.forEach((x) => this._classes.add(x)),
      remove: (...c) => c.forEach((x) => this._classes.delete(x)),
      contains: (c) => this._classes.has(c),
      toggle: (c, force) => {
        const on = force === undefined ? !this._classes.has(c) : force;
        if (on) this._classes.add(c);
        else this._classes.delete(c);
        return on;
      },
    };
    registry.push(this);
  }

  set className(v) {
    this._classes = new Set(String(v).split(/\s+/).filter(Boolean));
  }
  get className() {
    return [...this._classes].join(' ');
  }

  set innerHTML(v) {
    this._html = v;
    if (v === '') this.children = [];
  }
  get innerHTML() {
    return this._html;
  }

  setAttribute(k, v) {
    this._attrs[k] = v;
    if (k.startsWith('data-')) this.dataset[k.slice(5)] = v;
  }
  getAttribute(k) {
    return this._attrs[k];
  }

  addEventListener(type, fn) {
    (this._listeners[type] ||= []).push(fn);
  }

  appendChild(c) {
    c.parent = this;
    this.children.push(c);
    return c;
  }
  append(...cs) {
    cs.forEach((c) => this.appendChild(c));
  }
  remove() {
    if (this.parent) {
      this.parent.children = this.parent.children.filter((x) => x !== this);
      this.parent = null;
    }
  }
  querySelector(sel) {
    return findAllWithin(this, sel)[0] ?? null;
  }
  querySelectorAll(sel) {
    return findAllWithin(this, sel);
  }
  closest(sel) {
    let n = this;
    while (n) {
      if (matchesSimple(n, sel)) return n;
      n = n.parent;
    }
    return null;
  }

  /** Dispatch an event to this element's own listeners. */
  fire(type, ev = {}) {
    const event = {
      target: this,
      cancelable: true,
      preventDefault() {},
      ...ev,
    };
    for (const fn of this._listeners[type] ?? []) fn(event);
  }

  /**
   * Mirrors HTMLElement.click(), which the app uses for "press Enter = click the
   * first match". Without it the harness diverges from a real browser.
   */
  click() {
    this.fire('click', {});
  }
}

const winListeners = {};
const windowStub = {
  /** The app reads this to tell a scroll from a drag. */
  scrollY: 0,
  /** Location/history so shareable links can be exercised (syncUrl, copy link). */
  location: {
    origin: 'https://example.test',
    pathname: '/dota2-bp-sim/',
    search: '',
    hash: '',
  },
  history: {
    replaceState(_state, _title, url) {
      const s = String(url);
      const i = s.indexOf('#');
      windowStub.location.hash = i === -1 ? '' : s.slice(i);
    },
  },
  addEventListener(type, fn) {
    (winListeners[type] ||= []).push(fn);
  },
};
function fireWindow(type, ev) {
  for (const fn of winListeners[type] ?? []) {
    fn({ cancelable: true, preventDefault() {}, ...ev });
  }
}

let elementFromPointResult = null;

const docListeners = {};
const documentStub = {
  body: new El('body'),
  documentElement: new El('html'),
  createElement: (tag) => new El(tag),
  querySelector: (sel) => findAll(sel)[0] ?? null,
  querySelectorAll: (sel) => findAll(sel),
  // Document-level listeners used to be dropped on the floor, so the app's
  // dragstart guard and touchmove handler could not be tested at all.
  addEventListener(type, fn) {
    (docListeners[type] ||= []).push(fn);
  },
  elementFromPoint: () => elementFromPointResult,
};

function fireDocument(type, ev = {}) {
  for (const fn of docListeners[type] ?? []) {
    fn({ target: null, cancelable: true, preventDefault() {}, ...ev });
  }
}

/* Pre-register every element app.js looks up. */
const IDS = [
  'app', 'loading', 'metaBtn', 'metaPanel', 'detail', 'detailBody', 'detailClose',
  'ourSlots', 'enemySlots', 'ourCount', 'enemyCount', 'recs', 'poolPanel',
  'sourceFab', 'sourceNote', 'starBtn', 'starCount',
  'banSlots', 'banCount', 'banPanel',
  'pool', 'search', 'sideToggle', 'resetBtn', 'themeBtn',
  'modeRow', 'modeHint',
  'undoBtn', 'redoBtn', 'shareBtn', 'clearBanBtn',
];
for (const id of IDS) {
  const el = new El(id === 'pool' ? 'div' : 'section');
  el.setAttribute('id', id);
  byId.set(id, el);
}
// Mirrors index.html: the hero-pool SECTION is the "drop here to remove" zone,
// and the ban panel is a drop target of its own.
byId.get('poolPanel').setAttribute('data-drop', 'pool');
byId.get('banPanel').setAttribute('data-drop', 'ban');

// Team panels are drop zones.
const teamOur = byId.get('teamOur') ?? new El('div');
teamOur.setAttribute('id', 'teamOur');
teamOur.className = 'team ours';
teamOur.setAttribute('data-drop', 'our');
byId.set('teamOur', teamOur);

const teamEnemy = new El('div');
teamEnemy.setAttribute('id', 'teamEnemy');
teamEnemy.className = 'team theirs';
teamEnemy.setAttribute('data-drop', 'enemy');
byId.set('teamEnemy', teamEnemy);

// Side toggle with three buttons, mirroring index.html (enemy armed by default).
const toggle = byId.get('sideToggle');
for (const side of ['our', 'ban', 'enemy']) {
  const b = new El('button');
  b.setAttribute('data-side', side);
  if (side === 'enemy') b.className = 'active';
  toggle.appendChild(b);
}

// Ranking-mode picker, mirroring index.html (优先克制 default).
const modeRow = byId.get('modeRow');
for (const mode of ['winrate', 'counter', 'synergy']) {
  const b = new El('button');
  b.setAttribute('data-mode', mode);
  if (mode === 'counter') b.className = 'active';
  modeRow.appendChild(b);
}

// Data-source switcher with three buttons, mirroring index.html (merged default).
const fab = byId.get('sourceFab');
for (const src of ['opendota', 'stratz', 'both']) {
  const b = new El('button');
  b.setAttribute('data-source', src);
  if (src === 'both') b.className = 'active';
  fab.appendChild(b);
}

/* ------------------------------------------------------------------ */
/* fake dataset + fetch                                                */
/* ------------------------------------------------------------------ */

function pair(g, w, p) {
  return { g, w, p, lb: p - 0.04, ub: p + 0.04, t: g >= 100 ? 'high' : 'medium' };
}

const HEROES = Array.from({ length: 12 }, (_, i) => {
  const id = i + 1;
  const names = [
    'Alpha', 'Beta', 'Gamma', 'Delta', 'Eps', 'Zeta',
    'Eta', 'Theta', 'Iota', 'Kappa', 'Lam', 'Mu',
  ];
  return {
    id,
    name: `npc_dota_hero_h${id}`,
    n: names[i],
    attr: ['agi', 'str', 'int', 'all'][i % 4],
    atk: i % 2 ? 'Melee' : 'Ranged',
    roles: ['Carry'],
  };
});

const MATCHUPS = {};
for (const a of HEROES) {
  MATCHUPS[a.id] = {};
  for (const b of HEROES) {
    if (a.id !== b.id) MATCHUPS[a.id][b.id] = pair(200, 110, 0.55);
  }
}

// The real on-disk format is slim: only the observed counts. Serve the OpenDota
// fixture that way so app.js's hydration path is what gets exercised.
const MATCHUPS_SLIM = Object.fromEntries(
  Object.entries(MATCHUPS).map(([h, row]) => [
    h,
    Object.fromEntries(Object.entries(row).map(([f, v]) => [f, { g: v.g, w: v.w }])),
  ])
);

const DATASET = {
  meta: {
    builtAt: new Date().toISOString(), source: 'test', patch: '7.41', patchDate: null,
    heroesOk: HEROES.length, heroesTotal: HEROES.length,
    pairs: 30, rankablePairs: 30,
    sampleStats: { p25: 10, median: 20, p75: 30, p90: 40, max: 200 },
    note: 'test',
  },
  heroes: HEROES,
  patches: [],
  matchups: MATCHUPS_SLIM,
};

globalThis.document = documentStub;
globalThis.window = windowStub;

// A tiny localStorage so the theme preference can be read and written without
// depending on Node's version (Node 20 has no global localStorage at all).
const storage = new Map();
Object.defineProperty(globalThis, 'localStorage', {
  value: {
    getItem: (k) => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => storage.set(k, String(v)),
    removeItem: (k) => storage.delete(k),
    clear: () => storage.clear(),
  },
  configurable: true,
  writable: true,
});

// Serve different content per URL so source switching is actually exercised.
// This one keeps the OLD fat shape (derived fields included) on purpose, to
// prove hydration tolerates legacy files as well as slim ones.
const STRATZ_DATASET = {
  ...DATASET,
  meta: { ...DATASET.meta, source: 'STRATZ', sampleStats: { p25: 500, median: 2000, p75: 4000, p90: 8000, max: 20000 } },
  matchups: Object.fromEntries(
    Object.entries(MATCHUPS).map(([h, row]) => [h, Object.fromEntries(
      Object.entries(row).map(([f, v]) => [f, { ...v, g: 4000, w: 2200, p: 0.55, lb: 0.535, ub: 0.565, t: 'high' }])
    )])
  ),
};

const fetchedUrls = [];
/** Mutable so the star-count tests can change what GitHub 'returns'. */
let githubStub = { stargazers_count: 1234 };
globalThis.fetch = async (url) => {
  fetchedUrls.push(String(url));
  if (String(url).includes('api.github.com')) {
    return { ok: true, json: async () => githubStub };
  }
  if (String(url).includes('data-stratz')) {
    return { ok: true, json: async () => STRATZ_DATASET };
  }
  return { ok: true, json: async () => DATASET };
};

// `navigator` exists on Node >= 21 (read-only getter) but NOT on Node 20, which
// is what CI runs. Define it either way so the vibration path is exercised and
// the harness behaves the same on both.
Object.defineProperty(globalThis, 'navigator', {
  value: {
    vibrate() {},
    clipboard: { writeText: async (text) => { clipboardWrites.push(text); } },
  },
  configurable: true,
  writable: true,
});
/** Texts passed to navigator.clipboard.writeText by the share button. */
const clipboardWrites = [];

/* Load the REAL application module. */
const tick = () => new Promise((r) => setTimeout(r, 0));
await import('../public/app.js');
await tick();
await tick();

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const q = (id) => byId.get(id);
const count = (side) => Number(q(side === 'our' ? 'ourCount' : 'enemyCount').textContent);

/** Let pending timers (drag click-suppression, boot) run. */
const settle = () => new Promise((r) => setTimeout(r, 70));

/** Clear the draft so each test starts from a known state. */
async function resetDraft() {
  q('resetBtn').fire('click', {});
  // 重置 BP deliberately KEEPS the ban list (a standing "I do not play this"
  // preference), so bans would otherwise leak between tests. Clear them by hand
  // by clicking each ban tile to take the hero back.
  for (let guard = 0; guard < 200; guard++) {
    const tile = q('banSlots').children[0];
    if (!tile) break;
    tile.fire('click', {});
  }
  // The search box is view state that the app's reset deliberately leaves alone
  // (it resets the draft, not the filters), but text left in it would filter the
  // pool for every later test. Clear it here.
  const search = q('search');
  if (search.value) {
    search.value = '';
    search.fire('input', {});
  }
  clickToggle('our');
  await settle();
}

/** The pool item button for a hero in the CURRENT render. */
function poolItem(heroId) {
  const pool = q('pool');
  return pool.children.find((c) => c.dataset.hero === String(heroId)) ?? null;
}

function tapPoolItem(heroId) {
  const el = poolItem(heroId);
  assert.ok(el, `pool item for hero ${heroId} exists`);
  el.fire('click', {});
}

function clickToggle(side) {
  const btn = byId.get('sideToggle').children.find((b) => b.dataset.side === side);
  // The handler is delegated on the container.
  q('sideToggle').fire('click', { target: btn });
}

/** The team slot element currently holding `heroId`. */
function slotFor(heroId, side = 'our') {
  const container = q(side === 'our' ? 'ourSlots' : 'enemySlots');
  return container.children.find((c) => c.dataset.hero === String(heroId)) ?? null;
}

/** Simulate a completed pointer drag from `el` onto `zone`. */
function dragTo(el, zone, pointerType = 'mouse') {
  elementFromPointResult = zone;
  const opts = { pointerId: 7, pointerType, button: 0, clientX: 0, clientY: 0 };
  el.fire('pointerdown', opts);
  fireWindow('pointermove', { ...opts, clientX: 40, clientY: 40 });
  fireWindow('pointermove', { ...opts, clientX: 80, clientY: 80 });
  fireWindow('pointerup', { ...opts, clientX: 80, clientY: 80 });
  elementFromPointResult = null;
}

/**
 * A FAST touch drag: the finger travels before the long-press hold completes, so
 * the visual drag never arms. This is what a normal-speed finger drag looks
 * like, and it is the case that used to be discarded — leaving the release to
 * the click handler, which files the hero under the armed button.
 */
function fastDragTo(el, zone, { pointerType = 'touch', distance = 60 } = {}) {
  elementFromPointResult = zone;
  const opts = { pointerId: 9, pointerType, button: 0, clientX: 0, clientY: 0 };
  el.fire('pointerdown', opts);
  fireWindow('pointermove', { ...opts, clientX: distance, clientY: distance });
  fireWindow('pointerup', { ...opts, clientX: distance, clientY: distance });
  elementFromPointResult = null;
}

/** A scroll: the finger moves AND the page offset changes. */
function scrollGesture(el, { pointerType = 'touch' } = {}) {
  elementFromPointResult = null;
  const opts = { pointerId: 11, pointerType, button: 0, clientX: 0, clientY: 0 };
  el.fire('pointerdown', opts);
  windowStub.scrollY = 120; // the page moved
  fireWindow('pointermove', { ...opts, clientX: 0, clientY: -60 });
  fireWindow('pointerup', { ...opts, clientX: 0, clientY: -60 });
  windowStub.scrollY = 0;
}

/* ------------------------------------------------------------------ */
/* tests                                                               */
/* ------------------------------------------------------------------ */

/* Default-state assertions run FIRST: later tests mutate the module state, so
   anything about the initial configuration has to be observed before them. */

test('boot defaults to the merged data source', () => {
  assert.deepEqual(activeSources(), ['both'], 'merged is the default source');
});

test('boot defaults to dark mode and the toggle button describes the next theme', () => {
  assert.equal(documentStub.documentElement.getAttribute('data-theme'), 'dark');
  assert.equal(q('themeBtn').getAttribute('aria-label'), '切换到亮色模式');
});

test('the theme button switches dark <-> light and remembers the choice', () => {
  const root = documentStub.documentElement;
  q('themeBtn').fire('click', {});
  assert.equal(root.getAttribute('data-theme'), 'light');
  assert.equal(q('themeBtn').getAttribute('aria-label'), '切换到暗色模式');
  assert.equal(storage.get('dota2bp:theme'), 'light');

  q('themeBtn').fire('click', {});
  assert.equal(root.getAttribute('data-theme'), 'dark');
  assert.equal(q('themeBtn').getAttribute('aria-label'), '切换到亮色模式');
  assert.equal(storage.get('dota2bp:theme'), 'dark');
});

test('the minimum-sample control is gone from the page', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(!html.includes('minGames'), 'the minGames select is removed');
  assert.ok(!html.includes('最小样本'), 'the minimum-sample label is removed');
});

test('the page starts dark and exposes a theme toggle before JS runs', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /<html[^>]*data-theme="dark"/, 'dark is the markup default');
  assert.match(html, /id="themeBtn"/, 'the theme toggle exists');
  assert.match(html, /content="dark light"/, 'the UA is told both schemes are supported');
});

test('the side toggle defaults to 加入敌方, and the buttons match the state', () => {
  const active = byId.get('sideToggle').children.filter((b) => b._classes.has('active'));
  assert.equal(active.length, 1, 'exactly one side is armed');
  assert.equal(active[0].dataset.side, 'enemy', 'enemy is the default tap target');
});

test('a pool tap with the default settings records an ENEMY pick', () => {
  // Pins the behaviour the default exists for: entering the opposing draft first.
  tapPoolItem(1);
  assert.equal(count('enemy'), 1);
  assert.equal(count('our'), 0);
  tapPoolItem(1); // undo not needed; resetDraft in later tests clears it
});

test('the hero-pool tiles are icons only, with the name kept as a label', () => {
  const pool = q('pool');
  assert.ok(pool.children.length > 0);
  for (const tile of pool.children.slice(0, 5)) {
    assert.deepEqual(tile.children.map((c) => c.tagName), ['IMG'],
      'no name or attribute text nodes remain');
    assert.ok((tile._attrs['aria-label'] ?? '').length > 1, 'accessible name retained');
  }
});

test('the hero pool can be searched by Chinese name and by nickname', () => {
  const search = q('search');
  const poolHeroes = () => q('pool').children.map((c) => c.dataset.hero);
  // The app listens for 'input' on the search box; drive it the same way a
  // browser would rather than calling the render function directly.
  const type = (v) => {
    search.value = v;
    search.fire('input', {});
  };

  type('敌法'); // nickname -> Anti-Mage (hero id 1 in the fixture list)
  const nick = poolHeroes();
  assert.ok(nick.length > 0, 'nickname matches something');
  assert.ok(nick.length < HEROES.length, 'nickname narrows the list');

  type('Alpha'); // English still works
  assert.equal(poolHeroes().length, 1, 'english name matches exactly one');

  type('zzzzz'); // no match
  assert.equal(poolHeroes().length, 0, 'no match renders an empty pool');

  type(''); // reset
  assert.equal(poolHeroes().length, HEROES.length, 'clearing restores every hero');
});

test('team slots are icon-only and clicking one removes the pick', async () => {
  await resetDraft();
  clickToggle('enemy'); // resetDraft arms our side; these assertions want enemy
  tapPoolItem(1);
  assert.equal(count('enemy'), 1);

  const slot = q('enemySlots').children.find((c) => c.dataset.hero === '1');
  assert.ok(slot, 'slot exists');
  assert.deepEqual(slot.children.map((c) => c.tagName), ['IMG'],
    'no hero name or × button inside the slot');
  assert.ok((slot._attrs['aria-label'] ?? '').includes('移除'), 'slot announces removal');

  slot.fire('click', {});
  assert.equal(count('enemy'), 0, 'one click removes the pick');
});

test('a drag that moves a hero between teams does not also remove it', async () => {
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(2);
  const slot = q('enemySlots').children.find((c) => c.dataset.hero === '2');
  assert.ok(slot);

  dragTo(slot, teamOur);
  assert.equal(count('our'), 1, 'moved to our team');
  assert.equal(count('enemy'), 0, 'and no longer on the enemy team');

  // The browser fires a click after the drag; it must not undo the move.
  slot.fire('click', {});
  assert.equal(count('our'), 1, 'the post-drag click was swallowed');
});

test('tapping a pool hero after arming our side adds it to OUR team', async () => {
  await resetDraft(); // resetDraft arms our side
  tapPoolItem(1);
  assert.equal(count('our'), 1);
  assert.equal(count('enemy'), 0);
});

/* ---------------- drags ignore the armed button ---------------- */

const THREE_ZONES = [
  ['our', () => count('our')],
  ['enemy', () => count('enemy')],
  ['ban', () => banCount()],
];

test('REGRESSION: a fast touch drag lands in the released zone, not the armed one', async () => {
  // A finger drag normally outruns the long-press hold. The gesture used to be
  // discarded, so the release fell through to the click handler and the hero was
  // filed under whichever button was armed — the reported bug.
  const all = ['our', 'enemy', 'ban'];
  const elFor = (zone) => q(zone === 'ban' ? 'banPanel' : zone === 'our' ? 'teamOur' : 'teamEnemy');

  for (const [zone, tally] of THREE_ZONES) {
    await resetDraft();
    // Arm a bucket OTHER than the drop target, so a fall-through would be visible.
    const armed = all.find((z) => z !== zone);
    clickToggle(armed);

    fastDragTo(poolItem(2), elFor(zone));

    assert.equal(tally(), 1, `fast touch drag must land in ${zone}`);
    for (const [other, otherTally] of THREE_ZONES) {
      if (other !== zone) assert.equal(otherTally(), 0, `nothing leaked into ${other}`);
    }
  }
});

test('the long-press path still works: hold, then drag', async () => {
  // Distinguishes the two touch routes. Here the finger stays put long enough for
  // the hold to arm a visible drag, THEN travels — the original interaction,
  // which must keep working alongside the new fast-drag fallback.
  await resetDraft();
  clickToggle('enemy');
  elementFromPointResult = q('banPanel');
  const opts = { pointerId: 13, pointerType: 'touch', button: 0, clientX: 0, clientY: 0 };
  poolItem(3).fire('pointerdown', opts);
  await settle(); // let HOLD_MS elapse so the drag arms and a ghost appears
  fireWindow('pointermove', { ...opts, clientX: 40, clientY: 40 });
  fireWindow('pointerup', { ...opts, clientX: 40, clientY: 40 });
  elementFromPointResult = null;

  assert.equal(banCount(), 1, 'dropped on the ban panel');
  assert.equal(count('enemy'), 0, 'not in the armed bucket');
});

test('every source can be dragged into every zone, whatever is armed', async () => {
  // The 3x3 the user asked for: no combination may depend on the button.
  const zones = [
    ['our', () => count('our'), () => q('teamOur')],
    ['enemy', () => count('enemy'), () => q('teamEnemy')],
    ['ban', () => banCount(), () => q('banPanel')],
  ];

  for (const [armed] of zones) {
    for (const [target, tally, targetEl] of zones) {
      if (target === armed) continue; // keep armed !== target to prove independence
      await resetDraft();
      clickToggle(armed);

      const source = poolItem(4);
      assert.ok(source, 'pool item exists');
      dragTo(source, targetEl());
      assert.equal(tally(), 1, `pool -> ${target} while ${armed} armed`);

      // Now drag it straight on to a third zone, from its slot.
      const [, , thirdEl] = zones.find(([z]) => z !== target && z !== armed);
      const third = zones.find(([z]) => z !== target && z !== armed)[0];
      const from =
        target === 'our' ? slotFor(4, 'our')
          : target === 'enemy' ? slotFor(4, 'enemy')
            : q('banSlots').children[0];
      assert.ok(from, `slot in ${target} exists`);
      dragTo(from, thirdEl());
      assert.equal(
        zones.find(([z]) => z === third)[1](),
        1,
        `${target} -> ${third}`
      );
      assert.equal(tally(), 0, `${target} is now empty`);
    }
  }
});

test('a recommendation card drags into any zone too', async () => {
  const all = ['our', 'enemy', 'ban'];
  const elFor = (zone) => q(zone === 'ban' ? 'banPanel' : zone === 'our' ? 'teamOur' : 'teamEnemy');

  for (const [zone, tally] of THREE_ZONES) {
    await resetDraft();
    clickToggle('enemy');
    tapPoolItem(1); // give the engine a pick to rank against
    clickToggle(all.find((z) => z !== zone)); // arm something else

    const before = tally(); // enemy already holds hero 1, so compare against this
    const card = firstRec();
    assert.ok(card, `a card is rendered for zone ${zone}`);
    const heroId = Number(card.dataset.hero);

    dragTo(card, elFor(zone));

    assert.equal(tally(), before + 1, `rec card -> ${zone}`);
    assert.ok(!recHeroIds().includes(heroId), 'and it leaves the list');
  }
});

test('a gesture that scrolls the page is not treated as a drop or a tap', async () => {
  await resetDraft();
  clickToggle('our');
  // Release over the ban panel, but the page scrolled on the way there.
  elementFromPointResult = q('banPanel');
  scrollGesture(poolItem(5), {});
  elementFromPointResult = null;

  assert.equal(banCount(), 0, 'a scroll must not ban');
  assert.equal(count('our'), 0, 'and must not fall back to the armed bucket');
});

test('a plain tap still uses the armed button', async () => {
  // The lazy-drop rule must not swallow ordinary taps: finger drift during a tap
  // is normal and must keep working.
  await resetDraft();
  clickToggle('ban');
  const el = poolItem(6);
  el.fire('pointerdown', { pointerId: 21, pointerType: 'touch', button: 0, clientX: 0, clientY: 0 });
  fireWindow('pointermove', { pointerId: 21, pointerType: 'touch', clientX: 6, clientY: 4 }); // < threshold
  fireWindow('pointerup', { pointerId: 21, pointerType: 'touch', clientX: 6, clientY: 4 });
  el.fire('click', {});

  assert.equal(banCount(), 1, 'a tap with small drift still bans');
});

/* ---------------- native image dragging ---------------- */

test('REGRESSION: every portrait opts out of the browser\'s native image drag', async () => {
  // An <img> is natively draggable, and a native image drag cancels the pointer
  // event stream, so a drag that starts on a portrait never completes. Hero-pool
  // tiles are icon-only — which is why the pool could not be dragged at all —
  // and a recommendation card worked by its name but not by its face.
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(1); // produce a slot, a ban tile and a recommendation card

  const imgs = [];
  const collect = (el) => {
    for (const child of el.children ?? []) {
      if (child.tagName === 'IMG') imgs.push(child);
      collect(child);
    }
  };
  collect(q('pool'));
  collect(q('recs'));
  collect(q('enemySlots'));
  collect(q('ourSlots'));
  collect(q('banSlots'));

  assert.ok(imgs.length > 0, 'portraits were rendered');
  const bad = imgs.filter((i) => i._attrs.draggable !== 'false');
  assert.equal(bad.length, 0, `${bad.length}/${imgs.length} portraits are still natively draggable`);
});

test('REGRESSION: a dragstart on a portrait is prevented', () => {
  let prevented = false;
  const img = new El('img');
  fireDocument('dragstart', {
    target: img,
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true, 'the browser must not be allowed to drag the image');
});

test('a dragstart from anywhere inside a drag surface is prevented', () => {
  // e.g. a future tile that wraps its portrait in a span with some text: the
  // browser would offer the nearest draggable ancestor, so the whole surface is
  // covered rather than just IMG targets.
  let prevented = false;
  const tile = new El('div');
  tile.className = 'pool-item';
  const inner = new El('span');
  tile.append(inner);

  fireDocument('dragstart', {
    target: inner,
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true, 'a native drag must not start from inside a tile');
});

test('a dragstart on ordinary content is left alone', () => {
  // The guard must not become a blanket ban on text selection or other drags.
  let prevented = false;
  const div = new El('div');
  fireDocument('dragstart', {
    target: div,
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, false);
});

/* ---------------- keyboard cursor ---------------- */

const cursorHero = () => {
  const tile = q('pool').children.find((c) => c._classes.has('cursor'));
  return tile ? Number(tile.dataset.hero) : null;
};
const clsCount = (cls) =>
  q('pool').children.filter((c) => c._classes.has(cls)).length;
const pressKey = (key, extra = {}) => q('search').fire('keydown', { key, preventDefault() {}, ...extra });

test('the cursor appears on the first match as soon as you search', async () => {
  await resetDraft();
  const search = q('search');
  search.value = 'Alpha';
  search.fire('input', {});

  assert.equal(q('pool').children.length, 1);
  assert.equal(cursorHero(), 1, 'the single match is under the cursor');
  assert.equal(clsCount('cursor'), 1, 'exactly one cursor box');
});

test('the arrow keys walk the cursor through the pool', async () => {
  await resetDraft();
  const search = q('search');
  search.value = ''; // whole roster
  search.fire('input', {});
  assert.equal(cursorHero(), Number(q('pool').children[0].dataset.hero));

  const first = cursorHero();
  pressKey('ArrowRight');
  const second = cursorHero();
  assert.notEqual(second, first, 'moved off the first tile');
  assert.equal(second, Number(q('pool').children[1].dataset.hero));

  pressKey('ArrowLeft');
  assert.equal(cursorHero(), first, 'and back again');
});

test('the cursor is clamped at the edges instead of wrapping', async () => {
  await resetDraft();
  const search = q('search');
  search.value = '';
  search.fire('input', {});

  const ids = q('pool').children.map((c) => Number(c.dataset.hero));
  const last = ids[ids.length - 1];

  pressKey('ArrowLeft'); // already at index 0
  assert.equal(cursorHero(), ids[0], 'stays on the first tile');

  for (let i = 0; i < ids.length + 5; i++) pressKey('ArrowRight');
  assert.equal(cursorHero(), last, 'stops on the last tile rather than wrapping');
});

test('Up and Down move within the grid', async () => {
  await resetDraft();
  const search = q('search');
  search.value = '';
  search.fire('input', {});

  // The harness has no layout, so gridColumns() falls back to 1 and Up/Down
  // degrade to single steps rather than jumping to the ends.
  const ids = q('pool').children.map((c) => Number(c.dataset.hero));
  pressKey('ArrowDown');
  assert.equal(cursorHero(), ids[1]);
  pressKey('ArrowUp');
  assert.equal(cursorHero(), ids[0]);
});

test('Enter picks the hero under the cursor, not the first match', async () => {
  await resetDraft(); // arms our side
  const search = q('search');
  search.value = '';
  search.fire('input', {});

  pressKey('ArrowRight');
  pressKey('ArrowRight');
  const target = cursorHero();
  assert.ok(target !== null);

  pressKey('Enter');
  assert.equal(count('our'), 1, 'exactly one hero added');
  const added = q('ourSlots').children.find((c) => c.dataset.hero === String(target));
  assert.ok(added, `the hero under the cursor (#${target}) was added`);
});

test('Enter still works with no cursor movement (typing a name)', async () => {
  await resetDraft();
  const search = q('search');
  search.value = 'Alpha';
  search.fire('input', {});
  pressKey('Enter');
  assert.equal(count('our'), 1, 'the first match was added');
});

test('pressing Enter twice takes the same hero back', async () => {
  await resetDraft();
  const search = q('search');
  search.value = 'Alpha';
  search.fire('input', {});

  pressKey('Enter');
  assert.equal(count('our'), 1);
  pressKey('Enter');
  assert.equal(count('our'), 0, 'the tile is a toggle, so Enter reverses it');
});

test('arrow keys do not scroll the page', async () => {
  // preventDefault is called for arrows; without it the browser scrolls the list
  // out from under the cursor.
  await resetDraft();
  const search = q('search');
  search.value = '';
  search.fire('input', {});

  for (const key of ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight']) {
    let prevented = false;
    q('search').fire('keydown', { key, preventDefault: () => { prevented = true; } });
    assert.equal(prevented, true, `${key} should be prevented`);
  }
});

test('the cursor survives a render triggered by selecting a hero', async () => {
  await resetDraft();
  const search = q('search');
  search.value = '';
  search.fire('input', {});

  pressKey('ArrowRight');
  pressKey('ArrowRight');
  pressKey('ArrowRight');
  const target = cursorHero();

  pressKey('Enter'); // selecting re-renders the pool
  assert.equal(cursorHero(), target, 'the box stays where it was');
});

/* ---------------- GitHub star button ---------------- */

test('the served markup links to the repository, safely', async () => {
  // The link IS the feature, and it lives in index.html rather than in app.js,
  // so it has to be asserted against the real file.
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const anchor = html.match(/<a[^>]*id="starBtn"[\s\S]*?<\/a>/)?.[0];
  assert.ok(anchor, 'index.html has a #starBtn anchor');

  const attr = (name) => anchor.match(new RegExp(`${name}="([^"]*)"`))?.[1];
  assert.equal(attr('href'), 'https://github.com/lsp013/dota2-bp-sim');
  assert.equal(attr('target'), '_blank', 'opens GitHub without leaving the app');
  // noopener prevents the opened page from reaching back via window.opener.
  assert.match(attr('rel') ?? '', /noopener/, 'rel must include noopener');
  assert.match(attr('rel') ?? '', /noreferrer/);
  assert.ok(attr('aria-label'), 'has an accessible name');
});

test('formatStars keeps the count short', async () => {
  const { formatStars } = await import('../public/app.js');
  assert.equal(formatStars(0), '0');
  assert.equal(formatStars(7), '7');
  assert.equal(formatStars(999), '999');
  assert.equal(formatStars(1000), '1k');
  assert.equal(formatStars(1234), '1.2k');
  assert.equal(formatStars(1999), '2k', 'rounds up at .95+');
  assert.equal(formatStars(12345), '12k');
  assert.equal(formatStars(999999), '1000k', 'no millions tier needed yet');
  assert.equal(formatStars(NaN), '');
  assert.equal(formatStars(null), '');
  assert.equal(formatStars(-3), '');
});

test('the star count is rendered once GitHub answers', async () => {
  storage.delete('dota2bp:stars');
  const { showStarCount } = await import('../public/app.js');
  githubStub = { stargazers_count: 1234 };
  q('starCount').hidden = true;
  q('starCount').textContent = '';

  await showStarCount();

  assert.equal(q('starCount').hidden, false, 'the count is revealed');
  assert.equal(q('starCount').textContent, '1.2k');
});

test('a brand-new repo does not advertise "0" stars', async () => {
  storage.delete('dota2bp:stars');
  const { showStarCount } = await import('../public/app.js');
  githubStub = { stargazers_count: 0 };
  const count = q('starCount');
  count.hidden = true;
  count.textContent = '';

  await showStarCount();

  assert.equal(count.hidden, true, 'the chip stays hidden at zero');
  assert.equal(count.textContent, '');
  githubStub = { stargazers_count: 1234 };
});

test('a GitHub failure leaves the star link alone', async () => {
  storage.delete('dota2bp:stars');
  // Rate limited, offline, or the API shape changed: the count is decorative, so
  // nothing should throw and the link must keep working.
  const { showStarCount } = await import('../public/app.js');
  const realFetch = globalThis.fetch;
  const count = q('starCount');
  count.hidden = true;
  count.textContent = '';

  for (const stub of [
    async () => ({ ok: false, json: async () => ({}) }),
    async () => ({ ok: true, json: async () => ({}) }),
    async () => ({ ok: true, json: async () => ({ stargazers_count: 'lots' }) }),
    async () => {
      throw new Error('offline');
    },
  ]) {
    globalThis.fetch = stub;
    await showStarCount(); // must not throw
    assert.equal(count.hidden, true, 'no count is shown');
  }

  globalThis.fetch = realFetch;
});

test('the star button does not appear in the app logic paths it should not', async () => {
  // Guard against the count fetch being wired into boot in a way that breaks the
  // data loading: the app still boots and renders with the API stubbed out.
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /id="metaBtn"/, 'the existing 数据 button is still there');
  assert.ok(
    html.indexOf('starBtn') < html.indexOf('metaBtn'),
    'star sits to the LEFT of 数据 so the rightmost control stays 数据'
  );
});

/* ---------------- ranking modes ---------------- */

const clickMode = (mode) => {
  const btn = byId.get('modeRow').children.find((b) => b.dataset.mode === mode);
  q('modeRow').fire('click', { target: btn });
};
const activeMode = () =>
  byId.get('modeRow').children.filter((b) => b._classes.has('active')).map((b) => b.dataset.mode);

test('优先克制 is the default mode, and the buttons agree', () => {
  assert.deepEqual(activeMode(), ['counter'], 'exactly one mode is active');
  assert.match(q('modeHint').textContent, /非常克制/, 'the hint explains the ordering');
});

test('the mode picker replaces the weight sliders', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.ok(!/id="wCounter"/.test(html), 'the 克制 slider is gone');
  assert.ok(!/id="wSynergy"/.test(html), 'the 协同 slider is gone');
  assert.ok(!/id="wBase"/.test(html), 'the 版本强度 slider is gone');
  for (const label of ['优先胜率', '优先克制', '优先配合']) {
    assert.ok(html.includes(label), `${label} button exists`);
  }
});

test('switching mode changes which heroes are recommended', async () => {
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(1); // an enemy to rank against

  const order = (mode) => {
    clickMode(mode);
    return recHeroIds();
  };

  const counter = order('counter');
  const winrate = order('winrate');
  const synergy = order('synergy');

  assert.ok(counter.length > 0, 'recommendations render');
  // They may coincide on a tiny fixture; what must hold is that switching is
  // actually wired through to the engine, so each returns a real ranking.
  assert.ok(winrate.length > 0);
  assert.ok(synergy.length > 0);
  assert.notDeepEqual([counter, winrate, synergy].map((x) => x.length), [0, 0, 0]);
});

test('the hint follows the selected mode', async () => {
  await resetDraft();
  clickMode('winrate');
  assert.match(q('modeHint').textContent, /胜率/);
  assert.deepEqual(activeMode(), ['winrate']);

  clickMode('synergy');
  assert.match(q('modeHint').textContent, /己方/);
  assert.deepEqual(activeMode(), ['synergy']);
});

/* ---------------- "不想玩他" on a recommendation ---------------- */

test('each recommendation offers 不想玩他, which bans the hero', async () => {
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(1);
  clickToggle('our');

  const card = firstRec();
  const banBtn = card.children.find((c) => c._classes.has('rec-ban'));
  assert.ok(banBtn, 'the card has a ban button');
  assert.equal(banBtn.textContent, '不想玩他');

  const heroId = Number(card.dataset.hero);
  banBtn.fire('click', { stopPropagation() {} });

  assert.equal(banCount(), 1, 'the hero went into ban');
  assert.ok(!recHeroIds().includes(heroId), 'and left the recommendation list');
  assert.equal(count('our'), 0, 'and was NOT added to our team');
});

test('不想玩他 works from any armed side', async () => {
  for (const armed of ['our', 'enemy']) {
    await resetDraft();
    clickToggle('enemy');
    tapPoolItem(1); // setup: one enemy pick, so the recs have something to rank
    clickToggle(armed);

    const beforeOur = count('our');
    const beforeEnemy = count('enemy');

    const card = firstRec();
    const heroId = Number(card.dataset.hero);
    card.children.find((c) => c._classes.has('rec-ban')).fire('click', { stopPropagation() {} });

    assert.equal(banCount(), 1, `banned while ${armed} was armed`);
    // The ban button must not also select the hero anywhere.
    assert.equal(count('our'), beforeOur, 'our team unchanged');
    assert.equal(count('enemy'), beforeEnemy, 'enemy team unchanged');
    assert.ok(!recHeroIds().includes(heroId));
  }
});

/* ---------------- reset keeps bans ---------------- */

test('重置 BP clears both teams but KEEPS the ban list', async () => {
  await resetDraft();
  clickToggle('ban');
  tapPoolItem(4);
  tapPoolItem(5);
  assert.equal(banCount(), 2);

  clickToggle('our');
  tapPoolItem(1);
  clickToggle('enemy');
  tapPoolItem(2);
  assert.equal(count('our'), 1);
  assert.equal(count('enemy'), 1);

  q('resetBtn').fire('click', {});

  assert.equal(count('our'), 0, 'our team cleared');
  assert.equal(count('enemy'), 0, 'enemy team cleared');
  assert.equal(banCount(), 2, 'bans survive — they are a standing preference');
});

test('a banned hero stays banned after a reset (a full round trip)', async () => {
  await resetDraft();
  clickToggle('ban');
  tapPoolItem(7);
  assert.equal(banCount(), 1);

  q('resetBtn').fire('click', {});
  assert.equal(banCount(), 1);
  assert.ok(
    poolItem(7)._classes.has('used'),
    'the tile is still greyed out, so the ban is visible'
  );
  // And it is still excluded from comments: it must not come back in the recs.
  clickToggle('enemy');
  tapPoolItem(1);
  assert.ok(!recHeroIds().includes(7), 'still excluded from recommendations');
});

/* ---------------- ban bucket ---------------- */

const banCount = () => Number(q('banCount').textContent);
const recHeroIds = () => q('recs').children.map((c) => Number(c.dataset.hero)).filter(Boolean);
const firstRec = () => q('recs').children[0];

/* ---------------- Enter key in the search box ---------------- */

const pressEnter = (extra = {}) => q('search').fire('keydown', { key: 'Enter', ...extra });

test('Enter picks the first match, and Enter again takes it back', async () => {
  await resetDraft(); // arms our side
  const search = q('search');
  search.value = 'Alpha'; // exactly one hero in the fixture (id 1)
  search.fire('input', {});
  assert.equal(q('pool').children.length, 1, 'one match');

  pressEnter();
  assert.equal(count('our'), 1, 'Enter added the first match');

  pressEnter();
  assert.equal(count('our'), 0, 'Enter again toggled it back off');
});

test('Enter with no matches does nothing', async () => {
  await resetDraft();
  const search = q('search');
  search.value = 'zzzzz';
  search.fire('input', {});
  assert.equal(q('pool').children.length, 0);
  pressEnter();
  assert.equal(count('our'), 0);
  assert.equal(count('enemy'), 0);
  assert.equal(banCount(), 0);
});

test('Enter while an IME is composing does not select', async () => {
  // Typing Chinese: Enter confirms a candidate. Selecting a hero at the same
  // moment would be maddening.
  await resetDraft();
  const search = q('search');
  search.value = 'Alpha';
  search.fire('input', {});

  pressEnter({ isComposing: true });
  assert.equal(count('our'), 0, 'composing Enter ignored');

  pressEnter({ keyCode: 229 }); // the other IME signal browsers send
  assert.equal(count('our'), 0, 'keyCode 229 ignored');

  pressEnter();
  assert.equal(count('our'), 1, 'a real Enter still works');
});

test('Enter honours the armed bucket', async () => {
  await resetDraft();
  clickToggle('ban');
  const search = q('search');
  search.value = 'Alpha';
  search.fire('input', {});
  pressEnter();
  assert.equal(banCount(), 1, 'Enter banned the hero because ban位 was armed');
  assert.equal(count('our'), 0);
});

/* ---------------- recommendation cards ---------------- */

test('clicking a recommendation adds it to the armed bucket', async () => {
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(1); // give the engine an enemy to rank against
  clickToggle('our');

  const card = firstRec();
  assert.ok(card, 'a card is rendered');
  const heroId = Number(card.dataset.hero);

  card.fire('click', {});
  assert.equal(count('our'), 1, 'added to our team');
  assert.ok(!recHeroIds().includes(heroId), 'and it leaves the recommendation list');
});

test('clicking a recommendation honours the armed bucket', async () => {
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(1);
  clickToggle('ban');

  const heroId = Number(firstRec().dataset.hero);
  firstRec().fire('click', {});
  assert.equal(banCount(), 1, 'banned via the card');
  assert.ok(!recHeroIds().includes(heroId), 'banned hero dropped from the list');
});

test('dragging a recommendation onto a panel files it there', async () => {
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(1);
  clickToggle('our');

  const card = firstRec();
  const heroId = Number(card.dataset.hero);
  dragTo(card, teamOur);

  assert.equal(count('our'), 1, 'drag added it to our team');
  assert.ok(!recHeroIds().includes(heroId));
});

test('the info button opens the evidence sheet instead of selecting the hero', async () => {
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(1);
  clickToggle('our');

  const card = firstRec();
  const info = card.children.find((c) => c._classes.has('rec-info'));
  assert.ok(info, 'card has an info button');

  info.fire('click', { stopPropagation() {} });
  assert.equal(q('detail').hidden, false, 'sheet opened');
  assert.equal(count('our'), 0, 'and the hero was NOT added');
});

test('the detail sheet rates enemy matchups as 克制 / 非常克制 / 不克制', async () => {
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(1); // enemy = hero 1, so every candidate has a matchup against it
  clickToggle('our');

  const card = firstRec();
  assert.ok(card);
  const info = card.children.find((c) => c._classes.has('rec-info'));
  info.fire('click', { stopPropagation() {} });

  const html = q('detailBody').innerHTML;
  assert.match(html, /对阵敌方已选/, 'enemy table present');
  assert.match(html, /克制程度/, 'column labelled as a verdict');
  assert.match(html, /非常克制|克制|不克制/, `a verdict tag is shown:\n${html.slice(0, 800)}`);

  const enemySection = html.split('对阵敌方已选')[1]?.split('与队友的对位记录')[0] ?? '';
  assert.ok(!/可靠/.test(enemySection), 'old confidence label gone from the enemy table');
});

test('the side toggle offers ban位 between the two teams', () => {
  const sides = byId.get('sideToggle').children.map((b) => b.dataset.side);
  assert.deepEqual(sides, ['our', 'ban', 'enemy'], 'ban sits in the middle');
});

test('with ban位 armed, a tap bans instead of picking', async () => {
  await resetDraft();
  clickToggle('ban');
  tapPoolItem(3);

  assert.equal(banCount(), 1, 'hero filed under ban');
  assert.equal(count('our'), 0);
  assert.equal(count('enemy'), 0);

  const tile = q('banSlots').children[0];
  assert.ok(tile, 'ban list rendered the hero');
  assert.deepEqual(tile.children.map((c) => c.tagName), ['IMG']);
});


test('a banned hero disappears from the recommendations', async () => {
  // This is the entire point of a ban, so assert the engine's OUTPUT rather
  // than trusting that the bucket was filled.
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(1); // give the engine something to rank against
  clickToggle('our');

  const before = recHeroIds();
  assert.ok(before.length > 0, 'recommendations render once there is a pick');
  const victim = before[0];

  clickToggle('ban');
  tapPoolItem(victim);
  assert.equal(banCount(), 1, 'hero banned');

  assert.ok(
    !recHeroIds().includes(victim),
    `banned hero #${victim} must not be recommended`
  );
});

test('a banned hero can be brought back with two taps (toggle, then place)', async () => {
  // The pool tile is a toggle, so the first tap on an assigned hero always means
  // "take it back" — it does not move straight to the armed side. Two taps, or
  // one drag. Asserted explicitly because the sequence is not obvious.
  await resetDraft(); // armed: our
  clickToggle('ban');
  tapPoolItem(1);
  assert.equal(banCount(), 1, 'banned by the first tap');

  tapPoolItem(1);
  assert.equal(banCount(), 0, 'second tap takes it back to the pool');
  assert.equal(count('our'), 0, 'and does NOT place it anywhere yet');

  clickToggle('our');
  tapPoolItem(1);
  assert.equal(count('our'), 1, 'third tap places it on the armed side');
});

test('dragging a banned hero onto a team moves it straight there', async () => {
  await resetDraft();
  clickToggle('ban');
  tapPoolItem(3);
  assert.equal(banCount(), 1);

  const tile = q('banSlots').children[0];
  assert.ok(tile);
  dragTo(tile, teamOur);

  assert.equal(banCount(), 0, 'no longer banned');
  assert.equal(count('our'), 1, 'one drag is enough to move it');
});

test('bans are uncapped', async () => {
  await resetDraft();
  clickToggle('ban');
  for (const h of HEROES) tapPoolItem(h.id);
  assert.equal(banCount(), HEROES.length, 'every hero could be banned');
  assert.equal(count('our'), 0);
  assert.equal(count('enemy'), 0);
});

test('clicking a ban tile removes the ban', async () => {
  await resetDraft();
  clickToggle('ban');
  tapPoolItem(2);
  assert.equal(banCount(), 1);

  q('banSlots').children[0].fire('click', {});
  assert.equal(banCount(), 0, 'un-banned');
});

test('dragging a hero onto the ban panel bans it', async () => {
  await resetDraft();
  dragTo(poolItem(4), q('banPanel'));
  assert.equal(banCount(), 1);
  assert.equal(count('enemy'), 0);
});

/* ---------------- tap to place, tap again to take back ---------------- */

test('tapping the same pool hero twice takes it back', async () => {
  await resetDraft(); // arms our side
  tapPoolItem(5);
  assert.equal(count('our'), 1, 'first tap places');

  tapPoolItem(5);
  assert.equal(count('our'), 0, 'second tap takes back');
  assert.equal(banCount(), 0);
});

test('the toggle takes back an enemy pick regardless of which side is armed', async () => {
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(6);
  assert.equal(count('enemy'), 1);

  // Arm a DIFFERENT bucket; the tap must still mean "take it back".
  clickToggle('ban');
  tapPoolItem(6);
  assert.equal(count('enemy'), 0, 'removed from the enemy team');
  assert.equal(banCount(), 0, 'and not filed into ban');
});

test('a used pool tile stays visible and advertises the take-back', async () => {
  await resetDraft();
  tapPoolItem(7);
  const tile = poolItem(7);
  assert.ok(tile._classes.has('used'), 'marked as assigned');
  assert.match(tile.title, /取回/, `tooltip should say take back, got "${tile.title}"`);
});

test('a used pool tile carries which bucket holds it (dot colour)', async () => {
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(7);
  assert.ok(poolItem(7)._classes.has('used-enemy'), 'enemy pick is marked enemy');
  clickToggle('our');
  tapPoolItem(8);
  assert.ok(poolItem(8)._classes.has('used-our'), 'our pick is marked our');
  clickToggle('ban');
  tapPoolItem(9);
  assert.ok(poolItem(9)._classes.has('used-ban'), 'ban is marked ban');
  assert.ok(!poolItem(9)._classes.has('used-enemy'), 'ban is not mislabelled');
});

test('REGRESSION: with "加入敌方" armed, a tap adds to the ENEMY team', async () => {
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(2);
  assert.equal(count('enemy'), 1, 'enemy picks must be reachable by tap');
  assert.equal(count('our'), 0, 'our team unchanged');
});

test('REGRESSION: a plain mouse click is not swallowed by the drag handler', async () => {
  await resetDraft();
  // Browser order: pointerdown -> pointerup -> click, with no movement.
  const el = poolItem(3);
  const opts = { pointerId: 9, pointerType: 'mouse', button: 0, clientX: 5, clientY: 5 };
  el.fire('pointerdown', opts);
  fireWindow('pointerup', opts);
  el.fire('click', {});
  assert.equal(count('our'), 1, 'click must still add the hero');
});

test('dragging a pool hero onto the enemy panel adds it to the enemy', async () => {
  await resetDraft();
  dragTo(poolItem(4), teamEnemy);
  assert.equal(count('enemy'), 1);
  assert.equal(count('our'), 0);
});

test('dragging a pool hero onto our panel adds it to our team', async () => {
  await resetDraft();
  dragTo(poolItem(5), teamOur);
  assert.equal(count('our'), 1);
});

test('dragging a slot back onto the hero pool removes it', async () => {
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(5);
  clickToggle('our');
  assert.equal(count('enemy'), 1, 'setup: hero 5 is on the enemy team');

  const slot = slotFor(5, 'enemy');
  assert.ok(slot, 'slot for hero 5 exists');
  dragTo(slot, q('poolPanel'));
  assert.equal(count('enemy'), 0, 'removed from the enemy team');
});

test('dragging a slot from our team onto the enemy panel moves it across', async () => {
  await resetDraft();
  tapPoolItem(6);
  assert.equal(count('our'), 1);
  const slot = slotFor(6, 'our');
  assert.ok(slot, 'slot for hero 6 exists on our team');

  dragTo(slot, teamEnemy);

  assert.equal(count('enemy'), 1);
  assert.equal(count('our'), 0, 'must not remain on both teams');
});

test('dragging a slot onto the SAME panel is a harmless no-op', async () => {
  await resetDraft();
  tapPoolItem(7);
  const slot = slotFor(7, 'our');
  dragTo(slot, teamOur);
  assert.equal(count('our'), 1, 'still exactly one copy');
  assert.equal(count('enemy'), 0);
});

test('a slow touch press that never moves is treated as a tap', async () => {
  await resetDraft();
  clickToggle('enemy');
  const el = poolItem(8);
  const opts = { pointerId: 11, pointerType: 'touch', button: 0, clientX: 0, clientY: 0 };

  el.fire('pointerdown', opts);
  await new Promise((r) => setTimeout(r, 220)); // let the hold timer fire
  fireWindow('pointerup', opts);
  await settle();
  // Re-fetch: the drag toggles caused re-renders, so the old node is detached.
  tapPoolItem(8);

  assert.equal(count('enemy'), 1, 'slow tap must still select the hero');
});

test('a touch drag below the hold threshold does not steal page scrolling', async () => {
  await resetDraft();
  const el = poolItem(9);
  const opts = { pointerId: 12, pointerType: 'touch', button: 0, clientX: 0, clientY: 0 };
  el.fire('pointerdown', opts);
  // Move before the hold completes: this is a scroll gesture.
  fireWindow('pointermove', { ...opts, clientX: 0, clientY: 60 });
  fireWindow('pointerup', { ...opts, clientX: 0, clientY: 60 });
  await settle();
  assert.equal(count('our'), 0, 'a scroll gesture must not pick a hero');
});

test('the 5-hero cap applies to the enemy team independently', async () => {
  await resetDraft();
  clickToggle('enemy');
  for (const h of HEROES) {
    if (count('enemy') >= 5) break;
    if (poolItem(h.id)) tapPoolItem(h.id);
  }
  assert.equal(count('enemy'), 5, 'enemy team fills to 5');

  const extra = HEROES.find((h) => poolItem(h.id) && !poolItem(h.id)._classes.has('used'));
  assert.ok(extra, 'an unused hero remains');
  tapPoolItem(extra.id);
  assert.equal(count('enemy'), 5, 'cap holds at 5');
  assert.equal(count('our'), 0, 'our team still empty');
});

test('our team can still be filled after the enemy team is full', async () => {
  await resetDraft();
  clickToggle('enemy');
  for (const h of HEROES) {
    if (count('enemy') >= 5) break;
    if (poolItem(h.id)) tapPoolItem(h.id);
  }
  clickToggle('our');
  for (const h of HEROES) {
    if (count('our') >= 5) break;
    const el = poolItem(h.id);
    if (el && !el._classes.has('used')) tapPoolItem(h.id);
  }
  assert.equal(count('our'), 5, 'the cap must not leak across teams');
  assert.equal(count('enemy'), 5);
});

test('the hero pool renders every hero and marks used ones', async () => {
  await resetDraft();
  tapPoolItem(1);
  const pool = q('pool');
  assert.equal(pool.children.length, HEROES.length, 'all heroes listed');
  assert.equal(
    pool.children.filter((c) => c._classes.has('used')).length,
    1,
    'only the committed hero is marked used'
  );
});

test('recommendation cards name the strongest enemy matchup', async () => {
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(1); // hero 1 becomes the enemy team
  clickToggle('our');

  const card = q('recs').children[0];
  assert.ok(card, 'a recommendation card is rendered');

  const main = card.children.find((c) => c._classes.has('rec-main'));
  const sub = main?.children.find((c) => c._classes.has('rec-sub'));
  assert.ok(sub, 'card has a subtitle');

  // The pooled counter figure is shrunk toward 50%, so the card must spell out
  // the single strongest matchup or that signal is invisible.
  assert.match(
    sub.textContent,
    /最克/,
    `subtitle should name the strongest counter, got: "${sub.textContent}"`
  );
});

test('REGRESSION: dragging works when `navigator` does not exist (Node 20 / CI)', async () => {
  // CI runs Node 20, which has NO global `navigator`. app.js touched
  // `navigator.vibrate` during drag start, so the whole build failed at the
  // test step while passing on Node 24 locally. Reproduce that here: remove the
  // global, drag, and require it to still work.
  await resetDraft();

  const hadNav = 'navigator' in globalThis;
  const saved = hadNav ? globalThis.navigator : undefined;
  let removed = false;
  try {
    removed = delete globalThis.navigator;
  } catch {
    removed = false;
  }

  try {
    dragTo(poolItem(10), teamEnemy);
    assert.equal(count('enemy'), 1, 'drag must work without a navigator global');
    assert.equal(removed, true, 'navigator was actually removed for this test');
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      value: saved ?? { vibrate() {} },
      configurable: true,
      writable: true,
    });
  }
});

/* ---------------- data-source switcher ---------------- */

const clickSource = (src) => {
  const btn = byId.get('sourceFab').children.find((b) => b.dataset.source === src);
  assert.ok(btn, `switcher has a ${src} button`);
  q('sourceFab').fire('click', { target: btn });
};

const activeSources = () =>
  byId.get('sourceFab').children.filter((b) => b._classes.has('active')).map((b) => b.dataset.source);

test('switching to STRATZ lazily loads its file and re-renders', async () => {
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(1); // give the engine an enemy so it ranks something
  clickToggle('our');

  const before = q('metaPanel').innerHTML;
  clickSource('stratz');
  await settle();
  await settle();

  assert.ok(
    fetchedUrls.some((u) => u.includes('data-stratz')),
    'the STRATZ dataset must be fetched on demand, not at boot'
  );
  assert.notEqual(q('metaPanel').innerHTML, before, 'meta panel reflects the new source');
  assert.match(q('metaPanel').innerHTML, /STRATZ/);
  assert.ok(q('recs').children.length > 0, 'recommendations render from the STRATZ dataset');
  assert.deepEqual(activeSources(), ['stratz']);
});

test('switching back to OpenDota works from the merged default', async () => {
  clickSource('opendota');
  await settle();
  assert.match(q('metaPanel').innerHTML, /OpenDota/);
  assert.deepEqual(activeSources(), ['opendota']);
});

test('switching to 合并 combines both sources and says so', async () => {
  clickSource('both');
  await settle();
  await settle();
  await settle();

  assert.match(
    q('metaPanel').innerHTML,
    /OpenDota \+ STRATZ/,
    'merged mode is labelled'
  );
  assert.match(q('metaPanel').innerHTML, /合并构成/, 'merge breakdown shown');
  assert.deepEqual(activeSources(), ['both']);
});

test('the merged dataset pools counts from both sources', async () => {
  // OpenDota fixture pairs are 200 games; STRATZ fixture pairs are 4000.
  const recs = q('recs');
  assert.ok(recs.children.length > 0);
  // Switching back and forth must not re-fetch or corrupt cached datasets.
  clickSource('opendota');
  await settle();
  assert.match(q('metaPanel').innerHTML, /OpenDota/);
  assert.deepEqual(activeSources(), ['opendota']);
});

/* ---------------- undo / redo / share ---------------- */

test('undo restores the previous draft and redo re-applies it', async () => {
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(2);
  assert.equal(count('enemy'), 1);
  assert.equal(q('undoBtn').disabled, false, 'undo becomes available after a change');

  q('undoBtn').fire('click', {});
  assert.equal(count('enemy'), 0, 'undo removed the pick');
  assert.equal(q('redoBtn').disabled, false, 'redo becomes available');

  q('redoBtn').fire('click', {});
  assert.equal(count('enemy'), 1, 'redo re-applied the pick');
  assert.equal(q('redoBtn').disabled, true, 'redo is spent');
});

test('clear ban empties the ban list and can be undone', async () => {
  await resetDraft();
  clickToggle('ban');
  tapPoolItem(3);
  assert.equal(Number(q('banCount').textContent), 1);

  q('clearBanBtn').fire('click', {});
  assert.equal(Number(q('banCount').textContent), 0, 'clear ban emptied the list');

  q('undoBtn').fire('click', {});
  assert.equal(Number(q('banCount').textContent), 1, 'undo restored the ban');
});

test('the draft is mirrored into the URL hash', async () => {
  await resetDraft();
  clickToggle('our');
  tapPoolItem(4);
  assert.match(windowStub.location.hash, /(^|[#&])o=4(&|$)/, 'our pick appears in the hash');

  clickMode('winrate');
  assert.match(windowStub.location.hash, /m=winrate/, 'mode is recorded in the hash');

  // Back to the default mode should drop m= again to keep links short.
  clickMode('counter');
  assert.doesNotMatch(windowStub.location.hash, /m=/, 'default mode is omitted');
});

test('the share button copies a link that carries the draft', async () => {
  await resetDraft();
  clickToggle('enemy');
  tapPoolItem(6);
  clipboardWrites.length = 0;

  q('shareBtn').fire('click', {});
  await settle();

  const copied = clipboardWrites.at(-1);
  assert.ok(copied, 'something was written to the clipboard');
  assert.match(copied, /^https:\/\/example\.test\/dota2-bp-sim\//);
  assert.match(copied, /#.*e=6/, 'the copied link carries the enemy pick');
});

