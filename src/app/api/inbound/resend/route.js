// Resend inbound webhook (email.received) — cartoes@gpf.golf → lib/inboundRound.js (Hole19 emails + scorecard images).
// Env: RESEND_WEBHOOK_SECRET (whsec_…, from the Resend webhook) and RESEND_API_KEY (a key
// that can read received emails; the SMTP key is sending-only). The webhook carries metadata
// only, so the email is fetched from the Resend API. Signature = Svix (HMAC-SHA256).
import { NextResponse } from "next/server";
import crypto from "node:crypto";
import { processInboundEmail } from "@/lib/inboundRound";
import { logAudit } from "@/lib/data";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
const INBOX = (process.env.HOLE19_INBOX || "cartoes@gpf.golf").toLowerCase();

function verify(payload, h) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return false;
  const id = h.get("svix-id"), ts = h.get("svix-timestamp"), sig = h.get("svix-signature");
  if (!id || !ts || !sig) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false; // replay window
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const expected = crypto.createHmac("sha256", key).update(`${id}.${ts}.${payload}`).digest("base64");
  return sig.split(" ").some((part) => {
    const v = part.split(",")[1] || "";
    return v.length === expected.length && crypto.timingSafeEqual(Buffer.from(v), Buffer.from(expected));
  });
}

// Fallback while there is no full-access RESEND_API_KEY: an admin can stash the email body in
// gpf."InboundEmail" (id = Resend email id) and replay the webhook event.
async function stashed(id) {
  const rows = await prisma.$queryRaw`SELECT id, "from", html FROM gpf."InboundEmail" WHERE id = ${id} LIMIT 1`;
  return rows[0] || null;
}

async function fetchReceived(id) {
  const s = await stashed(id).catch(() => null);
  if (s) return s;
  if (!process.env.RESEND_API_KEY) throw new Error("RESEND_API_KEY missing and no stashed email");
  const r = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` }, signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`Resend API ${r.status}`);
  return r.json();
}

// Scorecard images/PDFs attached to the email (Golf GameBook sends "Scorecard.png").
const CARD_TYPES = /^(image\/(png|jpe?g|webp|gif)|application\/pdf)$/i;
async function fetchImages(id) {
  if (!process.env.RESEND_API_KEY) return [];
  const r = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(id)}/attachments`, {
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` }, signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`Resend attachments API ${r.status}`);
  const list = ((await r.json()).data || []).filter((a) => CARD_TYPES.test(a.content_type || "") && a.download_url);
  const out = [];
  for (const a of list.slice(0, 2)) {
    if (a.size && a.size > 5_000_000) { out.push({ filename: a.filename, contentType: a.content_type, size: a.size }); continue; }
    const f = await fetch(a.download_url, { signal: AbortSignal.timeout(15000) });
    if (!f.ok) continue;
    const buf = Buffer.from(await f.arrayBuffer());
    out.push({ filename: a.filename, contentType: a.content_type.toLowerCase().replace("image/jpg", "image/jpeg"), size: buf.length, base64: buf.toString("base64") });
  }
  return out;
}

export async function POST(req) {
  const payload = await req.text();
  if (!verify(payload, req.headers)) return NextResponse.json({ error: "Bad signature" }, { status: 401 });
  let event;
  try { event = JSON.parse(payload); } catch { return NextResponse.json({ error: "Bad payload" }, { status: 400 }); }
  if (event.type !== "email.received") return NextResponse.json({ ok: true, ignored: event.type });

  const d = event.data || {};
  const to = [].concat(d.to || []).map((x) => String(x).toLowerCase());
  if (!to.some((x) => x.includes(INBOX))) return NextResponse.json({ ok: true, ignored: "other inbox" });
  try {
    const email = await fetchReceived(d.email_id || d.id);
    const id = email.id || d.email_id || d.id;
    const images = await fetchImages(id).catch((e) => { console.error("[inbound] attachments:", e.message); return []; });
    const report = await processInboundEmail({
      from: email.from || d.from, html: email.html || email.text || "", text: email.text || "", subject: email.subject || d.subject || "",
      receivedAt: email.created_at || d.created_at || new Date().toISOString(), images, emailId: id,
    });
    console.log("[inbound/scorecard]", JSON.stringify(report));
    return NextResponse.json({ ok: true, report });
  } catch (e) {
    console.error("[inbound/scorecard] failed:", e.message);
    await logAudit("inbound", "round.hole19.error", null, e.message);
    // 200 so Resend doesn't retry into duplicates; the member gets no email in this case.
    return NextResponse.json({ ok: false, error: e.message });
  }
}
