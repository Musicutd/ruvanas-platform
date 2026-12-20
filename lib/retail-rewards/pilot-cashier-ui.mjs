import { z } from "zod";
import { rewardIdSchema as id } from "./contracts.mjs";

const organisation = z.object({ id, name: z.string().min(1).max(500) }).strict();
const cashier = z.object({ id, userId: id, name: z.string().min(1).max(100),
  email: z.string().email().max(254), role: z.literal("VIEWER") }).strict();
const inspection = z.object({ ok: z.literal(true), organisation, cashiers: z.array(cashier).max(100), freeMerchant: z.literal(true).optional() }).strict()
  .refine(value => new Set(value.cashiers.map(row => row.id)).size === value.cashiers.length &&
    new Set(value.cashiers.map(row => row.userId)).size === value.cashiers.length);
const created = z.object({ ok: z.literal(true), organisation, cashier, accessGranted: z.literal(false) }).strict();

export function safePilotCashierInspection(value, organisationId) {
  const parsed = inspection.safeParse(value);
  return parsed.success && parsed.data.organisation.id === organisationId ? parsed.data : null;
}
export function safePilotCashierCreated(value, organisationId) {
  const parsed = created.safeParse(value);
  return parsed.success && parsed.data.organisation.id === organisationId ? parsed.data : null;
}
export function pilotCashierMessage(code) {
  const messages = {
    AUTH_REQUIRED: "Your Super Admin session has ended. Sign in again, then review the saved cashier accounts.",
    FORBIDDEN: "This action requires your established Super Admin session.",
    INVALID_REQUEST: "Check the cashier details, password and confirmation.",
    PREPARATION_UNAVAILABLE: "Cashier preparation is unavailable for this workspace or configuration. No access was enabled.",
    REVIEW_TOO_LARGE: "This workspace has reached the supported preparation review size.",
    EMAIL_EXISTS: "That email is already in use or reserved. Review the saved accounts before continuing; existing accounts cannot be changed here.",
    CONFLICT: "The saved result may have changed. Review the cashier accounts before trying again.",
    RATE_LIMITED: "Please wait a moment before trying again.",
    UNAVAILABLE: "The result could not be confirmed. Refresh the saved cashier accounts before trying again."
  };
  return Object.hasOwn(messages, code) ? messages[code] : messages.UNAVAILABLE;
}
