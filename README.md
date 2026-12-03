# PLY → 3D Tiles 转换工具

把 3D Gaussian Splatting 的 `.ply` 转成 3D Tiles 的本地小工具。**边转边看**：左边选文件、调参数、看日志，右边 Cesium 里直接预览，转完还能顺手把位置摆好、把矩阵写进 `tileset.json`。

另外带一个**独立查看器**（`/__viewer/`）：自动列出 `models/` 下所有瓦片集，选一个就能看、能摆位置、能一键把矩阵写回文件。给不转模型、只想调位置或验收成果的场景用。

转换内核用 npm 包 [`3dgs-ply-3dtiles-converter`](https://www.npmjs.com/package/3dgs-ply-3dtiles-converter)，预览用 npm 包 `cesium`（1.147，支持 `KHR_gaussian_splatting`）。**两者都通过 `npm install` 装到本地 `node_modules`**，不依赖任何全局安装，也不依赖别的项目目录。

---

## 快速开始

```bash
git clone <本仓库地址> ply2tiles
cd ply2tiles
npm install
npm start
```

然后打开 **http://127.0.0.1:8130/__tool/**。

不想敲命令就用一键脚本（首次会自动 `npm install`，然后启动并尝试打开浏览器）：

- Windows：**双击 `start.bat`**
- Linux / macOS：**`./start.sh`**（或 `bash start.sh`）

### 在 Linux / 服务器上跑

代码和依赖都是**纯 JavaScript，没有原生模块**（没有 `.node` 二进制、没有 node-gyp 编译），所以 Win / macOS / Linux 通用，只要 Node ≥ 18。

```bash
# 换机器时最稳的做法：只拷代码，依赖重新装
git clone <本仓库地址> ply2tiles && cd ply2tiles
npm ci            # 按 package-lock.json 精确还原，比 npm install 更快更一致
./start.sh        # 起服务；无桌面环境时浏览器不会自动打开，手动访问地址
```

几个实际会遇到的点：

| 情况 | 说明 |
| --- | --- |
| 直接把 Windows 的 `node_modules` 拷过去 | 能用（纯 JS 不区分平台），但几万个小文件拷贝很慢，`npm ci` 通常更快更干净 |
| 想换端口 / 换工作区 | `node server.mjs --port 9000 --root /data/3dgs` |
| 无图形界面的服务器 | 服务只绑 `127.0.0.1`，对外访问用 `ssh -L 8130:127.0.0.1:8130 user@host` 转发，别改成 `0.0.0.0`（接口能删文件、写文件，没有鉴权） |
| 中文文件名 PLY | Linux 原生 UTF-8，比 Windows(GBK) 更省事 |
| 想后台常驻 | `nohup ./start.sh > run.log 2>&1 &`，或写成 systemd 服务；转换是子进程，杀掉主进程会一并回收 |

---

## 目录结构

```
ply2tiles/
├── server.mjs          本地服务：静态托管 + 转换 API（零运行时依赖）
├── index.html          转换界面（Cesium 预览 + 放置面板）
├── viewer.html         独立查看器（选瓦片集 / 摆位置 / 写回 tileset.json）
├── package.json        依赖：转换器 + Cesium
├── start.bat           Windows 一键启动（无依赖时自动安装）
├── start.sh            Linux / macOS 一键启动
├── models/             默认的 PLY 目录（可用 --models 改）
└── README.md           本文档
```

生成的瓦片输出在工作区里，默认形如 `models/<名字>_tiles/`，含 `tileset.json` + `tiles/{level}/{x}.glb`。

---

## 启动参数

```
node server.mjs [--port 8130] [--root <工作区>] [--models <PLY目录>] [--open] [--cli <转换器路径>]
```

| 参数 | 默认值 | 说明 |
| --- | --- | --- |
| `--port` | `8130` | 监听端口（只绑 `127.0.0.1`，不对外网开放） |
| `--root` | 当前目录 | **工作区**：静态托管它的全部文件，也是输出目录的允许范围。想直接转老项目里的模型就指过去，例如 `--root D:/webGIS/3dgs` |
| `--models` | 自动猜 | 扫描 PLY 的起点。默认按顺序找 `<root>/models`、`<root>/demo/models`、`<root>/data`，都没有就用 `<root>` |
| `--open` | 关 | 启动后自动打开浏览器 |
| `--cli` | 自动 | 覆盖转换器 CLI 路径（默认从本项目 `node_modules` 解析，也可用环境变量 `PLY2TILES_CLI`） |

`npm start` 等价于 `node server.mjs`；`npm run start:open` 会带 `--open`。

启动时控制台会打印三行关键信息，出问题时先看这里：

```
界面：  http://127.0.0.1:8130/__tool/
工作区：D:\webGIS\ply2tiles
PLY：  D:\webGIS\ply2tiles\models
```

如果看到 `⚠ 未找到转换器，请先运行 npm install`，说明依赖没装好。

---

## 界面

页面顶部左侧标题栏右边有个 **`查看器 ↗`**，新窗口打开独立查看器（见后面的「查看器」一节）。

### 左侧

| 区块 | 内容 |
| --- | --- |
| 源文件 | 下拉列表 + 手动路径输入 + 大小/时间；「刷新列表」重新扫描 |
| 输出目录 | 目标目录，可手改；默认 `<PLY 同目录>/<同名>_tiles` |
| 高级参数 | 折叠面板，7 个可选参数（见下节），**留空就是转换器默认值** |
| 转换 | 「开始转换」/「取消」+ 进度条 + 阶段文字 + 耗时 |
| 日志 | 转换器原始输出，绿=成功、黄=警告、红=错误、灰=提示 |

### 右侧

| 元素 | 作用 |
| --- | --- |
| 地图 | Cesium 预览，鼠标拖拽/滚轮 |
| 放置面板（右上） | 经度 / 纬度 / 高度 / 朝向 / 俯仰 / 翻滚 / 缩放 + 应用、定位、贴地、导出 tileset.json、在查看器中打开 |
| 状态栏（左下） | 当前坐标 + `✓ 与 tileset.json 一致` / `⚠ 与 tileset.json 不同，点「导出」写回文件` |

放置面板标题显示 **`文件已带位置`**（`tileset.json` 里有 `root.transform`，数值由矩阵反解）或 **`文件无位置`**（新转出来的局部坐标，会沿用上一次的摆放位置，方便同一片区域连续对齐）。

---

## 标准流程

1. 选 PLY（`models/` 下自动列出；也可以粘任意本地绝对路径，但**输出必须在工作区内**）。
2. 确认输出目录（默认同名 `_tiles`）。
3. 需要就展开高级参数。
4. 点「开始转换」，看进度和日志。
5. 自动预览，用放置面板调位置/角度/缩放。
6. 点「导出 tileset.json」，矩阵**直接写回磁盘上那个文件**（服务端写入，不用手动拖；保存完会自动重载一次）。**不导出就换台机器打开会回到原位**。

---

## 高级参数

对应 CLI 同名参数，留空 = 不传 = 用默认值。

| 参数 | CLI | 默认 | 作用 |
| --- | --- | --- | --- |
| 内存预算 | `--memory-budget` | `4` GB | 按此规划缓冲区、worker 数、并发度。**不是内存上限**，是规划依据 |
| SH 阶 | `--sh` | `3`（输入低就保留低） | 球谐阶数。越高视角相关反光越真实，文件越大。**只能降不能升** |
| 透明过滤 | `--opacity-filter` | `0.05` | 丢掉不透明度低于此值的 splat；`0` 关闭 |
| 最大深度 | `--max-depth` | 自动 | LOD 树最大层数，不填由输入规模和叶子上限推算 |
| 叶子上限 | `--max-leaf-limit` | `50000` | 最深一层单瓦片的 splat 预算，直接决定最细瓦片大小 |
| LOD 曲线 | `--lod-multiplier` | `high` | 父子层几何误差步长。越大远处越早请求细瓦片（清晰但耗流量） |
| 层采样率 | `--sampling-rate-per-level` | `0.5` | 相邻 LOD 层保留比例，`0.5` = 每往上一层减半 |

### 按目标调参

| 目标 | 怎么调 | 代价 |
| --- | --- | --- |
| 文件太大 | SH 阶 → `0`；层采样率 → `0.3`；叶子上限 → `20000` | 颜色细节、近景锐度下降 |
| 远处糊成一团 | LOD 曲线 → `xhigh` 或 `max`；层采样率 → `0.7` | 瓦片量和体积变大 |
| 近景不够细 | 叶子上限 → `100000`；最大深度留空 | 单瓦片变大，首屏变慢 |
| 转换爆内存 | 内存预算 → `8` 或 `12`（不超过机器内存一半） | 占用更多内存换稳定 |
| 有拉丝/长条伪影 | 透明过滤 → `0.1` ~ `0.15` | 会连带删掉正常半透明边缘 |

几个要点：

- **SH 阶只降不升**。输入是 0 阶（如 `nakajima.ply`），选 `3` 也不会生成系数，输出还是 0 阶。
- **透明过滤全局生效**，设太高（`> 0.2`）会让树叶、栅栏、水花消失。
- **深度和叶子上限是一对**，通常只动叶子上限。
- **不要手改文件里的 `geometricError`**：Cesium 会按 `transform` 的最大缩放自动放大 GE，手改会二次放大导致远处不细化。

需要更多参数（`--color-space`、`--coverage-boost-scale`、`--obb/--aabb`、`--geometric-error-scale` 等）时，直接走 CLI，或在 `server.mjs` 的 `buildArgs()` 里加一行再补输入框。

---

## 放置与导出

| 参数 | 含义 | 单位 |
| --- | --- | --- |
| 经度 / 纬度 | WGS84 | 度 |
| 高度 | **大地高（椭球高）**，不是海拔 | 米 |
| 朝向 | 绕当地上方向（Z），`0` = 正北，顺时针增加 | 度 |
| 俯仰 | 绕局部东向（X），正 = 前端抬起 | 度，建议 ±90 |
| 翻滚 | 绕局部北向（Y），正 = 右侧下压（右倾） | 度，建议 ±180 |
| 缩放 | 均匀缩放 | `> 0` |

矩阵：

```
ENU(经度, 纬度, 高度) × Rz(朝向) · Rx(俯仰) · Ry(翻滚) × 均匀缩放(缩放)
```

三个旋转**从右往左作用**；只填朝向时退化成 `ENU × 绕Z × 缩放`，与旧数据完全兼容。

> **「贴地」按钮**用的是椭球面（预览页的 `terrainProvider` 是 `EllipsoidTerrainProvider`，不加载在线地形），所以采样结果基本是 0，效果等于高度清零。要真实地形，把 `index.html` 里 `new Cesium.Viewer(...)` 的 `terrainProvider` 换成 `Cesium.createWorldTerrainAsync()`，代价是预览依赖 Cesium ion 网络请求。

导出的 `tileset.json` 对任何 Cesium 3D Tiles 加载方式都有效，不绑这个界面。

---

## 查看器（/__viewer/）

不转模型、只想看瓦片或调位置时用这个，从 3dgs 项目里的 `nakajima-3dtiles.html` 移植过来。

打开方式：

- 转换界面左上角点 **`查看器 ↗`**
- 转换完成后点放置面板里的 **`在查看器中打开 ↗`**（会自动带上刚转好的那个瓦片集）
- 直接访问 `http://127.0.0.1:8130/__viewer/`

地址栏的 `?tileset=` 参数指定看哪个瓦片集，值就是工作区里的 URL 路径：

```
http://127.0.0.1:8130/__viewer/?tileset=/models/nakajima_tiles/tileset.json
```

不带参数时按 `/api/tilesets` 的顺序选第一个。

### 面板

| 元素 | 说明 |
| --- | --- |
| 瓦片集下拉 | 递归扫 `--models` 目录（深度 3）下所有 `tileset.json`，标注 `已带位置` / `无位置` 和文件大小；`↻` 重新扫描 |
| 七个参数 | 和转换界面完全一致（经纬度 / 高度 / 朝向 / 俯仰 / 翻滚 / 缩放），改完立即生效 |
| 点选放置 | 在地球上点一下，把模型摆到那个位置 |
| 贴地 | 同上，椭球地形下等于高度清零 |
| 定位 / 隐藏 / 重载 | 飞到模型、切换显隐、重新拉取瓦片 |
| 重置为文件位置 | 丢掉临时调整，回到 `tileset.json` 里的值 |
| 保存位置到 tileset.json | **直接写回磁盘**，不需要手动覆盖文件 |

### 和旧版的三个差别

1. **瓦片集不写死**。旧版 `TILESET_URL` 是常量，换模型要改代码；现在从接口拿列表，`?tileset=` 也能指定。
2. **保存走服务端**。`POST /api/save-tileset` 直接写回原文件，先用临时文件再 rename，避免写一半；第一次覆盖前如果原文件还没有 `transform`，会自动留一份 `tileset.original.json`。浏览器不支持时退回「另存为 / 下载」。
3. **保存后自动重载**。旧版保存后把 `modelMatrix` 置为单位矩阵，但页面上那个 tileset 对象内部还挂着**旧文件**的 `root.transform`，二次导出时画面会弹回旧位置。现在保存完重新 `loadTileset()`，画面和文件严格一致。

> 文件里没有 `root.transform` 时，初始位置取**当前相机中心**（高度 0），面板会提示「点保存写入」。调整过的值按瓦片集分别存在 `localStorage`（`ply2tiles-viewer:<url>`），没保存也不会因为刷新丢掉。

---

## 常见问题

**端口被占用**

```bash
netstat -ano | findstr 8130
taskkill /PID <PID> /F
```

或换端口 `node server.mjs --port 8140`。

**提示「输出目录必须位于工作区内」**
输出目录要在 `--root` 指向的目录里面，否则浏览器访问不到瓦片。要么把输出放到工作区，要么把 `--root` 指到包含它的上级目录。

**提示「输出目录已存在且不是瓦片目录」**
防误删保护。转换器会**先清空输出目录再重建**，所以拒绝指向有内容的普通目录。换个 `<名字>_tiles`。

**转换会覆盖我之前摆好的位置吗**
会。输出目录已有 `tileset.json` 时，点转换会弹确认，明确提示会清空重建。

**日志说「临时目录未清理」**
转换器成功后服务端会自动删 `<输出目录>/.tmp-ply-partitions`（几十到几百 MB）。Windows 上偶发句柄没释放删不掉，手动删即可，不影响瓦片。

**刷新页面后转换中断**
浏览器断开时服务端会杀掉子进程，避免留孤儿。转换期间别刷新。

**模型空白 / 像乱麻**
1. 控制台有 `KHR_gaussian_splatting` 警告 → Cesium 版本不对，本项目锁的是 1.147，别随便升级。
2. 状态栏「预览加载失败」→ 看是否 404，检查输出目录是否在工作区内。
3. 缩放是否为 0/负。
4. 经纬度是不是填到别处了，点「定位」看看相机飞哪。

**模型侧躺 / 倒扣**
先用俯仰 ±90、翻滚 ±90 组合摆正；怎么转都镜像错乱才是 `--input-convention` 猜错，需要走 CLI 加 `--input-convention khr_native` 重转。

**升级依赖**
`package.json` 里两个依赖是**精确版本锁定**（转换器 `0.6.5`、Cesium `1.147.0`）。升级前先在测试模型上验证，尤其 Cesium —— 换版本可能改变 `Matrix4` 构造行为或高斯泼溅扩展支持。

---

## 接口

| 接口 | 说明 |
| --- | --- |
| `GET /api/ping` | 健康检查：工作区、PLY 目录、解析到的转换器与 Cesium 路径、是否忙碌 |
| `GET /api/plys` | 递归扫 PLY（深度 3，跳过 `node_modules`、`.` 开头目录、`*_tiles`） |
| `GET /api/inspect?path=` | 目录是否存在、是否瓦片目录、是否已带 transform、体积 |
| `POST /api/convert` | `{ input, output, options }`，返回 NDJSON 流（`start`/`log`/`done`/`error`/`cancelled`） |
| `POST /api/cancel` | 杀掉当前转换子进程 |
| `GET /api/tilesets` | 递归列出 `--models` 下的 `tileset.json`：`url` / 目录名 / 是否已带 transform / 大小 |
| `POST /api/save-tileset` | `{ path, tileset }`，把 16 个数的 `root.transform` 写回该文件（先临时文件再 rename） |
| `GET /__tool/` | 转换界面 |
| `GET /__viewer/` | 独立查看器 |
| `GET /cesium/*` | `node_modules/cesium/Build/Cesium` |
| 其他路径 | 静态托管 `--root` |

同一时刻只允许一个转换任务（再点返回 409）；输入必须是存在的 `.ply`；输出必须在工作区内。

`/api/save-tileset` 的三条校验：`path` 必须以 `tileset.json` 结尾、必须落在工作区内（`/models/x` 这种前导斜杠按「相对工作区」解释，不会跑到 `D:\models\`）、`root.transform` 必须正好 16 个数。

---

## 实现上的五个坑（改代码前必看）

1. **Cesium 1.147 里 `new Cesium.Matrix4(...16 个数)` 已失效**，会静默返回单位矩阵。反解 `root.transform` 必须用 `Cesium.Matrix4.fromArray(arr, 0, new Cesium.Matrix4())`。
2. **不要手动缩放 `geometricError`**。Cesium 的 `updateGeometricErrorScale` 会按 `computedTransform` 最大缩放自动乘，手工再乘一次会让远处不细化。
3. **反解 `root.transform` 必须先转回局部 ENU 帧**。`transform` 是 ECEF，直接解欧拉角会得到无意义结果。正确做法：`local = transpose(ENU旋转) · (3×3 / 缩放)`，再按列主序解 `pitch = asin(local[5])`、`roll = atan2(-local[2], local[8])`、`heading = atan2(-local[3], local[4])`。
4. **`Matrix3.fromHeadingPitchRoll` 的 heading 与 `fromRotationZ` 反号**。用它构造会让已有的 146° 变成 -146°，所以这里手工组合 `Rz·Rx·Ry`。
5. **`tileset.json` 绝对不能走浏览器缓存**。保存位置后会立刻重新 `fromUrl()` 加载，如果服务端给 `.json` 发了 `max-age`，Cesium 拿到的是旧文件，画面会停在旧位置（而且面板显示「✓ 一致」，很难察觉）。`serveFrom` 里对 `tileset.json` 统一发 `Cache-Control: no-store`。
