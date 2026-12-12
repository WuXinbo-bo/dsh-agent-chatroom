import type { Context } from '@deepseek-ai/cordis';
import type {} from '@deepseek-ai/dsh-client-connection';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readdir, readFile } from 'node:fs/promises';
import { MultiChatService } from './host/service.js';

export const name='dsh-multichat';
export const inject=['connection','agents','sessions','sessionPersistence','sessionController','agentPresets','permissionPresets','approval','tools','userQuestions','sessionTitle','sessionProjections','sessionQuery','workspaceRegistry'];
export type Config={dataDirectory?:string; adaptiveReception?:boolean};
export async function apply(ctx:Context,config:Config={}) {
  const service=new MultiChatService(ctx,config.dataDirectory || join(resolveDshHome(),'extensions','multichat'),config.adaptiveReception===true);
  const disposers:Array<()=>Promise<void>>=[];
  let disposed=false;
  const shutdown=new AbortController();
  // Preset mounting audits the Host Loader. Restoring members inside apply()
  // makes that audit wait for this very activation and prevents cold starts.
  const readable=Promise.race([
    ctx.root.loader.await(),
    new Promise<void>(resolve=>shutdown.signal.addEventListener('abort',()=>resolve(),{once:true})),
  ]).then(()=>{if(!disposed)service.initialize();});
  const ready=readable.then(async()=>{if(!disposed)await service.start();}).catch(error=>{service.recovery.state='failed';service.recovery.error=String(error);throw error;});
  void ready.catch(error=>ctx.logger.error('群聊恢复失败：%s',String(error)));
  try {
    disposers.push(ctx.connection.fetch.register({path:'/api/multichat',methods:['POST'],requestBody:'buffered',fetch:r=>service.fetch(r,async input=>{
      // Opening an Agent is a GET in the existing native bridge; it still waits
      // for recovery. All ordinary history reads may proceed after publication.
      const read=(input.method || 'GET').toUpperCase()==='GET'&&!/^\/api\/multichat\/members\/[^/]+\/native(?:\?|$)/.test(input.path || '');
      await (read?readable:ready);if(disposed)throw Error('群聊插件正在停止');
    })}));
    disposers.push(ctx.connection.fetch.register({path:'/api/multichat/events',methods:['GET'],requestBody:'buffered',fetch:async r=>{try{await readable;if(disposed)throw Error('群聊插件正在停止');return service.events.response(r);}catch(error){return Response.json({error:`群聊尚未就绪：${String(error)}`},{status:503});}}}));
    const directory=join(dirname(fileURLToPath(import.meta.url)),'assets');
    const mime:Record<string,string>={js:'text/javascript; charset=utf-8',css:'text/css; charset=utf-8',webp:'image/webp',woff:'font/woff',woff2:'font/woff2',ttf:'font/ttf'};
    for(const file of await readdir(directory)){
      const extension=file.split('.').at(-1)!;
      if(!/^[\w.-]+$/.test(file)||!mime[extension])continue;
      const immutable=/-[A-Za-z0-9]{8,}\./.test(file);
      let content:Promise<ArrayBuffer>|undefined;
      disposers.push(ctx.connection.fetch.register({path:`/api/multichat/assets/${file}`,methods:['GET'],requestBody:'buffered',fetch:async()=>{
        // Keep idle fonts/avatars on disk until requested. Failed reads may retry.
        content ||= readFile(join(directory,file)).then(bytes=>new Uint8Array(bytes).buffer).catch(error=>{content=undefined;throw error;});
        return new Response(await content,{headers:{'content-type':mime[extension],'cache-control':immutable?'private, max-age=31536000, immutable':'no-cache'}});
      }}));
    }
    // Retired publishers must stop heartbeats before waiting for native drains.
    // Otherwise an old page can stay "connected" to a silent previous service.
    ctx.effect(()=>async()=>{disposed=true;service.events.dispose();shutdown.abort();for(const dispose of disposers.reverse())await dispose();await ready.catch(()=>{});await service.dispose();});
  }catch(error){disposed=true;service.events.dispose();shutdown.abort();for(const dispose of disposers.reverse())await dispose();await ready.catch(()=>{});await service.dispose();throw error;}
}
