# Tech Radar — 開發指南

> 每日一次**晨報**（台灣時間約 06:00）自動追蹤近一週最受關注、新崛起的 GitHub repo（**榜單：AI / 前後端** 兩領域）與相關技術討論（**新聞：AI 為主，兼及 DevOps / 後端 / 前端**）。**榜單與新聞的領域集合刻意不同**——榜單的 DevOps 已於 2026-07-15 移除（實測歸類正確率 0、訊號量級過低，見 §3.2 註），新聞的 DevOps 配額與來源不受影響。晨報固定推**精選至多 15 則對開發者最重要的新聞**（以 AI 為主，重要度優先於熱度；每則精煉為繁中標題 ≤70 字＋內容 ≤500 字）；repo 榜單變化則**每七天**推一次（與「本週增星」這把七日尺對齊），**只呈現自上次以來的變化**，並為**新進榜與竄升**的 repo 附上 **250 字以內的繁體中文簡介**，透過 Discord 推播到你的手機。純自用、全免費、走 Spec-Driven Development（GitHub Spec Kit + Claude Code）。

---

## 0. 設計摘要與關鍵決策

| 面向       | 決策                                                                                                   | 理由                                                                                    |
| ---------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| 執行環境   | **GitHub Actions 排程 workflow**                                                                       | 純排程任務（1 次/日）不需要常駐伺服器。Actions 免費、零維運、內建 secrets 與 cron。     |
| 排程       | Actions `schedule:` 每日晨報**雙 cron**（主排 + 補跑，UTC）；榜單每七天一次（由程式依狀態計時，門檻 162h）        | Actions cron 可能延遲/跳過，雙 cron + 狀態 guard 保證每日恰一次；非即時任務可容忍延遲。 |
| 星星暴增   | 讀 **GitHub Trending weekly 的「stars this week」** + Search API `created:>7天`                        | GitHub 官方替你算好一週星星增量，**不必自存快照與 day-over-day 對比**。                 |
| 變化追蹤   | 持久化「上次推播榜」快照，每七天 diff 出**新進 / 竄升 / 下降**（掉出榜靜默）                                       | 「只看變化」的核心；七日尺配七天節奏，兩次比較的視窗不重疊，且不洗版。                  |
| 新聞晨報   | 每日精選至多 **15 則**（AI 為主，DevOps/後端/前端預設合計 ≤5、動態放寬），每則**繁中標題 ≤70 字＋內容 ≤500 字**：**結構性去重（target-URL 正規化）→ 門檻 → 單次 LLM 依「開發者重要性」策展** | 控制資訊量、防通知疲勞；**依對開發者的重要性排序（非熱度）**，重要度優先於數量；新聞每日僅 1 次 LLM。                                              |
| 新聞來源   | **單一設定檔集中管理**（`news-sources.ts`），分三層：Tier 1 高訊號聚合 / Tier 2 高精準一手 / Tier 3 選配實驗                | 增刪修來源只改設定檔、不動 pipeline code；用一手來源（releases/官方公告）換掉低訊噪比聚合源。 |
| repo 簡介  | 首次進榜時抓 README → Gemini 產 ≤250 字簡介 → **按 repoId 快取（獨立於榜單快照）**                     | 只生成一次，省額度、內容穩定；跌出榜再進榜也不重生成，且天然只介紹「有變化」的 repo。   |
| 狀態存放   | **commit 到獨立 `state` 分支的 `state/board.json`**（榜單快照 + 簡介快取 + 已推新聞紀錄）               | 「只看變化」需要跨執行的狀態；committed JSON 零外部依賴，順帶替排程保活（§2.1）；獨立分支使 bot commit 不混入 `develop`/`main` 開發歷史（§2.2、§8）。 |
| 推播       | **Discord Channel Webhook**（HTTP POST）                                                               | 只推播不收訊息 → 不需要 bot、gateway、Message Content Intent。                          |
| LLM        | **Gemini 免費層，依資料流分兩型號**：榜單簡介／TL;DR 用 Flash-Lite（`GEMINI_MODEL_BOARD`），每日晨報策展用 Flash（`GEMINI_MODEL_NEWS` = `gemini-3.8-flash`，2026-09-27 起帶 thinking=high；備援 `GEMINI_MODEL_NEWS_FALLBACK` = `gemini-3.5-flash-lite`；09-25～09-27 曾短暫改為 Lite 主／Lite 備援） | Lite 用量極低（七天 0～數次）；Flash 免費層 5 RPM／20 RPD（2026-09-12 AI Studio 確認），每日 1 次、含退避最多 4 次 HTTP 嘗試，餘裕充足（§2.4）。 |
| DB（歷史） | 不用                                                                                                   | MVP 不需要通用資料庫；星星歷史不自存（見 §3）。                                         |

> **NestJS 的角色**：用 `NestFactory.createApplicationContext()` 跑成一次性 CLI job（保留 DI/模組結構、不啟 HTTP server、跑完即退），完美契合 Actions。

---

## 1. 系統架構

```
  GitHub Actions（每日約 06:00 台北 · UTC cron）              Discord
  ┌────────────────────────────────────────┐               （你的私人频道）
  │ 每日 06:00 晨報 · 榜單每七天           │                     ▲
  │  checkout 程式碼分支 + checkout state 分支│                     │ HTTP POST
  │      │                                   │                     │ (embeds)
  │      ▼                                   │   Gemini API   ┌────┴────┐
  │  NestJS app context (CLI)                │──(Flash,免費)─▶│ Webhook │
  │   1. 抓當前榜單                          │                └─────────┘
  │      ├ GitHub Trending weekly            │
  │      └ GitHub Search (created:>7d)       │
  │   2. 載入上次榜單 → diff（新進/竄升/下降）│
  │   3. 對「新進榜」抓 README → Gemini 簡介  │  ← 只對變化的 repo 生成，並快取
  │   4. 抓相關討論（RSS）取變化              │
  │   5. 組「變化摘要」→ POST 到 Discord      │
  │   6. 存回 state/board.json（含簡介快取）  │  ← commit 回 state 分支（非程式碼分支）
  └────────────────────────────────────────┘
```

- 無伺服器、無通用 DB、無常駐程序。全免費、近乎零維運。
- 唯一持久狀態：`state/board.json`（榜單快照 + 簡介快取 + 已推新聞紀錄），由 workflow commit 到
  獨立的 `state` 分支（與 `develop`/`main` 的程式碼歷史解耦，§2.2）。
- 排程解耦：每日晨報只出新聞精選；repo 榜單變化每七天推一次（以 `state` 內的 `lastBoardPushAt` 計時，門檻 162h，抗漏跑/延遲）。

---

## 2. 免費 Infra 選型

### 2.1 執行環境：GitHub Actions

- **額度**：public repo 無限；private repo 每月 2,000 分鐘（每個 job 各自進位到整分鐘計費）。本 repo 目前為 public、不計分鐘，
  以下為轉 private 時的估算（依 2026-10-22 UTC 的實際 run 39870603733／39872504021）：
  - 每日排程 2 次觸發，各跑 `radar`＋`publish` 兩個 job：主排 radar 4m01s＋publish 27s → 進位 5＋1＝6 分鐘；補跑因 guard
    數十秒內結束 → 1＋1＝2 分鐘。每日約 8 分鐘、每月約 240 分鐘。
  - `test.yml`（§8.y）每次 push 跑 `test`（npm ci＋build＋test，約 1～2 分鐘）與 `audit`（不到 1 分鐘、計 1 分鐘）兩個 job
    → 每次約 2～3 分鐘；同 repo 分支開 PR 時再多一次。以每月 30 次 push 估約 60～90 分鐘。
  - 合計每月約 300～330 分鐘，遠低於限額。
- **注意**：
  - cron 是 **UTC**，尖峰時可能延遲數分鐘（偶爾更久）。摘要推播可接受。
  - 排程 workflow 在 repo **連續 60 天無活動**會被停用；每次 run 都 commit `state/board.json`
    （到 `state` 分支）即可保活——commit 到任一分支皆算 repo 活動，不限定 default branch。

### 2.2 狀態存放：`state/board.json`（獨立 `state` 分支）

- 一個 commit 的 JSON，兼顧「上次榜單快照」、「簡介快取」與「已推新聞紀錄」。體積小（數十 KB），
  且被 git 版本化是免費的歷史紀錄。
- **落在獨立的 `state` orphan 分支**（2026-07-19 起，與 `develop`/`main` 無共同祖先，只放這一個
  檔案）：`develop`/`main` 的 `.gitignore` 已排除 `state/board.json`，不再追蹤。workflow 執行時
  額外 checkout `state` 分支到子目錄取得最新狀態、餵給 app、執行後把更新結果 commit/push 回
  `state` 分支（細節見 §8）。
- **理由**：先前 `state/board.json` 直接 commit 在觸發 workflow 的分支（曾是 `develop`）上，
  每次排程執行都在開發歷史裡插入一個 `chore: update board state` bot commit，混淆
  `git log`／`git blame`，且 `develop`/`main` 分歧或合併時容易在這個高頻變動檔案上產生衝突。
  獨立分支讓程式碼歷史與自動化狀態更新完全解耦，`state` 分支的歷史可自由清理（例如未來要
  squash 舊快照）而不影響任何程式碼分支。

### 2.3 推播與串接方式：Discord Channel Webhook（三頻道分流）

本專案是「自用」，串接非常單純，**不需要前後台、帳號或訂閱系統**。2026-07-19 起改為
**三條獨立 webhook**（原單一 `DISCORD_WEBHOOK_URL` 已拆分），彼此互不共用頻道：

| 用途 | Secret 名稱 | 對應呼叫 |
|------|-------------|----------|
| 每日晨報 | `DISCORD_NEWS_WEBHOOK_URL` | `NewsSegmentService` → `discord.send(payload, 'news')` |
| GitHub repo 榜單 | `DISCORD_BOARD_WEBHOOK_URL` | `BoardSegmentService` → `discord.send(payload, 'board')` |
| 告警訊息 | `DISCORD_ALERT_WEBHOOK_URL` | 所有 `postFailureAlert`／`bestEffortFailureAlert`／`postTestEmbed`（來源失敗、推播失敗、pipeline 未預期錯誤、workflow 層級補送告警） |

設定步驟（每條 webhook 各做一次）：

1. 在 Discord 建一個自己的伺服器與對應頻道（可以是同一伺服器下三個頻道，或分開的伺服器）。
2. 頻道設定 → 整合 → Webhook → 新增 Webhook，複製 **Webhook URL**（格式 `https://discord.com/api/webhooks/{id}/{token}`）。
3. 把這個 URL 放進 GitHub Actions Secrets（依上表對應的 secret 名稱），**不要進 repo**。
4. job 依訊息類型 POST 含 `embeds` 的 JSON 到對應的 URL 即完成推播。

也就是說——**「開一個頻道、拿到它的 webhook URL、寫進對應 secret」就等於訂閱了**，沒有輸入框/訂閱鈕/後台這回事。要停止收某一類推播，把該 secret 移除或清空即可（三者互相獨立，互不影響）。注意 webhook URL 本身即是憑證：**持有它的人就能對該頻道發文**，務必當機密保管、別公開貼出。

### 2.4 LLM：Gemini 免費層

- **依資料流分兩個型號**（`src/llm/llm.types.ts`），共用同一把 `GEMINI_API_KEY` 與同一套退避／錯誤分類，log 一律帶型號以利對帳。
  決策理由與沿革（09-02 全走 3.7-flash 撞限、09-12 分流、09-25 一度主備皆 Lite、09-27 退回並開 thinking、10-06 否決改 Lite 為主）
  見 **[ADR 0001](adr/0001-curation-model-flash-primary-lite-fallback.md)**；本節只寫現況。

  | 用途 | 型號 | 免費層配額 | 說明 |
  |------|------|-----------|------|
  | 榜單簡介、榜單日 TL;DR | `gemini-3.5-flash-lite`（`GEMINI_MODEL_BOARD`，`generate()` 預設） | 約 15 RPM／1,000 RPD | 每新進 repo 一生一次並快取；穩定態七天 0～數次呼叫；不帶 thinking |
  | 晨報策展（主） | `gemini-3.8-flash`（`GEMINI_MODEL_NEWS`）＋ `thinkingLevel: high` | **5 RPM／20 RPD**（2026-09-12 AI Studio 確認） | 每日 1 次；退避最多 4 次 HTTP（10s／20s／40s＋jitter，約兩分鐘內）仍在 5 RPM 下，對 20 RPD 有 5 倍餘裕；**本機手動執行吃同一份 RPD** |
  | 晨報策展（備援） | `gemini-3.5-flash-lite`（`GEMINI_MODEL_NEWS_FALLBACK`）＋ `thinkingLevel: high` | 同第一列 | 主型號擲 `LlmError`（429／503 耗盡、型號 404、空回應、10 分鐘期限用盡 `timeout`）時以**同一 prompt 單次重試** |

  - thinking 只增加 token、不增加請求數，對 RPM／RPD 零成本。型號以 400 拒絕 thinking 參數時，`LlmService` warn 後以同一 prompt
    **不帶 thinking 重送一次**（多 1 次 HTTP、不佔退避次數），不會因設定問題走到備援與降級。用量 log 標 `thinking=high`，「思考 N」為實際思考 token。
  - 實測常態（2026-09-28～10-06）：Flash 首次呼叫多為 503 過載、九天 2 天成功，其餘退 Lite；Lite 思考 4.4～7.7k tokens、Flash 9.3～11.9k；則數皆 11～15。
    2026-10-07～10-17：Flash 11 天 8 天成功（10-10 起連 8 天），Lite 2 天，10-08 一天 Flash 回應形狀不符而降級（促成 ADR 0006）；Flash 思考 6.9～11.3k。
  - 教訓（沿用）：免費層型號 ID **可能無預警提前下架**（2026-07-19 `gemini-2.5-flash`／`2.5-flash-lite` 在公告日前回 404），`LlmService` 非可重試
    錯誤務必印實際狀態碼與訊息（`errDetail`），否則會被誤判為速率限制；Flash 與 Lite 配額不同級，換型號前先在 AI Studio 確認。
- **呼叫逾時（2026-10-27 起；決策紀錄 [ADR 0009](adr/0009-gemini-call-timeout.md)）**：每次 `generate()`（含重試與退避）有**總期限**，
  每次 HTTP 嘗試以 `abortSignal` 限時剩餘時間——策展（主、備援、解析失敗重試、補發翻譯）`NEWS_LLM_TIMEOUT_MS` = **10 分鐘**，簡介／
  TL;DR `LLM_TIMEOUT_MS` = 300 秒。期限用盡擲 `LlmError('timeout', 'hung')`；退避後（或 400 去設定重送前）剩餘不足最小重送期限
  ——策展 `NEWS_MIN_ATTEMPT_MS` = **2 分鐘**、其餘 `LLM_MIN_ATTEMPT_MS` = 30 秒——擲 `LlmError('timeout', 'budget')`。兩者皆**不在同一
  型號重試**（策展直接換備援）；429／503／其他網路錯誤在期限內照舊退避至多 4 次。簡介有熔斷：同一次執行任一則 LLM 呼叫失敗且耗時達
  2 分鐘（`INTRO_BREAKER_SLOW_MS`，含所有逾時）後，其餘未命中快取者直接降級為 description（TL;DR 不在範圍內）。
  連線層由 `LlmService` 建構時 `installGeminiDispatcher()`（`src/llm/gemini-dispatcher.ts`）換掉 Node `fetch` 的全域 dispatcher，只把
  Gemini origin 的 headers／body 逾時上限拉到 10 分鐘（undici 預設 300 秒會先砍斷），其餘 origin 不變；`NODE_USE_ENV_PROXY=1` 時不換、
  `GOOGLE_GEMINI_BASE_URL` 指向別的 origin 或以 `GOOGLE_GENAI_USE_VERTEXAI`／`ENTERPRISE`=`true` 走 Vertex 時上限不生效，兩者皆印 warn。
  最壞耗時（失敗路徑）：策展 20 分鐘（主備各一個期限），榜單日簡介＋TL;DR 約 10 分鐘；簡介慢但成功時不熔斷（已知缺口，ADR 0009），
  10 則（`PUSH_BOARD_SIZE`）最壞約 55 分鐘，由步驟逾時兜底——此時榜單與晨報皆未推出、無狀態可 commit，`:37` 補跑會重複同樣耗時；`radar.yml` 的 Run Tech Radar 步驟 `timeout-minutes: 60`，
  超過即本步失敗：Commit state（`!cancelled()` 且 run-app 未被跳過）仍落檔已推出的狀態，並送紅色告警。log 看「LLM 呼叫逾時（<型號>，期限 N 秒用盡／
  連線層逾時 UND_ERR_*）」、「退避 Nms 後剩餘期限不足 M 秒…不再重試」與「LLM 拒絕 thinking／結構化輸出設定…剩餘期限不足 M 秒，不重送」；
  策展「主型號失敗／備援重試失敗」與簡介降級的 warn 皆帶 `timeout/hung` 或 `timeout/budget`（`LlmError.label`）。`minAttemptMs` 須小於
  `timeoutMs`，否則 `generate()` 擲 `error`、不送出請求。
