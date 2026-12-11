import { ApiProperty } from '@nestjs/swagger';
import { PERMISSIONS } from '../access/permissions';
import type { FieldsOf } from '../http/fields-of';

/** The signed-in account. */
export class MeAccountResponse {
  @ApiProperty({ type: String, format: 'uuid' })
  readonly id: string;

  @ApiProperty({ type: String, example: 'ada@example.test' })
  readonly email: string;

  constructor(body: FieldsOf<MeAccountResponse>) {
    this.id = body.id;
    this.email = body.email;
  }
}

/** The institution the session belongs to: the one at the request's address. */
export class MeInstitutionResponse {
  @ApiProperty({ type: String, format: 'uuid' })
  readonly id: string;

  @ApiProperty({ type: String, example: 'cci' })
  readonly slug: string;

  @ApiProperty({ type: String, example: 'CCI' })
  readonly name: string;

  constructor(body: FieldsOf<MeInstitutionResponse>) {
    this.id = body.id;
    this.slug = body.slug;
    this.name = body.name;
  }
}

/** Who is signed in, where, and what they may do there. */
export class MeResponse {
  @ApiProperty({ type: () => MeAccountResponse })
  readonly account: MeAccountResponse;

  @ApiProperty({ type: () => MeInstitutionResponse })
  readonly institution: MeInstitutionResponse;

  @ApiProperty({
    type: [String],
    enum: PERMISSIONS,
    description:
      'Permission keys the account holds at this institution, at any scope (institution, campus or own), each once, in code-point order.',
  })
  readonly permissions: readonly string[];

  constructor(body: FieldsOf<MeResponse>) {
    this.account = body.account;
    this.institution = body.institution;
    this.permissions = body.permissions;
  }
}
