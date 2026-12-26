# 多路直播观看空间 · Render 版

零依赖 Node 服务（无构建步骤）：静态单页 + `/api/resolve` 解析接口 + `/api/proxy` 音频同源代理。
支持抖音（含分享文案短链）、虎牙、B站、斗鱼、快手、m3u8/flv 直链；纯数字房间号默认抖音。
最多 12 路、自由/网格/主画面/等分布局、自由拖动缩放、黑/白主题、干净画面、关闭全部、多路同时出声（音画分离混音）、断流自动重连、后台听/画中画。墙面与最近观看存在浏览器 localStorage。

## v2 修复（2026-12-26）

针对真机反馈「多路声音轮流播放、声音按钮不受控制、UI 与空间版不一致」：

- **轮播根源修复**：旧版音频通道一失败就把该路画面取消静音直出声，多路有声 video 在 iOS 轮流暂停，形成轮播。v2 铁律：多路混音下所有画面永远静音，单路音频失败只退避重试该通道，绝不毒化全墙。
- **音频同源代理**：音频通道改走服务端 `/api/proxy`（仅限各平台直播 CDN 域名），解决跨域导致 GainNode 静音/播放失败；HLS 分片地址自动重写递归代理。虎牙 HLS 签名单次有效、约 5 分钟过期，代理对虎牙 playlist 逐次重签，前端每 3.5 分钟主动续签换流地址。
- **调音即时可控**：旧版拖滑杆时会重建调音面板把滑杆本身销毁；v2 拖动只同步数值与 gain（平方曲线，50%→0.25），静音按钮即时切换，GainNode 与 element.volume 不再双重衰减。
- **UI 对齐空间版**：深藏青近黑底+粉色强调、顶部圆形描边按钮+中间圆形头像点按添加、大圆角卡片选中粉色描边、左上粉色 LIVE 药丸+人气、右上圆形半透明按钮组、底部渐变主播头像/名字/标题、墙下主播胶囊 chips 选中粉色填充、黑/白主题、只留功能短标签。全部图标改为内联 SVG 线条图标，不再用 emoji。
- **布局补齐**：自由 / 网格 / 主画面 / 等分四种布局切换；每卡「只听这路」「完整/铺满」与清晰度并列。

## 重新部署（已部署过 v1 的）

1. 把新版文件覆盖到 GitHub 仓库的 `live-wall-render` 文件夹内（`server.js`、`public/index.html`、`README.md`，其余不变），提交。
2. Render 服务页点 **Manual Deploy → Deploy latest commit**（或在 Settings 开 Auto-Deploy，之后推 GitHub 自动部署）。
3. 部署完成后打开网址强刷一次（手机 Safari 下拉刷新；iPad 同样）。

## 首次部署到 Render

### 方法一：Blueprint（推荐）
1. 把本目录推到一个 GitHub 仓库（目录里已有 `render.yaml`）。
2. 打开 [Render Dashboard](https://dashboard.render.com) → New → Blueprint → 选该仓库。
3. Render 读取 `render.yaml` 自动创建 Web Service，点 Apply，等构建完成。
4. 打开分配的 `https://live-wall-xxxx.onrender.com` 即可使用；iPad/手机浏览器打开同一网址，添加到主屏幕更方便。

### 方法二：手动建 Web Service
1. Render Dashboard → New → Web Service → 连接仓库。若文件在仓库子文件夹里，Settings → Root Directory 填该文件夹名。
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
- **声音**：多路混音靠音画分离实现，声音与画面可能差 1–2 秒；音频最低档流经服务端代理转发（虎牙流畅档约 0.3Mbps/路、抖音流畅档约 2Mbps/路），路数多时注意 Render 免费层带宽。后台听在 iOS 上音量由手机音量键控制，静音正常。
- **数据**：墙面排版、最近观看只存在当前浏览器，换设备不互通；网址谁拿到谁能打开，不要发到公开场合。
- 播放为游客身份，不增加亲密度。弹幕与实时字幕未包含（与空间版一致）。
