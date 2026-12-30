import type { AccountRole } from "../types/domain";

export type OtpRequest = { phone: string; role: AccountRole; name?: string };
export type OtpChallenge = { resendAt: number; testCode?: string; sentFor?: OtpRequest; sentUntil?: number };

export function hasSentOtpFor(challenge: OtpChallenge | undefined, request: OtpRequest, now = Date.now()) {
  const sentFor = challenge?.sentFor;
  return Boolean(sentFor && sentFor.phone === request.phone && sentFor.role === request.role
    && sentFor.name === request.name && (challenge?.sentUntil ?? 0) > now);
}

export const secondsUntilOtpRetry = (retryAt = 0, now = Date.now()) => Math.max(0, Math.ceil((retryAt - now) / 1000));
