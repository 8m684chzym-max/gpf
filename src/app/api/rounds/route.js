import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/guard";
import { getActiveCompetition, logAudit, getScopedRounds, configFrom } from "@/lib/data";
import { calcHandicap, auditRound, lockFor, nineOf } from "@/lib/scoring";

const USER_HCP = { id: true, name: true, declaredHandicap: true, manualHandicap: true };

export const dynamic = 'force-dynamic';

export async function GET(req) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const scope = new URL(req.url).searchParams.get("scope");
  const comp = await getActiveCompetition();
  const where = { competitionId: comp.id };
  if (!(scope === "all" && user.role === "ADMIN")) where.userId = user.id;
  const rounds = await prisma.round.findMany({
    where, orderBy: { createdAt: "desc" },
    include: { course: true, tee: true, scorecard: true, partner: { select: { name: true, fpgNumber: true } }, user: { select: { name: true } }, myfpgCard: { select: { status: true, fpgStatus: true } } },
  });
  if (scope === "all" && user.role === "ADMIN") {
    // Committee view: check each card against the player's appointed index.
    const config = configFrom(comp);
    const scoped = await getScopedRounds(comp.id);
    const people = await prisma.user.findMany({ select: USER_HCP });
    const idx = new Map(people.map((u) => [u.id, calcHandicap(u, scoped, config).value]));
    for (const r of rounds) {
      if (r.type !== "QUALIFYING") continue;
      r.audit = auditRound({ gross: r.gross, tee: r.tee, holes: r.scorecard?.holes ?? null, nine: nineOf(r.holesPlayed, r.startHole), points: r.scorecard?.points ?? null }, r.lockedIndex ?? idx.get(r.userId));
    }
  }
  return NextResponse.json({ rounds });
}

