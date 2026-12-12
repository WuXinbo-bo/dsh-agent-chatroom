import type { AcpLaunchSpec } from './types.js';
import type { SessionConfigOption } from '@agentclientprotocol/sdk';

export type MemberPermission = 'reply' | 'approve' | 'full';
export type WorkspaceAccess = 'none' | 'read' | 'write';
export type TeamToolNeed = 'network' | 'read-files' | 'run-commands' | 'write-files';
export type TeamToolFacts = { tools: string[]; abilities: TeamToolNeed[]; approval: 'none' | 'each-call' | 'saved-grant' };
export type TeamExecutionPolicy = {
  id: string;
  permissions: MemberPermission[];
  /** A third-party adapter must supply enforcement, not merely advertise ACP. */
  transport: 'native' | 'acp';
  runtimeVersion?: string;
  workspaceModes?: WorkspaceAccess[];
  prepareLaunch?: (launch: AcpLaunchSpec, permission: MemberPermission, directory: string, workspaceAccess?: WorkspaceAccess) => Promise<AcpLaunchSpec>;
  /** Account defaults are not grants. These controls belong to the current turn. */
  sessionConfig?: (permission: MemberPermission, access: WorkspaceAccess, options: SessionConfigOption[]) => Record<string, string | boolean>;
  /** Some CLIs persist native approval grants in their sessions. Never inherit those grants. */
  freshExecutionContext?: boolean;
  /** Adapter facts from the same tool predicate used by its schema and execution guard. */
  capabilities?: (sessionId: string, permission: MemberPermission, workspaceAccess: WorkspaceAccess) => TeamToolFacts | undefined;
};

export type TeamCapability = {
  schemaVersion: 1; providerId: string; runtimeVersion: string; policyId: string;
  status: 'ready' | 'unadapted' | 'runtime-mismatch' | 'unavailable';
  message: string; canJoin: boolean; supportedPermissions: MemberPermission[];
  permissions: Array<{ permission: MemberPermission; supported: boolean; reason: string }>;
  workspaceModes: WorkspaceAccess[];
};
const runtimes = new Map<string, { version: string; available: boolean }>();

const policies = new Map<string, TeamExecutionPolicy>([
  ['codex', { id: 'codex-native-v1', transport: 'native', permissions: ['reply', 'approve', 'full'] }],
  ['claude', { id: 'claude-native-v1', transport: 'native', permissions: ['reply', 'approve', 'full'] }]
]);

/** Shared admission contract. ACP negotiation alone cannot prove tool isolation. */
export function registerTeamExecutionPolicy(providerId: string, policy: TeamExecutionPolicy) {
  policies.set(providerId, { ...policy, permissions: [...policy.permissions], workspaceModes: [...(policy.workspaceModes || [])] });
}
export function teamExecutionPolicy(providerId: string) { return policies.get(providerId); }
export function teamMemberToolFacts(sessionId: string, permission: MemberPermission, access: WorkspaceAccess) {
  for(const policy of policies.values()) {
    const facts=policy.capabilities?.(sessionId,permission,access);
    if(facts)return facts;
  }
}
export function observeTeamRuntime(providerId: string, version: string, available: boolean) {
  runtimes.set(providerId, {version, available});
}
/** One operation-scoped answer for menus, admission, dispatch and recovery. No model calls. */
export function teamCapability(providerId: string, runtime = runtimes.get(providerId)): TeamCapability {
  const policy = policies.get(providerId);
  const version = runtime?.version || '';
  const status = runtime?.available === false ? 'unavailable' : !policy || policy.transport === 'acp' && !policy.prepareLaunch ? 'unadapted'
    : policy.transport === 'acp' && (!runtime || !policy.runtimeVersion || policy.runtimeVersion !== version) ? 'runtime-mismatch' : 'ready';
  const message = status === 'unavailable' ? '当前 CLI 不可用，成员配置已保留'
    : status === 'unadapted' ? '此 CLI 的群聊权限执行策略尚未接入；连接成功不代表群聊权限已适配'
    : status === 'runtime-mismatch' ? `当前 CLI ${version || '版本未知'} 与已适配的执行策略版本 ${policy?.runtimeVersion || '未知'} 不匹配，未放宽执行权限`
    : '群聊权限执行策略已接入；连接将在使用时按需检查';
  const supportedPermissions = status === 'ready' ? [...(policy?.permissions || [])] : [];
  const canJoin = supportedPermissions.includes('reply');
  return {schemaVersion:1, providerId, runtimeVersion:version, policyId:policy?.id || '', status, message, canJoin,
    supportedPermissions: canJoin ? supportedPermissions : [], workspaceModes: status === 'ready' ? [...(policy?.workspaceModes || [])] : [],
    permissions: (['reply','approve','full'] as const).map(permission => ({permission, supported:canJoin && supportedPermissions.includes(permission), reason:status !== 'ready' ? message : !canJoin ? '缺少安全发言策略，不能只通过开放执行权限加入群聊' : supportedPermissions.includes(permission) ? '' : '此执行策略未提供该权限'}))};
}
export function supportedTeamPermissions(providerId: string): MemberPermission[] {
  return teamCapability(providerId).supportedPermissions;
}

