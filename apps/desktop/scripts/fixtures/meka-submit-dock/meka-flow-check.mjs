import assert from 'node:assert/strict';

/**
 * 新版 Meka 提交流程卡的浏览器检查。
 *
 * 全部断言都打在宿主真实组件上（MekaSubmitComposerCard / MekaSubmitFlowCard /
 * MekaSubmitScopeBody 与真实净化 HTML iframe）；插件载荷由 fixture 构造，
 * 不覆盖 main 的载荷校验、动作门禁与持久化。
 */

function mekaFlowCard(page, state) {
  return page.locator(`[data-meka-flow-state="${state}"]`).first();
}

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
  return viewport.height < 400
    ? viewport.height - 96
    : Math.min(0.48 * viewport.height, 440);
}

function mekaExpectedReceiptHeight(viewport) {
  return Math.min(420, Math.max(200, 0.45 * viewport.height));
}

async function mekaUsable(locator, viewport, name) {
  const box = await locator.boundingBox();
  assert.ok(mekaFits(viewport, box), `${name} must stay inside the viewport: ${JSON.stringify(box)}`);
  return box;
}

async function mekaCardLayout(page, card) {
  return card.evaluate(element => {
    const header = element.querySelector('header') ?? element.firstElementChild;
    const body = element.querySelector('[data-meka-flow-body]');
    const footer = element.querySelector('[data-meka-flow-footer]');
    const frame = body?.querySelector('iframe');
    const outer = element.getBoundingClientRect();
    const rect = node => {
      if (!node) return null;
      const box = node.getBoundingClientRect();
      return { x: box.x, y: box.y, width: box.width, height: box.height };
    };
    return {
      card: rect(element),
      header: rect(header),
      body: rect(body),
      footer: rect(footer),
      frame: rect(frame),
      bodyScrollHeight: body?.scrollHeight ?? 0,
      bodyClientHeight: body?.clientHeight ?? 0,
      bodyScrollTop: body?.scrollTop ?? 0,
      frameScrollHeight: frame?.contentDocument?.body?.scrollHeight ?? 0,
      text: element.textContent,
      buttons: [...element.querySelectorAll('button, a, input, select, textarea, [tabindex]')]
        .filter(node => !footer || footer.contains(node))
        .map(node => node.textContent),
      focusable: [...element.querySelectorAll('button, a, input, select, textarea, [tabindex]')]
        .filter(node => node.tabIndex >= 0).length,
      frameActionDisplay: (() => {
        const action = frame?.contentDocument?.querySelector('[data-ghost-action]');
        return action ? getComputedStyle(action).display : null;
      })(),
      hasFooter: Boolean(footer),
      hasBody: Boolean(body),
      busy: Boolean(element.querySelector('[data-meka-flow-busy]')),
    };
  });
}

async function mekaWaitForFlowCard(page, state) {
  await page.locator(`[data-meka-flow-state="${state}"]`).first().waitFor({ timeout: 5000 });
}

async function mekaExpectAction(page, actionId, prompt) {
  await page.waitForFunction(
    expected => document.documentElement.dataset.mekaFixtureAction === JSON.stringify(expected),
    prompt === undefined ? ['meka-flow-fixture', actionId] : ['meka-flow-fixture', actionId, prompt],
    { timeout: 5000 },
  );
}

async function mekaCheckScrollKeepsChrome(page, card) {
  await page.waitForFunction(() => {
    const body = document.querySelector('[data-meka-flow-body]');
    const doc = body?.querySelector('iframe')?.contentDocument;
    return Boolean(doc?.body && doc.body.childElementCount > 0);
  }, null, { timeout: 5000 });
  const before = await mekaCardLayout(page, card);
  assert.ok(before.bodyScrollHeight > before.bodyClientHeight + 1,
    `flow body must scroll for long content: ${JSON.stringify(before)}`);
  assert.ok(before.frameScrollHeight > before.bodyClientHeight + 1,
    `HTML body must be taller than the visible body: ${JSON.stringify(before)}`);
  await card.locator('[data-meka-flow-body]').evaluate(body => {
    body.scrollTop = body.scrollHeight;
  });
  const after = await mekaCardLayout(page, card);
  assert.ok(after.bodyScrollTop > 0, 'the flow body itself must be the scrolling region');
  assert.equal(after.header.y, before.header.y, 'scrolling the body must not move the header');
  assert.deepEqual(after.footer, before.footer, 'scrolling the body must not move the footer');
  await card.locator('[data-meka-flow-body]').evaluate(body => { body.scrollTop = 0; });
  return before;
}

