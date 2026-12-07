// Fill in and send a pre-registered myFPG card with a GPF round's hole scores.
// Called by Play › Finish (after the round is on GPF). Retry-safe: a failed card can be sent again.
// Body: { roundId }  → { status, late }
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/guard";
import { logAudit } from "@/lib/data";
import { memberSession, lisbonNow, NotLinkedError } from "@/lib/myfpgAccount";
import { saveScores, sendCard, cardStatus } from "@/lib/myfpgSubmit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req, ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const { roundId } = await req.json().catch(() => ({}));

  const card = await prisma.myFpgCard.findUnique({ where: { id: String(id) } });
  if (!card || card.userId !== user.id) return NextResponse.json({ error: "Card not found." }, { status: 404 });
  if (card.status === "SENT") return NextResponse.json({ ok: true, status: card.fpgStatus, already: true });

  const round = await prisma.round.findUnique({ where: { id: String(roundId || card.roundId || "") }, include: { scorecard: true } });
  if (!round || round.userId !== user.id) return NextResponse.json({ error: "Round not found." }, { status: 404 });
  const holes = round.scorecard?.holes;
  const want = card.holes === "9f" || card.holes === "9b" ? 9 : 18;
  const startHole = card.holes === "9b" ? 10 : 1;
  if (round.holesPlayed !== want || (want === 9 && round.startHole !== startHole))
    return NextResponse.json({ error: `The myFPG card was pre-registered for ${want === 9 ? `the ${startHole === 10 ? "back" : "front"} 9` : "18 holes"}, but this round is ${round.holesPlayed === 9 ? `the ${round.startHole === 10 ? "back" : "front"} 9` : "18 holes"}.` }, { status: 400 });
  if (!Array.isArray(holes) || holes.length !== want) return NextResponse.json({ error: `This round doesn't have its ${want} hole scores.` }, { status: 400 });
  if (round.date.toISOString().slice(0, 10) !== card.date) return NextResponse.json({ error: `The round is dated ${round.date.toISOString().slice(0, 10)}, but the myFPG card is for ${card.date}.` }, { status: 400 });
  if (round.teeId !== card.teeId) return NextResponse.json({ error: "The round was played from a different tee than the one pre-registered on myFPG." }, { status: 400 });

  await prisma.myFpgCard.update({ where: { id: card.id }, data: { roundId: round.id } });

  let s;
  try { s = await memberSession(user.id); }
  catch (e) { return NextResponse.json({ error: e.message }, { status: e instanceof NotLinkedError ? 409 : 502 }); }

  try {
    await saveScores(s, card.id, holes, startHole);
    const status = await sendCard(s, card.id);
    // FPG Rule 4.3: same day, before midnight. myFPG still takes it later, but flags it to the club.
    const late = lisbonNow().date > card.date;
    await prisma.myFpgCard.update({ where: { id: card.id }, data: { status: "SENT", fpgStatus: status || null, error: null, sentAt: new Date() } });
    await logAudit(user.name, "myfpg.send", card.id, `${holes.reduce((a, x) => a + x, 0)} gross · ${status || "sent"}${late ? " · after midnight" : ""}`);
    return NextResponse.json({ ok: true, status, late });
  } catch (e) {
    const status = await cardStatus(s, card.id).catch(() => "");
    await prisma.myFpgCard.update({ where: { id: card.id }, data: { status: "ERROR", fpgStatus: status || null, error: e.message } });
    return NextResponse.json({ error: `myFPG: ${e.message}`, status }, { status: 502 });
  }
}
