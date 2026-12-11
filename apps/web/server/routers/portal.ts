import { z } from "zod";
import { eq, and, isNull, desc, sql, isNotNull, asc } from "drizzle-orm";
import { TRPCError } from "@trpc/server";
import { createRouter, publicProcedure } from "../trpc";
import {
  clients,
  clientAccountHolders,
  patients,
  patientWeights,
  patientAllergies,
  vaccinationRecords,
  prescriptions,
  appointments,
  appointmentTypes,
  invoices,
  communications,
  practices,
  users,
  portalLoginTokens,
} from "@openpims/db";
import {
  buildAppointmentRequestContent,
  buildAppointmentRequestSubject,
} from "@/lib/appointment-request";
import {
  buildPortalMagicLinkUrl,
  generatePortalMagicLinkToken,
  hashPortalMagicLinkToken,
  PORTAL_MAGIC_LINK_TTL_MS,
} from "@/lib/portal-token";
import { sendPortalMagicLinkEmail } from "@/lib/email";
import { getEmailTemplatesFromSettings } from "@/lib/email-templates";
import { rateLimit } from "@/lib/rate-limit";
import { writeAudit } from "../lib/audit";

async function getClientByToken(db: any, token: string) {
  const [client] = await db
    .select()
    .from(clients)
    .where(and(eq(clients.accessToken, token), isNull(clients.deletedAt)))
    .limit(1);

  if (!client) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Invalid portal link",
    });
  }

  return client;
}

