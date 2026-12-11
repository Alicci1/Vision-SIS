// The operator command line refuses arguments it cannot use before it connects to anything: exit code 2, a usage line
// on standard error, nothing on standard output. What it accepts, it passes on as the command will store it.
import { describe, expect, it } from 'vitest';
import { parseOperatorArguments, type OperatorCommand } from '../src/cli/operator-arguments';
import { runOperatorCli } from '../src/cli/operator-cli';

const GOOD = {
  '--slug': 'pine',
  '--name': 'Pine College',
  '--time-zone': 'America/Los_Angeles',
  '--admin-email': 'head@pine.example.test',
};
type Flag = keyof typeof GOOD;

/** operator:create-institution with the good arguments, one of them changed. */
function createWith(flag: Flag, value: string): string[] {
  return [
    'operator:create-institution',
    ...Object.entries({ ...GOOD, [flag]: value }).flatMap(([name, given]) => [name, given]),
  ];
}

/** Runs the command line with a connection that must never be opened. */
async function usage(
  argv: readonly string[],
): Promise<{ code: number; out: string[]; err: string[] }> {
  const out: string[] = [];
  const err: string[] = [];
  const code = await runOperatorCli(argv, {
    output: {
      line: (text) => {
        out.push(text);
      },
      error: (text) => {
        err.push(text);
      },
    },
    connect: () => {
      throw new Error('The command line connected for arguments it should have refused');
    },
  });
  return { code, out, err };
}

/** The command the arguments ask for. Fails the test when they are refused. */
function commandOf(argv: readonly string[]): OperatorCommand {
  const parsed = parseOperatorArguments(argv);
  if (parsed.kind !== 'command') {
    throw new Error(`Expected the arguments to be accepted: ${parsed.reason}`);
  }
  return parsed.command;
}

