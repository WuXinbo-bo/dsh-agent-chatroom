import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
const extension=path.resolve('extensions/dsh-session-presence');
const upstream=path.resolve('app/node_modules/@deepseek-ai/dsh-client-ui-workspace');
const pin=JSON.parse(await fs.readFile(path.join(extension,'upstream-workspace.json'),'utf8'));
const pkg=JSON.parse(await fs.readFile(path.join(upstream,'package.json'),'utf8'));
if(pkg.version!==pin.version)throw Error('Review workspace hierarchy against the new DSH version before building');
for(const [file,hash] of Object.entries(pin.files))if(createHash('sha256').update(await fs.readFile(path.join(upstream,file))).digest('hex')!==hash)throw Error(`DSH workspace source differs: ${file}`);
const out=path.join(extension,'dist/workspace');
await fs.mkdir(out,{recursive:true});
await fs.cp(path.join(upstream,'lib'),path.join(out,'lib'),{recursive:true});
await fs.cp(path.join(upstream,'locale'),path.join(out,'locale'),{recursive:true});
await fs.copyFile(path.join(extension,'LICENSE'),path.join(out,'LICENSE'));
await fs.writeFile(path.join(out,'package.json'),JSON.stringify(pkg,null,2)+'\n');
const helper=await build({entryPoints:[path.join(extension,'src/session-hierarchy.tsx')],bundle:true,write:false,platform:'browser',format:'cjs',target:'es2023',external:['react','react/jsx-runtime'],jsx:'automatic',minify:true});
let source=await fs.readFile(path.join(upstream,'lib/client.js'),'utf8');
function replace(needle,value,count=1){const occurrences=source.split(needle).length-1;if(occurrences!==count)throw Error(`Workspace adaptation needs review (${occurrences}/${count}): ${needle.slice(0,90)}`);source=source.split(needle).join(value);}
const css=await fs.readFile(path.join(extension,'src/session-hierarchy.css'),'utf8');
replace('let react = require("react");',`let react = require("react");\nconst hierarchyAdapter=(()=>{var module={exports:{}};var exports=module.exports;${helper.outputFiles[0].text}\nreturn module.exports;})();\nconst sessionHierarchy=new hierarchyAdapter.SessionHierarchyRegistry();\nconst hierarchyStyle=document.createElement('style');hierarchyStyle.dataset.plugin='@deepseek-ai/dsh-client-ui-workspace';hierarchyStyle.textContent=${JSON.stringify(css)};document.head.append(hierarchyStyle);`);
replace('var UiWorkspaceService = class extends _deepseek_ai_cordis.Service {', 'var UiWorkspaceService = class extends _deepseek_ai_cordis.Service {\n\t\t\tsessionHierarchy = sessionHierarchy;');
replace('if (session.origin === "subagent") return false;', 'if (session.hierarchyHidden || session.origin === "subagent") return false;');
replace('id: s.id,\n\t\t\t\ttitle: sessionTitle(s),','...hierarchyAdapter.decorateHierarchyNode(s,list,statuses,pinned,archived,sessionNode),\n\t\t\t\tid: s.id,\n\t\t\t\ttitle: sessionTitle(s),');
replace('function SessionNodeItem({', 'function HierarchySessionNodeItem(props){return react_jsx_runtime.jsx(hierarchyAdapter.HierarchyRow,{...props,registry:sessionHierarchy,Row:SessionNodeItem});}\n\t\tfunction SessionNodeItem({');
replace('"aria-selected": selected,\n\t\t\t\t\t"aria-description": row.archived', '"aria-selected": selected,\n\t\t\t\t\ttabIndex: 0,\n\t\t\t\t\tonKeyDown: e=>{if(e.target===e.currentTarget&&(e.key==="Enter"||e.key===" ")){e.preventDefault();onOpen(node.id);}},\n\t\t\t\t\t"aria-description": row.archived');
replace('react_jsx_runtime.jsx)(SessionNodeItem, {','react_jsx_runtime.jsx)(HierarchySessionNodeItem, {',2);
// Keep the original browser and all its native actions. Only its read projection changes.
replace('const list = useSessions((state) => state);\n\t\t\tconst storedWorkspaces = useWorkspaces((state) => state.items);', 'const rawList = useSessions((state) => state);\n\t\t\tconst nativeWorkspaces = useWorkspaces((state) => state.items);\n\t\t\tconst {list,workspaces:storedWorkspaces}=hierarchyAdapter.useHierarchyProjection(sessionHierarchy,rawList,nativeWorkspaces);');
replace('requiredWatermark(group.sessions, current, group.key === revealGroup ? revealSessionId : void 0)', 'requiredWatermark(group.sessions, sessionHierarchy.rowId(current), group.key === revealGroup ? sessionHierarchy.rowId(revealSessionId) : void 0)');
replace('node.id === revealSessionId', 'node.id === sessionHierarchy.rowId(revealSessionId)',2);
replace('onSessionRevealed(node.id);', 'onSessionRevealed(revealSessionId);',2);
// Search keeps member matches and original native content search, adding ownership breadcrumbs.
replace('const list = useSessions((s) => s);\n\t\t\tconst statuses', 'const rawList = useSessions((s) => s);\n\t\t\tconst {list}=hierarchyAdapter.useHierarchyProjection(sessionHierarchy,rawList,workspaces,true);\n\t\t\tconst statuses');
replace('deriveSearchResults(list, workspaces, query, archivedSessionIds, archivedFilter, statuses, currentRemote, resultLimit)', 'hierarchyAdapter.hierarchySearchResults(deriveSearchResults(list, workspaces, query, archivedSessionIds, archivedFilter, statuses, currentRemote, resultLimit),sessionHierarchy)');
replace('open: openSession,', 'open: id=>sessionHierarchy.open(id,openSession).catch(error=>notify({kind:"createFailed",message:String(error)})),');
await fs.writeFile(path.join(out,'lib/client.js'),source);
console.log('Built workspace session hierarchy against pinned DSH '+pin.version);
