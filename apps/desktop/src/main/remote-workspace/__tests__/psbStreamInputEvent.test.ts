import { describe, expect, it } from 'vitest';

import {
  PSB_STREAM_INPUT_KINDS,
  PSB_STREAM_INPUT_MAX_FRAME_BYTES,
  validatePsbStreamInputEvent,
} from '../../../shared/psb-workspace-admin';

function keydownOfFrameBytes(totalBytes: number): Record<string, unknown> {
  const base = JSON.stringify({ kind: 'input', event: { kind: 'keydown', pad: '' } });
  return { kind: 'keydown', pad: 'x'.repeat(totalBytes - base.length) };
}

describe('PSB 串流输入事件校验', () => {
  it('允许协议里的每一种 kind，并原样返回事件（不做字段裁剪）', () => {
    for (const kind of PSB_STREAM_INPUT_KINDS) {
      const event = { kind, x: 1, y: 2, button: 0, key: 'a', code: 'KeyA', deltaX: 0, deltaY: 1 };
      const validation = validatePsbStreamInputEvent(event);
      expect(validation, `${kind} 应被接受`).toMatchObject({ ok: true });
      if (validation.ok) expect(validation.event).toBe(event);
    }
  });

  it('拒绝非对象与未知 kind（外层 {kind:input} 混进来也算未知）', () => {
    for (const raw of [null, undefined, 'pointermove', 42, [], [{ kind: 'pointermove' }]]) {
      expect(validatePsbStreamInputEvent(raw).ok).toBe(false);
    }
    const outerKind = validatePsbStreamInputEvent({ kind: 'input', event: {} });
    expect(outerKind).toMatchObject({ ok: false });
    if (!outerKind.ok) expect(outerKind.reason).toContain('event.kind must be one of');
  });

  it('完整帧 4096 字节放行，4097 字节拒绝（限制的是整帧而不是内层对象）', () => {
    const exact = validatePsbStreamInputEvent(
      keydownOfFrameBytes(PSB_STREAM_INPUT_MAX_FRAME_BYTES),
    );
    expect(exact.ok).toBe(true);

    const over = validatePsbStreamInputEvent(
      keydownOfFrameBytes(PSB_STREAM_INPUT_MAX_FRAME_BYTES + 1),
    );
    expect(over).toMatchObject({ ok: false });
    if (!over.ok) expect(over.reason).toContain(String(PSB_STREAM_INPUT_MAX_FRAME_BYTES));
  });

  it('不可 JSON 序列化的事件被拒绝（不是先转发再失败）', () => {
    const cyclic: Record<string, unknown> = { kind: 'pointermove' };
    cyclic['self'] = cyclic;

    expect(validatePsbStreamInputEvent(cyclic)).toMatchObject({ ok: false });
  });
});
