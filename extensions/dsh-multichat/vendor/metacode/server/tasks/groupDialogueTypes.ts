/** DSH dialogue protocol. This describes coordination, never a catalogue of chat scenes. */
export type DialogueRequest = {
  key: string; member: string; task: string; after?: string[];
  access?: 'reply' | 'execute'; workspaceAccess?: 'none' | 'read' | 'write';
  needs?: import('../providers/teamPolicy.js').TeamToolNeed[];
  replaces?: string;
  acceptance?: string[]; artifacts?: string[]; verifies?: string[]; files?: string[];
  responsibility?: boolean;
};
export type DialoguePlan = {
  steps: DialogueRequest[];
  repeat?: { policy: 'exact' | 'minimum' | 'maximum' | 'goal'; count?: number };
};
export type DialogueControl = {
  target: string; action: 'pause' | 'resume' | 'finish' | 'retry' | 'revise' | 'cancel-responses';
  plan?: DialoguePlan; constraints?: string; responses?: string[];
  /** User-origin edits to concrete unstarted contributions, preserving completed stages. */
  changes?: Array<{item:string;member?:string;task?:string;cancel?:boolean}>;
};
/** Display provenance written only by a successful host control transaction. */
export type DialogueControlEffect = {
  target: string;
  reference: string;
  instructionId?: string;
  action: DialogueControl['action'];
  sessionIds: string[];
};
export type DialogueState = {
  initialized: boolean;
  constraints?: string;
  /** User-origin preparation gate. Discussion may continue; accepted work waits. */
  holdPlans?: boolean;
  /** New reception distinguishes finished discussion from actual future work.
   * Absent on older holds, whose saved waiting semantics remain unchanged. */
  holdVersion?: 1;
  controls?: DialogueControl[];
  controlsApplied?: boolean;
  controlEffects?: DialogueControlEffect[];
  plan?: DialoguePlan;
  planRevision?: number;
  planTurnId?: string;
  mode?: 'discuss' | 'deliver';
  cycle: number;
  cycleItems: string[];
  cycleDecision?: 'continue' | 'stop';
  planFinished?: boolean;
  checkpointId?: string;
  seenReplies: string[];
  repairs: number;
  problem?: string;
  coordinationIssues?: Array<{ itemId: string; reason: string }>;
  /** Model-interpreted openness to new contributions, not a scene category. */
  followup?: boolean;
  blockedItems: Array<{ id: string; reason: string }>;
};
