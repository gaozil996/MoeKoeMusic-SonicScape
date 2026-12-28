# 声境音效 SonicScape

MoeKoe Music 的模块化音效调音台（world: MAIN），全部逻辑在一个 IIFE 内，不二次包装 `play` / `Audio`。

## 功能

- 31 个内置预设 + 用户预设，支持搜索
- 10 段参数均衡，真实 biquad 幅频响应绘制矢量曲线，支持拖动圆点、单段旁路、双击频率键入
- 三层低音（88Hz 静态低架 + 动态低架 + 可选谐波），双段亮度（6.5kHz 高架 + 2.8kHz 轮廓），齿音保护
- 卷积混响（8 种空间 + 自定义 IR）、立体声 M/S 宽度、交叉馈送（crossfeed）
- 压缩器、真峰限幅、EBU R128 响度自动匹配
- AutoEQ / EqualizerAPO `ParametricEQ.txt` 导入，配置 JSON 导出导入
- 撤销/重做 40 步，A/B 原音对照，智能调音

## 界面

独立 `ui.css` + `ui.js`，录音室机架视觉语言。左侧 EQ 主视图（矢量 SVG 曲线 + 频谱底纹 + 10 段竖推子 + 选中频段控制条），右侧 6 个标签页（快捷 / 动态 / 混响 / 声场 / 输入输出 / 预设库），顶栏总开关、预设下拉、强度、电平、撤销重做、A/B、智能。

## 安装

把整个目录放进 MoeKoe Music 的扩展目录，或从插件市场安装。

## 作者

gaozil996 · https://github.com/gaozil996

## 许可

MIT
