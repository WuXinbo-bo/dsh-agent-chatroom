/** Retain the mutation key across reloads when the response was lost. */
export function messagePathRequest(source:string,signature:string){
  const key=`metacode:message-path:${source}`;
  try{
    const saved=JSON.parse(sessionStorage.getItem(key)||'null');
    if(saved?.signature===signature&&typeof saved.id==='string')return saved.id as string;
  }catch{/* A disabled storage area must not prevent editing. */}
  const id=`path-ui:${crypto.randomUUID()}`;
  try{sessionStorage.setItem(key,JSON.stringify({signature,id}));}catch{/* Best effort; the server still deduplicates concurrent calls. */}
  return id;
}
export function finishMessagePathRequest(source:string){try{sessionStorage.removeItem(`metacode:message-path:${source}`);}catch{/* optional storage */}}
