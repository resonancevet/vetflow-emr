import { z } from "zod";
import { eq, and, isNull, asc } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { createRouter, protectedProcedure, requireRole } from "../trpc";
import {
  clientAccountHolders,
  clients,
  practices,
} from "@openpims/db";
import type { Database } from "@openpims/db/client";
import {
  assertNotStale,
  clientUpdatedAtSchema,
} from "../lib/optimistic-update";
import {
  buildPortalUrl,
  generatePortalAccessToken,
} from "@/lib/portal-token";
import { sendPortalInviteEmail } from "@/lib/email";

export const accountHolderRelationshipSchema = z.enum([
  "spouse",
  "significant_other",
  "parent",
  "guardian",
  "family_member",
  "other",
]);

async function assertClientInPractice(
  db: Database,
  practiceId: string,
  clientId: string
) {
  const [row] = await db
    .select({
      id: clients.id,
      accessToken: clients.accessToken,
      firstName: clients.firstName,
      lastName: clients.lastName,
    })
    .from(clients)
    .where(
      and(
        eq(clients.id, clientId),
        eq(clients.practiceId, practiceId),
        isNull(clients.deletedAt)
      )
    )
    .limit(1);
  if (!row) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Client not found" });
  }
  return row;
}

async function getHolderForPractice(
  db: Database,
  practiceId: string,
  holderId: string
) {
  const [holder] = await db
    .select()
    .from(clientAccountHolders)
    .where(
      and(
        eq(clientAccountHolders.id, holderId),
        eq(clientAccountHolders.practiceId, practiceId),
        isNull(clientAccountHolders.deletedAt)
      )
    )
    .limit(1);
  if (!holder) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Account holder not found",
    });
  }
  return holder;
}

export const clientAccountHoldersRouter = createRouter({
  list: protectedProcedure
    .input(z.object({ clientId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      await assertClientInPractice(ctx.db, ctx.practiceId, input.clientId);

      return ctx.db
        .select()
        .from(clientAccountHolders)
        .where(
          and(
            eq(clientAccountHolders.practiceId, ctx.practiceId),
            eq(clientAccountHolders.clientId, input.clientId),
            isNull(clientAccountHolders.deletedAt)
          )
        )
        .orderBy(
          asc(clientAccountHolders.lastName),
          asc(clientAccountHolders.firstName)
        );
    }),

  create: protectedProcedure
    .input(
      z.object({
        clientId: z.string().uuid(),
        firstName: z.string().min(1).max(128),
        lastName: z.string().min(1).max(128),
        email: z.string().email().max(255).optional(),
        phone: z.string().max(32).optional(),
        relationship: accountHolderRelationshipSchema.default("other"),
        canAccessPortal: z.boolean().default(false),
        notes: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      await assertClientInPractice(ctx.db, ctx.practiceId, input.clientId);

      if (input.canAccessPortal && !input.email) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Email is required to grant portal access",
        });
      }

      const [holder] = await ctx.db
        .insert(clientAccountHolders)
        .values({
          practiceId: ctx.practiceId,
          clientId: input.clientId,
          firstName: input.firstName.trim(),
          lastName: input.lastName.trim(),
          email: input.email?.trim().toLowerCase() || null,
          phone: input.phone?.trim() || null,
          relationship: input.relationship,
          canAccessPortal: input.canAccessPortal,
          notes: input.notes?.trim() || null,
        })
        .returning();
      return holder!;
    }),

  update: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        firstName: z.string().min(1).max(128).optional(),
        lastName: z.string().min(1).max(128).optional(),
        email: z.string().email().max(255).nullable().optional(),
        phone: z.string().max(32).nullable().optional(),
        relationship: accountHolderRelationshipSchema.optional(),
        canAccessPortal: z.boolean().optional(),
        notes: z.string().nullable().optional(),
        clientUpdatedAt: clientUpdatedAtSchema,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, clientUpdatedAt, ...fields } = input;
      const existing = await getHolderForPractice(
        ctx.db,
        ctx.practiceId,
        id
      );

      assertNotStale(existing.updatedAt, clientUpdatedAt);

      const nextCanAccess =
        fields.canAccessPortal ?? existing.canAccessPortal;
      const nextEmail =
        fields.email !== undefined
          ? fields.email?.trim().toLowerCase() || null
          : existing.email;

      if (nextCanAccess && !nextEmail) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Email is required to grant portal access",
        });
      }

      const updatePayload: Record<string, unknown> = {};
      if (fields.firstName !== undefined) {
        updatePayload.firstName = fields.firstName.trim();
      }
      if (fields.lastName !== undefined) {
        updatePayload.lastName = fields.lastName.trim();
      }
      if (fields.email !== undefined) {
        updatePayload.email = nextEmail;
      }
      if (fields.phone !== undefined) {
        updatePayload.phone = fields.phone?.trim() || null;
      }
      if (fields.relationship !== undefined) {
        updatePayload.relationship = fields.relationship;
      }
      if (fields.canAccessPortal !== undefined) {
        updatePayload.canAccessPortal = fields.canAccessPortal;
      }
      if (fields.notes !== undefined) {
        updatePayload.notes = fields.notes?.trim() || null;
      }

      const [holder] = await ctx.db
        .update(clientAccountHolders)
        .set(updatePayload)
        .where(eq(clientAccountHolders.id, id))
        .returning();
      return holder!;
    }),

  delete: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const [holder] = await ctx.db
        .update(clientAccountHolders)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(clientAccountHolders.id, input.id),
            eq(clientAccountHolders.practiceId, ctx.practiceId),
            isNull(clientAccountHolders.deletedAt)
          )
        )
        .returning();
      if (!holder) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Account holder not found",
        });
      }
      return { success: true };
    }),

  /** Email the shared client portal link to an additional account holder. */
  emailPortalLink: protectedProcedure
    .use(requireRole("admin", "front_desk"))
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const holder = await getHolderForPractice(
        ctx.db,
        ctx.practiceId,
        input.id
      );

      if (!holder.email) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Account holder does not have an email address on file",
        });
      }
      if (!holder.canAccessPortal) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Portal access is not enabled for this account holder",
        });
      }

      const client = await assertClientInPractice(
        ctx.db,
        ctx.practiceId,
        holder.clientId
      );

      let token = client.accessToken;
      if (!token) {
        token = generatePortalAccessToken();
        await ctx.db
          .update(clients)
          .set({ accessToken: token })
          .where(eq(clients.id, client.id));
      }

      const [practice] = await ctx.db
        .select({
          name: practices.name,
          email: practices.email,
          phone: practices.phone,
          address: practices.address,
        })
        .from(practices)
        .where(eq(practices.id, ctx.practiceId))
        .limit(1);

      const portalUrl = buildPortalUrl(token);
      const result = await sendPortalInviteEmail({
        to: holder.email,
        clientName: `${holder.firstName} ${holder.lastName}`,
        practiceName: practice?.name ?? "Your veterinary clinic",
        practiceEmail: practice?.email ?? undefined,
        practicePhone: practice?.phone ?? undefined,
        practiceAddress: practice?.address ?? undefined,
        portalUrl,
      });

      if (!result.success) {
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: result.error ?? "Failed to send portal email",
        });
      }

      return { success: true, portalUrl, emailId: result.id ?? null };
    }),
});
