import type { CollaborationRequest } from '../../vendor/metacode/src/collaboration/useTaskCollaboration.js';

export const apiUrl=(path:string)=>new URL(path.replace(/^\//,''),document.baseURI).toString();
import {SharedReads} from './shared-read.js';
const reads=new SharedReads();
const send=async<T>(path:string,init?:RequestInit):Promise<T>=>{
  const response=await fetch(apiUrl('/api/multichat'),{method:'POST',credentials:'same-origin',signal:init?.signal,headers:{'content-type':'application/json'},
    body:JSON.stringify({path,method:init?.method || 'GET',...(init?.body?{body:JSON.parse(String(init.body))}:{})})});
  const value=await response.json();
  if(!response.ok)throw new Error(value.error || `群聊请求失败 (${response.status})`);
  return value as T;
};

export const request:CollaborationRequest=<T>(path:string,init?:RequestInit):Promise<T>=>
  !init?.method || init.method.toUpperCase()==='GET'
    ? reads.read(path,signal=>send<T>(path,{...init,signal}),init?.signal || undefined)
    : send<T>(path,init);
