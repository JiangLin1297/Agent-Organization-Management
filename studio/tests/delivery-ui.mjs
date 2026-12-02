import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect } from '@playwright/test';

const profile = mkdtempSync(join(tmpdir(), 'aom-delivery-ui-'));
const flags = process.env.AOM_HEADLESS_TEST === '1'
  ? ['--ozone-platform=headless', '--screen-info={0,0 1440x1000}', '--disable-gpu', '--disable-dev-shm-usage', '--no-sandbox'] : [];
async function launch() {
  const app = await electron.launch({ args: [...flags, `--user-data-dir=${profile}`, '.', '--aom-ui-test'], cwd: process.cwd(), timeout: 20_000 });
  return { app, page: await app.firstWindow() };
}
let { app, page } = await launch();
try {
  await page.locator('#root .app-shell').waitFor();
  await page.evaluate(() => localStorage.setItem('locale', 'en'));
  await page.reload();
  await page.getByRole('button', { name: 'Create a project', exact: true }).click();
  await page.getByLabel('Organization name').fill('Disposable test');
  await page.getByLabel('Project name').fill('Delivery assessment smoke');
  await page.getByLabel('Use a simulated team').check();
  await page.getByLabel('Start with an empty roster').check();
  await page.getByRole('dialog').getByRole('button', { name: 'Create project', exact: true }).click();
  await page.getByRole('textbox', { name: 'Message to the team' }).fill('Deliver a test checklist.');
  await page.getByRole('button', { name: 'Plan project', exact: true }).click();
  await page.getByRole('dialog', { name: 'Plan project' }).getByRole('button', { name: 'Draft organization' }).click();
  let card = page.getByRole('region', { name: 'Project delivery' });
  await expect(card.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
  await expect(card.getByText('Planning used 1 · Execution 2 · Independent review 1 · Delivery 1 · Revision allowance 2')).toBeVisible();
  await card.getByLabel('Deliver files directly and skip the final model summary').check();
  await expect(card.getByText('Planning used 1 · Execution 2 · Independent review 1 · Delivery 0 · Revision allowance 2')).toBeVisible();
  await card.getByLabel('Deliver files directly and skip the final model summary').uncheck();
  await app.evaluate((_electron, entry) => {
    const require = process.getBuiltinModule('module').createRequire(entry);
    const { Runtime } = require('./runtime.js');
    const { mockAdapter } = require('./mock.js');
    const queueGate = Promise.withResolvers();
    const executionGate = Promise.withResolvers();
    Object.assign(globalThis, { releaseQueue: queueGate.resolve, releaseExecution: executionGate.resolve });
    const execute = Runtime.prototype.execute;
    Runtime.prototype.execute = async function (task) {
      if (task.flow?.stage === 'execute') {
        await queueGate.promise;
        Runtime.prototype.execute = execute;
      }
      return execute.call(this, task);
    };
    const run = mockAdapter.run;
    mockAdapter.run = async function (request) {
      if (request.task.flow?.stage === 'execute') {
        await executionGate.promise;
        mockAdapter.run = run;
      }
      return run.call(this, request);
    };
  }, join(process.cwd(), 'dist/main/index.js'));
  await card.getByRole('button', { name: 'Approve team and budget' }).click();
  const live = card.locator('.work-live-stage');
  await expect(live).toContainText('Execution · queued');
  await expect(live).toContainText('Draft the acceptance checklist');
  await expect(live).toContainText('Writer');
  await expect(card.locator('.work-details')).not.toHaveAttribute('open');
  await app.evaluate(() => globalThis.releaseQueue());
  await expect(live).toContainText('Execution · running');
  await app.evaluate(() => globalThis.releaseExecution());
  await expect(card.getByRole('heading', { name: 'Delivered' })).toBeVisible();
  const count = await card.locator('.work-title span').innerText();
  await expect(card.getByText('No delivery decision recorded yet.')).toBeVisible();
  await card.getByText('Feedback and assessment history', { exact: true }).click();
  await card.getByLabel('Feedback (optional)').fill('Please clarify the final item.');
  await card.getByRole('button', { name: 'Request changes' }).click();
  await expect(card.getByRole('status')).toContainText('Changes requested');
  await expect(card.getByRole('status')).toContainText('Please clarify the final item.');
  await expect(card.locator('.work-title span')).toHaveText(count);
  await app.close();
  ({ app, page } = await launch());
  card = page.getByRole('region', { name: 'Project delivery' });
  await expect(card.getByRole('status')).toContainText('Please clarify the final item.');
  await expect(card.getByText('Feedback and assessment history · 1')).toBeVisible();
  await card.getByRole('button', { name: 'Accept delivery' }).click();
  await expect(card.getByRole('status')).toContainText('Accepted');
  await expect(card.getByText('Feedback and assessment history · 2')).toBeVisible();
  await expect(card.locator('.work-title span')).toHaveText(count);
  await card.getByText('Feedback and assessment history · 2').click();
  await expect(card.getByText('Please clarify the final item.', { exact: false })).toBeVisible();
  assert.equal(await card.getByRole('heading', { name: 'Delivered' }).count(), 1);
  await card.getByRole('button', { name: 'Repeat this workflow' }).click();
  const proposal = page.getByRole('region', { name: 'Project delivery' }).last();
  await expect(proposal.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
  await expect(proposal.locator('.work-title span')).toHaveText('0 agent runs');
  await proposal.getByLabel('Project goal').fill('Period two synthetic goal, owner Qinghe, 09:30.');
  await proposal.getByText('Edit task assignments').click();
  await proposal.getByLabel('Task brief and facts').first().fill('Use owner Qinghe and time 09:30.');
  await proposal.locator('label:visible').filter({ hasText: 'Acceptance criteria' }).first().locator('textarea').fill('Both fixture values appear.');
  await proposal.getByText('Edit team and reporting lines').click();
  const staffing = proposal.getByLabel('Staff this role');
  for (let index = 0; index < await staffing.count(); index++) assert.notEqual(await staffing.nth(index).inputValue(), '');
  await proposal.getByRole('button', { name: 'Approve team and budget' }).click();
  await expect(proposal.getByRole('heading', { name: 'Delivered' })).toBeVisible();
  await expect(proposal.getByText('Period two synthetic goal, owner Qinghe, 09:30.')).toBeVisible();
  console.log('Electron delivery and repeat smoke passed: budget breakdown, queued/running stage and employee, simulated delivery, feedback, restart persistence, zero-run proposal, edited facts, reused team and repeat delivery.');
} finally {
  await app.close();
  rmSync(profile, { recursive: true, force: true });
}
