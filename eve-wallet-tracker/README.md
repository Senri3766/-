# 记账管家 · EVE 多角色钱包统计

统计欧服（Tranquility）多个绑定角色的钱包**当日收入 / 支出 / 结余**，按「赏金·合同·交易·捐赠」归类，并自动过滤已绑定角色之间的内部互转。

**架构**：不依赖任何自建服务器，用 **GitHub Actions 当后端**（定时刷新 token + 拉取 ESI + 写数据），**GitHub Pages 当前端**（只读展示）。多角色 refresh token 用 AES 加密后存进仓库，密钥放 GitHub Secret。

---

## ⚠️ 开始前必须先做（3 件事）

### 1. 重新生成 Client Secret
你之前把 Client Secret 明文贴出来过，视为已泄露。请到 [EVE Developers](https://developers.eveonline.com/applications) → 你的应用 → **Regenerate Secret**。新值只用于下面的 GitHub Secret，**不要提交进仓库、不要发到聊天里**。

### 2. 让 `https://evehelp.xyz` 指向 GitHub Pages（自定义域名）
SSO 回调地址是 `https://evehelp.xyz/callback`，而 EVE 校验回调必须完全匹配。你有域名但没有服务器，所以：
- 仓库 Settings → Pages → 选择 **Deploy from a branch** → `/docs` → 保存。
- 在 Pages 里设置 **Custom domain** 为 `evehelp.xyz`，并按提示在域名商处加一条 `CNAME`（`evehelp.xyz → <你的用户名>.github.io`）。
- 若不想绑域名：把 EVE 应用的 Callback URL 改成 `https://<你的用户名>.github.io/<仓库名>/callback.html`，并同步改 `.env` 里的 `ESI_REDIRECT_URI`。

> 提示：即使 `/callback` 路径 404，授权码仍在浏览器地址栏的 `code=` 里，复制即可；仓库里的 `404.html` 也会自动把 code 展示出来。

### 3. 决定仓库公开/私有
- **public**：GitHub Actions 不限时长，可改成每 10 分钟同步（把 workflow 里 cron 改成 `*/10 * * * *`）。
- **private**：免费额度 2000 分钟/月。默认「每小时同步」约 720 分钟/月，安全；不建议 private 下跑 10 分钟级。

---

## 部署步骤

### 第 1 步：建仓库并推代码
```bash
# 在 eve-wallet-tracker 目录内
git init
git add .
git commit -m "init"
git remote add origin https://github.com/<你的用户名>/<仓库名>.git
git push -u origin main
```

### 第 2 步：配置 GitHub Secrets
仓库 Settings → Secrets and variables → Actions → 新建以下 4 个：

| Secret 名 | 值 |
|---|---|
| `ESI_CLIENT_ID` | `8a0ee0f0a86040088fd960647bd3e8ec`（不变） |
| `ESI_CLIENT_SECRET` | 重新生成后的新 Secret |
| `ESI_ENC_KEY` | 一个你自己随便编的、≥20 字符的随机口令（用来加密仓库里的 token） |
| `ESI_REDIRECT_URI` | `https://evehelp.xyz/callback`（与 EVE 应用一致） |

### 第 3 步：本地绑定角色（每个角色一次）
在电脑上（需 Python 3.9+）：
```bash
pip install -r requirements.txt
copy .env.example .env      # 填入真实的 Client Secret 和 ESI_ENC_KEY（与 Secret 相同）
python -m backend.bind      # 打开链接 → 登录角色 → 粘贴 code
```
每绑一个角色，会往 `secrets/characters.enc`（加密文件）里追加。绑完后：
```bash
git add secrets/characters.enc && git commit -m "bind characters" && git push
```

### 第 4 步：启用并触发同步
- 推送后 Actions 会自动按 cron 跑；也可在 Actions → Sync EVE Wallets → **Run workflow** 手动触发一次验证。
- 跑完会 commit 回 `docs/data/wallets.json`，前端页面即可看到数据。

---

## 文件说明

```
eve-wallet-tracker/
├── .github/workflows/sync.yml    # 定时同步（cron + 手动触发）
├── backend/
│   ├── config.py                 # 读环境变量 / 常量
│   ├── esi.py                    # OAuth + 余额 + 流水拉取
│   ├── classify.py               # ref_type 归类 + 内部互转判定
│   ├── crypto.py                 # AES 加密 refresh token
│   ├── sync.py                   # 同步主流程（写 wallets.json / history.json）
│   └── bind.py                   # 一次性角色绑定
├── secrets/characters.enc        # 加密后的各角色 refresh_token（可公开）
├── docs/                         # GitHub Pages 站点根（/docs）
│   ├── index.html                # 仪表盘
│   ├── callback.html / 404.html  # 授权码回显
│   └── data/wallets.json         # 最新统计（Actions 写入）
│   └── data/history.json         # 每日归档
├── requirements.txt
└── .env.example                  # 本地环境变量模板（.env 不提交）
```

---

## 常见问题

- **前端显示「加载失败」**：`fetch` 需要 http 访问，别用 `file://` 直接打开；先确认 Pages 已发布。
- **某个角色「需重新绑定」**：refresh token 失效（改密码、撤销授权、或长期未用）。重新跑 `python -m backend.bind` 绑定该角色即可。
- **内部互转**：`player_donation` / `player_trading` 且 `second_party_id` 是已绑定角色 → 判为内部互转，不计入外部收支（模板默认两边都跳过）。
- **改归类**：编辑 `backend/classify.py` 的 `_MAP`，在 [ESI Swagger](https://esi.evetech.net/ui/#/Wallet/get_characters_character_id_wallet_journal) 里查 `ref_type` 枚举补全。
