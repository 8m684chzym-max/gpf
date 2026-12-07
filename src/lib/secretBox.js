// Symmetric encryption for secrets GPF has to give back in clear (the myFPG password —
// a hash would be useless, we must log in with it). AES-256-GCM, server-side only.
//
// Key: MYFPG_CRED_KEY in Vercel = 32 random bytes, base64.
//   Generate: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
// Losing or rotating the key makes every stored password unreadable: members just
// link myFPG again from their profile.
//
// Stored format: "v1:<iv b64>:<tag b64>:<ciphertext b64>"
import crypto from "node:crypto";

function key() {
  const raw = process.env.MYFPG_CRED_KEY;
  if (!raw) throw new Error("MYFPG_CRED_KEY is not set in Vercel.");
  const k = Buffer.from(raw, "base64");
  if (k.length !== 32) throw new Error("MYFPG_CRED_KEY must be 32 bytes, base64-encoded.");
  return k;
}

export function seal(plain, aad = "") {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", key(), iv);
  if (aad) c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(String(plain), "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), ct.toString("base64")].join(":");
}

// aad binds the ciphertext to its owner (the user id): a sealed value copied onto
// another member's row does not open.
export function open(sealed, aad = "") {
  const [v, iv, tag, ct] = String(sealed || "").split(":");
  if (v !== "v1" || !iv || !tag || !ct) throw new Error("Stored secret is not in a known format.");
  const d = crypto.createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  if (aad) d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(ct, "base64")), d.final()]).toString("utf8");
}
