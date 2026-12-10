# YouTube 双语字幕侧栏（Chrome / Edge 浏览器扩展 v2）

在 YouTube 视频播放页（`/watch`）右侧推荐栏顶部嵌入一个基于 Shadow DOM 的双语字幕侧栏，并支持视频画面底部双语覆盖层、生词本与学习播放控制：

- **字幕获取与本地缓存**：自动获取人工字幕与自动生成字幕（`fmt=json3`）；CC 关闭时优先通过静默播放器 API 获取（避免画面闪烁）；原文与 YouTube 译文 `json3` 自动缓存至 IndexedDB（7 天有效期、最多 300 条 LRU 淘汰），大幅减少对 YouTube 字幕接口的重复请求。
- **三种翻译来源（统一接口）**：
  - **YouTube 自动翻译**（默认，免配置）：按原始字幕块（`json3` event）边界切句并记录 `tStartMs`，将译文按 `tStartMs`（±60ms 容差）精确匹配拼接；若 ASR 轨道精确匹配率低于 70%，整轨自动退回时间重叠对齐。
  - **Chrome 翻译（内置本地模型，免费、无需 Key，需 Chrome 138+ 桌面版）**：直接调用页面窗口内置的 Chrome Translator API 串行逐句翻译，优先翻当前播放位置附近并缓存至 IndexedDB；首次使用某语言对时提示下载模型并显示“下载模型 xx%”；不支持的浏览器自动禁用并标注“需 Chrome 138+”。
  - **大模型接口**（OpenAI 兼容 `/chat/completions`）：优先翻译当前播放位置附近批次、附带前后文、JSON 按句 ID 回填、解析失败自动重试一次、结果持久化至 IndexedDB；非致命单批失败时其余句子保持“翻译中”，失败批次标为“翻译失败，点击重试”支持单批重试。
- **画面双语字幕（视频覆盖层）**：
  - 挂载在 `#movie_player` 内部 Shadow DOM，普通、剧场、全屏模式均正常显示，与侧栏高亮和翻译实时同步。
  - 开启时仅通过 CSS 隐藏 YouTube 原生字幕（不修改 CC 设置），关闭后立即恢复；播放器控制栏弹出时自动上移不挡进度条，句间空白时自动隐藏；支持上下拖动调节位置并记忆；支持悬停/点击/拖选查词（全屏下浮层自动挂载至全屏元素内），且不触发播放器点击暂停或双击全屏。
- **即点 / 悬停 / 拖选查词**：
  - 使用 `Intl.Segmenter` 按词切分（兼容英文及中日文等无空格语言）。
  - **悬停查词**（默认开启，可在设置页关闭）：停留约 350ms 自动弹出释义浮层（不暂停视频），移开后提供 300ms 宽限期可移入浮层点发音；切至另一词自动取消上一次查询并关闭旧加载态浮层。
  - **点击 / 拖选查词**：支持单击、同句拖选词组与 `Shift+点击` 选词组；浮层固定显示至点击外部或按 `Esc`，可按设置自动暂停与恢复播放。
  - **查词来源跟随面板翻译来源**：YT 模式纯走内置离线词典（ECDICT 27,891 词条 + 27,448 条词形映射）；Chrome 模式以离线词典为主并附加 `Chrome 翻译：xxx`（离线未收录时以 Chrome 翻译作为释义）；大模型模式结合整句返回语境释义 + 常用释义（15 秒超时，失败自动回退离线词典并提示原因）。
- **生词本与导出**：
  - 查词浮层支持 `☆ 收藏` / `★ 已收藏`，按“词小写 + 例句 hash”存储至 IndexedDB，侧栏与画面字幕中自动以醒目下划线标出已收藏词（支持词形还原匹配，如收藏 `go` 会标出 `went`）。
  - 独立 `vocab.html` 生词本页面（可从侧栏顶栏 `★`、扩展弹窗、设置页打开）：支持倒序浏览、搜索、单删/批量删除、例句朗读、“回到视频（带时间戳）”、导出 **UTF-8 带 BOM 的 Excel CSV**（防公式注入与完整转义）以及 **Anki 2 列 TSV**。
