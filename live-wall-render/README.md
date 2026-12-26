# 多路直播观看空间 · Render 版

零依赖 Node 服务（无构建步骤）：静态单页 + `/api/resolve` 解析接口。
支持抖音（含分享文案短链）、虎牙、B站、斗鱼、快手、m3u8/flv 直链；纯数字房间号默认抖音。
最多 12 路、自由拖动缩放、黑/白主题、干净画面、关闭全部、多路同时出声（音画分离混音）、断流自动重连、后台听/画中画。墙面与最近观看存在浏览器 localStorage。

## 部署到 Render

### 方法一：Blueprint（推荐）
1. 把本目录推到一个 GitHub 仓库（目录里已有 `render.yaml`）。
2. 打开 [Render Dashboard](https://dashboard.render.com) → New → Blueprint → 选该仓库。
3. Render 读取 `render.yaml` 自动创建 Web Service，点 Apply，等构建完成。
4. 打开分配的 `https://live-wall-xxxx.onrender.com` 即可使用；iPad/手机浏览器打开同一网址，添加到主屏幕更方便。

### 方法二：手动建 Web Service
1. Render Dashboard → New → Web Service → 连接仓库。
2. Runtime 选 Node，Build Command 填 `npm install`，Start Command 填 `npm start`。
3. Instance Type 选 Free，创建后等部署完成打开网址。

服务监听 `process.env.PORT`，无需设置任何环境变量和账号凭证；解析走各平台游客公开接口。

## 本地运行

```bash
npm start          # 默认 http://localhost:3000
PORT=8080 npm start
```

## 注意事项

- **免费层休眠**：Render 免费 Web Service 闲置约 15 分钟后休眠，首次打开要等约 30–60 秒冷启动；看直播前提前打开页面唤醒即可。付费层不休眠。
- **海外 IP 限流**：Render 机房在海外，抖音/快手等平台可能对海外 IP 限流或返回 403（解析已内置 cookie 链与多通道重试，但不能保证）。若某平台长期解析失败，可把服务部署到离中国更近的区域（如新加坡）或换回 Muse 空间版使用。
- **声音**：多路混音靠音画分离实现，声音与画面可能差 1–2 秒；少数平台原生 HLS 与后台听在 iOS 上音量由手机音量键控制，静音正常。
- **数据**：墙面排版、最近观看只存在当前浏览器，换设备不互通；网址谁拿到谁能打开，不要发到公开场合。
- 播放为游客身份，不增加亲密度。弹幕与实时字幕未包含（与空间版一致）。
