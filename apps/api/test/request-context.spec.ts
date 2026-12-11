import { randomUUID } from 'node:crypto';
import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { describe, expect, it } from 'vitest';
import { parseInstitutionId } from '../src/platform/ids';
import type { Institution } from '../src/platform/tenancy/institution';
import {
  attachInstitution,
  getContext,
  getInstitution,
} from '../src/platform/tenancy/request-context';

function newRequest(): IncomingMessage {
  return new IncomingMessage(new Socket());
}

function buildTestInstitution(): Institution {
  return {
    id: parseInstitutionId(randomUUID()),
    slug: 'cci',
    name: 'CCI',
    locale: 'en-US',
    branding: { logoUrl: null, primaryColor: null },
  };
}

describe('request context', () => {
  it('gives the resolved institution and an anonymous context for it', () => {
    const req = newRequest();
    const institution = buildTestInstitution();
    attachInstitution(req, institution);
    expect(getInstitution(req)).toBe(institution);
    expect(getContext(req)).toEqual({
      institutionId: institution.id,
      accountId: null,
      actor: 'anonymous',
    });
  });

  it('keeps each request to its own institution', () => {
    const first = newRequest();
    const second = newRequest();
    const a = buildTestInstitution();
    const b = buildTestInstitution();
    attachInstitution(first, a);
    attachInstitution(second, b);
    expect(getContext(first).institutionId).toBe(a.id);
    expect(getContext(second).institutionId).toBe(b.id);
  });

  it('refuses to answer for a request whose institution was never resolved', () => {
    const req = newRequest();
    expect(() => getInstitution(req)).toThrow(/no institution/i);
    expect(() => getContext(req)).toThrow(/no institution/i);
  });
});
