# 验收标准测试结果（v1 + v2）

> 遵循本地开发测试限制：**未运行任何访问 `youtube.com` 或真实大模型接口的自动化脚本**；所有纯逻辑、状态机、存储策略、导出格式与本地 Mock HTTP 集成均通过 Vitest 单元测试验证，依赖真实 YouTube 页面 / Chrome 138+ 本地模型 / 真实 API Key 授权弹窗的项目均标为 **待人工验证**，并已写入 [MANUAL_TEST.md](./MANUAL_TEST.md) 供逐项手工核验。

---

## 第二版验收标准（15 项）

| 编号 | 验收项 | 状态 | 验证方式与说明 |
| --- | --- | --- | --- |
| 1 | 大模型单批失败时，其余句子仍显示“翻译中”，失败批次可点击重试 | **通过（单测） / 真实页面待人工验证** | `tests/spa-and-provider.test.ts` 验证非致命单批失败（`NETWORK_ERROR`）不中断后续批次、仅对失败批次返回 `retry()` 且重试只请求该批，连续 2 次 `TIMEOUT` 升级为致命错误；`panel.ts` 仅在 `fatal` 时清空“翻译中”，失败批显示可点击的“翻译失败，点击重试” |
| 2 | 同一视频第二次打开时不请求 YouTube 字幕接口（读缓存）；7 天后过期重新拉取；超过 300 条按最久未使用淘汰 | **通过（单测） / 真实页面待人工验证** | `tests/timedtext-cache.test.ts` 验证缓存命中更新 `lastAccessedAt`、超过 7 天自动过期删除、超限按 LRU 淘汰；`tests/spa-and-provider.test.ts` 验证 `YouTubeTranslationProvider` 命中 `timedtext_cache` 时不请求 YouTube；`content/index.ts` 原文轨道同样先查 `timedtext_cache` |
| 3 | CC 关闭时打开视频，画面上看不到字幕闪烁，CC 按钮状态不变；结束后用户原来的 CC 状态和轨道不变 | **待人工验证** | `src/page-hook/index.ts` 已改为优先被动拦截 → 直连 → 隐藏容器并仅调用 `loadModule('captions') + setOption`，默认不点击 CC 按钮，仅全部失败时才兜底点击，并在 `finally` 恢复原 CC 状态与轨道；新增 `debugMode` 开关记录方式但不打印完整 URL/pot。需在真实 YouTube 页面人工观察（见 `MANUAL_TEST.md`） |
| 4 | 升级到第二版后，第一版留下的翻译缓存、查词缓存和离线词典仍然可用，不需要重新导入 | **通过（单测） / 真实页面待人工验证** | `tests/timedtext-cache.test.ts` 验证 `applyDbUpgrade`（`DB_VERSION` 1→2）仅增量创建 `timedtext_cache` 与 `vocab`，不删除、不清空任何 v1 store（`translations` / `word_lookups` / `ecdict` / `ecdict_lemmas` / `meta`）；`clearUserCaches()` 保留离线词典与生词本 |
| 5 | 画面双语字幕开启后视频底部显示当前句原文和译文，与侧栏高亮同步；普通、剧场、全屏模式都正常 | **待人工验证** | `src/content/overlay.ts` 挂载在 `#movie_player` 内部 Shadow DOM，共享侧栏句子与译文映射、“仅原文”模式隐藏译文行、未译完不显示“翻译中”；真实播放器的普通/剧场/全屏视觉效果需人工验证（见 `MANUAL_TEST.md`） |
| 6 | 控制栏出现时覆盖层上移不挡进度条；句间空白时隐藏 | **通过（部分单测） / 真实页面待人工验证** | `tests/overlay.test.ts` 验证 `findStrictSentenceAtTime` 在句间空白返回 `null` 触发隐藏以及位置夹逼 `[4%, 75%]`；`overlay.ts` 通过 `MutationObserver` 监听 `#movie_player` 的 `.ytp-autohide` 类自动上移避让控制栏，真实页面控制栏联动待人工验证 |
| 7 | 覆盖层上悬停、点击、拖选查词都正常；点击覆盖层不会让视频暂停或全屏 | **待人工验证** | `overlay.ts` 复用侧栏的 `HoverLookupController`、拖选/Shift+点击逻辑与 `LookupPopover`（全屏下自动挂入 `document.fullscreenElement`），并在覆盖层容器阻止 `click`/`dblclick`/`mousedown`/`mouseup`/`pointerdown` 冒泡到播放器；真实页面交互待人工验证 |
| 8 | 关闭后 YouTube 原生字幕恢复显示 | **待人工验证** | `overlay.ts` 开启时仅注入 `#yt-sub-hide-native-captions` CSS 隐藏 `.ytp-caption-window-container`（不修改 CC 设置），关闭或离开 `/watch` 时移除该 `<style>` 标签；真实页面恢复效果待人工验证 |
| 9 | 收藏后浮层显示已收藏，侧栏和画面字幕里该词有下划线；`went` 能匹配收藏的 `go` | **通过（单测） / 真实页面待人工验证** | `tests/vocab.test.ts` 验证 `matchesSavedVocab('went', new Set(['go'])) === true`、`studies → study`、`buildVocabKey` 同词不同句分条存储；`popover.ts` 实现 `☆ 收藏` / `★ 已收藏` 切换，`panel.ts` 与 `overlay.ts` 同步刷新 `.word.is-vocab` 橙色下划线 |
| 10 | 生词本页面能搜索、删除；“回到视频”跳到正确视频和时间 | **通过（单测） / 真实页面待人工验证** | `tests/vocab.test.ts` 验证 `filterVocabItems` 与 `buildVideoJumpUrl`（`https://www.youtube.com/watch?v=<id>&t=<sec>s`）；`dist/vocab.html` 已打包完成，支持倒序列表、搜索、单删/批量删除、例句 TTS 发音与跳转，页面交互待人工验证 |
| 11 | 导出的 CSV 用 Excel 打开中文不乱码；含逗号、引号、换行、以 `=` 开头的内容都正确；TSV 能导入 Anki | **通过（单测） / Excel·Anki 实测待人工验证** | `tests/vocab.test.ts` 严格验证 CSV UTF-8 BOM（`\uFEFF`）、10 列中文表头、RFC-4180 逗号/双引号/换行转义、`= + - @` 前置单引号防公式注入，以及 Anki 2 列 TSV（制表符与换行安全转义） |
| 12 | `A/D/S/R/Q` 功能正确；在 YouTube 搜索框和评论框里打字时不触发 | **通过（单测） / 真实页面待人工验证** | `tests/playback-controller.test.ts` 验证 `A/D/S/R/Q` 大小写映射、修饰键忽略、设置关闭时忽略，以及 `INPUT`/`TEXTAREA`/`contenteditable` 焦点下不触发 |
| 13 | 单句循环和自动暂停在句尾准确停住，不多播出下一句开头（误差在 0.15 秒内） | **通过（单测） / 真实页面待人工验证** | `tests/playback-controller.test.ts` 验证基于 `video.requestVideoFrameCallback`（不支持退回 `requestAnimationFrame`）在 `end - 0.04s` 精确触发循环/暂停，暂停即停止监测，自动暂停后按空格播放顺畅进入下一句不再重复暂停 |
| 14 | 循环开启时点击别的句子，循环跟到新句子 | **通过（单测） / 真实页面待人工验证** | `tests/playback-controller.test.ts` 验证循环开启时执行下一句/手动跳句后 `trackedIdx` 立即切换至新句并在新句结尾循环 |
| 15 | 第一版全部单元测试继续通过；`npm run typecheck && npm test && npm run build` 全部通过 | **通过** | TypeScript 0 错误；Vitest **14 个测试文件、72/72 项测试全部通过**（含全部 v1 回归测试）；Vite 成功输出完整 `dist/`（含 `vocab.html`） |

