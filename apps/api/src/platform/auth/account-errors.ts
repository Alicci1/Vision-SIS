import { PASSWORD_POLICY_MESSAGES, type PasswordPolicyFailure } from './password-policy';

/** The account an AccountService change names does not exist. */
export class AccountNotFoundError extends Error {
  constructor(options?: ErrorOptions) {
    super('Account not found', options);
    this.name = 'AccountNotFoundError';
  }
}

/** A new password breaks the password policy. The message says why; it never holds the password. */
export class PasswordPolicyError extends Error {
  constructor(readonly failure: PasswordPolicyFailure) {
    super(PASSWORD_POLICY_MESSAGES[failure]);
    this.name = 'PasswordPolicyError';
  }
}
