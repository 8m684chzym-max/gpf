// Weekly import of members' official rounds from myFPG.
// All of them (last 20) are stored for My profile › FPG rounds; only the ones below go to Rank.
//
// For each member with an FPG number, read their latest results from myFPG and
// add the 18- and 9-hole, handicap-qualifying, status-OK rounds played on/after FPG_ROUNDS_SINCE as approved qualifying
// rounds, with the Stableford points the FPG calculated (handicap of the day) —
// locked, like any GPF card (a 9-hole round as its WHS 18-hole equivalent). From the first successful import, Rank counts only
// these official rounds for that member (best 3 Stableford).
//
// A GPF card the member already submitted for the same day is linked to the FPG
// round instead of duplicated, and takes the FPG's points.
//
// Triggers: Vercel Cron (after /api/fpg/sync) or an admin. ?dry=1 returns what
// myFPG sends (first records per member) without writing anything.
// Problems → alert email to the admins + ALERT_EMAIL.
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireAdmin } from "@/lib/guard";
import { logAudit, getActiveCompetition } from "@/lib/data";
import { openMyFpgSession, normaliseRecord } from "@/lib/myfpg";
import { notifyFpgSyncProblem } from "@/lib/mail";
import { FPG_ROUNDS_SINCE } from "@/lib/major";
import { saveFpgResults } from "@/lib/fpgResults";
import { eighteenEquivalent, courseHandicapFor, courseHandicap9For } from "@/lib/scoring";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function authorise(req) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get("authorization") === `Bearer ${secret}`) return { by: "cron" };
  const admin = await requireAdmin();
  return admin ? { by: admin.name } : null;
}

const norm = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/\b(golf|golfe|club|clube|course|campo|resort|the|de|do|da|e)\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();

// Courses and tees follow myFPG (Dec 2026): every myFPG course+tee is a GPF course + colour
// tee, linked by Tee.fpgCourseId (the myFPG list is kept in gpf."FpgTee"). myFPG results name
// the course exactly as myFPG does but not the tee, so the tee is inferred from the playing
// handicap the FPG gave: the tee whose (9- or 18-hole) course handicap off that day's index
// equals it. Fallback: Yellow (the usual men's tee), then any tee. Unknown course → created.
const COLOUR_ORDER = ["Yellow", "White", "Blue", "Red", "Black", "Green", "Purple", "Gold", "Orange"];
function inferTee(course, rec) {
  const tees = course.tees.filter((t) => !/\(w\)/i.test(t.name));
  const nine = rec.holes === 9;
  if (rec.index != null && rec.playingHcp != null) {
    const ph = Math.round(rec.playingHcp);
    const hit = tees.filter((t) => t.rating != null && t.slope != null)
      .filter((t) => (nine ? courseHandicap9For(rec.index, t, "front") : courseHandicapFor(rec.index, t)) === ph)
      .sort((a, b) => COLOUR_ORDER.indexOf(a.name) - COLOUR_ORDER.indexOf(b.name))[0];
    if (hit) return hit;
  }
  return tees.find((t) => t.name === "Yellow") || tees.find((t) => t.name === "White") || tees[0] || course.tees[0] || null;
}

async function courseAndTee(rec, courses) {
  const exact = String(rec.course || "").trim();
  let course = exact && courses.find((c) => c.name === exact);
  if (!course) {
    const key = norm(rec.course);
    course = key && courses.find((c) => { const k = norm(c.name); return k && (k === key || key.includes(k) || k.includes(key)); });
  }
  if (!course) {
    course = await prisma.course.create({
      data: { name: rec.course || "FPG course", par: rec.par ?? 72,
        tees: { create: { name: "Yellow", par: rec.par ?? 72, rating: rec.rating, slope: rec.slope != null ? Math.round(rec.slope) : null } } },
      include: { tees: true },
    });
    courses.push(course);
    return { course, tee: course.tees[0], created: true };
  }
  const tee = inferTee(course, rec)
    || await prisma.tee.create({ data: { courseId: course.id, name: "Yellow", par: rec.par ?? course.par ?? 72, rating: rec.rating, slope: rec.slope != null ? Math.round(rec.slope) : null } });
  return { course, tee, created: false };
}

