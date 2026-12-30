import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { COMPLIMENTARY_SLOTS, complimentaryPhase, complimentarySlotStatus } from "./complimentary-term.mjs";

const grant = z.object({
  organisationId: rewardIdSchema, participationId: rewardIdSchema,
  slot: z.number().int().min(1).max(COMPLIMENTARY_SLOTS), revokedAt: z.date().nullable(),
  shopper: z.object({
    invitation: z.object({
      acceptedAt: z.date().nullable(), revokedAt: z.date().nullable(), expiresAt: z.date()
    }).strict().nullable()
  }).strict()
}).strict();
const grants = z.array(grant).max(COMPLIMENTARY_SLOTS);

// Keep the raw invitation times internal. The caller must bind both IDs to the
// owner and recheck authority before evaluating the snapshot at response time.
export async function loadTeamMemberships(db, { organisationId, participationId }) {
  if (!rewardIdSchema.safeParse(organisationId).success || !rewardIdSchema.safeParse(participationId).success) return null;
  let timer;
  try {
    const query = db.rewardComplimentaryMembership.findMany({
      where: { organisationId, participationId },
      select: {
        organisationId: true, participationId: true, slot: true, revokedAt: true,
        shopper: { select: { invitation: { select: { acceptedAt: true, revokedAt: true, expiresAt: true } } } }
      },
      take: COMPLIMENTARY_SLOTS + 1
    });
    const deadline = new Promise(resolve => { timer = setTimeout(() => resolve(null), 2000); });
    const records = grants.safeParse(await Promise.race([query, deadline]));
    if (!records.success) return null;
    const places = Array(COMPLIMENTARY_SLOTS).fill(null);
    for (const row of records.data) {
      if (row.organisationId !== organisationId || row.participationId !== participationId || places[row.slot - 1]) return null;
      places[row.slot - 1] = row;
    }
    return now => ({
      phase: complimentaryPhase(now),
      slots: places.map(place => place ? complimentarySlotStatus(place, now) : "empty")
    });
  } catch {
    // An unavailable summary must not report five free places or block offer management.
    return null;
  } finally { clearTimeout(timer); }
}
