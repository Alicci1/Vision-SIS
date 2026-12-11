/** What decides whether a session must pass multi-factor sign-in. */
export interface MfaRequirement {
  /** The membership at the session's school requires it. A stand-in until Task 9 reads the member's roles. */
  readonly membershipRequiresMfa: boolean;
  /** The account has confirmed an enrolment. */
  readonly accountEnrolled: boolean;
}

/**
 * True when a session must pass multi-factor sign-in: its membership requires it, or its account has confirmed an
 * enrolment, so a person who set up a second factor is asked for it at every school, required there or not. The sign-in
 * and the AuthGuard both decide with this, so they never disagree.
 */
export function isMfaRequired(requirement: MfaRequirement): boolean {
  return requirement.membershipRequiresMfa || requirement.accountEnrolled;
}
