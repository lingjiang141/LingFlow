const labels={
  "waiting-user":"待本人确认", deferred:"已暂缓", restricted:"已限制", paused:"已暂停",
  "assignment-changed":"责任已变", submitting:"等待宿主回执", denied:"宿主已拒绝",
  failed:"执行失败", unknown:"结果待核对",
};
const modes=[["ask","每次确认"],["allow","后续同类测试可申请"],["headless","仅无窗口"]];
const scope="仅限显示游戏窗口、截取游戏视口、游戏进程内操作及帧率测量。禁止截桌面、系统级输入、读取玩家存档及操作其他应用。宿主仍须独立审批。";

export function approvalPanel(container,{node,button,api,call,refresh,detail}) {
  let last;
  function preference(project) {
    let pref=project.screenPreference;
    const box=node("section",undefined,"screen-policy");
    const title=node("strong","本项目的游戏屏幕验证");
    const select=node("select");
    select.setAttribute("aria-label",title.textContent);
    for (const [value,text] of modes) select.add(new Option(text,value));
    select.value=pref?.mode??"ask";
    const save=button("保存偏好",async()=>{
      save.disabled=select.disabled=true;
      try {
        pref=await call("setScreenPreference",{projectId:project.id,expectedVersion:pref?.version??0,mode:select.value});
        await refresh();
        save.textContent="已保存";
      } catch (error) { save.disabled=false; throw error; }
      finally { select.disabled=false; }
    });
    select.onchange=()=>{ save.disabled=false; save.textContent="保存偏好"; };
    box.append(title,node("p",scope+" 仅无窗口会限制新启动的后台检查，不中止在途进程。旧证据和冻结限制保留。","muted"),select,save);
    return box;
  }
  function row(item) {
    const {id,projectId,taskId,generation,preferenceVersion}=item;
    const target={id,projectId,taskId,generation,preferenceVersion};
    const box=node("article",undefined,"approval-item");
    const heading=node("strong",item.project+" · "+(item.ticketKey??"")+" "+item.title);
    const status=node("span",labels[item.state]??item.state,"approval-status");
    box.append(status,heading,node("p",item.member+(item.connected?"":"（会话未连接）")+" · "+item.operation+" · "+item.scope));
    box.append(node("p","成员报告 · "+item.reason,"muted"),node("p",item.next));
    const details=node("details");
    details.append(node("summary","原票 "+taskId));
    const actions=node("div",undefined,"approval-actions");
    if (item.canAct) {
      const copy=button("复制确认文本",async()=>{
        try { await navigator.clipboard.writeText(item.confirmation); copy.textContent="已复制，请本人核对"; }
        catch { details.open=true; copy.textContent="请手动复制下方文本"; }
      });
      const open=button("前往确认",async()=>{
        open.disabled=true;
        try {
          const response=await api("open-approval",target);
          if (!response.preview) return;
          const original=node("pre",response.originalText);
          const present=button("在宿主中确认",async()=>{
            present.disabled=true;
            try {
              await api("present-approval",{...target,preview:response.preview});
              await refresh();
            } finally { present.disabled=false; }
          },"primary");
          native.replaceChildren(node("strong","宿主原始请求 · 到期 "+new Date(response.expiresAt).toLocaleString()),original,present);
        } catch (error) { details.open=true; throw error; }
        finally { open.disabled=false; }
      },"primary");
      const native=node("div");
      box.append(native);
      details.append(node("p","仅供你核对并亲自发送。复制或打开会话不会授权。"),node("p",item.confirmation));
      if (item.threadLink) details.append(node("code",item.threadLink));
      actions.append(open,copy);
    }
    if (item.canAct || ["deferred","denied","failed"].includes(item.state)) {
      const defer=button(item.canAct?"暂不执行":item.state==="deferred"?"继续确认":"重新核对",async()=>{
        defer.disabled=true;
        try { await call("deferApproval",{...target,defer:item.canAct}); await refresh(); }
        finally { defer.disabled=false; }
      });
      actions.append(defer);
    }
    actions.append(button("查看原票",()=>detail(taskId)));
    box.append(actions);
    if (item.canAct) box.append(details);
    return box;
  }
  return {preference,render(project){
    const items=project?.pendingApprovals??[], key=JSON.stringify(items);
    if (last===key) return;
    last=key;
    container.hidden=!items.length;
    container.replaceChildren(...items.map(row));
  }};
}
