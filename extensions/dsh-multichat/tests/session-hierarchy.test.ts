import assert from 'node:assert/strict';
import test from 'node:test';
import {SessionHierarchyRegistry,projectSessionHierarchy,decorateHierarchyNode,hierarchySearchResults,type HierarchyDirectory} from '../../dsh-session-presence/src/session-hierarchy.js';

const summary=(id:string)=>({id,title:id,blank:false,updatedAt:1,retainedBy:{}});
test('room tree consumes exact member ownership while preserving ordinary sessions and native input',async()=>{
  const registry=new SessionHierarchyRegistry(),listeners=new Set<()=>void>();
  const directory:HierarchyDirectory={groups:[{id:'room',sessionId:'host',workspaceId:'ws',title:'群',updatedAt:2,children:[{id:'logical',sessionId:'member',title:'小皮'},{id:'unstarted',title:'小白'}]}],hiddenSessionIds:['old','check']};
  const callbacks:string[]=[];
  const stop=registry.register('plugin',{getSnapshot:()=>directory,subscribe:fn=>{listeners.add(fn);return()=>{listeners.delete(fn);};},openGroup:async()=>{callbacks.push('resolve');return 'host';},afterOpenGroup:id=>callbacks.push(`view:${id}`)});
  const list={ids:['ordinary','host','member','old','check'],byId:Object.fromEntries(['ordinary','host','member','old','check'].map(id=>[id,summary(id)]))};
  const workspaces=[{workspaceId:'ws',title:'项目',path:'/project',sessionIds:[...list.ids]}];
  const projected=projectSessionHierarchy(list,workspaces,registry.getSnapshot());
  assert.equal(projected.list.byId.ordinary,list.byId.ordinary);
  assert.equal(projected.list.byId.member.hierarchyHidden,true);assert.equal(projected.list.byId.old.hierarchyHidden,true);assert.equal(projected.list.byId.check.hierarchyHidden,true);
  assert.equal(projected.list.byId.host.hierarchyGroup?.title,'群');assert.equal(list.byId.member.title,'member');assert.equal('hierarchyHidden' in list.byId.member,false);
  assert.equal(projected.list.byId.member.title,'member','native titles, including manual renames, stay authoritative');
  assert.equal(registry.getSnapshot().expansion['plugin:room'],undefined);
  registry.setExpanded('plugin:room',false);for(const fn of listeners)fn();assert.equal(registry.getSnapshot().expansion['plugin:room'],false);
  assert.equal(registry.rowId('member'),'host');
  const opened:string[]=[];await registry.open('host',id=>{opened.push(id);callbacks.push(`open:${id}`);});await registry.open('ordinary',id=>opened.push(id));assert.deepEqual(opened,['host','ordinary']);
  assert.deepEqual(callbacks,['resolve','open:host','view:host']);
  const search=projectSessionHierarchy(list,workspaces,registry.getSnapshot(),true);assert.equal(search.list.byId.member.hierarchyHidden,undefined);
  assert.equal(hierarchySearchResults({items:[{id:'member',title:'小皮',workspace:'项目'}]},registry).items[0].workspace,'项目 / 群');
  stop();assert.equal(list,projectSessionHierarchy(list,workspaces,registry.getSnapshot()).list);assert.equal(listeners.size,0);
});
test('rooms without native entrance use a view-only node; generations do not create duplicate children',()=>{
  const registry=new SessionHierarchyRegistry();registry.register('plugin',{getSnapshot:()=>({groups:[{id:'room',title:'新群',workspaceId:'ws',updatedAt:1,children:[{id:'m',sessionId:'native',title:'成员'}]}],hiddenSessionIds:['old']}),subscribe:()=>()=>{},openGroup:async()=> 'created-host'});
  const list={ids:['native','old'],byId:{native:summary('native'),old:summary('old')}};
  const ws=[{workspaceId:'ws',path:'/project',title:'项目',sessionIds:['native','old']}];
  const projected=projectSessionHierarchy(list,ws,registry.getSnapshot());
  assert.equal(projected.list.ids.length,3);assert.deepEqual(list.ids,['native','old']);assert.equal(projected.workspaces[0].sessionIds.length,3);
  const parent=projected.list.byId['hierarchy:plugin:room'];assert.equal(parent.blank,false);
  const node=decorateHierarchyNode(parent,projected.list,{},new Set(),new Set(['old']),(s)=>({id:s.id,title:s.title||''}));
  assert.deepEqual(node.hierarchyChildren?.map(n=>n.id),['native']);
  assert.equal(node.hierarchyChildren?.[0].title,'native');
});
