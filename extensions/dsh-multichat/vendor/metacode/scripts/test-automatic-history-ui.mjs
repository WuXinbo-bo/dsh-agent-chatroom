import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.METACODE_PLAYWRIGHT_MODULE || 'playwright');
const base = process.env.METACODE_VISUAL_BASE_URL || 'http://127.0.0.1:4339';
const browser = await chromium.launch({ headless: true, executablePath: process.env.METACODE_BROWSER_EXECUTABLE || chromium.executablePath() });
const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, reducedMotion: 'reduce' });
const errors=[];page.on('pageerror',error=>errors.push(error.message));
const wait=ms=>page.waitForTimeout(ms);
const loaded=()=>page.evaluate(()=>window.__history.loaded.length);
const calls=()=>page.evaluate(()=>window.__history.state.calls.length);
let mode='group';
const root=()=>page.locator(mode==='group'?'.task-group-stream':'.messages');
async function open(next,query='') {
  mode=next;await page.goto(`${base}/scripts/fixtures/automatic-history-ui.html?mode=${mode}${query}`,{waitUntil:'networkidle'});
  await root().waitFor();await page.waitForFunction(()=>window.__history.loaded.length>0);await wait(200);
}
async function scroll(top) {
  await root().evaluate((element,top)=>{element.dispatchEvent(new WheelEvent('wheel',{deltaY:-10}));element.scrollTop=top;element.dispatchEvent(new Event('scroll'));},top);
}
async function anchor() { return root().evaluate(element=>{const viewport=element.getBoundingClientRect();const row=[...element.querySelectorAll('[data-history-id]')].find(row=>row.getBoundingClientRect().bottom>viewport.top+2);return row?{id:row.dataset.historyId,offset:row.getBoundingClientRect().top-viewport.top}:null;}); }
async function anchorOffset(id) { return root().evaluate((element,id)=>{const row=[...element.querySelectorAll('[data-history-id]')].find(row=>row.dataset.historyId===id);return row?row.getBoundingClientRect().top-element.getBoundingClientRect().top:null;},id); }
try {
  for(const kind of ['group','single']) {
    await open(kind);
    assert.equal(await calls(),0,`${kind}: opening at the latest message does not walk all history`);
    assert.equal(await page.getByText(/查看更早消息|已隐藏较早|显示更早|收起历史/).count(),0);
    for(let iteration=0;iteration<3;iteration++) {
      const before=await loaded();await scroll(220);const saved=await anchor();
      await page.waitForFunction(before=>window.__history.loaded.length>before,before);await wait(300);
      const offset=await anchorOffset(saved.id);
      assert.ok(offset!==null && Math.abs(offset-saved.offset)<3,`${kind}: prepend ${iteration}, anchor drift ${offset===null?'unmounted':offset-saved.offset}px`);
      assert.equal(await page.locator('.history-feedback').count(),0,`${kind}: quick loads are silent`);
    }
    assert.equal(await page.evaluate(()=>window.__history.state.peak),1,`${kind}: no overlapping pagination GETs`);
    assert.ok(await root().locator('[data-history-id]').count()<45,`${kind}: bounded virtual DOM`);
    assert.equal(await page.locator('.group-jump').filter({hasText:'有新回复'}).count(),0,`${kind}: loading history alone is not unread activity`);
    const saved=await anchor();
    await page.evaluate(()=>window.__history.append());await wait(300);
    assert.ok(Math.abs((await anchorOffset(saved.id))-saved.offset)<3,`${kind}: new output cannot drag a reader to the bottom`);
    const preceding=await root().evaluate(element=>{const top=element.getBoundingClientRect().top;return [...element.querySelectorAll('[data-history-id]')].filter(row=>row.getBoundingClientRect().bottom<top).at(-1)?.dataset.historyId;});
    if(preceding){await page.evaluate(id=>window.__history.expand(id),preceding);await wait(250);assert.ok(Math.abs((await anchorOffset(saved.id))-saved.offset)<3,`${kind}: late height changes wholly above the viewport keep the anchor`);}
    await page.evaluate(id=>window.__history.expand(id),saved.id);await wait(150);
    await page.evaluate(()=>window.__history.grow());await wait(200);
    assert.ok(Math.abs((await anchorOffset(saved.id))-saved.offset)<3,`${kind}: late dynamic height keeps the anchor`);
    await page.getByRole('button',{name:/回到最新消息$/}).click();await wait(200);
    assert.ok(await root().evaluate(element=>element.scrollHeight-element.scrollTop-element.clientHeight<4),`${kind}: return to latest works`);

    if(kind==='single'){
      const position=await anchor();await page.evaluate(()=>window.__history.hide(true));await wait(100);await page.evaluate(()=>window.__history.hide(false));await wait(350);
      assert.ok(Math.abs((await anchorOffset(position.id))-position.offset)<3,'single: remounting the same viewport reattaches observers and restores the anchor');
    }
    await open(kind,'&size=80');const initial=await loaded();await scroll(200);const initiallyVirtual=await anchor();await page.waitForFunction(before=>window.__history.loaded.length>before,initial);await wait(300);assert.ok(Math.abs((await anchorOffset(initiallyVirtual.id))-initiallyVirtual.offset)<3,`${kind}: initial virtual page retains its anchor`);
    await open(kind,'&delay=1000');await scroll(120);await page.getByLabel('正在读取历史消息',{exact:true}).waitFor();await scroll(900);const moved=await anchor();await page.waitForFunction(()=>window.__history.loaded.length>20);await wait(300);assert.ok(Math.abs((await anchorOffset(moved.id))-moved.offset)<3,`${kind}: scrolling while a page is in flight preserves the latest reading position`);
    await open(kind,'&failures=1');await scroll(120);await page.waitForFunction(()=>window.__history.loaded.length>20);assert.equal(await calls(),2,`${kind}: one transient read failure retries automatically`);
    await open(kind,'&failures=20');await scroll(120);await page.getByText('较早消息暂时无法读取').waitFor();assert.equal(await calls(),2);
    await wait(650);assert.equal(await calls(),2,`${kind}: persistent failure never loops`);
    await page.evaluate(()=>{window.__history.state.failures=0;});await page.getByRole('button',{name:'重试',exact:true}).click();await page.waitForFunction(()=>window.__history.loaded.length>20);
    assert.equal(await page.getByText('较早消息暂时无法读取').count(),0);

    await open(kind,'&delay=1300&ignoreAbort=1');await scroll(100);await page.waitForFunction(()=>window.__history.state.calls.length>0);
    await page.evaluate(()=>window.__history.select('b'));await wait(1700);
    assert.ok(await page.evaluate(()=>window.__history.loaded.every(id=>id.startsWith('b-'))),`${kind}: late old-source page cannot contaminate another conversation`);
    await scroll(100);await wait(150);await page.evaluate(()=>window.__history.rewrite());await wait(1700);
    assert.ok(await page.evaluate(()=>window.__history.loaded.every(id=>id.includes('-e1-'))),`${kind}: rewrite invalidates old history pages`);
    assert.equal(await page.evaluate(()=>window.__history.error),'',`${kind}: history errors stay out of the global chat banner`);
    console.log(`${kind}: auto preload, 3 anchored prepends including virtual transition, DOM bound, streaming/dynamic height, retry, source and epoch isolation passed`);
  }
  await open('group','&sparse=1');await page.waitForFunction(()=>window.__history.loaded.length>=100);await wait(200);
  assert.ok(await root().locator('[data-history-id]').count()>0,'raw/filtered pages continue until visible historical content arrives');
  assert.ok(await calls()<=8,'filtered history cannot spin through the whole archive');
  await open('group','&sparse=1&total=1000');await page.waitForFunction(()=>window.__history.state.calls.length===8);await wait(700);assert.equal(await calls(),8,'even empty filtered pages have a bounded automatic burst');
  for(const kind of ['group','single']) {
    await open(kind,'&total=40');await scroll(0);await page.waitForFunction(()=>window.__history.loaded.length===40);const count=await calls();await scroll(0);await wait(500);assert.equal(await calls(),count,`${kind}: earliest message terminates pagination`);
    await open(kind);await page.evaluate(()=>{window.__history.state.malformed=true;});await scroll(100);await page.getByText('较早消息暂时无法读取').waitFor();assert.equal(await calls(),1,`${kind}: a non-progressing cursor is not retried or looped`);
  }
  assert.deepEqual(errors,[]);
  if(process.env.METACODE_HISTORY_SCREENSHOT)await page.screenshot({path:process.env.METACODE_HISTORY_SCREENSHOT,fullPage:true});
  console.log('Automatic history UI: all real component/hook browser boundary checks passed (offline fixture, no model calls).');
} finally { await browser.close(); }
