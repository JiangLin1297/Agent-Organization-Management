import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { _electron as electron, expect } from '@playwright/test';

const profile = mkdtempSync(join(tmpdir(), 'aom-desktop-'));
const output = process.env.AOM_SCREENSHOTS;
const installed = process.env.AOM_INSTALLED_EXE;
const clientFlags = process.env.AOM_HEADLESS_TEST === '1'
  ? ['--ozone-platform=headless', '--screen-info={0,0 1440x1000}', '--disable-gpu', '--disable-dev-shm-usage', '--no-sandbox'] : [];

async function launch() {
  const app = await electron.launch({
    executablePath: installed,
    args: [...clientFlags, `--user-data-dir=${profile}`, ...(installed ? [] : ['.', '--aom-ui-test'])],
    cwd: process.cwd(),
    timeout: 20_000,
  });
  return { app, page: await app.firstWindow() };
}

let { app, page } = await launch();
try {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await expect(page.getByRole('heading', { name: 'Build your AI team' })).toBeVisible();
  await page.getByRole('button', { name: 'Create a project', exact: true }).click();
  await page.getByLabel('Organization name').fill('Northline Lab');
  await page.getByLabel('Project name').fill('Project Atlas');
  await page.getByLabel('Use a simulated team').check();
  await page.getByRole('dialog').getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'What should the team work on?' })).toBeVisible();
  await page.getByRole('button', { name: 'Organization', exact: true }).click();
  await page.getByRole('button', { name: 'Edit', exact: true }).last().click();
  await page.getByLabel('Role', { exact: true }).fill('Project researcher');
  await page.getByLabel('Responsibilities').fill('Prepare short checklists and report findings.');
  await page.getByRole('button', { name: 'Save member' }).click();
  await expect(page.getByText('Project researcher · Simulation')).toBeVisible();
  await page.getByRole('button', { name: 'New conversation', exact: true }).first().click();
  const breadcrumb = page.getByRole('heading', { name: 'What should the team work on?' });
  await expect(breadcrumb).toBeVisible();

  const file = join(profile, 'brief.md');
  const exported = join(profile, 'export.md');
  writeFileSync(file, '# Sample brief\nUse a disposable test project.');
  await app.evaluate(({ dialog }, paths) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [paths.file] });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: paths.exported });
  }, { file, exported });
  await page.getByRole('button', { name: 'Attach a text file' }).click();
  await expect(page.getByText('brief.md', { exact: true })).toBeVisible();
  await page.getByRole('textbox', { name: 'Message to the team' }).fill('Mira, ask Rowan to draft a short project kickoff checklist. Summarize the result here.');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.getByRole('heading', { name: 'Team handoff complete' })).toBeVisible();
  await expect(page.getByText('assigned work to')).toBeVisible();
  await expect(page.getByRole('button', { name: 'task-result.md' })).toBeVisible();
  await page.getByRole('button', { name: 'task-result.md' }).click();
  await expect.poll(() => {
    try { return readFileSync(exported, 'utf8').includes('simulated result'); } catch { return false; }
  }).toBe(true);
  if (output) {
    mkdirSync(output, { recursive: true });
    await page.locator('.transcript').evaluate(element => { element.scrollTop = 0; });
    await page.screenshot({ path: resolve(output, 'aom-studio-light.png'), animations: 'disabled' });
  }

  await page.getByRole('button', { name: 'Toggle appearance' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  if (output) await page.screenshot({ path: resolve(output, 'aom-studio-dark.png'), animations: 'disabled' });
  assert.deepEqual(errors, []);
  await app.close();

  ({ app, page } = await launch());
  await expect(page.getByRole('heading', { name: 'Team handoff complete' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Organization', exact: true }).click();
  const chief = page.getByLabel('Chief assistant');
  await chief.selectOption({ label: 'Rowan' });
  const selectedChief = await chief.inputValue();
  await expect(chief).toHaveValue(selectedChief);
  await page.getByRole('button', { name: 'New conversation', exact: true }).first().click();
  await page.getByRole('textbox', { name: 'Message to the team' }).fill('Draft work for the pilot');
  await page.getByRole('button', { name: 'Draft team briefs' }).click();
  const review = page.getByRole('form', { name: 'Review team briefing' });
  await expect(review).toBeVisible();
  await expect(review.getByText('Mira', { exact: true })).toBeVisible();
  await expect(page.getByText('Team briefing complete')).toHaveCount(0);
  await review.getByLabel('Role prompt', { exact: true }).fill('Own release verification.');
  await review.getByLabel('Task brief', { exact: true }).fill('Produce edited acceptance checklist.');
  await review.getByLabel('Save approved role prompts to the roster').check();
  if (output) await page.screenshot({ path: resolve(output, 'chief-review.png'), animations: 'disabled' });
  await review.getByRole('button', { name: 'Confirm and dispatch' }).click();
  await expect(page.getByRole('heading', { name: 'Team briefing complete' })).toBeVisible();
  await expect(page.locator('.event-row').getByText('Produce edited acceptance checklist.', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const deepseek = page.getByRole('region', { name: 'DeepSeek', exact: true });
  if (output) await page.screenshot({ path: resolve(output, 'provider-settings.png'), animations: 'disabled' });
  await deepseek.getByLabel('DeepSeek API key').fill('fixture-desktop-key');
  await deepseek.getByRole('button', { name: 'Save connection' }).click();
  await expect(deepseek.getByRole('status')).toContainText('settings');
  await expect(deepseek.getByLabel('DeepSeek API key')).toHaveValue('');
  await deepseek.getByRole('button', { name: 'Forget saved connection' }).click();
  await expect(deepseek.getByRole('status')).toHaveText('Local credential removed.');
  await page.getByRole('button', { name: 'New conversation', exact: true }).first().click();
  await page.getByRole('button', { name: 'Stop all team execution' }).click();
  await expect(page.getByRole('button', { name: 'Resume team' })).toBeVisible();
  await page.getByRole('button', { name: 'Resume team' }).click();
  if (await page.getByRole('button', { name: 'Show sidebar' }).isVisible()) {
    await page.getByRole('button', { name: 'Show sidebar' }).click();
  }
  await page.getByRole('button', { name: 'Hide sidebar' }).click();
  if (await page.getByRole('button', { name: 'Show team panel' }).isVisible()) {
    await page.getByRole('button', { name: 'Show team panel' }).click();
  }
  await page.getByRole('button', { name: 'Close team panel' }).click();
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(520, 760); });
  await expect.poll(() => page.evaluate(() => innerWidth)).toBeLessThan(740);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await page.getByRole('button', { name: '@ Team lead' }).click();
  await page.getByRole('group', { name: 'Choose recipient' }).getByRole('button', { name: /Rowan/ }).click();
  await page.getByLabel('Private turn').check();
  await page.getByRole('textbox', { name: 'Message to the team' }).fill('Private note for Rowan');
  await page.getByRole('textbox', { name: 'Message to the team' }).press('Enter');
  await expect(page.getByText('Received your message in the simulated workspace.')).toBeVisible();
  if (output) await page.screenshot({ path: resolve(output, 'aom-studio-narrow.png'), animations: 'disabled' });
  await page.getByRole('textbox', { name: 'Message to the team' }).fill('Copy example\n\n```js\nconst aom = 42;\n```');
  await page.getByRole('textbox', { name: 'Message to the team' }).press('Enter');
  await expect(page.locator('.your-message pre')).toHaveText('const aom = 42;\n');
  await page.locator('.your-message').filter({ has: page.locator('pre') }).getByRole('button', { name: 'Copy text' }).click();
  await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('const aom = 42;');
  await app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0].setSize(1400, 940); });
  await page.getByRole('button', { name: 'Show sidebar' }).click();
  await page.getByRole('button', { name: 'Create project', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'Create project', exact: true });
  await create.getByLabel('Project name').fill('Release verification');
  await create.getByLabel('Use a simulated team').check();
  await create.getByLabel('Start with an empty roster').check();
  await create.getByRole('button', { name: 'Create project', exact: true }).click();
  await expect(page.getByText('Describe the outcome you want.', { exact: false })).toBeVisible();
  await page.getByRole('textbox', { name: 'Message to the team' }).fill('Deliver a short pilot acceptance checklist and handover notes.');
  await page.getByRole('button', { name: 'Plan project', exact: true }).click();
  const planner = page.getByRole('dialog', { name: 'Plan project' });
  await expect(planner.getByLabel('Planning model')).toBeVisible();
  await planner.getByRole('button', { name: 'Draft organization' }).click();
  const project = page.getByRole('region', { name: 'Project delivery' });
  await expect(project.getByRole('heading', { name: 'Waiting for approval' })).toBeVisible();
  await expect(project.getByRole('list', { name: 'Organization chart' })).toBeVisible();
  await expect(project.getByText('1 agent run', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'deliverable-1.md' })).toHaveCount(0);
  await expect(project.getByLabel('Agent-run budget')).toHaveValue('7');
  if (output) {
    await project.scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(output, 'project-plan.png'), animations: 'disabled' });
  }
  await project.getByRole('button', { name: 'Approve team and budget' }).click();
  await expect(page.getByRole('heading', { name: 'Project delivery complete' })).toBeVisible();
  await expect(project.getByRole('heading', { name: 'Delivered' })).toBeVisible();
  await expect(project.getByText('7 / 7 agent runs')).toBeVisible();
  await expect(page.getByRole('button', { name: 'deliverable-1.md' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'deliverable-2.md' })).toBeVisible();
  await project.getByText('Organization and task history', { exact: true }).click();
  await project.getByText('Independent review · done', { exact: true }).first().click();
  await expect(project.getByText('Changes requested · Add an explicit verification method to each criterion.')).toBeVisible();
  if (output) await page.screenshot({ path: resolve(output, 'project-delivery.png'), animations: 'disabled' });
  await page.getByRole('button', { name: 'Organization', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Reporting structure' })).toBeVisible();

  await app.close();
  ({ app, page } = await launch());
  await expect(page.getByRole('heading', { name: 'Project delivery complete' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'deliverable-2.md' })).toBeVisible();
  console.log('Electron UI passed: setup, roster edit, attachment and artifact, simulated dispatch and return, dark mode, persistence, stop/resume, narrow layout, private keyboard send, code copy, saved connection, chief assistant briefing, and project planning, budget approval, bounded rework and delivery after restart.');
} finally {
  await app.close();
  rmSync(profile, { recursive: true, force: true });
}
