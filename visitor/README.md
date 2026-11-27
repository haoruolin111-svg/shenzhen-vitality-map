# 城市活力研判 · 1126 数据 / V6.3 提示词

在线入口：https://haoruolin111-svg.github.io/shenzhen-vitality-map/

访客点击“配置我的 Key”，使用自己的智谱 GLM-5 Key。Key 仅保留在当前页面内存，刷新清空；转发不保存 Key、正文或报告。

## 数据与报告

当前以 data/1126 的三张 CSV 为唯一生成数据源：全域_基础数据_1126.csv（街坊 ID）、全域_评分及推荐总表_1126.csv（街坊 ID＋类型）、全域_圈层_1126.csv（街坊 ID）。评分、评级、节点清单、权重和四列预计算配比全部照录 1126 原值；旧版 1003/1028 评分不参与新报告。空间边界沿用现有 GeoJSON；独立案例图谱查询资料保持原版本。

prompt.md 与用户提供的《统一报告生成提示词.md》V6.3 原文一致，模型返回 Markdown。前端校验章节与逐层节点数量、名称、来源顺序和状态，转换穴位展开区及 L 级展开区；四条配比图由 CSV 原值确定性绘制，零值不展示，空值保留为“—”，不归一化。引用 HTML 只作为样式与结构参考，不复制其旧数值或结论。

## 同步更新

替换 data/1126 三张表后，在本目录执行 `python export_1126.py`，会重新生成 web/public/data 的评分索引和全部街坊压缩证据；不调用模型。再执行 `npm --prefix web ci`、`npm --prefix web run lint`、`npm --prefix web run build:visitor`。GitHub main 分支变更由 Actions 构建并发布。线上运行不依赖 Python。

转发源码为 cloud-relay/index.js，Markdown 请求不强制 JSON 输出。旧报告保留在各访客浏览器历史，新生成采用新版数据及结构；更新后请刷新网页重新配置 Key。

本次仅进行了全量数据关联校验、离线 Markdown 渲染、零值/空值/小比例与节点校验、构建检查，未发起付费生成测试。
