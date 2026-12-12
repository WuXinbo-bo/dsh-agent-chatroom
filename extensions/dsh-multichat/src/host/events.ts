/** Reconciliation stream with bounded replay and a byte limit per consumer. */
export class GroupEvents {
  private disposed=false;
  private sequence=Date.now();
  private readonly history:Array<{id:number;type:string;data:unknown}>=[];
  private readonly listeners=new Set<(text:string)=>void>();
  private readonly closes=new Set<()=>void>();
  constructor(private readonly maximumQueuedBytes=256*1024,private readonly heartbeatMs=15000) {}
  publish(type:string,data:unknown) {
    if(this.disposed)return;
    const item={id:++this.sequence,type,data};this.history.push(item);
    if(this.history.length>2000)this.history.shift();
    const frame=this.frame(item);for(const listener of this.listeners)listener(frame);
  }
  private frame(item:{id:number;type:string;data:unknown}){return `id: ${item.id}\nevent: ${item.type}\ndata: ${JSON.stringify(item.data)}\n\n`;}
  response(request:Request) {
    if(this.disposed)return new Response('群聊事件流已停止',{status:503});
    const raw=Number(request.headers.get('last-event-id') || new URL(request.url).searchParams.get('after') || 0);
    const after=Number.isSafeInteger(raw)&&raw>=0?raw:0;
    const encoder=new TextEncoder();
    let cleanup=()=>{};
    const body=new ReadableStream<Uint8Array>({
      start:controller=>{
        let closed=false;
        let heartbeat:ReturnType<typeof setInterval>|undefined;
        const close=(cancelled=false)=>{if(closed)return;closed=true;clearInterval(heartbeat);this.listeners.delete(send);this.closes.delete(stop);request.signal.removeEventListener('abort',stop);if(!cancelled)controller.close();};
        const stop=()=>close();
        const send=(value:string)=>{
          if(closed)return;
          const bytes=encoder.encode(value);
          // The client reconnects and reconciles a fresh snapshot instead of
          // retaining an unbounded queue while its network is stalled.
          if((controller.desiredSize ?? 0)<bytes.byteLength){close();return;}
          controller.enqueue(bytes);
        };
        cleanup=()=>close(true);this.closes.add(stop);this.listeners.add(send);
        const replay=this.history.filter(item=>item.id>after);
        const replayBytes=replay.reduce((size,item)=>size+encoder.encode(this.frame(item)).byteLength,0);
        const gap=after>0 && (!this.history.length || after<this.history[0].id-1 || after>this.sequence || replayBytes>this.maximumQueuedBytes-1024);
        send('retry: 2000\n\n');
        send(`event: stream.ready\ndata: ${JSON.stringify({replayComplete:!gap,latestEventId:this.sequence})}\n\n`);
        if(after>0&&!gap)for(const item of replay)send(this.frame(item));
        if(!closed){heartbeat=setInterval(()=>send(`event: stream.heartbeat\ndata: ${JSON.stringify({time:Date.now()})}\n\n`),this.heartbeatMs);heartbeat.unref();request.signal.addEventListener('abort',stop,{once:true});if(request.signal.aborted)stop();}
      },cancel:()=>cleanup(),
    },{highWaterMark:this.maximumQueuedBytes,size:chunk=>chunk.byteLength});
    return new Response(body,{headers:{'content-type':'text/event-stream','cache-control':'no-cache, no-transform','x-accel-buffering':'no'}});
  }
  dispose(){this.disposed=true;for(const close of this.closes)close();}
}
