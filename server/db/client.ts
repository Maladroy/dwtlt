import pg from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema.ts';

const { Pool } = pg;

export type AppDatabase = NodePgDatabase<typeof schema>;

interface DbState {
  pool: pg.Pool;
  db: AppDatabase;
  schemaReady: Promise<void> | null;
}

let state: DbState | null = null;

function resolvePgConfig(): pg.PoolConfig | null {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (connectionString) {
    return {
      connectionString,
      max: Number(process.env.PG_POOL_MAX) || 12,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
    };
  }

  const host = (process.env.POSTGRES_HOST ?? process.env.PGHOST)?.trim();
  if (!host) {
    return null;
  }

  return {
    host,
    port: Number(process.env.POSTGRES_PORT ?? process.env.PGPORT) || 5432,
    user: (process.env.POSTGRES_USER ?? process.env.PGUSER ?? 'langson').trim(),
    password: process.env.POSTGRES_PASSWORD ?? process.env.PGPASSWORD ?? '',
    database: (process.env.POSTGRES_DB ?? process.env.PGDATABASE ?? 'tower_of_lang_son').trim(),
    max: Number(process.env.PG_POOL_MAX) || 12,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
    ssl:
      process.env.POSTGRES_SSL === 'true'
        ? { rejectUnauthorized: process.env.POSTGRES_SSL_REJECT_UNAUTHORIZED !== 'false' }
        : undefined,
  };
}

export function isPostgresConfigured(): boolean {
  return resolvePgConfig() !== null;
}

async function runSchemaMigration(pool: pg.Pool): Promise<void> {
  await pool.query(`
    SELECT pg_advisory_xact_lock(1639278405); -- serialize schema startup across workers

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      discord_id TEXT NOT NULL UNIQUE,
      username TEXT NOT NULL,
      accent_color TEXT NOT NULL DEFAULT '#ff5fa8',
      avatar_data_url TEXT,
      equipped_torso_id TEXT,
      equipped_head_id TEXT,
      elo INTEGER NOT NULL DEFAULT 500,
      peak_elo INTEGER NOT NULL DEFAULT 500,
      ranked_games INTEGER NOT NULL DEFAULT 0,
      ranked_wins INTEGER NOT NULL DEFAULT 0,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS user_inventory (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      item_id TEXT NOT NULL,
      acquired_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_id, item_id)
    );

    CREATE TABLE IF NOT EXISTS user_achievement_progress (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      achievement_id TEXT NOT NULL,
      progress INTEGER NOT NULL,
      unlocked BOOLEAN NOT NULL DEFAULT FALSE,
      PRIMARY KEY (user_id, achievement_id)
    );

    CREATE TABLE IF NOT EXISTS user_login_activity (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      login_day INTEGER NOT NULL,
      login_count INTEGER NOT NULL,
      login_streak INTEGER NOT NULL
    );

    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_attribute WHERE attrelid = 'users'::regclass
          AND attname = 'equipped_torso_id' AND NOT attisdropped
      ) THEN
        ALTER TABLE users ADD COLUMN equipped_torso_id TEXT, ADD COLUMN equipped_head_id TEXT;
        WITH item_map(style_id, object_id) AS (VALUES
          ('ink_classic', 'neon_ink_bottle'), ('ink_steam', 'steam_kettle'),
          ('ink_bar', 'black_marker'), ('ink_tone', 'manga_sheet'), ('ink_mosaic', 'mosaic_tile'),
          ('grab_classic', 'boxing_gloves'), ('grab_cyclone', 'wind_fan'),
          ('grab_slam', 'shock_hammer'), ('grab_phantom', 'mirror_charm')
        ), legacy AS (
          DELETE FROM user_inventory AS i USING item_map AS m WHERE i.item_id = m.style_id
          RETURNING i.user_id, i.item_id AS style_id, m.object_id, i.acquired_at
        ), migrated AS (
          INSERT INTO user_inventory (user_id, item_id, acquired_at)
          SELECT user_id, object_id, acquired_at FROM legacy ON CONFLICT DO NOTHING
        )
        UPDATE users AS u SET
          equipped_torso_id = (SELECT object_id FROM legacy WHERE user_id = u.id AND style_id = to_jsonb(u)->>'equipped_ink_id'),
          equipped_head_id = (SELECT object_id FROM legacy WHERE user_id = u.id AND style_id = to_jsonb(u)->>'equipped_grab_id')
        WHERE EXISTS (SELECT 1 FROM legacy WHERE user_id = u.id);
      END IF;
    END;
    $$;

    CREATE TABLE IF NOT EXISTS ranked_matches (
      id TEXT PRIMARY KEY,
      room_code TEXT NOT NULL,
      winner_id TEXT,
      floor_reached INTEGER NOT NULL DEFAULT 1,
      ended_reason TEXT NOT NULL DEFAULT 'victory',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS ranked_match_participants (
      match_id TEXT NOT NULL REFERENCES ranked_matches(id) ON DELETE CASCADE,
      player_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      elo_before INTEGER NOT NULL,
      elo_after INTEGER NOT NULL,
      delta INTEGER NOT NULL,
      won BOOLEAN NOT NULL DEFAULT FALSE,
      disconnected_early BOOLEAN NOT NULL DEFAULT FALSE,
      correct_answers INTEGER NOT NULL DEFAULT 0,
      best_streak INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (match_id, player_id)
    );

    CREATE INDEX IF NOT EXISTS idx_users_elo_desc ON users (elo DESC);
    CREATE INDEX IF NOT EXISTS idx_user_inventory_user ON user_inventory (user_id);
    CREATE INDEX IF NOT EXISTS idx_ranked_participants_player ON ranked_match_participants (player_id);
  `);
}

export async function getDb(): Promise<AppDatabase | null> {
  const cfg = resolvePgConfig();
  if (!cfg) return null;

  if (!state) {
    const pool = new Pool(cfg);
    pool.on('error', (err) => {
      console.error('Unexpected PostgreSQL pool error:', err.message);
    });
    const db = drizzle(pool, { schema });
    state = {
      pool,
      db,
      schemaReady: null,
    };
  }

  if (!state.schemaReady) {
    state.schemaReady = runSchemaMigration(state.pool).catch((err) => {
      if (state) state.schemaReady = null;
      throw err;
    });
  }

  await state.schemaReady;
  return state.db;
}

export async function pingPostgres(): Promise<boolean> {
  const cfg = resolvePgConfig();
  if (!cfg) return false;
  try {
    await getDb();
    if (!state) return false;
    await state.pool.query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

export async function closeDb(): Promise<void> {
  if (!state) return;
  const current = state;
  state = null;
  await current.pool.end().catch(() => undefined);
}
