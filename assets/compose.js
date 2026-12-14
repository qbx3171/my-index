/* 乐哲社区 · 发布页（提问 / 讨论） */
(function(){
'use strict';
var BASE='https://lezhesoft-d0g80z4vb0ac03c39-1300972301.ap-shanghai.app.tcloudbase.com/supabase-proxy';
var KEY='sb_publishable__KOJGRcvoRGC3QiHNg7_qA_-9yGsnCW';
var sb=null, me=null;
var DRAFT_KEY='cm_draft_v1';
var state={type:'qa',cat:''},draftRestored=false;

function $(s,r){return (r||document).querySelector(s);}
function $$(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s));}
function esc(s){if(s==null)return '';var d=document.createElement('div');d.textContent=String(s);return d.innerHTML;}

/* HTML 净化：优先 DOMPurify，未加载时用内置白名单清理，避免把正文当纯文本转义 */
function sanitize(html){
  if(!html)return '';
  if(typeof DOMPurify!=='undefined'&&DOMPurify.sanitize){
    try{return DOMPurify.sanitize(html,{FORBID_TAGS:['script','style','object','embed','form','input','button','iframe'],ADD_ATTR:['target']});}catch(e){}
  }
  var d=document.createElement('div');
  d.innerHTML=String(html);
  $$('script,style,object,embed,form,input,button,iframe,link,meta,svg',d).forEach(function(n){n.parentNode&&n.parentNode.removeChild(n);});
  $$('*',d).forEach(function(el){
    Array.prototype.slice.call(el.attributes).forEach(function(a){
      var n=a.name.toLowerCase(),v=a.value||'';
      if(n.indexOf('on')===0||n==='srcdoc'||n==='formaction'){el.removeAttribute(a.name);return;}
      if((n==='href'||n==='src'||n==='xlink:href')&&/^\s*(javascript|data:text\/html)/i.test(v))el.removeAttribute(a.name);
    });
  });
  return d.innerHTML;
}
function plainOf(html){var d=document.createElement('div');d.innerHTML=sanitize(html);return (d.textContent||'').replace(/[\s\u00a0]+/g,'');}

var tt;
function toast(msg,type){var t=$('#cmToast');if(!t)return;t.textContent=msg;t.className='cm-toast show'+(type?' '+type:'');clearTimeout(tt);tt=setTimeout(function(){t.className='cm-toast';},2600);}

/* ---------- 主题 ---------- */
function applyTheme(){
  var t=localStorage.getItem('theme')||'light';
  document.documentElement.setAttribute('data-theme',t);
  var btn=$('#headerThemeBtn');
  if(btn)btn.innerHTML='<i class="fas fa-'+(t==='dark'?'sun':'moon')+'"></i>';
}
function bindTheme(){
  var btn=$('#headerThemeBtn');
  if(!btn)return;
  btn.onclick=function(){
    var t=document.documentElement.getAttribute('data-theme')==='dark'?'light':'dark';
    localStorage.setItem('theme',t);document.documentElement.setAttribute('data-theme',t);
    btn.innerHTML='<i class="fas fa-'+(t==='dark'?'sun':'moon')+'"></i>';
  };
}

