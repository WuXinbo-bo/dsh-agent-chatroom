import { SessionController as Upstream } from '@deepseek-ai/dsh-api-session-controller';
import { presenceProjection, presentSession } from './presence.js';
export * from '@deepseek-ai/dsh-api-session-controller';

/** Native public service extension. The upstream controller still owns all execution and transport. */
export class SessionController extends Upstream {
  constructor(ctx,config) {
    super(ctx,config);
    ctx.sessionProjections.register(presenceProjection);
    const pending=new Set();let scheduled=false;
    ctx.sessionProjections.onChanged((session,key)=>{
      if(key!=='sessionListPresence')return;
      pending.add(session.id);
      if(scheduled)return;scheduled=true;
      queueMicrotask(()=>{
        scheduled=false;const ids=new Set(pending);pending.clear();
        void this.list({},new AbortController().signal).then(({items})=>{
          for(const item of items)if(ids.has(item.sessionId))ctx.emit('api-session/added',item);
        }).catch(error=>ctx.logger.warn('session presence publication failed: %s',String(error)));
      });
    });
  }
  async list(_request,signal) {
    const value=await super.list(_request,signal);
    return {...value,items:value.items.map(presentSession).sort((a,b)=>b.updatedAt-a.updatedAt)};
  }
}
export default SessionController;
