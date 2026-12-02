# languageTV（waiyu-dialogue-studio 代码库）

外语对话视频工作台。独立代码库，用无限画布 + 节点工作流，人机协同生成英/日/韩对话教学视频：
**场景描述 → 创意推演 → 对话脚本（含观众分支）→ 分镜 → 配音 → Canvas/WebGL 渲染 → MP4 / WebM 导出**。

完整方案与范围见 [docs/PLAN.md](docs/PLAN.md)。

## 两种开始方式 + 一键全能生成

打开工作台后，左侧「项目」面板有两个入口：

| 入口 | 用途 |
|---|---|
| **＋ 新建项目** | 填语种 / 水平 / 标题 / 对话场景，创建后直接可跑 |
| **⬚ 新建画布** | 建立一张空白工作区，场景留空由你自己补 |

新建后的项目**不会自动开跑**，六个节点都停在「待生成」。确认场景后点顶部 **⚡ 全能生成**，它从第一个未完成的节点开始，顺序跑完
概念 → 脚本 → 分镜 → 配音，每一步自动采用默认方案，跑完直接打开播放器。按钮会实时显示进度（如 `⚡ 生成中 3/4 · 分镜`）。
想逐步打磨就逐个节点点「开始推理」；全部完成后按钮变成「⚡ 重新全能生成」。

空白画布直接点全能生成会被拦住并提示先写场景——这是预期行为。

## 快速开始

```bash
npm install
cp .env.example .env       # 填 LLM_BASE_URL / LLM_API_KEY / LLM_MODEL
npm run dev                # API http://127.0.0.1:4577 ，Web http://127.0.0.1:5277
```

LLM 可用 OpenAI 兼容端点；`.env.example` 里有智谱/混元免费档示例，也可在界面「设置 → 模型线路」里填写（界面配置优先，Key 加密落盘）。

### 多线路与优先级

设置里可以添加多条模型线路，每条独立配置 Base URL / 模型 / API Key / 超时 / JSON 模式 / 启用状态。列表从上到下即优先级，用 ↑↓ 调整；某条线路失败、超时或返回非法 JSON 时，生成节点会自动切到下一条，并在节点推理流里标注切换过程。每条线路都能单独「测试此线路」。旧版单线路 `settings.json` 会自动迁移为第一条线路。

### 资源池（按额度与到期调度）

一个资源包 = 一条线路。每条可以填 **总额度 tokens / 已用 tokens / 到期日 / 资源类型**，设置里「资源池」标签页会给每张卡标出实际顺位（`#1` 就是最先被调用的那条）：

- **到期优先（默认）**：快到期的额度先烧 —— 这也是智谱控制台的扣减口径（同账号多个包按到期先后扣）。同一天到期时先用能力强的模型（`flashx` > `flash`），不限额的免费档/按量计费永远排在最后当兜底。
- **按我的顺序**：完全按 ↑↓ 排出的优先级走，适合「先保质量、再谈浪费」。
- 额度用尽、过期、停用、以及「推荐类但没放开」的包会在调用前就被剔除，不会白跑一轮注定失败的请求；卡片上会写明原因。
- 每次成功调用按上游返回的 `usage.total_tokens` 自动累加「已用」；上游没给 usage 时按中英日韩字数估算（`domain/pool.ts` 的 `estimateTokens`）。剩余量和控制台对不上时直接改「已用 tokens」即可。
- 「推荐」类资源包默认不参与对话（本系统没有推荐/召回调用点）；控制台确认它能抵扣对话时，勾一下「确认可抵扣对话」就纳入调度。
- 一次性录入脚本：`npx tsx scripts/seed-pool.ts --dry` 先看结果，去掉 `--dry` 落盘；调度规则的断言在 `scripts/check-pool.ts`。

## 语音 TTS 接入配置

配音支持两套引擎，在「设置 → 配音引擎」里一键切换，**同一个项目可以随时换**：

| 引擎 | 音色 | 时间轴 | 成本 |
|---|---|---|---|
| Edge TTS（默认） | 英语 8 / 日语 2 / 韩语 4 | 词级（`WordBoundary`，真时间戳） | 免费，需本机 Python |
| 豆包 TTS 2.0（`seed-tts-2.0`） | 内置 12 个多语种音色，**另可填任意官方音色 ID** | 英语词级；日韩句级精确 + 句内估算 | Agent Plan 额度，约 0.03 元/16 句 |

### Edge TTS（本机 Python）

配音走本机 Python 子进程调用 **edge-tts**（微软在线语音服务，需联网）。三种配置方式，任选其一：

