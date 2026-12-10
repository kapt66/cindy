import { describe, expect, it } from 'vitest';

import {
  DEFAULT_PSB_STREAM_CURSOR_KEYWORD,
  PSB_STREAM_CURSOR_CSS_KEYWORDS,
  PSB_STREAM_CURSOR_KEYWORD_BY_X11_NAME,
  PSB_STREAM_CURSOR_MAX_BASE64_LENGTH,
  PSB_STREAM_CURSOR_MAX_NAME_LENGTH,
  PSB_STREAM_CURSOR_MAX_SIZE,
  parsePsbStreamCursorTextFrame,
  psbStreamCursorKeyword,
  psbStreamCursorName,
  type PsbStreamCursorShape,
} from '../psb-remote-workspace';

const PNG_BASE64 = 'iVBORw0KGgo';

function cursorFrame(patch: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'stream.cursor',
    sessionId: 'psb-session-1',
    serial: 12,
    width: 32,
    height: 32,
    xhot: 5,
    yhot: 2,
    imageBase64: PNG_BASE64,
    name: 'text',
    ...patch,
  };
}

function shape(patch: Partial<PsbStreamCursorShape> = {}): PsbStreamCursorShape {
  return {
    serial: 3,
    width: 32,
    height: 32,
    xhot: 5,
    yhot: 2,
    imageBase64: PNG_BASE64,
    name: 'text',
    ...patch,
  };
}

describe('parsePsbStreamCursorTextFrame', () => {
  it('解析合法帧（含可选 name）并给出 typed 形状', () => {
    expect(parsePsbStreamCursorTextFrame(cursorFrame())).toEqual({
      serial: 12,
      width: 32,
      height: 32,
      xhot: 5,
      yhot: 2,
      imageBase64: PNG_BASE64,
      name: 'text',
    });
    expect(parsePsbStreamCursorTextFrame(cursorFrame({ name: undefined }))).toEqual({
      serial: 12,
      width: 32,
      height: 32,
      xhot: 5,
      yhot: 2,
      imageBase64: PNG_BASE64,
    });
    expect(
      parsePsbStreamCursorTextFrame(cursorFrame({ width: 64, height: 64, xhot: 63, yhot: 0 })),
    ).toMatchObject({ width: 64, height: 64, xhot: 63, yhot: 0 });
  });

  it('不是 stream.cursor / 不是对象 / 字段类型不对 → null（调用方按未知文本帧忽略）', () => {
    expect(parsePsbStreamCursorTextFrame(null)).toBeNull();
    expect(parsePsbStreamCursorTextFrame('stream.cursor')).toBeNull();
    expect(parsePsbStreamCursorTextFrame([])).toBeNull();
    expect(parsePsbStreamCursorTextFrame({ kind: 'status', status: {} })).toBeNull();
    expect(parsePsbStreamCursorTextFrame(cursorFrame({ type: 'stream.cursorx' }))).toBeNull();
  });

  it.each([
    { name: 'serial 负数', patch: { serial: -1 } },
    { name: 'serial 超过 uint32', patch: { serial: 0x100000000 } },
    { name: 'serial 非整数', patch: { serial: 1.5 } },
    { name: 'serial 是字符串', patch: { serial: '12' } },
    { name: 'width 为 0', patch: { width: 0 } },
    { name: 'width 超上限', patch: { width: PSB_STREAM_CURSOR_MAX_SIZE + 1 } },
    { name: 'height 超上限', patch: { height: PSB_STREAM_CURSOR_MAX_SIZE + 1 } },
    { name: 'height 非整数', patch: { height: 1.5 } },
    { name: 'xhot 等于 width', patch: { width: 32, xhot: 32 } },
    { name: 'yhot 等于 height', patch: { height: 32, yhot: 32 } },
    { name: 'xhot 负数', patch: { xhot: -1 } },
    { name: 'imageBase64 为空串', patch: { imageBase64: '' } },
    { name: 'imageBase64 不是字符串', patch: { imageBase64: 123 } },
    { name: 'imageBase64 含引号（潜在样式注入面）', patch: { imageBase64: 'iVBORw0KGg"' } },
    { name: 'imageBase64 含右括号（潜在样式注入面）', patch: { imageBase64: 'iVBORw0KGg)' } },
    { name: 'imageBase64 含换行', patch: { imageBase64: 'iVBORw0KGg\n' } },
    { name: 'imageBase64 含 URL-safe 字符（非契约字符集）', patch: { imageBase64: 'iVBORw0KG-' } },
    { name: 'imageBase64 长度 %4 === 1（不可解码残串）', patch: { imageBase64: 'iVBORw0KGgoXY' } },
  ])('非法字段被拒绝：$name', ({ patch }) => {
    expect(parsePsbStreamCursorTextFrame(cursorFrame(patch))).toBeNull();
  });

  it('base64 上限按字符数计：恰好 48 KiB 合法，超出即拒绝', () => {
    const atLimit = 'A'.repeat(PSB_STREAM_CURSOR_MAX_BASE64_LENGTH);
    expect(parsePsbStreamCursorTextFrame(cursorFrame({ imageBase64: atLimit }))).not.toBeNull();
    const overLimit = 'A'.repeat(PSB_STREAM_CURSOR_MAX_BASE64_LENGTH + 4);
    expect(parsePsbStreamCursorTextFrame(cursorFrame({ imageBase64: overLimit }))).toBeNull();
  });

  it('name 截断到诊断长度（不信任远端长度）', () => {
    const parsed = parsePsbStreamCursorTextFrame(
      cursorFrame({ name: 'x'.repeat(PSB_STREAM_CURSOR_MAX_NAME_LENGTH + 20) }),
    );
    expect(parsed?.name).toHaveLength(PSB_STREAM_CURSOR_MAX_NAME_LENGTH);
  });
});

