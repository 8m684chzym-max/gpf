// cartoes@gpf.golf: a member forwards the Hole19 scorecard email — or emails a scorecard image,
// e.g. Golf GameBook's "Scorecard.png" share — after a round and GPF
//   1. identifies the member by the address it came from (their GPF account email), or by
//      the address Hole19 sent it to;
//   2. reads the card (lib/hole19.js), finds the course + tee (named as on myFPG), the playing
//      partner among GPF members (marker/witness) and creates the qualifying round, scored
//      and locked like any other card (9 holes → WHS 18-hole equivalent);
//   3. if the member linked myFPG and the marker has an FPG number, registers the card on
//      myFPG (with the real time it is registered), fills the holes and sends it;
//   then emails the member what happened.
// Date, tee and marker can also be written in the subject or body (lib/emailNotes.js): date and
// tee fill what the card doesn't show; a written marker wins over the playing partners. Emailing
// the card again with the missing marker or date completes the pending round.
// Email content is untrusted: the sender must be a member, the email must look like a Hole19
// scorecard, numbers are validated, and the member is always told by email what was done.
import { prisma } from "@/lib/prisma";
import { parseHole19, COLOURS, teeColourFrom } from "@/lib/hole19";
import { readEmailNotes } from "@/lib/emailNotes";
import { extractEmailedScorecard } from "@/lib/anthropic";
import { getActiveCompetition, getScopedRounds, configFrom, logAudit } from "@/lib/data";
import { calcHandicap, auditRound, lockFor, nineOf } from "@/lib/scoring";
import { lisbonNow } from "@/lib/myfpgAccount";
import { sendRoundToMyFpg } from "@/lib/myfpgRound";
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

const MAX_IMAGE_BYTES = 5_000_000;

async function findMember(emails) {
  const list = [...new Set(emails.filter(Boolean).map((e) => e.toLowerCase()))];
  if (!list.length) return null;
  return prisma.user.findFirst({ where: { OR: list.map((e) => ({ email: { equals: e, mode: "insensitive" } })) },
    select: { id: true, name: true, email: true, fpgNumber: true, declaredHandicap: true, manualHandicap: true, myfpgSecret: true } });
}

// Scorecard image (Golf GameBook share, screenshot…) → the same card shape parseHole19 returns.
async function cardFromImage(image, { user }) {
  const x = await extractEmailedScorecard(image.base64, image.contentType);
  const players = (Array.isArray(x?.players) ? x.players : []).map((p) => ({
    name: p?.name || "", gross: Number.isFinite(p?.gross) ? p.gross : null, points: Number.isFinite(p?.points) ? p.points : null,
    holes: Array.isArray(p?.holes) ? p.holes.map(Number) : [],
  }));
  if (!players.length) throw new Error("no player scores found on the image");
  const meFirst = first(user.name);
  const mine = players.filter((p) => first(p.name) === meFirst);
  const me = players.length === 1 ? players[0] : mine.length === 1 ? mine[0] : null;
  if (!me) throw new Error(`couldn't tell which player on the card is you (players: ${players.map((p) => p.name || "?").join(", ")})`);

  const date = /^\d{4}-\d{2}-\d{2}$/.test(x.date || "") ? x.date : null;
  const tee = teeColourFrom(x.tee) || (x.tee && COLOURS[String(x.tee).toUpperCase()]) || null;
  const holesCount = x.holesPlayed === 9 || x.holesPlayed === 18 ? x.holesPlayed : me.holes.length;
  return {
    app: x.app || null, course: x.course || null, date, tee, women: x.women === true, holesCount,
    startHole: x.startHole === 10 ? 10 : 1, strokes: me.holes, gross: me.gross, points: me.points,
    firstName: me.name, players: players.map(({ name, gross, points }) => ({ name, gross, points })),
  };
}

