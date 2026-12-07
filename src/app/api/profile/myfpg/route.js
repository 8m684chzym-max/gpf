// My profile › myFPG: link (save the member's myFPG password, encrypted), check, unlink.
// Login is always the member's FPG federation number (User.fpgNumber).
import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/guard";
import { logAudit } from "@/lib/data";
import { seal } from "@/lib/secretBox";
import { openMyFpgSession, MyFpgLoginError } from "@/lib/myfpg";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export async function GET() {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const u = await prisma.user.findUnique({ where: { id: user.id }, select: { fpgNumber: true, myfpgSecret: true, myfpgLinkedAt: true, myfpgError: true } });
  return NextResponse.json({
    fpgNumber: u?.fpgNumber ?? null,
    linked: !!u?.myfpgSecret, linkedAt: u?.myfpgLinkedAt ?? null, error: u?.myfpgError ?? null,
  });
}

export async function PUT(req) {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  const { password, consent } = await req.json().catch(() => ({}));
  if (!consent) return NextResponse.json({ error: "Tick the box to authorise GPF to submit cards on myFPG for you." }, { status: 400 });
  if (!password || String(password).length > 200) return NextResponse.json({ error: "Enter your myFPG password." }, { status: 400 });
  const u = await prisma.user.findUnique({ where: { id: user.id }, select: { fpgNumber: true } });
  if (!u?.fpgNumber) return NextResponse.json({ error: "Your FPG federation number isn't on GPF yet — ask the committee." }, { status: 409 });

  // Check the password against myFPG before keeping anything.
  try { await openMyFpgSession({ user: u.fpgNumber, password: String(password) }); }
  catch (e) {
    const refused = e instanceof MyFpgLoginError;
    return NextResponse.json({ error: refused ? "myFPG didn't accept that password for your federation number." : `Couldn't reach myFPG: ${e.message}` }, { status: refused ? 400 : 502 });
  }
  await prisma.user.update({ where: { id: user.id }, data: { myfpgSecret: seal(String(password), user.id), myfpgLinkedAt: new Date(), myfpgError: null } });
  await logAudit(user.name, "profile.myfpg.link", user.id, u.fpgNumber);
  return NextResponse.json({ ok: true, linked: true });
}

export async function DELETE() {
  const user = await requireUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await prisma.user.update({ where: { id: user.id }, data: { myfpgSecret: null, myfpgLinkedAt: null, myfpgError: null } });
  await logAudit(user.name, "profile.myfpg.unlink", user.id, "");
  return NextResponse.json({ ok: true, linked: false });
}
