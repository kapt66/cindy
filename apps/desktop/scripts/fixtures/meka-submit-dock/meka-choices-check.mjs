import assert from 'node:assert/strict';

/**
 * 原生候选（choices）与 prompt 输入槽的浏览器检查。
 *
 * 组件是真实的 MekaSubmitFlowCard / MekaSubmitChoicesBody；插件载荷由 fixture 伪造，
 * 不覆盖 main 的载荷校验、动作门禁与真实插件 dispatch。用于验证用户人工测试反馈的
 * 第一屏问题：Agent 解读留在正文里、候选不再塞进 footer、输入按需出现在固定槽位。
 */

function mekaFits(bounds, box) {
  return Boolean(box) && box.width > 0 && box.height > 0 &&
    box.x >= bounds.x - 1 && box.y >= bounds.y - 1 &&
    box.x + box.width <= bounds.x + bounds.width + 1 &&
    box.y + box.height <= bounds.y + bounds.height + 1;
}

async function mekaViewport(page) {
  return page.evaluate(() => ({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }));
}

function mekaExpectedUserHeight(viewport) {
  return viewport.height < 400 ? viewport.height - 96 : Math.min(0.48 * viewport.height, 440);
}

async function mekaUsable(locator, viewport, name) {
  const box = await locator.boundingBox();
  assert.ok(mekaFits(viewport, box), `${name} must stay inside the viewport: ${JSON.stringify(box)}`);
  return box;
}

async function mekaChoicesLayout(page) {
  return page.evaluate(() => {
    const element = document.querySelector('[data-meka-flow-state="user"]');
    const body = element?.querySelector('[data-meka-flow-body]');
    const footer = element?.querySelector('[data-meka-flow-footer]');
    const input = element?.querySelector('[data-meka-flow-footer-input]');
    const actionRow = element?.querySelector('[data-meka-flow-footer-actions]');
    const rect = node => {
      if (!node) return null;
      const box = node.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    };
    return {
      card: rect(element),
      body: rect(body),
      footer: rect(footer),
      input: rect(input),
      bodyScrollHeight: body?.scrollHeight ?? 0,
      bodyClientHeight: body?.clientHeight ?? 0,
      rowCount: element?.querySelectorAll('[data-meka-choice-row]').length ?? 0,
      checkboxCount: element?.querySelectorAll('input[type="checkbox"], [role="checkbox"]').length ?? 0,
      hasIframe: Boolean(body?.querySelector('iframe')),
      text: element?.textContent ?? '',
      buttons: [...(actionRow?.querySelectorAll('button') ?? [])].map(button => ({
        text: button.textContent, disabled: button.disabled,
      })),
    };
  });
}

async function mekaWaitFlowCard(page) {
  await page.locator('[data-meka-flow-state="user"]').first().waitFor({ timeout: 5000 });
}

async function mekaExpectAction(page, actionId, prompt) {
  await page.waitForFunction(
    expected => document.documentElement.dataset.mekaFixtureAction === JSON.stringify(expected),
    prompt === undefined ? ['meka-flow-fixture', actionId] : ['meka-flow-fixture', actionId, prompt],
    { timeout: 5000 },
  );
}

function mekaFixtureActionCount(page) {
  return page.evaluate(() => Number(document.documentElement.dataset.mekaFixtureActionCount ?? 0));
}

async function mekaCheckCommon(page, ui, viewport) {
  await mekaWaitFlowCard(page);
  const layout = await mekaChoicesLayout(page);
  assert.ok(layout.card.height <= mekaExpectedUserHeight(viewport) + 1.5 && layout.card.height >= 160,
    `choices card height ${layout.card.height} must fit within the content-adaptive user height`);
  assert.ok(mekaFits(viewport, layout.card), 'choices card must stay inside the viewport');
  return layout;
}

async function mekaCheckTicketChoices(page, ui) {
  const viewport = await mekaViewport(page);
  const layout = await mekaCheckCommon(page, ui, viewport);
  assert.equal(layout.hasIframe, false, 'choices must be native host rows, not an HTML iframe');
  assert.equal(layout.rowCount, 3, 'all ticket candidates must render in the body');
  assert.ok(layout.text.includes('Agent 解读：'), 'the Agent analysis must render above the candidate list in the body');
  if (viewport.height <= 480) {
    assert.ok(layout.bodyScrollHeight > layout.bodyClientHeight,
      'long note plus candidates must scroll inside the single body region at compact heights');
  }
  assert.deepEqual(layout.buttons.map(button => button.text), ['暂不提交', '确定']);

  // 正文滚动不能推动卡头/卡脚。
  const card = page.locator('[data-meka-flow-state="user"]').first();
  const footerBox = await mekaUsable(card.locator('[data-meka-flow-footer]'), viewport, 'footer');
  await card.locator('[data-meka-flow-body]').evaluate(body => { body.scrollTop = body.scrollHeight; });
  assert.deepEqual(await card.locator('[data-meka-flow-footer]').boundingBox(), footerBox,
    'scrolling the candidates must not move the footer');
  await card.locator('[data-meka-flow-body]').evaluate(body => { body.scrollTop = 0; });

  // single 也先选中、再点 footer 固定位的「确定」；点行不派发。
  const confirm = card.getByRole('button', { name: '确定', exact: true });
  assert.equal(await confirm.isDisabled(), true, 'confirm must be disabled before a ticket row is selected');
  const ticketRow = page.getByRole('button', { name: /MEKA-1421 登录页偶发白屏/ });
  await mekaUsable(ticketRow, viewport, 'ticket row');
  await ticketRow.click();
  assert.equal(await mekaFixtureActionCount(page), 0, 'selecting a single choice must not dispatch');
  assert.equal(await ticketRow.getAttribute('aria-pressed'), 'true', 'the selected ticket row must be highlighted');
  await page.waitForFunction(() => {
    const footer = document.querySelector('[data-meka-flow-footer-actions]');
    const button = [...(footer?.querySelectorAll('button') ?? [])].find(item => item.textContent === '确定');
    return Boolean(button && !button.disabled);
  }, null, { timeout: 3000 });
  await ui.capture('ticket-choices');
  await confirm.click();
  await mekaExpectAction(page, 'm1a2b3c4d:tk1421:r7');
}

