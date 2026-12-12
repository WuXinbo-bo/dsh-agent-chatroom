import type { Message } from "../workbench/types.js";
/** Task-owned collaboration records. Native sessions remain the execution authority. */
export type CollaborationReference = {
  id: string;
  kind: "message" | "file";
  sessionId?: string;
  messageId?: string;
  path?: string;
  version: string;
  excerpt: string;
  label: string;
};
export type CollaborationParticipant = { sessionId: string; sourceSessionId?:string; label: string; writeScope: string[]; creationId?: string; /** Legacy metadata only; not configured or injected into prompts. */ responsibility?: string; permission?: import('./teamActivity.js').TeamPermission };
export type CollaborationDecision = {
  id: string;
  kind: "decision" | "accepted";
  text: string;
  references: CollaborationReference[];
  createdAt: string;
  withdrawnAt?: string;
};
export type CollaborationInstruction = {
  /** Immutable display facts only; no native input identity or execution authority. */
  historicalReceipts?: Array<{sessionId:string; state:'replied'|'not-requested'|'historical'; replyMessageId?:string; detail?:string}>;
  exchangeId?: string;
  activityId?: string;
  effect?: string;
  providedTo?: Array<{sessionId:string; inputId:string; extent:'full'|'excerpt'}>;
  responsePolicy?: 'each' | 'one';
  teamMode?: "auto"|"deliver"|"discuss"|"note";
  round?: import("./teamRound.js").TeamRound;
  id: string;
  text: string;
  references: CollaborationReference[];
  mode: "queue" | "steer";
  visibility?: "group" | "private";
  fingerprint: string;
  createdAt: string;
  deliveries: Array<{ sessionId: string; status: "pending" | "delivered" | "failed"; error?: string;
    cancelRequestId?: string;
    nativeOutcome?: import('../engines/turnLifecycle.js').NativeTurnOutcome; inputEpoch?: number; receipt?: 'recorded' | 'queued' | 'running' | 'replied' | 'failed' | 'cancelled'; sources?: import('./roomInputs.js').RoomInputSource[]; retryableAdmission?: boolean; admissionAttempts?: string[]; inputId?:string; inputVersion?:string; turnId?: string; replyMessageId?: string }>;
};
export type GroupExcerpt = {id:string;author:string;kind:'user'|'answer'|'decision';text:string;references?:CollaborationReference[];createdAt?:string;entry?:CollaborationTimelineEntry};
export type TaskCollaboration = {
  conversationEpoch?: number;
  conversationEdit?: import('./conversationRewrite.js').ConversationEdit;
  /** Immutable prefix, rendered with the same components as current messages. */
  history?: CollaborationTimelineEntry[];
  branch?: { sourceTask:string; entry:string; messages:GroupExcerpt[]; sourceSessionId?:string; references?:CollaborationReference[]; draft?:import('./messagePaths.js').MessagePathDraft };
  schemaVersion: 1;
  taskContextId: string;
  executionRoot: string;
  revision: number;
  participants: CollaborationParticipant[];
  decisions: CollaborationDecision[];
  instructions: CollaborationInstruction[];
  reviewed: Record<string, string>;
  activities?: import('./teamActivity.js').TeamActivity[];
  conversation?: { schemaVersion: 1; exchanges: import('./teamActivity.js').TeamActivity[] };
};
export type CollaborationSession = {
  id: string;
  engine: string;
  title: string;
  status: string;
  revision: number;
  updatedAt: string;
  lastError?: string;
  waitingForWrite?: boolean;
  supportedPermissions?: import('./teamActivity.js').TeamPermission[];
  teamCapability?: import('../providers/teamPolicy.js').TeamCapability;
  memberConfiguration?: import('../providers/memberAdmission.js').MemberConfiguration;
  memberVerification?: import('../providers/memberAdmission.js').MemberVerification;
  latestResult?: { messageId: string; text: string; version: string };
  needsAttention: "failed" | "paused" | "review" | "input" | null;
};
export type CollaborationSnapshot = TaskCollaboration & { taskTitle?: string; sessions: CollaborationSession[]; teamCapabilities?: Record<string, import('../providers/teamPolicy.js').TeamCapability>; permissionSupport?: Record<string, import('./teamActivity.js').TeamPermission[]> };

export type CollaborationTimelineEntry = {
  historical?: boolean;
  unknownTime?: boolean;
  id: string;
  createdAt: string;
  kind: "message" | "instruction" | "decision" | "phase";
  visibility: "group" | "private";
  sessionId?: string;
  recipients: string[];
  message?: Message;
  /** Read-only display projection. Native messages and model context remain authoritative. */
  presentation?: {
    turnId: string;
    workGroupId: string;
    kind: "activity" | "progress" | "reply" | "preview";
    settled: boolean;
    /** Stable display row for a live preview and its final accepted answer. */
    replyKey?: string;
    /** Untyped native replies are published when their turn ends, without moving earlier replies. */
    publishedAt?: string;
    authorLabel?: string;
  };
  instruction?: CollaborationInstruction;
  decision?: CollaborationDecision;
  phase?: { activityId: string; text: string; state: import('./teamActivity.js').TeamActivity['state'] };
};
export type CollaborationTimeline = {
  conversationEpoch?: number;
  hiddenEntryIds?: string[];
  version: string;
  entries: CollaborationTimelineEntry[];
  hasMore: boolean;
  before?: string;
  unchanged?: boolean;
};
