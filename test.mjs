// Run node --test test.mjs alongside index.html. This checks scheduling and DOM
// state only. Chrome permissions and actual sound still need a desktop check.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { setImmediate as settle } from 'node:timers/promises';

const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
const [markup, source] = html.split(/<script\b[^>]*>|<\/script>/i);
const script = source;

function events() {
  const handlers = new Map();
  return {
    addEventListener(type, fn) {
      if (!handlers.has(type)) handlers.set(type, new Set());
      handlers.get(type).add(fn);
    },
    removeEventListener(type, fn) { handlers.get(type)?.delete(fn); },
    emit(type, fields = {}) {
      const e = { type, target: this, currentTarget: this, defaultPrevented: false,
        preventDefault() { this.defaultPrevented = true; }, ...fields };
      for (const fn of handlers.get(type) ?? []) fn.call(this, e);
      return e;
    }
  };
}

// IDs and initial inputs come from the page. No test hooks in production.
function makeDocument() {
  const nodes = new Map();
  const doc = { ...events(), hidden: false, visibilityState: 'visible', title: '',
    body: { tagName: 'BODY' }, hasFocus() { return !this.hidden; },
    getElementById: id => nodes.get(id) ?? null };
  doc.activeElement = doc.body;
  for (const [, tag, attrs] of markup.matchAll(/<([a-z][\w-]*)\s+([^>]*\bid=["'][^>]+)>/gi)) {
    const attr = new Map();
    for (const [, name, value] of attrs.matchAll(/(?:^|\s)([\w:-]+)(?:=["']([^"']*)["'])?/g)) {
      attr.set(name, value ?? '');
    }
    const id = attr.get('id');
    if (!id) continue;
    nodes.set(id, {
      ...events(), id, tagName: tag.toUpperCase(), textContent: '', value: attr.get('value') ?? '',
      disabled: attr.has('disabled'), hidden: attr.has('hidden'), dataset: {},
      setAttribute: (name, value) => attr.set(name, String(value)),
      getAttribute: name => attr.get(name) ?? null,
      removeAttribute: name => attr.delete(name),
      focus() { doc.activeElement = this; },
      click() { if (!this.disabled) this.emit('click'); }
    });
  }
  return doc;
}

function page({ hash = '', audio = 'allowed', permission = 'denied' } = {}) {
  const document = makeDocument();
  const node = document.getElementById;
  let ms = 0, serial = 0;
  const jobs = new Map();
  const addJob = (fn, delay = 0) => {
    const id = ++serial;
    jobs.set(id, { fn, at: ms + Math.max(0, delay) });
    return id;
  };
  const clock = () => 1_800_000_000_000 + ms;
  const contexts = [], sources = [], alerts = [];
  const policy = { audio, permission, requests: 0 };
  class AudioContext {
    constructor() {
      if (policy.audio === 'unavailable') throw new Error('No output device');
      contexts.push(this);
    }
    destination = {};
    state = 'suspended';
    // Use a separate origin and freeze this clock while sound is interrupted.
    elapsed = 12;
    since = 0;
    get currentTime() { return this.elapsed + (this.state === 'running' ? (ms - this.since) / 1000 : 0); }
    change(state) {
      if (state === this.state) return;
      this.elapsed = this.currentTime;
      this.since = ms;
      this.state = state;
      queueMicrotask(() => this.onstatechange?.());
    }
    async resume() {
      if (policy.audio === 'blocked') throw new Error('Sound blocked');
      if (policy.audio === 'pending') return new Promise(() => {});
      this.change('running');
    }
    async decodeAudioData(bytes) {
      if (policy.audio === 'corrupt') throw new Error('Decode failed');
      if (policy.audio === 'slow') await new Promise(resolve => addJob(resolve, 2000));
      assert.ok(bytes.byteLength > 0);
      return { duration: 0.3 };
    }
    createBufferSource() {
      const ctx = this;
      return {
        connect() {}, disconnect() {},
        start(when = 0) {
          assert.ok(this.buffer);
          assert.equal(this.at, undefined);
          this.at = ms + Math.max(0, Math.round((when - ctx.currentTime) * 1000));
          this.ctx = ctx;
          sources.push(this);
          addJob(() => { if (!this.stopped) this.onended?.(); },
            this.at - ms + this.buffer.duration * 1000);
        },
        stop() { this.stopped = true; }
      };
    }
  }
  class Notification {
    static permission = permission;
    static async requestPermission() {
      policy.requests++;
      return this.permission = policy.permission;
    }
    constructor(title, options) { alerts.push({ title, options }); }
    close() {}
  }
  const win = { ...events(), document, location: { hash }, isSecureContext: true,
    Date: class extends Date { static now = clock; }, performance: { now: () => ms },
    setTimeout: addJob, clearTimeout: id => jobs.delete(id),
    AudioContext, Notification, atob, console };
  win.window = win;
  runInNewContext(script, win, { filename: 'index.html' });

  // The audio clock keeps moving even when the tab receives no JS callbacks.
  const move = time => {
    ms = time;
    for (const src of sources) {
      if (!src.stopped && src.at <= ms && src.ctx.state === 'running') src.fired = true;
    }
  };
  async function advance(delta, suspended = false) {
    await settle();
    const end = ms + delta;
    if (!suspended) {
      for (let n = 0; ; n++) {
        const next = [...jobs].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        assert.ok(n < 5000, 'timer loop did not settle');
        const [id, { at, fn }] = next;
        jobs.delete(id);
        move(Math.max(ms, at));
        fn();
        await settle();
      }
    }
    move(end);
  }
  function visible(show) {
    document.hidden = !show;
    document.visibilityState = show ? 'visible' : 'hidden';
    document.emit('visibilitychange');
    if (show) win.emit('focus');
  }
  function input(value) {
    const el = node('minutes');
    assert.equal(el.disabled, false);
    el.focus();
    el.value = String(value);
    el.emit('input');
  }
  return {
    win, node, input, advance, visible, policy, contexts, alerts,
    pending: () => sources.filter(s => !s.stopped && !s.fired).map(s => s.at),
    fired: () => sources.filter(s => s.fired).map(s => s.at),
    toggle: async () => { node('toggle').click(); await settle(); },
    state: () => node('app').dataset.state,
    display: () => node('display').textContent,
    key: (code, target = document.body, fields = {}) => win.emit('keydown',
      { code, key: code === 'Space' ? ' ' : code, target, ...fields })
  };
}

test('accessible controls, no network references and no prompt before interaction', () => {
  const p = page({ permission: 'default' });
  assert.doesNotMatch(html, /<(?:script|link|img|audio)\b[^>]*(?:href|src)=["']https?:/i);
  assert.equal(p.node('display').getAttribute('role'), 'timer');
  assert.ok(p.node('display').getAttribute('aria-label'));
  assert.equal(p.node('toggle').tagName, 'BUTTON');
  assert.match(p.node('toggle').getAttribute('aria-label'), /start/i);
  assert.equal(p.contexts.length, 0);
  assert.equal(p.policy.requests, 0);
  assert.equal(p.state(), 'ready');
});

test('reject malformed, empty and out-of-range minutes without starting', async () => {
  const p = page();
  for (const value of ['', ' ', '0', '-1', '1.2', '2e2', 'abc', '1000', '9'.repeat(100)]) {
    p.input(value);
    await p.toggle();
    assert.equal(p.state(), 'ready', value);
    assert.equal(p.node('inputError').hidden, false, value);
    assert.equal(p.node('minutes').getAttribute('aria-invalid'), 'true', value);
  }
  assert.equal(p.contexts.length, 0);
  p.input(999);
  await p.toggle();
  assert.equal(p.display(), '999:00');
  assert.equal(p.node('inputError').hidden, true);
  assert.deepEqual(p.pending(), [59_940_000]);
  await p.advance(59_940_000, true);
  p.win.emit('pageshow');
  assert.equal(p.state(), 'complete');
  assert.equal(p.display(), '999:00');
});

test('pause preserves subsecond time, cancels the pending bell and resumes once', async () => {
  const p = page();
  p.input(1);
  await p.toggle();
  assert.equal(p.state(), 'running');
  assert.equal(p.node('minutes').disabled, true);
  assert.match(p.node('toggle').getAttribute('aria-label'), /pause/i);
  assert.deepEqual(p.pending(), [60000]);
  await p.advance(12500);
  await p.toggle();
  assert.equal(p.display(), '00:48');
  assert.equal(p.state(), 'paused');
  assert.match(p.node('toggle').getAttribute('aria-label'), /resume/i);
  assert.deepEqual(p.pending(), []);
  await p.advance(65000);
  assert.deepEqual(p.fired(), []);
  await p.toggle();
  assert.deepEqual(p.pending(), [125000]);
  await p.advance(47499);
  assert.equal(p.display(), '00:01');
  await p.advance(1);
  assert.equal(p.state(), 'complete');
  assert.equal(p.display(), '01:00');
  assert.match(p.node('status').textContent, /complete/i);
  assert.match(p.win.document.title, /time.s up/i);
  assert.deepEqual(p.fired(), [125000]);
  await p.toggle();
  assert.deepEqual(p.pending(), [185000]);
});

test('30-second check arms audio before tab suspension and never rings twice', async () => {
  const p = page({ hash: '#test-30s', permission: 'granted' });
  assert.equal(p.node('minutes').disabled, true);
  await p.toggle();
  assert.deepEqual(p.pending(), [30000]);
  p.visible(false);
  await p.advance(23000, true);
  p.visible(true);
  assert.equal(p.display(), '00:07');
  p.visible(false);
  await p.advance(12000, true);
  assert.deepEqual(p.fired(), [30000]);
  p.visible(true);
  p.win.emit('pageshow');
  await p.advance(2000);
  assert.equal(p.state(), 'complete');
  assert.equal(p.display(), '00:30');
  assert.deepEqual(p.fired(), [30000]);
});

test('keyboard controls respect editing, key repeat and paused time changes', async () => {
  const p = page();
  p.input(2);
  p.key('Space', p.node('minutes'));
  assert.equal(p.state(), 'ready');
  p.key('Enter', p.node('minutes'));
  await p.advance(3000);
  assert.equal(p.state(), 'running');
  p.key('Space', undefined, { repeat: true });
  p.key('Space', undefined, { ctrlKey: true });
  p.key('Space', undefined, { isComposing: true });
  assert.equal(p.state(), 'running');
  assert.equal(p.key('Space').defaultPrevented, true);
  assert.equal(p.state(), 'paused');
  p.input(1);
  assert.equal(p.state(), 'ready');
  p.key('Space');
  await settle();
  assert.deepEqual(p.pending(), [63000]);
});

test('blocked sound can recover on a later user gesture', async () => {
  const p = page({ audio: 'blocked' });
  p.input(1);
  await p.toggle();
  await p.advance(3000);
  assert.equal(p.node('audioError').hidden, false);
  assert.equal(p.display(), '00:57');
  await p.toggle();
  p.policy.audio = 'allowed';
  await p.toggle();
  assert.equal(p.node('audioError').hidden, true);
  assert.deepEqual(p.pending(), [60000]);
});

for (const audio of ['unavailable', 'blocked', 'pending', 'corrupt']) {
  test('visual completion with audio ' + audio, async () => {
    const p = page({ hash: '#test-30s', audio });
    await p.toggle();
    await p.advance(5000);
    assert.equal(p.node('audioError').hidden, false);
    await p.advance(25000);
    assert.equal(p.state(), 'complete');
    assert.equal(p.display(), '00:30');
    assert.deepEqual(p.fired(), []);
  });
}

test('a late decode cannot restart an alarm that was paused', async () => {
  const p = page({ audio: 'slow' });
  p.input(1);
  await p.toggle();
  await p.advance(500);
  await p.toggle();
  await p.advance(2000);
  assert.equal(p.state(), 'paused');
  assert.deepEqual(p.pending(), []);
});

test('an interrupted output is rearmed against the original deadline', async () => {
  const p = page({ hash: '#test-30s' });
  await p.toggle();
  await p.advance(4000);
  p.contexts[0].change('interrupted');
  await p.advance(7000);
  assert.deepEqual(p.pending(), []);
  assert.equal(p.node('audioError').hidden, false);
  p.contexts[0].change('running');
  await settle();
  assert.equal(p.node('audioError').hidden, true);
  assert.deepEqual(p.pending(), [30000]);
  await p.advance(20000);
  assert.deepEqual(p.fired(), [30000]);
});

test('rapid restart during decoding schedules exactly one new deadline', async () => {
  const p = page({ audio: 'slow' });
  p.input(1);
  await p.toggle();
  await p.advance(250);
  await p.toggle();
  p.input(2);
  await p.toggle();
  await p.advance(1800);
  assert.deepEqual(p.pending(), [120250]);
  await p.advance(60000);
  assert.deepEqual(p.fired(), []);
  await p.advance(60000);
  assert.deepEqual(p.fired(), [120250]);
});

test('a pause gesture after the deadline completes the elapsed run', async () => {
  const p = page({ hash: '#test-30s' });
  await p.toggle();
  await p.advance(33000, true);
  await p.toggle();
  assert.equal(p.state(), 'complete');
  assert.equal(p.display(), '00:30');
  assert.deepEqual(p.fired(), [30000]);
  await p.toggle();
  await p.advance(500);
  assert.equal(p.state(), 'running');
  assert.deepEqual(p.pending(), [63000]);
});

for (const decision of ['granted', 'denied', 'default']) {
  test('background notification permission ' + decision, async () => {
    const p = page({ hash: '#test-30s', permission: 'default' });
    p.policy.permission = decision;
    await p.toggle();
    assert.equal(p.policy.requests, 1);
    p.visible(false);
    await p.advance(31000);
    assert.equal(p.state(), 'complete');
    assert.deepEqual(p.fired(), [30000]);
    assert.equal(p.alerts.length, decision === 'granted' ? 1 : 0);
    if (p.alerts.length) assert.equal(p.alerts[0].options.silent, true);
    p.visible(true);
    await p.toggle();
    assert.equal(p.policy.requests, 1);
  });
}
