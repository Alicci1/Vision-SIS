// An IANA name written as the database spells it: an area and one or more locations, each starting with a capital
// letter or a digit (America/Argentina/Buenos_Aires, Etc/GMT+5), or UTC. Refuses abbreviations (EST), offsets (+05:00)
// and names starting in the wrong case, which Intl would accept and quietly correct.
const IANA_NAME_PATTERN = /^(?:UTC|[A-Z][A-Za-z_-]*(?:\/[A-Z0-9][A-Za-z0-9_+-]*)+)$/;

/** The name the runtime's time zone database gives the zone, or null when it does not know the zone. */
function resolvedZone(zone: string): string | null {
  try {
    return new Intl.DateTimeFormat('en', { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/**
 * The canonical name of an IANA time zone written in its own spelling, such as America/Los_Angeles, as the runtime's
 * time zone database resolves it: America/LOS_ANGELES and US/Pacific both give America/Los_Angeles. Null for a name the
 * runtime does not know, or one that is not written as an IANA name. One zone is then always stored under one name.
 */
export function canonicalTimeZone(value: string): string | null {
  return IANA_NAME_PATTERN.test(value) ? resolvedZone(value) : null;
}
