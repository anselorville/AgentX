# 已定稿 Ax 字形与 App Icon 源

这是给下一任改图标用的副本，**不是**正在签名的 asset catalog。不要用这里的文件直接覆盖 `AgentX/Assets.xcassets/AppIcon.appiconset` 或 `AxMark.imageset`，除非你在有意出新一版图标，并且已经按下面的规则重新栅格化。

## 定稿是什么

- 字形：v5-A。直立不对称 A，加上空心矩形的小写 x（10–4 方向那一笔是空心矩形）。A 与 x 重合处，已去掉 A 的多余尖角。
- 颜色：底 `#0E0F12`，字 `#F4F2EC`。
- 本目录的 SVG（`masters/concept-a-appicon-inset.svg`）是**未预烘焙圆角**的方形字稿，路径与已批准的 letterform 一致。App Icon 出图时再按中心 `(128, 126.8)`（256 画布）缩放 **0.82** 留边。
- `ax-mark-1024.png` 与当前工程里已签收的 `Icon-1024.png`、`AxMark.imageset/ax-mark-1024.png` 字节相同（sha256 前缀 `1b85296bb7050545`）。登录页 / 启动页的 AxMark 用的也是这一枚 inset 1024。

## 必须遵守

- 不要预烘焙圆角方块或 squircle。系统会自己蒙板。栅格必须是直角、RGB、无 alpha。
- 不要复制或追踪 X / Twitter 商标：不要 45° 等臂粗十字，不要粗 X 铺满黑方。
- 不要再拿已否定的方向出来：v2–v4、重 ink-trap x、官方 0.1.7 图当作发布艺术。
- `/path/to/brand/ax-mark.svg` 带 `rx="56"`，只给网站用，不要拿它当 iOS App Icon 主稿。
- 线上 relay-node.example.xxx 的 0.1.8 发行包里仍是旧官方图；本机 brand 目录已是 inset 定稿。不要为了换网站图标而自行部署 relay-node.example.xxx。

## 小尺寸

空心 10–4 槽在 16 px 撑不住。24 px 只剩一条很淡的缝；32 px 及以上空心才读得出来。shipping 的 iOS 全套（含 20/29 px）用的是全尺寸空心稿，不是填槽的 favicon 切法。
