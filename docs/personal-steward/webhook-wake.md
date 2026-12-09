# Webhook 立即喚醒 Maker／Checker 與 Grok Bot

Orbita 可以透過 **webhook** 立刻喚醒各專案的 Cursor Automation（Maker／Checker），或 Grok Bot，不必等到下一個排程。

## 創辦人一次性設定（請勿把 URL 或金鑰貼進聊天）

### Cursor Automations（各 repo 的 Maker／Checker）

對 **每一個** 需要即時喚醒的 repo（例如 mynote、AutoOrbit、ai-business、ViOS、AT Autopilot；orbita 已完成）：

1. 在 [Cursor Automations](https://cursor.com/automations) 開啟該 repo 的 **Maker** 與 **Checker**。
2. 在觸發條件中新增 **Webhook** 觸發器，儲存後複製 **Webhook URL** 與 **Bearer API key**（兩者是分開的欄位）。
3. 開啟 Orbita Admin：`https://api.get-orbita.com/admin`（或以本機 `http://127.0.0.1:3000/admin` 測試）。
4. 到 **Credentials**，為 `client_id` `personal-jacky` 新增一筆 secret，格式為 JSON：

   ```json
   {"url":"<webhook url>","key":"<bearer key>"}
   ```

5. **Credential 名稱**必須符合慣例（repo slug 小寫，連字號 `-` 會當成 `_`）：

   | 角色 | 名稱範例 |
   |------|----------|
   | Maker | `cursor_webhook_mynote_maker` |
   | Checker | `cursor_webhook_autoorbit_checker` |
   | orbita（預設） | `cursor_webhook_orbita_maker`／`cursor_webhook_orbita_checker` |

缺名稱或 secret 時，`trigger_automation` 會 **fail-closed**，並在錯誤訊息中標出缺少的 credential 名稱（不會回傳 secret）。

### Grok Bot webhooks

1. 在 Grok Bot 設定取得 webhook URL（與必要時的 bearer key）。
2. 同上在 Admin Credentials 儲存 JSON `{"url":"...","key":"..."}`（若無 key 可只存 URL 字串）。
3. 名稱：`grok_webhook_<target>`，例如 `grok_webhook_research_pilot`。

## MCP 工具

| 工具 | 用途 |
|------|------|
| `wake_targets` | 唯讀：列出已設定的 `cursor_webhook_*`／`grok_webhook_*` 名稱，以及上次觸發時間（**永不**回傳 URL 或 secret） |
| `trigger_automation` | 發送 webhook；payload 僅含 `reason`；並寫入稽核 note |

### `trigger_automation` 參數

- **Cursor（預設）**：`lane`（`maker`｜`checker`）必填；`repo` 選填，預設 `orbita`。
- **Grok**：`executor: "grok"`、`target`（bot slug）必填；不要傳 `lane`。

範例（由創辦人要求時才呼叫，代理不應自行觸發）：

- orbita Checker：`lane=checker`（省略 `repo`）
- mynote Maker：`lane=maker`, `repo=mynote`
- Grok：`executor=grok`, `target=research_pilot`

### 速率限制

同一 credential **預設 10 分鐘內最多觸發一次**（可設環境變數 `ORBITA_WAKE_RATE_LIMIT_SECONDS`）。過快會回傳 rate limit 錯誤，且不會送出 webhook。

## 相關文件

- [connectors-claude.md](./connectors-claude.md) — MCP 連線
- [executor registry](../../packages/lane-portfolio/data/executor-registry.personal-jacky.json) — `cursor-automations`、`grok-bot` 能力說明