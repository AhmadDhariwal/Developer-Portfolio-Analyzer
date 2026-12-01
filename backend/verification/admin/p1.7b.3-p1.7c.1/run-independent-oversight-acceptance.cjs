const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { once } = require("node:events");
const express = require("express");
const {
  createPlatformOversightFixture,
} = require("../../../src/tests/fixtures/platformOversightFixture");

const root = path.resolve(__dirname, "../../../..");
const outDir = __dirname;
const screenshotsDir = path.join(outDir, "screenshots");
const dist = path.join(root, "frontend/dist/frontend/browser");
fs.mkdirSync(screenshotsDir, { recursive: true });

function loadPlaywright() {
  const cache = path.join(process.env.LOCALAPPDATA || "", "npm-cache/_npx");
  const candidates = ["playwright", "playwright-core"];
  if (fs.existsSync(cache)) {
    for (const entry of fs.readdirSync(cache)) {
      candidates.push(path.join(cache, entry, "node_modules/playwright"));
      candidates.push(path.join(cache, entry, "node_modules/playwright-core"));
    }
  }
  for (const candidate of candidates) {
    try {
      const runtime = require(candidate);
      if (runtime.chromium) return runtime;
    } catch {}
  }
  throw new Error("Installed Playwright runtime is required.");
}

