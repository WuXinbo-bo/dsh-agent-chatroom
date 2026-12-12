<p align="center">
  <img src="extensions/dsh-multichat/icon.svg" width="72" height="72" alt="DSH Agent Group Chat icon">
</p>

<h1 align="center">DSH Agent Group Chat</h1>

<p align="center">
  Put several AI members in one natural conversation inside DeepSeek Harness.<br>
  Chat casually, call on a member, or split work across the group.
</p>

<p align="center">
  <a href="https://github.com/WuXinbo-bo/dsh-agent-chatroom/stargazers"><img src="https://img.shields.io/github/stars/WuXinbo-bo/dsh-agent-chatroom?style=flat-square&logo=github" alt="GitHub stars"></a>
  <a href="https://github.com/WuXinbo-bo/dsh-agent-chatroom/releases"><img src="https://img.shields.io/github/v/release/WuXinbo-bo/dsh-agent-chatroom?display_name=tag&style=flat-square" alt="Latest release"></a>
  <a href="https://github.com/WuXinbo-bo/dsh-agent-chatroom/blob/main/extensions/dsh-multichat/LICENSE"><img src="https://img.shields.io/badge/chat%20plugin-Apache--2.0-2ea44f?style=flat-square" alt="Chat plugin license"></a>
  <a href="https://github.com/WuXinbo-bo/dsh-agent-chatroom/blob/main/extensions/dsh-session-presence/LICENSE"><img src="https://img.shields.io/badge/companion-MIT-2ea44f?style=flat-square" alt="Companion license"></a>
</p>

<p align="center">
  <a href="#why-a-chatroom">Why a chatroom</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#how-to-use-it">Usage</a> ·
  <a href="#packages">Packages</a> ·
  <a href="README.md">简体中文</a>
</p>

> Public preview `v0.1.0` · Verified with DSH Web `0.2.1-rc.2` on macOS

## Why a chatroom

This is more than a page that places several model answers next to each other. Each member is a separate DSH session with its own role, model, permissions, and history. The group organizes context, lets members decide when to join, and keeps the conversation in one place.

![Two DSH chatroom members replying in the same conversation](docs/release/assets/group-chat-preview.webp)

## Features

| Capability | What it feels like |
| --- | --- |
| Natural group chat | Talk to the group directly. Members decide who should join from the context instead of a fixed scenario form. |
| Ongoing discussion | Each round carries the conversation forward, so members can follow up, add context, correct details, and bring a thread to a close. |
| Autonomous participation | Members choose whether to contribute, add a useful detail, or stay quiet when another reply is enough. |
| Names and `@mentions` | Call a member by name or use `@` for a specific reply, follow-up, or continuation. |
| Multi-member collaboration | Ask members to analyze, inspect, or execute different parts of a task, then continue from their results in the same group. |
| Native DSH sessions | The group is a normal DSH conversation, while each member keeps a native session and its history. |
| Member presets | Configure a role, model, reasoning effort, permissions, and avatar; save reusable presets. |
| Streaming and stop | Watch replies arrive progressively and stop a running group task from the composer. |

## Quick start

### 1. Install both extensions

In DSH, open **Plugins → Add plugin** and install matching packages in this order:

1. `dsh-session-presence`: keeps the group and member sessions in the native DSH sidebar.
2. `dsh-multichat`: provides the chatroom, member setup, routing, and collaboration UI.

Reload the DSH Host after active work has finished.

### 2. Create your first group

Create a DSH conversation, choose a project, select **Convert to group chat**, add two members, and send:

```text
Ye and Ya, introduce yourselves in one sentence each.
```

Click the group name to open the chat. Click the `N members` row underneath it to expand native member sessions.

### 3. Quick install

When a GitHub Release is available, send its link to a DSH conversation that can manage plugins:

```text
Please install DSH Agent Group Chat using this GitHub Release:
<paste the release link here>
Check my DSH version and download the two matching archives. Install and enable
dsh-session-presence first, then dsh-multichat. Keep existing conversations and
group data. If you cannot manage plugins, show me the exact Plugin Manager steps.
```

## How to use it

### Everyday conversation

```text
I want to make the workspace homepage easier to understand. What do you think?
```

Call on someone when you want a follow-up:

```text
Ya, continue with the part people are most likely to miss.
```

### Split a task

```text
Ye, inspect where this feature should live. Ya, look for an implementation we can reuse.
Give me separate conclusions first; do not edit the code yet.
```

Members keep separate sessions and tool permissions. Later messages can build on results already made visible in the group.

### Engineering work

When a member needs to inspect a project, browse the web, or change code, the work still uses DSH's native tools, permissions, and approvals. The chatroom organizes the conversation; it does not bypass host execution gates.

## Screenshots

<table>
  <tr>
    <td><img src="docs/release/assets/group-chat-preview.webp" alt="Members replying in a group chat"></td>
    <td><img src="docs/release/assets/member-sessions.webp" alt="Native member sessions in the DSH sidebar"></td>
  </tr>
  <tr>
    <td align="center"><sub>Natural group conversation</sub></td>
    <td align="center"><sub>Native member sessions under a group</sub></td>
  </tr>
</table>

## Packages

| File | Purpose |
| --- | --- |
| `dsh-session-presence-0.1.0.tgz` | Native group entry, workspace ownership, and sidebar member tree. |
| `dsh-multichat-0.1.0.tgz` | Chatroom UI, member setup, natural routing, and collaboration. |
| `SHA256SUMS` | SHA-256 checksums for the release archives. |

```sh
shasum -a 256 -c SHA256SUMS
```

See the [installation and build guide](docs/multichat-installation.md) for upgrades, disabling, and source builds.

## Compatibility and limits

- Verified environment: macOS and DSH Web `0.2.1-rc.2`.
- Models, web access, and engineering permissions come from each DSH member configuration.
- A message with several participating members can make several model calls and consume the selected model quota.
- Other DSH versions and platforms still need separate verification.

## Development and feedback

```sh
npm ci
npm run check
```

When reporting an issue, include your DSH version, operating system, reproduction steps, and a redacted error. See the [v0.1.0 release notes](docs/release/v0.1.0.md) for scope and known limits.

## Licenses

This repository contains two independently installable DSH extensions:

- The group-chat extension is licensed under Apache-2.0. See the [license](extensions/dsh-multichat/LICENSE).
- The session companion extension is licensed under MIT. See the [license](extensions/dsh-session-presence/LICENSE).

License and copyright notices are included with the respective extension packages.
