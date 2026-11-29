# 单开关沟通板（Flask）

面向单开关使用者的网页沟通板：照护者在编辑页把词卡按行排好、为每张卡上传或复用短 WAV 录音并发布；使用页按「行 → 卡」两级轮扫，空格模拟开关，选定词卡后播放对应录音。

## 启动

```bash
docker compose up --build
# 打开 http://localhost:8000/use  （使用页）
# 打开 http://localhost:8000/edit （编辑页）
```

本地开发（无需 Docker）：

```bash
pip install -r requirements.txt
python3 -m flask --app commboard.app run --debug
```

数据（SQLite + WAV 文件）存在 `COMMBOARD_DATA` 目录（容器内为 `/data`，compose 已挂卷）。首次启动自动生成一块演示词板（含一段两张卡共用的录音），设 `COMMBOARD_SEED=0` 可关闭。

## 使用页操作

- 行高亮自动轮换；**按下**空格＝停住当前高亮，**松开**＝选定该行。
- 进入行内后词卡高亮轮换；同样按下停住、松开选定。
- 选定后播放该卡录音，播完自动回到选行。
- 也可用页面底部的大按钮代替空格。`?interval=毫秒` 可调扫描速度（默认 1200）。

## 词板热切换

- 使用页每 4 秒轮询新版本；旧板照常扫描、照常发声。
- 只下载当前缺少的录音；多张卡共用同一段录音只取一份（按内容哈希去重）。
- 新版全部录音下载并解码成功后，等旧板**回到选行且开关已松开**才切换。
- 下载失败时留在旧板，下一轮轮询只补缺失的录音。

## API

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/board` | 当前词板 `{version, rows, published_at}`，未发布返回 404 |
| POST | `/api/board` | 发布词板 `{rows: [[{label, audio}]]}`，版本号自增 |
| GET | `/api/audios` | 录音库列表（供复用） |
| POST | `/api/audio` | 上传 WAV（multipart 字段 `file`），按内容哈希去重 |
| GET | `/api/audio/<id>` | 下载 WAV（immutable 缓存） |

## 测试

```bash
python3 -m pytest tests/            # 后端 API
node --test tests/test_scan_engine.mjs   # 扫描状态机 / 热切换 / 下载去重与补漏
```
