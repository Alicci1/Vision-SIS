import { describe, expect, it } from 'vitest';
import { parseBranding } from '../src/platform/tenancy/branding';

const LOGO = 'https://cci.example.edu/logo.svg';
const COLOUR = '#0c6b68';

describe('parseBranding', () => {
  it('reads a logo and a primary colour', () => {
    expect(parseBranding({ logoUrl: LOGO, primaryColor: COLOUR })).toEqual({
      logoUrl: LOGO,
      primaryColor: COLOUR,
    });
  });

  it('gives null for a field that is not set', () => {
    expect(parseBranding({})).toEqual({ logoUrl: null, primaryColor: null });
    expect(parseBranding({ primaryColor: COLOUR })).toEqual({
      logoUrl: null,
      primaryColor: COLOUR,
    });
  });

  it('ignores stored keys it does not know', () => {
    expect(parseBranding({ logoUrl: LOGO, motto: 'Learn' })).toEqual({
      logoUrl: LOGO,
      primaryColor: null,
    });
  });

  it.each([
    'javascript:alert(1)',
    'data:image/svg+xml,<svg/>',
    'ftp://cci.example.edu/logo.svg',
    '/logo.svg',
    'logo.svg',
    42,
    null,
  ])('gives a null logo for %j and keeps the colour', (logoUrl) => {
    expect(parseBranding({ logoUrl, primaryColor: COLOUR })).toEqual({
      logoUrl: null,
      primaryColor: COLOUR,
    });
  });

  it.each(['teal', '#fff', '#0c6b6', '#0c6b688', '0c6b68', ' #0c6b68', '#0g6b68', 42, null])(
    'gives a null colour for %j and keeps the logo',
    (primaryColor) => {
      expect(parseBranding({ logoUrl: LOGO, primaryColor })).toEqual({
        logoUrl: LOGO,
        primaryColor: null,
      });
    },
  );

  it.each([null, 'branding', 42, [LOGO, COLOUR]])(
    'gives nulls for %j, which is not an object',
    (stored) => {
      expect(parseBranding(stored)).toEqual({ logoUrl: null, primaryColor: null });
    },
  );
});
