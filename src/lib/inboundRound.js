// cartoes@gpf.golf: a member forwards the Hole19 scorecard email after a round and GPF
//   1. identifies the member by the address it came from (their GPF account email), or by
//      the address Hole19 sent it to;
//   2. reads the card (lib/hole19.js), finds the course + tee (named as on myFPG), the playing
//      partner among GPF members (marker/witness) and creates the qualifying round, scored
//      and locked like any other card (9 holes → WHS 18-hole equivalent);
//   3. if the member linked myFPG and the marker has an FPG number, registers the card on
//      myFPG (with the real time it is registered), fills the holes and sends it;
//   then emails the member what happened.
// Email content is untrusted: the sender must be a member, the email must look like a Hole19
// scorecard, numbers are validated, and the member is always told by email what was done.
import { prisma } from "@/lib/prisma";
import { parseHole19 } from "@/lib/hole19";
import { getActiveCompetition, getScopedRounds, configFrom, logAudit } from "@/lib/data";
import { calcHandicap, auditRound, lockFor, nineOf } from "@/lib/scoring";
import { memberSession, lisbonNow } from "@/lib/myfpgAccount";
import { preRegister, setMarker, saveScores, sendCard } from "@/lib/myfpgSubmit";
import { sendMail, appUrl } from "@/lib/mail";

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
const STOP = new Set(["golf", "golfe", "club", "clube", "course", "campo", "resort", "palacio", "the", "de", "do", "da", "dos", "das", "e", "and", "9", "18", "holes"]);
const toks = (s) => norm(s).replace(/[^a-z0-9]+/g, " ").split(" ").filter((w) => w && !STOP.has(w));
const first = (s) => toks(String(s || "").split(/\s+/)[0])[0] || norm(s);

// Best GPF course (myFPG-named) for a Hole19 course label like "Palácio Estoril Golf (Blue) (9)".
export function matchCourse(label, courses) {
  const want = new Set(toks(label));
  let best = null, bs = 0;
  for (const c of courses) {
    const have = toks(c.name);
    if (!have.length) continue;
    const hit = have.filter((w) => want.has(w)).length;
    const score = hit / Math.max(have.length, want.size) + (hit === have.length ? 0.5 : 0) + (c.tees.some((t) => t.fpgCourseId) ? 0.05 : 0);
    if (hit && score > bs) { best = c; bs = score; }
  }
  return bs >= 0.75 ? best : null;
}

function pickTee(course, colour, women) {
  const tees = course.tees;
  if (women) { const w = tees.find((t) => t.name === `${colour} (W)`); if (w) return w; }
  return tees.find((t) => t.name === colour) || null;
}

