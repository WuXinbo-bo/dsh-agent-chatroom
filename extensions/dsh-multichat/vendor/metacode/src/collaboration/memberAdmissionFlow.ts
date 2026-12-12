import type { MemberVerification } from '../../server/providers/memberAdmission';

/** One user action: use current evidence or check the connection, then commit. */
export async function completeMemberAdmission(input: {
  signal: AbortSignal;
  verification?: MemberVerification;
  verify(signal: AbortSignal): Promise<MemberVerification>;
  verified(value: MemberVerification): void;
  save(value: MemberVerification): Promise<boolean>;
}) {
  input.signal.throwIfAborted();
  const verification = input.verification && Date.parse(input.verification.expiresAt) > Date.now()
    ? input.verification : await input.verify(input.signal);
  input.signal.throwIfAborted();
  input.verified(verification);
  // Configuration edits or closing the form may cancel while a check settles.
  input.signal.throwIfAborted();
  return input.save(verification);
}
