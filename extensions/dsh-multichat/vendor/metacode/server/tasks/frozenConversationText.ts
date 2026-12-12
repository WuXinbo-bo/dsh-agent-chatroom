import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

/** Internal persistence codec. Public APIs always receive hydrated strings. */
export const FROZEN_CONVERSATION_SQL = `
  CREATE TABLE IF NOT EXISTS conversation_text (hash TEXT PRIMARY KEY, body TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS conversation_text_refs (kind TEXT NOT NULL, record_id TEXT NOT NULL, hash TEXT NOT NULL REFERENCES conversation_text(hash), PRIMARY KEY(kind,record_id,hash));
  CREATE INDEX IF NOT EXISTS idx_conversation_text_hash ON conversation_text_refs(hash);
`;
const marker = '$conversationText';
export class FrozenConversationText {
  constructor(private db:DatabaseSync) { db.exec(FROZEN_CONVERSATION_SQL); }
  pack(value:unknown):unknown {
    if(Array.isArray(value))return value.map(v=>this.pack(v));
    if(!value || typeof value!=='object')return value;
    return Object.fromEntries(Object.entries(value).map(([key,item])=>{
      if((key==='text'||key==='excerpt')&&typeof item==='string'&&item.length>=256){
        const hash=createHash('sha256').update(item).digest('hex');
        this.db.prepare('INSERT OR IGNORE INTO conversation_text(hash,body) VALUES(?,?)').run(hash,item);
        return [key,{[marker]:hash}];
      }
      return [key,this.pack(item)];
    }));
  }
  unpack<T>(value:T):T {
    const visit=(item:unknown):unknown=>{
      if(Array.isArray(item))return item.map(visit);
      if(!item||typeof item!=='object')return item;
      const record=item as Record<string,unknown>;
      if(Object.keys(record).length===1&&typeof record[marker]==='string'&&/^[a-f0-9]{64}$/.test(record[marker])){
        const row=this.db.prepare('SELECT body FROM conversation_text WHERE hash=?').get(record[marker]) as {body:string}|undefined;
        if(!row||createHash('sha256').update(row.body).digest('hex')!==record[marker])throw Error('冻结对话历史校验失败，请从数据备份恢复');
        return row.body;
      }
      return Object.fromEntries(Object.entries(record).map(([key,v])=>[key,visit(v)]));
    };
    return visit(value) as T;
  }
  hashes(value:unknown, result=new Set<string>()) {
    if(Array.isArray(value))value.forEach(v=>this.hashes(v,result));
    else if(value&&typeof value==='object')for(const [key,v] of Object.entries(value)){
      if(key===marker&&typeof v==='string'&&/^[a-f0-9]{64}$/.test(v))result.add(v);else this.hashes(v,result);
    }
    return result;
  }
  replace(kind:'session'|'task',id:string,hashes:Set<string>) {
    this.db.prepare('DELETE FROM conversation_text_refs WHERE kind=? AND record_id=?').run(kind,id);
    const insert=this.db.prepare('INSERT INTO conversation_text_refs(kind,record_id,hash) VALUES(?,?,?)');
    for(const hash of hashes)insert.run(kind,id,hash);
  }
  forget(kind:'session'|'task',id:string) {this.replace(kind,id,new Set());}
  collectGarbage() {
    // Tasks can be deleted by the context store; references must not keep hidden transcripts alive.
    const exists=(table:string)=>this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
    if(exists('sessions'))this.db.exec("DELETE FROM conversation_text_refs WHERE kind='session' AND NOT EXISTS(SELECT 1 FROM sessions WHERE id=record_id)");
    if(exists('task_contexts'))this.db.exec("DELETE FROM conversation_text_refs WHERE kind='task' AND NOT EXISTS(SELECT 1 FROM task_contexts WHERE id=json_extract(record_id,'$[0]'))");
    this.db.exec('DELETE FROM conversation_text WHERE NOT EXISTS(SELECT 1 FROM conversation_text_refs WHERE hash=conversation_text.hash)');
  }
}
