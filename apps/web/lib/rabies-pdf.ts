import jsPDF from "jspdf";

/** Match Roma Word/PDF template (letter, Times, boxed header). */
const FONT = "times";

/** Template coordinates are in PDF points (1/72"). */
const PAGE_W = 612;

const TITLE_BAR = { x: 72, y: 73, w: 474, h: 31 };
const BOX = { x: 59.5, y: 104.5, w: 493, h: 380 };
const TEXT_LEFT = 72;
const OWNER_X = 324;
const VALUE_X = 180;
const PHOTO = { x: 373, y: 280, size: 144 };

const COLOR_BLACK = "#000000";

function setHex(doc: jsPDF, hex: string) {
  const h = hex.replace("#", "");
  doc.setTextColor(
    parseInt(h.substring(0, 2), 16),
    parseInt(h.substring(2, 4), 16),
    parseInt(h.substring(4, 6), 16)
  );
}

export type RabiesCertificatePhoto = {
  /** Raw image bytes (JPEG/PNG/WEBP). */
  bytes: Uint8Array;
  format: "JPEG" | "PNG" | "WEBP";
};

export type RabiesCertificateData = {
  practiceName: string;
  /** Clinic location line under practice name (template uses city/state). */
  practiceAddress?: string;
  practicePhone?: string;
  clientName: string;
  clientAddress?: string;
  clientCityStateZip?: string;
  patientName: string;
  species?: string;
  breed?: string;
  sex?: string;
  color?: string;
  age?: string;
  weight?: string;
  /** Patient microchip (not on Roma Word template; added per clinic request). */
  microchip?: string;
  tagNumber: string;
  vaccinationDate: string;
  nextDueDate?: string;
  veterinarianName: string;
  licenseNumber?: string;
  manufacturer?: string;
  lotNumber?: string;
  lotExpiration?: string;
  administrationSite?: string;
  /** Optional patient photograph (right of PATIENT…WEIGHT fields). */
  photo?: RabiesCertificatePhoto | null;
};

/** Certificate sex wording matches Roma examples (e.g. "Neutered Male"). */
function formatSexLabel(sex?: string | null): string {
  switch (sex) {
    case "male":
      return "Male";
    case "female":
      return "Female";
    case "male_neutered":
      return "Neutered Male";
    case "female_spayed":
      return "Spayed Female";
    default:
      return sex?.trim() || "—";
  }
}

/** Map enum species to certificate label (Feline, Canine, …). */
function formatSpeciesLabel(species?: string | null): string {
  const raw = species?.trim();
  if (!raw) return "—";
  return raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
}

/**
 * Certificate age like examples: "2y 2m". Falls back to months-only under 1y.
 */
function formatCertificateAge(
  dob: string | Date | null | undefined,
  asOf: Date = new Date()
): string {
  if (!dob) return "—";
  const birth =
    typeof dob === "string"
      ? new Date(
          Number(dob.slice(0, 4)),
          Number(dob.slice(5, 7)) - 1,
          Number(dob.slice(8, 10))
        )
      : dob;
  if (Number.isNaN(birth.getTime()) || birth.getTime() > asOf.getTime()) {
    return "—";
  }

  let years = asOf.getFullYear() - birth.getFullYear();
  let months = asOf.getMonth() - birth.getMonth();
  if (asOf.getDate() < birth.getDate()) months -= 1;
  if (months < 0) {
    years -= 1;
    months += 12;
  }
  if (years < 0) return "—";
  if (years === 0) return `${months}m`;
  return `${years}y ${months}m`;
}

/** Lot expiration on certificate: "14FEB27". */
function formatLotExpirationLabel(
  isoDate?: string | Date | null
): string | undefined {
  if (!isoDate) return undefined;
  let y: number;
  let m: number;
  let d: number;
  if (typeof isoDate === "string") {
    y = Number(isoDate.slice(0, 4));
    m = Number(isoDate.slice(5, 7));
    d = Number(isoDate.slice(8, 10));
  } else {
    y = isoDate.getFullYear();
    m = isoDate.getMonth() + 1;
    d = isoDate.getDate();
  }
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return undefined;
  }
  const months = [
    "JAN",
    "FEB",
    "MAR",
    "APR",
    "MAY",
    "JUN",
    "JUL",
    "AUG",
    "SEP",
    "OCT",
    "NOV",
    "DEC",
  ];
  const mon = months[m - 1];
  if (!mon) return undefined;
  const dd = String(d).padStart(2, "0");
  const yy = String(y).slice(-2);
  return `${dd}${mon}${yy}`;
}

