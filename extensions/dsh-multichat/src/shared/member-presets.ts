import type { MemberConfiguration } from '../../vendor/metacode/server/providers/memberAdmission.js';
import type { Permission } from './contracts.js';

/** A reusable configuration, never a running member, conversation or grant. */
export type MemberPresetInput = {
  engine: string;
  label: string;
  permission: Permission;
  configuration: MemberConfiguration;
};
export type MemberPreset = MemberPresetInput & { id: string; createdAt: string; updatedAt: string };
