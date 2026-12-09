---
status: active
maintained_by: jacky
created: 2026-12-08
purpose: Connect personal-jacky to Gemini, ChatGPT, and Grok over the same MCP server.
related: docs/personal-steward/connectors-claude.md, docs/personal-steward/mcp-oauth-plan.md, docs/personal-steward/project-charters.md, docs/vision/next-stage.md
---

# 多個 AI 使用 Orbita

Claude 是腦，Orbita 是狀態。人不在能開 Claude 的地方時，其他聊天 app 仍讀寫同一個 `client_id`（`personal-jacky`）。伺服器 URL 都是：

`https://api.get-orbita.com/v1/mcp`

這是 Streamable HTTP（POST JSON-RPC），不是舊的 SSE-only transport。登入走 OAuth 2.1 + PKCE S256 + 動態客戶端註冊。同意頁要填 Orbita API key，以及 `client_id` `personal-jacky`。API key 不會交給聊天 app，對方只拿到 OAuth token。

每個 session 先呼叫 **`orbita_start_here`**。它讀 memory `hub/start-here`（personal-jacky 已寫在生產環境），並附上其他工具的短清單。沒有這筆 memory 時，工具回一段預設說明，不編造個人內容。預設說明會告訴模型：`portfolio_brief` 省略 `detail` 就是 **compact**；排工作前先 **`project_list`**，看單一專案用 **`project_get`**（含變更紀錄）。章程欄位與分配規則見 [project-charters.md](project-charters.md)。

`portfolio_brief` 的 `detail` 有兩個值。**compact**（預設）給每個啟用中的專案、每條 edge（repo / deploy / runtime）只回期間內最新一筆：status、updated_at、7 字元 source_sha，以及 shipped、needs_founder、risks、ask（各約 600 字），再加上過期（staleness）與 sha chain 摘要。沒有內嵌報告 JSON，也沒有較舊的報告。目前 7 個專案的 compact 應遠低於 1.5 萬字。**full** 才是先前的完整輸出（期間內每一筆、含內文與內嵌 JSON），24 小時可以到數十萬字；只在要鑽進單一專案時用，並加上 `project`。兩個模式都吃 `project` 篩選。Gemini 自訂 MCP 與 Orbita Chat 用 compact，否則客戶端會卡在連線或把 token 花在整包報告上。

## Orbita Chat — works anywhere

Claude app 在香港開不了、Gemini 自訂 MCP 又限美國時，用瀏覽器直接開 Orbita：

`https://api.get-orbita.com/chat`

這是 orbita-api 上的一頁（手機優先），也是之後 UI（E-18）的起點。對話存在 hub tenant（`ORBITA_HUB_CLIENT_ID`，沒設就是 `personal-jacky`）。模型看得到的工具跟這個 MCP 的 hub 能力同一套（`orbita_start_here`、記憶、筆記、`project_list` / `project_get` / `project_update`、`portfolio_brief`、GitHub 唯讀、`trigger_automation`），另外加上既有的 `web_search`。系統提示會要求 `portfolio_brief` 用 compact，只有鑽進單一專案才傳 `detail=full`，並先用 `project_list` 看 tier 與自主權。預設繁體中文。主模型是 `ANTHROPIC_MODEL`，失敗才改 MiniMax；`ORBITA_CHAT_PROVIDER=minimax` 可以把順序對調。

手機登入：

1. 用手機瀏覽器打開上面的網址（Safari 或 Chrome 都可以）。
2. 貼上跟 `/admin` 相同的 `ORBITA_ADMIN_TOKEN`，按登入。頁面把它 POST 到 `/v1/admin/session`，伺服器回 httpOnly cookie `orbita_admin_session`（12 小時、path `/`）。權杖不會進網址，也不要自己把它加在 query string。
3. 同一支瀏覽器如果已經登入過 `https://api.get-orbita.com/admin`，cookie 涵蓋 `/chat`，不用再貼一次。
4. 登出按頁面上的「登出」，或清掉該站的 cookie。

估計月花費超過 `ORBITA_CHAT_MONTHLY_BUDGET_EUR`（預設 20）時，這一輪不會送給模型。

## Gemini（現在用這個）

Google 公開的資格：個人 Google 帳號、18 歲以上、人在美國、介面英文、Gemini History 要開。工作／學校帳號不行。自訂 app 只能在電腦版 **gemini.google.com** 新增，連上之後手機版也能用。香港行程若畫面沒有 Custom apps，先在 Google 視為美國的網路完成第一次連線。