/* ---------- 登录态 ---------- */
function initSb(){
  var tries=0;
  (function loop(){
    if(window.supabase&&window.supabase.createClient){
      try{sb=window.supabase.createClient(BASE,KEY,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});}catch(e){console.error(e);}
      sb.auth.getSession().then(function(r){
        me=(r.data&&r.data.session&&r.data.session.user)||null;
        afterAuth();
      });
      sb.auth.onAuthStateChange(function(_e,sess){me=(sess&&sess.user)||null;afterAuth();});
      return;
    }
    if(++tries>75){toast('服务加载失败，请刷新重试','error');return;}
    setTimeout(loop,200);
  })();
}
function afterAuth(){
  renderUser();
  var authed=!!me;
  var bar=$('#cpGuestBar'), box=$('#cpComposer');
  if(box)box.hidden=false;
  if(bar)bar.hidden=authed;
  /* 未登录时写的草稿存在 guest 键下，登录后搬到本账号，避免"写了半天登录完草稿没了" */
  if(authed){
    try{
      var gk='cm_draft_guest', uk='cm_draft_'+me.id, g=localStorage.getItem(gk);
      if(g&&!localStorage.getItem(uk))localStorage.setItem(uk,g);
      if(g)localStorage.removeItem(gk);
    }catch(e){}
  }
  if(!draftRestored){draftRestored=true;restoreDraft();renderDraftCard();}
  document.body.classList.toggle('cp-authed',authed);
}
function renderUser(){
  var box=$('#cmUser');if(!box)return;
  if(me){
    var email=me.email||me.phone||'用户';
    var ch=email.charAt(0).toUpperCase();
    box.innerHTML='<span class="cm-avatar">'+esc(ch)+'</span><span class="cm-uname">'+esc(email.split('@')[0])+'</span><button class="btn btn-sm" id="cmLogout">退出</button>';
    $('#cmLogout').onclick=function(){sb.auth.signOut().then(function(){me=null;toast('已退出登录');afterAuth();});};
  }else{
    box.innerHTML='<button class="btn btn-sm btn-primary" id="cmLogin">登录 / 注册</button>';
    $('#cmLogin').onclick=openAuth;
  }
}
function friendly(err){
  if(!err)return '操作失败';
  var m=(err.message||String(err)).toLowerCase();
  if(/invalid login credentials|invalid credentials/.test(m))return '邮箱或密码错误';
  if(/email not confirmed/.test(m))return '邮箱尚未验证，请查收邮件';
  if(/user already registered/.test(m))return '该邮箱已注册，请直接登录';
  if(/weak password/.test(m))return '密码强度不足，请至少 6 位';
  if(/rate limit|too many/.test(m))return '操作过于频繁，稍后再试';
  if(/network|fetch failed|failed to fetch/.test(m))return '网络异常，请检查网络后重试';
  if(/row-level security|42501/.test(m))return '当前账号没有发布权限';
  if(/23502|null value in column/.test(m))return '有必填字段没写进去，请刷新页面后重试';
  if(/23503|foreign key/.test(m))return '关联的数据不存在，请刷新页面后重试';
  if(/pgrst204|could not find the .* column/.test(m))return '数据表字段不匹配，请刷新页面后重试';
  return err.message||'操作失败';
}

/* ---------- 内容治理：发布前自检 ---------- */
var MOD_KIND={dirty:'不文明用语',ads:'引流广告',custom:'违规内容'};
function modBlockMsg(res){
  var hits=(res&&res.hits)||[],first=hits[0];
  if(!first)return '内容不符合社区规范，请修改后再发';
  return '内容里有'+(MOD_KIND[first.kind]||'违规词')+'「'+first.term+'」，改掉之后再发';
}
function modCheck(text,where){
  if(!sb)return Promise.resolve({status:'ok'});
  var t=String(text||'').trim();
  if(!t)return Promise.resolve({status:'ok'});
  return sb.rpc('moderation_check',{p_text:t,p_where:where||'',p_log:true}).then(function(r){
    if(r&&r.error)return {status:'ok'};        /* 治理表还没建：不挡用户 */
    return (r&&r.data)||{status:'ok'};
  }).catch(function(){return {status:'ok'};});
}

