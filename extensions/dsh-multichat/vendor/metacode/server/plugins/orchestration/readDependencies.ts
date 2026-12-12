// Portable group contracts extracted verbatim from the pinned Meta-Code source.
export type WorkflowReadEvidence = {
  schemaVersion: 1;
  source: "host-native-tool-events";
  complete: boolean;
  capabilityId: string | null;
  paths: string[];
  toolEvents: number;
  fallbackReasons: string[];
};
