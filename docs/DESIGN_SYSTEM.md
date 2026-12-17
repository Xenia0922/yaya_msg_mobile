# 设计系统（Apple HIG & Liquid Glass）

本项目的界面以「内容优先、双层材质克制、无障碍达标」为原则：内容卡片与列表使用高清不透明/微透纸面，实时模糊材质严格限制在悬浮控制层，保证滚动流畅性与全主题 WCAG 2.1 AA 可读性。

## 色彩与对比度

统一从 `src/theme/colors.ts` 读取动态语义调色板（`usePalette()` / `Palettes`），确保浅色与深色模式下的所有文字、图标与实心胶囊满足 `>= 4.5:1` 对比度：

| Token | 浅色 | 深色 | 用途 |
| --- | --- | --- | --- |
| `background` | `#F2F3F7` | `#0A0B0F` | 页面基准底色 |
| `surfaceElevated` | `#FFFFFF` | `#24252C` | 浮层 / Toast / 对话框 / 高亮卡片 |
| `label` / `labelSecondary` / `labelTertiary` | `#111114` / `#52535C` / `#696B75` | `#F5F5F7` / `#C5C6CE` / `#9395A0` | 三级排版信息层级 |
| `tint` / `onTint` | `#CF2D62` / `#FFFFFF` | `#FF6B93` / `#1A060D` | 品牌主强调色及其前景色（实心按钮必用 `onTint`） |
| `tintSoft` / `tintBorder` | `rgba(207,45,98,0.11)` / `0.26` | `rgba(255,107,147,0.16)` / `0.34` | 柔光徽章、选中态边界 |
| `success` / `warning` / `danger` / `info` | `#197D35` / `#A65500` / `#D70015` / `#006A9E` | `#30D158` / `#FFD60A` / `#FF6B63` / `#64D2FF` | 状态色及其配套 `*Soft` 柔和底色 |

## 双层材质纪律（Liquid Glass）

`GlassSurface` 只接受 `role`、`radius`、`intensity`、`tintColor`、`frostedOnly` 等高层参数，材料密度由组件统一调度：

- `role="bar" | "header" | "toast" | "modal"`：悬浮导航与系统浮层，允许实时模糊（遵循系统 Reduce Transparency 回退为高不透明度毛玻璃）。
- `role="card"` & `GlassCard`：内容容器，强制纯色/半透纸面且不套 `BlurView`，确保长列表稳定 60/120fps。
- `role="chip"` / `role="selector"`：轻胶囊与分段切换滑块（同一界面最多各 1 组焦点分段）。
- Android 使用 `BlurView` 时必须经由 `BlurTargetSurface` 提供 `blurTarget`；禁止将实时模糊层挂在正在执行 `transform` 位移/缩放动画的元素上。

## 无障碍与系统偏好

- **系统偏好联动**（`src/hooks/useAccessibilityPrefs.ts`）：自动响应系统的 **减弱动态效果（Reduce Motion）** 与 **降低透明度（Reduce Transparency）**，同步关闭或降级弹簧动画、闪烁骨架屏、页面转场与实时模糊。
- **触控热区（Touch Targets）**：关键可点击控件实际尺寸或通过 `hitSlop` 扩展后不低于 `44x44pt`（卡片内辅助按钮至少 `34x34pt + hitSlop`）；附带完整 `accessibilityRole` 与 `accessibilityLabel`。
- **最小字号**：正文字号遵循 `src/theme/typography.ts`，辅助角标与脚标不低于 `11pt`。

## 圆角

统一从 `src/theme/radii.ts` 取值，不要在页面里另写魔法数字：

| Token | 值 | 用途 |
| --- | ---: | --- |
| `radii.lg` / `radiiAlias.card` | 22 | 普通卡片、设置分组 |
| `radii.md` / `cardCompact` / `input` | 14 | 紧凑卡片、输入框、小方块 |
| `radiiAlias.button` | 18 | 主按钮 |
| `radii.xl` | 28 | 大容器 |
| `radii.pill` | 999 | 胶囊、头像、标签 |

底部弹层顶部圆角使用 `radii.sheet`（22），并配备居中的顶部抓手条（Grabber）；双短按钮确认框横向并排遵循 iOS HIG 习惯。

## 字体

字体跟随系统：iOS 使用系统字体（中文为苹方），Android 使用系统默认字体。字号与行高统一走 `src/theme/typography.ts`。

| Token | 字号 / 行高 / 字重 | 用途 |
| --- | --- | --- |
| `pageTitle` | 24 / 30 / 800 | 页面大标题 |
| `sectionTitle` | 17 / 22 / 800 | 区块标题 |
| `title2` | 22 / 28 / 700 | 弹层标题 |
| `headline` | 17 / 22 / 600 | 强调正文、行标题 |
| `body` | 17 / 22 / 400 | 正文 |
| `subhead` | 15 / 20 / 400 | 次要正文 |
| `footnote` | 13 / 18 / 400 | 说明文字 |
| `caption1` | 12 / 16 / 400 | 辅助信息 |

## 间距

页面左右边距 16，卡片内边距 14–16，区块之间 12–16；同一页面内保持同一档间距，不逐块微调。针对 360dp 窄屏，首页四列快捷入口与横向工具条统一采用「图标在上、文字居下」的等宽纵向功能瓷砖，避免并排短栏挤占导致截断或宽度参差；迷你播放条等高密度横向栏通过 `hitSlop` 扩大触控热区，优先保证歌曲标题栏可读空间。

## 图标

使用 `react-native-vector-icons/MaterialCommunityIcons`，默认 20–22；区块标题左侧与设置行图标使用 `borderCurve: 'continuous'` 圆角矩形底块。图标只承担识别作用，不代替文字标题。
