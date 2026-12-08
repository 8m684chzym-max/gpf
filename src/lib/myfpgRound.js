// Send a round that is already on GPF to myFPG, using the round owner's linked myFPG account.
// Marker = the round's member witness (needs an FPG number). Registers the card (real time if
// today, 08:00 for an earlier date), sets the marker, fills the holes and sends it.
// A card left half-done (PREREGISTERED/ERROR) for the same round is reused, not duplicated.
import { prisma } from "@/lib/prisma";
import { logAudit } from "@/lib/data";
import { memberSession, lisbonNow } from "@/lib/myfpgAccount";
import { preRegister, setMarker, saveScores, sendCard, cardStatus } from "@/lib/myfpgSubmit";

export const MYFPG_DAYS = 7;
// Oldest date myFPG still accepts (today minus 7 days), as YYYY-MM-DD.
export function fpgWindowStart(today) {
  const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() - MYFPG_DAYS);
  return d.toISOString().slice(0, 10);
}

export class SendError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

export async function sendRoundToMyFpg(roundId, actorName) {
  const round = await prisma.round.findUnique({
    where: { id: String(roundId) },
    include: {
      scorecard: true, tee: { include: { course: { select: { name: true } } } }, myfpgCard: true,
      user: { select: { id: true, name: true, myfpgSecret: true } },
      partner: { select: { id: true, name: true, fpgNumber: true } },
    },
  });
  if (!round) throw new SendError("Round not found.", 404);
  if (round.myfpgCard?.status === "SENT" || round.fpgScoreId) return { already: true, cardId: round.myfpgCard?.id ?? null, status: round.myfpgCard?.fpgStatus ?? null };
  if (!round.user.myfpgSecret) throw new SendError(`${round.user.name} hasn't linked myFPG in the GPF profile.`, 409);
  if (!round.partner) throw new SendError("This round has no member witness to act as myFPG marker.");
  if (!round.partner.fpgNumber) throw new SendError(`${round.partner.name} (the witness) has no FPG federation number on GPF, so can't be the myFPG marker.`);
  const want = round.holesPlayed === 9 ? 9 : 18;
  const startHole = want === 9 && round.startHole === 10 ? 10 : 1;
  const strokes = round.scorecard?.holes;
  if (!Array.isArray(strokes) || strokes.length !== want) throw new SendError(`myFPG needs the ${want} hole scores — edit the round and add them.`);

  const holes = want === 9 ? (startHole === 10 ? "9b" : "9f") : "18";
  const date = round.date.toISOString().slice(0, 10);
  const now = lisbonNow();
  if (date > now.date) throw new SendError("The round is dated in the future.");
  if (date < fpgWindowStart(now.date)) throw new SendError(`myFPG only takes cards from the last ${MYFPG_DAYS} days — this round (${date}) is too old to send.`);
  const s = await memberSession(round.user.id);

  let card = round.myfpgCard && round.myfpgCard.date === date && round.myfpgCard.holes === holes && round.myfpgCard.markerName ? round.myfpgCard : null;
  try {
    if (!card) {
      const time = date === now.date ? now.time : "08:00";
      const reg = await preRegister(s, { date, time, description: "GPF", fpgCourseId: round.tee.fpgCourseId, courseName: round.tee.course.name, teeName: round.tee.name.replace(/ \(W\)$/, ""), holes });
      if (round.myfpgCard) await prisma.myFpgCard.update({ where: { id: round.myfpgCard.id }, data: { roundId: null } }).catch(() => {});
      card = await prisma.myFpgCard.create({ data: {
        id: reg.cardId, userId: round.user.id, roundId: round.id, teeId: round.teeId, date, time, holes, fpgCourse: reg.course.text,
        markerFedNo: round.partner.fpgNumber, status: "PREREGISTERED",
      } });
      const m = await setMarker(s, card.id, round.partner.fpgNumber);
      card = await prisma.myFpgCard.update({ where: { id: card.id }, data: { markerName: m.name || round.partner.name } });
    }
    await saveScores(s, card.id, strokes, startHole);
    const status = await sendCard(s, card.id);
    const late = now.date > date;
    await prisma.myFpgCard.update({ where: { id: card.id }, data: { status: "SENT", fpgStatus: status || null, error: null, sentAt: new Date() } });
    await logAudit(actorName || round.user.name, "myfpg.send.round", card.id, `${round.user.name} ${date} ${round.gross} gross · marker ${round.partner.fpgNumber} · ${status || "sent"}${late ? " · late" : ""}`);
    return { cardId: card.id, status, late, marker: card.markerName || round.partner.name };
  } catch (e) {
    if (card) {
      const st = await cardStatus(s, card.id).catch(() => "");
      await prisma.myFpgCard.update({ where: { id: card.id }, data: { status: "ERROR", fpgStatus: st || null, error: e.message } }).catch(() => {});
    }
    throw new SendError(`myFPG: ${e.message}`, 502);
  }
}
