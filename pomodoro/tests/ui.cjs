const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const fs = require('node:fs');
const os = require('node:os');
const puppeteer = require('puppeteer-core');
const url = pathToFileURL(path.resolve(__dirname,'../index.html')).href;

async function check(policy) {
  // Isolated profile: Chrome uses 1 for allow, 2 for block.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'focus-check-'));
  fs.mkdirSync(path.join(dir,'Default'));
  const settings = policy ? {sound:policy, notifications:policy} : {};
  fs.writeFileSync(path.join(dir,'Default','Preferences'),JSON.stringify({
    profile:{default_content_setting_values:settings}
  }));
  const browser = await puppeteer.launch({channel:'chrome',userDataDir:dir,headless:true});
  try {
    const p = await browser.newPage();
    const errors = [];
    p.on('pageerror',e=>errors.push(String(e)));
    await p.goto(url);
    const text = selector => p.$eval(selector,e=>e.textContent);
    const enter = value => p.$eval('#minutes',(el,s)=>{
      el.value=s; el.dispatchEvent(new Event('input'));
    },value);
    assert.equal(await text('#clock'),'25:00');
    const permission = await p.evaluate(()=>Notification.permission);
    if(policy) assert.equal(permission,policy===1?'granted':'denied');
    if(!policy){
      for(const v of ['', 'abc','-1','0','0.5','1000','1e60']){
        await enter(v);
        await p.click('button');
        assert.equal(await text('#state'),'Ready');
        assert.match(await text('#error'),/whole number/);
      }
      await enter('999');
      assert.equal(await text('#clock'),'999:00');
      await p.setViewport({width:320,height:570});
      assert(await p.evaluate(()=>document.documentElement.scrollWidth<=320));
      console.log('PASS  First load, invalid values, upper bound and narrow layout');
    }
    await enter('1');
    await p.focus('input');
    await p.keyboard.press('Tab');
    assert(await p.evaluate(()=>document.activeElement.tagName==='BUTTON'));
    await p.keyboard.press('Space');
    assert.equal(await text('#state'),'Running');
    await p.keyboard.press('Space');
    assert.equal(await text('#state'),'Paused');
    await enter('2');
    assert.equal(await text('#clock'),'02:00');
    await p.click('button');
    // Advance only wall time for fast UI checks. Real audio uses background.cjs.
    await p.evaluate(()=>{const start=Date.now(); Date.now=()=>start+121000;});
    await p.waitForSelector('main[data-phase=done]',{timeout:3500});
    assert.equal(await text('#clock'),'02:00');
    assert.match(await text('#notice'),/Sound/);
    assert.equal(await text('button'),'Start again');
    console.log('PASS  Start, pause, edit, finish, reset. Profile sound/notifications:',policy||'default',permission);
    if(!policy) {
      // Model a browser refusing the audio API, then allowing it on a retry.
      await p.reload();
      await p.evaluate(()=>{
        window.savedAudio=window.AudioContext;
        window.AudioContext=class { constructor(){throw new Error('unavailable')} };
      });
      await p.click('button');
      assert.match(await text('#warning'),/allow Sound/);
      assert.equal(await text('#state'),'Running');
      await p.click('button');
      await p.evaluate(()=>{window.AudioContext=window.savedAudio;});
      await p.click('button');
      await p.waitForFunction(()=>context.state==='running');
      assert.equal(await text('#warning'),'');
      console.log('PASS  Simulated audio failure, visual fallback and recovery');
    }
    assert.deepEqual(errors,[]);
  } finally {
    await browser.close();
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5,retryDelay:300});
  }
}
(async()=>{for(const mode of [0,2,1])await check(mode)})().catch(e=>{console.error(e);process.exitCode=1});
