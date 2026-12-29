import { z } from "zod";
import { rewardIdSchema } from "./contracts.mjs";
import { canonicalEmailSchema } from "./shopper-auth-contracts.mjs";
import { COMPLIMENTARY_START_MS, COMPLIMENTARY_END_MS, COMPLIMENTARY_SLOTS } from "./complimentary-term.mjs";

const slot = z.number().int().min(1).max(COMPLIMENTARY_SLOTS);
const invitationId = z.string().regex(/^[A-Za-z0-9_-]{43}$/).nullable();
export const complimentaryQuery = z.object({ organisationId: rewardIdSchema }).strict();
const change = complimentaryQuery.extend({ slot, confirm: z.literal(true) });
export const complimentaryChange = z.discriminatedUnion("operation", [
  change.extend({ operation: z.literal("assign"), email: canonicalEmailSchema }),
  change.extend({ operation: z.literal("invite"), grantId: rewardIdSchema, expectedInvitationId: invitationId }),
  change.extend({ operation: z.literal("revoke"), grantId: rewardIdSchema })
]);

const row = z.discriminatedUnion("status", [
  z.object({ slot, status: z.literal("empty"), email: z.null(), grantId: z.null(), invitationId: z.null() }).strict(),
  z.object({ slot, status: z.enum(["scheduled", "assigned", "invited", "accepted", "revoked", "expired"]),
    email: canonicalEmailSchema, grantId: rewardIdSchema, invitationId }).strict()
]);
export const complimentarySnapshotSchema = z.object({
  ok: z.literal(true), organisationId: rewardIdSchema, shopName: z.string().min(1).max(500),
  startsAt: z.literal(new Date(COMPLIMENTARY_START_MS).toISOString()),
  expiresAt: z.literal(new Date(COMPLIMENTARY_END_MS).toISOString()),
  canAssign: z.boolean(), canInvite: z.boolean(),
  slots: z.array(row).length(COMPLIMENTARY_SLOTS),
  invitation: z.object({ slot, token: z.string().regex(/^[0-9a-f]{64}$/), expiresAt: z.iso.datetime() }).strict().optional()
}).strict().refine(value => value.slots.every((item, index) => item.slot === index + 1) &&
  (!value.invitation || value.slots[value.invitation.slot - 1].status === "invited" &&
    Date.parse(value.invitation.expiresAt) <= COMPLIMENTARY_END_MS));

const errors = Object.freeze({
  AUTH_REQUIRED: [401, "Please sign in again as Super Admin."],
  FORBIDDEN: [403, "Only a Super Admin can manage these memberships."],
  INVALID_REQUEST: [400, "Check the selected place, email and confirmation."],
  NOT_ENTITLED: [409, "An active participating Rewards shop is required."],
  EMAIL_EXISTS: [409, "This address is already in use. Choose a new shopper email."],
  FEATURE_DISABLED: [409, "Invitations require the launch period and shopper sign-in to be open."],
  INVITATION_UNAVAILABLE: [409, "This membership cannot be invited. Refresh to check its status."],
  CONFLICT: [409, "That place is no longer available for this change. Refresh the list."],
  UNAVAILABLE: [503, "Unable to verify the result. Refresh before trying again."]
});
export function complimentaryDenied(code) {
  const key = Object.hasOwn(errors, code) ? code : "UNAVAILABLE";
  const [status, error] = errors[key];
  return { ok: false, code: key, status, error };
}
