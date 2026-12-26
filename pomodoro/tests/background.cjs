const assert = require('node:assert/strict');
const { pathToFileURL } = require('node:url');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const puppeteer = require('puppeteer-core');
const url = pathToFileURL(path.resolve(__dirname, '../index.html')).href;
const launch = {
  channel: 'chrome', headless: false,
  args: ['--window-position=-1900,20', '--mute-audio'],
  ignoreDefaultArgs: ['--disable-background-timer-throttling',
    '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'],
  defaultViewport: {width: 480, height: 680}
};

async function background(browser) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(String(e)));
  // Tee the actual gain output before the speakers. No microphone is used.
  await page.evaluateOnNewDocument(() => {
    window.hits = [];
    const connect = GainNode.prototype.connect;
    GainNode.prototype.connect = function (target) {
      if (target === this.context.destination) {
        const probe = this.context.createScriptProcessor(2048, 1, 1);
        connect.call(this, probe);
        probe.connect(target);
        probe.onaudioprocess = event => {
          const samples = event.inputBuffer.getChannelData(0);
          if (samples.some(v => Math.abs(v) > 0.05)) {
            window.hits.push({time:Date.now(), hidden:document.hidden});
          }
        };
      }
      return connect.call(this, target);
    };
  });
  await page.goto(url);
  await page.$eval('input', el => {
    el.value='1'; el.dispatchEvent(new Event('input'));
  });
  assert.equal(await page.evaluate(() => document.hidden),false);
  await page.click('button');
  const cancelled = await page.evaluate(() => deadline);
  await wait(1350);
  await page.keyboard.press('Space');
  const paused = await page.$eval('#clock', e => e.textContent);
  assert.equal(await page.$eval('#state',e=>e.textContent),'Paused');
  await wait(1600);
  assert.equal(await page.$eval('#clock',e=>e.textContent),paused);
  await page.click('button');
  const due = await page.evaluate(() => deadline);
  assert(due - cancelled >= 1400);
  const other = await browser.newPage();
  await other.bringToFront();
  await wait(500);
  assert.equal(await page.evaluate(() => document.hidden),true);
  console.log('PASS  Chrome tab hidden after pause and resume');
  await wait(Math.max(0,due-Date.now()-30000));
  const mid = await page.evaluate(() => [document.hidden,document.querySelector('#clock').textContent]);
  assert(mid[0] && /^00:(29|30|31|32)$/.test(mid[1]),JSON.stringify(mid));
  console.log('PASS  Inactive countdown at 30 seconds:',mid[1]);
  await wait(Math.max(0,due-Date.now()+2200));
  const result = await page.evaluate(() => ({
    hits:window.hits, hidden:document.hidden, phase:document.querySelector('main').dataset.phase,
    clock:document.querySelector('#clock').textContent, title:document.title
  }));
  assert(result.hidden);
  assert.equal(result.phase,'done');
  assert.equal(result.clock,'01:00');
  assert.match(result.title,/Time’s up/);
  assert(result.hits.length > 1,'No output from audio graph');
  assert(result.hits.every(h=>h.hidden));
  const delta=result.hits[0].time-due;
  assert(Math.abs(delta)<600,'First signal offset (ms): '+delta);
  assert(result.hits.some(h=>h.time-due>320));
  assert.deepEqual(errors,[]);
  console.log('PASS  Alarm output detected in hidden tab. First sample block offset:', Math.round(delta),'ms');
  console.log('PASS  No alarm at cancelled deadline; completion and reset to 01:00');
  await other.close();
  await page.close();
}
(async()=>{
  const b = await puppeteer.launch(launch);
  try {
    console.log(await b.version());
    await background(b);
  } finally { await b.close(); }
})().catch(e=>{console.error(e);process.exitCode=1});