async function mekaCheckReviewerChoices(page, ui) {
  const viewport = await mekaViewport(page);
  const countLabel = count => ui.t('mekaSubmitFlow.selectedCount', { count });
  const countOne = await countLabel(1);
  const countZero = await countLabel(0);
  await mekaWaitFlowCard(page);
  try {
    await page.waitForFunction(
      label => document.querySelector('[data-meka-flow-state="user"]')?.textContent?.includes(label),
      countOne, { timeout: 3000 },
    );
  } catch {
    const text = await page.evaluate(() => document.querySelector('[data-meka-flow-state="user"]')?.textContent);
    throw new Error(`Selected count "${countOne}" not rendered; card text: ${text}`);
  }
  const layout = await mekaCheckCommon(page, ui, viewport);
  assert.equal(layout.checkboxCount, 3, 'multi candidates must be native checkboxes');
  assert.ok(layout.text.includes('Agent 解读：'), 'the Agent analysis must render above the reviewer list');
  assert.deepEqual(layout.buttons.map(button => button.text), ['暂不提交', '确定']);
  assert.ok(layout.text.includes(countOne), 'footer must show the initial selected count');
  assert.equal(layout.buttons[1].disabled, false, 'confirm must be enabled with one reviewer selected');
  assert.equal(await mekaFixtureActionCount(page), 0, 'toggling candidates must not dispatch anything');

  const card = page.locator('[data-meka-flow-state="user"]').first();
  const confirm = card.getByRole('button', { name: '确定', exact: true });
  await card.getByRole('checkbox', { name: 'Alice Chen' }).click();
  await page.waitForFunction(
    label => document.querySelector('[data-meka-flow-footer]')?.textContent?.includes(label),
    countZero, { timeout: 3000 },
  );
  assert.equal(await confirm.isDisabled(), true, 'confirm must be disabled with an empty selection');
  await card.getByRole('checkbox', { name: 'Bob Li' }).click();
  await page.waitForFunction(
    label => document.querySelector('[data-meka-flow-footer]')?.textContent?.includes(label),
    countOne, { timeout: 3000 },
  );
  assert.equal(await mekaFixtureActionCount(page), 0, 'multi toggles must not dispatch before confirmation');
  await ui.capture('reviewers-choices');
  await confirm.click();
  await mekaExpectAction(page, 'm1a2b3c4d:confirm-reviewers:r7', JSON.stringify({ selected: ['bob'] }));
  assert.equal(await page.evaluate(() => document.documentElement.dataset.mekaFixtureActionCount), '1',
    'confirmation must dispatch exactly once');
}

async function mekaCheckPromptInput(page, ui, editor) {
  const viewport = await mekaViewport(page);
  const layout = await mekaCheckCommon(page, ui, viewport);
  assert.equal(layout.input, null, 'the footer input slot only appears after a prompt action is clicked');
  assert.deepEqual(layout.buttons.map(button => button.text), ['暂不提交', '补充说明']);
  const card = page.locator('[data-meka-flow-state="user"]').first();
  const promptAction = card.getByRole('button', { name: '补充说明', exact: true });
  await promptAction.click();
  const slot = card.locator('[data-meka-flow-footer-input]');
  await slot.waitFor({ timeout: 3000 });
  assert.equal(await mekaFixtureActionCount(page), 0, 'opening the input slot must not dispatch');
  const footerButtons = await card.locator('[data-meka-flow-footer-actions] button').evaluateAll(nodes =>
    nodes.map(node => ({ text: node.textContent, disabled: node.disabled })));
  assert.deepEqual(footerButtons, [
    { text: '暂不提交', disabled: true },
    { text: '补充说明', disabled: true },
  ], 'the action row stays visible but other actions are disabled while the input slot is open');
  const input = slot.locator('input');
  assert.equal(await input.getAttribute('placeholder'), '输入补充说明');
  await input.fill('不要发出');
  await ui.capture('prompt-input-open');
  await slot.getByRole('button', { name: await ui.t('chat.mivoAction.promptCancel'), exact: true }).click();
  assert.equal(await mekaFixtureActionCount(page), 0, 'cancelling the input slot must not dispatch');
  assert.equal(await card.locator('[data-meka-flow-footer-input]').count(), 0, 'cancelling must close the input slot');

  await promptAction.click();
  await card.locator('[data-meka-flow-footer-input] input').fill('请优先验证登录态');
  await card.locator('[data-meka-flow-footer-input] input').press('Enter');
  await mekaExpectAction(page, 'm1a2b3c4d:note:r7', '请优先验证登录态');
  assert.equal(await card.locator('[data-meka-flow-footer-input]').count(), 0, 'submitting must close the input slot');
  await ui.capture('prompt-input');
  assert.equal(await editor.textContent(), 'Draft kept');
}

export async function checkMekaChoicesCard(page, ui, editor) {
  if (ui.case === 'ticket-choices') return mekaCheckTicketChoices(page, ui);
  if (ui.case === 'reviewers-choices') return mekaCheckReviewerChoices(page, ui);
  if (ui.case === 'prompt-input') return mekaCheckPromptInput(page, ui, editor);
  throw new Error(`Unknown choices case: ${ui.case}`);
}
