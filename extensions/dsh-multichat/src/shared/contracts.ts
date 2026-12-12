import type { Message, Session } from '../../vendor/metacode/server/workbench/types.js';
import type { MemberConfiguration } from '../../vendor/metacode/server/providers/memberAdmission.js';

export const OWNER = 'local-owner';
export const ENGINE = 'dsh';
export const API_PATH = '/api/multichat';
export type Permission = 'reply' | 'approve' | 'full';
export type ModelSelection = { provider: string; model: string; reasoningEffort?: string };
export type NativeGeneration = {sessionId:string;generation:number;createdAt:string;retiredAt?:string;managedTitle?:string};
export type NativeTranscript = {sessionId:string;title:string;generation:number;messages:Message[]};
export type MemberRecord = {
  id: string;
  roomId: string;
  nativeSessionId: string;
  root: string;
  permission: Permission;
  configuration: MemberConfiguration;
  generation: number;
  nativeEpoch: number;
  nativeState: 'new' | 'persisted';
  seedContext?: string;
  managedTitle?: string;
  /** Navigation projection refreshed with participant metadata, not with each token. */
  directoryLabel?: string;
  nativeHistory?: NativeGeneration[];
  view: Session;
};
export type RoomRecord = {
  id: string;
  taskId: string;
  title: string;
  root: string;
  anchorId: string;
  memberIds: string[];
  /**
   * Native DSH Session this room is attached to, once created from an existing
   * conversation. Its id addresses the room from `conversation.view` and the
   * Hero options seat, so the room is reachable inside that Session's flow.
   */
  hostSessionId?: string;
  /** Real DSH registry identity, independent of the imported engine's workspace id. */
  nativeWorkspaceId?: string;
  workspaceRegistration?: {state: 'attached' | 'unassigned' | 'conflict' | 'unavailable'; message?: string; issues?: {sessionId:string;message:string}[]};
  updatedAt?: string;
  managedTitle?: string;
  archivedAt?: string;
  createdAt: string;
};
export type RpcEnvelope = {path: string; method?: string; body?: unknown};
export type DshEvent = {type: string; seq: number; time: number; data: unknown};
export type ModelCatalog = {
  default: ModelSelection;
  routableProviders: readonly string[];
  groups: readonly {id: string; name: string; models: readonly {id: string; name: string; reasoning?: {efforts: readonly {id: string; name: string}[]; defaultEffort?: string}}[]}[];
  failures: readonly {id: string; name: string; message: string}[];
};

export const record = (value: unknown): Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
function configuredModel(value: MemberConfiguration['model']): [string,string] | undefined {
  let route: unknown;
  try { route = value ? JSON.parse(value) : undefined; } catch { throw new Error('模型标识无效，请重新选择 DSH 模型'); }
  if (route !== undefined && (!Array.isArray(route) || route.length !== 2 || route.some(v => typeof v !== 'string' || !v))) throw new Error('模型标识无效');
  return route as [string,string] | undefined;
}
/** Select options compare strings, while a valid API route may contain JSON whitespace. */
export function normalizeModelConfiguration(config: MemberConfiguration): MemberConfiguration {
  const route=configuredModel(config.model);
  return route ? {...config,model:JSON.stringify(route)} : {...config};
}
export function decodeModel(config: MemberConfiguration, fallback: ModelSelection): ModelSelection {
  const [provider, model] = configuredModel(config.model) ?? [fallback.provider, fallback.model];
  const reasoningEffort = config.reasoningValue === undefined ? fallback.provider === provider && fallback.model === model ? fallback.reasoningEffort : undefined : String(config.reasoningValue);
  return {provider, model, ...(reasoningEffort === undefined ? {} : {reasoningEffort})};
}
export const modelRoute = (value: ModelSelection) => JSON.stringify([value.provider, value.model]);
