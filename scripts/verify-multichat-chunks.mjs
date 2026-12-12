import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createRequire} from 'node:module';
const root=path.resolve('extensions/dsh-multichat'),dist=path.join(root,'dist'),nativeRequire=createRequire(path.join(root,'package.json'));
const registrations=new Map(),modules=new Map(),styles=[];
const document={baseURI:'http://dsh.invalid/prefix/',createElement:()=>({remove(){}}),head:{append(node){styles.push(node);queueMicrotask(()=>node.onload?.());}},addEventListener(){},removeEventListener(){},hidden:false};
const context=vm.createContext({console,document,URL,Map,Set,Promise,queueMicrotask,setTimeout,clearTimeout,AbortController,EventTarget,CustomEvent,TextDecoder,TextEncoder,window:{__ModuleLoader__:{load(record){registrations.set(record.chunk || 'entry',record);}}}});
function load(file){vm.runInContext(fs.readFileSync(path.join(dist,file),'utf8'),context,{filename:file});}
function requireNative(specifier){if(specifier==='dsh-multichat')return materialize('entry');return nativeRequire(specifier);}
requireNative.async=async specifier=>{const file=specifier.replace(/^\.\//,'');if(!registrations.has(file))load(file);return materialize(file);};
function materialize(id){if(!modules.has(id))modules.set(id,registrations.get(id).factory(requireNative));return modules.get(id);}
load('client.js');const entry=materialize('entry');
assert.equal(typeof entry.apply,'function');assert.equal(typeof entry.sharedRealtime.subscribe,'function');
assert.equal(registrations.size,1,'entry must not download the group/markdown/diagram');
const report=JSON.parse(fs.readFileSync(path.join(dist,'build-report.json')));
for(const [name,exported] of [['rooms','RoomsPage'],['create','RoomCreateDialog'],['directory','RoomDirectory'],['group','GroupView'],['markdown','default']]){
  const loaded=await requireNative.async('./'+report[name].file);await loaded.__cssReady;
  assert.ok(typeof loaded[exported]==='function' || loaded[exported]?.$$typeof===Symbol.for('react.memo'),`${name} registers usable exports with the shared native require`);
}
assert.equal(registrations.has(report.mermaid.file),false,'diagram stays deferred until a diagram is rendered');
assert.equal(styles.length,5);assert.ok(styles.every(node=>node.href.startsWith('http://dsh.invalid/prefix/api/multichat/assets/')));
console.log('Verified lightweight entry, shared native dependencies, five lazy CJS chunks and base-path-aware CSS.');
