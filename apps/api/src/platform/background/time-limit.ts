import { CodedError } from './retry';

/**
 * How long one handler or job run may take: two minutes, below the job claim's five, so a run never outlives its claim.
 */
export const RUN_TIME_LIMIT_MS = 2 * 60_000;

/** A run that passed its time limit. Its transaction rolls back and the failure counts, as code timeout. */
export class RunTimeout extends CodedError {
  readonly code = 'timeout';

  constructor() {
    super('The run passed its time limit');
    this.name = 'RunTimeout';
  }
}

/**
 * What work gives, or a RunTimeout once limitMs have passed without it. Thrown inside the run's transaction, the timeout
 * rolls it back. The work itself is not stopped: what it does later with the run's context is refused, since that
 * context's transaction has ended.
 */
export async function withinTimeLimit<T>(work: Promise<T>, limitMs: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const expiry = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new RunTimeout());
    }, limitMs);
  });
  try {
    return await Promise.race([work, expiry]);
  } finally {
    clearTimeout(timer);
  }
}
