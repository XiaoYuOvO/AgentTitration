# 参赛方案编译说明

主文件：`main.tex`

## 推荐方式

在 PowerShell 中进入本目录后运行：

```powershell
.\build.ps1
```

脚本会调用 XeLaTeX 两次，以更新目录和交叉引用，并生成：

```text
AI-Titration-Proposal.pdf
```

## 手动编译

```powershell
xelatex -interaction=nonstopmode -halt-on-error -output-directory=build main.tex
xelatex -interaction=nonstopmode -halt-on-error -output-directory=build main.tex
```