- **結構化輸出（2026-10-17 起；決策紀錄 [ADR 0006](adr/0006-curation-structured-output-and-salvage.md)）**：策展主、備援呼叫皆帶
  `responseMimeType: application/json`＋`responseJsonSchema`（`src/curation/curation-schema.ts`，須與 prompt 輸出規則同步），用量 log 標 `schema=json`。
  型號以 400 拒絕 thinking 或 schema 時，warn 後以**不帶這兩項設定**的純請求重送一次。
- **降級路徑（2026-09-12 起；2026-10-17 修訂）**：主型號擲 `LlmError` → 備援同 prompt 單次重試。主型號回應**解析不完整**（非 JSON、缺鍵，
  或任一則形狀不符）→ 同樣改用備援重試一次（已經是備援者不再重試）。仍不完整 → 在可解析的回應中取可用則數多者、**丟掉形狀不符的項目、
  保留其餘**；兩份皆無可用項目，才退回純程式排序的原文標題版晨報（§10）並發 Discord 紅色告警。失敗日多出的 1 次備援呼叫是同一次策展的重試、
  不是第二次策展，不違反憲章 V；成功日仍恰 1 次。解析失敗的 warn 只印壞項的鍵名與型別（缺席標「缺」）與回應字元數，不含內容。
- **看什麼**：告警頻道的 429／型號 404／「晨報策展降級」紅色 embed；Actions log 的「LLM 呼叫失敗（<型號>，status=…）」、
  「策展主型號失敗…改以備援型號」、「策展回應解析不完整」「策展回應丟棄形狀不符 N 則」、「LLM 拒絕 thinking／結構化輸出設定」（出現則
  thinking 或 schema 被型號拒絕，須另案處理）。本機測試前先看當日已用的 Flash 次數。
- ⚠️ 免費層 prompt 可能被拿去改善模型 → 本專案只送公開資料，OK。加 429 指數退避。

### 2.5 GitHub API：Personal Access Token

- fine-grained、唯讀 public repo，放 Actions Secrets（`GH_API_TOKEN`）。認證後 5,000 req/hr、Search 30/min。抓榜單 + 少量 README fetch 遠在限額內。
- ⚠️ **secret 名稱不可用 `GITHUB_` 前綴**（GitHub 保留字首，存不進去），故命名為 `GH_API_TOKEN`。

### 2.6 發佈（擴充）：GitHub Pages 靜態儀表板 + RSS/Atom

- **本 repo 為 public → GitHub Pages 免費**。可把同一次 pipeline 的產出額外發佈成一頁靜態儀表板 + 一份可訂閱的 feed，讓雷達不只鎖在 Discord。
- **僅 public 啟用**：切成 private 須自動停用發佈，且不得影響 Discord 推播。不增加任何 LLM 呼叫。完整開發重點見 **§14**。

---

## 3. 星星暴增：不自存歷史

目標是「近一週最受關注、新崛起的 repo」。用兩個免費來源讓 GitHub 幫你算好，不必自存快照：

### 3.1 主力：GitHub Trending weekly

- 讀 `https://github.com/trending?since=weekly`。**每個 repo 標了「X stars this week」**——就是你要的週增量，官方算好、零狀態。
- 無官方 API，爬 HTML（`cheerio`）。頁面結構簡單穩定；第三方服務多要錢或不穩，自爬更划算。
- **領域過濾**：Trending 只能用程式語言分頁（`/trending/python?since=weekly` 等），不能用 topic。做法：爬「全站 + 幾個高相關語言頁」（實作為全站＋ `typescript`、`javascript`、`python`、`rust`、`shell` 共 6 頁，見 `github-trending.service.ts` `TRENDING_LANGS`；無 `go` 頁），再對每個候選 `GET /repos/{owner}/{repo}` 取 `topics`，用兩領域（AI／前後端）關鍵字集合比對，命中才留。

```ts
$("article.Box-row").each((_, el) => {
  const fullName = $(el).find("h2 a").text().replace(/\s/g, ""); // "owner/name"
  const desc = $(el).find("p").text().trim();
  const lang = $(el).find('[itemprop="programmingLanguage"]').text().trim();
  const weekly = $(el).find(".float-sm-right").text();
  const starsThisWeek = parseInt(weekly.replace(/[^\d]/g, ""), 10); // ← 排名關鍵
});
```

### 3.2 補位：GitHub Search API（近 7 天新建、已很紅）

- 抓 Trending 會漏掉的「剛誕生就爆紅、尚未擠上榜」的新星：

```
GET /search/repositories?q=(llm OR rag OR agent OR gpt) created:>{今天−7天} stars:>30&sort=stars&order=desc
GET /search/repositories?q=(nextjs OR react OR svelte OR nodejs OR golang) created:>{今天−7天} stars:>20&sort=stars&order=desc
```

- 回傳是**當前總星數**，配合 `created:>7天前` 即等於「一週內誕生且已累積不少星」=「新崛起」，零狀態。

> **榜單為何沒有 DevOps 組**（2026-07-15 移除，F2 M1 驗收實測）：DevOps 榜的候選幾乎只靠 `docker` 命中，而 `docker` 是**部署方式**標籤、不是領域標籤——self-hosted 應用幾乎都貼，導致 `docker-steam-headless`（Steam 遊戲容器）、`docker-mailserver`（郵件伺服器）、`teledrive`（React+FastAPI 檔案管理器，還因 DevOps 優先序較高而被自前後端榜錯置）全數誤收，**歸類正確率 0/3**；且其週增星僅 259/136/25，對比 AI 榜的 13,195/7,129 根本排不上號。僅收窄 `docker` 不足以解決（`docker-mailserver` 真的貼了 `kubernetes`；「能跑在 k8s 上」與「是 k8s 工具」在零 LLM 的純關鍵字分類下無法區分），故直接移除領域。**此決策僅限榜單——§4 的新聞 DevOps 配額與專屬來源（至少三個，2026-09-12 起 6 個啟用）全數保留**，因為「DevOps 沒有爆紅 repo」不等於「沒有值得讀的 DevOps 消息」。

### 3.3 合併與排名

- 兩來源 union → 用 `repoId`（GitHub numeric id，抗改名）去重。
- 排序鍵：Trending 來源用 `starsThisWeek`；Search 來源用「總星數 ÷ 建立天數」近似速度（**上限為總星數**，見下）。
- 每領域各取 **top 15** 作為「當前榜單」（**追蹤深度**），交給 §5 做變化比對。**推播呈現另取「跨領域綜合 top 10」**：把兩領域 30 筆以統一尺「**估算本週增星**」合成單一排名、**保底每領域至少 2 席**，只推前 10（見 §5.2 / §5.3 / §7）。**追蹤深度（15）大於推播呈現（10）**，`RANK_JUMP_THRESHOLD` 等級的竄升/下降才有被偵測的空間。
  - **統一尺「估算本週增星」**（F2 建立於 `src/board/weekly-stars.ts`，**F3/F7 沿用同一把尺、不另發明**）：
    - Trending repo：用 `starsThisWeek`（官方週增量）。
    - Search-only repo：`min(round((總星數 ÷ max(建立天數, 1)) × 7), 總星數)`。
    - 同時在兩來源者：以 `starsThisWeek` 為準。
  - **為何有「總星數」上限**：補位只撈 `created:>今天−7天`，這些 repo 的星**全部是本週累積的**，故「本週增星」的真值上界就是總星數。無上限時 `×7` 是憑空外推——今日新建、已 300 星者會被估成 2,100，壓過官方週增星 1,800 的 Trending 龍頭，跨領域綜合 top 10 會被灌爆。`建立天數 ≤ 7` 時上限恆生效（等價於直接採計總星數）；保留 `min` 形式只為讓建立天數異常（> 7）的樣本仍走換算公式。`max(建立天數, 1)` 防除零；建立天數無法判定時視為未知、不得當作 0（等同宣稱今日新建）。
    > 此上限係 F2 實作後 code review 定案（2026-07-15），已回填 `specs/002-board-sources/spec.md` FR-005。**F3/F7 實作綜合排名時直接引用 F2 的 `weeklyStarsEstimate()`**，不得重寫一份無上限的公式。

---

## 4. 資訊來源（新聞 / 討論）

補充脈絡用。原則：**能拿 RSS/JSON 就別爬 HTML**、**盡量用「本週熱門」排序對齊週視角**、**只收「有機會改變最終精選」的來源——其餘都是維護負債**。

**領域優先序**：**AI 為重點**；其次 DevOps、後端、前端（三者在晨報中**預設合計 ≤5 則**，當日 AI 不足 10 則時放寬至 `15 − AI 則數`，見 §4.4；2026-09-25 由 3／7／10 調整）。後端只關注 **Node.js 與 Python**；前端以 **TypeScript** 為主、Vue/React 重要性最低；**CSS 技巧/教學一律不收**。DevOps 側**同一版本的系列功能文只擇最重要一篇**（2026-09-20 新增：Kubernetes v1.37 發版期間 kubernetes-blog 每日 3～4 篇功能晉升文，09-15～09-20 六天佔 54 則推播中的 11 則，`clampSourceDiversity` 每天夾掉第 3 篇仍留 2 篇；改由 prompt 要求擇一，版本正式發布公告本身仍依 (1) 收錄）。

### 4.1 來源策略：分三層，用高精準一手來源換掉低訊噪比聚合源

來源清單的關鍵不在「多元/數量」而在**精準度**：社群聚合源（Dev.to、泛用 subreddit、TechCrunch）量大而吵，最能直接命中「開發者重要性」的一手來源（release 發布、官方模型/API 公告、安全通報）反而該補上。由於最終至多 15 則是由**單次 LLM 從至多 80 則已去重候選**中挑出（§4.4），吵的來源其實污染不了輸出——但每多一個來源就多一分**維護/壞掉面**與前處理成本。判準因此很清楚：**只留有機會改變 top-10 的來源**，並分三層管理：

| 層級                  | 定位                                                                                       | 漏斗處理（§4.4）                                                 |
| --------------------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------- |
| **Tier 1 常開高訊號** | 跨領域社群聚合：穩定產出重要項目，彼此重疊剛好餵養「≥2 來源=強訊號」的交叉驗證             | 標準分數門檻與加權                                               |
| **Tier 2 高精準一手** | release 發布、官方 AI 公告、安全通報：幾乎零雜訊，直接命中第一順位重要性分類               | 無社群分數 → 不設分數門檻，天然視為強訊號                        |
| **Tier 3 選配實驗**   | 領域補充、社群風向：對 top-10 邊際貢獻低                                                    | 更高門檻、更低權重；**可隨時從清單移除，不動 code**              |

**已淘汰的來源**（訊噪比低或定位不合）：Dev.to 各 tag feed（量最大、平均重要性最低）、TechCrunch AI（商業/募資框架，正是策展要壓低的類型）、CSS-Tricks / Smashing Magazine（常青教學文，且本雷達不收 CSS 技巧）、r/webdev（吵）、r/golang、r/rust（後端改聚焦 Node.js/Python）。這些來源偶有的重要文章，會經由 HN / Lobste.rs 自然補上。

### 4.2 來源清單：單一設定檔集中管理

所有新聞來源**集中於一個設定檔**（`src/config/news-sources.ts`），pipeline 只讀這份清單抓取——**日後增刪修來源只改這個檔案，不動任何 pipeline 程式碼**。本節只保留分層設計理由與取法；**逐項清單、tier 與啟用狀態以設定檔本身與 README「目前清單」為準**（live registry），本節表格不另行逐項維護。

```ts
// src/config/news-sources.ts — 新聞來源的唯一清單（增刪修只改這裡）
export interface NewsSource {
  id: string; // 唯一鍵：抓取告警、seenNews 統計都引用它
  type: "hn-algolia" | "reddit-weekly" | "rss" | "github-releases";
  url: string;
  domain: "ai" | "devops" | "frontend-backend" | "cross"; // 前後端合併（F4 clarify 2026-07-16）；cross 由關鍵字歸類（§4.3）
  tier: 1 | 2 | 3; // 漏斗依 tier 加權（§4.4）
  enabled?: boolean; // 預設 true；先停用觀察比直接刪安全
}
export const NEWS_SOURCES: NewsSource[] = [
  /* 初始清單如下表 */
];
```

#### Tier 1 — 常開高訊號（跨領域聚合）

| 來源                       | 取法                                                                                                                                     | domain | 為什麼值得                                               |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------ | -------------------------------------------------------- |
| **Hacker News**（Algolia） | `https://hn.algolia.com/api/v1/search?tags=front_page`；週熱門用 `search?tags=story&numericFilters=created_at_i>{4天前unix}` 取高 points（2026-09-12 由 7 天改，見 §4.3） | cross  | 開發圈單一最高訊號源，含分數可排序。                     |
| **Lobste.rs 標籤 .rss**    | `https://lobste.rs/t/ai.rss`、`/t/devops.rss`、`/t/programming.rss`                                                                      | 各自   | 訊噪比比 HN 高、偏技術深度。                             |
| **Reddit r/LocalLLaMA**    | `https://www.reddit.com/r/LocalLLaMA/top/.rss?t=week`                                                                                    | ai     | 「本週實戰派在意什麼」的最佳指標，對齊週視角、免費穩定。 |
| **Simon Willison 部落格**  | `https://simonwillison.net/atom/entries/`（純文章 feed，每週約 2 篇；2026-09-12 由 `atom/everything/` 改來——原 feed 含 blogmark／quotation，連結指向 simonwillison.net 自身而非原文，URL 去重接不上，造成同一件事兩推） | ai     | AI 領域高訊號個人策展，穩定命中重要事件；重要 blogmark 的原文幾乎都同時在 HN 上，預期改 entries 不失訊號（待驗證）。代價：量體由每週十餘則降到約 2 則，AI 候選組成往一手廠商公告偏移；觀察兩週，若本來源趨近 0 且重要事件僅靠 HN 命中，再評估回退或在 fetcher 層抽 blogmark 原文 URL。 |

#### Tier 2 — 高精準一手（直接對應重要性分類）

| 來源                            | 取法                                                                                                                                                      | domain | 為什麼值得                                                                                       |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------| ------ | ------------------------------------------------------------------------------------------------ |
| **GitHub Releases feeds**       | `https://github.com/{owner}/{repo}/releases.atom`：`nodejs/node`、`python/cpython`、`microsoft/TypeScript`、`kubernetes/kubernetes`；（低權重）`vuejs/core`、`facebook/react` | 各自   | 官方、穩定、幾乎零雜訊；精準命中第一順位重要性——**新版本 / breaking change / deprecation**。     |
| **官方 AI/模型公告**            | OpenAI、Google DeepMind 官方 blog/news RSS（Anthropic 無官方 feed，`anthropic-news` 停用中）                                                                | ai     | 一手公告取代二手報導，精準抓「重大模型/API 發布」。                                              |
| **Hugging Face Daily Papers**   | `huggingface.co/papers`（規劃項，尚未納入 `news-sources.ts`）                                                                                             | ai     | AI 論文動向的高密度精選。                                                                        |
| **Hugging Face Blog**           | `https://huggingface.co/blog/feed.xml`（2026-08-04 移除、2026-09-14 以停用項列回清單、**2026-09-21 重新啟用**：新鮮度視窗已提前至標題去重前，舊文不再干擾去重；09-14 新增三來源觀察一週後 AI 入選仍平均 5.0 則） | ai     | 30 天內約 20 篇 fine-tuning／TRL／agent 實作文，候補的 (2)【技術深度內容】供給。                   |
| **AI 技術深度部落格**           | `magazine.sebastianraschka.com/feed`（Ahead of AI，約 2 篇／月）、`interconnects.ai/feed`（約 3 篇／週）（2026-09-14 新增；interconnects 於 09-21 停用：7 天 0 入選）                                   | ai     | 架構解析、開放模型與 RL 分析；2026-08-25～09-14 共 20 次晨報 AI 入選平均 3.7 則、從未達 7，AI 池多為 HN 輿論與廠商行銷，補技術深度來源優先於放寬 prompt。 |
| **Ollama 官方 blog**            | `https://ollama.com/blog/rss.xml`（2026-09-14 新增，約 2 篇／月）                                                                                          | ai     | 本地模型相關的官方發布。                                                                          |
| **GitHub Blog（AI & ML 分類）** | `https://github.blog/ai-and-ml/feed/`（2026-09-21 新增）                                                                                              | ai     | 30 天內約 10 篇工程實作文（Copilot runtime、多模型協作、降本），補 (2)【技術深度內容】，與 changelog 互補。 |
| **GitHub Changelog（Copilot 標籤）** | `https://github.blog/changelog/label/copilot/feed/`（2026-09-12 新增）                                                                               | ai     | GitHub 官方 Changelog 的 Copilot 標籤，每週約 6 篇，一手、直接命中「新工具／能力更新」。          |
| **Kubernetes 官方 blog**        | `https://kubernetes.io/feed.xml`（2026-09-12 新增；2026-09-21 起新鮮度視窗 10 天，見 §4.4 第 7 步）                                                                                                       | devops | 每週約 4 篇版本功能文章；既有 `kubernetes/kubernetes` releases 經 pre-release／patch 過濾後每月僅約 1 則，補上一手功能說明。 |

