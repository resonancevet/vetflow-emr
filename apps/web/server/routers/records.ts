import { z } from "zod";
import { eq, and, isNull, desc, sql, inArray, or } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { autoFinalizeStaleSoapNotes } from "@/lib/record-lockdown";
import {
  soapNotes,
  soapNoteAddenda,
  vaccinationRecords,
  labResults,
  procedures,
  problemList,
  prescriptions,
  patients,
  users,
  files,
  inventoryKits,
  inventoryKitItems,
  examVitals,
  clients,
  practices,
  patientWeights,
} from "@openpims/db";
import { recordProductUsage } from "../lib/stock";
import { addProblemsFromDiagnosis, diagnosisDate } from "../lib/problems";
import { deleteFile as deleteFileFromS3, getObject } from "@/lib/s3";
import {
  assertNotStale,
  clientUpdatedAtSchema,
} from "../lib/optimistic-update";
import { writeAudit } from "../lib/audit";
import { soapFormDraftSchema } from "@/lib/soap-form";
import {
  addDueInterval,
  parseDateInputToLocalDate,
  toDateInput,
} from "@/lib/due-interval";
import { createRouter, protectedProcedure, requireRole } from "../trpc";
import { vaccineProtocolKeys } from "@/lib/vaccination-due";
import {
  formatPracticeShortDate,
  formatVisitDate,
  todayDateInput,
} from "@/lib/practice-datetime";
import {
  formatCertificateAge,
  formatCertificateWeightLb,
  formatLotExpirationLabel,
  generateRabiesCertificatePdf,
  type RabiesCertificatePhoto,
} from "@/lib/rabies-pdf";
import { storePracticeFile } from "../lib/store-practice-file";
import { autoCompleteRabiesCertificateItems } from "./visit-checklists";
import { TRPCError } from "@trpc/server";

function mapFileRow(row: {
  id: string;
  fileName: string;
  mimeType: string | null;
  category: string | null;
  createdAt: Date | null;
  entityType?: string | null;
  entityId?: string | null;
}) {
  return {
    id: row.id,
    fileName: row.fileName,
    mimeType: row.mimeType,
    category: row.category,
    createdAt: row.createdAt,
    entityType: row.entityType ?? null,
    entityId: row.entityId ?? null,
    fileUrl: `/api/files/${row.id}`,
  };
}

function mimeToPhotoFormat(
  mimeType?: string | null
): RabiesCertificatePhoto["format"] | null {
  const mime = (mimeType ?? "").toLowerCase();
  if (mime.includes("png")) return "PNG";
  if (mime.includes("webp")) return "WEBP";
  if (mime.includes("jpeg") || mime.includes("jpg")) return "JPEG";
  return null;
}

function sniffPhotoFormat(
  bytes: Uint8Array
): RabiesCertificatePhoto["format"] | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50) return "PNG";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8) return "JPEG";
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "WEBP";
  }
  return null;
}

/** Resolve patient.photoUrl (`/api/files/{id}`) into embeddable certificate image bytes. */
async function loadPatientPhotoForCertificate(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  db: any,
  practiceId: string,
  photoUrl: string | null | undefined
): Promise<RabiesCertificatePhoto | null> {
  if (!photoUrl?.trim()) return null;
  const match = photoUrl.trim().match(/\/api\/files\/([0-9a-f-]{36})/i);
  if (!match?.[1]) return null;

  try {
    const [row] = await db
      .select({
        fileKey: files.fileKey,
        mimeType: files.mimeType,
        content: files.content,
      })
      .from(files)
      .where(
        and(
          eq(files.id, match[1]),
          eq(files.practiceId, practiceId),
          isNull(files.deletedAt)
        )
      )
      .limit(1);

    if (!row) return null;

    let bytes: Uint8Array | null = null;
    if (row.content && row.content.length > 0) {
      bytes = Uint8Array.from(row.content as Buffer);
    } else if (row.fileKey) {
      const obj = await getObject(row.fileKey);
      if (obj.Body) {
        const buf = Buffer.from(await obj.Body.transformToByteArray());
        bytes = Uint8Array.from(buf);
      }
    }
    if (!bytes?.length) return null;

    const format =
      mimeToPhotoFormat(row.mimeType) ?? sniffPhotoFormat(bytes) ?? "JPEG";
    return { bytes, format };
  } catch (err) {
    console.error("Rabies certificate patient photo load failed:", err);
    return null;
  }
}

