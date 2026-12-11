import { randomBytes } from 'node:crypto';
import { argon2id, hash, verify } from 'argon2';

// The argon2 library's own defaults, written down so that an upgrade cannot lower them unnoticed:
// 64 MiB, 3 passes, 4 lanes. OWASP's minimum for argon2id is 19 MiB, 2 passes, 1 lane.
const HASH_OPTIONS = { type: argon2id, memoryCost: 65_536, timeCost: 3, parallelism: 4 } as const;
const DUMMY_PASSWORD_BYTES = 32;

/** Hashes and checks passwords. The app's provider is Argon2PasswordHasher. */
export abstract class PasswordHasher {
  /** The hash to store for a password. */
  abstract hash(password: string): Promise<string>;

  /**
   * True when the password matches the stored hash. With no stored hash it still does the work of a check and
   * returns false, so a caller with no account to check spends the same time as one with a wrong password.
   */
  abstract verify(storedHash: string | null, password: string): Promise<boolean>;
}

/** Hashes and checks passwords with argon2id. */
export class Argon2PasswordHasher extends PasswordHasher {
  private constructor(private readonly dummyHash: string) {
    super();
  }

  /** A hasher with its dummy hash made, at the same cost as every stored hash. */
  static async create(): Promise<Argon2PasswordHasher> {
    const dummyHash = await hash(randomBytes(DUMMY_PASSWORD_BYTES), HASH_OPTIONS);
    return new Argon2PasswordHasher(dummyHash);
  }

  /** The argon2id hash in PHC string format, with its own random salt. */
  override async hash(password: string): Promise<string> {
    return hash(password, HASH_OPTIONS);
  }

  /** With no stored hash, checks the password against a dummy hash of a random secret, then returns false. */
  override async verify(storedHash: string | null, password: string): Promise<boolean> {
    if (storedHash === null) {
      await verify(this.dummyHash, password);
      return false;
    }
    return verify(storedHash, password);
  }
}
