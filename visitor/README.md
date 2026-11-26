# 城市活力研判 · 访客自带 Key 版

在线入口：https://haoruolin111-svg.github.io/shenzhen-vitality-map/

打开网页后，点击右上角“配置我的 Key”，粘贴自己的智谱开放平台 API Key。调用费用由该 Key 所属账号承担。站点没有内置共享 Key。Key只保留在当前页面内存中，刷新后清空，不写入浏览器存储、GitHub仓库或生成报告。转发程序仅经手请求，不保存Key、请求正文或报告。默认模型为GLM-5。

## 本地预览与构建

在本目录执行 `npm --prefix web ci`，再执行 `npm --prefix web run build:visitor`。构建目录为 `web/dist`，可用任意静态HTTP服务器预览。网页运行无需Python服务。`web/public/data/blocks` 中的压缩文件由浏览器按地块加载；完整数据和报告证据随网页公开提供。

`export_static.py` 仅在资料更新时离线整理数据，不调用模型。重新导出时需在本目录的data目录放置三张原始表，并安装graph/requirements.txt中的依赖。

报告默认采用1003_V2主评分与指标权重；1028表用于子图与独立候选；圈层汇总表按街坊关联。模型文本须通过节点、引用和完整性校验，才能回填到由原始字段构成的HTML。标题、灰色ID、正文称呼和无链接证据列表由前端统一处理。

访客版知识图谱支持案例、权重、节点和案例详情查询。案例上传与重新赋权仍保留在本机版。生成报告仍需有效Key与智谱模型权限，部署检查不发起付费生成测试。

## 转发接口

默认地址位于web/src/visitorModel.ts。转发Worker源码见cloud-relay/index.js，可部署到支持Worker ESM的托管平台。仅支持智谱GLM-5固定上游，不提供任意URL代理。源站允许当前GitHub Pages域及本机预览，转发不携带站点所有者Key。
