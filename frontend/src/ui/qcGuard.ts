// 质检触发护法纯函数（案例二 regenGuard 的世代序号抽纯同款）：
// createGenerationGuard —— 双击防重的判定核。请求发出前 begin() 领号，
// 晚到旧响应按 `current !== myId` 静默丢弃（不写状态行、不重建报告）。
// AbortController 带副作用留在 main.ts 编排层，此处不碰 fetch。
// 纯逻辑零三方依赖：不触 Math.random / Date.now / DOM，vitest node 环境可测。
//
// 为什么判定只看序号不看错误类型（案例二 review M3 指纹）：qcClient 把 fetch
// reject（含调用方 abort）归一成 QcError('NETWORK')，与真断链在错误层不可区分
// ——catch 后靠错误形状判「是不是被自己取消」是禁止姿势，序号是唯一真相。

export interface GenerationGuard {
  /** 开启新世代：作废所有先前世代的响应资格，返回本次世代号。 */
  begin(): number;
  /** 该世代号是否仍是当前世代（false = 晚到的旧响应，调用方必须丢弃且不写状态）。 */
  isCurrent(id: number): boolean;
}

/**
 * 世代序号守卫：拖放上传与样本按钮共用同一条质检管线，任何一次新触发
 * begin() 即作废在途旧请求的响应资格——双击/连点样本按钮只有末轮落盘。
 */
export function createGenerationGuard(): GenerationGuard {
  let current = 0;
  return {
    begin(): number {
      current += 1;
      return current;
    },
    isCurrent(id: number): boolean {
      return id === current;
    },
  };
}