> **Tier 2 停用中的項目**：`vue-blog`（2026-09-12 停用：feed 最新一篇為 741 天前，比照同樣停用的 `web-dev` 停用觀察、非移除）。代價：前後端啟用來源自此全為 GitHub Releases feed，文章類供給改由 `cross` 來源關鍵字歸類承擔，觀察兩週後決定是否補一個前後端文章來源。逐項狀態見 README「目前清單」。
>
> **安全通報的折衷**：GitHub 至今**沒有官方整站 security advisory RSS**。最省事的做法是讓上列 `releases.atom` **兼當安全訊號**（安全修補通常伴隨 release）；日後要強化，再往清單加生態系 advisory feed 即可——只改設定檔。另外 releases feed 建議在抓取端**過濾 pre-release 與純 patch**（只留 major/minor 或安全修補），避免版本噪音灌爆候選池。

#### Tier 3 — 選配實驗（可隨時砍，不動 code）

| 來源                        | 取法                                                     | domain   | 備註                               |
| --------------------------- | -------------------------------------------------------- | -------- | ---------------------------------- |
| **The New Stack**           | `https://thenewstack.io/feed/`                           | devops   | 深度報導補充。                     |
| **Reddit r/devops**         | `/r/devops/top/.rss?t=week`                              | devops   | 社群風向。                         |
| **Reddit r/node、r/python** | `/r/node/top/.rss?t=week`、`/r/Python/top/.rss?t=week`   | frontend-backend | 對齊後端聚焦 Node.js / Python。    |
| **Reddit r/reactjs**        | `/r/reactjs/top/.rss?t=week`                             | frontend-backend | 抓前端社群風向用，低權重。         |
| **Cloudflare 官方 blog**    | `https://blog.cloudflare.com/rss/`                       | devops   | 2026-09-12 由 Tier 2 降級：2026-08-27～09-12 推播 117 則中佔 24 則（20%），且含 FedRAMP 認證、日食流量報告、blog 改用 em-dash 等公關文。實際效果：加權 100 × 0.5 = 50 排在所有 Tier 1/2 無分數候選之後，供給充足日（候選池達 50）進不了 LLM、**近似停用**，供給不足日才以 tier3 標籤進池；重要文章要靠與 HN 同 URL 合併由 HN 代表項帶入（Tier 權重乘在無分數基準分上的已知後果，同樣適用於 The New Stack、`gh-vue`、`gh-react`）。 |

> **2026-09-12 覆測：不再添加來源**。實測 30 餘個候補 feed，除上表新增的兩個外皆不合格：**量體失控**（arXiv 分類 feed 每週 273 篇、AWS ML blog 每週 20 篇行銷文、`llama.cpp` releases 版號如 `b10930` 無法解析會全數保留）、**會被 release-filter 濾光**（codex／gemini-cli 全為 alpha／nightly、claude-code 全為 patch）、或**二手／公關內容**（Latent Space、blog.google、Grafana、HashiCorp）；Anthropic 五個候選端點皆 404，維持不收。

### 4.3 實作要點

- **時間口徑**：HN 過濾**近 4 天**（`HN_WINDOW_DAYS = 4`，2026-09-12 由 7 天改）、Reddit `t=week`、GitHub trending weekly。榜單維持**週視角**（每七天推一次、只呈現差異，週增星本就是七天量）；新聞則是**每日增量**視角——pipeline 每日執行、已推者記入 `seenNews`，候選只需涵蓋「上次執行以來新出現」的內容加上少量緩衝即可。原本 HN 也用 7 天是為了與榜單對齊，但實測 7 天視窗讓同一批未入選的 HN 候選被 LLM **重複評估最多 7 次**，且 2026-09-12 候選池 50 席中 24 席為 HN、排擠其他來源；HN 熱度多在 48 小時內定型，4 天仍接得住慢熱文。Reddit 因 RSS 只提供 `t=week` 端點維持週口徑。
- **歸類與去重**：正規化成 `{ title, url, summary, source, score, domain, tier }`——`domain` 列舉為 `ai | devops | frontend-backend | cross`（**前後端合併**，F4 clarify 2026-07-16），`domain` 與 `tier` 直接取自 `news-sources.ts` 的來源設定（releases 的 nodejs/cpython/typescript/vue/react、r/node、r/python、r/reactjs 皆標 `frontend-backend`），**只有 `cross` 來源（HN、Lobste.rs programming）需要用關鍵字歸類**（前後端相關項一律歸入 `frontend-backend`）。**關鍵字只負責正向命中、不再有否決權**（2026-09-25）：無命中時依序 (a) 已與非 `cross` 來源 URL 合併者沿用該來源的設定領域；(b) 有真實社群分數且 ≥300 者以 `domain: 'cross'` 保留為「**未歸類高熱度**」候選，交 §4.4 階段 B 的 LLM 判定領域與重要性（每日名額 20，2026-09-26 由 10 調高，§4.4 第 8 步）；(c) 其餘才丟。起因：2026-09-15 Jev 發布，HN 1979 分官方公告在四天視窗內每日被歸類丟棄、晨報全程無感；重播 09-16～09-25 的 HN top 100，關鍵字歸類每日丟 72～85%、≥300 分被丟者 38～53 則，含 MiMo v2.6／OpenJev／Grok 4.7 等新模型發布——新公司、新模型的名字本來就不在任何關鍵字表裡，而「我不知道、但應該關注」正是晨報要捕捉的東西（使用者原則）；`summary` 為 feed 的摘要/描述節錄（截 ~500 字，供 §4.4 階段 B 產出 300 字內容的素材）。以 `url` 去重、以 `score`/新鮮度排序。
- 新聞同樣走「只推新出現」邏輯：記住上次推過的 url（見 §5.1 `seenNews`），只留**新出現**的討論，再交給 §4.4 漏斗篩選。

> 抓取禮貌：帶自訂 `User-Agent`、條件式請求（ETag / If-Modified-Since）、失敗退避重試。上線前逐一確認 feed URL 可用；「解析到 0 筆」要發告警（帶來源 `id`）而非無聲略過——壞掉的 feed 在 `news-sources.ts` 停用或替換即可，不動 code。

### 4.4 過濾漏斗與晨報精選（每日至多 15 則）

晨報**至多推 15 則新聞**（AI 不設量化下限、逐一評選合格皆收；DevOps/後端/前端預設合計 ≤5，若當日
AI 則數不足 10、使總數未達 15，非 AI 上限可放寬至 `15 − AI 則數`，把 AI 未用滿的名額讓給非 AI，
2026-08-04 由固定 AI≥7 改為此動態機制——實測固定下限會讓 LLM 錨定、逐日精確命中同一數字；2026-09-25
由 10／3／7 調整為 15／5／10，因未歸類高熱度通道上線後預期合格候選增加，上限是天花板不是目標、候選
不足自然少推），且以
**對開發者的重要性排序（非熱度）**；每則以**繁體中文**呈現為**標題 ≤70 字＋內容 ≤500 字**。設計
原則有三條，缺一不可：**去重要確實**（不回報一堆重複資訊）、**少花 LLM**（新聞策展每日只呼叫
Gemini 一次、不用向量檢索/embeddings）、**選重要而非選熱門**（重要度優先於分數）。

漏斗分兩段：**先用零 LLM 的結構性手段把重複與雜訊砍乾淨，最後只用一次 LLM 依重要性策展。**

#### 階段 A — 零 LLM 結構性去重與過濾（主力）

0. **來源層雜訊過濾**（2026-09-12 新增，兩者皆在第 1 步 URL 去重之前、零 LLM）：
   - **HN 舊年份尾綴**：HN 慣例在重貼舊文時於標題尾綴「(YYYY)」（尾綴後可再接零到多個 HN 格式標籤如 `[pdf]`／`[video]`，例：「A Mathematical Theory of Communication (1948) [pdf]」）；`hn-algolia.fetcher` 依注入的 `now` 比對，**該年份 12/31 距今超過 30 天才算舊文**（`OLD_YEAR_GRACE_DAYS = 30`，與非 HN 來源的 30 天新鮮度視窗同一把尺；不用「YYYY 早於當年」是因為 1 月會誤殺上年度的年度報告，例：2027-01-02 投稿的「State of JS (2026)」）。HN 豁免第 7 步的新鮮度視窗（其 `publishedAt` 是投稿時間、非原文發表日），舊文只能靠此慣例把關——2026-09-06 曾推出 7 月舊文、09-12 候選池含 2025 年文章。
   - **社群平台連結**：目標 URL 的 host 為 twitter.com／x.com／bsky.app／threads.net、常見 Mastodon 實例或符合 `mastodon.*`／`mstdn.*` pattern 者，於 `NewsIngestService.ingest()` 原始候選階段丟棄（log 名稱 `[漏斗 A] 社群平台連結過濾後`）。理由：貼文無摘要（`summary === null`）、LLM 只能憑標題判斷，且多為個人動態而非技術內容（09-12 候選池 3 則）。清單獨立為資料檔 `src/news/social-hosts.ts`，**增刪 host 只改該檔、不動過濾邏輯**（比照 `news-domain-keywords.ts`）；短網址（`t.co` 等）不解址故不列，交後段處理。**代價**：僅在 X／Mastodon 發布的一手公告（模型上線、API 變更、事故說明），若 HN 投稿指向該貼文是唯一入口，會在漏斗最前端整則消失——已知且接受，觀察兩週。**逃生門**：過濾套用於**全部來源**的候選、不限 HN；日後若在 `news-sources.ts` 新增以這些 host 為目標連結的來源，會被無聲全滅（症狀：來源解析 N 則、社群過濾後大量減少），屆時於 `social-hosts.ts` 加 allowlist 或把過濾限定於 `hn`。
1. **target-URL 正規化去重（跨來源殺手鐧）**：HN / Reddit / Lobste.rs 對同一則新聞的討論，指向的是**同一個外部連結**。因此對每則抽出其**目標 URL**（新聞本體的連結，而非討論頁 permalink）並正規化後去重：
   - 小寫化 protocol 與 host、去 `www.`、去 `#fragment`、統一結尾斜線（根路徑除外）；
   - 砍掉追蹤參數（`utm_*`、`mc_*` 前綴，以及 `ref`、`ref_src`、`fbclid`、`gclid`、`igshid`、`ncid`、`spm`、`cmpid`），其餘 query 依 key、value 排序；
   - **不解短網址／轉址**（需額外網路請求，`url-normalize.ts` 刻意不做）；殘留的 `t.co`／`bit.ly` 重複交階段 B 的 LLM 語意去重補漏。
   - 以正規化後的目標 URL 為 key 合併：**同一則跨來源只留一筆**，保留分數最高者為代表，其餘來源記入 `sources[]`（供第 4 步交叉驗證計數）。這一步不花任何 LLM，就能殺掉絕大多數跨來源重複。
2. **標題近似去重（補漏）**：沒有共同目標 URL 的情況（例如兩篇不同部落格報同一件事），用便宜的字串相似度補一刀：標題正規化（去符號、小寫、去 stop words）後算 token 集合 **Jaccard**，超過門檻（起始 ~0.6–0.7，依實際校）即視為同一則、合併。仍是零 LLM。**發表日期差 ≤ 14 天才可合併**（`TITLE_MERGE_MAX_GAP_DAYS`，2026-09-12 新增）：Jaccard 把版本號當普通 token，「Introducing ChatGPT Images 2.0」（144 天前）與「…Images 2.5」（4 天前）相似度 0.67 曾被合併、新文整則消失；HN「OpenAI Agents API」也曾與 2020 年「OpenAI API」合併並得到不實的交叉驗證加分。同一件事的多篇報導不會相差數月，故加日期差上限；候選缺日期或無法解析者維持可合併（向後相容）。比對對象是**群組的最早／最晚日期範圍**（只由有日期的成員維護、缺日期成員不清空範圍），而非當前代表項的日期：代表項會隨分數或 `sourceId` 字典序換人，若只比代表項，無日期的高分 HN 項會把群組日期抹掉、三則相似標題也能鏈式漂移出 28 天跨度。
3. **品質門檻（絕對下限）＋ tier 加權**：有社群分數者低於該 tier 門檻即丟（Tier 1 ≥100、Tier 3 ≥150、Tier 2 無門檻）。**目前只有 HN 帶社群分數**：Reddit／Lobste.rs 走 RSS、不帶分數，與 Tier 2 同樣以基準分 100 入池（原規劃的 Reddit upvotes > 300、Lobste.rs score > 20 門檻因此未實作；Tier 3 的 150 門檻目前也無來源觸發）。Tier 權重 1／1／0.5。**交叉驗證（`sources ≥ 2`）者豁免門檻**（2026-09-02）：去重代表項取分數最高者，官方文章若與一則低分 HN 投稿合併，代表項變成 HN 而被門檻連帶丟掉，與第 4 步「交叉驗證是強訊號」自相矛盾。
4. **交叉驗證加權**：第 1 步合併後 `sources.length ≥ 2`（同事件出現在 ≥2 來源）→ 視為強訊號、優先入選（通常比任何單一分數更準）。Tier 2 項目即使只有單一來源，也**天然視為強訊號**（官方發布本身即是事實確認）。
5. **榜單相關性加權**：新聞內容**提到當前 repo 榜上的專案** → 加權，讓新聞服務於「你已在追的東西」。
6. **去歷史重複**：已在 `seenNews` 出現過的目標 URL 直接排除（見 §5.1），避免跨天重複回報。**保留期 45 天**（2026-09-02 由 7 天改為 45 天）：保留期必須 ≥ 候選最久還能入池的時間，否則修剪後的舊文與從未推過的新聞無法區分。無分數來源的新鮮度視窗是 30 天、官方 feed 常把同一篇掛上數週，原本 7 天只涵蓋 HN 口徑——實測 2026-07-19～09-01 的 310 則推播中 46 則重複（15%），相鄰重推間隔 46 次有 38 次落在 7～8 天。45 天 = 30 天視窗 + 15 天緩衝（吸收 Atom `updated` 事後編修、同 URL 重新投稿 HN），單元測試斷言保留期 ≥ 新鮮度視窗。代價：`seenNews` 兩三百筆／數十 KB（原 50 筆／7 KB），每日 diff 量不變。
   **跨日標題去重（2026-10-06 新增；決策紀錄與已知限度 [ADR 0005](adr/0005-cross-day-title-dedup.md)）**：URL 比對接不上「同一事件換連結再出現」——1.3.1 上線九天內荷蘭 NixOS（dawo.community
   → 制裁報導）、Gemini 4 Argon（deepmind blog → HN 投稿）、Sonnet 5.5（Copilot changelog → HN）各重推兩次。自此推播寫回
   `seenNews` 時連同候選**原始標題**（`CuratedNewsItem.sourceTitle`，非 LLM 改寫的繁中標題）落檔；漏斗在 URL 排除已見之後，
   對近 **14 天**（`SEEN_TITLE_WINDOW_DAYS`，與當日池內標題合併的 `TITLE_MERGE_MAX_GAP_DAYS` 同一把尺——同一件事的多篇報導
   不會相差數月，也不用整個 45 天保留期以免一個月前的舊事件壓掉同名新版本）帶標題的已推紀錄做 `normalizeTitle`＋Jaccard
   ≥ 0.6（`SEEN_TITLE_JACCARD_THRESHOLD`，沿用池內門檻、保守起步）比對，命中即排除並在 log 列出「候選≈已推」配對；
   2026-10-06 前落檔的舊條目無標題、只參與 URL 比對。**已知限度**：0.6 只接得住「同一篇換連結」或措辭高度重疊的標題；
   上述三組實例以原始標題計算 Jaccard 分別為 0.23／0.43／0.40，皆低於門檻——它們是「同主題、不同報導」，是否重推
   屬語意判斷，不在零 LLM 層誤殺（同主題的新進展、深度分析仍應可入選）。若要補這一層，候補方案是把近 7～14 天已推
   標題投影進策展 prompt 讓 LLM 自行判斷「已報導過、除非有新事實」（同一次呼叫、約 +2～4k tokens），待觀察後決定。
7. **新鮮度視窗、同分決勝與同來源上限**（2026-08-04 新增、2026-09-02／09-12 修訂）：無分數候選須在 30 天新鮮度視窗內（2026-09-21 起可逐來源以 `freshnessWindowDays` 縮短、不得超過 30 天，URL 合併的候選取各來源視窗最大值；目前僅 `kubernetes-blog` 設 10 天——策展 prompt 的「同版本系列擇一」只在單日候選池內生效，v1.37 系列在 feed 掛數週，09-12～09-21 每天滴一兩篇、共推 15 篇，最晚推到發文三週多後；`publishedAt` 為原文真實發表日；HN 豁免，其 `publishedAt` 是投稿時間且 fetcher 已限近 4 天——2026-09-12 由 7 天改，見 §4.3——舊文重貼則靠第 0 步的「(YYYY)」舊年份尾綴把關）。**此視窗自 2026-09-12 起於第 1 步 URL 去重之後、第 2 步標題去重之前先套用一次**（`NewsIngestService.ingest()`；對象為合併後 `score === null` 的代表項），漏斗內同一檢查保留為結構性保險（同一判定、目前不可達）：原本只在漏斗末端套用，標題去重時封存舊文仍在場（openai-blog feed 含整站 1192 篇），會吞掉其他來源的新文章、代表項落在舊文後再被視窗整則丟掉；提前後進入標題去重的候選由約 1690 則降至約 300 則。放在 URL 去重之後而非之前，是因為 URL 精確合併不可能誤吞，且低分 HN 投稿與同 URL 官方舊文合併後的交叉驗證豁免（第 3 步）須保留。另 `collect()` 逐來源印出「解析 N 則 → 過濾後 M 則」觀測 log。排序鍵 `加權分數 ↓ → 跨來源輪流分配序 ↑ → normalizedUrl ↑`，`publishedAt` 刻意不當跨來源決勝鍵（避免發文頻率高的來源系統性勝出）。無分數候選全綁在基準分 100，改依來源分組、逐輪各發 1 則、最多 3 輪，超過 3 輪者直接剔除；**組內依發表日期降冪**決定留哪 3 則（2026-09-02 起；先前沿用全域 URL 字母序，路徑帶月份縮寫的來源會讓 `/Aug/` 長期壓過 `/Sep/`，slug 隨機者則純屬隨機）。

