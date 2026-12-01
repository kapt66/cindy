import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import permissionComposer from '../permission-composer/ui-page.mjs';
import { checkMekaJiraCard } from './meka-jira-check.mjs';
import { checkMekaReviewerCard } from './meka-reviewer-check.mjs';
import { checkMekaFinalCard, checkMekaFinalHandoff, mekaFinalCases } from './meka-final-check.mjs';
import { checkMekaFlowCard } from './meka-flow-check.mjs';
import { checkMekaChoicesCard } from './meka-choices-check.mjs';

function mekaContains(bounds, box) {
  const tolerance = 1;
  return box && box.x >= bounds.x - tolerance && box.y >= bounds.y - tolerance &&
    box.x + box.width <= bounds.x + bounds.width + tolerance &&
    box.y + box.height <= bounds.y + bounds.height + tolerance;
}

function mekaPaneContentBounds(panel) {
  return panel.evaluate(pane => {
    const bounds = pane.getBoundingClientRect();
    return {
      x: bounds.x + pane.clientLeft, y: bounds.y + pane.clientTop,
      width: pane.clientWidth, height: pane.clientHeight,
    };
  });
}

async function mekaCheckFilePane(panel, controls, usable, view) {
  const paneBox = await usable(panel, `${view} file pane`);
  const contentBox = await mekaPaneContentBounds(panel);
  const fixed = await Promise.all(controls.map(async ([name, control]) => {
    const box = await usable(control, `${view} ${name}`);
    assert.ok(box.y + box.height <= paneBox.y + 1 || box.y >= paneBox.y + paneBox.height - 1,
      `${view} ${name} must not overlap the scrolling file pane`);
    return box;
  }));
  const scroll = await panel.evaluate(pane => {
    pane.scrollLeft = 0;
    pane.scrollTop = pane.scrollHeight;
    return pane.scrollTop;
  });
  assert.ok(scroll > paneBox.height, `${view} must scroll its large scope within the file pane`);
  const lastFile = await panel.getByRole('checkbox').last().boundingBox();
  assert.ok(mekaContains(contentBox, lastFile),
    `${view} must be able to reveal the last file checkbox (pane ${JSON.stringify(contentBox)}, checkbox ${JSON.stringify(lastFile)})`);
  await panel.evaluate(pane => {
    pane.scrollLeft = pane.scrollWidth;
  });
  assert.deepEqual(await panel.boundingBox(), paneBox, `${view} pane must not move when scrolled`);
  await Promise.all(controls.map(async ([name, control], index) => {
    assert.deepEqual(await control.boundingBox(), fixed[index], `${view} ${name} must not move when files scroll`);
    if (name === 'search' || name === 'continue') await control.click({ trial: true, timeout: 2000 });
  }));
  await panel.evaluate(pane => { pane.scrollTop = 0; pane.scrollLeft = 0; });
}

async function mekaCheckDepth(panel, ui, path) {
  const pieces = path.split('/').slice(0, -1);
  const offsets = [];
  for (let depth = 0; depth < pieces.length; depth++) {
    const folder = pieces.slice(0, depth + 1).join('/');
    const toggle = panel.getByRole('button', {
      name: await ui.t('mekaSubmitScope.toggleFolder', { path: folder }), exact: true,
    });
    assert.equal(await toggle.getAttribute('aria-expanded'), 'true', `Search must reveal ${folder}`);
    offsets.push((await toggle.boundingBox()).x);
  }
  assert.ok(offsets.length >= 5);
  assert.ok(offsets.slice(1).every((left, index) => left - offsets[index] >= 4),
    `Each nested folder must be visibly indented: ${offsets.join(', ')}`);
  return offsets.at(-1) - offsets[0];
}

