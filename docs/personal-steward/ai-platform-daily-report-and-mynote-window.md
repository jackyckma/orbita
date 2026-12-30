---
status: active
maintained_by: jacky
created: 2026-12-20
purpose: Founder direction 2026-12-20 — daily per-platform work report, candidate platforms, and MyNote as the window onto Orbita notes.
related: docs/autopilot/roadmap.json (E-32, E-33, E-34), docs/personal-steward/portfolio-hub.md, docs/personal-steward/memory-conventions.md
---

# AI 平台日報與 MyNote 視窗

2026-12-20 創辦人方向。這份筆記是規劃與研究，不改產品程式。數字規則：量得到才寫數字；量不到就寫 **unavailable**。不把缺值、過期估計、或方案內用量 API 回傳的 0，顯示成「用了 0」。

預算假設：每月 **EUR 50** 是 Orbita 這一側的增量上限（聊天、assist、embedding、新工具）。Claude、ChatGPT、Cursor、Grok、Antigravity 既有訂閱不在這次重買。新平台若要月費，必須先證明塞得進這 50 歐元，且不擠掉已在用的聊天上限。

## A. 每天每個平台能量到什麼

平台是一小組預設值：Claude、ChatGPT、Cursor、Grok、Antigravity。Muse 先不列入日報列，見 B。

「今天」指一個 UTC 日。日報先用 **已經在 Orbita 裡的資料** 做，並出現在 `portfolio_brief`。廠商用量 API 這次不接：E-30 已寫明本倉庫沒有 Cursor、OpenAI、xAI、Google 的用量客戶端，也不要為了日報新增。

### 倉庫裡現有的來源

| 來源 | 實際有什麼 | 沒有什麼 |
|------|------------|----------|
| `executor_capabilities` | 執行者列：provider、status、dispatch。可選 `quota_remaining`、`quota_resets_at`、`quota_estimated_at`。種子檔沒有這三個鍵。唯一寫入者是 hub `executor_update`。 | 不是廠商餘額。缺鍵必須省略，不能當 0。 |
| E-30（T-0139、T-0140 已合併；T-0141、T-0142 仍 ready） | 三欄都在、估計新於 48 小時、且 `quota_resets_at` 在未來，才算可用估計。`quota_remaining === 0` 是 short。 | 日報不重做派工延後。缺估計或過期 = unavailable。 |
| `usage_ledger` | 只在 Orbita Chat（`source = chat`）與 `assist_complete`（`source` 以 `assist:` 開頭）寫入。`tokens` 與 `eur` 來自該次回應的估計。 | 沒有 Claude.ai、ChatGPT、Cursor、Grok、Antigravity 的 token。不能把 chat 的 token 算到 Claude 平台列。 |
| `harness_runs` | 每次執行：status、trigger、error、started_at、finished_at。 | 沒有平台、沒有 token。這是 Orbita 排程，不是五個平台之一。 |
| `agent_audit` | principal、surface、operation、decision、reason_code、時間。正式環境 principals 已開。 | 沒有 token、沒有工作內容、沒有配額。 |
| 派工稽核筆記 | `type = dispatch`：repo、model、kind、outcome、agent id。`dispatch_status` 不帶參數時列出今天的這些筆記。 | 沒有 token。outcome 是 dispatched、daily_cap_reached 等，不是方案剩餘量。 |
| `trigger_automation` 筆記 | `type = instruction`，outcome 為 sent、failed 或 daily_cap_reached；cursor 或 grok。 | 喚醒次數，不是該平台做完的工作，也沒有 token。 |
| Runner heartbeat | memory `runner/wsl-home/heartbeat`：`at`、`engines.codex`、`engines.antigravity`、`last_result`。超過 45 分鐘視為離線。 | 沒有每日任務數、token、錯誤清單、剩餘配額。 |
| 工單 | `ticket_list` 有 status、owner、時間，並有 limit／cursor。種子裡 grok-bot、chatgpt-tasks、wsl-home-runner 仍是 planned。 | 工單 owner 對得上執行者時，才能算「這個平台經 Orbita 處理的件數」。對不上就不要猜。 |

### 平台對照（今天）

每一格標 **measured**（Orbita 已存、可數）、**estimated**（hub 寫入且仍新鮮的估計）、或 **unavailable**。