export async function processHole19Email({ from, html, emailId }) {
  const report = { ok: false, steps: [], emailId };
  const say = (m) => report.steps.push(m);

  const card = parseHole19(html);
  if (!card) { say("Not a Hole19 scorecard email — ignored."); return report; }

  // 1. Member
  const sender = String(from || "").match(/[\w.+-]+@[\w.-]+/)?.[0]?.toLowerCase();
  const candidates = [sender, card.sentTo?.toLowerCase()].filter(Boolean);
  const user = await prisma.user.findFirst({ where: { OR: candidates.map((e) => ({ email: { equals: e, mode: "insensitive" } })) },
    select: { id: true, name: true, email: true, fpgNumber: true, declaredHandicap: true, manualHandicap: true, myfpgSecret: true } });
  if (!user) { say(`No GPF member with the email ${sender}.`); return report; }
  report.user = user.name;

  // 2. Card → round
  const ok = card.date && card.course && card.tee && card.strokes.length === card.holesCount && card.strokes.every((x) => Number.isInteger(x) && x >= 1 && x <= 20)
    && (card.holesCount === 9 || card.holesCount === 18);
  if (!ok) { say("The scorecard is incomplete (date, course, tee or hole scores missing)."); return finish(report, user, card); }
  const courses = await prisma.course.findMany({ include: { tees: true } });
  const course = matchCourse(card.course, courses);
  if (!course) { say(`Couldn't match "${card.course}" to a GPF course.`); return finish(report, user, card); }
  const tee = pickTee(course, card.tee, card.women);
  if (!tee) { say(`${course.name} has no ${card.tee} tee on GPF.`); return finish(report, user, card); }
  const holesPlayed = card.holesCount;
  const startHole = holesPlayed === 9 && card.startHole === 10 ? 10 : 1;
  const nine = nineOf(holesPlayed, startHole);
  const gross = card.strokes.reduce((a, b) => a + b, 0);
  report.round = { date: card.date, course: course.name, tee: tee.name, holes: card.strokes, gross, nine };

  // Marker / witness: a GPF member in the Hole19 group, matched by first name — preferring
  // members with an FPG number (needed for myFPG).
  const meFirst = first(card.firstName || user.name);
  const partners = card.players.filter((p) => first(p.name) !== meFirst || p.gross !== gross);
  const members = await prisma.user.findMany({ where: { id: { not: user.id }, role: { not: "ADMIN" } }, select: { id: true, name: true, fpgNumber: true } });
  let marker = null;
  for (const p of partners) {
    const named = members.filter((m) => first(m.name) === first(p.name));
    const fed = named.filter((m) => m.fpgNumber);
    marker = (fed.length === 1 && fed[0]) || (named.length === 1 && named[0]) || null;
    if (marker) break;
  }
  say(marker ? `Marker: ${marker.name}${marker.fpgNumber ? ` (federado ${marker.fpgNumber})` : " (no FPG number)"}.` : "No GPF member found among the playing partners.");

  const comp = await getActiveCompetition();
  const day = new Date(`${card.date}T00:00:00Z`);
  let round = await prisma.round.findFirst({ where: { userId: user.id, teeId: tee.id, gross, date: day, status: { not: "REJECTED" } }, include: { myfpgCard: true } });
  if (round) say("This round was already on GPF — not added again.");
  else {
    const index = calcHandicap(user, await getScopedRounds(comp.id), configFrom(comp)).value;
    const audit = auditRound({ gross, tee, holes: card.strokes, nine, points: null }, index);
    const lock = index != null ? lockFor({ gross, tee, holes: card.strokes, nine }, index) : {};
    const held = audit.flagged || !marker;
    round = await prisma.round.create({
      data: {
        userId: user.id, competitionId: comp.id, type: "QUALIFYING", date: day, courseId: course.id, teeId: tee.id, gross,
        holesPlayed, startHole, partnerId: marker?.id ?? null, source: "MANUAL", // Hole19 recorded in reviewedBy + audit ...lock,
        ...(held ? { status: "PENDING" } : { status: "APPROVED", reviewedBy: "Auto-approved (Hole19)", reviewedAt: new Date() }),
        scorecard: { create: { holes: card.strokes, points: card.points ?? null,
          outScore: startHole === 1 ? card.strokes.slice(0, 9).reduce((a, b) => a + b, 0) : null,
          inScore: holesPlayed === 18 ? card.strokes.slice(9).reduce((a, b) => a + b, 0) : startHole === 10 ? gross : null } },
      },
      include: { myfpgCard: true },
    });
    report.points = lock.lockedPoints ?? null;
    say(`Round added to GPF: ${course.name} ${tee.name}${nine ? ` (${nine} 9)` : ""}, gross ${gross}${lock.lockedPoints != null ? `, ${nine ? `${audit.computed} pts on the 9 → ${lock.lockedPoints} on Rank` : `${lock.lockedPoints} Stableford points`}` : ""}${held ? " — waiting for committee approval" + (marker ? "" : " (no witness)") : ""}.`);
    await logAudit(user.name, "round.hole19", round.id, `${course.name} ${tee.name} ${card.date} gross ${gross}${nine ? ` ${nine} 9` : ""}`);
  }

  // 3. myFPG
  if (round.myfpgCard?.status === "SENT") say("Already sent to myFPG.");
  else if (!user.myfpgSecret) say("myFPG not linked in your GPF profile — not sent to myFPG.");
  else if (!marker?.fpgNumber) say("No marker with an FPG number — not sent to myFPG.");
  else if (card.date !== lisbonNow().date) say("The round isn't from today — myFPG only takes cards on the day, not sent.");
  else {
    try {
      const s = await memberSession(user.id);
      const holes = holesPlayed === 9 ? (startHole === 10 ? "9b" : "9f") : "18";
      const now = lisbonNow();
      const reg = await preRegister(s, { date: card.date, time: now.time, description: "GPF · Hole19", fpgCourseId: tee.fpgCourseId, courseName: course.name, teeName: tee.name.replace(/ \(W\)$/, ""), holes });
      const m = await setMarker(s, reg.cardId, marker.fpgNumber);
      await prisma.myFpgCard.upsert({
        where: { id: reg.cardId },
        create: { id: reg.cardId, userId: user.id, roundId: round.id, teeId: tee.id, date: card.date, time: now.time, holes, fpgCourse: reg.course.text, markerFedNo: marker.fpgNumber, markerName: m.name || marker.name },
        update: { roundId: round.id },
      });
      await saveScores(s, reg.cardId, card.strokes, startHole);
      const status = await sendCard(s, reg.cardId);
      await prisma.myFpgCard.update({ where: { id: reg.cardId }, data: { status: "SENT", fpgStatus: status || null, sentAt: new Date() } });
      say(`Sent to myFPG (card ${reg.cardId}, marker ${m.name || marker.name})${status ? ` — ${status}` : ""}.`);
      report.myfpg = { cardId: reg.cardId, status };
      await logAudit(user.name, "myfpg.send.hole19", reg.cardId, `${status || "sent"}`);
    } catch (e) { say(`myFPG: ${e.message}`); report.myfpgError = e.message; }
  }
  report.ok = true;
  return finish(report, user, card);
}

async function finish(report, user, card) {
  if (user?.email) {
    const lines = report.steps.map((s) => `• ${s}`);
    await sendMail({
      to: user.email,
      subject: report.ok ? `GPF: Hole19 round ${card?.date ?? ""} processed` : "GPF: couldn't process your Hole19 email",
      text: [`Hi ${user.name.split(" ")[0]},`, "", ...lines, "", `Your rounds: ${appUrl()}/profile`].join("\n"),
    }).catch(() => {});
  }
  return report;
}
