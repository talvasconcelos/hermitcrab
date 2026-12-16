# HermitCrab documentation

This is the home of the HermitCrab documentation. It is organised for three kinds
of reader: someone who just wants a helpful assistant, someone who wants to tune
and control it, and someone who runs or develops it.

Start with the route that matches you. You do not need to read the whole set.

## Words you will see

Plain-language definitions for the terms used most often. Each links to the page
that explains it properly.

| Word | What it means here |
| --- | --- |
| **Assistant** | The AI companion HermitCrab runs for you. It answers, remembers and acts on your requests. |
| **Owner** | You: the one person a workspace belongs to. The owner can change settings and manage the workspace. |
| **Workspace** | The folder holding your assistant's memory, configuration and private state. Default: `~/.hermitcrab`. |
| **Identity** | A named assistant profile inside a workspace, with its own memory and settings. A normal install has one, `owner`. |
| **Gateway** | The background program that keeps the assistant answering, delivers reminders and connects phone channels. `hc chat` starts it. |
| **Model** | The AI system that generates replies. HermitCrab is the assistant around it. |
| **Provider** | The company or local server that runs the model. Hosted providers charge for use. |
| **API key** | A private password-like string that lets HermitCrab use your provider account. Never share it. |
| **Hosted / local** | Hosted means the model runs at a provider; local means it runs on your own computer. |
| **Consent** | Your explicit approval for one provider/model to receive conversation and workspace data. |
| **Markdown** | Plain text with simple formatting (`.md` files). Your records are readable in any editor. |
| **Vault** | The folder you open in Obsidian: `identities/<identity>/` inside the workspace. |
| **Memory record** | A small Markdown file holding one fact, decision, goal, task or reflection, with an ID and source. |
| **Reminder** | A saved message HermitCrab sends to the conversation where you asked for it at a due time. |
| **Scheduled action** | Work the assistant carries out later (for example, a read-only task check) and reports back to the originating conversation. |
| **Background learning (Sleep)** | One optional bounded daily pass that reviews settled conversations and relevant notes to propose durable facts, merges, a lesson, profile entries and a partial-day journal. |
| **Relay** | A Nostr server that passes encrypted messages between clients. |
| **npub / nsec** | Your Nostr public address (safe to share) and private key (never share). |

## I'm new to HermitCrab

| If you want to… | Read |
| --- | --- |
| See what HermitCrab is and whether it is for you | [Product overview](../README.md) |
| Get a useful first conversation in ten minutes | [Quickstart](../QUICKSTART.md) |
| Install it properly and understand what was created | [Installation](getting-started/installation.md) |
| Understand models, API keys and costs | [Choosing a model](getting-started/choosing-a-model.md) |
| Meet the assistant, name it and set preferences | [Your first conversation](getting-started/first-conversation.md) |
| See what a normal week of use looks like | [Everyday examples](user-guide/everyday-examples.md) |

## I want to connect my phone

| If you want to… | Read |
| --- | --- |
| Use Telegram, step by step | [Telegram](getting-started/telegram.md) |
| Use Nostr, step by step | [Nostr](getting-started/nostr.md) |
| Understand channel configuration and limits | [Integrations](advanced/integrations.md) |
| Find out why a channel is silent | [Troubleshooting](troubleshooting.md) and [Gateway operations](operations/gateway.md) |

## I want to personalize my assistant

| If you want to… | Read |
| --- | --- |
| Change its name, style, language or tone | [Personality and preferences](user-guide/personality.md) |
| Understand the profile files and safe editing | [Customization](advanced/customization.md) |
| Teach it things in ordinary conversation | [How memory works](user-guide/memory.md) |
| Add your own skills and guidance | [Customization](advanced/customization.md) |

## I want to understand memory and privacy

| If you want to… | Read |
| --- | --- |
| Know what it remembers and how to correct or forget it | [Memory, in everyday language](user-guide/memory.md) |
| Understand the implementation, learning jobs and provenance | [Memory and learning](advanced/memory-and-learning.md) |
| Know what leaves the machine and what stays | [Privacy and security](privacy-and-security.md) |
| Read the vault in Obsidian | [Obsidian and the knowledge vault](user-guide/obsidian.md) |

## I want to configure advanced features

