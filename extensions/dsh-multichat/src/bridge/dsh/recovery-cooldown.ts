import {setTimeout as delay} from 'node:timers/promises';
import type {Repository} from '../../host/repository.js';
import type {RecoveryFailure} from '../../shared/recovery.js';
import {recoveryDelay} from './recovery-policy.js';

/** Shared only by an unhealthy route/model. Healthy calls remain concurrent.
 * A half-open probe is an actual pending call, never an extra model test. */
export class RecoveryCooldown {
  private readonly probes=new Map<string,{done:Promise<void>;release:()=>void}>();
  constructor(private readonly repo:Pick<Repository,'operation'|'saveOperation'>,private readonly now=Date.now){}
  fail(domain:string,failure:RecoveryFailure) {
    if(!failure.retryable)return;
    const key=`recovery:cooldown:${domain}`,old=this.repo.operation<{until:number;failures?:number}>(key),failures=(old?.failures || 0)+1;
    this.repo.saveOperation(key,{until:Math.max(old?.until || 0,this.now()+recoveryDelay(failures,failure)),failures});
  }
  async acquire(domain:string,signal:AbortSignal):Promise<(success:boolean)=>void> {
    for(;;){
      signal.throwIfAborted();
      const state=this.repo.operation<{until:number;failures?:number}>(`recovery:cooldown:${domain}`);
      if(!state?.until)return ()=>{};
      if(state.until>this.now()){await delay(state.until-this.now(),undefined,{signal});continue;}
      const active=this.probes.get(domain);
      if(active){
        // An event-driven wait with removable abort listener, rather than polling.
        await new Promise<void>((resolve,reject)=>{
          const abort=()=>{signal.removeEventListener('abort',abort);reject(signal.reason);};
          signal.addEventListener('abort',abort,{once:true});
          active.done.then(()=>{signal.removeEventListener('abort',abort);resolve();});
          if(signal.aborted)abort();
        });continue;
      }
      let release!:()=>void;const probe={done:new Promise<void>(r=>{release=r;}),release:()=>release()};
      this.probes.set(domain,probe);let finished=false;
      return success=>{if(finished)return;finished=true;if(success)this.repo.saveOperation(`recovery:cooldown:${domain}`,{until:0,failures:0});if(this.probes.get(domain)===probe)this.probes.delete(domain);probe.release();};
    }
  }
}
