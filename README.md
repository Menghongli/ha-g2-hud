# HA HUD for Even Realities G2

把 Home Assistant 放进 G2 眼镜里：一个 **5 页的绿光 HUD 插件** + 一个 **看板（Dashboard）小组件**，再配一个跑在家里的 **Bridge** 服务。

![HUD](docs/theme-wasteland-security.png)

## 架构

```
┌───────────────┐  WebSocket/REST   ┌──────────────────┐   HTTPS (Bearer key)   ┌───────────────────────┐   BLE   ┌──────┐
│ Home Assistant│ ◀──────────────▶ │  HA-G2 Bridge     │ ◀────────────────────▶ │ Even App (手机)        │ ◀────▶ │  G2  │
│  (token 只存这)│                   │  bridge/ (Node22) │   /api/snapshot         │  ├ 插件 WebView (plugin/)│        │      │
└───────────────┘                   │  · 状态缓存/告警   │   /api/chart/*.png      │  └ 小组件原生轮询 ≥60s    │        │      │
                                    │  · PNG 图表渲染    │   /api/service          │                        │        │      │
                                    │  · 小组件数据      │   /widget/data?key=…    │                        │        │      │
                                    └──────────────────┘                          └───────────────────────┘        └──────┘
```

为什么需要 Bridge 而不是直连 HA：

1. **小组件**由 Even App 原生轮询一个 HTTPS 地址，只做字段映射，不能拼字符串，所以必须有服务端把数据格式化好。
2. HA 的长期 token 不该放到手机或眼镜上。Bridge 用一个独立的 access key，并且只放行白名单里的服务（开关灯、场景、脚本……）。解锁门锁默认关闭（`allowUnlock: false`）。
3. 眼镜是 4-bit 灰度，图表直接在 Bridge 里画成刚好容器尺寸的灰度 PNG。PNG 编码器是自己写的，Bridge 只依赖一个纯 JS 的 JPEG 解码库（`jpeg-js`，用来把摄像头画面转成小组件能用的 PNG）。

## 眼镜上的 5 个页面（576×288）

| 页面 | 内容 | 截图 |
|---|---|---|
| **HOME** | 室内外温湿度、实时功率（块状条）、光伏、今日电量、安防、谁在家；右侧 24h 功率曲线（亮=负载，暗=光伏），下方告警 | ![](docs/page0.png) |
| **CLIMATE** | 总览（平均温度、温度范围、开着几台空调），每个房间一行：温度、空调状态（▲ 制热 / ▼ 制冷 / ○ 关），开着时显示目标温度 | ![](docs/page1.png) |
| **ENERGY** | 环形仪表（外圈负载，内圈光伏）、24h 曲线、今日/峰值/净功率 | ![](docs/page2.png) |
| **SECURITY** | 布防状态、门锁、门窗；右侧摄像头快照（灰度、拉伸对比度、HUD 角框），每 20s 刷新；可在多个摄像头间切换，长按进入实时模式 | ![](docs/page3.png) |
| **CONTROL** | 滑动移动光标 ▶；单击选中（光标变 ?），3 秒内再单击才执行开关、场景或脚本，防止误触；列表跟着光标滚动，右上角显示位置 | ![](docs/page4.png) |

### 手势

| 手势（镜腿或 R1 戒指） | 作用 |
|---|---|
| 下滑 / 上滑 | 下一页 / 上一页（在 CONTROL 页移动光标） |
| 单击 | HOME → 跳到 CONTROL；SECURITY → 切到下一个摄像头；CONTROL → 选中 / 再按一次确认执行；离线时 → 重试 |
| 双击 | 在 HOME 页弹出退出确认，在其他页返回 HOME |
| 长按 | SECURITY → 开关摄像头实时模式（上一帧传完就拉下一帧，最快 1.5s 一帧；离开该页自动关闭） |

告警规则：报警被触发；烟雾/燃气/CO；漏水；布防时有门窗开着；门锁未锁；电池低于 15%。

### 主题

在手机端插件页的「Glasses theme」里切换，选择会保存在 Even App 里：

