// Generated from crates/keystave-core/assets/modes/*.yml — do not edit by hand.
// Regenerate: KEYSTAVE_WRITE_GENERATED=1 cargo test -p keystave-core mode
import type { ModeSchemaManifest } from "../core/types.ts";

export const BUILTIN_MODE_SCHEMAS: readonly ModeSchemaManifest[] = [
  {
    "schema": 1,
    "id": "universal_core",
    "name": {
      "zh": "全维通用 · 个人万象记录",
      "en": "Universal Core · Personal Vault"
    },
    "description": {
      "zh": "不设限的个人万象主库，记录生活中遇到的任何事件、思考、目标与决定，沉淀长期准则。",
      "en": "All-purpose personal vault for events, reflections, goals, decisions, outcomes, and principles."
    },
    "entity_label": {
      "zh": "人物/地点/领域",
      "en": "Person / Place / Domain"
    },
    "classes": [
      "evidence",
      "claim",
      "question",
      "option",
      "decision",
      "outcome",
      "goal",
      "principle"
    ],
    "kinds": {
      "decision": {
        "class": "decision",
        "aliases": [
          "决策",
          "决定",
          "conclusion",
          "practice"
        ],
        "label": {
          "zh": "决策",
          "en": "Decision"
        }
      },
      "fact": {
        "class": "evidence",
        "aliases": [
          "事实",
          "event",
          "trigger",
          "incident",
          "metric"
        ],
        "label": {
          "zh": "事实",
          "en": "Fact"
        }
      },
      "goal": {
        "class": "goal",
        "aliases": [
          "诉求",
          "objective"
        ],
        "label": {
          "zh": "目标",
          "en": "Goal"
        }
      },
      "idea": {
        "class": "claim",
        "aliases": [
          "impulse",
          "spark"
        ],
        "label": {
          "zh": "灵感",
          "en": "Idea"
        },
        "maturity": "draft"
      },
      "note": {
        "class": "claim",
        "aliases": [
          "思考",
          "analysis",
          "reflection",
          "insight",
          "hypothesis"
        ],
        "label": {
          "zh": "剖析",
          "en": "Note"
        }
      },
      "option": {
        "class": "option",
        "aliases": [
          "备选",
          "方案",
          "workaround",
          "draft"
        ],
        "label": {
          "zh": "备选",
          "en": "Option"
        },
        "maturity": "draft"
      },
      "outcome": {
        "class": "outcome",
        "aliases": [
          "里程碑",
          "milestone",
          "result"
        ],
        "label": {
          "zh": "结果",
          "en": "Outcome"
        }
      },
      "principle": {
        "class": "principle",
        "aliases": [
          "原则",
          "规范",
          "铁律",
          "guideline",
          "mindset",
          "framework",
          "wisdom"
        ],
        "label": {
          "zh": "准则",
          "en": "Principle"
        }
      },
      "question": {
        "class": "question",
        "aliases": [
          "问题",
          "疑点",
          "存疑",
          "doubt"
        ],
        "label": {
          "zh": "问题",
          "en": "Question"
        },
        "maturity": "draft"
      },
      "准则": {
        "class": "principle",
        "aliases": [
          "心法",
          "红线"
        ],
        "label": {
          "zh": "准则",
          "en": "Principle"
        }
      },
      "剖析": {
        "class": "claim",
        "aliases": [
          "洞察",
          "觉察",
          "归因"
        ],
        "label": {
          "zh": "剖析",
          "en": "Analysis"
        }
      },
      "定夺": {
        "class": "decision",
        "aliases": [
          "抉择",
          "拍板",
          "决议"
        ],
        "label": {
          "zh": "定夺",
          "en": "Decision"
        }
      },
      "灵感": {
        "class": "claim",
        "aliases": [
          "闪念"
        ],
        "label": {
          "zh": "灵感",
          "en": "Spark"
        },
        "maturity": "draft"
      },
      "疑问": {
        "class": "question",
        "aliases": [
          "纠结",
          "待查"
        ],
        "label": {
          "zh": "疑问",
          "en": "Question"
        },
        "maturity": "draft"
      },
      "目标": {
        "class": "goal",
        "aliases": [
          "心愿",
          "北极星"
        ],
        "label": {
          "zh": "目标",
          "en": "Goal"
        }
      },
      "结果": {
        "class": "outcome",
        "aliases": [
          "蜕变",
          "修复"
        ],
        "label": {
          "zh": "结果",
          "en": "Outcome"
        }
      },
      "记录": {
        "class": "evidence",
        "aliases": [
          "经历",
          "事件",
          "见闻",
          "现象"
        ],
        "label": {
          "zh": "记录",
          "en": "Record"
        }
      },
      "预案": {
        "class": "option",
        "aliases": [
          "打算",
          "待办",
          "尝试"
        ],
        "label": {
          "zh": "预案",
          "en": "Option"
        },
        "maturity": "draft"
      }
    },
    "status_labels": {
      "goal": {
        "falsified": {
          "zh": "已放弃",
          "en": "Abandoned"
        }
      }
    },
    "structuring_guide": {
      "zh": "将日常事件、跨领域思考与决策归入八类语义节点：\n- [记录] / [fact] (evidence): 客观发生的事、见闻、原始信息或指标。\n- [剖析] / [note] (claim): 原因拆解、洞察推演；未成形想法用 [灵感] / [idea] (draft)。\n- [疑问] / [question] (question): 尚未想通的纠结或待核实问题。\n- [预案] / [option] (option): 备选方案或待验证尝试。\n- [定夺] / [decision] (decision): 最终做出的取舍与行动承诺。\n- [结果] / [outcome] (outcome): 决定之后实际发生的结果与里程碑。\n- [目标] / [goal] (goal): 想要达成的状态或诉求。\n- [准则] / [principle] (principle): 可跨案例复用的长期经验准则（沉淀至 principles/*.md）。\n",
      "en": "Classify events, reflections, and decisions into the eight semantic classes:\n- [fact] (evidence): observed facts, events, and measurements.\n- [note] / [idea] (claim): causal analysis and hypotheses ([idea] defaults to draft).\n- [question] (question): open doubts or items to verify.\n- [option] (option): candidate plans or experiments.\n- [decision] (decision): committed choices and actions.\n- [outcome] (outcome): actual results and milestones after decisions.\n- [goal] (goal): desired state or objective.\n- [principle] (principle): reusable rules distilled into principles/*.md.\n"
    },
    "read_only_newer_schema": false
  },
  {
    "schema": 1,
    "id": "decision_os",
    "name": {
      "zh": "知行破局 · 习惯与心智重塑",
      "en": "Decision OS · Life & Self Mastery"
    },
    "description": {
      "zh": "重大抉择复盘、情绪与心智盲区觉察、最小实验破局与人生心法内化。",
      "en": "Major decision reviews, blind-spot awareness, minimal experiments, and personal principles."
    },
    "entity_label": {
      "zh": "关键人物/习惯/触发点",
      "en": "Person / Habit / Trigger"
    },
    "classes": [
      "evidence",
      "claim",
      "question",
      "option",
      "decision",
      "outcome",
      "goal",
      "principle"
    ],
    "kinds": {
      "decision": {
        "class": "decision",
        "aliases": [
          "决策",
          "决定",
          "定夺",
          "conclusion",
          "practice"
        ],
        "label": {
          "zh": "决策",
          "en": "Decision"
        }
      },
      "fact": {
        "class": "evidence",
        "aliases": [
          "事实",
          "记录",
          "event",
          "trigger",
          "incident",
          "metric"
        ],
        "label": {
          "zh": "事实",
          "en": "Fact"
        }
      },
      "goal": {
        "class": "goal",
        "aliases": [
          "目标",
          "诉求",
          "objective"
        ],
        "label": {
          "zh": "目标",
          "en": "Goal"
        }
      },
      "idea": {
        "class": "claim",
        "aliases": [
          "灵感",
          "impulse",
          "spark"
        ],
        "label": {
          "zh": "灵感",
          "en": "Idea"
        },
        "maturity": "draft"
      },
      "note": {
        "class": "claim",
        "aliases": [
          "剖析",
          "思考",
          "analysis",
          "reflection",
          "insight",
          "hypothesis"
        ],
        "label": {
          "zh": "剖析",
          "en": "Note"
        }
      },
      "option": {
        "class": "option",
        "aliases": [
          "备选",
          "方案",
          "workaround",
          "draft"
        ],
        "label": {
          "zh": "备选",
          "en": "Option"
        },
        "maturity": "draft"
      },
      "outcome": {
        "class": "outcome",
        "aliases": [
          "结果",
          "里程碑",
          "milestone",
          "result"
        ],
        "label": {
          "zh": "结果",
          "en": "Outcome"
        }
      },
      "principle": {
        "class": "principle",
        "aliases": [
          "准则",
          "原则",
          "规范",
          "铁律",
          "guideline",
          "mindset",
          "framework",
          "wisdom"
        ],
        "label": {
          "zh": "准则",
          "en": "Principle"
        }
      },
      "question": {
        "class": "question",
        "aliases": [
          "问题",
          "疑点",
          "存疑",
          "doubt"
        ],
        "label": {
          "zh": "问题",
          "en": "Question"
        },
        "maturity": "draft"
      },
      "实验": {
        "class": "option",
        "aliases": [
          "试探",
          "磨合"
        ],
        "label": {
          "zh": "实验",
          "en": "Experiment"
        },
        "maturity": "draft"
      },
      "心法": {
        "class": "principle",
        "aliases": [
          "内化",
          "相处之道"
        ],
        "label": {
          "zh": "心法",
          "en": "Mindset"
        }
      },
      "愿景": {
        "class": "goal",
        "aliases": [
          "习惯目标"
        ],
        "label": {
          "zh": "愿景",
          "en": "Goal"
        }
      },
      "抉择": {
        "class": "decision",
        "aliases": [
          "边界",
          "分寸",
          "约定"
        ],
        "label": {
          "zh": "抉择",
          "en": "Decision"
        }
      },
      "痛点": {
        "class": "evidence",
        "aliases": [
          "经历",
          "言行",
          "症结"
        ],
        "label": {
          "zh": "痛点",
          "en": "Ground Truth"
        }
      },
      "纠结": {
        "class": "question",
        "label": {
          "zh": "纠结",
          "en": "Dilemma"
        },
        "maturity": "draft"
      },
      "觉察": {
        "class": "claim",
        "aliases": [
          "盲区",
          "心结",
          "体悟"
        ],
        "label": {
          "zh": "觉察",
          "en": "Reflection"
        }
      },
      "闪念": {
        "class": "claim",
        "label": {
          "zh": "闪念",
          "en": "Spark"
        },
        "maturity": "draft"
      },
      "验证": {
        "class": "outcome",
        "aliases": [
          "蜕变",
          "转折"
        ],
        "label": {
          "zh": "验证",
          "en": "Validation"
        }
      }
    },
    "status_labels": {
      "goal": {
        "falsified": {
          "zh": "已放弃",
          "en": "Abandoned"
        }
      }
    },
    "structuring_guide": {
      "zh": "将人生抉择、习惯重塑与心智复盘归入以下节点：\n- [痛点] / [经历] (evidence): 真实境遇、触发事件或关键言行。\n- [觉察] / [盲区] (claim): 认知盲区与动机剖析；直觉念头用 [闪念] (draft)。\n- [纠结] (question): 尚未厘清的内在冲突或疑问。\n- [实验] (option): 最小破局实验或备选做法。\n- [抉择] (decision): 正式做出的取舍与边界约定。\n- [验证] / [结果] (outcome): 实践反馈与真实改变。\n- [愿景] / [目标] (goal): 期望养成的状态或诉求。\n- [心法] / [内化] (principle): 可长期践行的个人心法（存入 principles/*.md）。\n",
      "en": "Map personal decisions, habit experiments, and reflections into structured nodes:\n- [fact] (evidence): concrete triggers, experiences, and observed behaviors.\n- [note] / [idea] (claim): blind-spot reflections and intuition sparks.\n- [question] (question): unresolved dilemmas.\n- [option] (option): minimal experiments to test.\n- [decision] (decision): committed choices and boundaries.\n- [outcome] (outcome): validation results and real-world changes.\n- [goal] (goal): target habit or desired state.\n- [principle] (principle): internalized life principles in principles/*.md.\n"
    },
    "read_only_newer_schema": false
  },
  {
    "schema": 1,
    "id": "venture_decision",
    "name": {
      "zh": "筹划博弈 · 商业与财富操盘",
      "en": "Venture & Capital Strategy"
    },
    "description": {
      "zh": "专为创业立项、商业谈判、资产配置与重大利益博弈设计，盯住局势筹码、变数与止损纪律。",
      "en": "Assess market signals, game out risks and odds, and enforce strict execution discipline."
    },
    "entity_label": {
      "zh": "项目/标的/对手方",
      "en": "Venture / Asset / Counterparty"
    },
    "classes": [
      "evidence",
      "claim",
      "question",
      "option",
      "decision",
      "outcome",
      "goal",
      "principle"
    ],
    "kinds": {
      "decision": {
        "class": "decision",
        "aliases": [
          "决策",
          "决定",
          "定夺",
          "conclusion",
          "practice"
        ],
        "label": {
          "zh": "决策",
          "en": "Decision"
        }
      },
      "fact": {
        "class": "evidence",
        "aliases": [
          "事实",
          "记录",
          "event",
          "trigger",
          "incident",
          "metric"
        ],
        "label": {
          "zh": "事实",
          "en": "Fact"
        }
      },
      "goal": {
        "class": "goal",
        "aliases": [
          "目标",
          "诉求",
          "objective"
        ],
        "label": {
          "zh": "目标",
          "en": "Goal"
        }
      },
      "idea": {
        "class": "claim",
        "aliases": [
          "灵感",
          "闪念",
          "impulse",
          "spark"
        ],
        "label": {
          "zh": "灵感",
          "en": "Idea"
        },
        "maturity": "draft"
      },
      "note": {
        "class": "claim",
        "aliases": [
          "剖析",
          "思考",
          "analysis",
          "reflection",
          "insight",
          "hypothesis"
        ],
        "label": {
          "zh": "剖析",
          "en": "Note"
        }
      },
      "option": {
        "class": "option",
        "aliases": [
          "备选",
          "方案",
          "workaround",
          "draft"
        ],
        "label": {
          "zh": "备选",
          "en": "Option"
        },
        "maturity": "draft"
      },
      "outcome": {
        "class": "outcome",
        "aliases": [
          "结果",
          "里程碑",
          "milestone",
          "result"
        ],
        "label": {
          "zh": "结果",
          "en": "Outcome"
        }
      },
      "principle": {
        "class": "principle",
        "aliases": [
          "准则",
          "原则",
          "规范",
          "铁律",
          "guideline",
          "mindset",
          "framework",
          "wisdom"
        ],
        "label": {
          "zh": "准则",
          "en": "Principle"
        }
      },
      "question": {
        "class": "question",
        "aliases": [
          "问题",
          "疑点",
          "存疑",
          "doubt"
        ],
        "label": {
          "zh": "问题",
          "en": "Question"
        },
        "maturity": "draft"
      },
      "变数": {
        "class": "question",
        "aliases": [
          "wildcard"
        ],
        "label": {
          "zh": "变数",
          "en": "Wildcard"
        },
        "maturity": "draft"
      },
      "回报目标": {
        "class": "goal",
        "aliases": [
          "底线",
          "OKR",
          "target"
        ],
        "label": {
          "zh": "回报目标",
          "en": "Target"
        }
      },
      "局势": {
        "class": "evidence",
        "aliases": [
          "情报",
          "信号",
          "signal"
        ],
        "label": {
          "zh": "局势",
          "en": "Signal"
        }
      },
      "拍板": {
        "class": "decision",
        "aliases": [
          "操作",
          "下注",
          "call"
        ],
        "label": {
          "zh": "拍板",
          "en": "Call"
        }
      },
      "推演": {
        "class": "claim",
        "aliases": [
          "博弈",
          "赔率",
          "逻辑",
          "风险",
          "thesis",
          "risk"
        ],
        "label": {
          "zh": "推演",
          "en": "Thesis"
        }
      },
      "盈亏": {
        "class": "outcome",
        "aliases": [
          "复盘",
          "pnl"
        ],
        "label": {
          "zh": "盈亏",
          "en": "P&L"
        }
      },
      "纪律": {
        "class": "principle",
        "aliases": [
          "护城河",
          "discipline"
        ],
        "label": {
          "zh": "纪律",
          "en": "Discipline"
        }
      },
      "预案": {
        "class": "option",
        "aliases": [
          "设想",
          "hedge"
        ],
        "label": {
          "zh": "预案",
          "en": "Playbook"
        },
        "maturity": "draft"
      }
    },
    "status_labels": {
      "goal": {
        "falsified": {
          "zh": "已放弃",
          "en": "Abandoned"
        }
      }
    },
    "structuring_guide": {
      "zh": "将商业筹划、谈判博弈与资产配置归入以下节点：\n- [局势] / [情报] (evidence): 市场客观信号、对手方动态与基本面事实。\n- [推演] / [赔率] / [风险] (claim): 商业逻辑链、赔率测算与风险判断。\n- [变数] (question): 尚未明朗的关键不确定性。\n- [预案] (option): 备选交易方案或对冲预案。\n- [拍板] / [操作] (decision): 最终下注动作、仓位分配与条款敲定。\n- [盈亏] / [复盘] (outcome): 实际兑现结果与阶段复盘。\n- [回报目标] / [底线] (goal): 预期收益目标或谈判底线。\n- [纪律] / [护城河] (principle): 操盘铁律与止损红线（存入 principles/*.md）。\n",
      "en": "Map venture strategy, negotiations, and capital allocation into structured nodes:\n- [signal] (evidence): market data, filings, and counterparty moves.\n- [thesis] / [risk] (claim): odds analysis, theses, and risk assessments.\n- [wildcard] (question): unresolved market or deal uncertainties.\n- [hedge] (option): alternative structures or contingency plans.\n- [call] (decision): executed positions, allocations, and deal terms.\n- [pnl] (outcome): realized outcomes and post-trade reviews.\n- [target] (goal): return targets, OKRs, or walk-away lines.\n- [discipline] (principle): ironclad risk and execution rules in principles/*.md.\n"
    },
    "read_only_newer_schema": false
  },
  {
    "schema": 1,
    "id": "research_inquiry",
    "name": {
      "zh": "抽丝剥茧 · 深度背调与求真",
      "en": "Deep Investigation & Due Diligence"
    },
    "description": {
      "zh": "如侦探般做深度调查与求真（寻医问药、背调尽调、复杂事件查清真相），用一手线索排雷证伪。",
      "en": "Evidence-first investigation and due diligence that tests claims against primary clues."
    },
    "entity_label": {
      "zh": "主体/信源/维度",
      "en": "Subject / Source / Dimension"
    },
    "classes": [
      "evidence",
      "claim",
      "question",
      "option",
      "decision",
      "outcome",
      "goal",
      "principle"
    ],
    "kinds": {
      "decision": {
        "class": "decision",
        "aliases": [
          "决策",
          "决定",
          "定夺",
          "conclusion",
          "practice"
        ],
        "label": {
          "zh": "决策",
          "en": "Decision"
        }
      },
      "fact": {
        "class": "evidence",
        "aliases": [
          "事实",
          "记录",
          "event",
          "trigger",
          "incident",
          "metric"
        ],
        "label": {
          "zh": "事实",
          "en": "Fact"
        }
      },
      "goal": {
        "class": "goal",
        "aliases": [
          "目标",
          "诉求",
          "objective"
        ],
        "label": {
          "zh": "目标",
          "en": "Goal"
        }
      },
      "idea": {
        "class": "claim",
        "aliases": [
          "灵感",
          "闪念",
          "impulse",
          "spark"
        ],
        "label": {
          "zh": "灵感",
          "en": "Idea"
        },
        "maturity": "draft"
      },
      "note": {
        "class": "claim",
        "aliases": [
          "剖析",
          "思考",
          "analysis",
          "reflection",
          "insight",
          "hypothesis"
        ],
        "label": {
          "zh": "剖析",
          "en": "Note"
        }
      },
      "option": {
        "class": "option",
        "aliases": [
          "备选",
          "方案",
          "workaround",
          "draft"
        ],
        "label": {
          "zh": "备选",
          "en": "Option"
        },
        "maturity": "draft"
      },
      "outcome": {
        "class": "outcome",
        "aliases": [
          "结果",
          "里程碑",
          "milestone",
          "result"
        ],
        "label": {
          "zh": "结果",
          "en": "Outcome"
        }
      },
      "principle": {
        "class": "principle",
        "aliases": [
          "准则",
          "原则",
          "规范",
          "铁律",
          "guideline",
          "mindset",
          "framework",
          "wisdom"
        ],
        "label": {
          "zh": "准则",
          "en": "Principle"
        }
      },
      "question": {
        "class": "question",
        "aliases": [
          "问题",
          "存疑",
          "doubt"
        ],
        "label": {
          "zh": "问题",
          "en": "Question"
        },
        "maturity": "draft"
      },
      "定论": {
        "class": "decision",
        "aliases": [
          "真相",
          "verdict"
        ],
        "label": {
          "zh": "定论",
          "en": "Verdict"
        }
      },
      "推论": {
        "class": "claim",
        "aliases": [
          "归因",
          "机制",
          "猜想"
        ],
        "label": {
          "zh": "推论",
          "en": "Inference"
        }
      },
      "核查路径": {
        "class": "option",
        "aliases": [
          "取证方案",
          "lead"
        ],
        "label": {
          "zh": "核查路径",
          "en": "Lead"
        },
        "maturity": "draft"
      },
      "模型": {
        "class": "principle",
        "aliases": [
          "定律",
          "model"
        ],
        "label": {
          "zh": "模型",
          "en": "Model"
        }
      },
      "求真命题": {
        "class": "goal",
        "aliases": [
          "调查目标"
        ],
        "label": {
          "zh": "调查目标",
          "en": "Scope"
        }
      },
      "疑点": {
        "class": "question",
        "aliases": [
          "盲点",
          "反例",
          "anomaly"
        ],
        "label": {
          "zh": "疑点",
          "en": "Doubt"
        },
        "maturity": "draft"
      },
      "线索": {
        "class": "evidence",
        "aliases": [
          "实证",
          "证据",
          "史料",
          "clue"
        ],
        "label": {
          "zh": "线索",
          "en": "Clue"
        }
      },
      "证伪结果": {
        "class": "outcome",
        "aliases": [
          "证伪",
          "核实结果"
        ],
        "label": {
          "zh": "核实结果",
          "en": "Finding"
        }
      }
    },
    "status_labels": {
      "goal": {
        "falsified": {
          "zh": "已放弃",
          "en": "Abandoned"
        }
      }
    },
    "structuring_guide": {
      "zh": "将深度背调、尽职调查或求真考证归入以下节点：\n- [线索] / [实证] / [证据] (evidence): 一手访谈、报告、档案与原始事实。\n- [推论] / [归因] (claim): 由线索推导出的因果机制与假说。\n- [疑点] / [盲点] (question): 前后矛盾的破绽或待补齐的信息缺口。\n- [核查路径] (option): 备选取证方向或交叉核验方案。\n- [定论] (decision): 交叉验证后采信的判断与裁定。\n- [结果] / [证伪] (outcome): 核查落地后的实际发现与证伪结果。\n- [求真命题] (goal): 本次调查要查清的核心目标。\n- [模型] / [定律] (principle): 可复用的领域识别模型与避坑铁律（存入 principles/*.md）。\n",
      "en": "Structure due diligence and investigative research into semantic nodes:\n- [clue] (evidence): primary documents, interviews, and hard facts.\n- [claim] (claim): causal mechanisms and hypotheses inferred from clues.\n- [anomaly] (question): contradictions, gaps, and open doubts.\n- [lead] (option): candidate verification paths to pursue.\n- [verdict] (decision): corroborated conclusions and decisions.\n- [outcome] (outcome): verification findings and disproven claims.\n- [goal] (goal): core investigative question or objective.\n- [model] (principle): reusable mental models distilled into principles/*.md.\n"
    },
    "read_only_newer_schema": false
  },
  {
    "schema": 1,
    "id": "knowledge_inquiry",
    "name": {
      "zh": "格物致知 · 读书与思想碰撞",
      "en": "Reading & Philosophical Inquiry"
    },
    "description": {
      "zh": "连接阅读摘录与人生见闻，记录跨书思辨、旧知证伪迭代与个人底层通识。",
      "en": "Connect book excerpts with lived observations, cross-book dialectics, and enduring wisdom."
    },
    "entity_label": {
      "zh": "作者/著作/核心命题",
      "en": "Author / Work / Thesis"
    },
    "classes": [
      "evidence",
      "claim",
      "question",
      "option",
      "decision",
      "outcome",
      "goal",
      "principle"
    ],
    "kinds": {
      "decision": {
        "class": "decision",
        "aliases": [
          "决策",
          "决定",
          "定夺",
          "conclusion",
          "practice"
        ],
        "label": {
          "zh": "决策",
          "en": "Decision"
        }
      },
      "fact": {
        "class": "evidence",
        "aliases": [
          "事实",
          "记录",
          "event",
          "trigger",
          "incident",
          "metric"
        ],
        "label": {
          "zh": "事实",
          "en": "Fact"
        }
      },
      "goal": {
        "class": "goal",
        "aliases": [
          "目标",
          "诉求",
          "objective"
        ],
        "label": {
          "zh": "目标",
          "en": "Goal"
        }
      },
      "idea": {
        "class": "claim",
        "aliases": [
          "灵感",
          "闪念",
          "impulse",
          "spark"
        ],
        "label": {
          "zh": "灵感",
          "en": "Idea"
        },
        "maturity": "draft"
      },
      "note": {
        "class": "claim",
        "aliases": [
          "剖析",
          "思考",
          "analysis",
          "reflection",
          "insight",
          "hypothesis"
        ],
        "label": {
          "zh": "剖析",
          "en": "Note"
        }
      },
      "option": {
        "class": "option",
        "aliases": [
          "备选",
          "方案",
          "workaround",
          "draft"
        ],
        "label": {
          "zh": "备选",
          "en": "Option"
        },
        "maturity": "draft"
      },
      "outcome": {
        "class": "outcome",
        "aliases": [
          "结果",
          "里程碑",
          "milestone",
          "result"
        ],
        "label": {
          "zh": "结果",
          "en": "Outcome"
        }
      },
      "principle": {
        "class": "principle",
        "aliases": [
          "准则",
          "原则",
          "规范",
          "铁律",
          "guideline",
          "mindset",
          "framework",
          "wisdom"
        ],
        "label": {
          "zh": "准则",
          "en": "Principle"
        }
      },
      "question": {
        "class": "question",
        "aliases": [
          "问题",
          "疑点",
          "doubt"
        ],
        "label": {
          "zh": "问题",
          "en": "Question"
        },
        "maturity": "draft"
      },
      "存疑": {
        "class": "question",
        "label": {
          "zh": "存疑",
          "en": "Open Question"
        },
        "maturity": "draft"
      },
      "思辨": {
        "class": "claim",
        "aliases": [
          "洞见",
          "dialectic"
        ],
        "label": {
          "zh": "思辨",
          "en": "Dialectic"
        }
      },
      "摘录": {
        "class": "evidence",
        "aliases": [
          "见闻",
          "excerpt"
        ],
        "label": {
          "zh": "摘录",
          "en": "Excerpt"
        }
      },
      "新解": {
        "class": "decision",
        "aliases": [
          "定论",
          "synthesis"
        ],
        "label": {
          "zh": "新解",
          "en": "Synthesis"
        }
      },
      "研读主题": {
        "class": "goal",
        "aliases": [
          "母题追问"
        ],
        "label": {
          "zh": "研读主题",
          "en": "Inquiry Goal"
        }
      },
      "视角": {
        "class": "option",
        "aliases": [
          "解读备选",
          "lens"
        ],
        "label": {
          "zh": "视角",
          "en": "Lens"
        },
        "maturity": "draft"
      },
      "践行": {
        "class": "outcome",
        "aliases": [
          "印证"
        ],
        "label": {
          "zh": "印证",
          "en": "Application"
        }
      },
      "通识": {
        "class": "principle",
        "aliases": [
          "母题"
        ],
        "label": {
          "zh": "通识",
          "en": "Wisdom"
        }
      }
    },
    "status_labels": {
      "goal": {
        "falsified": {
          "zh": "已放弃",
          "en": "Abandoned"
        }
      }
    },
    "structuring_guide": {
      "zh": "将读书札记、跨书思辨与认知迭代归入以下节点：\n- [摘录] / [见闻] / [excerpt] (evidence): 书籍原典摘录、一手观察或史实。\n- [思辨] / [洞见] (claim): 跨文本的观点碰撞、论证与批判审视。\n- [存疑] (question): 尚未想通的追问或逻辑张力。\n- [视角] (option): 备选解释框架或思想实验。\n- [新解] / [synthesis] (decision): 打破旧知后确立的阶段性新解。\n- [印证] / [结果] (outcome): 新解在现实或后续阅读中的印证结果。\n- [研读主题] (goal): 本轮主题阅读想要攻克的命题。\n- [通识] / [母题] (principle): 跨领域复用的底层通识（存入 principles/*.md）。\n",
      "en": "Organize reading notes and philosophical inquiry into semantic nodes:\n- [excerpt] (evidence): primary passages, citations, and observations.\n- [dialectic] (claim): cross-book arguments, critiques, and insights.\n- [question] (question): open tensions and unresolved inquiries.\n- [lens] (option): alternative interpretive lenses.\n- [synthesis] (decision): synthesized positions after testing prior beliefs.\n- [outcome] (outcome): real-world or subsequent reading confirmation.\n- [goal] (goal): overarching inquiry theme.\n- [wisdom] (principle): enduring cross-domain mental models in principles/*.md.\n"
    },
    "read_only_newer_schema": false
  },
  {
    "schema": 1,
    "id": "narrative_engine",
    "name": {
      "zh": "造物叙事 · 故事与世界观构建",
      "en": "Narrative Engine · Story & Worldbuilding"
    },
    "description": {
      "zh": "编织小说传记与多线剧本大纲，追踪人物动机、伏笔回收与平行结局推演。",
      "en": "Weave multi-thread stories and world lore, tracking character motives, foreshadowing, and payoffs."
    },
    "entity_label": {
      "zh": "登场角色/阵营/地点",
      "en": "Character / Faction / Location"
    },
    "classes": [
      "evidence",
      "claim",
      "question",
      "option",
      "decision",
      "outcome",
      "goal",
      "principle"
    ],
    "kinds": {
      "decision": {
        "class": "decision",
        "aliases": [
          "决策",
          "决定",
          "定夺",
          "conclusion",
          "practice"
        ],
        "label": {
          "zh": "决策",
          "en": "Decision"
        }
      },
      "fact": {
        "class": "evidence",
        "aliases": [
          "事实",
          "记录",
          "event",
          "trigger",
          "incident",
          "metric"
        ],
        "label": {
          "zh": "事实",
          "en": "Fact"
        }
      },
      "goal": {
        "class": "goal",
        "aliases": [
          "目标",
          "诉求",
          "objective"
        ],
        "label": {
          "zh": "目标",
          "en": "Goal"
        }
      },
      "idea": {
        "class": "claim",
        "aliases": [
          "灵感",
          "闪念",
          "impulse",
          "spark"
        ],
        "label": {
          "zh": "灵感",
          "en": "Idea"
        },
        "maturity": "draft"
      },
      "note": {
        "class": "claim",
        "aliases": [
          "剖析",
          "思考",
          "analysis",
          "reflection",
          "insight",
          "hypothesis"
        ],
        "label": {
          "zh": "剖析",
          "en": "Note"
        }
      },
      "option": {
        "class": "option",
        "aliases": [
          "备选",
          "方案",
          "workaround",
          "draft"
        ],
        "label": {
          "zh": "备选",
          "en": "Option"
        },
        "maturity": "draft"
      },
      "outcome": {
        "class": "outcome",
        "aliases": [
          "结果",
          "里程碑",
          "milestone",
          "result"
        ],
        "label": {
          "zh": "结果",
          "en": "Outcome"
        }
      },
      "principle": {
        "class": "principle",
        "aliases": [
          "准则",
          "原则",
          "规范",
          "铁律",
          "guideline",
          "mindset",
          "framework",
          "wisdom"
        ],
        "label": {
          "zh": "准则",
          "en": "Principle"
        }
      },
      "question": {
        "class": "question",
        "aliases": [
          "问题",
          "疑点",
          "存疑",
          "doubt"
        ],
        "label": {
          "zh": "问题",
          "en": "Question"
        },
        "maturity": "draft"
      },
      "人物抉择": {
        "class": "decision",
        "aliases": [
          "转折抉择",
          "choice"
        ],
        "label": {
          "zh": "人物抉择",
          "en": "Choice"
        }
      },
      "伏笔": {
        "class": "claim",
        "aliases": [
          "暗线",
          "clue",
          "foreshadow",
          "thread"
        ],
        "label": {
          "zh": "伏笔",
          "en": "Foreshadow"
        }
      },
      "动机": {
        "class": "goal",
        "aliases": [
          "执念",
          "叙事目标",
          "motive"
        ],
        "label": {
          "zh": "动机",
          "en": "Motive"
        }
      },
      "名场面": {
        "class": "outcome",
        "aliases": [
          "回收",
          "scene",
          "payoff"
        ],
        "label": {
          "zh": "名场面",
          "en": "Payoff"
        }
      },
      "悬念": {
        "class": "question",
        "aliases": [
          "未解之谜",
          "mystery"
        ],
        "label": {
          "zh": "悬念",
          "en": "Mystery"
        },
        "maturity": "draft"
      },
      "法则": {
        "class": "principle",
        "aliases": [
          "世界法则",
          "world_lore",
          "theme"
        ],
        "label": {
          "zh": "法则",
          "en": "World Lore"
        }
      },
      "脑洞": {
        "class": "option",
        "aliases": [
          "废案",
          "支线草稿"
        ],
        "label": {
          "zh": "脑洞",
          "en": "Draft"
        },
        "maturity": "draft"
      },
      "设定": {
        "class": "evidence",
        "aliases": [
          "正史",
          "人物小传",
          "canon",
          "bio"
        ],
        "label": {
          "zh": "设定",
          "en": "Canon"
        }
      }
    },
    "status_labels": {
      "evidence": {
        "falsified": {
          "zh": "吃书作废",
          "en": "Retconned"
        }
      },
      "goal": {
        "falsified": {
          "zh": "执念破灭",
          "en": "Thwarted"
        }
      }
    },
    "structuring_guide": {
      "zh": "将小说大纲、人物命运与世界观设定归入以下节点：\n- [设定] / [正史] / [人物小传] / [canon] (evidence): 已锁定的背景正史、人物前史与时空坐标。\n- [伏笔] / [暗线] / [foreshadow] (claim): 埋下的悬念线索与暗线铺垫。\n- [悬念] (question): 尚未揭示的谜团或叙事疑问。\n- [脑洞] / [draft] (option): 备选剧情走向或支线草稿。\n- [人物抉择] / [decision] (decision): 角色在关键关头做出的取舍。\n- [名场面] / [回收] / [scene] / [payoff] (outcome): 高潮章节落地事件与伏笔回收。\n- [动机] / [motive] (goal): 角色的核心执念或章节叙事目标。\n- [法则] / [world_lore] (principle): 世界观底层铁律与主题母题（存入 principles/*.md）。\n",
      "en": "Structure story arcs, character choices, and worldbuilding into semantic nodes:\n- [canon] / [bio] (evidence): established lore, character backstories, and timeline facts.\n- [foreshadow] / [thread] (claim): planted setups and narrative threads.\n- [mystery] (question): open narrative mysteries.\n- [draft] (option): alternate plot branches and brainstorms.\n- [choice] (decision): pivotal character choices.\n- [scene] / [payoff] (outcome): key scenes and resolved payoffs.\n- [motive] (goal): character motivations and arc objectives.\n- [world_lore] / [theme] (principle): world rules and core themes in principles/*.md.\n"
    },
    "read_only_newer_schema": false
  },
  {
    "schema": 1,
    "id": "adr_architect",
    "name": {
      "zh": "系统架构 · 决策与排障复盘",
      "en": "System Architecture · ADR & Root-Cause"
    },
    "description": {
      "zh": "梳理系统架构选型（ADR）、线上故障根因排查（RCA）与性能演进；当压测或故障推翻早期假设时，自动预警下游决议。",
      "en": "Track architectural decisions (ADRs), benchmarks, and incident root-cause analysis with stale cascades."
    },
    "entity_label": {
      "zh": "服务/模块/指标",
      "en": "Service / Module / Metric"
    },
    "classes": [
      "evidence",
      "claim",
      "question",
      "option",
      "decision",
      "outcome",
      "goal",
      "principle"
    ],
    "kinds": {
      "SLO": {
        "class": "goal",
        "aliases": [
          "性能目标"
        ],
        "label": {
          "zh": "SLO",
          "en": "SLO"
        }
      },
      "decision": {
        "class": "decision",
        "aliases": [
          "决策",
          "决定",
          "定夺",
          "conclusion",
          "practice"
        ],
        "label": {
          "zh": "决策",
          "en": "Decision"
        }
      },
      "fact": {
        "class": "evidence",
        "aliases": [
          "事实",
          "记录",
          "event",
          "trigger",
          "incident",
          "metric"
        ],
        "label": {
          "zh": "事实",
          "en": "Fact"
        }
      },
      "goal": {
        "class": "goal",
        "aliases": [
          "目标",
          "诉求",
          "objective"
        ],
        "label": {
          "zh": "目标",
          "en": "Goal"
        }
      },
      "idea": {
        "class": "claim",
        "aliases": [
          "灵感",
          "闪念",
          "impulse",
          "spark"
        ],
        "label": {
          "zh": "灵感",
          "en": "Idea"
        },
        "maturity": "draft"
      },
      "note": {
        "class": "claim",
        "aliases": [
          "剖析",
          "思考",
          "analysis",
          "reflection",
          "insight",
          "hypothesis"
        ],
        "label": {
          "zh": "剖析",
          "en": "Note"
        }
      },
      "option": {
        "class": "option",
        "aliases": [
          "备选",
          "方案",
          "workaround",
          "draft"
        ],
        "label": {
          "zh": "备选",
          "en": "Option"
        },
        "maturity": "draft"
      },
      "outcome": {
        "class": "outcome",
        "aliases": [
          "结果",
          "里程碑",
          "milestone",
          "result"
        ],
        "label": {
          "zh": "结果",
          "en": "Outcome"
        }
      },
      "principle": {
        "class": "principle",
        "aliases": [
          "准则",
          "原则",
          "规范",
          "铁律",
          "guideline",
          "mindset",
          "framework",
          "wisdom"
        ],
        "label": {
          "zh": "准则",
          "en": "Principle"
        }
      },
      "question": {
        "class": "question",
        "aliases": [
          "问题",
          "疑点",
          "存疑",
          "doubt"
        ],
        "label": {
          "zh": "问题",
          "en": "Question"
        },
        "maturity": "draft"
      },
      "修复": {
        "class": "outcome",
        "aliases": [
          "上线",
          "fix"
        ],
        "label": {
          "zh": "修复",
          "en": "Fix"
        }
      },
      "决议": {
        "class": "decision",
        "aliases": [
          "adr"
        ],
        "label": {
          "zh": "决议",
          "en": "Decision"
        }
      },
      "排查": {
        "class": "question",
        "aliases": [
          "probe"
        ],
        "label": {
          "zh": "排查",
          "en": "Probe"
        },
        "maturity": "draft"
      },
      "权宜": {
        "class": "option",
        "aliases": [
          "选型备选",
          "alternative"
        ],
        "label": {
          "zh": "权宜",
          "en": "Workaround"
        },
        "maturity": "draft"
      },
      "根因": {
        "class": "claim",
        "aliases": [
          "假说",
          "推演",
          "root_cause"
        ],
        "label": {
          "zh": "根因",
          "en": "Root Cause"
        }
      },
      "现象": {
        "class": "evidence",
        "aliases": [
          "指标",
          "故障",
          "symptom"
        ],
        "label": {
          "zh": "现象",
          "en": "Incident"
        }
      },
      "红线": {
        "class": "principle",
        "aliases": [
          "架构规范",
          "invariant"
        ],
        "label": {
          "zh": "红线",
          "en": "Guideline"
        }
      }
    },
    "status_labels": {
      "goal": {
        "falsified": {
          "zh": "已放弃",
          "en": "Abandoned"
        }
      }
    },
    "structuring_guide": {
      "zh": "将系统架构选型（ADR）与线上故障复盘（RCA）归入以下节点：\n- [现象] / [指标] / [故障] / [metric] / [incident] (evidence): 压测数据、监控告警与故障现象。\n- [根因] / [假说] / [hypothesis] (claim): 根因定位、瓶颈归因与架构推演。\n- [排查] / [probe] (question): 待验证的排查点与未知项。\n- [权宜] / [workaround] (option): 架构备选方案或临时止血手段。\n- [决议] / [decision] (decision): 正式敲定的架构选型或改造决议。\n- [修复] / [里程碑] / [milestone] (outcome): 修复上线效果与实测指标结果。\n- [SLO] / [goal] (goal): 可用性、延迟或容量目标。\n- [红线] / [规范] / [guideline] (principle): 团队长期遵守的架构规范（存入 principles/*.md）。\n",
      "en": "Structure ADRs and incident postmortems into semantic nodes:\n- [metric] / [incident] (evidence): benchmarks, telemetry, and symptoms.\n- [hypothesis] / [root_cause] (claim): root-cause analysis and architectural theses.\n- [probe] (question): open diagnostic questions.\n- [workaround] / [alternative] (option): candidate designs or temporary mitigations.\n- [decision] / [adr] (decision): committed architectural decisions.\n- [fix] / [milestone] (outcome): rollout results and verified post-fix metrics.\n- [slo] (goal): latency, reliability, or capacity targets.\n- [guideline] (principle): architectural invariants stored in principles/*.md.\n"
    },
    "read_only_newer_schema": false
  }
];
