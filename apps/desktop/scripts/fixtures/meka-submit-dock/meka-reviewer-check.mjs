import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const mekaReviewerInput = 'input[type="search"], input[role="searchbox"]';

async function mekaReviewersLayout(frame, operation = 'read') {
  return frame.evaluate((iframe, { operation, searchSelector }) => {
    const doc = iframe.contentDocument;
    const header = doc.querySelector('body > :is(div, section) > header');
    const pane = header.nextElementSibling;
    const footer = pane.nextElementSibling;
    const iframeBox = iframe.getBoundingClientRect();
    const rect = (element, child = true) => {
      if (!element) return null;
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x: x + (child ? iframeBox.x + iframe.clientLeft : 0), y: y + (child ? iframeBox.y + iframe.clientTop : 0), width, height };
    };
    const inside = (outer, inner) => outer && inner && inner.width > 0 && inner.height > 0
      && inner.x >= outer.x - 1 && inner.y >= outer.y - 1
      && inner.x + inner.width <= outer.x + outer.width + 1 && inner.y + inner.height <= outer.y + outer.height + 1;
    const inspect = (element, child = true) => {
      if (!element) return null;
      const box = rect(element, child);
      const raw = element.getBoundingClientRect();
      const outerHit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      const hit = child ? outerHit === iframe
        && element.contains(doc.elementFromPoint(raw.x + raw.width / 2, raw.y + raw.height / 2))
        : element.contains(outerHit);
      const style = getComputedStyle(element);
      return {
        box, hit, text: element.textContent.trim(), id: element.dataset.ghostAction ?? null,
        disabled: element.disabled,
        selected: element.getAttribute('aria-pressed') === 'true' || element.dataset.ghostToggle === 'on',
        prompt: element.dataset.ghostPrompt ?? null,
        visible: style.visibility === 'visible' && style.display !== 'none' && element.getClientRects().length > 0,
        style: [style.backgroundColor, style.color, style.borderColor],
      };
    };
    if (operation === 'bottom') pane.scrollTop = pane.scrollHeight;
    if (operation === 'top') pane.scrollTop = 0;
    const editor = rect(document.querySelector('.tiptap[contenteditable="true"]'), false);
    const viewport = { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight };
    const findAction = suffix => [...doc.querySelectorAll('[data-ghost-action]')]
      .find(element => element.dataset.ghostAction.endsWith(suffix));
    const candidates = [...pane.querySelectorAll('button:is([aria-pressed], [data-ghost-toggle])')]
      .map(element => inspect(element)).filter(row => row.visible);
    const frameInput = doc.querySelector(searchSelector);
    const hostInput = document.querySelector(searchSelector);
    return {
      candidates, header: rect(header), pane: rect(pane), footer: rect(footer), editor,
      searchInput: inspect(hostInput ?? frameInput, !hostInput), searchAction: inspect(findAction(':vr:search')),
      clearAction: inspect(findAction(':vr:clear-search')), custom: inspect(findAction(':vr:custom')),
      footerActions: [...footer.querySelectorAll('button')].map(element => inspect(element)),
      scroll: [pane.scrollTop, doc.documentElement.scrollTop, document.scrollingElement.scrollTop],
      overflow: pane.scrollHeight > pane.clientHeight + 1,
      fits: [rect(header), rect(footer), editor].every(box => inside(viewport, box))
        && iframeBox.bottom <= editor.y + 1,
    };
  }, { operation, searchSelector: mekaReviewerInput });
}

function mekaClickReviewerControl(page, control, description) {
  assert.ok(control?.hit, `${description} must be reachable: ${JSON.stringify(control)}`);
  const { x, y, width, height } = control.box;
  return page.mouse.click(x + width / 2, y + height / 2);
}

function mekaWaitReviewerAction(page, ...args) {
  return page.waitForFunction(expected => document.documentElement.dataset.mekaFixtureAction === JSON.stringify(expected),
    ['meka-dock-fixture', ...args], { timeout: 3000 });
}