| 平台 | 任務數 | Token | 錯誤 | 剩餘配額 |
|------|--------|-------|------|----------|
| Claude | **measured**：僅限能歸到 `claude-hub` 的 Orbita 工單或稽核。claude.ai 與 Claude Code 裡、沒寫回 Orbita 的對話：**unavailable**。 | **unavailable**。`usage_ledger` 的 chat／assist 是 Orbita 自己的模型呼叫，不列入本列。Console 的 Usage and Cost Analytics API 要組織 Admin 金鑰，且不涵蓋 claude.ai 方案用量。 | **measured**：僅限上述 Orbita 列上的失敗。產品內錯誤：**unavailable**。 | **unavailable**。方案剩餘量在 claude.ai Settings → Usage，沒有給個人方案的公開讀取 API。新鮮的 executor 估計若存在，另標 **estimated**，並寫明是 hub 估計。 |
| ChatGPT | **measured**：僅限 owner 為 `chatgpt-tasks` 的工單（該列目前是 planned，沒有列就是 0 件「經 Orbita」，不是「ChatGPT 沒做事」）。ChatGPT 產品內對話：**unavailable**。 | **unavailable**。Organization Usage API 量的是 API 組織，不是 ChatGPT Plus／Pro 對話。 | **measured**：僅限上述工單。產品內：**unavailable**。 | **unavailable**。剩餘量在 ChatGPT Settings → Usage。API 的 `x-ratelimit-remaining-*` 是 API 速率，不是 ChatGPT 方案餘額。 |
| Cursor | **measured**：當日 `type = dispatch` 且 outcome 為 dispatched 的筆記數，加上 cursor 的 `trigger_automation` 喚醒次數。兩者分開列，喚醒不當成完成的任務。編輯器裡的手動工作：**unavailable**。 | **unavailable**。官方 Cloud Agents API `GET /v1/agents/{id}/usage` 在沒有記錄到用量時各欄回 0。創辦人已知：方案內工作這支 API 回 0 token。0 不能顯示成用量。Team Admin API 的 usage events 只適用 Team，且本倉庫不接。 | **measured**：dispatch 或喚醒筆記上的失敗 outcome。Cloud Agent 執行失敗若沒寫回筆記：**unavailable**。 | **unavailable**，除非該執行者列有新鮮的 E-30 估計（**estimated**）。個人方案剩餘量在儀表板，沒有已核對的個人剩餘量 API。 |
| Grok | **measured**：僅限 owner 為 `grok-bot` 的工單，以及 grok 的喚醒筆記（分開列）。grok-bot 目前是 planned。Grok 對話與 Grok Build：**unavailable**。 | **unavailable**。Management API 的 usage 是 xAI API 團隊帳單，不是 SuperGrok 每週用量池。 | **measured**：上述 Orbita 列。產品內：**unavailable**。 | **unavailable**。剩餘百分比在 Grok Settings → Usage。新鮮 executor 估計才標 **estimated**。 |
| Antigravity | **measured**：heartbeat 的 `engines.antigravity` 只證明 CLI 在不在，以及 `last_result`。每日任務數：**unavailable**，除非工單或 runner 結果能歸到這次執行。種子列 `antigravity` 仍是 planned。 | **unavailable**。官方文件沒有 token 用量 API。 | **measured**：僅當 `last_result` 或工單寫了失敗。否則 **unavailable**。 | **unavailable** 於 Orbita。官方 CLI `agy usage --json`（v1.5.22 起）可在已登入的那台機器印出剩餘量與重置時間；家用 runner 今天沒有把這份輸出寫進 heartbeat。在寫入之前，日報不得填數字。 |

### `portfolio_brief` 的 `platforms` 合約（E-32 已實作）

Hub 工具 `portfolio_brief`（`detail=compact` 與 `detail=full` 相同）在 brief 根上輸出：

- **`platforms`**：長度 5 的陣列，順序為 `claude`、`chatgpt`、`cursor`、`grok`、`antigravity`。每一列有 `id`、`day`（UTC `YYYY-MM-DD`，來自 brief 的 `until`）、`tasks`、`wakes`、`tokens`、`errors`、`quota`，以及可選的 `what`（短文標題／結果，有上限）。
- **`platforms_unattributed`**：單一計量物件，代表當日無法歸到任一平台列的工作；**不**為了湊數字而把這些列硬塞進某個平台。

