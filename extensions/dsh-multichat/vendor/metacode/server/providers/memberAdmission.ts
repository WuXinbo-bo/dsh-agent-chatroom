import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { SharedMemberCheck } from './sharedMemberCheck.js';
import type { MemberPermission, TeamCapability } from './teamPolicy.js';
import type { AgentReasoningControl } from '../agents/types.js';

export type MemberConfiguration = { model?: string; reasoningValue?: string | number | boolean; avatarId?: string };
export type MemberVerification = {
  id: string; fingerprint: string; authorizationScope?: string; checkedAt: string; expiresAt: string;
  model: string; reasoningValue?: string | number | boolean; permission: MemberPermission;
  latencyMs: number; preview: string;
};
export type MemberOptions = {
  providerId: string; model: string; reasoningValue?: string | number | boolean;
  models: Array<{ value: string; label: string; reasoning?: AgentReasoningControl }>;
  reasoning: AgentReasoningControl; permissions: MemberPermission[]; runtimeVersion: string; teamCapability?: TeamCapability; replyTools?: Array<'web'>; replyToolsUnavailableReason?: string;
};
export type MemberBinding = {
  ownerUserId: string; providerId: string; root: string; permission: MemberPermission;
  configuration: MemberConfiguration; model: string; reasoningValue?: string | number | boolean;
  configValues: Record<string, string | boolean>; identity: string; policy: string; runtimeVersion: string;
};
const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object'
  ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;
export const memberFingerprint = (value: unknown) => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');

function authorizationScope(binding: MemberBinding) {
  const { ownerUserId, providerId, root, permission, identity, policy } = binding;
  return memberFingerprint({ownerUserId, providerId, root, permission, identity, policy});
}

function transientMemberError(error: unknown) {
  return /\b(?:429|502|503|504|ETIMEDOUT|ECONNRESET|EAI_AGAIN|TimeoutError)\b|temporarily unavailable|fetch failed|network error/i.test(String(error));
}

async function retryConnection<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    try { return await operation(); }
    catch (error) {
      signal.throwIfAborted();
      if (attempt >= 2 || !transientMemberError(error)) throw error;
      await delay(500 * 2 ** attempt, undefined, { signal });
    }
  }
}

export class ExpiredMemberVerification extends Error {}

/** Evidence is server-owned, durable, scoped to the exact effective configuration. */
export class MemberAdmission {
  private readonly pending = new SharedMemberCheck<MemberVerification>();
  constructor(private readonly ports: {
    directory: string;
    resolve(owner: string, provider: string, root: string, permission: MemberPermission, config: MemberConfiguration): Promise<MemberBinding>;
    run(binding: MemberBinding, prompt: string, signal: AbortSignal): Promise<string>;
  }) {}
  resolve(owner: string, provider: string, root: string, permission: MemberPermission, config: MemberConfiguration = {}) {
    return this.ports.resolve(owner, provider, root, permission, config);
  }
  async verify(owner: string, provider: string, root: string, permission: MemberPermission, configuration: MemberConfiguration, signal: AbortSignal, refresh = false) {
    const binding = await retryConnection(signal, () => this.resolve(owner, provider, root, permission, configuration));
    return this.checkBinding(binding,signal,refresh,configuration);
  }
  private checkBinding(binding: MemberBinding, signal: AbortSignal, refresh = false, config = binding.configuration) {
    const fingerprint = memberFingerprint(binding);
    return this.pending.run(fingerprint, signal, async signal => {
      signal.throwIfAborted();
      const cached = await this.read(fingerprint);
      if (!refresh && cached && Date.parse(cached.expiresAt) > Date.now()) return cached;
      signal.throwIfAborted();
      const started = Date.now(), marker = `MC-${randomUUID().slice(0, 8)}`;
      const prompt = `This is a connection check. Reply exactly ${marker}. Do not use any tools, read files, or delegate.`;
      const preview = (await retryConnection(signal, () => this.ports.run(binding, prompt,
        AbortSignal.any([signal, AbortSignal.timeout(120_000)])))).trim();
      signal.throwIfAborted();
      if (!preview.includes(marker)) throw new Error('Agent 未返回本次验证要求的内容，请检查模型和连接');
      // Re-resolve after the call: a settings change during verification invalidates it.
      if (memberFingerprint(await this.resolve(binding.ownerUserId, binding.providerId, binding.root, binding.permission, config)) !== fingerprint) throw new Error('验证期间配置已变化，请重新验证');
      const checkedAt = new Date().toISOString();
      const result: MemberVerification = { id: cached?.id || randomUUID(), fingerprint, authorizationScope: authorizationScope(binding), checkedAt, expiresAt: new Date(Date.now() + 24 * 3600_000).toISOString(), model: binding.model, reasoningValue: binding.reasoningValue, permission: binding.permission, latencyMs: Date.now() - started, preview: preview.slice(0, 500) };
      await fs.mkdir(this.ports.directory, { recursive: true, mode: 0o700 });
      const file = path.join(this.ports.directory, `${fingerprint}.json`), temporary = `${file}.${randomUUID()}.tmp`;
      try { await fs.writeFile(temporary, JSON.stringify(result), { mode: 0o600 }); await fs.rename(temporary, file); }
      finally { await fs.rm(temporary, { force: true }); }
      return result;
    });
  }
  async assert(owner: string, provider: string, root: string, permission: MemberPermission, config: MemberConfiguration, id: unknown) {
    const binding = await this.resolve(owner, provider, root, permission, config);
    const receipt = await this.read(memberFingerprint(binding));
    if (receipt && receipt.id === id && Date.parse(receipt.expiresAt) <= Date.now()) throw new ExpiredMemberVerification('下次使用时将自动检查连接');
    if (!receipt || receipt.id !== id) throw new Error('此成员的模型、连接或权限尚未验证，或配置已变化。请在参与者设置中重新验证');
    return { binding, receipt };
  }
  /** Only called with configuration and permission obtained from the persisted participant. */
  async ensureForTurn(owner: string, provider: string, root: string, permission: MemberPermission,
    config: MemberConfiguration, previous: MemberVerification | undefined, signal: AbortSignal, storedGrant?: MemberPermission) {
    const binding = await retryConnection(signal, () => this.resolve(owner, provider, root, permission, config));
    const fingerprint = memberFingerprint(binding);
    // Verification is connection evidence. The task ledger owns the user's durable grant.
    // On drift, accept only evidence for today's exact binding under that existing grant.
    if (previous && previous.permission !== permission) throw new Error('成员有效配置或连接身份的权限与原授权不同，请确认成员设置');
    if (previous && previous.fingerprint !== fingerprint && previous.authorizationScope !== authorizationScope(binding) && storedGrant !== permission) {
      throw new Error('缺少当前成员的原授权记录，请确认成员设置');
    }
    const receipt = await this.checkBinding(binding, signal, false, config);
    signal.throwIfAborted();
    if (receipt.fingerprint !== fingerprint) throw new Error('验证期间成员配置已变化，请确认成员设置');
    return receipt;
  }
  private async read(fingerprint: string): Promise<MemberVerification | undefined> {
    try {
      const value = JSON.parse(await fs.readFile(path.join(this.ports.directory, `${fingerprint}.json`), 'utf8')) as MemberVerification;
      if (value.fingerprint !== fingerprint || typeof value.id !== 'string' || !Number.isFinite(Date.parse(value.expiresAt))) return undefined;
      return value;
    }
    catch { return undefined; }
  }
}
