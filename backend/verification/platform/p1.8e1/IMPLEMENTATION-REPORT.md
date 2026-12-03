# P1.8E1 implementation report

G03 closes the gap between invitation creation and email dispatch on the current runtime. Both invitation-creation controllers persist the invitation and configured delivery intent in their existing transaction. The Recruiter resend endpoint uses the same invitation ID, which preserves the original job, schedule, lease and result. Manual sharing still works with the existing link when email is unconfigured.

| Concern                                                            | Change                                                                                                                                                                                       |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Commit followed by an unrecoverable send gap                       | Persist a token-free intent before the transaction commits. The request may dispatch after commit, and the existing worker can pick up the intent.                                           |
| Direct sends bypassed the queue                                    | Remove the retired Recruiter sender. The shared invitation sender handles provider acceptance, retryable failures and unknown outcomes. Legacy SMTP configuration remains usable.            |
| Cancellation or authority revocation between creation and dispatch | Revalidate the live invitation, target team and existing inviter authority in the handoff transaction. Serialize on the existing invitation timestamp before authorizing a provider attempt. |
| Duplicate or ambiguous sends                                       | Existing unique invitation ID, lease ownership compare-and-set, explicit pre-provider and post-handoff phases, bounded safe retries, and quarantine for uncertainty.                         |
| Raw provider errors and copied tokens                              | No token in new jobs or email-delivery logs. Redact old active job tokens during lifecycle processing. External error text never enters the API response or delivery audit.                  |
| Queued delivery looked like manual or sent delivery                | Preserve current response fields and carry an accurate reason to existing Angular invitation notices. Tenant failures retain their existing upstream failure status and retry flag.          |

The package changes no model, index, broker, worker placement or invitation acceptance contract. It uses existing queue fields, and retains shared SMTP support for other messaging features. Earlier B1 tenant resolution, invitation policy, recipient identity, capacity, and acceptance transaction evidence was reused where unchanged. Neither email provider was contacted during verification.

Known operational limits include the external handoff acknowledgement gap, the need to coordinate deployment so older direct senders and workers cannot process new intents, and existing retention of historical rows. First-class delivery or lease fields, an atomic audit outbox, retention changes and a delivery management API require separate approval. No such changes are included.

[Invitation path matrix](./INVITATION-DISPATCH-MATRIX.md) · [Delivery and recovery contract](./DELIVERY-STATE-AND-RECOVERY-CONTRACT.md)
