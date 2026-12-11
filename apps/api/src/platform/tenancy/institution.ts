import type { InstitutionId } from '../ids';
import type { Branding } from './branding';

/** The statuses an institution can have. Only an active institution is reached at its address. */
export const INSTITUTION_STATUSES = ['active', 'suspended'] as const;
export type InstitutionStatus = (typeof INSTITUTION_STATUSES)[number];

/** The institution a request is for, as resolved from the address the request arrived at. */
export interface Institution {
  readonly id: InstitutionId;
  readonly slug: string;
  readonly name: string;
  readonly locale: string;
  readonly branding: Branding;
}
