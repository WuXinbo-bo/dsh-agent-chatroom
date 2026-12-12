# 构建、安装与使用

目前验证过的是 macOS 上的 DSH Web **`0.2.1-rc.2`**。伴随扩展依赖这个版本的会话控制器和工作区界面。运行数据与账号由 DSH profile 管理。

## 安装

1. 准备同一版本的两个 `.tgz` 安装包。公开预览的附件名称见 [Release 说明](release/v0.1.0.md)。
2. 打开 DSH「插件 → 添加插件」，填入 Host 机器上 `dsh-session-presence` 压缩包的绝对路径，安装后启用。
3. 用同样的方式安装并启用 `dsh-multichat`。等运行中的任务结束后重载 Host。
4. 左侧出现「群聊」后，创建一个普通 DSH 对话，选择项目，点击「变成群聊」。添加成员后可直接向群里发送第一条消息。

两个安装包共同提供完整体验。会话伴随扩展负责保留还没有原生聊天回合的群入口，并把成员会话收回所属群。启用后，`session-controller-presence`、`ui-workspace-hierarchy` 和 `dsh-multichat` 应处于启用状态。原生 `session-controller` 和 `ui-workspace` 由伴随包配置停用。

## 停用和升级

结束或停止群任务后，先通过插件管理器停用群聊插件，再停用会话伴随扩展。检查原生 `session-controller` 与 `ui-workspace` 是否已恢复启用，随后重载 Host。升级时将两包配套替换，再按安装顺序启用。停用工作区层级后，侧栏会恢复原生平级目录。

## 构建

在仓库根目录使用 Node.js 24 运行：

```sh
npm ci --legacy-peer-deps
npm ci --prefix app
npm run build
```

根目录按锁文件安装构建依赖。`app/` 单独准备 DSH 宿主依赖，两个构建脚本从 `app/node_modules` 读取会话控制器和工作区界面，并核对固定包版本与源文件哈希。升级 DSH 需要重新核对 `upstream.json` 和 `upstream-workspace.json` 所记录的来源。

在仓库根目录将产物打包到当前目录：

```sh
npm pack --workspace dsh-session-presence
npm pack --workspace dsh-multichat
```

如只在开发时本地加载，也可通过插件管理器选择已完成构建的 `extensions/dsh-session-presence` 和 `extensions/dsh-multichat` 目录。

## 使用

- 新建原生对话，选择项目，点「变成群聊」。在群里直接发消息即可，不需要先发一条原生消息。
- 也可在群聊管理页选择已登记的 DSH 工作区创建群。侧栏中群聊与普通会话采用相同卡片，点群名直接进群；下方浅灰“N 位成员”展开原生成员会话长卡片，默认收起并记住。成员创建后自动更新，不需要刷新页面。
- 成员通过官方接口登记至群的真实工作区；执行目录相同不会自动登记。旧群可以“整理会话归属”，仅匹配已有工作区，缺失或冲突在管理页显示，不重建成员或复制记录。
- 左侧「群聊」集中进入各群。「管理会话」支持改群名、打开当前成员会话、查看历史版本和已移除成员记录。
- 原生标题默认是「群名 · 成员名」，旧代增加「历史 N」。用户在原生界面手动命名后，群改名不会覆盖该标题。成员上下文按需创建，编辑重建时旧代保留归档。
- 归档历史在群目录内只读查看，不取消归档、不启动模型。成员当前会话顶部的「返回群聊」可回到所属群。
- 成员设置保存工程权限；正式公开回复可使用实际可用的联网工具。内部请求判断与目标复核没有工具。工程操作另走已保存权限及逐次审批，拒绝不等于授权后续执行。

## 检查

`npm run typecheck`、`npm test`、`npm run test:upstream`、`npm run verify:sources`、`npm run build`。设置 `METACODE_SOURCE` 为来源仓库目录可额外核对固定 Git 原文。公开预览验证的宿主和使用范围见 [发布说明](release/v0.1.0.md#当前范围)。