- **学习播放控制与快捷键**：
  - 侧栏内置上一句、重播、下一句、单句循环、每句自动暂停控制按钮，并使用 `requestVideoFrameCallback`（不支持时退回 `requestAnimationFrame`）在播放时精确检测句尾（暂停时自动停止监测）。

---

## 播放快捷键

仅在 YouTube 视频页（`/watch`）生效，焦点在搜索框、评论框或任意输入框 / `contenteditable` 元素中时自动忽略，不覆盖 YouTube 原生快捷键；可在设置页一键开关。

| 按键 | 功能 |
| --- | --- |
| `A` | 跳到上一句开头 |
| `D` | 跳到下一句开头 |
| `S` | 从当前句开头重播 |
| `R` | 单句循环开/关（点击别的句子或按 `A`/`D` 时循环自动跟到新句） |
| `Q` | 每句自动暂停开/关（句尾自动暂停，按空格或 `D` 继续） |

---

## 安装步骤（加载已解压的扩展程序）

本仓库已包含完整源码与打包产物 `dist/`，可直接加载使用：

1. 打开 Chrome 或 Edge 浏览器，在地址栏输入 `chrome://extensions`（Edge 为 `edge://extensions`）。
2. 开启右上角的 **开发者模式（Developer mode）**。
3. 点击 **加载已解压的扩展程序（Load unpacked）**，选择本项目的 `dist/` 目录：
   ```text
   <项目目录>/dist
   ```
4. 打开任意带字幕的 YouTube 视频页（`https://www.youtube.com/watch?v=...`），右侧推荐栏顶部即可看到 **双语字幕** 面板。

### 从源码重新构建与测试

```bash
cd <项目目录>
npm install
npm run typecheck
npm test
npm run build
```

> 如需重新从完整版 `ecdict.csv` 生成离线词典子集，可执行 `python3 scripts/build_ecdict_subset.py <ecdict.csv路径>`。
>
> 仓库另保留了 `scripts/verify_e2e.mjs` 供后续手动调试使用（通过 Chrome CDP 加载 `dist/` 访问真实 YouTube 视频页）。注意该脚本会直接请求 YouTube，高频运行可能触发 YouTube HTTP 429 频率限制，仅建议按需手动执行，不纳入常规 `npm test`。

---

## 大模型配置说明

大模型为**可选功能**；不配置时默认使用 **YouTube 自动翻译 + 内置离线词典（ECDICT）**（或 Chrome 138+ 内置翻译）。

1. 点击字幕面板右上角的齿轮图标（⚙），或点击浏览器扩展栏图标 → **打开设置页**。
2. 在 **大模型接口配置（OpenAI 兼容）** 区域填写：
   - **接口地址（Base URL）**：如 `https://api.openai.com/v1`、`https://api.deepseek.com/v1`、`https://openrouter.ai/api/v1` 或本地 Ollama `http://localhost:11434/v1`（自动补全 `/chat/completions`）。
   - **API Key**：对应服务商的密钥。
   - **模型名**：如 `gpt-4o-mini`、`deepseek-chat` 等。
3. 点击 **保存并授权域名**（浏览器会弹出对应接口域名的可选网络权限授权弹窗，点击允许即可），可点击 **测试连接** 验证配置。
4. 在字幕面板顶部工具栏或设置页将翻译来源切换为 **大模型翻译** 即可生效。

### 隐私与数据存储

