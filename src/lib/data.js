// Server helpers: load the active competition and its rounds, shaped for scoring.
import { prisma } from "@/lib/prisma";
import { nineOf } from "@/lib/scoring";

export async function getActiveCompetition() {
  let comp = await prisma.competition.findFirst({ where: { active: true }, orderBy: { year: "desc" } });
  if (!comp) comp = await prisma.competition.findFirst({ orderBy: { year: "desc" } });
  return comp;
}

export function configFrom(comp) {
  return {
    year: comp.year,
    qualifyingRoundsRequired: comp.qualifyingRoundsRequired,
    handicapAllowance: comp.handicapAllowance,
    roundingMode: comp.roundingMode,
    tiebreak: comp.tiebreak,
    weekendDates: { r1: comp.r1Date, r2: comp.r2Date },
    qualifyingLocked: comp.qualifyingLocked,
    weekendLocked: comp.weekendLocked,
  };
}

// Returns rounds flattened for the scoring engine (includes tee data for WHS calculations).
export async function getScopedRounds(competitionId) {
  const rounds = await prisma.round.findMany({
    where: { competitionId },
    include: { tee: { include: { course: { select: { name: true } } } }, scorecard: true, user: { select: { fpgNumber: true, fpgResultsAt: true } }, myfpgCard: { select: { status: true } } },
  });
  return rounds.map((r) => ({
    id: r.id, userId: r.userId, type: r.type, roundNo: r.roundNo, status: r.status, date: r.date,
    gross: r.gross, parAtTee: r.tee?.par ?? 72, tee: r.tee, holes: r.scorecard?.holes ?? null,
    nine: nineOf(r.holesPlayed, r.startHole),
    points: r.scorecard?.points ?? null,
    lockedPoints: r.lockedPoints, lockedIndex: r.lockedIndex, lockedCourseHcp: r.lockedCourseHcp,
    fpgScoreId: r.fpgScoreId, sentToFpg: r.myfpgCard?.status === "SENT", submittedOn: r.createdAt ? new Date(r.createdAt).toLocaleDateString("en-CA", { timeZone: "Europe/Lisbon" }) : null, fpgOnly: !!(r.user?.fpgNumber && r.user?.fpgResultsAt),
  }));
}

export async function logAudit(actor, action, targetId, details) {
  try { await prisma.auditLog.create({ data: { actor, action, targetId, details } }); } catch { /* ignore */ }
}