async function mekaInspectFile(panel, file, pathTitle, basename, view) {
  const row = file.locator('xpath=ancestor::*[self::li or @role="listitem"][1]');
  const name = row.getByText(basename, { exact: true });
  const pathHint = row.getByTitle(pathTitle, { exact: true });
  assert.equal(await pathHint.count(), 1, `${view} must disclose the full repository path`);
  const rowHandle = await row.elementHandle();
  await panel.evaluate((pane, target) => {
    pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top - pane.clientTop;
    pane.scrollLeft = 0;
  }, rowHandle);
  await rowHandle.dispose();
  const [paneBox, rowBox, nameBox, checkboxBox] = await Promise.all(
    [mekaPaneContentBounds(panel), row.boundingBox(), name.boundingBox(), file.boundingBox()],
  );
  assert.ok(mekaContains(rowBox, nameBox) && nameBox.width > 0 && mekaContains(rowBox, checkboxBox),
    `${view} filename and checkbox must fit inside the row`);
  assert.ok(mekaContains(paneBox, checkboxBox) && nameBox.x < paneBox.x + paneBox.width,
    `${view} must show the checkbox and start of its filename inside the pane`);
  const typography = await name.evaluate(element => {
    const range = element.ownerDocument.createRange();
    range.selectNodeContents(element);
    const style = getComputedStyle(element);
    // 截断元素（truncate/ellipsis）在 Chromium 里会额外返回一个裁剪后的 rect；
    // 行数按 rect 的 y 去重计算，才代表真实换行数。
    const rects = [...range.getClientRects()];
    return {
      fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight,
      lineHeight: style.lineHeight, color: style.color,
      lines: new Set(rects.map(rect => Math.round(rect.y))).size,
    };
  });
  const surface = await pathHint.evaluate(element => getComputedStyle(element).backgroundColor);
  return { typography, surface, height: rowBox.height, indent: checkboxBox.x - rowBox.x };
}

