/** What decides whether a session must pass multi-factor sign-in. */
export interface MfaRequirement {
  /** A live role the member holds at the session's school, through a live assignment, requires it. */
  readonly rolesRequireMfa: boolean;
  /** The account has confirmed an enrolment. */
  readonly accountEnrolled: boolean;
  /** The session is an operator's, under a support grant: it always requires it, whatever roles exist. */
  readonly underSupportGrant: boolean;
}

/**
 * True when a session must pass multi-factor sign-in: it is an operator's under a support grant, or a role the member
 * holds there requires it, or the account has confirmed an enrolment, so a person who set up a second factor is asked
 * for it at every school, required there or not. The sign-in and the AuthGuard both decide with this, so they never
 * disagree.
 */
export function isMfaRequired(requirement: MfaRequirement): boolean {
  return (
    requirement.underSupportGrant || requirement.rolesRequireMfa || requirement.accountEnrolled
  );
}
