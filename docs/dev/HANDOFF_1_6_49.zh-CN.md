# 给接手机器的 Codex：完成 openGym 双端实时训练同步、签名与交付

请在 `daoshi818-crypto/openGym` 的 `codex/handoff-1.6.49-watch-live-sync` 分支继续。这是开发快照，不是待签名即可安装的成品。不要从 `main` 重新实现。先检查目标机现有工作区和签名目录，不覆盖已有文件；建议新建干净 checkout，再从 Git 忽略的 `watch-app/sign/` 使用目标机的签名。不要上传或输出私钥、口令或 keystore。

## 用户验收标准

1. 手机主导的 V4 训练：应用链路仍有效时，手机按 Home 或锁屏，手表的重量、次数、完成组、休息、暂停及结束等操作应在手机后台完成业务提交。解锁只展示已提交结果，不能靠打开页面或重新握手后才补做。系统允许时，先锁屏再打开手表应用也可以新建链；不承诺强行停止或进程被杀后的冷唤醒。
2. 真正断连即失效。旧连接未提交的事件、重试、旧原生收件箱和手表快照均不得在新连接上改变手机训练；已提交的保留且不重做。离线结束也不能结束手机训练。重连以手机状态为准，允许新操作。不改变独立手表训练的旧协议语义。
3. 方屏表：单击重量或次数立即选中、表冠可调；相隔超过双击窗口再单击取消；同一组同一数值双击直接进键盘。两种输入都覆盖同一动作后续所有未完成工作组的对应字段，无开关、不看原值。保留之前的组、已完成组、热身组、其他动作和另一个字段。

## 从哪里接手（优先检查手机端）

- 手表交互在 `watch-app/src/Workout/index.ux`、`number-draft.js`、`value-step.js`；连接代次和离线隔离在 `watch-app/src/lib/rpc.js`、`session.js`。方屏 UI、心率展示和架构调整已包含于本分支。
- Android 原生已起草 `WatchNativeState.java`、`WatchWorkoutService.java`、`WatchRpcPlugin.java`、Rhino reducer 的 Vite 构建和 `frontend/src/lib/watch-native-reducer.js`。**未完成端到端接线。** 在前端查 `configureLiveWatch` / `armLiveWatch`，补上真实调用、会话初始化与销毁；审查业务状态如何进入原生存储、如何原子提交、如何让前台安全接管而不会覆盖后台更新。验证 Rhino 在 Android 能运行实际产物及幂等处理；不要把原生入队或传输 ACK 当成业务提交。
- `frontend/src/lib/watch-link.js` 的 `hello_ack` 构造仍未显式回送 `linkEpoch`；实时判断还调用了无定义的 `phoneLedActiveSessionId()`。先修真正收发路径，不要改测试隐藏问题。确保握手、STATE_QUERY/STATE_SNAPSHOT、分片与实时业务的 epoch 在双方一致；检查 SDK 断连与主动断开时同步废弃旧代次。审查 `App.jsx` 的 `drainWatchInbox()`、`receiveV4Snapshot()`、`watch-v4-state.js` 的快照副作用，勿让旧状态通过焦点、休息、暂停或结束标记绕过隔离。跨连接可读的是**已提交的手机业务结果**，不是待重放的手表事件。
- 发布说明是目标描述，不是验收报告。`watch-app/releases/targets.json` 已指向 **0.6.49**，而该方屏正式 RPK 和校验文件尚不存在。不可直接合并发版。Android 目标 **1.6.49 / 97**；方屏 **0.6.49 / 68**；圆屏保持已有 **0.6.31 / 46**。发布前再次确认版本号无人占用。

## 验证顺序

- 当前快照已在 Windows 重跑：根目录 `node watch-app/scripts/test-device-v4.mjs` 通过（SDK 模拟）；`frontend` 下针对 `watch-interaction`、`watch-gt1`、`watch-device-regression`、`watch-receiver`、`watch-finish-confirm`、`watch-set-manage` 六个 `src/lib/*.test.js` 文件，Vitest **221/221** 通过。这不是 Android 真机或手机真实 JS 握手证据。全量前端、移动生产包、Gradle 原生测试、双端可安装性和锁屏实机尚未完成。
- 补测试：让手机实际 `watch-link` 和手表 `rpc` 经过同一握手；原生持久化提交后立即断开/进程重启、不重复应用；提交前断开、迟到 ACK 和快速重连；手机前台编辑与原生后台提交竞态、切换账户和设备；离线结束后的手机权威恢复。
- 从 `frontend/` 执行 `npm ci`、`npm test -- --maxWorkers=2`；在 Windows 用 Git for Windows 的 `bin`/`usr/bin` 提供 `sh`，资源紧张就用单 worker。设 `$env:VITE_MOBILE='1'`，跑手机启动用例与 `npx vite build`。按 `.github/scripts/ci-build.sh` 完成 stage-media、`npx cap sync android`、`node scripts/check-mobile-bundle.mjs` 和 `frontend/android/gradlew.bat testDebugUnitTest assembleRelease`。检查资产中有 `public/watch-native-reducer.js`。
- 按 `docs/dev/WATCH_LOCK_SCREEN_1_6_49.zh-CN.md` 在已配对手机和方表进行实测；记录手表发送、原生收到、手机训练状态落盘的时间和事件 ID，特别记下是否早于解锁。若没有真机明确列为未验，不把模拟通过写成实机通过。

## 正式构建与交付

- 校验目标电脑 `watch-app/sign/certificate.pem` 的 **X.509 证书 SHA-256**（不是 PEM 文件哈希）：`aa3efdb2dda048973fa214e8c61fd3a4702551ea445db6c4b3a5b1e16634210f`。不得换签名或修改 CI pin 来放行。
- 从仓库根设置 `$env:BLUEOS_PACK` 为 BlueOS Studio 的 `blueos-pack/bin/index.js`，执行 `./watch-app/scripts/build-release.ps1 -Targets watch-square`。脚本会临时改 manifest 并还原；结束核对 `deviceTypeList` 仍为 `["watch"]`。从根运行 `node .github/scripts/verify-watch-packages.cjs`（PATH 需 `unzip`）。提交新方屏 RPK 和 `.sha256`，不要重新标记或覆盖圆屏包。
- 做完审查和验证后再合并，按 `.github/workflows/build.yml` 走已有签名 APK 发布流程；不要手改 `update.json` 或将调试包冒充正式包。确认远端 release、下载回验 APK/RPK、版本、签名和 SHA-256 后，向用户交付两个下载链接、测试结果及未验证事项。