export default {
  name: 'meka-submit-dock',
  entry: './fixture.tsx',
  viewport: { width: 390, height: 480 },
  real: 'MekaSubmitComposerCard, native file picker, sanitized HTML iframe, store and ChatInput',
  notCovered: 'Host transport, installed plugins, persistence/restart, true history scrolling and real submission',
  stubs: permissionComposer.stubs,
  cases: {
    default: { about: '480 nested files: compare the same deep file in folders and flat list; only the middle scrolls' },
    'meka-small-flat': { about: 'Three files default to a flat list without expanding any folders' },
    framed: { about: 'Generated multi-repository compatibility card through the real sanitizer; fixed header/footer' },
    legacy: { about: 'Synthetic old-cache-format card without sections; whole iframe scrolls to the action' },
    'meka-jira': { about: 'Generated Jira card: full candidates at rest, fixed controls, long analysis and manual input' },
    'meka-reviewers': { about: 'Generated reviewer card: real search mode, clear, keyboard selection and fixed controls' },
    ...Object.fromEntries(Object.keys(mekaFinalCases).map(key => [
      `meka-final-${key}`, { about: `Final plugin HTML: ${key} through the Desktop sanitizer, dock and composer` },
    ])),
    'meka-final-handoff': { about: 'Final generated original/read-only/advice/returned/cancelled/reopened card sequence' },
    'flow-user-html': { about: 'Declarative flow card, user state with HTML body: fixed height, host header/footer, action menu and hidden plugin buttons' },
    'flow-user-scope': { about: 'Declarative flow card, native scope body: no legacy card header/footer, batch selection JSON dispatch' },
    'flow-agent': { about: 'Declarative flow card, agent state: 44px locked status row, nothing clickable or focusable' },
    'flow-suspended': { about: 'Declarative flow card tombstone after restart/stop: paused text, no actions' },
    'flow-receipt': { about: 'Declarative flow card receipt: static history card, composer dock removed' },
    'ticket-choices': { about: 'Declarative flow choices (single): Agent note above native ticket rows, row click dispatches its action' },
    'reviewers-choices': { about: 'Declarative flow choices (multi): native reviewer checkboxes, footer selected count and selection JSON confirmation' },
    'prompt-input': { about: 'Declarative flow prompt action: fixed footer input slot above the retained action row, Enter sends prompt' },
  },
  async check(page, ui) {
    const editor = page.locator('.tiptap[contenteditable="true"]').first();
    await editor.fill('Draft kept');
    let mekaCardHtml;
    const finalKey = ui.case.startsWith('meka-final-') ? ui.case.slice('meka-final-'.length) : null;
    const mekaArtifactEnv = ui.case === 'framed' ? 'MEKA_SUBMIT_COMPAT_HTML'
      : ui.case === 'meka-jira' ? 'MEKA_SUBMIT_JIRA_HTML'
        : ui.case === 'meka-reviewers' ? 'MEKA_SUBMIT_REVIEWERS_HTML' : null;
    if (mekaArtifactEnv) {
      const artifact = process.env[mekaArtifactEnv];
      assert.ok(artifact, `Set ${mekaArtifactEnv} to the raw HTML card generated by the plugin`);
      mekaCardHtml = await readFile(artifact, 'utf8');
    }
    if (finalKey) {
      const folder = process.env.MEKA_SUBMIT_FINAL_HTML_DIR;
      assert.ok(folder, 'Set MEKA_SUBMIT_FINAL_HTML_DIR to the folder of final generated .raw.html files');
      mekaCardHtml = await readFile(join(folder, `${finalKey === 'handoff' ? 'jira' : finalKey}.raw.html`), 'utf8');
    }
    const showMekaCard = html => page.locator('button[hidden]').filter({ hasText: 'Show fixture card' }).evaluate((button, html) => {
      if (html) button.dataset.mekaFixtureHtml = html;
      button.click();
    }, html);
    await showMekaCard(mekaCardHtml);
    if (ui.case.startsWith('flow-')) {
      await checkMekaFlowCard(page, ui, editor);
      return;
    }
    if (ui.case === 'ticket-choices' || ui.case === 'reviewers-choices' || ui.case === 'prompt-input') {
      await checkMekaChoicesCard(page, ui, editor);
      return;
    }
    if (finalKey === 'handoff') {
      const readRaw = name => readFile(join(process.env.MEKA_SUBMIT_FINAL_HTML_DIR, `handoff-${name}.raw.html`), 'utf8');
      await checkMekaFinalHandoff(page, ui, editor, name => readRaw(name).then(showMekaCard));
      return;
    }
    if (finalKey) {
      await checkMekaFinalCard(page, ui, editor, finalKey, showMekaCard);
      return;
    }
    if (ui.case === 'meka-jira') {
      await checkMekaJiraCard(page, ui, editor);
      return;
    }
    if (ui.case === 'meka-reviewers') {
      await checkMekaReviewerCard(page, ui, editor, mekaCardHtml, showMekaCard);
      return;
    }
    const viewport = await page.evaluate(() => ({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }));
    const usable = async (locator, name = 'Control') => {
      const box = await locator.boundingBox();
      assert.ok(mekaContains(viewport, box), `${name} must remain in the viewport: ${JSON.stringify(box)}`);
      return box;
    };
    if (ui.case === 'default' || ui.case === 'meka-small-flat') {
      const title = await ui.t('mekaSubmitScope.title');
      const heading = page.getByRole('heading', { name: title, exact: true });
      await heading.waitFor();
      assert.equal(await editor.evaluate(el => document.activeElement === el), true);
      const chooser = page.getByRole('region', { name: title, exact: true }).filter({ has: heading });
      const panel = chooser.getByRole('region', { name: title, exact: true });
      const mekaButton = async (key, values) => chooser.getByRole('button', { name: await ui.t(`mekaSubmitScope.${key}`, values), exact: true });
      const [folders, flat, next] = await Promise.all(['folders', 'flat', 'continue'].map(key => mekaButton(key)));
      const search = chooser.getByRole('searchbox', { name: await ui.t('mekaSubmitScope.search'), exact: true });
      if (ui.case === 'meka-small-flat') {
        assert.equal(await flat.getAttribute('aria-pressed'), 'true', 'Small scope must open in flat view');
        assert.equal(await folders.getAttribute('aria-pressed'), 'false');
        assert.equal(await panel.getByRole('checkbox').count(), 3, 'All small-scope files must be directly available');
        const preview = panel.getByRole('checkbox', { name: 'Source/Preview.uasset', exact: true });
        assert.equal(await preview.isChecked(), false);
        await preview.press('Space');
        assert.equal(await preview.isChecked(), true);
        await Promise.all([search, next, editor, preview].map(control => usable(control)));
        assert.equal(await editor.textContent(), 'Draft kept');
        return;
      }
      assert.equal(await folders.getAttribute('aria-pressed'), 'true');
      const rootExpansion = panel.getByRole('button', { name: await ui.t('mekaSubmitScope.toggleFolder', { path: 'Source' }), exact: true });
      const rootCheckbox = panel.getByRole('checkbox', { name: /Source/ }).first();
      assert.equal(await rootExpansion.getAttribute('aria-expanded'), 'false');
      assert.equal(await rootCheckbox.getAttribute('aria-checked'), 'mixed');
      await rootCheckbox.press('Space');
      assert.equal(await rootCheckbox.isChecked(), true);
      await search.fill('Gameplay');
      const controls = [
        ['heading', heading], ['repository', chooser.getByText('Cindy/ExampleRepository', { exact: true })],
        ['search', search], ['folders', folders], ['flat', flat], ['continue', next], ['draft', editor],
        ['select shown', await mekaButton('selectShown', { count: 480 })],
        ...await Promise.all(['all', 'selected', 'suggested', 'clear', 'useSuggested', 'cancel', 'skip', 'back', 'save', 'useCard']
          .map(async key => [key, await mekaButton(key)])),
      ];
      await mekaCheckFilePane(panel, controls, usable, 'Folders');
      await search.fill('Feature-0/Deep');
      await rootCheckbox.press('Space');
      assert.equal(await rootCheckbox.isChecked(), false);
      const basename = `0-${'Long'.repeat(36)}.uasset`;
      const longRepoPath = `Source/Feature-0/Deep/Gameplay/Visuals/${basename}`;
      const pathTitle = await ui.t('mekaSubmitScope.repoPath', { path: longRepoPath });
      const longFile = panel.getByRole('checkbox', { name: longRepoPath, exact: true });
      const treeDepth = await mekaCheckDepth(panel, ui, longRepoPath);
      assert.equal(await longFile.isChecked(), false);
      await longFile.press('Space');
      assert.equal(await longFile.isChecked(), true);
      await search.focus();
      const treeRow = await mekaInspectFile(panel, longFile, pathTitle, basename, 'Folders');
      await ui.capture('meka-tree-deep-file');

      await flat.click();
      assert.equal(await flat.getAttribute('aria-pressed'), 'true');
      assert.equal(await folders.getAttribute('aria-pressed'), 'false');
      assert.equal(await rootExpansion.count(), 0);
      assert.equal(await longFile.isChecked(), true, 'Flat view must retain the tree selection');
      await search.focus();
      const flatRow = await mekaInspectFile(panel, longFile, pathTitle, basename, 'Flat');
      await ui.capture('meka-flat-deep-file');
      assert.deepEqual(flatRow.typography, treeRow.typography, 'The same file must use the same typography in both views');
      assert.equal(flatRow.surface, treeRow.surface, 'The same selected file must use the same row surface in both views');
      assert.equal(flatRow.typography.lines, 1, 'A long filename must stay on one line in both views');
      assert.ok(Math.abs(flatRow.height - treeRow.height) <= 1, 'The same file must use the same row height in both views');
      assert.ok(treeRow.indent - flatRow.indent >= treeDepth, 'The file must be indented at least as far as its ancestors');
      await longFile.press('Space');
      assert.equal(await longFile.isChecked(), false);
      await search.fill('Gameplay');
      await mekaCheckFilePane(panel, controls, usable, 'Flat');

      await folders.click();
      assert.equal(await longFile.isChecked(), false, 'Tree view must retain the flat deselection');
      await longFile.press('Space');
      await search.press('ControlOrMeta+a');
      await search.press('Backspace');
      assert.equal(await search.inputValue(), '');
      assert.equal(await rootExpansion.getAttribute('aria-expanded'), 'false');
      assert.equal(await rootCheckbox.getAttribute('aria-checked'), 'mixed');
      await search.fill('Gameplay');
      await panel.evaluate(el => { el.scrollTop = 0; });
    } else {
      const isCompat = ui.case === 'framed';
      const frame = page.locator('iframe').first();
      const sections = isCompat
        ? ['body > :is(section, div) > header', 'body > :is(section, div) > header + :is(section, div)', 'body > :is(section, div) > footer button[data-ghost-action$=":cx"]']
        : ['body h3', 'html', 'button[data-ghost-action="m:confirm"]'];
      await page.waitForFunction(selectors => {
        const doc = document.querySelector('iframe')?.contentDocument;
        return selectors.every(selector => doc?.querySelector(selector));
      }, sections, { timeout: 3000 });
      assert.equal(await editor.evaluate(el => document.activeElement === el), true);
      const card = await frame.evaluate((iframe, [headingSelector, bodySelector, confirmSelector]) => {
        const doc = iframe.contentDocument;
        const heading = doc.querySelector(headingSelector);
        const body = doc.querySelector(bodySelector);
        const confirm = doc.querySelector(confirmSelector);
        const outer = iframe.getBoundingClientRect();
        const measure = element => {
          const { x, y, width, height } = element.getBoundingClientRect();
          return { x: outer.x + x + iframe.clientLeft, y: outer.y + y + iframe.clientTop, width, height };
        };
        const before = [measure(heading), measure(confirm)];
        const initialDocumentScroll = doc.documentElement.scrollTop;
        body.scrollTop = body.scrollHeight;
        const after = [measure(heading), measure(confirm)];
        const button = confirm.getBoundingClientRect();
        return {
          before, after, sectionScroll: body.scrollTop, initialDocumentScroll,
          finalDocumentScroll: doc.documentElement.scrollTop,
          hasSections: Boolean(doc.querySelector('body > section > header')),
          action: confirm.dataset.ghostAction,
          buttonText: confirm.textContent.trim(),
          hitsButton: confirm.contains(doc.elementFromPoint(button.x + button.width / 2, button.y + button.height / 2)),
        };
      }, sections);
      if (isCompat) {
        assert.ok(card.sectionScroll > 0, 'Generated long card must scroll inside its body section');
        assert.equal(card.finalDocumentScroll, card.initialDocumentScroll);
        assert.deepEqual(card.before, card.after, 'HTML header and footer must not move');
        assert.ok(mekaContains(viewport, card.after[0]), 'Compatibility card header must stay visible');
        assert.match(card.buttonText, /确认并提交/);
        await ui.capture('meka-compat-scrolled');
      } else {
        assert.equal(card.hasSections, false);
        assert.ok(card.finalDocumentScroll > card.initialDocumentScroll, 'Old cache format must retain a route to bottom actions');
      }
      await usable(editor);
      const [, button] = card.after;
      assert.ok(mekaContains(viewport, button) && card.hitsButton, 'Confirmation action must be visible and clickable');
      await page.mouse.click(button.x + button.width / 2, button.y + button.height / 2);
      await page.waitForFunction(expected =>
        document.documentElement.dataset.mekaFixtureAction === JSON.stringify(['meka-dock-fixture', expected]), card.action,
      { timeout: 3000 });
    }
    assert.equal(await editor.textContent(), 'Draft kept');
  },
};
