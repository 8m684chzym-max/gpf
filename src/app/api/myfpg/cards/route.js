// Pre-register a general-play card on myFPG, with the marker — BEFORE the round starts
// (FPG Handicap Rule 2.1a(iii)). Called by Play › Start round.
// Body: { date: "YYYY-MM-DD", teeId, markerId, nine?: "front"|"back" }   → { cardId, marker, course, holes }
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/guard";
import { logAudit } from "@/lib/data";
import { memberSession, lisbonNow, NotLinkedError } from "@/lib/myfpgAccount";
import { preRegister, setMarker } from "@/lib/myfpgSubmit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const b = await req.json().catch(() => ({}));
  const now = lisbonNow();
  const date = String(b.date || "").slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return NextResponse.json({ error: "Missing date." }, { status: 400 });
  if (date < now.date) return NextResponse.json({ error: "A myFPG card has to be pre-registered before the round — this date has passed." }, { status: 400 });

  const [tee, marker] = await Promise.all([
    prisma.tee.findUnique({ where: { id: String(b.teeId || "") }, include: { course: { select: { name: true } } } }),
    prisma.user.findUnique({ where: { id: String(b.markerId || "") }, select: { id: true, name: true, fpgNumber: true } }),
  ]);
  if (!tee) return NextResponse.json({ error: "Unknown tee." }, { status: 400 });
  if (!marker || marker.id === user.id) return NextResponse.json({ error: "Choose another GPF member as marker." }, { status: 400 });
  if (!marker.fpgNumber) return NextResponse.json({ error: `${marker.name} has no FPG federation number on GPF, so can't be your myFPG marker.` }, { status: 400 });

  let s;
  try { s = await memberSession(user.id); }
  catch (e) { return NextResponse.json({ error: e.message }, { status: e instanceof NotLinkedError ? 409 : 502 }); }

  // Today: the time now. A later date: the time given, or 08:00.
  const time = date === now.date ? now.time : (/^\d{2}:\d{2}$/.test(b.time || "") ? b.time : "08:00");
  const holes = b.nine === "back" ? "9b" : b.nine === "front" ? "9f" : "18";
  let cardId = null;
  try {
    const reg = await preRegister(s, { date, time, description: "GPF", fpgCourseId: tee.fpgCourseId, courseName: tee.course.name, teeName: tee.name, holes });
    cardId = reg.cardId;
    if (!tee.fpgCourseId) await prisma.tee.update({ where: { id: tee.id }, data: { fpgCourseId: reg.course.value } }).catch(() => {});
    const m = await setMarker(s, cardId, marker.fpgNumber);
    await prisma.myFpgCard.create({ data: {
      id: cardId, userId: user.id, teeId: tee.id, date, time, holes, fpgCourse: reg.course.text,
      markerFedNo: marker.fpgNumber, markerName: m.name || marker.name, status: "PREREGISTERED",
    } });
    await logAudit(user.name, "myfpg.preregister", cardId, `${date} ${time} ${reg.course.text} · ${holes} · marker ${marker.fpgNumber}`);
    return NextResponse.json({ ok: true, cardId, time, holes, course: reg.course.text, marker: { name: m.name || marker.name, fedNo: marker.fpgNumber, hcp: m.hcp || null } });
  } catch (e) {
    // The card may exist on myFPG without its marker: keep it so it can be fixed or deleted there.
    if (cardId) await prisma.myFpgCard.upsert({
      where: { id: cardId },
      create: { id: cardId, userId: user.id, teeId: tee.id, date, time, holes, markerFedNo: marker.fpgNumber, status: "ERROR", error: e.message },
      update: { status: "ERROR", error: e.message },
    }).catch(() => {});
    return NextResponse.json({ error: `myFPG: ${e.message}`, cardId }, { status: 502 });
  }
}