8. **未歸類高熱度名額**（2026-09-25 新增，`unresolvedMinScore = 300`／`unresolvedMaxCount = 20`（2026-09-26 由 10 調高），`funnel.ts`）：§4.3 以 `domain: 'cross'` 保留的「關鍵字無命中但高分」候選，須有真實分數且 ≥300，並依分數降冪只取前 20 則、其餘剔除；此步在 `convergeMax` 截斷前生效。門檻與名額的依據：重播 2026-09-16 的 HN top 100，≥300 分的未歸類候選有 53 則、多為政治／消費硬體／趣聞，不設名額會把 Tier 2／3 整批擠出候選池；它們帶真實高分、會排在所有無分數候選之前，故 `convergeMax` 同步 60 → 70。**2026-09-26 名額 10 → 20、`convergeMax` 70 → 80**（使用者決策）：入池時還分不出 (a) AI 新事物與 (b)(c)(e)，名額依分數取；上線首日 38 則合格、前 10 名皆 ≥539 分，較低分的 AI 新模型會被高分的資安／一般軟體工程／趣聞擠出池。首日 prompt 僅 6,662 tokens，多 10 則只有標題的候選約 +1k tokens。無分數的 `cross` 候選（lobsters-programming）沒有熱度可判、仍照舊丟棄。**降級路徑（`fallbackDigest`）一律排除未歸類候選**：沒有 LLM 判斷時，它們會以高分佔滿降級晨報。觀測 log：`[漏斗 A] 未歸類高熱度保留：N 則（…）；沿用合併來源領域：M 則` 與 `未歸類高熱度入池：K 則（名額 20，名額外剔除 J 則）`。

> 經過階段 A，候選收斂至**上限 80 則**（`convergeMax`，2026-08-04 由 25 → 30 → 35 → 50 逐步調高以緩解同來源上限的排擠效應；2026-09-14 由 50 → 60，因新增 3 個 AI 無分數來源共 +9 席，不調高會把 Tier 3 與低分 HN 整批擠掉；2026-09-25 由 60 → 70，因未歸類高熱度通道最多 +10 席且皆排在無分數候選之前；2026-09-26 由 70 → 80，未歸類名額 10 → 20；早期文件寫的 15～25 則已不適用），才進入唯一一次 LLM 呼叫。

#### 階段 B — 單次 Gemini 策展（每日唯一一次 LLM 呼叫）

把階段 A 的候選一次交給 Gemini（每則附 `ref 索引 / title / domain / tier / score / sources 數 / 是否命中榜上 repo / 發表天齡（2026-09-02 新增）/ summary（feed 摘要節錄，截 ~500 字）`，**不附 URL**），在**同一次呼叫**內完成三件事：

- **殘留語意去重**：Gemini 一次看到全部標題，能認出階段 A（純結構/字串）漏掉的「其實是同一件事」並丟掉——這就替代了 embeddings 想做的事，不必另建向量檢索與快取。
- **依「開發者重要性」挑至多 15 則**：明確要求 **重要 ≠ 熱門**——優先「會改變開發者怎麼做事」的內容：新工具/框架/版本釋出、breaking change、安全通報（CVE/advisory）、重大模型或 API 發布、標準與規範變動、重大 deprecation；壓低純爆紅的口水、drama、純觀點文。**分數只是提示、不是排序主鍵。** 發表天齡為軟性偏好：重要性相當時優先較新者，但天齡不改變一則內容是否重大（2026-09-02 新增，避免 LLM 把新鮮度當硬規則）。配額：**AI 不設下限與上限（2026-08-04 起，固定下限會讓 LLM 錨定）；DevOps/後端/前端預設合計 ≤5、AI 不足 10 則時放寬至 `15 − AI 則數`（2026-09-25 由 3／7／10 調整）；非 AI 同一來源 ≤2**（程式端硬驗證，見上）。非 AI 的取捨依領域優先序（§4 開頭）：DevOps 優先，後端只看 **Node.js / Python**，前端以 **TypeScript** 為主（Vue/React 重要性最低）；**CSS 技巧/教學文一律不選**。
  - **判準結構（2026-09-12 限縮）**：prompt 把「算重大、應收錄」分成三類，要求 LLM 對每則候選各自核對（絕對判準，與候選池大小無關）——(1)【官方發布】新模型／新工具／新版本或重大能力更新、breaking change、安全通報、標準變動、重大 deprecation；(2)【技術深度內容】對某工具、模型、架構、工程實務的深入評測、實作經驗、架構或效能分析、技術爭論——**技術深度是必要條件、社群熱度是加分訊號**：來自 HN／Lobste.rs／Reddit 等高信度社群且分數或討論熱度異常高，只是「開發者關注度」的正面提示，無分數的一手部落格深文只要夠有技術深度也算；反過來，熱門而非技術的內容（純觀點、drama、業界八卦）即使分數再高也不算（同日 review 指正後由【社群熱度】改名：若把高熱度當必要條件，無分數的一手部落格深文三類皆不命中、又緊鄰「無分數純觀點文」排除句，會被系統性刷掉）；(3)【影響開發者的外部事件】監管政策／法規變動、主要服務或 API 的當機／事故與其事後報告——**即使沒有技術細節也算重大**，因為直接改變開發者可用的服務或必須遵守的規則（使用者決策 2026-09-12：**監管政策與服務當機刻意不排除**）。陣列歸屬：**`officialPicks`＝(1)＋(3)、`communityPicks`＝(2) 技術深度內容**——(1) 與 (3) 都是穩定的事實紀錄，不該被會隨話題退燒的社群內容擠掉名額；prompt 並明示**同時命中 (2) 或排除清單時以 (3) 為準**，否則 HN 高分帶入的當機事故會落入 `communityPicks`、在總數截斷時被丟掉（`curation-validate.ts` 合併時固定 `officialPicks` 在前，見 `curation.types.ts` `CurationLlmResponse` docstring 與 README 工程亮點第 1 點）。回應**只能有 `officialPicks` 與 `communityPicks` 兩個鍵、不得新增其他鍵**（三類判準對兩個陣列，防 LLM 自創 `externalPicks` 放第 (3) 類；`curation-parse.ts` 對額外鍵不擲錯、只回報鍵名，由 `NewsCurationService.curate()` 以 `logger.warn` 揭露）。
  - **排除清單（不算重大、不應收錄）**：純活動／系列文預告或開場導言、純社群統計／公關類報告；廠商認證／合規公告、廠商的統計或威脅報告、行銷公關文；公司募資／估值、人事異動；訴訟／指控的提起與進行中進展不收，**已生效判決**若改變開發者可用的工具、授權或 API 則依 (3) 收錄；與軟體開發無關的趣聞（遊戲作品／玩法／移植、棋類、消費性硬體的銷售／需求／供應鏈、一般科技產業或商業新聞），即使在社群很熱門——遊戲引擎、圖形／效能等開發技術與硬體的技術評測／效能實測不在此列；低分數或無分數來源的純觀點文（有技術深度者屬 (2)）；CSS 教學。
  - **限縮緣由**：2026-08-04 把「高信度社群任何形式內容（含觀點文、評論、討論串）」列為重大後，實測推出 OpenAI 被控竊取數學家成果、三家模型同時當機、Amiga 遊戲移植 Godot、Apple Mac Mini 需求、Bloomberg／CNBC 商業報導、圍棋名手擊敗 KataGo 等「熱門非重要」內容（§12 早已警告的風險）；其中「三家模型同時當機」依新判準仍算重大，屬第 (3) 類。prompt 仍**不加任何數字錨點**（§12 anchoring 教訓）；`curation-prompt.spec.ts` 斷言三類判準與排除清單的措辭存在，並斷言配額段除上限 10 外不含任何數字。
- **未歸類候選與同題標記（2026-09-25 新增；決策紀錄 [ADR 0002](adr/0002-unresolved-high-signal-channel.md)）**：候選投影的領域欄對第 8 步保留的候選顯示「**未歸類**」，prompt 給的是**正向先驗**而非中性標記——明示這類候選「來自跨領域來源、社群熱度極高、但關鍵字歸類無法辨識其領域，正是本晨報最想捕捉的『我還不認識、但應該關注』的新事物」、「不要因為名字陌生或你不認識它就視為不重要」、「你的訓練資料也可能沒有它」，只要標題暗示新模型／新工具／新框架／新概念的發布、開源實作、評測或重大技術討論就依 (1)／(2) 收錄，並要求該則回應**回填 `domain`**（ai／devops／frontend-backend；`curation-parse.ts` 只保留合法值，`curation-validate.ts` 以之落定領域、未回填預設 `ai` 並 warn）；明顯與軟體開發無關者（政治、社會、消費硬體、趣聞、商業新聞）熱度再高也不選。另以零 LLM 的**同題群集**（`topic-cluster.ts`：`normalizeTitle` 斷詞、剔除泛用詞／三桶關鍵字／人人皆知的產品名後，同一 token 跨 ≥2 來源出現 ≥3 則；停用詞是資料、觀察到泛用詞成「群集」就補——2026-10-06 補 america／companies／community／text，2026-10-27 補 scale——代價是「Scale AI」這類以 scale 為名的公司不再成群集）在候選前綴標記「🔥同題「X」×N（M 來源）」，prompt 明示「多個來源同時討論同一陌生名詞通常代表正在崛起的新模型／工具／事件，視為比單一高分更強的正面訊號，同題候選中優先收錄最一手的一則」。實例：Jev 發布後 09-22～09-25 候選池每天 2～5 則相關候選（simonwillison、HN、reddit、lobsters、thenewstack），LLM 一則未選——單看一則陌生標題無從判斷輕重。標記文字刻意不含阿拉伯數字（§12 錨定教訓），`curation-prompt.spec.ts` 斷言之。
- **每則精煉為繁中 70/500 格式**：以繁體中文輸出**標題 ≤70 字＋內容 ≤500 字**。內容須說清楚「發生什麼事＋為什麼對開發者重要」，**只依提供的 `title` 與 `summary` 節錄改寫，不得補充來源沒有的事實**（2026-09-12 起 prompt 明文要求，含「素材不足時寫短一點、不為湊字數推測」；先前僅文件宣稱、prompt 未寫——第 (3) 類候選常只有標題無摘要，幻覺面較大）。

> 本步**只做選擇、去重與改寫摘要，不得產生或竄改連結/數字**（連結與分數一律由程式帶）。整個新聞流程對 LLM 的用量固定為「每日 1 次」，與候選數無關。

- **近期已推報導投影（2026-10-17 新增；決策紀錄 [ADR 0007](adr/0007-recent-pushed-titles-in-curation-prompt.md)）**：`recent-pushed.ts` 取 `seenNews` 近 **5 天**帶原始標題的已推紀錄（新到舊、同標題去重、每則截 60 字、最多 100 則），列在 prompt「候選標記說明」之後，明示只供比對、不得回傳；規則為「與已推報導同一件事且無新事實者不選，換連結／換來源／換角度都算重複；正式發布、新版本、事後報告、撤回或更正、已生效判決等實質新進展照常評估」。補足 ADR 0005 零 LLM 層接不住的「同一事件不同報導」（10-07～10-17 每週 ≥3 組）。同一次呼叫、約 +1.2～1.4k tokens；段落不寫天數（錨定防線）。退場：`RECENT_PUSHED_WINDOW_DAYS = 0` 即關閉。log：「策展輸入：…近期已推 N 則供比對」。
- **補位 `backfillPicks`（2026-09-26 新增，憲章 1.8.0；決策紀錄 [ADR 0003](adr/0003-backfill-and-reroute.md)）**：回應的第三陣列，只收「未歸類」候選中的 (b) 資安事件（重大漏洞、資料外洩、供應鏈攻擊）與 (c) 一般軟體工程（程式語言與執行環境、資料庫、作業系統與平台、開源專案與開發工具）。`curation-validate.ts` 在三桶精選完成非 AI 配額與總數截斷**之後**才處理，只補到 15 則、永遠排在最後，領域記為 `general`（`NewsDigestDomain`，state 的 seenNews／publish.news 列舉同步加值）、不計入非 AI 配額；名額已滿以 `backfill-full` 剔除；回應缺此鍵視為空陣列、不降級。**已歸類候選被放進補位陣列 → 回流主桶**（2026-09-27，取代原 `backfill-scope` 剔除）：補位上線首日 LLM 把 Node.js v24.21.0 LTS 發布（前後端，合格的【官方發布】）放進 `backfillPicks`，原規則把它整則丟掉、當日 7 選 → 6 推。這類項目是 LLM 已選、已改寫繁中的三桶範圍候選，放錯陣列是分類錯誤而非入選錯誤；改為視同 `communityPicks` 尾端（最低優先）併入主桶，照常走去重、來源多樣性、非 AI 配額與總數截斷（仍只在 LLM 已選集合內重排、不遞補新候選），領域沿用程式歸類、LLM 帶的 `domain` 忽略，並以一行 warn「補位陣列含已歸類候選，已回流主桶套配額」揭露。補位陣列本身仍只收未歸類候選，憲章 1.8.0 不變。另自同日起成功路徑多印一行「策展入選 N 則：[領域 來源「截短標題」]…」，不必再翻 state 分支對照推了什麼。**優先序**：未歸類候選中的 AI 新事物（a）依 (1)／(2) 放前兩陣列，永遠先於補位；補位只在則數偏低、且當日沒有更優先的內容時才生效——這是補位機制，不是主動擴大晨報範圍。起因：1.7.0 上線首日只有 7 則，未歸類 10 則中的 F-Droid 2.0、Snapdragon 支援 Linux、FBI 被駭因不在三桶而全數不選。

> 若候選不足 15 則（冷門日），就推實際數量、不用湊滿；某類別挂零也沒關係（例如某天完全沒有夠格的前後端新聞）。配額是「上限約束」不是「硬性填滿」；同理，**寧可少而重要，也不要為湊滿而塞進不重要的熱門文**。

---

## 5. 變化追蹤：榜單每七天「只看變化」

榜單推播**不重述整份榜單**，只呈現「自上次榜單推播以來的變化」，且**變化以「跨領域綜合 top 10」為視窗計算**（非各領域全榜；見 §5.2）。節奏取**七天**，理由是它必須與榜單的尺對齊：「本週增星」是**七日指標**，若三天推一次，等於拿兩個**重疊四天**的七日視窗互比——兩次快照有超過一半是同一批星星，名次移動便無法代表真實的週對週變化。七天使兩次比較的視窗剛好不重疊，「這週 vs 上週」才成立；同時週指標幾小時內幾乎不動，七天一次也不會洗版（掉出 top 10 者當次靜默、不另報，日後重回即以新進呈現）。新聞晨報則每日獨立推送（見 §4.4），與榜單節奏解耦。

> **節奏由三天改為七天（2026-07-15，F3 clarify 定案，憲章 v1.3.0）**：原訂三天，經指出「三日節奏 × 七日尺 = 重疊視窗互比」而改為七天。決策全文見 `specs/003-board-state-diff/spec.md` Clarifications Session 2026-07-15。

### 5.1 狀態結構（`state/board.json`）

```jsonc
{
  "lastBoardPushAt": "2026-07-08T22:00:00Z", // 榜單上次推播；距今 ≥162h（7 天 −6h 寬限）才再推榜單
  "lastNewsPushAt": "2026-07-09T22:00:00Z", // 晨報上次推播；距今 <~18h 則本次跳過新聞段（雙 cron 去重 + 漏跑補推，見 §8）
  "board": {
    // 只存「上次推播的綜合 top 10」（≤10 筆）；45 追蹤深度（每領域 top 15）每次執行即時重建、不落地
    "123456789": {
      // key = repoId
      "fullName": "owner/name",
      "url": "https://github.com/owner/name",
      "language": "Rust",
      "domain": "ai",
      "starsThisWeek": 8600, // 上次看到的週增星
      "rank": 1, // 上次名次
      "firstSeenAt": "2026-07-08T22:00:00Z",
    },
  },
  "intros": {
    // 簡介快取「與榜單快照分開存」：跌出榜不刪快取，重新進榜直接命中、不重生成（見 §6）
    "123456789": { "intro": "……250 字簡介……", "introAt": "2026-07-08T22:00:05Z" },
  },
  "seenNews": [
    { "url": "https://…", "seenAt": "2026-07-09T05:00:00Z", "sourceId": "hn", "sources": ["hn", "openai-blog"], "domain": "ai" }, // 帶時間戳才能按保留期修剪；sourceId（代表項）／sources（合併後全部來源，避免交叉驗證項一律記給 hn 而低估一手來源）／domain 為選用欄位（2026-09-12 新增，供月度統計；舊條目無此欄仍可載入、不回填）；title 為候選原始標題（2026-10-06 新增、選用，供近 14 天跨日標題去重，見 §4.4 第 6 步；舊條目無此欄只參與 url 比對）
  ], // 已推過的討論；載入與寫回時皆剔除 seenAt 超過 45 天者（2026-09-02 由 7 天改為 45 天，見 §4.4 第 6 步），避免陣列無限膨脹
}
```