六個指標（含 `platforms_unattributed`）共用同一形狀 **`{ value, kind, source }`**：

| `kind` | `value` | 意義 |
|--------|---------|------|
| `measured` | 非負整數 | Orbita 已存、可歸因、可數（例如當日 dispatched 的 dispatch 筆記、工單查詢後的件數）。 |
| `estimated` | 非負整數 | 仍新鮮的 hub executor 配額估計（E-30 四十八小時規則）；**包含 hub 寫入的 `quota_remaining === 0`**。 |
| `unavailable` | 字串 **`unavailable`** | 量不到或不得猜；**不得**用 `0` 或 `null` 代替缺值。 |

實作規則（與上表對照，程式在 `packages/lane-portfolio/src/platform-daily-report.ts`）：

- **Token**：五個平台列的 `tokens` 永遠是 `kind: unavailable`、`value: "unavailable"`。不讀廠商 API，不把 `usage_ledger` 的 chat／assist token 抄到平台列。Cursor Cloud Agents **`GET /v1/agents/{id}/usage` 在方案內工作回傳全 0** 時，在日報語意裡仍是 **unavailable**，不是「用了 0 token」；創辦人已知：**方案內工作這支 API 回 0 token**。
- **配額**：只有該平台 executor 列通過 E-30 新鮮度時才是 `estimated`；否則 `unavailable`。
- **任務**：ChatGPT／Grok 在工單未查詢或種子沒有對應 owner 時是 `unavailable`，不是 0；查詢成功且零筆才是 `measured` 0。

沒有任何平台列可以出現捏造的 token 或配額。合約細節亦見 `packages/lane-mcp/INTERFACE.md` 的 `portfolio_brief` 一節。

Cursor 與 Grok 若同屬 The X Subscription，方案用量池是共用的。日報仍分兩列，但配額在沒有分開的讀數時兩列都是 unavailable，不把同一池拆成兩個假數字。

### 官方文件（查閱日 2026-12-20）

- Cursor Cloud Agents API，Get Agent Usage：<https://cursor.com/docs/cloud-agent/api/endpoints> — 無記錄用量的 run 回傳 0。
- Cursor Admin API（Team）：<https://cursor.com/docs/account/teams/admin-api> — daily usage 與 filtered usage events。
- Cursor 方案與用量查看位置：<https://cursor.com/help/account-and-billing/pricing>
- Claude 方案用量在 Settings → Usage：<https://support.claude.com/en/articles/11647753-how-do-usage-and-length-limits-work>
- Claude Usage and Cost Analytics API（Console／Enterprise 組織）：<https://platform.claude.com/docs/en/manage-claude/usage-cost-analytics-api>
- ChatGPT 與 Codex 共用額度、Settings → Usage：<https://help.openai.com/en/articles/20001625-understanding-chatgpt-and-codex-shared-usage-limits>
- OpenAI API usage／costs：<https://help.openai.com/en/articles/10478918-reviewing-api-usage-and-costs>
- Grok 用量查看：<https://grok.com/help/usage-and-limits/how-do-i-check-my-usage>
- xAI Management API usage：<https://docs.grok.com/developers/rest-api-reference/management/billing>
- Antigravity `agy usage`：<https://antigravity.google/docs/cli/commands/usage/>
- Antigravity 方案配額：<https://antigravity.google/docs/plans/>

## B. 還值得加哪些平台

比較的是「現有五個平台沒有的那一件事」。建議只有 add、try、skip。

