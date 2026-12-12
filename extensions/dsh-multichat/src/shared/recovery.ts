/** Transport facts, independent from model participation or business success. */
export type NativeDeliveryFact = {
  state:'prepared'|'submitting'|'accepted'|'unknown'|'cancelled';
  generation:number;
  attemptedAt?:string;
  acceptedAt?:string;
  nativeMessageId?:string;
};
export type RecoveryCode = 'session-owned'|'connection'|'rate-limit'|'service'|'configuration'|'permission'|'storage'|'unknown'|'native-failed'|'execution'|'cancelled';
export type RecoveryAction = 'recover'|'settings'|'continue-work'|'record';
export type RecoveryView = {
  status:'scheduled'|'checking'|'waiting'|'paused'|'configuration'|'execution'|'stopped';
  code:RecoveryCode;
  message:string;
  actions:RecoveryAction[];
  cycle:number;
  attempts:number;
  totalAttempts:number;
  startedAt?:string;
  nativeRetries?:number;
  nativeRetryBaseline?:number;
  configurationVersion?:string;
  nextAttemptAt?:string;
  /** A user action requests a new bounded cycle; history is retained. */
  requestedAt?:string;
};
export type RecoveryFailure = {
  code:RecoveryCode;
  retryable:boolean;
  at:string;
  retryAfterMs?:number;
  /** Scope of the actual endpoint/model quota; contains hashes, never keys. */
  domain?:string;
};
