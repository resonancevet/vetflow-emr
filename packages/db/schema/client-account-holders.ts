import {
  pgTable,
  pgEnum,
  uuid,
  varchar,
  text,
  boolean,
  index,
} from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { baseColumns } from "./common";
import { practices } from "./practices";
import { clients } from "./clients";

/**
 * Additional people on a client account (spouse, significant other, etc.).
 * The primary account holder remains the `clients` row itself.
 */
export const accountHolderRelationshipEnum = pgEnum(
  "account_holder_relationship",
  [
    "spouse",
    "significant_other",
    "parent",
    "guardian",
    "family_member",
    "other",
  ]
);

export const clientAccountHolders = pgTable(
  "client_account_holders",
  {
    ...baseColumns(),
    practiceId: uuid("practice_id")
      .notNull()
      .references(() => practices.id),
    clientId: uuid("client_id")
      .notNull()
      .references(() => clients.id),
    firstName: varchar("first_name", { length: 128 }).notNull(),
    lastName: varchar("last_name", { length: 128 }).notNull(),
    email: varchar("email", { length: 255 }),
    phone: varchar("phone", { length: 32 }),
    relationship: accountHolderRelationshipEnum("relationship")
      .notNull()
      .default("other"),
    /**
     * When true, this holder may use the shared client portal (magic link /
     * emailed portal link) via their own email. Requires the parent client
     * portal to be enabled.
     */
    canAccessPortal: boolean("can_access_portal").notNull().default(false),
    notes: text("notes"),
  },
  (table) => ({
    clientIdx: index("client_account_holders_client_idx").on(
      table.clientId,
      table.deletedAt
    ),
    practiceIdx: index("client_account_holders_practice_idx").on(
      table.practiceId,
      table.deletedAt
    ),
    emailIdx: index("client_account_holders_email_idx").on(table.email),
  })
);

export const clientAccountHoldersRelations = relations(
  clientAccountHolders,
  ({ one }) => ({
    practice: one(practices, {
      fields: [clientAccountHolders.practiceId],
      references: [practices.id],
    }),
    client: one(clients, {
      fields: [clientAccountHolders.clientId],
      references: [clients.id],
    }),
  })
);
