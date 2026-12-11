import { ApiProperty } from '@nestjs/swagger';
import type { FieldsOf } from '../http/fields-of';

/** Where a support grant stands now: lasting, ended early by revocation, or at its end. */
export const SUPPORT_GRANT_STATUSES = ['active', 'revoked', 'expired'] as const;
export type SupportGrantStatus = (typeof SUPPORT_GRANT_STATUSES)[number];

/** A support grant the institution gave an operator account. */
export class SupportGrantResponse {
  @ApiProperty({ type: String, format: 'uuid' })
  readonly id: string;

  @ApiProperty({ type: String, example: 'support@operator.example.test' })
  readonly operatorEmail: string;

  @ApiProperty({ type: String, format: 'date-time' })
  readonly createdAt: string;

  @ApiProperty({ type: String, format: 'date-time', description: 'When the grant ends.' })
  readonly expiresAt: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'When the grant was revoked, or null.',
  })
  readonly revokedAt: string | null;

  @ApiProperty({ type: String, enum: SUPPORT_GRANT_STATUSES })
  readonly status: SupportGrantStatus;

  constructor(body: FieldsOf<SupportGrantResponse>) {
    this.id = body.id;
    this.operatorEmail = body.operatorEmail;
    this.createdAt = body.createdAt;
    this.expiresAt = body.expiresAt;
    this.revokedAt = body.revokedAt;
    this.status = body.status;
  }
}

/** The institution's support grants, newest first. */
export class SupportGrantListResponse {
  @ApiProperty({ type: () => [SupportGrantResponse] })
  readonly grants: readonly SupportGrantResponse[];

  constructor(body: FieldsOf<SupportGrantListResponse>) {
    this.grants = body.grants;
  }
}
