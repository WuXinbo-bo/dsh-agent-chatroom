/** Coalesce identical reads without letting one departing view cancel its peers. */
export class SharedReads {
  private readonly pending=new Map<string,{controller:AbortController;promise:Promise<unknown>;users:number}>();
  read<T>(key:string,load:(signal:AbortSignal)=>Promise<T>,signal?:AbortSignal):Promise<T> {
    if(signal?.aborted)return Promise.reject(signal.reason || new DOMException('Aborted','AbortError'));
    let entry=this.pending.get(key);
    if(!entry){
      const controller=new AbortController();
      entry={controller,promise:Promise.resolve().then(()=>load(controller.signal)),users:0};
      this.pending.set(key,entry);
      const active=entry;
      void entry.promise.finally(()=>{if(this.pending.get(key)===active)this.pending.delete(key);}).catch(()=>{});
    }
    const active=entry;active.users++;
    return new Promise<T>((resolve,reject)=>{
      let done=false;
      const finish=(action:()=>void)=>{if(done)return;done=true;signal?.removeEventListener('abort',abort);active.users--;action();};
      const abort=()=>finish(()=>{reject(signal?.reason || new DOMException('Aborted','AbortError'));if(!active.users){if(this.pending.get(key)===active)this.pending.delete(key);active.controller.abort();}});
      signal?.addEventListener('abort',abort,{once:true});
      active.promise.then(value=>finish(()=>resolve(value as T)),error=>finish(()=>reject(error)));
    });
  }
}

/** Small LRU for display state only. It never authorizes or dispatches work. */
export class DisplayCache<T> {
  private readonly values=new Map<string,T>();
  constructor(private readonly capacity:number){}
  get(key:string){const value=this.values.get(key);if(value!==undefined){this.values.delete(key);this.values.set(key,value);}return value;}
  set(key:string,value:T){this.values.delete(key);this.values.set(key,value);while(this.values.size>this.capacity)this.values.delete(this.values.keys().next().value!);}
  delete(key:string){this.values.delete(key);}
  clear(){this.values.clear();}
}