async function run(trigger, dry) {
  const startedAt = new Date();
  const members = await prisma.user.findMany({
    where: { fpgNumber: { not: null } },
    select: { id: true, name: true, fpgNumber: true, declaredHandicap: true },
    orderBy: { name: "asc" },
  });
  const results = [], problems = [], sample = {};
  if (!members.length) return { startedAt, trigger, results, problems, note: "No members have an FPG number." };

  let session;
  try { session = await openMyFpgSession(); }
  catch (e) { problems.push({ member: "—", fedno: "—", error: e.message }); return { startedAt, trigger, results, problems, fatal: true }; }

  const comp = dry ? null : await getActiveCompetition();
  const courses = dry ? [] : await prisma.course.findMany({ include: { tees: true } });

  for (const m of members) {
    try {
      const raw = await session.results(m.fpgNumber, 20);
      if (dry) { sample[m.name] = { total: raw.length, keys: raw[0] ? Object.keys(raw[0]) : [], first: raw.slice(0, 3) }; results.push({ member: m.name, fedno: m.fpgNumber, ok: true, rounds: raw.length }); continue; }

      const all = raw.map((x) => normaliseRecord(x, m.fpgNumber));
      await saveFpgResults(m.id, all); // every round → My profile › FPG rounds
      const recs = all
        .filter((x) => x.date && x.date >= FPG_ROUNDS_SINCE && (x.holes === 18 || x.holes === 9) && x.statusOk && x.hcpQualifying && x.gross != null && x.points != null);
      let added = 0, linked = 0;
      for (const rec of recs) {
        if (await prisma.round.findUnique({ where: { fpgScoreId: rec.id }, select: { id: true } })) continue;
        const day = new Date(`${rec.date}T12:00:00Z`);
        const fpgData = { ...rec };
        // A 9-hole FPG round counts as its WHS 18-hole equivalent (lib/scoring.js): myFPG's
        // points on the 9 + the expected points on the 9 not played, off the index of the day.
        const nine = rec.holes === 9;
        const idx = rec.index ?? m.declaredHandicap ?? null;
        const pts = nine ? eighteenEquivalent(rec.points, idx, rec.slope) : Math.round(rec.points);
        if (pts == null) continue;
        const lock = { lockedPoints: pts, lockedIndex: idx, lockedCourseHcp: rec.playingHcp != null ? Math.round(rec.playingHcp) : null, lockedAt: new Date() };

        // Same-day GPF card from this member → link it (FPG figures win).
        const card = await prisma.round.findFirst({
          where: { userId: m.id, competitionId: comp.id, type: "QUALIFYING", status: { not: "REJECTED" }, fpgScoreId: null,
            date: { gte: new Date(`${rec.date}T00:00:00Z`), lt: new Date(`${rec.date}T23:59:59Z`) } },
        });
        if (card) {
          await prisma.round.update({ where: { id: card.id }, data: { fpgScoreId: rec.id, fpgData, ...lock, holesPlayed: nine ? 9 : 18, startHole: nine ? card.startHole : 1, status: "APPROVED", reviewedBy: card.reviewedBy ?? "FPG import", reviewedAt: card.reviewedAt ?? new Date() } });
          if (card.gross !== rec.gross) problems.push({ member: m.name, fedno: m.fpgNumber, error: `${rec.date}: GPF card gross ${card.gross} vs FPG ${rec.gross} — FPG points (${rec.points}) used.`, warning: true });
          linked++;
          continue;
        }
        const { course, tee, created } = await courseAndTee(rec, courses);
        if (created) problems.push({ member: m.name, fedno: m.fpgNumber, error: `New course created from FPG: "${course.name}" — check its tee data in Admin.`, warning: true });
        await prisma.round.create({
          data: {
            userId: m.id, competitionId: comp.id, type: "QUALIFYING", date: day, courseId: course.id, teeId: tee.id, gross: rec.gross, holesPlayed: nine ? 9 : 18,
            status: "APPROVED", reviewedBy: "FPG import", reviewedAt: new Date(), fpgScoreId: rec.id, fpgData, ...lock,
          },
        });
        added++;
      }
      await prisma.user.update({ where: { id: m.id }, data: { fpgResultsAt: new Date() } });
      if (added || linked) await logAudit("FPG import", "round.fpg-import", m.id, `${m.name}: ${added} added, ${linked} linked`);
      results.push({ member: m.name, fedno: m.fpgNumber, ok: true, found: recs.length, added, linked });
    } catch (e) {
      const error = e.name === "TimeoutError" ? "myFPG did not answer in time" : e.message;
      problems.push({ member: m.name, fedno: m.fpgNumber, error });
      results.push({ member: m.name, fedno: m.fpgNumber, ok: false, error });
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  return { startedAt, trigger, results, problems, sample: dry ? sample : undefined };
}

async function handle(req) {
  const who = await authorise(req);
  if (!who) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const dry = new URL(req.url).searchParams.get("dry") === "1";
  let s;
  try { s = await run(who.by, dry); }
  catch (e) { s = { startedAt: new Date(), trigger: who.by, results: [], problems: [{ member: "—", fedno: "—", error: `Import crashed: ${e.message}` }], fatal: true }; }

  const failed = s.problems.filter((p) => !p.warning);
  console.log("[fpg/results]", JSON.stringify({ trigger: s.trigger, dry, results: s.results, problems: s.problems }));
  let alerted = false;
  if (!dry) {
    await logAudit(who.by, "fpg.results", null, `${s.results.filter((r) => r.ok).length}/${s.results.length} members${failed.length ? `, ${failed.length} problem(s)` : ""}`);
    if (s.problems.length) alerted = await notifyFpgSyncProblem(s, "FPG rounds import");
  }
  return NextResponse.json({ ok: !s.fatal && failed.length === 0, dry, results: s.results, problems: s.problems, alerted, sample: s.sample, note: s.note }, { status: s.fatal ? 502 : 200 });
}

export async function GET(req) { return handle(req); }
export async function POST(req) { return handle(req); }
