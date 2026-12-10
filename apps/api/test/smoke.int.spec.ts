import { expect, it } from 'vitest';
import { query, startTestDb } from './helpers/db';

it('applies migrations and connects as the app role', async () => {
  const db = await startTestDb();
  const { rows } = await query(db.url, 'select current_user as u');
  expect(rows[0]?.['u']).toBe('visionsis_app');
  await db.stop();
});