| 候選 | 多出來的那一件事 | 自架 | 費用（相對 EUR 50） | Orbita 如何開始、如何讀結果 | 安全風險 | 建議 |
|------|------------------|------|---------------------|------------------------------|----------|------|
| n8n | 跨 SaaS 的持久工作流：重試、分支、連接器。現有平台是推理代理，Orbita harness 是自家 cron，都不是整合匯流排。 | Community 版可自架，授權免費。 | 自架授權 EUR 0，但要吃現有主機的 CPU／RAM。Cloud Starter 為每月 20 歐元（年繳），會佔掉預算很大一塊。 | 開始：對已發布工作流的正式 Webhook URL POST。讀結果：`GET /api/v1/executions/{id}`，標頭 `X-N8N-API-KEY`。 | 工作流裡會放第三方憑證；webhook 若無驗證等於公開入口。自架要把實例放在內網或加驗證。 | **try**：只考慮自架 Community，且先有一件現有平台做不到的具名串接。不買 Cloud。 |
| Muse（Meta 個人代理） | 帶持久雲端電腦、瀏覽器、連接器與電話的生活代理。寫程式與改 repo 已有 Cursor。 | 否。 | 免費層有用量上限。Power 每月 20 美元，Maximum 每月 100 美元。地區仍在 limited testing。 | 官方連接器是反方向：Muse 來呼叫你的 MCP／API。沒有公開 API 讓 Orbita 啟動個人 Muse 並讀回結果。Muse Code／Model API 是另一條開發者產品，不是這個個人代理。 | Meta 帳號、連接器可讀信箱與行事曆；自訂連接器由 Muse 自己接，Meta 不審查。 | **skip**（現在）。沒有啟動與讀回的合約，付費層也超出「先證明再加」。 |
| Activepieces | 與 n8n 同類的連接器自動化。 | Community 可自架，核心 MIT。 | 自架 0。Cloud Plus 每月 20 美元。 | 與 n8n 相同模式：觸發 flow，再讀執行紀錄。不必同時養兩套。 | 與 n8n 相同：憑證與觸發 URL。 | **skip**：若要自動化匯流排，只試 n8n 一套。 |
| Windmill | 以腳本與 DAG 跑內部工作，不是新的推理平台。 | Community 可自架，AGPLv3。文件寫明 2 CPU、4 GB RAM 可起。 | 自架 Community 0。Enterprise 自架標價從每月 120 美元起。 | HTTP 觸發腳本或 flow，再讀 job 結果。 | 工作節點能跑任意腳本，等同多一台有憑證的執行環境。 | **skip**：Orbita harness 已能排程自家工作。 |
| GitHub Copilot cloud agent | 在 GitHub 上把 issue 交給雲端代理並開 PR。與已在用的 Cursor Cloud Agent 重疊。 | 否。 | Copilot Pro 每月 10 美元，用量走 AI credits。 | `POST /agents/repos/{owner}/{repo}/tasks`，或以 issue assignee `copilot-swe-agent[bot]`。結果看 task 狀態與 PR。API 仍是 public preview。 | 代理對 repo 有寫入與開 PR 的權限，與 Cursor 派工同一類風險，卻多一個帳單。 | **skip**：不增加現有組合沒有的能力。 |
| Zapier | 託管連接器數量多。 | 否。官方方案是 Zapier 託管。 | Professional 年繳每月 19.99 美元起（750 tasks）；月繳每月 29.99 美元。免費層 100 tasks。 | Zapier MCP 或 webhook 觸發；結果留在 Zapier 執行紀錄。 | 第三方代管全部連接憑證與任務內容。 | **skip**：不能自架，月費擠壓 EUR 50。 |

n8n 的代理能不能補上其他平台沒有的東西：能補的是「沒有模型也能穩定跑完的跨系統步驟」，以及把外部事件送進 Orbita。它補不上更好的寫程式或研究。所以是 try，而且要先有那一件具名工作，不是先裝平台。

### B 的來源（查閱日 2026-12-20）

- n8n 方案：<https://n8n.io/pricing/>
- n8n Community 功能：<https://docs.n8n.io/deploy/host-n8n/community-edition-features>
- n8n Webhook：<https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.webhook>
- n8n Executions API：<https://docs.n8n.io/connect/n8n-api/build-and-run/executions>
- Muse 訂閱：<https://www.meta.com/help/subscriptions/1021145227643680/>
- Muse 產品：<https://ai.meta.com/muse/>
- Muse 連接器：<https://www.meta.com/help/superintelligence/1687253048996149/>
- Muse Code（分開的開發者 CLI，不是個人代理的啟動 API）：<https://dev.meta.ai/docs/muse-code>
- Activepieces 方案：<https://www.activepieces.com/pricing>
- Activepieces 自架：<https://www.activepieces.com/docs/install/options/docker-compose>
- Windmill 方案：<https://www.windmill.dev/pricing>
- Windmill 自架：<https://www.windmill.dev/docs/advanced/self_host>
- Copilot cloud agent API：<https://docs.github.com/en/copilot/how-tos/use-copilot-agents/cloud-agent/use-cloud-agent-via-the-api>
- Copilot 個人方案用量：<https://docs.github.com/en/copilot/concepts/billing-and-usage/individuals/billing>
- Zapier 方案：<https://zapier.com/pricing>