export async function checkMekaReviewerCard(page, ui, editor, initialHtml, showMekaCard) {
  const query = process.env.MEKA_SUBMIT_REVIEWER_QUERY;
  assert.ok(query?.trim(), 'Set MEKA_SUBMIT_REVIEWER_QUERY to a unique available reviewer name or email');
  const frame = page.locator('iframe').first();
  await page.waitForFunction(() => Boolean(document.querySelector('iframe')?.contentDocument?.querySelector('header + * + footer')),
    undefined, { timeout: 3000 });
  const original = await mekaReviewersLayout(frame);
  const selected = original.candidates.filter(row => row.selected).map(row => row.text);
  const available = original.candidates.filter(row => !row.selected);
  const diagnostics = () => JSON.stringify(original);
  await ui.capture('meka-reviewers-default');
  assert.ok(original.fits, `Reviewer card and composer must fit without clipping: ${diagnostics()}`);
  assert.ok(selected.length > 0 && available.length > 2 && available.some(row => row.text.includes(query)),
    'Generated fixture must include selected reviewers, several available reviewers, and the search match');
  assert.ok(original.footerActions.some(row => row.id?.endsWith(':vr:done') && row.hit)
    && original.footerActions.some(row => row.id?.endsWith(':cancel') && row.hit),
  `Save/confirm and cancel must both be reachable: ${diagnostics()}`);
  assert.ok(original.candidates.some(row => row.selected && row.hit && row.id), 'A selected reviewer must be keyboard reachable at rest');
  if (original.candidates.some(row => row.disabled)) {
    const disabled = original.candidates.find(row => row.disabled && row.hit);
    if (disabled) {
      await mekaClickReviewerControl(page, disabled, 'Visible disabled reviewer');
      assert.equal(await page.locator('html').getAttribute('data-meka-fixture-action'), null,
        'Clicking a disabled reviewer must not dispatch');
    }
  }
  assert.notDeepEqual(original.candidates.find(row => row.selected).style, available[0].style, 'Selection must be visually distinguishable');
  const bottom = await mekaReviewersLayout(frame, 'bottom');
  assert.ok(!original.overflow || bottom.scroll[0] > original.scroll[0], `A long reviewer list must scroll: ${diagnostics()}`);
  assert.deepEqual(bottom.scroll.slice(1), original.scroll.slice(1), 'Only the reviewer body may scroll');
  for (const key of ['header', 'footer', 'editor']) assert.deepEqual(bottom[key], original[key], `Scrolling must not move ${key}`);
  await mekaReviewersLayout(frame, 'top');
  if (original.searchInput) {
    await mekaClickReviewerControl(page, original.searchInput, 'Inline reviewer search');
    await page.keyboard.type(query);
    await page.waitForFunction(() => {
      const input = document.activeElement?.tagName === 'IFRAME'
        ? document.activeElement.contentDocument?.activeElement : document.activeElement;
      return input?.value?.length > 0;
    }, undefined, { timeout: 3000 });
  } else {
    const filteredArtifact = process.env.MEKA_SUBMIT_REVIEWERS_FILTERED_HTML;
    assert.ok(filteredArtifact, 'Prompt-only search requires real plugin HTML for its filtered state');
    await mekaClickReviewerControl(page, original.searchAction, 'Prompt-based reviewer search');
    const input = page.getByPlaceholder(original.searchAction.prompt, { exact: true });
    await input.waitFor({ timeout: 3000 });
    await input.fill(query);
    await input.press('Enter');
    await mekaWaitReviewerAction(page, original.searchAction.id, query);
    await showMekaCard(await readFile(filteredArtifact, 'utf8'));
    await page.waitForFunction(() => Boolean(document.querySelector('iframe')?.contentDocument
      ?.querySelector('[data-ghost-action$=":vr:clear-search"]')), undefined, { timeout: 3000 });
  }
  const filtered = await mekaReviewersLayout(frame);
  assert.deepEqual(filtered.candidates.filter(row => row.selected).map(row => row.text), selected, 'Searching must preserve the selected group');
  const matches = filtered.candidates.filter(row => !row.selected);
  assert.ok(matches.length > 0 && matches.length < available.length && matches.every(row => row.text.includes(query)),
    `The observed candidate list must actually be filtered: ${JSON.stringify(filtered)}`);
  await ui.capture(original.searchInput ? 'meka-reviewers-inline-search' : 'meka-reviewers-prompt-search');
  if (original.searchInput) {
    await mekaClickReviewerControl(page, filtered.searchInput, 'Inline reviewer search');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.press('Backspace');
  } else {
    await mekaClickReviewerControl(page, filtered.clearAction, 'Clear reviewer search');
    await mekaWaitReviewerAction(page, filtered.clearAction.id);
    await showMekaCard(initialHtml);
    await page.waitForFunction(() => !document.querySelector('iframe')?.contentDocument
      ?.querySelector('[data-ghost-action$=":vr:clear-search"]'), undefined, { timeout: 3000 });
  }
  const cleared = await mekaReviewersLayout(frame, 'top');
  assert.equal(cleared.candidates.length, original.candidates.length, 'Clearing must restore the full candidate list');
  const keyboardTarget = cleared.candidates.find(row => row.selected && row.hit && row.id);
  assert.ok(keyboardTarget, 'A selected reviewer must be reachable after clearing');
  await frame.evaluate((iframe, id) => {
    [...iframe.contentDocument.querySelectorAll('button[data-ghost-action]')]
      .find(element => element.dataset.ghostAction === id)?.focus({ preventScroll: true });
  }, keyboardTarget.id);
  await page.keyboard.press('Space');
  await mekaWaitReviewerAction(page, keyboardTarget.id);
  await mekaClickReviewerControl(page, cleared.custom, 'Manual email entry');
  const manual = page.getByPlaceholder(cleared.custom.prompt, { exact: true });
  await manual.waitFor({ timeout: 3000 });
  await manual.fill('reviewer@example.invalid');
  await manual.press('Enter');
  await mekaWaitReviewerAction(page, cleared.custom.id, 'reviewer@example.invalid');
  assert.equal(await editor.textContent(), 'Draft kept');
}
