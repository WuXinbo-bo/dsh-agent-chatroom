import {useEffect,useMemo,useRef,useState,useSyncExternalStore,createElement as h,type ComponentType} from 'react';

export type HierarchyChild={id:string;title:string;sessionId?:string};
export type HierarchyGroup={id:string;title:string;sessionId?:string;workspaceId?:string;updatedAt:number;children:readonly HierarchyChild[]};
export type HierarchyDirectory={groups:readonly HierarchyGroup[];hiddenSessionIds:readonly string[]};
export type HierarchySource={getSnapshot:()=>HierarchyDirectory;subscribe:(fn:()=>void)=>()=>void;openGroup:(id:string)=>Promise<string>;afterOpenGroup?:(sessionId:string)=>void};
type Group=HierarchyGroup&{key:string;rowId:string;source:HierarchySource};
type Snapshot={groups:readonly Group[];hiddenSessionIds:ReadonlySet<string>;expansion:Readonly<Record<string,boolean>>};
type Summary={id:string;title?:string;blank:boolean;updatedAt:number;running?:boolean;cwd?:string;retainedBy:Record<string,number>;hierarchyHidden?:boolean;hierarchyGroup?:Group;[key:string]:unknown};
export type HierarchyList={ids:readonly string[];byId:Record<string,Summary>;projectionsBySession?:Record<string,unknown>;[key:string]:unknown};
type Workspace={workspaceId:string;title:string;path:string;sessionIds:readonly string[]};
const STORAGE='dsh.session-hierarchy.expansion.v1';

/** Public, optional UI contract. Removing a source restores the original native list. */
export class SessionHierarchyRegistry {
  private readonly sources=new Map<string,{source:HierarchySource;stop:()=>void}>();
  private readonly listeners=new Set<()=>void>();
  private snapshot:Snapshot={groups:[],hiddenSessionIds:new Set(),expansion:{}};
  constructor(){try{const value=JSON.parse(localStorage.getItem(STORAGE)||'{}');if(value&&typeof value==='object'&&!Array.isArray(value))this.snapshot={...this.snapshot,expansion:Object.fromEntries(Object.entries(value).filter(([,v])=>typeof v==='boolean')) as Record<string,boolean>};}catch{/* Storage can be unavailable. */}}
  getSnapshot=()=>this.snapshot;
  subscribe=(fn:()=>void)=>{this.listeners.add(fn);return()=>{this.listeners.delete(fn);};};
  private publish(){
    const groups:Group[]=[],hidden=new Set<string>(),claimed=new Set<string>();
    for(const [owner,{source}] of this.sources) {
      const directory=source.getSnapshot();
      for(const id of directory.hiddenSessionIds)hidden.add(id);
      for(const group of directory.groups) {
        const rowId=group.sessionId||`hierarchy:${owner}:${group.id}`;
        if(claimed.has(rowId))continue;claimed.add(rowId);
        groups.push({...group,key:`${owner}:${group.id}`,rowId,source});
      }
    }
    this.snapshot={...this.snapshot,groups,hiddenSessionIds:hidden};for(const fn of this.listeners)fn();
  }
  register(owner:string,source:HierarchySource){
    if(this.sources.has(owner))throw Error(`Session hierarchy source already registered: ${owner}`);
    const entry={source,stop:source.subscribe(()=>this.publish())};this.sources.set(owner,entry);this.publish();
    return()=>{if(this.sources.get(owner)!==entry)return;entry.stop();this.sources.delete(owner);this.publish();};
  }
  setExpanded(key:string,expanded:boolean){
    if(this.snapshot.expansion[key]===expanded)return;
    const expansion={...this.snapshot.expansion,[key]:expanded};this.snapshot={...this.snapshot,expansion};
    try{localStorage.setItem(STORAGE,JSON.stringify(expansion));}catch{/* In-memory expansion still works. */}
    for(const fn of this.listeners)fn();
  }
  rowId(id:string|undefined):string|undefined {
    if(!id)return id;
    return this.snapshot.groups.find(g=>g.children.some(c=>c.sessionId===id))?.rowId||id;
  }
  async open(id:string,open:(id:string)=>void){
    const group=this.snapshot.groups.find(g=>g.rowId===id);
    const sessionId=group?await group.source.openGroup(group.id):id;
    open(sessionId);
    group?.source.afterOpenGroup?.(sessionId);
  }
}

/** Pure projection. Stable ownership, not titles, determines membership. Native input is untouched. */
export function projectSessionHierarchy(list:HierarchyList,workspaces:readonly Workspace[],snapshot:Snapshot,search=false) {
  if(!snapshot.groups.length&&!snapshot.hiddenSessionIds.size)return {list,workspaces};
  const byId={...list.byId},ids=[...list.ids],known=new Set(ids),claimed=new Set<string>(),additions=new Map<string,string[]>();
  for(const id of snapshot.hiddenSessionIds)if(byId[id])byId[id]={...byId[id],hierarchyHidden:true};
  for(const group of snapshot.groups) {
    const children=group.children.filter(child=>!child.sessionId||child.sessionId!==group.rowId&&!claimed.has(child.sessionId));
    for(const child of children)if(child.sessionId){claimed.add(child.sessionId);const current=byId[child.sessionId];if(current)byId[child.sessionId]={...current,...(!search?{hierarchyHidden:true}:{}),title:current.title||child.title};}
    const original=byId[group.rowId];
    byId[group.rowId]={...original,id:group.rowId,title:group.title,blank:false,updatedAt:original?.updatedAt??group.updatedAt,retainedBy:original?.retainedBy||{},hierarchyGroup:{...group,children}};
    if(!known.has(group.rowId)){ids.push(group.rowId);known.add(group.rowId);}
    const owner=group.workspaceId&&workspaces.find(w=>w.workspaceId===group.workspaceId)||workspaces.find(w=>w.sessionIds.includes(group.rowId));
    if(owner&&!owner.sessionIds.includes(group.rowId)){const add=additions.get(owner.workspaceId)||[];add.push(group.rowId);additions.set(owner.workspaceId,add);}
  }
  return {list:{...list,ids,byId},workspaces:workspaces.map(w=>additions.has(w.workspaceId)?{...w,sessionIds:[...w.sessionIds,...additions.get(w.workspaceId)!]}:w)};
}