## C. MyNote 作為 Orbita 檔案系統的視窗

方向 B：文章與知識在 Orbita，MyNote 負責看與改。兩邊都是同一人的私人基礎設施，好用比產品邊界重要。目標規模是 1 萬到 10 萬篇。

### 現有工具與缺口

| 需要 | 現在 | 最小合約 |
|------|------|----------|
| 知識 | `note_list` 可用 `type`、`project`、`updated_since`、`limit`（預設 50、最大 200）、`cursor`。REST `GET /v1/notes` 另有 `until`。MCP `note_list` 沒有 `until`。 | MCP `note_list` 加上 `until`（ISO-8601，`updated_at` 上界不含）。其餘參數不變。知識用既有 `type`：`chapter`、`spec`、`field-note`、`meeting`、`registry`。不新增文件庫。 |
| 報告 | `portfolio_brief` 預設 compact；`note_list` 可篩 `type=report`。 | 不新做報告 API。MyNote 用 `note_list`（`type=report`，`limit` 最大 200，`cursor` 翻頁）加 `note_get`。日報若寫成 `type=report` 筆記，走同一條。 |
| 工單 | `ORBITA_TICKETS_ENABLED=1` 時已有 `ticket_list`（limit 最大 200、cursor）與 `ticket_get`。 | 不新做工單協定。缺口是 MyNote 的呼叫身分要有 `tickets:read`。旗標關閉時，畫面顯示工單 unavailable，不假裝空清單就是沒有工作。 |
| 計畫 | 沒有獨立的 plan 物件。章程在 `project_list`／`project_get`。 | 計畫若是筆記，用 `note_list` 的 `type` 或 `kind` 篩。不新增 plan 表。 |
| 搜尋 | `note_search` 只有 `query` 與 `top_k`（1 到 20）。有 embedding 走向量，否則 title＋body 的 `ILIKE`，每個詞都要中。 | 加上可選 `project`、`type`、`since`、`until`。`limit` 預設 20、最大 50。用 `cursor` 翻頁，回應可含 `next_cursor`。保留 `retrieval`（`vector` 或 `keyword`）。某一頁的向量路徑失敗時，該次回應標 keyword，不改寫成空的成功。 |
| 文件關係 | `note_links` 只列從這篇出去的邊，沒有分頁。`note_neighbors` 深度 1 到 5（服務端最多 4），並回傳鄰居 **body**。 | `note_links` 加 `direction`（`out`、`in`、`both`，預設 `out`）、`limit`（預設 50、最大 200）、`cursor`。只回 id、rel、方向、時間，不回 body。`note_neighbors` 加 `limit`（預設 50、最大 100），預設不回 body；要正文再用 `note_get`。 |

### MyNote 讀取對照表（E-34，T-0148／T-0149 已落地）

MyNote 不另開文件庫；下列是唯一讀取路徑。寫入與 REST 鏡像見 `memory-conventions.md` 的 **MyNote read map** 與 `packages/lane-mcp/INTERFACE.md`。

| 讀什麼 | 怎麼讀 | 備註 |
|--------|--------|------|
| **知識** | `note_list` 用 `type` 和／或 `kind`（例如 `chapter`、`spec`、`field-note`、`meeting`、`registry`），再加 `project`、`updated_since`、`until`、`limit`／`cursor`；正文用 `note_get`。 | 與 hub workflow 的 `report`／`instruction` 等同表篩選。一次只翻頁，不拉全庫。 |
| **計畫** | 沒有 plan 表。計畫若存成筆記，用 `note_list` 的 `type` 或 `kind` 篩，再用 `note_get`。專案章程用 `project_list`／`project_get`。 | 不新增 plan 物件或表。 |
| **報告** | `note_list` 且 `type=report`（可加 `project`、`since`／`updated_since`、`until`）加 `note_get`；聚合日報用 MCP `portfolio_brief`（預設 `detail=compact`，與 `full` 的 `platforms` 合約相同）。 | 日報平台列語意見上文 A；量不到指標顯示 **unavailable**，不用 0 代替缺值。 |
| **工單** | 僅當環境變數 **`ORBITA_TICKETS_ENABLED=1`** 時呼叫 `ticket_list`（`limit` 最大 200、`cursor`）與 `ticket_get`；呼叫身分需 `tickets:read`。 | 旗標未開時，MyNote 應顯示工單 **unavailable**，不得把空 REST 回應當成「沒有工單」。 |
| **搜尋** | `note_search`（REST：`GET /v1/notes/search`）：必填 `query`；可選 `project`、`type`、`since`、`until`、`limit`（預設 20、最大 50）、`cursor`；`top_k` 為舊別名（最大 20）。回應含 `retrieval`（`vector` 或 `keyword`）與可選 `next_cursor`。 | 合約與 T-0148 一致；索引與 10 萬篇效能是 T-0151，不影響此讀取對照。 |
| **連結與鄰居** | `note_links`：`direction` 預設 `out`，可加 `in`／`both`、`limit`／`cursor`，連結列不含 `body`。`note_neighbors`：`depth` 1–5、`limit`（預設 50、最大 100）；預設鄰居不含 `body`，需要時 `include_body=true` 或 `note_get`。 | 合約與 T-0149 一致。 |

