import { z } from 'zod';

const FILE_STORES = ['local', 's3'] as const;
const DEFAULT_BASE_DOMAIN = 'test.local';

/** An empty variable (as in .env.example) counts as not set. */
const optionalText = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().min(1).optional(),
);

const configSchema = z.object({
  DATABASE_URL: z.string().min(1),
  DATABASE_URL_MIGRATOR: z.string().min(1),
  BASE_DOMAIN: z.string().min(1).default(DEFAULT_BASE_DOMAIN),
  VISIONSIS_MASTER_KEY: z.string().min(1),
  FILE_STORE: z.enum(FILE_STORES).default('local'),
  S3_ENDPOINT: optionalText,
  S3_BUCKET: optionalText,
  S3_REGION: optionalText,
});

const migratorConfigSchema = configSchema.pick({ DATABASE_URL_MIGRATOR: true });

export type AppConfig = z.infer<typeof configSchema>;
export type MigratorConfig = z.infer<typeof migratorConfigSchema>;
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

/** The only place the process environment is read. Call once at start-up. */
export function readConfig(): AppConfig {
  return loadConfig(process.env);
}

/** The only other reader of the process environment: the migration command line. */
export function readMigratorConfig(): MigratorConfig {
  return loadMigratorConfig(process.env);
}
