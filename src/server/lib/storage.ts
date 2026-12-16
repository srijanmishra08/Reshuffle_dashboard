/**
 * Private file storage in the Supabase project (the same storage the original invoice PDFs and the
 * signature image live in). Only server code uses it, with the secret key; nothing here is public.
 */
export type Storage = {
  put(bucket: string, path: string, body: Buffer, contentType: string): Promise<void>;
  get(bucket: string, path: string): Promise<Buffer | null>;
  remove(bucket: string, path: string): Promise<void>;
};

function config() {
  const base = process.env.SUPABASE_URL?.replace(/\/$/, "");
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!base || !key) throw new Error("File storage is not configured (SUPABASE_URL, SUPABASE_SECRET_KEY)");
  return { base, headers: { Authorization: `Bearer ${key}`, apikey: key } };
}

/** Makes a private bucket. Used once, the first time a file goes to a bucket that does not exist yet. */
async function createPrivateBucket(base: string, headers: Record<string, string>, bucket: string) {
  const res = await fetch(`${base}/storage/v1/bucket`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: JSON.stringify({ id: bucket, name: bucket, public: false }),
  });
  // 409: someone else made it a moment ago, which is fine.
  if (!res.ok && res.status !== 409) throw new Error(`Storage could not create the ${bucket} bucket (${res.status})`);
}

export const supabaseStorage: Storage = {
  async put(bucket, path, body, contentType) {
    const { base, headers } = config();
    const upload = () =>
      fetch(`${base}/storage/v1/object/${bucket}/${path}`, {
        method: "POST",
        headers: { ...headers, "content-type": contentType, "x-upsert": "true" },
        body: new Uint8Array(body),
      });
    let res = await upload();
    if (!res.ok && /bucket not found/i.test(await res.text().catch(() => ""))) {
      await createPrivateBucket(base, headers, bucket);
      res = await upload();
    }
    if (!res.ok) throw new Error(`Storage refused the file (${res.status})`);
  },
  async get(bucket, path) {
    const { base, headers } = config();
    const res = await fetch(`${base}/storage/v1/object/${bucket}/${path}`, { headers, cache: "no-store" });
    if (res.status === 404 || res.status === 400) return null;
    if (!res.ok) throw new Error(`Storage could not read the file (${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  },
  async remove(bucket, path) {
    const { base, headers } = config();
    const res = await fetch(`${base}/storage/v1/object/${bucket}/${path}`, { method: "DELETE", headers });
    if (!res.ok && res.status !== 404) throw new Error(`Storage could not delete the file (${res.status})`);
  },
};
