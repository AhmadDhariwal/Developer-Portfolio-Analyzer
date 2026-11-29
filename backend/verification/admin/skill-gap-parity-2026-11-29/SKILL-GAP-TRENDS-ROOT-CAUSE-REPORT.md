# Skill Gap Trends root cause

The historical candidate projection at `174c66ed` omitted `skillGaps`. Admin already read that property and treated its absence as an empty list, so legitimate candidate gaps disappeared from the response. Commit `84139a8d` added the field to the projection with an array guard. The matching service diff between these revisions is one added line. The Admin aggregation is identical between them.

The existing Express integration test uses two public developers, their analysis records and two recruiter audit events. With the historical matching module preloaded, the endpoint returned HTTP 200 with `[]`. With the current module, it returned Kubernetes (2) and System Design (1). The replay used the same test, Express routes and fixture construction on separate disposable replicas. See [historical replay](historical-projection-replay.log), [current replay](current-projection-replay.log), and [replay preload](preload-historical-candidate-projection.cjs).

This proves the earlier source defect and the existing correction. The earlier permanent comparison was captured at 07:01 UTC, before the correcting commit at 08:27 UTC. The current port 5000 listener is a Node process referring to index.js, started the prior evening. That chronology is consistent with a stale process. The running module revision and the identity of the process that answered the historical requests could not be verified from process metadata. [Listener evidence](local-listener-evidence.json)

## Data flow

1. `AdminPerformanceComponent` calls `AdminPerformanceService.getPerformance` through its scope/filter stream. The client sends GET `/api/admin-console/performance` with days and any selected team, recruiter, stack or job-status filter. The UI maps the first eight response groups to chart points.
2. `adminConsole.routes.js` delegates to `getConsolePerformance`. The controller takes the organization from authenticated request context, validates days and filter IDs, and checks that a selected team or recruiter belongs to the same organization. Foreign resources get 404.
3. `getConsolePerformanceData` reads organization recruiters, teams and active memberships. Team selection intersects current team members with organization recruiter IDs. `listAnalyzedCandidates` reads non-deleted `RECRUITER_CANDIDATE_ANALYZED` audit rows in the previous-plus-current window using tenant and actor scope, and filters by the recorded team ID when selected. It projects actor, timestamp, and `after.candidateId`. The event query does not apply a status-code predicate. Job status filters jobs, while candidate stack filters hydrated candidates.
4. `getCandidatesByIds` casts valid IDs and supports both user IDs and active candidate-document aliases. It requires eligible, active, public developer accounts under global candidate visibility policy. Organization visibility adds a user organization constraint. Unresolved candidates do not contribute. Active candidate documents are joined to hydrated users by user ID. A non-empty candidate document’s `skillGaps` takes precedence over the hydrated GitHub analysis’s `missingSkills`. Resume, public portfolio, sprint and weekly report inputs help hydrate scores and other signals. They do not independently supply the counted gaps.
5. The reporting service emits one candidate row per resolved audit event, with the audit timestamp and actor. For the current window, Admin converts gap values to strings, trims whitespace, ignores blanks, counts occurrences by case-sensitive label, sorts by descending count, and returns up to 12 groups in JSON. Repeated events can contribute repeatedly. The skill trend calculation uses Mongoose reads and JavaScript grouping. Its skill path has no MongoDB `$lookup` or `$unwind` stage.

## Application versus independent verifier

The historical verifier independently joins audit events to candidate aliases, visible users, candidate documents and analyses. It computes per-event counts using the same principal inputs and preference for a non-empty candidate-document array. The historical non-empty expectations are compatible with the real fixture replay of the old projection defect.

The verifier is not a byte-for-byte model of the application. It caps event timestamps at its own snapshot time, while the application event read has a lower bound and its current bucket has no explicit upper bound. Its analysis query reads raw MongoDB fields, while application hydration goes through Mongoose. The API and verifier compute their date windows separately, and exact ordered comparisons can differ for ties if underlying iteration order differs. A fresh comparison should align its as-of time with the API period, compare group counts without requiring order among ties, and record candidates at the cutoff. These observations do not explain a wholly empty API response for 10 organizations with populated expected groups. The full comparison still needs to be repeated against a single restored dataset.