1. **借用主项目环境（最快，已验证）**：打开界面「设置 → 配音」，点「借用主项目环境」按钮，再点「检测配音环境」，看到 `edge-tts 7.3.1 可用` 即可，最后点「保存配音配置」。路径是
   `/Users/zhua/WorkBuddy/2026-11-04-12-41-53/waiyu-baodian/.voice-venv/bin/python`
2. **本仓库自建环境**：执行 `npm run voice:setup`（创建 `.voice-venv` 并安装 edge-tts），设置里 Python 路径留空即可自动探测到它。
3. **指向任意已装 edge-tts 的 Python**：在设置里手填路径，或写进 `.env` 的 `EDGE_TTS_PYTHON=...`。

### 豆包语音合成 2.0（可选）

豆包语音**用独立的语音 Key**，不和分镜关键帧那把图像 Key 共用（设置 →「配音引擎」→「语音专用 Key」）。只有临时没 Key 时，才在下面勾「临时复用分镜关键帧那把 Key」应急：

- 端点：Agent Plan 用 `https://openspeech.bytedance.com/api/v3/plan/tts/unidirectional`，按量计费用 `.../api/v3/tts/unidirectional`
- 请求头：`X-Api-Key`（语音那把 Key）、`X-Api-Resource-Id: seed-tts-2.0`
- 若提示 `Forbidden.AgentPlanDeductNotEnabled`：去方舟控制台 →「订阅管理 / 抵扣设置」把语音模型的抵扣开关打开，这不是 Key 的问题
- 换成豆包后，角色原来存的 Edge 音色会**自动换成同性别、同语言的豆包音色**；探活失败会整批退回 Edge，并给出原因，不会让流程中断

> Key 分三处、各管一摊：**模型线路**（文本 → 概念/对话/分镜脚本）、**分镜关键帧**（Seedream 出图）、**配音引擎**（豆包 TTS）。互不借用，换哪把都不影响其它环节。

配置完成后**重新运行「配音」节点**就会生成真实音频。

**音色库**：设置 →「音色库与默认音色」按语种列出全部音色，豆包音色带「豆包」徽标。点「试听」会按该音色所属引擎**真合成一句**（会消耗额度），并显示耗时与拿到的词级时间戳条数。配音节点对单个角色也能单独指定（下拉里按引擎分组），「套用角色推荐音色」可一键回填。未配置时自动降级为浏览器 SpeechSynthesis，能走完流程但导出的视频是静音。

**自定义音色（豆包音色表有几百个，不可能全内置）**：设置页音色库下方有一个输入框，粘贴控制台里的音色 ID（以 `_bigtts` 结尾）点「试听这个 ID」即可试；满意后到配音节点把该角色选成「自定义豆包音色 ID…」并填同一个值，重配时会被原样保留，不会被自动换成内置音色。ID 写错时后端会明确告诉你原因（不是 `seed-tts-2.0` 的音色 / 音色未开通 / 没有返回音频）。

**多角色不会撞音**：角色没有推荐音色时，按角色性别挑一个**还没被其他角色占用**的同引擎音色；三四个角色对话不会全用同一个声音。设置里的「默认音色」只在项目只有一个角色时生效。

**动物角色**：edge-tts 没有猫狗专有的音色，预置的橘猫/白猫/柴犬/金毛使用童声或明亮女声，并叠加 +14～+28Hz 音高与稍快语速来拟人；可在 `server/src/resources/characters.ts` 调整。

验证命令：

```bash
curl http://127.0.0.1:4577/api/tts/probe
# {"ok":true,"python":"...","message":"edge-tts 7.3.1 可用","engine":"edge","doubao":{...}}
curl -X POST http://127.0.0.1:4577/api/tts/test -H 'content-type: application/json' -d '{"language":"ja"}'
# {"ok":true,"url":"/api/tts/sample/ja/ja-JP-NanamiNeural.mp3","durationMs":6144,"provider":"edge","words":11,...}
```

## 台词与字幕如何跟音频对上

过去的做法是拿「边界时长求和」当整句时长，但那只覆盖发声部分，**漏掉句首句尾静音，每句短 100~250ms**，逐句累积后字幕就会越来越偏；而且长句从头到尾只显示一整句，看不出念到哪。

现在整条链路是这样保证的：

