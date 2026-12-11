import { z } from 'zod';

// The schema of the branding jsonb column. Each field is optional; anything else stored there is ignored.
const storedBrandingSchema = z.record(z.string(), z.unknown());
// An absolute http or https address, so a stored javascript: or data: address never reaches the page.
const logoUrlSchema = z.httpUrl();
const primaryColorSchema = z.string().regex(/^#[0-9a-f]{6}$/i, 'must be a colour like #0c6b68');

/**
 * An institution's look. A field is null when it is not set or the stored value is not valid,
 * and the web app then uses its default: no logo, and its own primary colour.
 */
export interface Branding {
  /** Absolute http or https address of the logo. */
  readonly logoUrl: string | null;
  /** Primary colour as #rrggbb. */
  readonly primaryColor: string | null;
}

function valueOrNull<T>(schema: z.ZodType<T>, value: unknown): T | null {
  const result = schema.safeParse(value);
  return result.success ? result.data : null;
}

/** Reads the stored branding column. Never throws: each missing or invalid field becomes null on its own. */
export function parseBranding(stored: unknown): Branding {
  const parsed = storedBrandingSchema.safeParse(stored);
  const fields: Record<string, unknown> = parsed.success ? parsed.data : {};
  return {
    logoUrl: valueOrNull(logoUrlSchema, fields['logoUrl']),
    primaryColor: valueOrNull(primaryColorSchema, fields['primaryColor']),
  };
}
