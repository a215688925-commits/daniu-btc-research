# daniu-btc-research

**中文** · [English](#english)

> 比特币研究与风险观察工具集：离线决策工作台 + 只读看板。**不自动交易，仓库里没有任何密钥。**

## 这是什么

一个个人项目：用 AI 辅助写代码，把"下单之前该先看清什么"做成工具。核心理念是 *先有证据，再有判断*：任何缺失、过期或来源不明的数据，一律保守降级为"未知"，绝不显示成"一切正常"。

> 免责声明：本项目仅用于研究和学习，**不构成任何投资建议**。仓库里的模拟、回测协议和研究原型都不能证明实盘盈利；使用者自行承担风险。

## 现有功能

- **离线决策工作台**（`frontend/workbench/`）：纯静态页面，无后端、无账户接口。
  - 多周期（15m / 1h / 4h / 1d）证据查看，没有 K 线历史时不伪造走势。
  - COIN-M 逆合约**风险沙盘**（`planner.js`）：按人工输入计算单笔风险、有效杠杆、理论张数上限，以及 0 / 10 / 25 bps 不利滑点情景；结果永远标记 `simulation_only`，不给交易许可。
  - 本地模拟草案：保存在浏览器 localStorage，可删除、导出 JSON；存储损坏或容量不足会明确报错，不覆盖已有数据。
  - 手工导入快照 JSON，并明确标注"未验证来源"。
  - 研究分层页：区分已完成、失败封存、待验证的研究。
  - 响应式布局，手机可用。
- **来源证据模块**（`frontend/dashboard/static/evidence.js`）：每个数据源独立判断新鲜度（FRESH / STALE / UNKNOWN / FUTURE_TIMESTAMP），缺失来源不会借用别处的时间戳。
- **只读看板后端**（`backend/command_center/`，FastAPI + PWA 前端）：登录、会话、轮询你自己部署的只读行情网关和决策日志，事件记录，可选 ntfy 通知。代码里**没有任何下单、撤单、转账接口**。
- **保护性止损覆盖投影**（`src/protection_projection_candidate.py`）：纯函数，根据持仓与订单判断止损是否完整覆盖；证据不全时一律不判定为"完全保护"。
- **研究代码**（`research/`）：
  - `structure_pullback/`：现货 4h 结构回踩研究的因果接口、账本与来源审计。
  - `segmented_reset/`：数据缺口下的"逐段重置"策略（协议见 `docs/segmented-reset-v1.md`）。
  - `spot_daily_source_audit/`：币安公开数据日档与月档的一致性审计。
- **本地预览服务**（`scripts/preview_dashboard.py`）：只监听 127.0.0.1，固定静态白名单，没有 API、代理或目录列表。

## 架构

```mermaid
flowchart LR
    subgraph Offline["离线 / 无需任何服务"]
        WB["frontend/workbench<br/>决策工作台"] --> EV["evidence.js<br/>来源新鲜度"]
        WB --> PL["planner.js<br/>风险沙盘"]
        WB --> DR["drafts.js<br/>本地草案"]
    end
    subgraph Optional["可选：你自己部署的只读服务"]
        GW["只读行情网关"] --> CC
        JN["决策日志"] --> CC
        CC["backend/command_center<br/>FastAPI 只读看板"] --> UI["frontend/dashboard<br/>PWA"]
        CC -. 可选 .-> NT["ntfy 通知"]
    end
    subgraph Research["研究代码 + 单元测试"]
        R1["research/structure_pullback"]
        R2["research/segmented_reset"]
        R3["src/protection_projection_candidate.py"]
    end
```

## 快速开始

需要 Python 3.12+ 和 Node 20+。

```sh
git clone https://github.com/a215688925-commits/daniu-btc-research.git
cd daniu-btc-research

# 1) 离线工作台（无需密钥、无需网络）
python scripts/preview_dashboard.py --port 8765
# 打开 http://127.0.0.1:8765/workbench/

# 2) （可选）只读看板后端
cp .env.example .env           # 填入你自己的占位值，.env 已被 .gitignore 忽略
pip install -r backend/command_center/requirements.txt
bash backend/command_center/run.sh   # 默认只监听 127.0.0.1:8000
```

看板后端需要你自己的只读行情网关和决策日志服务（地址和令牌通过 `.env` 配置）；没有它们时页面会显示"未接入"。`deploy/example.service` 是 systemd 示例，需要自行替换占位符。

## 测试

全部为离线测试，不访问网络、不使用任何账户：

```sh
bash scripts/run_all_tests.sh
```

覆盖：保护性止损投影、重置策略、现货因果接口与账本、来源审计、证据新鲜度、风险沙盘公式、草案存储、请求生命周期、本地预览服务的路径边界。测试通过只说明代码行为符合预期，**不代表任何策略有效**。

## 安全说明

- 仓库不含密钥、令牌或真实账户数据；`.env` 永远不要提交。
- 看板后端默认只监听 `127.0.0.1`，要对外访问请放在带 HTTPS 的反向代理之后。
- 请使用只读权限的 API Key；本项目的代码路径不需要任何交易权限。

## 作者

- X：[@pandaniuniu](https://x.com/pandaniuniu)
- GitHub：[a215688925-commits](https://github.com/a215688925-commits)

许可证：[MIT](LICENSE)

---

<a id="english"></a>

# daniu-btc-research (English)

> A Bitcoin research and risk-observation toolkit: an offline decision workbench plus a read-only dashboard. **No auto-trading, and no keys in the repo.**

## What it is

A personal project, built with heavy AI assistance, around one idea: *evidence before judgment*. Missing, stale or unattributed data is always degraded to "unknown" and never shown as "all good".

> Disclaimer: for research and education only. **Not investment advice.** Simulations, test protocols and research prototypes here do not prove live profitability. Use at your own risk.

## Features

- **Offline decision workbench** (`frontend/workbench/`): static pages, no backend and no account API.
  - Multi-timeframe (15m / 1h / 4h / 1d) evidence view; no fake charts when no price history is present.
  - **COIN-M inverse-contract risk sandbox** (`planner.js`): from manual inputs it computes per-trade risk, effective leverage, a theoretical contract cap and 0 / 10 / 25 bps adverse-slippage scenarios. Results are always `simulation_only` and never grant trade permission.
  - Local simulation drafts in browser localStorage with delete and JSON export; corrupt storage or quota errors are reported and never overwrite existing data.
  - Manual snapshot import, clearly labeled as unverified.
  - Research-tier page separating finished, failed/sealed and still-unproven research.
  - Responsive layout, usable on a phone.
- **Source evidence module** (`frontend/dashboard/static/evidence.js`): every source ages independently (FRESH / STALE / UNKNOWN / FUTURE_TIMESTAMP); a missing source never borrows another source's timestamp.
- **Read-only dashboard backend** (`backend/command_center/`, FastAPI + PWA front end): login, sessions, polling of your own read-only market gateway and decision journal, an event ledger and optional ntfy notifications. The code has **no order, cancel or transfer endpoints**.
- **Protective-stop coverage projection** (`src/protection_projection_candidate.py`): pure functions that decide whether stops fully cover a position; incomplete evidence never yields "fully protected".
- **Research code** (`research/`):
  - `structure_pullback/`: causal interfaces, ledger and source audit for a spot 4h structure-pullback study.
  - `segmented_reset/`: segment-reset policy for data gaps (protocol in `docs/segmented-reset-v1.md`, written in Chinese).
  - `spot_daily_source_audit/`: consistency audit of Binance public daily vs. monthly data.
- **Local preview server** (`scripts/preview_dashboard.py`): loopback only, fixed static allowlist, no API, proxy or directory listing.

## Architecture

See the diagram in the Chinese section above. In short: the workbench and its pure modules (`evidence.js`, `planner.js`, `drafts.js`) run entirely in the browser; the optional FastAPI dashboard reads from services you operate yourself; the research code is plain Python with unit tests.

## Quick start

Requires Python 3.12+ and Node 20+.

```sh
git clone https://github.com/a215688925-commits/daniu-btc-research.git
cd daniu-btc-research

# 1) Offline workbench (no keys, no network)
python scripts/preview_dashboard.py --port 8765
# open http://127.0.0.1:8765/workbench/

# 2) (optional) read-only dashboard backend
cp .env.example .env            # fill in your own values; .env is git-ignored
pip install -r backend/command_center/requirements.txt
bash backend/command_center/run.sh    # binds 127.0.0.1:8000 by default
```

The dashboard backend expects your own read-only market gateway and decision-journal services (URLs and tokens via `.env`); without them the UI shows "not connected". `deploy/example.service` is a generic systemd example with placeholders.

## Tests

All tests are offline: no network, no accounts.

```sh
bash scripts/run_all_tests.sh
```

They cover stop-coverage projection, the reset policy, spot causal interfaces and ledger, source audit, evidence freshness, risk-sandbox math, draft storage, request lifecycle and the preview server's path boundary. Passing tests show the code behaves as specified; they say **nothing about strategy performance**.

## Security notes

- No secrets, tokens or real account data are committed; never commit `.env`.
- The dashboard backend binds to `127.0.0.1` by default; put it behind an HTTPS reverse proxy before exposing it.
- Use read-only API keys; nothing in this code needs trading permission.

## Author

- X: [@pandaniuniu](https://x.com/pandaniuniu)
- GitHub: [a215688925-commits](https://github.com/a215688925-commits)

License: [MIT](LICENSE)
