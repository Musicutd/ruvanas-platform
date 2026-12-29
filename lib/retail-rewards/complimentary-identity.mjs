// Other account types have separate registration paths. Check at reservation,
// invitation and acceptance without ever attaching an existing account.
export async function complimentaryAddressInUse(tx, email, now) {
  const match = { equals: email, mode: "insensitive" };
  const select = { id: true };
  const rows = await Promise.all([
    tx.user.findFirst({ where: { email: match }, select }),
    tx.organisationInvitation.findFirst({ where: { email: match, acceptedAt: null, revokedAt: null,
      expiresAt: { gt: now } }, select }),
    tx.schoolStudentAccess.findFirst({ where: { email: match }, select })
  ]);
  return rows.some(Boolean);
}
