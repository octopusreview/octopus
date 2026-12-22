import "server-only";
import { prisma } from "@octopus/db";

export async function getReminderOwnerRecipients(organizationId: string) {
  const members = await prisma.organizationMember.findMany({
    where: { organizationId, role: "owner", deletedAt: null },
    select: {
      userId: true,
      user: { select: { email: true, name: true, marketingEmailsEnabled: true } },
    },
    orderBy: { userId: "asc" },
  });
  return members.filter(m => m.user.email).map(m => ({ userId: m.userId, ...m.user }));
}
