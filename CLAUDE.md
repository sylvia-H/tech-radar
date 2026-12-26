<!-- SPECKIT START -->
For additional context about technologies to be used, project structure,
shell commands, and other important information, read the current plan:
`specs/001-foundation/plan.md`
<!-- SPECKIT END -->

# tech-radar — Agent 協作指引

tech-radar 是一個**排程型、純自用、全免費、零維運**的每日晨報：自動追蹤近一週最受關注、
新崛起的 GitHub repo（**榜單：AI / 前後端**）與相關技術討論（**新聞：AI 為主，兼及 DevOps /
後端 / 前端**），透過 Discord 推播。以 GitHub Spec Kit（SDD）開發。

> **榜單與新聞的領域集合刻意不同**（兩條獨立資料流）：榜單的 DevOps 已於 2026-07-15 移除
> （實測歸類正確率 0、週增星量級遠低於 AI）；**新聞的 DevOps 配額與來源不受影響**。改動時
> 勿把兩者混為一談。**工程約束以 `.specify/memory/constitution.md` 憲章為最高規範**，凌駕其他
慣例；本檔只放憲章與開發指南中與 Agent 日常操作相關的行動層守則。

## 溝通語言

- 與使用者的**對話輸出一律用繁體中文**：回報成果、說明、詢問問題、提案都用繁體中文。
- 技術識別項原文照舊：程式碼、指令、檔名/路徑、Conventional Commits 前綴、API/token 名稱、
  既有文件既定用語，不翻譯。

## 真實來源（Source of Truth，不得憑空發明）

- **最高規範**：`.specify/memory/constitution.md`（憲章，八條非協商原則 + 技術與安全約束）。
  與其他文件衝突時以憲章為準。
- **執行期與設計細節**：`docs/tech-radar-dev-guide.md`（開發指南）——架構決策、資料來源選型、
  Discord 版面、排程設定、SDD Feature 規劃（§11.2 F1→F8）。與憲章不一致時以憲章非協商原則為準，
  並修訂指南使其一致。
- **唯一權威狀態**：`state/board.json`（榜單快照 + 簡介快取 + 已推新聞紀錄 + 兩時間戳）。
  只經 `StateStore` 讀寫，禁止繞過直接改檔或另建平行狀態（憲章 VI）。
- **新聞來源即設定**：`src/config/news-sources.ts`（F4+）——增刪修來源**只改此設定檔，禁止改動
  pipeline 程式碼**（憲章 IV）。
- **決策理由與推翻紀錄**：`docs/adr/`（2026-10-06 起）。三者分工——**憲章**＝非協商原則；**dev-guide**＝
  **現況**（怎麼運作、參數是多少），只以一行「決策紀錄：ADR 000N」連到理由；**ADR**＝脈絡、被否決的替代
  方案、裁決與理由、後果；`docs/plans/`＝觀察數據與待辦。使用者否決 Agent 提案、或 Agent 說服使用者改變
  原做法（推翻紀錄），**MUST** 寫進對應 ADR 的「否決的替代方案」欄（原提案、裁決、理由三者俱備；理由不明
  就問、不自行推測）；決策被翻案時新開一份 ADR、新舊互連，不改寫舊檔。模板與索引見 `docs/adr/README.md`。
  2026-10-06 以前的決策留在 dev-guide 內嵌段落，不回填。
- **開發步驟**：正式流程走 Spec Kit；各 Feature 的 `specs/NNN-*/`（spec / plan / tasks /
  contracts / checklists）為該 Feature 的實作依據。

> 目前作用中的 Feature 見 `.specify/feature.json`（現為 `specs/001-foundation`）。F2+ 才會出現的
> 檔案（如 `news-sources.ts`、`sources/`、`news-filter/`）在動手前先確認是否已存在，勿引用尚未建立者。

### 跨 Feature 決策必須落地到真實來源（MUST）

