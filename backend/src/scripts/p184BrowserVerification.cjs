const assert = require('node:assert/strict');
const User = require('../modules/auth/models/user');
const Job = require('../modules/recruiter/models/Job');
const Application = require('../modules/jobs/models/jobApplication');
const Profile = require('../modules/public-portfolio/models/publicProfile');
const Resume = require('../modules/resume/models/resumeFile');
const resumeStorage = require('../modules/resume/services/resumeStorageService');

async function verifyP184(browser, collector, url, fixture) {
  const checks = [];
  const text = (value) => JSON.stringify(value);
  async function visit(role, width, route, work) {
    const actor = fixture.identities[role];
    const page = await browser.page({
      width,
      init: actor
        ? `localStorage.setItem('token', ${text(actor.token)});
        localStorage.setItem('user', ${text(text(actor.user))});`
        : ''
    });
    collector.reset(page.sessionId);
    try {
      await page.command('Network.setBlockedURLs', {
        urls: [
          'https://fonts.googleapis.com/*',
          'https://fonts.gstatic.com/*',
          'https://cdn.jsdelivr.net/*'
        ]
      });
      await page.navigate(url + route);
      await work(page);
      const snapshot = collector.snapshot(page.sessionId);
      assert.equal(snapshot.pageErrors.length, 0, 'Uncaught browser error');
      return await page.evaluate('Math.max(0, document.documentElement.scrollWidth - innerWidth)');
    } finally {
      await page.close();
    }
  }
  async function check(name, work) {
    try {
      checks.push({ name, ...(await work()), passed: true });
    } catch (error) {
      checks.push({ name, passed: false, error: error.message });
    }
  }
  function click(page, label, scope = 'document') {
    const button = `Array.from(${scope}.querySelectorAll('button')).find(node => node.textContent.trim() === ${text(label)} && !node.disabled)`;
    return page
      .evaluate(
        `(() => { const button = ${button}; if (!button) return false; button.click(); return true; })()`
      )
      .then((clicked) => assert.equal(clicked, true, label));
  }

  for (const [role, route, selector] of [
    ['developer', '/app/dashboard', 'app-dashboard'],
    ['recruiter', '/app/recruiter/dashboard', 'app-recruiter-dashboard .metric-grid'],
    ['admin', '/app/admin/dashboard', 'app-admin-dashboard-page'],
    ['super_admin', '/super-admin/dashboard', 'app-super-admin-dashboard']
  ]) {
    await check(`${role} compiled workspace`, async () => ({
      overflowPx: await visit(role, 1440, route, (page) =>
        page.wait(`!!document.querySelector(${text(selector)})`, route)
      )
    }));
  }

  for (const width of [1440, 390]) {
    await check(`Super Admin navigation at ${width}px`, async () => {
      const overflowPx = await visit('super_admin', width, '/app/dashboard', async (page) => {
        await page.wait(
          `location.pathname === '/super-admin/dashboard' && !!document.querySelector('app-super-admin-dashboard')`,
          'guarded Developer dashboard'
        );
        assert.equal(
          await page.evaluate(`!!document.querySelector('a[href="/app/dashboard"]')`),
          false
        );
        assert.equal(
          await page.evaluate(`!!document.querySelector('a[href="/super-admin/organizations"]')`),
          true
        );
        if (width === 390) {
          await page.evaluate(`document.querySelector('.sa-topbar__menu-btn').click()`);
          await page.wait(
            `document.querySelector('.sa-topbar__menu-btn').getAttribute('aria-expanded') === 'true'`,
            'expanded mobile navigation'
          );
        }
        await page.evaluate(
          `document.querySelector('a[href="/super-admin/organizations"]').click()`
        );
        await page.wait(
          `location.pathname === '/super-admin/organizations' && document.body.innerText.includes('Nexora Systems')`,
          'authorized organization navigation'
        );
        if (width === 390) {
          assert.equal(
            await page.evaluate(
              `document.querySelector('.sa-topbar__menu-btn').getAttribute('aria-expanded')`
            ),
            'false'
          );
        }
      });
      assert.equal(overflowPx, 0);
      return { overflowPx };
    });
  }

  const developer = fixture.identities.developer.user;
  await Profile.updateOne(
    { userId: developer._id },
    {
      workExperiences: [
        { title: 'Legacy Rocket', icon: 'mdi-rocket-launch', description: 'Retrocompatible icon' },
        { title: 'Legacy Server', icon: 'mdi-server', description: 'Retrocompatible icon' }
      ]
    }
  );
  await check('Portfolio Settings displays saved legacy icon identifiers', async () => ({
    overflowPx: await visit('developer', 390, '/app/portfolio', async (page) => {
      await page.wait(
        `document.querySelector('#experience-icon-0')?.value === 'mdi-rocket-launch'`,
        'saved portfolio settings'
      );
      await click(page, 'Experience & credentials');
      assert.equal(
        await page.evaluate(
          `document.querySelector('#experience-icon-0').getBoundingClientRect().width > 0`
        ),
        true
      );
    })
  }));
  for (const width of [1440, 390]) {
    await check(`Public portfolio legacy SVG icons at ${width}px`, async () => {
      const overflowPx = await visit(null, width, '/p/p18g-dev', async (page) => {
        await page.wait(
          `!!document.querySelector('[data-icon-type="rocket"] svg path') && !!document.querySelector('[data-icon-type="server"] svg')`,
          'portfolio legacy SVG markup'
        );
        assert.equal(
          await page.evaluate(
            `Array.from(document.querySelectorAll('[data-icon-type] svg')).every(svg => svg.getBoundingClientRect().width > 0 && getComputedStyle(svg).display !== 'none')`
          ),
          true
        );
      });
      assert.equal(overflowPx, 0);
      return { overflowPx };
    });
  }

  await check(
    'Membership-fallback Recruiter publishes and receives a Developer application',
    async () => {
      const recruiter = fixture.identities.recruiter.user;
      await User.updateOne({ _id: recruiter._id }, { organizationId: null });
      recruiter.organizationId = null;
      const pdf = Buffer.from('%PDF-1.7\nP1.8.4 browser fixture');
      const resume = await Resume.create({
        userId: developer._id,
        fileName: 'browser-fixture.pdf',
        fileUrl: '/p184-disposable-fixture.pdf',
        fileSize: pdf.length
      });
      const previousRead = resumeStorage.read;
      resumeStorage.read = async (reference, owner) => {
        assert.equal(reference, resume.fileUrl);
        assert.equal(String(owner), developer._id);
        return pdf;
      };
      const title = 'P1.8.4 Hiring Flow Engineer';
      let job;
      try {
        await visit('recruiter', 1440, '/app/recruiter/jobs', async (page) => {
          await page.wait(
            `Array.from(document.querySelectorAll('button')).some(node => node.textContent.trim() === '+ New Job' && !node.disabled)`,
            'authorized recruiter job editor'
          );
          await click(page, '+ New Job');
          const fields = {
            title,
            role: 'Engineer',
            stack: 'Full Stack',
            location: 'Remote',
            'required-skills': 'TypeScript'
          };
          await page.evaluate(
            `Object.entries(${text(fields)}).forEach(([id, value]) => { const input = document.querySelector('#job-' + id); input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); })`
          );
          await click(page, 'Create Job');
          await page.wait(
            `Array.from(document.querySelectorAll('app-recruiter-job-card h3')).some(node => node.textContent.trim() === ${text(title)})`,
            'persisted new job'
          );
          job = await Job.findOne({ title, recruiterId: recruiter._id }).lean();
          assert.ok(job);
          await page.navigate(`${url}/app/recruiter/jobs/${job._id}`);
          await page.wait(
            `Array.from(document.querySelectorAll('button')).some(node => node.textContent.trim() === 'Publish for direct applications' && !node.disabled)`,
            'job publishing controls'
          );
          await click(page, 'Publish for direct applications');
          await page.wait(
            `document.body.innerText.includes('Published for direct applications while open.')`,
            'published recruiter job'
          );
        });
        await visit('developer', 1440, '/app/jobs?view=internal', async (page) => {
          await page.wait(
            `Array.from(document.querySelectorAll('.opening-card')).some(node => node.textContent.includes(${text(title)}))`,
            'Developer discovers newly published fallback job'
          );
          const card = `Array.from(document.querySelectorAll('.opening-card')).find(node => node.textContent.includes(${text(title)}))`;
          await click(page, 'Review and apply', card);
          await page.wait(
            `!!document.querySelector('#direct-resume option[value="${resume._id}"]')`,
            'selection of verified PDF'
          );
          await page.evaluate(
            `const select = document.querySelector('#direct-resume'); select.value = '${resume._id}'; select.dispatchEvent(new Event('change', { bubbles: true })); document.querySelector('input[name="consent"]').click();`
          );
          await click(page, 'Submit application');
          await page.wait(
            `document.body.innerText.includes('Direct track recorded') && document.body.innerText.includes('Withdraw application')`,
            'submitted application'
          );
        });
        await visit('recruiter', 1440, `/app/recruiter/jobs/${job._id}`, (page) =>
          page.wait(
            `document.querySelector('app-job-applicants')?.innerText.includes(${text(developer.name)})`,
            'Recruiter inbox contains Developer'
          )
        );
        await visit('developer', 1440, '/app/jobs?view=internal', async (page) => {
          await page.wait(
            `document.body.innerText.includes('Withdraw application')`,
            'withdrawable application'
          );
          await click(page, 'Withdraw application');
          await click(page, 'Confirm withdrawal');
          await page.wait(`document.body.innerText.includes('withdrawn')`, 'withdrawn application');
        });
        const application = await Application.findOne({
          jobId: job._id,
          applicantId: developer._id
        }).lean();
        assert.equal(application.status, 'withdrawn');
        assert.equal((await User.findById(recruiter._id).lean()).organizationId, null);
        return { published: true, inbox: true, status: application.status, affiliation: null };
      } finally {
        resumeStorage.read = previousRead;
      }
    }
  );
  return checks;
}

module.exports = { verifyP184 };