| 主题 | 风格 |
|---|---|
| **CLASSIC** | 简洁 HUD：一行标题（页名、页码圆点、时间） |
| **TERMINAL** | 复古终端：方框标签栏 + 底部状态栏（本页关键数字 + 时间） |
| **WASTELAND** | 废土腕表风：标签串在横线上、全大写、底部三格分段状态栏、开机自检画面 |

| | HOME | CLIMATE | SECURITY |
|---|---|---|---|
| **CLASSIC** | ![](docs/theme-classic-home.png) | ![](docs/theme-classic-climate.png) | ![](docs/theme-classic-security.png) |
| **TERMINAL** | ![](docs/theme-terminal-home.png) | ![](docs/theme-terminal-climate.png) | ![](docs/theme-terminal-security.png) |
| **WASTELAND** | ![](docs/theme-wasteland-home.png) | ![](docs/theme-wasteland-climate.png) | ![](docs/theme-wasteland-security.png) |

TERMINAL / WASTELAND 下 CLIMATE 页改成两列，8 个房间全部显示。

## 看板小组件

![widget](docs/widget.png)

* **Card（352×288）**：标题行显示在家人数（●○●），第二行显示第一条告警（没有告警就显示天气）。下面是 7 行状态，右侧是功率环形仪表和 24h 迷你曲线。
* **Expanded（576×288）**：在 Card 的基础上多一列各房间温度。
* Even App 每 60 秒拉一次 `GET {BRIDGE}/widget/data?key=…`。key 来自插件设置页存进 Even App 的 `bridgeKey`，manifest 里用 `config.key ← localStorage.bridgeKey` 取用。

**把主图换成摄像头：** 在 Bridge 配置里加上
```json
"widget": { "image": "camera.front_door", "imageLabel": "Door" }
```
右侧那张 100×100 的大图（默认是功率环形仪表盘）就会换成这个摄像头的灰度快照，每 30 秒最多抓一次。改完重启 Bridge 就生效，不用重新打包。摄像头取图失败时会自动退回仪表盘。

## 安装到你自己的 G2

👉 **完整步骤见 [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md)**（部署 Bridge → 配 HTTPS → 打包上传 → 手机安装）。总共就这几步：

```bash
# 1. Bridge：HAOS 用加载项，其他环境用 Docker（bridge/docker-compose.yml）
# 2. 给 Bridge 一个 HTTPS 地址（Cloudflare Tunnel / Tailscale / 反向代理）
cd plugin && npm i && cp .env.example .env     # 填 VITE_BRIDGE_URL / PACKAGE_ID
npm run doctor -- <密钥>                        # 端到端体检
npx evenhub login && npm run release -- --beta  # 打包 + 上传 + 推到 Beta
```

## 开发

### 不需要 HA 也能先看效果（Mock 模式）

```bash
cd bridge && npm run mock                      # 假的 HA 数据，监听 :8787
cd plugin && npm i
echo 'VITE_BRIDGE_URL=http://localhost:8787' > .env
npm run dev                                    # 浏览器打开 http://localhost:5173
# 键盘：↑/↓ 滑动，Enter 单击，Backspace 双击，L 长按；?page=2 直接打开第 3 页，?theme=wasteland 预览主题
npm run shots                                  # 用模拟数据重新生成 docs/ 里的预览图（需要 Chrome）
```

### 在真机上调试（不用打包）

```bash
cd plugin
# .env 里把 VITE_BRIDGE_URL 改成手机能访问到的地址，比如 http://192.168.1.10:8787
npm run dev
npx evenhub qr --url http://<电脑局域网IP>:5173      # Even App 扫码侧载
```

小组件预览：Even App → Even Hub → 头像 → Developer hub → Widget preview → 扫同一个二维码 → Add to Dashboard。

### 关于实体

`entities` 里的**每一项都可以省略**，省略时会自动发现：第一个 `weather.*`、全部 `climate.*`、名字里带 house/grid/solar 的功率传感器、`lock.*`、门窗类 `binary_sensor`、`person.*`，以及灯、开关、场景和脚本。想精确控制显示什么，就按 `bridge/config.example.json` 显式填写。

