# 自己部署 HA HUD（方案 B）

照着这份文档，就能在**自己的** G2 上装好 HA HUD。全程大约 20–30 分钟。

> 为什么要自己打包：Even Hub 的网络白名单要在打包时写死成一个固定地址，每个人家里 Bridge 的地址都不一样，所以没法发一个大家都能用的公共安装包，只能各自填上自己的地址打包。

## 0. 准备

| 需要 | 说明 |
|---|---|
| Even G2 + Even Realities App **2.5.0+** | 看板小组件需要 2.5.0 以上 |
| Home Assistant | HAOS / Supervised 推荐用加载项方式；Container / Core 用 Docker 方式 |
| 一台电脑，装 **Node.js 22+** | 只在打包和上传时用到 |
| 一个 **HTTPS 地址** | 用来从外网访问 Bridge，见第 2 步 |
| Even Realities 账号 | 就是你手机 App 登录用的那个 |

## 1. 部署 Bridge

三种方式选一种。

### A. Home Assistant 加载项（HAOS 推荐）

1. 设置 → 加载项 → 加载项商店 → 右上角 ⋮ → 仓库，添加本项目的 Git 仓库地址。
2. 安装 **HA-G2 Bridge**，然后启动。
3. 打开「日志」标签页，会看到一行自动生成的访问密钥：
   ```
   [bridge] no access key configured — generated one ...
       i308TA8Ksyhk9WcWqUrC2CWd0B2LYEJq
   ```
   把这串密钥记下来，后面要用。也可以在「配置」里自己填 `access_key`。
4. 加载项用 Supervisor 的权限访问 HA，**不需要另外创建长期令牌**。

想手动指定显示哪些实体：在 `/addon_configs/xxx_ha_g2_bridge/ha-g2-bridge.json` 里写一个 `entities` 段，格式参考 `bridge/config.example.json`。不写的话会自动发现。

### B. Docker

```bash
cd bridge
cp config.example.json config.json
# 编辑 config.json：
#   ha.url   → http://你的HA地址:8123
#   ha.token → HA 左下角头像 → 安全 → 长期访问令牌 → 创建
#   keys     → 运行 npm run keygen 生成一串，或者删掉这一项让它自动生成
docker compose up -d
docker compose logs | grep -A2 "access key"     # 没填 keys 的话，在日志里找自动生成的密钥
```

### C. 直接用 Node 运行

```bash
cd bridge && cp config.example.json config.json   # 编辑方法同上
npm start
```

在 macOS 上想开机自启，可以写一个 LaunchAgent（`~/Library/LaunchAgents/<label>.plist`）：`ProgramArguments` 填 node 的**绝对路径**（nodenv/nvm 的 shim 在 launchd 里不可用，用 `nodenv which node` 或 `nvm which current` 查）和 `src/server.js`，`WorkingDirectory` 填 `bridge` 目录，打开 `RunAtLoad` 和 `KeepAlive`。然后 `launchctl bootstrap gui/$(id -u) <plist>` 加载。LaunchAgent 只在用户登录后运行，所以 Mac 要开自动登录，并关掉自动睡眠。

## 2. 给 Bridge 配上 HTTPS

Even 的打包工具要求 Bridge 地址必须是 HTTPS。三种常见做法：

| 方式 | 适合 | 做法 |
|---|---|---|
| **Cloudflare Tunnel** | 有自己的域名，HAOS 用户最省事 | 安装 Cloudflared 加载项，加一条 `ha-g2.你的域名.com → http://localhost:8787` |
| **Tailscale** | 不想暴露到公网 | 在运行 Bridge 的机器上执行 `tailscale serve --bg --https=443 http://localhost:8787`，得到 `https://机器名.xxx.ts.net`。**手机也必须装 Tailscale 并保持连接**，小组件在后台刷新时也要求它连着 |
| **现有反向代理** | 已经用 Nginx/Caddy/NPM 访问 HA | 加一个子域名反代到 `:8787`，见下方 |

Caddy 配置：
```
ha-g2.example.com {
    reverse_proxy 192.168.1.10:8787
}
```

