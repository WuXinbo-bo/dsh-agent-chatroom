/** Private participation metadata: not a public message and never execution authority. */
export type ParticipationProposal = {
  decision: 'speak' | 'pass' | 'defer';
  kind?: 'answer' | 'supplement' | 'challenge' | 'question' | 'control';
  summary?: string;
  evidence?: string[];
};
export type ParticipationItem = {
  phase: 'observe' | 'speak';
  generation: number;
  eventId: string;
  proposal?: ParticipationProposal;
  failure?: string;
  fallback?: boolean;
  /** Public source IDs actually included in this particular native input. */
  contextEvidence?: string[];
  /** Durable user obligation, never a speculative invitation. */
  obligationId?: string;
  /** V5: one concrete contribution within a durable personal responsibility. */
  contributionKey?: string;
  requirements?: MemberResponsibility['requirements'];
  executionItemIds?: string[];
  /** Accepted V5 review targets; actual execution still needs its own evidence. */
  verificationTargets?: string[];
  awaitUser?: boolean;
  /** Current user dispatch decision; absent retains the persisted legacy gate. */
  userGate?: 'held' | 'released';
  /** Private progress check, kept under observe so it cannot become public text. */
  review?: boolean;
  assessment?: GoalAssessment;
  /** Private reception of the user request, before anyone answers or executes. */
  admission?: boolean;
  /** Version 3 combines semantic reception / participation with a real public reply. */
  reception?: boolean;
  /** V4 private reception / protocol-only repair, never a public answer. */
  chatRouting?: boolean;
  chatRepair?: { itemId: string; turnId: string; raw: string; reason: string };
  coordinationIssue?: string;
  optional?: boolean;
  /** V5: actual public results coalesced into this unstarted invitation. */
  triggerIds?: string[];
  /** Attached to this publication only. Parallel speakers cannot overwrite one another. */
  invitedPeers?: string[];
  /** Most recent explicit preference of this speaker, scoped to this exchange. */
  watchAuthors?: string[];
  checkpoint?: boolean;
  feedback?: string;
  /** Exact rejected handoff this explanation may correct; absent keeps legacy behaviour. */
  feedbackFor?: string;
  handoffIssue?: string;
  blocked?: string;
};
export type MemberResponsibility = {
  sessionId: string;
  requirements: Array<'response' | 'research' | 'execution'>;
  /** V4: actual user-assigned contribution and prerequisite member duties. */
  task?: string;
  after?: string[];
  /** Accepted future contribution, released only by a user start/resume. */
  awaitUser?: boolean;
  /** Distinct responsibility does not necessarily mean blind, isolated work. */
  independent: boolean;
  /** Only when the user actually requires more than one contribution. */
  stages?: Array<{key: string; task: string; after?: string[]; requirements?: MemberResponsibility['requirements']; awaitUser?: boolean; verifies?: string[]}>;
};
export type GroupRequestAdmission = {
  version: 1;
  itemId: string;
  state: 'pending' | 'received' | 'applied';
  responsibilities: MemberResponsibility[];
};
export type ResponseObligation = {
  id: string;
  sessionId: string;
  state: 'pending' | 'running' | 'satisfied' | 'failed' | 'cancelled';
  itemId?: string;
  /** Execution handoffs are part of this response, not evidence it has finished. */
  executionItemIds?: string[];
  /** V5: required contributions; a first reply cannot clear later stages. */
  contributionIds?: string[];
  /** Contributions explicitly withdrawn or reassigned by a later user message. */
  withdrawnContributionIds?: string[];
  turnId?: string;
  reason?: string;
  requirements?: MemberResponsibility['requirements'];
  independent?: boolean;
};
export type GoalIssue = { id: string; question: string; evidence: string[] };
export type GoalAssessment = {
  status: 'satisfied' | 'continue' | 'needs_input';
  summary: string;
  evidence: string[];
  issues: GoalIssue[];
};
export type GroupCompletion = {
  outcome: 'control_applied' | 'answer_ready' | 'responses_collected' | 'needs_input' | 'incomplete' | 'budget' | 'cancelled' | 'execution_verified';
  reason: string;
};
export type GroupParticipation = {
  schemaVersion: 1 | 2 | 3 | 4 | 5;
  routing?: {
    /** Members to wake for the original user message. */
    members: string[];
    /** Accepted optional reply range; missing preserves the saved legacy range. */
    followupMembers?: string[];
    /** Who initially wants peer updates. An empty list still permits direct invitations. */
    listeners?: string[];
    exclusive: boolean;
    state: 'pending' | 'applied';
  };
  dialogue?: import('./groupDialogueTypes.js').DialogueState;
  generation: number;
  eventId: string;
  phase: 'admission' | 'observe' | 'speak' | 'required' | 'review' | 'work' | 'quiet' | 'superseded';
  /** Absent on persisted legacy exchanges: never migrate an in-flight input. */
  admission?: GroupRequestAdmission;
  addressed: string[];
  /** Explicit user restrictions only, not another member's request. */
  scope: 'open' | 'addressed';
  /** Semantic restriction may name members without using the UI's @ picker. */
  scopeMembers?: string[];
  required: string[];
  nominees: string[];
  /** V5: members choosing no unsolicited follow-up in this exchange. Not a user duty waiver. */
  quietMembers?: string[];
  unavailable: string[];
  processed: string[];
  replies: number;
  observationStartedAt: string;
  firstProposalAt?: string;
  pausedEvent?: string;
  sourceFingerprint?: string;
  epoch: number;
  limits: { calls: number; replies: number; observationMs: number; selectionGraceMs: number };
  diagnostics: { observations: number; failures: number; fallbacks: number; reason?: string };
  obligations?: ResponseObligation[];
  /** Explicit compound user goal, e.g. collect opinions then synthesize/execute. */
  reviewAfterResponses?: boolean;
  responsesCollected?: boolean;
  responseSnapshot?: { context: string; evidence: string[] };
  optionalClosed?: boolean;
  issues?: GoalIssue[];
  previousIssues?: string;
  stalls?: number;
  completion?: GroupCompletion;
  /** Idle timeout starts on submission, not while queued behind another task. */
  responseIdleMs?: number;
};
