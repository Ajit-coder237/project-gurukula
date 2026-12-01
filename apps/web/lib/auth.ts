import { currentUser } from "@clerk/nextjs/server";
import { prisma } from "@tutoros/db/client";

/**
 * Resolves the signed-in Clerk identity to the application's database user.
 * Returns null for unauthenticated requests or accounts without a usable email.
 */
export async function getOrCreateCurrentUser() {
  const clerkUser = await currentUser();
  if (!clerkUser) return null;

  const email =
    clerkUser.emailAddresses.find(
      (address) => address.id === clerkUser.primaryEmailAddressId
    )?.emailAddress ?? clerkUser.emailAddresses[0]?.emailAddress;

  if (!email) return null;

  const name =
    [clerkUser.firstName, clerkUser.lastName].filter(Boolean).join(" ") || null;

  return prisma.user.upsert({
    where: { clerkId: clerkUser.id },
    create: {
      clerkId: clerkUser.id,
      email,
      name
    },
    update: {
      email,
      name
    }
  });
}