export function requireTeamCapability(providerId: string, permission: MemberPermission, version?: string) {
  const capability = teamCapability(providerId, version === undefined ? runtimes.get(providerId) : {version,available:true});
  if (!capability.supportedPermissions.includes(permission)) throw new Error(capability.permissions.find(p=>p.permission===permission)?.reason || capability.message);
  return capability;
}

/** Only semantic model/reasoning controls may be inherited from an account. */
export function teamModelConfig(options: SessionConfigOption[], values: Record<string,string|boolean>) {
  return Object.fromEntries(Object.entries(values).filter(([id]) => {
    const option=options.find(o=>o.id===id);
    return option?.category === 'model' || option?.category === 'thought_level' || /^(model|reasoning_effort|thinking|effort|thought_level|workbench\.acp\.session-model)$/.test(id);
  }));
}

export function teamSessionConfig(providerId: string, permission: MemberPermission, access: WorkspaceAccess, options: SessionConfigOption[], values: Record<string,string|boolean>) {
  return {...teamModelConfig(options,values), ...teamPermissionConfig(providerId,permission,access,options)};
}

export function teamPermissionConfig(providerId: string, permission: MemberPermission, access: WorkspaceAccess, options: SessionConfigOption[]) {
  return policies.get(providerId)?.sessionConfig?.(permission,access,options) || {};
}

export function assertTeamSessionConfig(providerId: string, permission: MemberPermission, access: WorkspaceAccess, options: SessionConfigOption[], pinned: Record<string,string|boolean> = {}) {
  // Pin controls present at admission: an agent cannot remove a control to evade the check.
  const required={...teamPermissionConfig(providerId,permission,access,options),...pinned};
  for (const [id,value] of Object.entries(required)) if (options.find(o=>o.id===id)?.currentValue !== value) throw new Error(`群聊权限边界发生变化：${id}，本轮已停止，未接受升权配置`);
}

/** Each adapter owns its enforcement hook; admission and the UI stay provider-neutral. */
export async function applyTeamExecutionPolicy(providerId: string, version: string | undefined, launch: AcpLaunchSpec, permission: MemberPermission, directory: string, workspaceAccess: WorkspaceAccess = 'write') {
  const policy = policies.get(providerId);
  requireTeamCapability(providerId,permission,version || '');
  if (!policy || policy.transport !== 'acp' || policy.runtimeVersion !== version || !policy.permissions.includes(permission) || !policy.prepareLaunch) {
    throw new Error('当前运行时版本尚未提供此团队权限的执行策略，请更新适配后重试');
  }
  if (permission !== 'reply' && workspaceAccess !== 'write' && !policy.workspaceModes?.includes(workspaceAccess)) throw Error('此运行器尚未提供已验证的资源隔离策略');
  return policy.prepareLaunch(launch, permission, directory, workspaceAccess);
}

/** Missing/unverified adapters retain the whole writer lease. A planner never grants permissions. */
export function effectiveWorkspaceAccess(providerId: string, permission: MemberPermission | undefined, requested: WorkspaceAccess = 'write'): WorkspaceAccess {
  if (permission === 'reply') return 'none';
  const policy=policies.get(providerId);
  return permission && teamCapability(providerId).supportedPermissions.includes(permission) && policy?.workspaceModes?.includes(requested) && (policy.transport==='native' || policy.prepareLaunch && policy.runtimeVersion) ? requested : 'write';
}