async function generateAndFileRabiesCertificate(
  ctx: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: any;
    practiceId: string;
    user: { id: string; name?: string | null };
  },
  opts: {
    vaccinationId: string;
    patientId: string;
    vaccineName: string;
    tagNumber: string;
    lotNumber?: string | null;
    manufacturer?: string | null;
    lotExpiration?: string | null;
    administrationSite?: string | null;
    administeredAt: Date;
    nextDueDate?: string | null;
  }
) {
  const [patient] = await ctx.db
    .select({
      name: patients.name,
      species: patients.species,
      breed: patients.breed,
      sex: patients.sex,
      color: patients.color,
      dob: patients.dob,
      microchipNumber: patients.microchipNumber,
      photoUrl: patients.photoUrl,
      clientId: patients.clientId,
    })
    .from(patients)
    .where(
      and(
        eq(patients.id, opts.patientId),
        eq(patients.practiceId, ctx.practiceId),
        isNull(patients.deletedAt)
      )
    )
    .limit(1);

  if (!patient) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Patient not found" });
  }

  const [client] = await ctx.db
    .select({
      firstName: clients.firstName,
      lastName: clients.lastName,
      address: clients.address,
      city: clients.city,
      state: clients.state,
      zip: clients.zip,
    })
    .from(clients)
    .where(eq(clients.id, patient.clientId))
    .limit(1);

  const [practice] = await ctx.db
    .select({
      name: practices.name,
      address: practices.address,
      phone: practices.phone,
      timezone: practices.timezone,
    })
    .from(practices)
    .where(eq(practices.id, ctx.practiceId))
    .limit(1);

  const [vet] = await ctx.db
    .select({
      name: users.name,
      licenseNumber: users.licenseNumber,
    })
    .from(users)
    .where(eq(users.id, ctx.user.id))
    .limit(1);

  const [weight] = await ctx.db
    .select({ weightKg: patientWeights.weightKg })
    .from(patientWeights)
    .where(
      and(
        eq(patientWeights.patientId, opts.patientId),
        isNull(patientWeights.deletedAt)
      )
    )
    .orderBy(desc(patientWeights.recordedAt))
    .limit(1);

  let weightLabel: string | undefined;
  if (weight?.weightKg != null) {
    const kg = parseFloat(String(weight.weightKg));
    if (Number.isFinite(kg)) {
      weightLabel = formatCertificateWeightLb(kg);
    }
  }

  const cityStateZip = [
    [client?.city, client?.state].filter(Boolean).join(", "),
    client?.zip,
  ]
    .filter(Boolean)
    .join(" ");

  const photo = await loadPatientPhotoForCertificate(
    ctx.db,
    ctx.practiceId,
    patient.photoUrl
  );

  const doc = generateRabiesCertificatePdf({
    practiceName: practice?.name ?? "Veterinary Practice",
    // Template shows city/state (e.g. "Nottingham, NH") — use practice.address as that line.
    practiceAddress: practice?.address ?? undefined,
    practicePhone: practice?.phone ?? undefined,
    clientName: [client?.firstName, client?.lastName].filter(Boolean).join(" "),
    clientAddress: client?.address ?? undefined,
    clientCityStateZip: cityStateZip || undefined,
    patientName: patient.name,
    species: patient.species ?? undefined,
    breed: patient.breed ?? undefined,
    sex: patient.sex ?? undefined,
    color: patient.color ?? undefined,
    age: formatCertificateAge(patient.dob, opts.administeredAt),
    weight: weightLabel,
    microchip: patient.microchipNumber ?? undefined,
    tagNumber: opts.tagNumber,
    vaccinationDate: formatPracticeShortDate(
      opts.administeredAt,
      practice?.timezone
    ),
    nextDueDate: opts.nextDueDate
      ? formatVisitDate(opts.nextDueDate)
      : undefined,
    veterinarianName: vet?.name ?? ctx.user.name ?? "Veterinarian",
    licenseNumber: vet?.licenseNumber ?? undefined,
    manufacturer: opts.manufacturer ?? undefined,
    lotNumber: opts.lotNumber ?? undefined,
    lotExpiration: formatLotExpirationLabel(opts.lotExpiration) ?? undefined,
    administrationSite: opts.administrationSite ?? undefined,
    photo,
  });

  const buffer = Buffer.from(doc.output("arraybuffer"));
  const safePatient = patient.name.replace(/[^a-zA-Z0-9._-]/g, "_") || "patient";
  const stored = await storePracticeFile({
    db: ctx.db,
    practiceId: ctx.practiceId,
    uploadedBy: ctx.user.id,
    buffer,
    fileName: `rabies_certificate_${safePatient}.pdf`,
    mimeType: "application/pdf",
    category: "rabies-certificate",
    entityType: "patient",
    entityId: opts.patientId,
  });

  await ctx.db
    .update(vaccinationRecords)
    .set({
      certificateUrl: stored.fileUrl,
      certificateFileId: stored.id,
      updatedAt: new Date(),
    })
    .where(eq(vaccinationRecords.id, opts.vaccinationId));

  return { fileId: stored.id, fileUrl: stored.fileUrl };
}

