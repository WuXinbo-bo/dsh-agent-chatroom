// Portable group contracts extracted verbatim from the pinned Meta-Code source.
import type { Usage } from "@openai/codex-sdk";

import type { SessionConfigOption } from "@agentclientprotocol/sdk";

import type { EngineName } from "../engines/types.js";

import type { RuntimeExecutionIdentity } from "../runtime/types.js";

import type { Attachment } from "../attachments.js";

import type { CanonicalActivityRecord } from "../activity/types.js";

import type { PendingInput as QueuePendingInput } from "../sessionInputs/types.js";

import type { MemberConfiguration, MemberVerification } from '../providers/memberAdmission.js';

export type SkillPolicy = "auto" | "always" | "manual" | "off";

export type SkillPolicies = Record<string, SkillPolicy>;

export type ExecutionMode = "native" | "collaborative";

export type TaskFolder = { id: string; name: string; createdAt: string };

export type Workspace = {
  id: string;
  ownerUserId: string;
  name: string;
  root: string;
  createdAt: string;
  lastOpenedAt?: string;
  pinned?: boolean;
  archivedAt?: string | null;
  taskFolders?: TaskFolder[];
  agentSkillPolicies?: SkillPolicies;
  agentCapabilityProfileId?: string | null;
  agentSkillOverrides?: SkillPolicies;
  agentExecutionMode?: ExecutionMode;
  // Legacy fields are retained only while old state files migrate.
  agentSkillNames?: string[];
  agentMode?: "auto" | "all" | "off";
};

export type Message = {
  id: string;
  role: "user" | "assistant" | "event" | "error";
  text: string;
  createdAt: string;
  eventType?: string;
  /** Canonical engine semantics; raw eventType remains available for older renderers. */
  normalizedType?: import('../engines/types.js').NormalizedEngineEvent['type'];
  turnReceipt?: import('../engines/turnLifecycle.js').NativeTurnReceipt;
  turnRunId?: string;
  eventPhase?: "started" | "updated" | "completed";
  activityCategory?: string;
  activityPhase?: "started" | "running" | "completed" | "failed";
  activityDetail?: unknown;
  activity?: CanonicalActivityRecord;
  sourceId?: string;
  payload?: unknown;
  attachments?: Attachment[];
};

export type SessionStatus = "idle" | "running" | "paused" | "completed" | "failed" | "stopped" | "interrupted";

export type PendingInput = QueuePendingInput<Attachment, SkillPolicies>;

export type Session = {
  conversationEpoch?: number;
  conversationEdit?: import('../tasks/conversationRewrite.js').ConversationEdit;
  conversationContext?: Array<{ role: 'user' | 'assistant'; text: string; attachments?: Message['attachments'] }>;
  conversationFamilyId?: string;
  conversationPath?: import('../tasks/messagePaths.js').MessagePath;
  sharedTemporaryOwnerId?: string;
  id: string;
  /** Optional host-owned task context shared with orchestration runs. */
  taskContextId?: string | null;
  ownerUserId: string;
  title: string;
  scopeKind: "workspace" | "standalone";
  workspaceId: string;
  codexThreadId: string | null;
  engine: EngineName;
  engineSessionId: string | null;
  createdAt: string;
  updatedAt: string;
  usage: Usage;
  messages: Message[];
  pendingInputs: PendingInput[];
  status: SessionStatus;
  runStartedAt?: string;
  runFinishedAt?: string;
  lastError?: string;
  stopReason?: "user" | "pause" | "steer" | "shutdown" | "crash" | "timeout" | "unknown";
  deadlineAt?: string;
  parentSessionId?: string;
  branchedFromMessageId?: string;
  claudeInstructionsInjected?: boolean;
  revision: number;
  pinned?: boolean;
  archivedAt?: string | null;
  folderId?: string | null;
  standaloneSkillPolicies?: SkillPolicies;
  standaloneCapabilityProfileId?: string | null;
  standaloneExecutionMode?: ExecutionMode;
  providerConfigOptions?: SessionConfigOption[];
  providerConfigValues?: Record<string, string | boolean>;
  memberConfiguration?: MemberConfiguration;
  memberVerification?: MemberVerification;
  runtimeBinding?: RuntimeExecutionIdentity;
  creationMutationId?: string;
  nativeOptions?: import("../engines/nativeInteraction.js").NativeConversationOptions;
  /** Claude fork is materialized by the official CLI on its first turn. */
  nativeForkSourceId?: string;
};
