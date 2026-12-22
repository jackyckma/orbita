---
status: active
maintained_by: jacky
created: 2026-12-11
purpose: Let Gemini, Orbita Chat, or Claude ask Orbita to start a Cursor Cloud Agent, with Orbita enforcing the rules.
related: docs/personal-steward/multi-ai-access.md, docs/personal-steward/project-charters.md, docs/personal-steward/webhook-wake.md
---

# 派一個 Cursor agent

人在香港、開不了 Claude 時，跟 Gemini 或 Orbita Chat 說一句話，Orbita 可以幫你叫一個 Cursor Cloud Agent 去改某個 repo。模型、能改哪些 repo、一天能派幾次，都由 Orbita 決定，聊天那端不能自己改規則。

這不是 `trigger_automation`。那個工具只去敲已經設好的 Maker／Checker webhook。這個工具是新開一個 Cloud Agent，讓它改程式並開 PR。

## 先存好 Cursor API key

1. 到 [cursor.com](https://cursor.com) 的 dashboard，打開 Integrations（或 API keys），建立一把 API key。
2. 打開 Orbita Admin：`https://api.get-orbita.com/admin`。
3. 進 **Credentials**。
4. Client ID 填 `personal-jacky`。
5. Name 填 `cursor_api`（要這個名字，不能改）。
6. Secret 貼上剛才那把 Cursor API key。它是一串普通文字，不是 JSON。
7. 存檔。存完之後畫面不會再把 Secret 顯示出來，Orbita 也不會把它回給任何聊天模型。

沒有這筆 credential 時，工具會直接拒絕，並在訊息裡寫出缺少的名字 `cursor_api`。不會假裝已經派出去。

## 跟 Gemini 怎麼講

連上 Orbita 之後，用白話即可，例如：

- 「派一個 agent 去 mynote 修閱讀器的標題。」
- 「用 research 看一下 orbita 的登入流程，先不要大改。」
- 「debug：mynote 上傳發票後多寄一封登入信，找出原因並開 PR。」
- 「這個 agent bc-… 跑完了嗎？PR 在哪？」

`repo` 用章程 slug（`mynote`、`orbita`），不要叫模型自己選模型，也不要叫它合併 PR。

## 工具

| 工具 | 做什麼 |
|------|--------|
| `dispatch_cursor_agent` | 派工。必填 `repo`（slug）和 `task`（要做的事，最多約 4000 字）。`kind` 可省略，預設 `scoped`；另外可以是 `research` 或 `debug`。可選 `pr_url`（改一個已經存在的 PR 分支）和 `reason`（為什麼派，寫進稽核筆記）。 |
| `dispatch_status` | 只讀。給 `agent_id` 就回那一次的執行狀態和 PR 連結。不給參數就列出這個 client 今天（UTC）派過的紀錄。不會回傳任何 secret。 |

## Orbita 會守的規則

- **只派自己的 repo。** slug 必須對得上 portfolio registry 裡的 `jackyckma/…`，而且這個 client 要有對應的章程。沒有章程、或 slug 對不上，就拒絕。網址從 registry 對出來，呼叫端不能自填任意 GitHub URL。
- **暫停的專案不派。** 章程 `status` 是 `paused`（例如 powerhouse）就拒絕。
- **模型由 Orbita 選。** `scoped` 用 `composer-2.5`（`fast` 關閉）。`research` 和 `debug` 用 `grok-4.7`（`reasoning_effort` 為 high，`fast` 關閉）。這條路徑不會呼叫 Claude Opus。
- **固定的結尾。** 每段任務後面都會加上：不要改 auth、憑證、付款或金錢、正式環境設定、破壞性 SQL；若任務其實需要這些，就停下來，把原因寫在 PR 說明。一次只做一件事，開 PR，不要合併。
- **一天的上限。** 每個 client 每個 UTC 日預設最多 8 次成功派工。環境變數 `ORBITA_DISPATCH_DAILY_CAP` 可以改這個數字。超過時不是錯誤，回傳 `outcome: "daily_cap_reached"`，而且不會去叫 Cursor。
- **Cursor 額度估計為 0。** 若 hub 對 `cursor-cloud-agents` 寫入**新鮮**的 `quota_remaining: 0`，工具回 `outcome: "quota_deferred"`，**不會**呼叫 Cursor API，也不會寫 dispatch 筆記。可選的 `suggested_executor` 只是建議（種子表上常是 `cursor-automations`）；真要改程式可改等 Maker/Checker 拉取，或你在 hub 更新別的執行者。缺欄位或超過 48 小時的估計**不**會因此擋派工。額度數字由 hub 的 `executor_update` 寫入，不是這個工具。
- **兩次之間至少隔 2 分鐘。** 太密會被拒絕，並告訴你還要等多久。
- **有給 `pr_url` 時，** agent 在那個 PR 的分支上改，同時仍要求開 PR（`autoCreatePR`）。
- **每次派工寫一筆筆記。** `type` 是 `dispatch`，`project` 是 repo slug。frontmatter 有 agent id、模型、kind、呼叫這次的 key label、reason。不會寫入 API key。
- **模型階梯筆記。** client `personal-jacky` 若已有筆記 `ec84ee43-8985-4881-92bd-18df7eac721b`，成功派工後會在正文加一行。找不到就略過，不影響派工。

沒有綁 agent principal 的 key（Jacky 的 Gemini 和 Orbita Chat）在 D-006 enforce 模式下不受 scope 限制，可以直接用。有綁 principal 的 key 要派工必須有 scope `dispatch:cursor`；查狀態用既有的 `notes:read`。

回傳裡看得到 agent id、run id、agent 網址，以及實際用的模型。