export async function POST(req) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const b = await req.json();
  const comp = await getActiveCompetition();
  if (b.type === "QUALIFYING" && comp.qualifyingLocked) return NextResponse.json({ error: "Qualifying is locked." }, { status: 403 });
  if (b.type === "WEEKEND" && comp.weekendLocked) return NextResponse.json({ error: "GPF Open scores are locked." }, { status: 403 });
  if (!b.date || !b.courseId || !b.teeId || b.gross == null) return NextResponse.json({ error: "Missing required fields." }, { status: 400 });
  if (b.type === "WEEKEND") {
    const existing = await prisma.round.findFirst({ where: { userId: user.id, competitionId: comp.id, type: "WEEKEND", status: { not: "REJECTED" } } });
    if (existing) return NextResponse.json({ error: "You've already entered your GPF Open round." }, { status: 409 });
  }
  // 9-hole qualifying cards: holesPlayed 9, startHole 1 (front) or 10 (back). The GPF Open is 18 holes.
  const holesPlayed = Number(b.holesPlayed) === 9 ? 9 : 18;
  const startHole = holesPlayed === 9 && Number(b.startHole) === 10 ? 10 : 1;
  if (holesPlayed === 9 && b.type !== "QUALIFYING") return NextResponse.json({ error: "The GPF Open is played over 18 holes." }, { status: 400 });
  const nine = nineOf(holesPlayed, startHole);
  if (holesPlayed === 9 && (Number(b.gross) < 9 || Number(b.gross) > 100)) return NextResponse.json({ error: "A 9-hole gross must be between 9 and 100." }, { status: 400 });
  const holes = Array.isArray(b.holes) && b.holes.length === holesPlayed ? b.holes.map(Number) : null;
  if (holes && holes.some((x) => !Number.isInteger(x) || x < 1 || x > 20))
    return NextResponse.json({ error: "Each hole score must be a whole number between 1 and 20." }, { status: 400 });
  if (holes && holes.reduce((s, x) => s + x, 0) !== Number(b.gross))
    return NextResponse.json({ error: `Hole scores add up to ${holes.reduce((s, x) => s + x, 0)}, but the gross entered is ${b.gross}.` }, { status: 400 });
  if (b.type === "QUALIFYING" && !b.partnerId) return NextResponse.json({ error: "A qualifying round needs a member witness." }, { status: 400 });
  // Double tap on Submit: the same card again within 10 minutes.
  const twin = await prisma.round.findFirst({ where: { userId: user.id, teeId: b.teeId, gross: Number(b.gross), date: new Date(b.date), status: { not: "REJECTED" }, createdAt: { gte: new Date(Date.now() - 10 * 60 * 1000) } }, select: { id: true } });
  if (twin) return NextResponse.json({ error: "This card was just submitted — it's already on GPF." }, { status: 409 });

  // Qualifying cards: points are recomputed from strokes with the player's registered
  // index (the FPG index, refreshed weekly) — never the handicap or points on the card —
  // and LOCKED: later handicap changes don't rescore this card.
  // A card claiming more than that goes to the committee instead of straight onto the road.
  let audit = null, lock = {};
  const cardHandicap = b.cardHandicap === "" || b.cardHandicap == null || Number.isNaN(Number(b.cardHandicap)) ? null : Math.round(Number(b.cardHandicap));
  if (b.type === "QUALIFYING") {
    const tee = await prisma.tee.findUnique({ where: { id: b.teeId } });
    const me = await prisma.user.findUnique({ where: { id: user.id }, select: USER_HCP });
    const index = calcHandicap(me, await getScopedRounds(comp.id), configFrom(comp)).value;
    audit = auditRound({ gross: Number(b.gross), tee, holes, nine, points: b.points ?? null }, index);
    if (index != null) lock = lockFor({ gross: Number(b.gross), tee, holes, nine }, index);
  }
  const held = audit?.flagged;

  const round = await prisma.round.create({
    data: {
      userId: user.id, competitionId: comp.id, type: b.type, roundNo: b.type === "WEEKEND" ? 1 : null,
      date: new Date(b.date), courseId: b.courseId, teeId: b.teeId, gross: Number(b.gross), holesPlayed, startHole,
      partnerId: b.type === "QUALIFYING" ? b.partnerId : null, source: b.source === "OCR" ? "OCR" : "MANUAL",
      ...lock, cardHandicap,
      ...(held ? { status: "PENDING" } : { status: "APPROVED", reviewedBy: "Auto-approved", reviewedAt: new Date() }),
      scorecard: (holes || b.points != null || b.putts != null) ? {
        create: {
          holes: holes ?? [],
          outScore: b.out ?? null, inScore: b.in ?? null, points: b.points ?? null,
          fairwaysPct: b.fairwaysPct ?? null, girPct: b.girPct ?? null, putts: b.putts ?? null,
          bestHole: b.bestHole ?? null, leaderboardPos: b.leaderboardPos ?? null,
        },
      } : undefined,
    },
  });
  await logAudit(user.name, held ? "round.submit.held" : "round.submit", round.id,
    `${b.type}${nine ? ` ${nine} 9` : ""} gross ${b.gross}` + (audit ? ` · card ${audit.card ?? "—"} pts vs locked ${lock.lockedPoints ?? "—"} (index ${lock.lockedIndex ?? "—"}, CH ${lock.lockedCourseHcp ?? "—"}${cardHandicap != null ? `, card hcp ${cardHandicap}` : ""})` : ""));
  // Tell the player when the card was marked off a different handicap than the registered one.
  const hcpNote = cardHandicap != null && lock.lockedCourseHcp != null && cardHandicap !== lock.lockedCourseHcp
    ? `Your card shows handicap ${cardHandicap}; your registered index ${lock.lockedIndex} gives course handicap ${lock.lockedCourseHcp} on this tee, so points were recalculated.`
    : null;
  return NextResponse.json({ ok: true, id: round.id, held: !!held, nine,
    points: lock.lockedPoints ?? audit?.computed ?? null, ninePoints: nine ? audit?.computed ?? null : null, index: lock.lockedIndex ?? null, courseHcp: lock.lockedCourseHcp ?? null, hcpNote,
    message: held ? `Card says ${audit.card} pts; your strokes are worth ${audit.computed} pts off ${nine ? "9-hole " : ""}course handicap ${audit.ch}. Sent to the committee for review.` : null });
}