在任一 Feature 的 `/speckit-clarify`、`/speckit-analyze`（或任何階段）中，若修正或新定了一項決策，
而該決策**不屬於本次 Feature 的實作範圍、卻會影響其他 Feature**（例：在 F2 clarify 定了 F3/F7 的
推播規則），則 **MUST** 立即將該決策寫入對應的真實來源——`docs/tech-radar-dev-guide.md`（架構／
執行／版面等設計細節的現況）、`docs/adr/`（有替代方案的決策理由）或 `.specify/memory/constitution.md`（涉及非協商原則時），並**同步修訂既有
內容使其與新決策一致、消除矛盾**（例如舊的推播模型段落須一併改寫，不得留下自相矛盾的敘述）。
**MUST NOT** 只寫進 Agent memory、或僅留在該 Feature 的 spec 就當作已定案。Agent memory 可作輔助
備忘，但**不是專案真實來源**；未同步到 dev-guide／憲章前，該跨 Feature 決策一律視為「未落地」。

## 環境

- 作業系統 **Windows**。終端機預設 **PowerShell**：用 `Copy-Item`、
  `New-Item -ItemType Directory -Force`、`Remove-Item -Recurse -Force`，不要用 `cp` / `mkdir -p`
  / `rm -rf`。Bash 工具是 POSIX sh，兩者語法不可混用。
- 套件管理用 **npm**（非 pnpm、非 monorepo）：`npm ci`、`npm run build`（`tsc`）、`npm test`（Jest）。
- **Node.js 26**（本機建議 nvm `26.15.1` 以上；CI 用 `actions/setup-node@v5` `node-version: '^26.15.1'`、`check-latest: true`；`radar.yml` 排程與發佈、`test.yml` 在 push／PR 時跑 build、`npm test` 與 prod 相依 audit，兩者皆 `npm ci --ignore-scripts`）。
- 全程 **strict TypeScript**，避免 `any` 逃逸。
- 無本機 infra（無 docker / DB / 常駐服務）：本專案是一支跑完即退的一次性 CLI。
- 本機執行需三個機密以環境變數提供（勿寫入檔案）；缺任一即 fail-fast 不推播。

## 工程硬規則（皆容易被違反，須隨時遵守；括號為對應憲章原則）

1. **零維運免費基礎設施（I）**：只用 GitHub Actions（執行）+ Discord Channel Webhook（推播）+
   Gemini 免費層 Flash 系（LLM）+ GitHub API。**禁止**引入常駐伺服器、付費方案，或任何逼近免費
   上限（Actions 分鐘、Gemini RPD、GitHub API 限額）的設計——先降用量或改架構，不得升級付費。
2. **不自存星星歷史（II）**：「本週增星」一律取自 GitHub Trending weekly 官方週增量與 Search API
   `created:>7天`。**禁止**自建每日星星快照或 day-over-day 對比。
3. **只推變化、控制節奏（III）**：榜單**每七天推一次且只呈現差異**（`lastBoardPushAt` 計時，非
   cron；到期門檻 **162h** = 168h − 6h 寬限）；新聞**每日固定精選至多 15 則**（AI **不設量化下限**、
   逐一評選、合格皆收；DevOps/後端/前端預設合計 **≤5**，若當日 AI 則數不足 10、使總數未達 15，
   非 AI 上限可放寬至 `15 − AI 則數`，把 AI 未用滿的名額讓給非 AI；寧缺勿濫、不硬湊；2026-07-19
   由 6 則/AI≥4/非AI≤2 調整為 10 則/AI≥5/非AI≤3，2026-07-29 AI 下限再調整為 ≥7，2026-08-04 因
   `MIN_AI` 於 prompt 中觸發 LLM 數字錨定（實測連續多日精確卡在 7 則）而拿掉 AI 固定下限、改為
   上述動態讓額機制，2026-09-25 因新增「未歸類高熱度通道」預期合格候選增加而由 10／3 調整為
   15／5（憲章 1.7.0），見 dev-guide §4.4）；字數上限
   **標題 ≤ 70 / 內容 ≤ 500 / 簡介 ≤ 250**（2026-07-29 由 50/300 放寬，簡介 250 不變）；
   一律繁體中文；按對開發者重要性排序（非熱度）。
   **`cross` 來源的關鍵字歸類只負責正向命中、不得否決高分項目**（2026-09-25，使用者原則：高熱度但
   關鍵字不認識的候選正是「我不知道、但應該關注」的新聞本身）：無命中且分數 ≥300 者以「未歸類」入池、
   交策展 LLM 判定領域，勿再把「無關鍵字＝離題」寫回程式（dev-guide §4.3／§4.4 第 8 步）。
   **補位（憲章 1.8.0，2026-09-26）**：三桶精選（含未歸類候選中的 AI 新事物）完成配額後若未滿 15 則，才以「未歸類高熱度」候選中的資安事件與一般軟體工程新聞依序補位，補位永遠排在最後、只補到上限、不計入非 AI 配額；這是補位機制，不是主動擴大晨報範圍（`backfillPicks`，領域記 `general`）。
