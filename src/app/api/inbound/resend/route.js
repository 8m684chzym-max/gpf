// Resend inbound webhook (email.received) — cartoes@gpf.golf → lib/inboundRound.js.
// Env: RESEND_WEBHOOK_SECRET (whsec_…, from the Resend webhook) and RESEND_API_KEY (a key
// that can read received emails; the SMTP key is sending-only). The webhook carries metadata
// only, so the email is fetched from the Resend API. Signature = Svix (HMAC-SHA256).
import { NextResponse } from "next/server";
import crypto from "node:crypto";
import { processHole19Email } from "@/lib/inboundRound";
import { logAudit } from "@/lib/data";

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

async function fetchReceived(id) {
  const r = await fetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(id)}`, {
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}` }, signal: AbortSignal.timeout(15000),
  });
  if (!r.ok) throw new Error(`Resend API ${r.status}`);
  return r.json();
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
    const report = await processHole19Email({ from: email.from || d.from, html: email.html || email.text || "", emailId: email.id });
    console.log("[inbound/hole19]", JSON.stringify(report));
    return NextResponse.json({ ok: true, report });
  } catch (e) {
    console.error("[inbound/hole19] failed:", e.message);
    await logAudit("inbound", "round.hole19.error", null, e.message);
    // 200 so Resend doesn't retry into duplicates; the member gets no email in this case.
    return NextResponse.json({ ok: false, error: e.message });
  }
}