> **狀態只存推播榜（≤10），不存追蹤深度（30）**：30 筆（兩領域 × top 15）只在單次執行的記憶體中用來挑選綜合 top 10 與偵測竄升/下降，**不寫入 `state.board`**；`state.board` 只保留「上次推播的綜合 top 10」供下次 diff（top 10 外一律當新進，故無需存其名次）。`state.intros` 亦只會有「**曾進過 top 10**」的 repo（簡介只在進榜時生成），且**跌出不清除**以利重回時命中快取——兩者都不會膨脹到 30。

### 5.2 Diff 邏輯

```ts
// 綜合 top 10：把兩領域各自的 top 15（追蹤深度）合成單一推播榜
// prevIds = 上次快照的 repoId 集合（決勝第 3 層需要，見下方 cmp）
function pickPushBoard(board, prevIds) {
  const scored = allDomains(board).map((r) => ({
    ...r,
    // 統一尺「估算本週增星」一律引用 F2 的 weeklyStarsEstimate()（src/board/weekly-stars.ts），
    // 內含「以總星數為上限」的約束——**不得**在此重寫一份無上限的 (總星數/建立天數)*7（見 §3.3）
    weeklyStars: weeklyStarsEstimate(r),
  }));
  // 四層全序決勝比較器（F3 spec FR-004，2026-07-15 定案）：
  //   weeklyStars↓ → totalStars↓ → 新進者優先(!prevIds.has(id)) → repoId↑
  // 選榜全程（保底、競爭、指派名次）一律用這一把尺——**不得**在保底處另用「熱度」等替代判準，
  // 否則同一份輸入會用到兩套尺、平手時挑出的保底與最終名次對不起來（破壞 FR-004 確定性）。
  const cmp = compareForPushBoard(prevIds);
  // 保底：每領域先取 2 席（兩領域 → 2×2=4），其餘 6 席跨領域競爭
  const floor = domains.flatMap((d) => topN(scored.filter(byDomain(d)), 2, cmp));
  const rest = topN(exclude(scored, floor), 10 - floor.length, cmp);
  return assignRanks([...floor, ...rest].sort(cmp)); // key=repoId，rank #1..#10
}

const prev = loadState().board; // 上次推播的綜合 top 10（key=repoId，rank=綜合名次）
const curr = pickPushBoard(buildCurrentBoard(), new Set(keysIn(prev))); // 30 筆 → 綜合 top 10
const T = RANK_JUMP_THRESHOLD; // = 1（F3 spec FR-010 定案，2026-07-15）：名次只要動就算變化

const newcomers = keysIn(curr).filter((id) => !prev[id]); // 🆕 進入 top 10（帶簡介）
// 掉出 top 10（在 prev、不在 curr）**當次靜默**：不推卡、不另報「跌出」；簡介快取保留（見 §6），
// 日後重回時 curr 中它又不在 prev → 自然以 newcomers（新進）呈現。故不需計算 dropped。
const climbed = keysIn(curr).filter(
  (id) => prev[id] && prev[id].rank - curr[id].rank >= T,
); // 🔺 綜合名次竄升
const declined = keysIn(curr).filter(
  (id) => prev[id] && curr[id].rank - prev[id].rank >= T,
); // 🔻 綜合名次下降
// 竄升同樣附簡介（讀快取）；下降只報名次變化
```

- **決勝規則＝四層全序（F3 spec FR-004，2026-07-15 定案）**：`weeklyStars` ↓ → `totalStars` ↓ → **新進者優先**（不在上次快照者在前）→ `repoId` ↑。第 4 層保證**任兩筆必分出高下**，故名次不依賴 `Array.sort` 是否穩定（SC-008）。兩點易踩的坑：(1) **選榜全程只能用這一把尺**——保底席次若沿用 F2 領域內的兩層排序（`weeklyStars↓, repoId↑`，見 `board-builder.service.ts`），平手時挑出的保底會與最終名次用不同標準；(2) 因第 3 層依賴上次快照，**綜合名次是「當前候選 + 上次快照」共同的函式**，同一份候選配不同快照可得到不同（但各自確定）的名次——SC-008 說的「相同輸入」指此二者皆相同。
- **`RANK_JUMP_THRESHOLD` = 1，一律比較絕對綜合名次（F3 spec FR-010，2026-07-15 定案）**：名次前進即竄升、後退即下降，兩方向對稱；**被新進 repo 擠下來的純位移照實計為下降**，不做「共同成員相對名次」等同儕比較。理由摘要——(1) 新進只會把人往下推、不可能往上推，故**絕對名次前進不可能是假的**，竄升側零誤報；(2) 卡片顯示的就是絕對名次，改用相對名次會產出「🔺 竄升 `#5 → #6`」這種數字與箭頭矛盾的卡；(3) 下降側的純位移噪音**已知且被接受**，換取實作與心智從簡（使用者決策）；(4) 與憲章 III 的張力有界——項目數恆 ≤10、下降卡不帶簡介、七天才推一次，且憲章 III 未規定門檻值；(5) T 是單一常數，實測太吵改 2/3 即可。完整決策紀錄見 `specs/003-board-state-diff/spec.md` Clarifications Session 2026-07-15。
- `newcomers` 與 `climbed` 附簡介（進 top 10 首次生成、竄升讀快取）；`declined` 只呈現名次變化；掉出 top 10 者不計入任何推播集合（靜默）。
- **留榜且名次完全未變 → 靜默**：在 `prev` 與 `curr` 皆存在（同一 `repoId`）、且綜合名次變化 `< RANK_JUMP_THRESHOLD`（T=1，故等同**名次完全不變**）的 repo，不落入 `newcomers`／`climbed`／`declined` 任一集合 → **當次不推**（**穩定留榜**，符合憲章 III「只推變化、不重述整份榜單」）。此與「掉出 top 10」同為不推、但語意不同：一個仍在榜、一個已離榜。
  > **T=1 的已知代價（非 bug，係 2026-07-15 定案時明知並接受）**：由於純位移照實計為下降，**只要當次有新進，其下所有既有成員都會各退 ≥1 名而全數成為 `declined` 卡**。因此「穩定留榜即靜默」實際只在**當次沒有任何新進**時才成立。單次卡片總數仍恆 `≤ 10`（視窗僅 10 席）、且 `declined` 不帶簡介，故不失控、不耗 LLM 額度。
- **同一性以 `repoId`（數字 id）判定**：改名／轉移擁有者不影響「是否同一 repo」，故「上次本次同一 repo」一律看 id 而非 `fullName`。
- 「rank」為該 repo 在**跨領域綜合 top 10** 的名次（`#1..#10`）；追蹤深度仍為各領域 top 15（見 §3.3）。
- **冷啟動（首次推播）**：`prev` 為空 → 綜合 top 10 全數落入 `newcomers`，直接推 **10 張帶簡介的卡片**（不採「靜默建 baseline」）。之後穩定態每七天：**帶簡介的卡（新進＋竄升）多為 0～數張**；`declined` 則因 T=1 純位移照實計入，**當次有新進時會連帶產生數張**（不帶簡介，見上）。
- **榜單日但無變化**：不必無聲，但也不用大張旗鼓——把「榜單無變化」縮成晨報裡的一行（例如「📊 榜單無變化 · AI 榜首 owner/name ⭐+8.6k」）即可；job 是否存活改由 §8 的 `if: failure()` 告警與每日晨報本身來保證。

### 5.3 推播的組成

**每日晨報（固定）**

- **📰 精選新聞**：經 §4.4 漏斗（結構性去重 → 門檻 → 單次 LLM 依開發者重要性策展）篩出的至多 15 則（AI 不設下限、逐一評選；DevOps/後端/前端預設 ≤5，AI 不足 10 則時放寬至 15−AI 則數），每則為**繁中標題（≤70 字）＋內容（≤500 字）**，說明發生什麼事、為什麼對開發者重要。

**榜單日（每七天，疊加在當日晨報前）**——一律以**跨領域綜合 top 10**（保底每領域 ≥2 席）為變化視窗，卡片 fields **標示週增星數**以呈現人氣落差：

- **🆕 新進 top 10**：repo + ⭐本週增星 + **250 字簡介**（首次生成，見 §6）。
- **🔺 竄升**：repo + 綜合名次變化（如 `#9 → #3`）+ **250 字簡介**（讀快取）。
- **🔻 下降**：只報綜合名次變化（如 `#3 → #8`），不帶簡介。
- **掉出 top 10**：**當次靜默**——不推卡、也不列「跌出」提示；簡介快取保留，**日後重回 top 10 即以「🆕 新進」呈現（帶簡介、讀快取）**。

> **卡片張數天然受控**：帶簡介的卡片＝`新進 + 竄升`，因整個視窗僅 10 席故 **≤10 張**；**冷啟動首次推播即 10 張**（全數新進）。穩定態每七天多半 0～數張。Discord 一則訊息 ≤10 embeds；榜單段（封面→卡片）與晨報段各自獨立、超過時各自依序 `chunkEmbeds` 切成多則、獨立送出，不合併（見 §7.1／§7.2，不特例處理晨報）。

---

## 6. 每個 repo 的 250 字簡介

**新進**與**竄升**的 repo 都附簡介：新進在首次進 top 10 時生成一次 ≤250 字繁中簡介並快取，竄升時直接讀快取、不重生成。下降只報名次變化、不顯示簡介；掉出 top 10 當次靜默不推。因此每個 repo 一生只會**生成一次**簡介（首次進 top 10 當下）；快取存於 `state.intros`、獨立於榜單快照，**掉出榜不清除快取**，所以「掉出後又重新進榜」以新進呈現時也直接讀快取、不重生成。

### 6.1 流程

```ts
async function ensureIntro(repo, state) {
  const cached = state.intros[repo.id]?.intro;
  if (cached) return cached; // 快取命中，省一次呼叫

  const readme = await github
    .getReadme(repo.owner, repo.name) // GET /repos/{o}/{r}/readme
    .catch(() => ""); // 無 README 就退回 description+topics
  const material = stripMarkdownNoise(readme).slice(0, 6000); // 去 badge/HTML，截斷控制 token

  const intro = await gemini.generate(introPrompt(repo, material));
  return intro; // 呼叫端寫回 state.intros[repo.id] = { intro, introAt }
}
```

> **`repo` 素材由呼叫端傳入（F5 clarify 2026-07-18）**：`intro` 服務只自行取 README，`description /
> topics / language / starsThisWeek` 等 metadata 由**呼叫端**（F7）以 `repoId` join 當次榜單抓取結果
> 後傳入——因為持久化的 `state.board` 快照**不存 description/topics**，不可從 state 讀回；F5 也不另打
> `GET /repos` 補取（省 GitHub 額度）。簡介失敗時服務回傳可區別的降級結果（帶備援 description），
> 由 F7 渲染為降級卡，失敗不寫入快取。

### 6.2 Prompt 要點

- 明確約束：**繁體中文、250 字以內、只根據提供的 README/metadata，不得杜撰功能或數字**。
- 結構建議：一句它解決什麼問題 → 核心特色 → 適合誰／使用情境。
- 帶入 `fullName / description / language / topics / starsThisWeek` 當輔助 metadata。
- 若 README 為空或極短，就以 description + topics 生成較保守的簡介，並可在簡介末標註「（資訊有限）」。

### 6.3 額度與品質

- **快取是關鍵**：只在首次**進 top 10** 生成（簡介僅推播榜成員才需要）。穩定態每七天才有 0～數個新 repo → 遠低於 Lite 免費層 RPD（§2.4）；晨報每日一次策展呼叫走 Flash（5 RPM／20 RPD，§2.4），Lite 側用量依舊極低。**冷啟動首次推播最多 10 個新進（≤10 次呼叫）**，也在免費額度內。
- README 截斷到 ~6k 字元即可涵蓋多數專案重點，控制 token 又保品質。

---

## 7. Discord 呈現與模板設計

每日晨報固定有一張**新聞精選 embed**（至多 15 則，AI 優先；超過 4,096 字元時拆成多張、單則訊息合計 ≤6,000 字元，見 §7.2）；**榜單日**（每七天）再於其前疊加榜單區塊，變化視窗為**跨領域綜合 top 10**（保底每領域 ≥2 席）——**一張榜單變化封面 + 每個新進 top 10／竄升 repo 一張卡**：封面一行式列出不需簡介的名次變化（下降），卡片留給帶 250 字簡介的新進與竄升，卡片 fields 標示**週增星數**（估算本週增星）與綜合名次，並用 embed 的 `url` 讓卡片標題可點（掉出 top 10 者當次靜默、不列於封面）。

### 7.1 embed 規格重點

| 欄位          | 上限                         | 備註                                                           |
| ------------- | ---------------------------- | -------------------------------------------------------------- |
| `title`       | 256                          | 不吃遮罩連結，但可搭配 embed 層級的 `url` 讓**標題整體變連結** |
| `url`         | —                            | 設在 embed 上 → 點標題直接開 repo                              |
| `description` | 4096                         | 放 250 字簡介綽綽有餘；吃遮罩連結、粗體、引言、清單            |
| `fields`      | ≤25，name ≤256 / value ≤1024 | 放 ⭐增星、語言、名次/領域                                     |
| 一則訊息      | ≤10 embeds                   | 榜單段（封面→卡片）與晨報段**各自獨立**依序 chunk-by-10 通用切分（`chunkEmbeds`，F7）、獨立送出，不合併（維持段間隔離）；冷啟動時榜單段自身封面＋10 卡＝11 個 embeds，一律切成多則，不特例處理晨報 |

可用 Markdown：`**粗體**`、`` `行內碼` ``、`> 引言`、`- 清單`、遮罩連結 `[文字](url)`。

### 7.2 版面：晨報新聞（每日）+ 榜單卡（榜單日）

```ts
// 榜單段與晨報段各自獨立組裝、獨立切分、獨立送出（不合併成同一個陣列/迴圈）——
// 合併會使一次 Discord 失敗同時波及兩段的 push-then-commit，牴觸段間隔離（憲章 VII、FR-013）。

// —— 榜單段（僅榜單日執行）：封面（下降）+ 新進/竄升卡 ——（掉出 top 10 靜默、不列封面）
if (isBoardDay) {
  const boardEmbeds = [];
  const line = (r) => `[${r.fullName}](${r.url})`;
  const parts = [`**本次榜單變化**\n${changeTldr}`]; // Gemini 產生的一句話變化摘要（榜單日一次，見 §10）
  if (declined.length)
    parts.push(
      "🔻 下降\n" +
        declined
          .map((r) => `${line(r)} #${r.prevRank} → #${r.rank}`)
          .join("\n"),
    );
  boardEmbeds.push({
    title: `📊 榜單變化 · ${dateLabel}`,
    description: parts.join("\n\n"),
    color: 0x5865f2, // 榜單封面藍
  });

  for (const r of [...newcomers, ...climbed]) {
    const isNew = !r.prevRank; // 新進榜無前次名次
    boardEmbeds.push({
      title: `${isNew ? "🆕" : "🔺"} ${r.fullName}`,
      url: r.url, // 點標題開 repo
      description: r.intro, // ← 250 字簡介
      color: domainColor(r.domain), // AI/前後端 各一色
      fields: [
        {
          name: "本週增星",
          value: `⭐ +${fmt(r.starsThisWeek)}`,
          inline: true,
        },
        { name: "語言", value: `\`${r.language}\``, inline: true },
        isNew
          ? { name: "領域", value: domainLabel(r.domain), inline: true }
          : {
              name: "名次",
              value: `#${r.prevRank} → #${r.rank}`,
              inline: true,
            },
      ],
    });
  }

  // 榜單段：封面＋10 卡＝11（冷啟動）已超過單則 10 embeds 上限 → 依序 chunk-by-10 切成多則。
  for (const batch of chunkEmbeds(boardEmbeds, 10)) {
    await postWebhook({ username: "Tech Radar", avatar_url: RADAR_ICON, embeds: batch });
  }
  // 全批成功才 push-then-commit（榜單快照＋lastBoardPushAt＋本次簡介同次落檔，見 §8）。
}

// —— 晨報段（每日執行）：精選至多 15 則新聞（AI 不設下限；DevOps/後端/前端預設 ≤5，AI 不足 10 則時放寬至 15−AI 則數）——
const digestEmbeds = [
  {
    title: `📡 Tech Radar 晨報 · ${dateLabel}`,
    description: newsBlock, // 至多 15 則：每則「[繁中標題 ≤70 字](url)」＋ ≤500 字內容，AI 優先排前
    color: 0xf5a623, // 晨報橙
  },
];
// 最多 15 則 ×（70+500 字）+ 連結 markdown，worst case 可達 8,500+ 字元、超過 description 4096；且多張 embed 合計會超過
// 單則訊息 6,000 字元上限 → 晨報段改用 `chunkEmbedsByBudget`（張數 ≤10 且合計 ≤6,000，2026-09-25）拆成多則訊息
// 上限；buildDigestEmbeds 以貪婪分組（greedyGroup）自動拆成多張晨報 embed，仍在晨報段自己的
// chunkEmbeds 批次內（≤10 embeds／批）。