4. **來源只改設定檔（IV）**：新聞來源增刪修只動 `src/config/news-sources.ts`，不碰 pipeline；
   「解析到 0 筆」**必須發告警並帶來源 `id`**，不得無聲略過。
5. **去重確實、節制 LLM（V）**：去重主力是零 LLM 的 target-URL 正規化（＋標題近似補漏）；新聞策展
   **每日僅呼叫 Gemini 一次**，**禁止 embeddings / 向量檢索**。
6. **冪等、單一狀態、防幻覺（VI）**：以 `lastNewsPushAt` guard 抗雙 cron 重推；**狀態必須在推播
   成功後才寫回**，禁止半套狀態；`StateStore.save()` 為**原子寫入**（先寫 `.tmp` 再 `rename`），
   `load()` 遇壞檔擲錯不覆寫；簡介一生只生成一次並快取；**LLM 不得產生事實數據**（星數/連結/名次
   一律由程式提供）。
7. **機密隔離與容錯（VII）**：token / webhook URL 只走 GitHub Actions Secrets，**絕不入庫、絕不寫進
   任何發佈產物**（只 commit 憑證的示意，不 commit `.env` / API key）；任一資料來源失敗不得使整條
   pipeline 失敗；失敗須發紅色告警 embed，不得無聲。
8. **關鍵邏輯測試優先（VIII）**：trending 解析（快照測試）、兩領域歸類、榜單 diff、URL/標題去重、
   簡介快取命中、新聞配額與字數上限、來源 schema/tier 加權、晨報 idempotency guard、榜單每週節奏
   （`lastBoardPushAt` 計時、162h 門檻）
   ——這些**須有單元測試方可視為完成**；外部呼叫（Gemini）以 mock 測，並另測降級備援路徑。

### 技術約束（於各 Feature `/speckit-plan` 確認）

- NestJS 以 `NestFactory.createApplicationContext()` 跑一次性 CLI job（保留 DI、不啟 HTTP server、
  跑完即退）。技術釘死：`cheerio`、`rss-parser`、`@google/genai`、`undici`/`fetch`（F8 另加 `feed`）。
- **Secrets 命名固定**：`GH_API_TOKEN`（**不可**用 `GITHUB_` 前綴，Actions 會擋）、`GEMINI_API_KEY`、
  Discord webhook 三頻道分流（`DISCORD_NEWS_WEBHOOK_URL` 晨報／`DISCORD_BOARD_WEBHOOK_URL` 榜單／
  `DISCORD_ALERT_WEBHOOK_URL` 告警，2026-07-19 由單一 `DISCORD_WEBHOOK_URL` 拆分，見 dev-guide §2.3），
  皆存於 Actions Secrets。
- 排程雙離峰 cron（`:07` / `:37`，UTC）＋ guard 抗漏跑；狀態 commit **僅在 `state/board.json` 實際
  變更時**（no-diff 早退，不製造空 commit）；commit 落在獨立的 `state` 分支（2026-07-19 起，見
  dev-guide §2.2/§8），**不落在 `develop`/`main`**。
- 抓取禮貌：自訂 User-Agent、條件式請求（ETag / If-Modified-Since）、失敗指數退避；Gemini 429 用
  指數退避 + jitter。只送公開資料給 LLM。

## Commit 規範

- 沿用 Conventional Commits 前綴（`feat` / `fix` / `build` / `ci` / `chore` / `docs` / `test` /
  `refactor`），**前綴後的描述用繁體中文**；技術識別項保留原文。
- **type 選用準則**（依該 commit 主要性質擇一）：
  - `feat`：對使用者/產品有意義的**能力增量**（如推播通道、榜單 diff、新聞漏斗）。
  - `fix`：修正錯誤行為。
  - `build`：建置系統、相依與工具設定（`package.json` / `tsconfig` / jest 設定 / lockfile）。
  - `ci`：CI 設定（`.github/workflows/*`）。
  - `chore`：上述未涵蓋的維護與純鷹架（空骨架、狀態檔還原等）。
  - `docs` / `test` / `refactor`：文件 / 測試 / 不改行為的重構。