describe('operator command line arguments', () => {
  it.each([
    ['no command', []],
    ['an unknown command', ['operator:delete-everything']],
    ['a missing flag', ['operator:create-institution', '--slug', 'pine', '--name', 'Pine']],
    ['an unknown flag', [...createWith('--slug', 'pine'), '--currency', 'EUR']],
    ['a flag given twice', [...createWith('--slug', 'pine'), '--slug', 'fir']],
    ['a flag without its value', [...createWith('--slug', 'pine').slice(0, -1)]],
    ['a positional argument', [...createWith('--slug', 'pine'), 'extra']],
    ['a slug with a capital letter', createWith('--slug', 'Pine')],
    ['a slug starting with a hyphen', createWith('--slug', '-pine')],
    ['a slug with an underscore', createWith('--slug', 'pine_college')],
    ['a slug of 64 characters', createWith('--slug', 'p'.repeat(64))],
    ['an empty name', createWith('--name', '   ')],
    ['a name with a control character', createWith('--name', 'Pine\u0007College')],
    ['an unknown time zone', createWith('--time-zone', 'Mars/Olympus')],
    ['a time zone in the wrong case', createWith('--time-zone', 'america/los_angeles')],
    ['a time zone that is an offset', createWith('--time-zone', '+05:00')],
    ['a time zone abbreviation', createWith('--time-zone', 'EST')],
    ['an email without @', createWith('--admin-email', 'head.pine.example.test')],
    ['an email with a space', createWith('--admin-email', 'head of@pine.example.test')],
    ['an email with a control character', createWith('--admin-email', 'head\u0001@pine.test')],
    ['an email of 255 characters', createWith('--admin-email', `${'h'.repeat(245)}@pine.test`)],
    ['a limit of 0', ['operator:global-audit', '--limit', '0']],
    ['a limit of 1001', ['operator:global-audit', '--limit', '1001']],
    ['a limit that is not a whole number', ['operator:global-audit', '--limit', '2.5']],
    ['a limit that is not a number', ['operator:global-audit', '--limit', 'ten']],
    ['a since that is not a moment', ['operator:global-audit', '--since', 'yesterday']],
    ['a since with no such month', ['operator:global-audit', '--since', '2026-13-01T00:00:00Z']],
    ['a reset without an email', ['operator:reset-mfa']],
    ['a reset of an email without @', ['operator:reset-mfa', '--email', 'ada.example.test']],
    ['a reset of two emails', ['operator:reset-mfa', '--email', 'a@x.test', '--email', 'b@x.test']],
    ['a reset with another flag', ['operator:reset-mfa', '--email', 'a@x.test', '--all']],
    ['an email with a zero-width space', createWith('--admin-email', 'head@pine.test\u200B')],
    ['an email with a right-to-left mark', createWith('--admin-email', 'head\u200F@pine.test')],
    ['an email with a soft hyphen', createWith('--admin-email', 'he\u00ADad@pine.test')],
    ['a name of 201 characters', createWith('--name', 'P'.repeat(201))],
    ['a name of 201 characters outside the BMP', createWith('--name', '😀'.repeat(201))],
    ['a name with a right-to-left override', createWith('--name', 'Pine \u202ECollege')],
    ['a name with a zero-width space', createWith('--name', 'Pine\u200BCollege')],
    ['a name with a NUL', createWith('--name', 'Pine\u0000College')],
    ['the reserved slug www', createWith('--slug', 'www')],
    ['the reserved slug api', createWith('--slug', 'api')],
    ['the reserved slug admin', createWith('--slug', 'admin')],
    ['the reserved slug app', createWith('--slug', 'app')],
    ['the reserved slug localhost', createWith('--slug', 'localhost')],
    ['the reserved slug mail', createWith('--slug', 'mail')],
    ['the reserved slug operator', createWith('--slug', 'operator')],
    ['a punycode slug', createWith('--slug', 'xn--pine-9ya')],
    ['a link without a slug', ['operator:issue-password-link', '--email', 'a@x.test']],
    ['a link without an email', ['operator:issue-password-link', '--slug', 'pine']],
    [
      'a link for a slug that is not one',
      ['operator:issue-password-link', '--slug', 'Pine', '--email', 'a@x.test'],
    ],
    [
      'a link for an email without @',
      ['operator:issue-password-link', '--slug', 'pine', '--email', 'a.x.test'],
    ],
    [
      'a link for an email with a format character',
      ['operator:issue-password-link', '--slug', 'pine', '--email', 'a\u2060@x.test'],
    ],
    [
      'a link for two emails',
      [
        'operator:issue-password-link',
        '--slug',
        'pine',
        '--email',
        'a@x.test',
        '--email',
        'b@x.test',
      ],
    ],
    [
      'a link with a positional argument',
      ['operator:issue-password-link', '--slug', 'pine', '--email', 'a@x.test', 'now'],
    ],
  ])('refuses %s with exit code 2, before connecting', async (_label, argv) => {
    const result = await usage(argv);
    expect(result.code).toBe(2);
    expect(result.out).toEqual([]);
    expect(result.err.length).toBeGreaterThan(0);
  });

  it('accepts every IANA area and location form it is given correctly', async () => {
    for (const zone of ['UTC', 'Asia/Kolkata', 'America/Argentina/Buenos_Aires', 'Etc/GMT+5']) {
      const result = await usage(createWith('--time-zone', zone));
      // Valid arguments get as far as connecting, which this test refuses.
      expect(result.err.join('\n')).toMatch(/connected for arguments/);
    }
  });

  it('accepts a reset of one email, as sign-in normalises it', async () => {
    const result = await usage(['operator:reset-mfa', '--email', '  Ada@Example.test ']);
    expect(result.err.join('\n')).toMatch(/connected for arguments/);
  });

  it.each([
    ['America/Los_Angeles', 'America/Los_Angeles'],
    ['America/LOS_ANGELES', 'America/Los_Angeles'],
    ['US/Pacific', 'America/Los_Angeles'],
    ['Etc/UTC', 'UTC'],
    ['UTC', 'UTC'],
  ])('passes on the time zone %s as the name Intl resolves, %s', (given, stored) => {
    expect(commandOf(createWith('--time-zone', given))).toMatchObject({
      kind: 'create-institution',
      institution: { timeZone: stored },
    });
  });

  it('accepts a name of 200 characters, counted as characters, and slugs that only contain a reserved word', () => {
    for (const name of ['P'.repeat(200), '😀'.repeat(200)]) {
      expect(commandOf(createWith('--name', name))).toMatchObject({ institution: { name } });
    }
    for (const slug of ['wwwschool', 'my-api', 'admins', 'xn-pine', 'mail-college']) {
      expect(commandOf(createWith('--slug', slug))).toMatchObject({ institution: { slug } });
    }
  });

  it('accepts a link for one email at one school, as sign-in normalises the email', () => {
    expect(
      commandOf([
        'operator:issue-password-link',
        '--slug',
        'pine',
        '--email',
        ' Ada@Example.test ',
      ]),
    ).toEqual({ kind: 'issue-password-link', slug: 'pine', email: 'ada@example.test' });
  });
});