// 晨報段獨立送出（通常 1 批，穩定態 description 未逼近上限時恰 1 個 embed）。
for (const batch of chunkEmbeds(digestEmbeds, 10)) {
  await postWebhook({ username: "Tech Radar", avatar_url: RADAR_ICON, embeds: batch });
}
// 成功才 push-then-commit（seenNews＋lastNewsPushAt 同次落檔）。
```

> 非榜單日只有一則晨報訊息；榜單日帶簡介的卡片＝「新進 top 10 + 竄升」，因視窗僅 10 席故 ≤10 張。**冷啟動日**（全數新進、10 張卡）＋封面＝**榜單段自身 11 個 embeds**、超過 Discord 單則 10 embeds 上限 → 榜單段依顯示順序切成 2 則（`chunkEmbeds`，F7），不特例處理「晨報改送第二則」——通用切分即可涵蓋，且不會漏送或整批被拒收；晨報段照常獨立送出自己的訊息，**不與榜單段合併**（維持段間隔離，任一段推播失敗不牽連另一段的 push-then-commit）。

> **`dateLabel` 取台北日期（UTC+8）**：晨報／榜單封面標題的 `· ${dateLabel}` 以 `taipeiDateLabel(now)`（`src/pipeline/layout/date-label.ts`）計算，非直接取 `now.toISOString()` 的 UTC 日期。cron 22:xx UTC ＝台北隔日 06:xx，取 UTC 日期會比讀者實際收到的日子慢一天；台灣無夏令時，固定 +8h 位移後取日期即台北當地日期。

> **多批推播非原子（已知有界缺點）**：僅榜單段冷啟動（11 embeds → 10+1）會 >1 批。逐批 `send` 若「前批成功、後批失敗」則該段不提交，下次 cron 整段重跑會**重送前批**（封面＋前 10 卡在 Discord 重複一次）。這是**刻意接受**的取捨——觸發需「冷啟動（一生一次）＋恰在批次間失敗」，機率極低；真正原子化只能壓成單則（犧牲版面／FR-010）或在 `state` 記批次 checkpoint（新增持久化狀態），皆與憲章 I（零維運）／最簡設計不成比例。詳見 `specs/007-pipeline-push/contracts/embed-split.md`。

### 7.3 呈現後大概長這樣（mock）

```
┌─────────────────────────────────────────────┐
│ 📊 榜單變化 · 綜合 top 10 · 2026-07-09         │
│ 本次榜單變化（跨領域綜合 top 10）             │
│ AI 沙箱工具爆紅進榜、GitOps 工具大幅竄升       │
│                                               │
│ 🔻 下降                                       │
│ owner/vue-thing #3 → #8                        │
│ （掉出 top 10 者當次靜默、不列出）            │
├─────────────────────────────────────────────┤
│ 🆕 owner/agent-sandbox      （標題可點）       │
│ 給 AI agent 用的並發安全沙箱。它把每個工具呼叫 │
│ 隔離在輕量 microVM 中，避免 agent 亂執行指令   │
│ 波及主機……（≤250 字）                         │
│ 本週增星 ⭐ +8.6k │ 語言 `Rust` │ 領域 🤖 AI    │
├─────────────────────────────────────────────┤
│ 🔺 owner/gitops-x           （標題可點）       │
│ 宣告式多叢集部署工具，把多個 Kubernetes 叢集的 │
│ 期望狀態集中以 Git 管理……（≤250 字，讀快取）  │
│ 本週增星 ⭐ +11k │ 語言 `Go` │ 名次 #9 → #3     │
├─────────────────────────────────────────────┤
│ 📡 Tech Radar 晨報 · 2026-07-09               │
│ 1. [AI] 某公司開源新一代推理模型（標題 ≤70 字，│
│    可點）                                      │
│    內容 ≤500 字：發生什麼事、對開發者的影響、  │
│    該注意/該做什麼……                          │
│ 2.～4. [AI] ……（同格式）                      │
│ 5. [DevOps] ……  6. [後端·Node.js] ……          │
└─────────────────────────────────────────────┘
```

> 上圖為**榜單日**（榜單區塊 + 最底晨報新聞卡）；**非榜單日**只會出現最底那張「📡 Tech Radar 晨報」新聞卡。

### 7.4 小巧思

- **區塊配色**：榜單變化封面藍 `0x5865F2`、新聞晨報橙 `0xF5A623`；卡片再依領域上色（下）。
- **領域配色（榜單卡片）**：AI `0x10A37F` / 前後端 `0xF7DF1E`，掃描更快。（榜單 DevOps `0x326CE5` 已於 2026-07-15 隨領域移除；**新聞晨報是單張橙卡、領域僅以 `[DevOps]` 等文字標籤呈現，不受影響**。）
- **敘事與數據分工**：簡介、TLDR 交給 Gemini（放 description）；增星、連結、名次由程式放（fields / 封面一行式）。就算 LLM 抽風，數字與連結永遠是真的。
- **失敗要看得到**：任一步失敗發一則紅色告警 embed，別無聲失敗。

---

## 8. 排程設定

台北 UTC+8（無夏令時），每日晨報排**兩個離峰分鐘的 cron 當補跑保險**：

| 台北  | UTC             | cron          | 角色           |
| ----- | --------------- | ------------- | -------------- |
| 04:07 | 20:07（前一日） | `7 20 * * *`  | 主排           |
| 04:37 | 20:37（前一日） | `37 20 * * *` | 補跑（漏跑時） |

> **2026-09-26 由 22:07 / 22:37 提前 2 小時**：8 月底起 Actions 排程實際觸發普遍晚約 2–2.5 小時（run 全數成功、非重試所致），晨報多在台北 08:00 後才送達。提前後預期約 06:00–07:00 送達；平台延遲縮短時可能提早到 04 點多，屬可接受。18h guard 不受影響（切換日距前次推播仍 >18h）。

> **為什麼兩個 cron？** GitHub Actions 的排程 cron 並不可靠：尖峰可延遲數十分鐘、偶爾整次被跳過。整點（`0`）尤其容易塞車，故取 `:07`、`:37` 這類離峰分鐘。晨報靠 `state.lastNewsPushAt` 做 **idempotency guard**：每次執行開頭，若「距 `lastNewsPushAt` < ~18h」就**跳過新聞段**。正常日主排推完、`lastNewsPushAt` 更新，補跑那次自動跳過（不重複推）；主排若被 Actions 跳過，補跑那次因距上次已 ~24h 而正常補推。等於**雙 cron 去重 + 漏跑補推**一次搞定，也順帶當 keep-alive。
>
> **榜單七天一次不靠 cron**，而是程式讀 `state.lastBoardPushAt`：距今 **≥162 小時**（7 天 168h 減 **6h 寬限**）才做榜單 diff 與推播，一樣抹平漏跑/延遲；一天兩跑也只會在第一次跑到時推、第二次因未到期而跳過。
>
> **為何是 162h 而非 168h**：`lastBoardPushAt` 記的是**推播完成**時間，必定晚於當次 cron 觸發時間。若取精確 168h，七天後同一班 cron 觸發時算出來恆略小於門檻而跳過，改由次一班（`:37`）或隔天補推，起算點又再往後挪——Actions cron 只會延遲不會提前，故誤差**單向累積**，節奏會從 7 天滑成 7.x 天直到跨過一整天。留 6h 寬限即可吸收延遲與雙班抖動，使節奏穩定錨在每週同一時段。比例沿用新聞每日 guard（24h 週期留 6h → 「<18h 跳過」）。
>
> ⚠️ guard 正確性依賴「成功推播後盡快把 `lastNewsPushAt` commit 回 state」。若 job 在推播成功後、commit 前失敗，補跑那次會重推一次——機率低、自用可接受；靠「推播成功後才寫入狀態、且狀態 commit 緊接在推播之後」把這個風險窗縮到最小（見 §12 狀態一致性）。
>
> **`state/board.json` 的 commit 落在獨立的 `state` 分支，不落在 `develop`/`main`**（2026-07-19
> 起）：workflow 除了 checkout 程式碼所在分支，另外 checkout `state` 分支到 `state-branch/`
> 子目錄，執行前把 `state-branch/state/board.json` 複製進工作區給 `StateStore` 讀寫，執行後只把
> 更新後的檔案複製回 `state-branch/`、在該子目錄內 commit/push——`develop`/`main` 完全不會出現
> `chore: update board state` 這類 bot commit，開發歷史與自動化狀態更新徹底解耦，也不會在
> `develop`/`main` 分歧時於這個檔案產生合併衝突。`state` 分支只放 `state/board.json` 一個檔案，
> 與程式碼歷史無關聯（orphan branch）。

```yaml
# .github/workflows/radar.yml
name: tech-radar
on:
  schedule:
    - cron: "7 20 * * *" # 04:07 台北 · 每日晨報（主排）
    - cron: "37 20 * * *" # 04:37 台北 · 補跑（主排被 Actions 跳過時遞補；靠 lastNewsPushAt guard 去重）
  workflow_dispatch:
    inputs: { dry_run: { type: boolean, default: false }, replay_date: { type: string, default: '' } } # 晨報乾跑／降級日補發，見 §8.x
permissions:
  contents: write # 為了 commit state 分支上的 state/board.json
concurrency:
  group: tech-radar # 避免手動觸發撞上排程造成 push 衝突
  cancel-in-progress: false
jobs:
  run:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
        with: { persist-credentials: false } # 此份不推送；推回狀態只在 state-branch 內
      - uses: actions/checkout@v5 # 狀態獨立分支，與程式碼歷史解耦（保留憑證，要推回 state）
        with: { ref: "state", path: "state-branch" }
      - run: mkdir -p state && cp state-branch/state/board.json state/board.json
      - uses: actions/setup-node@v5
        with: { node-version: "26", cache: "npm" }
      - run: npm ci --ignore-scripts # 不執行相依套件的 install script，見 §8.y
      - run: npm run build
      - run: node dist/main.cli.js
        env:
          GH_API_TOKEN: ${{ secrets.GH_API_TOKEN }}
          GEMINI_API_KEY: ${{ secrets.GEMINI_API_KEY }}
          DISCORD_NEWS_WEBHOOK_URL: ${{ secrets.DISCORD_NEWS_WEBHOOK_URL }}
          DISCORD_BOARD_WEBHOOK_URL: ${{ secrets.DISCORD_BOARD_WEBHOOK_URL }}
          DISCORD_ALERT_WEBHOOK_URL: ${{ secrets.DISCORD_ALERT_WEBHOOK_URL }}
      - name: Commit & push state to state 分支（rebase + 重試，失敗要響）
        run: |
          cp state/board.json state-branch/state/board.json
          cd state-branch
          git config user.name  "radar-bot"
          git config user.email "radar@users.noreply.github.com"
          git add state/board.json
          git diff --cached --quiet && echo "no state change" && exit 0
          git commit -m "chore: update board state [skip ci]"
          for i in 1 2 3; do
            git pull --rebase --autostash origin state \
              && git push && exit 0
            echo "push retry $i…"; sleep $((RANDOM % 5 + 1))
          done
          echo "::error::failed to push board state after retries"; exit 1
      - name: Notify Discord on failure
        if: failure()
        run: |
          curl -s -H "Content-Type: application/json" \
            -d '{"embeds":[{"title":"⚠️ Tech Radar 執行失敗","description":"workflow 失敗，請查 Actions log。","color":15158332}]}' \
            "${DISCORD_ALERT_WEBHOOK_URL}"
        env:
          DISCORD_ALERT_WEBHOOK_URL: ${{ secrets.DISCORD_ALERT_WEBHOOK_URL }}
