# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

The operator/owner: a self-hosted user running Relativity locally for their own stock market research. Their job on this product is to configure agents, schedule them, and review the verdicts and insights they produce — they watch the agents, the agents watch the market. (Confirmed: personal self-hosted desk, not a public audience or a team deployment.)

## Product Purpose

An agent-first stock market research and monitoring platform. Configurable research agents (investor clones, screeners, analysts) watch the market continuously and emit verdicts; the product exists so the operator can delegate market watching and act on what the agents surface. Success means the operator trusts and acts on agent output with minimal manual monitoring.

## Positioning

Agent-first, not dashboard-first: the primary object is the agent — its identity, schedule and verdicts — rather than charts the user reads themselves. A neighboring product could not truthfully copy this because its content model is built around agents producing per-stock verdicts over time, not around the user querying data.

## Operating Context

- Local install: Docker stack, first run at http://127.0.0.1:7649, no sign-up; LLM API keys entered in Settings.
- Web client (React + Vite; dev server on port 5173).
- Main areas: Home, Agents (Create / Manage / Schedule / Plugins & Skills drawers), Runs, Opportunities, Watchlists, Portfolios, Settings.
- CLI rituals alongside the UI: `relativity status | logs | backup | restore | doctor`.
- The individual agent page (e.g. `/workspace/agents/buffett-agent`) is read as a profile: identity, run insights, schedules, details.

## Capabilities and Constraints

- Agents: built-in and user-created; fields include name, icon, type, description, skills, tools, instructions, model, rate limit, retries, code execution, todo list, subagents, permissions.
- Insights: per-stock analysis counts, latest verdict per stock, verdict history, price move since verdict.
- Schedules: cron jobs per agent with pause/resume/delete; live "next run" state.
- Terminology in product voice: "agent", "verdict", "schedule", "skills", "tools" (tool ids read as words, not code).
- Local-first: nothing may assume accounts, teams, or cloud.
- Open decision: none outstanding for this surface; visual treatment of the agent page is being redesigned under the brief ("whole page, fewer borders").

## Brand Commitments

- Name: "Relativity". Voice: quiet, precise, sentence case, no hype.
- Only repo-existing assets and voice are binding (confirmed); no additional brand rules. The visual treatment itself is open.

## Evidence on Hand

- `README.md` and screenshots: `assets/screenshots/homepage-v3.png`, `assets/screenshots/agent_report/*.png`.
- The running app itself is the primary evidence (http://localhost:5173).
- Design tokens live in `client/src/index.css` (neutral paper surfaces, harbor-cyan accent, Inter).
- Absences that future work must not fabricate: no testimonials, customers, pricing, or commercial claims exist; no DESIGN.md exists yet.

## Product Principles

1. Agents are the protagonist — every surface leads with agent identity and what the agent produced.
2. Verdicts are the currency — the latest verdict, its date, and the move since it must always be legible.
3. Local-first and accountless — never assume auth, teams, or cloud in any flow.
4. Delegate, don't dashboards — the product succeeds when the operator spends less time watching markets themselves.

## Accessibility & Inclusion

WCAG 2.2 AA is the confirmed floor (confirmed by the owner): contrast targets already cited in tokens (4.5:1 body text), keyboard operability, visible focus, and labeled controls must hold through any redesign.
