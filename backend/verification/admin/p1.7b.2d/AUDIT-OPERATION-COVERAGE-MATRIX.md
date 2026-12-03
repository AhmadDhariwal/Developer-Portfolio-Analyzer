# Platform mutation audit coverage

All paths below are mounted under `/api/super-admin` and require the registered platform operation grant. Before this slice, all nine relied on generic request middleware with null platform before/after and null scope; no structured lifecycle success event was written.

| Operation                | Method / path                          | Structured success action                             | Success status                         | Atomicity / fence                                                                                                   |
| ------------------------ | -------------------------------------- | ----------------------------------------------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| `organizations.suspend`  | PATCH `/organizations/:id/suspend`     | `PLATFORM_ORGANIZATION_SUSPENDED`                     | 200                                    | Organization transaction + shared organization fence + actor fence + audit                                          |
| `organizations.activate` | PATCH `/organizations/:id/activate`    | `PLATFORM_ORGANIZATION_ACTIVATED`                     | 200                                    | Organization transaction + shared organization fence + actor fence + audit                                          |
| `recruiters.assignTeam`  | POST `/recruiters/:id/teams`           | `PLATFORM_RECRUITER_TEAM_ASSIGNED`                    | 201; existing assignment 200           | Accepted assignment transaction/fences + actor/audit; audited idempotence shares organization fence                 |
| `recruiters.removeTeam`  | DELETE `/recruiters/:id/teams/:teamId` | `PLATFORM_RECRUITER_TEAM_REMOVED`                     | 200, including existing no-op response | Organization/account/membership transaction + actor/audit                                                           |
| `users.create`           | POST `/users`                          | `PLATFORM_ACCOUNT_CREATED`                            | 201                                    | Accepted creation/capacity transaction + actor/audit                                                                |
| `users.update`           | PATCH `/users/:id`                     | `PLATFORM_ACCOUNT_UPDATED`                            | 200                                    | Accepted reconciliation/session/continuity transaction + actor/audit                                                |
| `users.toggleActive`     | PATCH `/users/:id/toggle-active`       | `PLATFORM_ACCOUNT_STATUS_CHANGED`                     | 200                                    | Accepted status/session/continuity/capacity transaction + actor/audit                                               |
| `users.delete`           | DELETE `/users/:id`                    | `PLATFORM_ACCOUNT_DELETED`                            | 200                                    | Accepted integration/deletion/cleanup/continuity transaction + actor/audit                                          |
| `settings.update`        | PUT `/settings`                        | Existing generic `PUT /api/super-admin/settings` only | Existing 200                           | **Unsupported atomic audit coupling**: existing settings CAS/cache flow and asynchronous middleware audit preserved |

All eight structured operations are exercised for one success event, audit-write rollback and retry de-duplication. Generic middleware still records failure/denial; it omits a successful lifecycle request only after the corresponding domain transaction commits. No new body/scope override fields are accepted.

Scope/state derives from persisted account, organization, team or assignment records. Account events describe existing/absent identity, role, affiliation and active state; organization events describe suspended state; assignment events describe persisted membership ID/role/status. Before/after contain no free-form profile data, credentials or raw HTTP data. Actor, target and applicable verified scope are separate fields.

Platform Activity Logs include the recognized scoped events and legacy null-scope request records while retaining their static safe projection. Tenant readers and tenant archival explicitly exclude platform actions/routes.

## Other inspected registrations

`/api/ai-versions` registers POST `/` and POST `/:id/rollback`, but uses ordinary authentication and `userId: req.user._id` ownership rather than platform grants. These owner-bound version operations are not platform lifecycle mutations; their audit/storage semantics remain unchanged. Read-only platform operations do not produce mutation success events.

Settings evidence and approval boundary: [UNSUPPORTED-ATOMICITY.md](UNSUPPORTED-ATOMICITY.md).