// Entry point for every email to cartoes@gpf.golf. A member who emails always gets a reply.
export async function processInboundEmail({ from, html, text, subject, receivedAt, images = [], emailId }) {
  const report = { ok: false, steps: [], emailId };
  const say = (m) => report.steps.push(m);
  const sender = String(from || "").match(/[\w.+-]+@[\w.-]+/)?.[0]?.toLowerCase();

  let card = parseHole19(html);
  let source = "Hole19";
  const user = await findMember([sender, card?.sentTo]);
  if (!user) { say(`No GPF member with the email ${sender}.`); return report; } // strangers get nothing (no AI spend, no reply)
  report.user = user.name;

  if (!card) {
    const image = images.find((a) => a.base64 && a.size <= MAX_IMAGE_BYTES);
    if (!image) {
      say(images.length ? "The attached image is too large (max 5 MB)." : "No scorecard found — this isn't a Hole19 scorecard email and there's no scorecard image (PNG/JPG/PDF) attached.");
      return finish(report, user, null, "scorecard");
    }
    try { card = await cardFromImage(image, { user }); }
    catch (e) { say(`Couldn't read the scorecard image: ${e.message}.`); return finish(report, user, null, "scorecard"); }
    source = /golf\s*game\s*book/i.test(`${subject} ${text} ${html} ${card.app}`) ? "Golf GameBook" : "scorecard image";
  }

  // Date, tee and marker typed by the member in the subject or body.
  const today = lisbonNow(receivedAt ? new Date(receivedAt) : new Date()).date;
  const members = await prisma.user.findMany({ where: { OR: [{ id: user.id }, { role: { not: "ADMIN" } }] }, select: { id: true, name: true, fpgNumber: true } });
  const notes = readEmailNotes({ subject, text, html, members, me: user, today, course: card.course });
  const fromEmail = [];
  if (!card.tee && notes.tee) { card.tee = notes.tee; card.women = card.women || notes.women; fromEmail.push(`tee ${notes.tee}`); }
  else if (card.tee && notes.tee && notes.tee !== card.tee) say(`Your email says ${notes.tee} tees but the card shows ${card.tee} — kept the card's.`);
  if (!card.date && notes.date) { card.date = notes.date; card.dateWritten = true; fromEmail.push(`date ${notes.date}`); }
  else if (card.date && notes.date && notes.date !== card.date) say(`Your email says ${notes.date} but the card shows ${card.date} — kept the card's.`);
  if (notes.marker) fromEmail.push(`marker ${notes.marker.name}`);
  if (fromEmail.length) say(`From your email: ${fromEmail.join(", ")}.`);
  if (!card.date) {
    if (notes.badDate) say(`The date in your email (${notes.badDate}) is in the future — send it again with the right date.`);
    else { card.date = today; card.dateGuessed = true; say(`No date on the card or in your email — using the day the email was sent (${today}).`); }
  }
  card.marker = notes.marker;
  card.markerUnknown = notes.markerUnknown;
  if (source !== "Hole19") say(`Read from the ${source === "Golf GameBook" ? "Golf GameBook scorecard" : "scorecard image"}: ${card.course ?? "?"}, ${card.tee ?? "tee ?"}, ${card.date ?? "date ?"}, ${card.strokes.join("-")}.`);
  return processCard(report, user, card, source);
}

// Back-compat name.
export const processHole19Email = processInboundEmail;

