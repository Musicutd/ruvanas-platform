import { cookies } from "next/headers";
import { prisma } from "@/lib/prisma";
import { hashPlayerToken } from "@/lib/player-tokens.mjs";
import { resolveEntitlements } from "@/lib/entitlements.mjs";
import { loadRetailTestPlayerByTokenHash } from "@/lib/retail-test-player-access.mjs";
import { isFreeRewardsOnlyOrganisation } from "@/lib/rewards-only-audio-boundary.mjs";

export const PLAYER_COOKIE = "ruvanas_player";
const PLAYER_SESSION_DAYS = 180;

function playerSecret() {
  const secret = process.env.SESSION_SECRET;

  if (!secret || secret.length < 32) {
    throw new Error("SESSION_SECRET must contain at least 32 characters.");
  }

  return secret;
}

export function playerTokenHash(token) {
  return hashPlayerToken(token, playerSecret());
}

export async function setPlayerCookie(token) {
  (await cookies()).set(PLAYER_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "strict",
    maxAge: PLAYER_SESSION_DAYS * 24 * 60 * 60,
    path: "/"
  });
}

export async function getCurrentPlayer() {
  const token = (await cookies()).get(PLAYER_COOKIE)?.value;

  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{32,128}$/.test(token)) {
    return null;
  }

  const player = await prisma.player.findUnique({
    where: { sessionTokenHash: playerTokenHash(token) },
    include: {
      organisation: {
        include: { subscription: { include: { plan: true, billingContract: true } }, rewardMerchantParticipation: { select: { id: true } } }
      },
      zone: {
        include: {
          location: {
            include: {
              openingHours: true,
              openingExceptions: true,
              groupMemberships: {
                select: {
                  locationGroupId: true,
                  locationGroup: { select: { name: true } }
                }
              }
            }
          },
          channelAssignments: {
            where: {
              activeFrom: { lte: new Date() },
              OR: [{ activeTo: null }, { activeTo: { gt: new Date() } }],
              channel: { status: "ACTIVE" }
            },
            orderBy: { activeFrom: "desc" },
            take: 1,
            include: {
              channel: {
                include: {
                  station: { include: { streamConfig: true } }
                }
              }
            }
          }
        }
      }
    }
  });
  if (player && isFreeRewardsOnlyOrganisation(player.organisation)) return null;
  if (player && resolveEntitlements(player.organisation?.subscription).outputEnabled) return player;
  return loadRetailTestPlayerByTokenHash(prisma, playerTokenHash(token));
}