async function mekaCheckUserHtml(page, ui, editor) {
  const viewport = await mekaViewport(page);
  await mekaWaitForFlowCard(page, 'user');
  const card = mekaFlowCard(page, 'user');
  const layout = await mekaCardLayout(page, card);
  const expectedHeight = mekaExpectedUserHeight(viewport);
  assert.ok(layout.card.height <= expectedHeight + 1.5 && layout.card.height >= 160,
    `user card height ${layout.card.height} must fit within ${expectedHeight} at ${viewport.width}x${viewport.height}`);
  assert.ok(mekaFits(viewport, layout.card), `user card must stay inside the viewport: ${JSON.stringify(layout.card)}`);
  assert.ok(layout.card.width > viewport.width * 0.6, 'the flow card is the composer-width card, not a narrow chip');
  assert.ok(layout.text.includes(await ui.t('mekaSubmitFlow.step', { index: 2, total: 4 })),
    'header must show the host step text');
  assert.ok(layout.text.includes('选择提交文件'), 'header must show the plugin stage title');
  assert.ok(layout.text.includes('等待你选择'), 'header must show the plugin status text');
  assert.ok(layout.busy, 'busy status must render the host busy indicator');
  assert.deepEqual(layout.buttons,
    ['暂不提交', '保存选择', '复制链接', '请 Agent 给建议', '上一步', '确定'],
    'footer must use the fixed role order: cancel left, then secondary → advice → back → primary');
  const body = await mekaCheckScrollKeepsChrome(page, card);
  assert.equal(body.frameActionDisplay, 'none', 'plugin-drawn action buttons inside the HTML body must be hidden');
  await ui.capture('flow-user-html');

  assert.equal(await editor.textContent(), 'Draft kept');
}

async function mekaCheckUserScope(page, ui, editor) {
  const viewport = await mekaViewport(page);
  await mekaWaitForFlowCard(page, 'user');
  const card = mekaFlowCard(page, 'user');
  const search = card.locator('input[type="search"]');
  await search.waitFor({ timeout: 5000 });
  const layout = await mekaCardLayout(page, card);
  assert.ok(layout.card.height <= mekaExpectedUserHeight(viewport) + 1.5 && layout.card.height >= 160,
    `scope flow card height ${layout.card.height} must fit within ${mekaExpectedUserHeight(viewport)} at ${viewport.width}x${viewport.height}`);
  assert.ok(mekaFits(viewport, layout.card), `scope flow card must stay inside the viewport: ${JSON.stringify(layout.card)}`);
  assert.equal(await page.getByRole('heading', { name: await ui.t('mekaSubmitScope.title'), exact: true }).count(), 0,
    'the new card must not reuse the legacy chooser card header');
  assert.equal(await page.getByRole('button', { name: await ui.t('mekaSubmitScope.useCard'), exact: true }).count(), 0,
    'the legacy fourth row must not appear in the flow card');
  assert.equal(await card.locator('[data-meka-flow-footer-actions] button').count(), 4,
    'footer must render the four declared scope actions directly');
  // 固定位顺序与相对路径展示：取消最左；扁平列表显示仓内路径 + 完整路径 title。
  const footerButtons = await card.locator('[data-meka-flow-footer-actions] button').evaluateAll(nodes =>
    nodes.map(node => node.textContent));
  assert.deepEqual(footerButtons, ['暂不提交', '跳过此仓库', '上一步', '确定'],
    'scope footer must keep the fixed role order');
  assert.ok(layout.text.includes('Source/Preview.uasset'), 'flat scope rows must show the workspace-relative path');
  assert.equal(await card.getByTitle(await ui.t('mekaSubmitScope.repoPath', { path: 'Source/Preview.uasset' })).count(), 1,
    'scope row title must carry the full repository path');
  // 建议文件默认勾选 → 继续可用；手动取消后按本地选择禁用，再选一个后恢复。
  const continueButton = card.getByRole('button', { name: '确定', exact: true });
  const readme = card.getByRole('checkbox', { name: 'README.md', exact: true });
  assert.equal(await readme.isChecked(), true, 'suggested files must start selected');
  assert.equal(await continueButton.isDisabled(), false, 'continue must be enabled by the default suggested selection');
  await readme.press('Space');
  await page.waitForFunction(() => {
    const footer = document.querySelector('[data-meka-flow-footer-actions]');
    const button = [...(footer?.querySelectorAll('button') ?? [])].find(item => item.textContent === '确定');
    return Boolean(button && button.disabled);
  }, null, { timeout: 3000 });
  const preview = card.getByRole('checkbox', { name: 'Source/Preview.uasset', exact: true });
  await preview.press('Space');
  await page.waitForFunction(() => {
    const footer = document.querySelector('[data-meka-flow-footer-actions]');
    const button = [...(footer?.querySelectorAll('button') ?? [])].find(item => item.textContent === '确定');
    return Boolean(button && !button.disabled);
  }, null, { timeout: 3000 });
  await ui.capture('flow-user-scope');
  await continueButton.click();
  await page.waitForFunction(() => Boolean(document.documentElement.dataset.mekaFixtureAction), null, { timeout: 5000 });
  const prompt = await page.evaluate(() => {
    const value = JSON.parse(document.documentElement.dataset.mekaFixtureAction);
    return value?.[2];
  });
  assert.equal(await page.evaluate(() => JSON.parse(document.documentElement.dataset.mekaFixtureAction)[1]),
    'm1a2b3c4d:continue:r7');
  assert.deepEqual(JSON.parse(prompt), {
    scopeToken: 'meka-flow-scope', selection: '010', intent: 'continue',
  }, 'continue must dispatch one batch prompt with the current selection');
  assert.equal(await editor.textContent(), 'Draft kept');
}

