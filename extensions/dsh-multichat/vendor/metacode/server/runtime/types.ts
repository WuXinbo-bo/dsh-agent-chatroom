// Portable group contracts extracted verbatim from the pinned Meta-Code source.
export type CliRuntimeId = string;

export type RuntimeSource = "configured" | "bundled" | "runtime" | "system" | "missing";

export type RuntimeExecutionIdentity = {
  schemaVersion: 1;
  runtimeId: CliRuntimeId;
  providerId: string;
  adapterId: string;
  source: RuntimeSource;
  path: string;
  version: string;
  capabilityFingerprint: string;
  capturedAt: string;
};
