# 0010. 執行期稽核以 GHSA 白名單放行 domutils 的兩則 high，其他 high／critical 照擋

- **狀態**：Accepted
- **日期**：2026-12-26
- **相關**：[ADR 0008](0008-ci-ignore-scripts-and-test-workflow.md)（稽核 job）；開發指南 §8.y；`scripts/audit-prod.cjs`、`.github/workflows/test.yml`、`package.json` `overrides`

## 脈絡

2026-12 的 domutils、parse5 公告讓 `npm audit --omit=dev --audit-level=high` 失敗。兩者都經由 cheerio 1.2.0（已是最新版）帶入。
parse5 以 `overrides` 換到 8.x 後通過驗證；domutils 4.1.2 不再匯出 `isTag`，css-select 5.2.2 因此拋例外，Trending 解析 6 頁
全部失敗，override 移除。domutils 3.x 沒有修正版。cheerio 在本專案只用來解析 GitHub Trending 頁，實際曝露低。

## 決策

`audit` job 改跑 `scripts/audit-prod.cjs`：放行 `GHSA-42h4-gpjh-8xhf`、`GHSA-67qx-9g9r-35qr`（皆 domutils），其他 high／critical
照擋；被連帶標記的上層套件只沿 `via` 追到公告本身判斷。audit 指令失敗或輸出無法解析時 job 失敗。

## 否決的替代方案

- override domutils 到 4.x（使用者裁決「驗得過才留」，驗證未過）→ Trending 解析全部失敗。
- 照 `npm audit fix --force` 裝 `cheerio@0.22.0` → 是降版。
- 維持 ADR 0008 原做法（記進 `docs/plans/`、接受紅燈到上游修正）→ 使用者 2026-12-26 裁決改為只放行已知公告（理由未述）。

## 後果與觀察

- 退場條件：cheerio 換到已修正的 domutils 後，移除白名單；腳本遇到本次未出現的項目會印出提示。
- 新的 domutils 公告（不同 GHSA）仍會擋下，需重新裁決。
- 僅放寬這兩則，不調高 `--audit-level`、不移除 job。
