# contracts —— 看 / 想 / 说 的稳定层

这份目录只放**类型**，不放逻辑。三个引擎（`see/`、`mind/`、`say/`）只允许 import 这里，
不许 import 具体实现；新增功能也不许改这里的形状——要改，得先说清为什么，因为外部程序认的就是这一层。

## 三个模块各管什么

| 模块 | 管什么 | 不管什么 | 扩展方式 |
|---|---|---|---|
| 【看】`see/` | 拿到消息：屏幕、陪伴、耳朵、聊天输入、桥、菜单 | 不理解内容、不调模型 | 新写一个 `Sensor` |
| 【想】`mind/` | 拼 system、读历史、调模型、取消、去重 | 不知道屏幕怎么截、不知道声音怎么放 | 新写一个 `MindProvider` |
| 【说】`say/` | 优先级、打断、同一句别说两次 | 不知道模型是什么 | 新写一个 `Mouth` |

## 加一个功能要动哪里

1. 新的输入（例：剪贴板监控）：`see/sensors/clipboard.ts` 实现 `Sensor` → `boot/` 注册一行。
2. 新的模型渠道（例：某家新 API）：`mind/providers/xxx.ts` 实现 `MindProvider` → `boot/` 注册一行。
3. 新的出口（例：QQ 群、音箱）：`say/mouths/xxx.ts` 实现 `Mouth` → `boot/` 注册一行。

**引擎一行都不用改。** 如果发现某功能必须改引擎，说明契约缺了东西，先补契约再说。

## 引擎之间的边界

```
Sensor ──SenseEvent──▶ 【看】引擎（定级/去重/排队）──▶ 【想】引擎（拼 system/调 provider）
                                                              │
                                                              ▼
                                                    【说】引擎（仲裁/打断）──▶ Mouth × N
```

中间传的东西只有两种：`SenseEvent`（进来）和 `Utterance`（出去），都在 `pipeline/types.ts` 里，
形状不许随意改（5 级优先级、session、kind 都是哥哥 11-17 拍过的）。