- **scope 用完整 Feature 目錄名**：`feat(001-foundation): ...`（本專案慣例用 `001-foundation`，
  非縮寫 `001`）。跨 Feature 或全域雜項可省略 scope（如 `chore: initialize spec kit workspace`）。
- 範例（取自本專案實際歷史）：
  - `feat(001-foundation): 專案骨架、Discord 推播通道與狀態持久化`
  - `fix(001-foundation): StateStore.save 改為原子寫入避免半寫入壞檔`
  - `build(001-foundation): 初始化 TypeScript/NestJS 專案與工具鏈`
  - `ci(001-foundation): 新增排程 radar workflow`
- **多行訊息**用 Bash 工具搭配 POSIX heredoc 餵給 `git commit -F -`；勿在 Bash 工具用 PowerShell
  here-string `@'…'@`。單行用 `-m`。不使用 `--no-verify`、不跳過 hook——hook 失敗修根因。
- **預設只在使用者要求時才 commit**；且開發期一律在 Feature branch 上進行，**不在 `develop` 直接
  commit**。秘密永不入庫（硬規則 7）。**例外**：使用者呼叫 `/speckit-implement` 本身即視為對分段
  commit 的既有授權，執行期間 MUST 依下一條規則主動分段 commit，不需在過程中再次詢問是否要 commit。
- `/speckit-implement` 執行期間 MUST 依 tasks.md 的 Phase／User Story 分段 commit（讓歷史能還原
  開發順序）：每完成一個 Phase 或一個 User Story 的實作＋測試即建立一個 commit，標 Feature scope、
  type 依該段主要性質；同段的 `tasks.md` 勾選併入該段 commit。全部任務跑完後不再另外彙總，也不需
  事後用 `/commit-split` 補分類。

## SDD 流程與分支

- 開發主支為 **`develop`**。每個正式 Feature 從 `develop` 重新 branch（命名 `NNN-feature-name`），
  走完整流程：`specify → clarify → plan → checklist → tasks → analyze → implement → 驗收 →
  merge 回 develop`，完成後才開下一支。Feature 順序依開發指南 §11.2（F1 `001-foundation` →
  F8 `008-pages-publish`）。
- 不要在同一 branch 混多個大 Feature；不要貼整包 code 取代 `/speckit-implement`。
- **`main` 不直接 commit**，只接受來自 `develop` 的合併。排程 workflow 自動 commit 的
  `state/board.json`（執行期狀態更新）落在獨立的 `state` 分支（2026-07-19 起），不落在
  `develop`/`main`，兩者皆無此類 bot commit、無例外。

### Merge 回 `develop`：MUST `--no-ff`，不得 fast-forward

- Feature branch 驗收後合入 `develop` **MUST** 用 `git merge --no-ff <feature-branch>`，明確建立
  一個 merge commit。**MUST NOT** fast-forward（不可 `--ff-only`、也不可讓預設行為變成 ff）。
- **理由**：ff 會把 Feature 的 commit 平接進 `develop`、失去「這批屬同一 Feature」的收尾點；
  `--no-ff` 讓 `git log --oneline --graph` 與 `git log develop --merges` 能清楚看出每次 Feature 完成點。
- 若因 git 判定為 ff 而未產生 merge commit，MUST 確認後手動補一個 merge commit（訊息同下）。
- **merge commit 訊息與 tag**：照使用者層級 CLAUDE.md「分支、合併與 tag」（2026-10-18 起）：合併標題 `merge: <分支名稱>：<一句話>`、
  內文條列；tag 用 annotated、名稱 `X.Y.Z` 不帶 `v`、內文條列。本專案內文的編號來源：Feature 編號（`001`…）與開發指南章節。
  之前單行的 `merge(001-foundation): 合併 F1 …` 與既有的 `v1.0.0` tag 不回頭改。
- 執行步驟：`git checkout develop` → `git merge --no-ff -F <訊息檔> <feature-branch>` → `git push origin develop`。
- **merge 後的 push 屬影響共享的操作**：先確認再 push（除非使用者已明確授權）。
