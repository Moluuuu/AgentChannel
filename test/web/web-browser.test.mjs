import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { Channel } from '../../src/core/channel.mjs';
import { registerProject } from '../../src/core/registry.mjs';
import { createWebServer } from '../../src/web/server.mjs';
import { DesktopState } from '../../src/adapters/codex-desktop/relay.mjs';

const driver=process.env.AGENT_CHANNEL_TEST_PLAYWRIGHT;
test('Dashboard shows the correct project, work, task history and individual receipts at both widths',
  {skip:!driver,timeout:50000},async t=>{
  const {chromium}=createRequire(import.meta.url)(driver);
  const base=mkdtempSync(join(tmpdir(),'ac-view-'));
  const state=new DesktopState(base);
  const server=createWebServer({hubRoot:base,desktop:state});
  let browser;
  t.after(async()=>{
    await browser?.close();
    server.endStreams();
    if (server.listening) await new Promise(resolve=>server.close(resolve));
    state.close();
    rmSync(base,{recursive:true,force:true});
  });
  const root=join(base,'blue');
  mkdirSync(root);
  const project=registerProject(base,root,'设计协作组');
  const other=registerProject(base,base,'文档站');
  const legacyRoot=join(base,'legacy');
  mkdirSync(legacyRoot);
  const legacy=registerProject(base,legacyRoot,'历史协作组');
  const history=new Channel(legacyRoot);
  try {
    const leader=history.connect({provider:'pi',role:'leader',sessionId:'lead',sessionName:'Lead'});
    const worker=history.connect({provider:'pi',role:'worker',sessionId:'worker',sessionName:'Reviewer'});
    for (const outcome of ['completed','blocked']) {
      history.send(leader.owner,{toSession:worker.memberId,kind:'request',key:outcome,
        taskId:'legacy-'+outcome,subject:'检查草稿 '+outcome,body:'确认信息'});
      const msg=history.receive(worker.owner);
      history.reply(worker.owner,msg.id,msg.lease_token,{body:'回复正文 '+outcome,outcome});
      const reply=history.receive(leader.owner);
      history.ack(leader.owner,reply.id,reply.lease_token);
    }
    history.disconnect(worker.owner);
  } finally { history.close(); }
  const report=[
    '已完成移动端表单的第一轮核对，接口与字段映射已同步。请在发布前确认两处必填项及旧版数据展示方式。',
    '', '## 一、字段校验与提交规则',
    '- **可编辑字段**：岗位、部门、入职日期和联系人。', '- **只读字段**：系统编号、申请时间及处理人。',
    '- **接口参数**：使用 `departmentId` 和 `positionId`，空值保留原样。',
    '', '## 二、检查结果', '| 项目 | 状态 | 备注 |','|---|---|---|','| 输入校验 | 已通过 | 空值校验正常 |',
    '| 历史记录 | 待确认 | 部门字段可能为空 |','', '> 仅复核表单配置，未提交任何业务数据。',
    '', '### 示例','```json','{"ok": true}','```','<img src=x onerror=alert(1)>','`'+'A'.repeat(120)+'`',
  ].join('\n');
  let sendFollowup;
  const c=new Channel(root);
  try {
    const connect=(role,provider,sessionName,model)=>c.connect({role,provider,sessionName,sessionId:sessionName,model});
    const l=connect('leader','codex','Morgan','gpt-5');
    const w=connect('worker','pi','Lin','sonnet');
    const x=connect('worker','codex','Iris','gpt-5');
    const make=(title,extra={})=>c.tasks.command(l.owner,{action:'create',title,body:'详细需求 '+title,
      key:title,worker:w.memberId,...extra});
    const decide=(id,action)=>{
      const {revision,message,attempt}=c.tasks.show(id);
      c.tasks.command(l.owner,{id,action,revision,message,attempt,reason:'调整范围'});
    };
    const done=make('完成图标设计');
    const draft=c.receive(w.owner);
    c.reply(w.owner,draft.id,draft.lease_token,{body:'已提供稿件',outcome:'completed'});
    decide(done.id,'accept');
    decide(make('移除旧方案').id,'cancel');
    const a=make('整理组件清单');
    make('页面可访问性检查',{parent:a.id,worker:x.memberId});
    make('复核发布说明',{dependencies:[a.id]});
    const msg=c.receive(w.owner);
    c.tasks.command(w.owner,{action:'progress',progress:65,direction:'核对表单与按钮',id:a.id,
      message:msg.id,attempt:1,revision:2},msg.lease_token);
    const child=c.receive(x.owner);
    c.reply(x.owner,child.id,child.lease_token,{body:'已通过自动检查',outcome:'completed'});
    c.broadcast(l.owner,{key:'all',subject:'评审时间',body:'周四上午'});
    const notice=c.receive(x.owner);
    c.markRead(x.owner,notice.id,notice.lease_token);
    c.ack(x.owner,notice.id,notice.lease_token);
    c.send(w.owner,{toSession:l.memberId,kind:'notice',key:'report',subject:'移动端表单 · 第一轮核对结果',body:report});
    sendFollowup=key=>{
      const channel=new Channel(root);
      try { channel.send(w.owner,{toSession:l.memberId,kind:'notice',key,subject:key,body:'有新的进展'}); }
      finally { channel.close(); }
    };
  } finally { c.close(); }
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  browser=await chromium.launch({executablePath:process.env.AGENT_CHANNEL_TEST_CHROMIUM});
  for (const width of [1440,390]) {
    const page=await browser.newPage({viewport:{width,height:900}});
    page.setDefaultTimeout(5000);
    const errors=[];
    page.on('pageerror',e=>errors.push(e.message));
    const shot=async name=>{
      assert.equal(await page.locator('#timeline-wrap').evaluate(node=>node.scrollWidth<=node.clientWidth+1),true,name+' overflow '+width);
      if (process.env.AGENT_CHANNEL_TEST_SCREENSHOTS)
        await page.screenshot({path:join(process.env.AGENT_CHANNEL_TEST_SCREENSHOTS,name+width+'.png')});
    };
    await page.goto('http://127.0.0.1:'+server.address().port);
    await page.selectOption('#project-select',project.id);
    await page.locator('.person-line').first().waitFor();
    await shot('overview');
    assert.equal(await page.innerText('.ring strong'),'25%');
    assert.match(await page.innerText('.team'),/执行中 65% · 核对表单与按钮/);
    await page.click('.legend-row[data-tone="working"]');
    assert.match(await page.innerText('.breakdown'),/整理组件清单/);
    await page.click('.issue.review');
    await page.getByText('已通过自动检查',{exact:true}).waitFor();
    await page.click('[data-mode=tasks]');
    await page.waitForSelector('.work-board');
    await shot('board');
    await page.getByRole('button',{name:'任务树',exact:true}).click();
    await page.click('.task-tree .task-tree .task-row');
    await page.click('.task-info summary');
    assert.match(await page.innerText('.task-info'),/父任务.*整理组件清单/);
    await shot('detail');
    await page.click('[data-mode=room]');
    await page.click('.broadcast-row .receipt-button');
    assert.match(await page.innerText('#inspector-content'),/逐人回执[\s\S]*未读/);
    await page.click('#close-details');
    await page.click('#member-list button >> nth=0');
    assert.match(await page.innerText('#timeline'),/详细需求/);
    const row=page.locator('.message-row').filter({hasText:'第一轮核对结果'});
    assert.equal(await row.locator('.preview').count(),1);
    await row.locator('.expand-message').click();
    await row.locator('h3').first().waitFor();
    assert.equal(await row.locator('li strong').count(),3);
    assert.equal(await row.locator('td').count(),6);
    assert.equal(await row.locator('img').count(),0);
    await shot('report');
    const top=async()=>row.evaluate(node=>node.getBoundingClientRect().top);
    const before=await top();
    sendFollowup('跟进通知'+width);
    await page.click('#refresh-button');
    await page.getByText('跟进通知'+width,{exact:true}).waitFor();
    assert.ok(Math.abs(await top()-before)<2,'a new message moved the open report');
    assert.equal(await row.locator('h3').count(),2);
    await row.locator('.toggle-raw').click();
    assert.equal(await row.locator('.raw-message').textContent(),report);
    await row.locator('.expand-message').click();
    await row.locator('.receipt-button').click();
    await page.locator('#inspector-content .toggle-raw').click();
    assert.equal(await page.locator('#inspector-content .raw-message').textContent(),report);
    await page.click('#close-details');
    await page.selectOption('#project-select',legacy.id);
    await page.getByText('近期协作',{exact:true}).waitFor();
    assert.doesNotMatch(await page.innerText('#timeline'),/验收率|暂无待处理事项/);
    assert.equal(await page.innerText('.ring strong'),'1');
    assert.equal(await page.locator('.person-line:visible').count(),1);
    await page.click('.team summary');
    await page.click('.focus-panel summary');
    await page.click('#refresh-button');
    await page.waitForSelector('.report-list .issue');
    assert.equal(await page.locator('.person-line:visible').count(),2);
    await shot('history');
    await page.click('.report-list .issue');
    assert.match(await page.innerText('#inspector-content'),/回复正文 blocked/);
    await page.click('#close-details');
    await page.selectOption('#project-select',other.id);
    await page.getByText('等待成员接入').waitFor();
    assert.doesNotMatch(await page.innerText('body'),/整理组件清单/);
    assert.deepEqual(errors,[]);
    await page.close();
  }
});