```

---


### 8.x 手動觸發與晨報乾跑（2026-09-27 新增；決策紀錄 [ADR 0004](adr/0004-news-dry-run-mode.md)）

- `workflow_dispatch` 直接按下去等同排程執行：**會被 18h guard 擋住**（距上次推播不足 18h 整段跳過），
  榜單段亦受 162h 節奏約束，因此「現在想看新設定跑出什麼」不能靠純手動觸發。
- **禁止的做法**：手動改 `state` 分支的 `board.json`（退回 `lastNewsPushAt`、事後還原）——違反憲章 VI
  （狀態只經 `StateStore` 讀寫），且跑完後 `lastNewsPushAt` 落在當下，隔日排程距離不足 18h 會被 guard 擋掉，
  還原 `seenNews` 又可能讓隔日重推同一批新聞。
- **乾跑（`dry_run` 輸入 → `NEWS_DRY_RUN=1`）**：`PipelineService.runNewsDryRun()` → `NewsSegmentService.dryRun()`
  ——跳過 guard、照常 F4 抓取＋F6 策展（**會真的呼叫 Gemini、消耗當日 1 次策展配額**，Flash 為 20 RPD），
  組版後推到**告警頻道**（`DISCORD_ALERT_WEBHOOK_URL`，username 與 embed 標題皆標「乾跑」）供檢視版面；
  **不推晨報頻道、不寫 `seenNews`／`lastNewsPushAt`／`publish`、不 save、不跑榜單段**，workflow 的
  state commit 步驟與 `publish` job 一併跳過。策展入選清單、LLM 用量（含 thinking token）與回流 warn 都在
  Actions log。用途：調 prompt／型號／thinking 後立即驗證。乾跑失敗直接讓 workflow 失敗（不走 best-effort 告警）。
- **降級日補發（`replay_date` 輸入 → `NEWS_REPLAY_DATE=YYYY-MM-DD`，台北日期，隱含乾跑；2026-10-17 新增，[ADR 0006](adr/0006-curation-structured-output-and-salvage.md)）**：
  `PipelineService.runNewsReplay()` → `NewsSegmentService.replay()`——取該日 `seenNews` 中帶 `title` 的條目（2026-10-06 起才有）重建候選
  （無摘要、無分數），以 `NewsCurationService.translateForReplay()` **逐則翻譯、不重新篩選**（順序同原推播，未回者保留原文標題；
  首版沿用每日策展，10-08 實測 15 選 5、漏掉 GPT‑6／Haiku 5.5，故改為只翻譯），先送一則 warning embed 說明補發原因，再送翻譯版，全部推到
  **告警頻道**；與乾跑同樣不寫狀態、跳過 state commit 與 `publish` job。用途：策展降級日事後補一份繁中版。內容只能依標題撰寫、篇幅較短。
  觸發：`gh workflow run radar.yml --ref <branch> -f dry_run=true -f replay_date=2026-10-08`。
- 另兩個本機除錯模式不變：`NEWS_INGEST_OBSERVE=1`（只跑漏斗、不呼叫 LLM）、`PUBLISH_MODE=1`（只跑發佈段）。

### 8.y CI 測試、相依稽核與 install script（2026-10-23 新增）

決策紀錄：[ADR 0008](adr/0008-ci-ignore-scripts-and-test-workflow.md)

**`.github/workflows/test.yml`**（與每日排程的 `radar.yml` 分開）：

- **觸發**：push（`branches-ignore: [state]`——`state` 是只放 `board.json` 的 orphan 分支，沒有 `package.json`）與
  pull_request。同 repo 分支開 PR 時 push 與 pull_request 會各跑一次；專案平常在本機 `--no-ff` 合併、很少開 PR，接受這點重複。
- **權限與防護**：workflow 層 `contents: read`；checkout 皆 `persist-credentials: false`；每個 job `timeout-minutes: 10`；
  `concurrency: test-${{ github.ref }}`、`cancel-in-progress: true`（同一 ref 連續 push 只留最新一次）。
- **`test` job**：`npm ci --ignore-scripts` → `npm run build` → `npm test`。build 不可省：`main.cli.ts`、`app.module.ts`、
  各 `*.module.ts` 沒被任何 spec import，型別錯或 DI 匯入錯只有 `tsc` 抓得到；少了 build，CI 會綠、要等隔天 04:07 radar
  才失敗，當天晨報不發。
- **`audit` job**（與 `test` 並行）：`node scripts/audit-prod.cjs`（內部跑 `npm audit --omit=dev --json`），只讀 lockfile、不安裝依賴。
  high／critical 一律擋下，只放行腳本白名單內的公告（決策紀錄：ADR 0010）。只看執行期依賴
  （dev 依賴不進 `dist/`，另由升級分支處理）。
  - **既有依賴出新公告時也會紅燈**，不一定是這次 push 造成的；`audit` 與 `test` 分屬不同 job，可分辨是哪一種紅燈，
    且兩者都不影響每日晨報（不同 workflow）。
  - 處理方式：有修正版 → 開 `fix/` 分支升級（上游鎖死版本時用 `overrides`）；沒有修正版、或確認不影響本專案執行路徑
    （誤報）→ 在 `docs/plans/` 記下公告編號、判斷理由與重看時點，接受紅燈到上游修正為止。不要為了轉綠而移除這個 job
    或調高擋下的嚴重度門檻；要擴充白名單須另行裁決（ADR 0010）。
- **不併進 `radar.yml`**：理由見 ADR 0008。

**install script：一律不執行，分兩層**：

- **本機（與任何不帶旗標的 `npm ci`／`npm install`）**：`package.json` 的 `allowScripts` 把下表 4 個套件記為 `false`
  （`npm install-scripts deny`）。需 npm ≥ 11.18（`engines.npm` 已註明，`engines.node` 是 `>=26`）；
  低於 11.16 的 npm 會忽略 `allowScripts`、照常執行 script；npm 對 engines 不符只警告、不擋安裝。版本分界與理由見 ADR 0008。
  npm 11 對未被 `allowScripts` 涵蓋的 script 只警告、仍會執行（`strict-allow-scripts` 預設 false），記為 `false` 的則一律
  略過；`npm install-scripts ls` 應顯示「No packages with unreviewed install scripts.」。
- **CI**：三處 `npm ci`（`radar`、`publish`、`test`）另帶 `--ignore-scripts`，不依賴 runner 上的 npm 是否認得
  `allowScripts`；理由見 ADR 0008。

lockfile 內有 install script 的套件（2026-10-23）與不需要執行的理由：

| 套件 | 種類 | script | 為何不需要 |
| --- | --- | --- | --- |
| `@google/genai` | 執行期 | preinstall | 只有 `echo`，不做事 |
| `protobufjs` | 執行期 | postinstall | 只檢查版本格式並印警告 |
| `@parcel/watcher` | 開發（jest 30 的 `jest-haste-map`） | install | 只在帶 `--build-from-source`（`npm_config_build_from_source=true`）時才以 node-gyp 編譯，預設 no-op；各平台預編譯檔以 optional 依賴提供、只在 jest watch 模式使用 |
| `unrs-resolver` | 開發（jest 30 的 `jest-resolve`） | postinstall | 只在缺原生檔時補裝；各平台 binding（`@unrs/resolver-binding-*`）以 optional 依賴提供 |

- **前提**：jest 30 的 `jest-resolve` 需要 `unrs-resolver` 的原生檔，CI 依賴 lockfile 已含各平台 binding（含
  `@unrs/resolver-binding-linux-x64-gnu`）。在 Windows 重產 lockfile 若漏掉其他平台的 optional 套件（npm/cli#4828），
  CI 會報找不到原生 binding；重產後確認 lockfile 仍列出 linux 的 binding，缺了就刪掉 `node_modules` 與 lockfile 完整重產。
- **新增依賴帶進新的 install script 時**：`npm ci`／`npm install` 會列出「not yet covered by allowScripts」。先確認它對建置
  或執行是否必要：不需要就 `npm install-scripts deny <pkg>`，需要就 `npm install-scripts approve <pkg>`（預設寫入釘版本的
  項目），並更新上表。CI 真的需要時改成「主 checkout `persist-credentials: false`、只在推回狀態那一步帶 token」的做法，
  而不是拿掉 `--ignore-scripts`。
- **升級上表 4 個套件時**：重新核對其 install script 是否變了、是否仍不需要——`deny` 寫的是只有套件名稱的 `false`
  項目，新版本換了 script npm 也不會再提醒。相依移除或不再帶 install script 後，以 `npm install-scripts prune`
  （可先加 `--dry-run`）清掉 `allowScripts` 裡已不對應的項目。
- **不用 `.npmrc`（`ignore-scripts=true`）**：理由見 ADR 0008。
- **checkout 憑證**：只有 `radar` job 的 state-branch checkout 保留預設（該步要把 `board.json` 推回 `state` 分支）；
  `radar` 主 checkout、`publish` 的兩個 checkout、`test.yml` 的 checkout 皆 `persist-credentials: false`。

**已知限制**

- **radar／publish 裝整棵相依（含 dev）**（2026-10-23 記錄，待辦）：
  - 現況：`radar` 與 `publish` 兩個 job 各自 `npm ci --ignore-scripts`，裝的是整棵相依，包含 jest、ts-jest、typescript
    等開發依賴，再各自 `npm run build`。帶著 token 與 Secrets 的 job 裡因此多了一整棵執行時用不到的套件。
  - 改法：只在 `radar` job 裝完整相依並 build，把 `dist/` 以 `actions/upload-artifact` 傳給 `publish`；兩個 job
    執行時只裝執行期依賴（`npm ci --omit=dev --ignore-scripts`）。或另開一個不帶 Secrets 的 build job，產出 `dist/` 給兩者。
  - 為何這次不做：見 ADR 0008。

## 9. NestJS 專案結構

```
src/
├─ main.cli.ts        # createApplicationContext → 跑 pipeline → 退出
├─ pipeline/          # PipelineService（編排：每日晨報新聞；每七天榜單 diff→簡介→推播→存狀態）
├─ sources/
│  ├─ github-trending.service.ts   # 爬 trending weekly，解析 stars this week
│  ├─ github-search.service.ts     # created:>7d 新崛起 repo
│  ├─ github-readme.service.ts     # 取 README（簡介素材）
│  └─ news.service.ts              # 依 config/news-sources.ts 清單抓取（HN / Reddit / RSS / releases.atom）
├─ classify/          # ClassifyService（兩領域關鍵字/topic 歸類）
├─ news-filter/       # NewsFilterService（去重→門檻→交叉驗證→配額策展，見 §4.4）
├─ diff/              # BoardDiffService（新進/竄升/下降；掉出 top 10 靜默、不推）
├─ intro/             # IntroService（README→Gemini→快取）
├─ summary/           # SummaryService（組「本次變化」TL;DR）
├─ llm/               # LlmService（Gemini 封裝 + 退避）
├─ discord/           # DiscordWebhookService（組 embeds → POST）
├─ state/             # StateStore（讀寫 state/board.json）
└─ config/            # @nestjs/config ＋ news-sources.ts（新聞來源唯一清單，見 §4.2）
```

```ts
// main.cli.ts
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ["log", "error", "warn"],
  });
  try {
    await app.get(PipelineService).run();
  } finally {
    await app.close();
  } // 跑完即退，適合 Actions
}
bootstrap();
```

---

## 10. LLM 使用（Gemini）

- **三種呼叫**（型號分流見 §2.4）：(1) 每個**新進榜** repo 一次 250 字簡介（`GEMINI_MODEL_BOARD`，Flash-Lite；生成後快取，竄升時重用、不重呼叫）；(2) **榜單日**一段「本次變化」TL;DR（`GEMINI_MODEL_BOARD`，Flash-Lite；一句話變化摘要，放封面 embed）；(3) **每日新聞策展一次**（`GEMINI_MODEL_NEWS`，Flash；見 §4.4 階段 B）——在同一次呼叫內完成殘留語意去重 + 依「開發者重要性」挑至多 15 則 + 每則精煉為**繁中標題（≤70 字）＋內容（≤500 字）**（素材為程式帶入的 title 與 feed 摘要節錄）。
- **新聞策展固定每日 1 次、不用 embeddings**：跨來源去重主力是零 LLM 的 target-URL 正規化（§4.4 階段 A）；殘留重複交給那唯一一次策展呼叫順手處理。**不建向量檢索/embeddings**——素材小、context-stuffing 即可，一次看到全部候選標題就能做完 embeddings 想做的事。用量與候選數無關。
- **選重要而非選熱門**：策展 prompt 明講「重要 ≠ 熱門」，優先會改變開發者做事方式的內容（新工具/版本、breaking change、安全通報、重大模型/API 發布、deprecation），壓低純爆紅口水/觀點文；分數只當提示、非排序主鍵。
- **防幻覺**：prompt 明確要求「只依提供資料、不得杜撰數字/連結」；星數與連結一律由程式提供、不經 LLM（新聞策展同理，只選擇/去重/依 title+summary 改寫繁中摘要，不造連結、分數或來源沒有的事實）。
- **退避**：429 用指數退避 + jitter；單一 repo 簡介失敗不阻斷整批（該卡改顯示 description 當備援）；策展 Flash 呼叫失敗或回應解析不完整時先以 Lite 用同一 prompt 單次重試，仍不完整則丟掉形狀不符的項目、保留其餘（§2.4），兩份皆無可用項目才退回「純程式排序（分數 + 交叉驗證/tier + 榜單相關性）取前 10」當備援並發紅色降級告警，不阻斷晨報——此時每則僅有「原文標題＋連結」（無繁中 70/500 改寫），屬可接受的降級。

---

## 11. SDD × Spec Kit 落地

流程（Claude Code 作 integration）：**Constitution 全專案建立一次**；之後**每個 Feature（見 §11.2）各自走完一輪**：

```
/speckit.constitution（一次）
→ 每個 Feature：/speckit.specify → /speckit.clarify → /speckit.plan
   → /speckit.checklist → /speckit.tasks → /speckit.analyze → /speckit.implement
```

安裝：`uvx --from git+https://github.com/github/spec-kit.git specify init tech-radar`（選 Claude Code）。

### Constitution（非協商原則）

- **零常駐、零付費 infra**：以 GitHub Actions + Discord Webhook + Gemini 免費層為準。
- **不自存星星歷史**：星星增量取自 GitHub Trending 官方週增量。
- **只推變化 / 控制節奏**：榜單每七天只推與上次的差異；新聞每日晨報固定精選至多 15 則（AI 不設量化下限、逐一評選合格皆收；DevOps/後端/前端預設 ≤3，AI 不足 7 則時放寬至 10−AI 則數），**以對開發者的重要性排序（非熱度）**，每則以**繁中標題 ≤70 字＋內容 ≤500 字**呈現。寧可少而重要，不要洗版、也不為湊滿而塞不重要的熱門文。
- **新聞來源單一清單**：所有新聞來源集中於 `news-sources.ts` 並分層（Tier 1 高訊號聚合 / Tier 2 高精準一手 / Tier 3 選配）；**增刪修來源只改設定檔、不得動 pipeline code**；Tier 3 可隨時移除。領域聚焦：後端只看 Node.js/Python、前端以 TypeScript 為主、不收 CSS 技巧。
- **晨報去重要確實、且省 LLM**：跨來源去重主力為零 LLM 的 **target-URL 正規化**（＋標題近似補漏）；**新聞策展每日僅 1 次 LLM 呼叫、不引入向量檢索/embeddings**，殘留語意重複由該次呼叫順手清除。
- **晨報推播冪等**：每日晨報以 `lastNewsPushAt` 做 guard（距今 <~18h 跳過新聞段），雙 cron 只會推一次；漏跑由補跑 cron 遞補。
- **簡介必快取**：同一 repo 簡介只生成一次（快取獨立於榜單快照，跌出榜不清除）；LLM 不得產生星數/連結等事實數據（新聞策展同理，只選擇/去重不造數據）。
- **狀態單一來源**：`state/board.json` 為唯一權威狀態。
- **秘密不入庫、不入發佈物**：token / webhook URL 走 Actions Secrets；Pages 擴充（§14）僅適用 public repo，任何要發佈到 Pages 的產物（儀表板/feed）**絕不得含機密**。
- **來源隔離容錯**：任一資料源失敗不得使整條 pipeline 失敗。
- **發佈僅限 public、且不得波及推播**：Pages 發佈（§14）僅在 repo 為 public 時啟用，切成 private 須依可見性偵測**自動停用**；發佈是隔離末段，其停用或失敗**絕不得影響 Discord 推播與 state 存取**。
- **關鍵邏輯測試優先**：trending 解析、兩領域歸類、diff、**target-URL 正規化去重**、**標題近似去重（當日池內＋近 14 天跨日）**、簡介快取命中、**新聞配額（至多 15 則，AI 不設下限逐一評選；DevOps+後端+前端預設 ≤5、AI 不足 10 則時放寬至 15−AI）**、**未歸類高熱度通道（分數門檻、每日名額、降級路徑排除）**、**同題群集判定**、**70/500/250 字數上限驗證**、**來源清單 schema 驗證（`news-sources.ts`）與 tier 加權**、**晨報 idempotency guard（`lastNewsPushAt` <~18h 跳過）**、**榜單每週節奏（`lastBoardPushAt` 計時、162h 門檻）** 都要單元測試（trending HTML 用快照測試守著；策展呼叫可 mock、另測失敗時的純程式排序備援）。

### 11.1 Git 分支策略（進入開發階段後生效）

- **`main` 不直接 commit**：`main` 只接受來自 `develop` 的合併，保持隨時穩定可回溯。
- **`develop` 為整合分支**（正式開發時手動建立）：所有 Feature 分支合回 `develop`；驗證穩定後再由 `develop` 合入 `main`。
- **每個 Feature 一條分支**：一律**從 `develop` 切出**，命名沿用 Spec Kit 慣例 `NNN-feature-name`（`/speckit.specify` 建分支時，確保當前基底是 `develop`），完成該 Feature 的 implement 與驗收後合回 `develop`。
- **無例外**：排程 workflow 的 bot commit（`chore: update board state`，§8）改落在獨立的
  `state` 分支（2026-07-19 起），不再出現在 `develop`／`main` 上，故兩者皆不需要為此設例外。

### 11.2 Feature 規劃（依 SDD 進程分列，開發時依序執行）

每個 Feature 各自走完一輪 `specify → clarify → plan → checklist → tasks → analyze → implement`；**前一個 Feature 合回 `develop` 後再開下一個**，確保後續 spec 建立在已驗收的基礎上。編號即建議的分支名。

| #   | Feature 分支            | 內容                                | 對應章節           | 依賴     | 里程碑   |
| --- | ----------------------- | ----------------------------------- | ------------------ | -------- | -------- |
| F1  | `001-foundation`        | 專案骨架、狀態存取、推播通道、排程  | §2、§8、§9         | —        | M0       |
| F2  | `002-board-sources`     | 榜單來源抓取與兩領域歸類            | §3                 | F1       | M1       |
| F3  | `003-board-state-diff`  | 榜單狀態快照與變化偵測              | §5                 | F1、F2   | M2（半） |
| F4  | `004-news-ingest`       | 新聞來源設定檔與零 LLM 過濾漏斗     | §4.1–4.3、§4.4-A   | F1       | M2（半） |
| F5  | `005-repo-intro`        | LLM 封裝與 repo 250 字簡介          | §6、§10            | F1、F3   | M3       |
| F6  | `006-news-curation`     | 每日晨報單次 LLM 策展與降級備援     | §4.4-B、§10        | F4、F5   | M4（半） |
| F7  | `007-pipeline-push`     | Pipeline 端到端編排與 Discord 組版  | §5.3、§7、§8       | F3～F6   | M4       |
| F8  | `008-pages-publish`     | Pages 儀表板 + RSS/Atom（post-MVP） | §14                | F7       | M5       |

**F1 `001-foundation` — 專案骨架與推播通道**

- 範圍：NestJS application context CLI（`main.cli.ts`、`AppModule`）、`@nestjs/config` 環境變數載入、`StateStore`（`state/board.json` 讀寫 + schema 雛形）、`DiscordWebhookService`（最小 embed POST + 紅色失敗告警）、Actions workflow（雙 cron、`workflow_dispatch`、concurrency、state commit + rebase 重試、`if: failure()` 告警）。
- 不含：任何資料來源、LLM、漏斗邏輯。
- 驗收（= M0）：`workflow_dispatch` 觸發後手機收到測試 embed，且 state 檔成功 commit 回 repo。

**F2 `002-board-sources` — 榜單來源與兩領域歸類**

- 範圍：`github-trending.service`（爬 weekly、解析 stars this week，**快照測試**）、`github-search.service`（`created:>7d` 兩組查詢）、`ClassifyService`（topics/關鍵字歸類——關鍵字集合在本 Feature 的 clarify 定案）、兩來源 union + `repoId` 去重、排序鍵、每領域 top 15。
- 驗收（= M1）：本機/Actions log 印出正確的兩領域週增星榜。

**F3 `003-board-state-diff` — 榜單狀態與變化偵測**

- 範圍：board 狀態 schema（§5.1）、`BoardDiffService`（跨領域綜合 top 10、保底每領域 2 席、統一尺「估算本週增星」、新進/竄升/下降；掉出 top 10 靜默）、每週節奏（`lastBoardPushAt` guard，162h 門檻）、狀態冪等（成功推播後才寫回）。
- **✅ 已定案（2026-07-15，F3 specify）**：`RANK_JUMP_THRESHOLD` **= 1**，**一律比較絕對綜合名次**、兩方向對稱，**純位移照實計為下降**（不做同儕相對比較）。曾評估的「絕對後退且相對名次亦後退才報」濾除方案**明確捨棄**，以簡化為優先；一整排「🔻 下降 1 名」為已知且被接受的代價（有界：單次 ≤10 張、下降卡不帶簡介、七天一次）。詳見 §5.2 與 `specs/003-board-state-diff/spec.md` FR-010／Clarifications Session 2026-07-15。
- **✅ 已定案（2026-07-15，F3 clarify）**：
  - **節奏三天 → 七天**，到期門檻 **162h**（168h − 6h 寬限）；憲章 v1.3.0 已同步（見 §5、§8）。
  - **決勝規則（四層全序）**：估算本週增星 ↓ → 總星數 ↓ → **新進者優先**（不在上次快照者在前）→ **repoId ↑**（最終決勝）。第四層保證全序，故排名不依賴底層 sort 是否穩定（spec FR-004／SC-008）。
  - **空榜即中止榜單段**：上游全滅或候選全被過濾時不產出 diff、不推播、不寫回狀態，發紅色告警，新聞段照常；`lastBoardPushAt` 不動故下次自動重試（spec FR-025）。
  - **未來時間戳視為已到期並告警**：防止負值間隔恆低於門檻而使榜單段永久靜默；下次成功推播即自我修復（spec FR-019a）。