| If you want to… | Read |
| --- | --- |
| Change settings safely and understand precedence | [Configuration](advanced/configuration.md) |
| Configure providers, aliases, tuning and background models | [Models and providers](advanced/models-and-providers.md) |
| Understand workspaces and identities | [Workspaces](advanced/workspace.md) |
| Set up MCP, web search, shell and file access | [Integrations](advanced/integrations.md) |
| Understand reminders, scheduled actions and Sleep | [Automation](advanced/automation.md) |
| Look up an exact command or configuration key | [Commands](reference/commands.md) · [Configuration](reference/configuration.md) |

## I want to run HermitCrab on a server

| If you want to… | Read |
| --- | --- |
| Deploy it as a background service | [Deployment](operations/deployment.md) |
| Understand the gateway lifecycle | [Gateway](operations/gateway.md) |
| Back it up and restore it | [Backup and recovery](operations/backup-and-recovery.md) |
| Upgrade or roll back safely | [Upgrades](operations/upgrades.md) |
| Monitor and diagnose it | [Diagnostics](operations/diagnostics.md) |

## Something isn't working

Start with [Troubleshooting](troubleshooting.md), which is organised by what you
see rather than by internal component. For operator-level investigation use
[Diagnostics](operations/diagnostics.md). Before assuming a problem is a bug,
check [Known limitations](known-limitations.md).

## I want to contribute

- [Architecture](developer-guide/architecture.md) — how the pieces fit together
  and what is owned by upstream runtime libraries.
- [Development](developer-guide/development.md) — checkout, build, run and verify
  changes.
- [Testing](developer-guide/testing.md) — what the suite proves and how to add
  tests.
- [Contributing](developer-guide/contributing.md) — conventions and expectations.

## Complete contents

### Getting started

- [Installation](getting-started/installation.md)
- [Choosing a model](getting-started/choosing-a-model.md)
- [Your first conversation](getting-started/first-conversation.md)
- [Telegram](getting-started/telegram.md)
- [Nostr](getting-started/nostr.md)

### User guide

- [Personality and preferences](user-guide/personality.md)
- [Memory](user-guide/memory.md)
- [Reminders](user-guide/reminders.md)
- [Tasks and lists](user-guide/tasks-and-lists.md)
- [Research, documents and files](user-guide/research-and-files.md)
- [Obsidian and the knowledge vault](user-guide/obsidian.md)
- [Everyday examples](user-guide/everyday-examples.md)

### Advanced

- [Configuration](advanced/configuration.md)
- [Models and providers](advanced/models-and-providers.md)
- [Customization](advanced/customization.md)
- [Workspaces and identities](advanced/workspace.md)
- [Memory and learning](advanced/memory-and-learning.md)
- [Integrations](advanced/integrations.md)
- [Automation and scheduling](advanced/automation.md)

### Operations

- [Deployment](operations/deployment.md)
- [Gateway](operations/gateway.md)
- [Backup and recovery](operations/backup-and-recovery.md)
- [Upgrades](operations/upgrades.md)
- [Diagnostics](operations/diagnostics.md)

### Reference

- [CLI commands](reference/commands.md)
- [Configuration](reference/configuration.md)
- [Environment variables](reference/environment-variables.md)
- [Assistant tools](reference/tools.md)
- [Workspace layout](reference/workspace-layout.md)
- [Permissions and approvals](reference/permissions.md)

### Developer guide

- [Architecture](developer-guide/architecture.md)
- [Development](developer-guide/development.md)
- [Testing](developer-guide/testing.md)
- [Contributing](developer-guide/contributing.md)

### Cross-cutting

- [Privacy and security](privacy-and-security.md)
- [Troubleshooting](troubleshooting.md)
- [Known limitations](known-limitations.md)
- [FAQ](FAQ.md)

## How these docs are organised

The set follows a layered approach rather than one giant manual:

- **Quickstart and getting started** get you to a useful result.
- **User guide** explains everyday workflows with examples.
- **Advanced** explains how to control the system and why it behaves as it does.
- **Operations** is for people running it continuously.
- **Reference** is for looking up exact commands, keys and behaviour.
- **Developer guide** is for understanding and contributing to the code.

Where a topic spans layers, the beginner page owns the everyday explanation and
links to the detailed one. The reference is the authoritative lookup for exact
commands and configuration keys; other pages may show short examples and link
back to it.

## Documentation status

These pages describe the current implementation. Capabilities that are implemented
but not yet verified with live accounts or on every platform are labelled as
unverified or unsupported rather than implied to work. The whole documentation set
is under active development alongside the product.
