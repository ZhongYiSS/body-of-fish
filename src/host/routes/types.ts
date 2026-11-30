/**
 * 路由应答类型（从 src/host/index.ts 搬出来，给 ./routes/* 一起用）。
 *
 * 干什么：一次业务调用的作答——JSON / 纯文本 / 一个文件 / 「不用答」。
 * 什么时候用：任何 handlePetRoute 及其分支模块的返回类型。
 * 什么时候别用：别在浏览器端 / 渲染端引它——那是宿主侧契约，渲染端有自己的 DTO。
 * 常见坑：`kind: 'none'` 只在「调用方已经断开」时出现，消费方要把它当收尾、不当错误。
 *
 * WebServer 注册与桌面 Helper 管道共用同一契约，消费方各自落盘（硬约束：浏览器/桌面行为严格对齐）。
 */
export type RouteResult =
  | { kind: 'json'; status: number; obj: unknown; headers?: Record<string, string> }
  | { kind: 'text'; status: number; body: string }
  | { kind: 'file'; file: string; contentType: string }
  /** 无需应答：调用方在挂起等待期间已断开（见 /playback 的等待分支）——消费方直接收尾，不写 */
  | { kind: 'none' };
