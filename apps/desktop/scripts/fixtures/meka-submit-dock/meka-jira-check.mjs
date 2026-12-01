import assert from 'node:assert/strict';

async function mekaJiraLayout(frame, marker, operation = 'read') {
  return frame.evaluate((iframe, { marker, operation }) => {
    const doc = iframe.contentDocument;
    const header = doc.querySelector('body > :is(div, section) > header');
    const pane = header.nextElementSibling;
    const footer = pane.nextElementSibling;
    const editor = document.querySelector('.tiptap[contenteditable="true"]');
    const outer = iframe.getBoundingClientRect();
    const rect = (element, embedded = true, content = false) => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      return {
        x: box.x + (embedded ? outer.x + iframe.clientLeft : 0) + (content ? element.clientLeft : 0),
        y: box.y + (embedded ? outer.y + iframe.clientTop : 0) + (content ? element.clientTop : 0),
        width: content ? element.clientWidth : box.width,
        height: content ? element.clientHeight : box.height,
      };
    };
    const action = element => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const hitsFrame = document.elementFromPoint(outer.x + iframe.clientLeft + x, outer.y + iframe.clientTop + y) === iframe;
      return {
        id: element.dataset.ghostAction ?? null,
        prompt: element.dataset.ghostPrompt ?? null,
        box: rect(element),
        hit: hitsFrame && element.contains(doc.elementFromPoint(x, y)),
      };
    };
    const elements = [...doc.querySelectorAll('button[data-ghost-action]')];
    const candidates = elements.filter(element => /:tk:[0-9]+$/.test(element.dataset.ghostAction));
    const custom = elements.find(element => /:tk:custom$/.test(element.dataset.ghostAction));
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    let textNode = walker.nextNode();
    while (textNode && !textNode.nodeValue.includes(marker)) textNode = walker.nextNode();
    const details = textNode?.parentElement?.closest('details:not([open])');
    const disclosure = details?.querySelector('summary');
    const range = textNode && doc.createRange();
    if (range) {
      const offset = textNode.nodeValue.indexOf(marker);
      range.setStart(textNode, offset);
      range.setEnd(textNode, offset + marker.length);
    }
    if (operation === 'bottom') pane.scrollTop = pane.scrollHeight;
    if (operation === 'top') pane.scrollTop = 0;
    if (operation === 'analysis') {
      const target = disclosure?.getBoundingClientRect() ?? range?.getBoundingClientRect();
      if (target?.height && (disclosure ? pane.contains(disclosure) : pane.contains(textNode))) {
        const area = pane.getBoundingClientRect();
        pane.scrollTop += target.top - area.top - Math.max(0, (pane.clientHeight - target.height) / 2);
      }
    }
    const proof = range?.getBoundingClientRect();
    const tail = proof?.height ? {
      x: outer.x + iframe.clientLeft + proof.x, y: outer.y + iframe.clientTop + proof.y,
      width: proof.width, height: proof.height,
    } : null;
    return {
      viewport: { x: 0, y: 0, width: window.innerWidth, height: window.innerHeight },
      frame: rect(iframe, false), heading: rect(header), pane: rect(pane, true, true),
      footer: rect(footer), editor: rect(editor, false), paneScroll: pane.scrollTop,
      paneScrollHeight: pane.scrollHeight, documentScroll: doc.documentElement.scrollTop,
      shellScroll: document.scrollingElement.scrollTop, candidates: candidates.map(action),
      custom: action(custom), fixedActions: elements.filter(element => footer?.contains(element)).map(action),
      tail, markerFound: Boolean(textNode), disclosure: action(disclosure),
    };
  }, { marker, operation });
}

function mekaFits(bounds, box) {
  return bounds && box && box.width > 0 && box.height > 0
    && box.x >= bounds.x - 1 && box.y >= bounds.y - 1
    && box.x + box.width <= bounds.x + bounds.width + 1 && box.y + box.height <= bounds.y + bounds.height + 1;
}

function mekaJiraControls(layout) {
  return [layout.heading, layout.footer, layout.editor, layout.fixedActions.map(action => action.box)];
}

