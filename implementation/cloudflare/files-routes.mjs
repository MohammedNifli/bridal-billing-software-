const maxFileBytes = 10 * 1024 * 1024;
const maxRequestBytes = maxFileBytes + 64 * 1024;
const policies = new Set(["staff", "owner_only", "assigned_tailor"]);
const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
const error = (message, status) => Response.json({ error: { message } }, { status, headers });

function matchesType(mime, bytes) {
  const startsWith = (signature, offset = 0) => signature.every((byte, index) => bytes[offset + index] === byte);
  switch (mime) {
    case "image/png": return startsWith([137, 80, 78, 71, 13, 10, 26, 10]);
    case "image/jpeg": return startsWith([255, 216, 255]);
    case "image/webp": return startsWith([82, 73, 70, 70]) && startsWith([87, 69, 66, 80], 8);
    case "application/pdf": return startsWith([37, 80, 68, 70, 45]);
    default: return false;
  }
}

async function boundedBody(request) {
  const reader = request.body?.getReader();
  if (!reader) return [];
  const chunks = [];
  let length = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) return chunks;
    length += value.byteLength;
    if (length > maxRequestBytes) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
}

export async function fileRoute(request, env, staff) {
  const url = new URL(request.url);
  const { DB: db, PRODUCT_PHOTOS: bucket } = env;
  if (!bucket) return error("File storage is unavailable.", 503);

  if (request.method === "POST" && /^\/api\/files\/?$/.test(url.pathname)) {
    const origin = request.headers.get("Origin");
    if ((origin && origin !== url.origin) || request.headers.get("Sec-Fetch-Site") === "cross-site") {
      return error("Open Boutique OS directly before uploading a file.", 403);
    }
    const contentType = request.headers.get("Content-Type") ?? "";
    if (!/^multipart\/form-data;/.test(contentType)) return error("Choose a file to upload.", 400);
    if (Number(request.headers.get("Content-Length")) > maxRequestBytes) return error("Files must be 10 MB or smaller.", 413);
    const chunks = await boundedBody(request);
    if (!chunks) return error("Files must be 10 MB or smaller.", 413);
    const form = await new Response(new Blob(chunks), { headers: { "Content-Type": contentType } }).formData().catch(() => null);
    const file = form?.get("file");
    const policy = form?.get("accessPolicy") || "staff";
    const source = form?.get("sourceModule") || "general";
    if (!(file instanceof File) || !file.size) return error("Choose a file to upload.", 400);
    if (file.size > maxFileBytes) return error("Files must be 10 MB or smaller.", 413);
    if (!policies.has(policy) || typeof source !== "string" || source.length > 80) return error("Invalid file details.", 400);
    if (!matchesType(file.type, new Uint8Array(await file.slice(0, 12).arrayBuffer()))) {
      return error("Upload a valid JPEG, PNG, WebP or PDF file.", 400);
    }

    const id = crypto.randomUUID();
    const key = `attachments/${id}`;
    await bucket.put(key, file, { httpMetadata: { contentType: file.type } });
    // Keep an object if the database response is ambiguous. It remains inaccessible without metadata.
    const saved = await db.prepare(`INSERT INTO files
      (id, storage_key, original_name, mime_type, size_bytes, access_policy, source_module, created_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, original_name, mime_type, size_bytes, access_policy, created_at`)
      .bind(id, key, file.name.slice(0, 200), file.type, file.size, policy, source, staff.id).first();
    return Response.json({ file: saved }, { status: 201, headers });
  }

  const id = /^\/api\/files\/([a-f0-9-]{36})$/i.exec(url.pathname)?.[1];
  if (!id || !["GET", "HEAD"].includes(request.method)) return error("File not found.", 404);
  const file = await db.prepare("SELECT storage_key, original_name, mime_type, access_policy FROM files WHERE id = ?").bind(id).first();
  if (!file) return error("File not found.", 404);
  if (file.access_policy === "owner_only" && staff.role !== "owner") return error("Owner permission required.", 403);
  if (staff.role === "tailor" || (file.access_policy === "assigned_tailor" && staff.role !== "owner")) {
    const assigned = await db.prepare("SELECT id FROM custom_orders WHERE reference_file_id = ? AND assigned_tailor_id = ?")
      .bind(id, staff.id).first();
    if (!assigned) return error("This file is not part of an order assigned to you.", 403);
  }
  const object = request.method === "HEAD" ? await bucket.head(file.storage_key) : await bucket.get(file.storage_key);
  if (!object) return error("File not found.", 404);
  const filename = file.original_name.replace(/[^\x20-\x7e]|["\\]/g, "_");
  return new Response(request.method === "HEAD" ? null : object.body, { headers: {
    ...headers, "Content-Type": file.mime_type, "Content-Disposition": `inline; filename="${filename}"`,
  } });
}