/* ---------- 登录弹窗 ---------- */
function authMsg(t,ok){var el=$('#cmAuthMsg');if(!el)return;el.textContent=t||'';el.className='cm-auth-msg'+(ok?' ok':'');}
function setAuthMode(m){
  var mode=m==='register'?'register':'login';
  var hidden=$('#cmAuthMode');if(hidden)hidden.value=mode;
  $$('.cm-auth-tab').forEach(function(t){var on=t.dataset.authmode===mode;t.classList.toggle('active',on);t.setAttribute('aria-selected',on?'true':'false');});
  var title=$('#cmAuthTitle'),sub=$('#cmAuthSub'),btn=$('#cmAuthBtnText'),alt=$('#cmAuthAlt'),pw=$('#cmAuthPw');
  if(title)title.textContent=mode==='register'?'创建账号':'欢迎回来';
  if(sub)sub.textContent=mode==='register'?'注册后即可发布、回答与签到':'登录乐哲社区，参与讨论与互助';
  if(btn)btn.textContent=mode==='register'?'注册':'登录';
  if(pw)pw.setAttribute('autocomplete',mode==='register'?'new-password':'current-password');
  if(alt){
    alt.innerHTML=mode==='register'?'已有账号？<button type="button" id="cmAuthSwitch">去登录</button>':'还没有账号？<button type="button" id="cmAuthSwitch">立即注册</button>';
    var sw=$('#cmAuthSwitch');if(sw)sw.onclick=function(){setAuthMode(mode==='register'?'login':'register');};
  }
  authMsg('');
}
function openAuth(){setAuthMode('login');$('#cmLoginModal').classList.add('open');setTimeout(function(){var e=$('#cmAuthEmail');if(e)e.focus();},120);}
function closeAuth(){$('#cmLoginModal').classList.remove('open');}

function bindAuth(){
  var close=$('#cmLoginClose');if(close)close.onclick=closeAuth;
  $$('.cm-auth-tab').forEach(function(t){t.onclick=function(){setAuthMode(t.dataset.authmode);};});
  var eye=$('#cmAuthEye');
  if(eye)eye.onclick=function(){
    var inp=$('#cmAuthPw'),show=inp.type==='password';
    inp.type=show?'text':'password';
    eye.innerHTML='<i class="fas fa-eye'+(show?'-slash':'')+'"></i>';
    inp.focus();
  };
  var form=$('#cmAuthForm');
  if(form)form.addEventListener('submit',function(e){
    e.preventDefault();
    var email=$('#cmAuthEmail').value.trim(),pw=$('#cmAuthPw').value,mode=$('#cmAuthMode').value;
    if(!email){authMsg('请输入邮箱');$('#cmAuthEmail').focus();return;}
    if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)){authMsg('邮箱格式不正确');$('#cmAuthEmail').focus();return;}
    if(!pw||pw.length<6){authMsg('密码至少 6 位');$('#cmAuthPw').focus();return;}
    var btn=$('#cmAuthSubmit'),txt=$('#cmAuthBtnText');
    btn.disabled=true;var label=txt.textContent;txt.textContent=mode==='register'?'注册中…':'登录中…';authMsg('');
    var p=mode==='register'?sb.auth.signUp({email:email,password:pw}):sb.auth.signInWithPassword({email:email,password:pw});
    p.then(function(r){
      btn.disabled=false;txt.textContent=label;
      if(r.error){authMsg(friendly(r.error));return;}
      if(mode==='register'&&r.data&&r.data.user&&!r.data.session){authMsg('注册成功，请查收验证邮件后再登录',true);return;}
      closeAuth();toast(mode==='register'?'注册成功，已自动登录':'登录成功','success');
    }).catch(function(err){btn.disabled=false;txt.textContent=label;authMsg(friendly(err));});
  });
  $$('.cm-modal').forEach(function(m){m.addEventListener('click',function(e){if(e.target===m)m.classList.remove('open');});});
}

/* ---------- 类型 / 分类 ---------- */
function setType(t){
  state.type=t==='discuss'?'discuss':'qa';
  $$('#cpTypes .cp-type').forEach(function(b){b.classList.toggle('active',b.dataset.type===state.type);});
  var hint=$('#cpTypeHint'),where=$('#cpWhere');
  if(state.type==='qa'){
    if(hint)hint.textContent='提问会出现在「问答」频道，可以被人回答、点赞。';
    if(where)where.textContent='提问 → 社区「问答」频道；讨论 → 社区「讨论」频道。';
  }else{
    if(hint)hint.textContent='讨论会出现在「讨论」频道，适合分享心得、聊用法。';
    if(where)where.textContent='经验讨论 → 社区「讨论」频道，发布后大家可以在帖子里点赞。';
  }
  saveDraft(true);
}
function setCat(c){
  state.cat=c||'';
  $$('#cpCats button').forEach(function(b){b.classList.toggle('active',b.dataset.cat===state.cat);});
  saveDraft(true);
}

