import type { SystemDb } from '../db/system-db';
import { parseInstitutionId } from '../ids';
import { parseBranding } from './branding';
import { matchHost, parseHostHeader } from './host';
import type { Institution, InstitutionStatus } from './institution';

const ACTIVE_STATUS: InstitutionStatus = 'active';

/** The institution a request is for, and the hostname it was reached at. */
export interface ResolvedInstitution {
  readonly institution: Institution;
  /** The Host header as checked here: a lowercase hostname with no port, at which the institution is active. */
  readonly hostname: string;
}

/** Finds the institution a request is for from its Host header. There is no default institution. */
export class InstitutionResolver {
  constructor(
    private readonly systemDb: SystemDb,
    private readonly baseDomain: string,
  ) {}

  /**
   * The active institution reached at this Host header: `<slug>.<base domain>` or an exact custom domain, with the
   * hostname it was reached at. Null for every other header, so the caller answers 404.
   */
  async resolve(hostHeader: string | undefined): Promise<ResolvedInstitution | null> {
    const hostname = parseHostHeader(hostHeader);
    if (hostname === null) {
      return null;
    }
    const match = matchHost(hostname, this.baseDomain);
    if (match === null) {
      return null;
    }
    // The institution table is global, so the lookup runs through SystemDb before any institution is known.
    const row = await this.systemDb.run((trx) => {
      const active = trx
        .selectFrom('platform.institution')
        .select(['id', 'slug', 'name', 'locale', 'branding'])
        .where('status', '=', ACTIVE_STATUS);
      const found =
        match.kind === 'slug'
          ? active.where('slug', '=', match.slug)
          : active.where('custom_domain', '=', match.domain);
      return found.executeTakeFirst();
    });
    if (row === undefined) {
      return null;
    }
    return {
      institution: {
        id: parseInstitutionId(row.id),
        slug: row.slug,
        name: row.name,
        locale: row.locale,
        branding: parseBranding(row.branding),
      },
      hostname,
    };
  }
}
