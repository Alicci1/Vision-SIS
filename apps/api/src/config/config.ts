import { z } from 'zod';
import { MASTER_KEY_BYTES, MasterKey } from '../platform/crypto/master-key';
import { isHostname } from '../platform/tenancy/host';

const FILE_STORES = ['local', 's3'] as const;
const FLAG_VALUES = ['true', 'false'] as const;
// The only environments where a plain-HTTP identity provider may be allowed: never production, and never one that is
// unnamed, so a deployment that forgets NODE_ENV cannot turn it on.
const INSECURE_ISSUER_ENVIRONMENTS: readonly string[] = ['test', 'development'];
const DEFAULT_BASE_DOMAIN = 'test.local';
// Relative to the directory the API starts in. .gitignore ignores every .data directory.
const DEFAULT_FILE_STORE_DIR = '.data/files';
const DEFAULT_PORT = 3000;
const MIN_PORT = 1;
const MAX_PORT = 65_535;

/** An empty variable (as in .env.example) counts as not set. */
function emptyAsUnset(value: unknown): unknown {
  return value === '' ? undefined : value;
}

const optionalText = z.preprocess(emptyAsUnset, z.string().min(1).optional());

// Request hosts are compared with it exactly, so it is held the way they are: a lowercase hostname.
const baseDomain = z
  .string()
  .toLowerCase()
  .refine(isHostname, 'must be a hostname such as test.local, with no port and no trailing dot');

// An on/off setting written exactly true or false; unset or empty is off.
const flag = z
  .preprocess(emptyAsUnset, z.enum(FLAG_VALUES).default('false'))
  .transform((value) => value === 'true');

const port = z.preprocess(
  emptyAsUnset,
  z.coerce.number().int().min(MIN_PORT).max(MAX_PORT).default(DEFAULT_PORT),
);

const MASTER_KEY_FORMAT = `must be base64 of exactly ${String(MASTER_KEY_BYTES)} bytes, as printed by openssl rand -base64 32`;

// Decoded here, so a wrong key stops the app at start-up, and the config holds a MasterKey that never prints its bytes.
const masterKey = z.string().transform((text, ctx) => {
  const key = MasterKey.fromBase64(text);
  if (key === null) {
    // The message never repeats the value: it is a secret.
    ctx.addIssue({ code: 'custom', message: MASTER_KEY_FORMAT });
    return z.NEVER;
  }
  return key;
});

const baseSchema = z.object({
  DATABASE_URL: z.string().min(1),
  DATABASE_URL_MIGRATOR: z.string().min(1),
  BASE_DOMAIN: baseDomain.default(DEFAULT_BASE_DOMAIN),
  PORT: port,
  VISIONSIS_MASTER_KEY: masterKey,
  FILE_STORE: z.enum(FILE_STORES).default('local'),
  /** Where the local file store keeps files. Read only when FILE_STORE is local. */
  FILE_STORE_DIR: z.preprocess(emptyAsUnset, z.string().min(1).default(DEFAULT_FILE_STORE_DIR)),
  /** The S3 store's endpoint; the AWS endpoint of S3_REGION when unset. */
  S3_ENDPOINT: optionalText,
  /** Needed when FILE_STORE is s3. */
  S3_BUCKET: optionalText,
  /** Needed when FILE_STORE is s3. */
  S3_REGION: optionalText,
  /** Addresses the bucket in the path rather than the host name, as most S3-compatible servers need. */
  S3_FORCE_PATH_STYLE: flag,
  /** Read only to decide whether OIDC_ALLOW_INSECURE_ISSUER may be on. */
  NODE_ENV: optionalText,
  /**
   * Lets a single sign-on provider whose issuer is plain http:// be used. Only tests turn it on, for the local mock
   * provider; refused unless NODE_ENV is test or development.
   */
  OIDC_ALLOW_INSECURE_ISSUER: flag,
});

const configSchema = baseSchema.superRefine((config, ctx) => {
  if (config.FILE_STORE === 's3') {
    for (const name of ['S3_BUCKET', 'S3_REGION'] as const) {
      if (config[name] === undefined) {
        ctx.addIssue({ code: 'custom', path: [name], message: 'is needed when FILE_STORE is s3' });
      }
    }
  }
  if (
    config.OIDC_ALLOW_INSECURE_ISSUER &&
    !INSECURE_ISSUER_ENVIRONMENTS.includes(config.NODE_ENV ?? '')
  ) {
    ctx.addIssue({
      code: 'custom',
      path: ['OIDC_ALLOW_INSECURE_ISSUER'],
      message: 'may be true only when NODE_ENV is test or development, never in production',
    });
  }
});

const migratorConfigSchema = baseSchema.pick({ DATABASE_URL_MIGRATOR: true });
// The operator command line connects as the table owner, prints links under the base domain, and makes data keys.
const operatorConfigSchema = baseSchema.pick({
  DATABASE_URL_MIGRATOR: true,
  BASE_DOMAIN: true,
  VISIONSIS_MASTER_KEY: true,
});

export type AppConfig = z.infer<typeof configSchema>;
export type MigratorConfig = z.infer<typeof migratorConfigSchema>;
export type OperatorConfig = z.infer<typeof operatorConfigSchema>;
export type EnvSource = Readonly<Record<string, string | undefined>>;

function describeIssues(error: z.ZodError): string {
  return error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');
}

/** Validates an environment source into the typed config. Throws with every problem listed. */
export function loadConfig(env: EnvSource): AppConfig {
  const result = configSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid configuration: ${describeIssues(result.error)}`);
  }
  return result.data;
}

/** The migration runner only needs the migrator connection. */
export function loadMigratorConfig(env: EnvSource): MigratorConfig {
  const result = migratorConfigSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid configuration: ${describeIssues(result.error)}`);
  }
  return result.data;
}

/** The operator command line needs the owner connection, the base domain and the master key. */
export function loadOperatorConfig(env: EnvSource): OperatorConfig {
  const result = operatorConfigSchema.safeParse(env);
  if (!result.success) {
    throw new Error(`Invalid configuration: ${describeIssues(result.error)}`);
  }
  return result.data;
}

/** The only place the process environment is read. Call once at start-up. */
export function readConfig(): AppConfig {
  return loadConfig(process.env);
}

/** The only other reader of the process environment: the migration command line. */
export function readMigratorConfig(): MigratorConfig {
  return loadMigratorConfig(process.env);
}

/** The operator command line's reader of the process environment. */
export function readOperatorConfig(): OperatorConfig {
  return loadOperatorConfig(process.env);
}