1. **真实时长**：`server/src/lib/mp3.ts` 直接解析 MP3 帧头算毫秒，`VoiceLine.durationMs` 一律是音频真实长度；播放器、SRT、导出三处共用。
2. **词级时间轴**：Edge 用 `WordBoundary`（英/日/韩都能拿到真时间戳）；豆包统一开 `enable_subtitle`，但原生轴要过质量闸门才采纳——判据是「轴有没有盖住说话区间」：首尾静音各 ≤800ms、句中断档 ≤min(900ms, 40% 时长)。实测英文轴是准的（句尾常有 250~400ms 静音，所以**不能**用覆盖率卡，否则 "Thank you so much!" 会被误杀），日韩则是按音节切碎且常丢尾部时间戳，不合格的句子改用按字均分；无论走哪条，**句级起点都来自音频真实时长**，误差不会累积。
3. **标点回填**：词级数据不含标点，渲染时按 `turn.text` 把每个词到下一个词之间的字符（含标点、空格）补回去。
4. **逐词点亮**：字幕条里已念的词白色、当前词带青色下划线、未念的半透明；`elapsedMs` 直接取自 `audio.currentTime`，声音到哪字亮到哪字。
5. **关键帧也有字幕**：用 AI 图当背景时，前景层不画 Canvas 角色，但字幕层照常合成（以前这里会把字幕一起擦掉）。
6. **剪辑器只改画面停留，不改声音**：某句的时长倍率只决定画面停多久（最短不短于音频长度）。音频全程原速播放——`AudioBufferSourceNode` 一变速率就变调，而浏览器 `<audio>` 默认保音高，所以「变速」会造成「预览正常、成片变调」。
7. **字幕文件**：故事板/播放器里的「字幕 SRT / VTT」按钮导出双语句幕，时间码与画面严格一致。

自测（不需要浏览器）：

```bash
npx tsx scripts/verify-subtitle.ts <projectId>
# ✓ 逐词点亮 / 标点回填 / 长句两行 / 英文空格 / 词轴闸门 全通过
npx tsx scripts/diag-mp3-duration.ts .data/projects/<id>/audio
npx tsx scripts/check-word-axis.ts        # 三语各来一句，看原生词轴该不该采纳
npx tsx scripts/probe-rejected.ts <id>    # 把被判成估算的句子重新合成，确认没误杀
npx tsx scripts/check-export.ts <成片> <projectId>   # 成片音频体检：每句的速率/音高/起点偏差
```

`check-export.ts` 是排查「导出后声音变了」的专用工具：它把成片音轨和项目里的原始配音逐句对齐，在同一句的开头与结尾各找一次最佳偏移，两点之差除以时间就是速率误差（精度 0.01%），再换算成半音；同时报告这句在成片里的起点与时间轴的偏差。判据是 **音高偏移 <0.15 半音、起点偏差 <120ms**，超了就以非零退出码失败，可以直接挂到导出流程后面做闸门。

## 分镜关键帧 · 火山方舟 Seedream（可选）

分镜节点的镜头表写完后，可以让图像模型给每一镜出一张真实画面；没配 Key 时继续用 Canvas 2D 造型，功能不受影响。

方舟有两条互不相通的通道，**Key、Base URL、模型名三者必须成套**：

| 接入方式 | Base URL | 模型名写法 | Key | 计费 |
|---|---|---|---|---|
| **Agent Plan 包月**（9.9 元 Small = 20000 AFP） | `https://ark.cn-beijing.volces.com/api/plan/v3` | 点号短名 `doubao-seedream-5.0-flash` | 套餐**专属** Key | 60 AFP/张 ≈ 0.03 元 |
| 按量计费 | `https://ark.cn-beijing.volces.com/api/v3` | 带版本号 `doubao-seedream-5-0-flash-260915` | 普通 API Key | 0.12 元/张 |

配置步骤（包月）：

