const number = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const duration = ms => ms < 1000 ? number.format(ms) + " 毫秒" :
  ms < 60000 ? number.format(ms / 1000) + " 秒" : number.format(ms / 60000) + " 分钟";
const percentage = value => number.format(value * 100) + "%";
const count = value => number.format(value) + " 次";
const rows = [
  ["平均完成时间", "completionMs", duration],
  ["平均主控介入", "controllerActions", count],
  ["平均成员提问", "questions", count],
  ["人工批准扩写", "manualGrants", count],
  ["自动登记写入", "automaticGrants", count],
  ["成员并发占比（估算）", "parallelShare", percentage],
  ["平均前置等待", "dependencyMs", duration],
  ["返工率", "reworkRate", percentage],
  ["验证证据失效", "invalidated", count],
];
const scopeRows = [
  ["登记请求", "attempts", count],
  ["登记失败", "failures", count],
  ["失败后重试", "retries", count],
  ["等待文件释放", "waiting", count],
  ["人工接管范围", "takeovers", count],
];
const reasons = {
  policy: "授权或受保护路径", ownership: "文件归属或交付版本", baseline: "基线或取红",
  conflict: "并发冲突或在途作业", frozen: "检查已冻结", arguments: "路径或登记参数",
  other: "其他", suspension: "补票临时让读", foreign: "确认票外归属", realign: "重新对齐取红基线",
  writes: "调整写集", reads: "调整读集", inactive: "未准入或已停写",
};

function el(tag, text) {
  const element = document.createElement(tag);
  if (text != null) element.textContent = text;
  return element;
}

function notes(title, lines) {
  const details = el("details");
  details.append(el("summary", title));
  for (const line of lines) details.append(el("p", line));
  return details;
}

function metricsTable(modes, measures, totals = []) {
  const table = el("table");
  const head = table.createTHead().insertRow();
  for (const label of ["指标", "默认模式", "测试模式"]) head.append(el("th", label));
  const body = table.createTBody();
  for (const [label, key] of totals) {
    const row = body.insertRow();
    row.append(el("th", label));
    for (const mode of modes) row.insertCell().textContent = mode[key] + " 张";
  }
  for (const [label, key, format] of measures) {
    const row = body.insertRow();
    row.append(el("th", label));
    for (const mode of modes) {
      const { value, tickets } = mode[key];
      const cell = row.insertCell();
      cell.textContent = value === null ? "未测" : format(value);
      if (tickets) cell.append(el("small", `（${tickets}）`));
    }
  }
  return table;
}

export function comparisonPanel(comparison, project) {
  const panel = el("div");
  panel.className = "mode-report";
  const modes = [comparison.standard, comparison.test];
  panel.append(
    el("p", `新需求使用${project.testMode ? "测试" : "默认"}模式。已有需求和补票保持原模式。测试模式支持动态登记文件、接口契约和项目经验，仍会修改真实项目。`),
    el("p", "交付指标统计本项目已汇总或已验收的实施票。括号内为各项样本票数。"),
    metricsTable(modes, rows, [["已汇总或已验收", "completed"], ["待完成", "pending"]]),
  );
  if (modes.every(mode => mode.scopeActivity)) {
    const activity = modes.map(mode => mode.scopeActivity);
    panel.append(el("h3", "范围登记与接管"), el("p", "含在途票。登记仅统计有预授权的开发票，接管统计两种模式下的实施票。"),
      metricsTable(activity,scopeRows));
    for (const [index, stats] of activity.entries()) {
      const label = index ? "测试模式" : "默认模式";
      if (stats.partialTickets) panel.append(el("p", `${label}有 ${stats.partialTickets} 张旧票仅记录了升级后的操作。`));
      for (const [name,groups] of [["登记失败", stats.failureReasons], ["人工接管", stats.takeoverReasons]]) {
        const details = Object.entries(groups).sort((a,b)=>b[1]-a[1])
          .map(([key,total])=>`${reasons[key] ?? "其他"} ${count(total)}`);
        if (details.length) panel.append(el("p", `${label} · ${name}原因　${details.join("、")}`));
      }
    }
  }
  panel.append(notes("查看统计口径", [
    "排除只读、已释放、已放弃和已替代的任务。旧票记入默认模式，缺少记录的指标不参与计算。任务规模、风险和团队人数可能不同，请结合样本量判断。",
    "完成时间从首次准入到首次汇总。前置等待只统计存在依赖的票，按每票累计等待时长取平均。",
    "主控介入按已记录的管理操作计数。提问来自开发和审查。人工扩写与自动登记分别累计操作次数。",
    "登记请求按责任开发的操作编号去重。登记失败后同票用新编号再次登记，计一次重试。主控接管或答复后系统自动登记会结束本次重试。等待释放单列。同一编号重放保留首次失败，不重复计数。",
    "接管按主控实际调整读写范围、确认归属、手动对齐取红基线或临时让读的操作计数。原因取自操作类型，同一次处理多条路径只计一次。主控答复后系统自动登记不计人工接管。",
    "成员并发占比为至少两名开发的工作时间重叠占比。按首次送达到最近一次交付的时间段估算，包含暂停和等待。分母为这些时间段的并集。",
    "返工率为明确发起过返工的票数占比。失效按已标记失效的检查作业累计，同一批次在本组只计一次。",
  ]));
  if (project.testMode) {
    const status = { pending: "待验证", verified: "已验证", retired: "已失效" };
    if (project.lessons?.length) panel.append(notes("近期项目经验", project.lessons.map(item =>
      [status[item.status] ?? item.status, item.ticketKey, item.title].filter(Boolean).join(" · "))));
    if (project.interfaceContracts?.length) panel.append(notes("近期接口契约", project.interfaceContracts.map(item =>
      `${item.key} · 版本 ${item.version} · ${item.provider} → ${item.consumers.join("、")} · 联合验证 ${item.integration}`)));
  }
  return panel;
}
