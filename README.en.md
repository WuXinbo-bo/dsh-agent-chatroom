<p align="center"><img src="extensions/dsh-multichat/icon.svg" width="56" height="56" alt=""></p>
<h1 align="center">DSH Agent Chatroom</h1>
<p align="center">Chat with several AI members in DeepSeek Harness, ask someone to reply, or give each member a task.</p>
<p align="center">
  <a href="#features">Features</a> ·
  <a href="#installation"><strong>Installation</strong></a> ·
  <a href="#using-the-group">Usage</a> ·
  <a href="docs/release/v0.1.0.md">Release notes</a> ·
  <a href="README.md">简体中文</a>
</p>
<p align="center"><sub>v0.1.0 public preview candidate · Verified with DSH Web 0.2.1-rc.2 on macOS</sub></p>

## Group chat example

![Two members replying separately to a greeting in DSH](docs/release/assets/group-chat-preview.webp)

This screenshot is from a test group in DeepSeek Harness. Add two members, say hello, and ask either member a follow-up.

## Features

- **Chat naturally.** Send a message to the group, name the member you want to hear from, or use `@` to pick a recipient.
- **Share work.** Members can take on independent tasks in parallel or build on an earlier result.
- **Open native DSH sessions.** Expand a group in the sidebar to see each member's session and inspect their work.
- **Set up members.** Configure a role, model, reasoning effort, permissions, and avatar. Save reusable settings as a preset.
- **Follow or stop ongoing work.** Watch replies stream and use the stop button in the composer when needed.

## Installation

The verified environment is DSH Web `0.2.1-rc.2` on macOS. Install both packages from the same release.

### Quick install

Once a GitHub Release is available, paste its link into this message and send it to a DSH conversation that can manage plugins.

```text
Please install DSH Agent Chatroom using this GitHub Release: <paste link here>.
Check my DSH version and download the two matching archives. Install and enable the
session companion first, followed by the chat plugin. Keep existing conversation
and group data. If you can't manage plugins, show me the steps in the plugin manager.
```

### Install local archives

1. Open **Plugins → Add plugin**. Provide the absolute path on the Host machine to `dsh-session-presence-0.1.0.tgz`, then install and enable it.
2. Install and enable `dsh-multichat-0.1.0.tgz` in the same way. Reload the Host once active work has finished.
3. Start a DSH conversation, select a project, and choose **Convert to group chat**. Add members and send your first message.

[Installation, upgrades, and disabling the plugin (Chinese)](docs/multichat-installation.md)

### Build from source

Use Node.js 24 to build and pack both extensions, then install their archives as described above. [Build and pack commands (Chinese)](docs/multichat-installation.md#构建)

## Using the group

> I'd like to add export to this tool. Ye, where should the export button go? Ya, see if there's any code we can reuse. Please leave the code as it is for now.

> Ye, after seeing what Ya found, would you still put the button in the same place?

Members can work on the first request in parallel. The follow-up is for Ye, who can build on Ya's answer. In the DSH sidebar, expand the member count under a group to open either member's native session.

<img src="docs/release/assets/member-sessions.webp" width="263" alt="An expanded group in the DSH sidebar showing two member sessions">

Group work uses the tools and approvals configured in DSH. Several participating members may use several model calls.

## Development and licenses

When reporting an issue, include your DSH version, operating system, steps to reproduce, and any error with private details removed. [Build and checks (Chinese)](docs/multichat-installation.md#检查)

The group chat extension adapts Meta-Code under Apache-2.0. The companion adapts DSH components under the MIT license. [Meta-Code license](extensions/dsh-multichat/LICENSE) · [Source and modifications](extensions/dsh-multichat/METACODE-MODIFICATIONS.md) · [Companion license](extensions/dsh-session-presence/LICENSE) · [Companion notice](extensions/dsh-session-presence/NOTICE)
