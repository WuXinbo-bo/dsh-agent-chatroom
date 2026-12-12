<p align="center">
  <img src="extensions/dsh-multichat/icon.svg" width="72" height="72" alt="DSH 智能体聊天室图标">
</p>

<h1 align="center">DSH 智能体聊天室</h1>

<p align="center">
  在 DeepSeek Harness 里，把多个 AI 成员放进同一个自然群聊。<br>
  可以闲聊、点名追问，也可以让成员并行分工并继续接力。
</p>

<p align="center">
  <a href="https://github.com/WuXinbo-bo/dsh-agent-chatroom/stargazers"><img src="https://img.shields.io/github/stars/WuXinbo-bo/dsh-agent-chatroom?style=flat-square&logo=github" alt="GitHub stars"></a>
  <a href="https://github.com/WuXinbo-bo/dsh-agent-chatroom/releases"><img src="https://img.shields.io/github/v/release/WuXinbo-bo/dsh-agent-chatroom?display_name=tag&style=flat-square" alt="Latest release"></a>
  <a href="https://github.com/WuXinbo-bo/dsh-agent-chatroom/blob/main/extensions/dsh-multichat/LICENSE"><img src="https://img.shields.io/badge/chat%20plugin-Apache--2.0-2ea44f?style=flat-square" alt="Chat plugin license"></a>
  <a href="https://github.com/WuXinbo-bo/dsh-agent-chatroom/blob/main/extensions/dsh-session-presence/LICENSE"><img src="https://img.shields.io/badge/companion-MIT-2ea44f?style=flat-square" alt="Companion license"></a>
</p>

<p align="center">
  <a href="#为什么是群聊">为什么是群聊</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="#怎么使用">怎么使用</a> ·
  <a href="#安装包">安装包</a> ·
  <a href="README.en.md">English</a>
</p>

> 公开预览 `v0.1.0` · 已在 macOS 的 DSH Web `0.2.1-rc.2` 上验证

## 为什么是群聊

普通多模型页面通常只是把几个答案排在一起。这个插件把每位成员当成 DSH 里的独立会话：成员有自己的角色、模型、权限和历史，群聊负责理解上下文、决定谁参与，并把结果留在同一条对话里。

![DSH 智能体聊天室：两位成员在同一个群里分别回复](docs/release/assets/group-chat-preview.webp)

## 功能一览

| 能力 | 体验 |
| --- | --- |
| 自然群聊 | 直接对群里说话，成员根据上下文判断是否接话，不需要先填写固定场景。 |
| 点名与 `@` | 叫成员名字或使用 `@`，让指定成员回答、追问或继续上一轮。 |
| 并行分工 | “叶看入口，芽查实现”这类任务可以分别推进，完成后再继续综合。 |
| 原生会话树 | 群聊作为普通 DSH 对话出现在侧栏；展开群聊即可看到成员的原生会话。 |
| 成员配置与预设 | 为成员设置角色、模型、思考强度、权限和头像，常用配置可以保存为预设。 |
| 流式回复与停止 | 回复逐步显示；任务运行时可以直接停止，避免无休止重试。 |

## 快速开始

### 1. 安装两个插件

在 DSH 中打开「插件 → 添加插件」，使用同一个版本的安装包，按下面顺序安装并启用：

1. `dsh-session-presence`：让群聊和成员会话正确进入 DSH 原生侧栏。
2. `dsh-multichat`：提供群聊、成员配置、调度与协作界面。

安装完成后，等正在运行的任务结束，再重载 DSH Host。

### 2. 创建第一个群聊

新建一个 DSH 对话，选择项目，点击「变成群聊」，添加两位成员，然后发送：

```text
叶、芽，先各用一句话介绍一下自己。
```

侧栏中的群名可以直接打开群聊；点击群名下方的「N 位成员」可以展开成员会话。

### 3. 快捷安装

有 GitHub Release 后，把发布页链接贴给一个具备插件管理能力的 DSH 对话：

```text
请按这个 GitHub Release 页面的说明安装 DSH 智能体聊天室。
Release 页面：〈粘贴发布页链接〉
先核对我当前使用的 DSH 版本，再下载同一版本的两个安装包。
先安装并启用 dsh-session-presence，再安装并启用 dsh-multichat，保留现有会话和群聊数据。
如果当前对话无法管理插件，请告诉我插件管理器中的具体操作步骤。
```

## 怎么使用

### 日常聊天

```text
我最近想把工作台的首页做得更清楚，你们怎么看？
```

成员会根据当前话题自主参与。需要谁继续时，直接点名即可：

```text
芽，你接着说说最容易被忽略的地方。
```

### 并行分工

```text
叶看一下这个功能应该放在哪个入口，芽查查项目里有没有可以复用的实现。
先各自给结论，暂时不要改代码。
```

成员拥有独立会话和工具权限，能分别完成工作；后续消息可以引用已经公开的群聊结果继续推进。

### 工程协作

当成员需要检查项目、联网调查或修改工程时，仍然使用 DSH 原生的工具、权限和审批链路。群聊负责组织交流，不会绕过宿主的执行门禁。

## 截图

<table>
  <tr>
    <td><img src="docs/release/assets/group-chat-preview.webp" alt="群聊中的成员回复"></td>
    <td><img src="docs/release/assets/member-sessions.webp" alt="DSH 侧栏中的成员会话"></td>
  </tr>
  <tr>
    <td align="center"><sub>自然群聊与成员回复</sub></td>
    <td align="center"><sub>群聊下展开成员原生会话</sub></td>
  </tr>
</table>

## 安装包

| 文件 | 作用 |
| --- | --- |
| `dsh-session-presence-0.1.0.tgz` | 原生群入口、工作区归属和侧栏成员树。 |
| `dsh-multichat-0.1.0.tgz` | 群聊界面、成员配置、自然调度与协作执行。 |
| `SHA256SUMS` | 发布包的 SHA-256 校验值。 |

下载 Release 后可以先校验：

```sh
shasum -a 256 -c SHA256SUMS
```

完整的安装、升级、停用和源码构建说明见 [安装与构建指南](docs/multichat-installation.md)。

## 兼容性与边界

- 当前公开预览验证环境：macOS、DSH Web `0.2.1-rc.2`。
- 成员使用的模型、联网工具和工程权限由 DSH 成员配置决定。
- 多位成员参与同一条消息时，可能产生多次模型调用并消耗对应额度。
- 其他 DSH 版本和平台仍需要单独验证。

## 开发与反馈

```sh
npm ci
npm run check
```

提交问题时，请附上 DSH 版本、操作系统、复现步骤和脱敏后的错误信息。发布范围与已知限制见 [v0.1.0 发布说明](docs/release/v0.1.0.md)。

## 来源与许可

群聊插件改编自 Meta-Code 群聊代码与界面，采用 Apache-2.0；会话伴随扩展改编自 DSH 组件，采用 MIT。来源、固定提交和修改记录见：

- [群聊插件许可](extensions/dsh-multichat/LICENSE)
- [Meta-Code 来源与修改记录](extensions/dsh-multichat/METACODE-MODIFICATIONS.md)
- [伴随扩展许可](extensions/dsh-session-presence/LICENSE)
- [伴随扩展来源说明](extensions/dsh-session-presence/NOTICE)
