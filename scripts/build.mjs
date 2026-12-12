import { build } from 'esbuild';
import postcss from 'postcss';
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {scopedCss} from './scoped-css.mjs';

const root=path.resolve('extensions/dsh-multichat'),out=path.join(root,'dist');
await fs.rm(out,{recursive:true,force:true});await fs.mkdir(path.join(out,'assets'),{recursive:true});
const shared={bundle:true,logLevel:'info',target:'es2023',legalComments:'linked'};
await build({...shared,entryPoints:[path.join(root,'src/index.ts')],outfile:path.join(out,'index.js'),platform:'node',format:'esm',packages:'external',external:['@deepseek-ai/*']});
const vendor=path.join(root,'vendor/metacode/src');
for(const file of ['markdown/markdown.worker.ts','markdown/math.worker.ts'])await build({...shared,entryPoints:[path.join(vendor,file)],outfile:path.join(out,'assets',path.basename(file).replace('.ts','.js')),platform:'browser',format:'esm',minify:true});
const digest=value=>createHash('sha256').update(value).digest('hex').slice(0,16);
const chunks={},report={};
const platformBridge=(name)=>({name:'dsh-platform-bridge',setup(plugin){
  if(name!=='entry') {
    const bridges=new Map([
      [path.join(vendor,'realtimeCoordinator.ts'),"export const realtimeCoordinator=require('dsh-multichat').sharedRealtime;"],
      [path.join(root,'src/client/transport.ts'),"export const {request,apiUrl}=require('dsh-multichat').sharedTransport;"],
      [path.join(root,'src/client/mode-switch.tsx'),"export const {GROUP_VIEW,activateGroupTarget,preferGroupView,selectGroupTab,GroupLoading}=require('dsh-multichat').sharedMode;"],
      [path.join(root,'src/client/room-access.ts'),"export const {roomForSession,DEFAULT_MEMBERS,rememberRoom,cachedOwnership,ownershipForSession,useSessionOwnership}=require('dsh-multichat').sharedRoomAccess;"],
    ]);
    plugin.onLoad({filter:/\.[jt]sx?$/},async args=>{
      const bridge=bridges.get(args.path);
      if(bridge)return {contents:bridge,loader:'js'};
    });
  }
  plugin.onLoad({filter:/\.webp$/},async args=>{
    const bytes=await fs.readFile(args.path),file=`${path.basename(args.path,'.webp')}-${digest(bytes)}.webp`;
    await fs.writeFile(path.join(out,'assets',file),bytes);
    return {contents:`export default new URL('api/multichat/assets/${file}',document.baseURI).href;`,loader:'js'};
  });
  // Only activity rules from the upstream app shell belong in the plugin.
  plugin.onLoad({filter:/vendor\/metacode\/src\/(?:styles|design\/conversation)\.css$/},async args=>{
    const tree=postcss.parse(await fs.readFile(args.path,'utf8'));
    tree.walkRules(rule=>{
      if(rule.parent?.type==='atrule' && /keyframes$/.test(rule.parent.name))return;
      const selectors=rule.selectors.filter(selector=>/\.(?:activity-|agent-|assistant-reply|assistant-response|tool-|command-|file-change|diff-|code-block|markdown-body|message-body|spin\b)/.test(selector));
      if(selectors.length)rule.selectors=selectors;else rule.remove();
    });
    return {contents:tree.toString(),loader:'css'};
  });
  plugin.onLoad({filter:/\.[jt]sx?$/},async args=>{
    if(!args.path.startsWith(root+path.sep))return;
    let text=await fs.readFile(args.path,'utf8');
    if(args.path.startsWith(vendor+path.sep)){
      text=text.replaceAll('metacode:','dsh-multichat:').replaceAll('modelx.lastEventId','dsh-multichat.lastEventId');
      text=text.replace('new EventSource(`/api/events?after=${after}`)','new EventSource(new URL(`api/multichat/events?after=${after}`, document.baseURI))');
      text=text.replaceAll('document.body)',"(document.getElementById('dsh-multichat-portals') || document.body))");
      text=text.replace(/new URL\(["']\.\/(math|markdown)\.worker\.ts["'],\s*import\.meta\.url\)/g,(_,worker)=>`new URL('api/multichat/assets/${worker}.worker.js',document.baseURI)`);
    }
    const lazy={'./group-view.js':'group','./room-create-dialog.js':'create','./rooms-page.js':'rooms','./room-directory.js':'directory','./MarkdownBody':'markdown','mermaid':'mermaid'};
    text=text.replace(/import\(["']([^"']+)["']\)/g,(original,specifier)=>{
      const target=lazy[specifier];
      return target&&chunks[target]?`require.async('./${chunks[target]}').then(async value=>{await value.__cssReady;return value;})`:original;
    });
    return {contents:text,loader:args.path.endsWith('.tsx')?'tsx':'ts'};
  });
}});

// The host supplies a versioned CJS chunk loader. Separate bundles retain that
// protocol and shared React; dynamic imports are genuine network boundaries.
for(const [name,entry] of [['mermaid',null],['markdown','components/MarkdownBody.tsx'],['group','group-view.tsx'],['directory','room-directory.tsx'],['create','room-create-dialog.tsx'],['rooms','rooms-page.tsx'],['entry','index.tsx']]){
  const result=await build({...shared,
    ...(name==='mermaid'?{stdin:{contents:"export {default} from 'mermaid';",resolveDir:root,sourcefile:'multichat-mermaid.ts'}}:{entryPoints:[path.join(name==='markdown'?vendor:path.join(root,'src/client'),entry)]}),
    outfile:path.join(out,`build-${name}.js`),write:false,metafile:true,platform:'browser',format:'cjs',jsx:'automatic',
    external:['dsh-multichat','react','react/jsx-runtime','react/jsx-dev-runtime','react-dom','react-dom/client','@deepseek-ai/*'],
    loader:{'.svg':'dataurl','.woff':'file','.woff2':'file','.ttf':'file'},assetNames:'assets/[name]-[hash]',plugins:[platformBridge(name)],minify:true});
  let css='',bundle='';
  for(const file of result.outputFiles){
    if(file.path.endsWith('.css'))css=scopedCss(file.text);
    else if(file.path===path.join(out,`build-${name}.js`))bundle=file.text;
    else await fs.writeFile(file.path,file.contents);
  }
  let cssFile;
  if(css && name!=='entry'){
    cssFile=`${name}-${digest(css)}.css`;await fs.writeFile(path.join(out,'assets',cssFile),css);
  }
  const filename=name==='entry'?'client.js':`client.${name}-${digest(bundle+(cssFile||''))}.js`;
  chunks[name]=filename;
  const prelude=name==='entry'?`var __MULTICHAT_CSS__=${JSON.stringify(css)};`:'';
  // Lazy CSS completes before React receives the module. A failed fetch remains
  // an actionable load error; no unstyled chat or permanently poisoned promise.
  const loadCss=cssFile?`var pending=new Promise((resolve,reject)=>{var link=document.createElement('link');link.rel='stylesheet';link.href=new URL('api/multichat/assets/${cssFile}',document.baseURI).href;link.onload=resolve;link.onerror=()=>{link.remove();reject(new Error('群聊样式加载失败，请刷新重试'));};document.head.append(link);});`:'';
  // Styles are created inside the factory so the native loader owns and removes
  // them on plugin upgrades. React.lazy waits for both script and stylesheet.
  const content=`window.__ModuleLoader__.load({id:'dsh-multichat',${name==='entry'?'':`chunk:${JSON.stringify(filename)},`}factory:(require)=>{var module={exports:{}};var exports=module.exports;${prelude}${loadCss}\n${bundle}\n${cssFile?"Object.defineProperty(module.exports,'__cssReady',{value:pending});":''}return module.exports;}});\n`;
  await fs.writeFile(path.join(out,filename),content);
  report[name]={file:filename,bytes:Buffer.byteLength(content),cssBytes:Buffer.byteLength(css)};
}
await fs.writeFile(path.join(out,'build-report.json'),JSON.stringify(report,null,2)+'\n');
console.log('Built native lazy chunks, scoped CSS, external avatars/fonts and authenticated workers.');
console.table(report);
