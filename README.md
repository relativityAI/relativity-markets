<a id="readme-top"></a>

<p align="center">
  <img src="assets/header.svg" alt="Relativity. Agents watch the market, you watch the agents." width="100%">
</p>

<h3 align="center">An AGENT-FIRST stock market research platform</h3>

<div align="center">

  [![Tweet](https://img.shields.io/twitter/url/https/shields.io.svg?style=social)](https://twitter.com/intent/tweet?text=%F0%9F%93%A2%20An%20agent-first%20stock%20market%20research%20and%20monitoring%20platform&url=https://github.com/relativityAI/relativity-markets)
  [![Status](https://img.shields.io/badge/status-active-success.svg)]()
  [![GitHub Issues](https://img.shields.io/github/issues/relativityAI/relativity-markets.svg)](https://github.com/relativityAI/relativity-markets/issues)
  [![GitHub Pull Requests](https://img.shields.io/github/issues-pr/relativityAI/relativity-markets.svg)](https://github.com/relativityAI/relativity-markets/pulls)
  [![License](https://img.shields.io/badge/license-MIT-blue.svg)](https://github.com/relativityAI/relativity-markets/blob/main/LICENSE)

</div>

<p align="center">
  Built by          
  <a href="https://github.com/avishkarArjan/">
    <img src="https://github.com/avishkarArjan.png" alt="avishkarArjan" width="28" style="border-radius: 50%; vertical-align: middle;">
  </a>
  <a href="https://twitter.com/avishkarArjan">
    <img src="https://img.shields.io/twitter/follow/avishkarArjan?style=social" alt="Follow @avishkarArjan" style="vertical-align: middle;">
  </a>
</p>

## Quick Glance

<table style="border: 0; border-collapse: collapse;">
  <tr style="border: 0; background-color: transparent;">
    <td width="62.9%" rowspan="2" valign="top" style="border: 0; padding: 0 8px 8px 0;"><img src="assets/screenshots/rating-radar.png" alt="Agent verdict radar" width="100%"></td>
    <td width="37.1%" valign="top" style="border: 0; padding: 0 0 8px 8px;"><img src="assets/screenshots/agent-cards.png" alt="Agent card grid" width="100%"></td>
  </tr>
  <tr style="border: 0; background-color: transparent;">
    <td valign="top" style="border: 0; padding: 0 0 8px 8px;"><img src="assets/screenshots/scheduled-agents.png" alt="Scheduled agents" width="100%"></td>
  </tr>
  <tr style="border: 0; background-color: transparent;">
    <td colspan="2" valign="top" style="border: 0; padding: 8px 0 0 0;"><img src="assets/screenshots/agent-rating-strip.png" alt="Agent rating strip" width="100%"></td>
  </tr>
</table>

<p align="center"><a href="assets/screenshots/">View platform screenshots →</a></p>

## About
Imagine a group of specialized investment agents...  
...that constantly research and monitor your stocks for you.   
Well thats exactly what `Relativity Markets` is about.


It can be **ANY** agent 
- A *Warren Buffett* or *Michael Burry* agent
- A *Valuation* agent
- A *Screener* agent
- An *Industry Shortilist* agent
- **ANY...**
- **...KIND OF...**
- **AGENT ❗❗❗** 

<br>  
What this is ✅

- Investment research automation
- Agentic stock ratings.
- Agentic Portfolio review  Monitoring.

<br>  

What this is **NOT** ❌:  
<sub><i>(at least not directly)</i></sub>
- Buy/Sell recommendation system.   
- Trading bot. 

<br>  


You really dont even have to prompt.  
Nobody wants to prompt anyways.

<p align="center">
  Automate hours of laborious research.<br>
  Focus on <i>IDEATION</i>.
</p>

## Install

Requirements: **Docker**.

```bash
# macOS / Linux
curl -fsSL https://raw.githubusercontent.com/relativityAI/relativity-markets/main/install.sh | sh
```

```powershell
# Windows (PowerShell)
irm https://raw.githubusercontent.com/relativityAI/relativity-markets/main/install.ps1 | iex
```

Open http://127.0.0.1:7649 .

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


### Cleanup

```bash
relativity uninstall                      # stop and remove, keeps services/data
docker rmi ghcr.io/relativityai/relativity-markets \
  ghcr.io/relativityai/tradingview-mcp    # reclaim disk space
docker compose down                       # stop (raw docker)
```




### Top contributors:

<a href="https://github.com/relativityAI/relativity-markets/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=relativityAI/relativity-markets" alt="contrib.rocks image" />
</a>


## License

Distributed under the MIT License. See [`LICENSE`](LICENSE) for details.

<br>
<br>
<p align="center"><a href="#readme-top">BACK TO TOP</a></p>
