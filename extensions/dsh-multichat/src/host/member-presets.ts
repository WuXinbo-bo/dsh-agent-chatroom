import type { Express, Request, Response } from 'express';
import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { normalizeModelConfiguration, record } from '../shared/contracts.js';
import type { MemberPreset, MemberPresetInput } from '../shared/member-presets.js';

function configurationInput(value: unknown): MemberPresetInput {
  const input = record(value), config = record(input.configuration);
  if (input.engine !== 'dsh') throw Error('请选择 DSH 模型连接');
  if (typeof input.label !== 'string' || !input.label.trim() || input.label.trim().length > 60) throw Error('请填写 1–60 字的预设称呼');
  if (!['reply', 'approve', 'full'].includes(String(input.permission))) throw Error('成员权限无效');
  if (config.model !== undefined && typeof config.model !== 'string') throw Error('模型标识无效');
  if (config.reasoningValue !== undefined && !['string', 'number', 'boolean'].includes(typeof config.reasoningValue)) throw Error('思考强度无效');
  if (typeof config.reasoningValue === 'number' && !Number.isFinite(config.reasoningValue)) throw Error('思考强度无效');
  if (config.avatarId !== undefined && (typeof config.avatarId !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(config.avatarId))) throw Error('头像标识无效');
  return {engine:'dsh', label:input.label.trim(), permission:input.permission as MemberPresetInput['permission'], configuration:normalizeModelConfiguration({
    ...(config.model ? {model:config.model as string} : {}),
    ...(config.reasoningValue !== undefined ? {reasoningValue:config.reasoningValue as string | number | boolean} : {}),
    ...(config.avatarId ? {avatarId:config.avatarId as string} : {}),
  })};
}

/** Stored in the plugin database, independently of rooms and workspaces. */
export class MemberPresetStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec('CREATE TABLE IF NOT EXISTS multichat_member_presets(id TEXT PRIMARY KEY, json TEXT NOT NULL)');
  }
  list(): MemberPreset[] {
    return (this.db.prepare('SELECT json FROM multichat_member_presets').all() as {json:string}[])
      .map(row => JSON.parse(row.json) as MemberPreset).sort((a,b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
  }
  save(value: unknown, id?: string): MemberPreset {
    const input = configurationInput(value);
    const previous = id ? this.db.prepare('SELECT json FROM multichat_member_presets WHERE id=?').get(id) as {json:string} | undefined : undefined;
    if (id && !previous) throw Error('这个预设已被移除，请重新选择');
    const now = new Date().toISOString();
    const preset: MemberPreset = {...input, id:id || `preset-${randomUUID()}`, createdAt:previous ? (JSON.parse(previous.json) as MemberPreset).createdAt : now, updatedAt:now};
    this.db.prepare('INSERT INTO multichat_member_presets VALUES (?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json').run(preset.id,JSON.stringify(preset));
    return preset;
  }
  remove(id: string) { this.db.prepare('DELETE FROM multichat_member_presets WHERE id=?').run(id); }
}

export function registerMemberPresetRoutes(app: Express, db: DatabaseSync) {
  const store = new MemberPresetStore(db);
  const run = (operation:(req:Request)=>unknown) => (req:Request,res:Response) => {
    try { res.json(operation(req)); } catch (error) { res.status(400).json({error:error instanceof Error ? error.message : String(error)}); }
  };
  app.get('/api/multichat/member-presets',run(() => ({presets:store.list()})));
  app.post('/api/multichat/member-presets',run(req => store.save(req.body)));
  app.patch('/api/multichat/member-presets/:id',run(req => store.save(req.body,String(req.params.id))));
  app.delete('/api/multichat/member-presets/:id',run(req => {store.remove(String(req.params.id));return {removed:true};}));
}