export const recordsRouter = createRouter({
  // SOAP Notes
  listSoapNotes: protectedProcedure
    .input(z.object({ patientId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      await autoFinalizeStaleSoapNotes(ctx.db);

      const finalizedByUser = alias(users, "finalized_by_user");
      return ctx.db
        .select({
          id: soapNotes.id,
          subjective: soapNotes.subjective,
          objective: soapNotes.objective,
          assessment: soapNotes.assessment,
          plan: soapNotes.plan,
          diagnosis: soapNotes.diagnosis,
          prognosis: soapNotes.prognosis,
          reasonForVisit: soapNotes.reasonForVisit,
          visitDate: soapNotes.visitDate,
          authorName: users.name,
          finalizedAt: soapNotes.finalizedAt,
          finalizedByName: finalizedByUser.name,
          autoFinalized: soapNotes.autoFinalized,
          createdAt: soapNotes.createdAt,
          updatedAt: soapNotes.updatedAt,
        })
        .from(soapNotes)
        .leftJoin(users, eq(soapNotes.authorId, users.id))
        .leftJoin(
          finalizedByUser,
          eq(soapNotes.finalizedBy, finalizedByUser.id)
        )
        .where(
          and(
            eq(soapNotes.patientId, input.patientId),
            eq(soapNotes.practiceId, ctx.practiceId),
            isNull(soapNotes.deletedAt)
          )
        )
        .orderBy(desc(soapNotes.visitDate), desc(soapNotes.createdAt));
    }),

  getSoapNote: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      await autoFinalizeStaleSoapNotes(ctx.db);

      const [note] = await ctx.db
        .select({
          id: soapNotes.id,
          patientId: soapNotes.patientId,
          subjective: soapNotes.subjective,
          objective: soapNotes.objective,
          assessment: soapNotes.assessment,
          plan: soapNotes.plan,
          diagnosis: soapNotes.diagnosis,
          prognosis: soapNotes.prognosis,
          reasonForVisit: soapNotes.reasonForVisit,
          visitDate: soapNotes.visitDate,
          formDraft: soapNotes.formDraft,
          finalizedAt: soapNotes.finalizedAt,
          autoFinalized: soapNotes.autoFinalized,
          createdAt: soapNotes.createdAt,
          updatedAt: soapNotes.updatedAt,
        })
        .from(soapNotes)
        .where(
          and(
            eq(soapNotes.id, input.id),
            eq(soapNotes.practiceId, ctx.practiceId),
            isNull(soapNotes.deletedAt)
          )
        )
        .limit(1);

      if (!note) throw new Error("SOAP note not found");

      const [vitals] = await ctx.db
        .select({
          weightKg: examVitals.weightKg,
        })
        .from(examVitals)
        .where(
          and(
            eq(examVitals.soapNoteId, note.id),
            eq(examVitals.practiceId, ctx.practiceId),
            isNull(examVitals.deletedAt)
          )
        )
        .limit(1);

      return { ...note, vitalsWeightKg: vitals?.weightKg ?? null };
    }),

  createSoapNote: protectedProcedure
    .use(requireRole("admin", "veterinarian"))
    .input(
      z.object({
        patientId: z.string().uuid(),
        appointmentId: z.string().uuid().optional(),
        subjective: z.string().optional(),
        objective: z.string().optional(),
        assessment: z.string().optional(),
        plan: z.string().optional(),
        diagnosis: z.string().optional(),
        prognosis: z.string().optional(),
        reasonForVisit: z.string().optional(),
        visitDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        formDraft: soapFormDraftSchema.optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { formDraft, visitDate, ...fields } = input;
      const [note] = await ctx.db
        .insert(soapNotes)
        .values({
          ...fields,
          visitDate: visitDate ?? diagnosisDate(new Date()),
          formDraft: formDraft ?? null,
          authorId: ctx.user.id,
          practiceId: ctx.practiceId,
        })
        .returning();
      if (note?.assessment?.trim()) {
        await addProblemsFromDiagnosis(ctx.db, {
          practiceId: ctx.practiceId,
          patientId: input.patientId,
          assessment: note.assessment,
          onsetDate: diagnosisDate(note.visitDate ?? note.createdAt),
        });
      }
      return note!;
    }),

  updateSoapNote: protectedProcedure
    .use(requireRole("admin", "veterinarian"))
    .input(
      z.object({
        id: z.string().uuid(),
        subjective: z.string().optional(),
        objective: z.string().optional(),
        assessment: z.string().optional(),
        plan: z.string().optional(),
        diagnosis: z.string().optional(),
        prognosis: z.string().optional(),
        reasonForVisit: z.string().optional(),
        visitDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        formDraft: soapFormDraftSchema.optional(),
        clientUpdatedAt: clientUpdatedAtSchema,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, clientUpdatedAt, formDraft, visitDate, ...fields } = input;

      const [existing] = await ctx.db
        .select({
          updatedAt: soapNotes.updatedAt,
          finalizedAt: soapNotes.finalizedAt,
          assessment: soapNotes.assessment,
        })
        .from(soapNotes)
        .where(
          and(
            eq(soapNotes.id, id),
            eq(soapNotes.practiceId, ctx.practiceId),
            isNull(soapNotes.deletedAt)
          )
        )
        .limit(1);

      if (!existing) throw new Error("SOAP note not found");
      if (existing.finalizedAt) {
        throw new Error(
          "This note is finalized. Add an addendum instead of editing."
        );
      }
      assertNotStale(existing.updatedAt, clientUpdatedAt);

      // Empty string is a valid "clear this section" value, so we let it
      // through; only undefined fields are skipped.
      const updateValues: {
        subjective?: string;
        objective?: string;
        assessment?: string;
        plan?: string;
        diagnosis?: string;
        prognosis?: string;
        reasonForVisit?: string;
        visitDate?: string;
        formDraft?: z.infer<typeof soapFormDraftSchema>;
      } = {};
      for (const key of [
        "subjective",
        "objective",
        "assessment",
        "plan",
        "diagnosis",
        "prognosis",
        "reasonForVisit",
      ] as const) {
        const value = fields[key];
        if (value !== undefined) updateValues[key] = value;
      }
      if (visitDate !== undefined) updateValues.visitDate = visitDate;
      if (formDraft !== undefined) updateValues.formDraft = formDraft;
      const [note] = await ctx.db
        .update(soapNotes)
        .set(updateValues)
        .where(
          and(
            eq(soapNotes.id, id),
            eq(soapNotes.practiceId, ctx.practiceId),
            isNull(soapNotes.deletedAt)
          )
        )
        .returning();
      if (!note) throw new Error("SOAP note not found");
      if (note.assessment?.trim()) {
        await addProblemsFromDiagnosis(ctx.db, {
          practiceId: ctx.practiceId,
          patientId: note.patientId,
          assessment: note.assessment,
          // Diff against the prior Assessment so edits do not re-insert
          // unchanged lines or duplicate rewritten diagnoses.
          previousAssessment: existing.assessment,
          onsetDate: diagnosisDate(note.visitDate ?? note.createdAt),
        });
      }
      await writeAudit({
        practiceId: ctx.practiceId,
        userId: ctx.user.id,
        action: "soap.update",
        entityType: "soap_note",
        entityId: note.id,
        changes: updateValues,
        ipAddress: ctx.ipAddress,
      });
      return note;
    }),

  finalizeSoapNote: protectedProcedure
    .use(requireRole("admin", "veterinarian"))
    .input(
      z.object({
        id: z.string().uuid(),
        clientUpdatedAt: clientUpdatedAtSchema,
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [existing] = await ctx.db
        .select({
          updatedAt: soapNotes.updatedAt,
          finalizedAt: soapNotes.finalizedAt,
        })
        .from(soapNotes)
        .where(
          and(
            eq(soapNotes.id, input.id),
            eq(soapNotes.practiceId, ctx.practiceId),
            isNull(soapNotes.deletedAt)
          )
        )
        .limit(1);

      if (!existing) throw new Error("SOAP note not found");
      if (existing.finalizedAt) throw new Error("SOAP note is already finalized");
      assertNotStale(existing.updatedAt, input.clientUpdatedAt);

      const now = new Date();
      const [note] = await ctx.db
        .update(soapNotes)
        .set({
          finalizedAt: now,
          finalizedBy: ctx.user.id,
        })
        .where(
          and(
            eq(soapNotes.id, input.id),
            eq(soapNotes.practiceId, ctx.practiceId),
            isNull(soapNotes.deletedAt)
          )
        )
        .returning();
      if (!note) throw new Error("SOAP note not found");
      await writeAudit({
        practiceId: ctx.practiceId,
        userId: ctx.user.id,
        action: "soap.finalize",
        entityType: "soap_note",
        entityId: note.id,
        ipAddress: ctx.ipAddress,
      });
      return note;
    }),

  listSoapAddenda: protectedProcedure
    .input(z.object({ soapNoteId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const [note] = await ctx.db
        .select({ id: soapNotes.id })
        .from(soapNotes)
        .where(
          and(
            eq(soapNotes.id, input.soapNoteId),
            eq(soapNotes.practiceId, ctx.practiceId),
            isNull(soapNotes.deletedAt)
          )
        )
        .limit(1);
      if (!note) throw new Error("SOAP note not found");

      return ctx.db
        .select({
          id: soapNoteAddenda.id,
          content: soapNoteAddenda.content,
          authorName: users.name,
          createdAt: soapNoteAddenda.createdAt,
        })
        .from(soapNoteAddenda)
        .leftJoin(users, eq(soapNoteAddenda.authorId, users.id))
        .where(
          and(
            eq(soapNoteAddenda.soapNoteId, input.soapNoteId),
            eq(soapNoteAddenda.practiceId, ctx.practiceId),
            isNull(soapNoteAddenda.deletedAt)
          )
        )
        .orderBy(desc(soapNoteAddenda.createdAt));
    }),

  addSoapAddendum: protectedProcedure
    .use(requireRole("admin", "veterinarian"))
    .input(
      z.object({
        soapNoteId: z.string().uuid(),
        content: z.string().trim().min(1),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [note] = await ctx.db
        .select({
          id: soapNotes.id,
          finalizedAt: soapNotes.finalizedAt,
        })
        .from(soapNotes)
        .where(
          and(
            eq(soapNotes.id, input.soapNoteId),
            eq(soapNotes.practiceId, ctx.practiceId),
            isNull(soapNotes.deletedAt)
          )
        )
        .limit(1);

      if (!note) throw new Error("SOAP note not found");
      if (!note.finalizedAt) {
        throw new Error("Only finalized notes can receive addenda");
      }

      const [addendum] = await ctx.db
        .insert(soapNoteAddenda)
        .values({
          soapNoteId: input.soapNoteId,
          practiceId: ctx.practiceId,
          authorId: ctx.user.id,
          content: input.content,
        })
        .returning();
      await writeAudit({
        practiceId: ctx.practiceId,
        userId: ctx.user.id,
        action: "soap.addendum.create",
        entityType: "soap_note_addendum",
        entityId: addendum!.id,
        changes: { soapNoteId: input.soapNoteId, content: input.content },
        ipAddress: ctx.ipAddress,
      });
      return addendum!;
    }),

  listFilesForEntity: protectedProcedure
    .input(
      z.object({
        entityType: z.string().min(1),
        entityId: z.string().uuid(),
      })
    )
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select({
          id: files.id,
          fileName: files.fileName,
          fileKey: files.fileKey,
          mimeType: files.mimeType,
          category: files.category,
          createdAt: files.createdAt,
        })
        .from(files)
        .where(
          and(
            eq(files.practiceId, ctx.practiceId),
            eq(files.entityType, input.entityType),
            eq(files.entityId, input.entityId),
            isNull(files.deletedAt)
          )
        )
        .orderBy(desc(files.createdAt));

      // Hand back a path to our own proxy route instead of a presigned S3
      // URL — see apps/web/app/api/files/[id]/route.ts for why.
      return rows.map((row) => mapFileRow(row));
    }),

  /**
   * Chart Documents tab: patient uploads plus files attached to this patient's
   * SOAP notes / addenda.
   */
  listPatientDocuments: protectedProcedure
    .input(z.object({ patientId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const [patient] = await ctx.db
        .select({ id: patients.id })
        .from(patients)
        .where(
          and(
            eq(patients.id, input.patientId),
            eq(patients.practiceId, ctx.practiceId),
            isNull(patients.deletedAt),
          ),
        )
        .limit(1);
      if (!patient) throw new Error("Patient not found");

      const notes = await ctx.db
        .select({
          id: soapNotes.id,
          visitDate: soapNotes.visitDate,
          createdAt: soapNotes.createdAt,
        })
        .from(soapNotes)
        .where(
          and(
            eq(soapNotes.patientId, input.patientId),
            eq(soapNotes.practiceId, ctx.practiceId),
            isNull(soapNotes.deletedAt),
          ),
        );
      const noteIds = notes.map((n) => n.id);
      const noteById = new Map(notes.map((n) => [n.id, n]));

      const addenda =
        noteIds.length > 0
          ? await ctx.db
              .select({
                id: soapNoteAddenda.id,
                soapNoteId: soapNoteAddenda.soapNoteId,
              })
              .from(soapNoteAddenda)
              .where(
                and(
                  inArray(soapNoteAddenda.soapNoteId, noteIds),
                  isNull(soapNoteAddenda.deletedAt),
                ),
              )
          : [];
      const addendumIds = addenda.map((a) => a.id);
      const addendumNoteId = new Map(
        addenda.map((a) => [a.id, a.soapNoteId]),
      );

      const fileSelect = {
        id: files.id,
        fileName: files.fileName,
        mimeType: files.mimeType,
        category: files.category,
        createdAt: files.createdAt,
        entityType: files.entityType,
        entityId: files.entityId,
      };

      const [patientFiles, soapFiles, addendumFiles] = await Promise.all([
        ctx.db
          .select(fileSelect)
          .from(files)
          .where(
            and(
              eq(files.practiceId, ctx.practiceId),
              eq(files.entityType, "patient"),
              eq(files.entityId, input.patientId),
              isNull(files.deletedAt),
              or(
                eq(files.category, "documents"),
                eq(files.category, "lab-results"),
                eq(files.category, "rabies-certificate"),
                eq(files.category, "rabies-sworn-statement"),
                isNull(files.category),
              ),
            ),
          ),
        noteIds.length > 0
          ? ctx.db
              .select(fileSelect)
              .from(files)
              .where(
                and(
                  eq(files.practiceId, ctx.practiceId),
                  eq(files.entityType, "soap_note"),
                  inArray(files.entityId, noteIds),
                  isNull(files.deletedAt),
                ),
              )
          : Promise.resolve([]),
        addendumIds.length > 0
          ? ctx.db
              .select(fileSelect)
              .from(files)
              .where(
                and(
                  eq(files.practiceId, ctx.practiceId),
                  eq(files.entityType, "soap_note_addendum"),
                  inArray(files.entityId, addendumIds),
                  isNull(files.deletedAt),
                ),
              )
          : Promise.resolve([]),
      ]);

      type Doc = ReturnType<typeof mapFileRow> & {
        source: "documents" | "lab" | "soap" | "soap_addendum";
        sourceLabel: string;
        soapNoteId: string | null;
      };

      const docs: Doc[] = [];

      for (const row of patientFiles) {
        const mapped = mapFileRow(row);
        docs.push({
          ...mapped,
          source: row.category === "lab-results" ? "lab" : "documents",
          sourceLabel:
            row.category === "lab-results"
              ? "Lab result"
              : row.category === "rabies-certificate"
                ? "Rabies certificate"
                : row.category === "rabies-sworn-statement"
                  ? "Rabies sworn statement"
                  : "Chart upload",
          soapNoteId: null,
        });
      }

      for (const row of soapFiles) {
        const note = row.entityId ? noteById.get(row.entityId) : undefined;
        const when =
          note?.visitDate
            ? formatVisitDate(note.visitDate)
            : note?.createdAt
              ? formatPracticeShortDate(note.createdAt)
              : null;
        docs.push({
          ...mapFileRow(row),
          source: "soap",
          sourceLabel: when ? `SOAP · ${when}` : "SOAP attachment",
          soapNoteId: row.entityId ?? null,
        });
      }

      for (const row of addendumFiles) {
        const parentNoteId = row.entityId
          ? addendumNoteId.get(row.entityId)
          : undefined;
        const note = parentNoteId ? noteById.get(parentNoteId) : undefined;
        const when =
          note?.visitDate
            ? formatVisitDate(note.visitDate)
            : note?.createdAt
              ? formatPracticeShortDate(note.createdAt)
              : null;
        docs.push({
          ...mapFileRow(row),
          source: "soap_addendum",
          sourceLabel: when
            ? `SOAP addendum · ${when}`
            : "SOAP addendum",
          soapNoteId: parentNoteId ?? null,
        });
      }

      docs.sort((a, b) => {
        const at = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const bt = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return bt - at;
      });

      return docs;
    }),

  renameFile: protectedProcedure
    .input(
      z.object({
        id: z.string().uuid(),
        fileName: z.string().trim().min(1).max(255),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [row] = await ctx.db
        .update(files)
        .set({ fileName: input.fileName })
        .where(
          and(
            eq(files.id, input.id),
            eq(files.practiceId, ctx.practiceId),
            isNull(files.deletedAt)
          )
        )
        .returning({ id: files.id, fileName: files.fileName });
      if (!row) throw new Error("File not found");
      return row;
    }),

  deleteFile: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      // Soft-delete the metadata first so the UI hides it immediately even if
      // the S3 object delete races or fails.
      const [row] = await ctx.db
        .update(files)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(files.id, input.id),
            eq(files.practiceId, ctx.practiceId),
            isNull(files.deletedAt)
          )
        )
        .returning({ id: files.id, fileKey: files.fileKey });
      if (!row) throw new Error("File not found");

      try {
        await deleteFileFromS3(row.fileKey);
      } catch (err) {
        console.error("Failed to delete object from S3:", err);
      }
      return { id: row.id };
    }),

  // Vaccinations
  listVaccinations: protectedProcedure
    .input(z.object({ patientId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      return ctx.db
        .select({
          id: vaccinationRecords.id,
          vaccineName: vaccinationRecords.vaccineName,
          lotNumber: vaccinationRecords.lotNumber,
          tagNumber: vaccinationRecords.tagNumber,
          manufacturer: vaccinationRecords.manufacturer,
          lotExpiration: vaccinationRecords.lotExpiration,
          administrationSite: vaccinationRecords.administrationSite,
          administeredAt: vaccinationRecords.administeredAt,
          nextDueDate: vaccinationRecords.nextDueDate,
          certificateUrl: vaccinationRecords.certificateUrl,
          certificateFileId: vaccinationRecords.certificateFileId,
          notes: vaccinationRecords.notes,
          administeredByName: users.name,
        })
        .from(vaccinationRecords)
        .leftJoin(users, eq(vaccinationRecords.administeredBy, users.id))
        .where(
          and(
            eq(vaccinationRecords.patientId, input.patientId),
            eq(vaccinationRecords.practiceId, ctx.practiceId),
            isNull(vaccinationRecords.deletedAt)
          )
        )
        .orderBy(desc(vaccinationRecords.administeredAt));
    }),

  createVaccination: protectedProcedure
    .use(requireRole("admin", "veterinarian", "technician"))
    .input(
      z.object({
        patientId: z.string().uuid(),
        vaccineName: z.string().min(1),
        lotNumber: z.string().optional(),
        tagNumber: z.string().optional(),
        manufacturer: z.string().optional(),
        lotExpiration: z.string().optional(),
        administrationSite: z.string().optional(),
        administeredAt: z.string().optional(),
        nextDueDate: z.string().optional(),
        notes: z.string().optional(),
        kitId: z.string().uuid().optional(),
        productId: z.string().uuid().optional(),
        quantity: z.number().int().min(1).optional(),
        stockNote: z.string().optional(),
        extraItems: z
          .array(
            z.object({
              productId: z.string().uuid(),
              quantity: z.number().int().min(1),
              note: z.string().optional(),
            })
          )
          .max(20)
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const {
        administeredAt,
        kitId,
        productId,
        quantity,
        stockNote,
        extraItems,
        nextDueDate: inputNextDue,
        lotExpiration,
        administrationSite,
        ...rest
      } = input;

      const isRabies = vaccineProtocolKeys(input.vaccineName).includes("rabies");
      if (isRabies && !input.tagNumber?.trim()) {
        throw new TRPCError({
          code: "BAD_REQUEST",
          message: "Rabies tag number is required for the certificate",
        });
      }

      let nextDueDate = inputNextDue || null;
      let kit: {
        id: string;
        kind?: string | null;
        dueIntervalValue: number | null;
        dueIntervalUnit: string | null;
      } | null = null;

      if (kitId) {
        const [found] = await ctx.db
          .select({
            id: inventoryKits.id,
            kind: inventoryKits.kind,
            dueIntervalValue: inventoryKits.dueIntervalValue,
            dueIntervalUnit: inventoryKits.dueIntervalUnit,
          })
          .from(inventoryKits)
          .where(
            and(
              eq(inventoryKits.id, kitId),
              eq(inventoryKits.practiceId, ctx.practiceId),
              isNull(inventoryKits.deletedAt)
            )
          )
          .limit(1);
        if (!found) throw new Error("Inventory kit not found");
        if (found.kind && found.kind !== "vaccine") {
          throw new Error("That kit is not a vaccine kit");
        }
        kit = found;
        if (!nextDueDate && found.dueIntervalValue && found.dueIntervalUnit) {
          nextDueDate = addDueInterval(
            administeredAt || toDateInput(new Date()),
            found.dueIntervalValue,
            found.dueIntervalUnit
          );
        }
      }

      const [record] = await ctx.db
        .insert(vaccinationRecords)
        .values({
          ...rest,
          nextDueDate,
          lotExpiration: lotExpiration || null,
          administrationSite: administrationSite?.trim() || null,
          kitId: kitId ?? null,
          ...(administeredAt
            ? {
                administeredAt:
                  parseDateInputToLocalDate(administeredAt) ??
                  new Date(administeredAt),
              }
            : {}),
          administeredBy: ctx.user.id,
          practiceId: ctx.practiceId,
        })
        .returning();

      const deductions: Array<{
        productId: string;
        quantity: number;
        note?: string;
      }> = [];

      if (kitId) {
        if (!kit) throw new Error("Inventory kit not found");

        const kitItems = await ctx.db
          .select({
            productId: inventoryKitItems.productId,
            quantity: inventoryKitItems.quantity,
            note: inventoryKitItems.note,
            itemType: inventoryKitItems.itemType,
          })
          .from(inventoryKitItems)
          .where(
            and(
              eq(inventoryKitItems.kitId, kitId),
              isNull(inventoryKitItems.deletedAt)
            )
          );
        deductions.push(
          ...kitItems
            .filter(
              (item) =>
                (item.itemType === "product" || !item.itemType) &&
                item.productId
            )
            .map((item) => ({
              productId: item.productId!,
              quantity: item.quantity,
              note: item.note ?? stockNote,
            }))
        );
      } else if (productId) {
        deductions.push({
          productId,
          quantity: quantity ?? 1,
          note: stockNote,
        });
      }

      for (const extra of extraItems ?? []) {
        deductions.push({
          productId: extra.productId,
          quantity: extra.quantity,
          note: extra.note ?? stockNote,
        });
      }

      let stockWarned = false;
      let stockBalanceAfter: number | undefined;
      const stockWarnings: Array<{ name: string; balanceAfter: number }> = [];

      for (const item of deductions) {
        const stock = await recordProductUsage(ctx, {
          patientId: input.patientId,
          productId: item.productId,
          quantity: item.quantity,
          sourceType: "vaccination",
          sourceId: record!.id,
          note: item.note,
        });
        if (stock.warned) {
          stockWarned = true;
          stockWarnings.push({
            name: stock.product.name,
            balanceAfter: stock.balanceAfter,
          });
        }
        stockBalanceAfter = stock.balanceAfter;
      }

      let certificateUrl: string | null = record!.certificateUrl ?? null;
      let certificateFileId: string | null =
        record!.certificateFileId ?? null;

      if (isRabies) {
        const cert = await generateAndFileRabiesCertificate(ctx, {
          vaccinationId: record!.id,
          patientId: input.patientId,
          vaccineName: input.vaccineName,
          tagNumber: input.tagNumber!.trim(),
          lotNumber: input.lotNumber,
          manufacturer: input.manufacturer,
          lotExpiration: lotExpiration || null,
          administrationSite: administrationSite?.trim() || null,
          administeredAt: record!.administeredAt,
          nextDueDate: nextDueDate,
        });
        certificateUrl = cert.fileUrl;
        certificateFileId = cert.fileId;
        await autoCompleteRabiesCertificateItems(ctx.db, {
          practiceId: ctx.practiceId,
          patientId: input.patientId,
          userId: ctx.user.id,
          administeredAt: record!.administeredAt,
        });
      }

      return {
        ...record!,
        certificateUrl,
        certificateFileId,
        stockWarned,
        stockBalanceAfter,
        stockWarnings,
      };
    }),

  updateVaccination: protectedProcedure
    .use(requireRole("admin", "veterinarian", "technician"))
    .input(
      z.object({
        id: z.string().uuid(),
        vaccineName: z.string().min(1),
        lotNumber: z.string().optional(),
        tagNumber: z.string().optional(),
        manufacturer: z.string().optional(),
        lotExpiration: z.string().optional(),
        administrationSite: z.string().optional(),
        administeredAt: z.string().optional(),
        nextDueDate: z.string().optional(),
        notes: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, administeredAt, ...fields } = input;
      const [record] = await ctx.db
        .update(vaccinationRecords)
        .set({
          ...fields,
          lotNumber: fields.lotNumber || null,
          tagNumber: fields.tagNumber || null,
          manufacturer: fields.manufacturer || null,
          lotExpiration: fields.lotExpiration || null,
          administrationSite: fields.administrationSite?.trim() || null,
          nextDueDate: fields.nextDueDate || null,
          notes: fields.notes || null,
          ...(administeredAt
            ? {
                administeredAt:
                  parseDateInputToLocalDate(administeredAt) ??
                  new Date(administeredAt),
              }
            : {}),
        })
        .where(
          and(
            eq(vaccinationRecords.id, id),
            eq(vaccinationRecords.practiceId, ctx.practiceId),
            isNull(vaccinationRecords.deletedAt)
          )
        )
        .returning();
      if (!record) throw new Error("Vaccination not found");
      return record;
    }),

  deleteVaccination: protectedProcedure
    .use(requireRole("admin", "veterinarian", "technician"))
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const [record] = await ctx.db
        .update(vaccinationRecords)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(vaccinationRecords.id, input.id),
            eq(vaccinationRecords.practiceId, ctx.practiceId),
            isNull(vaccinationRecords.deletedAt)
          )
        )
        .returning();
      if (!record) throw new Error("Vaccination not found");
      await writeAudit({
        practiceId: ctx.practiceId,
        userId: ctx.user.id,
        action: "vaccination.delete",
        entityType: "vaccination",
        entityId: record.id,
        ipAddress: ctx.ipAddress,
      });
      return record;
    }),

  // Problem List
  listProblems: protectedProcedure
    .input(z.object({ patientId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      return ctx.db
        .select()
        .from(problemList)
        .where(
          and(
            eq(problemList.patientId, input.patientId),
            eq(problemList.practiceId, ctx.practiceId),
            isNull(problemList.deletedAt)
          )
        )
        .orderBy(
          sql`${problemList.onsetDate} desc nulls last`,
          desc(problemList.createdAt)
        );
    }),

  createProblem: protectedProcedure
    .use(requireRole("admin", "veterinarian", "technician"))
    .input(
      z.object({
        patientId: z.string().uuid(),
        description: z.string().min(1),
        status: z.enum(["active", "resolved", "chronic"]).default("active"),
        onsetDate: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [problem] = await ctx.db
        .insert(problemList)
        .values({
          ...input,
          onsetDate: input.onsetDate || diagnosisDate(new Date()),
          practiceId: ctx.practiceId,
        })
        .returning();
      return problem!;
    }),

  updateProblemStatus: protectedProcedure
    .use(requireRole("admin", "veterinarian", "technician"))
    .input(
      z.object({
        id: z.string().uuid(),
        status: z.enum(["active", "resolved", "chronic"]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [problem] = await ctx.db
        .update(problemList)
        .set({
          status: input.status,
          resolvedDate:
            input.status === "resolved"
              ? todayDateInput()
              : null,
        })
        .where(
          and(
            eq(problemList.id, input.id),
            eq(problemList.practiceId, ctx.practiceId),
            isNull(problemList.deletedAt)
          )
        )
        .returning();
      if (!problem) throw new Error("Problem not found");
      return problem!;
    }),

  updateProblem: protectedProcedure
    .use(requireRole("admin", "veterinarian", "technician"))
    .input(
      z.object({
        id: z.string().uuid(),
        description: z.string().min(1),
        status: z.enum(["active", "resolved", "chronic"]),
        onsetDate: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [problem] = await ctx.db
        .update(problemList)
        .set({
          description: input.description,
          status: input.status,
          onsetDate: input.onsetDate || null,
          resolvedDate:
            input.status === "resolved"
              ? todayDateInput()
              : null,
        })
        .where(
          and(
            eq(problemList.id, input.id),
            eq(problemList.practiceId, ctx.practiceId),
            isNull(problemList.deletedAt)
          )
        )
        .returning();
      if (!problem) throw new Error("Problem not found");
      return problem;
    }),

  deleteProblem: protectedProcedure
    .use(requireRole("admin", "veterinarian", "technician"))
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const [problem] = await ctx.db
        .update(problemList)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(problemList.id, input.id),
            eq(problemList.practiceId, ctx.practiceId),
            isNull(problemList.deletedAt)
          )
        )
        .returning();
      if (!problem) throw new Error("Problem not found");
      await writeAudit({
        practiceId: ctx.practiceId,
        userId: ctx.user.id,
        action: "problem.delete",
        entityType: "problem",
        entityId: problem.id,
        ipAddress: ctx.ipAddress,
      });
      return problem;
    }),

  // Prescriptions
  listPrescriptions: protectedProcedure
    .input(z.object({ patientId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      return ctx.db
        .select({
          id: prescriptions.id,
          medicationName: prescriptions.medicationName,
          dosage: prescriptions.dosage,
          frequency: prescriptions.frequency,
          quantity: prescriptions.quantity,
          refillsRemaining: prescriptions.refillsRemaining,
          startDate: prescriptions.startDate,
          endDate: prescriptions.endDate,
          status: prescriptions.status,
          route: prescriptions.route,
          responseToTreatment: prescriptions.responseToTreatment,
          administeredAt: prescriptions.administeredAt,
          instructions: prescriptions.instructions,
          prescriberName: users.name,
          createdAt: prescriptions.createdAt,
        })
        .from(prescriptions)
        .leftJoin(users, eq(prescriptions.prescribedBy, users.id))
        .where(
          and(
            eq(prescriptions.patientId, input.patientId),
            eq(prescriptions.practiceId, ctx.practiceId),
            isNull(prescriptions.deletedAt)
          )
        )
        .orderBy(desc(prescriptions.createdAt));
    }),

  createPrescription: protectedProcedure
    .use(requireRole("admin", "veterinarian"))
    .input(
      z.object({
        patientId: z.string().uuid(),
        medicationName: z.string().min(1),
        dosage: z.string().min(1),
        frequency: z.string().min(1),
        quantity: z.number().optional(),
        refillsRemaining: z.number().default(0),
        startDate: z.string(),
        endDate: z.string().optional(),
        instructions: z.string().optional(),
        route: z
          .enum([
            "oral",
            "topical",
            "subcutaneous",
            "intramuscular",
            "intravenous",
            "other",
          ])
          .optional(),
        responseToTreatment: z.string().optional(),
        administeredAt: z.string().datetime().optional(),
        productId: z.string().uuid().optional(),
        stockNote: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { administeredAt, productId, stockNote, ...rest } = input;
      const [rx] = await ctx.db
        .insert(prescriptions)
        .values({
          ...rest,
          administeredAt: administeredAt
            ? new Date(administeredAt)
            : productId
              ? new Date()
              : null,
          prescribedBy: ctx.user.id,
          practiceId: ctx.practiceId,
        })
        .returning();

      let stockWarned = false;
      let stockBalanceAfter: number | undefined;
      if (productId) {
        const stock = await recordProductUsage(ctx, {
          patientId: input.patientId,
          productId,
          quantity: input.quantity && input.quantity > 0 ? input.quantity : 1,
          sourceType: "prescription",
          sourceId: rx!.id,
          note: stockNote,
        });
        stockWarned = stock.warned;
        stockBalanceAfter = stock.balanceAfter;
      }

      return { ...rx!, stockWarned, stockBalanceAfter };
    }),

  updatePrescription: protectedProcedure
    .use(requireRole("admin", "veterinarian"))
    .input(
      z.object({
        id: z.string().uuid(),
        medicationName: z.string().min(1),
        dosage: z.string().min(1),
        frequency: z.string().min(1),
        quantity: z.number().int().optional(),
        refillsRemaining: z.number().int().default(0),
        startDate: z.string(),
        endDate: z.string().optional(),
        status: z.enum(["active", "completed", "cancelled", "expired"]),
        instructions: z.string().optional(),
        route: z
          .enum([
            "oral",
            "topical",
            "subcutaneous",
            "intramuscular",
            "intravenous",
            "other",
          ])
          .optional(),
        responseToTreatment: z.string().optional(),
        administeredAt: z.string().datetime().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, administeredAt, ...fields } = input;
      const [rx] = await ctx.db
        .update(prescriptions)
        .set({
          ...fields,
          quantity: fields.quantity ?? null,
          endDate: fields.endDate || null,
          instructions: fields.instructions || null,
          route: fields.route ?? null,
          responseToTreatment: fields.responseToTreatment || null,
          administeredAt: administeredAt ? new Date(administeredAt) : null,
        })
        .where(
          and(
            eq(prescriptions.id, id),
            eq(prescriptions.practiceId, ctx.practiceId),
            isNull(prescriptions.deletedAt)
          )
        )
        .returning();
      if (!rx) throw new Error("Prescription not found");
      return rx;
    }),

  deletePrescription: protectedProcedure
    .use(requireRole("admin", "veterinarian"))
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const [rx] = await ctx.db
        .update(prescriptions)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(prescriptions.id, input.id),
            eq(prescriptions.practiceId, ctx.practiceId),
            isNull(prescriptions.deletedAt)
          )
        )
        .returning();
      if (!rx) throw new Error("Prescription not found");
      await writeAudit({
        practiceId: ctx.practiceId,
        userId: ctx.user.id,
        action: "prescription.delete",
        entityType: "prescription",
        entityId: rx.id,
        ipAddress: ctx.ipAddress,
      });
      return rx;
    }),

  // Lab Results
  listLabResults: protectedProcedure
    .input(z.object({ patientId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select({
          id: labResults.id,
          testName: labResults.testName,
          resultValue: labResults.resultValue,
          unit: labResults.unit,
          referenceRangeLow: labResults.referenceRangeLow,
          referenceRangeHigh: labResults.referenceRangeHigh,
          status: labResults.status,
          resultDate: labResults.resultDate,
          notes: labResults.notes,
          orderedByName: users.name,
          createdAt: labResults.createdAt,
        })
        .from(labResults)
        .leftJoin(users, eq(labResults.orderedBy, users.id))
        .where(
          and(
            eq(labResults.patientId, input.patientId),
            eq(labResults.practiceId, ctx.practiceId),
            isNull(labResults.deletedAt)
          )
        )
        .orderBy(desc(labResults.createdAt));
      return rows;
    }),

  createLabResult: protectedProcedure
    .use(requireRole("admin", "veterinarian"))
    .input(
      z.object({
        patientId: z.string().uuid(),
        testName: z.string().min(1),
        resultValue: z.string().optional(),
        unit: z.string().optional(),
        referenceRangeLow: z.string().optional(),
        referenceRangeHigh: z.string().optional(),
        status: z.enum(["pending", "completed", "reviewed"]).default("pending"),
        resultDate: z.string().optional(),
        notes: z.string().optional(),
        kitId: z.string().uuid().optional(),
        extraItems: z
          .array(
            z.object({
              productId: z.string().uuid(),
              quantity: z.number().int().min(1),
              note: z.string().optional(),
            })
          )
          .max(20)
          .optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { kitId, extraItems, ...fields } = input;
      const [result] = await ctx.db
        .insert(labResults)
        .values({
          ...fields,
          resultDate: fields.resultDate || null,
          notes: fields.notes || null,
          orderedBy: ctx.user.id,
          practiceId: ctx.practiceId,
        })
        .returning();

      const deductions: Array<{
        productId: string;
        quantity: number;
        note?: string;
      }> = [];

      if (kitId) {
        const [kit] = await ctx.db
          .select({ id: inventoryKits.id, kind: inventoryKits.kind })
          .from(inventoryKits)
          .where(
            and(
              eq(inventoryKits.id, kitId),
              eq(inventoryKits.practiceId, ctx.practiceId),
              isNull(inventoryKits.deletedAt)
            )
          )
          .limit(1);
        if (!kit) throw new Error("Inventory kit not found");
        if (kit.kind && kit.kind !== "lab") {
          throw new Error("That kit is not a lab kit");
        }

        const kitItems = await ctx.db
          .select({
            productId: inventoryKitItems.productId,
            quantity: inventoryKitItems.quantity,
            note: inventoryKitItems.note,
            itemType: inventoryKitItems.itemType,
          })
          .from(inventoryKitItems)
          .where(
            and(
              eq(inventoryKitItems.kitId, kitId),
              isNull(inventoryKitItems.deletedAt)
            )
          );
        deductions.push(
          ...kitItems
            .filter(
              (item) =>
                (item.itemType === "product" || !item.itemType) &&
                item.productId
            )
            .map((item) => ({
              productId: item.productId!,
              quantity: item.quantity,
              note: item.note ?? undefined,
            }))
        );
      }

      for (const extra of extraItems ?? []) {
        deductions.push({
          productId: extra.productId,
          quantity: extra.quantity,
          note: extra.note,
        });
      }

      let stockWarned = false;
      let stockBalanceAfter: number | undefined;
      const stockWarnings: Array<{ name: string; balanceAfter: number }> = [];

      for (const item of deductions) {
        const stock = await recordProductUsage(ctx, {
          patientId: input.patientId,
          productId: item.productId,
          quantity: item.quantity,
          sourceType: "supply",
          sourceId: result!.id,
          note: item.note,
        });
        if (stock.warned) {
          stockWarned = true;
          stockWarnings.push({
            name: stock.product.name,
            balanceAfter: stock.balanceAfter,
          });
        }
        stockBalanceAfter = stock.balanceAfter;
      }

      return {
        ...result!,
        stockWarned,
        stockBalanceAfter,
        stockWarnings,
      };
    }),

  updateLabResultStatus: protectedProcedure
    .use(requireRole("admin", "veterinarian"))
    .input(
      z.object({
        id: z.string().uuid(),
        status: z.enum(["pending", "completed", "reviewed"]),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [result] = await ctx.db
        .update(labResults)
        .set({
          status: input.status,
          ...(input.status === "reviewed"
            ? { reviewedBy: ctx.user.id }
            : {}),
        })
        .where(
          and(
            eq(labResults.id, input.id),
            eq(labResults.practiceId, ctx.practiceId),
            isNull(labResults.deletedAt)
          )
        )
        .returning();
      if (!result) throw new Error("Lab result not found");
      return result;
    }),

  updateLabResult: protectedProcedure
    .use(requireRole("admin", "veterinarian"))
    .input(
      z.object({
        id: z.string().uuid(),
        testName: z.string().min(1),
        resultValue: z.string().optional(),
        unit: z.string().optional(),
        referenceRangeLow: z.string().optional(),
        referenceRangeHigh: z.string().optional(),
        status: z.enum(["pending", "completed", "reviewed"]),
        resultDate: z.string().optional(),
        notes: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...fields } = input;
      const [result] = await ctx.db
        .update(labResults)
        .set({
          testName: fields.testName,
          resultValue: fields.resultValue || null,
          unit: fields.unit || null,
          referenceRangeLow: fields.referenceRangeLow || null,
          referenceRangeHigh: fields.referenceRangeHigh || null,
          status: fields.status,
          resultDate: fields.resultDate || null,
          notes: fields.notes || null,
          ...(fields.status === "reviewed"
            ? { reviewedBy: ctx.user.id }
            : {}),
        })
        .where(
          and(
            eq(labResults.id, id),
            eq(labResults.practiceId, ctx.practiceId),
            isNull(labResults.deletedAt)
          )
        )
        .returning();
      if (!result) throw new Error("Lab result not found");
      return result;
    }),

  deleteLabResult: protectedProcedure
    .use(requireRole("admin", "veterinarian"))
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const [result] = await ctx.db
        .update(labResults)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(labResults.id, input.id),
            eq(labResults.practiceId, ctx.practiceId),
            isNull(labResults.deletedAt)
          )
        )
        .returning();
      if (!result) throw new Error("Lab result not found");
      await writeAudit({
        practiceId: ctx.practiceId,
        userId: ctx.user.id,
        action: "lab_result.delete",
        entityType: "lab_result",
        entityId: result.id,
        ipAddress: ctx.ipAddress,
      });
      return result;
    }),

  // Procedures
  listProcedures: protectedProcedure
    .input(z.object({ patientId: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      return ctx.db
        .select({
          id: procedures.id,
          name: procedures.name,
          procedureType: procedures.procedureType,
          description: procedures.description,
          performedByName: users.name,
          anesthesiaUsed: procedures.anesthesiaUsed,
          durationMinutes: procedures.durationMinutes,
          notes: procedures.notes,
          createdAt: procedures.createdAt,
        })
        .from(procedures)
        .leftJoin(users, eq(procedures.performedBy, users.id))
        .where(
          and(
            eq(procedures.patientId, input.patientId),
            eq(procedures.practiceId, ctx.practiceId),
            isNull(procedures.deletedAt)
          )
        )
        .orderBy(desc(procedures.createdAt));
    }),

  createProcedure: protectedProcedure
    .use(requireRole("admin", "veterinarian"))
    .input(
      z.object({
        patientId: z.string().uuid(),
        appointmentId: z.string().uuid().optional(),
        name: z.string().min(1),
        procedureType: z
          .enum(["general", "surgery", "dental", "other"])
          .default("general"),
        description: z.string().optional(),
        anesthesiaUsed: z.string().optional(),
        durationMinutes: z.number().int().positive().optional(),
        notes: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const [procedure] = await ctx.db
        .insert(procedures)
        .values({
          ...input,
          performedBy: ctx.user.id,
          practiceId: ctx.practiceId,
        })
        .returning();
      return procedure!;
    }),

  updateProcedure: protectedProcedure
    .use(requireRole("admin", "veterinarian"))
    .input(
      z.object({
        id: z.string().uuid(),
        name: z.string().min(1),
        procedureType: z.enum(["general", "surgery", "dental", "other"]),
        description: z.string().optional(),
        anesthesiaUsed: z.string().optional(),
        durationMinutes: z.number().int().positive().optional(),
        notes: z.string().optional(),
      })
    )
    .mutation(async ({ ctx, input }) => {
      const { id, ...fields } = input;
      const [procedure] = await ctx.db
        .update(procedures)
        .set({
          name: fields.name,
          procedureType: fields.procedureType,
          description: fields.description || null,
          anesthesiaUsed: fields.anesthesiaUsed || null,
          durationMinutes: fields.durationMinutes ?? null,
          notes: fields.notes || null,
        })
        .where(
          and(
            eq(procedures.id, id),
            eq(procedures.practiceId, ctx.practiceId),
            isNull(procedures.deletedAt)
          )
        )
        .returning();
      if (!procedure) throw new Error("Procedure not found");
      return procedure;
    }),

  deleteProcedure: protectedProcedure
    .use(requireRole("admin", "veterinarian"))
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const [procedure] = await ctx.db
        .update(procedures)
        .set({ deletedAt: new Date() })
        .where(
          and(
            eq(procedures.id, input.id),
            eq(procedures.practiceId, ctx.practiceId),
            isNull(procedures.deletedAt)
          )
        )
        .returning();
      if (!procedure) throw new Error("Procedure not found");
      await writeAudit({
        practiceId: ctx.practiceId,
        userId: ctx.user.id,
        action: "procedure.delete",
        entityType: "procedure",
        entityId: procedure.id,
        ipAddress: ctx.ipAddress,
      });
      return procedure;
    }),
});