- **API Key 仅保存在本机 `chrome.storage.local`**，不同步、不写入日志、不发送到所填接口以外的任何地址。
- 用户偏好（显示模式、目标语言、翻译来源、查词暂停、悬停查词、调试开关、画面字幕开关/字号/透明度/位置、快捷键开关、循环/句停开关）保存在 `chrome.storage.sync`。
- 字幕缓存、翻译缓存、查词缓存、内置离线词典与生词本保存在扩展域 IndexedDB（`DB_VERSION = 2`，v1→v2 升级仅增量建表，完整保留 v1 已有缓存与词典）。设置页“清除缓存”会清空字幕/翻译/查词缓存，但**保留离线词典与生词本**。

---

## 目录结构

```text
youtube-subtitle-extension/
├── public/
│   ├── manifest.json              # Chrome MV3 清单（MAIN world hook + optional_host_permissions）
│   ├── icons/                     # 扩展图标 (16/48/128 PNG)
│   └── assets/
│       └── ecdict-common.json     # 内置 ECDICT 离线常用词子集（27,891 词条 + 27,448 词形映射）
├── scripts/
│   ├── build.mjs                  # Vite 多入口打包脚本（IIFE content/page-hook + ES SW + options/popup/vocab）
│   ├── build_ecdict_subset.py     # 从 ECDICT CSV 生成精简离线词典 JSON
│   ├── generate_icons.py          # PNG 图标生成脚本
│   └── verify_e2e.mjs             # 可选手动 Chrome CDP 调试脚本（会访问 YouTube，可能触发 429，需手动执行）
├── src/
│   ├── shared/
│   │   ├── types.ts               # 共享 TypeScript 类型与消息协议
│   │   ├── constants.ts           # 语言列表、分句阈值、超时与缓存常量、默认配置
│   │   ├── storage.ts             # chrome.storage.sync / local 封装与 URL 规范化
│   │   ├── hash.ts                # 确定性哈希与缓存/生词键构造
│   │   ├── segmenter.ts           # json3 解析、按句切分/按字幕块边界切分、Intl.Segmenter 切词
│   │   ├── aligner.ts             # YouTube 自动翻译按 tStartMs (±60ms) 精确对齐与 ASR 重叠退回
│   │   ├── lemmatizer.ts          # 英文不规则变化表与形态学词形还原
│   │   └── vocab.ts               # 生词词形匹配、搜索过滤、Excel CSV（BOM+防注入）与 Anki TSV 导出
│   ├── page-hook/
│   │   └── index.ts               # MAIN world 脚本：拦截 timedtext、无闪烁获取字幕、MAIN world Translator RPC
│   ├── background/
│   │   ├── index.ts               # Service Worker 消息路由、AbortController 取消、生词本与缓存接口
│   │   ├── db.ts                  # IndexedDB v2 封装（translations/word_lookups/timedtext_cache/vocab/ecdict/meta）
│   │   ├── ecdict.ts              # 离线词典懒导入 IndexedDB、首次即时查询与词形还原查词
│   │   ├── lookup.ts              # 查词来源路由（跟随 translationSource、独立缓存与大模型失败回退离线）
│   │   └── llm.ts                 # OpenAI 兼容 /chat/completions 客户端（分批翻译、超时控制、重试、语境查词）
│   ├── content/
│   │   ├── index.ts               # YouTube SPA 生命周期与总控制器（侧栏/覆盖层/播放控制/查词/生词本）
│   │   ├── bridge.ts              # 与 MAIN world 和 Background 的类型安全通信桥（含 20s 兜底超时）
│   │   ├── chrome-translator.ts   # Chrome 138+ 内置 Translator API 管理器
│   │   ├── hover-controller.ts    # 悬停查词状态机（350ms 延迟、300ms 宽限、拖选抑制、防旧加载态卡死）
│   │   ├── playback-controller.ts # 学习播放控制（A/D/S/R/Q、requestVideoFrameCallback 句尾循环与句停）
│   │   ├── providers.ts           # 统一 TranslationProvider 接口（YouTube / Chrome / 大模型含单批重试）
│   │   ├── styles.ts              # Shadow DOM 隔离样式（侧栏 + 浮层，自适应 YouTube 浅/深色主题）
│   │   ├── panel.ts               # Shadow DOM 侧栏面板
│   │   ├── overlay.ts             # Shadow DOM 视频画面双语覆盖层（含控制栏避让与上下拖动定位）
│   │   └── popover.ts             # Shadow DOM 查词浮层（含全屏挂载、收藏按钮、TTS 发音）
│   ├── options/                   # 扩展设置页
│   ├── popup/                     # 扩展工具栏弹窗
│   └── vocab/                     # 生词本独立页面（vocab.html）
├── tests/                         # Vitest 本地单元与集成测试（15 个测试文件，85 项测试）
├── dist/                          # 可直接加载到 chrome://extensions 的打包产物
├── LICENSE                        # MIT 许可证
├── THIRD_PARTY_NOTICES.md         # 第三方开源数据（ECDICT）版权与许可说明
├── README.md
├── VERIFICATION.md                # v1 / v2 验收标准逐条测试结果
└── MANUAL_TEST.md                 # 人工测试操作清单
```