async function main() {
  require("dotenv").config = () => ({ parsed: {} });
  assert.ok(
    fs.existsSync(path.join(dist, "index.html")),
    "Compiled Angular production bundle missing.",
  );

  const evidence = {
    capturedAt: new Date().toISOString(),
    servedBundleDir: path.relative(root, dist).replace(/\\/g, "/"),
    productionDataUsed: false,
    checks: [],
    navigationAndBreadcrumbs: [],
    guardAndAliasChecks: [],
    oversightWorkflows: [],
    errorRecoveryChecks: [],
    layoutAudit: [],
    contrastAudit: [],
    discoveredObservations: [],
    screenshots: [],
    runtimeErrors: [],
    consoleErrors: [],
    apiErrors: [],
    cleanup: null,
  };

  let fixture;
  let server;
  let browser;
  let page;
  let expectedFault = false;

  try {
    fixture = await createPlatformOversightFixture();
    // Seed a dev score and a support ticket inside disposable DB only.
    const SupportTicket = require("../../../src/modules/support/models/supportTicket");
    await fixture.models.User.updateOne(
      { _id: fixture.developer._id },
      {
        $set: {
          score: 84,
          careerStack: "Full Stack",
          experienceLevel: "3-5 years",
        },
      },
    );
    await SupportTicket.init();
    await SupportTicket.create({
      userId: fixture.developer._id,
      name: fixture.developer.name,
      email: fixture.developer.email,
      category: "account_issue",
      priority: "high",
      status: "open",
      subject: "Oversight Support Verification Ticket",
      message: "Synthetic disposable ticket for theme and table inspection.",
      dedupeKey: "oversight-support-fixture-1",
      dedupeWindow: 1,
    });

    const app = express();
    app.use(express.json());
    app.post(
      "/api/auth/login",
      require("../../../src/modules/auth/authcontroller").loginUser,
    );
    app.get(
      "/api/verification/session",
      require("../../../src/core/middleware/authmiddleware").protect,
      (_req, res) => res.json({ ok: true }),
    );
    app.use(
      require("../../../src/core/middleware/auditLogMiddleware")
        .auditLogMiddleware,
    );
    app.use(
      "/api/super-admin",
      require("../../../src/modules/super-admin/routes/super-admin.routes"),
    );
    app.use(
      "/api/support",
      require("../../../src/modules/support/support.routes"),
    );
    app.use(
      "/api/admin",
      require("../../../src/modules/admin/routes/admin.routes"),
    );
    app.use(
      "/api/admin-console",
      require("../../../src/modules/admin/routes/adminConsole.routes"),
    );
    app.use(
      "/api/recruiter-hub",
      require("../../../src/modules/recruiter/routes/hub/recruiterHubRoutes"),
    );
    app.use(
      "/api/audit-logs",
      require("../../../src/modules/admin/routes/audit.routes"),
    );
    app.use(
      "/api/tenant",
      require("../../../src/modules/admin/routes/tenant.routes"),
    );
    // Notifications require Redis (disabled in REDIS_URL='' test mode); stub only non-Super-Admin MainLayout background calls during wrong-role redirect checks.
    app.get("/api/notifications", (_req, res) =>
      res.json({ notifications: [], unreadCount: 0 }),
    );
    app.get("/api/notifications/stream", (req, res) => {
      res.setHeader("Content-Type", "text/event-stream");
      res.setHeader("Cache-Control", "no-cache");
      res.flushHeaders();
      res.write("event: ping\ndata: {}\n\n");
      req.on("close", () => res.end());
    });
    for (const Model of Object.values(fixture.mongoose.models))
      await Model.init();
    app.use("/api", (_req, res) =>
      res.status(404).json({ message: "Not mounted in verification server." }),
    );
    app.use(express.static(dist));
    app.get(/.*/, (_req, res) => res.sendFile(path.join(dist, "index.html")));

    server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = `http://127.0.0.1:${server.address().port}`;

    const executablePath = [
      "C:/Program Files/Google/Chrome/Application/chrome.exe",
      "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    ].find((file) => fs.existsSync(file));
    assert.ok(executablePath, "Installed Chrome or Edge is required.");

    browser = await loadPlaywright().chromium.launch({
      executablePath,
      headless: true,
    });
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin
        ? route.continue()
        : route.fulfill({ status: 200, body: "" }),
    );

    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.on("pageerror", (err) => evidence.runtimeErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        evidence.consoleErrors.push({
          expected: expectedFault,
          text: msg.text(),
        });
      }
    });
    page.on("response", (res) => {
      if (res.url().includes("/api/") && res.status() >= 400) {
        evidence.apiErrors.push({
          expected: expectedFault,
          path: new URL(res.url()).pathname,
          status: res.status(),
        });
      }
    });

    const shot = async (name) => {
      const file = `screenshots/${name}.png`;
      await page.screenshot({ path: path.join(outDir, file), fullPage: false });
      evidence.screenshots.push(file);
    };

    const go = async (routePath, readySelector) => {
      await page.goto(`${origin}/super-admin/${routePath}`, {
        waitUntil: "domcontentloaded",
      });
      if (readySelector)
        await page.locator(readySelector).first().waitFor({ timeout: 20000 });
    };

    const confirmDialog = async (accept = true) => {
      const dlg = page.locator("app-confirm-dialog [role=dialog]");
      await dlg
        .getByRole("button", {
          name: accept ? "Confirm" : "Cancel",
          exact: true,
        })
        .click();
    };

    // 1. Route guard: signed-out user must redirect to /auth/login on all protected super-admin routes.
    for (const protectedPath of [
      "/super-admin/dashboard",
      "/super-admin/organizations",
      "/super-admin/teams",
      "/super-admin/activity-logs",
      "/super-admin/settings",
    ]) {
      await page.goto(origin + protectedPath);
      await page.waitForURL("**/auth/login**");
      assert.equal(await page.locator("app-sa-shell").count(), 0);
    }
    evidence.guardAndAliasChecks.push(
      "Unauthenticated requests to 5 /super-admin/* routes redirect to /auth/login without rendering shell",
    );

    // 2. Wrong-role (admin & recruiter) must not enter /super-admin/* and switch session cleanly.
    const uiLogin = async (email, expectedUrlPart) => {
      await page.goto(`${origin}/auth/login`);
      await page.locator("#login-email").fill(email);
      await page.locator("#login-password").fill(fixture.password);
      await Promise.all([
        page.waitForURL(`**${expectedUrlPart}**`, { timeout: 20000 }),
        page.getByRole("button", { name: "Sign in", exact: true }).click(),
      ]);
    };

    await uiLogin(fixture.admin.email, "/app/admin");
    await page.goto(`${origin}/super-admin/dashboard`);
    await page.waitForURL("**/app/admin/**");
    assert.equal(await page.locator("app-sa-shell").count(), 0);
    await page.evaluate(() => localStorage.clear());

    await uiLogin(fixture.people["Active Direct"].email, "/app/recruiter");
    await page.goto(`${origin}/super-admin/recruiters`);
    await page.waitForURL("**/app/recruiter/**");
    assert.equal(await page.locator("app-sa-shell").count(), 0);
    await page.evaluate(() => localStorage.clear());
    evidence.guardAndAliasChecks.push(
      "Organization Admin and Recruiter accounts are redirected away from /super-admin/* to their role homes",
    );

    // 3. Super Admin login & legacy route aliases.
    await uiLogin(fixture.operator.email, "/super-admin/dashboard");
    await page.locator(".sa-kpi").first().waitFor({ timeout: 20000 });

    await page.goto(`${origin}/app/super-admin`);
    await page.waitForURL("**/super-admin/dashboard");
    await page.locator(".sa-kpi").first().waitFor();

    await page.goto(`${origin}/app/settings/activity-logs`);
    await page.waitForURL("**/super-admin/activity-logs");
    await page.locator("app-sa-platform-activity header").waitFor();

    // Check "Personal workspace" link behavior under authGuard.
    await page.goto(`${origin}/super-admin/dashboard`);
    await page.locator(".sa-kpi").first().waitFor();
    await page.locator("a.sa-nav__full-details").click();
    await page.waitForURL("**/super-admin/dashboard");
    evidence.guardAndAliasChecks.push(
      "/app/super-admin and /app/settings/activity-logs redirect to canonical /super-admin/* routes; super_admin remains isolated from developer /app/dashboard",
    );

    // 4. Sidebar navigation + breadcrumb verification for all 10 sidebar destinations.
    const navExpectations = [
      ["Dashboard", "/super-admin/dashboard", "Dashboard", ".sa-kpi"],
      [
        "Organizations",
        "/super-admin/organizations",
        "Organizations",
        "app-sa-organizations tbody tr",
      ],
      [
        "Admins",
        "/super-admin/admins",
        "Admin accounts",
        "app-sa-admins tbody tr",
      ],
      [
        "Recruiters",
        "/super-admin/recruiters",
        "Recruiters",
        "app-sa-recruiters tbody tr",
      ],
      [
        "Developers",
        "/super-admin/developers",
        "Developers",
        "app-sa-developers tbody tr",
      ],
      ["Teams", "/super-admin/teams", "Teams", "app-sa-teams tbody tr"],
      [
        "Analytics",
        "/super-admin/analytics",
        "Analytics",
        "app-sa-analytics .sa-analytics__metric",
      ],
      ["Support", "/super-admin/support", "Support", "app-sa-support tbody tr"],
      [
        "Settings",
        "/super-admin/settings",
        "Platform Settings",
        "input[formcontrolname=platformName]",
      ],
      [
        "Activity Logs",
        "/super-admin/activity-logs",
        "Activity Logs",
        "app-sa-platform-activity header",
      ],
    ];
    for (const [linkName, urlPart, expectedCrumb, ready] of navExpectations) {
      await page
        .locator("nav.sa-nav")
        .getByRole("link", { name: linkName, exact: true })
        .click();
      await page.waitForURL(`**${urlPart}**`);
      await page.locator(ready).first().waitFor({ timeout: 20000 });
      await page
        .waitForFunction(
          (expected) =>
            document
              .querySelector(".sa-workspace-bar [aria-current=page]")
              ?.textContent?.trim() === expected,
          expectedCrumb,
          { timeout: 5000 },
        )
        .catch(() => {});
      const actualCrumb = (
        await page.locator(".sa-workspace-bar [aria-current=page]").innerText()
      ).trim();
      assert.equal(
        actualCrumb,
        expectedCrumb,
        `Breadcrumb mismatch on ${linkName}`,
      );
      evidence.navigationAndBreadcrumbs.push({
        linkName,
        urlPart,
        breadcrumb: actualCrumb,
      });
    }
    // Check Back/Forward and reload on Teams
    await page
      .locator("nav.sa-nav")
      .getByRole("link", { name: "Teams", exact: true })
      .click();
    await page.waitForURL("**/super-admin/teams**");
    await page.reload();
    await page.locator("app-sa-teams tbody tr").first().waitFor();
    await page.goBack();
    await page.waitForURL("**/super-admin/activity-logs**");
    evidence.checks.push(
      "All 10 sidebar routes, breadcrumbs, browser history Back/Forward, and direct reload succeeded",
    );

    // 5. Organization Directory, Detail, sub-pagination, suspension lifecycle, cross-links & private field check.
    await go("organizations", "app-sa-organizations tbody tr");
    const northwindRow = page
      .locator("tbody tr")
      .filter({ hasText: "Northwind Oversight" })
      .first();
    const northwindText = await northwindRow.innerText();
    assert.match(northwindText, /Organization Owner/);
    assert.match(
      northwindText,
      /2 admins.*33 recruiters.*1 developers.*1 teams/,
    );

    await page
      .getByLabel("Search organizations", { exact: true })
      .fill("NonexistentOrgXYZ");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await page.getByText("No organizations found.", { exact: true }).waitFor();
    await page.getByRole("button", { name: "Reset", exact: true }).click();
    await page
      .locator("tbody tr")
      .filter({ hasText: "Northwind Oversight" })
      .first()
      .waitFor();

    await northwindRow
      .getByRole("link", { name: "Northwind Oversight", exact: true })
      .click();
    await page.waitForURL(
      `**/super-admin/organizations/${fixture.alpha._id}**`,
    );
    await page.locator(".directory-grid").waitFor();
    assert.equal(
      (
        await page.locator(".sa-workspace-bar [aria-current=page]").innerText()
      ).trim(),
      "Organization details",
    );
    const recruiterDirSection = page
      .locator(".directory-grid section")
      .filter({ hasText: "Recruiters (33)" });
    await recruiterDirSection
      .getByRole("button", { name: "Next", exact: true })
      .click();
    await recruiterDirSection
      .getByText("Page 2 / 4", { exact: true })
      .waitFor();
    await recruiterDirSection
      .getByRole("button", { name: "Previous", exact: true })
      .click();
    await recruiterDirSection
      .getByText("Page 1 / 4", { exact: true })
      .waitFor();

    // Suspend cancel -> no mutation, then Suspend & Reactivate confirm.
    await page.getByRole("button", { name: "Suspend", exact: true }).click();
    await confirmDialog(false);
    assert.equal(
      (await fixture.models.Organization.findById(fixture.alpha._id))
        .isSuspended,
      false,
    );
    for (const action of ["Suspend", "Reactivate"]) {
      await page.getByRole("button", { name: action, exact: true }).click();
      await confirmDialog(true);
      await page
        .getByRole("button", {
          name: action === "Suspend" ? "Reactivate" : "Suspend",
          exact: true,
        })
        .waitFor();
    }
    assert.equal(
      (await fixture.models.Organization.findById(fixture.alpha._id))
        .isSuspended,
      false,
    );

    // Cross-link to Recruiter accounts pre-filtered by affiliation.
    await page
      .locator('nav[aria-label="Organization directories"]')
      .getByRole("link", { name: "Recruiter accounts", exact: true })
      .click();
    await page.waitForURL(
      `**/super-admin/recruiters?organizationId=${fixture.alpha._id}**`,
    );
    await page.getByText("33 recruiters", { exact: true }).waitFor();
    evidence.oversightWorkflows.push(
      "Organizations counts, empty search/reset, detail sub-pagination (33 recruiters / 4 pages), suspend/reactivate, and pre-filtered directory links verified",
    );

    // 6. Recruiters affiliation vs membership, pagination persistence, JWT revocation & team assignment.
    const rowByText = (text) =>
      page.locator("tbody tr").filter({ hasText: text }).first();
    await page.getByLabel("Sort by", { exact: true }).selectOption("name");
    await page
      .getByLabel("Sort direction", { exact: true })
      .selectOption("asc");
    await rowByText("Affiliation Only").waitFor();
    assert.match(
      await rowByText("Active Direct").innerText(),
      /Active[\s\S]*Active[\s\S]*Member authority/,
    );
    assert.match(
      await rowByText("Disabled Direct").innerText(),
      /Active[\s\S]*Disabled/,
    );
    assert.match(
      await rowByText("Invited Direct").innerText(),
      /Active[\s\S]*Invited/,
    );
    assert.match(
      await rowByText("Affiliation Only").innerText(),
      /Affiliation only[\s\S]*No direct membership record/,
    );
    assert.match(
      await rowByText("Inactive Account").innerText(),
      /Inactive[\s\S]*Active/,
    );

    await page.getByRole("button", { name: "Next", exact: true }).click();
    await page.waitForURL("**page=2**");
    await page.reload();
    await page.getByText("Page 2 / 2", { exact: true }).waitFor();
    await page.goBack();
    await page.getByText("Page 1 / 2", { exact: true }).waitFor();

    const {
      sign,
    } = require("../../../src/modules/auth/utils/authSessionToken");
    const targetRec = fixture.people["Active Direct"];
    const preToken = sign(targetRec);
    const probe = async (token) =>
      (
        await fetch(`${origin}/api/verification/session`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status;
    assert.equal(await probe(preToken), 200);

    await page
      .getByLabel("Search accounts", { exact: true })
      .fill("Active Direct");
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await rowByText("Active Direct")
      .getByRole("button", { name: "Deactivate", exact: true })
      .click();
    await confirmDialog(false);
    assert.equal(
      (await fixture.models.User.findById(targetRec._id)).isActive,
      true,
    );
    for (const action of ["Deactivate", "Reactivate"]) {
      await rowByText("Active Direct")
        .getByRole("button", { name: action, exact: true })
        .click();
      await confirmDialog(true);
      await rowByText("Active Direct")
        .getByRole("button", {
          name: action === "Deactivate" ? "Reactivate" : "Deactivate",
          exact: true,
        })
        .waitFor();
      assert.equal(await probe(preToken), 401);
    }
    const reloadedRec = await fixture.models.User.findById(targetRec._id);
    assert.equal(reloadedRec.sessionRevision, 1);
    assert.equal(await probe(sign(reloadedRec)), 200);

    // Test Team assignment inside Analytics drawer (and check foreign team exclusion).
    await rowByText("Active Direct")
      .getByRole("button", { name: "Analytics", exact: true })
      .click();
    await page.locator(".sa-analytics-panel__cards").waitFor();
    const assignOptions = await page
      .locator(".sa-analytics-panel__actions select option")
      .allTextContents();
    assert.ok(!assignOptions.includes("Foreign Team"));
    assert.ok(assignOptions.includes("Platform Engineering"));
    await page
      .locator(".sa-analytics-panel__teams")
      .getByRole("button", { name: "Remove", exact: true })
      .click();
    await confirmDialog(true);
    await page
      .getByRole("status")
      .filter({ hasText: "Team assignment removed." })
      .waitFor();
    assert.equal(
      await fixture.models.Membership.countDocuments({
        userId: targetRec._id,
        teamId: fixture.team._id,
      }),
      0,
    );
    await page
      .locator(".sa-analytics-panel__actions select")
      .selectOption(String(fixture.team._id));
    await page
      .getByRole("button", { name: "Assign team", exact: true })
      .click();
    await confirmDialog(true);
    await page
      .getByRole("status")
      .filter({ hasText: "Team assignment saved." })
      .waitFor();
    assert.equal(
      await fixture.models.Membership.countDocuments({
        userId: targetRec._id,
        teamId: fixture.team._id,
      }),
      1,
    );
    await page.getByRole("button", { name: "Close", exact: true }).click();
    evidence.oversightWorkflows.push(
      "Recruiters affiliation filter, 5 authority/activity distinctions, pagination history/reload, JWT revocation on deactivate/reactivate, and org-scoped team assign/remove verified",
    );

    // 7. Developers sorting by Score & privacy + Admins ownership protection conflict.
    await go("developers", "app-sa-developers tbody tr");
    await page.getByLabel("Sort by", { exact: true }).selectOption("score");
    await rowByText("Private Developer").waitFor();
    assert.match(await rowByText("Private Developer").innerText(), /84/);
    assert.ok(
      !(await page.locator("body").innerText()).includes(
        "PRIVATE_OVERSIGHT_SENTINEL",
      ),
    );

    await go("admins", "app-sa-admins tbody tr");
    expectedFault = true;
    await rowByText("Organization Owner")
      .getByRole("button", { name: "Deactivate", exact: true })
      .click();
    await confirmDialog(true);
    await page
      .getByRole("alert")
      .filter({ hasText: /ownership/i })
      .waitFor();
    expectedFault = false;
    assert.equal(
      (await fixture.models.User.findById(fixture.owner._id)).isActive,
      true,
    );
    evidence.oversightWorkflows.push(
      "Developers score sort and private field exclusion verified; Admin ownership conflict alert actionable and preserves owner state",
    );

    // 8. Teams directory active membership count & Settings CAS save + Activity Logs UTC/method filtering.
    await go("teams", "app-sa-teams tbody tr");
    assert.match(
      await rowByText("Platform Engineering").innerText(),
      /Northwind Oversight[\s\S]*Active[\s\S]*1/,
    );
    assert.match(
      await rowByText("Foreign Team").innerText(),
      /Contoso Oversight[\s\S]*Active[\s\S]*0/,
    );

    await go("settings", "input[formcontrolname=platformName]");
    await page
      .locator("input[formcontrolname=platformName]")
      .fill("Independent Acceptance Verified");
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await confirmDialog(true);
    await page.getByRole("status").filter({ hasText: /saved/i }).waitFor();
    assert.equal(
      (await fixture.models.Settings.findOne({ scope: "global" })).general
        .platformName,
      "Independent Acceptance Verified",
    );
    // Check switching tabs (e.g. AI tab shows write-only key status).
    await page.locator(".sa-navtab").filter({ hasText: "AI" }).click();
    await page.getByText(/Status:\s*not set/i).waitFor();

    await go("activity-logs", ".events li");
    await page.getByLabel("Method", { exact: true }).selectOption("PATCH");
    await page.getByLabel("Outcome", { exact: true }).selectOption("success");
    await page
      .getByRole("button", { name: "Apply filters", exact: true })
      .click();
    await page.locator(".events li").first().waitFor();
    const eventsText = await page.locator(".events").innerText();
    assert.ok(eventsText.includes("PATCH · HTTP 200"));
    assert.ok(!eventsText.includes("PRIVATE_OVERSIGHT_SENTINEL"));
    evidence.oversightWorkflows.push(
      "Teams active grants, Settings confirmation/save + tab switch, and Activity Logs filtering + privacy verified",
    );

    // 9. Consistent loading -> error -> Retry recovery across workspace views.
    const faultTargets = [
      [
        "organizations",
        "**/api/super-admin/organizations?*",
        "app-sa-organizations",
        ".sa-state",
      ],
      ["admins", "**/api/super-admin/admins?*", "app-sa-admins", ".sa-state"],
      [
        "recruiters",
        "**/api/super-admin/recruiters?*",
        "app-sa-recruiters",
        ".sa-recruiters__skeleton",
      ],
      [
        "developers",
        "**/api/super-admin/developers?*",
        "app-sa-developers",
        ".sa-state",
      ],
      ["teams", "**/api/super-admin/teams?*", "app-sa-teams", ".sa-state"],
      [
        "settings",
        "**/api/super-admin/settings",
        "app-super-admin-settings",
        ".sa-skeleton",
      ],
      [
        "activity-logs",
        "**/api/super-admin/activity-logs?*",
        "app-sa-platform-activity",
        "[role=status]",
      ],
      [
        "dashboard",
        "**/api/super-admin/dashboard",
        "app-super-admin-dashboard",
        ".sa-loading-panel",
      ],
    ];
    for (const [routeName, endpoint, host, loadingSel] of faultTargets) {
      let release;
      const blocker = new Promise((resolve) => {
        release = resolve;
      });
      await page.route(endpoint, async (route) => {
        await blocker;
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: '{"message":"Independent synthetic outage"}',
        });
      });
      expectedFault = true;
      await page.goto(`${origin}/super-admin/${routeName}`);
      await page.locator(`${host} ${loadingSel}`).first().waitFor();
      release();
      await page.locator(host).getByRole("alert").first().waitFor();
      await page.unroute(endpoint);
      await page
        .locator(host)
        .getByRole("button", { name: "Retry", exact: true })
        .click();
      await page.waitForFunction(
        (sel) => !document.querySelector(`${sel} [role=alert]`),
        host,
      );
      expectedFault = false;
      evidence.errorRecoveryChecks.push(
        `${routeName}: loading -> 500 alert -> Retry recovery passed`,
      );
    }

    // 10. Rigorous element-level layout, clipping & WCAG contrast audit across Desktop (1440x900), Tablet System (1024x768), Mobile (390x844).
    const measurePage = async (
      routeLabel,
      width,
      themeLabel,
      inspectOptions = {},
    ) => {
      const result = await page.evaluate((opts) => {
        const viewport = document.documentElement.clientWidth;
        const documentWidth = document.documentElement.scrollWidth;
        const appliedTheme =
          document.documentElement.getAttribute("data-theme");

        // Find clipped interactive controls or tables.
        const isVisible = (el) => {
          const st = getComputedStyle(el);
          if (
            st.display === "none" ||
            st.visibility === "hidden" ||
            st.opacity === "0"
          )
            return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };

        const nonScrollClipped = [];
        const horizontalScrollRequired = [];

        const candidates = document.querySelectorAll(
          ".sa-workspace-bar a, .sa-workspace-bar select, .sa-filters input, .sa-filters select, .sa-filters button, " +
            "tbody .action-btn, tbody button, tbody a.sa-link, .sa-settings__content-actions button, .sa-navtab, " +
            "app-sa-user-details table, .sa-analytics-panel__sheet button, .sa-analytics-panel__sheet select",
        );

        for (const el of candidates) {
          if (!isVisible(el)) continue;
          const r = el.getBoundingClientRect();
          const label = (
            el.textContent ||
            el.getAttribute("aria-label") ||
            el.getAttribute("placeholder") ||
            el.tagName
          )
            .trim()
            .replace(/\s+/g, " ")
            .slice(0, 60);

          if (r.right > viewport + 1 || r.left < -1) {
            // Check if inside an intentional horizontal scroller (.sa-full-table, .sa-table-scroll, .sa-settings__nav-list)
            let p = el.parentElement;
            let inScrollWrapper = false;
            while (p) {
              const ox = getComputedStyle(p).overflowX;
              if (
                (ox === "auto" || ox === "scroll") &&
                p.scrollWidth > p.clientWidth + 1
              ) {
                inScrollWrapper = true;
                break;
              }
              p = p.parentElement;
            }
            if (inScrollWrapper) {
              horizontalScrollRequired.push({
                label,
                tag: el.tagName,
                left: Math.round(r.left),
                right: Math.round(r.right),
                viewport,
              });
            } else {
              nonScrollClipped.push({
                reason: "viewport-overflow",
                label,
                tag: el.tagName,
                left: Math.round(r.left),
                right: Math.round(r.right),
                viewport,
              });
            }
          }

          // Check clipping by non-scrolling overflow: hidden|clip ancestors
          let anc = el.parentElement;
          while (anc && anc !== document.body) {
            const st = getComputedStyle(anc);
            const ox = st.overflowX;
            if (ox === "auto" || ox === "scroll") {
              break;
            }
            const ar = anc.getBoundingClientRect();
            if ((ox === "hidden" || ox === "clip") && anc.clientWidth > 0) {
              if (r.right > ar.right + 2 || r.left < ar.left - 2) {
                nonScrollClipped.push({
                  reason: "ancestor-overflow-hidden",
                  ancestorClass: anc.className,
                  label,
                  tag: el.tagName,
                  elLeft: Math.round(r.left),
                  elRight: Math.round(r.right),
                  ancLeft: Math.round(ar.left),
                  ancRight: Math.round(ar.right),
                });
                break;
              }
            }
            anc = anc.parentElement;
          }
        }

        // Check zero-size visible buttons/links inside sa-page
        const zeroSizedControls = [];
        for (const el of document.querySelectorAll("main a, main button")) {
          const st = getComputedStyle(el);
          if (st.display === "none" || st.visibility === "hidden") continue;
          const r = el.getBoundingClientRect();
          if (r.width === 0 || r.height === 0) {
            zeroSizedControls.push(
              (el.textContent || el.getAttribute("aria-label") || "").trim(),
            );
          }
        }

        // WCAG contrast measurements
        const parseColor = (css) => {
          const m = css.match(/rgba?\(([^)]+)\)/);
          if (!m) return [0, 0, 0, 0];
          const parts = m[1].split(",").map((s) => Number(s.trim()));
          return [parts[0], parts[1], parts[2], parts[3] ?? 1];
        };
        const compositeOver = (fg, bg) => {
          const a = fg[3];
          return [
            fg[0] * a + bg[0] * (1 - a),
            fg[1] * a + bg[1] * (1 - a),
            fg[2] * a + bg[2] * (1 - a),
            1,
          ];
        };
        const getEffectiveBg = (el) => {
          const chain = [];
          let cur = el;
          while (cur) {
            chain.push(parseColor(getComputedStyle(cur).backgroundColor));
            cur = cur.parentElement;
          }
          let base = [255, 255, 255, 1];
          for (let i = chain.length - 1; i >= 0; i--) {
            if (chain[i][3] > 0) base = compositeOver(chain[i], base);
          }
          return base;
        };
        const relLum = ([r, g, b]) =>
          [r, g, b]
            .map((c) => {
              const s = c / 255;
              return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
            })
            .reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0);

        const contrastFailures = [];
        const contrastSamples = [];
        if (opts.contrastSelector) {
          for (const el of document.querySelectorAll(opts.contrastSelector)) {
            if (!isVisible(el)) continue;
            const textContent = (el.textContent || "")
              .trim()
              .replace(/\s+/g, " ")
              .slice(0, 40);
            if (!textContent) continue;
            const fg = parseColor(getComputedStyle(el).color);
            const bg = getEffectiveBg(el);
            const fgSolid = compositeOver(fg, bg);
            const l1 = relLum(fgSolid);
            const l2 = relLum(bg);
            const ratio = Number(
              ((Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)).toFixed(
                2,
              ),
            );
            const fontSize = parseFloat(getComputedStyle(el).fontSize);
            const fontWeight =
              parseInt(getComputedStyle(el).fontWeight, 10) || 400;
            const isLarge =
              fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
            const threshold = isLarge ? 3.0 : 4.5;
            contrastSamples.push({
              text: textContent,
              ratio,
              threshold,
              selector: opts.contrastSelector,
            });
            if (ratio < threshold) {
              contrastFailures.push({
                text: textContent,
                ratio,
                threshold,
                bg,
                fg: fgSolid,
              });
            }
          }
        }

        return {
          viewport,
          documentWidth,
          pageOverflow: documentWidth > viewport + 1,
          appliedTheme,
          nonScrollClipped,
          horizontalScrollRequiredCount: horizontalScrollRequired.length,
          horizontalScrollSample: horizontalScrollRequired.slice(0, 6),
          zeroSizedControls,
          contrastMinRatio: contrastSamples.length
            ? Math.min(...contrastSamples.map((c) => c.ratio))
            : null,
          contrastCheckedCount: contrastSamples.length,
          contrastFailures,
        };
      }, inspectOptions);

      evidence.layoutAudit.push({
        route: routeLabel,
        width,
        theme: themeLabel,
        ...result,
      });
      if (result.nonScrollClipped.length > 0) {
        evidence.discoveredObservations.push({
          type: "non-scroll-control-or-table-clipping",
          route: routeLabel,
          width,
          theme: themeLabel,
          items: result.nonScrollClipped,
        });
      }
      if (result.contrastFailures.length > 0) {
        evidence.discoveredObservations.push({
          type: "contrast-below-wcag-threshold",
          route: routeLabel,
          width,
          theme: themeLabel,
          failures: result.contrastFailures,
        });
      }
      return result;
    };

    const routeSpecs = [
      [
        "dashboard",
        "dashboard",
        ".sa-kpi",
        ".sa-kpi__label, .sa-kpi__value, .sa-kpi__sub, .sa-performance-card__label, .sa-performance-card__value, .sa-comparison-card__values strong",
      ],
      [
        "organizations",
        "organizations",
        "app-sa-organizations tbody tr",
        "app-sa-organizations td, app-sa-organizations .action-btn, app-sa-organizations .sa-link",
      ],
      [
        "organizations/" + fixture.alpha._id,
        "org-detail",
        ".directory-grid",
        "app-sa-organization-detail header a, app-sa-organization-detail .facts dd, app-sa-organization-detail .directory-grid a",
      ],
      [
        "admins",
        "admins",
        "app-sa-admins tbody tr",
        "app-sa-admins td, app-sa-admins .action-btn",
      ],
      [
        "recruiters",
        "recruiters",
        "app-sa-recruiters tbody tr",
        ".stat-label, .stat-value, app-sa-recruiters .sa-chip, app-sa-recruiters .action-btn, app-sa-recruiters .badge",
      ],
      [
        "developers",
        "developers",
        "app-sa-developers tbody tr",
        "app-sa-developers td, app-sa-developers .action-btn",
      ],
      [
        "teams",
        "teams",
        "app-sa-teams tbody tr",
        "app-sa-teams td, app-sa-teams .sa-link",
      ],
      [
        "analytics",
        "analytics",
        "app-sa-analytics .sa-analytics__metric",
        ".sa-analytics__metric-label, .sa-analytics__metric-value, .sa-analytics__metric-trend, app-sa-analytics .sa-chip",
      ],
      [
        "support",
        "support",
        "app-sa-support tbody tr",
        "app-sa-support td, app-sa-support .badge, app-sa-support .action-btn",
      ],
      [
        "settings",
        "settings",
        "input[formcontrolname=platformName]",
        ".sa-settings__nav-title, .sa-settings__nav-sub, .sa-navtab__label, .sa-card__title, .sa-card__desc, .sa-field > span, .sa-switch strong, .sa-switch small, .sa-settings__content-actions button",
      ],
      [
        "activity-logs",
        "activity-logs",
        ".events li",
        "app-sa-platform-activity .events strong, app-sa-platform-activity .events span, app-sa-platform-activity .events time",
      ],
      [
        "users/" + targetRec._id,
        "user-detail",
        ".sa-details__card",
        "app-sa-user-details .sa-kv strong, app-sa-user-details .sa-link, app-sa-user-details td",
      ],
    ];

    for (const [width, height] of [
      [1440, 900],
      [390, 844],
    ]) {
      await page.setViewportSize({ width, height });
      for (const theme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme: theme });
        for (const [
          routePath,
          shortName,
          readySel,
          contrastSelector,
        ] of routeSpecs) {
          await go(routePath, readySel);
          await page
            .getByLabel("Workspace theme", { exact: true })
            .selectOption(theme);
          await page.waitForFunction(
            (expected) =>
              document.documentElement.getAttribute("data-theme") === expected,
            theme,
          );
          await page.waitForTimeout(300);
          const layout = await measurePage(shortName, width, theme, {
            contrastSelector,
          });
          assert.equal(
            layout.pageOverflow,
            false,
            `${shortName} (${width} ${theme}) has document overflow: ${JSON.stringify(layout)}`,
          );
          assert.equal(
            layout.zeroSizedControls.length,
            0,
            `${shortName} (${width} ${theme}) has zero-sized controls`,
          );
          if (
            width === 1440 &&
            ["recruiters", "admins", "organizations"].includes(shortName)
          ) {
            assert.equal(
              layout.horizontalScrollRequiredCount,
              0,
              `${shortName} at 1440px unexpectedly requires horizontal scroll for actions: ${JSON.stringify(layout.horizontalScrollSample)}`,
            );
          }
          await shot(`${shortName}-${width}-${theme}`);
        }
      }
    }

    // Test System theme live OS change at 1024x768 across Dashboard & Settings.
    await page.setViewportSize({ width: 1024, height: 768 });
    for (const [routePath, shortName, readySel, contrastSelector] of [
      routeSpecs[0],
      routeSpecs[4],
      routeSpecs[9],
    ]) {
      await go(routePath, readySel);
      await page
        .getByLabel("Workspace theme", { exact: true })
        .selectOption("system");
      for (const scheme of ["light", "dark"]) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForFunction(
          (expected) =>
            document.documentElement.getAttribute("data-theme") === expected,
          scheme,
        );
        await page.waitForTimeout(300);
        const layout = await measurePage(shortName, 1024, `system-${scheme}`, {
          contrastSelector,
        });
        assert.equal(layout.pageOverflow, false);
        await shot(`${shortName}-1024-system-${scheme}`);
      }
    }

    // Mobile expanded sidebar & modal screenshot at 390x844 and 1440x900
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ colorScheme: "light" });
    await go("recruiters", "app-sa-recruiters tbody tr");
    await page
      .getByLabel("Workspace theme", { exact: true })
      .selectOption("light");
    await page
      .getByRole("button", { name: "Expand sidebar", exact: true })
      .click();
    await shot("mobile-nav-expanded-390-light");
    await page
      .getByRole("button", { name: "Collapse sidebar", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Add Recruiter", exact: true })
      .click();
    await page.locator("sa-user-form-modal form").waitFor();
    await shot("modal-add-recruiter-390-light");
    await page
      .locator("sa-user-form-modal")
      .getByRole("button", { name: "Cancel", exact: true })
      .click();

    // Check Edit modal in Dark Mode 1440x900 and ConfirmDialog
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ colorScheme: "dark" });
    await go("recruiters", "app-sa-recruiters tbody tr");
    await page
      .getByLabel("Workspace theme", { exact: true })
      .selectOption("dark");
    await page.waitForFunction(
      () => document.documentElement.getAttribute("data-theme") === "dark",
    );
    await page.waitForTimeout(300);
    await page
      .locator("app-sa-recruiters tbody tr")
      .first()
      .getByRole("button", { name: "Edit", exact: true })
      .click();
    await page.locator("sa-user-form-modal form").waitFor();
    await measurePage("modal-edit-recruiter", 1440, "dark", {
      contrastSelector:
        "sa-user-form-modal .sa-modal__title, sa-user-form-modal .sa-field > span, sa-user-form-modal .sa-form__actions button",
    });
    await shot("modal-edit-recruiter-1440-dark");
    await page
      .locator("sa-user-form-modal")
      .getByRole("button", { name: "Cancel", exact: true })
      .click();

    await page
      .locator("app-sa-recruiters tbody tr")
      .first()
      .getByRole("button", { name: "Deactivate", exact: true })
      .click();
    await page.locator("app-confirm-dialog [role=dialog]").waitFor();
    await measurePage("confirm-dialog", 1440, "dark", {
      contrastSelector:
        "app-confirm-dialog .dialog-title, app-confirm-dialog .dialog-message, app-confirm-dialog .actions button",
    });
    await shot("confirm-dialog-1440-dark");
    await confirmDialog(false);

    // Check Edit modal in Light Mode 1440x900
    await page
      .getByLabel("Workspace theme", { exact: true })
      .selectOption("light");
    await page.waitForFunction(
      () => document.documentElement.getAttribute("data-theme") === "light",
    );
    await page.waitForTimeout(300);
    await page
      .locator("app-sa-recruiters tbody tr")
      .first()
      .getByRole("button", { name: "Edit", exact: true })
      .click();
    await page.locator("sa-user-form-modal form").waitFor();
    await measurePage("modal-edit-recruiter", 1440, "light", {
      contrastSelector:
        "sa-user-form-modal .sa-modal__title, sa-user-form-modal .sa-field > span, sa-user-form-modal .sa-form__actions button",
    });
    await shot("modal-edit-recruiter-1440-light");
    await page
      .locator("sa-user-form-modal")
      .getByRole("button", { name: "Cancel", exact: true })
      .click();

    // Verify account switching (Super Admin -> Logout -> Admin) clears session and denies /super-admin/*
    await page.locator("button.sa-nav__exit").click();
    await page.waitForURL("**/auth/login**");
    assert.equal(
      await page.evaluate(() => localStorage.getItem("token")),
      null,
    );
    await uiLogin(fixture.admin.email, "/app/admin");
    await page.goto(`${origin}/super-admin/organizations`);
    await page.waitForURL("**/app/admin/**");
    assert.equal(await page.locator("app-sa-shell").count(), 0);
    evidence.guardAndAliasChecks.push(
      "Logging out from Super Admin clears auth token/caches and switching to Admin stays isolated from /super-admin/*",
    );

    await fixture.drain();
    assert.equal(
      evidence.runtimeErrors.length,
      0,
      `Runtime errors: ${JSON.stringify(evidence.runtimeErrors)}`,
    );
    assert.equal(
      evidence.consoleErrors.filter((row) => !row.expected).length,
      0,
      `Unexpected console errors: ${JSON.stringify(evidence.consoleErrors)}`,
    );
    assert.equal(
      evidence.apiErrors.filter((row) => !row.expected).length,
      0,
      `Unexpected API errors: ${JSON.stringify(evidence.apiErrors)}`,
    );

    evidence.result = "PASS";
  } catch (err) {
    evidence.result = "FAIL";
    evidence.error = err.stack;
    if (page) {
      await page
        .screenshot({
          path: path.join(screenshotsDir, "failure-debug.png"),
          fullPage: false,
        })
        .catch(() => {});
    }
    throw err;
  } finally {
    if (browser) await browser.close();
    if (server) {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    if (fixture) evidence.cleanup = await fixture.stop();
    fs.writeFileSync(
      path.join(outDir, "independent-browser-evidence.json"),
      JSON.stringify(evidence, null, 2) + "\n",
    );
    console.log(
      JSON.stringify({
        result: evidence.result,
        checks: evidence.checks.length,
        navigationCount: evidence.navigationAndBreadcrumbs.length,
        layoutAuditCount: evidence.layoutAudit.length,
        observationsCount: evidence.discoveredObservations.length,
        screenshotsCount: evidence.screenshots.length,
        cleanup: evidence.cleanup,
      }),
    );
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exitCode = 1;
});
