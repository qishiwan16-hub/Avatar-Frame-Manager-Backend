# Avatar Frame Manager Backend

本插件为二次修改版本，原版作者：温水。

头像框管理器的 SillyTavern 服务器插件。配置、按美化保存的预设和头像框元数据保存在 JSON 文件中，图片按 SHA-1 内容哈希单独存储，避免前端 IndexedDB 长期保存大量 Base64 图片造成卡顿。旧版美化绑定会自动迁移为对应美化的启用预设。

仓库：https://github.com/qishiwan16-hub/Avatar-Frame-Manager-Backend

## Termux 安装

在 SillyTavern 根目录执行：

```bash
cd plugins
git clone https://github.com/qishiwan16-hub/Avatar-Frame-Manager-Backend.git avatar-frame-manager
```

确认 SillyTavern 的 `config.yaml` 已启用：

```yaml
enableServerPlugins: true
```

然后重启 SillyTavern。插件不依赖额外 npm 包，不需要在插件目录执行 `npm install`。

## 数据目录

运行后自动创建：

```text
plugins/avatar-frame-manager/data/
  config.json
  frames-user.json
  frames-char.json
  images/
  recovery/
```

- 图片使用内容哈希命名，同一图片只保存一次。
- User、Char 列表与配置分文件保存。
- JSON 写入使用临时文件和原子替换。
- 每次更新数据前保留恢复快照，最多保留 5 份。
- 图片接口只接受 JPEG、PNG、WebP、GIF、BMP，单张最大 20 MB，不接受 SVG。

## API

插件自动挂载在 `/api/plugins/avatar-frame-manager`：

| 方法 | 路径 | 用途 |
| --- | --- | --- |
| GET | `/status` | 检查后端状态和数据数量 |
| GET | `/data` | 读取配置、预设和头像框列表 |
| GET | `/themes` | 读取当前账户 `data/<账户>/themes` 下的 CSS 美化文件名 |
| PUT | `/data` | 保存完整数据，自动分离 Base64 图片 |
| POST | `/images` | 单独上传 Base64 图片 |
| GET | `/images/:name` | 读取头像框图片 |
| POST | `/gc` | 清理未引用图片 |
| GET | `/recovery/diagnose` | 查看数据和快照状态 |
| POST | `/recovery/checkpoints` | 手动创建恢复快照 |
| POST | `/recovery/restore` | 恢复指定快照 |

## 测试

```bash
npm test
```
