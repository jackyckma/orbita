---
status: active
maintained_by: jacky
created: 2026-12-10
---

# 家用電腦 runner（WSL）

這是家裡那台**一直開著**的 Windows 電腦。你用遠端桌面連進去，螢幕平常不接。它以前會自己悄悄斷線。這份說明讓它每 10 分鐘自己問 Orbita「有沒有派給我的工作」；沒有就立刻結束。另外每 15 分鐘寫一筆心跳，讓每天的 chief-of-staff 知道這台電腦還活著。

程式在 repo 的 `runners/wsl/`。它只用 bash 和 Node.js 22 自帶的功能，不要在這台電腦上為了 runner 再裝一套 npm 套件。真正寫程式的預設是已經登入的 Codex CLI。Antigravity CLI 是可選的第二個引擎，哪邊的額度還有就用哪邊。

執行者 id 是 `wsl-home-runner`（pull、能力 code/docs、狀態 planned）。種子在 `packages/lane-portfolio/data/executor-registry.personal-jacky.json`。

每次 pull tick 在寫完心跳之後會用 MCP `executor_get` 讀自己的額度估計。若三個欄位齊全、估計還新（48 小時內）、`quota_remaining` 是剛好 0，這一輪就不會 `ticket_list` 或 claim（畫面上會出現 `quota deferred`，`state.json` 的 `last_result` 也是 `quota_deferred`）。`executor_get` 失敗、逾時、或沒有 executor 物件時不跳過，行為跟以前一樣繼續拉票。

## 你會用到的兩個密碼，不要混在一起

| 東西 | 放哪 | 可以貼到聊天嗎 |
|------|------|----------------|
| Admin token | 只在瀏覽器登入 https://api.get-orbita.com/admin 時用 | 不要 |
| API key（`ORBITA_API_KEY`） | 只寫進 `~/.config/orbita-runner/env` | 不要 |

Runner 不會把 API key 印在畫面上。自己也不要 `cat` 那個檔，不要把它貼進記事、郵件、或工單。

## 1. 打開 Ubuntu，確認是這台 WSL

在遠端桌面裡打開 **Ubuntu**（開始功能表搜尋 Ubuntu）。出現命令列之後，貼上：

```bash
echo "$USER"
uname -a
```

記得這個 Linux 使用者名稱，後面會用到。Windows 使用者名稱不一定相同。

看 WSL 的發行版名稱（在 **Windows PowerShell** 裡）：

```powershell
wsl -l -v
```

下面若寫 `Ubuntu`，就用 Ubuntu。若名稱不同，把後面的 `Ubuntu` 換成那一行的名字。

## 2. 讓 WSL 使用 systemd

在 Ubuntu 裡：

```bash
sudo nano /etc/wsl.conf
```

檔案裡要有這兩行（已有別的段落就留著，只補上這段）：

```ini
[boot]
systemd=true
```

存檔：`Ctrl+O`、Enter、`Ctrl+X`。

回到 **PowerShell**：

```powershell
wsl --shutdown
```

再開 Ubuntu。確認第一個程式是 systemd：

```bash
ps -p 1 -o comm=
```

應印出 `systemd`。若是 `init`，代表 `wsl.conf` 沒存好，或關機後沒有重新打開 Ubuntu。

讓使用者的 timer 在沒有人登入 Linux 時也跑：

```bash
sudo loginctl enable-linger "$USER"
```

再做一次 PowerShell 的 `wsl --shutdown`，然後再開 Ubuntu。

## 3. 不要讓 WSL 閒置後自己關掉

在 Windows 檔案總管的網址列貼上 `%UserProfile%` 再按 Enter。

用記事本新增一個檔，檔名正好是 `.wslconfig`。存檔時「存檔類型」選 **所有檔案**，避免變成 `.wslconfig.txt`。內容：

```ini
[wsl2]
vmIdleTimeout=-1
```

存好之後，PowerShell 再跑一次 `wsl --shutdown`，然後再開 Ubuntu。

## 4. Windows 不要睡眠

這台電腦沒有人坐在前面。遠端桌面關掉之後，Windows 若去睡覺，WSL 會一起停，心跳就斷了。

