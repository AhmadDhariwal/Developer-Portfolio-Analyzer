const assert = require("node:assert/strict");
const { MongoClient } = require("../../../node_modules/mongodb");

const uri =
  process.env.DPA_AIANALYZER_READONLY_URI ||
  "mongodb://127.0.0.1:27017/aianalyzer";
const client = new MongoClient(uri, { serverSelectionTimeoutMS: 3000 });
const collectionNames = [
  "organizations",
  "teams",
  "memberships",
  "users",
  "auditlogs",
  "candidates",
  "analyses",
  "resumeanalyses",
  "publicprofiles",
  "careersprints",
  "weeklyreports",
  "platformsettings",
];

async function main() {
  await client.connect();
  const db = client.db("aianalyzer");
  const topology = await db.command({ hello: 1 });
  const { authInfo } = await db.command({
    connectionStatus: 1,
    showPrivileges: true,
  });
  const {
    authenticatedUsers,
    authenticatedUserRoles,
    authenticatedUserPrivileges,
  } = authInfo;
  const sourceCredentialVerified =
    authenticatedUsers.length > 0 &&
    authenticatedUserRoles.some(
      ({ role, db: roleDb }) => role === "read" && roleDb === db.databaseName,
    ) &&
    authenticatedUserRoles.every(({ role }) =>
      ["read", "readAnyDatabase"].includes(role),
    );
  if (process.env.DPA_AIANALYZER_READONLY_URI) {
    assert.ok(
      sourceCredentialVerified,
      "Expected an authenticated read-only source principal",
    );
  }

  // Snapshot reads supply counts only. No records are copied out or written back.
  const session = client.startSession({ snapshot: true });
  try {
    const collections = {};
    for (const name of collectionNames) {
      const result = await db
        .collection(name)
        .aggregate([{ $count: "count" }], { session })
        .next();
      collections[name] = result?.count ?? 0;
    }
    const organizations = await db
      .collection("organizations")
      .find({}, { session, projection: { name: 1 } })
      .sort({ _id: 1 })
      .toArray();
    const auditGroups = await db
      .collection("auditlogs")
      .aggregate(
        [
          {
            $match: {
              action: "RECRUITER_CANDIDATE_ANALYZED",
              deleted: { $ne: true },
            },
          },
          { $group: { _id: "$organizationId", events: { $sum: 1 } } },
        ],
        { session },
      )
      .toArray();
    const countsByOrg = new Map(
      auditGroups.map(({ _id, events }) => [String(_id), events]),
    );
    console.log(
      JSON.stringify(
        {
          capturedUtc: new Date().toISOString(),
          replicaSet: topology.setName ?? null,
          database: db.databaseName,
          readOnlyOperations: true,
          sourceCredentialVerified,
          authenticatedPrincipals: authenticatedUsers.length,
          privilegeCount: authenticatedUserPrivileges?.length ?? 0,
          restored: false,
          collections,
          organizations: organizations.map(({ _id, name }) => ({
            organizationId: String(_id),
            name,
            nonDeletedCandidateAnalysisAuditEventsAllTime:
              countsByOrg.get(String(_id)) ?? 0,
          })),
        },
        null,
        2,
      ),
    );
  } finally {
    await session.endSession();
  }
}

main()
  .catch((error) => {
    console.error(error.name, error.codeName || error.code || "unknown");
    process.exitCode = 1;
  })
  .finally(() => client.close());
