/** Coordinate only acquisition/publication and cold writes. A running Agent
 * keeps its native ownership; no lock is held over model calls or nativeReady.
 * The persistence service is shared by plugin scopes during hot replacement. */
const gates = new WeakMap<object, Map<string, Promise<unknown>>>();
const owners = new WeakMap<object, Map<string, {purpose:string; since:number}>>();

export async function withSessionAccess<T>(persistence:object, id:string, purpose:string, action:()=>Promise<T>):Promise<T> {
  let queue=gates.get(persistence);if(!queue){queue=new Map();gates.set(persistence,queue);}
  let active=owners.get(persistence);if(!active){active=new Map();owners.set(persistence,active);}
  const previous=queue.get(id);
  const work=(async()=>{
    await previous?.catch(()=>undefined);
    active.set(id,{purpose,since:Date.now()});
    try{return await action();}finally{active.delete(id);}
  })();
  queue.set(id,work);
  try{return await work;}finally{if(queue.get(id)===work)queue.delete(id);}
}

export function sessionAccessOwner(persistence:object,id:string) {
  const owner=owners.get(persistence)?.get(id);return owner?{...owner}:undefined;
}
