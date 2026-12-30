import styles from "./team-memberships.module.css";

const labels = {
  empty: "Unassigned", scheduled: "Scheduled", assigned: "Assigned", invited: "Invited",
  accepted: "Accepted", revoked: "Revoked", expired: "Expired"
};

export default function TeamMemberships({ summary }) {
  if (summary === undefined) return null;
  const slots = summary?.slots;
  if (!["scheduled", "current", "ended"].includes(summary?.phase) ||
      !Array.isArray(slots) || slots.length !== 5 ||
      Array.from(slots).some(status => typeof status !== "string" || !Object.hasOwn(labels, status))) {
    return <p className={styles.unavailable} role="status">
      Team memberships are unavailable. Select Refresh in Your offers to try again.
    </p>;
  }

  const unassigned = slots.filter(status => status === "empty").length;
  return <section className={styles.panel} aria-labelledby="team-memberships-title">
    <div className={styles.heading}>
      <h2 id="team-memberships-title">Team memberships</h2>
      <p className={styles.count} role="status">
        <strong>{slots.length - unassigned} of {slots.length} assigned</strong> · {unassigned} unassigned
      </p>
    </div>
    <p className={styles.term}>Five complimentary places per business · <time dateTime="2027-03-21">21 March 2027</time> to <time dateTime="2028-03-20">20 March 2028</time> (Malta time)</p>
    <ol className={styles.places} role="list" aria-label="Membership places">
      {slots.map((status, index) => <li key={index} data-state={status}>
        <span className={styles.number}>{index + 1}</span> {labels[status]}
      </li>)}
    </ol>
    <p className={styles.note}>
      {summary.phase === "ended"
        ? "The term has ended. No new places can be assigned."
        : "Only a Super Admin can assign places and issue or replace invitations."}
      {summary.phase === "scheduled" && " Invitations can be issued once the term starts."}
      {slots.includes("revoked") && " Revoked places cannot be reused."}
      {" "}Shopping history stays private.
    </p>
  </section>;
}