/* ---------- 草稿 ---------- */
var saveTimer=null,lastSaved=0;
function draftId(){return me?('cm_draft_'+me.id):'cm_draft_guest';}
function collect(){
  return {
    type:state.type,
    cat:state.cat,
    title:($('#cpTitle')||{}).value||'',
    html:($('#cpBody')||{}).innerHTML||'',
    ts:Date.now()
  };
}
function hasContent(d){
  if(!d)return false;
  return !!((d.title&&d.title.trim())||plainOf(d.html||''));
}
function saveDraft(silent){
  var d=collect();
  if(!hasContent(d)){localStorage.removeItem(draftId());renderDraftCard();return;}
  try{localStorage.setItem(draftId(),JSON.stringify(d));}catch(e){return;}
  lastSaved=Date.now();
  var el=$('#cpSaveState');
  if(el)el.innerHTML='<i class="fas fa-cloud-arrow-up"></i><span>草稿已自动保存 '+new Date().toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit'})+'</span>';
  renderDraftCard();
}
function scheduleSave(){
  clearTimeout(saveTimer);
  var el=$('#cpSaveState');
  if(el)el.innerHTML='<i class="fas fa-pen"></i><span>正在输入…</span>';
  saveTimer=setTimeout(function(){saveDraft(true);},900);
}
function readDraft(){
  try{var raw=localStorage.getItem(draftId());return raw?JSON.parse(raw):null;}catch(e){return null;}
}
function restoreDraft(){
  if(hasContent(collect()))return;   /* 编辑器里已经有内容，绝不覆盖 */
  var d=readDraft();
  if(!hasContent(d))return;
  setType(d.type||'qa');
  if(d.cat)setCat(d.cat);else $$('#cpCats button').forEach(function(b){b.classList.remove('active');});
  if($('#cpTitle'))$('#cpTitle').value=d.title||'';
  if($('#cpBody'))$('#cpBody').innerHTML=sanitize(d.html||'');
  updateCounts();
  toast('已恢复上次未发布的草稿');
}
function clearDraft(){
  try{localStorage.removeItem(draftId());}catch(e){}
  renderDraftCard();
}
function renderDraftCard(){
  var card=$('#cpDraftCard');if(!card)return;
  var d=readDraft();
  if(!hasContent(d)){card.hidden=true;return;}
  card.hidden=false;
  $('#cpDraftTitle').textContent=(d.title||'').trim()||(plainOf(d.html||'').slice(0,26)||'无标题草稿');
  $('#cpDraftTime').textContent=new Date(d.ts||Date.now()).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'});
}

/* ---------- 计数 ---------- */
function updateCounts(){
  var t=$('#cpTitle'),c=$('#cpTitleCount'),body=$('#cpBody'),w=$('#cpWordCount');
  if(t&&c){
    var n=t.value.length;
    c.textContent=n+'/60';
    c.classList.toggle('warn',n>50);
  }
  if(body&&w){
    var len=plainOf(body.innerHTML).length;
    w.textContent=len+' 字';
  }
}

