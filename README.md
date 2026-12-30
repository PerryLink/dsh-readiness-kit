# dsh-readiness-kit

[![npm version](https://img.shields.io/npm/v/dsh-readiness-kit?style=flat-square&labelColor=2B3245&color=CB3837)](https://www.npmjs.com/package/dsh-readiness-kit) [![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-3366CC?style=flat-square&labelColor=2B3245)](LICENSE) [![Node](https://img.shields.io/badge/node-%5E24.22.3%20%7C%7C%20%3E%3D26.13.1-339933?style=flat-square&labelColor=2B3245)](#安全边界与兼容性) [![dshfind downloads](https://dshfind.com/api/badge/PerryLink/dsh-readiness-kit?metric=downloads)](https://dshfind.com/plugins/PerryLink/dsh-readiness-kit?ref=badge)

[简体中文](README.md) · [English](README-en.md)

**面向 DeepSeek Harness 插件仓库群的只读就绪度与发布审计 CLI——批量巡检、Format 1 预检、npm 版本对账、清单机械修复与 OIDC 发布模板下发。**

<!-- automd:compat -->
> **兼容性**：目标 DeepSeek Harness `>=0.4.0-rc.1 <0.5.0-0`（已对齐 `0.4.1-alpha.1` 与 PTC 默认模式基线）· Node.js `^24.22.3 || >=26.13.1` · 协议 `Apache-2.0` · 最近核验 `dsh-v0.4.1-alpha.1`（2026-12-29）
<!-- /automd:compat -->

> 社区开发工具，由 PerryLink 维护（与 DeepSeek 官方无关）。完整英文文档见 [README-en.md](README-en.md)。

## 简介

`dsh-readiness-kit` 是零运行时依赖的本地 Node ESM 命令行工具（非宿主常驻插件，无需加入 DSH profile），用于在大规模维护 DeepSeek Harness 插件仓库群时，对清单结构、`engines.dsh` / `engines.node` 范围、2026 供应链约束、npm 注册表版本一致性以及 OIDC 发布模板进行批量体检与受控机械修复。

## 快速上手

1. 免安装运行或全局安装 CLI：

```bash
npx dsh-readiness-kit --help
npm i -g dsh-readiness-kit
```

2. 对单个插件目录或旗舰清单执行 Format 1 与 `0.4.1-alpha.1` 预检：

```bash
dsh-readiness-kit preflight ./my-plugin
dsh-readiness-kit preflight --all-flagships
```

3. 批量巡检本地仓库群并与 npm 注册表对账（只读）：

```bash
dsh-readiness-kit audit --repos-dir ./repos
dsh-readiness-kit npm-sync --repos-dir ./repos
```

4. 预览或应用机械修复（默认 `--dry-run` 只读，显式传 `--apply` 才写盘）：

```bash
dsh-readiness-kit fix-manifests --repos-dir ./repos
dsh-readiness-kit sync-templates --repos-dir ./repos --apply
```

## 子命令一览

| 子命令 | 写入行为 | 用途说明 |
| --- | --- | --- |
| `audit` | 只读扫描（仅写报告） | 扫描 `--repos-dir` 下全部仓库，生成 `portfolio-audit-report.md` 与 `portfolio-audit-ledger.csv` |
| `preflight` | 只读 | 对指定插件目录或内置旗舰列表（`--all-flagships`）执行 Format 1、`engines.dsh` / `engines.node`（`^24.22.3 \|\| >=26.13.1`）及 2026 供应链预检 |
| `npm-sync` | 只读（需联网读 registry） | 对比本地包版本与 npm registry 已发布版本，输出 `npm-sync-report.csv` 与 `.md` |
| `fix-manifests` | 默认 dry-run；`--apply` 写盘 | 机械修复 `package.json`（`engines.dsh`、`homepage`/`bugs`、多余 `files` 条目、重复 peer 范围等） |
| `sync-templates` | 默认 dry-run；`--apply` 写盘 | 从内置模板批量下发 `SECURITY.md`、`.github/dependabot.yml` 与 `.github/workflows/release-oidc.yml` |

运行 `dsh-readiness-kit <command> --help` 可查看每个子命令的完整参数。

## 安全边界与兼容性

- **运行形态**：独立零依赖 Node ESM CLI（`bin/dsh-readiness-kit.mjs`），不注册 Cordis 服务，也不修改宿主运行配置。
- **默认只读与显式写盘**：`audit`、`preflight`、`npm-sync` 全程不改目标仓库源码；`fix-manifests` 与 `sync-templates` 默认 dry-run，必须显式传入 `--apply` 才会落盘。
- **零遥测**：除 `npm-sync` 访问公开 npm registry 查询版本外，不向 PerryLink 或第三方上报任何数据。
- **兼容性**：Node.js `^24.22.3 || >=26.13.1`；覆盖 DeepSeek Harness `0.4.0-rc.1` / `0.4.1-alpha.1` 清单与供应链规则。

## 开发与许可证

```bash
pnpm install
pnpm test
```

基于 [Apache-2.0](LICENSE) 许可证发布。
