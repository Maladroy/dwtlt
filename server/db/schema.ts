import { boolean, integer, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  discordId: text('discord_id').notNull().unique(),
  username: text('username').notNull(),
  accentColor: text('accent_color').notNull().default('#ff5fa8'),
  avatarDataUrl: text('avatar_data_url'),
  equippedTorsoId: text('equipped_torso_id'),
  equippedHeadId: text('equipped_head_id'),
  elo: integer('elo').notNull().default(500),
  peakElo: integer('peak_elo').notNull().default(500),
  rankedGames: integer('ranked_games').notNull().default(0),
  rankedWins: integer('ranked_wins').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const userInventory = pgTable(
  'user_inventory',
  {
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    itemId: text('item_id').notNull(),
    acquiredAt: timestamp('acquired_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.itemId] })],
);

export const userAchievementProgress = pgTable(
  'user_achievement_progress',
  {
    userId: text('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
    achievementId: text('achievement_id').notNull(),
    progress: integer('progress').notNull(),
    unlocked: boolean('unlocked').notNull().default(false),
  },
  (table) => [primaryKey({ columns: [table.userId, table.achievementId] })],
);

export const userLoginActivity = pgTable('user_login_activity', {
  userId: text('user_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  loginDay: integer('login_day').notNull(),
  loginCount: integer('login_count').notNull(),
  loginStreak: integer('login_streak').notNull(),
});

export const rankedMatches = pgTable('ranked_matches', {
  id: text('id').primaryKey(),
  roomCode: text('room_code').notNull(),
  winnerId: text('winner_id'),
  floorReached: integer('floor_reached').notNull().default(1),
  endedReason: text('ended_reason').notNull().default('victory'),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});

export const rankedMatchParticipants = pgTable(
  'ranked_match_participants',
  {
    matchId: text('match_id')
      .notNull()
      .references(() => rankedMatches.id, { onDelete: 'cascade' }),
    playerId: text('player_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    eloBefore: integer('elo_before').notNull(),
    eloAfter: integer('elo_after').notNull(),
    delta: integer('delta').notNull(),
    won: boolean('won').notNull().default(false),
    disconnectedEarly: boolean('disconnected_early').notNull().default(false),
    correctAnswers: integer('correct_answers').notNull().default(0),
    bestStreak: integer('best_streak').notNull().default(0),
  },
  (table) => [primaryKey({ columns: [table.matchId, table.playerId] })],
);