1. 方舟控制台 → [Agent Plan 页面](https://ark.volcengine.com/region:cn-beijing/openManagement?LLM=%7B%7D&OpenModelVisible=false&advancedActiveKey=agentPlan) → 「获取专属 API Key」。**不是**「API Key 管理」里那把，两者不能混用。
2. 界面「设置 → 分镜关键帧」点 **Agent Plan 包月（AFP）**，模型选 `Seedream 5.0 flash（Agent Plan · 60 AFP/张）`，粘 Key，点「测试出图」。
3. 通了就重新跑「分镜」节点，或对单镜点「重画这一镜」。

成本（9.9 元 Small = 20000 AFP，1 AFP ≈ 0.0005 元）：`5.0 flash` 60 AFP/张 ≈ 330 张，一个 14 镜项目约 900 AFP，能跑 20 来个项目；`5.5` 输出 65 AFP + 参考图 25 AFP/张，约 15 个项目。额度用完不会转扣钱，直接停到下个周期。

出图前会打印预估（如 `14 镜，预计 900 AFP ≈ 0.45 元，占 9.9 套餐 4.5%`），`每项目最多出图` 兜上限；单张失败只影响那一镜，自动退回 Canvas。角色一致性靠「先生成角色设定图」再逐镜当参考图。

出错时先跑探测脚本，它会逐个模型试一张图并打印可用清单：

```bash
npx tsx scripts/probe-ark-models.ts          # 按当前端点自动选候选模型
npx tsx scripts/probe-ark-models.ts doubao-seedream-5.0-flash
```

验证链路（不花钱，用本地 mock 方舟）：

```bash
npx tsx scripts/mock-ark.ts &          # 本地合成 1280x720 PNG
npx tsx scripts/verify-keyframes.ts    # 建项目 → 分镜 → 校验 16/16 张关键帧 + 单镜重画
```

## 用法

1. 左侧「新建对话项目」：填标题、场景描述，选语种（en/ja/ko）和等级。
2. 画布上按顺序跑节点，每个生成节点会有推理文字流和决策卡片：采用 / 带反馈重跑 / 手工编辑 JSON。修改上游会把下游重置。界面风格参考 LibTV 工作区（深色底 + 青蓝强调），顶部可在「无限画布 / 故事板 / 剪辑器」间切换。
3. 左侧导航五个面板：项目、节点列表、资产库、添加节点、剪辑器。**资产库 → 角色模型**预置 11 个形象（7 类人物 + 橘猫/白猫/柴犬/金毛），点 `→1/→2/→3` 套用到项目角色，画面与推荐音色同步生效；「音色库」标签可逐条试听。
4. 配音节点可换音色、试听；通过后点「打开时间轴播放器」。播放器在分支台词处暂停让观众选路；右上角「导出 ▾」是一个下拉，三项：**实时预览**（从头按成片节奏播放当前路线，含转场与颗粒，不录制）、**导出 MP4**（H.264 + AAC）、**导出 WebM**（VP9 + Opus）。

演示深链：`?view=storyboard`、`?view=editor`、`?panel=assets|add|nodes|editor`、`?player=1`、`?settings=1`。

二期迭代清单（观看端答题、1080p、角色自定义、云端化等）见 [docs/PLAN.md 第 7 节](docs/PLAN.md)。

## 镜头之间的过渡

分镜模型有个稳定的毛病：整片 10~15 个镜头全返回 `cut` + `static`，导出的片子就是一顿一顿的硬切幻灯片。现在三层一起解决：

1. **提示词**里写死规则（换背景用叠化、同场景轮换 cut/wipe、静机位不超过 1/4、按说话人方位摇镜）。
2. **服务端落库前**再按 `server/src/domain/rhythm.ts` 的规则补一遍：某个取值占到 60% 以上就判定为「整片单调」并重排。分镜稿、编辑器、导出看到的数据因此是一致的。
3. **播放器兜底**：老项目的数据已经写死了，`applyRhythm` 会在播放/导出时补节奏，侧栏可以关掉（「自动运镜与转场」）。

渲染侧配套改了三处：

| 项 | 以前 | 现在 |
|---|---|---|
| 混合方向 | `mix(当前, 上一镜, mask)`，转场先反向再跳回 | `mix(上一镜, 当前, mask)`，进度 0 = 上一镜、1 = 当前镜 |
| 缓动 | 线性，两端速度突变 | `smoothstep` 缓入缓出；转场时长按种类分档（叠化 560 / 擦除 500 / 圆形 620ms） |
| 上一镜取景 | 固定按 `static` 混合，叠化到一半会跳一下 | 用上一镜**播完那一刻**的镜头参数，两镜取景连续 |
| 入镜 | 硬切后画面立刻定住 | 每个镜头从 1.012 收回 1.0（420ms）；开场另有 300ms 黑场淡入 |

另外修了一个会让画面「叠成一个人」的数据问题：分镜常把两个角色都写成 `x: 0.5`，服务端与渲染层都会按左右分开（0.33 / 0.67）。

```bash
npx tsx scripts/check-rhythm.ts <projectId>   # 24 条断言：节奏补齐、开关、缓动、音画起点
npx tsx scripts/check-shader.ts              # 18 条：uniform 是否都被赋值、混合方向、纹理单元顺序
```

## 导出 MP4

MP4 有两条路，播放器会自动选：

| 情况 | 走哪条 | 特点 |
|---|---|---|
| 浏览器 `MediaRecorder` 支持 `video/mp4;codecs=avc1`（Chrome 130+ / Safari） | 直接录 MP4 | 最快，无二次编码 |
| 不支持 | 先录 WebM，再 `POST /api/export/mp4` 交给本机 ffmpeg 转 | 多花几秒，但一定有 MP4 |

转码参数是 `libx264 -crf 20 -pix_fmt yuv420p -c:a aac -movflags +faststart`：yuv420p 保证 iOS / 微信 / 剪辑软件都认，faststart 让文件能边下边播。实测 3 秒 1280×720 样片 → `h264 / aac / 30fps / 3.007s`，`moov` 在 `mdat` 之前。

### 成片的声音和预览一模一样

音频这条链路上曾经有一个会「悄悄变调」的坑，现在按三条规矩封住：

1. **音频恒速**。导出用 `AudioBufferSourceNode`，它的 `playbackRate` 一变，声音就跟着变调（Web Audio 没有保音高的时间伸缩）；而预览用的是 `<audio>` 元素，浏览器默认 `preservesPitch`，所以速率一偏就变成「预览正常、成片变调」。现在两处都写死 1.0，听到什么就是什么。
2. **整条音轨离线渲染**。用 `OfflineAudioContext` 先把 15 句按时间轴铺成一条 buffer 再播放，位置精确到采样；以前是边录边实时 `start()` 十几个节点，主线程被 WebGL 绘制卡一下就会把后面几句推晚。
3. **剪辑器倍率只改画面停留**，不再乘到 `durationMs` 上（那会让导出误判「需要给音频变速」），并且画面最短不短于音频长度，避免把话截断。

导出后用 `npx tsx scripts/check-export.ts <成片> <projectId>` 复核：正常应输出每句「原速」，最大音高偏移 0.00 半音、起点偏差 0ms。

```bash
curl http://127.0.0.1:4577/api/export/capabilities
# {"ffmpeg":true,"version":"4.4 ...","path":"ffmpeg"}
curl -X POST 'http://127.0.0.1:4577/api/export/mp4?title=demo' \
  -H 'content-type: video/webm' --data-binary @clip.webm -o demo.mp4
```

找不到 ffmpeg 时接口会返回 501 并说明装法（`brew install ffmpeg`），播放器导出下拉里的「导出 MP4」会置灰并写明原因；也可以直接导出 WebM。要用非默认路径的 ffmpeg，设环境变量 `FFMPEG_PATH`。

导出时音画起点在同一条时间轴上：所有音频先解码完再排程（以前 `startAt` 取在解码前，解码一慢整片就错位），画面计时从同一个 `+150ms` 的预热点起步（`scripts/check-rhythm.ts` 有断言锁住）。

## 播放画面为什么不再「一闪一闪」

| 原因 | 现象 | 处理 |
|---|---|---|
| 着色器逐像素逐帧算胶片颗粒（幅度 0.035） | 整幅画面每秒抖 60 次 | 改成 640×360 格点 + 图案 12fps 才换（幅度 0.012）；播放器有「胶片颗粒」开关，现在默认开（底色有质感，且已量化过不会抖） |
| 切镜时只 `setIndex`，`indexRef` 要等 React 提交才更新 | 每句开头闪回上一镜 1~2 帧 | `indexRef` 在 `advance/seek/applyChoice` 里同步前进 |
| 暂停/拖拽时转场进度为 0 | 一暂停就显示上一镜，再播放又跳回来 | 只在真正播放时做转场混合，其余时刻进度固定 1 |
| 音频刚起播时 `currentTime` 落后于已累计时间 | 画面往回跳一下 | 落后超过 120ms 时不采信，等音频追上 |
| 口型直接用瞬时音量 | 嘴一秒抖几十次 | 加低通平滑（系数 0.35） |
| 字幕条高度按有没有词级轴在 0.17/0.20 之间切 | 镜头衔接处整条字幕带跳一下 | 固定 0.19 |
| 进度条每 100ms 重挂 15 个缩略图画布 | 播放一顿一顿 | 缩略图用 `useMemo` 固定，只在切镜/换路线时重建 |

```bash
npx tsx scripts/check-flicker.ts
# 旧颗粒：相邻帧平均灰阶差 2.97 · 振幅 ±4.5 级
# 新颗粒：相邻帧平均灰阶差 0.17 · 振幅 ±1.5 级
```

## 验证

```bash
npm run typecheck
npm run build
# 可选：用本地 mock 模型跑通全链路
MOCK_LLM_PORT=4599 tsx scripts/mock-llm.ts &
LLM_BASE_URL=http://127.0.0.1:4599/v1 LLM_API_KEY=test LLM_MODEL=mock \
EDGE_TTS_PYTHON=/nonexistent tsx server/src/index.ts &
npm run smoke
```
