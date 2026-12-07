// A member's own myFPG session, from the password they linked in My profile.
import { prisma } from "@/lib/prisma";
import { open } from "@/lib/secretBox";
import { openMyFpgSession, MyFpgLoginError } from "@/lib/myfpg";

export class NotLinkedError extends Error {}

export async function memberSession(userId) {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { fpgNumber: true, myfpgSecret: true } });
  if (!u?.fpgNumber) throw new NotLinkedError("Your FPG federation number isn't on GPF yet — ask the committee.");
  if (!u.myfpgSecret) throw new NotLinkedError("Link your myFPG account in My profile first.");
  let password;
  try { password = open(u.myfpgSecret, userId); }
  catch { throw new NotLinkedError("Your saved myFPG password can't be read any more — link myFPG again in My profile."); }
  try {
    const s = await openMyFpgSession({ user: u.fpgNumber, password });
    await prisma.user.update({ where: { id: userId }, data: { myfpgError: null } }).catch(() => {});
    return s;
  } catch (e) {
    if (e instanceof MyFpgLoginError) {
      await prisma.user.update({ where: { id: userId }, data: { myfpgError: e.message } }).catch(() => {});
      throw new NotLinkedError("myFPG refused your saved password (changed it?). Link myFPG again in My profile.");
    }
    throw e;
  }
}

// Lisbon wall-clock date and time ("2026-12-07", "13:05").
export function lisbonNow(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour === "24" ? "00" : p.hour}:${p.minute}` };
}