1. **設定 → 系統 → 電源與電池**（或 **電源**）。
2. 接上電源時，「讓裝置進入睡眠」選 **永不**。螢幕可以關掉，睡眠不要。
3. 若看得到「其他電源設定」：打開 **選擇電源按鈕的功能** → **變更目前無法使用的設定** → 取消 **開啟快速啟動**。快速啟動會讓「開機時執行」的工作排程有時不跑。

用系統管理員身分打開 PowerShell，貼上（數字 0 代表永不）：

```powershell
powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0
powercfg /hibernate off
```

## 5. 開機與登入時把 WSL 叫醒

1. 開始功能表搜尋 **工作排程器**，打開。
2. 右邊選 **建立工作**（用這個，不用「建立基本工作」）。
3. 一般：名稱寫 `Start WSL for Orbita`。選 **不論使用者登入與否均執行**。Windows 會問一次你的 Windows 密碼，這是為了在沒有人遠端進來時也能跑。
4. 觸發程序：新增兩個。一個是 **啟動時**，一個是 **登入時**。
5. 動作：開始程式。程式填 `C:\Windows\System32\wsl.exe`。新增引數填：

```text
-d Ubuntu --exec /bin/true
```

6. 條件：這台桌機一直插著電源，「只有在電腦使用 AC 電源時才啟動工作」可以留著。不要勾「只有在下列網路連線可用時才啟動」。
7. 按確定。在工作排程器裡對這個工作按 **執行**。然後回 Ubuntu 看 `ps -p 1 -o comm=` 仍是 `systemd`。

## 6. 安裝 Node.js 22、gh、Codex

以下都在 **Ubuntu** 裡貼上。