/** Weight line like examples: "13.66lb". */
function formatCertificateWeightLb(weightKg: number): string {
  const lbs = weightKg * 2.20462;
  const nice = parseFloat(lbs.toFixed(2)).toString();
  return `${nice}lb`;
}

function dash(value?: string | null): string {
  const v = value?.trim();
  return v ? v : "—";
}

function bytesToDataUrl(bytes: Uint8Array, format: string): string {
  const mime =
    format === "PNG"
      ? "image/png"
      : format === "WEBP"
        ? "image/webp"
        : "image/jpeg";
  if (typeof Buffer !== "undefined") {
    return `data:${mime};base64,${Buffer.from(bytes).toString("base64")}`;
  }
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}

/** Roma-style Certificate of Vaccination (rabies). */
export function generateRabiesCertificatePdf(
  data: RabiesCertificateData
): jsPDF {
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  setHex(doc, COLOR_BLACK);

  // Gray title bar + outer content box (visual match to Word template).
  doc.setFillColor(204, 204, 204);
  doc.rect(TITLE_BAR.x, TITLE_BAR.y, TITLE_BAR.w, TITLE_BAR.h, "F");
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(1);
  doc.rect(TITLE_BAR.x, TITLE_BAR.y, TITLE_BAR.w, TITLE_BAR.h, "S");
  doc.rect(BOX.x, BOX.y, BOX.w, BOX.h, "S");

  doc.setFont(FONT, "bold");
  doc.setFontSize(16);
  // Baseline tuned to Word/PDF template (~y=97 for 16pt title).
  doc.text("C E R T I F I C A T E   O F   V A C C I N A T I O N", PAGE_W / 2, 97, {
    align: "center",
  });

  doc.setFontSize(12);
  doc.text(
    `Date of Rabies Vaccination: ${dash(data.vaccinationDate)}`,
    TEXT_LEFT,
    130
  );
  doc.text(
    `Next Rabies Vaccination On: ${dash(data.nextDueDate)}`,
    TEXT_LEFT,
    144
  );

  doc.text("VETERINARY CLINIC", TEXT_LEFT, 172);
  // Align with owner address column (template pads spaces from x≈216 → text at x=324).
  doc.text("OWNER OF ANIMAL", OWNER_X, 172);

  doc.setFont(FONT, "normal");
  const clinicLines = [
    data.practiceName,
    data.practiceAddress,
    data.practicePhone,
  ].filter((line): line is string => Boolean(line?.trim()));
  let clinicY = 186;
  for (const line of clinicLines) {
    const wrapped = doc.splitTextToSize(line, OWNER_X - TEXT_LEFT - 12);
    doc.text(wrapped, TEXT_LEFT, clinicY);
    clinicY += wrapped.length * 14;
  }

  const ownerLines = [
    data.clientName,
    data.clientAddress,
    data.clientCityStateZip,
  ].filter((line): line is string => Boolean(line?.trim()));
  let ownerY = 186;
  for (const line of ownerLines) {
    const wrapped = doc.splitTextToSize(line, BOX.x + BOX.w - OWNER_X - 12);
    doc.text(wrapped, OWNER_X, ownerY);
    ownerY += wrapped.length * 14;
  }

  doc.text("This is to certify…", TEXT_LEFT, 241);
  doc.setFont(FONT, "bold");
  doc.setFontSize(11);
  doc.text(
    "THAT I HAVE VACCINATED AGAINST RABIES THE ANIMAL DESCRIBED BELOW.",
    TEXT_LEFT,
    267
  );

  doc.setFontSize(12);
  // MICROCHIP sits after WEIGHT (clinic add-on; not on Word template).
  // Same bold-label / normal-value style as SPECIES…WEIGHT; RABIES TAG value stays bold.
  const patientRows: Array<[string, string, boolean]> = [
    ["PATIENT:", dash(data.patientName), false],
    ["SPECIES:", formatSpeciesLabel(data.species), false],
    ["BREED:", dash(data.breed), false],
    ["SEX:", formatSexLabel(data.sex), false],
    ["COLOR:", dash(data.color), false],
    ["AGE:", dash(data.age), false],
    ["WEIGHT:", dash(data.weight), false],
    ["MICROCHIP:", dash(data.microchip), false],
    ["RABIES TAG:", dash(data.tagNumber), true],
  ];

  // ~14pt row rhythm; RABIES TAG kept slightly lower than a pure grid step.
  const rowYs = [294, 308, 322, 336, 350, 364, 378, 392, 410];
  for (let i = 0; i < patientRows.length; i++) {
    const [label, value, valueBold] = patientRows[i]!;
    const y = rowYs[i]!;
    doc.setFont(FONT, "bold");
    doc.text(label, TEXT_LEFT, y);
    doc.setFont(FONT, valueBold ? "bold" : "normal");
    const maxW = PHOTO.x - VALUE_X - 8;
    const wrapped = doc.splitTextToSize(value, maxW);
    doc.text(wrapped, VALUE_X, y);
  }

  if (data.photo?.bytes?.length) {
    try {
      const dataUrl = bytesToDataUrl(data.photo.bytes, data.photo.format);
      doc.addImage(
        dataUrl,
        data.photo.format,
        PHOTO.x,
        PHOTO.y,
        PHOTO.size,
        PHOTO.size,
        undefined,
        "FAST"
      );
    } catch (err) {
      console.error("Rabies certificate photo embed failed:", err);
    }
  }

  doc.setFont(FONT, "normal");
  doc.text("Signed __________________________________________", TEXT_LEFT, 433);

  const vetLine = [
    dash(data.veterinarianName),
    `License#: ${dash(data.licenseNumber)}`,
  ].join("  ");
  doc.text(vetLine, TEXT_LEFT, 460);

  // Vaccine block sits below the main box (template).
  doc.setFont(FONT, "bold");
  doc.text("Rabies Vaccine Information:", TEXT_LEFT, 512);
  doc.text(`MFG BY:     ${dash(data.manufacturer)}`, TEXT_LEFT, 540);
  doc.text(`SER.NO:      ${dash(data.lotNumber)}`, TEXT_LEFT, 554);
  doc.text(`LOT EXP:   ${dash(data.lotExpiration)}`, TEXT_LEFT, 568);
  doc.text(`ADM:           ${dash(data.administrationSite)}`, TEXT_LEFT, 582);

  return doc;
}