export function useHierarchyProjection(registry:SessionHierarchyRegistry,list:HierarchyList,workspaces:readonly Workspace[],search=false){
  const snapshot=useSyncExternalStore(registry.subscribe,registry.getSnapshot,registry.getSnapshot);
  const selected=Object.values(list.byId).find(s=>(s.retainedBy.mainView||0)>0)?.id;
  const owner=snapshot.groups.find(g=>g.children.some(c=>c.sessionId===selected));
  const selection=useRef('');
  useEffect(()=>{const key=`${selected||''}/${owner?.key||''}`;if(selection.current===key)return;selection.current=key;if(owner)registry.setExpanded(owner.key,true);},[registry,selected,owner?.key]);
  return useMemo(()=>projectSessionHierarchy(list,workspaces,snapshot,search),[list,workspaces,snapshot,search]);
}

type Node={id:string;title:string;archived?:boolean;hierarchyGroup?:Group;hierarchyChildren?:Node[];[key:string]:unknown};
export function decorateHierarchyNode(summary:Summary,list:HierarchyList,statuses:unknown,pinned:Set<string>,archived:Set<string>,makeNode:(s:Summary,l:HierarchyList,statuses:unknown,p:Set<string>,a:Set<string>)=>Node){
  if(!summary.hierarchyGroup)return {};
  const group=summary.hierarchyGroup;
  return {hierarchyGroup:group,hierarchyChildren:group.children.flatMap(child=>{
    const value=child.sessionId&&list.byId[child.sessionId];
    if(!value||archived.has(value.id)||value.hierarchyGroup)return [];
    return [makeNode(value,list,statuses,pinned,archived)];
  })};
}

export function HierarchyRow({registry,Row,...props}:{registry:SessionHierarchyRegistry;Row:ComponentType<any>;node:Node;currentId?:string;onOpen:(id:string)=>void;onReveal?:()=>void;[key:string]:unknown}){
  const snapshot=useSyncExternalStore(registry.subscribe,registry.getSnapshot,registry.getSnapshot);
  const group=props.node.hierarchyGroup;
  const expanded=Boolean(group&&snapshot.expansion[group.key]);
  const [error,setError]=useState('');
  const ref=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(group&&props.onReveal){ref.current?.scrollIntoView({block:'nearest'});props.onReveal();}},[group?.key,props.onReveal]);
  const toggle=()=>{if(group)registry.setExpanded(group.key,!expanded);};
  const onKeyDown=(e:React.KeyboardEvent)=>{
    if(!group||e.target instanceof HTMLElement&&e.target.closest('[data-hierarchy-child]'))return;
    if(e.key==='ArrowRight'){e.preventDefault();registry.setExpanded(group.key,true);}
    if(e.key==='ArrowLeft'){e.preventDefault();registry.setExpanded(group.key,false);ref.current?.querySelector<HTMLButtonElement>('[data-hierarchy-toggle]')?.focus();}
  };
  if(!group)return h(Row,props);
  const open=()=>{setError('');Promise.resolve(props.onOpen(group.rowId)).catch(e=>setError(String(e)));};
  const busy=props.node.hierarchyChildren?.some(child=>child.running||child.pendingInteraction);
  const parent=h(Row,{...props,node:{...props.node,running:props.node.running||busy},onOpen:open,onReveal:undefined,...(!group.sessionId?{drag:undefined,onRenameRequest:()=>{},renderSlot:()=>null}:{})});
  return h('div',{className:'dsh-session-group',ref,onKeyDown,'data-session-group':group.id},
    parent,
    h('button',{type:'button',className:'dsh-session-group-members','data-hierarchy-toggle':'','aria-label':`${expanded?'收起':'展开'} ${group.title} 的成员`,'aria-expanded':expanded,onClick:toggle},`${group.children.length} 位成员`),
    error&&h('span',{role:'alert',className:'dsh-session-group-error'},error),
    expanded&&h('div',{role:'group','aria-label':`${group.title} 的成员`,className:'dsh-session-group-children'},
      ...(props.node.hierarchyChildren||[]).map(child=>h('div',{key:child.id,className:'dsh-session-member-row','data-hierarchy-child':''},h(Row,{...props,node:child,onReveal:undefined}))),
      ...group.children.filter(c=>!c.sessionId).map(child=>h('span',{key:child.id,className:'dsh-session-member-note dsh-session-group-pending','data-hierarchy-child':'',title:'成员尚未开始会话'},child.title))),
  );
}

export function hierarchySearchResults(results:{items:{id:string;title:string;workspace?:string}[];[key:string]:unknown},registry:SessionHierarchyRegistry){
  const groups=registry.getSnapshot().groups;
  return {...results,items:results.items.map(item=>{const group=groups.find(g=>g.children.some(c=>c.sessionId===item.id));return group?{...item,workspace:[item.workspace,group.title].filter(Boolean).join(' / ')}:item;})};
}