## Source coverage

Fresh snapshot-session reads captured collection counts and all-time non-deleted candidate-analysis event counts for all 16 organizations. No documents were exported. The machine-readable table joins those raw counts to the old 30-day comparison by organization ID. It distinguishes an empty result from an unavailable one. Historical outcomes were 10 mismatches, two matching empty results, one expected suspension denial, and three organizations with no eligible Admin principal. Historical resolved event counts are analytics sample sizes, which can include multiple events for one candidate.

The local replica set exposed an unauthenticated count session. A credential restricted to source reads was unavailable. Consequently there are no restored counts, fresh cloned responses, or verified active API responses for these 16 organizations. [Source counts](source-counts.json) · [16-organization comparison](SKILL-GAP-TRENDS-DATA-PARITY.json)

## Organization comparison

The expected and API columns below come from the historical 30-day comparison. The fresh raw event count is an all-time count from the source snapshot session. The current clone and live API result is pending for every row.

| Organization         | ID                       | Fresh raw events | Historical resolved events | Expected groups | API groups | Historical result                     |
| -------------------- | ------------------------ | ---------------: | -------------------------: | --------------: | ---------: | ------------------------------------- |
| AetherWorks Labs     | 6a30e660288567c12b4f2d16 |               24 |                         24 |              12 |          0 | historical mismatch                   |
| Aurelia Cloud Tech   | a95165ecd1a4cbd9b8385eac |                0 |                          0 |               0 |          0 | matched in historical snapshot        |
| Beer                 | 69bf9751f3b0acf1d6de8366 |                0 |                          — |               — |          — | no eligible historical API principal  |
| CloudBridge Labs     | 69d1fa6074e593fe951186c9 |               28 |                         24 |              12 |          0 | historical mismatch                   |
| DataSphere AI        | 6a192b604419026021eb2de8 |               18 |                         18 |              12 |          0 | historical mismatch                   |
| Finora Systems       | 69ba3f6019fff133eaf7473d |               28 |                         24 |              12 |          0 | historical mismatch                   |
| Kinetix Robotics     | 2dd415bad2de87cab41a78df |                0 |                          0 |               0 |          0 | matched in historical snapshot        |
| LaunchStack          | 6a48a160109abac769b38a4c |                6 |                          6 |              12 |          0 | historical mismatch                   |
| Mail Org 563254      | 69be90b3d0d5ccaac6844490 |                0 |                          — |               — |          — | no eligible historical API principal  |
| MediCore Solutions   | 69e9b5604e1b457caf12a0e6 |               24 |                         24 |              12 |          0 | historical mismatch                   |
| Nexora Technologies  | 698ac960a5580458523b61b1 |               36 |                         30 |              12 |          0 | historical mismatch                   |
| PixelForge Studio    | 6a01706022fdcc7c61654907 |               18 |                         18 |              12 |          0 | historical mismatch                   |
| Team Org 723657      | 69be859b8b994b3f25de2d55 |                0 |                          — |               — |          — | no eligible historical API principal  |
| Vanguard Legacy Corp | 6a605c60653af1ff3269cf0e |                0 |                          — |               — |          — | historical expected suspension denial |
| Vertex Digital       | 69a28460e5661225f731f21e |               28 |                         24 |              12 |          0 | historical mismatch                   |
| icommunix            | 69be8916c7d458c7654858ec |               18 |                         15 |              12 |          0 | historical mismatch                   |

## Confirmed UI copy defect

The initial browser screenshot described Skill Gap Trends as high-demand capabilities in open requisitions. The chart fixture uses missing skills from candidate analysis events. The Performance template now describes that source and a focused component assertion covers the subtitle.
