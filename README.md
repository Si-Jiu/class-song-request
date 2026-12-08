# 班级点歌台（Class Song Request）

面向班级多媒体一体机与校园内网的点歌系统：同学提交歌曲/视频链接，班委（IT Helper）在审核后台确认后，后端自动调用 `yt-dlp` + `ffmpeg` 下载并转码到班级曲库。

- **前端**：MDUI v2（Material Design 3 / Material You，动态取色 + 浅/深色自适应）
- **后端**：Python FastAPI + SQLite（WAL）+ `yt-dlp` + `ffmpeg` + SSE 实时进度推送
- **部署**：Docker Compose 一键启动

---

## 快速启动

1. **配置环境变量（推荐修改管理员密码）**

   ```bash
   cp .env.example .env
   # 编辑 .env，将 ADMIN_PASSWORD 修改为你的管理密码
   ```

2. **构建并启动服务**

   ```bash
   docker compose up -d --build
   ```

3. **访问系统**
   - 同学点歌页 / 管理员审核后台：`http://<服务器IP>:8080`
   - 教室纯播放器页面（独立端口）：`http://<服务器IP>:8081`
   - 点击右上角「管理后台」或左侧/底部导航「审核管理」即可使用管理员密码登录（默认密码为 `admin123`）。

---

## 目录说明

- `./downloads/`：审核通过并自动下载完成后的歌曲文件目录（可直接从宿主机拷走或用班级播放器播放，也可在网页「已下载」页面直接试听或下载）。
- `./data/`：SQLite 数据库与自动生成的签名密钥。
- `./cookies/`：可选。若需下载 Bilibili 高画质、YouTube 会员/防风控视频，可将浏览器导出的 Netscape 格式 Cookie 保存为 `./cookies/cookies.txt`。

---

## 常见问题

### 1. 如何更新 `yt-dlp` 到最新版本？
```bash
docker compose build --no-cache backend
docker compose up -d
```

### 2. 常见环境变量
| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `APP_PORT` | `8080` | Web 主站访问端口（点歌台与审核后台） |
| `PLAYER_PORT` | `8081` | 纯播放器独立访问端口 |
| `ADMIN_PASSWORD` | `admin123` | 管理员登录密码 |
| `MAX_CONCURRENT_DOWNLOADS` | `2` | 最大并发下载数 |
| `MAX_FILESIZE_MB` | `150` | 单文件最大体积限制（MB） |
| `RATE_LIMIT_PER_10MIN` | `15` | 单 IP 每 10 分钟提交次数上限 |

### 3. 运行后端测试
```bash
docker compose exec backend pytest -v
```
