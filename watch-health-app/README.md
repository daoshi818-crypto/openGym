# openGym 健康（独立 BlueOS 应用）

包名 `com.zcode.gymhealth`，与训练助手 `com.zcode.gymtimer` 可同时安装；共用手机 openGym（`ch.duartesantos.opengym`）。读取手表本地 `@blueos.health.health`，不使用 vivo Health Kit。训练应用不导入本包、不依赖它的运行或调度。

打开页面时请求保持亮屏（退出释放），并查询系统最近样本及当日统计，并订阅当前页面的采样变化；隐藏/退出/销毁页面即取消全部本包订阅并停止连接。未授权、设备不支持、系统未返回数据均显示缺失，不编造零值。列表可滚动查看全部指标。系统原始样本时间与统计截止时间会显示在每项旁边。

“每小时快照”默认关闭，需在本包内明确开启，使用 `@blueos.app.appmanager.schedule.scheduleJob`（type 2，首次一小时后、每小时、回调 app.ux `healthSnapshot`）。后台不建立 RPC 连接、不自动上传，避免与训练包争抢未保证多路复用的连接；打开健康应用时上传离线队列。唤起后最多运行 60 秒，只查询、不订阅，优先尝试五项每日累计，再读最近样本。系统休眠、后台限制或权限可能导致未执行/缺项，尚需真机验证。关闭会先持久保存禁用意图，再 `schedule.cancel(id)`；取消失败保留 ID 供再次关闭重试。注册 ID 持久保存后才启用；超时或进程意外退出导致注册状态未知时保持禁用；显式重试用新 token 失效旧任务。每次开启/关闭生成持久 token 并写入任务 params；旧任务回调因 token 不匹配而失效，可直接重试，无需卸载清除队列。系统返回 -28（已注册）仍保持禁用，不能误报开启成功。应用启动从不自动重新注册。开启/关闭失败均在页内显示。

每个本地自然日、指标、统计类型只保留最新快照，保存最近 7 天。它保存观察到的截止值，并非连续轨迹、完整日终值或可补查历史。每日总热量/距离不是训练热量/训练距离，跨午夜不能保证捕获完整前一天。心率和步频仅在存在两个真实递增样本、且同 UTC 五分钟桶时附 `previous:{at,value}`，不外推采样区间。

待传数据使用独立 `health_pending_v1` 持久队列，落盘确认后才发送 `health_batch`（version 1、source blueos-local、appPackage com.zcode.gymhealth）。手机应返回 `health_batch_ack`（targetPackage com.zcode.gymhealth、同 batchId、status saved）；只有此业务确认才清除对应版本记录。手机训练繁忙/失败/离线将保留队列、重试。健康连接仅发 `health_hello`，不处理训练命令、不发送训练 hello。SDK send.success 回调没有文档保证返回业务数据：实现兼容明确 ACK 响应及 onMessage；空 success 或 code 0 不等于已保存。SDK 多包投递与后台连接实际表现仍需真实手表和手机验证。

## 本地构建

需要 BlueOS Studio 的 blueos-pack、Node，以及本机 `sign/certificate.pem` 和 `sign/private.pem`。本工作区构建沿用现有训练调试签名，密钥被忽略，不提交。新机器请由 Studio 生成调试签名。

```powershell
cd K:\gym\openGym\watch-health-app
node --test tests/health.test.cjs
powershell -ExecutionPolicy Bypass -File scripts/build.ps1
```

默认编译器路径为 `D:/BlueOSStudio/_/resources/app/extensions/blueos-debugger/node_modules/blueos-pack/bin/index.js`，可通过 `-Compiler` 改写。构建方屏与圆屏，校验 RPK 的独立身份、目标设备、VRU 和签名，并将产物及 SHA256 写入唯一时间目录 `artifacts/`，不写原有训练 releases。

参考原文：本地 `K:\gym\blueos-data-inventory\pages\api__health__health.md`、`api__system__schedule.md`、`api__connect__interconnect.md`。
