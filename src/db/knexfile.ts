import knex, { type Knex } from 'knex';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = path.dirname(fileURLToPath(import.meta.url));

export function createKnexClient(connectionString: string): Knex {
  return knex({
    client: 'pg',
    connection: connectionString,
    migrations: {
      directory: path.join(currentDir, 'migrations'),
      extension: 'ts',
    },
  });
}
