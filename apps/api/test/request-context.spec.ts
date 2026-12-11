import { randomUUID } from 'node:crypto';
import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { describe, expect, it } from 'vitest';
import { parseAccountId, parseInstitutionId } from '../src/platform/ids';
import type { Institution } from '../src/platform/tenancy/institution';
import {
  attachAccount,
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

  it('runs the rest of a signed-in request as the account', () => {
    const req = newRequest();
    const institution = buildTestInstitution();
    const accountId = parseAccountId(randomUUID());
    attachInstitution(req, institution);
    attachAccount(req, accountId);
    expect(getInstitution(req)).toBe(institution);
    expect(getContext(req)).toEqual({
      institutionId: institution.id,
      accountId,
      actor: `account:${accountId}`,
    });
  });

  it('refuses to sign in a request whose institution was never resolved', () => {
    expect(() => {
      attachAccount(newRequest(), parseAccountId(randomUUID()));
    }).toThrow(/no institution/i);
  });
});