export type RabiesSwornStatementData = {
  practiceName?: string;
  ownerName?: string;
  patientName?: string;
};

/** NH-style sworn statement blank for same-day owner attestation. */
export function generateRabiesSwornStatementPdf(
  data: RabiesSwornStatementData = {}
): jsPDF {
  const doc = new jsPDF({ unit: "pt", format: "letter" });
  const margin = 54;
  let y = 72;

  doc.setFont(FONT, "bold");
  doc.setFontSize(16);
  setHex(doc, COLOR_BLACK);
  doc.text("Rabies Vaccination Sworn Statement", PAGE_W / 2, y, {
    align: "center",
  });
  y += 28;

  if (data.practiceName?.trim()) {
    doc.setFont(FONT, "normal");
    doc.setFontSize(10);
    doc.text(data.practiceName.trim(), PAGE_W / 2, y, { align: "center" });
    y += 22;
  }

  doc.setFont(FONT, "bold");
  doc.setFontSize(11);
  doc.text("I.", margin, y);
  doc.setFont(FONT, "normal");
  const intro =
    "Before vaccinating any dog, cat, or ferret for rabies, the veterinarian shall receive the following statement completed by the dog's, cat's, or ferret's owner in the veterinarian's presence on the same day:";
  const introLines = doc.splitTextToSize(intro, PAGE_W - margin * 2 - 18);
  doc.text(introLines, margin + 18, y);
  y += introLines.length * 14 + 18;

  const ownerBlank = data.ownerName?.trim()
    ? data.ownerName.trim()
    : "_______________________________________________________";
  const swear = `I, ${ownerBlank} (owner's name), swear that to my knowledge this dog, cat, or ferret${
    data.patientName?.trim() ? ` (${data.patientName.trim()})` : ""
  } has not bitten anyone within 10 days. The veterinarian shall retain the statement in the veterinarian's files until the dog's, cat's, or ferret's next vaccination.`;
  const swearLines = doc.splitTextToSize(swear, PAGE_W - margin * 2);
  doc.text(swearLines, margin, y);
  y += swearLines.length * 14 + 22;

  doc.setFont(FONT, "bold");
  doc.text("II.", margin, y);
  doc.setFont(FONT, "normal");
  const penalty =
    "Any owner who submits a false statement shall be guilty of a misdemeanor.";
  const penaltyLines = doc.splitTextToSize(penalty, PAGE_W - margin * 2 - 18);
  doc.text(penaltyLines, margin + 18, y);
  y += penaltyLines.length * 14 + 36;

  doc.text("Owner signature: ________________________________", margin, y);
  y += 22;
  doc.text("Date: ____________________", margin, y);
  y += 22;
  doc.text("Veterinarian / witness: ____________________________", margin, y);

  return doc;
}

export {
  formatSexLabel,
  formatSpeciesLabel,
  formatCertificateAge,
  formatLotExpirationLabel,
  formatCertificateWeightLb,
};
