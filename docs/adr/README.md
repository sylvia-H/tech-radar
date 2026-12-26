# 架構決策紀錄（ADR）

每份 ADR 記一個**仍在影響設計的決策**：它的脈絡、被否決的替代方案與理由、裁決、後果。
這裡回答「為什麼當初這樣決定」；**現況**寫在 [開發指南](../tech-radar-dev-guide.md)，
**非協商原則**寫在 [憲章](../../.specify/memory/constitution.md)，**觀察數據**寫在 `docs/plans/`。
三者分工見 [CLAUDE.md](../../CLAUDE.md)「真實來源」一節。

## 寫法

- 檔名 `NNNN-短名.md`，編號遞增、不重用。每份控制在半頁，超過就是兩個決策。
- **推翻紀錄**（Agent 提案被使用者否決、或使用者原做法被 Agent 說服而改變）寫進「否決的替代方案」欄：
  原提案、裁決、理由，三者都要有；理由不明就問，不自行推測。
- 決策被翻案時**不改寫舊 ADR**：新開一份、在新舊兩邊的「狀態」互相連結（`Superseded by 000N` / `Supersedes 000M`）。
- 只為「有替代方案、且日後會被問為什麼」的決策開 ADR；純修 bug、純重構不開。
- 2026-10-06 以前的決策留在開發指南的內嵌段落，不回填；本目錄從第六批調整起算。

## 模板

```markdown
# NNNN. 標題（一句話說出決策本身）

- **狀態**：Accepted | Superseded by NNNN | Deprecated
- **日期**：YYYY-MM-DD（首次裁決）；YYYY-MM-DD 重申／修訂
- **相關**：憲章原則、開發指南章節、主要程式路徑

## 脈絡
（為什麼此時要決定；附證據數字）

## 決策
（做了什麼；一到三句）

## 否決的替代方案
（每個方案一行：方案 → 否決理由。推翻紀錄寫在這裡，標明提案方與裁決方）

## 後果與觀察
（代價、風險、退場條件、要看哪個 log／指標）
```

## 索引

| 編號 | 標題 | 狀態 | 日期 |
|------|------|------|------|
| [0001](0001-curation-model-flash-primary-lite-fallback.md) | 晨報策展型號：Flash 主、Lite 備援，皆開 thinking | Accepted | 2026-09-27；2026-10-06 重申 |
| [0002](0002-unresolved-high-signal-channel.md) | 關鍵字只負責命中：未歸類高熱度通道與同題群集 | Accepted | 2026-09-25 |
| [0003](0003-backfill-and-reroute.md) | 補位陣列：資安與一般軟體工程補位、誤放者回流主桶 | Accepted | 2026-09-26；2026-09-27 修訂 |
| [0004](0004-news-dry-run-mode.md) | 晨報乾跑模式取代手動改 state | Accepted | 2026-09-27 |
| [0005](0005-cross-day-title-dedup.md) | 跨日標題去重：seenNews 記標題、近 14 天 Jaccard | Accepted（候補方案見 0007） | 2026-10-06 |
| [0006](0006-curation-structured-output-and-salvage.md) | 策展回應：結構化輸出、解析失敗改用備援重試、仍失敗逐則搶救 | Accepted | 2026-10-17 |
| [0007](0007-recent-pushed-titles-in-curation-prompt.md) | 跨日同題：近五天已推標題投影進策展 prompt | Accepted（觀察中） | 2026-10-17 |
| [0008](0008-ci-ignore-scripts-and-test-workflow.md) | 相依的 install script 一律不執行（本機 allowScripts deny、CI --ignore-scripts），另以 test.yml 跑 build、測試與執行期相依稽核 | Accepted（稽核例外見 0010） | 2026-10-23；同日修訂 |
| [0009](0009-gemini-call-timeout.md) | Gemini 呼叫逾時：策展 10 分鐘、其餘 300 秒，逾時不在同一型號重試 | Accepted | 2026-10-27 |
| [0010](0010-audit-allowlist-domutils.md) | 執行期稽核以 GHSA 白名單放行 domutils 的兩則 high，其他 high／critical 照擋 | Accepted | 2026-12-26 |
