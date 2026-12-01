import assert from 'node:assert/strict';

export const mekaFinalCases = {
  jira: { rows: /:tk:\d+$/, click: /:tk:0$/, prompt: /:tk:custom$/ },
  scope: { rows: /:fl:f[0-9a-f]+$/, search: /:fl:search$/, clear: /:fl:clear-search$/, click: /:fl:done$/ },
  'review-choice': { rows: /:rv:(create|\d+)$/, click: /:rv:0$/ },
  reviewers: { rows: /:vr:\d+$/, search: /:vr:search$/, clear: /:vr:clear-search$/, prompt: /:vr:custom$/, click: /:vr:done$/ },
  'edit-reviewers': { rows: /:vr:\d+$/, search: /:vr:search$/, clear: /:vr:clear-search$/, prompt: /:vr:custom$/, click: /:vr:done$/ },
  confirm: { click: /:cx$/, edit: /:ed$/ },
  'edit-menu': { rows: /:ed:(tk|msg|fl|vr)$/, click: /:ed:vr$/, prompt: /:ed:msg$/ },
};

function mekaReadCard(frame, operation = 'read') {
  return frame.evaluate((iframe, operation) => {
    const doc = iframe.contentDocument;
    const root = doc.querySelector('body > :is(section, div):has(> header + :is(section, div) + footer)');
    const header = root.querySelector(':scope > header');
    const body = header.nextElementSibling;
    const footer = body.nextElementSibling;
    const outer = iframe.getBoundingClientRect();
    const rect = (element, guest = true, inner = false) => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return {
        x: x + (guest ? outer.x + iframe.clientLeft : 0) + (inner ? element.clientLeft : 0),
        y: y + (guest ? outer.y + iframe.clientTop : 0) + (inner ? element.clientTop : 0),
        width: inner ? element.clientWidth : width, height: inner ? element.clientHeight : height,
      };
    };
    if (operation === 'top') body.scrollTop = 0;
    if (operation === 'bottom') body.scrollTop = body.scrollHeight;
    if (operation === 'focus-body') body.focus({ preventScroll: true });
    if (operation.startsWith('reveal:')) {
      const target = [...root.querySelectorAll('button[data-ghost-action]')]
        .find(button => button.dataset.ghostAction === operation.slice(7));
      if (target && body.contains(target)) body.scrollTop += target.getBoundingClientRect().top - body.getBoundingClientRect().top;
    }
    const buttons = [...root.querySelectorAll('button')].map(button => {
      const box = rect(button);
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const hit = doc.elementFromPoint(x - outer.x - iframe.clientLeft, y - outer.y - iframe.clientTop);
      const style = getComputedStyle(button);
      return {
        box, text: button.textContent.trim(), id: button.dataset.ghostAction ?? '',
        prompt: button.dataset.ghostPrompt ?? null, disabled: button.disabled,
        toggle: button.dataset.ghostToggle ?? null, pressed: button.getAttribute('aria-pressed'),
        position: header.contains(button) ? 'header' : footer.contains(button) ? 'footer' : 'body',
        hit: document.elementFromPoint(x, y) === iframe && button.contains(hit),
        focused: doc.activeElement === button, focusVisible: button.matches(':focus-visible'),
        fill: style.backgroundColor, border: style.borderTopWidth, radius: style.borderTopLeftRadius,
        outline: [style.outlineStyle, style.outlineWidth, style.outlineColor],
      };
    });
    return {
      viewport: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
      iframe: rect(iframe, false), editor: rect(document.querySelector('.tiptap[contenteditable="true"]'), false),
      header: rect(header), body: rect(body, true, true), footer: rect(footer),
      scroll: [body.scrollTop, doc.documentElement.scrollTop, document.scrollingElement.scrollTop],
      paneHeight: body.scrollHeight, buttons, text: root.textContent,
      searchMode: root.querySelector('input[type="search"]') ? 'inline'
        : buttons.some(button => /:search$/.test(button.id) && button.prompt) ? 'host prompt' : 'none',
    };
  }, operation);
}

function mekaFits(bounds, box) {
  return box.width > 0 && box.height > 0 && box.x >= bounds.x - 1 && box.y >= bounds.y - 1
    && box.x + box.width <= bounds.x + bounds.width + 1 && box.y + box.height <= bounds.y + bounds.height + 1;
}

function mekaFixed(layout) {
  return [layout.iframe, layout.editor, layout.header, layout.footer,
    layout.buttons.filter(button => button.position !== 'body').map(button => button.box)];
}

function mekaButton(layout, pattern) {
  return layout.buttons.find(button => pattern.test(button.id));
}