function mekaJiraClick(page, { box }) {
  return page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

function mekaJiraWaitForAction(page, expected) {
  return page.waitForFunction(receipt => document.documentElement.dataset.mekaFixtureAction === JSON.stringify(receipt),
    ['meka-dock-fixture', ...expected], { timeout: 3000 });
}

export async function checkMekaJiraCard(page, ui, editor) {
  const marker = process.env.MEKA_SUBMIT_JIRA_ANALYSIS_TAIL;
  assert.ok(marker?.trim(), 'Set MEKA_SUBMIT_JIRA_ANALYSIS_TAIL to a unique phrase near the end of the generated analysis');
  await page.waitForFunction(() => {
    const doc = document.querySelector('iframe')?.contentDocument;
    const header = doc?.querySelector('body > :is(div, section) > header');
    return header?.nextElementSibling?.nextElementSibling?.tagName === 'FOOTER'
      && doc?.querySelector('button[data-ghost-action$=":tk:custom"]');
  }, null, { timeout: 3000 });
  const frame = page.locator('iframe').first();
  const first = await mekaJiraLayout(frame, marker);
  await ui.capture('meka-jira-default');
  const diagnostics = () => JSON.stringify(first);
  assert.ok(first.markerFound && first.candidates.length >= 3, `Artifact must include the long-analysis marker and at least three Jira candidates: ${diagnostics()}`);
  assert.equal(first.paneScroll, 0, `Default candidate must not depend on pre-scrolling: ${diagnostics()}`);
  assert.ok([first.heading, first.footer, first.editor].every(box => mekaFits(first.viewport, box))
    && first.frame.y + first.frame.height <= first.editor.y + 1, `Card and composer must not clip or overlap: ${diagnostics()}`);
  const expectedRows = first.viewport.height >= 600 ? 2 : 1;
  assert.ok(first.candidates.slice(0, expectedRows).every(candidate => candidate.hit
    && mekaFits(first.pane, candidate.box) && mekaFits(first.viewport, candidate.box)),
  `At least ${expectedRows} complete candidate row(s) must be clickable by default: ${diagnostics()}`);
  assert.ok(first.fixedActions.length >= 2 && first.custom?.hit && mekaFits(first.viewport, first.custom.box),
    `The footer and manual-input action must already be reachable: ${diagnostics()}`);
  const bottom = await mekaJiraLayout(frame, marker, 'bottom');
  assert.ok(first.paneScrollHeight <= first.pane.height + 1 || bottom.paneScroll > first.paneScroll,
    `Overflow must be scrollable in the card body: ${JSON.stringify({ first, bottom })}`);
  assert.deepEqual(mekaJiraControls(bottom), mekaJiraControls(first), 'Scrolling the body must not move the heading, footer actions, or editor');
  assert.equal(bottom.documentScroll, first.documentScroll);
  assert.equal(bottom.shellScroll, first.shellScroll);
  let analysis = await mekaJiraLayout(frame, marker, 'analysis');
  if (analysis.disclosure) {
    assert.ok(analysis.disclosure.hit, `Analysis disclosure is not clickable: ${JSON.stringify(analysis)}`);
    await mekaJiraClick(page, analysis.disclosure);
    analysis = await mekaJiraLayout(frame, marker, 'analysis');
  }
  assert.ok(mekaFits(analysis.pane, analysis.tail) && mekaFits(analysis.viewport, analysis.tail),
    `The tail of the long analysis must be readable on demand: ${JSON.stringify(analysis)}`);
  await ui.capture('meka-jira-analysis');
  const reset = await mekaJiraLayout(frame, marker, 'top');
  await mekaJiraClick(page, reset.candidates[0]);
  await mekaJiraWaitForAction(page, [reset.candidates[0].id]);
  assert.ok(reset.custom?.prompt && reset.custom.hit, `Manual input must remain clickable after selecting a candidate: ${JSON.stringify(reset)}`);
  await mekaJiraClick(page, reset.custom);
  const input = page.getByPlaceholder(reset.custom.prompt, { exact: true });
  await input.waitFor({ timeout: 3000 });
  await input.fill('MEKA-410');
  await input.press('Enter');
  await mekaJiraWaitForAction(page, [reset.custom.id, 'MEKA-410']);
  assert.equal(await editor.textContent(), 'Draft kept');
}
