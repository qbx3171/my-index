/* 乐哲社区 v2：内容聚合广场 — 教程/问答/讨论/资讯 + 签到成长体系，自包含直连 Supabase */
(function(){
'use strict';
var BASE='https://lezhesoft-d0g80z4vb0ac03c39-1300972301.ap-shanghai.app.tcloudbase.com/supabase-proxy';
var KEY='sb_publishable__KOJGRcvoRGC3QiHNg7_qA_-9yGsnCW';
var sb=null, me=null, curFeed='all', curCat='', keyword='', cache={}, pageSize=10, shown=10;

function $(s,r){return (r||document).querySelector(s);}
function $$(s,r){return Array.prototype.slice.call((r||document).querySelectorAll(s));}
function esc(s){if(s==null)return '';var d=document.createElement('div');d.textContent=String(s);return d.innerHTML;}
function escAttr(s){return esc(s).replace(/"/g,'&quot;');}
/* 净化：优先 DOMPurify，缺失时用内置白名单清理（绝不能退化成转义，否则正文会显示成标签） */
function clean(html){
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
function textOf(html){var d=document.createElement('div');d.innerHTML=clean(html);return (d.textContent||d.innerText||'').trim();}
function ago(d){if(!d)return '刚刚';var diff=Math.max(0,Date.now()-new Date(d).getTime()),m=Math.floor(diff/6e4);if(m<1)return '刚刚';if(m<60)return m+'分钟前';var h=Math.floor(m/60);if(h<24)return h+'小时前';var day=Math.floor(h/24);if(day<7)return day+'天前';return new Date(d).toLocaleDateString('zh-CN');}
var tt;
function toast(msg,type){var t=$('#cmToast');t.textContent=msg;t.className='cm-toast show'+(type?' '+type:'');clearTimeout(tt);tt=setTimeout(function(){t.className='cm-toast';},2600);}

/* 代理对 .single() 支持不一致（有时返回数组），统一安全取首行 */
function pickOne(res){var d=res&&res.data;if(Array.isArray(d))return d[0]||null;return d||null;}
function rows(res){var d=res&&res.data;return Array.isArray(d)?d:[];}

/* ---------- Supabase ---------- */
function initSb(){
  var tries=0;
  (function loop(){
    if(window.supabase&&window.supabase.createClient){
      try{sb=window.supabase.createClient(BASE,KEY,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:true}});}catch(e){console.error(e);}
      onReady();return;
    }
    if(++tries>60){toast('服务加载失败，请刷新重试','error');return;}
    setTimeout(loop,200);
  })();
}
function onReady(){
  if(!sb){toast('服务不可用','error');return;}
  sb.auth.getSession().then(function(r){
    me=(r.data&&r.data.session&&r.data.session.user)||null;
    renderUser();
    loadAll();
  });
  sb.auth.onAuthStateChange(function(_e,sess){me=(sess&&sess.user)||null;renderUser();renderCheckin();});
}
function renderUser(){
  var box=$('#cmUser');
  if(me){
    var email=me.email||me.phone||'用户';
    var ch=email.charAt(0).toUpperCase();
    box.innerHTML='<span class="cm-avatar">'+esc(ch)+'</span><span class="cm-uname">'+esc(email.split('@')[0])+'</span><button class="btn btn-sm" id="cmLogout">退出</button>';
    $('#cmLogout').onclick=function(){sb.auth.signOut().then(function(){toast('已退出');loadAll();});};
  }else{
    box.innerHTML='<button class="btn btn-sm btn-primary" id="cmLogin">登录 / 注册</button>';
    $('#cmLogin').onclick=openLogin;
  }
}
function requireLogin(){if(me)return true;toast('请先登录','warning');openLogin();return false;}

/* ---------- 数据聚合 ---------- */
var DS={tutorials:[],questions:[],discussions:[],software:[],announcements:[]};
function loadAll(){
  Promise.all([
    sb.from('tutorials').select('*').order('created_at',{ascending:false}),
    sb.from('questions').select('*').order('is_pinned',{ascending:false}).order('created_at',{ascending:false}),
    sb.from('software_discussions').select('*').order('created_at',{ascending:false}),
    sb.from('software').select('id,name,category,description,icon_url,downloads,views,created_at').order('created_at',{ascending:false}).limit(12),
    sb.from('announcements').select('id,title,content,created_at').order('created_at',{ascending:false})
  ]).then(function(rs){
    DS.tutorials=rows(rs[0]);DS.questions=rows(rs[1]);DS.discussions=rows(rs[2]);DS.software=rows(rs[3]);DS.announcements=rows(rs[4]);
    updateStats();renderAnnouncements();renderFeed();renderRank();
  });
}
function renderAnnouncements(){
  var box=$('#cmNoticeBody');if(!box)return;
  var a=DS.announcements||[];
  if(!a.length)return; // 无公告时保留 HTML 里的默认 3 条
  box.innerHTML=a.slice(0,6).map(function(x){
    return '<p data-notice="'+escAttr(x.id)+'"><span class="dot"></span>'+esc(cleanTitle(x.title)||textOf(x.content||''))+'</p>';
  }).join('');
  $$('#cmNoticeBody p[data-notice]').forEach(function(p){
    p.addEventListener('click',function(){openNotice(p.dataset.notice);});
  });
}
/* 轻量 Markdown：只处理 **粗体**，其余按纯文本转义，保留换行 */
function miniMd(s){
  var h=esc(String(s||''));
  return h.replace(/\*\*([^*\n]+)\*\*/g,'<strong>$1</strong>');
}
function openNotice(id){
  var a=(DS.announcements||[]).filter(function(x){return x.id===id;})[0];
  if(!a){toast('公告不存在或已删除','warning');return;}
  $('#cmNoticeTitle').textContent=cleanTitle(a.title)||'社区公告';
  $('#cmNoticeContent').innerHTML=miniMd(a.content||'');
  $('#cmNoticeMeta').textContent=a.created_at?('发布于 '+new Date(a.created_at).toLocaleString('zh-CN')):'';
  $('#cmNoticeModal').classList.add('open');
}
function closeNotice(){$('#cmNoticeModal').classList.remove('open');}
/* 讨论详情 */
function openDiscuss(id){
  var x=(DS.discussions||[]).filter(function(d){return d.id===id;})[0];
  if(!x){toast('讨论不存在或已删除','warning');return;}
  var d=splitDisc(x.content||'');
  $('#cmDiscussTitle').textContent=d.title||'社区讨论';
  $('#cmDiscussBody').innerHTML=d.html||('<p>'+esc(d.text)+'</p>');
  $('#cmDiscussMeta').innerHTML='<span class="cm-kind discuss">💭 讨论</span><span>👍 '+(x.likes||0)+'</span><span>'+ago(x.created_at)+'</span>';
  $('#cmDiscussModal').classList.add('open');
}
function closeDiscuss(){$('#cmDiscussModal').classList.remove('open');}
function updateStats(){
  var set=function(id,v){var el=$(id);if(el)el.textContent=v;};
  set('#statTut',DS.tutorials.length);set('#statQ',DS.questions.length);set('#statDis',DS.discussions.length);
  set('#qTut',DS.tutorials.length+' 篇精选');set('#qQa',DS.questions.length+' 个提问');set('#qDis',DS.discussions.length+' 条讨论');
  var members=new Set();
  DS.questions.forEach(function(x){if(x.user_id)members.add(x.user_id);});
  DS.discussions.forEach(function(x){if(x.user_id)members.add(x.user_id);});
  // 真实注册用户数无法从匿名只读接口取得，展示站点基数为社区氛围兜底
  set('#statMembers',128+members.size);
}

/* 统一条目模型 */
function allItems(){
  var list=[];
  DS.tutorials.forEach(function(x){list.push({type:'tutorial',id:x.id,title:x.title,summary:x.summary||textOf(x.content||''),cat:x.category||'教程',meta:x.meta,views:x.views||0,likes:x.likes||0,time:x.created_at,cover:x.cover||null,raw:x});});
  DS.questions.forEach(function(x){list.push({type:'qa',id:x.id,title:x.title,summary:textOf(x.body||''),cat:x.category||'问答',answers:x.answers_count||0,votes:x.votes||0,pinned:x.is_pinned,featured:x.is_featured,time:x.created_at,raw:x});});
  DS.discussions.forEach(function(x){var d=splitDisc(x.content||'');list.push({type:'discuss',id:x.id,title:d.title||('讨论 · '+d.text.slice(0,22)),summary:d.text,cat:x.software_id?'软件':'讨论',likes:x.likes||0,time:x.created_at,raw:x});});
  DS.software.forEach(function(x){list.push({type:'news',id:x.id,title:x.name,summary:x.description||'',cat:x.category||'软件',downloads:x.downloads||0,views:x.views||0,icon:x.icon_url||null,time:x.created_at,raw:x});});
  (DS.announcements||[]).forEach(function(x){list.push({type:'notice',id:x.id,title:cleanTitle(x.title)||'社区公告',summary:textOf(x.content||''),cat:'公告',time:x.created_at,raw:x});});
  list.sort(function(a,b){return new Date(b.time||0)-new Date(a.time||0);});
  return list;
}
function cleanTitle(t){return String(t||'').replace(/^#+\s*/,'').trim();}
/* 讨论帖：首个标题标签作为标题，其余作为正文 */
function splitDisc(html){
  var d=document.createElement('div');
  d.innerHTML=clean(html);
  var h=d.querySelector('h1,h2,h3');
  var title='';
  if(h&&h.textContent.trim().length<=60){title=h.textContent.trim();h.parentNode&&h.parentNode.removeChild(h);}
  return {title:title,html:d.innerHTML,text:(d.textContent||'').replace(/\s+/g,' ').trim()};
}
function kindLabel(t){return {tutorial:'📖 教程',qa:'💬 问答',discuss:'💭 讨论',news:'📢 资讯',notice:'📢 公告'}[t]||'内容';}
function itemHref(it){
  if(it.type==='tutorial')return '/tutorial/'+it.id+'.html';
  if(it.type==='news')return '/?page=list&id='+encodeURIComponent(it.id);
  return null;
}
function feedCard(it){
  var badges='';
  if(it.type==='qa'){
    if(it.pinned)badges+='<span class="cm-badge pin">📌 置顶</span>';
    if(it.featured)badges+='<span class="cm-badge feature">⭐ 精华</span>';
  }
  var cover='';
  if(it.type==='tutorial'&&it.cover)cover='<img class="cm-cover" src="'+escAttr(it.cover)+'" alt="'+escAttr(it.title)+'" loading="lazy" onerror="this.style.display=\'none\'">';
  var meta=[];
  if(it.type==='tutorial'){meta.push('👁 '+(it.views||0)+' 浏览');meta.push('👍 '+(it.likes||0)+' 赞');}
  else if(it.type==='qa'){meta.push('💬 '+(it.answers||0)+' 回答');meta.push('👍 '+(it.votes||0)+' 赞');}
  else if(it.type==='discuss'){meta.push('👍 '+(it.likes||0)+' 赞');}
  else if(it.type==='news'){meta.push('⬇ '+(it.downloads||0)+' 下载');meta.push('👁 '+(it.views||0)+' 浏览');}
  else if(it.type==='notice'){meta.push('📢 官方公告');}
  meta.push(ago(it.time));
  var foot='<div class="cm-card-foot">'+meta.map(function(m){return '<span>'+m+'</span>';}).join('')+'<span class="spacer"></span>';
  if(it.type==='qa')foot+='<button class="cm-vote" data-vote="'+escAttr(it.id)+'">👍 '+(it.votes||0)+'</button>';
  foot+='</div>';
  var cls={tutorial:'t-tutorial',qa:'t-qa',discuss:'t-discuss',news:'t-news',notice:'t-notice'}[it.type];
  return '<article class="cm-card '+cls+'" data-type="'+it.type+'" data-id="'+escAttr(it.id)+'">'+
    '<div class="cm-card-top">'+
      '<span class="cm-kind '+it.type+'">'+kindLabel(it.type)+'</span>'+
      (badges?'<span>'+badges+'</span>':'')+
      '<span class="cm-card-cat">'+esc(it.cat)+'</span>'+
    '</div>'+
    cover+
    '<div class="cm-card-title">'+esc(it.title)+'</div>'+
    '<div class="cm-card-summary">'+esc(it.summary.slice(0,160))+'</div>'+
    foot+
  '</article>';
}
function renderFeed(){
  var box=$('#cmList');
  var list=allItems();
  if(curFeed!=='all')list=list.filter(function(x){return x.type===curFeed;});
  if(curCat)list=list.filter(function(x){return (x.cat||'').indexOf(curCat)>=0;});
  if(keyword){var k=keyword.toLowerCase();list=list.filter(function(x){return (x.title+' '+x.summary).toLowerCase().indexOf(k)>=0;});}
  if(!list.length){box.innerHTML='<div class="cm-empty"><div class="icon">🔍</div><h3>这里还没有内容</h3><p>换个频道或分类看看</p></div>';$('#cmLoadMore').style.display='none';return;}
  shown=Math.min(pageSize,list.length);
  box.innerHTML=list.slice(0,shown).map(feedCard).join('');
  $('#cmLoadMore').style.display=list.length>shown?'block':'none';
  bindCards();
}
function bindCards(){
  $$('#cmList .cm-card').forEach(function(card){
    card.addEventListener('click',function(e){
      if(e.target.closest('[data-vote]'))return;
      var type=card.dataset.type,id=card.dataset.id;
      if(type==='qa')openDetail(id);
      else if(type==='notice')openNotice(id);
      else if(type==='discuss')openDiscuss(id);
      else{var href=itemHref({type:type,id:id});if(href)window.open(href,'_blank');}
    });
  });
  $$('#cmList [data-vote]').forEach(function(btn){
    btn.addEventListener('click',function(e){
      e.stopPropagation();
      if(!requireLogin())return;
      var id=btn.dataset.vote;
      sb.from('questions').select('votes').eq('id',id).then(function(r){
        var row=pickOne(r);if(r.error||!row)return;
        var v=(parseInt(row.votes,10)||0)+1;
        sb.from('questions').update({votes:v}).eq('id',id).then(function(){btn.textContent='👍 '+v;btn.classList.add('voted');toast('已点赞');addExp(2);});
      });
    });
  });
}

/* ---------- 热榜 ---------- */
function renderRank(){
  var list=allItems().filter(function(x){return x.type==='tutorial'||x.type==='qa';});
  list.sort(function(a,b){var sa=(a.likes||0)+(a.answers||0)*2+(a.views||0)*0.01;var sb2=(b.likes||0)+(b.answers||0)*2+(b.views||0)*0.01;return sb2-sa;});
  list=list.slice(0,6);
  var box=$('#cmRankList');
  if(!list.length){box.innerHTML='<li style="color:var(--muted);font-size:.82rem;padding:10px 18px">暂无热度数据</li>';return;}
  box.innerHTML=list.map(function(it,i){
    var meta=it.type==='tutorial'?((it.views||0)+' 浏览'):((it.answers||0)+' 回答');
    return '<li data-type="'+it.type+'" data-id="'+escAttr(it.id)+'"><span class="cm-rank-num">'+(i+1)+'</span><div><div class="cm-rank-txt">'+esc(it.title)+'</div><div class="cm-rank-meta">'+kindLabel(it.type)+' · '+meta+'</div></div></li>';
  }).join('');
  $$('#cmRankList li[data-id]').forEach(function(li){
    li.addEventListener('click',function(){var it={type:li.dataset.type,id:li.dataset.id};if(it.type==='qa'){setFeed('qa');openDetail(it.id);}else{window.open(itemHref(it),'_blank');}});
  });
}

/* ---------- 签到 + 成长值 ---------- */
var LEVELS=[{min:0,name:'见习成员'},{min:100,name:'初级创作者'},{min:300,name:'活跃创作者'},{min:600,name:'资深创作者'},{min:1000,name:'社区达人'},{min:2000,name:'荣耀元老'}];
function userKey(){return 'cm_exp_'+(me?me.id:'guest');}
function getExp(){return parseInt(localStorage.getItem(userKey())||'0',10)||0;}
function addExp(n){var k=userKey();localStorage.setItem(k,(getExp()+n));renderCheckin();}
function levelOf(exp){var lv=0;for(var i=0;i<LEVELS.length;i++){if(exp>=LEVELS[i].min)lv=i;}return lv;}
function streakKey(){return 'cm_streak_'+(me?me.id:'guest');}
function todayStr(){var d=new Date();return d.getFullYear()+'-'+(d.getMonth()+1)+'-'+d.getDate();}
function renderCheckin(){
  var exp=getExp(),lv=levelOf(exp),cur=LEVELS[lv],next=LEVELS[lv+1];
  var el=function(id){return $(id);};
  if(el('#ciLevel'))el('#ciLevel').textContent='Lv.'+(lv+1)+' '+cur.name;
  if(el('#ciExp'))el('#ciExp').textContent=exp;
  if(el('#ciBar')){
    var pct=next?Math.round((exp-cur.min)/(next.min-cur.min)*100):100;
    el('#ciBar').style.width=Math.max(0,Math.min(100,pct))+'%';
  }
  if(el('#ciNext'))el('#ciNext').textContent=next?('再获 '+(next.min-exp)+' 成长值升级「'+next.name+'」'):'已达最高等级';
  if(el('#ciStreak')){var s=parseInt(localStorage.getItem(streakKey())||'0',10)||0;el('#ciStreak').textContent='连续 '+s+' 天';}
  var btn=el('#ciBtn');
  if(btn){
    var done=localStorage.getItem('cm_sign_'+todayStr()+'_'+(me?me.id:'guest'))==='1';
    btn.textContent=done?'今日已签到 ✓':'签到领 +10 成长值';
    btn.classList.toggle('done',done);
  }
}
function doCheckin(){
  if(!me){toast('请先登录再签到','warning');openLogin();return;}
  var k='cm_sign_'+todayStr()+'_'+me.id;
  if(localStorage.getItem(k)==='1'){toast('今天已经签到过啦','warning');return;}
  localStorage.setItem(k,'1');
  var sk=streakKey(),s=parseInt(localStorage.getItem(sk)||'0',10)||0;
  localStorage.setItem(sk,s+1);
  addExp(10);
  toast('签到成功，+10 成长值','success');
}
function bindCheckin(){
  var btn=$('#ciBtn');if(btn)btn.addEventListener('click',doCheckin);
  var q=$('#quickCheckin');if(q)q.addEventListener('click',function(){doCheckin();$('#ciBtn').scrollIntoView({behavior:'smooth',block:'center'});});
}

/* ---------- 频道/分类切换 ---------- */
function setFeed(f){
  curFeed=f;
  $$('#cmTabs .cm-tab').forEach(function(t){t.classList.toggle('active',t.dataset.feed===f);});
  if(f==='qa')curCat='';
  renderFeed();
  $('#cmListWrap').scrollIntoView({behavior:'smooth',block:'start'});
}
function bindNav(){
  $$('#cmTabs .cm-tab').forEach(function(t){t.addEventListener('click',function(){setFeed(t.dataset.feed);});});
  $$('#cmQuick [data-nav]').forEach(function(q){
    q.addEventListener('click',function(){
      var nav=q.dataset.nav;
      if(nav==='rank'){$('.cm-rank-card').scrollIntoView({behavior:'smooth',block:'center'});return;}
      setFeed(nav==='tutorial'?'tutorial':nav==='qa'?'qa':nav==='discuss'?'discuss':nav==='news'?'news':'all');
    });
  });
  $$('#cmCatGrid button').forEach(function(b){
    b.addEventListener('click',function(){
      var cat=b.dataset.cat;
      curCat=(curCat===cat?'':cat);
      $$('#cmCatGrid button').forEach(function(x){x.classList.toggle('active',x.dataset.cat===curCat);});
      renderFeed();
      $('#cmListWrap').scrollIntoView({behavior:'smooth',block:'start'});
    });
  });
  var si=$('#cmSearchInput'),st;
  si.addEventListener('input',function(){clearTimeout(st);st=setTimeout(function(){keyword=si.value.trim();renderFeed();},350);});
  var lm=$('#cmLoadMore');if(lm)lm.addEventListener('click',function(){shown+=pageSize;renderFeed();});
}

/* ---------- 问答详情（沿用已验证逻辑） ---------- */
function openDetail(id){
  cache.qid=id;
  sb.from('questions').select('*').eq('id',id).then(function(r){
    var q=pickOne(r);
    if(r.error||!q){toast('内容加载失败','error');return;}
    cache.q=q;
    sb.from('questions').update({views:(parseInt(q.views,10)||0)+1}).eq('id',id).then(function(){});
    $('#cmListWrap').classList.add('hidden');
    var d=$('#cmDetail');
    d.innerHTML=
      '<button class="cm-back" id="cmBack"><i class="fas fa-arrow-left"></i> 返回列表</button>'+
      '<div class="cm-detail">'+
        '<div class="cm-card-top"><span class="cm-kind qa">💬 问答</span><span class="cm-card-cat">'+esc(q.category||'其他')+'</span>'+(q.is_pinned?'<span class="cm-badge pin">📌 置顶</span>':'')+(q.is_featured?'<span class="cm-badge feature">⭐ 精华</span>':'')+'</div>'+
        '<div class="cm-q-title">'+esc(q.title)+'</div>'+
        '<div class="cm-q-meta"><span>👁 '+((parseInt(q.views,10)||0)+1)+' 浏览</span><span>💬 '+(q.answers_count||0)+' 回答</span><span>'+ago(q.created_at)+'</span></div>'+
        '<div class="cm-q-body">'+clean(q.body)+'</div>'+
        '<div class="cm-q-actions"><button class="btn btn-sm" id="cmVoteQ">👍 '+(q.votes||0)+'</button><button class="btn btn-sm btn-primary" id="cmAnswerBtn"><i class="fas fa-pen"></i> 写回答</button></div>'+
        '<h3 class="cm-section-title">💬 全部回答 <span id="ansCount">'+(q.answers_count||0)+'</span></h3>'+
        '<div id="cmAnswers"><div class="cm-skel"></div></div>'+
      '</div>';
    d.classList.remove('hidden');
    $('#cmBack').onclick=closeDetail;
    $('#cmVoteQ').onclick=function(){
      if(!requireLogin())return;
      sb.from('questions').update({votes:(parseInt(q.votes,10)||0)+1}).eq('id',id).then(function(){$('#cmVoteQ').textContent='👍 '+((parseInt(q.votes,10)||0)+1);toast('已点赞');addExp(2);});
    };
    $('#cmAnswerBtn').onclick=function(){if(requireLogin())openAnswer(id);};
    loadAnswers(id);
    window.scrollTo({top:0,behavior:'smooth'});
  });
}
function closeDetail(){$('#cmDetail').classList.add('hidden');$('#cmDetail').innerHTML='';$('#cmListWrap').classList.remove('hidden');renderFeed();}
function loadAnswers(qid){
  sb.from('answers').select('*').eq('question_id',qid).order('created_at',{ascending:true}).then(function(res){
    var box=$('#cmAnswers');if(!box)return;
    var data=rows(res);
    if(!data.length){box.innerHTML='<div class="cm-empty" style="padding:30px"><div class="icon">🪑</div><p>还没有回答，快来抢沙发！</p></div>';return;}
    box.innerHTML=data.map(function(a){
      return '<div class="cm-answer"><div class="cm-answer-meta"><span>🙋 匿名用户</span><span>'+ago(a.created_at)+'</span></div>'+
        '<div class="cm-answer-body">'+clean(a.body)+'</div>'+
        '<div class="cm-answer-foot"><button class="cm-vote" data-avote="'+escAttr(a.id)+'">👍 '+(a.votes||0)+'</button></div></div>';
    }).join('');
    $$('[data-avote]',box).forEach(function(btn){
      btn.onclick=function(){
        if(!requireLogin())return;
        var id=btn.dataset.avote;
        sb.from('answers').select('votes').eq('id',id).then(function(r){
          var row=pickOne(r);if(r.error||!row)return;
          var v=(parseInt(row.votes,10)||0)+1;
          sb.from('answers').update({votes:v}).eq('id',id).then(function(){btn.textContent='👍 '+v;btn.classList.add('voted');});
        });
      };
    });
  });
}

/* ---------- 弹窗 ---------- */
function authMsg(t,ok){var el=$('#cmAuthMsg');if(!el)return;el.textContent=t||'';el.className='cm-auth-msg'+(ok?' ok':'');}
function setAuthMode(m){
  var mode=m==='register'?'register':'login';
  var hidden=$('#cmAuthMode');if(hidden)hidden.value=mode;
  $$('.cm-auth-tab').forEach(function(t){var on=t.dataset.authmode===mode;t.classList.toggle('active',on);t.setAttribute('aria-selected',on?'true':'false');});
  var title=$('#cmAuthTitle'),sub=$('#cmAuthSub'),btn=$('#cmAuthBtnText'),alt=$('#cmAuthAlt'),pw=$('#cmAuthPw');
  if(title)title.textContent=mode==='register'?'创建账号':'欢迎回来';
  if(sub)sub.textContent=mode==='register'?'注册后即可发帖、回答与签到':'登录乐哲社区，参与讨论与互助';
  if(btn)btn.textContent=mode==='register'?'注册':'登录';
  if(pw)pw.setAttribute('autocomplete',mode==='register'?'new-password':'current-password');
  if(alt){
    alt.innerHTML=mode==='register'?'已有账号？<button type="button" id="cmAuthSwitch">去登录</button>':'还没有账号？<button type="button" id="cmAuthSwitch">立即注册</button>';
    var sw=$('#cmAuthSwitch');if(sw)sw.onclick=function(){setAuthMode(mode==='register'?'login':'register');};
  }
  authMsg('');
}
function openLogin(){setAuthMode('login');$('#cmLoginModal').classList.add('open');}
function closeLogin(){$('#cmLoginModal').classList.remove('open');}
function openAnswer(qid){$('#cmAnswerModal').classList.add('open');$('#cmAnswerModal').dataset.qid=qid;}
function friendly(err){
  if(!err)return '操作失败';
  var m=(err.message||String(err)).toLowerCase();
  if(/invalid login credentials|invalid credentials/i.test(m))return '邮箱或密码错误';
  if(/email not confirmed/i.test(m))return '邮箱尚未验证，请查收邮件';
  if(/user already registered/i.test(m))return '该邮箱已注册，请直接登录';
  if(/weak password/i.test(m))return '密码强度不足';
  if(/rate limit|too many/i.test(m))return '操作过于频繁，稍后再试';
  if(/network|fetch failed|failed to fetch/i.test(m))return '网络异常，请重试';
  return err.message||'操作失败';
}
function bindModals(){
  if($('#cmDiscussClose'))$('#cmDiscussClose').onclick=closeDiscuss;
  if($('#cmDiscussOk'))$('#cmDiscussOk').onclick=closeDiscuss;
  $('#cmAnswerClose').onclick=function(){$('#cmAnswerModal').classList.remove('open');};
  $('#cmAnswerCancel').onclick=function(){$('#cmAnswerModal').classList.remove('open');};
  $('#cmLoginClose').onclick=closeLogin;
  if($('#cmNoticeClose'))$('#cmNoticeClose').onclick=closeNotice;
  if($('#cmNoticeOk'))$('#cmNoticeOk').onclick=closeNotice;
  $$('.cm-auth-tab').forEach(function(t){t.onclick=function(){setAuthMode(t.dataset.authmode);};});
  var eye=$('#cmAuthEye');
  if(eye)eye.onclick=function(){
    var inp=$('#cmAuthPw'),show=inp.type==='password';
    inp.type=show?'text':'password';
    eye.innerHTML='<i class="fas fa-eye'+(show?'-slash':'')+'"></i>';
    inp.focus();
  };
  $$('.cm-modal').forEach(function(m){m.addEventListener('click',function(e){if(e.target===m)m.classList.remove('open');});});
  $$('.cm-editor-tools button').forEach(function(b){
    b.onclick=function(){
      var ed=b.closest('.cm-editor').querySelector('.cm-editor-content');ed.focus();
      var cmd=b.dataset.cmd;
      if(cmd==='createLink'){var u=prompt('输入链接地址：','https://');if(u)document.execCommand('createLink',false,u);}
      else document.execCommand(cmd,false,null);
    };
  });
  var authForm=$('#cmAuthForm');
  if(authForm)authForm.addEventListener('submit',function(e){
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
      closeLogin();toast(mode==='register'?'注册成功，已自动登录':'登录成功','success');
    }).catch(function(err){btn.disabled=false;txt.textContent=label;authMsg(friendly(err));});
  });
  $('#cmAnswerSubmit').onclick=function(){
    var qid=$('#cmAnswerModal').dataset.qid;
    var ed=$('#cmAnswerBody'),body=ed.innerHTML,bodyText=ed.innerText.trim();
    if(!bodyText){toast('请填写回答内容','warning');return;}
    var btn=this;btn.disabled=true;btn.textContent='提交中…';
    sb.from('answers').insert([{question_id:qid,body:clean(body),votes:0}]).then(function(r){
      btn.disabled=false;btn.textContent='发布回答';
      if(r.error){toast('回答失败：'+friendly(r.error),'error');return;}
      $('#cmAnswerModal').classList.remove('open');$('#cmAnswerBody').innerHTML='';toast('回答成功！');addExp(5);
      sb.from('questions').select('answers_count').eq('id',qid).then(function(r2){
        var row=pickOne(r2);if(!r2.error&&row)sb.from('questions').update({answers_count:(parseInt(row.answers_count,10)||0)+1}).eq('id',qid).then(function(){});
      });
      loadAnswers(qid);loadAll();
    });
  };
}

/* ---------- 主题 ---------- */
function applyTheme(){
  var t=localStorage.getItem('theme')||'light';
  document.documentElement.setAttribute('data-theme',t);
  var btn=$('#headerThemeBtn');
  if(btn)btn.innerHTML='<i class="fas fa-'+(t==='dark'?'sun':'moon')+'"></i>';
}
function bindTheme(){
  var btn=$('#headerThemeBtn');
  if(btn)btn.onclick=function(){
    var t=document.documentElement.getAttribute('data-theme')==='dark'?'light':'dark';
    localStorage.setItem('theme',t);document.documentElement.setAttribute('data-theme',t);
    btn.innerHTML='<i class="fas fa-'+(t==='dark'?'sun':'moon')+'"></i>';
  };
}

/* ---------- 横幅动态背景：canvas 漂浮光点 ---------- */
function initParticles(){
  var cv=$('#cmParticles');if(!cv)return;
  var reduce=window.matchMedia&&window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if(reduce)return; // 尊重系统减少动态设置
  var ctx=cv.getContext('2d'),W=0,H=0,dpr=Math.min(window.devicePixelRatio||1,2),ps=[],raf=null,visible=true;
  var COLORS=['120,180,255','160,140,255','90,220,200','255,255,255'];
  function resize(){
    var r=cv.getBoundingClientRect();W=r.width;H=r.height;
    cv.width=Math.round(W*dpr);cv.height=Math.round(H*dpr);ctx.setTransform(dpr,0,0,dpr,0,0);
    var target=Math.max(26,Math.min(56,Math.round(W/26)));
    ps=[];for(var i=0;i<target;i++)ps.push(mk());
  }
  function mk(){
    return {
      x:Math.random()*W, y:Math.random()*H,
      r:Math.random()*1.8+.5,
      vy:-(Math.random()*.22+.06), vx:(Math.random()-.5)*.12,
      a:Math.random()*.5+.15, ph:Math.random()*Math.PI*2,
      sp:Math.random()*.02+.008,
      c:COLORS[Math.floor(Math.random()*COLORS.length)]
    };
  }
  function frame(){
    if(!visible){raf=null;return;}
    ctx.clearRect(0,0,W,H);
    for(var i=0;i<ps.length;i++){
      var p=ps[i];
      p.y+=p.vy;p.x+=p.vx;p.ph+=p.sp;
      if(p.y<-6){p.y=H+6;p.x=Math.random()*W;}
      if(p.x<-6)p.x=W+6;else if(p.x>W+6)p.x=-6;
      var alpha=p.a*(.55+.45*Math.sin(p.ph));
      ctx.beginPath();ctx.arc(p.x,p.y,p.r,0,Math.PI*2);
      ctx.fillStyle='rgba('+p.c+','+alpha.toFixed(3)+')';ctx.fill();
      if(p.r>1.6){ctx.beginPath();ctx.arc(p.x,p.y,p.r*3,0,Math.PI*2);ctx.fillStyle='rgba('+p.c+','+(alpha*.12).toFixed(3)+')';ctx.fill();}
    }
    raf=requestAnimationFrame(frame);
  }
  resize();frame();
  var rt;window.addEventListener('resize',function(){clearTimeout(rt);rt=setTimeout(resize,150);});
  document.addEventListener('visibilitychange',function(){
    visible=!document.hidden;
    if(visible&&!raf)raf=requestAnimationFrame(frame);
  });
}

/* 从 URL 参数 ?feed= 定位频道，供首页"教程/问答"入口直达 */
function applyFeedFromUrl(){
  try{
    var f=new URLSearchParams(location.search).get('feed');
    var allowed={tutorial:1,qa:1,discuss:1,news:1,all:1};
    if(f&&allowed[f]&&typeof setFeed==='function'){
      curFeed=f;
      if(f==='qa')curCat='';
      $$('#cmTabs .cm-tab').forEach(function(t){t.classList.toggle('active',t.dataset.feed===f);});
      renderFeed();
    }
  }catch(e){}
}

/* 发布页跳回时携带的提示 */
function flash(){
  try{
    var raw=sessionStorage.getItem('cm_flash');
    if(!raw)return;
    sessionStorage.removeItem('cm_flash');
    var o=JSON.parse(raw);
    setTimeout(function(){toast(o.msg||'操作成功',o.type||'success');},500);
  }catch(e){}
}

applyTheme();bindTheme();bindModals();bindNav();bindCheckin();renderCheckin();initSb();applyFeedFromUrl();flash();
})();
