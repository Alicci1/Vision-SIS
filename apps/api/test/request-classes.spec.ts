// class-transformer builds a request class by calling its constructor with no arguments and then copying the body
// onto it, so every request class must build without arguments. Every export of a *.request.ts file is a request
// class, and every one of them is checked here.
import type { ImportGlobFunction } from 'vite/types/importGlob.d.ts';
import { describe, expect, it } from 'vitest';

// Types only import.meta.glob, the one Vite feature the tests use. The API's TypeScript program holds src and test,
// and vite/client would give all of it import.meta.env, typed with any, and Vite's asset module types.
declare global {
  interface ImportMeta {
    readonly glob: ImportGlobFunction;
  }
}

const requestModules = import.meta.glob<Record<string, unknown>>('../src/**/*.request.ts', {
  eager: true,
});

const requestExports = Object.entries(requestModules).flatMap(([file, exports]) =>
  Object.entries(exports).map(([name, value]) => ({ label: `${name} in ${file}`, value })),
);

describe('request classes', () => {
  it('are discovered', () => {
    expect(requestExports.map((entry) => entry.label)).toContain(
      'SignInRequest in ../src/platform/auth/sign-in.request.ts',
    );
  });

  it.each(requestExports)('$label builds with no arguments', ({ value }) => {
    expect(typeof value).toBe('function');
    if (typeof value === 'function') {
      expect(() => {
        Reflect.construct(value, []);
      }).not.toThrow();
    }
  });
});
