import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { _electron as electron, expect } from '@playwright/test';

const { AOM_LIVE, AOM_LIVE_DESKTOP_PROFILE: profile, AOM_LIVE_OUTPUT: output, AOM_LIVE_PROJECT: projectName, AOM_LIVE_MEMBER: memberName } = process.env;
if (AOM_LIVE !== '1' || !profile || !output || !projectName || !memberName) {
  console.log('Set AOM_LIVE=1, AOM_LIVE_DESKTOP_PROFILE, AOM_LIVE_OUTPUT, AOM_LIVE_PROJECT and AOM_LIVE_MEMBER. Close the profile before running. This sends two real messages and may incur charges.');
} else {
  await mkdir(output, { recursive: true });
  const app = await electron.launch({ args: ['.', `--user-data-dir=${resolve(profile)}`], cwd: process.cwd() });
  let select, originalValue;
  try {
    const page = await app.firstWindow();
    await page.locator('#root .app-shell').waitFor();
    const snapshot = async conversation => page.evaluate(async conversation => {
      const reply = await window.aom.run({ op: 'snapshot', conversation });
      if (!reply.ok) throw new Error(reply.error);
      return reply.value;
    }, conversation);
    const state = await snapshot();
    const project = state.projects.find(item => (item.name === projectName || item.id === projectName) && !item.archived);
    assert.ok(project && !project.demo, 'Expected an existing live project.');
    const member = state.members.find(item => item.project === project.id && (item.name === memberName || item.id === memberName));
    assert.ok(member, 'Expected an existing project employee.');
    await page.getByRole('complementary').getByRole('button', { name: project.name, exact: true }).click();
    const memberButton = page.getByRole('button', { name: new RegExp(`^(Member actions|成员操作): ${member.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) }).first();
    await memberButton.click({ button: 'right' });
    await page.getByRole('menuitem', { name: /^(Chat with member|与成员对话)$/ }).click();
    const picker = page.locator('.composer .chat-model-picker');
    await picker.getByRole('button').click();
    select = picker.getByRole('combobox');
    originalValue = await select.inputValue();
    const conversation = (await snapshot()).conversations.find(item => item.project === project.id && item.directMember === member.id);
    assert.ok(conversation);
    const before = await snapshot(conversation.id);
    const initialTasks = new Set(before.tasks.map(item => item.id));
    const evidence = [];
    for (const [client, model] of [['deepseek', null], ['codex', 'gpt-5.6-luna']]) {
      await expect.poll(async () => select.locator('option').count(), { timeout: 60000 }).toBeGreaterThan(1);
      const value = await select.locator('option').evaluateAll((options, expected) => options.map(option => option.value).filter(Boolean).find(value => { try { const [c, m] = JSON.parse(value); return c === expected.client && (!expected.model || m === expected.model); } catch { return false; } }), { client, model });
      assert.ok(value, `Requested ${client} model is unavailable.`);
      const [selectedClient, selectedModel] = JSON.parse(value);
      assert.equal(selectedClient, client);
      if (model) assert.equal(selectedModel, model);
      await select.selectOption(value);
      await expect(select).toHaveValue(value);
      const marker = `AOM-MODEL-${client.toUpperCase()}`;
      const input = page.getByRole('textbox', { name: /^(Message to member|给成员的消息)$/ });
      await input.fill(`请仅回复 ${marker}`);
      await input.press('Enter');
      let task;
      await expect.poll(async () => {
        const current = await snapshot(conversation.id);
        task = current.tasks.find(item => !initialTasks.has(item.id) && item.text.includes(marker));
        return task?.status;
      }, { timeout: 180000, intervals: [1000] }).toMatch(/^(done|failed|cancelled)$/);
      assert.equal(task.status, 'done', task.error);
      assert.match(task.result, new RegExp(marker));
      assert.equal(task.chatModel.client, client);
      assert.equal(task.chatModel.model, selectedModel);
      initialTasks.add(task.id);
      evidence.push({ client, model: selectedModel || 'client default', status: task.status, usage: task.usage ?? null });
      await page.screenshot({ path: join(resolve(output), `chat-model-${client}.png`), animations: 'disabled' });
    }
    await writeFile(join(resolve(output), 'chat-model-evidence.json'), JSON.stringify(evidence, null, 2));
    console.log(JSON.stringify(evidence));
  } finally {
    try {
      if (select && originalValue !== undefined) {
        await select.selectOption(originalValue);
        await expect(select).toHaveValue(originalValue);
      }
    } finally { await app.close(); }
  }
}