### 1 萬到 10 萬篇時，搜尋與 note_links 撐不撐得住

`notes` 有 `(client_id, updated_at DESC)` 與 frontmatter GIN。`init.sql` 沒有 `notes.embedding` 的 HNSW 或 IVFFlat，也沒有 title／body 的 trigram 或全文索引。

- **向量搜尋**：現在是對該 client 所有非空 embedding 做精確的 `ORDER BY embedding <=> query LIMIT k`。1 萬篇在單人庫上通常還能用，但每次搜尋都掃過全部向量。到 10 萬篇，這是每次查詢的線性掃描，不能當日常視窗。要先有向量索引，搜尋合約本身不用改。
- **關鍵字搜尋**：`ILIKE '%詞%'` 無法用普通 B-tree。1 萬篇會開始變慢，10 萬篇會長時間佔住資料庫。在加索引之前，關鍵字路徑只適合作為 embedding 不可用時的退路，不適合當 MyNote 的主搜尋。正式環境目前 embedding 仍可能是 degraded，所以這條退路會被真的走到。
- **`note_links`**：已有 `(client_id, from_id)` 與 `(client_id, to_id)`。依單篇取邊，在 10 萬篇、邊數隨文件線性成長時，單次查詢仍是索引查找，這部分撐得住。撐不住的是沒有上限的鄰居展開，以及把鄰居全文一次送出。所以上面的合約先加 limit，不先改資料模型。
- **`note_list`**：已用 `updated_at` 與 cursor，10 萬篇可以翻頁。MyNote 不應一次拉全庫。

結論：關係表的單點讀取可以留到 10 萬篇；關鍵字與向量搜尋以現在的查詢形狀不能。E-34 先補分頁與篩選，再補索引。索引任務要能用「索引存在」與一則查詢計畫檢查來驗收，不在這份規劃 PR 裡改 SQL。

## 路線圖怎麼拆

- **E-32**（approved）：每日平台日報。不重做 E-30 的配額欄位與派工延後，也不做 E-31 的巡邏建議。
- **E-33**（proposed）：候選平台。未批准前不拆 ready 任務。
- **E-34**（approved）：MyNote 視窗的最小讀取合約與規模。

任務順序：T-0143 → T-0144 → T-0145 → T-0146 → T-0147 → T-0148 → T-0149 → T-0150 → T-0151。T-0147 不依賴日報，可在 T-0143 之後與 A 的後續任務並行；上面的順序是建議的單一佇列。

## 創辦人改列 backlog 的三件任務

結構裡沒有 `deferred`。既有狀態裡表示「先不做、也不要再問」的是 **`blocked`**。T-0092、T-0093 已用這個狀態表示延後。

T-0081、T-0105、T-0110 改為 `blocked`，並加上 feedback：`founder 2026-12-20: backlog, do not ask`。

`portfolio_brief` 的 needs-you 來自報告裡的 `needs_founder`。收集器只把 `needs_human` 寫進 `needs_founder`（`in_review` 進 `waiting_on_external`）。`blocked` 不會進入 `needs_founder`，因此也不會進入 `needs_you`。`ask` 同樣只看 `needs_human`。這三件會留在 backlog 計數的 blocked，不會再被當成要創辦人回答的事項。

T-0131 維持原狀，這次不改。T-0111 仍依賴 T-0110；T-0110 改為 blocked 之後，T-0111 在依賴完成前不會被派工。這次不改 T-0111。