---

## 第一版及增量功能验收记录摘要

| 分类 | 验收项 | 状态 | 说明 |
| --- | --- | --- | --- |
| v1 #1/#2/#3/#5/#6 | 人工字幕、ASR 合并、无字幕提示、进度条联动、仅原文/双语切换持久化 | **通过** | v1 Chrome 实测 + 本地单元测试均通过 |
| v1 #9/#10/#11/#13 | 点击查词不冲突跳转、拖选/Shift+点击词组、离线词典 261ms 即时查词与词形还原、浮层自动暂停恢复 | **通过** | v1 Chrome 实测 + 本地单元测试均通过 |
| v1 #4/#7/#8/#12 | SPA 连续切换、YouTube 自动翻译、大模型翻译与缓存/错误 Key、多义词 `bank` 语境释义 | **单元通过 / 待人工验证** | 逻辑与本地 Mock 测试全部通过，真实环境核验步骤已收录至 [MANUAL_TEST.md](./MANUAL_TEST.md) |
| v1.1 悬停查词与查词容错 | 350ms 悬停不暂停视频、300ms 移入宽限、查词来源跟随面板、15s/60s/20s 超时、大模型失败回退离线、切词不卡加载态 | **单元通过 / 待人工验证** | `tests/hover-lookup.test.ts`（8 项）、`tests/lookup-routing.test.ts`（5 项）、`tests/llm-integration.test.ts`（5 项）全通过 |
| v1.2 Chrome 内置翻译 | Chrome 138+ Translator API、语言映射、下载进度、串行优先调度与缓存、查词附加行 | **单元通过 / 待人工验证** | `tests/chrome-translator.test.ts`（9 项）全通过，首次模型下载步骤已收录至 [MANUAL_TEST.md](./MANUAL_TEST.md) |
| v1.3 YT 字幕块对齐 | YT 模式按 `json3` event 边界切句 + `tStartMs` ±60ms 精确对齐 + ASR <70% 退回重叠 | **单元通过 / 待人工验证** | `tests/aligner.test.ts`（6 项）+ `tests/screenshot-case.test.ts`（1 项）全通过 |

---

## 最新本地检查记录

- 命令：`npm run typecheck && npm test && npm run build`（零外网访问）
- 结果：
  - `tsc --noEmit`：通过（0 错误）
  - `vitest run`：**14 个测试文件、72 项测试全部通过**
  - `node scripts/build.mjs`：通过，生成可直接加载的 `/Users/ge/youtube-subtitle-extension/dist`（含 `manifest.json`、`options.html`、`popup.html`、`vocab.html` 与 `assets/`）
