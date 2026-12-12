import type { BlockAssembler } from '@deepseek-ai/dsh-llm';
import type { AssistantStreamFrame } from '@deepseek-ai/dsh-agent';
import type { DshEvent } from '../../shared/contracts.js';
import { record } from '../../shared/contracts.js';

/** A live view of one attempt. Durable settlements replace it; it never enters the outbox or model history. */
export class AssistantStreamProjection {
  constructor(private readonly assembler:()=>BlockAssembler) {}
  private current?: {id:string;turn:number;step:number;time:number;index:number;assembler:BlockAssembler};
  handle(frame:AssistantStreamFrame) {
    if(frame.type==='start') {
      this.current={id:frame.attemptId,turn:frame.turn,step:frame.step,time:Date.now(),index:-1,assembler:this.assembler()};
    } else if(this.current?.id===frame.attemptId) {
      if(frame.type==='end')this.current=undefined;
      else if(frame.index>this.current.index){this.current.index=frame.index;this.current.assembler.push(frame.chunk);}
    }
  }
  settle(event:DshEvent) {
    const data=record(event.data);
    if(['assistant/message','assistant/attempt'].includes(event.type)&&data.turn===this.current?.turn&&data.step===this.current?.step)this.current=undefined;
  }
  event(nativeId:string):DshEvent|undefined {
    const value=this.current;if(!value)return;
    const content=value.assembler.blocks();if(!content.length)return;
    return {seq:-1,time:value.time,type:'assistant/message',data:{turn:value.turn,step:value.step,transient:true,
      message:{id:`dsh:${nativeId}:live:${value.id}`,content}}};
  }
}
