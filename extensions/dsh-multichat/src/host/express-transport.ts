import { IncomingMessage, ServerResponse } from 'node:http';
import { Socket } from 'node:net';
import type { Express, Request, Response as ExpressResponse } from 'express';
import type { RpcEnvelope } from '../shared/contracts.js';

/** Runs unchanged upstream route validation in-process, with no second listener. */
export async function dispatchExpress(app: Express, envelope: RpcEnvelope, signal?: AbortSignal): Promise<Response> {
  if (!/^\/api\/(task-contexts|sessions|multichat)(?:[/?]|$)/.test(envelope.path) || envelope.path.length > 8000) return Response.json({error: '无效的群聊请求路径'}, {status: 400});
  const method = (envelope.method || 'GET').toUpperCase();
  if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(method)) return Response.json({error: '不支持的请求方法'}, {status: 405});
  return new Promise((resolve, reject) => {
    const req = new IncomingMessage(new Socket());
    req.method = method;
    req.url = envelope.path;
    const body = envelope.body === undefined ? '' : JSON.stringify(envelope.body);
    req.headers = {'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)), host: 'localhost'};
    const res = new ServerResponse(req);
    const chunks: Buffer[] = [];
    let finished = false;
    res.write = ((chunk: string | Uint8Array) => { chunks.push(Buffer.from(chunk)); return true; }) as typeof res.write;
    res.end = ((chunk?: string | Uint8Array) => {
      if (finished) return res;
      finished = true;
      if (chunk) chunks.push(Buffer.from(chunk));
      const headers = new Headers();
      for (const [name, value] of Object.entries(res.getHeaders())) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : String(value));
      resolve(new Response(Buffer.concat(chunks), {status: res.statusCode, headers}));
      signal?.removeEventListener('abort', abort);
      res.emit('finish');
      return res;
    }) as typeof res.end;
    function abort() { if (!finished) { finished = true; req.emit('aborted'); res.emit('close'); reject(signal?.reason || new Error('请求已取消')); } }
    signal?.addEventListener('abort', abort, {once: true});
    if (signal?.aborted) { abort(); return; }
    app(req as Request, res as ExpressResponse, (error?: unknown) => { if (error) { reject(error); return; } res.statusCode = 404; res.end(JSON.stringify({error: '群聊接口不存在'})); });
    if (body) req.push(body);
    req.push(null);
  });
}
