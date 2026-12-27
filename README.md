# dsh-readiness-kit

[![npm version](https://img.shields.io/npm/v/dsh-readiness-kit?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-readiness-kit)
[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-3366CC?style=flat-square&labelColor=2B3245)](LICENSE)
[![dshfind downloads](https://dshfind.com/api/badge/PerryLink/dsh-readiness-kit?metric=downloads)](https://dshfind.com/plugins/PerryLink/dsh-readiness-kit?ref=badge)

[简体中文](README.md) · [English](README-en.md)

**Read-only readiness and release audit toolkit for DeepSeek Harness plugin portfolios: portfolio audit, preflight, npm sync, manifest fixes and OIDC template rollout.**

<!-- automd:compat -->
> 兼容性：DSH `>=0.4.0-rc.1 <0.5.0-0` · Node `>=24.9.0 <25 || >=26.13.1` · 协议 `Apache-2.0`
<!-- /automd:compat -->

> 社区插件，由 PerryLink 维护（与 DeepSeek 官方无关）。完整英文技术文档见 [README-en.md](README-en.md)。

## 快速上手

1. 在 DSH profile 中安装插件：

```bash
dsh plugin --profile <name> add dsh-readiness-kit
```

2. 确认插件已挂载：

```bash
# macOS / Linux
dsh --profile <name> --dump-config | grep -A4 'dsh-readiness-kit'
# Windows PowerShell
dsh --profile <name> --dump-config | Select-String 'dsh-readiness-kit' -Context 0,4
```

3. 卸载命令：

```bash
dsh plugin --profile <name> remove dsh-readiness-kit
```

### 装完后第一句试试

> 使用 dsh-readiness-kit 对当前工作区执行一次快速检查并输出结构化摘要。

### 从 DSH Desktop 市场安装

所有 PerryLink 插件均可在 DSH Desktop 内置市场中浏览：**市场 → 来源 → 添加来源 → 粘贴** `https://perrylink-dsh-catalog.perrylink.workers.dev/catalog-source.json` **→ 选中**。安装仍需通过市场的 npm 身份校验与你的确认。

## 命令与工具

| 工具名 | 权限/风险 | 用途 |
| --- | --- | --- |
| `audit` | Scan every repository under `--repos-dir` and write `portfolio-audit-report.md` + `portfolio-audit-ledger.csv` | yes |
| `preflight` | Format 1 + 2026 supply-chain preflight for one or more plugin directories, or the built-in PerryLink flagship list (`--all-flagships`) | yes |
| `npm-sync` | Compare local package versions against the npm registry and write `npm-sync-report.csv` + `.md` | yes (network read) |
| `fix-manifests` | Mechanical `package.json` fixes (`engines.dsh`, `homepage`/`bugs`, junk `files` entries, duplicate peer ranges) | dry-run by default; `--apply` writes |
| `sync-templates` | Roll out `SECURITY.md`, `.github/dependabot.yml` and `.github/workflows/release-oidc.yml` from the bundled templates | dry-run by default; `--apply` writes |

## 安全边界与兼容性

- **声明权限**：`tools:register`
- **本地优先与零遥测**：插件在本地 DeepSeek Harness 运行时执行，不向 PerryLink 发送任何遥测数据。
- **兼容性**：DeepSeek Harness `>=0.4.0-rc.1 <0.5.0-0`、Node.js `>=24.9.0 <25 || >=26.13.1`。

## 开发与许可证

```bash
pnpm install
pnpm test
```

基于 Apache-2.0 许可证发布。