async function mekaCheckLockedRow(page, ui, state) {
  const viewport = await mekaViewport(page);
  await mekaWaitForFlowCard(page, 'agent');
  const card = mekaFlowCard(page, 'agent');
  const layout = await mekaCardLayout(page, card);
  assert.ok(Math.abs(layout.card.height - 44) <= 1,
    `agent row height ${layout.card.height} must be the fixed 44px`);
  assert.ok(mekaFits(viewport, layout.card), 'agent row must stay inside the viewport');
  assert.equal(layout.hasBody, false, 'agent row must not render a body');
  assert.equal(layout.hasFooter, false, 'agent row must not render a footer');
  assert.equal(layout.focusable, 0, 'agent row must not contain anything focusable');
  assert.ok(layout.text.includes(await ui.t('mekaSubmitFlow.step', { index: 2, total: 4 })));
  if (state === 'suspended') {
    assert.ok(layout.text.includes(await ui.t('mekaSubmitFlow.paused')), 'suspended row must say the flow is paused');
    assert.equal(layout.busy, false, 'a paused flow must not spin');
  } else {
    assert.ok(layout.text.includes('正在处理变更…'), 'agent row must show the plugin status text');
    assert.equal(layout.busy, true, 'a running agent step must show the busy indicator');
  }
  const editorBox = await mekaUsable(page.locator('.tiptap[contenteditable="true"]').first(), viewport, 'composer');
  assert.ok(layout.card.y + layout.card.height <= editorBox.y + 1, 'the locked row must sit above the composer');
  await ui.capture(`flow-${state}`);
}

async function mekaCheckReceipt(page, ui, editor) {
  const viewport = await mekaViewport(page);
  await mekaWaitForFlowCard(page, 'receipt');
  const card = mekaFlowCard(page, 'receipt');
  const layout = await mekaCardLayout(page, card);
  assert.ok(layout.card.height <= mekaExpectedReceiptHeight(viewport) + 1.5 && layout.card.height > 0,
    `receipt height ${layout.card.height} must fit within the history clamp at ${viewport.width}x${viewport.height}`);
  assert.ok(mekaFits(viewport, layout.card), 'receipt card must stay inside the viewport');
  assert.ok(layout.text.includes(await ui.t('mekaSubmitFlow.receiptTitle')), 'receipt header must show the host receipt title');
  assert.equal(layout.hasFooter, false, 'receipt must not render footer actions');
  assert.equal(await card.locator('button, [role="button"]').count(), 0, 'receipt must be static');
  assert.equal(await page.locator('[data-meka-flow-state="user"], [data-meka-flow-state="agent"]').count(), 0,
    'the composer dock card must disappear once the flow reached its receipt');
  const body = await mekaCheckScrollKeepsChrome(page, card);
  assert.ok(body.frame.height > body.bodyClientHeight, 'receipt content must be taller than its scroll area');
  const editorBox = await mekaUsable(editor, viewport, 'composer');
  assert.ok(layout.card.y + layout.card.height <= editorBox.y + 1, 'the receipt belongs to the history above the composer');
  await ui.capture('flow-receipt');
  assert.equal(await editor.textContent(), 'Draft kept');
}

export async function checkMekaFlowCard(page, ui, editor) {
  if (ui.case === 'flow-user-html') return mekaCheckUserHtml(page, ui, editor);
  if (ui.case === 'flow-user-scope') return mekaCheckUserScope(page, ui, editor);
  if (ui.case === 'flow-agent') return mekaCheckLockedRow(page, ui, 'agent');
  if (ui.case === 'flow-suspended') return mekaCheckLockedRow(page, ui, 'suspended');
  if (ui.case === 'flow-receipt') return mekaCheckReceipt(page, ui, editor);
  throw new Error(`Unknown flow case: ${ui.case}`);
}