Nginx 配置（注意不要把 CORS 相关的头过滤掉）：
```nginx
server {
    listen 443 ssl;
    server_name ha-g2.example.com;
    location / { proxy_pass http://192.168.1.10:8787; }
}
```

> **不要**直接用 Nabu Casa 的 `xxx.ui.nabu.casa` 地址。它只转发 HA 本身的 8123 端口，访问不到 Bridge。

验证：用手机关掉 Wi-Fi，在浏览器里打开 `https://你的地址/health`，应该返回 `{"ok":true,"ha":true,...}`。

## 3. 打包并上传插件

```bash
git clone <本仓库> && cd ha-g2-hud/plugin
npm install
cp .env.example .env
```

编辑 `.env`：
```ini
VITE_BRIDGE_URL=https://ha-g2.example.com   # 第 2 步得到的地址，不带路径
PACKAGE_ID=com.zhangsan.hahud               # 起一个你自己的唯一 ID：小写，用点分隔，不能有连字符
APP_NAME=HA HUD                             # 最多 20 个字符，不能包含 "Even"
```

体检一下，把 `<密钥>` 换成第 1 步拿到的那串：
```bash
npm run doctor -- <密钥>
```
全部打勾就可以继续。每个 ✗ 后面都写了原因。

登录 Even Hub 并发布：
```bash
npx evenhub login                 # 用 Even Realities App 的账号登录
npm run release -- --beta         # 打包，首次会创建应用，然后推到 Beta
```

- 第一次运行会自动执行 `evenhub create`，之后再运行就是上传新版本。
- `--beta` 会把这个版本推到你自己的 Beta 通道。**私有版本不会出现在眼镜的应用菜单里**，推到 Beta 后才会出现。
- 以后更新版本：`npm version patch && npm run release -- --beta "改了什么"`。

## 4. 在手机和眼镜上安装

1. 先把自己加为测试人员：`npx evenhub testers add 你的Even账号邮箱`，然后接受邀请邮件。用 `npm run release -- --beta` 上传，再打开 Even Realities App → 我 → **Beta tester**，找到 HA HUD 点安装。以后每次 release 时加上 `--beta`，这里就会出现新版本。
2. 在手机上打开 HA HUD，在最下面的 **Bridge** 卡片里填入密钥，点 Save。
   - 上方的「On your glasses」预览应该开始显示你家的数据。
   - 状态标签显示 `HA live` 就说明连上了。
3. 眼镜上：在应用菜单里打开 HA HUD。手势用法见 README。
4. 看板小组件：在 Even App 的看板设置里添加 **HA HUD** 小组件。
   - 它会读取上一步存的密钥，所以**一定要先完成第 2 步**。
   - 没填密钥时，小组件会显示「needs setup」。

## 常见问题

**眼镜上的名字太长或者想换个叫法**
G2 能显示中文。名字太长会被截断，可以在 Bridge 配置里给实体加 `label`：
```json
"controls": [{ "entity": "light.keting", "label": "客厅灯" }]
```

**`doctor` 提示 `CORS preflight missing`**
反向代理把 CORS 响应头过滤掉了。Bridge 自己会返回这些头，代理只要原样转发就行，不需要额外配置。

**换了 Bridge 地址**
改 `.env` 里的 `VITE_BRIDGE_URL`，然后执行 `npm version patch && npm run release`。地址是写死在安装包里的，所以必须重新打包。

**允许从眼镜上开锁**
默认禁止。加载项在配置里打开 `allow_unlock`；独立部署在 `config.json` 里设置 `"allowUnlock": true`。注意：拿到密钥的人就能开你家的锁。

**密钥泄露了**
加载项：在配置里换一个 `access_key`，然后重启。独立部署：改 `config.json` 里的 `keys`；如果用的是自动生成的密钥，删掉 `bridge/.bridge-key` 再重启。最后在手机 App 里重新填一次密钥。

**想先在电脑上看效果**
`cd bridge && npm run mock` 启动带假数据的 Bridge，然后在 `plugin/.env` 里设置 `VITE_BRIDGE_URL=http://localhost:8787`，运行 `npm run dev`，用浏览器打开 http://localhost:5173 。
