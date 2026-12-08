// Send a GPF round to myFPG (Submit form, Profile, Admin). Owner or committee.
// Uses the round owner's linked myFPG account; marker = the round's witness.
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/guard";
import { sendRoundToMyFpg, SendError } from "@/lib/myfpgRound";
import { NotLinkedError } from "@/lib/myfpgAccount";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req, ctx) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await ctx.params;
  const round = await prisma.round.findUnique({ where: { id: String(id) }, select: { userId: true } });
  if (!round) return NextResponse.json({ error: "Round not found." }, { status: 404 });
  if (round.userId !== user.id && user.role !== "ADMIN") return NextResponse.json({ error: "Not your round." }, { status: 403 });
  try {
    const r = await sendRoundToMyFpg(id, user.name);
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    const status = e instanceof SendError ? e.status : e instanceof NotLinkedError ? 409 : 502;
    return NextResponse.json({ error: e.message }, { status });
  }
}
