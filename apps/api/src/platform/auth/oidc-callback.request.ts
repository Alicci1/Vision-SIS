import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';

// Bounds what a forged callback can make the API pass on. Codes from Microsoft Entra ID run to a few hundred
// characters; a request line is limited to 16 KiB by Node anyway.
const MAX_PARAMETER_LENGTH = 4096;

// The parameters below, in the order they are passed on to openid-client. Kept beside the class so they never differ.
const PARAMETERS = [
  'code',
  'state',
  'iss',
  'error',
  'error_description',
  'error_uri',
  'session_state',
  'scope',
  'authuser',
  'hd',
  'prompt',
] as const satisfies readonly (keyof OidcCallbackRequest)[];

/**
 * The provider's answer, as query parameters of the redirect back to the callback. The standard ones (RFC 6749
 * section 4.1.2: code, state, error, error_description, error_uri; RFC 9207: iss; OpenID Connect Session Management:
 * session_state), and those Google adds (scope, authuser, hd, prompt). Any other parameter is refused, as on every
 * route. Each is checked by openid-client, not here: this class only bounds them.
 */
export class OidcCallbackRequest {
  @ApiPropertyOptional({ type: String, description: 'The authorization code.' })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARAMETER_LENGTH)
  readonly code?: string;

  @ApiPropertyOptional({ type: String, description: 'The state the start sent.' })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARAMETER_LENGTH)
  readonly state?: string;

  @ApiPropertyOptional({ type: String, description: 'The issuer that answered (RFC 9207).' })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARAMETER_LENGTH)
  readonly iss?: string;

  @ApiPropertyOptional({
    type: String,
    description: 'Why the provider refused, for example access_denied.',
  })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARAMETER_LENGTH)
  readonly error?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARAMETER_LENGTH)
  readonly error_description?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARAMETER_LENGTH)
  readonly error_uri?: string;

  @ApiPropertyOptional({ type: String, description: 'Sent by Microsoft Entra ID.' })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARAMETER_LENGTH)
  readonly session_state?: string;

  @ApiPropertyOptional({ type: String, description: 'Sent by Google.' })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARAMETER_LENGTH)
  readonly scope?: string;

  @ApiPropertyOptional({ type: String, description: 'Sent by Google.' })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARAMETER_LENGTH)
  readonly authuser?: string;

  @ApiPropertyOptional({ type: String, description: 'Sent by Google.' })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARAMETER_LENGTH)
  readonly hd?: string;

  @ApiPropertyOptional({ type: String, description: 'Sent by Google.' })
  @IsOptional()
  @IsString()
  @MaxLength(MAX_PARAMETER_LENGTH)
  readonly prompt?: string;

  /** The answer's parameters, as openid-client reads them from the callback URL. */
  parameters(): URLSearchParams {
    const parameters = new URLSearchParams();
    for (const name of PARAMETERS) {
      const value = this[name];
      if (value !== undefined) {
        parameters.set(name, value);
      }
    }
    return parameters;
  }
}