---

## 已知限制

1. **YouTube `pot` 参数、HTTP 429 频率限制与 CC 按钮兜底**：
   - YouTube 的 `/api/timedtext` 接口（尤其是带 `tlang` 的自动翻译请求）常要求 `pot` 令牌，高频请求或无登录态 IP 可能触发 **HTTP 429**。本扩展已增加 7 天本地字幕缓存（`timedtext_cache`）以大幅减少请求次数。
   - 当用户关闭 CC 时，扩展按顺序尝试：① 复用被动拦截到的响应；② 直连拉取；③ 隐藏字幕容器后仅调用播放器 `loadModule('captions') + setOption('captions','track',...)` 静默获取（不点击 CC 按钮，无闪烁）。仅当上述三种方式均未能拿到字幕时，才会最后兜底触发一次 CC 按钮并立即恢复原状（极端情况下按钮状态可能极短暂闪烁一次）。可在设置页开启“开发者调试日志”在控制台查看实际命中的获取方式（不打印完整 URL 或 `pot`）。
2. **Chrome 内置翻译要求与限制**：
   - 依赖 **Chrome 138+ 桌面版** 内置 Translator API（仅在页面 Window 上下文运行）。首次使用某语言对需在用户交互中触发本地模型下载，不支持的语言对会提示切回 YT 自动翻译或大模型。
3. **YT 自动翻译按字幕块断句**：
   - YouTube `tlang` 按原始 `json3` 字幕块逐块翻译。为确保原文与译文严格对应、不发生半句串位，“YT 自动翻译”来源下严格按字幕块边界合并断句，个别行可能包含一句半或两句；切至“Chrome 翻译”或“大模型翻译”后会在本地即时切换为按句切分。
   - 为方便英语学习者跟读，单行字幕目标上限约为 12 词 / 6 秒（优先在从句标点或连词处断行）；在“YT 自动翻译”模式下，单个超长字幕块（`json3` event）无法在块内拆分。
   - 升级后由于字幕断行策略变更，此前已缓存的“大模型翻译”或“Chrome 翻译”视频会重新翻译一次以匹配新的分段。
4. **离线词典范围**：
   - 内置离线词典为 ECDICT 英译中常用词子集（27,891 词条 + 常见动词短语），仅覆盖英文查中文。生僻词、专有名词或非英语词汇建议使用 Chrome 翻译或配置大模型查询。
5. **第二版范围外功能**：
   - 不包含听力遮挡练习模式、按词频难度标注单词、字幕文件导出、Netflix 等其他网站支持、Firefox 适配与移动端支持。

---

## 许可证

- 本项目源码采用 [MIT 许可证](./LICENSE) 开源。
- 内置离线词典数据（`public/assets/ecdict-common.json`）筛选自开源英汉词典项目 [ECDICT](https://github.com/skywind3000/ECDICT)（MIT 许可证），详细来源与许可证原文请见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。