> **提示**：G2 固件能显示中文（真机已验证），HA 里的中文区域名、实体名可以直接用。想要更短的名字，可以在 config 里用 `label` 覆盖（例如 `{ "entity": "light.keting", "label": "客厅" }`）。

## 目录

```
repository.yaml  让 HA 能把本仓库添加为加载项仓库
bridge/   Node 22，只依赖 jpeg-js；同时也是 HA 加载项（config.yaml / DOCS.md）
  src/config.js    三种运行方式的配置：加载项（Supervisor token）/ config.json / MOCK；没有密钥时自动生成
  src/ha.js        HA WebSocket 订阅 + REST（服务调用、历史、摄像头），自动重连
  src/model.js     状态 → snapshot（自动发现 + 告警规则）
  src/raster.js    灰度光栅 + PNG 编码：面积图 / 环形仪表 / 条形图
  src/widget.js    小组件字段格式化（只用固件已确认的字形）
  src/mock.js      假 HA
  test/            node --test
plugin/   Vite + TypeScript + @evenrealities/even_hub_sdk 0.0.16
  src/display.ts   声明式渲染引擎：布局变了就 rebuild，否则只用 textContainerUpgrade 增量更新；
                   图片串行推送；同时把画面镜像到手机 DOM
  src/pages.ts     5 个页面
  src/main.ts      事件路由、轮询、生命周期
  src/phone.ts     手机端：眼镜实时镜像、手势模拟、快捷开关、key 设置
  public/widget/   layout.json（手写）+ manifest/fixture（生成）
  scripts/configure.mjs  从 .env 生成 app.json、小组件 manifest、合规图标
  scripts/doctor.mjs     端到端体检（HTTPS、鉴权、CORS、小组件数据限制、CLI 登录）
  scripts/release.mjs    打包 → 首次 create / 之后 upload →（可选）推到 Beta
  scripts/shots.mjs      用模拟数据 + 无头 Chrome 重新生成 docs/ 预览图
docs/SELF_HOSTING.md     自部署完整指南
```

## 已验证与未验证

**已验证**

* Bridge 6 个单元测试通过（自动发现、告警、配置覆盖、小组件字段 ≤512B、响应 <256KB、PNG 合法）。
* `tsc` 类型检查通过。
* `evenhub pack` 校验通过（CLI 0.3.2），manifest 和 layout 的格式被官方 CLI 接受。
* `npm run doctor` 对模拟 Bridge 全部通过。
* **真机（iOS，Even App 侧载）**：
  * 手机端设置页能正常滚动，左右边距正常。
  * 填密钥后能连上 Bridge。
  * 在眼镜上下滑能翻页：文本容器在内容没有溢出时，也会触发 `SCROLL_TOP/BOTTOM`。
  * 眼镜上能显示图片：曲线图、环形仪表盘、摄像头画面。
  * CONTROL 页能切换开关，状态会更新，光标会留在原来那一项。原生列表容器重建后光标会回到第一项，所以 CONTROL 页改用文本容器自己画光标，用增量更新来刷新。
  * 中文能正常显示（HA 区域名、实体名、告警文字）。
  * 三个主题都能正常显示，容器边框（`borderWidth` / `borderRadius` / `paddingLength`）在眼镜上能正常渲染。
  * 长按事件（`LONG_PRESS_EVENT`）能传到插件：SECURITY 页长按开关摄像头实时模式；单击切换摄像头。

**还没在真机验证**


* 实际字宽：截图里的镜像用的是系统字体，眼镜上的固件字体宽度可能不同，个别列可能需要微调 x 坐标。
* 看板小组件。Card 视图里没有 `roomsK/roomsV` 两个容器，但 bindings 里有，打包校验已通过。如果真机预览报错，把这两个绑定挪到只在 expanded 里使用即可。
* HA 加载项的安装，以及 `evenhub create/upload` 的完整上传流程。
