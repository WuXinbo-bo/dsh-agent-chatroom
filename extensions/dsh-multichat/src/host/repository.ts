import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { mkdirSync, chmodSync } from 'node:fs';
import { dirname } from 'node:path';
import { normalizeModelConfiguration, record, type MemberRecord, type RoomRecord, type Permission } from '../shared/contracts.js';
import type { RecoveryFailure } from '../shared/recovery.js';

export type InputIntent = {
  memberId: string; generation: number; requestId: string; digest: string;
  text: string; mode: 'queue' | 'steer'; permission: Permission;
  state: 'prepared' | 'submitting' | 'accepted' | 'unknown' | 'cancelled';
  nativeMessageId?: string; error?: string;
  capabilities?: {replyTools:'none'|'web';workspaceAccess:'none'|'read'|'write'};
  createdAt?:string; attemptedAt?:string; acceptedAt?:string;
  failure?:RecoveryFailure;
  nativeRetries?:number;
  privateReception?:boolean;
  recoveryStartedAt?:string;
  configurationVersion?:string;
  guard?:string;
};

/** The group ledger and its outbox share one durable SQLite database. */
export class Repository {
  readonly db: DatabaseSync;
  readonly members = new Map<string, MemberRecord>();
  readonly rooms = new Map<string, RoomRecord>();
  private readonly savedMembers=new Map<string,string>();
  private readonly savedRooms=new Map<string,string>();
  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), {recursive: true, mode: 0o700});
    this.db = new DatabaseSync(file);
    if (file !== ':memory:') chmodSync(file, 0o600);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS multichat_meta(version INTEGER NOT NULL);
      INSERT INTO multichat_meta SELECT 1 WHERE NOT EXISTS(SELECT 1 FROM multichat_meta);
      CREATE TABLE IF NOT EXISTS multichat_rooms(id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS multichat_members(id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS multichat_inputs(member_id TEXT NOT NULL, generation INTEGER NOT NULL,
        request_id TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY(member_id,generation,request_id));
      CREATE TABLE IF NOT EXISTS multichat_operations(id TEXT PRIMARY KEY, json TEXT NOT NULL);`);
    const version = this.db.prepare('SELECT version FROM multichat_meta').get() as {version:number};
    if (version.version !== 1) throw new Error(`不支持的群聊数据库版本 ${version.version}`);
    for (const row of this.db.prepare('SELECT json FROM multichat_rooms').all() as {json:string}[]) {
      const value = JSON.parse(row.json) as RoomRecord; this.rooms.set(value.id, value); this.savedRooms.set(value.id,row.json);
    }
    for (const row of this.db.prepare('SELECT json FROM multichat_members').all() as {json:string}[]) {
      const value = JSON.parse(row.json) as MemberRecord;
      this.normalizeConfigurations(value);
      this.members.set(value.id, value); this.savedMembers.set(value.id,row.json);
    }
  }
  private normalizeConfigurations(value: MemberRecord) {
    // Keep invalid routes for their own admission error; do not block peers.
    try { value.configuration=normalizeModelConfiguration(value.configuration); } catch { /* Preserved. */ }
    try {
      if(value.view.memberConfiguration)value.view.memberConfiguration=normalizeModelConfiguration(value.view.memberConfiguration);
    } catch { /* Preserved. */ }
  }
  saveMember(value: MemberRecord) {
    this.normalizeConfigurations(value);
    const durable={...value,view:{...value.view,messages:value.view.messages.filter(message=>record(message.payload).transient!==true)}};
    const json=JSON.stringify(durable);
    if(this.savedMembers.get(value.id)!==json){this.db.prepare('INSERT INTO multichat_members VALUES (?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(value.id,json);this.savedMembers.set(value.id,json);}
    this.members.set(value.id, value);
  }
  saveRoom(value: RoomRecord) {
    const json=JSON.stringify(value);
    if(this.savedRooms.get(value.id)!==json){this.db.prepare('INSERT INTO multichat_rooms VALUES (?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(value.id,json);this.savedRooms.set(value.id,json);}
    this.rooms.set(value.id, value);
  }
  saveAll() { for (const member of this.members.values()) this.saveMember(member); for (const room of this.rooms.values()) this.saveRoom(room); }
  intent(member: MemberRecord, requestId: string) {
    const row = this.db.prepare('SELECT json FROM multichat_inputs WHERE member_id=? AND generation=? AND request_id=?').get(member.id, member.generation, requestId) as {json:string}|undefined;
    return row ? JSON.parse(row.json) as InputIntent : undefined;
  }
  prepare(member: MemberRecord, requestId: string, text: string, mode: InputIntent['mode'], permission: Permission, capabilities?:InputIntent['capabilities']): InputIntent {
    const digest = createHash('sha256').update(JSON.stringify({text, mode, permission})).digest('hex');
    const existing = this.intent(member, requestId);
    if (existing) {
      if (existing.digest !== digest) throw new Error('相同请求标识对应不同内容，已拒绝重复投递');
      if(existing.capabilities && capabilities && JSON.stringify(existing.capabilities)!==JSON.stringify(capabilities))throw new Error('相同请求的工具权限已变化，已拒绝旧投递');
      if(!existing.capabilities&&capabilities){existing.capabilities=capabilities;this.saveIntent(existing);}
      return existing;
    }
    const value: InputIntent = {memberId:member.id, generation:member.generation, requestId, digest, text, mode, permission, state:'prepared',createdAt:new Date().toISOString(),...(capabilities?{capabilities}:{})};
    this.saveIntent(value); return value;
  }
  saveIntent(value: InputIntent) {
    this.db.prepare('INSERT INTO multichat_inputs VALUES (?,?,?,?) ON CONFLICT(member_id,generation,request_id) DO UPDATE SET json=excluded.json').run(value.memberId, value.generation, value.requestId, JSON.stringify(value));
  }
  unresolved(member:MemberRecord):InputIntent[] {
    return (this.db.prepare('SELECT json FROM multichat_inputs WHERE member_id=? AND generation=?').all(member.id,member.generation) as {json:string}[]).map(row=>JSON.parse(row.json) as InputIntent).filter(v=>v.state==='prepared'||v.state==='submitting'||v.state==='unknown');
  }
  operation<T>(id: string): T|undefined {
    const row = this.db.prepare('SELECT json FROM multichat_operations WHERE id=?').get(id) as {json:string}|undefined;
    return row ? JSON.parse(row.json) as T : undefined;
  }
  saveOperation(id: string, value: unknown) {
    this.db.prepare('INSERT INTO multichat_operations VALUES (?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(id, JSON.stringify(value));
  }
  operations<T>(): Array<{id:string;value:T}> {
    return (this.db.prepare('SELECT id,json FROM multichat_operations').all() as {id:string;json:string}[]).map(row=>({id:row.id,value:JSON.parse(row.json) as T}));
  }
  close() { this.db.close(); }
}
