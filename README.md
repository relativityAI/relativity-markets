<a id="readme-top"></a>

<p align="center">
  <img src="assets/header.svg" alt="Relativity. Agents watch the market, you watch the agents." width="100%">
</p>

<h3 align="center">An agent-first stock market research and monitoring platform</h3>

<div align="center">

  [![Tweet](https://img.shields.io/twitter/url/https/shields.io.svg?style=social)](https://twitter.com/intent/tweet?text=%F0%9F%93%A2%20An%20agent-first%20stock%20market%20research%20and%20monitoring%20platform&url=https://github.com/relativityAI/relativity-markets)
  [![Status](https://img.shields.io/badge/status-active-success.svg)]()
  [![GitHub Issues](https://img.shields.io/github/issues/relativityAI/relativity-markets.svg)](https://github.com/relativityAI/relativity-markets/issues)
  [![GitHub Pull Requests](https://img.shields.io/github/issues-pr/relativityAI/relativity-markets.svg)](https://github.com/relativityAI/relativity-markets/pulls)
  [![License](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/relativityAI/relativity-markets/blob/main/LICENSE)

</div>

<div align="center">
  Built by <a href="https://github.com/avishkarArjan/"><img src="https://github.com/avishkarArjan.png" alt="avishkarArjan" width="28" style="border-radius: 50%"></a>
</div>

## App screenshots

<p align="center">
  <img src="assets/homepage-v3.png" alt="Relativity home — scheduled agents, the watchlist radar and the market widgets" width="100%">
</p>
<p align="center"><sub>Home — scheduled agents, the watchlist radar and the market widgets</sub></p>

## Install

Docker required. The installer adds it on Linux (sudo).

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/relativityAI/relativity-markets/main/install.sh | sh
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/relativityAI/relativity-markets/main/install.ps1 | iex
```

- from a checkout: `bash install.sh` (Windows: `powershell -File install.ps1`)
- no installer: `docker compose up -d`
- first run: open http://127.0.0.1:7649, no sign up, paste your LLM API keys in **Settings**

## Usage

```bash
relativity                     # start, opens http://127.0.0.1:7649
relativity status              # health and resource usage
relativity doctor              # diagnose problems
relativity logs -f             # follow live logs
relativity backup              # snapshot data
relativity restore <file>      # reload a snapshot
relativity service install     # start at login
relativity stop                # stop the stack
relativity update              # pull newest image
```

Dev mode: `npm install && npm run dev` → http://localhost:5173

### Cleanup

```bash
relativity uninstall                      # stop and remove, keeps services/data
docker rmi ghcr.io/relativityai/relativity-markets \
  ghcr.io/relativityai/tradingview-mcp    # reclaim disk space
docker compose down                       # stop (raw docker)
```

- `services/data`: kept
- checkout: stack stopped, command removed

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## Platform Screenshots

<p align="center">
  <img src="assets/agent_report/agent_report_1-v2.png" alt="Agent report: verdict, thesis and price chart" width="100%">
</p>
<p align="center"><sub>Agent report: verdict, thesis, chart</sub></p>

<div align="center">

[View all report screenshots ↗](assets/agent_report/)

</div>

<p align="center">
  <img src="assets/insights.png" alt="Insights tab: runs over time, top stocks, top knowledge, most used models" width="100%">
</p>
<p align="center"><sub>/runs Insights: runs, scores, top stocks, models</sub></p>

<p align="center">
  <img src="assets/workspace-v2.png" alt="Plugin library: shipped and custom plugins" width="100%">
</p>
<p align="center"><sub>Plugin library</sub></p>

<p align="center">
  <img src="assets/investing-agents.png" alt="Investing Agents: the agent library with Investor Clone, Screener and Sector Analyst lanes" width="100%">
</p>
<p align="center"><sub>Investing Agents</sub></p>

### Top contributors:

<a href="https://github.com/relativityAI/relativity-markets/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=relativityAI/relativity-markets" alt="contrib.rocks image" />
</a>

<p align="right">(<a href="#readme-top">back to top</a>)</p>

## License

Distributed under the MIT License. See [`LICENSE`](LICENSE) for details.

<p align="right">(<a href="#readme-top">back to top</a>)</p>
