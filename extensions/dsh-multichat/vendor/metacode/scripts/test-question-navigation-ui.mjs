import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { questionIndex, readingPage, messagePosition } from '../server/conversationNavigation.ts';
import { questionFixtureRows, questionFixtureMessages } from './fixtures/question-navigation-data.ts';
const require=createRequire(import.meta.url),{chromium}=require(process.env.METACODE_PLAYWRIGHT_MODULE||'playwright');
const base=process.env.METACODE_VISUAL_BASE_URL||'http://127.0.0.1:4339';
const browser=await chromium.launch({headless:true,executablePath:process.env.METACODE_BROWSER_EXECUTABLE||chromium.executablePath()});
const page=await browser.newPage({viewport:{width:1200,height:850},reducedMotion:'reduce'}),errors=[],requests=[];
let delay=0,failures=0;page.on('pageerror',e=>errors.push(e.message));
await page.route('**/__question_fixture/**',async route=>{
 const url=new URL(route.request().url()),id=url.pathname.split('/').at(-1),input=Object.fromEntries(url.searchParams),state=await page.evaluate(()=>({...window.__navigation.state}));
 const rows=input.mode==='single'?questionFixtureMessages(id,state.epoch,state.total).map((item,i)=>({id:item.id,position:messagePosition(i),item})):questionFixtureRows(id,state.epoch,state.total).map(item=>({id:item.id,position:`${item.createdAt}|${item.id}`,item}));
 requests.push({id,...input});
 try{
  const value=input.window?readingPage(rows,input,state.epoch):questionIndex(rows.filter(r=>input.mode==='single'?r.item.role==='user':r.item.instruction).map(r=>({id:r.id,position:r.position,text:r.item.text||r.item.instruction.text,createdAt:r.item.createdAt})),input,state.epoch);
  if(delay)await new Promise(resolve=>setTimeout(resolve,delay));
  if(input.window&&failures-->0)throw new Error('Fixture read temporarily unavailable');
  await route.fulfill({json:value});
 }catch(error){await route.fulfill({status:409,json:{error:error.message}}).catch(()=>{});}
});
const wait=ms=>page.waitForTimeout(ms),root=()=>page.locator('.task-group-stream, .chat-view .messages');
const point=()=>root().evaluate(el=>{const top=el.getBoundingClientRect().top,row=[...el.querySelectorAll('[data-history-id]')].find(r=>r.getBoundingClientRect().bottom>top+2);return row?{id:row.dataset.historyId,offset:row.getBoundingClientRect().top-top,scroll:el.scrollTop}:null;});
const offset=id=>root().evaluate((el,id)=>{const row=[...el.querySelectorAll('[data-history-id]')].find(r=>r.dataset.historyId===id);return row?row.getBoundingClientRect().top-el.getBoundingClientRect().top:null;},id);
async function open(mode){delay=0;failures=0;requests.length=0;await page.goto(`${base}/scripts/fixtures/question-navigation-ui.html?mode=${mode}`,{waitUntil:'networkidle'});await page.locator('.question-rail > span').first().waitFor();await wait(200);}
async function navigateFirst(){await page.getByLabel('按用户消息定位',{exact:true}).focus();await page.keyboard.press('Home');await page.keyboard.press('Enter');await page.locator('[data-navigation-highlight=true]').waitFor();await wait(150);}
try{
 for(const mode of ['single','group']){
  await open(mode);assert.equal(requests.filter(r=>r.window).length,0,'initial navigation only reads metadata');assert.equal(await page.locator('.question-rail > span').count(),64);
  const saved=await point(),top=saved.scroll;
  await page.getByLabel('按用户消息定位',{exact:true}).hover();await page.getByLabel('用户消息目录').waitFor();await page.keyboard.press('Home');await wait(150);assert.ok(Math.abs((await point()).scroll-top)<1,`${mode}: hover/preview must not navigate`);
  await navigateFirst();assert.equal(await offset('a-e0-0000'),12,`${mode}: unloaded first question located`);
  assert.ok(await root().locator('[data-history-id]').count()<50,`${mode}: historical window stays virtual`);
  assert.equal(await root().locator('[data-history-id="a-e0-0999"]').count(),0,`${mode}: history not joined across an unread gap`);
  const before=await point();await page.evaluate(()=>window.__navigation.append());await wait(250);assert.ok(Math.abs((await offset(before.id))-before.offset)<3,`${mode}: live output cannot steal historical position`);
  await page.getByRole('button',{name:'返回刚才位置'}).click();await wait(500);const restored=await offset(saved.id);assert.ok(restored!==null&&Math.abs(restored-saved.offset)<3,`${mode}: bookmark offset ${restored} expected ${saved.offset}`);
  await page.getByRole('button',{name:'回到最新消息',exact:true}).click();await wait(250);assert.ok(await root().evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight<4));
  await page.getByRole('button',{name:'浏览对话问题',exact:true}).click();const search=page.getByRole('textbox',{name:'搜索本对话的问题'});await search.fill('搜索唯一标记');await wait(400);const result=page.locator('.question-directory-list button');assert.equal(await result.count(),1);await result.click();await page.locator('[data-history-id="a-e0-0040"][data-navigation-highlight=true]').waitFor();await wait(150);assert.ok(Math.abs((await offset('a-e0-0040'))-12)<3,`${mode}: search location ${await offset('a-e0-0040')}`);
  // Auto-load both edges of a focused window, preserving current reader on prepend.
  const earlier=requests.filter(r=>r.before).length;delay=180;await root().evaluate(el=>{el.dispatchEvent(new WheelEvent('wheel',{deltaY:-20}));el.scrollTop=100;el.dispatchEvent(new Event('scroll'));});await wait(70);const edge=await point();await wait(500);delay=0;assert.ok(requests.filter(r=>r.before).length>earlier);assert.ok(Math.abs((await offset(edge.id))-edge.offset)<3,`${mode}: focused prepend preserves anchor ${JSON.stringify(edge)} -> ${await offset(edge.id)}; now ${JSON.stringify(await point())}`);
  const later=requests.filter(r=>r.after).length;
  for(let attempt=0;attempt<4&&requests.filter(r=>r.after).length===later;attempt++){await root().evaluate(el=>{el.dispatchEvent(new WheelEvent('wheel',{deltaY:20}));el.scrollTop=el.scrollHeight-el.clientHeight-20;el.dispatchEvent(new Event('scroll'));});await wait(180);}
  assert.ok(requests.filter(r=>r.after).length>later,`${mode}: forward history auto-loads once measured rows reach the edge`);
  // Preferences are local, bounded, and persist on reload; controls are keyboard reachable.
  await page.getByRole('button',{name:'浏览对话问题',exact:true}).click();await page.locator('.reading-preferences summary').click();await page.getByRole('button',{name:'增大正文字号'}).click();await page.getByRole('button',{name:'窄',exact:true}).click();assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).getPropertyValue('--reading-font')),'15px');await page.reload({waitUntil:'networkidle'});assert.equal(await page.evaluate(()=>document.documentElement.dataset.readingWidth),'narrow');
  await page.getByRole('button',{name:'浏览对话问题',exact:true}).click();await page.locator('.reading-preferences summary').click();await page.getByRole('button',{name:'恢复默认'}).click();await page.keyboard.press('Escape');assert.equal(await page.getByLabel('用户消息目录').count(),0);
  // Drag previews never read message bodies; release commits once.
  const rail=page.getByLabel('按用户消息定位',{exact:true}),bounds=await rail.boundingBox(),windowCount=requests.filter(r=>r.window).length;
  await page.mouse.move(bounds.x+12,bounds.y+20);await page.mouse.down();await page.mouse.move(bounds.x+12,bounds.y+Math.round(bounds.height*.28),{steps:5});await wait(100);assert.equal(requests.filter(r=>r.window).length,windowCount);await page.mouse.up();await page.locator('[data-navigation-highlight=true]').waitFor();await wait(100);assert.ok(requests.filter(r=>r.window).length>windowCount);
  if(mode==='group'){await page.evaluate(()=>window.__navigation.send());await wait(400);assert.ok(await root().evaluate(el=>el.scrollHeight-el.scrollTop-el.clientHeight<4),'local send exits history and follows the new tail');}else{await page.getByRole('button',{name:'回到最新消息',exact:true}).click();}
  // Failed read doesn't execute anything, keeps original content, can be explicitly retried.
  failures=1;await page.getByLabel('按用户消息定位',{exact:true}).focus();await page.keyboard.press('Home');await page.keyboard.press('Enter');await page.getByText('Fixture read temporarily unavailable').waitFor();assert.equal(await root().locator('[data-history-id="a-e0-0000"]').count(),0);await navigateFirst();
  // A pending source/epoch read cannot reopen or scroll a newly selected conversation.
  await page.getByRole('button',{name:'回到最新消息',exact:true}).click();delay=800;await page.getByLabel('按用户消息定位',{exact:true}).focus();await page.keyboard.press('Home');await page.keyboard.press('Enter');await wait(100);await page.evaluate(()=>window.__navigation.select('b'));await wait(1100);assert.ok((await point()).id.startsWith('b-e0-'));assert.equal(await root().locator('[data-history-id^="a-"]').count(),0);
  delay=0;await page.locator('.question-rail > span').first().waitFor();delay=800;await page.getByLabel('按用户消息定位',{exact:true}).focus();await page.keyboard.press('Home');await page.keyboard.press('Enter');await wait(100);await page.evaluate(()=>window.__navigation.rewrite());await wait(1100);assert.ok((await point()).id.startsWith('b-e1-'));assert.equal(await root().locator('[data-history-id^="b-e0-"]').count(),0);
  console.log(`${mode}: metadata-only preview, unloaded/virtual navigation, exact bookmark, latest, search, bidirectional anchored pages, preferences, read failure/source/epoch boundaries passed`);
 }
 await open('group');await page.setViewportSize({width:390,height:850});await page.getByRole('button',{name:'浏览对话问题',exact:true}).click();const bounds=await page.getByLabel('用户消息目录').boundingBox();assert.ok(bounds.x>=0&&bounds.x+bounds.width<=390);await page.keyboard.press('Escape');
 assert.deepEqual(errors,[]);
 if(process.env.METACODE_NAVIGATION_SCREENSHOT)await page.screenshot({path:process.env.METACODE_NAVIGATION_SCREENSHOT});
 console.log('Question navigation UI passed with real shared components and read-only route fixtures; no external model calls.');
}finally{await browser.close();}
