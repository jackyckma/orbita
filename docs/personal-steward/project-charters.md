---
status: active
maintained_by: jacky
created: 2026-12-08
purpose: Project charters — goal, autonomy, priority, and budget that any connected AI can read.
related: docs/personal-steward/multi-ai-access.md, docs/personal-steward/portfolio-hub.md, docs/vision/next-stage.md
---

# 專案章程（Phase 1）

每個專案一筆章程，存在 Postgres，以 `client_id` 分開。JSON registry（`portfolio-registry.json`）仍只給 collector 用（要不要拉報告）。**目標、自主權、優先級、預算、狀態、暫時提升，以章程為準。**

Claude、Gemini（MCP）、Orbita Chat 用同一套工具：

| 工具 | 做什麼 |
|------|--------|
| `project_list` | 精簡清單：slug、name、priority_tier、autonomy_level、status、temp_boost、effective_tier。附帶下面的分配規則。 |
| `project_get` | 一筆完整章程，含 goal、constraints、budget、repos、domains、notes，以及變更紀錄。 |
| `project_update` | 只給 hub tenant。每次真正的變更都追加一筆 who / why。不會新建未知的 slug。 |
| `dispatch_cursor_agent` / `dispatch_status` | 派一個 Cursor Cloud Agent 去允許清單裡的 repo，或查看今天派過的與 PR。規則見 [dispatch-cursor-agent.md](dispatch-cursor-agent.md)。 |

`portfolio_brief`（compact 與 full）在每個有對上的專案上帶 `priority_tier`、`autonomy_level`、`temp_boost`、`effective_tier`、`charter_status`。對不上 slug 時，改以 github repo 唯一相符者接合（所以 registry 的 `ai-transformation` 會對上 `ai-transformation-io`）。

Collector registry 另有 `jackyma-info`（`jackyckma/AutoOrbit`）和 `agent-mind-en`（`jackyckma/agent_system_book`），slug 與章程相同，所以 brief 直接對上。兩列都是 `enabled: true`，06:00 UTC 的 repo collector 會寫報告。它們沒有 Coolify application，deploy 線維持略過。

## 欄位

| 欄位 | 值 |
|------|----|
| `slug` | 穩定 id。小寫、數字、連字號。 |
| `name` | 顯示名稱。 |
| `kind` | `product` · `infra` · `assistant` · `experiment` · `content` |
| `goal` | 這個專案要達成什麼。 |
| `constraints` | 這個專案特有的限制。全域的「停下來問」也寫在工具回傳的 `allocation`。 |
| `autonomy_level` | `highest` · `high` · `normal` · `align` |
| `priority_tier` | 1–5。1 最高。 |
| `budget_eur_month` | 歐元／月，可空。`null` 表示沒有專案月預算。 |
| `repos` | `owner/name`。 |
| `domains` | hostname。 |
| `status` | `active` · `paused` |
| `temp_boost` | 可空。`{ tier, until, reason }`。`until` 是 UTC 日（`YYYY-MM-DD`），含當天。 |
| `notes` | 自由筆記，含已知問題。 |
| `updated_at` / `updated_by` | 最後一次變更。 |

`effective_tier` 是算出來的：boost 還在期限內就用 boost 的 tier，否則用 `priority_tier`。

## 自主權，以及一定要停下來問的事

等級從高到低：`highest`、`high`、`normal`、`align`。`align` 表示先跟創辦人對齊再做。

不論等級，下面這些一律停下來問創辦人：

- 錢：超過該專案的 `budget_eur_month`，或合計超過 **€50／月**
- 以創辦人名義對外或涉及法律
- 不可逆
- 安全或憑證
- 敏感個人資料離開 Orbita

## 優先級與創辦人注意力

| Tier | 資源份額 |
|------|----------|
| 1 | 35% |
| 2 | 25% |
| 3 | 20% |
| 4 | 15% |
| 5 | 5% |

沒用完的份額流給其他 tier（work-conserving）。每月重排一次。有時效的事項可以設 `temp_boost`。

一份 brief 裡「needs you」最多 **3** 項，依 `effective_tier` 由高到低（數字小的優先）。Tier 4 與 5 的決定每週批次，不塞進每日 brief。

## 變更紀錄

`project_update` 必須帶 `updated_by`（誰：claude、gemini、orbita-chat、founder…）和 `reason`（為什麼）。有差異才寫入。紀錄是 append-only，這就是之後可讀的學習記錄。`project_get` 回最近 50 筆。

種子只補還沒有的列。創辦人或 AI 改過的章程，再跑種子不會蓋回去。

## 種子（client `personal-jacky`）

API 啟動時會跑一次。也可以：

```bash
DATABASE_URL=... ./scripts/seed-project-charters.sh
```

`prismstudio.cc` **不是**專案。它是 `ai-money-experiments` 筆記裡的共用網域；實驗用的子網域記在那筆章程上。

既有 registry 裡 `enabled: false` 的（kongstory、tango-atelier）章程為 `paused`。powerhouse 依這次決定標 `paused`。ViOS 的 registry 仍是啟用、慢速背景，章程為 `active`、tier 5。

`mynote`（MyNote，`jackyckma/mynote`，`mynote.prismstudio.cc`）是 2026-12-09 的 tier 1 章程，自主權 high、狀態 active。方向 B：文章與知識存在 Orbita，MyNote 是閱讀與編輯器。知識軌筆記 `2ef63b07-c4f0-4a4c-8c60-3780b357d609`。`prismstudio.cc` 本身仍不是專案；這個 hostname 記在 `mynote`，不記在 `ai-money-experiments`。

API 啟動與 `./scripts/seed-project-charters.sh` 都呼叫 `seedProjectCharters`。租戶裡已經有章程時，仍會插入缺少的 slug。已存在的列留在庫裡，不會蓋過後來的修改。生產上的 `personal-jacky` 因此會在下次 API 啟動收到 `mynote`，不必先清空章程。

## 生產環境的開場記憶

`hub/start-here` 若已寫入，會蓋過工具預設文案。請在那筆 memory 加上：先 `project_list` / `project_get`；改章程要 who 與 why。沒有這筆 memory 時，預設文案已經包含這句。