1. 電腦打開 [gemini.google.com](https://gemini.google.com)。
2. 底部 **Settings → Connected apps**。找不到時改走 **Personal Intelligence → Connected apps**。
3. **Custom apps** 底下選 **Add a custom app**（第一次可能是 “Add a custom app link to get started”）。
4. MCP server URL 填 `https://api.get-orbita.com/v1/mcp`。不要填 Advanced features 的 client id／secret（伺服器有 DCR）。
5. **Next**，照畫面完成登入。瀏覽器會開 Orbita 同意頁：API key + `personal-jacky`。
6. 聊天時輸入 `@`，選這個 app，Gemini 才會用它。寫入類工具 Google 會再要你確認一次。

Gemini 能做的事就是 MCP 工具：記憶、筆記、搜尋、`project_list` / `project_get` / `project_update`、`portfolio_brief`（預設 compact；`detail=full` 只用於單一專案）、GitHub 唯讀、`trigger_automation`，以及 tickets 有打開時的 `ticket_*`。它不代替 Claude hub 去執行決定。`project_update` 只在 hub tenant 成功，而且要寫 who（`updated_by`）和 why（`reason`）。完整報告約數十萬字時，自訂 MCP 會停在 “Connecting to Orbita”。筆記清單 **`note_list`** 現支援 frontmatter 篩選（`type`、`kind`、`project`、`read_status`、`status`）、`updated_since`、`limit`／`cursor` 分頁，以及 `include_frontmatter`（MyNote vault 用）；細節見 `packages/lane-mcp/INTERFACE.md` 與 `memory-conventions.md`。

## ChatGPT

OpenAI 目前的網頁路徑是 **Plugins → + → Add custom MCP server**（有的帳號仍顯示 **Settings → Connectors**）。名稱自訂，URL 同上，驗證選 **OAuth**（留空 client id，讓它走 DCR）。完整的自訂 MCP 以 ChatGPT Business／Enterprise 為主；個人方案若沒有這個入口，就還不能連，這時繼續用 [connectors-chatgpt.md](connectors-chatgpt.md) 的 Custom GPT Actions。

連上之後能呼叫的工具與 Gemini 相同。ChatGPT 會帶 `resource=https://api.get-orbita.com/v1/mcp`，token 的 `aud` 就是這個 URL。

## Grok

[grok.com/connectors](https://grok.com/connectors) → **New Connector** → **Custom**，貼同一個 MCP URL，完成瀏覽器登入。選單名稱若改版，仍是這個 URL 與同一套 OAuth。

Grok 當 MCP 呼叫端時，能做的事與上面相同。Grok **bot** 當 ticket executor 是另一條路，見 [grok-bot-pilot-activation.md](grok-bot-pilot-activation.md)，不要和這個 connector 混在一起。

## hub/inbox

非 Claude 的 AI 只負責把決定**附加**到 memory key `hub/inbox`：先 `memory_get`，再把新的一段接在後面 `memory_put`，不要整筆覆蓋。Claude hub session 讀 `hub/inbox` 並執行。

`hub/start-here` 用 `memory_put` 更新開場說明。這筆 memory 會蓋過 `orbita_start_here` 的預設文案（Orbita Chat 建對話時也會抄進系統提示），所以若要改，請寫上：`portfolio_brief` 預設 `detail=compact`；只有鑽進單一專案時才用 `detail=full` 並帶 `project`；排工作前呼叫 `project_list`，看單一章程用 `project_get`；執行者用 `ticket_list` 找自己的 mandate，清單是空的就立刻結束。repo 裡沒有另外一份 start-here 稿，這段就是要寫進那筆 memory 的說明。沒有這筆 memory 時，工具預設文案已包含同一句。

## 執行者怎麼找到工作

Dispatch 是 ticket queue 加上 executor capability table（方向 note `a73c856d-aecd-44a4-b741-c179d165735e`）。

1. 先 `orbita_whoami`，看自己的 `ticket_role` 和綁定的 mandate。
2. `ticket_list` 只列那些 mandate 裡的工作。清單是空的就**立刻結束**，不要空等。Pull 的執行者（Grok Bot、Cursor Automations、ChatGPT tasks、Gemini）靠自己的節奏來拉；push 的（Cursor cloud agents、Antigravity）由 `how_to_push` 起動。
3. `executor_list` / `executor_get` 讀能力表：誰、push 還是 pull、能力、容量、信任、狀態。personal-jacky 的種子在 `packages/lane-portfolio/data/executor-registry.personal-jacky.json`。Hub 的 `executor_update`（只在 Orbita Chat，不在 MCP）會改一列並留下 before/after，跟 charter 變更一樣。MCP 上的執行者不能改這張表。

生產環境的 `hub/start-here` 會蓋過工具預設文案。請把上面第 2 點補進那筆 memory，否則已連上的客戶端看不到預設句。伺服器的 MCP instructions 與 Orbita Chat 系統提示也寫了同一句，不依賴那筆 memory。

## Poe

Poe 的聊天沒有 MCP client，不能用上面的 URL。Orbita 自己掛一個 Poe **server bot**（Poe 協議，`POST /v1/poe`）。腦是 Poe 上的模型，不是 Orbita 的 Anthropic / MiniMax 金鑰。預設呼叫 [Claude-Sonnet-5.5](https://poe.com/Claude-Sonnet-5.5)（官方 bot handle 就是 `Claude-Sonnet-5.5`）。要換模型，設 `ORBITA_POE_MODEL_BOT` 成另一個 Poe bot handle。模型呼叫的點數記在你的 Poe 訂閱上，不計入 `ORBITA_CHAT_MONTHLY_BUDGET_EUR`。第一次真正對話後，到 Poe 的用量畫面確認有扣點。

Orbita 仍是狀態層。工具沿用 hub 那一套（`orbita_start_here`、記憶、筆記、`project_list` / `project_get` / `project_update`、`portfolio_brief` 預設 compact、GitHub 唯讀、`executor_list` / `executor_get`），在 hub tenant（`ORBITA_HUB_CLIENT_ID`，沒設就是 `personal-jacky`）裡執行。一輪最多 8 次工具呼叫，然後強制要一段文字回答。系統提示預設繁體中文，並帶入 `hub/start-here`，跟 Orbita Chat 一樣。`project` 為 `life/family`，或 `type` 為 `health` / `finance` 的筆記不會從這個 bot 出去。記憶目前沒有敏感標記。`ticket_*` 仍只在 MCP 上（需要 API key 身份）。

這個路徑**不**走 admin cookie、API key 或 OAuth。每一個請求用 bot access key（`Authorization: Bearer`）做固定時間比較。`ORBITA_POE_ALLOWED_USER_IDS` 沒設、是空的、或不包含該 Poe user id 時，bot 只回一段拒絕，不執行任何動作。access key 或允許清單缺了都是關閉（fail closed）。`ORBITA_POE_BOT_ENABLED` 不是 `1` 時，這個 URL 是 404。

在香港用 Poe app 接上：

1. 打開 [poe.com/create_bot](https://poe.com/create_bot)，建立 **server bot**。Server URL 填 `https://api.get-orbita.com/v1/poe`。設成 **private**，不要公開到商店。
2. 建立時 Poe 會給一組 access key。把它放進 Coolify 應用 `orbita-api` 的環境變數 `ORBITA_POE_ACCESS_KEY`。不要貼到聊天、issue 或 git。
3. `ORBITA_POE_ALLOWED_USER_IDS` 先留空。設 `ORBITA_POE_BOT_ENABLED=1`，重新部署。這時所有人都會被拒，這是預期的。模型名稱不用設，預設就是 `Claude-Sonnet-5.5`。
4. 用自己的 Poe app 對這個 bot 發一句話。拒絕訊息裡有你的 Poe user id（形如 `u-...`）。API 日誌同時有一行 `poe user refused`，欄位 `poe_user_id` 是同一個值。
5. 把那個 id 設到 `ORBITA_POE_ALLOWED_USER_IDS`（多個人用逗號分隔），再部署一次。
6. 再發一句真正的問題。回答應來自 Poe 上的 Claude，並可讀你的 hub。到 Poe 確認這次有扣訂閱點數，而不是 Orbita 的模型額度。

## OAuth 發現（給連線失敗時對）

| 檢查 | 位置 |
|------|------|
| Protected resource metadata | `GET /.well-known/oauth-protected-resource` 與 `GET /.well-known/oauth-protected-resource/v1/mcp` |
| 未帶 token 的 MCP | `401`，`WWW-Authenticate` 含 `resource_metadata` |
| Authorization server metadata | `GET /.well-known/oauth-authorization-server`（`code_challenge_methods_supported` 含 `S256`，有 `registration_endpoint`，grant 含 `refresh_token`） |
| 同意與換 token | `GET /oauth/authorize`、`POST /oauth/token` |
| redirect | DCR 接受任何 `https://` redirect URI |
