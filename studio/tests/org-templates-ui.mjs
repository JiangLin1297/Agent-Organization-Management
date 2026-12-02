import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, expect } from '@playwright/test';

const profile = mkdtempSync(join(tmpdir(), 'aom-org-template-ui-'));
const flags = process.env.AOM_HEADLESS_TEST === '1'
  ? ['--ozone-platform=headless', '--screen-info={0,0 1440x1000}', '--disable-gpu', '--disable-dev-shm-usage', '--no-sandbox'] : [];
let app;
try {
  app = await electron.launch({ args: [...flags, `--user-data-dir=${profile}`, '.', '--aom-ui-test'], cwd: process.cwd(), timeout: 20_000 });
  const page = await app.firstWindow();
  await page.locator('#root .app-shell').waitFor();
  await page.evaluate(() => localStorage.setItem('locale', 'en'));
  await page.reload();
  await page.getByRole('button', { name: 'Create a project', exact: true }).click();
  await page.getByLabel('Organization name').fill('Template UI smoke');
  await page.getByLabel('Project name').fill('Organization templates');
  await page.getByLabel('Use a simulated team').check();
  await page.getByLabel('Start with an empty roster').check();
  await page.getByRole('dialog').getByRole('button', { name: 'Create project', exact: true }).click();

  async function choose(goal, template, chinese = false) {
    const plan = chinese ? '规划项目' : 'Plan project';
    await page.getByRole('textbox', { name: chinese ? '给团队的消息' : 'Message to the team' }).fill(goal);
    await page.getByRole('button', { name: plan, exact: true }).click();
    const dialog = page.getByRole('dialog', { name: plan });
    await expect(dialog.locator('.org-template-options button')).toHaveCount(3);
    const selection = dialog.getByRole('button', { name: template });
    await expect(selection).toBeEnabled();
    await selection.focus();
    await selection.press('Enter');
    const card = page.getByRole('region', { name: chinese ? '项目交付' : 'Project delivery' }).last();
    await expect(card.getByRole('heading', { name: chinese ? '等待审批' : 'Waiting for approval' })).toBeVisible();
    await expect(card.locator('.work-title span')).toHaveText(chinese ? '0 次模型运行' : '0 agent runs');
    return card;
  }

  const simple = await choose('Create a release checklist.', /^Simple /);
  const simpleBudget = simple.getByLabel('Agent-run budget');
  await expect(simple.getByRole('list', { name: 'Organization chart' }).locator('li')).toHaveCount(1);
  await expect(simpleBudget).toHaveValue('1');
  const directHandoff = simple.getByLabel('Deliver files directly and skip the final model summary');
  await expect(directHandoff).toBeChecked();
  await directHandoff.uncheck();
  await expect(simpleBudget).toHaveValue('2');
  await directHandoff.check();
  await simple.getByRole('button', { name: 'Approve team and budget' }).click();
  await expect(simple.getByRole('heading', { name: 'Delivered' })).toBeVisible();
  await expect(simple.locator('.work-title span')).toHaveText('1 / 1 agent runs');

  const standard = await choose('Create a handover checklist.', /^Standard /);
  await standard.getByRole('textbox', { name: 'Project goal', exact: true }).fill('Create a revised production handover checklist.');
  await standard.getByText('Edit team and reporting lines', { exact: true }).click();
  await expect(standard.getByRole('list', { name: 'Organization chart' }).locator('li')).toHaveCount(2);
  const employee = standard.getByLabel('Staff this role').first();
  const reusableId = await employee.locator('option').nth(1).getAttribute('value');
  await employee.selectOption(reusableId);
  await standard.getByRole('button', { name: 'Add project role' }).click();
  const addedRole = standard.getByLabel('Role', { exact: true }).last();
  await expect(addedRole).toBeFocused();
  await addedRole.fill('Handover auditor');
  await standard.getByRole('textbox', { name: 'Responsibilities', exact: true }).last().fill('Verify each owner and acceptance check.');
  await standard.getByText('Edit task assignments', { exact: true }).click();
  await standard.getByLabel('Task brief and facts').fill('Prepare the new handover checklist.');
  await standard.getByLabel('Task owner').selectOption('reviewer');
  await standard.getByRole('combobox', { name: 'Reviewer', exact: true }).selectOption('role-3');
  await expect(standard.getByLabel('Agent-run budget')).toHaveValue('4');
  await standard.getByRole('button', { name: 'Approve team and budget' }).click();
  await expect(standard.getByRole('heading', { name: 'Delivered' })).toBeVisible();
  await expect(standard.locator('.work-title span')).toHaveText('4 / 4 agent runs');
  await expect(standard.getByText('Create a revised production handover checklist.')).toBeVisible();

  await page.evaluate(() => localStorage.setItem('locale', 'zh-CN'));
  await page.reload();
  const complex = await choose('整理上市交付清单。', /^复杂 /, true);
  await expect(complex.getByRole('list', { name: '组织图' }).locator('li')).toHaveCount(5);
  await expect(complex.getByRole('list', { name: '任务依赖' }).locator('li')).toHaveCount(4);
  await expect(complex.getByText('完成核心工作, 完成支持工作', { exact: false })).toBeVisible();
  await expect(complex.getByLabel('模型运行次数上限')).toHaveValue('7');
  await page.reload();
  await expect(complex.getByRole('heading', { name: '等待审批' })).toBeVisible();
  await complex.getByText('编辑任务分工', { exact: true }).click();
  const reviewers = complex.getByRole('combobox', { name: '审核员', exact: true });
  await expect(reviewers.nth(1)).toHaveValue('');
  await reviewers.nth(1).selectOption('reviewer');
  await expect(complex.getByLabel('模型运行次数上限')).toHaveValue('10');
  await reviewers.nth(1).selectOption('');
  await expect(complex.getByLabel('模型运行次数上限')).toHaveValue('7');
  await complex.getByRole('button', { name: '审批团队和预算' }).click();
  await expect(complex.getByRole('heading', { name: '已交付' })).toBeVisible();
  await expect(complex.locator('.work-title span')).toHaveText('7 / 7 次模型运行');
  console.log('Electron organization templates smoke passed in English and Chinese using simulated delivery.');
} finally {
  await app?.close();
  rmSync(profile, { recursive: true, force: true });
}
