const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** Stay under Vercel serverless request body limit (~4.5 MB) with headroom. */
const TARGET_UPLOAD_BYTES = 2.5 * 1024 * 1024;
const MAX_IMAGE_EDGE = 1600;
const ALLOWED_IMAGE_TYPES = new Set([
  "image/jpeg",
  "image/png",
  "image/webp",
]);

async function canvasToJpegBlob(
  source: CanvasImageSource,
  width: number,
  height: number,
  quality: number,
): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not process image");
  ctx.drawImage(source, 0, 0, width, height);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", quality),
  );
  if (!blob) throw new Error("Could not convert image");
  return blob;
}

/**
 * Re-encode / downscale an image for upload.
 * Covers iPhone HEIC (Safari), empty MIME types, odd aliases, and large
 * phone JPEGs that would otherwise exceed Vercel's ~4.5 MB body limit
 * (the API allowlist is 10 MB, but the host truncates earlier).
 */
export async function normalizeImageForUpload(file: File): Promise<File> {
  const looksHeic =
    /image\/hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);

  const alreadyOk =
    ALLOWED_IMAGE_TYPES.has(file.type) &&
    file.size > 0 &&
    file.size <= TARGET_UPLOAD_BYTES;

  // Tiny already-allowed images can skip re-encode; larger ones must be
  // compressed even when MIME is fine (phone camera JPEGs are often 5–12 MB).
  if (alreadyOk && file.size <= 800 * 1024) {
    return file;
  }

  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(
      1,
      MAX_IMAGE_EDGE / Math.max(bitmap.width, bitmap.height),
    );
    let width = Math.max(1, Math.round(bitmap.width * scale));
    let height = Math.max(1, Math.round(bitmap.height * scale));

    let quality = 0.85;
    let blob = await canvasToJpegBlob(bitmap, width, height, quality);

    // Progressively shrink until under the host-safe payload size.
    while (
      blob.size > TARGET_UPLOAD_BYTES &&
      (quality > 0.5 || Math.max(width, height) > 400)
    ) {
      if (quality > 0.5) {
        quality = Math.max(0.5, quality - 0.1);
      } else {
        width = Math.max(1, Math.round(width * 0.8));
        height = Math.max(1, Math.round(height * 0.8));
      }
      blob = await canvasToJpegBlob(bitmap, width, height, quality);
    }
    bitmap.close();

    if (blob.size > MAX_IMAGE_BYTES) {
      throw new Error("File exceeds maximum size of 10 MB");
    }
    if (blob.size > TARGET_UPLOAD_BYTES) {
      throw new Error(
        "Photo is still too large after compression. Try a smaller image.",
      );
    }

    const base = file.name.replace(/\.[^.]+$/, "") || "photo";
    return new File([blob], `${base}.jpg`, { type: "image/jpeg" });
  } catch (err) {
    if (err instanceof Error && /10 MB|too large/i.test(err.message)) throw err;
    if (looksHeic) {
      throw new Error(
        "HEIC photos aren't supported on this device. Export or share the photo as JPEG and try again.",
      );
    }
    throw new Error(
      file.type
        ? `File type not allowed (${file.type}). Use JPEG, PNG, or WebP.`
        : "Couldn't read this image. Use JPEG, PNG, or WebP.",
    );
  }
}

export async function uploadFileToApi(
  file: File,
  options: {
    category: string;
    entityType?: string;
    entityId?: string;
  },
): Promise<{ id?: string; url: string; key: string }> {
  const formData = new FormData();
  formData.append("file", file);
  formData.append("category", options.category);
  if (options.entityType) formData.append("entityType", options.entityType);
  if (options.entityId) formData.append("entityId", options.entityId);

  const res = await fetch("/api/upload", {
    method: "POST",
    body: formData,
  });

  if (!res.ok) {
    throw new Error(await readUploadErrorMessage(res));
  }

  return res.json();
}

/** Prefer the API's `error` string; fall back to status-specific hints. */
async function readUploadErrorMessage(res: Response): Promise<string> {
  if (res.status === 413) {
    return "Photo is too large for upload. Try a smaller image or lower resolution.";
  }

  const contentType = res.headers.get("content-type") ?? "";
  const raw = await res.text().catch(() => "");

  // Always try JSON first — some proxies omit/alter content-type.
  if (raw) {
    try {
      const body = JSON.parse(raw) as {
        error?: unknown;
        message?: unknown;
      };
      const apiError =
        typeof body.error === "string"
          ? body.error
          : typeof body.message === "string"
            ? body.message
            : null;
      if (apiError?.trim()) return apiError.trim();
    } catch {
      // not JSON
    }
  }

  if (
    res.status === 401 ||
    res.redirected ||
    contentType.includes("text/html") ||
    /^\s*<!doctype html/i.test(raw) ||
    /<html[\s>]/i.test(raw)
  ) {
    return "Session expired — refresh and sign in again, then retry.";
  }

  if (raw && !/<html[\s>]/i.test(raw) && raw.length < 300) {
    return raw.trim();
  }

  return `Upload failed (HTTP ${res.status})`;
}
