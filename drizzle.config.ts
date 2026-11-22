import { defineConfig } from 'drizzle-kit';

export default defineConfig({
  schema: './server/adapters/db/schema.ts',
  out: './server/drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env['DATABASE_URL'] ?? 'postgresql://taskoid:taskoid@localhost:46354/taskoid',
  },
});