describe('psbStreamCursorName', () => {
  it('只归一字符串原值：去首尾空白；缺失 / 空白 / 非字符串为 null', () => {
    expect(psbStreamCursorName(shape({ name: 'xterm' }))).toBe('xterm');
    expect(psbStreamCursorName(shape({ name: '  ' }))).toBeNull();
    expect(psbStreamCursorName(shape({ name: undefined }))).toBeNull();
    expect(psbStreamCursorName(shape({ name: 123 as unknown as string }))).toBeNull();
    expect(psbStreamCursorName(shape({ name: ' XTerm ' }))).toBe('XTerm');
  });
});

describe('psbStreamCursorKeyword（映射语义与 PSB `@psb/shared stream-cursor.ts` 逐条一致）', () => {
  it('同一形状两端同一 CSS：PSB shared 测试的四类验收场景（I-beam / pointer / resize / loading）', () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ['xterm', 'text'],
      ['text', 'text'],
      ['vertical_text', 'vertical-text'],
      ['hand1', 'pointer'],
      ['hand2', 'pointer'],
      ['pointer', 'pointer'],
      ['pointing_hand', 'pointer'],
      ['right_side', 'ew-resize'],
      ['left_side', 'ew-resize'],
      ['sb_h_double_arrow', 'ew-resize'],
      ['top_side', 'ns-resize'],
      ['bottom_side', 'ns-resize'],
      ['bottom_right_corner', 'nwse-resize'],
      ['top_left_corner', 'nwse-resize'],
      ['top_right_corner', 'nesw-resize'],
      ['bottom_left_corner', 'nesw-resize'],
      ['wait', 'wait'],
      ['watch', 'wait'],
      ['progress', 'progress'],
      ['left_ptr_watch', 'progress'],
      ['half_busy', 'progress'],
    ];
    for (const [name, keyword] of cases) {
      expect(psbStreamCursorKeyword(shape({ name })), name).toBe(keyword);
    }
  });

  it('X11 常见别名与「名字本身就是 CSS 关键字」的项', () => {
    const table: ReadonlyArray<readonly [string, string]> = [
      ['default', 'default'],
      ['left_ptr', 'default'],
      ['arrow', 'default'],
      ['top_left_arrow', 'default'],
      ['crosshair', 'crosshair'],
      ['cross', 'crosshair'],
      ['tcross', 'crosshair'],
      ['cell', 'cell'],
      ['sb_v_double_arrow', 'ns-resize'],
      ['fd_double_arrow', 'nwse-resize'],
      ['bd_double_arrow', 'nesw-resize'],
      ['fleur', 'move'],
      ['move', 'move'],
      ['openhand', 'grab'],
      ['grab', 'grab'],
      ['grabbing', 'grabbing'],
      ['not_allowed', 'not-allowed'],
      ['forbidden', 'not-allowed'],
      ['crossed_circle', 'not-allowed'],
      ['no_drop', 'no-drop'],
      ['help', 'help'],
      ['question_arrow', 'help'],
      ['whats_this', 'help'],
      ['zoom_in', 'zoom-in'],
      ['zoom_out', 'zoom-out'],
      ['col_resize', 'col-resize'],
      ['row_resize', 'row-resize'],
      ['all_scroll', 'all-scroll'],
      ['context_menu', 'context-menu'],
      ['copy', 'copy'],
      ['alias', 'alias'],
      ['dnd_copy', 'copy'],
      ['dnd_move', 'move'],
      ['dnd_link', 'alias'],
      ['dnd_no_drop', 'no-drop'],
      ['zoom-out', 'zoom-out'],
      ['col-resize', 'col-resize'],
      ['vertical-text', 'vertical-text'],
    ];
    for (const [name, keyword] of table) {
      expect(psbStreamCursorKeyword(shape({ name })), name).toBe(keyword);
    }
  });

  it('容错：大小写、首尾空白、连字符/空格当 `_`（与共享核心归一化顺序相同）', () => {
    expect(psbStreamCursorKeyword(shape({ name: ' XTerm ' }))).toBe('text');
    expect(psbStreamCursorKeyword(shape({ name: 'Left-Ptr' }))).toBe('default');
    expect(psbStreamCursorKeyword(shape({ name: 'bottom-right-corner' }))).toBe('nwse-resize');
    expect(psbStreamCursorKeyword(shape({ name: 'left-side' }))).toBe('ew-resize');
    expect(psbStreamCursorKeyword(shape({ name: 'vertical text' }))).toBe('vertical-text');
    expect(psbStreamCursorKeyword(shape({ name: '  left_side  ' }))).toBe('ew-resize');
  });

  it('未知 / 缺 name / 空白 name → default（箭头），绝不回退 none', () => {
    expect(psbStreamCursorKeyword(shape({ name: 'some_unknown_cursor' }))).toBe('default');
    expect(psbStreamCursorKeyword(shape({ name: 'sb_h_double_arrow_typo' }))).toBe('default');
    expect(psbStreamCursorKeyword(shape({ name: 'made_up_cursor' }))).toBe('default');
    expect(psbStreamCursorKeyword(shape({ name: '' }))).toBe('default');
    expect(psbStreamCursorKeyword(shape({ name: undefined }))).toBe(
      DEFAULT_PSB_STREAM_CURSOR_KEYWORD,
    );
    expect(DEFAULT_PSB_STREAM_CURSOR_KEYWORD).toBe('default');
    for (const name of ['', 'some_unknown_cursor', 'sb_h_double_arrow_typo']) {
      expect(psbStreamCursorKeyword(shape({ name }))).not.toBe('none');
    }
    for (const keyword of PSB_STREAM_CURSOR_CSS_KEYWORDS) {
      expect(keyword).not.toContain('url(');
      expect(keyword).not.toContain('data:');
    }
  });

  it('映射表是 PSB 共享核心的只读副本：64 条别名 / 36 个关键字，逐条得到对应关键字', () => {
    expect(Object.keys(PSB_STREAM_CURSOR_KEYWORD_BY_X11_NAME)).toHaveLength(64);
    expect(PSB_STREAM_CURSOR_CSS_KEYWORDS.size).toBe(36);
    for (const [x11Name, keyword] of Object.entries(PSB_STREAM_CURSOR_KEYWORD_BY_X11_NAME)) {
      const mapped = psbStreamCursorKeyword(shape({ name: x11Name }));
      expect(mapped, x11Name).toBe(keyword);
      expect(PSB_STREAM_CURSOR_CSS_KEYWORDS.has(keyword), `${x11Name} → ${keyword}`).toBe(true);
      expect(mapped).not.toContain('url("data:image/png');
      expect(mapped).not.toContain('data:image');
    }
  });

  it('形状不合法 → null（对应共享核心 remoteStreamCursorCssOf 的非法形状分支）', () => {
    expect(psbStreamCursorKeyword(shape({ width: 65 }))).toBeNull();
    expect(psbStreamCursorKeyword(shape({ height: 0 }))).toBeNull();
    expect(psbStreamCursorKeyword(shape({ xhot: 33 }))).toBeNull();
    expect(psbStreamCursorKeyword(shape({ yhot: -1 }))).toBeNull();
    expect(psbStreamCursorKeyword(shape({ serial: -1 }))).toBeNull();
    expect(psbStreamCursorKeyword(shape({ imageBase64: 'not base64!' }))).toBeNull();
    expect(psbStreamCursorKeyword(shape({ imageBase64: '' }))).toBeNull();
    expect(psbStreamCursorKeyword(shape({ xhot: 32 }))).toBeNull();
    expect(psbStreamCursorKeyword(shape({ imageBase64: 'a"b)c' }))).toBeNull();
    expect(psbStreamCursorKeyword(null as unknown as PsbStreamCursorShape)).toBeNull();
  });

  it('输出永远是纯 CSS 关键字：不含 url() / data URL（宿主风格，不用远端位图）', () => {
    const allNames = [
      ...Object.keys(PSB_STREAM_CURSOR_KEYWORD_BY_X11_NAME),
      'text',
      'zoom-in',
      'made_up_cursor',
      '',
    ];
    for (const name of allNames) {
      const keyword = psbStreamCursorKeyword(shape({ name }));
      if (keyword === null) throw new Error(`合法形状不应返回 null：${name}`);
      expect(PSB_STREAM_CURSOR_CSS_KEYWORDS.has(keyword)).toBe(true);
      expect(keyword).not.toContain('url(');
      expect(keyword).not.toContain('data:image/png');
      expect(keyword.includes(' ')).toBe(false);
    }
  });
});
