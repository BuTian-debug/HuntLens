# NOTICE

本仓库的**代码**（`manifest.json`、`background/`、`content/`、`shared/`、`popup/`、`scripts/`、`tests/`）以 [MIT](LICENSE) 发布。

`data/` 里的两张指纹词表来自第三方项目，**不在 MIT 的覆盖范围内**：

| 文件 | 上游 | 许可 | 本项目做了什么 |
|------|------|------|----------------|
| `data/finger-cms.json` | [GodEyes v0.2.0](https://github.com/Easy-Debug/GodEyesV0.2.0) 的 `finger.json` | 上游未放许可证，作者只写了「仅供参考学习」 | 去重、把 `method` / `location` / `keyword` 拍平成 `{type, location, keyword}`，规则内容未改 |
| `data/technologies.json` | Wappalyzer 的 `technologies.json` —— 官方仓库闭源后由 [enthec/webappanalyzer](https://github.com/enthec/webappanalyzer) 接管维护，这里取的是 [ApolloScanner](https://github.com/b0bac/ApolloScanner) 里的那份拷贝 | **GPL-3.0**，全文见 [`data/LICENSE-GPL-3.0.txt`](data/LICENSE-GPL-3.0.txt) | 只保留本扩展用得到的字段（headers / cookies / html / js / scripts / meta / url / js 变量），删掉用不到的项 |

`shared/patterns.js` 里的提取正则与域名黑名单是参考 GodEyes `content.js` 的 `SCANNER_CONFIG` 思路自己重写并扩充的，属于本项目代码。

任一方权利人如果觉得这里的用法不妥，开 issue 说一声，立刻删掉对应文件。
