# openGym 1.6.45

本版完成手表 ↔ 手机全链路 V4 即时单点通信审计与修复，彻底解决 RPE/RIR 评分不同步与多处边缘通信断点：

### 核心通信修复（双端即时单点 V4 协议，零重放队列）
- **修复手表改 RPE/RIR 不同步到手机且本地被覆盖**：`commitEffort` 改为直接在原子事务 `candidate` 上写入并随同一事务提交单点 V4 `effort` 事件（显式携带 `entryInstanceId` / `setId`），修复原实现读磁盘旧副本导致写入被原子提交覆盖的问题；同步修正 `openEffort` 与 `onRemoteEffort` 读取 `effortAt` 版本字段，并兼容跨端时钟偏移。
- **修复手机中途切换 RPE/RIR 量表不通知手表**：[App.jsx](frontend/src/App.jsx) 结构监听改用 `effortOf(S)`（替代不存在的 `S.effortScale`），并纳入工作组 `setId` 序列变化，手机端切换强度量表或增删/复制中间组时单次自动同步至手表。
- **补齐手机 → 手表单点漏发点**：
  - 修改计时坚持动作秒数（`sec`）补齐 `pushRepsToWatch` 单点下发；
  - 切换当前动作 `pushFocusToWatch` 补传首个未完成工作组序号（携带准确 `setId`），并放宽 V4 实时聚焦的跨端时钟偏移限制；
  - Android 原生收件箱 `WatchRpcPlugin` 将 `effort` 加入 `stateSlot` 按 `(sid, effort, entryInstanceId, setId)` 槽位合并，锁屏/后台期间多次修改同一组强度仅保留最新值。

### 版本与校验
- **手机版本**：1.6.45（versionCode 93）
- **方屏手表版本**：0.6.47（versionCode 66，包含 v0.6.46 总览组展开、休息强主次层级、表冠 55ms 帧门控 1:1 音画同步；已通过编译布局与 RSA 签名校验）
- **圆屏手表版本**：0.6.31（versionCode 46，沿用已签名验证的兼容版本）