/* ---------- 编辑器 ---------- */
function exec(cmd){
  var body=$('#cpBody');
  if(!body)return;
  body.focus();
  if(cmd.indexOf('formatBlock:')===0){document.execCommand('formatBlock',false,cmd.split(':')[1].toUpperCase());return;}
  if(cmd==='h2'||cmd==='h3'||cmd==='p'){document.execCommand('formatBlock',false,cmd.toUpperCase());return;}
  if(cmd==='code'){
    var sel=window.getSelection();
    var txt=sel?String(sel):'';
    document.execCommand('insertHTML',false,'<pre><code>'+esc(txt||'代码')+'</code></pre><p><br></p>');
    return;
  }
  if(cmd==='createLink'){
    var u=window.prompt('请输入链接地址','https://');
    if(u&&/^https?:\/\//i.test(u))document.execCommand('createLink',false,u);
    else if(u)toast('链接需以 http:// 或 https:// 开头','warning');
    return;
  }
  if(cmd==='insertImage'){
    var src=window.prompt('请输入图片地址（https:// 开头）','https://');
    if(src&&/^https?:\/\//i.test(src))document.execCommand('insertHTML',false,'<p><img src="'+esc(src)+'" alt="图片" style="max-width:100%"></p>');
    else if(src)toast('图片地址需以 http:// 或 https:// 开头','warning');
    return;
  }
  document.execCommand(cmd,false,null);
}
function bindEditor(){
  var body=$('#cpBody');
  if(!body)return;
  $$('#cpTools button').forEach(function(b){
    b.addEventListener('mousedown',function(e){e.preventDefault();});
    b.onclick=function(){exec(b.dataset.cmd);};
  });
  body.addEventListener('input',function(){updateCounts();scheduleSave();});
  /* 粘贴统一转纯文本，避免带入外部样式 */
  body.addEventListener('paste',function(e){
    var cd=e.clipboardData||window.clipboardData;
    if(!cd)return;
    var html=cd.getData('text/html');
    if(html && /<(img|table|pre)/i.test(html)){e.preventDefault();document.execCommand('insertHTML',false,sanitize(html));updateCounts();scheduleSave();return;}
    var text=cd.getData('text/plain');
    if(text){e.preventDefault();document.execCommand('insertText',false,text);updateCounts();scheduleSave();}
  });
  body.addEventListener('keydown',function(e){
    var mod=e.ctrlKey||e.metaKey;
    if(mod&&e.key==='Enter'){e.preventDefault();publish();}
    if(mod&&!e.shiftKey&&(e.key==='b'||e.key==='i'||e.key==='u')){
      e.preventDefault();exec(e.key==='b'?'bold':e.key==='i'?'italic':'underline');
    }
  });
  var t=$('#cpTitle');
  if(t){
    t.addEventListener('input',function(){updateCounts();scheduleSave();});
    t.addEventListener('keydown',function(e){if(e.key==='Enter'){e.preventDefault();body.focus();}});
  }
  $$('#cpCats button').forEach(function(b){b.onclick=function(){setCat(state.cat===b.dataset.cat?'':b.dataset.cat);};});
  $$('#cpTypes .cp-type').forEach(function(b){b.onclick=function(){setType(b.dataset.type);};});
  var db=$('#cpDraftBtn');
  if(db)db.onclick=function(){
    if(!hasContent(collect())){toast('还没有内容可保存','warning');return;}
    saveDraft();toast('草稿已保存，下次回到本页可继续编辑','success');
  };
  var dc=$('#cpDraftClear');
  if(dc)dc.onclick=function(){clearDraft();toast('草稿已删除');};
  var pb=$('#cpPreviewBtn');
  if(pb)pb.onclick=openPreview;
  var pub=$('#cpPublishBtn');
  if(pub)pub.onclick=publish;
  var pc=$('#cpPreviewClose');if(pc)pc.onclick=closePreview;
  var pbk=$('#cpPreviewBack');if(pbk)pbk.onclick=closePreview;
  var pp=$('#cpPreviewPublish');if(pp)pp.onclick=function(){closePreview();publish();};
  var gl=$('#cpGateLogin');if(gl)gl.onclick=openAuth;
}

/* ---------- 预览 ---------- */
function openPreview(){
  var title=($('#cpTitle').value||'').trim();
  var html=sanitize($('#cpBody').innerHTML);
  if(!title&&!plainOf(html)){toast('先写点内容再预览吧','warning');return;}
  $('#cpPreKind').textContent=state.type==='qa'?'💬 提问':'💭 讨论';
  $('#cpPreCat').textContent=state.cat||'未选择分类';
  $('#cpPreTime').textContent='刚刚';
  $('#cpPreTitle').textContent=title||'（未填写标题）';
  $('#cpPreBody').innerHTML=html||'<p style="color:var(--muted)">（正文为空）</p>';
  $('#cpPreviewModal').classList.add('open');
}
function closePreview(){$('#cpPreviewModal').classList.remove('open');}

/* ---------- 发布 ---------- */
function publish(){
  if(!me){saveDraft(true);toast('先登录一下，登录后会自动把草稿填回来','warning');openAuth();return;}
  var title=($('#cpTitle').value||'').trim();
  var html=sanitize($('#cpBody').innerHTML);
  var len=plainOf(html).length;
  if(title.length<5){toast('标题至少写 5 个字，说清楚是什么问题','warning');$('#cpTitle').focus();return;}
  if(!state.cat){toast('请选择一个分类','warning');$('#cpCats').scrollIntoView({behavior:'smooth',block:'center'});return;}
  if(len<10){toast('正文至少 10 个字，描述越详细越容易得到回复','warning');$('#cpBody').focus();return;}

  var btn=$('#cpPublishBtn'),old=btn.innerHTML;
  btn.disabled=true;btn.innerHTML='<i class="fas fa-spinner fa-spin"></i> 发布中…';

  var table,payload;
  if(state.type==='qa'){
    table='questions';
    payload={title:title,body:html,category:state.cat,answers_count:0,votes:0};
  }else{
    table='software_discussions';
    /* software_id 是 NOT NULL 列：社区帖统一写 community:<分类>，社区页据此显示分类并可筛选 */
    payload={user_id:me.id,software_id:'community:'+state.cat,content:'<h2>'+esc(title)+'</h2>'+html,likes:0};
  }
  var doPublish=function(){
    btn.innerHTML='<i class="fas fa-spinner fa-spin"></i> 发布中…';
    var q2=sb.from(table).insert([payload]);
    if(q2&&q2.select)q2=q2.select('id');
    q2.then(function(r){
      btn.disabled=false;btn.innerHTML=old;
      if(r.error){
        var msg=friendly(r.error);
        if(/权限/.test(msg))msg='当前账号没有发布权限，请重新登录后再试';
        toast('发布失败：'+msg,'error');
        return;
      }
      try{
        sessionStorage.setItem('cm_flash',JSON.stringify({msg:state.type==='qa'?'发布成功，已进入问答频道':'发布成功，已进入讨论频道',type:'success'}));
      }catch(e){}
      clearDraft();
      var newId=r.data&&r.data[0]&&r.data[0].id;
      var url='/community.html?feed='+(state.type==='qa'?'qa':'discuss')+(newId!=null&&newId!==''?'&post='+encodeURIComponent(newId):'');
      location.href=url;
    }).catch(function(e){
      btn.disabled=false;btn.innerHTML=old;
      toast('发布失败：'+friendly(e),'error');
    });
  };
  btn.innerHTML='<i class="fas fa-spinner fa-spin"></i> 检查中…';
  modCheck(title+' '+plainOf(html),'post').then(function(res){
    if(res.status==='mute'||res.status==='ban'){
      btn.disabled=false;btn.innerHTML=old;
      var when=res.forever?'永久':(res.until?'至 '+String(res.until).slice(0,10):'');
      toast((res.status==='ban'?'账号已被封禁':'账号禁言中')+(when?'（'+when+'）':'')+'，暂时不能发布','error');
      return;
    }
    if(res.status==='block'){
      btn.disabled=false;btn.innerHTML=old;
      toast(modBlockMsg(res),'error');
      return;
    }
    if(res.status==='warn'){
      var hits=(res.hits||[]);
      if(hits.length)toast('提醒：内容里有「'+hits[0].term+'」，请注意社区规范','warning');
    }
    doPublish();
  });
}

/* ---------- 启动 ---------- */
function boot(){
  applyTheme();bindTheme();bindAuth();bindEditor();
  try{
    var q=new URLSearchParams(location.search).get('type');
    if(q==='discuss')setType('discuss');
    var c=new URLSearchParams(location.search).get('cat');
    if(c)setCat(c);
  }catch(e){}
  updateCounts();
  initSb();
  window.addEventListener('beforeunload',function(){if(me&&hasContent(collect()))saveDraft(true);});
}
boot();
})();