Node.js 22：

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node -v
```

`node -v` 要出現 `v22` 開頭。

GitHub CLI：

```bash
(type -p wget >/dev/null || sudo apt-get install wget -y)
sudo mkdir -p -m 755 /etc/apt/keyrings
wget -qO- https://cli.github.com/packages/githubcli-archive-keyring.gpg | sudo tee /etc/apt/keyrings/githubcli-archive-keyring.gpg > /dev/null
sudo chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | sudo tee /etc/apt/sources.list.d/github-cli.list > /dev/null
sudo apt-get update
sudo apt-get install -y gh
gh --version
```

Codex CLI（全域指令，不是這個 repo 的依賴）：

```bash
sudo npm install -g @openai/codex
codex --version
```

## 7. 登入 GitHub 和 Codex

在 Ubuntu 裡：

```bash
gh auth login
```

選 GitHub.com、HTTPS、用瀏覽器登入。遠端桌面裡會開瀏覽器或給你一組碼，在這台電腦的瀏覽器完成即可。接著：

```bash
gh auth setup-git
```

這一步讓之後的 `git push` 不用再問密碼。

```bash
codex login
```

它會給一個網址。用這台電腦的瀏覽器打開，登入你的 ChatGPT / Codex 帳號。完成後再跑一次 `codex --version`，要能印出版本。

## 安裝 Antigravity CLI（可選）

這不是 npm 套件，也不用這台機器上的 Node.js 22。Node 22（`/usr/bin/node`）仍然只給 runner 用。Antigravity CLI 是 Google 的一支程式，指令名稱是 `agy`，裝好後放在 `~/.local/bin/agy`。

下面四份是官方說明，步驟以它們為準：

- 安裝與檢查版本：[Get started](https://antigravity.google/docs/getting-started)（Linux：`curl -fsSL https://antigravity.google/cli/install.sh | bash`，然後 `agy --version`）
- 同一支安裝腳本的下載頁：[antigravity.google/download](https://antigravity.google/download)（頁面上的 CLI 版號會改，以你機器印出的為準。2026-12-11 查文件時下載頁寫 CLI v1.5.16）
- 登入（人做一次）：[Authenticate](https://antigravity.google/docs/install)
- 跑一句提示、印出回答、然後結束：[Headless mode](https://antigravity.google/docs/cli/headless)。參數表在 [CLI commands](https://antigravity.google/docs/cli/reference)（`-p` 就是 `--print` / `--prompt`）

PyPI 上的 `google-antigravity` 是另一套 Python SDK。這台電腦不要裝它。

在 **Ubuntu** 貼上：

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
export PATH="$HOME/.local/bin:$PATH"
agy --version
```

要印出版本號。若說找不到指令，看檔案在不在：

```bash
ls -l "$HOME/.local/bin/agy"
```

新開的 Ubuntu 視窗若還是找不到，把下面這行加進 `~/.bashrc`，存檔後再開一個視窗：

```bash
export PATH="$HOME/.local/bin:$PATH"
```

登入只做一次，而且要人在這台電腦前操作。在 Ubuntu 貼上：

```bash
agy
```

畫面上選 **Google OAuth**（個人 Google 帳號）。瀏覽器若自己打開，就在這台電腦登入。WSL 有時會被當成遠端：畫面改印一個網址。把網址貼到 **Windows 的瀏覽器**，登入後把畫面上的碼貼回 Ubuntu。官方說明是：這台機器上若鑰匙圈裡還沒有登入，執行 `agy`，選 Google OAuth，在自動打開的瀏覽器完成；透過 SSH 時則印出網址，瀏覽器登入後把授權碼貼回來。登出是在 `agy` 裡面打 `/logout`，不是另一支指令。

登入過之後，憑證留在系統鑰匙圈。之後的非互動指令用這份憑證，不會再打開瀏覽器。

確認「在這個目錄跑一句話，然後結束」：

```bash
cd "$HOME"
agy -p "Reply with the single word ok"
```

應印出回答，然後回到命令列，不會停在互動畫面。回答在 stdout，其他訊息在 stderr。沒登入就跑這行，會直接結束並說明要先登入，不會一直等。出處是上面的 Headless mode。

官方從 CLI v1.5.7 起，沒有另外設定時，`agy -p` 會在 auto 模式可用的情況下，自行修改**目前這個目錄**裡的檔。還是需要你點頭的動作，在沒有人看著的時候會被跳過，程式仍會結束。Runner 不會加上 `--dangerously-skip-permissions`。

若之後 `agy -p` 說鑰匙圈鎖住，看官方排錯：[CLI troubleshooting](https://antigravity.google/docs/cli/troubleshooting)。Linux 要有解鎖的鑰匙圈；沒有桌面時要有 D-Bus。

Runner 預設仍用 Codex。要讓之後的票改用 Antigravity，在 `~/.config/orbita-runner/env` 加一行（不要改 API key 那行，不要加引號）：

```bash
ORBITA_RUNNER_ENGINE=antigravity
```

單張票可以蓋過這一行：票的 `data.engine` 寫 `codex` 或 `antigravity`。沒寫就用這一行；這一行也沒寫就用 Codex。

心跳多了 `engines`。`engines.codex` 和 `engines.antigravity` 是版本字串，沒裝就是 `null`。舊欄位 `codex_version` 還在；沒裝 Codex 時它是 `unavailable`。

Timer 的 PATH 沒有 `~/.local/bin`。Runner 會直接執行 `~/.local/bin/agy`，所以裝好、登入過，不必為了 timer 再改 PATH。

這份更新進了 main 之後，在 Ubuntu 再裝一次 runner（不會蓋掉 API key）：

```bash
cd ~/orbita && git pull
bash ~/orbita/runners/wsl/install.sh
```

## 由 Claude Code（Windows）呼叫 WSL 內的 Codex / Antigravity

在 **Windows** 的 PowerShell，或 Claude Code 的終端機，貼下面的指令。`Ubuntu` 是 WSL 的發行版名稱；第 1 節的 `wsl -l -v` 若不是這個名字，換成那一行的名字。

這些指令只跑**已經登入過**的非互動模式。登入不要從這裡做。`codex login` 和 `agy` 要人在 Ubuntu 視窗裡做一次。

看版本：

```powershell
wsl.exe -d Ubuntu -- bash -lc 'codex --version'
wsl.exe -d Ubuntu -- bash -lc 'export PATH="$HOME/.local/bin:$PATH"; agy --version'
```

在某個目錄裡跑一句話，然後結束（把 `~/orbita` 換成要看的目錄）：

```powershell
wsl.exe -d Ubuntu -- bash -lc 'cd ~/orbita && codex exec --full-auto --skip-git-repo-check "用三句話說明這個 repo"'
wsl.exe -d Ubuntu -- bash -lc 'export PATH="$HOME/.local/bin:$PATH"; cd ~/orbita && agy -p "用三句話說明這個 repo"'
```

`agy -p` 用的目錄，就是這行 `cd` 進去的目錄。不要把 API key 或 `~/.config/orbita-runner/env` 的內容貼進這些指令。

## 8. 在 Orbita 建立 API key

1. 瀏覽器打開 https://api.get-orbita.com/admin
2. 用 **admin token** 登入（不是下面這把 API key）。
3. 找到 **Create API key**。
4. 欄位照下面填，其他留空：

| 欄位 | 填什麼 |
|------|--------|
| Label | `wsl-home-runner` |
| Purpose | `WSL home pull runner` |
| Allowed client IDs | `personal-jacky` |
| Scopes | `sessions:use, notes:read` |

5. 按 **Create key**。秘密只顯示一次。先不要關掉那個頁面，做完下一步再關。

## 9. 把 key 放進只有你能讀的檔

在 Ubuntu：

```bash
mkdir -p ~/.config/orbita-runner
nano ~/.config/orbita-runner/env
```

檔案內容是兩行（把 `貼上秘密` 換成畫面上的 key，不要加引號，不要加空白）：

```bash
ORBITA_API_KEY=貼上秘密
ORBITA_CLIENT_ID=personal-jacky
```

存檔後：

```bash
chmod 600 ~/.config/orbita-runner/env
stat -c %a ~/.config/orbita-runner/env
```

第二行要印出 `600`。不要 `cat` 這個檔。範例（沒有秘密）在 repo 的 `runners/wsl/env.example`。

關掉瀏覽器上那則顯示秘密的訊息。Admin 頁面以後不會再給你看一次；弄丟就在 admin 裡廢掉這把、再建一把新的。

## 10. 安裝 timer

```bash
gh repo clone jackyckma/orbita ~/orbita
bash ~/orbita/runners/wsl/install.sh
```

這個腳本可以重複跑。它會：

- 把程式複製到 `~/.local/lib/orbita-runner/`
- 把 systemd 單元放到 `~/.config/systemd/user/`
- 若 env 檔已經存在，只把它設成 `600`，不會蓋掉 key
- 啟用兩個 timer

若 key 已經寫好，它會立刻啟動 timer。你應看到類似：

- `orbita-runner.timer`：每 10 分鐘一次（`Persistent=true`，電腦睡過或斷線回來會補跑）
- `orbita-heartbeat.timer`：每 15 分鐘只寫心跳。拉票失敗時，心跳仍然會寫

看狀態：

```bash
systemctl --user list-timers
```

## 11. 手動跑一輪

```bash
~/.local/lib/orbita-runner/orbita-runner.sh
echo "exit:$?"
```

目前還沒有派給這台機器的票時，畫面上是：

```text
heartbeat ok
no tickets
exit:0
```

畫面上不該出現 API key。`exit:0` 代表這一輪正常結束。

看紀錄：

```bash
journalctl --user -u orbita-runner.service -n 40 --no-pager
journalctl --user -u orbita-heartbeat.service -n 20 --no-pager
```

請 chief-of-staff（或你自己用已連上的 Claude）讀 memory key `runner/wsl-home/heartbeat`。內容是 JSON：`at`（時間）、`hostname`、`runner_version`、`codex_version`、`engines`、`last_result`。`engines.codex` 和 `engines.antigravity` 是版本字串，沒裝就是 `null`。剛跑完時 `at` 應是剛剛，`last_result` 在下一筆心跳會變成 `no_tickets`。

同一時間若有一輪還在跑，再手動跑一次會印 `tick already running` 然後結束，不會兩輪一起改同一個 repo。

## 每天誰負責看它有沒有死掉

claude-hub 的每日 chief-of-staff 要做這件事（種子 notes 裡也有同一句）：

1. `memory_get`，key 是 `runner/wsl-home/heartbeat`。
2. 讀 JSON 的 `at`。
3. 沒有這筆 memory，或 `at` 比現在早 **超過 45 分鐘**，就把家裡這台電腦當成離線，告訴 founder 開遠端桌面看。不要從雲端改 Windows 或 WSL。
4. `last_result` 若以 `error:` 或 `blocked:` 開頭，把那句話一起帶上。那句話裡不該有 API key。

45 分鐘是心跳間隔 15 分鐘的三倍。10 分鐘的拉票若失敗，只要心跳還在寫，就不算離線。

## 一張票長什麼樣子

Hub 派工作時，票要是：

| 欄位 | 值 |
|------|-----|
| kind | `task` |
| status | `approved`（runner 才會 claim） |
| owner | `wsl-home-runner` |
| description | 要做的事。選中的引擎只看這段和驗收指令 |
| acceptance_criteria | 每一條是一條 bash 指令，在 worktree 裡跑。全部通過才會開 PR |
| data.repo | `owner/name`，或 `https://github.com/owner/name` |
| data.base_branch | 可不填，預設 `main` |
| data.engine | 可不填。`codex` 或 `antigravity`。有寫就蓋過 `ORBITA_RUNNER_ENGINE` |

Runner 一次只做一張。它會依 `in_review`、`in_progress`、`claimed`、`approved` 各查一輪，並跟著 `next_cursor` 往後翻，所以舊的已完成票不會擋住新工作。流程是：claim → 在 `~/orbita-runner/work/trees/<ticket-id>` 開獨立 worktree → 在那個目錄跑引擎 → 跑驗收指令 → commit → push 分支 `runner/<ticket-id>` → `gh` 開 PR → `ticket_progress` 兩次（claimed → in_progress → in_review）→ `ticket_complete`，`result_refs.pr_url` 是 PR 連結。若上一輪在 push 之前停住，下一輪會沿用同一個 worktree，不會清掉還沒推上去的修改。

引擎預設是 Codex：`codex exec --full-auto --skip-git-repo-check`。`ORBITA_RUNNER_ENGINE=antigravity`，或這張票的 `data.engine` 是 `antigravity` 時，改在同一個 worktree 執行 `agy -p`（官方的非互動模式，跑完這一句就結束）。Codex、Antigravity、git、gh、驗收指令的環境裡都沒有 `ORBITA_API_KEY`。

中途失敗會 `ticket_block`，`blocked_on` 是錯誤摘要。已經 claim 過、狀態停在 `claimed` / `in_progress` / `in_review` 的票，下一輪會接著做，不會另外開一張。

Commit 的作者名稱是 `Orbita WSL Runner`。

## 還沒做的事（不要自己把 scope 加寬）

這把 key 的 scopes 是 **`sessions:use`** 和 **`notes:read`**。

心跳用 `memory_put`，需要 `sessions:use`，現在就能寫。

票券工具還要這些 scope，這把 key **沒有**。這版刻意不加：

| 工具 | 需要的 scope |
|------|----------------|
| `ticket_list`、`ticket_get` | `tickets:read` |
| `ticket_claim` | `tickets:claim` |
| `ticket_extend`、`ticket_progress`、`ticket_complete`、`ticket_block` | `tickets:write:dev`（票的 function 是 dev 時；其他 function 要對應的 `tickets:write:<function>`） |

另外兩件伺服器上的事，也還沒為這把 key 做：

- 生產環境要開著 `ORBITA_TICKETS_ENABLED=1`，`ticket_*` 工具才存在。
- 這把 key 的 id 要寫進 `ORBITA_TICKETS_KEY_MANDATES`，綁到一個 mandate，否則 executor 看不到票。

Scopes 若是 shadow，呼叫可能會過並留下 would-deny。enforce 之後會被拒。在 founder 決定加 scope 之前，runner 仍然會寫心跳。`ticket_list` 失敗時這一輪以結束碼 1 停下，錯誤寫在 `~/orbita-runner/state.json` 的 `last_result`（`error:` 開頭），下一筆心跳會帶出去。

## 它又悄悄斷線時

1. 用遠端桌面連上 Windows。看它有沒有在睡；第 4 節的睡眠應是永不。
2. PowerShell：`wsl -d Ubuntu`。
3. Ubuntu：

```bash
systemctl --user list-timers
journalctl --user -u orbita-heartbeat.service -n 30 --no-pager
~/.local/lib/orbita-runner/orbita-runner.sh --heartbeat-only
```

心跳指令只寫 memory，不拉票。看到 `heartbeat ok` 就代表這台電腦又連得上 Orbita。