- 驗收：連跑兩次，第二次只產出差異；未到期（距上次推播 <162h）時榜單段整段跳過。

**F4 `004-news-ingest` — 新聞來源與零 LLM 漏斗（階段 A）**

- 範圍：`news-sources.ts` 設定檔 + schema 驗證 + tier 加權、四種抓取器（`hn-algolia` / `reddit-weekly` / `rss` / `github-releases`，含 User-Agent/條件式請求/0 筆告警、releases 過濾 pre-release 與純 patch）、正規化為統一結構、階段 A 漏斗（**target-URL 正規化去重、標題 Jaccard 補漏**、分數門檻、交叉驗證、榜單相關性加權、`seenNews` 修剪（原 7 天，2026-09-02 起 45 天））；上線前逐一驗證 feed URL 可用（§12）。
- **本 Feature 待定已定案（F4 clarify 2026-07-16）**：新聞領域分類法**比照榜單合併前後端**——新聞 `domain` 收斂為 `ai | devops | frontend-backend | cross`（**保留 `devops`**：配額不變、DevOps 專屬來源至少三個，憲章 Scope note）。`cross` 來源關鍵字歸類的前後端項一律歸入單一 `frontend-backend` 桶，不再細分 backend/frontend。決策全文見 `specs/004-news-ingest/spec.md` Clarifications Session 2026-07-16 與 FR-027／FR-028。
  > **主題降噪規則歸屬**：「後端只收 Node.js/Python、前端以 TypeScript 為主、不收 CSS 技巧/教學」等**不對稱降噪規則**留在**階段 B（F6 單次 LLM 策展）外顯執行**（§4.4 階段 B 已明列），本 Feature 階段 A **不以關鍵字硬篩內容主題**——語意判斷交 LLM 更準（避免把重要的 CSS 引擎/框架 release 誤殺），且不擴大 F4 範圍。前後端內容於階段 A 一律先歸入 `frontend-backend` 候選，交由階段 B 依開發者重要性取捨。
  > **憲章 III 配額措辭審視結論：不需修訂**。合併僅改**內部 `domain` 列舉與 `cross` 歸類目標**（實作細節，憲章未列舉）；使用者可見的**配額「AI ≥4；DevOps／後端／前端合計 ≤2」與領域聚焦內容政策皆不變**（前後端仍是內容層面的真實類別、降噪續由 §4.4 階段 B 外顯執行），故無語意矛盾、無需版本升版。§4.2 型別與 Tier 3 標記、§4.3 歸類說明已同步為 `frontend-backend`。
- 驗收（F3 + F4 = M2）：跨來源同一則新聞只出現一筆（`sources[]` 正確合併）；候選收斂至約 15～25 則。

**F5 `005-repo-intro` — LLM 封裝與 repo 簡介**

- 範圍：`LlmService`（Gemini 封裝、429 指數退避 + jitter）、`github-readme.service`、`IntroService`（≤250 字繁中簡介、`state.intros` 快取、無 README 退回 description+topics、防幻覺 prompt 約束）。
- 驗收（= M3）：新進榜 repo 附簡介；同一 repo 再次進榜命中快取、不重生成。

**F6 `006-news-curation` — 每日晨報策展（階段 B，單次 LLM）**

- 範圍：單次 Gemini 策展呼叫（殘留語意去重、依**開發者重要性**挑 6 則、配額 AI ≥4 / 其他合計 ≤2、繁中 50/300 改寫 + 字數驗證、不足 6 則不硬湊）、策展失敗退回**純程式排序備援**、榜單日「本次變化」TL;DR。
- 驗收：候選餵入後產出合規的 6 則繁中精選；mock 策展失敗仍能輸出降級版晨報（原文標題 + 連結）。

**F7 `007-pipeline-push` — Pipeline 編排與 Discord 推播**

- 範圍：`PipelineService` 端到端編排（每日晨報固定、榜單日疊加）、晨報 `lastNewsPushAt` idempotency guard（<~18h 跳過）、embed 組版（榜單封面/新進竄升卡/晨報卡、領域配色、≤10 embeds 拆分規則）、來源隔離容錯落地（任一來源失敗不斷全線）。
- 驗收（F6 + F7 = M4）：正式排程連續數日觀察——每日恰一晨報（主排漏跑由補跑遞補、不重複）、榜單七天一次、只呈現變化且附簡介。

**F8 `008-pages-publish` — Pages 儀表板 + RSS/Atom（post-MVP）**

- 範圍：repo 可見性偵測（private 自動整段停用）、`index.html` 由 state 預渲染、`feed.xml`（穩定 GUID、滾動 `feed` 陣列修剪）、`upload-pages-artifact` + `deploy-pages` 部署、完全隔離的末段 job（失敗/停用不影響推播與 state）。
- 驗收（= M5）：公開 URL 可瀏覽榜單與今日晨報；RSS reader 訂閱不重複。

**技術釘死**：在每個 Feature 的 `/speckit.plan` 釘死——NestJS（application context CLI）、`cheerio`、`rss-parser`、`@google/genai`、`undici`/`fetch`；F8 另加 `feed`（產 RSS/Atom）；執行環境 GitHub Actions；狀態 `state/board.json`。

---

## 12. 風險與坑

- **Trending HTML 會改版**：解析加快照測試 + 解析失敗發告警（別無聲）。
- **Trending 無 topic 過濾**：靠語言頁 + 事後 topic 比對，涵蓋度取決於關鍵字集合，需定期回顧。
- **Search 漏老 repo 暴衝**：老 repo 本週爆紅只有 Trending 抓得到 → 兩來源都要。
- **週指標變化慢**：正好用七天節奏推榜單——尺是七日指標，節奏亦取七天，兩次比較的視窗不重疊，且避免每天微幅洗牌洗版。（洗版控制主要靠**七天節奏**與**視窗僅 10 席**；`RANK_JUMP_THRESHOLD` 已定為 1，見 §5.2，故它本身幾乎不濾任何移動。）
- **節奏解耦**：榜單七天一次由 `lastBoardPushAt` 計時（非 cron，門檻 162h），漏跑下次補推即可；新聞每日晨報由雙 cron + `lastNewsPushAt` guard 保證「每日恰一次」。
- **關鍵字歸類不得否決高分項目**（2026-09-25）：`cross` 來源的關鍵字表只能證明「屬於某桶」，不能證明「離題」——新公司、新模型的名字本來就不在表裡。Jev（HN 1979 分）連續四天被歸類丟棄且 log 只有「-96」計數、完全不可見，同期 MiMo v2.6／OpenJev／Grok 4.7 同樣被丟。修法不是擴充關鍵字（治標，OpenJev／Astra／Dario 類專有名詞仍救不到），而是把「無命中＋高分」做成一等公民通道交 LLM 判斷（§4.4 第 8 步），並讓丟棄可觀測。任何新的過濾規則都要先問「會不會把陌生的新事物擋掉」。
- **晨報跨來源重複**：主力去重是 **target-URL 正規化**，正確性取決於目標 URL 抽取與轉址處理（`t.co`/短網址/UTM）——這幾處要有測試；無法歸一的殘留重複，交由每日唯一那次策展呼叫清除。避免「同一則新聞被 HN + Reddit 各報一次」。
- **晨報只挑熱門的風險**：策展 prompt 要明確「重要 ≠ 熱門」，否則會被高分口水文洗版；分數只當提示。定期回看選出的新聞是否真的對開發者有用，據以調 prompt。2026-09-12 依實測限縮判準（第 (2) 類改為【技術深度內容】：技術深度是必要條件、社群熱度只是加分訊號；明列排除清單；監管政策與服務當機另立第 (3) 類「影響開發者的外部事件」，與官方發布同歸 `officialPicks`、同時命中 (2) 時以 (3) 為準），見 §4.4 階段 B。
- **社群平台過濾是全域規則**：§4.4 第 0 點 (b) 的 host 過濾套用於全部來源的候選、不限 HN。僅在 X／Mastodon 發布的一手公告若只由 HN 投稿帶入，會在漏斗最前端整則消失（已知且接受，觀察兩週）；日後若新增以這些 host 為目標連結的來源會被無聲全滅——逐來源 log 若出現「解析 N 則、社群過濾後大量減少」，就到 `social-hosts.ts` 加 allowlist 或把過濾限定於 `hn`。
- **prompt 內具體數字會讓 LLM 錨定（anchoring）**：2026-08-04 實測發現，prompt 裡寫「AI 下限 N 則」，模型會把它當成目標產出量而非下限——`MIN_AI` 從 5 調到 7 後連續 5 天逐日精確命中 7、一則不差，10 則上限形同虛設。教訓：配額類指示避免在 prompt 中放入具體數字，改用定性描述（「合格皆收、不要提早停手」），數量上下限交給程式端的硬驗證管線把關。
- **狀態一致性**：diff 前後對同一份狀態讀寫；job 失敗時不要寫入半套狀態（成功推播後才存回）。新聞推播成功後盡快 commit `lastNewsPushAt`，縮小補跑 cron 重推的風險窗（見 §8）。
- **簡介幻覺**：嚴格「只依 README」；星數/連結不經 LLM。
- **Gemini**：429 退避；只送公開資料。型號依資料流分流（榜單簡介／TL;DR 走 Flash-Lite、每日策展 2026-09-25 起亦走 Flash-Lite、備援另一個 Lite 型號，§2.4）——**Flash 側免費層僅 5 RPM／20 RPD**（2026-09-12 確認），正式排程每日 1～4 次呼叫餘裕充足，但本機手動執行吃同一份 RPD、一天十幾次就用光（09-02 撞限的合理解釋），觀察窗兩週；策展 Flash 失敗先以 Lite 同 prompt 單次重試，仍失敗才退回純程式排序取前 10（2026-07-19 起配額 10）並發紅色降級告警（此前降級無告警），不阻斷晨報；型號 ID 可能無預警下架，404 須印出狀態碼，勿誤判為 429。
- **Actions cron UTC 且可能延遲/跳過 / 60 天停用**：對照表要正確；晨報排**雙離峰 cron（`:07`/`:37`）**＋`lastNewsPushAt` guard 抗漏跑（見 §8）；每次 commit 狀態保活。
- **RSS 路徑會變**：上線前逐一確認；抓取帶 User-Agent 與條件式請求。來源集中在 `news-sources.ts`（§4.2），feed 壞掉時停用/替換只改設定檔；「解析到 0 筆」發告警並帶來源 `id`。官方公告類 feed（如 Anthropic）不一定有穩定 RSS，上線前逐一驗證、沒有就先不收。

---

## 13. 里程碑

| 里程碑     | 內容                                                            | 完成即可驗證                                 |
| ---------- | --------------------------------------------------------------- | -------------------------------------------- |
| M0         | Actions 骨架 + Discord Webhook 打通                             | 手機收得到訊息                               |
| M1         | Trending weekly 解析 + Search 補位 + 兩領域歸類                 | log 印出正確的本週增星榜                     |
| M2         | 狀態存取 + diff（新進/竄升/下降）+ **新聞 target-URL/標題去重**   | 連跑兩次，第二次只顯示差異；跨來源同一則只出現一次 |
| M3         | Intro：README → Gemini 250 字簡介 + 快取                        | 新進榜 repo 帶簡介，重複出現讀快取           |
| M4         | 每日晨報（至多 15 則 · 繁中 70/500 格式 · 依開發者重要性）+ 榜單每週 diff 卡片 + 配色，**雙 cron + `lastNewsPushAt` guard** 上線 | 每日恰一晨報（漏跑會補、不重複）、榜單七天一次、只呈現變化且帶簡介 |
| M5（可選） | **GitHub Pages 儀表板 + RSS/Atom（§14）**                       | 公開 URL 可瀏覽榜單與今日晨報；RSS reader 能訂閱且不重複 |

先把 M0→M4 走完，就是一個零維運、全免費、**每日一晨報（精選至多 15 則）＋榜單每七天報變化且附簡介**的科技雷達。

---

## 14. GitHub Pages 靜態儀表板 + RSS/Atom（公開 repo 擴充）

因為本 repo 是 public，Pages 免費——把**同一次 pipeline 的產出**額外發佈成一頁靜態儀表板 + 一份可訂閱的 feed，讓雷達不只鎖在 Discord。屬 **post-MVP**，先做完 M0→M4 再接。以下為開發重點：

### 14.1 啟用條件與降級（硬性要求）

- **僅在 repo 為 public 時啟用**：發佈開始前先查 repo 可見性（GitHub API repo metadata 的 `private` / `visibility`），private 就整段跳過——不產站、不部署。以偵測為準、不靠人工開關，**切成 private 當天自動停用**。
- **改成 private 必須自動停用發佈、且絕不影響 Discord 推播**。因此發佈是**完全隔離的末段**（獨立 job／最後步驟，`needs` 核心 pipeline）：Discord 推播與 state commit 已在更早、獨立完成；發佈被跳過或失敗都**不得回滾狀態、不得阻斷或把核心標記為失敗**。（延續 Constitution「來源隔離容錯」）
- **發佈段對 `state/board.json` 唯讀**（2026-08-04 F8 clarify 定案）：發佈所需的一切資料都由**核心推播段**在推播成功後、隨既有狀態寫回一併寫入（見 §14.2），發佈段只讀不寫。這讓「發佈不影響核心」在結構上成立——發佈中途失敗不可能留下半套狀態。
- **告警規則**（2026-08-04 F8 clarify 定案）：`private` 而跳過屬**預期行為，靜默不告警**（只留 Actions log），否則長期 private 會每天洗一則噪音；**可見性查詢失敗**與**發佈執行失敗**屬異常，一律發紅色告警 embed 到 `DISCORD_ALERT_WEBHOOK_URL`（Constitution VII「不得無聲失敗」）——尤其查詢失敗若靜默，會讓發佈長期停擺而無人知曉。告警本身不得使核心推播被判定失敗。

### 14.2 產出（重點）

- **儀表板 `index.html`**：呈現 `state.board` 現有的**跨領域綜合 top 10**（即最近一次推去 Discord 的同一份榜）＋快取簡介，版面上依 `domain` 分成 AI／前後端兩區、沿用推播名次；**不呈現追蹤深度（每領域 top 15）中未進榜的 repo**——`commitBoardPush` 本來就只寫 ≤10 筆進 state，非推播日也重建得出來，且與 Discord 內容 100% 一致。另呈現上次榜單變化摘要、今日精選新聞。build 時由 `state/board.json` 預先渲染，免前端框架、關掉 JS 也能看。
- **新聞區塊須標示該批的產生時間**（可用 `lastNewsPushAt`）：state 存的是「最近一次晨報」而非「今日」，來源全掛的日子頁面會沿用昨天那批，不標時間訪客會誤讀。
- **`feed.xml`（Atom/RSS）**：一則 entry 對一個值得訂閱的事件（今日新聞、新進榜、竄升 repo）。用**穩定 GUID** 讓 RSS reader 自動去重——新聞 = 正規化目標 URL；**榜單事件 = `repoId` ＋ 事件型別 ＋ 事件日期**（例 `repo:{repoId}:new:2026-08-04`）。⚠️ **GUID 不可只用 `repoId`**（2026-08-04 F8 clarify 修正舊寫法）：Constitution III 明定「repo 掉出推播榜當次靜默、**日後重回即以新進呈現**」，同一 `repoId` 合法地會在不同週再次產生新進／竄升事件，只用 `repoId` 會被 reader 判為已讀而整個吃掉。「重跑不重複」不需要靠 GUID 保證——feed append 發生在核心推播段內，而榜單推播本身已有 162h guard。
- **feed 歷史存在 state**：滾動 `feed` 陣列（上限 **50**，沿用 `seenNews` 修剪模式）。連同「最近一次晨報的精選新聞全文」「最近一次榜單變化摘要」一併由**核心推播段**寫入（見 §14.1）——非推播日（每週約 6 天無榜單推播、新聞 guard 生效時）才重建得出完整頁面與 feed。⚠️ 新增欄位一律**選用**：`boardStateSchema` 根層目前五欄位皆必填且 `load()` 遇壞檔擲錯不覆寫，漏設 optional 會讓首次部署時整條 pipeline（含 Discord 推播）直接掛掉。
- **feed entry 不存星數**：50 筆事件各帶當時週增星＝一份事實上的星星時序，逼近 Constitution II 的紅線。只存標題／連結／時間／事件型別。
- **不增加任何 LLM 呼叫**：發佈重用「推去 Discord 的同一批、已去重且已依開發者重要性挑選」的項目，品質一致。
- 不畫歷史星星趨勢圖（我們不自存星星歷史，見 §3）。

### 14.3 部署方式（重點）

- 走 **GitHub Actions 產物部署**（`upload-pages-artifact` + `deploy-pages`；Settings → Pages → Source 選 GitHub Actions）：把網站當 artifact 部署、**不把 HTML commit 進 `main`**，git 歷史保持乾淨。
- 不建議 `/docs` 分支部署：除了 git churn，還有個坑——workflow 內建 `GITHUB_TOKEN` 推的 commit **不會觸發 Pages 自動 build**。

### 14.4 隱私

public repo → `board.json`／簡介／feed／儀表板**全部公開**（已確認 OK）。維持既有原則：**token / webhook URL 只走 Actions Secrets，絕不寫進任何發佈產物**（見 Constitution）。