export const portalRouter = createRouter({
  getClient: publicProcedure
    .input(z.object({ token: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const client = await getClientByToken(ctx.db, input.token);

      const [practice] = await ctx.db
        .select({ name: practices.name, timezone: practices.timezone })
        .from(practices)
        .where(eq(practices.id, client.practiceId))
        .limit(1);

      const [clientPatients, additionalHolders] = await Promise.all([
        ctx.db
          .select({
            id: patients.id,
            name: patients.name,
            species: patients.species,
            breed: patients.breed,
            dob: patients.dob,
            color: patients.color,
            sex: patients.sex,
            photoUrl: patients.photoUrl,
            status: patients.status,
          })
          .from(patients)
          .where(
            and(
              eq(patients.clientId, client.id),
              isNull(patients.deletedAt),
              eq(patients.status, "active")
            )
          ),
        ctx.db
          .select({
            id: clientAccountHolders.id,
            firstName: clientAccountHolders.firstName,
            lastName: clientAccountHolders.lastName,
            relationship: clientAccountHolders.relationship,
          })
          .from(clientAccountHolders)
          .where(
            and(
              eq(clientAccountHolders.clientId, client.id),
              isNull(clientAccountHolders.deletedAt)
            )
          )
          .orderBy(
            asc(clientAccountHolders.lastName),
            asc(clientAccountHolders.firstName)
          ),
      ]);

      return {
        id: client.id,
        firstName: client.firstName,
        lastName: client.lastName,
        email: client.email,
        phone: client.phone,
        practiceName: practice?.name ?? "Pet Portal",
        practiceTimezone: practice?.timezone ?? "America/New_York",
        patients: clientPatients,
        accountHolders: [
          {
            id: client.id,
            firstName: client.firstName,
            lastName: client.lastName,
            relationship: "primary" as const,
            isPrimary: true,
          },
          ...additionalHolders.map((holder) => ({
            id: holder.id,
            firstName: holder.firstName,
            lastName: holder.lastName,
            relationship: holder.relationship,
            isPrimary: false as const,
          })),
        ],
      };
    }),

  getPetDetail: publicProcedure
    .input(
      z.object({
        token: z.string().min(1),
        patientId: z.string().uuid(),
      })
    )
    .query(async ({ ctx, input }) => {
      const client = await getClientByToken(ctx.db, input.token);

      const [patient] = await ctx.db
        .select()
        .from(patients)
        .where(
          and(
            eq(patients.id, input.patientId),
            eq(patients.clientId, client.id),
            isNull(patients.deletedAt)
          )
        )
        .limit(1);

      if (!patient) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Pet not found",
        });
      }

      const [[practice], weights, allergies, vaccinations, activeRx] =
        await Promise.all([
          ctx.db
            .select({ timezone: practices.timezone })
            .from(practices)
            .where(eq(practices.id, client.practiceId))
            .limit(1),
          ctx.db
            .select({
              id: patientWeights.id,
              weightKg: patientWeights.weightKg,
              recordedAt: patientWeights.recordedAt,
            })
            .from(patientWeights)
            .where(eq(patientWeights.patientId, input.patientId))
            .orderBy(desc(patientWeights.recordedAt)),

          ctx.db
            .select({
              id: patientAllergies.id,
              allergen: patientAllergies.allergen,
              reaction: patientAllergies.reaction,
              severity: patientAllergies.severity,
            })
            .from(patientAllergies)
            .where(eq(patientAllergies.patientId, input.patientId)),

          ctx.db
            .select({
              id: vaccinationRecords.id,
              vaccineName: vaccinationRecords.vaccineName,
              administeredAt: vaccinationRecords.administeredAt,
              nextDueDate: vaccinationRecords.nextDueDate,
            })
            .from(vaccinationRecords)
            .where(eq(vaccinationRecords.patientId, input.patientId))
            .orderBy(desc(vaccinationRecords.administeredAt)),

          ctx.db
            .select({
              id: prescriptions.id,
              medicationName: prescriptions.medicationName,
              dosage: prescriptions.dosage,
              frequency: prescriptions.frequency,
              startDate: prescriptions.startDate,
              endDate: prescriptions.endDate,
              instructions: prescriptions.instructions,
              status: prescriptions.status,
              refillsRemaining: prescriptions.refillsRemaining,
            })
            .from(prescriptions)
            .where(
              and(
                eq(prescriptions.patientId, input.patientId),
                eq(prescriptions.status, "active")
              )
            ),
        ]);

      return {
        ...patient,
        practiceTimezone: practice?.timezone ?? "America/New_York",
        weights,
        allergies,
        vaccinations,
        prescriptions: activeRx,
      };
    }),

  getAppointments: publicProcedure
    .input(z.object({ token: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const client = await getClientByToken(ctx.db, input.token);

      const [[practice], rows] = await Promise.all([
        ctx.db
          .select({ timezone: practices.timezone })
          .from(practices)
          .where(eq(practices.id, client.practiceId))
          .limit(1),
        ctx.db
          .select({
            id: appointments.id,
            startTime: appointments.startTime,
            endTime: appointments.endTime,
            status: appointments.status,
            notes: appointments.notes,
            patientName: patients.name,
            patientSpecies: patients.species,
            doctorName: users.name,
            typeName: appointmentTypes.name,
          })
          .from(appointments)
          .leftJoin(patients, eq(appointments.patientId, patients.id))
          .leftJoin(users, eq(appointments.doctorId, users.id))
          .leftJoin(
            appointmentTypes,
            eq(appointments.typeId, appointmentTypes.id)
          )
          .where(eq(appointments.clientId, client.id))
          .orderBy(desc(appointments.startTime)),
      ]);

      return {
        practiceTimezone: practice?.timezone ?? "America/New_York",
        appointments: rows,
      };
    }),

  getInvoices: publicProcedure
    .input(z.object({ token: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const client = await getClientByToken(ctx.db, input.token);

      const [[practice], rows] = await Promise.all([
        ctx.db
          .select({ timezone: practices.timezone })
          .from(practices)
          .where(eq(practices.id, client.practiceId))
          .limit(1),
        ctx.db
          .select({
            id: invoices.id,
            status: invoices.status,
            subtotal: invoices.subtotal,
            tax: invoices.tax,
            total: invoices.total,
            paidAmount: invoices.paidAmount,
            dueDate: invoices.dueDate,
            createdAt: invoices.createdAt,
            patientName: patients.name,
          })
          .from(invoices)
          .leftJoin(patients, eq(invoices.patientId, patients.id))
          .where(
            and(eq(invoices.clientId, client.id), isNull(invoices.deletedAt))
          )
          .orderBy(desc(invoices.createdAt)),
      ]);

      return {
        practiceTimezone: practice?.timezone ?? "America/New_York",
        invoices: rows,
      };
    }),

  requestAppointment: publicProcedure
    .input(
      z.object({
        token: z.string().min(1),
        patientId: z.string().uuid(),
        preferredDate: z.string(),
        preferredTime: z.string(),
        reason: z.string().min(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const client = await getClientByToken(ctx.db, input.token);

      // Verify the patient belongs to this client
      const [patient] = await ctx.db
        .select({ id: patients.id, name: patients.name })
        .from(patients)
        .where(
          and(
            eq(patients.id, input.patientId),
            eq(patients.clientId, client.id),
            isNull(patients.deletedAt)
          )
        )
        .limit(1);

      if (!patient) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Pet not found",
        });
      }

      // Create a communication record for the appointment request
      await ctx.db.insert(communications).values({
        practiceId: client.practiceId,
        clientId: client.id,
        patientId: patient.id,
        channel: "portal",
        direction: "inbound",
        subject: buildAppointmentRequestSubject(patient.name),
        content: buildAppointmentRequestContent({
          patientName: patient.name,
          preferredDate: input.preferredDate,
          preferredTime: input.preferredTime,
          reason: input.reason,
        }),
        status: "pending",
      });

      return {
        success: true,
        message:
          "Your appointment request has been sent! The clinic will confirm your appointment.",
      };
    }),

  /**
   * Request a one-time portal magic link by email.
   * Always returns the same generic message (no email enumeration).
   */
  requestMagicLink: publicProcedure
    .input(z.object({ email: z.string().email().max(255) }))
    .mutation(async ({ ctx, input }) => {
      const email = input.email.trim().toLowerCase();
      const ip = ctx.ipAddress ?? "unknown";

      const ipLimit = rateLimit({
        key: `portal-magic:ip:${ip}`,
        limit: 10,
        windowMs: 60 * 60 * 1000,
      });
      const emailLimit = rateLimit({
        key: `portal-magic:email:${email}`,
        limit: 5,
        windowMs: 60 * 60 * 1000,
      });

      const generic = {
        success: true as const,
        message:
          "If we have an account for that email, we sent a sign-in link. Check your inbox (and spam folder).",
      };

      if (!ipLimit.success || !emailLimit.success) {
        return generic;
      }

      const primaryMatches = await ctx.db
        .select({
          id: clients.id,
          practiceId: clients.practiceId,
          firstName: clients.firstName,
          lastName: clients.lastName,
          email: clients.email,
          accessToken: clients.accessToken,
          updatedAt: clients.updatedAt,
          matchKind: sql<"primary">`'primary'`.as("match_kind"),
          holderId: sql<string | null>`null`.as("holder_id"),
        })
        .from(clients)
        .where(
          and(
            sql`lower(${clients.email}) = ${email}`,
            isNull(clients.deletedAt),
            isNotNull(clients.accessToken)
          )
        )
        .orderBy(desc(clients.updatedAt))
        .limit(5);

      const holderMatches = await ctx.db
        .select({
          id: clients.id,
          practiceId: clients.practiceId,
          firstName: clientAccountHolders.firstName,
          lastName: clientAccountHolders.lastName,
          email: clientAccountHolders.email,
          accessToken: clients.accessToken,
          updatedAt: clientAccountHolders.updatedAt,
          matchKind: sql<"holder">`'holder'`.as("match_kind"),
          holderId: clientAccountHolders.id,
        })
        .from(clientAccountHolders)
        .innerJoin(
          clients,
          and(
            eq(clients.id, clientAccountHolders.clientId),
            isNull(clients.deletedAt),
            isNotNull(clients.accessToken)
          )
        )
        .where(
          and(
            sql`lower(${clientAccountHolders.email}) = ${email}`,
            isNull(clientAccountHolders.deletedAt),
            eq(clientAccountHolders.canAccessPortal, true)
          )
        )
        .orderBy(desc(clientAccountHolders.updatedAt))
        .limit(5);

      const matches = [...primaryMatches, ...holderMatches].sort(
        (a, b) =>
          new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()
      );

      const match = matches[0];
      if (!match?.accessToken || !match.email) {
        await writeAudit({
          action: "portal.magic_link.requested",
          entityType: "client",
          changes: { email, matched: false },
          ipAddress: ctx.ipAddress,
        });
        return generic;
      }

      const rawToken = generatePortalMagicLinkToken();
      const tokenHash = hashPortalMagicLinkToken(rawToken);
      const expiresAt = new Date(Date.now() + PORTAL_MAGIC_LINK_TTL_MS);

      await ctx.db.insert(portalLoginTokens).values({
        practiceId: match.practiceId,
        clientId: match.id,
        tokenHash,
        expiresAt,
      });

      const [practice] = await ctx.db
        .select({
          name: practices.name,
          email: practices.email,
          phone: practices.phone,
          address: practices.address,
          settings: practices.settings,
        })
        .from(practices)
        .where(eq(practices.id, match.practiceId))
        .limit(1);

      const templates = getEmailTemplatesFromSettings(practice?.settings);
      const magicLinkUrl = buildPortalMagicLinkUrl(rawToken);
      const result = await sendPortalMagicLinkEmail(
        {
          to: match.email,
          clientName: `${match.firstName} ${match.lastName}`.trim(),
          practiceName: practice?.name ?? "Your veterinary clinic",
          practiceEmail: practice?.email ?? undefined,
          practicePhone: practice?.phone ?? undefined,
          practiceAddress: practice?.address ?? undefined,
          magicLinkUrl,
          expiresInMinutes: Math.round(PORTAL_MAGIC_LINK_TTL_MS / 60_000),
        },
        templates.portalMagicLink
      );

      if (!result.success) {
        console.error("[Portal] Magic-link email failed", {
          clientId: match.id,
          holderId: match.holderId,
          email,
          error: result.error,
        });
      }

      await writeAudit({
        practiceId: match.practiceId,
        action: "portal.magic_link.requested",
        entityType: "client",
        entityId: match.id,
        changes: {
          email,
          matched: true,
          matchKind: match.matchKind,
          holderId: match.holderId,
          emailed: result.success,
          emailError: result.error ?? null,
          ambiguous: matches.length > 1,
        },
        ipAddress: ctx.ipAddress,
      });

      // Still return generic success even if Resend failed (avoid enumeration).
      return generic;
    }),
});
