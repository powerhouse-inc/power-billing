# 0009. What the repository tracks

Status: accepted
Date: 2026-12-15

## Context

An earlier setup ignored the whole `docs/` folder, so a fresh clone lacked the architecture, the authorization guide, the design system and the agent guides that `CLAUDE.md` points to. power-bd, the reference app, tracks its design system and agent guides.

## Decision

- Tracked: `docs/` (architecture, authorization guide, agent guides, these records) and `design-system/` at the repository root, moved out of `docs/` as in power-bd.
- Not tracked: `.scratch/`, the local task tracker, whose decisions are recorded here; `.serena/`, a local code index; and installed agent skills, which each developer manages.

## Consequences

- Decisions made while working in the tracker are copied into numbered records here.
