// Which routes a session may use before it passes a required multi-factor sign-in: exactly enrolment, verification
// and sign-out. A mark anywhere else would let someone holding only the password in there, so adding one must be a
// change to this test, made on purpose. The routes are listed from the app itself, so a new route is seen here too.
import { RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryModule, DiscoveryService, Reflector } from '@nestjs/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_PREFIX } from '../src/app.module';
import { isAllowedBeforeMfa } from '../src/platform/auth/allow-before-mfa';
import { startAuthFixture, type AuthFixture } from './helpers/auth';

const MARKED_ROUTES = [
  'POST /api/v1/auth/mfa/enroll',
  'POST /api/v1/auth/mfa/verify',
  'POST /api/v1/auth/sign-out',
];
const UNMARKED_ROUTES = [
  'GET /api/v1/auth/me',
  'POST /api/v1/auth/sign-in',
  'GET /api/v1/branding',
];
// What the router logs for each route it maps, such as "Mapped {/api/v1/auth/me, GET} route".
const MAPPED_ROUTE_LOG = /^Mapped \{([^,]+), ([A-Z]+)\}/;

/** A route as "METHOD /path", and whether its handler carries AllowBeforeMfa. */
interface ListedRoute {
  readonly route: string;
  readonly marked: boolean;
}

/** A path from its parts, each with or without slashes, under one leading slash. */
function joinPath(parts: readonly string[]): string {
  return `/${parts
    .flatMap((part) => part.split('/'))
    .filter((segment) => segment !== '')
    .join('/')}`;
}

/** The one path a controller or handler declares. */
function declaredPath(value: unknown): string {
  if (typeof value !== 'string') {
    throw new Error('Expected one path per controller and per route');
  }
  return value;
}

/** Every route of every controller the app has, read from the routes' own metadata. */
function listRoutes(discovery: DiscoveryService, reflector: Reflector): ListedRoute[] {
  const routes: ListedRoute[] = [];
  for (const { metatype } of discovery.getControllers()) {
    if (metatype === null) {
      continue;
    }
    const base = declaredPath(reflector.get<unknown>(PATH_METADATA, metatype));
    const prototype: unknown = metatype.prototype;
    if (typeof prototype !== 'object' || prototype === null) {
      continue;
    }
    for (const name of Object.getOwnPropertyNames(prototype)) {
      const handler: unknown = Object.getOwnPropertyDescriptor(prototype, name)?.value;
      if (typeof handler !== 'function') {
        continue;
      }
      const method = reflector.get<unknown>(METHOD_METADATA, handler);
      if (typeof method !== 'number') {
        continue;
      }
      const path = joinPath([
        API_PREFIX,
        base,
        declaredPath(reflector.get<unknown>(PATH_METADATA, handler)),
      ]);
      routes.push({
        route: `${String(RequestMethod[method])} ${path}`,
        marked: isAllowedBeforeMfa(reflector, handler),
      });
    }
  }
  return routes;
}

describe('routes open before multi-factor sign-in', () => {
  let fx: AuthFixture;

  beforeAll(async () => {
    fx = await startAuthFixture([DiscoveryModule]);
  });

  afterAll(async () => {
    await fx.close();
  });

  it('marks exactly enrolment, verification and sign-out, of every route the app serves', () => {
    const routes = listRoutes(fx.app.get(DiscoveryService), fx.app.get(Reflector));
    // The list is every route the router mapped, no more and no fewer.
    const mapped = fx.app.logger.entries.flatMap(({ text }) => {
      const match = MAPPED_ROUTE_LOG.exec(text);
      return match === null ? [] : [`${match[2] ?? ''} ${match[1] ?? ''}`];
    });
    expect(routes.map(({ route }) => route).sort()).toEqual(mapped.sort());
    expect(mapped).toEqual(expect.arrayContaining([...MARKED_ROUTES, ...UNMARKED_ROUTES]));
    const marked = routes.filter((route) => route.marked).map(({ route }) => route);
    expect(marked.sort()).toEqual(MARKED_ROUTES);
  });
});
