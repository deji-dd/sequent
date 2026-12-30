/**
 * Drizzle migrations are the single source of truth for schema changes.
 *
 * Older builds applied an in-code `MIGRATIONS` array and recorded versions in
 * `schema_migrations`. Those two migrations describe exactly the same schema as
 * Drizzle journal entries 0 and 1, so an existing database is baselined in
 * Drizzle's journal and only genuinely new migrations are executed. Fresh
 * databases just run the complete Drizzle journal.
 *
 * `db:migrate` and application boot both call this function.
 */
import path from 'node:path';

import { readMigrationFiles } from 'drizzle-orm/migrator';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';

const MIGRATIONS_FOLDER = path.resolve(import.meta.dir, '../../drizzle');

/** Legacy in-code version -> Drizzle journal index. */
const LEGACY_VERSION_TO_JOURNAL_INDEX: Record<number, number> = {
  1: 0, // initial_schema      == 0000_kind_risque
  2: 1, // event uniqueness    == 0001_strange_scorpion
};

async function relationExists(client: any, qualifiedName: string): Promise<boolean> {
  const rows = await client.unsafe(`SELECT to_regclass('${qualifiedName}') AS name`);
  return Boolean(rows[0]?.name);
}

async function readAppliedTimestamps(client: any): Promise<Set<number>> {
  if (!(await relationExists(client, 'drizzle.__drizzle_migrations'))) return new Set<number>();
  const rows = await client.unsafe(
    `SELECT "created_at" FROM drizzle.__drizzle_migrations ORDER BY "created_at" ASC`
  );
  return new Set<number>(
    (rows as Array<{ created_at: string | number | bigint }>).map((row) => Number(row.created_at))
  );
}

/**
 * Translate the legacy `schema_migrations` bookkeeping into Drizzle journal
 * rows once, so the official migrator can take over without re-running DDL.
 */
async function baselineLegacyState(
  client: any,
  migrations: ReturnType<typeof readMigrationFiles>
): Promise<void> {
  if (!(await relationExists(client, 'public.schema_migrations'))) return;

  const legacyRows = await client.unsafe(
    `SELECT "version" FROM "schema_migrations" ORDER BY "version" ASC`
  );
  if (legacyRows.length === 0) return;

  // Never touch a journal that Drizzle has already written to.
  if ((await readAppliedTimestamps(client)).size > 0) return;

  const highestLegacyVersion = Math.max(
    ...(legacyRows as Array<{ version: number }>).map((row) => Number(row.version))
  );
  const highestJournalIndex = LEGACY_VERSION_TO_JOURNAL_INDEX[highestLegacyVersion];
  if (highestJournalIndex === undefined) {
    throw new Error(
      `[Sequent Migrate] Unknown legacy schema_migrations version ${highestLegacyVersion}; refusing to guess a Drizzle baseline.`
    );
  }

  await client.unsafe(`CREATE SCHEMA IF NOT EXISTS "drizzle"`);
  await client.unsafe(`
    CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (
      "id" SERIAL PRIMARY KEY,
      "hash" text NOT NULL,
      "created_at" bigint
    );
  `);

  for (let index = 0; index <= highestJournalIndex; index++) {
    const migration = migrations[index];
    if (!migration) {
      throw new Error(
        `[Sequent Migrate] Legacy migration baseline index ${index} has no matching Drizzle migration file.`
      );
    }
    await client.unsafe(
      `INSERT INTO "drizzle"."__drizzle_migrations" ("hash", "created_at") VALUES ($1, $2)`,
      [migration.hash, migration.folderMillis]
    );
  }

  console.log(
    `[Sequent Migrate] Baselined legacy schema_migrations (v${highestLegacyVersion}) onto ${highestJournalIndex + 1} Drizzle migration(s).`
  );
}

/**
 * Applies all pending Drizzle migrations. Returns the indexes (into the Drizzle
 * journal) that were executed during this call.
 */
export async function applyMigrations(client: any): Promise<number[]> {
  const migrations = readMigrationFiles({ migrationsFolder: MIGRATIONS_FOLDER });
  await baselineLegacyState(client, migrations);

  const appliedBefore = await readAppliedTimestamps(client);
  await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
  const appliedAfter = await readAppliedTimestamps(client);

  return migrations
    .map((migration, index) => ({ index, when: migration.folderMillis }))
    .filter(({ when }) => appliedAfter.has(when) && !appliedBefore.has(when))
    .map(({ index }) => index);
}
