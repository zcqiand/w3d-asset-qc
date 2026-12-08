import { describe, it, expect } from 'vitest';
import { createGenerationGuard } from './qcGuard';

// 双击防重纯函数（案例二 regenGuard 同款抽纯）：请求发出前 begin() 领号，晚到旧
// 响应按 `current !== myId` 静默丢弃不写状态。判定只看序号不看错误类型——
// qcClient 把 abort 归一成 QcError('NETWORK')，与真断链在错误层不可区分（M3 同禁）。
describe('createGenerationGuard', () => {
  it('begin 使先前世代失效，isCurrent 只认最新世代', () => {
    const guard = createGenerationGuard();
    const first = guard.begin();
    expect(guard.isCurrent(first)).toBe(true);

    const second = guard.begin();
    expect(guard.isCurrent(first)).toBe(false); // 旧世代已被作废
    expect(guard.isCurrent(second)).toBe(true);
    expect(second).toBe(first + 1);
  });

  it('双击防重：质检进行中再触发领新号，第一轮响应晚到被序号丢弃不写状态', () => {
    const guard = createGenerationGuard();
    const written: string[] = [];

    // 面板主循环同款形状：响应到达先验序号，非当前世代直接丢弃不写状态
    function applyResponse(myId: number, label: string): void {
      if (!guard.isCurrent(myId)) return; // 旧响应：静默丢弃
      written.push(label);
    }

    const first = guard.begin();
    const second = guard.begin(); // 双击：第二轮领号，第一轮在途请求被作废

    applyResponse(first, '旧报告'); // 第一轮响应晚到
    applyResponse(second, '新报告');

    expect(written).toEqual(['新报告']); // 只有当前世代写入
  });

  it('多轮并发只留末轮：第三轮领号后前两轮响应全部丢弃', () => {
    const guard = createGenerationGuard();
    const first = guard.begin();
    const second = guard.begin();
    const third = guard.begin();

    expect(guard.isCurrent(first)).toBe(false);
    expect(guard.isCurrent(second)).toBe(false);
    expect(guard.isCurrent(third)).toBe(true);
  });
});
