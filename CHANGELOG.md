# Changelog

All notable changes to NanoClaw will be documented in this file.

## [Unreleased]

- **feat:** Telegram bot pool (`TELEGRAM_BOT_POOL`) for agent swarms — assign distinct Telegram personas to agents via `send_message` with a `sender` name
- **feat:** Claw Studio — visual blueprint editor for building, deploying, and monitoring bots. Includes drag-and-drop canvas, chat assistant, status panel with live task state, and one-click Run Now
- **feat:** `/add-github` skill — GitHub CLI integration for agents
- **fix:** IPC authorization now allows scheduled-task agents to use `send_message` to their task's output JID, even when that JID is registered to a different group (e.g. a coordinator)
- **fix:** Slack channel metadata sync is now non-blocking — pool bots and the scheduler start immediately without waiting for `conversations.list` to complete
- **fix:** Gmail OAuth directory auto-mounted into containers when credentials are present

## [1.2.0](https://github.com/qwibitai/nanoclaw/compare/v1.1.6...v1.2.0)

[BREAKING] WhatsApp removed from core, now a skill. Run `/add-whatsapp` to re-add (existing auth/groups preserved).
- **fix:** Prevent scheduled tasks from executing twice when container runtime exceeds poll interval (#138, #669)