function mekaClick(page, { box }) {
  return page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

function mekaExpectAction(page, id, prompt) {
  return page.waitForFunction(expected => document.documentElement.dataset.mekaFixtureAction === JSON.stringify(expected),
    prompt === undefined ? ['meka-dock-fixture', id] : ['meka-dock-fixture', id, prompt], { timeout: 3000 });
}

async function mekaPrompt(page, control, text) {
  assert.ok(control?.hit && control.prompt, 'Prompt action unavailable: ' + JSON.stringify(control));
  await mekaClick(page, control);
  const input = page.getByPlaceholder(control.prompt, { exact: true });
  await input.waitFor({ timeout: 3000 });
  assert.equal(await input.evaluate(element => document.activeElement === element), true);
  await input.fill(text);
  await input.press('Enter');
  await mekaExpectAction(page, control.id, text);
}

export async function checkMekaFinalCard(page, ui, editor, kind) {
  const config = mekaFinalCases[kind];
  await page.waitForFunction(() => Boolean(document.querySelector('iframe')?.contentDocument
    ?.querySelector('body > :is(section, div) > header + :is(section, div) + footer button[data-ghost-action]')),
  undefined, { timeout: 3000 });
  const frame = page.locator('iframe').first();
  const first = await mekaReadCard(frame);
  const rows = config.rows ? first.buttons.filter(button => config.rows.test(button.id)) : [];
  const primary = mekaButton(first, config.click);
  const cancel = mekaButton(first, /:cancel$/);
  const failures = [];
  const check = (condition, message) => { if (!condition) failures.push(message); };
  await ui.capture('meka-final-default');
  check([first.iframe, first.header, first.body, first.footer, first.editor].every(box => mekaFits(first.viewport, box))
    && first.iframe.y + first.iframe.height <= first.editor.y + 1, 'Card or composer clips/overlaps');
  check(first.scroll.every(offset => offset === 0), 'Default layout is already scrolled');
  check(cancel?.hit && cancel.position === 'footer', 'Cancel is not reachable in the footer');
  check(primary, 'Expected action is missing after sanitation');
  if (config.rows) {
    const minimum = kind === 'jira' && first.viewport.height >= 600 ? 2 : 1;
    check(rows.length >= minimum && rows.slice(0, minimum).every(button => mekaFits(first.body, button.box) && button.hit),
      `The first ${minimum} candidate(s) must fit completely at rest`);
    check(rows.every(button => button.border === rows[0].border && button.radius === rows[0].radius),
      'Candidate rows have inconsistent outer treatment');
  }
  const toggles = rows.filter(button => button.toggle);
  if (toggles.length) {
    check(toggles.every(button => button.pressed === String(button.toggle === 'on')),
      'Trusted dock did not restore accessible pressed state from the sanitized toggle');
    const selected = toggles.find(button => button.toggle === 'on');
    const unselected = toggles.find(button => button.toggle === 'off');
    if (selected && unselected) check(selected.fill !== unselected.fill, 'Selected/unselected rows have the same visual surface');
  }
  if (kind === 'confirm') check(/共\s*2\s*个仓库/.test(first.text) && primary?.hit && primary.position === 'footer', 'Two-repo confirmation is not reachable');
  const bottom = await mekaReadCard(frame, 'bottom');
  if (first.paneHeight > first.body.height + 2) check(bottom.scroll[0] > 0, 'Overflow did not move the middle pane');
  check(bottom.scroll[1] === 0 && bottom.scroll[2] === 0
    && JSON.stringify(mekaFixed(first)) === JSON.stringify(mekaFixed(bottom)), 'The header, footer or composer moved with the middle pane');
  await ui.capture('meka-final-body-bottom');
  await mekaReadCard(frame, 'top');
  if (config.search) {
    check(first.searchMode === 'host prompt', 'Expected the shipped host-prompt search, not an inline input');
    const search = mekaButton(first, config.search);
    const clear = mekaButton(first, config.clear);
    if (search?.hit) await mekaPrompt(page, search, kind === 'scope' ? 'Components' : '合成评审人');
    else failures.push('Search is clipped');
    if (clear?.hit) {
      await mekaClick(page, clear);
      await mekaExpectAction(page, clear.id);
    } else failures.push('Clear is clipped or absent');
  } else {
    check(first.searchMode === 'none', 'Unexpected search affordance: ' + first.searchMode);
  }
  if (config.prompt) {
    const manual = mekaButton(first, config.prompt);
    if (manual?.hit) await mekaPrompt(page, manual, kind === 'jira' ? 'DEMO-105' : kind === 'edit-menu' ? 'Synthetic preview changes' : 'demo1@xd.com');
    else failures.push('Manual input action is clipped');
  }
  const keyboard = rows.find(button => !button.disabled && button.hit && mekaFits(first.body, button.box) && button.id !== primary?.id && !button.prompt);
  if (keyboard) {
    await mekaReadCard(frame, 'focus-body');
    let focused;
    for (let step = 0; step < rows.length; step++) {
      await page.keyboard.press('Tab');
      focused = (await mekaReadCard(frame)).buttons.find(button => button.focused);
      if (focused?.id === keyboard.id) break;
    }
    check(focused?.id === keyboard.id && focused.focusVisible && focused.outline[0] !== 'none'
      && parseFloat(focused.outline[1]) > 0, 'Keyboard candidate did not receive a visible Tab focus: ' + JSON.stringify(focused));
    if (focused?.id === keyboard.id) {
      await page.keyboard.press('Space');
      await mekaExpectAction(page, keyboard.id);
    }
    await mekaReadCard(frame, 'top');
  }
  for (const pattern of [config.edit, config.click].filter(Boolean)) {
    let button = mekaButton(await mekaReadCard(frame), pattern);
    if (button?.position === 'body' && (!button.hit || !mekaFits(first.body, button.box))) {
      const revealed = await mekaReadCard(frame, `reveal:${button.id}`);
      button = mekaButton(revealed, pattern);
      check(JSON.stringify(mekaFixed(first)) === JSON.stringify(mekaFixed(revealed)), 'Revealing a candidate moved the fixed regions');
    }
    if (button?.hit) {
      await mekaClick(page, button);
      await mekaExpectAction(page, button.id);
    } else failures.push(`Action ${pattern} could not be clicked`);
  }
  assert.equal(await editor.textContent(), 'Draft kept');
  const layout = { ...first, text: undefined, buttons: first.buttons.filter(button => button.position !== 'body').concat(rows.slice(0, 3)) };
  assert.deepEqual(failures, [], `${kind}: ${failures.join('; ')}\n${JSON.stringify(layout)}`);
}

export async function checkMekaFinalHandoff(page, ui, editor, showPoster) {
  const frame = page.locator('iframe').first();
  const awaitPoster = text => page.waitForFunction(marker => document.querySelector('iframe')?.contentDocument?.body
    ?.textContent?.includes(marker), text, { timeout: 3000 });
  const actionCount = () => page.locator('html').getAttribute('data-meka-fixture-action-count');
  await awaitPoster('确认 Jira 单');
  const initial = await mekaReadCard(frame);
  const give = mekaButton(initial, /:ag:[0-9a-f]{16}$/);
  const oldChoice = mekaButton(initial, /:tk:0$/);
  assert.ok(give?.hit && oldChoice?.hit);
  await mekaClick(page, give);
  await mekaExpectAction(page, give.id);
  const afterGive = await actionCount();

  async function mekaCheckReadOnly(phase, marker, checkInputs) {
    await showPoster(phase);
    await awaitPoster(marker);
    const poster = await mekaReadCard(frame);
    assert.equal(poster.buttons.filter(button => button.id && !button.disabled).length, 0, phase);
    assert.ok([poster.iframe, poster.header, poster.body, poster.editor].every(box => mekaFits(poster.viewport, box)), phase);
    assert.ok(poster.iframe.y + poster.iframe.height <= poster.editor.y + 1, phase);
    await ui.capture(`meka-handoff-${phase}`);
    if (!checkInputs) return;
    await mekaClick(page, oldChoice);
    await mekaClick(page, give);
    await mekaReadCard(frame, 'focus-body');
    for (let attempt = 0; attempt < 4; attempt++) {
      if (!await frame.evaluate(iframe => document.activeElement === iframe)) break;
      await page.keyboard.press('Space');
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');
    }
    assert.equal(await actionCount(), afterGive, 'Read-only poster must not dispatch from prior mouse positions or keys');
  }

  await mekaCheckReadOnly('readonly', '已把提交草稿交给 Agent', true);
  await mekaCheckReadOnly('advice', '建议已保留，等待交回', true);
  await showPoster('returned');
  await page.waitForFunction(() => Array.from(document.querySelector('iframe')?.contentDocument?.querySelectorAll('button') ?? [])
    .some(button => /:tk:0:[0-9a-f]{16}$/.test(button.dataset.ghostAction)), undefined, { timeout: 3000 });
  const returned = await mekaReadCard(frame);
  const restoredChoice = mekaButton(returned, /:tk:0:[0-9a-f]{16}$/);
  const revisedCancel = mekaButton(returned, /:cancel:[0-9a-f]{16}$/);
  assert.ok(restoredChoice?.hit && revisedCancel?.hit);
  assert.equal(restoredChoice.text, oldChoice.text);
  await ui.capture('meka-handoff-returned');
  await mekaClick(page, revisedCancel);
  await mekaExpectAction(page, revisedCancel.id);
  await mekaCheckReadOnly('cancelled', '没有提交任何内容', false);
  await showPoster('reopened');
  await awaitPoster('确认 Jira 单');
  const reopened = await mekaReadCard(frame);
  const freshChoice = mekaButton(reopened, /:tk:0$/);
  assert.ok(freshChoice?.hit && freshChoice.id !== oldChoice.id);
  await mekaClick(page, freshChoice);
  await mekaExpectAction(page, freshChoice.id);
  await ui.capture('meka-handoff-reopened');
  assert.equal(await editor.textContent(), 'Draft kept');
}
