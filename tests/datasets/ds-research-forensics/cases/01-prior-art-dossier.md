---
case_id: "01-prior-art-dossier"
title: "US9841 专利现有技术检索与特征比对"
mode: "research_inquiry"
track: "IP-Forensics"
tags: ["patent", "prior-art", "evidence"]
status: "active"
summary: "锁定 2019 年公开会议论文中的双环锁相结构，支撑核心权利要求不具备新颖性的推论。"
---

# US9841 专利现有技术检索与特征比对

## 2026-07 现有技术证据链
- [实证] #r-101 @2026-07-02 @专利US9841 @林博士 检索到 2019 年 IEEE 会议论文完整披露双环数字锁相与相位前馈结构
  - @source: sources/2026-07-03-deposition-notes.md#L3-L6 "2019 会议论文比对表"
- [推论] #r-201 @2026-07-04 @专利US9841 @林博士 独立权利要求 1 的全部技术特征已被 2019 论文单独公开，不具备新颖性
  - <- causes: #r-101
  - @source: sources/2026-07-03-deposition-notes.md#L8-L11 "权利要求逐项拆解"
- [疑点] #r-301 @2026-07-05 @专利US9841 (folded) 从属权利要求 4 引用的低温漂移补偿系数表是否受优先权日母案保护仍待核查
  - <- supports: #r-201
