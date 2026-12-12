// Who may use the file routes (Task 13, R9). Uploading needs platform.file.write and getting a URL platform.file.read,
// both institution-wide: a campus-scoped grant does not count yet. A caller without a session gets 401. The uploader is
// recorded on the row and in the audit log; an operator under a support grant holds both keys, and its uploads are
// recorded as its account and audited as operator:<id>, so the school sees them.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assignRole,
  createRole,
  errorOf,
  FORBIDDEN,
  memberWith,
  signedInWith,
} from './helpers/access';
import { loggedChanges, TENANT_LOG } from './helpers/audit-log';
import { CCI_HOST, signIn } from './helpers/auth';
import { startFileFixture, type FileFixture } from './helpers/file-stores';
import {
  allFileRows,
  downloadUrlOf,
  fileApi,
  fileRowOf,
  institutionFile,
  inventedBytes,
  uploadedIdOf,
} from './helpers/files';
import {
  createOperator,
  giveGrant,
  grantApi,
  signInOperator,
  UNAUTHORIZED,
} from './helpers/operator';
import { createCampus, ctxFor } from './helpers/tenancy';

const READ = 'platform.file.read';
const WRITE = 'platform.file.write';

describe('who may use the file routes', () => {
  let ff: FileFixture;
  let stored: string;

  beforeAll(async () => {
    ff = await startFileFixture('local');
    stored = uploadedIdOf(
      await ff.cci.upload(inventedBytes(8), institutionFile(ff.fx.cci)).expect(201),
    );
  });

  afterAll(async () => {
    await ff.close();
  });

  it('answers 401 to a caller without a session', async () => {
    const anonymous = fileApi(ff.fx.api, CCI_HOST, '');
    const rows = await allFileRows(ff.fx);
    expect(
      errorOf(await anonymous.upload(inventedBytes(8), institutionFile(ff.fx.cci)).expect(401)),
    ).toEqual(UNAUTHORIZED);
    expect(errorOf(await anonymous.url(stored).expect(401))).toEqual(UNAUTHORIZED);
    expect(await allFileRows(ff.fx)).toEqual(rows);
  });

  it('needs platform.file.write institution-wide to upload, and platform.file.read to get a URL', async () => {
    const reader = await signedInWith(ff.fx, {
      institution: ff.fx.cci,
      host: CCI_HOST,
      permissions: [READ],
    });
    const writer = await signedInWith(ff.fx, {
      institution: ff.fx.cci,
      host: CCI_HOST,
      permissions: [WRITE],
    });
    const campus = await createCampus(ff.fx.tenantDb, ctxFor(ff.fx.cci), 'Invented campus');
    const scoped = await memberWith(ff.fx, ff.fx.cci, []);
    await assignRole(ff.fx, {
      institution: ff.fx.cci,
      account: scoped,
      roleId: await createRole(ff.fx, ff.fx.cci, { permissions: [READ, WRITE] }),
      scope: { type: 'campus', campusId: campus },
    });
    const readers = fileApi(ff.fx.api, CCI_HOST, reader.cookie);
    const writers = fileApi(ff.fx.api, CCI_HOST, writer.cookie);
    const campusOnly = fileApi(ff.fx.api, CCI_HOST, await signIn(ff.fx.api, CCI_HOST, scoped));
    const campusFile = institutionFile(ff.fx.cci, { ownerType: 'campus', ownerId: campus });
    const rows = await allFileRows(ff.fx);
    expect(
      errorOf(await readers.upload(inventedBytes(8), institutionFile(ff.fx.cci)).expect(403)),
    ).toEqual(FORBIDDEN);
    expect(errorOf(await campusOnly.upload(inventedBytes(8), campusFile).expect(403))).toEqual(
      FORBIDDEN,
    );
    expect(await allFileRows(ff.fx)).toEqual(rows);
    expect(errorOf(await writers.url(stored).expect(403))).toEqual(FORBIDDEN);
    expect(errorOf(await campusOnly.url(stored).expect(403))).toEqual(FORBIDDEN);
    const written = uploadedIdOf(
      await writers.upload(inventedBytes(8), institutionFile(ff.fx.cci)).expect(201),
    );
    downloadUrlOf(await readers.url(written).expect(200));
  });

  it('records the uploading member on the row and audits the upload under their account', async () => {
    const id = uploadedIdOf(
      await ff.cci.upload(inventedBytes(8), institutionFile(ff.fx.cci)).expect(201),
    );
    expect((await fileRowOf(ff.fx, id)).uploaded_by).toBe(ff.cciMember.id);
    const entries = await loggedChanges(
      ff.fx.testDb.adminUrl,
      TENANT_LOG,
      'platform.file_object',
      id,
    );
    expect(entries.map((entry) => [entry.action, entry.actor])).toEqual([
      ['insert', `account:${ff.cciMember.id}`],
      ['update', `account:${ff.cciMember.id}`],
    ]);
  });

  it('lets an operator under a support grant upload and get a URL, recorded as its account and audited as operator:<id>', async () => {
    const admin = await signedInWith(ff.fx, {
      institution: ff.fx.cci,
      host: CCI_HOST,
      permissions: ['platform.institution.manage'],
    });
    const operator = await createOperator(ff.fx);
    await giveGrant(grantApi(ff.fx.api, CCI_HOST, admin.cookie), operator, 2);
    const operatorFiles = fileApi(
      ff.fx.api,
      CCI_HOST,
      await signInOperator(ff.fx, CCI_HOST, operator),
    );
    const bytes = inventedBytes(24);
    const id = uploadedIdOf(
      await operatorFiles.upload(bytes, institutionFile(ff.fx.cci)).expect(201),
    );
    expect((await fileRowOf(ff.fx, id)).uploaded_by).toBe(operator.id);
    const entries = await loggedChanges(
      ff.fx.testDb.adminUrl,
      TENANT_LOG,
      'platform.file_object',
      id,
    );
    expect(entries.map((entry) => [entry.action, entry.actor])).toEqual([
      ['insert', `operator:${operator.id}`],
      ['update', `operator:${operator.id}`],
    ]);
    const { url } = downloadUrlOf(await operatorFiles.url(id).expect(200));
    const downloaded = await ff.download(url);
    expect(downloaded.status).toBe(200);
    expect(downloaded.body.equals(bytes)).toBe(true);
  });
});
