import {
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";

export const projectCharters = pgTable("project_charters", {
  id: uuid("id").defaultRandom().primaryKey(),
  clientId: text("client_id").notNull(),
  slug: text("slug").notNull(),
  name: text("name").notNull(),
  kind: text("kind").notNull(),
  goal: text("goal").notNull(),
  constraints: text("constraints").notNull(),
  autonomyLevel: text("autonomy_level").notNull(),
  priorityTier: integer("priority_tier").notNull(),
  budgetEurMonth: numeric("budget_eur_month", { precision: 12, scale: 2 }),
  repos: jsonb("repos").notNull().default([]),
  domains: jsonb("domains").notNull().default([]),
  status: text("status").notNull(),
  tempBoost: jsonb("temp_boost"),
  notes: text("notes").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by").notNull(),
});

export const projectCharterEvents = pgTable("project_charter_events", {
  id: uuid("id").defaultRandom().primaryKey(),
  clientId: text("client_id").notNull(),
  slug: text("slug").notNull(),
  actor: text("actor").notNull(),
  reason: text("reason").notNull(),
  changes: jsonb("changes").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