async function processCard(report, user, card, source) {
  const say = (m) => report.steps.push(m);
  const tag = source === "Hole19" ? "hole19" : source === "Golf GameBook" ? "ggb" : "image";

  // 2. Card → round
  const ok = card.date && card.course && card.tee && card.strokes.length === card.holesCount && card.strokes.every((x) => Number.isInteger(x) && x >= 1 && x <= 20)
    && (card.holesCount === 9 || card.holesCount === 18);
  if (!ok) {
    const miss = [!card.date && "date (write it in the email, e.g. \"Data: 13/12/2026\")", !card.course && "course", !card.tee && "tee colour (write it in the email, e.g. \"Tees: Amarelas\")", !(card.strokes.length === card.holesCount && card.strokes.every((x) => Number.isInteger(x) && x >= 1 && x <= 20)) && "a score for every hole"].filter(Boolean);
    say(`The scorecard is incomplete — missing: ${miss.join(", ")}.`); return finish(report, user, card, source);
  }
  const courses = await prisma.course.findMany({ include: { tees: true } });
  const course = matchCourse(card.course, courses);
  if (!course) { say(`Couldn't match "${card.course}" to a GPF course.`); return finish(report, user, card, source); }
  const tee = pickTee(course, card.tee, card.women);
  if (!tee) { say(`${course.name} has no ${card.tee} tee on GPF.`); return finish(report, user, card, source); }
  const holesPlayed = card.holesCount;
  const startHole = holesPlayed === 9 && card.startHole === 10 ? 10 : 1;
  const nine = nineOf(holesPlayed, startHole);
  const gross = card.strokes.reduce((a, b) => a + b, 0);
  report.round = { date: card.date, course: course.name, tee: tee.name, holes: card.strokes, gross, nine };

  // Marker / witness: the member named in the email; otherwise a GPF member in the playing group,
  // matched by first name — preferring members with an FPG number (needed for myFPG). A name
  // written as marker that fits nobody (or more than one member) is never replaced by a guess.
  const meFirst = first(card.firstName || user.name);
  const partners = card.players.filter((p) => first(p.name) !== meFirst || p.gross !== gross);
  const members = await prisma.user.findMany({ where: { id: { not: user.id }, role: { not: "ADMIN" } }, select: { id: true, name: true, fpgNumber: true } });
  let marker = card.marker ?? null;
  for (const p of card.markerUnknown ? [] : partners) {
    if (marker) break;
    const named = members.filter((m) => first(m.name) === first(p.name));
    const fed = named.filter((m) => m.fpgNumber);
    marker = (fed.length === 1 && fed[0]) || (named.length === 1 && named[0]) || null;
  }
  say(marker ? `Marker: ${marker.name}${marker.fpgNumber ? ` (federado ${marker.fpgNumber})` : " (no FPG number)"}.`
    : card.markerUnknown ? `Couldn't match the marker "${card.markerUnknown}" to one GPF member — write the full GPF name or the FPG number.`
    : "No marker found — write it in the email, e.g. \"Marcador: Diogo Castro\".");

  const comp = await getActiveCompetition();
  const day = new Date(`${card.date}T00:00:00Z`);
  let round = await prisma.round.findFirst({ where: { userId: user.id, teeId: tee.id, gross, date: day, status: { not: "REJECTED" } }, include: { myfpgCard: true } });
  // The same strokes already here on another day, and this card shows no date: it's the same card
  // sent again. A date written now corrects a pending round; never add the round twice.
  if (!round && (card.dateWritten || card.dateGuessed)) {
    const twins = await prisma.round.findMany({
      where: { userId: user.id, teeId: tee.id, gross, status: { not: "REJECTED" }, createdAt: { gte: new Date(Date.now() - 14 * 864e5) } },
      include: { myfpgCard: true, scorecard: true },
    });
    const twin = twins.find((r) => JSON.stringify(r.scorecard?.holes) === JSON.stringify(card.strokes));
    if (twin && card.dateGuessed) {
      round = twin;
      card.date = twin.date.toISOString().slice(0, 10);
      say(`Same card as your round of ${card.date} — keeping that date.`);
    } else if (twin) {
      const was = twin.date.toISOString().slice(0, 10);
      if (twin.status !== "PENDING" || twin.myfpgCard || twin.fpgScoreId) {
        say(`This round is already on GPF dated ${was} — not added again. To change the date, edit it in your profile.`);
        return finish(report, user, card, source);
      }
      round = await prisma.round.update({ where: { id: twin.id }, data: { date: day }, include: { myfpgCard: true } });
      say(`Date of the pending round corrected: ${was} → ${card.date}.`);
      await logAudit(user.name, "round.email-date", round.id, `${was} → ${card.date}`);
    }
  }
  if (round) {
    say("This round was already on GPF — not added again.");
    if (round.partnerId && marker && round.partnerId !== marker.id) {
      marker = members.find((m) => m.id === round.partnerId) ?? null;
      say(`It keeps the witness it already had${marker ? ` (${marker.name})` : ""}.`);
    } else if (round.partnerId && !marker) marker = members.find((m) => m.id === round.partnerId) ?? null;
    else if (!round.partnerId && marker && round.status === "PENDING") {
      // It was only waiting for a witness. Same checks as a new card; a round the member edited
      // by hand stays with the committee.
      const audit = auditRound({ gross, tee, holes: card.strokes, nine, points: null }, round.lockedIndex);
      const edited = await prisma.auditLog.findFirst({ where: { targetId: round.id, action: "round.member-edit" }, select: { id: true } });
      const held = audit.flagged || !!edited;
      round = await prisma.round.update({
        where: { id: round.id },
        data: { partnerId: marker.id, ...(held ? {} : { status: "APPROVED", reviewedBy: `Auto-approved (${source})`, reviewedAt: new Date() }) },
        include: { myfpgCard: true },
      });
      say(`Witness added: ${marker.name}${held ? " — still waiting for committee approval" : " — round approved"}.`);
      await logAudit(user.name, "round.email-witness", round.id, `${marker.name}${held ? "" : " → approved"}`);
    }
  } else {
    const index = calcHandicap(user, await getScopedRounds(comp.id), configFrom(comp)).value;
    const audit = auditRound({ gross, tee, holes: card.strokes, nine, points: null }, index);
    const lock = index != null ? lockFor({ gross, tee, holes: card.strokes, nine }, index) : {};
    const held = audit.flagged || !marker;
    round = await prisma.round.create({
      data: {
        userId: user.id, competitionId: comp.id, type: "QUALIFYING", date: day, courseId: course.id, teeId: tee.id, gross,
        holesPlayed, startHole, partnerId: marker?.id ?? null, source: "MANUAL", // email source recorded in reviewedBy + audit
        ...lock,
        ...(held ? { status: "PENDING" } : { status: "APPROVED", reviewedBy: `Auto-approved (${source})`, reviewedAt: new Date() }),
        scorecard: { create: { holes: card.strokes, points: card.points ?? null,
          outScore: startHole === 1 ? card.strokes.slice(0, 9).reduce((a, b) => a + b, 0) : null,
          inScore: holesPlayed === 18 ? card.strokes.slice(9).reduce((a, b) => a + b, 0) : startHole === 10 ? gross : null } },
      },
      include: { myfpgCard: true },
    });
    report.points = lock.lockedPoints ?? null;
    say(`Round added to GPF: ${course.name} ${tee.name}${nine ? ` (${nine} 9)` : ""}, gross ${gross}${lock.lockedPoints != null ? `, ${nine ? `${audit.computed} pts on the 9 → ${lock.lockedPoints} on Rank` : `${lock.lockedPoints} Stableford points`}` : ""}${held ? " — waiting for committee approval" + (marker ? "" : " (no witness)") : ""}.`);
    await logAudit(user.name, `round.${tag}`, round.id, `${course.name} ${tee.name} ${card.date} gross ${gross}${nine ? ` ${nine} 9` : ""}`);
  }

  // 3. myFPG
  if (round.myfpgCard?.status === "SENT") say("Already sent to myFPG.");
  else if (!user.myfpgSecret) say("myFPG not linked in your GPF profile — not sent to myFPG.");
  else if (!marker?.fpgNumber) say("No marker with an FPG number — not sent to myFPG.");
  else {
    // Same path as Profile/Admin "send to myFPG": 7-day window, real time today / 08:00 earlier.
    try {
      const r = await sendRoundToMyFpg(round.id, user.name);
      if (r.already) say("Already sent to myFPG.");
      else {
        say(`Sent to myFPG (card ${r.cardId}, marker ${r.marker})${r.status ? ` — ${r.status}` : ""}${r.late ? " · registered as a late card" : ""}.`);
        report.myfpg = { cardId: r.cardId, status: r.status };
      }
    } catch (e) { say(e.message.startsWith("myFPG") ? e.message : `myFPG: ${e.message}`); report.myfpgError = e.message; }
  }
  report.ok = true;
  return finish(report, user, card, source);
}

async function finish(report, user, card, source = "Hole19") {
  if (user?.email) {
    const lines = report.steps.map((s) => `• ${s}`);
    const what = source === "scorecard" || source === "scorecard image" ? "scorecard" : `${source} round`;
    await sendMail({
      to: user.email,
      subject: report.ok ? `GPF: ${what} ${card?.date ?? ""} processed` : `GPF: couldn't process your ${source === "Hole19" ? "Hole19" : "scorecard"} email`,
      text: [`Hi ${user.name.split(" ")[0]},`, "", ...lines, "", `Your rounds: ${appUrl()}/profile`].join("\n"),
    }).catch((e) => console.error("[inbound] reply mail failed:", e.message));
  }
  return report;
}
